// static.js - serves the /app folder (the PWA). No caching headers for the
// service worker itself, so updates are picked up.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// Text files (JS, CSS, HTML ...) go out gzipped when the browser accepts it: three.js
// (2 MB, the 3D viewer) is ~450 KB that way. Zipped once per file version, kept in memory.
const ZIP = /\.(html|js|mjs|css|json|webmanifest|svg)$/i;
const zipped = new Map(); // file -> { mtimeMs, size, gz }
function gzipOf(file, stat) {
  const z = zipped.get(file);
  if (z && z.mtimeMs === stat.mtimeMs && z.size === stat.size) return z.gz;
  const gz = zlib.gzipSync(fs.readFileSync(file), { level: 6 });
  zipped.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, gz });
  return gz;
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.apk': 'application/vnd.android.package-archive',
};

export function serveStatic(root, req, res) {
  const url = new URL(req.url, 'http://x');
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }).end('{"error":"Bad URL"}'); return true; } // Batch 42
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.resolve(root, '.' + rel);
  if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return true; }
  let stat;
  try { stat = fs.statSync(file); } catch { return false; }
  if (!stat.isFile()) return false;
  // Not changed since the phone got it: 304, so opening the app does not download it all again.
  const etag = `W/"${stat.size.toString(36)}-${Math.round(stat.mtimeMs).toString(36)}"`;
  const fresh = { ETag: etag, 'Cache-Control': 'no-cache', ...(ZIP.test(file) ? { Vary: 'Accept-Encoding' } : {}) }; // sw.js handles offline shell caching
  if (String(req.headers['if-none-match'] || '').split(',').some((t) => t.trim() === etag)) { res.writeHead(304, fresh).end(); return true; }
  const gz = ZIP.test(file) && stat.size > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '') ? gzipOf(file, stat) : null;
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
    'Content-Length': gz ? gz.length : stat.size,
    ...(gz ? { 'Content-Encoding': 'gzip' } : {}),
    ...fresh,
    // The Android app (app/download/*.apk, git-ignored): a named file download.
    ...(path.extname(file) === '.apk' ? { 'Content-Disposition': `attachment; filename="${path.basename(file)}"` } : {}),
  });
  if (req.method === 'HEAD') { res.end(); return true; }
  if (gz) { res.end(gz); return true; }
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res); // Batch 42
  return true;
}
