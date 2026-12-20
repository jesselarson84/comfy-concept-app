// model-thumbs.js - real preview stills for 3D (GLB) tiles in History and the
// session strip. A still is the model rendered once with the vendored three.js
// in the same clay look as the 3D viewer, then cached (lib/thumb-cache.js,
// IndexedDB on this device). Tiles render lazily: only tiles that scroll into
// view are queued (IntersectionObserver), one at a time, through ONE shared
// offscreen WebGL renderer, so offscreen tiles never create WebGL contexts.
// Until a still exists (or if rendering fails) the tile shows the source
// picture used for the 3D job, else a neutral 3D placeholder.
// Batch 36: videos too. A video's still is a real frame from inside the clip (not
// frame 0, which is often black on a fade-in): a few points are tried and the first
// one that is not dark is kept, else the brightest. Same cache, same lazy queue, so
// old videos get theirs the first time they are seen. Until then (or if the video
// cannot be read) the tile shows the source picture of an image-to-video job, else
// a play-icon placeholder, never a black tile.
import { viewUrl } from '../comfy-client.js';
import { getThumb, putThumb, thumbKey, onThumbsCleared } from '../lib/thumb-cache.js';
import { kidDevice } from '../api.js';

const SIZE = 256;
export const stats = { renders: 0, contexts: 0, cacheHits: 0, failures: 0 };

import { loadThree, gltfLoader, loadModel } from '../lib/glb.js';

let shared = null; // { THREE, renderer, scene, camera, clay, loader }
async function renderer() {
  if (shared) return shared;
  const { THREE } = await loadThree();
  const canvas = document.createElement('canvas'); // never attached to the page
  canvas.width = canvas.height = SIZE;
  const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, alpha: false });
  stats.contexts++;
  r.setPixelRatio(1); r.setSize(SIZE, SIZE, false);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x262729);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
  scene.add(camera);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x2a2a2a, 1.4));
  const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(1.5, 2, 3); camera.add(key);
  const rim = new THREE.DirectionalLight(0xffffff, 0.6); rim.position.set(-3, 1, -2); scene.add(rim);
  // Same clay as the 3D viewer (ui/model-viewer.js).
  const clay = new THREE.MeshStandardMaterial({ color: 0xb9b9b9, roughness: 0.85, metalness: 0 });
  shared = { THREE, renderer: r, scene, camera, clay, loader: await gltfLoader(), canvas };
  return shared;
}

/** Renders one GLB to a PNG Blob with the shared renderer. */
export async function renderStill(file) {
  const s = await renderer();
  const { THREE } = s;
  const gltf = await loadModel(file, { loader: s.loader });
  const model = gltf.scene;
  const owned = [];
  model.traverse((o) => {
    if (!o.isMesh) return;
    if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const textured = !!o.geometry.attributes.color || mats.some((m) => m && (m.map || m.vertexColors));
    owned.push(o.geometry, ...mats.filter(Boolean));
    if (!textured) o.material = s.clay;
  });
  s.scene.add(model);
  try {
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(size.length() / 2, 1e-3);
    const dist = radius / Math.sin((s.camera.fov * Math.PI) / 360) * 1.05;
    s.camera.near = dist / 100; s.camera.far = dist * 100; s.camera.updateProjectionMatrix();
    s.camera.position.copy(center).add(new THREE.Vector3(0.6, 0.45, 1).normalize().multiplyScalar(dist));
    s.camera.lookAt(center);
    s.renderer.render(s.scene, s.camera);
    stats.renders++;
    return await new Promise((resolve, reject) => s.canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('no still'))), 'image/png'));
  } finally {
    s.scene.remove(model);
    for (const x of owned) { for (const v of Object.values(x)) if (v?.isTexture) v.dispose(); x.dispose?.(); }
  }
}

/** Batch 36: a frame from inside a video as a JPEG Blob (not a dark one when the clip has a brighter one). */
export function videoStill(url, { maxSide = 512, points = [0.25, 0.5, 0.1, 0.75, 0.9], dark = 28, timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    const probe = document.createElement('canvas'); probe.width = probe.height = 24;
    const pctx = probe.getContext('2d', { willReadFrequently: true });
    let i = 0, best = null, done = false;
    const end = (b, err) => { if (done) return; done = true; clearTimeout(t); v.removeAttribute('src'); v.load(); if (b) resolve(b); else reject(err || new Error('no frame')); };
    const t = setTimeout(() => (best ? snap(best.time, true) : end(null, new Error('video timed out'))), timeoutMs);
    const luma = () => { pctx.drawImage(v, 0, 0, 24, 24); const d = pctx.getImageData(0, 0, 24, 24).data; let s = 0; for (let k = 0; k < d.length; k += 4) s += 0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]; return s / (d.length / 4); };
    const snap = (time, final) => {
      const draw = () => {
        const k = Math.min(1, maxSide / Math.max(v.videoWidth || 1, v.videoHeight || 1));
        const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(v.videoWidth * k)); c.height = Math.max(1, Math.round(v.videoHeight * k));
        try { c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); stats.renders++; c.toBlob((b) => end(b), 'image/jpeg', 0.85); } catch (e) { end(null, e); }
      };
      if (final && Math.abs(v.currentTime - time) > 1e-3) { v.addEventListener('seeked', draw, { once: true }); v.currentTime = time; } else draw();
    };
    const next = () => {
      if (i >= points.length) return best ? snap(best.time, true) : end(null);
      const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 2; // a stream-recorded webm has no duration
      v.currentTime = Math.max(0, Math.min(dur * points[i++], dur - 0.05));
    };
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
    v.addEventListener('loadeddata', next, { once: true });
    v.addEventListener('seeked', () => {
      if (done) return;
      let l; try { l = luma(); } catch (e) { return end(null, e); }
      if (!best || l > best.l) best = { l, time: v.currentTime };
      if (l >= dark) snap(v.currentTime, false); else next();
    });
    v.addEventListener('error', () => end(null, new Error('video could not be read')), { once: true });
    v.src = url;
  });
}

const SKIP = Symbol('offscreen');
const is3dModel = (f) => /\.(glb|gltf)$/i.test(f?.filename || '');
export const isVideoFile = (f) => f?.kind === 'video' || /\.(mp4|webm|mov|mkv)$/i.test(f?.filename || '');

/** Lazy thumbnails for 3D tiles. One instance per page. */
export class ModelThumbs {
  constructor({ render = renderStill, renderVideo = (f) => videoStill(viewUrl(f)) } = {}) {
    this.render = render;
    this.renderVideo = renderVideo;
    this.queue = [];
    this.busy = false;
    this.pending = new Map(); // key -> Promise<Blob|null>
    this.urls = new Map();    // key -> object URL
    this.io = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver((entries) => {
        for (const e of entries) if (e.isIntersecting) { this.io.unobserve(e.target); this.#load(e.target); }
      }, { rootMargin: '200px' })
      : null;
    // Batch 43: a switch to Kid mode clears the stills kept on this device: the ones in memory go too.
    onThumbsCleared(() => this.forget());
  }

  /** Batch 43: drop every still this page holds (object URLs and stills on their way). */
  forget() {
    for (const u of this.urls.values()) try { URL.revokeObjectURL(u); } catch { /* already gone */ }
    this.urls.clear(); this.pending.clear();
  }

  /** A 3D or (batch 36) video tile: img gets the still when the tile is first seen. */
  attach(tile, img, file, fallback) {
    const video = isVideoFile(file);
    if (!is3dModel(file) && !video) return;
    const ph = video ? 'ph-video' : 'ph-3d';
    tile.classList.add(video ? 'is-video' : 'is-3d');
    tile._thumb = { img, file, fallback, ph };
    // The source picture may be gone from ComfyUI's input folder: then the placeholder.
    img.addEventListener('error', () => { if (!tile.classList.contains('has-still')) { img.removeAttribute('src'); tile.classList.add(ph); } });
    if (fallback && !img.getAttribute('src')) img.src = viewUrl(fallback, { thumb: true });
    if (!fallback && !img.getAttribute('src')) tile.classList.add(ph);
    const url = this.urls.get(thumbKey(file));
    if (url) return this.#show(tile, url);
    if (this.io) this.io.observe(tile); else this.#load(tile);
  }

  /** After generation: render the still in the background (once). */
  prefetch(file) { if (is3dModel(file) || isVideoFile(file)) this.#still(file).catch(() => {}); }

  #show(tile, url) {
    const t = tile._thumb; if (!t) return;
    t.img.src = url; t.img.hidden = false;
    tile.classList.remove('ph-3d', 'ph-video'); tile.classList.add('has-still');
  }

  async #load(tile) {
    const t = tile._thumb; if (!t) return;
    // A tile that left the screen (History closed, list re-rendered) before its
    // turn is skipped, so stale tiles never hold up the ones being looked at.
    const wanted = () => tile.isConnected && tile.offsetParent !== null;
    let skipped = false;
    const blob = await this.#still(t.file, wanted).catch((e) => { skipped = e === SKIP; return null; });
    if (skipped) { if (tile.isConnected && this.io) this.io.observe(tile); return; }
    if (blob) {
      // Batch 9: History hands the still to the tagger (only stills already made for
      // tiles on screen, so the lazy one-at-a-time rendering stays as it is).
      // Batch 43: never from a Kid mode device (its stills are not checked, so they are not sent anywhere).
      if (!kidDevice()) try { this.onStill?.(t.file, blob); } catch {}
      // A 3D still shown here because the PC had no poster for it: the PC keeps it (main.js).
      if (is3dModel(t.file) && !kidDevice()) try { this.onPoster?.(t.file, blob); } catch {}
      const key = thumbKey(t.file);
      let url = this.urls.get(key);
      if (!url) { url = URL.createObjectURL(blob); this.urls.set(key, url); }
      this.#show(tile, url);
    }
  }

  #still(file, wanted = () => true) {
    const key = thumbKey(file);
    if (this.pending.has(key)) return this.pending.get(key);
    const p = (async () => {
      // Batch 43: a Kid mode device neither reads nor keeps stills on this device (ones kept from
      // before it was one were never checked; its own are made again from what the PC lets it see).
      const kid = kidDevice();
      const hit = kid ? null : await getThumb(key);
      if (hit) { stats.cacheHits++; return hit; }
      const blob = await this.#enqueue(() => (wanted() ? (isVideoFile(file) ? this.renderVideo(file) : this.render(file)) : Promise.reject(SKIP)));
      if (blob && !kid) await putThumb(key, blob);
      return blob;
    })().catch((e) => { if (e !== SKIP) stats.failures++; this.pending.delete(key); throw e; });
    this.pending.set(key, p);
    return p;
  }

  /** One render at a time through the single shared renderer. */
  #enqueue(job) {
    return new Promise((resolve, reject) => { this.queue.push({ job, resolve, reject }); this.#pump(); });
  }

  async #pump() {
    if (this.busy) return;
    const next = this.queue.shift();
    if (!next) return;
    this.busy = true;
    try { next.resolve(await next.job()); } catch (e) { next.reject(e); } finally { this.busy = false; this.#pump(); }
  }
}
