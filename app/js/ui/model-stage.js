// model-stage.js - a 3D model inside a page (the finished 3D build): drag to turn, pinch to zoom (both around the spot touched, lib/touch-pivot.js),
// Shaded (its own colors) / Clay (plain gray) / Wireframe / Clay + wire, how many vertices and triangles,
// and a button that shows it over the whole screen. The viewer of Files is model-viewer.js.
import { h } from './dom.js';
import { Overlay, overlayTop } from './overlay.js';
import { loadThree, gltfLoader } from '../lib/glb.js';
import { touchPivot } from '../lib/touch-pivot.js';
import { modelError, meshStats } from './model-viewer.js';

const MODES = [['shaded', 'Shaded'], ['clay', 'Clay'], ['wireframe', 'Wireframe'], ['both', 'Clay + wire']];

export class ModelStage {
  constructor() {
    this.mode = 'shaded';
    this.view = h('div.b3-canvas');
    this.status = h('p.b3-status.muted', { role: 'status' });
    this.modes = h('div.lt-seg', { role: 'radiogroup', 'aria-label': 'Display' }, ...MODES.map(([id, label]) => h('button', { type: 'button', role: 'radio', dataset: { mode: id }, onclick: () => this.setMode(id) }, label)));
    this.reset = h('button.b3-reset', { type: 'button', 'aria-label': 'Reset view', title: 'Reset view', onclick: () => { this.turned = false; this.controls?.reset(); this.size(); } }, h('i.i.i-rotate-ccw'));
    this.stats = h('span.b3-stats');
    this.full = h('button.b3-reset.b3-full', { type: 'button', 'aria-label': 'Full screen', title: 'Full screen', dataset: { act: 'b3-full' }, onclick: () => this.expand() }, h('i.i.i-maximize-2'));
    this.box = h('div.b3-stage.b3-model', {}, this.view, this.status, this.stats, this.reset, this.full, h('div.b3-modes', {}, this.modes));
    this.el = h('div.b3-slot', {}, this.box); // the page keeps the slot (and its height) while the box is full screen
    this.paintModes();
  }
  /** The element showing the model at url; the same url keeps the view as the person turned it. corner: [x, y, z] in Blender's directions, where to look from first. */
  show(url, corner = null, name = '', edges = '') { this.name = name; this.edges = edges; this.corner = corner; if (url !== this.url) { this.drop(); this.url = url; this.load(url); } return this.el; }

  /** The same view over the whole screen; Back or X puts it back in the page. */
  expand() {
    if (!this.ov) {
      this.ov = new Overlay('b3-fullview', '3D model');
      this.top = overlayTop('', () => this.ov.close());
      this.ov.root.append(this.top);
      this.ov.onClose = () => { this.el.append(this.box); this.size(); };
    }
    this.top.setTitle(this.name || '3D model');
    this.ov.root.append(this.box); this.ov.show(); this.size();
  }

  /** The edges as they are in Blender (modeling/quads.py): a GLB only knows triangles. null: none, or not readable. */
  async realEdges(url) {
    try {
      const r = url && await fetch(url); if (!r?.ok) return null;
      const b = await r.arrayBuffer(), [points, edges, faces, quads] = new Uint32Array(b, 0, 4);
      return { points, edges, faces, quads, position: new Float32Array(b, 16, points * 3), index: new Uint32Array(b, 16 + points * 12, edges * 2) };
    } catch { return null; }
  }

  async load(url) {
    this.status.hidden = false; this.status.textContent = 'Loading the model…';
    try {
      const { THREE, OrbitControls } = await loadThree();
      const [gltf, real] = await Promise.all([gltfLoader().then((l) => l.loadAsync(url)), this.realEdges(this.edges)]);
      if (url !== this.url) return;
      const canvas = h('canvas');
      this.view.replaceChildren(canvas);
      const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
      r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      const scene = this.scene = new THREE.Scene(), camera = this.camera = new THREE.PerspectiveCamera(35, 1, 0.01, 1000);
      scene.add(camera, new THREE.HemisphereLight(0xffffff, 0x2a2a2a, 1.6));
      const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(1.5, 2, 3); camera.add(key);
      const model = this.model = gltf.scene; scene.add(model);
      const lines = this.lines = real ? new THREE.LineBasicMaterial({ transparent: true, depthWrite: false }) : new THREE.MeshBasicMaterial({ wireframe: true, transparent: true, depthWrite: false });
      const offset = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
      this.clay = new THREE.MeshStandardMaterial({ color: 0xb9b9b9, roughness: 0.85, metalness: 0, side: THREE.DoubleSide, ...offset }); // the gray of model-viewer.js
      this.hide = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide, ...offset }); // unseen, but covers the lines behind it
      const found = []; model.traverse((o) => { if (o.isMesh) found.push(o); });
      const total = meshStats(model); // before the lines are added
      if (!total.vertices) throw new Error('EMPTY');
      const n = (v) => v.toLocaleString('en-US');
      this.dense = Math.sqrt(30000 / Math.max(1, real?.edges || total.triangles * 1.5)); // many lines: fainter ones
      this.stats.textContent = real ? `${n(real.points)} vertices · ${n(real.faces)} faces · ${Math.floor(100 * real.quads / Math.max(1, real.faces))}% quads` : `${n(total.vertices)} vertices · ${n(total.triangles)} triangles`;
      this.meshes = found.map((mesh) => {
        if (!mesh.geometry.attributes.normal) mesh.geometry.computeVertexNormals();
        for (const m of [mesh.material].flat()) Object.assign(m, offset);
        const wire = real ? null : new THREE.Mesh(mesh.geometry, lines); if (wire) mesh.add(wire);
        return { mesh, wire, own: mesh.material };
      });
      this.net = null;
      if (real) {
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(real.position, 3)); g.setIndex(new THREE.BufferAttribute(real.index, 1));
        this.net = new THREE.LineSegments(g, lines); scene.add(this.net);
      }
      const box = new THREE.Box3().setFromObject(model), mid = box.getCenter(new THREE.Vector3()), dist = Math.max(box.getSize(new THREE.Vector3()).length(), 1e-3) * 1.6;
      Object.assign(camera, { near: dist / 100, far: dist * 100 });
      const from = (this.corner ? new THREE.Vector3(this.corner[0], this.corner[2], -this.corner[1]) : new THREE.Vector3(0.6, 0.35, 1)).normalize();
      const ends = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(mid));
      this.frame = { mid, from, ends }; this.turned = false;
      camera.position.copy(mid).addScaledVector(from, dist);
      const c = this.controls = new OrbitControls(camera, canvas);
      c.target.copy(mid); c.enableDamping = true; c.dampingFactor = 0.12; c.minDistance = dist * 0.02; c.update(); c.saveState();
      this.pivot = touchPivot({ THREE, renderer: r, scene, camera, controls: c, canvas });
      c.addEventListener('change', () => this.draw());
      c.addEventListener('start', () => { this.turned = true; });
      canvas.addEventListener('webglcontextrestored', () => this.draw());
      this.ro = new ResizeObserver(() => this.size()); this.ro.observe(this.view);
      this.size(); this.setMode(this.mode);
      this.status.hidden = true; this.box.dataset.state = 'ready';
    } catch (e) { if (url === this.url) { this.status.textContent = modelError(e); this.box.dataset.state = 'error'; } }
  }
  size() {
    const w = this.view.clientWidth, hh = this.view.clientHeight; if (!w || !hh || !this.renderer) return;
    this.renderer.setSize(w, hh, false); this.camera.aspect = w / hh; this.camera.updateProjectionMatrix();
    if (!this.turned) this.fit();
    this.renderer.render(this.scene, this.camera);
  }
  /** Until the person turns it: just so far away that all of the model shows, whatever its shape and the screen's. */
  fit() {
    const { mid, from, ends } = this.frame, cam = this.camera, tan = Math.tan(cam.fov * Math.PI / 360) * 0.88;
    cam.position.copy(mid).add(from); cam.lookAt(mid); cam.updateMatrixWorld();
    const x = from.clone().setFromMatrixColumn(cam.matrixWorld, 0), y = from.clone().setFromMatrixColumn(cam.matrixWorld, 1);
    const dist = Math.max(1e-3, ...ends.map((e) => e.dot(from) + Math.max(Math.abs(e.dot(x)) / (tan * cam.aspect), Math.abs(e.dot(y)) / tan)));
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
    const lined = mode === 'wireframe' || mode === 'both';
    for (const { mesh, wire, own } of this.meshes || []) { mesh.material = mode === 'shaded' ? own : mode === 'wireframe' ? this.hide : this.clay; if (wire) wire.visible = lined; }
    if (this.net) this.net.visible = lined;
    if (this.lines) {
      const both = mode === 'both';
      this.lines.color.set(both ? 0x1a1a1a : 0xffffff);
      this.lines.opacity = both ? Math.min(0.6, Math.max(0.2, 0.6 * this.dense)) : Math.min(0.55, Math.max(0.2, 0.55 * this.dense));
    }
    this.paintModes(); this.draw();
  }
  paintModes() { for (const b of this.modes.children) { const on = b.dataset.mode === this.mode; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); } }

  /** The page no longer shows a model: full screen closes with it. */
  clear() { if (this.ov?.isOpen) this.ov.close(); this.drop(); }
  drop() {
    this.url = null; cancelAnimationFrame(this.raf); this.raf = 0; this.ro?.disconnect(); this.pivot?.dispose(); this.pivot = null; this.controls?.dispose();
    for (const { mesh, own } of this.meshes || []) { mesh.geometry.dispose(); for (const m of [own].flat()) { m.map?.dispose(); m.dispose(); } }
    for (const m of [this.clay, this.hide, this.lines]) m?.dispose();
    this.net?.geometry.dispose(); this.net = null;
    this.stats.textContent = '';
    if (this.renderer) { this.renderer.dispose(); this.renderer.forceContextLoss?.(); }
    this.ro = this.controls = this.model = this.renderer = this.scene = this.lines = this.clay = this.hide = null; this.meshes = [];
    this.view.replaceChildren(); delete this.box.dataset.state;
  }
}
