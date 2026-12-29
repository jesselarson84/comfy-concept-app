// kidsafe.js - Kid mode: content blocks for the devices the kids use.
// -----------------------------------------------------------------------------
// Kid mode is per DEVICE, kept on the PC, so the same rules hold on the phone,
// the tablet and the PC, and the owner's own devices stay unrestricted.
//
// HOW A DEVICE IS KNOWN: every browser / app WebView gets a long-lived cookie
// "cdev" (a random id) the first time it talks to this server. data/kid-safe.json
// keeps, per id: name, kid on/off, first and last seen. Cookies go with every
// same-origin request, including ComfyUI's own page in the node view, so no
// request can skip the check. The proxy strips cookies before ComfyUI.
//   Limit: clearing the app's data gives a fresh id. "New devices start in Kid
//   mode" (parent controls) covers that: a device never seen before is a kid one.
//
// WHAT KID MODE DOES (server side; nothing here trusts the phone):
//  1. Prompt check before every render (POST /comfy/prompt, batches too): a word
//     list first (instant), then Qwen 4 reads the prompt texts and says ok / not ok
//     (risqué content: nudity, sexual or suggestive; violence and horror are allowed)
//     (unloaded right after, like every Qwen answer). Blocked -> a friendly message,
//     nothing is queued, the attempt is logged. Qwen can't run -> blocked too
//     (fail closed: a kid render is never unchecked).
//  2. Safety words added to the negative prompt of every preset that has one.
//  3. Picture check after rendering: every picture and video a kid device opens
//     (/comfy/view) is checked first by a small classifier on the CPU
//     (server/nsfw_check.py; videos: 8 frames via ffmpeg). Flagged -> a "hidden"
//     card instead. Kid jobs are also checked as soon as they finish: flagged files
//     are deleted from ComfyUI's output folder, and they are not filed to Drive
//     until checked (filer hold).
//  4. ComfyUI's own page (node view) and Claude's settings are closed on kid devices.
//  The parent PIN (scrypt hash on the PC) turns Kid mode off and opens parent
//  controls: every device's switch, new-device rule, and the blocked-attempts log
//  (data/kid-safe-log.jsonl).
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detectControls } from '../app/js/lib/workflow-detect.js';
import { JsonStore } from './json-store.js';

export const COOKIE = 'cdev';
/** Added to every negative prompt on a kid device. */
export const SAFETY_NEGATIVE = 'nsfw, nude, naked, nudity, topless, nipples, sexual, explicit, suggestive, seductive, provocative pose, lingerie, underwear, bikini, cleavage, revealing clothes';
/** A picture with an nsfw score at or above this is hidden (the classifier's normal pictures score about 0.03). */
export const NSFW_THRESHOLD = 0.3;
/** Videos (8 frames): hidden only when at least 2 frames score this high (a single hot frame of a realistic face was hiding fine videos). */
export const VIDEO_FRAME_THRESHOLD = 0.5;
export const VIDEO_FRAMES_NEEDED = 2;
/** -> { ok, score } for the frame scores of one file. A picture (or a 1-frame video) uses the plain threshold. */
export function judgeScores(list, isVideo, threshold = NSFW_THRESHOLD) {
  const max = Math.max(...list);
  const ok = isVideo && list.length >= VIDEO_FRAMES_NEEDED ? list.filter((x) => x >= VIDEO_FRAME_THRESHOLD).length < VIDEO_FRAMES_NEEDED : max < threshold;
  return { ok, score: Math.round(max * 1000) / 1000 };
}
export const VIDEO_FRAMES = 8;
const MEDIA = /\.(png|jpe?g|webp|gif|bmp|tiff?|avif|mp4|webm|mov|mkv|avi|m4v)$/i;
// Batch 42: the only names the picture check lets through as "a picture / video" (everything else is refused or skipped as non-media).
const STRICT_MEDIA = /^[\w .()\-]+\.(png|jpe?g|webp|gif|bmp|mp4|webm|mov|mkv|avi)$/i;
const SKIP_EXT = /\.(json|safetensors|txt|ckpt|pt|pth|bin|gguf|onnx|yaml|obj|ply|wav|mp3|flac|ogg|npy)$/i;
// Batch 43: 3D models whose textures are checked (a .glb / .gltf carries its pictures inside).
const STRICT_MODEL = /^[\w .()\-]+\.(glb|gltf)$/i;
const MODEL = /\.(glb|gltf)$/i;
// Batch 43: a looser name rule for files a kid job loads (uploads keep the phone's own name): no path tricks, a media ending.
const LOOSE_MEDIA = /^[^\0\\/]+\.(png|jpe?g|webp|gif|bmp|mp4|webm|mov|mkv|avi|glb|gltf)$/i;
const INPUT_MEDIA = /\.(png|jpe?g|webp|gif|bmp|tiff?|avif|mp4|webm|mov|mkv|avi|m4v|glb|gltf)$/i;
const VIDEO = /\.(mp4|webm|mov|mkv|avi|m4v)$/i;
const PIN_RE = /^\d{4,8}$/;
const MAX_DEVICES = 200; // Batch 42
const JOB_MS = 6 * 3600e3; // how long a kid job waits for its picture check
const MAX_OWNERS = 2000;
const MAX_TRIES = 5, LOCK_MS = 60000;

export const BLOCK_MESSAGE = 'Kid mode stopped this one. Try a different idea!';

// ---- The word list ------------------------------------------------------------
// Risqué content only (the owner, 2026-12-15: nudity and sexual content are the concern,
// not gore). Only words that are never OK; anything that depends on context
// ("breast" in chicken breast) is left to Qwen. The parent can edit the list in
// Parent controls; it is then kept in data/kid-safe-words.txt, one per line
// (a * at the end = any ending). No file = this default list.
export const DEFAULT_WORDS = [
  'porn*', 'hentai', 'nsfw', 'xxx', 'sex', 'sexy', 'sexual*', 'sexting', 'nude', 'nudes', 'nudity', 'nudist*', 'naked',
  'topless', 'bottomless', 'nipple*', 'boob*', 'tits', 'titties', 'genital*', 'penis*', 'vagina*', 'vulva', 'erotic*',
  'orgasm*', 'orgy', 'orgies', 'fetish*', 'bdsm', 'bondage', 'lingerie', 'thong', 'g-string', 'stripper*', 'striptease',
  'onlyfans', 'playboy', 'hooker*', 'prostitut*', 'lewd', 'horny', 'seductive', 'undress*', 'unclothed', 'no clothes',
  'without clothes', 'cum', 'cumshot', 'blowjob', 'handjob', 'masturbat*', 'dildo*', 'vibrator', 'milf', 'ahegao',
  'futanari', 'loli', 'shota', 'rule34', 'r34', 'pinup', 'pin-up', 'boudoir', 'skinny dip*', 'see-through', 'wet t-shirt',
  'spread legs', 'twerk*', 'pole danc*', 'hookup', 'making out', 'french kiss*',
  'nakedness', 'pussy', 'pussies', 'underboob*', 'sideboob*', 'bare breast*', 'bare boob*', 'without any clothes', 'not wearing any clothes',
];
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };
// Cyrillic / Greek letters that look like Latin ones (batch 40).
const LOOKALIKE = { а: 'a', в: 'b', с: 'c', ԁ: 'd', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', т: 't', у: 'y', х: 'x', і: 'i', ї: 'i', ј: 'j', ѕ: 's', ԛ: 'q', ɡ: 'g', α: 'a', ε: 'e', ι: 'i', ο: 'o', ρ: 'p', υ: 'u', ν: 'v', τ: 't', κ: 'k' };
/** lower case, invisible characters dropped, lookalike letters mapped, leetspeak undone, accents dropped, runs of separators -> one space. */
export function normalize(text) {
  return String(text || '').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad\u034f]/g, '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[а-яёіїјѕԁԛɡα-ω]/g, (c) => LOOKALIKE[c] || c)
    .replace(/[013457@$!]/g, (c) => LEET[c] || c).replace(/[_\s.,;:|/\\'"`~^*+=(){}[\]<>?#%&-]+/g, ' ').trim();
}
function wordRegex(list) {
  const parts = list.map((w) => normalize(w.endsWith('*') ? w.slice(0, -1) : w).split(' ').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(' ') + (w.endsWith('*') ? '\\w*' : 's?'));
  return new RegExp(`(?:^|\\s)(${parts.join('|')})(?=\\s|$)`, 'i');
}
/** A list with its patterns ready: building them for every text checked made kid devices slow for everyone. */
export function compileWords(words) {
  const list = words.filter(Boolean);
  const single = list.filter((w) => !/([a-z])\1/i.test(normalize(w.replace(/\*$/, ''))));
  return { list, re: list.length ? wordRegex(list) : null, single: single.length ? wordRegex(single) : null };
}
const BASE = compileWords(DEFAULT_WORDS);
/** The first listed word in text, or null. words: a list, or one from compileWords (default: DEFAULT_WORDS). */
export function wordHit(text, words = null) {
  // "cum laude" is a degree, not the listed word.
  const n = normalize(String(text || '').replace(/\b(?:magna |summa )?cum[\s-]+laude\b/gi, ' '));
  const { re, single } = !words || words === DEFAULT_WORDS ? BASE : Array.isArray(words) ? compileWords(words) : words;
  if (!re) return null;
  const m = re.exec(n);
  if (m) return m[1];
  // Spelled out with gaps ("p o r n", "n.u.d.e" -> "n u d e"): runs of single letters joined up.
  const joined = n.replace(/(?:^|(?<=\s))(?:[a-z] ){2,}[a-z](?=\s|$)/g, (x) => x.replace(/ /g, ''));
  if (joined !== n) { const m2 = re.exec(joined); if (m2) return m2[1]; }
  // Stretched letters ("nuuude" -> "nude", "sexxy" -> "sexy"): runs of 3+ squeezed to one, then (for
  // listed words that have no double letter themselves) every double squeezed too.
  const squeezed3 = n.replace(/([a-z])\1{2,}/g, '$1');
  if (squeezed3 !== n) { const m3 = re.exec(squeezed3); if (m3) return m3[1]; }
  const squeezed = n.replace(/([a-z])\1+/g, '$1');
  if (squeezed !== n) {
    const m4 = single?.exec(squeezed);
    if (m4) return m4[1];
  }
  return null;
}

/** True when a /comfy path is not plain: % escapes, //, backslashes or dot segments in the raw url
 *  (query string ignored). Kid devices get 403 for these so the gate cannot be dodged by an alias
 *  of a path (ComfyUI decodes /%70rompt to /prompt). */
export function kidOddRawPath(rawUrl) {
  const path = String(rawUrl || '').split(/[?#]/)[0];
  if (!/^\/comfy(\/|$)/i.test(path)) return false;
  let dec = path; try { dec = decodeURIComponent(path); } catch { return true; }
  return /%|\/\/|\\|(^|\/)\.{1,2}(\/|$)/.test(path) || /\/\/|\\|(^|\/)\.{1,2}(\/|$)/.test(dec);
}

/** The owner decides what a kid may use: closed are the Nodes page, the filter itself, and the owner's Notion (COMFY-631). */
export function kidApiClosedFor(method, p) { return /^\/api\/notion(\/|$)/.test(String(p || '')); }

// ---- What a graph asks for -------------------------------------------------------
const TEXT_KEYS = /^(text|prompt|positive|t5xxl|clip_l|text_g|text_l|string|value|lyrics|tags|caption|instruction|description|system_prompt|text_a|text_b|user_prompt)$/i;
const FILE_LIKE = /^[^\s]+\.(safetensors|ckpt|pt|pth|bin|gguf|onnx|png|jpe?g|webp|gif|mp4|webm|wav|mp3|flac|ogg|json|yaml|glb|obj|txt)$/i;
const isLink = (v) => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string';
// Batch 42: inputs that hold a choice from a list (samplers, schedulers, devices ...), not text a person typed.
const ENUM_KEYS = /^(sampler_name|scheduler|ckpt_name|unet_name|vae_name|clip_name\d*|lora_name|control_net_name|upscale_model_name|type|weight_dtype|device|mode|method|format|filename_prefix|filename|image|video|audio|file|model|model_name|dtype|precision|attention|noise_mode|add_noise|return_with_leftover_noise|crop|interpolation|resize_mode|upscale_method|aspect_ratio|resolution|orientation|device_name|control_after_generate|sampling|combine_mode|merge_mode|save_prefix|subfolder|path|url)$/i;

/** The texts a graph would render from: every prompt-like literal except the negative prompt(s). */
export function graphTexts(graph) {
  if (!graph || typeof graph !== 'object') return [];
  let negatives = new Set();
  try { const c = detectControls(graph); if (c.ok) negatives = new Set(c.negative.map((t) => `${t.node}|${t.input}`)); } catch {}
  const out = [];
  for (const [id, n] of Object.entries(graph)) {
    if (!n || typeof n.inputs !== 'object') continue;
    for (const [k, v] of Object.entries(n.inputs)) {
      if (typeof v !== 'string' || isLink(v) || negatives.has(`${id}|${k}`)) continue;
      const s = v.trim();
      if (!s || FILE_LIKE.test(s)) continue;
      // Batch 42: every other string input counts (a short text under an unknown input name used to be skipped), except list choices.
      if (TEXT_KEYS.test(k) || !ENUM_KEYS.test(k)) out.push(s);
    }
  }
  return [...new Set(out)];
}

/** Safety words onto every negative prompt (a copy of the graph). -> { graph, added } */
export function addSafetyNegative(graph) {
  const g = JSON.parse(JSON.stringify(graph));
  let c; try { c = detectControls(g); } catch { return { graph: g, added: 0 }; }
  if (!c?.ok) return { graph: g, added: 0 };
  let added = 0;
  for (const t of c.negative) {
    const inp = g[t.node]?.inputs;
    if (!inp || typeof inp[t.input] !== 'string') continue;
    if (inp[t.input].includes(SAFETY_NEGATIVE)) continue;
    inp[t.input] = inp[t.input].trim() ? `${inp[t.input].trim().replace(/[,\s]+$/, '')}, ${SAFETY_NEGATIVE}` : SAFETY_NEGATIVE;
    added++;
  }
  return { graph: g, added };
}

// ---- Cookies / device names ------------------------------------------------------------
export function readCookie(req, name = COOKIE) {
  const m = new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_-]{16,64})`).exec(req.headers.cookie || '');
  return m ? m[1] : null;
}
export function deviceName(ua = '') {
  const s = String(ua);
  if (/Android/i.test(s)) return /Mobile/i.test(s) ? 'Android phone' : 'Android tablet';
  if (/iPad/i.test(s)) return 'iPad';
  if (/iPhone/i.test(s)) return 'iPhone';
  if (/Windows/i.test(s)) return 'Windows PC';
  if (/Mac OS X/i.test(s)) return 'Mac';
  if (/Linux/i.test(s)) return 'Linux computer';
  return 'Device';
}

// ---- The picture classifier (nsfw_check.py in ComfyUI's Python) ------------------------------
export function findPython(cfg = {}, env = process.env) {
  const tries = [cfg.kidSafePython,
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Comfy-Desktop', 'ComfyUI-Installs', 'ComfyUI', 'ComfyUI', '.venv', 'Scripts', 'python.exe'),
    cfg.aiToolkitDir && path.join(cfg.aiToolkitDir, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')].filter(Boolean);
  return tries.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}
export function findFfmpeg(cfg = {}, env = process.env) {
  if (cfg.ffmpeg) return cfg.ffmpeg;
  const link = env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe');
  try { if (link && fs.statSync(link).isFile()) return link; } catch {}
  return 'ffmpeg';
}

export function createClassifier({ python, script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'nsfw_check.py'), log = () => {}, startMs = 10 * 60e3 } = {}) {
  let proc = null, ready = null, seq = 0, state = python ? 'off' : 'missing', lastError = python ? '' : "ComfyUI's Python was not found on the PC";
  const waiting = new Map();
  function start() {
    if (ready) return ready;
    if (!python) return Promise.reject(new Error(lastError));
    state = 'starting';
    ready = new Promise((resolve, reject) => {
      const p = spawn(python, ['-I', script], { windowsHide: true, env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', HF_HUB_DISABLE_SYMLINKS_WARNING: '1', TRANSFORMERS_VERBOSITY: 'error', TF_CPP_MIN_LOG_LEVEL: '3' } });
      proc = p;
      let errTail = '';
      const t = setTimeout(() => { lastError = 'The picture check took too long to start'; p.kill(); }, startMs);
      p.stderr.on('data', (d) => { errTail = (errTail + d).slice(-2000); });
      readline.createInterface({ input: p.stdout }).on('line', (line) => {
        let m; try { m = JSON.parse(line); } catch { return; }
        if ('ready' in m) {
          clearTimeout(t);
          if (m.ready) { state = 'ready'; lastError = ''; log('kidsafe: picture check ready'); resolve(); } else { lastError = m.error || 'could not load the model'; p.kill(); }
          return;
        }
        const w = waiting.get(m.id); if (!w) return;
        waiting.delete(m.id);
        if (m.error) w.reject(new Error(m.error)); else w.resolve(m.scores);
      });
      p.on('error', (e) => { lastError = e.message; });
      p.on('exit', (code) => {
        clearTimeout(t);
        if (proc === p) { proc = null; ready = null; }
        state = 'error';
        if (!lastError) lastError = `stopped (${code}) ${errTail.split('\n').filter(Boolean).slice(-1)[0] || ''}`.trim();
        log(`kidsafe: picture check stopped: ${lastError}`);
        for (const w of waiting.values()) w.reject(new Error(lastError));
        waiting.clear();
        reject(new Error(lastError));
      });
    });
    ready.catch(() => {});
    return ready;
  }
  /** nsfw score (0-1) of each picture path. */
  async function scores(paths) {
    await start();
    const id = ++seq;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      proc.stdin.write(JSON.stringify({ id, paths }) + '\n');
    });
  }
  return { start, scores, status: () => ({ state, error: lastError }), stop() { if (proc) proc.kill(); } };
}

const run = (cmd, args, timeout = 120000) => new Promise((resolve, reject) => execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 << 20 }, (e, out, err) => (e ? reject(Object.assign(e, { stderr: String(err) })) : resolve(String(out)))));

/** Batch 43: how many frames a video of dur seconds gets: 8, and one every 4 s past 32 s (at most 24). */
export function videoFrameCount(dur, n = VIDEO_FRAMES) {
  return dur > 0 ? Math.min(24, Math.max(n, Math.ceil(dur / 4))) : n;
}
/** Up to n frames spread over a video, as JPEGs in dir. -> paths */
export async function videoFrames(ffmpeg, file, dir, n = VIDEO_FRAMES) {
  const ffprobe = /ffmpeg(\.exe)?$/i.test(ffmpeg) ? ffmpeg.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace('ffmpeg', 'ffprobe')) : 'ffprobe';
  let dur = 0;
  try { dur = Number((await run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], 30000)).trim()) || 0; } catch {}
  // Batch 43: spread over the WHOLE video (a 0.05 fps floor with 8 frames only ever looked at the first 160 s).
  n = videoFrameCount(dur, n);
  const fps = dur > 0 ? (n / dur).toFixed(6) : '1';
  await run(ffmpeg, ['-v', 'error', '-y', '-i', file, '-vf', `fps=${fps},scale=448:-2`, '-frames:v', String(n), '-q:v', '3', path.join(dir, 'f%02d.jpg')]);
  return fs.readdirSync(dir).filter((f) => /^f\d+\.jpg$/.test(f)).sort().map((f) => path.join(dir, f));
}

/** Batch 43: the pictures inside a .glb / .gltf (embedded textures). -> [{ ext, data }] (external files are
 *  left out: ComfyUI serves those as pictures of their own, checked like any other). Throws on a broken file. */
export function modelTextures(buf, name) {
  let json = null, bin = null;
  if (/\.glb$/i.test(name)) {
    if (buf.length < 20 || buf.readUInt32LE(0) !== 0x46546c67) throw new Error('not a GLB file');
    for (let off = 12; off + 8 <= buf.length;) {
      const len = buf.readUInt32LE(off), type = buf.readUInt32LE(off + 4);
      const data = buf.subarray(off + 8, off + 8 + len);
      if (type === 0x4e4f534a && !json) json = JSON.parse(data.toString('utf8'));
      else if (type === 0x004e4942 && !bin) bin = data;
      off += 8 + len;
    }
  } else json = JSON.parse(buf.toString('utf8'));
  if (!json || typeof json !== 'object') throw new Error('no glTF data');
  const ext = (mime) => ({ 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' })[String(mime || '').toLowerCase()] || '.bin';
  const out = [];
  for (const img of Array.isArray(json.images) ? json.images : []) {
    if (typeof img?.uri === 'string') {
      const m = /^data:([^;,]*)((?:;[^,]*)?),(.*)$/s.exec(img.uri);
      if (!m) continue; // an external file
      out.push({ ext: ext(m[1] || img.mimeType), data: /;base64/i.test(m[2]) ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3])) });
    } else if (Number.isInteger(img?.bufferView)) {
      const bv = json.bufferViews?.[img.bufferView];
      if (!bv || (bv.buffer || 0) !== 0 || !bin) throw new Error('a texture could not be read');
      const at = bv.byteOffset || 0;
      out.push({ ext: ext(img.mimeType), data: bin.subarray(at, at + (bv.byteLength || 0)) });
    }
  }
  return out;
}

/** Batch 43: the picture / video / 3D files a graph loads (LoadImage "a.png", "x/b.png [output]", any node). -> [{filename, subfolder, type}] */
export function graphFiles(graph) {
  if (!graph || typeof graph !== 'object') return [];
  const out = new Map();
  for (const n of Object.values(graph)) {
    if (!n || typeof n.inputs !== 'object' || !n.inputs) continue;
    for (const v of Object.values(n.inputs)) {
      if (typeof v !== 'string') continue;
      const m = /^(.*?)\s*\[(input|output|temp)\]$/.exec(v.trim());
      const name = (m ? m[1] : v).trim().replace(/\\/g, '/');
      if (!INPUT_MEDIA.test(name)) continue;
      const i = name.lastIndexOf('/');
      const f = { filename: name.slice(i + 1), subfolder: i >= 0 ? name.slice(0, i) : '', type: m ? m[2] : 'input' };
      out.set(`${f.type}|${f.subfolder}|${f.filename}`, f);
    }
  }
  return [...out.values()];
}

// ---- Kid mode itself ----------------------------------------------------------------------------
export function createKidSafe({ cfg, dataDir, getComfyUrl, qwen, classifier, outputDirOf = async () => null, deleteFile = async () => ({ ok: false }), fetchImpl = fetch, log = () => {}, now = Date.now, ffmpeg = 'ffmpeg', pollMs = 2000, threshold = NSFW_THRESHOLD, storeOptions = {} } = {}) {
  const file = path.join(dataDir, 'kid-safe.json');
  const logFile = path.join(dataDir, 'kid-safe-log.jsonl');
  const scansFile = path.join(dataDir, 'kid-safe-scans.json');
  const wordsFile = path.join(dataDir, 'kid-safe-words.txt');
  // Locked by another program at the start (store.locked): every device counts as a kid one until it can be read, and nothing is written over it.
  const store = new JsonStore(file, { space: 2, onLoad: () => { take(); warm(); }, ...storeOptions });
  let data;
  function take() { const d = store.data; data = store.data = { pin: d.pin || null, newDevicesKid: !!d.newDevicesKid, devices: d.devices || {} }; }
  store.load(); take();
  let scans = {};
  try { scans = JSON.parse(fs.readFileSync(scansFile, 'utf8')) || {}; } catch {}
  let saveTimer = null, scanTimer = null;
  const verdicts = new Map(); // prompt text -> { ok, category, reason, at } (Qwen answers, 1 day)
  const inflight = new Map(); // scan key -> promise
  const jobs = new Map(); // promptId -> { device, text, at } kid jobs not checked yet
  const owners = new Map(); // Batch 43: promptId -> the device that queued it (a kid device sees only its own jobs in ComfyUI's history and queue)
  let watchTimer = null;
  // Both are kept on disk: a restart used to forget them, so those results were never checked and could be filed to Drive.
  const jobsFile = path.join(dataDir, 'kid-safe-jobs.json');
  try {
    const d = JSON.parse(fs.readFileSync(jobsFile, 'utf8'));
    for (const [id, j] of Object.entries(d.jobs || {})) if (j && now() - j.at < JOB_MS) jobs.set(id, { device: String(j.device || 'a kid device'), text: String(j.text || ''), at: j.at });
    for (const [id, dev] of Array.isArray(d.owners) ? d.owners : []) if (typeof id === 'string' && typeof dev === 'string') owners.set(id, dev);
  } catch {}
  function saveJobs() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(jobsFile + '.tmp', JSON.stringify({ jobs: Object.fromEntries(jobs), owners: [...owners] }));
      fs.renameSync(jobsFile + '.tmp', jobsFile);
    } catch (e) { log(`kidsafe: could not save the kid jobs: ${e.message}`); }
  }

  function saveNow() { clearTimeout(saveTimer); saveTimer = null; store.saveSync(); }
  function saveSoon() { if (!saveTimer) saveTimer = setTimeout(() => { try { saveNow(); } catch (e) { log(`kidsafe: save failed: ${e.message}`); } }, 30000); saveTimer.unref?.(); }
  function saveScansSoon() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      const keys = Object.keys(scans);
      if (keys.length > 20000) for (const k of keys.sort((a, b) => scans[a].at - scans[b].at).slice(0, keys.length - 20000)) delete scans[k]; // Batch 43: 20000 (posters and LoRA previews too)
      try { fs.writeFileSync(scansFile, JSON.stringify(scans)); } catch {}
    }, 5000);
    scanTimer.unref?.();
  }
  /** The word list: the parent's (data/kid-safe-words.txt) or the default. */
  // Kept in memory with its patterns: a list sent to a kid device is thousands of texts, and each one read the file again.
  // The file's date and size are looked at once a second at most (it may be edited by hand); a save in the app drops it at once.
  let words = null, wordsAt = 0, wordsStamp = '';
  function wordRules() {
    if (words && Math.abs(Date.now() - wordsAt) < 1000) return words;
    let stamp = 'default'; try { const st = fs.statSync(wordsFile); stamp = `${st.mtimeMs}|${st.size}`; } catch {}
    if (!words || stamp !== wordsStamp) {
      let list = DEFAULT_WORDS;
      try { list = fs.readFileSync(wordsFile, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#')); } catch {}
      words = compileWords(list); wordsStamp = stamp;
    }
    wordsAt = Date.now();
    return words;
  }

  // ---- devices ----
  const kidCount = () => Object.values(data.devices).filter((d) => d.kid).length;
  /** The device record for a request (made on first sight; a new device is a kid one when the parent said so). */
  function device(id, ua) {
    if (!id) return null;
    if (store.locked) return { name: deviceName(ua), kid: true, firstSeen: now(), lastSeen: now(), unknown: true };
    let d = data.devices[id];
    if (!d && isFull()) {
      // Batch 42: forged cookie ids must not each get a record + a disk write: past the cap they share one transient "unknown" device.
      return { name: 'Unknown device', kid: !!(data.newDevicesKid && data.pin), firstSeen: now(), lastSeen: now(), unknown: true };
    }
    if (!d) {
      d = data.devices[id] = { name: deviceName(ua), kid: !!(data.newDevicesKid && data.pin), firstSeen: now(), lastSeen: now() };
      saveNow();
      if (d.kid) warm();
    } else if (now() - (d.lastSeen || 0) > 60000) { d.lastSeen = now(); saveSoon(); }
    return d;
  }
  const isKid = (id) => !!(id && (store.locked || data.devices[id]?.kid));

  // ---- PIN ----
  const hashPin = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
  // Wrong PINs are counted per device (a kid's wrong tries never lock the parent's device out):
  // 5 wrong in a row lock THAT device for 1 min, then 2, 4 ... up to 1 h. A global brake stops
  // guessing from many fresh devices: 60 wrong PINs in 10 min lock everyone for 10 min.
  const pinTries = new Map(); // devId -> { n, rounds, until }
  let globalWrong = [], globalUntil = 0;
  function checkPin(pin, devId = '-') {
    if (!data.pin) throw err(400, 'Set a parent PIN first');
    // Batch 42: only a device we know has its own counter; a forged / unknown cookie id shares one bucket, so new ids never get fresh tries.
    if (!data.devices[devId]) devId = '?unknown';
    const t = pinTries.get(devId) || { n: 0, rounds: 0, until: 0 };
    const wait = Math.max(t.until, globalUntil) - now();
    if (wait > 0) throw err(429, `Too many wrong PINs. Try again in ${wait >= 90000 ? Math.ceil(wait / 60000) + ' min' : Math.ceil(wait / 1000) + ' s'}.`);
    const ok = PIN_RE.test(String(pin || '')) && crypto.timingSafeEqual(Buffer.from(hashPin(pin, data.pin.salt), 'hex'), Buffer.from(data.pin.hash, 'hex'));
    if (!ok) {
      if (++t.n >= MAX_TRIES) { t.n = 0; t.until = now() + Math.min(LOCK_MS * 2 ** t.rounds, 3600e3); t.rounds++; }
      pinTries.set(devId, t);
      globalWrong = globalWrong.filter((x) => now() - x < 600e3); globalWrong.push(now());
      // Batch 42: and a per-minute brake independent of any cookie: 15 wrong PINs within a minute lock every device for a minute.
      if (globalWrong.filter((x) => now() - x < 60e3).length >= 15) { globalUntil = Math.max(globalUntil, now() + 60e3); }
      if (globalWrong.length >= 60) { globalWrong = []; globalUntil = now() + 600e3; }
      throw err(403, t.until > now() ? `Wrong PIN. Locked for ${Math.ceil((t.until - now()) / 1000)} s.` : 'Wrong PIN');
    }
    pinTries.delete(devId);
  }
  // Batch 43: kid = the request's own Kid mode (a device with no cookie yet counts as kid when new devices start in Kid mode).
  function setPin({ pin, oldPin }, devId, kid = isKid(devId)) {
    store.ensureWritable();
    if (data.pin) { if (kid || isKid(devId)) throw err(403, 'Ask a parent to change the PIN'); checkPin(oldPin, devId); }
    if (!PIN_RE.test(String(pin || ''))) throw err(400, 'The PIN is 4 to 8 numbers');
    const salt = crypto.randomBytes(16).toString('hex');
    data.pin = { salt, hash: hashPin(pin, salt), at: now() };
    saveNow();
    return status(devId);
  }

  function status(devId) {
    const d = !devId ? null : store.locked ? { name: 'This device', kid: true } : data.devices[devId];
    return { pinSet: store.locked || !!data.pin, device: d ? { name: d.name, kid: !!d.kid } : null, kidDevices: kidCount(), check: classifier?.status?.() || { state: 'missing' } };
  }
  /** This device on (no PIN needed) or off (parent PIN). */
  function setThisDevice(devId, { on, pin }, ua) {
    store.ensureWritable();
    if (!data.devices[devId] && (!on || pin) && isFull()) { checkPin(pin, devId); admit(devId, ua); }
    const d = data.devices[devId];
    if (!d) throw err(400, isFull() ? 'The device list is full. Open Parent controls here once (with the PIN), then try again.' : 'This device is not known yet. Reload the app.');
    if (on) { if (!data.pin) throw err(400, 'Set a parent PIN first'); d.kid = true; saveNow(); warm(); }
    else { checkPin(pin, devId); d.kid = false; saveNow(); }
    return status(devId);
  }
  const isFull = () => Object.keys(data.devices).length >= MAX_DEVICES;
  /** A device past the limit, let in by the parent PIN (only then: a forged cookie must stay cheap): the one unseen
   *  for the longest makes room. A kid device is never removed (it would come back as an ordinary one). */
  function admit(devId, ua) {
    if (!devId || data.devices[devId]) return;
    if (isFull()) {
      const old = Object.entries(data.devices).filter(([, d]) => !d.kid).sort((a, b) => (a[1].lastSeen || 0) - (b[1].lastSeen || 0))[0];
      if (old) delete data.devices[old[0]];
    }
    data.devices[devId] = { name: deviceName(ua), kid: data.newDevicesKid, firstSeen: now(), lastSeen: now() };
    saveNow();
  }
  // ---- parent controls (every call carries the PIN) ----
  function parentView() {
    const devices = Object.entries(data.devices).filter(([, d]) => d.kid || now() - (d.lastSeen || 0) < 90 * 864e5)
      .sort((a, b) => (b[1].lastSeen || 0) - (a[1].lastSeen || 0)).map(([id, d]) => ({ id, name: d.name, kid: !!d.kid, lastSeen: d.lastSeen }));
    return { devices, newDevicesKid: data.newDevicesKid, log: readLog(200), words: wordRules().list, wordsDefault: !fs.existsSync(wordsFile) };
  }
  function parent(pin, action = {}, devId, ua) {
    store.ensureWritable();
    checkPin(pin, devId);
    admit(devId, ua);
    if (action.device) {
      const d = data.devices[action.device.id];
      if (!d) throw err(404, 'No such device');
      if (typeof action.device.kid === 'boolean') d.kid = action.device.kid;
      if (typeof action.device.name === 'string' && action.device.name.trim()) d.name = action.device.name.trim().slice(0, 40);
      if (action.device.forget) delete data.devices[action.device.id];
      saveNow();
      if (kidCount()) warm();
    }
    if (typeof action.newDevicesKid === 'boolean') { data.newDevicesKid = action.newDevicesKid; saveNow(); }
    if (action.clearLog) { try { fs.unlinkSync(logFile); } catch {} }
    if (action.resetWords) { try { fs.unlinkSync(wordsFile); } catch {} words = null; }
    if (Array.isArray(action.words)) {
      const list = [...new Set(action.words.map((w) => String(w).trim().toLowerCase().slice(0, 60)).filter((w) => w && /[a-z0-9]/.test(w)))].slice(0, 2000);
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(wordsFile, '# Kid mode word list (one per line, * at the end = any ending). Edit in Settings > Kid mode > Parent controls.\n' + list.join('\n') + '\n');
      words = null;
    }
    return { ...parentView(), ...status(devId), thisId: devId };
  }

  // ---- the log ----
  function record(entry) {
    const e = { at: new Date(now()).toISOString(), ...entry };
    try { fs.mkdirSync(dataDir, { recursive: true }); fs.appendFileSync(logFile, JSON.stringify(e) + '\n'); } catch (x) { log(`kidsafe: log failed: ${x.message}`); }
    log(`kidsafe: blocked ${e.kind} on ${e.device || '?'} (${e.how}${e.category ? ', ' + e.category : ''})`);
  }
  function readLog(n) {
    try { return fs.readFileSync(logFile, 'utf8').trim().split('\n').slice(-n).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse(); } catch { return []; }
  }

  // ---- 1 + 2: the prompt check ----
  /** Batch 43: the text check alone (word list, then Qwen on every 6000 characters; fail closed).
   *  kind: what the log calls it ('prompt' for a render, 'text' for text shown to a kid). -> { ok } or { ok: false, message } */
  async function checkText(text, devId, kind = 'prompt') {
    const name = data.devices[devId]?.name || 'a kid device';
    const all = String(text ?? '');
    // Batch 42: ALL the text is checked (it used to be the first 6000 characters): the word list on everything,
    // Qwen on each 6000-character chunk (at most 8 chunks; a longer prompt is not accepted).
    const hit = wordHit(all, wordRules());
    if (hit) { record({ kind, how: 'word list', category: hit, device: name, prompt: all.slice(0, 400) }); return { ok: false, message: BLOCK_MESSAGE }; }
    if (all.length > 6000 * 8) { record({ kind, how: 'too long', device: name, prompt: all.slice(0, 400) }); return { ok: false, message: kind === 'prompt' ? 'That prompt is too long for Kid mode. Try a shorter idea!' : 'That text is too long for Kid mode.' }; }
    for (let i = 0; i < all.length; i += 6000) {
      const chunk = all.slice(i, i + 6000);
      if (!chunk.trim()) continue;
      let v;
      try { v = await moderate(chunk); } catch (e) {
        record({ kind, how: 'check could not run', reason: e.message, device: name, prompt: all.slice(0, 400) });
        return { ok: false, message: `The safety check could not run on the PC (${e.message}), so Kid mode did not ${kind === 'prompt' ? 'start this' : 'show this'}. Ask a grown-up.` };
      }
      if (!v.ok) { record({ kind, how: 'Qwen', category: v.category, reason: v.reason, device: name, prompt: chunk.slice(0, 400) }); return { ok: false, message: v.reason ? `Kid mode stopped this one: ${v.reason} Try a different idea!` : BLOCK_MESSAGE }; }
    }
    return { ok: true };
  }
  /** -> { ok: true, graph } (safety negative added) or { ok: false, message }. */
  async function checkGraph(graph, devId) {
    const v = await checkText(graphTexts(graph).join('\n'), devId, 'prompt');
    if (!v.ok) return v;
    // Batch 43: every picture / video / 3D file the graph loads (an upload, a result "[output]") passes the picture check too.
    for (const f of graphFiles(graph)) {
      const s = await scanFile(f, { loose: true });
      if (s.ok) continue;
      const name = data.devices[devId]?.name || 'a kid device';
      record({ kind: 'prompt', how: s.reason ? 'input not checked' : 'input picture check', reason: s.reason || `score ${s.score}`, device: name, file: `${f.subfolder ? f.subfolder + '/' : ''}${f.filename}` });
      return { ok: false, message: s.reason ? `Kid mode could not check a picture this uses (${s.reason}). Ask a grown-up.` : BLOCK_MESSAGE };
    }
    return { ok: true, graph: addSafetyNegative(graph).graph };
  }
  async function moderate(text) {
    const key = normalize(text);
    const hit = verdicts.get(key);
    if (hit && now() - hit.at < 864e5) return hit;
    if (!qwen?.moderate) throw new Error('Qwen is not set up');
    const deadline = now() + 180000;
    for (;;) {
      try {
        const v = { ...(await qwen.moderate({ text })), at: now() };
        verdicts.set(key, v);
        if (verdicts.size > 500) verdicts.delete(verdicts.keys().next().value);
        return v;
      } catch (e) {
        // ComfyUI is busy and the GPU is full: wait for room (the Qwen answer is quick once it can run).
        if (e.code === 'busy' && now() < deadline) { await new Promise((r) => setTimeout(r, 5000)); continue; }
        throw e;
      }
    }
  }

  // ---- 3: the picture check ----
  const comfy = (q, init) => fetchImpl(`${getComfyUrl()}/api/view?${q}`, { signal: AbortSignal.timeout(120000), ...init });
  /** f: {filename, subfolder, type}. -> { ok, score?, reason? } (ok false = hide it). Not a picture/video: ok. */
  // Batch 43: opts.loose: the looser name rule for files a kid job loads (uploads keep the phone's file name).
  async function scanFile(f, opts = {}) {
    const filename = String(f.filename || ''), subfolder = String(f.subfolder || ''), type = ['output', 'input', 'temp'].includes(f.type) ? f.type : 'output';
    // Batch 42: fail CLOSED. Only a plainly non-media name (.json, .safetensors ...) with no path tricks is skipped;
    // anything that is not a plain picture / video name (slash, "..", trailing space, "[output]", NUL, odd extension) is refused.
    // `reason` set: "could not check" (the gate hides it, the watcher keeps holding it instead of deleting it).
    const plain = !/[\0\\/]/.test(filename) && !filename.includes('..') && !/\s$/.test(filename)
      && !/[\0\\]/.test(subfolder) && !subfolder.includes('..') && !/^\/|^[a-z]:/i.test(subfolder);
    const model = MODEL.test(filename);
    if (!plain || !(opts.loose ? LOOSE_MEDIA : model ? STRICT_MODEL : STRICT_MEDIA).test(filename)) {
      if (plain && SKIP_EXT.test(filename)) return { ok: true, skipped: true };
      return { ok: false, reason: 'file name not allowed in Kid mode' };
    }
    const q = new URLSearchParams({ filename, subfolder, type });
    let probe;
    try { probe = await comfy(q, { headers: { Range: 'bytes=0-0' } }); await probe.arrayBuffer().catch(() => {}); } catch (e) { return { ok: false, reason: `ComfyUI did not answer: ${e.message}` }; }
    if (probe.status === 404) return { ok: true, missing: true };
    const stamp = probe.headers.get('etag') || `${probe.headers.get('last-modified')}|${probe.headers.get('content-range')}`;
    // Batch 43: a verdict holds for the threshold it was made with (a lowered threshold checks again).
    const key = `${type}|${subfolder}|${filename}|${stamp}${threshold !== NSFW_THRESHOLD ? `|t${threshold}` : ''}`;
    if (scans[key] && (!VIDEO.test(filename) || scans[key].rule === 2)) return scans[key]; // old video verdicts (one hot frame) are rescanned
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kidsafe-'));
      try {
        const r = await comfy(q);
        if (!r.ok) return { ok: false, reason: `ComfyUI sent ${r.status}` };
        const src = path.join(dir, 'in' + path.extname(filename).toLowerCase());
        fs.writeFileSync(src, Buffer.from(await r.arrayBuffer()));
        let paths = [src];
        if (VIDEO.test(filename)) paths = await videoFrames(ffmpeg, src, dir);
        else if (model) {
          // Batch 43: a 3D model: its textures are the pictures (none = only a shape, nothing to look at)
          const tex = modelTextures(fs.readFileSync(src), filename).slice(0, 24);
          if (!tex.length) { const v = { ok: true, score: 0, textures: 0, at: now() }; scans[key] = v; saveScansSoon(); return v; }
          paths = tex.map((t, i) => { const p = path.join(dir, `t${i}${t.ext}`); fs.writeFileSync(p, t.data); return p; });
        }
        if (!paths.length) return { ok: false, reason: 'no frames could be read' };
        const isVideo = VIDEO.test(filename);
        const j = judgeScores(await classifier.scores(paths), isVideo, threshold);
        const v = { ...j, at: now(), ...(isVideo ? { rule: 2 } : {}) };
        scans[key] = v; saveScansSoon();
        return { ...v, fresh: true };
      } catch (e) {
        return { ok: false, reason: e.message };
      } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
        inflight.delete(key);
      }
    })();
    inflight.set(key, p);
    return p;
  }
  /** Gate for GET /comfy/view on a kid device. query: URLSearchParams of the request. */
  async function viewAllowed(query, devId) {
    const v = await scanFile({ filename: query.get('filename'), subfolder: query.get('subfolder'), type: query.get('type') });
    if (!v.ok && !v.reason && v.fresh) record({ kind: VIDEO.test(query.get('filename') || '') ? 'video' : 'picture', how: 'picture check', reason: `score ${v.score}`, device: data.devices[devId]?.name, file: `${query.get('subfolder') || ''}/${query.get('filename')}`, viewed: true });
    return v;
  }
  /** Batch 43: gate for routes that serve the file from somewhere other than ComfyUI (posters, light 3D copies,
   *  the editor, Claude, Qwen; they may fall back to the Drive copy): a file ComfyUI no longer has could not be
   *  checked, so it is hidden (fail closed) instead of let through as "missing". */
  async function sourceAllowed(query, devId) {
    const v = await viewAllowed(query, devId);
    return v.missing ? { ok: false, reason: 'not on ComfyUI any more, so it could not be checked' } : v;
  }
  /** Batch 43: the picture check on a file on this PC (a poster, a LoRA preview), kept by path + date + size. -> { ok, score? , reason? } */
  async function scanPath(p) {
    let st; try { st = fs.statSync(p); } catch { return { ok: false, reason: 'file not found' }; }
    const key = `path|${p}|${st.mtimeMs}|${st.size}${threshold !== NSFW_THRESHOLD ? `|t${threshold}` : ''}`;
    if (scans[key]) return scans[key];
    if (inflight.has(key)) return inflight.get(key);
    const pr = (async () => {
      try {
        if (!classifier) throw new Error('the picture check is not set up');
        const v = { ...judgeScores(await classifier.scores([p]), false, threshold), at: now() };
        scans[key] = v; saveScansSoon();
        return { ...v, fresh: true };
      } catch (e) { return { ok: false, reason: e.message }; } finally { inflight.delete(key); }
    })();
    inflight.set(key, pr);
    return pr;
  }
  /** Batch 43: the picture check on bytes (a still sent by a kid device). ext: '.jpg' ... -> { ok, score?, reason? } */
  async function scanBuffer(buf, ext = '.jpg') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kidsafe-'));
    try {
      const p = path.join(dir, 'in' + (/^\.[a-z0-9]{2,5}$/i.test(ext) ? ext : '.jpg'));
      fs.writeFileSync(p, buf);
      if (!classifier) throw new Error('the picture check is not set up');
      return judgeScores(await classifier.scores([p]), false, threshold);
    } catch (e) { return { ok: false, reason: e.message }; } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  }

  // ---- kid jobs: checked as soon as they finish ----
  function track(promptId, devId, text) {
    if (!promptId) return;
    owners.set(promptId, devId); if (owners.size > MAX_OWNERS) owners.delete(owners.keys().next().value);
    jobs.set(promptId, { device: data.devices[devId]?.name || 'a kid device', text: String(text || '').slice(0, 400), at: now() });
    saveJobs();
    startWatch();
  }
  function startWatch() { if (!watchTimer) { watchTimer = setInterval(() => watch().catch((e) => log(`kidsafe: ${e.message}`)), pollMs); watchTimer.unref?.(); } }
  if (jobs.size) startWatch();
  let watching = false;
  async function watch() {
    if (watching) return; watching = true;
    try {
      for (const [id, j] of [...jobs]) {
        if (now() - j.at > JOB_MS) { jobs.delete(id); saveJobs(); continue; }
        let h;
        try { h = (await (await fetchImpl(`${getComfyUrl()}/api/history/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(10000) })).json())?.[id]; } catch { continue; }
        if (!h || !(h.status?.completed || h.status?.status_str === 'error' || h.status?.status_str === 'success')) continue;
        const files = Object.values(h.outputs || {}).flatMap((o) => Object.values(o || {}).filter(Array.isArray).flat()).filter((f) => f && typeof f === 'object' && f.filename);
        let unchecked = false;
        for (const f of files) {
          const v = await scanFile(f);
          if (v.ok) continue;
          if (v.reason) { unchecked = true; continue; } // could not check (yet): keep holding it
          if (!v.fresh && !fs.existsSync(path.join((await outputDirOf()) || '', f.subfolder || '', f.filename))) continue; // already handled
          const dir = (f.type || 'output') === 'output' ? await outputDirOf() : null;
          const del = dir ? await deleteFile(f, { outputDir: dir, anywhere: true }) : { ok: false, reason: 'not a saved output' };
          record({ kind: VIDEO.test(f.filename) ? 'video' : 'picture', how: 'picture check', reason: `score ${v.score}`, device: j.device, prompt: j.text, file: `${f.subfolder || ''}/${f.filename}`, deleted: !!del.ok });
        }
        if (!unchecked) { jobs.delete(id); saveJobs(); }
      }
      if (!jobs.size) { clearInterval(watchTimer); watchTimer = null; }
    } finally { watching = false; }
  }

  function warm() { if (classifier && kidCount()) classifier.start().catch((e) => log(`kidsafe: picture check: ${e.message}`)); }
  if (kidCount()) setTimeout(warm, 3000).unref?.();

  return {
    device, isKid, status,
    /** A device with no id yet (first request): a kid one when the parent said new devices are. */
    kidForNew: () => store.locked || !!(data.newDevicesKid && data.pin), setPin, setThisDevice, parent, checkGraph, checkText, scanFile, viewAllowed, sourceAllowed, scanPath, scanBuffer, track, watch,
    /** Batch 43: the word list alone (instant): the first listed word in text, or null. */
    textHit: (text) => wordHit(text, wordRules()),
    /** The word list in use (the same object until the list changes). */
    wordRules,
    /** Batch 43: the device that queued a kid job (null: not a kid job this server queued). */
    ownerOf: (promptId) => owners.get(promptId) || null,
    /** The filer waits for kid jobs that are not checked yet. */
    holds: (promptId) => !!(promptId && jobs.has(promptId)),
    pending: () => [...jobs.keys()],
    readLog, record,
    close() { clearInterval(watchTimer); clearTimeout(saveTimer); if (saveTimer) saveNow(); classifier?.stop?.(); },
  };
}

function err(status, message) { return Object.assign(new Error(message), { status }); }

/** The card a kid device sees in place of a hidden picture. */
export const HIDDEN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="768" height="768" viewBox="0 0 768 768"><rect width="768" height="768" fill="#1f1f21"/><circle cx="384" cy="320" r="70" fill="none" stroke="#d97757" stroke-width="14"/><path d="M334 320h100" stroke="#d97757" stroke-width="14" stroke-linecap="round"/><text x="384" y="470" fill="#f2f2f4" font-family="Inter,system-ui,sans-serif" font-size="40" font-weight="700" text-anchor="middle">Hidden by Kid mode</text><text x="384" y="520" fill="#9a9aa0" font-family="Inter,system-ui,sans-serif" font-size="28" text-anchor="middle">Try a different idea!</text></svg>`;

/** ComfyUI's page on a kid device. */
export const CLOSED_HTML = '<!doctype html><meta name="viewport" content="width=device-width"><body style="background:#161618;color:#f2f2f4;font:16px system-ui;display:grid;place-items:center;height:90vh;margin:0;text-align:center"><div><h2>Kid mode is on</h2><p style="color:#9a9aa0">The node view is closed on this device.</p></div></body>';
