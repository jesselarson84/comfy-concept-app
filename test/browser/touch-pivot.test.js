// COMFY-626: both 3D views turn and zoom around the spot that is touched, with fingers and with a mouse.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from '../unit/helpers.js';
import { GLB } from '../mock-comfy.js';
import { launch } from './launch.js';

let s, browser, p, cdp;
const errors = [];
before(async () => {
  s = await startStack({ folderWorkflows: false, retired: false });
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 900, height: 700 }, hasTouch: true, serviceWorkers: 'block', deviceScaleFactor: 2 });
  p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await p.route(/\/api\/model\?|\/test-model\.glb/, (r) => r.fulfill({ contentType: 'model/gltf-binary', body: GLB }));
  await p.goto(s.base + '/'); await p.waitForFunction(() => window.conceptApp?.modelViewer && window.conceptApp.current);
  cdp = await ctx.newCDPSession(p);
});
after(async () => { await browser?.close(); await s?.close(); });

const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
async function glide(from, to, steps = 10) { // each finger from -> to
  for (let i = 1; i <= steps; i++) { await touch('touchMove', from.map(([x, y], k) => [x + (to[k][0] - x) * i / steps, y + (to[k][1] - y) * i / steps])); await p.waitForTimeout(16); }
}
/** The view as it is: where the spot is on the page, how far, and the camera. */
const view = () => p.evaluate(() => {
  const g = window.view3d, c = g.camera, r = g.renderer.domElement.getBoundingClientRect(), q = g.pivot.spot; c.updateMatrixWorld();
  const n = q?.clone().project(c);
  return { spot: q?.toArray(), at: n && [r.left + (n.x + 1) / 2 * r.width, r.top + (1 - n.y) / 2 * r.height], far: q && c.position.distanceTo(q), cam: c.position.toArray(), quat: c.quaternion.toArray(), idle: !g.raf, w: r.width, h: r.height, left: r.left, top: r.top };
});
const settle = async () => { await p.waitForTimeout(100); for (let i = 0; i < 60; i++) { const v = await view(); await p.waitForTimeout(50); const w = await view(); if (String(v.cam) === String(w.cam)) return w; } throw new Error('the view never comes to rest'); };
const close = (a, b, by, what) => assert.ok(a.every((x, i) => Math.abs(x - b[i]) <= by), `${what}: ${a} is not ${b}`);

const VIEWS = {
  'the viewer of Files': async () => { await p.evaluate(async () => { const v = window.conceptApp.modelViewer; await v.open({ filename: 'cube.glb', subfolder: '', type: 'output' }, {}); window.view3d = v; window.resetView3d = () => v.resetView(); }); assert.equal(await p.evaluate(() => window.view3d.state), 'ready'); },
  'the view of a finished build': async () => {
    await p.evaluate(async () => {
      window.conceptApp.modelViewer.close();
      const { ModelStage } = await import('/js/ui/model-stage.js'), g = window.view3d = new ModelStage(); window.resetView3d = () => g.reset.click();
      const host = document.createElement('div'); host.style.cssText = 'position:fixed;left:40px;top:60px;width:800px;height:560px;z-index:9999;background:#141414'; document.body.append(host);
      host.append(g.show('/test-model.glb')); for (const e of [g.el, g.box, g.view]) { e.style.height = '560px'; e.style.maxHeight = 'none'; }
    });
    await p.waitForFunction(() => window.view3d.box.dataset.state === 'ready');
  },
};
for (const [name, open] of Object.entries(VIEWS)) test(name, async () => {
  await open();
  await p.waitForTimeout(400);
  const home = await settle(), mid = [home.left + home.w / 2, home.top + home.h / 2];
  const on = [mid[0] + 60, mid[1] - 40]; // on the cube, away from the middle

  // one finger: the spot under it is found, nothing jumps, and it stays there while the model turns
  await touch('touchStart', [on]); await p.waitForTimeout(60);
  let v = await view();
  assert.ok(v.spot, 'found'); close(v.at, on, 1.5, 'the spot is under the finger'); close(v.cam, home.cam, 1e-6, 'touching alone moves nothing');
  const { far, spot } = v;
  await glide([on], [[on[0] + 140, on[1] + 50]]);
  v = await view(); close(v.at, on, 2, 'it stays there during the turn');
  await touch('touchEnd', []); v = await settle();
  close(v.at, on, 2, 'and after it glided out'); close([v.far], [far], far * 0.001, 'at the same distance');
  assert.ok(Math.abs(v.quat[1] - home.quat[1]) > 0.1, 'the model did turn');

  // pinch: the point between the fingers stays between them
  const two = (c, d) => [[c[0] - d, c[1]], [c[0] + d, c[1]]];
  await touch('touchStart', two(on, 40)); await p.waitForTimeout(60);
  v = await view(); close(v.at, on, 1.5, 'the spot between the fingers'); const was = v.far;
  await glide(two(on, 40), two(on, 80)); v = await view();
  close(v.at, on, 3, 'zooming in keeps it'); close([v.far], [was / 2], was * 0.03, 'twice as near');
  await glide(two(on, 80), two([on[0] - 90, on[1] + 70], 80), 14); await p.waitForTimeout(500); v = await view();
  close(v.at, [on[0] - 90, on[1] + 70], 4, 'and two fingers still move the model');
  // one finger lifts: the other goes on turning around what is under it
  await touch('touchEnd', [two([on[0] - 90, on[1] + 70], 80)[0]]); await p.waitForTimeout(60);
  await touch('touchEnd', []); await settle();

  // reset
  await p.evaluate(() => window.resetView3d()); v = await settle();
  close(v.cam, home.cam, 1e-4, 'reset goes home'); assert.equal(v.spot, undefined);

  // mouse wheel, toward the cursor
  await p.mouse.move(...on); await p.mouse.wheel(0, -300); v = await settle();
  close(v.at, on, 2, 'the wheel zooms toward the cursor'); close(v.spot, spot, far * 0.02, 'the same spot as under the finger'); assert.ok(v.far < far * 0.99);
  // COMFY-629: a turn that starts beside the model goes around its middle, not the last spot
  const middle = await p.evaluate(() => window.view3d.controls.target0.toArray()), off = [home.left + 12, home.top + home.h - 90];
  /** Turns from beside the model with drag(from, to): no jump, around the middle, and back on the model around the new spot. */
  const beside = async (what, from, press, drag, lift) => {
    assert.equal(await p.evaluate(([x, y]) => { const g = window.view3d, r = g.renderer.domElement.getBoundingClientRect(); return g.pivot.pick(x - r.left, y - r.top); }, from), null, `${what}: nothing there`);
    const was = await settle(); await press(from); await p.waitForTimeout(60);
    let w = await view(); close(w.spot, middle, 1e-6, `${what}: the middle`); close(w.cam, was.cam, 1e-6, `${what}: no jump`); close(w.quat, was.quat, 1e-6, `${what}: no jump`);
    const at = w.at, d = w.far;
    await drag(from, [from[0] + 90, from[1] - 20]); await lift(); w = await settle();
    close(w.at, at, 2, `${what}: the middle stays where it was on the screen`); close([w.far], [d], d * 0.001, `${what}: as far`);
    assert.ok(Math.abs(w.quat.reduce((n, q, i) => n + q * was.quat[i], 0)) < 0.99, `${what}: it did turn`);
  };
  const mouse = [async (a) => { await p.mouse.move(...a); await p.mouse.down(); }, (a, b) => p.mouse.move(...b, { steps: 8 }), () => p.mouse.up()];
  const finger = [(a) => touch('touchStart', [a]), (a, b) => glide([a], [b]), () => touch('touchEnd', [])];
  await beside('mouse, zoomed in', off, ...mouse); await beside('finger, zoomed in', off, ...finger);
  await touch('touchStart', [on]); await p.waitForTimeout(60); v = await view(); close(v.at, on, 1.5, 'on the model again: around that spot'); await touch('touchEnd', []); await settle();
  await beside('after a turn on the model', off, ...finger);
  // moved with the right button, so far that the middle is out of view
  await p.mouse.move(...mid); await p.mouse.down({ button: 'right' }); await p.mouse.move(mid[0] + home.w * 0.44, mid[1], { steps: 8 }); await p.mouse.up({ button: 'right' }); await settle();
  await p.mouse.move(...mid); await p.mouse.down({ button: 'right' }); await p.mouse.move(mid[0] + home.w * 0.44, mid[1], { steps: 8 }); await p.mouse.up({ button: 'right' }); await settle();
  await beside('moved out of view, mouse', off, ...mouse); assert.ok((await view()).at[0] > home.left + home.w, 'the middle is out of view');
  await beside('moved out of view, finger', off, ...finger);
  // pinching far in ends at the surface, never behind it
  await p.evaluate(() => window.resetView3d()); await settle();
  await p.mouse.move(...on); for (let i = 0; i < 40; i++) await p.mouse.wheel(0, -400);
  v = await settle(); close(v.at, on, 6, 'still under the cursor'); assert.ok(v.far > 0 && await p.evaluate(() => { const g = window.view3d; return !!g.pivot.pick(g.renderer.domElement.clientWidth / 2 + 60, g.renderer.domElement.clientHeight / 2 - 40); }), 'the surface is still in front');
  // it rests: no drawing while nobody touches it
  await p.waitForTimeout(200); assert.equal((await view()).idle, true);
  await p.evaluate(() => window.resetView3d()); await settle();
});
test('no page errors', () => assert.deepEqual(errors, []));
