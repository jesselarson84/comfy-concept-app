// model-lite.js - a light copy of each 3D result (GLB), so the 3D viewer opens fast
// the FIRST time too, not only after a phone has kept a file.
// -----------------------------------------------------------------------------
// Pixal3D / TRELLIS.2 / Hunyuan3D models are 15-50 MB: about half raw vertex data
// and half PNG textures. As soon as a model is recorded the PC makes, once:
//   <key>.glb.gz the same mesh, every vertex kept (no simplifying), stored with
//               meshopt compression (EXT_meshopt_compression + KHR_mesh_quantization:
//               positions to 1/16000 of the model's size, invisible on screen),
//               and its textures as WebP, longest side at most 2048 px (ffmpeg).
// Kept gzipped (sent as Content-Encoding: gzip). Usually 5-10x smaller than the original. Copies live in data/model-lite/ (never in ComfyUI's folders);
// copies of files no longer in History are removed. key = posterKey (file + mtime).
//
// GET /api/model?filename&subfolder&type=output[&v] serves the copy (made on the spot
// if the background pass has not reached it yet); the phone keeps it for good when v
// is given (the service worker's model cache). When no copy can be made (folder
// unknown, a broken file) it redirects to ComfyUI's /view, the original, as before.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { posterKey } from './posters.js';
import { safeFileName, safeSubfolder } from './outputs.js';

export const MAX_TEX = 2048;
const isGlb = (ref) => /\.glb$/i.test(ref?.filename || '');

const execP = (cmd, args, timeout = 120000) => new Promise((resolve, reject) => execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 << 20 }, (e, out, err) => (e ? reject(Object.assign(e, { stderr: String(err || '') })) : resolve(String(out)))));

/** ffmpeg arguments: one texture to WebP, longest side at most MAX_TEX (exported for the tests). */
export function textureArgs(src, out, { max = MAX_TEX, lossless = false } = {}) {
  const fit = `scale='if(gt(iw,ih),min(${max},iw),-2)':'if(gt(iw,ih),-2,min(${max},ih))':flags=lanczos`;
  return ['-v', 'error', '-y', '-i', src, '-vf', fit, '-frames:v', '1', '-c:v', 'libwebp', ...(lossless ? ['-lossless', '1'] : ['-q:v', '88']), out];
}

let lib = null;
const loadLib = () => (lib ||= Promise.all([
  import('@gltf-transform/core'), import('@gltf-transform/extensions'), import('@gltf-transform/functions'), import('meshoptimizer'),
]).then(([core, ext, fn, mo]) => ({ core, ext, fn, MeshoptEncoder: mo.MeshoptEncoder }))
  .catch((e) => { lib = null; throw e; }));

/** Original GLB bytes -> light GLB bytes. Throws on a file it cannot read. */
export async function lighten(buf, { ffmpeg = 'ffmpeg', run = execP, tmpDir = os.tmpdir() } = {}) {
  const { core, ext, fn, MeshoptEncoder } = await loadLib();
  await MeshoptEncoder.ready;
  const quiet = new core.Logger(core.Logger.Verbosity.SILENT);
  const io = new core.NodeIO().setLogger(quiet).registerExtensions(ext.ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const doc = (await io.readBinary(new Uint8Array(buf))).setLogger(quiet);
  // Textures: PNG -> WebP at most MAX_TEX px. A texture ffmpeg cannot read stays as it is.
  const textures = doc.getRoot().listTextures();
  if (textures.length) {
    doc.createExtension(ext.EXTTextureWebP).setRequired(true);
    const base = path.join(tmpDir, `glb-lite-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
    let n = 0;
    for (const t of textures) {
      const img = t.getImage();
      if (!img?.length || t.getMimeType() === 'image/webp') continue;
      const src = `${base}-${n}.${t.getMimeType() === 'image/jpeg' ? 'jpg' : 'png'}`, out = `${base}-${n++}.webp`;
      try {
        await fs.promises.writeFile(src, img);
        await run(ffmpeg, textureArgs(src, out));
        const webp = await fs.promises.readFile(out);
        if (webp.length) t.setImage(new Uint8Array(webp)).setMimeType('image/webp').setURI(t.getURI().replace(/\.\w+$/, '.webp'));
      } catch {} finally {
        for (const p of [src, out]) fs.promises.unlink(p).catch(() => {});
      }
    }
  }
  // Geometry: every vertex kept, stored compactly. meshopt() quantizes (KHR_mesh_quantization)
  // and compresses (EXT_meshopt_compression); three.js decodes both.
  await doc.transform(fn.dedup(), fn.prune(), fn.meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  return Buffer.from(await io.writeBinary(doc));
}

export function createModelLite({ dataDir, ffmpeg = 'ffmpeg', outputDirOf = async () => null, history, log = () => {}, copyOf = () => null, make = lighten, rescanMs = 10 * 60e3 } = {}) {
  const dir = path.join(dataDir, 'model-lite');
  fs.mkdirSync(dir, { recursive: true });
  const jobs = new Map(); // key -> Promise<path|null>
  const failed = new Set(); // keys that could not be made (not tried again until the file changes)
  const stats = { made: 0, failed: 0, served: 0, savedBytes: 0 };
  const file = (key) => path.join(dir, `${key}.glb.gz`);
  const gzip = promisify(zlib.gzip);
  const exists = (p) => { try { return fs.statSync(p).size > 0; } catch { return false; } };

  async function source(ref) {
    if (!isGlb(ref) || (ref.type || 'output') !== 'output' || !safeFileName(ref.filename) || !safeSubfolder(ref.subfolder ?? '')) return null;
    const out = await outputDirOf();
    if (!out) return null;
    const src = path.join(out, ...(ref.subfolder ? ref.subfolder.split('/') : []), ref.filename);
    for (const p of [src, copyOf(ref)]) {
      if (!p) continue;
      try { const st = await fs.promises.stat(p); if (st.isFile()) return { src: p, mtimeMs: st.mtimeMs, size: st.size }; } catch {}
    }
    return null;
  }

  // One at a time: a big model takes a few seconds of CPU and some memory.
  let chain = Promise.resolve();
  /** The light copy's path (made if missing), or null. */
  async function ensure(ref) {
    const s = await source(ref);
    if (!s) return null;
    const key = posterKey(ref, s.mtimeMs);
    if (exists(file(key))) return { key, path: file(key) };
    if (failed.has(key)) return null;
    if (!jobs.has(key)) {
      const p = (chain = chain.then(async () => {
        if (exists(file(key))) return file(key);
        const t0 = Date.now();
        try {
          const out = await make(await fs.promises.readFile(s.src), { ffmpeg });
          const tmp = file(key) + '.tmp';
          await fs.promises.writeFile(tmp, await gzip(out, { level: 6 }));
          await fs.promises.rename(tmp, file(key));
          stats.made++; stats.savedBytes += Math.max(0, s.size - out.length);
          log(`model-lite: ${ref.filename} ${(s.size / 1e6).toFixed(1)} MB -> ${(out.length / 1e6).toFixed(1)} MB (${Date.now() - t0} ms)`);
          return file(key);
        } catch (e) {
          failed.add(key); stats.failed++;
          log(`model-lite: ${ref.filename}: ${String(e.message).split('\n')[0]}`);
          return null;
        }
      })).finally(() => jobs.delete(key));
      jobs.set(key, p);
    }
    const p = await jobs.get(key);
    return p ? { key, path: p } : null;
  }

  function refs() {
    const list = [];
    for (const e of history.data?.entries || []) for (const f of e.files || []) if (isGlb(f) && (f.type || 'output') === 'output') list.push(f);
    return list;
  }

  let scanning = null, again = false, lastFull = 0;
  async function scan({ full = false } = {}) {
    if (scanning) { again = true; return scanning; }
    scanning = (async () => {
      const keep = new Set();
      for (const ref of refs().reverse()) { // newest first
        try { const r = await ensure(ref); if (r) keep.add(r.key); } catch {}
      }
      if (full && !history.locked && await outputDirOf()) { // locked: see posters.js
        for (const n of fs.readdirSync(dir)) { if (!keep.has(n.split('.')[0])) { try { fs.unlinkSync(path.join(dir, n)); } catch {} } }
        lastFull = Date.now();
      }
    })().finally(() => { scanning = null; if (again) { again = false; scan(); } });
    return scanning;
  }
  let kickTimer = null;
  function kick() { clearTimeout(kickTimer); kickTimer = setTimeout(() => scan({ full: Date.now() - lastFull > rescanMs }).catch(() => {}), 1500); kickTimer.unref?.(); }

  /** GET /api/model */
  async function serve(req, res, url, { cacheable = true } = {}) {
    const q = url.searchParams;
    const ref = { filename: q.get('filename') || '', subfolder: q.get('subfolder') || '', type: q.get('type') || 'output' };
    let r = null;
    try { r = await ensure(ref); } catch {}
    if (!r) {
      if (safeFileName(ref.filename) && safeSubfolder(ref.subfolder)) {
        const v = new URLSearchParams({ filename: ref.filename, subfolder: ref.subfolder, type: ref.type });
        res.writeHead(302, { Location: `/comfy/view?${v}`, 'Cache-Control': 'no-store' }); res.end(); return;
      }
      res.writeHead(404, { 'Cache-Control': 'no-store' }); res.end(); return;
    }
    const etag = `"${r.key}"`;
    const headers = {
      'Content-Type': 'model/gltf-binary', ETag: etag,
      'Cache-Control': cacheable ? (q.get('v') ? 'private, max-age=31536000, immutable' : 'private, no-cache') : 'no-store',
      ...(cacheable ? { 'X-Model-Cache': '1' } : {}),
    };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return; }
    stats.served++;
    headers.Vary = 'Accept-Encoding';
    if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      const st = await fs.promises.stat(r.path);
      res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': st.size });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(r.path).pipe(res);
      return;
    }
    const raw = zlib.gunzipSync(await fs.promises.readFile(r.path)); // a client without gzip (rare)
    res.writeHead(200, { ...headers, 'Content-Length': raw.length });
    res.end(req.method === 'HEAD' ? undefined : raw);
  }

  const timer = setInterval(() => scan({ full: true }).catch(() => {}), rescanMs); timer.unref?.();
  return { ensure, scan, kick, serve, stats, dir, close() { clearInterval(timer); clearTimeout(kickTimer); } };
}
