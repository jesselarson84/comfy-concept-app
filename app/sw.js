// sw.js - service worker. Caches ONLY the app shell (HTML/CSS/JS/icons) so the
// app opens instantly and installs as a PWA. Images, /api, /comfy and /share
// always go to the network (never cached) - they live on the PC. The vendored
// three.js (/vendor/, only used by the 3D viewer) is cached the first time it
// is fetched, so the 3D viewer also opens without a network round trip later.
// Bump VERSION when you change app files so phones pick up the new shell.
const VERSION = 'shell-v77'; // batch 42: 26 audit fixes (stale form, Run lock, Files, server hardening)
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
const SHELL = [
  '/', '/index.html', '/styles.css', '/icons.css', '/editor.css', '/editor-icons.css',
  '/js/ui/top-menu.js', '/js/ui/layers.js', '/js/lib/markdown.js', '/js/lib/real-tap.js', '/js/ui/editor/aspect-picker.js', '/js/lib/edit-model.js', '/js/ui/editor/edits-view.js', '/js/ui/editor/editor.js', '/js/ui/editor/editor-api.js', '/js/ui/editor/media-store.js', '/js/ui/editor/stage.js', '/js/ui/editor/timeline.js', '/js/ui/editor/title-draw.js', '/fonts/inter-latin-normal.woff2', '/manifest.webmanifest',
  '/js/main.js', '/js/api.js', '/js/comfy-client.js', '/js/job-queue.js',
  '/js/lib/workflow-detect.js', '/js/lib/workflow-inject.js', '/js/lib/aspect.js', '/js/lib/resolution.js', '/js/lib/seed.js',
  '/js/native.js',
  '/js/lib/presets.js', '/js/lib/preset-about.js', '/js/lib/outputs.js', '/js/lib/legacy-presets.js', '/js/lib/preset-choice.js',
  '/js/lib/run-lock.js', '/js/ui/form-lock.js', '/js/lib/conn-banner.js', '/js/lib/setting-info.js', '/js/ui/info-tip.js', '/js/ui/node-view.js', '/js/lib/memory-options.js', '/js/lib/mask-paint.js', '/js/ui/mask-editor.js', '/js/ui/corner-editor.js',
  '/js/lib/thumb-cache.js', '/js/ui/model-thumbs.js', '/js/lib/glb.js',
  '/js/ui/workflow-picker.js', '/js/ui/file-inputs.js', '/js/ui/drive-folder.js', '/js/lib/history-filter.js', '/js/ui/action-menu.js',
  '/js/ui/dropdown.js', '/js/ui/save-preset.js', '/js/ui/import-sheet.js', '/js/lib/recorder.js',
  '/js/ui/overlay.js', '/js/ui/model-viewer.js', '/js/ui/audio-player.js', '/js/ui/video-player.js', '/js/ui/file-sheet.js', '/js/ui/output-picker.js', '/js/ui/preset-chooser.js',
  '/js/ui/claude.js', '/js/ui/qwen.js', '/js/ui/comfy-launch.js', '/js/ui/settings-sheet.js', '/js/ui/kid-mode.js', '/js/lib/speech.js',
  '/js/ui/lora-picker.js', '/js/ui/lora-manager.js', '/js/lib/loras.js', // batch 29
  '/js/ui/lora-builder.js', '/js/lib/lora-build.js', // batch 41
  '/js/ui/swipe-nav.js', '/js/ui/dom.js', '/js/ui/prompt-panel.js', '/js/ui/reference.js', '/js/ui/thumbs.js', '/js/ui/viewer.js', '/js/ui/history-view.js', '/js/ui/projects.js', '/js/ui/pc-card.js', '/js/ui/batch-sheet.js',
  '/icons/icon-192.png', '/icons/icon-512.png', '/icons/maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== POSTERS && k !== MODELS).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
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
function networkFirst(req, { fallback = null, store = null, wait = NET_WAIT_MS } = {}) {
  const net = fetch(req).then((r) => { try { store?.(r); } catch { /* keep the answer */ } return r; });
  const slow = new Promise((resolve) => setTimeout(() => resolve(null), wait));
  return Promise.race([net.catch(() => null), slow]).then(async (r) => {
    if (r) return r;
    const hit = await caches.match(fallback || req);
    return hit || net;
  });
}

const poster = (req) => keep(req, POSTERS, 'X-Poster-Cache', POSTER_MAX);
/** Cache first; a response the server marks with flag is kept (the oldest past max dropped). */
async function keep(req, name, flag, max) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  if (hit) return hit;
  const r = await fetch(req);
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
