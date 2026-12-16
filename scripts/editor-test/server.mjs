// Step 0 of the video editor: a throwaway server for the tablet playback test. It
// is separate from the app (which stays as it is) and listens on this PC only;
// `tailscale serve --https=8443` makes it reachable from the tablets.
//   node scripts/editor-test/server.mjs [port]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MEDIA = path.resolve(HERE, '../..', 'data', 'editor-test');
const RESULTS = path.join(MEDIA, 'results.jsonl');
const PORT = Number(process.argv[2]) || 3111;
const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.mp4': 'video/mp4', '.m4a': 'audio/mp4', '.jpg': 'image/jpeg' };

function send(req, res, file, cache) {
  let stat;
  try { stat = fs.statSync(file); } catch { res.writeHead(404).end(); return; }
  const head = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': cache, 'Accept-Ranges': 'bytes' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let start = 0, end = stat.size - 1, status = 200;
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
    else start = Math.max(0, stat.size - Number(m[2]));
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end(); return; }
    status = 206; head['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
  }
  head['Content-Length'] = end - start + 1;
  res.writeHead(status, head);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
}

http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (req.method === 'POST' && pathname === '/results') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try {
        fs.appendFileSync(RESULTS, JSON.stringify({ at: new Date().toISOString(), ...JSON.parse(body) }) + '\n');
        res.writeHead(204).end();
      } catch { res.writeHead(400).end(); }
    });
    return;
  }
  if (pathname === '/') return send(req, res, path.join(HERE, 'index.html'), 'no-store');
  const name = pathname.slice('/media/'.length);
  if (pathname.startsWith('/media/') && /^[\w.-]+\.(mp4|m4a|jpg|json)$/.test(name)) {
    return send(req, res, path.join(MEDIA, name), name.endsWith('.json') ? 'no-store' : 'max-age=3600');
  }
  res.writeHead(404).end();
}).listen(PORT, '127.0.0.1', () => console.log(`editor test on http://127.0.0.1:${PORT}`));
