// batch 40: the shared layer stack for Android Back (app/js/ui/layers.js), items 186/187/188/176.
import test from 'node:test';
import assert from 'node:assert/strict';

// A tiny browser: window (events) + a history with entries and an async popstate.
const listeners = [];
const entries = [{ section: true, stale: 1 }];
let idx = 0;
const fire = () => setTimeout(() => { for (const l of [...listeners]) l({ type: 'popstate' }); }, 0);
globalThis.window = { addEventListener: (t, fn) => { if (t === 'popstate') listeners.push(fn); } };
globalThis.history = {
  get state() { return entries[idx]; },
  get length() { return entries.length; },
  pushState(s) { entries.splice(idx + 1); entries.push(s); idx++; },
  replaceState(s) { entries[idx] = s; },
  back() { if (idx > 0) { idx--; fire(); } },
  go(n) { idx = Math.max(0, idx + n); fire(); },
};
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

const userBack = () => { if (idx > 0) { idx--; fire(); } }; // the browser's own Back button
const L = await import('../../app/js/ui/layers.js');

test('a state left by a reload is dropped on load (188)', () => {
  assert.equal(history.state, null);
});

test('openLayer pushes one entry and keeps the section flags (187)', async () => {
  history.replaceState({ history: true });
  const closed = [];
  const a = L.openLayer(() => closed.push('a'));
  assert.equal(history.length, 2);
  assert.equal(history.state.history, true);
  assert.equal(history.state.layer != null, true);
  // the user's Back closes only the topmost layer
  const b = L.openLayer(() => closed.push('b'));
  userBack(); await wait();
  assert.deepEqual(closed, ['b']);
  assert.equal(L._layerStackSize(), 1);
  userBack(); await wait();
  assert.deepEqual(closed, ['b', 'a']);
  assert.equal(history.state.history, true);
  assert.equal(L._layerStackSize(), 0);
  void a; void b;
});

test('releasing a layer pops its entry; a push right after waits for it (186)', async () => {
  const base = idx;
  const a = L.openLayer(() => {});
  assert.equal(idx, base + 1);
  a.release();
  const b = L.openLayer(() => {}); // e.g. a menu row that opens a sheet
  await wait(60);
  assert.equal(L._layerStackSize(), 1);
  assert.equal(history.state.layer != null, true);
  assert.equal(history.state.history, true);
  b.release(); await wait(60);
  assert.equal(history.state.layer, undefined);
  assert.equal(L._layerStackSize(), 0);
});

test('closeTopLayer runs the callback once and pops history', async () => {
  let n = 0;
  L.openLayer(() => { n++; });
  assert.equal(L.closeTopLayer(), true);
  await wait(60);
  assert.equal(n, 1);
  assert.equal(L.closeTopLayer(), false);
  assert.equal(history.state.layer, undefined);
});

test('the captions step uses a layer: Back goes to set-up (176)', async () => {
  const draft = { step: 'captions' };
  L.openLayer(() => { draft.step = 'setup'; });
  userBack(); await wait();
  assert.equal(draft.step, 'setup');
  assert.equal(history.state.history, true);
});

test('code that closes a section with history.back() while a layer is open keeps the layer', async () => {
  history.replaceState({ viewer: true });
  history.pushState({ viewer: true, extra: 1 }); // like the viewer's own entry
  let closed = 0;
  L.openLayer(() => { closed++; });
  history.back(); // the viewer closing itself
  await wait(60);
  assert.equal(closed, 0);
  assert.equal(L._layerStackSize(), 1);
  assert.equal(history.state.layer != null, true);
  assert.equal(history.state.extra, undefined);
  L.closeTopLayer(); await wait(60);
});
