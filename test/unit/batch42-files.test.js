// Batch 42 (files side): Files / viewer / thumbs / import sheet / service worker / CSS fixes.
// The browser modules run against a tiny fake DOM (no jsdom in this repo).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// ---- a tiny fake DOM ---------------------------------------------------------------------
const camel = (k) => k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
class ClassList {
  constructor() { this.s = new Set(); }
  add(...c) { c.forEach((x) => this.s.add(x)); }
  remove(...c) { c.forEach((x) => this.s.delete(x)); }
  contains(c) { return this.s.has(c); }
  toggle(c, force) { const on = force === undefined ? !this.s.has(c) : !!force; on ? this.s.add(c) : this.s.delete(c); return on; }
  [Symbol.iterator]() { return [...this.s][Symbol.iterator](); }
}
class Text { constructor(t) { this.nodeType = 3; this.data = String(t); this.parentElement = null; } get textContent() { return this.data; } }
class El {
  constructor(tag) {
    this.nodeType = 1; this.tagName = tag.toUpperCase(); this.classList = new ClassList(); this.dataset = {}; this.attrs = new Map();
    this.children = []; this.parentElement = null; this.listeners = {}; this.style = {}; this.hidden = false; this.scrollTop = 0; this.value = '';
    this.clientWidth = 400; this.offsetLeft = 0; this.offsetWidth = 40;
  }
  get id() { return this.getAttribute('id') || ''; }
  set id(v) { this.setAttribute('id', v); }
  get className() { return [...this.classList].join(' '); }
  set className(v) { this.classList = new ClassList(); String(v).split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c)); }
  get firstChild() { return this.children[0] || null; }
  get textContent() { return this.children.map((c) => c.textContent).join(''); }
  set textContent(t) { this.#set([new Text(t)]); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'value') this.value = String(v); if (k === 'class') this.className = v; }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  removeAttribute(k) { this.attrs.delete(k); }
  set src(v) { this.attrs.set('src', String(v)); }
  get src() { return this.attrs.get('src') || ''; }
  #set(nodes) { for (const c of this.children) c.parentElement = null; this.children = []; this.#add(nodes); }
  #add(nodes) { for (let n of nodes) { if (typeof n === 'string') n = new Text(n); if (n.parentElement) n.remove(); n.parentElement = this; this.children.push(n); } }
  append(...n) { this.#add(n); }
  replaceChildren(...n) {
    this.#set(n);
    if (this.classList.contains('history-list') && this.parentElement) this.parentElement.scrollTop = 0; // the browser clamps a collapsed scroller
  }
  insertBefore(n, ref) { if (n.parentElement) n.remove(); n.parentElement = this; const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(n); else this.children.splice(i, 0, n); return n; }
  remove() { if (this.parentElement) { this.parentElement.children = this.parentElement.children.filter((c) => c !== this); this.parentElement = null; } }
  contains(n) { for (let x = n; x; x = x.parentElement) if (x === this) return true; return false; }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter((x) => x !== f); }
  dispatchEvent(e) { for (const f of this.listeners[e.type] || []) f(e); }
  focus() {} scrollIntoView() {} scrollTo() {} click() { this.onclick?.({ preventDefault() {}, stopPropagation() {} }); this.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {}, target: this }); }
  getBoundingClientRect() { return { top: 0, bottom: 800, left: 0, right: 400, width: 400, height: 800 }; }
  closest(sel) { for (let x = this; x; x = x.parentElement) if (x.nodeType === 1 && matchOne(x, sel)) return x; return null; }
  matches(sel) { return matchOne(this, sel); }
  querySelectorAll(sel) { const out = []; const walk = (n) => { for (const c of n.children) { if (c.nodeType !== 1) continue; if (matchSel(c, sel, this)) out.push(c); walk(c); } }; walk(this); return out; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
function matchOne(el, compound) {
  const re = /(\.[\w-]+|#[\w-]+|\[[^\]]+\]|^[a-z][\w-]*)/gi;
  const parts = compound.match(re) || [];
  if (parts.join('') !== compound) throw new Error(`fake DOM: unsupported selector ${compound}`);
  return parts.every((p) => {
    if (p[0] === '.') return el.classList.contains(p.slice(1));
    if (p[0] === '#') return el.getAttribute('id') === p.slice(1);
    if (p[0] === '[') {
      const m = /^\[([\w-]+)(?:="?(.*?)"?)?\]$/.exec(p);
      const [, k, v] = m;
      const val = k.startsWith('data-') ? el.dataset[camel(k.slice(5))] : el.getAttribute(k);
      return v === undefined ? val !== undefined && val !== null : String(val) === v.replace(/\\(.)/g, '$1');
    }
    return el.tagName === p.toUpperCase();
  });
}
function matchSel(el, sel, scope) {
  const chain = sel.trim().split(/\s+/);
  const last = chain.pop();
  if (!matchOne(el, last)) return false;
  let x = el.parentElement;
  for (let i = chain.length - 1; i >= 0; i--) { while (x && x !== scope && !matchOne(x, chain[i])) x = x.parentElement; if (!x || x === scope) return false; x = x.parentElement; }
  return true;
}
const docListeners = {};
function installDom() {
  const body = new El('body');
  const fakeDoc = {
    body, hidden: false, scrollingElement: body,
    createElement: (t) => new El(t),
    createElementNS: (_, t) => new El(t),
    querySelector: (s) => body.querySelector(s),
    querySelectorAll: (s) => body.querySelectorAll(s),
    addEventListener: (t, f) => (docListeners[t] ||= []).push(f),
  };
  const mem = new Map();
  Object.assign(globalThis, {
    document: fakeDoc, window: globalThis, CSS: { escape: (s) => String(s) },
    localStorage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) },
    innerWidth: 400, innerHeight: 800,
    getComputedStyle: () => ({ overflowY: 'visible' }),
    requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame: (id) => clearTimeout(id),
  });
  if (!globalThis.history || globalThis.history.__fake !== true) {
    Object.defineProperty(globalThis, 'history', { configurable: true, value: { __fake: true, state: null, pushState(s) { this.state = s; }, replaceState(s) { this.state = s; }, go() {}, back() {} } });
  }
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { vibrate() {}, mediaDevices: undefined } });
  globalThis.addEventListener = () => {};
  return body;
}
installDom();
const clearBody = () => document.body.children.slice().forEach((c) => c.remove());

// A fetch that answers the app's endpoints. gates lets a test hold the history answer back.
const entry = (id, over = {}) => ({ id, createdAt: 1000 + Number(String(id).replace(/\D/g, '') || 0), images: [{ filename: `${id}.png`, subfolder: 'concept-app', type: 'output' }], files: [], prompt: `prompt ${id}`, workflow: 'w', project: null, folder: '', tags: null, favorite: false, ...over });
function mockFetch({ sessions = () => [{ entries: [] }], patch = () => ({}), gate = null, edits = [] } = {}) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url); calls.push({ url: u, opts });
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });
    if (u.startsWith('/api/history') && (opts.method || 'GET') === 'GET') { if (gate) await gate(opts); return ok({ sessions: sessions(opts) }); }
    if (u.startsWith('/api/history/') && opts.method === 'PATCH') { const r = patch(u); if (r instanceof Error) return { ok: false, status: 500, json: async () => ({ error: r.message }) }; return ok(r); }
    if (u === '/api/projects') return ok({ root: 'ACTIVE', projects: [] });
    if (u === '/api/tagger') return ok({ status: 'off', enabled: false, tagged: 0, total: 0 });
    if (u.startsWith('/api/editor/edits')) return ok({ edits });
    return ok({});
  };
  return calls;
}

const { HistoryView, pruneSelection, settleFavorites, showLoading, byProject } = await import('../../app/js/ui/history-view.js');
const { Viewer, paintSlide, syncSiblings } = await import('../../app/js/ui/viewer.js');
const { renderThumbs, setStatusClasses } = await import('../../app/js/ui/thumbs.js');
const { ImportSheet } = await import('../../app/js/ui/import-sheet.js');
const { closeTopLayer } = await import('../../app/js/ui/layers.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const views = [];
after(() => { for (const v of views) clearInterval(v.tagTimer); setTimeout(() => process.exit(process.exitCode || 0), 50).unref(); });
function makeView(opts = {}) {
  clearBody();
  const host = document.createElement('div'); document.body.append(host);
  const hv = new HistoryView(() => {}, () => {}, { host, onOpenEdit: () => { throw new Error('must not be called'); }, ...opts });
  views.push(hv);
  return hv;
}
const thumbIds = (hv) => hv.list.querySelectorAll('.thumb[data-id]').map((t) => t.dataset.id);

// ---- 1. edit projects never show in Files ------------------------------------------------
test('1. Files draws no edit tiles (Unsorted, real projects, or with Unsorted empty); edit data is not even fetched', async () => {
  const edits = [{ id: 'e1', name: 'Cut A', project: null, folder: '', duration: 5 }, { id: 'e2', name: 'Cut B', project: 'p1', folder: '', duration: 7 }];
  const calls = mockFetch({ sessions: () => [{ entries: [entry('a1'), entry('a2')] }], edits });
  const hv = makeView();
  hv.openProjects.add('unsorted');
  await hv.open();
  assert.deepEqual(thumbIds(hv).sort(), ['a1', 'a2']);
  assert.equal(hv.list.querySelectorAll('.is-edit').length, 0);
  assert.equal(hv.list.querySelectorAll('[data-edit]').length, 0);
  assert.equal(hv.list.querySelectorAll('.edit-badge').length, 0);
  assert.ok(!calls.some((c) => c.url.startsWith('/api/editor')), 'Files no longer asks for the edit list');
  // the symptom: with no normal pictures left, no Unsorted section and no edit tile appears either
  mockFetch({ sessions: () => [{ entries: [] }], edits });
  await hv.load();
  assert.equal(hv.list.querySelectorAll('.is-edit').length, 0);
  assert.equal(hv.list.querySelectorAll('.history-session').length, 0);
  // counts and stats only come from history entries
  assert.equal(hv.allEntries().length, 0);
  assert.equal(hv.edits, undefined);
});

test('1b. no edit styling or code left in Files (history-view.js, CSS), onOpenEdit still accepted', () => {
  const src = read('app/js/ui/history-view.js');
  assert.ok(!/editorApi|editStrip|refIndex|editLength|#editTiles|is-edit|edit-badge/.test(src.replace(/\/\/.*$/gm, '')));
  assert.ok(/onOpenEdit/.test(src), 'constructor option is still accepted');
  const css = ['styles.css', 'editor.css'].map((f) => read('app/' + f)).join('\n');
  assert.ok(!/\.is-edit|\.edit-badge|\.edit-len/.test(css));
  assert.ok(/\.ed-card-len/.test(css), 'the Edit page card length badge stays');
  // byProject (the Files grouping) takes entries only
  assert.equal(byProject([entry('x1')], { projects: [] }).length, 1);
});

// ---- 2. no jump to the top after delete / move --------------------------------------------
test('2. a reload keeps the drawn list (no Loading… flash) and the scroll position', async () => {
  assert.equal(showLoading([]), true);
  assert.equal(showLoading([{ entries: [] }]), false);
  let release; const gated = new Promise((r) => { release = r; });
  mockFetch({ sessions: () => [{ entries: [entry('a1'), entry('a2'), entry('a3')] }] });
  const hv = makeView();
  hv.openProjects.add('unsorted');
  await hv.open();
  assert.equal(thumbIds(hv).length, 3);
  hv.root.scrollTop = 640;
  mockFetch({ sessions: () => [{ entries: [entry('a1'), entry('a2')] }], gate: () => gated });
  const p = hv.load();
  await sleep(5);
  assert.equal(thumbIds(hv).length, 3, 'old tiles stay while the new list is on its way');
  assert.ok(!hv.list.textContent.includes('Loading'));
  assert.equal(hv.root.scrollTop, 640);
  release(); await p;
  assert.equal(thumbIds(hv).length, 2);
  assert.equal(hv.root.scrollTop, 640, 'scroll position restored after the redraw (the fake list collapse would reset it to 0)');
});

test('2b. the first load shows Loading…', async () => {
  let release; const gated = new Promise((r) => { release = r; });
  mockFetch({ sessions: () => [{ entries: [entry('a1')] }], gate: () => gated });
  const hv = makeView();
  const p = hv.load();
  await sleep(5);
  assert.ok(hv.list.textContent.includes('Loading'));
  release(); await p;
  assert.ok(!hv.list.textContent.includes('Loading'));
});

test('2c. an older, slower load cannot overwrite a newer one', async () => {
  let releaseSlow; const slow = new Promise((r) => { releaseSlow = r; });
  let n = 0;
  mockFetch({ sessions: () => (n === 1 ? [{ entries: [entry('old1')] }] : [{ entries: [entry('new1')] }]), gate: async () => { n++; if (n === 1) await slow; } });
  const hv = makeView();
  const first = hv.load();
  await sleep(5);
  await hv.load(); // the second one answers at once
  assert.deepEqual([...hv.entries.keys()], ['new1']);
  releaseSlow(); await first;
  assert.deepEqual([...hv.entries.keys()], ['new1'], 'the stale answer was dropped');
});

test('2d. the history call has a timeout (api.js) and a hung PC gives a plain message', async () => {
  const api = await import('../../app/js/api.js');
  assert.equal(api.HISTORY_TIMEOUT_MS, 20000);
  assert.match(read('app/js/api.js'), /AbortSignal\.timeout\(timeoutMs\)/);
  let seen;
  globalThis.fetch = async (url, opts) => { seen = opts; throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); };
  await assert.rejects(api.getHistory(false), /did not answer in time/);
  assert.ok(seen.signal instanceof AbortSignal, 'the signal is passed to fetch');
  const hv = makeView();
  await hv.load();
  assert.match(hv.list.textContent, /did not answer in time/, 'Files shows the error, not Loading forever');
});

// ---- 3. selection -------------------------------------------------------------------------
test('3a. pruneSelection / a search change drops selected items that are no longer shown', async () => {
  const s = new Set(['a', 'b', 'c']);
  assert.equal(pruneSelection(s, [{ id: 'b' }]), true);
  assert.deepEqual([...s], ['b']);
  assert.equal(pruneSelection(s, [{ id: 'b' }]), false);

  mockFetch({ sessions: () => [{ entries: [entry('a1', { prompt: 'red rocket' }), entry('a2', { prompt: 'blue boat' })] }] });
  const hv = makeView();
  hv.openProjects.add('unsorted');
  await hv.open();
  hv.startSelect('a1'); hv.toggleSelect('a2');
  assert.equal(hv.selected.size, 2);
  hv.filter.q = 'rocket'; hv.render();
  assert.deepEqual([...hv.selected], ['a1']);
  assert.equal(hv.count.textContent, '1', 'the selection bar follows');
  hv.filter.q = 'zzz-nothing'; hv.render();
  assert.equal(hv.selected.size, 0);
  assert.equal(hv.selecting, false, 'selection mode ends when nothing selected is shown any more');
});

test('3b. Favorite on a selection: only the ids the server accepted get the flag; failures are counted', async () => {
  assert.deepEqual(settleFavorites(['a', 'b'], [{ status: 'fulfilled' }, { status: 'rejected', reason: new Error('boom') }]), { ok: ['a'], failed: ['b'], firstError: 'boom' });
  mockFetch({ sessions: () => [{ entries: [entry('a1'), entry('a2')] }], patch: (u) => (u.endsWith('/a2') ? new Error('disk full') : {}) });
  const hv = makeView();
  hv.openProjects.add('unsorted');
  await hv.open();
  hv.startSelect('a1'); hv.toggleSelect('a2');
  await hv.favoriteSelected();
  assert.equal(hv.entries.get('a1').favorite, true);
  assert.equal(hv.entries.get('a2').favorite, false, 'a failed call must not show a star');
  const t = document.querySelector('#toast').textContent;
  assert.match(t, /1 of 2 could not be added/);
  assert.ok(!/^Added/.test(t));
  // all ok: the normal toast
  mockFetch({ sessions: () => [], patch: () => ({}) });
  hv.entries.get('a2').favorite = false;
  await hv.favoriteSelected();
  assert.match(document.querySelector('#toast').textContent, /^Removed 2 from Favorites|^Added 2 to Favorites/);
});

test('3c. a favourite on one picture of a multi-picture entry reaches its siblings (viewer)', async () => {
  const mk = (n) => ({ key: `e1:${n}`, historyId: 'e1', image: { filename: `e1_${n}.png`, subfolder: 's', type: 'output' }, favorite: false, count: 3 });
  const items = [mk(0), mk(1), mk(2), { key: 'z', historyId: 'z', image: { filename: 'z.png', subfolder: '', type: 'output' }, favorite: false }];
  clearBody();
  let fails = false;
  const v = new Viewer({ onFavorite: async () => { if (fails) throw new Error('nope'); } });
  v.open(() => items, 0);
  await v.favorite();
  assert.deepEqual(items.map((i) => i.favorite), [true, true, true, false]);
  fails = true;
  await v.favorite();
  assert.equal(items[0].favorite, true, 'a failed call is rolled back on the picture itself');
  assert.equal(items[1].favorite, true);
  const solo = [{ historyId: 'q', favorite: true }, { historyId: 'r', favorite: false }];
  syncSiblings(solo, solo[0]); assert.equal(solo[1].favorite, false);
});

test('3d. typing in the search box redraws once, after a pause', async () => {
  mockFetch({ sessions: () => [{ entries: [entry('a1')] }] });
  const hv = makeView();
  await hv.open();
  let renders = 0; const orig = hv.render.bind(hv); hv.render = () => { renders++; return orig(); };
  for (const q of ['r', 'ro', 'roc']) { hv.search.value = q; hv.search.dispatchEvent({ type: 'input' }); }
  assert.equal(renders, 0, 'nothing redrawn while typing');
  await sleep(260);
  assert.equal(renders, 1);
  assert.equal(hv.filter.q, 'roc');
});

test('3e. HistoryView has both toggle() (open / close) and toggleSelect(id)', async () => {
  assert.equal(typeof HistoryView.prototype.toggle, 'function');
  assert.equal(typeof HistoryView.prototype.toggleSelect, 'function');
  assert.notEqual(HistoryView.prototype.toggle, HistoryView.prototype.toggleSelect);
  mockFetch({ sessions: () => [{ entries: [entry('a1')] }] });
  const hv = makeView();
  await hv.toggle();
  assert.equal(hv.on, true);
  hv.toggle();
  assert.equal(hv.on, false);
  hv.startSelect('a1'); hv.toggleSelect('a1'); // the last one off leaves selection mode, as before
  assert.equal(hv.selecting, false);
  assert.equal((read('app/js/ui/history-view.js').match(/^  toggle\(/gm) || []).length, 1);
});

// ---- 4. viewer ------------------------------------------------------------------------------
test('4a. a slide never keeps the previous picture: src cleared, thumbnail behind until the full one loads', () => {
  clearBody();
  const img = document.createElement('img'); const slide = document.createElement('div'); slide.append(img);
  const a = { image: { filename: 'a.png', subfolder: 's', type: 'output' } }, b = { image: { filename: 'b.png', subfolder: 's', type: 'output' } };
  paintSlide(slide, a);
  assert.match(img.getAttribute('src'), /a\.png/);
  assert.match(slide.style.backgroundImage, /\/api\/poster\?filename=a\.png/, 'the cached thumbnail stands in');
  img.onload(); assert.equal(slide.style.backgroundImage, '', 'thumbnail dropped once the picture is there');
  // swapping to b: the old bitmap's src is gone before the new one is set
  const seen = [];
  const set = img.setAttribute.bind(img); const rm = img.removeAttribute.bind(img);
  img.removeAttribute = (k) => { seen.push(`rm:${k}`); rm(k); };
  Object.defineProperty(img, 'src', { get() { return img.attrs.get('src') || ''; }, set(v) { seen.push('src'); img.attrs.set('src', v); } });
  paintSlide(slide, b);
  assert.deepEqual(seen, ['rm:src', 'src']);
  assert.match(slide.style.backgroundImage, /filename=b\.png/);
  assert.notEqual(slide.style.backgroundImage, `url("${img.getAttribute('src')}")`, 'thumb differs from the full picture');
  seen.length = 0; paintSlide(slide, b); assert.deepEqual(seen, [], 'same picture: untouched');
  void set;
});

test('4b. go(): a swipe still settling is finished BEFORE the next index is worked out', () => {
  clearBody();
  const items = [0, 1, 2, 3].map((i) => ({ key: `k${i}`, image: { filename: `${i}.png`, subfolder: '', type: 'output' } }));
  const v = new Viewer({});
  v.open(() => items, 0);
  v.go(1);                    // animating to 1, index still 0
  assert.equal(v.index, 0);
  v.go(1);                    // must settle the first (index 1), then go on to 2
  v.track.dispatchEvent({ type: 'transitionend' });
  assert.equal(v.index, 2, 'two swipes in a row move two pictures (it used to land on 1 twice)');
});

test('4c. an empty list closes the viewer instead of "1 / 0"', () => {
  clearBody();
  const v = new Viewer({});
  let closed = 0; v.onClose = () => closed++;
  v.open(() => [], 0);
  assert.equal(v.root.hidden, true);
  assert.equal(closed, 1);
  // deleting the last picture while open: refresh() closes
  const items = [{ key: 'a', image: { filename: 'a.png', subfolder: '', type: 'output' } }];
  v.open(() => items, 0);
  assert.equal(v.root.hidden, false);
  items[0].deleted = true;
  v.refresh();
  assert.equal(v.root.hidden, true);
  assert.ok(!/1 \/ 0/.test(v.counter.textContent));
});

// ---- 5. thumbs keep their classes --------------------------------------------------------------
test('5. renderThumbs keeps is-3d / is-video / ph-* / has-still when it repaints a tile', () => {
  clearBody();
  const box = document.createElement('div');
  const it = { key: 'j1', status: 'done', files: [{ filename: 'm.glb', subfolder: '', type: 'output' }], meta: {} };
  renderThumbs(box, [it], () => {}, null);
  const el = box.children[0];
  assert.ok(el.classList.contains('s-done') && el.classList.contains('is-file'));
  el.classList.add('is-3d', 'ph-3d', 'has-still', 'is-video');
  renderThumbs(box, [{ ...it, status: 'done', progress: 1 }], () => {}, null);
  for (const c of ['is-3d', 'ph-3d', 'has-still', 'is-video', 'thumb', 'is-file']) assert.ok(box.children[0].classList.contains(c), c);
  renderThumbs(box, [{ ...it, status: 'running', files: [], image: { filename: 'x.png', subfolder: '', type: 'output' } }], () => {}, null);
  const c = box.children[0].classList;
  assert.ok(c.contains('s-running') && !c.contains('s-done') && !c.contains('is-file'), 'status and file classes follow the item');
  assert.ok(c.contains('is-3d'));
  assert.ok(!/el\.className\s*=/.test(read('app/js/ui/thumbs.js')));
  void setStatusClasses;
});

// ---- 6. service worker --------------------------------------------------------------------------
function loadSw({ fetchImpl, cached = {} }) {
  const listeners = {};
  const puts = [];
  const cache = { put: async (r, res) => puts.push([r, res]), match: async (r) => cached[typeof r === 'string' ? r : r.url] };
  const ctx = {
    self: { addEventListener: (t, f) => (listeners[t] = f) }, location: { origin: 'http://pc' }, URL, Promise, setTimeout, clearTimeout,
    caches: { open: async () => cache, match: async (r) => cached[typeof r === 'string' ? r : r.url], keys: async () => [], delete: async () => true },
    fetch: fetchImpl, console,
  };
  vm.createContext(ctx);
  vm.runInContext(read('app/sw.js'), ctx);
  const respond = (req) => { let p; listeners.fetch({ request: req, respondWith: (x) => (p = x) }); return p; };
  return { respond, puts };
}
const req = (pathname, mode = 'cors') => ({ url: `http://pc${pathname}`, method: 'GET', mode });

test('6a. SW: a hanging network falls back to the cached shell after ~3 s (navigation and shell files)', async () => {
  const cachedIndex = { cached: 'index' }, cachedJs = { cached: 'js' };
  const hang = () => new Promise(() => {});
  const { respond } = loadSw({ fetchImpl: hang, cached: { '/index.html': cachedIndex, 'http://pc/js/main.js': cachedJs } });
  const t0 = Date.now();
  assert.equal(await respond(req('/', 'navigate')), cachedIndex);
  const dt = Date.now() - t0;
  assert.ok(dt >= 2800 && dt < 4500, `fell back after ${dt} ms`);
  assert.equal(await respond(req('/js/main.js')), cachedJs);
});

test('6b. SW: a fast network wins and still refreshes the cache; a late one is not dropped; API requests untouched', async () => {
  const net = { ok: true, clone() { return { ok: true, cloned: true }; } };
  const { respond, puts } = loadSw({ fetchImpl: async () => net, cached: { 'http://pc/js/main.js': { cached: true } } });
  assert.equal(await respond(req('/js/main.js')), net);
  await sleep(10);
  assert.equal(puts.length, 1, 'cache refreshed from the network answer');
  // offline: the network rejects at once -> cache, no 3 s wait
  const off = loadSw({ fetchImpl: async () => { throw new Error('offline'); }, cached: { '/index.html': { cached: 'idx' } } });
  const t0 = Date.now();
  assert.deepEqual(await off.respond(req('/', 'navigate')), { cached: 'idx' });
  assert.ok(Date.now() - t0 < 500);
  // nothing cached and the network is slow: keeps waiting for the network instead of failing
  const slow = loadSw({ fetchImpl: () => new Promise((r) => setTimeout(() => r(net), 3300)), cached: {} });
  assert.equal(await slow.respond(req('/js/other.js')), net);
  // /api is not handled by the worker, but for the lists it keeps for when the PC is away (offline.test.js)
  let handled = false;
  const api = loadSw({ fetchImpl: async () => net });
  const listeners = []; void listeners;
  const p = api.respond(req('/api/pc/now'));
  handled = p !== undefined;
  assert.equal(handled, false);
});

// ---- 7. overscroll + 8. touch targets ---------------------------------------------------------
test('7. CSS: no pull-to-refresh bounce on the page, Files list contains its overscroll', () => {
  const css = read('app/styles.css');
  assert.match(css, /html, body \{ overscroll-behavior: none;/);
  assert.match(css, /\.history \{[^}]*overscroll-behavior: contain;/);
  assert.match(css, /\.panel \{[^}]*overscroll-behavior: contain;/);
});

test('8a. CSS: 44px hit areas for the select-all circle, chip ✕ and filter button (look unchanged)', () => {
  const css = read('app/styles.css');
  assert.match(css, /\.sel-all \{ position: relative; \}/);
  assert.match(css, /\.sel-all::after \{ inset: -10px; \}/); // 24 + 20 = 44
  assert.match(css, /\.hchip \.x::after \{ inset: -12px; \}/);
  assert.match(css, /\.hfilter-btn::after \{ inset: -6px; \}/); // 32 + 12 = 44
  assert.match(css, /\.sel-all::after, \.hchip \.x::after, \.hfilter-btn::after \{ content: ''; position: absolute; \}/);
  assert.match(css, /\.hchip \.x \{ position: relative;/);
  assert.match(css, /\.sel-all \{ display: none; width: 24px; height: 24px;/, 'the 24px look stays');
  assert.match(css, /\.hfilter-btn \{[^}]*height: 32px;/);
});

test('8b. recording sheet: Back closes it and stops the microphone', async () => {
  clearBody();
  let stopped = 0, recState = 'inactive';
  class FakeRecorder { constructor() { this.state = 'inactive'; } start() { this.state = 'recording'; recState = 'recording'; } stop() { this.state = 'inactive'; recState = 'inactive'; setTimeout(() => this.onstop?.(), 0); } static isTypeSupported() { return false; } }
  globalThis.MediaRecorder = FakeRecorder;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { vibrate() {}, mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => stopped++ }] }) } } });
  const button = document.createElement('button');
  const sheet = new ImportSheet({ button, upload: async () => ({}), onImported: async () => {} });
  await sheet.record();
  assert.ok(document.querySelector('.rec-sheet'), 'the recording sheet is up');
  assert.equal(recState, 'recording');
  assert.equal(closeTopLayer(), true, 'the sheet is a back-button layer');
  assert.equal(document.querySelector('.rec-sheet'), null);
  assert.equal(recState, 'inactive');
  assert.equal(stopped, 1, 'the microphone track was stopped');
  // Cancel button: still works and does not leave a layer behind
  await sheet.record();
  document.querySelector('[data-act="cancel"]').click();
  assert.equal(document.querySelector('.rec-sheet'), null);
  assert.equal(closeTopLayer(), false, 'no layer left over');
});
