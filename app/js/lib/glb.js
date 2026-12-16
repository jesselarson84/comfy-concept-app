// glb.js - loading 3D results (GLB) fast, shared by the 3D viewer and the 3D tile stills.
// -----------------------------------------------------------------------------
// The PC keeps a light copy of every 3D result (server/model-lite.js: meshopt-compressed
// mesh, WebP textures, gzipped), usually 5-10x smaller than the original, served at
// /api/model. The phone keeps it for good (service worker "models" cache), and three.js
// with the meshopt decoder (vendored, /vendor/meshopt/) reads it. If the light copy
// fails for any reason the original from ComfyUI's /view is loaded, as before.
// three.js itself is warmed up as soon as Files shows a 3D tile (warmThree), so opening
// one does not wait for the library either.
import { viewUrl } from '../comfy-client.js';

const VENDOR = '/vendor/three';
let libs = null;
/** three.js + GLTFLoader (with the meshopt decoder) + OrbitControls, loaded once. */
export function loadThree() {
  libs ||= Promise.all([
    import(`${VENDOR}/three.module.js`),
    import(`${VENDOR}/addons/loaders/GLTFLoader.js`),
    import(`${VENDOR}/addons/controls/OrbitControls.js`),
    import('/vendor/meshopt/meshopt_decoder.js'),
  ]).then(([THREE, { GLTFLoader }, { OrbitControls }, { MeshoptDecoder }]) => ({ THREE, GLTFLoader, OrbitControls, MeshoptDecoder }))
    .catch((e) => { libs = null; throw e; });
  return libs;
}

/** Start loading three.js in the background (idle time), so a 3D result opens at once. */
export function warmThree() {
  if (libs) return;
  const go = () => loadThree().then(({ MeshoptDecoder }) => MeshoptDecoder.ready).catch(() => {});
  if ('requestIdleCallback' in window) requestIdleCallback(go, { timeout: 2000 }); else setTimeout(go, 300);
}

/** /api/model URL of a result's light copy (v: the job's id, so the phone may keep it for good). */
export function modelUrl(ref, { v = ref?.v } = {}) {
  const q = new URLSearchParams({ filename: ref.filename, subfolder: ref.subfolder || '', type: ref.type || 'output' });
  if (v != null && v !== '') q.set('v', String(v));
  return `/api/model?${q}`;
}

export const stats = { lite: 0, original: 0 };

/** A GLTFLoader that reads meshopt-compressed files. */
export async function gltfLoader() {
  const { GLTFLoader, MeshoptDecoder } = await loadThree();
  return new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
}

/** Load a GLB result: its light copy first, the original when that fails. -> gltf */
export async function loadModel(file, { v, loader } = {}) {
  const l = loader || (await gltfLoader());
  if (/\.glb$/i.test(file.filename || '') && (file.type || 'output') === 'output') {
    try { const g = await l.loadAsync(modelUrl(file, { v: v ?? file.v })); stats.lite++; return g; } catch {}
  }
  const g = await l.loadAsync(viewUrl(file));
  stats.original++;
  return g;
}
