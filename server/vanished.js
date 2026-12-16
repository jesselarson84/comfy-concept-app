// vanished.js - results whose file left ComfyUI's output folder outside the app
// (deleted in ComfyUI's own window, by hand, ...).
// -----------------------------------------------------------------------------
//   Drive copy still there  ->  the app shows and plays the Drive copy (serveCopy)
//   no copy anywhere        ->  the entry leaves History (vanishedEntries)
//
// Only the filed copy the filer made (entry.filed[key], s "ok") counts as a copy.
// Nothing is decided while Drive is offline, while a project folder is lost, or
// for an entry younger than minAgeMs (its file may still be on its way).
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import { safeFileName, safeSubfolder } from './outputs.js';

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const keyOf = (f) => `${f.subfolder || ''}/${f.filename}`;

/** Where ComfyUI keeps this output, or null when the name is not a plain one. */
export function localPath(outputDir, f) {
  if (!outputDir || !f || !safeFileName(f.filename)) return null;
  const sub = String(f.subfolder ?? '');
  if (!safeSubfolder(sub) || sub.split('/').some((s) => s === '.' || s === '..')) return null;
  return path.join(outputDir, ...(sub ? sub.split('/') : []), f.filename);
}

/** Path of the Drive copy of this output (subfolder + filename), or null. */
export function driveCopyOf(history, filer, f) {
  const key = keyOf(f);
  for (const e of history.data.entries) {
    const rec = e.filed?.[key];
    if (!rec || rec.s !== 'ok') continue;
    const p = filer.pathOf(rec);
    if (p && isFile(p)) return p;
  }
  return null;
}

/**
 * Ids of History entries none of whose saved results exists anywhere any more:
 * not in ComfyUI's output folder, and no Drive copy.
 */
export function vanishedEntries({ history, filer, projects, outputDir, now = Date.now(), minAgeMs = 30 * 60000, holds = () => false }) {
  if (!outputDir || !projects.available()) return [];
  try { if (!fs.statSync(outputDir).isDirectory()) return []; } catch { return []; }
  const out = [];
  for (const e of history.data.entries) {
    if (holds(e)) continue;
    if (!(now - (Number(e.createdAt) || now) >= minAgeMs)) continue;
    const files = [...(e.images || []), ...(e.files || [])].filter(Boolean);
    // Only entries made of saved results: a preview (temp) or an entry without files is left alone.
    if (!files.length || files.some((f) => (f.type || 'output') !== 'output')) continue;
    let gone = true;
    for (const f of files) {
      const local = localPath(outputDir, f);
      if (!local || isFile(local)) { gone = false; break; }
      const rec = e.filed?.[keyOf(f)];
      if (rec?.s === 'ok') {
        const p = filer.pathOf(rec);
        if (!p || isFile(p)) { gone = false; break; } // lost project folder: unknown, keep it
      }
    }
    if (gone) out.push(e.id);
  }
  return out;
}

const TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.glb': 'model/gltf-binary' };

/** Serves a file with byte ranges (iPhone Safari needs them to play a video). */
export function serveCopy(req, res, file) {
  let size;
  try { size = fs.statSync(file).size; } catch { return false; }
  const head = { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', 'X-Served-From': 'drive' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
  let start = 0, end = size - 1, status = 200;
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(Number(m[2]), size - 1); }
    else start = Math.max(0, size - Number(m[2]));
    if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return true; }
    status = 206; head['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  head['Content-Length'] = end - start + 1;
  res.writeHead(status, head);
  if (req.method === 'HEAD' || size === 0) { res.end(); return true; }
  fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  return true;
}
