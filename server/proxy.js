// proxy.js - reverse proxy: /comfy/* on this server -> COMFY_URL/*.
// -----------------------------------------------------------------------------
// WHY a proxy:
//  * ComfyUI stays bound to 127.0.0.1 and is never exposed. The phone only
//    ever talks to this app (through Tailscale HTTPS), and this app talks to
//    ComfyUI over localhost on the same PC. So no --listen flag is needed.
//  * Same origin: the PWA, the API and ComfyUI all live under one https
//    origin, so no CORS and the websocket works through `tailscale serve`.
//
// ORIGIN REWRITE: recent ComfyUI versions reject (403) requests whose Origin
// header does not match their Host (protection against random web pages
// poking a localhost ComfyUI). Through a proxy the browser's Origin is
// "https://pc.tailnet.ts.net" while ComfyUI's host is 127.0.0.1:8188, so we
// rewrite Host and Origin to ComfyUI's own address. That is safe here because
// only requests that already reached this app (inside your tailnet) are sent.
//
// THE COMFYUI PAGE (batch 4): with opts.injectHtml, the one HTML page ComfyUI
// serves at /comfy/ gets that snippet (a <link> + <script> of this app) added
// before </head>: it hides the Agent button and Agent error toasts and lets the
// page know it runs inside the app's node view (app/js/comfy-tweaks.js). Only
// that response is buffered: it is asked for uncompressed, any gzip / br /
// deflate answer is decoded anyway, Content-Length is recomputed. Every other
// response streams through untouched. If anything about it is unexpected
// (not HTML, no </head>, decoding fails, too big) the page goes out unmodified.
// opts.frameable: X-Frame-Options / CSP frame-ancestors from ComfyUI are
// relaxed to same-origin, so the app can show ComfyUI in an iframe.
//
// WEBSOCKET: a ws connection starts as an HTTP GET with "Upgrade: websocket".
// We forward that request, and when ComfyUI answers "101 Switching Protocols"
// we just splice the two raw TCP sockets together. Frames pass through
// untouched, so no websocket library is needed.
// -----------------------------------------------------------------------------
import http from 'node:http';
import { Transform } from 'node:stream';
import https from 'node:https';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

// opts.label names the upstream in the 502 error ("ComfyUI" or "Ollama").
// opts.idleMs: an upstream request that sends nothing for this long is dropped
// (0 = never; long enough for ComfyUI-Manager installs that answer only at the end).
export function createComfyProxy(getTarget, prefix = '/comfy', { label = 'ComfyUI', idleMs = 10 * 60e3, injectHtml = null, frameable = false, optimize = false } = {}) {
  const cache = createCompressCache();
  function buildOptions(req, keepUpgrade) {
    const target = new URL(getTarget());
    const path = apiPath(req.url.slice(prefix.length) || '/');
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (!keepUpgrade && HOP.has(k)) continue;
      headers[k] = v;
    }
    headers.host = target.host;
    if (headers.origin) headers.origin = target.origin;
    if (headers.referer) {
      try { const r = new URL(headers.referer); headers.referer = target.origin + (r.pathname.startsWith(prefix) ? r.pathname.slice(prefix.length) : r.pathname) + r.search; } catch { delete headers.referer; }
    }
    // Cookies for this app are not ComfyUI's business.
    delete headers.cookie;
    return { target, options: { protocol: target.protocol, hostname: target.hostname, port: target.port, method: req.method, path: path.startsWith('/') ? path : '/' + path, headers } };
  }

  function web(req, res) {
    const { target, options } = buildOptions(req, false);
    const lib = target.protocol === 'https:' ? https : http;
    let upRes = null;
    const page = !!injectHtml && (req.method === 'GET' || req.method === 'HEAD') && isPagePath(options.path);
    if (page) options.headers['accept-encoding'] = 'identity';
    // Batch 40: static-ish GETs are compressed here (and kept, keyed by ETag) and get browser cache headers.
    const clientEnc = optimize && !page && req.method === 'GET' && !req.headers.range && isStaticish(options.path) ? pickEncoding(req.headers['accept-encoding']) : null;
    const cachePolicy = optimize && req.method === 'GET' ? cachePolicyFor(options.path) : null;
    if (clientEnc) options.headers['accept-encoding'] = 'identity';
    const up = lib.request(options, (r) => {
      upRes = r;
      // ComfyUI went away half way through a file: cut the phone's answer too (pipe() leaves it open for good).
      upRes.on('error', () => res.destroy());
      upRes.on('close', () => { if (!upRes.complete) res.destroy(); });
      const headers = {};
      for (const [k, v] of Object.entries(upRes.headers)) if (!HOP.has(k)) headers[k] = v;
      // A redirect to "/x" from ComfyUI must become "/comfy/x" for the browser.
      if (headers.location && headers.location.startsWith('/')) headers.location = prefix + headers.location;
      if (frameable) allowSameOriginFrame(headers);
      // An SVG result opened on its own is a page that can run scripts in the app's origin: sandboxed (an <img> of it is not affected).
      if (isViewPath(options.path) && /^image\/svg/i.test(headers['content-type'] || '')) headers['content-security-policy'] = [headers['content-security-policy'], 'sandbox'].filter(Boolean).join(', ');
      // ComfyUI's /view sends ETag + Last-Modified but no Cache-Control, so browsers
      // keep files for a guessed while and a reused file name shows the old picture.
      // no-cache: always ask again (a cheap 304 when the file is unchanged).
      if (isViewPath(options.path) && !headers['cache-control']) headers['cache-control'] = 'no-cache';
      if (cachePolicy && upRes.statusCode === 200 && (!headers['cache-control'] || /no-store|no-cache/i.test(headers['cache-control']))) headers['cache-control'] = cachePolicy;
      if (clientEnc && upRes.statusCode === 200 && !headers['content-encoding'] && COMPRESSIBLE.test(headers['content-type'] || '') && !upRes.headers['content-range']) return sendCompressed(req, res, upRes, headers, clientEnc, options.path, cache);
      if (page && req.method === 'GET' && upRes.statusCode === 200 && /text\/html/i.test(headers['content-type'] || '')) return sendInjected(upRes, res, headers, injectHtml);
      res.writeHead(upRes.statusCode, headers);
      upRes.pipe(res);
    });
    // The phone went away (app switched, screen off, tab closed, viewer closed
    // half way through a big .glb): drop the upstream request too. Without this
    // ComfyUI keeps streaming the file into a dead pipe and keeps it open, and
    // on Windows an open file cannot be deleted (EBUSY) until that ends.
    res.on('close', () => {
      if (res.writableFinished) return;
      upRes?.destroy();
      up.destroy();
    });
    // Nothing from ComfyUI for idleMs: give up instead of holding the socket forever.
    if (idleMs > 0) up.setTimeout(idleMs, () => up.destroy(Object.assign(new Error(`no answer for ${Math.round(idleMs / 1000)} s`), { code: 'ETIMEDOUT' })));
    up.on('error', (err) => {
      if (res.destroyed) return;
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
      else return res.destroy(); // half-sent body: cut it so the browser sees an error, not a short file
      res.end(JSON.stringify({ error: `${label} unreachable`, detail: err.message, [label === 'ComfyUI' ? 'comfyUrl' : 'url']: getTarget() }));
    });
    req.pipe(up);
  }

  function upgrade(req, socket, head, { dropBinary = false } = {}) {
    // Batch 42: the client socket needs an 'error' listener from the start (a reset before ComfyUI's 101 killed node).
    socket.on('error', () => socket.destroy());
    const { target, options } = buildOptions(req, true);
    const lib = target.protocol === 'https:' ? https : http;
    const up = lib.request(options);
    socket.on('close', () => up.destroy());
    up.on('upgrade', (upRes, upSocket, upHead) => {
      upSocket.on('error', () => upSocket.destroy());
      if (socket.destroyed) return upSocket.destroy();
      // Relay ComfyUI's 101 response line + headers verbatim to the browser.
      let head101 = `HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage}\r\n`;
      for (let i = 0; i < upRes.rawHeaders.length; i += 2) head101 += `${upRes.rawHeaders[i]}: ${upRes.rawHeaders[i + 1]}\r\n`;
      socket.write(head101 + '\r\n');
      // Batch 43: ComfyUI's first bytes (read with its 101) go back into the stream, so they pass the kid filter too.
      if (upHead?.length) upSocket.unshift(upHead);
      if (head?.length) upSocket.write(head);
      // Kid devices: ComfyUI's live preview frames (binary) are pictures nobody has checked, so they are not relayed.
      (dropBinary ? upSocket.pipe(binaryFrameDropper()) : upSocket).pipe(socket);
      socket.pipe(upSocket);
      const done = () => { socket.destroy(); upSocket.destroy(); };
      upSocket.on('error', done); socket.on('error', done);
      upSocket.on('close', done); socket.on('close', done);
    });
    up.on('response', (upRes) => {
      // ComfyUI refused the upgrade (e.g. 403). Pass the status on and close.
      socket.end(`HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage}\r\nConnection: close\r\n\r\n`);
    });
    up.on('error', () => socket.destroyed || socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n'));
    up.end();
  }

  return { web, upgrade };
}

/** Transform for server->client websocket data: drops binary messages (opcode 2 and their continuation frames), keeps text, ping, close. */
export function binaryFrameDropper() {
  let buf = Buffer.alloc(0);
  let dropping = false; // inside a fragmented binary message
  return new Transform({
    transform(chunk, _enc, cb) {
      buf = Buffer.concat([buf, chunk]);
      const out = [];
      for (;;) {
        if (buf.length < 2) break;
        const fin = !!(buf[0] & 0x80); const op = buf[0] & 0x0f;
        let len = buf[1] & 0x7f; let off = 2;
        if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) break; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf[1] & 0x80) off += 4; // server frames are unmasked; be safe
        if (buf.length < off + len) break;
        const frame = buf.subarray(0, off + len);
        buf = buf.subarray(off + len);
        const binary = op === 2 || (op === 0 && dropping);
        if (op === 2) dropping = !fin; else if (op === 0 && dropping && fin) dropping = false;
        if (!binary) out.push(frame);
      }
      cb(null, out.length ? Buffer.concat(out) : undefined);
    },
  });
}

/**
 * COMFY-639: ComfyUI 0.50 answers its old addresses ("/prompt") with a warning and will remove them; the same routes
 * live under "/api". The app and saved links keep using /comfy/prompt, /comfy/view, ...: they are passed on as
 * /api/... here. ComfyUI's page, its files (/assets, /extensions/<file>) and the websocket stay where they are.
 */
const API_ROUTES = /^\/(?:(?:prompt|queue|interrupt|free|history|jobs|view|view_metadata|upload|object_info|models|embeddings|system_stats|features|default_workflow|users|v2|userdata|settings|folder_paths|workflow_templates|i18n|global_subgraphs|experiment|node_replacements|concept)(?:[/?]|$)|extensions(?:\?|$))/;
export function apiPath(p) { return API_ROUTES.test(p) ? `/api${p}` : p; }

/** "/", "/index.html" (with or without a query): ComfyUI's one HTML page. */
export function isPagePath(p) { return /^\/(index\.html)?(\?.*)?$/.test(p); }

/** "/view?..." (ComfyUI's file endpoint, also /api/view). */
export function isViewPath(p) { return /^\/(api\/)?view(\?|$)/.test(p); }

/** X-Frame-Options DENY -> SAMEORIGIN; CSP frame-ancestors -> 'self'. */
export function allowSameOriginFrame(headers) {
  if (headers['x-frame-options']) headers['x-frame-options'] = 'SAMEORIGIN';
  const csp = headers['content-security-policy'];
  if (typeof csp === 'string' && /frame-ancestors/i.test(csp)) headers['content-security-policy'] = csp.replace(/frame-ancestors[^;]*/i, "frame-ancestors 'self'");
  return headers;
}

const MAX_PAGE = 8 * 1024 * 1024;

/** Insert the snippet before </head> (else after <body...>); null when there is no place for it. */
export function injectIntoHtml(html, snippet) {
  if (html.includes('data-concept-tweaks')) return html; // already there
  const i = html.search(/<\/head\s*>/i);
  if (i >= 0) return html.slice(0, i) + snippet + html.slice(i);
  const b = /<body[^>]*>/i.exec(html);
  if (b) return html.slice(0, b.index + b[0].length) + snippet + html.slice(b.index + b[0].length);
  return null;
}

function decode(buf, enc) {
  const e = String(enc || 'identity').trim().toLowerCase();
  if (e === 'identity' || e === '') return buf;
  if (e === 'gzip' || e === 'x-gzip') return zlib.gunzipSync(buf);
  if (e === 'br') return zlib.brotliDecompressSync(buf);
  if (e === 'deflate') { try { return zlib.inflateSync(buf); } catch { return zlib.inflateRawSync(buf); } }
  throw new Error(`unknown content-encoding ${e}`);
}

function sendInjected(upRes, res, headers, snippet) {
  const chunks = [];
  let size = 0, passthrough = false;
  upRes.on('data', (c) => {
    if (passthrough) { res.write(c); return; }
    chunks.push(c); size += c.length;
    if (size > MAX_PAGE) { // not the small page we expect: stream it on unmodified
      passthrough = true;
      res.writeHead(upRes.statusCode, headers);
      for (const x of chunks.splice(0)) res.write(x);
    }
  });
  upRes.on('end', () => {
    if (res.destroyed) return;
    if (passthrough) return res.end();
    const raw = Buffer.concat(chunks);
    let out = null;
    try {
      const html = injectIntoHtml(decode(raw, headers['content-encoding']).toString('utf8'), snippet);
      if (html !== null) out = Buffer.from(html, 'utf8');
    } catch { out = null; }
    if (!out) { res.writeHead(upRes.statusCode, headers); return res.end(raw); } // fail open: exactly as ComfyUI sent it
    const h = { ...headers };
    delete h['content-encoding']; delete h.etag; delete h['last-modified'];
    h['content-length'] = out.length;
    h['cache-control'] = 'no-cache';
    res.writeHead(upRes.statusCode, h);
    res.end(out);
  });
}

// ---- Batch 40: compression + cache headers for ComfyUI's big static answers ------------------------
// ComfyUI sends its ~350 frontend scripts, object_info and extension scripts uncompressed with
// cache-control: no-store, so opening the node view downloaded ~20 MB every time. Here, on GET:
//  * gzip / brotli (what the browser accepts) for text-like answers, kept in memory keyed by
//    encoding + path + ETag, so the PC compresses each file once;
//  * /assets/* and /api/global_subgraphs/<hash> (hashed, never change) -> immutable for a year;
//  * extension scripts, object_info, other scripts -> no-cache + ETag (a cheap 304 next time).
const COMPRESSIBLE = /(javascript|ecmascript|json|css|html|xml|svg|text\/)/i;
const MAX_COMPRESS = 32 * 1024 * 1024;

/** Paths worth compressing (static-ish, not live job data). */
export function isStaticish(p) {
  const path = String(p).split('?')[0];
  return /^\/(api\/)?(object_info|global_subgraphs|extensions|i18n|templates|embeddings)(\/|$)/.test(path)
    || /^\/(assets|scripts|extensions|docs)\//.test(path)
    || /\.(js|mjs|css|json|html|svg|map)$/i.test(path);
}
/** Cache-Control for such paths, or null (leave ComfyUI's). */
export function cachePolicyFor(p) {
  const path = String(p).split('?')[0];
  if (/^\/assets\//.test(path) || /^\/api\/global_subgraphs\/[^/]+$/.test(path)) return 'public, max-age=31536000, immutable';
  if (/^\/(api\/)?(object_info|extensions)(\/|$)/.test(path) || /^\/(extensions|scripts)\//.test(path) || /^\/api\/global_subgraphs\/?$/.test(path)) return 'no-cache';
  return null;
}
/** 'br' | 'gzip' | null from an Accept-Encoding header. */
export function pickEncoding(h) {
  const s = String(h || '').toLowerCase();
  const ok = (e) => new RegExp(`(^|[,\\s])${e}\\s*(;\\s*q=(?!0(\\.0*)?\\b)[0-9.]+)?\\s*(,|$)`).test(s);
  if (ok('br')) return 'br';
  if (ok('gzip')) return 'gzip';
  return null;
}
export function createCompressCache(maxBytes = 96 * 1024 * 1024) {
  const map = new Map(); // key -> Buffer (insertion order = LRU order)
  const pending = new Map();
  let bytes = 0;
  async function get(key, raw, enc) {
    const hit = map.get(key);
    if (hit) { map.delete(key); map.set(key, hit); return hit; }
    if (pending.has(key)) return pending.get(key);
    const p = new Promise((resolve, reject) => {
      const cb = (e, out) => (e ? reject(e) : resolve(out));
      if (enc === 'br') zlib.brotliCompress(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }, cb);
      else zlib.gzip(raw, { level: 6 }, cb);
    }).then((out) => {
      pending.delete(key);
      if (out.length <= maxBytes / 4) { map.set(key, out); bytes += out.length; while (bytes > maxBytes && map.size > 1) { const k = map.keys().next().value; bytes -= map.get(k).length; map.delete(k); } }
      return out;
    }, (e) => { pending.delete(key); throw e; });
    pending.set(key, p);
    return p;
  }
  return { get, size: () => bytes };
}

function sendCompressed(req, res, upRes, headers, enc, path, cache) {
  const chunks = [];
  let size = 0, passthrough = false;
  upRes.on('data', (c) => {
    if (passthrough) { res.write(c); return; }
    chunks.push(c); size += c.length;
    if (size > MAX_COMPRESS) { passthrough = true; res.writeHead(upRes.statusCode, headers); for (const x of chunks.splice(0)) res.write(x); }
  });
  upRes.on('end', async () => {
    if (res.destroyed) return;
    if (passthrough) return res.end();
    const raw = Buffer.concat(chunks);
    const h = { ...headers };
    let etag = h.etag;
    if (!etag) { etag = `"${crypto.createHash('sha1').update(raw).digest('base64url').slice(0, 20)}"`; h.etag = etag; delete h['last-modified']; }
    h.vary = [h.vary, 'Accept-Encoding'].filter(Boolean).join(', ');
    const inm = String(req.headers['if-none-match'] || '');
    if (inm && inm.split(',').some((t) => t.trim().replace(/^W\//, '') === etag.replace(/^W\//, ''))) { delete h['content-length']; delete h['content-type']; res.writeHead(304, h); return res.end(); }
    let out = raw, usedEnc = null;
    if (raw.length >= 512) {
      try { out = await cache.get(`${enc}|${path}|${etag}`, raw, enc); usedEnc = enc; } catch { out = raw; }
    }
    if (usedEnc) h['content-encoding'] = usedEnc;
    h['content-length'] = out.length;
    res.writeHead(upRes.statusCode, h);
    res.end(out);
  });
}
