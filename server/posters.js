// posters.js - small premade thumbnails ("posters") for every result, so Files is
// fast the FIRST time too, not only after a phone has cached something.
// -----------------------------------------------------------------------------
// For each picture, video and audio file in History (ComfyUI's output folder) the
// PC makes, with ffmpeg, as soon as the result is recorded:
//   <key>.sm.webp  tile poster: shorter side 360 px (pictures and videos), or a
//                  waveform for audio;
//   <key>.lg.webp  videos only: a 1280 px frame, the video player's poster;
//   <key>.lq.jpg   a 24 px blur placeholder, sent inline with the History list.
// A video's frame comes from a quarter of the way in (ffmpeg's "thumbnail" filter
// picks the most typical of 30 frames there), so fade-ins never give a black tile.
// key = hash of type/subfolder/filename + the file's mtime, so a reused file name
// (ComfyUI restarts its counter) gets a new poster. Posters live in data/posters/
// (never in ComfyUI's folders); posters of files no longer in History are removed.
//
// GET /api/poster?filename&subfolder&type=output[&size=lg][&v] serves one (made on
// the spot if the background pass has not reached it yet), cached for a year by
// the phone: v (the job's id) changes when the file does. Pictures that cannot get
// a poster (no output folder known, ffmpeg missing) are redirected to ComfyUI's own
// /view preview, as before. A file gone from ComfyUI's folder gets its poster from its
// Drive copy. Otherwise videos and audio answer 204 (no poster) and the tile falls back to
// its old way (a frame read on the phone).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { safeFileName, safeSubfolder } from './outputs.js';
import { fileKind } from '../app/js/lib/outputs.js';

const IMAGE_EXT = /\.(png|jpe?g|webp|bmp|tiff?)$/i;
export const SM = 360, LG = 1280, LQ = 24;

/** 'image' | 'video' | 'audio' | '3d' (GLB, from a still) | null (no poster). */
export function posterKind(ref) {
  const k = fileKind(ref);
  if (k === '3d') return /\.(glb|gltf)$/i.test(ref.filename || '') ? '3d' : null;
  if (k === 'video' || k === 'audio') return /\.gif$/i.test(ref.filename || '') ? 'image' : k;
  return k === 'file' && IMAGE_EXT.test(ref?.filename || '') ? 'image' : null;
}

export const posterKey = (ref, mtimeMs) => crypto.createHash('sha1').update(`${ref.type || 'output'}/${ref.subfolder || ''}/${ref.filename}`).digest('hex').slice(0, 20) + '-' + Math.round(mtimeMs).toString(36);

const fitSm = `scale='if(gt(iw,ih),-2,min(${SM},iw))':'if(gt(iw,ih),min(${SM},ih),-2)'`;
const fitLg = `scale='if(gt(iw,ih),min(${LG},iw),-2)':'if(gt(iw,ih),-2,min(${LG},ih))'`;

/** ffmpeg arguments for one poster (exported for the tests). */
export function ffmpegArgs(kind, src, out, { size = 'sm', seek = 0 } = {}) {
  const head = ['-v', 'error', '-y'];
  const webp = (q) => ['-frames:v', '1', '-c:v', 'libwebp', '-q:v', String(q), out];
  if (size === 'lq') return [...head, '-i', src, '-vf', `scale=${LQ}:-2`, '-frames:v', '1', '-q:v', '6', out];
  if (kind === 'audio') return [...head, '-i', src, '-filter_complex', 'showwavespic=s=720x400:split_channels=0:scale=sqrt:colors=0xa89cff,pad=720:720:0:160:color=0x1e1f22', ...webp(75)];
  if (kind === 'video') return [...head, ...(seek > 0 ? ['-ss', seek.toFixed(2)] : []), '-i', src, '-vf', `thumbnail=30,${size === 'lg' ? fitLg : fitSm}`, ...webp(size === 'lg' ? 80 : 72)];
  return [...head, '-i', src, '-vf', fitSm, ...webp(72)];
}

const execP = (cmd, args, timeout = 60000) => new Promise((resolve, reject) => execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 << 20 }, (e, out, err) => (e ? reject(Object.assign(e, { stderr: String(err || '') })) : resolve(String(out)))));

export function createPosters({ dataDir, ffmpeg = 'ffmpeg', outputDirOf = async () => null, history, log = () => {}, run = execP, copyOf = () => null, concurrency = 2, rescanMs = 10 * 60e3 } = {}) {
  const dir = path.join(dataDir, 'posters');
  fs.mkdirSync(dir, { recursive: true });
  const ffprobe = /ffmpeg(\.exe)?$/i.test(ffmpeg) ? ffmpeg.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace('ffmpeg', 'ffprobe')) : 'ffprobe';
  const index = new Map(); // "type/sub/name" -> { key, lq (data URI) }
  const jobs = new Map();  // out path -> Promise
  const failed = new Set(); // file versions ffmpeg could not read: the background pass leaves them until the file changes
  const queue = []; let active = 0;
  const stats = { made: 0, failed: 0, served: 0, lastScanMs: 0 };
  let ffmpegOk = true;

  const entryOf = new Map(); // "type/sub/name" -> History id (a 3D model's still from the tagger)
  const id = (ref) => `${ref.type || 'output'}/${ref.subfolder || ''}/${ref.filename}`;
  const file = (key, size) => path.join(dir, `${key}.${size === 'lq' ? 'lq.jpg' : size + '.webp'}`);
  // 3D models: ffmpeg cannot draw a GLB, so their poster is made from a still the phone
  // rendered once (POST /api/poster, kept as <key>.still) or the tagger's still of it.
  const stillOf = (ref, key) => [path.join(dir, `${key}.still`), entryOf.has(id(ref)) && path.join(dataDir, 'previews', `${entryOf.get(id(ref))}.img`)].find((p) => p && exists(p)) || null;
  const exists = (p) => { try { return fs.statSync(p).size > 0; } catch { return false; } };

  /** The source file on disk and its mtime, or null (not ours / gone / folder unknown). */
  async function source(ref) {
    if (!ref || (ref.type || 'output') !== 'output' || !safeFileName(ref.filename) || !safeSubfolder(ref.subfolder ?? '')) return null;
    const out = await outputDirOf();
    if (!out) return null;
    const src = path.join(out, ...(ref.subfolder ? ref.subfolder.split('/') : []), ref.filename);
    for (const get of [() => src, () => copyOf(ref)]) { // gone from ComfyUI's folder: its Drive copy (vanished.js)
      const p = get(); if (!p) continue;
      try { const st = await fs.promises.stat(p); if (st.isFile()) return { src: p, mtimeMs: st.mtimeMs, size: st.size }; } catch {}
    }
    return null;
  }

  function pump() {
    while (active < concurrency && queue.length) {
      const j = queue.shift(); active++;
      j.fn().then(j.resolve, j.reject).finally(() => { active--; pump(); });
    }
  }
  function schedule(out, fn, urgent) {
    if (jobs.has(out)) {
      // Already waiting: a request for it moves it to the front.
      if (urgent) { const i = queue.findIndex((q) => q.out === out); if (i > 0) queue.unshift(...queue.splice(i, 1)); }
      return jobs.get(out);
    }
    const p = new Promise((resolve, reject) => { const j = { out, fn, resolve, reject }; if (urgent) queue.unshift(j); else queue.push(j); pump(); })
      .finally(() => jobs.delete(out));
    jobs.set(out, p);
    return p;
  }

  async function duration(src) {
    try { const d = Number((await run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', src], 20000)).trim()); return Number.isFinite(d) && d > 0 ? d : 0; } catch { return 0; }
  }

  async function make(kind, src, key, size) {
    const out = file(key, size);
    const tmp = out.replace(/(\.\w+)$/, '.tmp$1');
    let seek = 0;
    if (kind === 'video' && size !== 'lq') { const d = await duration(src); seek = d > 1 ? d * 0.25 : 0; }
    const input = size === 'lq' ? file(key, 'sm') : src;
    try {
      await run(ffmpeg, ffmpegArgs(kind, input, tmp, { size, seek }));
      if (!exists(tmp) && seek > 0) await run(ffmpeg, ffmpegArgs(kind, src, tmp, { size })); // a seek past the last frame: from the start
      await fs.promises.rename(tmp, out);
      stats.made++;
      return out;
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch {}
      stats.failed++;
      if (e.code === 'ENOENT' && e.syscall?.startsWith('spawn')) { ffmpegOk = false; log('posters: ffmpeg was not found; thumbnails come from ComfyUI as before'); }
      throw e;
    }
  }

  /**
   * Every poster this file should have (sm, lq, and lg for videos), made if missing.
   * Returns { key, kind } or null. urgent: a phone is waiting for it.
   */
  async function ensure(ref, { urgent = false, sizes } = {}) {
    const kind = posterKind(ref);
    if (!kind || !ffmpegOk) return null;
    const s = await source(ref);
    if (!s) return null;
    const key = posterKey(ref, s.mtimeMs);
    if (kind === '3d') { const st = stillOf(ref, key); if (!st) return null; s.src = st; }
    const tried = `${key}|${s.size}`;
    if (!urgent && failed.has(tried)) return { key, kind }; // a phone asking for it does try again
    const want = sizes || ['sm', 'lq', ...(kind === 'video' ? ['lg'] : [])];
    let made = false;
    try {
      for (const size of want) {
        if (size === 'lq' && !exists(file(key, 'sm'))) await schedule(file(key, 'sm'), () => make(kind, s.src, key, 'sm'), urgent);
        const out = file(key, size);
        if (!exists(out)) { await schedule(out, () => make(kind, s.src, key, size), urgent); made = true; }
      }
      failed.delete(tried);
    } catch (e) { if (ffmpegOk) failed.add(tried); throw Object.assign(e, { key }); }
    if (exists(file(key, 'lq'))) {
      const prev = index.get(id(ref));
      if (prev?.key !== key || made) index.set(id(ref), { key, lq: 'data:image/jpeg;base64,' + fs.readFileSync(file(key, 'lq')).toString('base64') });
    }
    return { key, kind };
  }

  /** Every output file History knows. */
  function refs() {
    const list = [];
    for (const e of history.data?.entries || []) for (const f of [...(e.images || []), ...(e.files || [])]) if (f?.filename && (f.type || 'output') === 'output' && posterKind(f)) { list.push(f); entryOf.set(id(f), e.id); }
    return list;
  }

  // The background pass: new results first (newest at the end of History), then the backfill.
  let scanning = null, again = false, lastFull = 0;
  async function scan({ full = false } = {}) {
    if (scanning) { again = true; return scanning; }
    scanning = (async () => {
      const t0 = Date.now();
      const all = refs().reverse(); // newest first
      const keep = new Set();
      for (const ref of all) {
        if (!full && index.has(id(ref))) { keep.add(index.get(id(ref)).key); continue; }
        try { const r = await ensure(ref); if (r) keep.add(r.key); } catch (e) { if (e.key) keep.add(e.key); log(`posters: ${ref.filename}: ${String(e.stderr || e.message).trim().split('\n')[0]}`); }
      }
      if (full && !history.locked && await outputDirOf()) { // locked: History is not empty, it could only not be read yet
        // Posters of files that left History (or were replaced): removed.
        for (const n of fs.readdirSync(dir)) { const k = n.split('.')[0]; if (!keep.has(k)) { try { fs.unlinkSync(path.join(dir, n)); } catch {} } }
        lastFull = Date.now();
      }
      stats.lastScanMs = Date.now() - t0;
    })().finally(() => { scanning = null; if (again) { again = false; scan(); } });
    return scanning;
  }

  let kickTimer = null;
  /** History changed (a result was recorded): make its posters now. */
  function kick() { clearTimeout(kickTimer); kickTimer = setTimeout(() => scan({ full: Date.now() - lastFull > rescanMs }).catch(() => {}), 400); kickTimer.unref?.(); }

  /** GET /api/poster. Batch 43: check(path) -> true when this poster file may be shown (Kid mode's picture
   *  check on the poster itself: a video's frame, a 3D still, a Drive copy's picture); false -> `hidden` (an SVG) instead. */
  async function serve(req, res, url, { cacheable = true, check = null, hidden = '' } = {}) {
    const q = url.searchParams;
    const ref = { filename: q.get('filename') || '', subfolder: q.get('subfolder') || '', type: q.get('type') || 'output' };
    const size = q.get('size') === 'lg' ? 'lg' : 'sm';
    const kind = posterKind(ref);
    let r = null;
    try { r = await ensure(ref, { urgent: true, sizes: size === 'lg' && kind === 'video' ? ['lg'] : ['sm'] }); } catch {}
    const p = r && file(r.key, size === 'lg' && kind === 'video' ? 'lg' : 'sm');
    if (!p || !exists(p)) {
      if (kind === 'image' && safeFileName(ref.filename) && safeSubfolder(ref.subfolder)) {
        const v = new URLSearchParams({ filename: ref.filename, subfolder: ref.subfolder, type: ref.type, preview: 'webp;70' });
        res.writeHead(302, { Location: `/comfy/view?${v}`, 'Cache-Control': 'no-store' }); res.end(); return;
      }
      res.writeHead(204, { 'Cache-Control': 'no-store', 'X-Poster': 'none' }); res.end(); return; // no poster: the tile uses the old way (204, so the browser logs no error)
    }
    if (r && !index.has(id(ref))) ensure(ref).catch(() => {}); // its other sizes in the background
    if (check && !(await check(p))) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'X-Kid-Mode': 'hidden' });
      res.end(req.method === 'HEAD' ? undefined : hidden); return;
    }
    const etag = `"${path.basename(p)}"`;
    const headers = {
      'Content-Type': 'image/webp', ETag: etag,
      // v (the job id) is in the URL, so the phone may keep it for good; without v it asks again (304).
      'Cache-Control': cacheable ? (q.get('v') ? 'private, max-age=31536000, immutable' : 'private, no-cache') : 'no-store',
      ...(cacheable ? { 'X-Poster-Cache': '1' } : {}),
    };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return; }
    const buf = await fs.promises.readFile(p);
    stats.served++;
    res.writeHead(200, { ...headers, 'Content-Length': buf.length });
    res.end(req.method === 'HEAD' ? undefined : buf);
  }

  /** POST /api/poster: a 3D model's still rendered on a phone (PNG/JPEG/WebP bytes). */
  async function saveStill(ref, buf) {
    if (posterKind(ref) !== '3d') throw Object.assign(new Error('Only 3D models take a still'), { status: 400 });
    if (!buf?.length || buf.length > 4 << 20) throw Object.assign(new Error('Bad still'), { status: 400 });
    const s = await source(ref);
    if (!s) return false; // not on the PC (or its folder unknown): nothing to keep
    const key = posterKey(ref, s.mtimeMs);
    await fs.promises.writeFile(path.join(dir, `${key}.still`), buf);
    for (const size of ['sm', 'lq']) { try { fs.unlinkSync(file(key, size)); } catch {} }
    failed.clear(); // the still it could not use is replaced
    return !!(await ensure(ref, { urgent: true }));
  }

  /** The blur placeholder (data URI) for a file, if its posters exist. */
  const lqip = (ref) => (ref ? index.get(id(ref))?.lq || null : null);

  const timer = setInterval(() => scan({ full: true }).catch(() => {}), rescanMs); timer.unref?.();
  return { ensure, scan, kick, serve, saveStill, lqip, stats, dir, close() { clearInterval(timer); clearTimeout(kickTimer); } };
}
