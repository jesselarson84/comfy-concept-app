// touch-pivot.js - COMFY-626: a 3D view turns and zooms around the spot that is touched, not the middle of the scene.
// -----------------------------------------------------------------------------
//   one finger (left mouse)  -> turns around the spot of the model under it
//   pinch, mouse wheel       -> zooms toward the point between the fingers / the cursor
//   two-finger and right-button moves stay as they are
// OrbitControls always turns and zooms around its target, which is also where the camera looks, so moving the
// target to the touched spot would make the picture jump. Instead OrbitControls does its step, and then the
// camera and the target are moved together so that the spot is where it belongs on the screen.
// A touch beside the model keeps the last spot while that is in view (else the middle of the view).
// -----------------------------------------------------------------------------
const NEAR_PX = 8; // a touch this close to the model counts as on it

/** The spot of the model under (x, y) of the canvas, in CSS pixels: a Vector3, or null beside it.
 *  Drawn by the GPU as a few pixels of depth, so a scan of a million triangles costs no more than a cube. */
export function createPicker({ THREE, renderer, scene, camera }) {
  const N = NEAR_PX * 2 + 1, target = new THREE.WebGLRenderTarget(N, N, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const pixels = new Uint8Array(N * N * 4), color = new THREE.Color();
  const depth = new THREE.ShaderMaterial({
    side: THREE.DoubleSide, blending: THREE.NoBlending,
    vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    // depth 0..1 in three bytes; alpha 1 = there is something here
    fragmentShader: 'void main() { float d = min(gl_FragCoord.z, 0.9999999) * 255.0; float a = floor(d); d = (d - a) * 255.0; float b = floor(d); gl_FragColor = vec4(a / 255.0, b / 255.0, d - b, 1.0); }',
  });
  function pick(x, y) {
    const w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight;
    if (!w || !h) return null;
    const left = Math.round(x) - NEAR_PX, top = Math.round(y) - NEAR_PX;
    const was = { target: renderer.getRenderTarget(), alpha: renderer.getClearAlpha(), over: scene.overrideMaterial, back: scene.background };
    renderer.getClearColor(color);
    camera.updateMatrixWorld();
    try {
      camera.setViewOffset(w, h, left, top, N, N);
      scene.overrideMaterial = depth; scene.background = null;
      renderer.setRenderTarget(target); renderer.setClearColor(0x000000, 0); renderer.clear();
      renderer.render(scene, camera);
      renderer.readRenderTargetPixels(target, 0, 0, N, N, pixels);
    } finally {
      camera.clearViewOffset();
      scene.overrideMaterial = was.over; scene.background = was.back;
      renderer.setRenderTarget(was.target); renderer.setClearColor(color, was.alpha);
    }
    let best = null, near = NEAR_PX * NEAR_PX + 1;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const k = (j * N + i) * 4, far = (i - NEAR_PX) ** 2 + (j - NEAR_PX) ** 2;
      if (pixels[k + 3] && far < near) { near = far; best = { i, j, d: (pixels[k] + (pixels[k + 1] + pixels[k + 2] / 255) / 255) / 255 }; }
    }
    if (!best) return null;
    const px = left + best.i + 0.5, py = top + (N - 1 - best.j) + 0.5; // rows come bottom first
    return new THREE.Vector3((px / w) * 2 - 1, 1 - (py / h) * 2, best.d * 2 - 1).unproject(camera);
  }
  return { pick, dispose() { target.dispose(); depth.dispose(); } };
}

/** Makes controls (OrbitControls, made just before) work around the touched spot. pick(x, y): the spot, or null.
 *  -> { spot, clear(), dispose() } */
export function pivotControls({ THREE, controls, camera, canvas, pick }) {
  const fingers = new Map(); // pointerId -> { x, y }
  let spot = null, mode = '', wheel = { at: 0, x: 0, y: 0 };
  const before = new THREE.Vector3(), after = new THREE.Vector3();

  const at = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const inView = (p) => { const v = p.clone().project(camera); return v.z < 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1; };
  /** The distance OrbitControls counts with becomes the spot's: a zoom then slows down at the surface and a move keeps up with the fingers. The picture does not change. */
  function reach(p) {
    const ahead = camera.getWorldDirection(new THREE.Vector3());
    const d = p.clone().sub(camera.position).dot(ahead);
    if (d > 0) controls.target.copy(camera.position).addScaledVector(ahead, Math.min(controls.maxDistance, Math.max(controls.minDistance, d)));
  }
  function start(kind, p) {
    camera.updateMatrixWorld();
    const hit = pick(p.x, p.y);
    mode = kind;
    if (hit) spot = hit;
    else if (kind === 'turn') { if (spot && !inView(spot)) spot = null; }
    else { // beside the model: still toward the fingers, as deep as the middle of the view
      const w = canvas.clientWidth, h = canvas.clientHeight, ahead = camera.getWorldDirection(new THREE.Vector3());
      const ray = new THREE.Vector3((p.x / w) * 2 - 1, 1 - (p.y / h) * 2, 0.5).unproject(camera).sub(camera.position).normalize();
      spot = ray.multiplyScalar(camera.position.distanceTo(controls.target) / ray.dot(ahead)).add(camera.position);
    }
    if (spot) reach(spot);
  }
  function fingersNow() {
    const f = [...fingers.values()];
    if (f.length === 1) start('turn', f[0]);
    else if (f.length === 2) start('zoom', { x: (f[0].x + f[1].x) / 2, y: (f[0].y + f[1].y) / 2 });
    else mode = '';
  }

  // Before OrbitControls hears of it (capture), so its own start already counts with the new distance.
  const down = (e) => {
    if (e.pointerType === 'touch') { fingers.set(e.pointerId, at(e)); fingersNow(); return; }
    const other = e.ctrlKey || e.metaKey || e.shiftKey; // OrbitControls: with a key, left moves and right turns
    if (e.button === 1) start('zoom', at(e));
    else if ((e.button === 0 && !other) || (e.button === 2 && other)) start('turn', at(e));
    else mode = '';
  };
  const move = (e) => { if (fingers.has(e.pointerId)) fingers.set(e.pointerId, at(e)); };
  const up = (e) => { if (fingers.delete(e.pointerId) && fingers.size) fingersNow(); };
  const onWheel = (e) => {
    const p = at(e), now = performance.now();
    if (mode !== 'zoom' || now - wheel.at > 250 || Math.hypot(p.x - wheel.x, p.y - wheel.y) > 3) start('zoom', p);
    wheel = { at: now, ...p };
  };
  const doc = canvas.ownerDocument;
  canvas.addEventListener('pointerdown', down, true); canvas.addEventListener('wheel', onWheel, { capture: true, passive: true });
  doc.addEventListener('pointermove', move, true); doc.addEventListener('pointerup', up, true); doc.addEventListener('pointercancel', up, true);

  const step = controls.update.bind(controls), reset = controls.reset.bind(controls);
  controls.update = (dt) => {
    if (!spot || !mode) return step(dt);
    camera.updateMatrixWorld();
    camera.worldToLocal(before.copy(spot));
    const far = camera.position.distanceTo(controls.target);
    const moved = step(dt);
    const scale = far > 0 ? camera.position.distanceTo(controls.target) / far : 1;
    camera.updateMatrixWorld();
    camera.worldToLocal(after.copy(spot));
    // where the spot must be, seen from the camera, minus where it is now
    if (mode === 'turn') before.multiplyScalar(scale).sub(after); // stays under the finger
    else before.set(before.x * (scale - 1), before.y * (scale - 1), 0); // nearer on the same line; a two-finger move is left in
    before.negate().applyQuaternion(camera.quaternion);
    camera.position.add(before); controls.target.add(before);
    camera.updateMatrixWorld();
    return moved;
  };
  const clear = () => { spot = null; mode = ''; };
  controls.reset = () => { // the rest of a glide is dropped, or it would push the view away from home again
    clear();
    const glide = controls.enableDamping; controls.enableDamping = false; step(); reset(); controls.enableDamping = glide;
  };
  return {
    get spot() { return spot; }, clear,
    dispose() {
      canvas.removeEventListener('pointerdown', down, true); canvas.removeEventListener('wheel', onWheel, true);
      doc.removeEventListener('pointermove', move, true); doc.removeEventListener('pointerup', up, true); doc.removeEventListener('pointercancel', up, true);
    },
  };
}

/** Both for a viewer: turning and zooming around the touched spot of what scene shows. */
export function touchPivot({ THREE, renderer, scene, camera, controls, canvas }) {
  const picker = createPicker({ THREE, renderer, scene, camera }), pivot = pivotControls({ THREE, controls, camera, canvas, pick: picker.pick });
  return { pick: picker.pick, get spot() { return pivot.spot; }, clear: pivot.clear, dispose() { pivot.dispose(); picker.dispose(); } };
}
