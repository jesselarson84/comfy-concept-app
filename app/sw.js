// sw.js - service worker. Caches ONLY the app shell (HTML/CSS/JS/icons) so the
// app opens instantly and installs as a PWA. Images, /api, /comfy and /share
// go to the network - they live on the PC (COMFY-630: with kept copies for when it is away, see DATA and KEPT). The vendored
// three.js (/vendor/, only used by the 3D viewer) is part of the shell, so a kept
// 3D model also opens while the PC is away.
// Bump VERSION when you change app files so phones pick up the new shell.
const VERSION = 'shell-v139'; // Tatami, Kandinsky, MiniMax Music 3, ComfyUI's /api addresses, a run goes again after its memory error (COMFY-635 to 640)
// Premade thumbnails (/api/poster?...&v=, server/posters.js): kept in their own cache,
// which outlives shell updates. A URL with v never changes, so it is served from here
// with no network round trip at all. Only posters the server marks X-Poster-Cache
// (never on a Kid mode device) are kept.
const POSTERS = 'posters-v1', POSTER_MAX = 4000;
// 3D results' light copies (/api/model?...&v=, server/model-lite.js): kept the same way, in
// their own cache (a few MB each, so only the newest MODEL_MAX). The vendored libraries under
// /vendor/ (three.js, the meshopt decoder) never change for a given shell: served from the
// cache first, so the 3D viewer never waits for 2 MB of three.js after the first time.
const MODELS = 'models-v1', MODEL_MAX = 40;
// Batch 43: the video editor's downloaded clips (ui/editor/media-store.js) are kept for next time, so an
// app update must not delete them (only a switch to Kid mode clears them, lib/thumb-cache.js).
const EDITOR_MEDIA = 'editor-media-v1';
// COMFY-630: what the app shows while the PC is away. DATA: the last answer of each list (LISTS).
// KEPT: whole results, put there by the page (lib/keep-files.js) and asked for as /kept?... only while
// the PC is away. A switch to Kid mode empties both (lib/thumb-cache.js KID_CACHES).
const DATA = 'data-v1', KEPT = 'kept-v1';
const LISTS = /^\/api\/(config|workflows|history|projects|projects\/folders|folders|editor\/edits|kidsafe|claude|qwen|schedule|loras|loras\/prefs|tagger|cover\/status|memory\/settings|lora-builds|builds3d|notion|train)$/;
const SHELL = [
  '/', '/index.html', '/styles.css', '/icons.css', '/editor.css', '/editor-icons.css',
  '/shell.css', '/js/ui/shell.js', '/js/lib/sections.js', '/music.css', '/js/ui/music-view.js', '/js/ui/music-bar.js', '/js/lib/songs.js', '/js/lib/cover-colors.js', '/js/lib/run-phase.js', '/board.css', '/notion.css', '/js/ui/notion-lists.js', '/js/lib/notion-rows.js', '/js/ui/project-board.js', '/js/ui/section-recent.js', '/js/lib/board.js', '/js/ui/layers.js', '/js/ui/focus.js', '/js/lib/markdown.js', '/js/lib/real-tap.js', '/js/ui/editor/aspect-picker.js', '/js/lib/edit-model.js', '/js/ui/editor/edits-view.js', '/js/ui/editor/editor.js', '/js/ui/editor/editor-api.js', '/js/ui/editor/media-store.js', '/js/ui/editor/stage.js', '/js/ui/editor/timeline.js', '/js/ui/editor/title-draw.js', '/fonts/inter-latin-normal.woff2', '/manifest.webmanifest',
  '/js/main.js', '/js/api.js', '/js/comfy-client.js', '/js/job-queue.js',
  '/js/lib/workflow-detect.js', '/js/lib/workflow-inject.js', '/js/lib/aspect.js', '/js/lib/resolution.js', '/js/lib/seed.js',
  '/js/native.js',
  '/js/lib/presets.js', '/js/lib/song-words.js', '/js/lib/memory-slip.js', '/js/lib/preset-about.js', '/js/lib/outputs.js', '/js/lib/legacy-presets.js', '/js/lib/preset-choice.js',
  '/js/lib/run-lock.js', '/js/ui/form-lock.js', '/js/lib/conn-banner.js', '/js/lib/setting-info.js', '/js/ui/info-tip.js', '/js/ui/viewport.js', '/js/ui/node-view.js', '/js/lib/memory-options.js', '/js/lib/mask-paint.js', '/js/ui/mask-editor.js', '/js/ui/corner-editor.js',
  '/js/lib/thumb-cache.js', '/js/lib/pc.js', '/js/lib/keep-files.js', '/js/ui/model-thumbs.js', '/js/lib/glb.js', '/js/lib/touch-pivot.js',
  '/js/ui/workflow-picker.js', '/js/ui/file-inputs.js', '/js/ui/drive-folder.js', '/js/lib/history-filter.js', '/js/ui/action-menu.js',
  '/js/ui/dropdown.js', '/js/ui/save-preset.js', '/js/ui/import-sheet.js', '/js/lib/recorder.js',
  '/js/ui/overlay.js', '/js/ui/model-viewer.js', '/js/ui/audio-player.js', '/js/ui/video-player.js', '/js/ui/file-sheet.js', '/js/ui/output-picker.js', '/js/ui/preset-chooser.js',
  '/js/ui/claude.js', '/js/ui/qwen.js', '/js/ui/comfy-launch.js', '/js/ui/settings-sheet.js', '/js/ui/kid-mode.js', '/js/lib/speech.js',
  '/js/ui/lora-picker.js', '/js/ui/lora-manager.js', '/js/lib/loras.js', '/js/lib/lora-info.js', '/js/ui/lora-info-card.js', // batch 29, 45
  '/js/ui/lora-builder.js', '/js/lib/lora-build.js', '/js/lib/lora-build-help.js', '/js/lib/pic-check.js', // batch 41, 49, 54
  '/js/ui/retake.js', '/js/lib/retake.js', // COMFY-620
  '/js/ui/builds3d.js', '/js/ui/model-stage.js', '/js/lib/build3d.js', // COMFY-617
  '/js/ui/swipe-nav.js', '/js/ui/dom.js', '/js/ui/prompt-panel.js', '/js/ui/reference.js', '/js/ui/thumbs.js', '/js/ui/viewer.js', '/js/ui/history-view.js', '/js/ui/projects.js', '/js/ui/pc-card.js', '/js/ui/batch-sheet.js',
  '/vendor/three/three.module.js', '/vendor/three/three.core.js', '/vendor/three/addons/loaders/GLTFLoader.js', '/vendor/three/addons/controls/OrbitControls.js', '/vendor/three/addons/utils/BufferGeometryUtils.js', '/vendor/three/addons/utils/SkeletonUtils.js', '/vendor/meshopt/meshopt_decoder.js',
  '/icons/icon-192.png', '/icons/icon-512.png', '/icons/maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== POSTERS && k !== MODELS && k !== EDITOR_MEDIA && k !== DATA && k !== KEPT).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Not ours to cache: other origins, non-GET (incl. the POST /share from the
  // share sheet - the server handles it), API, ComfyUI proxy.
  if (url.origin !== location.origin || e.request.method !== 'GET') return;
  // /download/ (the Android APK): Chrome on Android leaves a download that went
  // through the service worker hanging at 100%, so the browser fetches it itself.
  if (url.pathname === '/api/poster' && url.searchParams.has('v')) { e.respondWith(poster(e.request)); return; }
  if (url.pathname === '/api/model' && url.searchParams.has('v')) { e.respondWith(keep(e.request, MODELS, 'X-Model-Cache', MODEL_MAX)); return; }
  if (url.pathname === '/kept') { e.respondWith(keptFile(e.request, url)); return; }
  if (url.pathname === '/api/cover' && url.searchParams.get('v')) { e.respondWith(fetch(e.request).then((r) => (gone(r) ? Promise.reject(new Error('away')) : r)).catch(async (err) => (await keptCopy(url)) || Promise.reject(err))); return; }
  if (LISTS.test(url.pathname)) {
    // ?live=1 (lib/pc.js): is the PC there? An answer ends the time the kept copies answer.
    if (url.searchParams.has('live')) e.respondWith(fetch(e.request).then((r) => { if (!gone(r)) { awayUntil = 0; if (stick.src === 'cache') stick.src = ''; } return r; }));
    else e.respondWith(list(e, url));
    return;
  }
  if (/^\/(api|comfy|share|download)(\/|$)/.test(url.pathname)) return;
  if (url.pathname.startsWith('/vendor/')) {
    e.respondWith(caches.open(VERSION).then(async (c) => (await c.match(e.request)) || fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; })));
    return;
  }
  if (e.request.mode === 'navigate') {
    // Network first for the page itself, cached shell when offline or too slow (batch 42: 3 s).
    e.respondWith(networkFirst(e.request, { fallback: '/index.html' }));
    return;
  }
  // Shell files: network first (fresh code while developing), cache fallback (batch 42: after 3 s).
  e.respondWith(networkFirst(e.request, { store: (r) => {
    if (r.ok && (SHELL.includes(url.pathname) || url.pathname.startsWith('/vendor/'))) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
  } }));
});

/**
 * Batch 42: network first, but a PC that sleeps while the network is up used to leave a blank page for
 * tens of seconds. The network gets NET_WAIT_MS; if it loses (or fails) the cached copy answers. A late
 * network answer still updates the cache (store). With nothing cached it keeps waiting for the network.
 */
const NET_WAIT_MS = 3000;
// Batch 43: one page load must not mix old cached modules with new ones from the network (an old
// main.js next to a new viewer.js can leave a blank app until reload). The page itself (navigate)
// decides, and that source sticks for STICK_MS: after a cache fallback the shell files come from
// the cache too, and after a network answer a slow file waits for the network instead of falling
// back to the cache (only a network that fails outright still falls back to it).
const STICK_MS = 30000;
let stick = { src: '', at: 0 };
const stuck = () => (Date.now() - stick.at < STICK_MS ? stick.src : '');
const mark = (src) => { stick = { src, at: Date.now() }; };
function networkFirst(req, { fallback = null, store = null, wait = NET_WAIT_MS } = {}) {
  const mode = req.mode === 'navigate' ? '' : stuck();
  const cached = () => caches.match(fallback || req);
  if (mode === 'cache') {
    return cached().then((hit) => { if (hit) return hit; return fetch(req).then((r) => { try { store?.(r); } catch { /* keep the answer */ } return r; }); });
  }
  // Tailscale answers 502 by itself while the app on the PC is not running: that is no answer (COMFY-630)
  const net = fetch(req).then((r) => { if (gone(r)) throw new Error('away'); try { store?.(r); } catch { /* keep the answer */ } return r; });
  if (mode === 'net') return net.catch(async (e) => (await cached()) || Promise.reject(e));
  const slow = new Promise((resolve) => setTimeout(() => resolve(null), wait));
  return Promise.race([net.catch(() => null), slow]).then(async (r) => {
    if (r) { mark('net'); return r; }
    const hit = await cached();
    if (hit) { mark('cache'); return hit; }
    return net;
  });
}

/** No answer from the app on the PC, but one from the way there (Tailscale serve: 502 with no JSON). */
const gone = (r) => r.status >= 502 && r.status <= 504 && !/json/.test(r.headers.get('content-type') || '');

/**
 * COMFY-630: a list of the app's server: the PC's answer, and a copy of it for when the PC is away.
 * After LIST_WAIT_MS without an answer the PC is asked something small: only when that gets no answer
 * either is it away (a slow list is not). For the next AWAY_MS the kept copies answer at once.
 */
const LIST_WAIT_MS = 3000, AWAY_MS = 20000;
let awayUntil = 0;
async function list(e, url) {
  url.searchParams.delete('fresh');
  const key = url.pathname + url.search, cache = await caches.open(DATA);
  const net = fetch(e.request).then(async (r) => {
    if (gone(r)) throw new Error('away');
    awayUntil = 0;
    if (r.ok && /json/.test(r.headers.get('content-type') || '')) await cache.put(key, r.clone()).catch(() => {});
    return r;
  });
  e.waitUntil(net.then(() => {}, () => {}));
  const kept = async () => {
    const hit = await cache.match(key);
    if (!hit) return null;
    const head = new Headers(hit.headers); head.set('X-Kept', '1');
    return new Response(hit.body, { status: 200, headers: head });
  };
  if (Date.now() < awayUntil || stuck() === 'cache') { const hit = await kept(); if (hit) return hit; }
  const first = await Promise.race([net.catch(() => 'away'), new Promise((r) => setTimeout(() => r('slow'), LIST_WAIT_MS))]);
  if (first === 'slow' && await answers()) return net;
  if (first !== 'slow' && first !== 'away') return first;
  const hit = await kept();
  if (!hit) return net;
  awayUntil = Date.now() + AWAY_MS;
  return hit;
}
async function answers() {
  const stop = new AbortController(), t = setTimeout(() => stop.abort(), 3000);
  try { const r = await fetch('/api/config?live=1', { cache: 'no-store', signal: stop.signal }); return !gone(r); } catch { return false; } finally { clearTimeout(t); }
}
const keptCopy = (url) => caches.match(url.pathname + url.search, { cacheName: KEPT });

/** /kept?<the /comfy/view query>: a whole result kept on this device, in parts for video and sound. */
async function keptFile(req, url) {
  const hit = await caches.match(`/comfy/view${url.search}`, { cacheName: KEPT });
  if (!hit) return new Response('', { status: 404, headers: { 'X-Kept': 'none' } });
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
  if (!range || (!range[1] && !range[2])) { const head = new Headers(hit.headers); head.set('Accept-Ranges', 'bytes'); return new Response(hit.body, { status: 200, headers: head }); }
  const blob = await hit.blob(), size = blob.size;
  const from = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const to = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
  if (from > to) return new Response('', { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  const type = hit.headers.get('content-type') || 'application/octet-stream';
  return new Response(blob.slice(from, to + 1, type), { status: 206, headers: { 'Content-Type': type, 'Content-Length': String(to - from + 1), 'Content-Range': `bytes ${from}-${to}/${size}`, 'Accept-Ranges': 'bytes' } });
}

const poster = (req) => keep(req, POSTERS, 'X-Poster-Cache', POSTER_MAX);
/** Cache first; a response the server marks with flag is kept (the oldest past max dropped). */
async function keep(req, name, flag, max) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  if (hit) return hit;
  // Batch 43: posters / models are sent immutable for a year, so the browser's own HTTP cache could
  // answer with one fetched before this device became a Kid mode device: the PC is always asked
  // (a revalidation), so its Kid mode check runs. Only misses of this cache get here.
  // COMFY-630: the PC away -> the copy the page kept (on a kid device the only one)
  const r = await fetch(req, { cache: 'no-cache' }).then((x) => { if (gone(x)) throw new Error('away'); return x; }).catch(async (err) => (await keptCopy(new URL(req.url))) || Promise.reject(err));
  if (r.ok && r.status === 200 && r.headers.get(flag) === '1') {
    await cache.put(req, r.clone());
    trim(cache, max);
  }
  return r;
}
const trimming = new Set();
async function trim(cache, max) {
  if (trimming.has(max)) return; trimming.add(max);
  try { const keys = await cache.keys(); for (const k of keys.slice(0, Math.max(0, keys.length - max))) await cache.delete(k); } finally { trimming.delete(max); }
}
