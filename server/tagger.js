// tagger.js - batch 9: History tags written in the background by a vision model
// (gemma3:4b in Ollama): genre, mood, palette, setting, lighting, medium.
// Batch 13: no plain color tags any more (the user does not search by color).
// Batch 23: a one-line caption too, so Files can be searched by what is in the
// picture ("red car", "night street").
// Batch 36: Qwen 4 (config qwenModel, thinking low; it replaced Gemma), unloaded after
// every item. Videos are tagged from a grid of frames across the whole clip, so they
// also get motion and camera tags ("walking", "toward-camera", "slow-push-in").
// -----------------------------------------------------------------------------
// The owner games on this PC with ComfyUI open, so tagging must never cause frame
// stutter. The rules, checked every `intervalMs` (20 s) BETWEEN items:
//   - ComfyUI has anything running or queued       -> paused
//   - GPU utilisation above `busyPercent` (30 %)   -> paused, and the model is
//     unloaded at once (a game ...); the quiet clock restarts. (This PC's
//     desktop alone sits around 10 %; games run far above 30 %.)
//   - only after `quietMs` (3 min) of a quiet GPU is ONE item tagged, then the
//     loop waits for the next tick and checks again.
// The tagger's own inference is never sampled (samples are taken only between
// items), and the model is unloaded after each item (keep_alive 0) so its VRAM goes
// back at once. One item takes a few seconds on the GPU.
//
// What gets tagged: every History entry that is done and not deleted - pictures
// from ComfyUI's /view; 3D models and videos from a preview still the app
// uploads (POST /api/history/:id/preview, data/previews/<id>.img: the 3D tile
// still / batch 36: a grid of frames from the whole video, marked by <id>.clip; a video
// tagged earlier from its first frame is tagged again once the app sends its grid).
// Audio is not tagged (it is found by prompt).
// Settings (on / off) live in data/tagger.json.
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import { parseJson, THINK } from './qwen.js';

export const TAG_GROUPS = ['genre', 'mood', 'palette', 'setting', 'lighting', 'medium', 'motion', 'camera'];
/** Batch 36: only videos get these (from the frame grid). */
export const CLIP_GROUPS = ['motion', 'camera'];
const LIMITS = { genre: 3, mood: 3, palette: 2, setting: 2, lighting: 2, medium: 1, motion: 3, camera: 2 };
const MAX_FAILS = 3;

export const TAG_PROMPT = [
  'Tag this picture for a searchable image library.',
  'Answer with JSON only. Every tag is lower case, one or two words joined by a hyphen.',
  'genre: 1-3 (e.g. sci-fi, fantasy, sports, architecture, portrait, product, nature, abstract).',
  'mood: 1-3 (e.g. epic, calm, moody, playful, dramatic, eerie).',
  'palette: 1-2 color schemes (e.g. cool-blues, warm-earth-tones, neon, monochrome, pastel, high-contrast).',
  'setting: 1-2 (e.g. interior, city-street, stadium, forest, space, studio).',
  'lighting: 1-2 (e.g. neon-lit, golden-hour, studio, overcast, night, dramatic).',
  'medium: exactly 1 of photograph, 3d-render, digital-paint, illustration, cartoon, pixel-art, sketch, mixed-media.',
  'caption: one plain sentence of at most 20 words saying what is in the picture (subject, setting, style).',
  'Answer with JSON {"genre": [], "mood": [], "palette": [], "setting": [], "lighting": [], "medium": [], "caption": "..."} only.',
].join('\n');

/** Batch 36: a video, seen as a grid of frames in time order. */
export const CLIP_PROMPT = [
  'Tag this video clip for a searchable library. The picture is a grid of frames from the clip, in time order left to right, top to bottom.',
  'Answer with JSON only. Every tag is lower case, one or two words joined by a hyphen.',
  'genre: 1-3 (e.g. sci-fi, fantasy, sports, architecture, portrait, product, nature, abstract).',
  'mood: 1-3 (e.g. epic, calm, moody, playful, dramatic, eerie).',
  'palette: 1-2 color schemes (e.g. cool-blues, warm-earth-tones, neon, monochrome, pastel, high-contrast).',
  'setting: 1-2 (e.g. interior, city-street, warehouse, forest, space, studio).',
  'lighting: 1-2 (e.g. neon-lit, golden-hour, god-rays, overcast, night, dramatic).',
  'medium: exactly 1 of photograph, 3d-render, digital-paint, illustration, cartoon, pixel-art, sketch, mixed-media.',
  'motion: 1-3 what moves and how (e.g. walking, running, toward-camera, away, turning, flying, waves, still).',
  'camera: 1-2 how the camera moves (e.g. static, slow-push-in, pull-out, pan-left, pan-right, orbit, tracking, handheld).',
  'caption: one plain sentence of at most 25 words saying what happens in the clip, including how the camera moves.',
  'Answer with JSON {"genre": [], "mood": [], "palette": [], "setting": [], "lighting": [], "medium": [], "motion": [], "camera": [], "caption": "..."} only.',
].join('\n');

export const TAG_SCHEMA = {
  type: 'object',
  properties: { ...Object.fromEntries(TAG_GROUPS.map((g) => [g, { type: 'array', items: { type: 'string' } }])), caption: { type: 'string' } },
  required: [...TAG_GROUPS.filter((g) => !CLIP_GROUPS.includes(g)), 'caption'],
};

/** Model answer -> clean tags: lower case, hyphenated, short, no repeats, capped per group. */
export function normalizeTags(raw) {
  let o = raw;
  if (typeof raw === 'string') o = parseJson(raw);
  if (!o || typeof o !== 'object') return null;
  const out = {};
  for (const g of TAG_GROUPS) {
    const list = Array.isArray(o[g]) ? o[g] : typeof o[g] === 'string' ? [o[g]] : [];
    const seen = new Set();
    out[g] = list.map((t) => String(t).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, ''))
      .filter((t) => t && t.length <= 24 && !seen.has(t) && seen.add(t)).slice(0, LIMITS[g]);
  }
  // batch 23: the caption, one short line of plain text
  const cap = typeof o.caption === 'string' ? o.caption.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  if (cap) out.caption = cap;
  return TAG_GROUPS.some((g) => out[g].length) ? out : null;
}

/**
 * What the tagger looks at for an entry: { kind: 'image', image } | { kind: 'preview', clip? } | null.
 * hasClip: batch 36, the preview is a grid of frames from the whole video; a video tagged
 * earlier from its first frame (no tags.clip) is tagged again from it.
 */
export function tagSource(e, hasPreview, hasClip = false) {
  if (!e || (e.tagFails || 0) >= MAX_FAILS) return null;
  if (e.status === 'error' || e.status === 'cancelled') return null;
  const f = e.files?.[0];
  const k = e.images?.length ? 'image' : !f ? '' : f.kind || (/\.(glb|gltf)$/i.test(f.filename) ? '3d' : /\.(mp4|webm|mov|mkv|gif)$/i.test(f.filename) ? 'video' : /\.(wav|mp3|flac|ogg|m4a|opus)$/i.test(f.filename) ? 'audio' : '');
  if (e.tags) return k === 'video' && hasClip && !e.tags.clip ? { kind: 'preview', clip: true } : null;
  if (k === 'image') return { kind: 'image', image: e.images[0] };
  if (k === 'video' && hasClip) return { kind: 'preview', clip: true };
  if (k === '3d' || k === 'video') return hasPreview ? { kind: 'preview' } : null;
  return null;
}

/** Entries that can be tagged at all (pictures, 3D, video; not audio). */
export function taggable(e) {
  if (e.images?.length) return true;
  const f = e.files?.[0];
  return !!f && !/\.(wav|mp3|flac|ogg|m4a|opus)$/i.test(f.filename) && f.kind !== 'audio';
}

/** nvidia-smi GPU utilisation in % (first GPU), or null when it can't be read. */
export async function readGpuUtil(run) {
  try { const n = Number(String(await run()).split(/\r?\n/)[0].trim()); return Number.isFinite(n) ? n : null; } catch { return null; }
}

/** Nothing answered at that address (switched off, model not there), as opposed to: this picture did not work. */
export function unreachable(e) {
  const code = e?.cause?.code || e?.code || '';
  return !!e?.away || /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT/.test(`${code} ${e?.message || ''}`) || (!code && e?.message === 'fetch failed');
}

export function createTagger({ history, dataDir, getComfyUrl, getOllamaUrl, gpuUtil, model = 'qwen4:35b-a3b', intervalMs = 20000, quietMs = 180000, busyPercent = 30, blocked = () => null, keepAlive = 0, fetchImpl = fetch, now = () => Date.now(), log = () => {} }) {
  const settingsFile = path.join(dataDir, 'tagger.json');
  const previewsDir = path.join(dataDir, 'previews');
  let saved = {}; // { enabled, retried }: retried = the skipped ones got their second chance (start())
  try { saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) || {}; } catch {}
  let enabled = saved.enabled !== false;
  const state = { status: enabled ? 'waiting' : 'off', reason: '', quietSince: null, lastTagAt: null, running: false };
  let timer = null, awayLogged = '';

  const previewFile = (id) => path.join(previewsDir, `${id}.img`);
  const clipFile = (id) => path.join(previewsDir, `${id}.clip`);
  const hasPreview = (id) => /^[\w-]+$/.test(id) && fs.existsSync(previewFile(id));
  /** Batch 36: the preview is a grid of frames from the whole video. */
  const hasClip = (id) => hasPreview(id) && fs.existsSync(clipFile(id));

  async function savePreview(id, buf, { clip = false } = {}) {
    if (!/^[\w-]+$/.test(id) || !history.get(id)) { const e = new Error('No such entry'); e.status = 404; throw e; }
    await fs.promises.mkdir(previewsDir, { recursive: true });
    await fs.promises.writeFile(previewFile(id), buf);
    if (clip) await fs.promises.writeFile(clipFile(id), '1'); else await fs.promises.rm(clipFile(id), { force: true });
    return { ok: true };
  }
  async function dropPreviews(ids) { for (const id of ids) if (/^[\w-]+$/.test(id)) { await fs.promises.rm(previewFile(id), { force: true }); await fs.promises.rm(clipFile(id), { force: true }); } }

  function counts() {
    const all = history.data.entries.filter((e) => e.status !== 'error' && e.status !== 'cancelled' && (e.images?.length || e.files?.length) && taggable(e));
    return { tagged: all.filter((e) => e.tags).length, total: all.length };
  }
  const next = () => history.data.entries.slice().reverse().map((e) => ({ e, src: tagSource(e, hasPreview(e.id), hasClip(e.id)) })).find((x) => x.src);

  function status() { return { enabled, status: state.status, reason: state.reason, model, ...counts() }; }

  async function saveSettings(patch) {
    saved = { ...saved, ...patch };
    await fs.promises.mkdir(dataDir, { recursive: true });
    await fs.promises.writeFile(settingsFile, JSON.stringify(saved, null, 1));
  }
  async function setEnabled(on) {
    enabled = !!on;
    await saveSettings({ enabled });
    state.status = enabled ? 'waiting' : 'off'; state.reason = ''; state.quietSince = null;
    if (!enabled) unload();
    return status();
  }

  async function comfyBusy() {
    try {
      const q = await (await fetchImpl(getComfyUrl() + '/api/queue', { signal: AbortSignal.timeout(3000) })).json();
      return (q.queue_running?.length || 0) + (q.queue_pending?.length || 0) > 0;
    } catch { return true; } // ComfyUI unreachable: don't guess, wait
  }

  function unload() {
    fetchImpl(getOllamaUrl() + '/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, keep_alive: 0 }), signal: AbortSignal.timeout(4000) })
      .then((r) => r.arrayBuffer()).catch(() => {});
  }

  async function imageBytes(e, src) {
    if (src.kind === 'preview') return fs.promises.readFile(previewFile(e.id));
    const i = src.image;
    const q = new URLSearchParams({ filename: i.filename, subfolder: i.subfolder || '', type: i.type || 'output' });
    const r = await fetchImpl(`${getComfyUrl()}/api/view?${q}`, { signal: AbortSignal.timeout(30000) }).catch((x) => { throw Object.assign(x, { comfy: true }); });
    if (!r.ok) throw Object.assign(new Error(`ComfyUI /view ${r.status}`), { gone: r.status === 404 });
    return Buffer.from(await r.arrayBuffer());
  }

  async function tagOne(e, src) {
    const bytes = await imageBytes(e, src);
    // Batch 36: thinking low (no `format`: with thinking it loops on Qwen 4); the JSON is parsed from the answer.
    const r = await fetchImpl(getOllamaUrl() + '/api/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(180000),
      body: JSON.stringify({ model, prompt: src.clip ? CLIP_PROMPT : TAG_PROMPT, images: [bytes.toString('base64')], think: THINK.tags, stream: false, keep_alive: keepAlive, options: { temperature: 0, num_ctx: 8192, num_predict: 3072 } }),
    });
    if (!r.ok) throw Object.assign(new Error(`Ollama ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`), { away: r.status === 404 || r.status === 503 }); // 404: the model is not pulled
    const tags = normalizeTags((await r.json()).response);
    if (!tags) throw new Error('the model gave no usable tags');
    if (!src.clip) for (const g of CLIP_GROUPS) delete tags[g];
    return src.clip ? { ...tags, clip: true } : tags;
  }

  /** One check (and at most one item tagged). Returns the status. */
  async function tick() {
    if (state.running) return status();
    state.running = true;
    try {
      if (!enabled) { state.status = 'off'; state.reason = ''; return status(); }
      const item = next();
      if (!item) { state.status = 'done'; state.reason = ''; return status(); }
      // Batch 41: a LoRA is training: Qwen must stay off the GPU (it slowed Klein training 3x). Unload it if it came back.
      const why = blocked();
      if (why) { unload(); state.status = 'paused'; state.reason = why; state.quietSince = null; return status(); }
      if (await comfyBusy()) { state.status = 'paused'; state.reason = 'ComfyUI is working'; state.quietSince = null; return status(); }
      const util = await gpuUtil();
      if (util !== null && util > busyPercent) {
        if (state.status === 'tagging' || state.quietSince !== null) unload();
        state.status = 'paused'; state.reason = 'another program is using the GPU'; state.quietSince = null;
        return status();
      }
      const t = now();
      state.quietSince ??= t;
      if (t - state.quietSince < quietMs) { state.status = 'waiting'; state.reason = 'waiting for the GPU to stay quiet'; return status(); }
      state.status = 'tagging'; state.reason = '';
      try {
        const tags = await tagOne(item.e, item.src);
        await history.setTags(item.e.id, { ...tags, model, at: now() });
        state.lastTagAt = now(); awayLogged = '';
      } catch (err) {
        // Ollama (or ComfyUI) switched off says nothing about the picture: wait, and count no failure.
        const away = unreachable(err);
        if (!away || awayLogged !== err.message) log('tagger:', item.e.id, err.message);
        awayLogged = away ? err.message : '';
        if (!away) await history.tagFailed(item.e.id, err.gone ? MAX_FAILS : 1);
        if (away || /ollama|fetch failed|timeout/i.test(err.message)) { state.status = 'paused'; state.reason = `${err.comfy ? 'ComfyUI' : 'Ollama'} is not answering`; state.quietSince = null; return status(); }
      }
      state.status = next() ? 'tagging' : 'done';
      return status();
    } finally { state.running = false; }
  }

  /** Once: pictures skipped for good while a switched-off Ollama still counted as their failure get another try. */
  async function retrySkipped() {
    if (saved.retried || history.locked) return;
    await history.clearTagFails();
    await saveSettings({ retried: true });
  }
  function start() { if (!timer) { retrySkipped().catch((e) => log('tagger:', e.message)); timer = setInterval(() => tick().catch(() => {}), intervalMs); timer.unref?.(); } }
  function stop() { clearInterval(timer); timer = null; }

  return { tick, start, stop, status, setEnabled, savePreview, dropPreviews, hasPreview, hasClip };
}
