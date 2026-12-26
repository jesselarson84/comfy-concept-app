// model-stage.js - a 3D model inside a page (the finished 3D build): drag to turn, pinch to zoom,
// Shaded / Clay / Wireframe / Both (the lines on the clay). The full-screen viewer of Files is model-viewer.js.
import { h } from './dom.js';
import { loadThree, gltfLoader } from '../lib/glb.js';
import { modelError, meshStats } from './model-viewer.js';

const MODES = [['shaded', 'Shaded'], ['clay', 'Clay'], ['wireframe', 'Wireframe'], ['both', 'Both']];
const BAR = 76; // the room the buttons take at the bottom

export class ModelStage {
  constructor() {
    this.mode = 'shaded';
    this.view = h('div.b3-canvas');
    this.status = h('p.b3-status.muted', { role: 'status' });
    this.modes = h('div.lt-seg', { role: 'radiogroup', 'aria-label': 'Display' }, ...MODES.map(([id, label]) => h('button', { type: 'button', role: 'radio', dataset: { mode: id }, onclick: () => this.setMode(id) }, label)));
    this.reset = h('button.b3-reset', { type: 'button', 'aria-label': 'Reset view', title: 'Reset view', onclick: () => { this.turned = false; this.controls?.reset(); this.size(); } }, h('i.i.i-rotate-ccw'));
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
      const clay = this.clay = new THREE.MeshStandardMaterial({ color: 0xb9b9b9, roughness: 0.85, metalness: 0, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }); // the grey of the viewer in Files
      const found = []; model.traverse((o) => { if (o.isMesh) found.push(o); });
      this.meshes = found.map((mesh) => { for (const m of [mesh.material].flat()) Object.assign(m, { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }); const wire = new THREE.Mesh(mesh.geometry, lines); mesh.add(wire); return { mesh, wire, own: mesh.material, clay }; });
      const stats = meshStats(model); if (!stats.vertices) throw new Error('EMPTY');
      this.thin = Math.min(1, Math.sqrt(20000 / Math.max(1, stats.triangles))); // many lines are drawn fainter, or they turn solid
      const box = new THREE.Box3().setFromObject(model), mid = box.getCenter(new THREE.Vector3()), dist = Math.max(box.getSize(new THREE.Vector3()).length(), 1e-3) * 1.6;
      Object.assign(camera, { near: dist / 100, far: dist * 100 });
      const from = (this.corner ? new THREE.Vector3(this.corner[0], this.corner[2], -this.corner[1]) : new THREE.Vector3(0.6, 0.35, 1)).normalize();
      const ends = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(mid));
      this.frame = { mid, from, ends }; this.turned = false;
      camera.position.copy(mid).addScaledVector(from, dist);
      const c = this.controls = new OrbitControls(camera, canvas);
      c.target.copy(mid); c.enableDamping = true; c.dampingFactor = 0.12; c.update(); c.saveState();
      c.addEventListener('change', () => this.draw());
      c.addEventListener('start', () => { this.turned = true; });
      canvas.addEventListener('webglcontextrestored', () => this.draw());
      this.ro = new ResizeObserver(() => this.size()); this.ro.observe(this.view);
      this.size(); this.setMode(this.mode);
      this.status.hidden = true; this.el.dataset.state = 'ready';
    } catch (e) { if (url === this.url) { this.status.textContent = modelError(e); this.el.dataset.state = 'error'; } }
  }
  size() {
    const w = this.view.clientWidth, hh = this.view.clientHeight; if (!w || !hh || !this.renderer) return;
    const bar = Math.min(BAR, hh / 4), cam = this.camera;
    this.renderer.setSize(w, hh, false); cam.aspect = w / hh;
    cam.setViewOffset(w, hh, 0, bar / 2, w, hh); // the middle of the model sits in the middle of the room above the buttons
    if (!this.turned) this.fit(w / hh, (hh - bar) / hh);
    this.renderer.render(this.scene, cam);
  }
  /** Moves back from the model just so far that all of it shows, with some room around it. free: the part of the height above the buttons. */
  fit(aspect, free) {
    const { mid, from, ends } = this.frame, cam = this.camera, tan = Math.tan(cam.fov * Math.PI / 360) * 0.88;
    cam.position.copy(mid).add(from); cam.lookAt(mid); cam.updateMatrixWorld();
    const x = from.clone().setFromMatrixColumn(cam.matrixWorld, 0), y = from.clone().setFromMatrixColumn(cam.matrixWorld, 1);
    const dist = Math.max(1e-3, ...ends.map((e) => e.dot(from) + Math.max(Math.abs(e.dot(x)) / (tan * aspect), Math.abs(e.dot(y)) / (tan * free))));
    cam.position.copy(mid).addScaledVector(from, dist);
    this.controls.update(); this.controls.saveState();
  }
  /** The next frame; goes on only while the view still glides. */
  draw() {
    if (this.raf || !this.renderer) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; if (!this.renderer) return; const moving = this.controls.update(); this.renderer.render(this.scene, this.camera); if (moving) this.draw(); });
  }
  setMode(mode) {
    this.mode = mode;
    for (const { mesh, wire, own, clay } of this.meshes || []) { mesh.material = mode === 'shaded' ? own : clay; clay.colorWrite = mode !== 'wireframe'; wire.visible = mode === 'wireframe' || mode === 'both'; }
    if (this.lines) { this.lines.color.set(mode === 'both' ? 0x101010 : 0xffffff); this.lines.opacity = 0.5 * this.thin; }
    this.paintModes(); this.draw();
  }
  paintModes() { for (const b of this.modes.children) { const on = b.dataset.mode === this.mode; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); } }

  clear() {
    for (const { mesh, own } of this.meshes || []) mesh.material = own; // so the model's own colours are let go too
    this.clay?.dispose();
    this.url = null; cancelAnimationFrame(this.raf); this.raf = 0; this.ro?.disconnect(); this.controls?.dispose();
    this.model?.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); for (const m of [o.material].flat()) { m.map?.dispose(); m.dispose(); } } });
    if (this.renderer) { this.renderer.dispose(); this.renderer.forceContextLoss?.(); }
    this.ro = this.controls = this.model = this.renderer = this.scene = this.lines = this.clay = null; this.meshes = [];
    this.view.replaceChildren(); delete this.el.dataset.state;
  }
}
