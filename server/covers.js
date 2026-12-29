// covers.js - cover art for audio (batch 44, COMFY-140).
// -----------------------------------------------------------------------------
// After a song or voice clip is made, the PC makes a square cover that matches it:
//   1. what the clip was made from: the History entry (style tags, lyrics or the spoken text),
//      else the prompt ComfyUI saved inside the file, else the PC listens to it
//      (server/cover_listen.py: Whisper large-v3-turbo for words, CLAP for genre / mood /
//      instruments, on the CPU);
//   2. Qwen 4 writes a short picture prompt (qwen.cover);
//   3. Z-Image Turbo paints it at 1024 x 1024 (a ComfyUI job that only previews: nothing is
//      saved to ComfyUI's output folder, so no extra picture appears in History).
// The cover is kept in data/covers/<key>.jpg (+ .sm.webp, the 360 px tile); the audio file is not
// touched. Download and Share get a copy with the cover inside (GET /api/cover/audio), so phones
// and music players show it. The key is the same one the posters use (name + mtime).
//
//   GET  /api/cover?filename&subfolder&type[&size=lg]   the cover (204 if none); Kid mode checks it as a picture
//   GET  /api/cover/audio?filename&subfolder&type       the audio with the cover inside (the file itself when it cannot hold one)
//   GET  /api/cover/status                              { auto, busy, queued, error }
//   POST /api/cover  { filename, subfolder, type, action: 'make' | 'remove' | 'use', from?: {filename, subfolder, type} }
//   POST /api/cover/settings { auto }
// COMFY-625: with the picture prompt Qwen also names a song that was not given a name (entry.autoTitle); a song
// that has its cover already gets just the name. Voices and sound effects are not named (isSong).
// Settings: auto = cover new audio when it is made (default on). older = also cover the audio made before
// that was first on (default on, newest first), so every song in the Music pages gets a picture.
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { safeFileName, safeSubfolder } from './outputs.js';
import { posterKey } from './posters.js';
import { fileKind } from '../app/js/lib/outputs.js';

const err = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const EMBED = { '.mp3': ['-id3v2_version', '3'], '.flac': [], '.m4a': [], '.mp4': [] };
const TEXT_KEYS = new Set(['tags', 'lyrics', 'text', 'prompt', 'caption', 'description', 'style', 'voice_description', 'instruct']);
const execP = (cmd, args, timeout = 120000) => new Promise((resolve, reject) => execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 16 << 20 }, (e, out, er) => (e ? reject(Object.assign(e, { stderr: String(er || '') })) : resolve(String(out)))));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The texts ComfyUI saved inside an audio file (its API prompt): style tags, lyrics, the spoken text. */
export function textsFromPrompt(promptJson) {
  let g; try { g = typeof promptJson === 'string' ? JSON.parse(promptJson) : promptJson; } catch { return {}; }
  const out = {};
  for (const n of Object.values(g || {})) for (const [k, v] of Object.entries(n?.inputs || {})) {
    if (typeof v === 'string' && v.trim().length > 2 && TEXT_KEYS.has(k) && !out[k]) out[k] = v.trim();
  }
  return out;
}

/** What Qwen is told about a clip. info: { workflow, prompt, lyrics, tags, words, sound } */
export function describeClip(info = {}) {
  const lines = [];
  if (info.workflow) lines.push(`Made with: ${info.workflow}.`);
  if (info.prompt) lines.push(`Prompt / style tags: ${String(info.prompt).slice(0, 600)}`);
  if (info.lyrics && !/^\s*\[instrumental\]\s*$/i.test(info.lyrics)) lines.push(`Lyrics or spoken words: ${String(info.lyrics).slice(0, 900)}`);
  else if (info.lyrics) lines.push('It is instrumental (no singing).');
  if (info.words) lines.push(`Words heard in the clip: ${String(info.words).slice(0, 900)}`);
  const s = info.sound;
  if (s && !s.error) {
    const top = (a) => (a || []).map((x) => x[0]).join(', ');
    lines.push(`It sounds like (a rough guess): genre ${top(s.genre)}; mood ${top(s.mood)}; instruments ${top(s.instruments)}.`);
  }
  return lines.join('\n');
}

export function createCovers({
  dataDir, ffmpeg = 'ffmpeg', python = null, listenScript = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cover_listen.py'),
  outputDirOf = async () => null, history, qwen, getComfyUrl, copyOf = () => null, kid = null, log = () => {}, fetchImpl = fetch, run = execP,
  isSong = () => false, onTitled = () => {}, listen = null, paint = null, retryMs = 60000, offlineMs = 5 * 60000, enabled = true,
} = {}) {
  const dir = path.join(dataDir, 'covers');
  fs.mkdirSync(path.join(dir, 'tagged'), { recursive: true });
  const ffprobe = /ffmpeg(\.exe)?$/i.test(ffmpeg) ? ffmpeg.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace('ffmpeg', 'ffprobe')) : 'ffprobe';
  const settingsFile = path.join(dir, 'settings.json');
  let settings = { auto: true, older: true, since: Date.now() };
  try { settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) }; } catch { fs.writeFileSync(settingsFile, JSON.stringify(settings)); }
  const saveSettings = () => fs.writeFileSync(settingsFile, JSON.stringify(settings));
  const status = { busy: null, error: '' };
  const queue = [];           // { ref, waiters: [{ at, resolve, reject }] }: waiters = who asked for it by hand
  let current = null;         // the job being made
  const failed = new Map();   // tried and failed: id -> when it may be tried again by itself (Infinity: only when asked)
  const gaveUp = (k) => (failed.get(k) ?? 0) > Date.now();
  let working = false;

  const exists = (p) => { try { return fs.statSync(p).size > 0; } catch { return false; } };
  const id = (ref) => `${ref.type || 'output'}/${ref.subfolder || ''}/${ref.filename}`;
  const jobId = (j) => (j.nameOnly ? `name:${id(j.ref)}` : id(j.ref));
  const clean = (r) => ({ filename: String(r?.filename || ''), subfolder: String(r?.subfolder || ''), type: r?.type || 'output' });

  async function source(ref) {
    if (!ref || (ref.type || 'output') !== 'output' || !safeFileName(ref.filename) || !safeSubfolder(ref.subfolder ?? '')) return null;
    const out = await outputDirOf();
    if (!out) return null;
    const src = path.join(out, ...(ref.subfolder ? ref.subfolder.split('/') : []), ref.filename);
    for (const get of [() => src, () => copyOf(ref)]) {
      const p = get(); if (!p) continue;
      try { const st = await fs.promises.stat(p); if (st.isFile()) return { src: p, mtimeMs: st.mtimeMs }; } catch {}
    }
    return null;
  }
  const files = (key) => ({ jpg: path.join(dir, `${key}.jpg`), sm: path.join(dir, `${key}.sm.webp`), meta: path.join(dir, `${key}.json`), removed: path.join(dir, `${key}.removed`) });

  /** { key, jpg, sm, meta } when this clip has a cover, else null. */
  async function find(ref) {
    if (fileKind(ref) !== 'audio') return null;
    const s = await source(ref); if (!s) return null;
    const key = posterKey(ref, s.mtimeMs), f = files(key);
    return exists(f.jpg) ? { key, ...f, src: s.src, mtimeMs: s.mtimeMs, coverAt: fs.statSync(f.jpg).mtimeMs } : null;
  }

  // ---- 1. what the clip is ----------------------------------------------------------
  function entryFor(ref) {
    return (history.data?.entries || []).find((e) => [...(e.files || []), ...(e.images || [])].some((f) => f.filename === ref.filename && (f.subfolder || '') === (ref.subfolder || '')));
  }
  async function tagsOf(src) {
    try {
      const o = JSON.parse(await run(ffprobe, ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', src], 20000));
      const t = o.format?.tags || {}; const low = Object.fromEntries(Object.entries(t).map(([k, v]) => [k.toLowerCase(), v]));
      return { ...(low.prompt ? textsFromPrompt(low.prompt) : {}), title: low.title, comment: low.comment };
    } catch { return {}; }
  }
  async function listenTo(src) {
    if (listen) return listen(src);
    if (!python) throw err(503, "ComfyUI's Python was not found on the PC, so it cannot listen to clips");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cover-'));
    try {
      const w16 = path.join(tmp, '16.wav'), w48 = path.join(tmp, '48.wav');
      await run(ffmpeg, ['-v', 'error', '-y', '-t', '240', '-i', src, '-ac', '1', '-ar', '16000', w16], 120000);
      await run(ffmpeg, ['-v', 'error', '-y', '-t', '240', '-i', src, '-ac', '1', '-ar', '48000', w48], 120000);
      const out = await new Promise((resolve, reject) => {
        const p = spawn(python, ['-I', listenScript, w16, w48], { windowsHide: true, env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_SYMLINKS_WARNING: '1', TRANSFORMERS_VERBOSITY: 'error' } });
        let so = ''; const t = setTimeout(() => { p.kill(); reject(err(504, 'Listening took too long')); }, 400000);
        p.stdout.on('data', (d) => { so += d; }); p.on('error', reject);
        p.on('close', () => { clearTimeout(t); try { resolve(JSON.parse(so.trim().split('\n').pop())); } catch { reject(err(502, 'The listening step gave no answer')); } });
      });
      return out;
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  }
  /** -> { text, how } : what to tell Qwen. */
  async function gather(ref, src) {
    const e = entryFor(ref);
    const info = { workflow: e?.workflow ? String(e.workflow).replace(/^ai:/, '') : '', prompt: e?.prompt || '', lyrics: e?.params?.lyrics || '' };
    let how = e ? 'history' : '';
    if (!info.prompt && !info.lyrics) {
      const t = await tagsOf(src);
      info.prompt = t.tags || t.text || t.prompt || t.description || t.title || '';
      info.lyrics = t.lyrics || '';
      if (info.prompt || info.lyrics) how = 'file';
    }
    if (!info.prompt && !info.lyrics) {
      const l = await listenTo(src);
      info.words = l.words?.text || ''; info.sound = l.sound; how = 'listened';
    }
    return { text: describeClip(info), how, info };
  }

  // ---- 3. paint ---------------------------------------------------------------------
  const zImageGraph = (prompt, seed) => ({
    1: { class_type: 'UNETLoader', inputs: { unet_name: 'z_image_turbo_bf16.safetensors', weight_dtype: 'default' } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b.safetensors', type: 'lumina2', device: 'default' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
    4: { class_type: 'ModelSamplingAuraFlow', inputs: { shift: 3, sampling: 'flow', model: ['1', 0] } },
    5: { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['2', 0] } },
    6: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['5', 0] } },
    7: { class_type: 'EmptySD3LatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
    8: { class_type: 'KSampler', inputs: { seed, steps: 8, cfg: 1, sampler_name: 'res_multistep', scheduler: 'simple', denoise: 1, model: ['4', 0], positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0] } },
    9: { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } },
    10: { class_type: 'PreviewImage', inputs: { images: ['9', 0] } },
  });
  async function paintWithComfy(prompt) {
    const base = getComfyUrl();
    let r;
    try { r = await fetchImpl(`${base}/api/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: zImageGraph(prompt, Math.floor(Math.random() * 2 ** 40)), client_id: 'concept-cover' }), signal: AbortSignal.timeout(30000) }); } catch (e) { throw err(503, 'ComfyUI is not running'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.prompt_id) throw err(502, `ComfyUI refused the cover job: ${JSON.stringify(j.error || j).slice(0, 160)}`);
    for (let i = 0; i < 400; i++) {
      await wait(1500);
      const h = (await (await fetchImpl(`${base}/api/history/${j.prompt_id}`, { signal: AbortSignal.timeout(15000) })).json().catch(() => ({})))?.[j.prompt_id];
      if (!h) continue;
      if (h.status?.status_str === 'error') throw err(502, 'ComfyUI could not paint the cover');
      const im = Object.values(h.outputs || {}).flatMap((o) => o.images || [])[0];
      if (im) {
        const q = new URLSearchParams({ filename: im.filename, subfolder: im.subfolder || '', type: im.type || 'temp' });
        const v = await fetchImpl(`${base}/api/view?${q}`, { signal: AbortSignal.timeout(30000) });
        if (!v.ok) throw err(502, 'Could not read the painted cover');
        return Buffer.from(await v.arrayBuffer());
      }
      if (h.status?.completed) break;
    }
    throw err(504, 'The cover took too long');
  }

  // ---- keep ----------------------------------------------------------------------
  /** A picture file -> the 1024 square jpg + the 360 px tile (centre crop). */
  async function store(key, inputPath, meta) {
    const f = files(key), tmp = f.jpg + '.tmp.jpg';
    await run(ffmpeg, ['-v', 'error', '-y', '-i', inputPath, '-vf', 'scale=1024:1024:force_original_aspect_ratio=increase,crop=1024:1024', '-frames:v', '1', '-q:v', '3', tmp]);
    await fs.promises.rename(tmp, f.jpg);
    await run(ffmpeg, ['-v', 'error', '-y', '-i', f.jpg, '-vf', 'scale=360:360', '-frames:v', '1', '-c:v', 'libwebp', '-q:v', '72', f.sm]);
    fs.writeFileSync(f.meta, JSON.stringify({ at: Date.now(), ...meta }));
    try { fs.unlinkSync(f.removed); } catch {}
    for (const n of fs.readdirSync(path.join(dir, 'tagged'))) if (n.startsWith(key + '.')) { try { fs.unlinkSync(path.join(dir, 'tagged', n)); } catch {} }
  }

  /** The History entry when it is a song without a name, else null. */
  const nameless = (ref) => { const e = entryFor(ref); return e && !e.title && !e.autoTitle && isSong(e) ? e : null; };
  /** The names of the newest other songs, for Qwen to stay away from. */
  const namesInUse = () => [...new Set((history.data?.entries || []).slice(-400).map((e) => e.title || e.autoTitle).filter(Boolean))].slice(-40);
  async function keepTitle(e, title) { if (title && await history.setAutoTitle(e.id, title)) onTitled(e.id); }
  async function nameOne(ref) {
    const e = nameless(ref), s = e && await source(ref);
    if (!s) return;
    const g = await gather(ref, s.src);
    status.busy = { file: ref.filename, step: 'naming the song' };
    await keepTitle(e, (await qwen.nameSong({ text: g.text, avoid: namesInUse() })).title);
  }

  async function makeOne(ref) {
    const s = await source(ref);
    if (!s) throw err(404, 'The audio file is not on the PC');
    const key = posterKey(ref, s.mtimeMs);
    const g = await gather(ref, s.src);
    status.busy = { file: ref.filename, step: 'writing the picture prompt' };
    const e = nameless(ref);
    const q = await qwen.cover({ text: g.text, ...(e ? { title: true, avoid: namesInUse() } : {}) });
    if (e) await keepTitle(e, q.title); // before the painting: the name does not wait for the picture
    status.busy = { file: ref.filename, step: 'painting' };
    const buf = paint ? await paint(q.prompt) : await paintWithComfy(q.prompt);
    const tmp = path.join(os.tmpdir(), `cover-${key}.png`);
    fs.writeFileSync(tmp, buf);
    try { await store(key, tmp, { source: 'made', how: g.how, prompt: q.prompt }); } finally { try { fs.unlinkSync(tmp); } catch {} }
    return { key, prompt: q.prompt, how: g.how };
  }

  async function worker() {
    if (working) return; working = true;
    try {
      while (queue.length) {
        const job = current = queue.shift();
        status.busy = { file: job.ref.filename, step: 'reading the song' }; // from the start: never "nothing to do" while a song is in hand
        try { await (job.nameOnly ? nameOne : makeOne)(job.ref); status.error = ''; for (const w of job.waiters.splice(0)) w.resolve(); } catch (e) {
          // A busy GPU (a game, a long render) is not a failure: the song keeps its place until the GPU is free.
          if (e.code === 'busy') { queue.unshift(job); current = null; status.busy = { file: job.ref.filename, step: 'waiting for the GPU' }; tellWaiters(); await new Promise((r) => { setTimeout(r, retryMs).unref?.(); }); tellWaiters(); continue; }
          status.error = e.message; log(`covers: ${job.ref.filename}: ${e.message}`);
          // Ollama or ComfyUI not running is not the song's fault: tried again a few minutes later.
          failed.set(jobId(job), e.status === 503 ? Date.now() + offlineMs : Infinity);
          if (e.status === 503) kickLater();
          for (const w of job.waiters.splice(0)) w.reject(e);
        } finally { status.busy = null; current = null; }
      }
    } finally { working = false; status.busy = null; }
  }
  /** Whoever asked a minute ago hears that the GPU is busy; the song stays in the queue. */
  function tellWaiters() {
    for (const j of queue) j.waiters = j.waiters.filter((w) => Date.now() - w.at < retryMs || w.reject(err(409, 'The GPU is busy. The cover is made as soon as it is free.')));
  }
  /** Adds a song once. asked: someone waits for it -> a promise for when its cover is made. */
  function enqueue(ref, asked = false, nameOnly = false) {
    let job = [current, ...queue].find((j) => j && id(j.ref) === id(ref) && (nameOnly || !j.nameOnly));
    const fresh = !job;
    if (fresh) queue.push(job = { ref, nameOnly, waiters: [] });
    const p = asked ? new Promise((resolve, reject) => { job.waiters.push({ at: Date.now(), resolve, reject }); }) : null;
    if (fresh) worker();
    return p;
  }

  // ---- public ------------------------------------------------------------------------
  async function make(ref) {
    ref = clean(ref); if (fileKind(ref) !== 'audio') throw err(400, 'Only audio gets a cover');
    failed.delete(id(ref));
    await enqueue(ref, true);
    const c = await find(ref); return { ok: !!c };
  }
  async function remove(ref) {
    ref = clean(ref);
    const s = await source(ref); if (!s) return { ok: false };
    const key = posterKey(ref, s.mtimeMs), f = files(key);
    for (const p of [f.jpg, f.sm, f.meta]) { try { fs.unlinkSync(p); } catch {} }
    fs.writeFileSync(f.removed, '1'); // removed on purpose: never made again automatically
    for (const n of fs.readdirSync(path.join(dir, 'tagged'))) if (n.startsWith(key + '.')) { try { fs.unlinkSync(path.join(dir, 'tagged', n)); } catch {} }
    return { ok: true };
  }
  /** Use one of the app's pictures (Files) as the cover. */
  async function use(ref, pic) {
    ref = clean(ref); pic = clean(pic);
    const s = await source(ref), p = await source(pic);
    if (!s || !p || !/\.(png|jpe?g|webp|bmp)$/i.test(pic.filename)) throw err(404, 'Picture not found on the PC');
    await store(posterKey(ref, s.mtimeMs), p.src, { source: 'file', from: pic.filename });
    return { ok: true };
  }

  /** Is it OK to show this cover on a kid device? (the picture check; a cover never seen is checked first) */
  async function kidOk(c) {
    if (!kid?.scanPath) return false;
    const v = await kid.scanPath(c.jpg); // kept by the cover's own date and size, so a replaced cover is checked again
    return !!v.ok;
  }

  async function serve(req, res, ref, { size = 'sm', kidDevice = false, cacheable = true, hidden = null } = {}) {
    const c = await find(clean(ref));
    if (!c) return false;
    if (kidDevice && !(await kidOk(c))) { if (hidden) { hidden(res); return true; } res.writeHead(204, { 'Cache-Control': 'no-store' }); res.end(); return true; }
    const p = size === 'lg' ? c.jpg : (exists(c.sm) ? c.sm : c.jpg);
    const buf = await fs.promises.readFile(p);
    res.writeHead(200, { 'Content-Type': p.endsWith('.webp') ? 'image/webp' : 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': cacheable ? 'private, no-cache' : 'no-store', ETag: `"${path.basename(p)}-${buf.length}"` });
    res.end(req.method === 'HEAD' ? undefined : buf);
    return true;
  }

  /** The audio with its cover inside, for Download and Share. -> { path, name, type } or null (send the original). */
  async function tagged(ref, { kidDevice = false } = {}) {
    ref = clean(ref);
    const c = await find(ref); if (!c) return null;
    if (kidDevice && !(await kidOk(c))) return null; // Kid mode: a cover that fails the picture check is never put in a file
    const ext = path.extname(ref.filename).toLowerCase();
    if (!(ext in EMBED)) return null;
    const out = path.join(dir, 'tagged', `${c.key}${ext}`);
    if (!exists(out)) {
      const tmp = out + '.tmp' + ext;
      await run(ffmpeg, ['-v', 'error', '-y', '-i', c.src, '-i', c.jpg, '-map', '0:a', '-map', '1:v', '-c', 'copy', '-map_metadata', '0', ...EMBED[ext], '-disposition:v:0', 'attached_pic', '-metadata:s:v:0', 'title=Cover', '-metadata:s:v:0', 'comment=Cover (front)', tmp]);
      await fs.promises.rename(tmp, out);
    }
    return { path: out, name: ref.filename };
  }

  // ---- automatic: new audio -------------------------------------------------------------
  let kickTimer = null, laterTimer = null;
  function kickLater() { clearTimeout(laterTimer); laterTimer = setTimeout(kick, offlineMs + 1000); laterTimer.unref?.(); }
  async function scan() {
    if (!enabled) return;
    for (const e of [...(history.data?.entries || [])].reverse()) {
      if (!settings.older && (e.createdAt || 0) < settings.since) continue;
      for (const f of e.files || []) {
        const ref = clean(f);
        if (fileKind(ref) !== 'audio') continue;
        const named = !nameless(ref) || gaveUp(`name:${id(ref)}`);
        if (named && (!settings.auto || gaveUp(id(ref)))) continue;
        const s = await source(ref); if (!s) continue;
        const k = files(posterKey(ref, s.mtimeMs));
        if (settings.auto && !gaveUp(id(ref)) && !exists(k.jpg) && !exists(k.removed)) enqueue(ref);
        else if (!named) enqueue(ref, false, true);
      }
    }
  }
  function kick() { if (!enabled) return; clearTimeout(kickTimer); kickTimer = setTimeout(() => scan().catch((e) => log(`covers: ${e.message}`)), 1500); kickTimer.unref?.(); }

  return {
    find, make, remove, use, serve, tagged, kick, scan,
    settings: () => ({ auto: !!settings.auto }),
    setAuto(auto) { settings.auto = !!auto; if (settings.auto) settings.since = settings.since || Date.now(); saveSettings(); if (settings.auto) kick(); return { auto: settings.auto, older: !!settings.older }; },
    setOlder(older) { settings.older = !!older; saveSettings(); if (settings.auto && settings.older) kick(); return { auto: !!settings.auto, older: settings.older }; },
    status: () => ({ auto: !!settings.auto, older: !!settings.older, busy: status.busy, queued: queue.length, error: status.error }),
    close() { clearTimeout(kickTimer); clearTimeout(laterTimer); },
  };
}
