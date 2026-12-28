// Batch 43 (agent B): Files / viewer / overlay / projects / Drive folder / Kid mode caches / service worker / ComfyUI tweaks.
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
    removeEventListener: (t, f) => { docListeners[t] = (docListeners[t] || []).filter((x) => x !== f); },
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const entry = (id, over = {}) => ({ id, createdAt: 1000 + Number(String(id).replace(/\D/g, '') || 0), images: [{ filename: `${id}.png`, subfolder: 'concept-app', type: 'output' }], files: [], prompt: `prompt ${id}`, workflow: 'w', project: null, folder: '', tags: null, favorite: false, ...over });
const headers = (o = {}) => ({ get: (k) => o[k] ?? o[k.toLowerCase()] ?? null });
function mockFetch({ sessions = () => [{ entries: [] }], projects = { root: 'ACTIVE', projects: [] }, extra = null } = {}) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url); calls.push({ url: u, opts });
    const ok = (body) => ({ ok: true, status: 200, headers: headers(), json: async () => body });
    const x = extra?.(u, opts); if (x) return x;
    if (u.startsWith('/api/history') && (opts.method || 'GET') === 'GET') return ok({ sessions: sessions(opts) });
    if (u === '/api/projects') return ok(typeof projects === 'function' ? projects() : projects);
    if (u === '/api/tagger') return ok({ status: 'off', enabled: false, tagged: 0, total: 0 });
    return ok({});
  };
  return calls;
}
mockFetch();

const { HistoryView, Sheet, deleteScopeText } = await import('../../app/js/ui/history-view.js');
const { sameSearch } = await import('../../app/js/lib/history-filter.js');
const { Overlay } = await import('../../app/js/ui/overlay.js');
const api = await import('../../app/js/api.js');
const projects = await import('../../app/js/ui/projects.js');
const thumbCache = await import('../../app/js/lib/thumb-cache.js');
const { ModelThumbs, stats } = await import('../../app/js/ui/model-thumbs.js');
const { DriveFolderSheet } = await import('../../app/js/ui/drive-folder.js');

const views = [];
after(() => { for (const v of views) clearInterval(v.tagTimer); setTimeout(() => process.exit(process.exitCode || 0), 50).unref(); });
function makeView(opts = {}) {
  clearBody();
  const host = document.createElement('div'); document.body.append(host);
  const hv = new HistoryView(() => {}, () => {}, { host, ...opts });
  views.push(hv);
  return hv;
}
const setKid = (on) => { document.body.classList.toggle('kid-mode', on); document.body.classList.remove('kid-pending'); };

// ---- COMFY-284: the overlay keeps the state underneath (first: no layers.js Backs in flight yet) --------------------------------------------
test('284. Overlay.show pushes its entry on top of Files\' state ({ history: true } stays)', async () => {
  // every state written to the fake history (pushes may wait in layers.js behind a Back of its own)
  const log = []; let cur = null;
  Object.defineProperty(history, 'state', { configurable: true, get: () => cur, set: (v) => { cur = v; log.push(v); } });
  history.state = { history: true };
  const o = new Overlay('t-ov', 'Test');
  o.root.hidden = true; // (the fake DOM keeps h()'s hidden as an attribute)
  o.show();
  await sleep(800);
  assert.ok(log.some((st) => st?.overlay === 't-ov' && st.history === true && !st.viewer), JSON.stringify(log));
  o.root.hidden = true; // (close() is not under test; its :not() selector is beyond the fake DOM)
  // replace (swiping from the viewer): the viewer's flag goes, Files' stays
  log.length = 0; cur = { history: true, viewer: true };
  o.show({ replace: true });
  await sleep(800);
  assert.ok(log.some((st) => st?.overlay === 't-ov' && st.history === true && !st.viewer), JSON.stringify(log));
  o.root.hidden = true;
  Object.defineProperty(history, 'state', { configurable: true, writable: true, value: null });
});

// ---- COMFY-287 (a): the Filters sheet closed any way shows the filters -----------------------
test('287a. Filters: a pick then closing the sheet without Show (outside / Back) redraws the list', async () => {
  mockFetch({ sessions: () => [{ entries: [entry('a1'), entry('a2', { favorite: true })] }] });
  const hv = makeView();
  await hv.open();
  assert.equal(hv.chips.hidden, true);
  hv.openFilters();
  const sheetEl = document.body.querySelector('.filter-sheet');
  const favBtn = sheetEl.querySelector('[data-fav]');
  favBtn.dispatchEvent({ type: 'click', currentTarget: favBtn, target: favBtn, preventDefault() {} });
  assert.equal(hv.filter.fav, true);
  assert.equal(hv.chips.hidden, true, 'not drawn yet while the sheet is open');
  document.body.querySelector('.sheet-scrim').click(); // tap outside
  assert.equal(hv.chips.hidden, false, 'the chip shows once the sheet closed');
  assert.match(hv.list.textContent, /1 result/);
  // Sheet: afterClose runs once, whichever way it closes; never for a sheet that was not open
  const s = new Sheet(); let n = 0; s.afterClose = () => n++;
  s.close(); assert.equal(n, 0);
  s.open('T', []); s.close(); s.close(); assert.equal(n, 1);
});

// ---- COMFY-326: the To date box works ---------------------------------------------------------
test('326. Filters: the To date alone sets the date filter; From + To make a range; both empty = no date filter', async () => {
  mockFetch({ sessions: () => [{ entries: [entry('a1')] }] });
  const hv = makeView();
  await hv.open();
  hv.openFilters('date');
  const sheetEl = document.body.querySelector('.filter-sheet');
  const to = sheetEl.querySelectorAll('input').find((i) => i.getAttribute('aria-label') === 'To');
  const from = sheetEl.querySelectorAll('input').find((i) => i.getAttribute('aria-label') === 'From');
  to.value = '2026-01-31'; to.dispatchEvent({ type: 'change' });
  assert.deepEqual(hv.filter.date, { from: '', to: '2026-01-31' });
  from.value = '2026-01-01'; from.dispatchEvent({ type: 'change' });
  assert.deepEqual(hv.filter.date, { from: '2026-01-01', to: '2026-01-31' });
  from.value = ''; to.value = ''; to.dispatchEvent({ type: 'change' });
  assert.equal(hv.filter.date, null);
  document.body.querySelector('.sheet-scrim').click();
});

// ---- COMFY-287 (b) + COMFY-328 (c): groups while filtering -------------------------------------
test('287b. drag onto a closed group while filtering opens it (filterClosed), not only openProjects', () => {
  const src = read('app/js/ui/history-view.js');
  const auto = src.slice(src.indexOf('#autoOpen() {'), src.indexOf('async #dragEnd'));
  assert.match(auto, /this\.#isOpen\(key\)/);
  assert.match(auto, /isFiltering\(this\.filter\)\) this\.filterClosed\.delete\(key\); else this\.openProjects\.add\(key\)/);
});

test('328c. sameSearch: typing on / backspacing is the same search; other words or filters are a new one', () => {
  const f = (q, o = {}) => ({ q, fav: false, types: new Set(), models: new Set(), tags: new Set(), date: null, ...o });
  assert.equal(sameSearch(f('rock'), f('rocket')), true);
  assert.equal(sameSearch(f('rocket'), f('rock')), true);
  assert.equal(sameSearch(f('rocket'), f('boat')), false);
  assert.equal(sameSearch(f('rocket'), f('rocket', { fav: true })), false);
  assert.equal(sameSearch(f('', { types: new Set(['video']) }), f('', { types: new Set(['video']) })), true);
  assert.equal(sameSearch(f('', { types: new Set(['video']) }), f('', { types: new Set(['image']) })), false);
  assert.equal(sameSearch(f('', { date: { key: 'today' } }), f('', { date: { key: 'week' } })), false);
  assert.equal(sameSearch(null, f('x')), false);
});

test('328c. a group closed in one search opens again in the next (and after the search box is emptied)', async () => {
  mockFetch({ sessions: () => [{ entries: [entry('a1', { prompt: 'red rocket' }), entry('a2', { prompt: 'blue boat' })] }] });
  const hv = makeView();
  await hv.open();
  hv.filter.q = 'rocket'; hv.render();
  hv.list.querySelector('.history-session h3').click(); // close Unsorted in this search
  assert.ok(hv.filterClosed.has('unsorted'));
  hv.filter.q = 'rocke'; hv.render();
  assert.ok(hv.filterClosed.has('unsorted'), 'refining the same search keeps it closed');
  hv.filter.q = 'boat'; hv.render();
  assert.equal(hv.filterClosed.size, 0, 'a new search opens it again');
  hv.list.querySelector('.history-session h3').click();
  hv.filter.q = ''; hv.render(); // emptied by hand (not via Clear)
  hv.filter.q = 'boat'; hv.render();
  assert.equal(hv.filterClosed.size, 0);
});

// ---- COMFY-298: video previews are not retried on every load ------------------------------------
test('298. sendPreviews marks a video as in progress before the slow clip sheet; a failed clip of a tagged video is not re-sent', () => {
  const src = read('app/js/ui/history-view.js');
  const body = src.slice(src.indexOf('async sendPreviews()'), src.indexOf('  render() {'));
  const add = body.indexOf('this.previewing.add(e.id);\n      const grid');
  assert.ok(add > 0 && add < body.indexOf('await clipSheet('), 'previewing.add comes before await clipSheet');
  assert.match(body, /else if \(!tagged\) await send\(e, await firstFrame/);
});

// ---- COMFY-286: the delete-project confirm names its video edits ---------------------------------
test('286. deleteScopeText says "and its N video edits" when the dry answer counts them', () => {
  assert.equal(deleteScopeText({ kind: 'project', label: 'Rockets', entries: 3, edits: 2, ids: [] }),
    'Delete the project "Rockets" and its 2 video edits? 3 outputs in it are deleted from the PC too (Drive copies go to the Drive trash). Your own files in it stay on Drive.');
  assert.match(deleteScopeText({ kind: 'project', label: 'R', entries: 0, edits: 1 }), /^Delete the project "R" and its 1 video edit\? Your own/);
  assert.match(deleteScopeText({ kind: 'project', label: 'R', entries: 0 }), /It is empty\./);
  assert.match(deleteScopeText({ kind: 'group', label: 'Apps', entries: 1, ids: ['p1', 'p2'] }), /^Delete the folder "Apps" and its 2 projects\? 1 output in it is deleted/);
  assert.doesNotMatch(deleteScopeText({ kind: 'folder', label: 'Night', entries: 2 }), /Your own files/);
});

// ---- COMFY-285: a deleted folder / project is not sent again ------------------------------------
test('285. getCurrentFolder drops a folder the project no longer has; scopeDeleted resets the pick; onScopeDeleted runs', async () => {
  let folders = ['Night', 'Yachts', 'Yachts/Day'];
  mockFetch({ projects: () => ({ root: 'ACTIVE', available: true, projects: [{ id: 'p1', name: 'Boats', group: [], folders: [...folders] }] }) });
  await projects.loadProjects();
  const host = document.createElement('div');
  const chip = new projects.ProjectChip(host);
  chip.sheet.pick = async () => ({ project: 'p1', folder: 'night' });
  await chip.open();
  assert.equal(projects.getCurrentFolder(), 'night', 'known (case does not matter)');
  folders = ['Yachts', 'Yachts/Day'];
  await projects.loadProjects();
  assert.equal(projects.getCurrentFolder(), '', 'gone from the project: not sent (the next Run would make it again)');
  // a folder picked from Drive that the app does not know yet is kept
  chip.sheet.pick = async () => ({ project: 'p1', folder: 'Made in Drive' });
  await chip.open();
  assert.equal(projects.getCurrentFolder(), 'Made in Drive');
  projects.scopeDeleted({ project: 'p1', folder: 'made in drive' });
  assert.equal(projects.getCurrentFolder(), '', 'Files deleted it');
  chip.sheet.pick = async () => ({ project: 'p1', folder: 'Yachts/Day' });
  await chip.open();
  projects.scopeDeleted({ project: 'p1', folder: 'Yachts' });
  assert.equal(projects.getCurrentFolder(), '', 'a folder inside the deleted one');
  projects.scopeDeleted({ project: 'p1' });
  assert.equal(projects.getCurrentProject(), null, 'the project itself');
  assert.match(chip.where.textContent, /ACTIVE|Unsorted|Saves to/);
  // HistoryView: the hook runs after a delete
  const seen = [];
  mockFetch({ extra: (u, o) => (u === '/api/projects/delete' ? { ok: true, status: 200, headers: headers(), json: async () => (JSON.parse(o.body).dry ? { kind: 'folder', label: 'Night', entries: 0, ids: [] } : { deleted: [], refused: [], removed: true }) } : null) });
  const hv = makeView({ onScopeDeleted: (s) => seen.push(s) });
  const p = hv.deleteScope({ project: 'p1', folder: 'Night' });
  await sleep(5);
  document.body.querySelector('[data-act="confirm"]').click();
  await p;
  assert.deepEqual(seen, [{ project: 'p1', folder: 'Night' }]);
});

// ---- COMFY-271 backstop: Kid mode Save / Share ---------------------------------------------------
test('271. kidHides: not a kid device -> false without asking; X-Kid-Mode / error / no answer -> hidden; 405 -> a GET', async () => {
  setKid(false);
  let n = 0;
  assert.equal(await api.kidHides(['/comfy/view?a'], { fetchImpl: async () => { n++; return { ok: true, status: 200, headers: headers() }; } }), false);
  assert.equal(n, 0);
  setKid(true);
  assert.equal(await api.kidHides(['/a', '/b'], { fetchImpl: async () => ({ ok: true, status: 200, headers: headers() }) }), false);
  assert.equal(await api.kidHides(['/a', '/b'], { fetchImpl: async (u) => ({ ok: true, status: 200, headers: headers(u === '/b' ? { 'X-Kid-Mode': 'hidden' } : {}) }) }), true);
  assert.equal(await api.kidHides(['/a'], { fetchImpl: async () => { throw new Error('offline'); } }), true);
  assert.equal(await api.kidHides(['/a'], { fetchImpl: async () => ({ ok: false, status: 500, headers: headers() }) }), true);
  const methods = [];
  assert.equal(await api.kidHides(['/a'], { fetchImpl: async (u, o) => { methods.push(o.method || 'GET'); return o.method === 'HEAD' ? { ok: false, status: 405, headers: headers() } : { ok: true, status: 200, headers: headers(), body: { cancel: async () => {} } }; } }), false);
  assert.deepEqual(methods, ['HEAD', 'GET']);
  // kid-pending (the PC has not answered yet) counts as a kid device
  document.body.classList.remove('kid-mode'); document.body.classList.add('kid-pending');
  assert.equal(api.kidDevice(), true);
  setKid(false);
});

test('271. Files share refuses on a kid device when the PC hides one; the viewer save/share ask first', async () => {
  mockFetch({ sessions: () => [{ entries: [entry('a1')] }], extra: (u, o) => (o.method === 'HEAD' ? { ok: true, status: 200, headers: headers({ 'X-Kid-Mode': 'hidden' }) } : null) });
  const hv = makeView();
  await hv.open();
  hv.startSelect('a1');
  let shared = false;
  globalThis.location ||= { href: 'http://pc/', origin: 'http://pc' };
  globalThis.AndroidBridge = { shareImages: () => { shared = true; }, shareImage: () => { shared = true; } };
  setKid(true);
  await hv.share();
  assert.equal(shared, false);
  assert.match(document.body.querySelector('#toast').textContent, /hidden by Kid mode/);
  setKid(false);
  assert.equal(hv.selectedFiles().length, 1);
  await hv.share();
  assert.equal(shared, true, 'a normal device shares as before');
  delete globalThis.AndroidBridge;
  const src = read('app/js/ui/viewer.js');
  for (const fn of ['async save() {', 'async share() {']) {
    const body = src.slice(src.indexOf(fn), src.indexOf(fn) + 200);
    assert.match(body, /if \(await this\.#kidRefuses\(this\.current\(\), '(saved|shared)'\)\) return;/, fn);
  }
});

test('305. a kid device sends no stills (uploadPoster / uploadPreview refuse before any request)', async () => {
  const calls = mockFetch();
  setKid(true);
  await assert.rejects(api.uploadPoster({ filename: 'm.glb' }, { type: 'image/png' }), /Kid mode/);
  await assert.rejects(api.uploadPreview('id1', { type: 'image/jpeg' }), /Kid mode/);
  assert.equal(calls.length, 0);
  setKid(false);
});

// ---- COMFY-291 / 310 / 305: kid caches --------------------------------------------------------------
test('291. clearKidCaches deletes the poster / model / editor caches and every kept still; ModelThumbs drops its URLs', async () => {
  const deleted = [];
  globalThis.caches = { delete: async (n) => { deleted.push(n); return true; } };
  globalThis.URL.revokeObjectURL = globalThis.URL.revokeObjectURL || (() => {});
  const mt = new ModelThumbs({ render: async () => 'png', renderVideo: async () => 'jpg' });
  mt.urls.set('k', 'blob:x');
  await thumbCache.putThumb('/a.glb', 'still');
  assert.equal(await thumbCache.getThumb('/a.glb'), 'still');
  await thumbCache.clearKidCaches();
  assert.deepEqual(deleted.sort(), ['data-v1', 'editor-media-v1', 'kept-v1', 'models-v1', 'posters-v1']);
  assert.equal(await thumbCache.getThumb('/a.glb'), null);
  assert.equal(mt.urls.size, 0);
  delete globalThis.caches;
});

test('305. a kid device neither reads nor keeps stills on the device, and hands none to the PC', async () => {
  await thumbCache.putThumb('/k.glb', 'old-still');
  let renders = 0, posted = 0;
  const mt = new ModelThumbs({ render: async () => { renders++; return 'new-still'; } });
  mt.onPoster = () => posted++; mt.onStill = () => posted++;
  setKid(true);
  const hits = stats.cacheHits;
  mt.prefetch({ filename: 'k.glb', subfolder: '' });
  await sleep(10);
  assert.equal(renders, 1, 'rendered again, not taken from the cache');
  assert.equal(stats.cacheHits, hits);
  assert.equal(await thumbCache.getThumb('/k.glb'), 'old-still', 'nothing new written');
  // a tile on screen: shown, but never sent to the PC
  const tile = document.createElement('button'); const img = document.createElement('img');
  document.body.append(tile); tile.offsetParent = document.body; tile.isConnected = true;
  globalThis.URL.createObjectURL = () => 'blob:k';
  const mt2 = new ModelThumbs({ render: async () => 'new-still' });
  mt2.onPoster = () => posted++; mt2.onStill = () => posted++;
  mt2.io = null;
  mt2.attach(tile, img, { filename: 'k2.glb', subfolder: '' }, null);
  await sleep(10);
  assert.ok(tile.classList.contains('has-still'));
  assert.equal(posted, 0);
  setKid(false);
});

// ---- COMFY-328 (b): Save here waits for the folder -----------------------------------------------------
test('328b. Drive folder sheet: Save here is off while a folder loads; a slower earlier answer is ignored', async () => {
  const gates = [];
  mockFetch({ extra: (u) => (u.startsWith('/api/drive/folders') ? new Promise((r) => gates.push({ u, r })) : null) });
  const s = new DriveFolderSheet();
  const chosen = s.choose('image');
  await sleep(1);
  assert.equal(s.saveBtn.disabled, true, 'nothing to save into yet');
  const ans = (path) => ({ ok: true, status: 200, headers: headers(), json: async () => ({ root: 'My Drive', path, folders: ['A'], defaults: {} }) });
  gates.shift().r(ans('Comfy UI'));
  await sleep(1);
  assert.equal(s.saveBtn.disabled, false);
  assert.equal(s.path, 'Comfy UI');
  s.load('Comfy UI/A'); s.load('Comfy UI/B');
  assert.equal(s.saveBtn.disabled, true, 'off while the tapped folder loads');
  const [a, b] = gates.splice(0);
  b.r(ans('Comfy UI/B')); await sleep(1);
  a.r(ans('Comfy UI/A')); await sleep(1);
  assert.equal(s.path, 'Comfy UI/B', 'the earlier, slower answer did not replace the newer one');
  s.saveBtn.click();
  assert.equal(await chosen, 'Comfy UI/B');
});

// ---- COMFY-324: the service worker does not mix old and new modules --------------------------------------
function loadSw({ fetchImpl, cached = {} }) {
  const listeners = {};
  const cache = { put: async () => {}, match: async (r) => cached[typeof r === 'string' ? r : r.url], keys: async () => [] };
  const deleted = [];
  const ctx = {
    self: { addEventListener: (t, f) => (listeners[t] = f), skipWaiting() {}, clients: { claim: async () => {} } }, location: { origin: 'http://pc' }, URL, Promise, setTimeout, clearTimeout, Date,
    caches: { open: async () => cache, match: async (r) => cached[typeof r === 'string' ? r : r.url], keys: async () => ['shell-old', 'posters-v1', 'models-v1', 'editor-media-v1'], delete: async (k) => { deleted.push(k); return true; } },
    fetch: fetchImpl, console,
  };
  vm.createContext(ctx);
  vm.runInContext(read('app/sw.js'), ctx);
  const respond = (req) => { let p; listeners.fetch({ request: req, respondWith: (x) => (p = x) }); return p; };
  return { respond, listeners, deleted };
}
const req = (pathname, mode = 'cors') => ({ url: `http://pc${pathname}`, method: 'GET', mode });

test('324. after the page came from the network, a slow module waits for the network (no old cached copy mixed in)', async () => {
  const net = { ok: true, net: true, clone() { return this; } };
  let slow = false;
  const { respond } = loadSw({ fetchImpl: (r) => (slow ? new Promise((res) => setTimeout(() => res(net), 3300)) : Promise.resolve(net)), cached: { 'http://pc/js/viewer.js': { cached: true } } });
  assert.equal(await respond(req('/', 'navigate')), net);
  slow = true;
  assert.equal(await respond(req('/js/viewer.js')), net, 'the network answer, not the old cached module');
  // a network that fails outright still falls back to the cache
  const off = loadSw({ fetchImpl: async (r) => { if (r.mode === 'navigate') return net; throw new Error('offline'); }, cached: { 'http://pc/js/viewer.js': { cached: true } } });
  assert.equal(await off.respond(req('/', 'navigate')), net);
  assert.deepEqual(await off.respond(req('/js/viewer.js')), { cached: true });
});

test('324. after the page came from the cache, the modules come from the cache too, without the 3 s wait', async () => {
  const net = { ok: true, clone() { return this; } };
  let hang = true;
  const { respond } = loadSw({ fetchImpl: () => (hang ? new Promise(() => {}) : Promise.resolve(net)), cached: { '/index.html': { cached: 'idx' }, 'http://pc/js/viewer.js': { cached: 'v' } } });
  assert.deepEqual(await respond(req('/', 'navigate')), { cached: 'idx' });
  hang = false; // the network is back mid-load: the rest of this load still comes from the cache
  const t0 = Date.now();
  assert.deepEqual(await respond(req('/js/viewer.js')), { cached: 'v' });
  assert.ok(Date.now() - t0 < 500);
});

test('310. posters / models: the PC is always asked on a miss (no-cache), so its Kid mode check runs; editor media survives updates', async () => {
  const seen = [];
  const { respond, listeners, deleted } = loadSw({ fetchImpl: async (r, o) => { seen.push(o); return { ok: true, status: 200, headers: headers() }; } });
  await respond(req('/api/poster?filename=a.png&v=1'));
  await respond(req('/api/model?filename=a.glb&v=1'));
  assert.deepEqual(seen.map((o) => o?.cache), ['no-cache', 'no-cache']);
  let wait; listeners.activate({ waitUntil: (p) => (wait = p) }); await wait;
  assert.deepEqual(deleted, ['shell-old'], 'posters, models and the editor\'s clips are kept across app updates');
});

// ---- COMFY-329 / 330: CSS and ComfyUI's Agent panel ------------------------------------------------------
test('329. CSS: the Browse ACTIVE path row keeps its height; a lone project\'s pictures get side margins', () => {
  const css = read('app/styles.css');
  assert.match(css, /\.df-crumbs \{ flex: none; min-height: 42px; \}/);
  assert.match(css, /\.history-list > \.history-session\[data-project\] > \.thumbs\.grid \{ padding: 0 8px 8px; \}/);
});

test('330. comfy-tweaks closes an Agent panel that was left open (stored flag, ComfyUI setting, the panel itself)', async () => {
  const store = new Map([['Comfy.AgentPanel.open', 'true'], ['Comfy.Other', 'true']]);
  const set = [];
  const panel = { nodeType: 1, style: { setProperty(k, v) { this[k] = v; } }, attrs: {}, getAttribute(k) { return this.attrs[k] || null; }, setAttribute(k, v) { this.attrs[k] = v; }, parentElement: null, matches: () => true, querySelectorAll: () => [], closest: () => null, textContent: '' };
  const body = { nodeType: 1, textContent: '', matches: () => false, querySelectorAll: (sel) => (/agent-panel/.test(sel) ? [panel] : []) };
  const win = {
    localStorage: { get length() { return store.size; }, key: (i) => [...store.keys()][i], getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    app: { extensionManager: { setting: { get: (id) => id === 'Comfy.AgentPanel.open', set: (id, v) => set.push([id, v]) } } },
    location: { origin: 'http://pc' }, setInterval: () => 0, clearInterval() {}, requestAnimationFrame: (f) => f(), MutationObserver: class { observe() {} },
  };
  win.window = win; win.top = win;
  win.document = { body, documentElement: { classList: { add() {} } }, addEventListener() {} };
  const ctx = vm.createContext(win);
  vm.runInContext(read('app/js/comfy-tweaks.js'), ctx);
  assert.equal(store.get('Comfy.AgentPanel.open'), 'false');
  assert.equal(store.get('Comfy.Other'), 'true', 'other settings untouched');
  assert.deepEqual(set, [['Comfy.AgentPanel.open', false]]);
  assert.equal(panel.style.display, 'none');
  assert.equal(panel.attrs['data-concept-hidden'], 'agent-panel');
});
