// model-stage.js - a 3D model inside a page (the finished 3D build): drag to turn, pinch to zoom,
// Shaded / Wireframe / Both. The full-screen viewer of Files is model-viewer.js.
import { h } from './dom.js';
import { loadThree, gltfLoader } from '../lib/glb.js';
import { modelError, meshStats } from './model-viewer.js';

const MODES = [['shaded', 'Shaded'], ['wireframe', 'Wireframe'], ['both', 'Both']];

export class ModelStage {
  constructor() {
    this.mode = 'shaded';
    this.view = h('div.b3-canvas');
    this.status = h('p.b3-status.muted', { role: 'status' });
    this.modes = h('div.lt-seg', { role: 'radiogroup', 'aria-label': 'Display' }, ...MODES.map(([id, label]) => h('button', { type: 'button', role: 'radio', dataset: { mode: id }, onclick: () => this.setMode(id) }, label)));
    this.reset = h('button.b3-reset', { type: 'button', 'aria-label': 'Reset view', title: 'Reset view', onclick: () => { this.controls?.reset(); this.draw(); } }, h('i.i.i-rotate-ccw'));
    this.el = h('div.b3-stage.b3-model', {}, this.view, this.status, this.reset, h('div.b3-modes', {}, this.modes));
    this.paintModes();
  }
  /** The element showing the model at url; the same url keeps the view as the person turned it. corner: [x, y, z] in Blender's directions, where to look from first. */
  show(url, corner = null) { this.corner = corner; if (url !== this.url) { this.clear(); this.url = url; this.load(url); } return this.el; }

  async load(url) {
    this.status.hidden = false; this.status.textContent = 'Loading the model…';
    try {
      const { THREE, OrbitControls } = await loadThree();
      const gltf = await (await gltfLoader()).loadAsync(url);
      if (url !== this.url) return;
      const canvas = h('canvas');
      this.view.replaceChildren(canvas);
      const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
      r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      const scene = this.scene = new THREE.Scene(), camera = this.camera = new THREE.PerspectiveCamera(35, 1, 0.01, 1000);
      scene.add(camera, new THREE.HemisphereLight(0xffffff, 0x2a2a2a, 1.6));
      const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(1.5, 2, 3); camera.add(key);
      const model = this.model = gltf.scene; scene.add(model);
      const lines = this.lines = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.5, depthWrite: false });
      const found = []; model.traverse((o) => { if (o.isMesh) found.push(o); });
      this.meshes = found.map((mesh) => { for (const m of [mesh.material].flat()) Object.assign(m, { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }); const wire = new THREE.Mesh(mesh.geometry, lines); mesh.add(wire); return { mesh, wire }; });
      if (!meshStats(model).vertices) throw new Error('EMPTY');
      const box = new THREE.Box3().setFromObject(model), size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3()), dist = Math.max(size.length(), 1e-3) * 1.6;
      Object.assign(camera, { near: dist / 100, far: dist * 100 });
      camera.position.copy(mid).add((this.corner ? new THREE.Vector3(this.corner[0], this.corner[2], -this.corner[1]) : new THREE.Vector3(0.6, 0.35, 1)).normalize().multiplyScalar(dist));
      const c = this.controls = new OrbitControls(camera, canvas);
      c.target.copy(mid); c.enableDamping = true; c.dampingFactor = 0.12; c.update(); c.saveState();
      c.addEventListener('change', () => this.draw());
      canvas.addEventListener('webglcontextrestored', () => this.draw());
      this.ro = new ResizeObserver(() => this.size()); this.ro.observe(this.view);
      this.size(); this.setMode(this.mode);
      this.status.hidden = true; this.el.dataset.state = 'ready';
    } catch (e) { if (url === this.url) { this.status.textContent = modelError(e); this.el.dataset.state = 'error'; } }
  }
  size() {
    const w = this.view.clientWidth, hh = this.view.clientHeight; if (!w || !hh || !this.renderer) return;
    this.renderer.setSize(w, hh, false); this.camera.aspect = w / hh;
    this.camera.fov = w < hh ? 35 * Math.min(1.8, Math.max(1, 0.85 * hh / w)) : 35; // a narrow stage: the whole model still fits
    this.camera.updateProjectionMatrix(); this.renderer.render(this.scene, this.camera);
  }
  /** The next frame; goes on only while the view still glides. */
  draw() {
    if (this.raf || !this.renderer) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; if (!this.renderer) return; const moving = this.controls.update(); this.renderer.render(this.scene, this.camera); if (moving) this.draw(); });
  }
  setMode(mode) {
    this.mode = mode;
    for (const { mesh, wire } of this.meshes || []) { for (const m of [mesh.material].flat()) m.colorWrite = mode !== 'wireframe'; wire.visible = mode !== 'shaded'; }
    if (this.lines) this.lines.color.set(mode === 'both' ? 0x101010 : 0xffffff);
    this.paintModes(); this.draw();
  }
  paintModes() { for (const b of this.modes.children) { const on = b.dataset.mode === this.mode; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); } }

  clear() {
    this.url = null; cancelAnimationFrame(this.raf); this.raf = 0; this.ro?.disconnect(); this.controls?.dispose();
    this.model?.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); for (const m of [o.material].flat()) { m.map?.dispose(); m.dispose(); } } });
    if (this.renderer) { this.renderer.dispose(); this.renderer.forceContextLoss?.(); }
    this.ro = this.controls = this.model = this.renderer = this.scene = this.lines = null; this.meshes = [];
    this.view.replaceChildren(); delete this.el.dataset.state;
  }
}
