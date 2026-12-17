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

// ---- Claude chat markdown (safe: parsed to blocks, built with createElement by the chat) ----
const { parseMarkdown, parseInline, safeHref } = await import('../../app/js/lib/markdown.js');

test('markdown: bold, italic, code, links; HTML stays plain text', () => {
  const c = parseInline('a **bold** and *it* and `x<b>` [site](https://a.example/p?q=1) <img src=x onerror=1> https://b.example.');
  assert.deepEqual(c.filter((n) => n.t !== 'text').map((n) => n.t), ['b', 'i', 'code', 'a', 'a']);
  assert.equal(c.find((n) => n.t === 'code').s, 'x<b>');
  assert.equal(c.filter((n) => n.t === 'a')[1].href, 'https://b.example');
  assert.ok(c.some((n) => n.t === 'text' && n.s.includes('<img src=x onerror=1>')), 'tags are text, never elements');
});

test('markdown: only http(s) links are made', () => {
  assert.equal(safeHref('javascript:alert(1)'), null);
  assert.equal(safeHref('https://x.example'), 'https://x.example');
  assert.deepEqual(parseInline('[bad](javascript:alert(1))').map((n) => n.t), ['text']);
});

test('markdown: fenced code, bullet and numbered lists, paragraphs', () => {
  const b = parseMarkdown('Intro\n\n- one\n- **two**\n\n1. a\n2. b\n\n```js\nconst x = "<b>";\n```\nend');
  assert.deepEqual(b.map((x) => x.t), ['p', 'ul', 'ol', 'code', 'p']);
  assert.equal(b[1].items.length, 2);
  assert.equal(b[3].text, 'const x = "<b>";');
});
