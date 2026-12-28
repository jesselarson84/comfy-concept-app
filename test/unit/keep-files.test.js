// COMFY-630: what a device keeps for when the PC is away (app/js/lib/keep-files.js, pc.js).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
globalThis.sessionStorage = globalThis.localStorage;
const { FileKeeper, planOf, setKeep, keepLimit, KEPT } = await import('../../app/js/lib/keep-files.js');
const { pc, check, setAway, heard } = await import('../../app/js/lib/pc.js');
const { viewUrl, fileUrlOnPc } = await import('../../app/js/comfy-client.js');

const pic = (id, day, more = {}) => ({ id, promptId: `p${id}`, createdAt: `2026-12-${day}T10:00:00Z`, images: [{ filename: `${id}.png`, subfolder: 's', type: 'output', v: `p${id}` }], files: [], ...more });
const full = (id) => fileUrlOnPc({ filename: `${id}.png`, subfolder: 's', type: 'output', v: `p${id}` });
/** A stand-in for the browser's Cache storage. */
function fakeCaches() {
  const all = new Map();
  return { all, open: async (n) => {
    if (!all.has(n)) all.set(n, new Map());
    const m = all.get(n);
    return { keys: async () => [...m.keys()].map((u) => ({ url: `http://pc${u}` })), match: async (u) => m.get(u)?.clone(), put: async (u, r) => { m.set(u, r); }, delete: async (u) => m.delete(u) };
  } };
}
const bytes = (n, headers = {}) => new Response(new Uint8Array(n), { headers: { 'content-length': String(n), 'content-type': 'image/png', ...headers } });
beforeEach(() => { mem.clear(); setAway(false); });

test('favorites first, then the projects to keep, then the newest', () => {
  const p = planOf([pic('old', '01'), pic('fav', '02', { favorite: true }), pic('proj', '03', { project: 'A' }), pic('new', '20')], new Set(['A']));
  assert.deepEqual(p.full, [full('fav'), full('proj'), full('new'), full('old')]);
  assert.equal(p.small.length, 4);
});

test('a 3D model keeps the light copy its viewer opens, a video its large still too', () => {
  const p = planOf([{ id: 'x', promptId: 'j', createdAt: '2026-12-01', images: [], files: [{ filename: 'a.glb', subfolder: '', type: 'output', v: 'j' }, { filename: 'b.mp4', subfolder: '', type: 'output', v: 'j' }] }]);
  assert.match(p.full[0], /^\/api\/model\?filename=a\.glb/);
  assert.match(p.full[1], /^\/comfy\/view\?filename=b\.mp4/);
  assert.match(p.full[2], /^\/api\/poster\?.*size=lg/);
});

test('files are kept up to the limit; what no longer fits or is gone from Files is dropped', async () => {
  const store = fakeCaches(); let list = [pic('a', '10'), pic('b', '11'), pic('c', '12')], asked = [];
  const k = new FileKeeper({ entries: async () => list, store, fetchImpl: async (u) => { asked.push(u); return bytes(u.startsWith('/comfy') ? 200e3 : 10); } });
  setKeep({ limit: 0.5 }); // 500 kB: two of the three
  assert.equal(keepLimit(), 0.5);
  await k.sync();
  const kept = () => [...store.all.get(KEPT).keys()].filter((u) => u.startsWith('/comfy'));
  assert.deepEqual(kept(), [full('c'), full('b')]);
  assert.deepEqual([k.state.files, k.state.bytes, k.state.waiting], [2, 400e3, 1]);
  asked = []; await k.sync();
  assert.deepEqual(asked, [], 'nothing is downloaded twice, and the one that does not fit is not asked again');
  list = [pic('a', '10', { favorite: true }), pic('b', '11')]; await k.sync(); // c deleted from Files, a is a favorite now
  assert.deepEqual(kept().sort(), [full('a'), full('b')]);
  setKeep({ limit: 0 }); await k.sync();
  assert.deepEqual(kept(), []);
});

test('a kid device keeps nothing Kid mode hides, and drops what became hidden', async () => {
  const store = fakeCaches(); const hidden = new Set([full('b')]);
  const mk = () => new FileKeeper({ kid: () => true, store, entries: async () => [pic('a', '10'), pic('b', '11')],
    fetchImpl: async (u) => (hidden.has(u) ? bytes(5, { 'X-Kid-Mode': 'hidden' }) : bytes(50)) });
  await mk().sync();
  const has = (u) => store.all.get(KEPT).has(u);
  assert.ok(has(full('a')) && !has(full('b')));
  hidden.add(full('a')); await mk().sync(); // the app is opened again
  assert.ok(!has(full('a')));
});

test('nothing is downloaded or dropped while the PC is away', async () => {
  const store = fakeCaches(); await (await store.open(KEPT)).put(full('z'), bytes(3)); let asked = 0;
  const k = new FileKeeper({ store, entries: async () => { asked++; return []; }, fetchImpl: async () => { asked++; } });
  setAway(true); await k.sync(); clearTimeout(k.timer);
  assert.equal(asked, 0); assert.ok(store.all.get(KEPT).has(full('z')));
  setAway(false);
});

test('away: a kept answer says so, only the PC itself says it is back', async () => {
  const f = { filename: 'a.png', subfolder: 's', type: 'output', v: '1' };
  assert.equal(viewUrl(f), fileUrlOnPc(f));
  heard(new Response('{}', { headers: { 'X-Kept': '1' } }));
  assert.equal(pc.away, true);
  assert.match(viewUrl(f), /^\/kept\?/);
  assert.equal(await check({ fetchImpl: async () => new Response('Bad gateway', { status: 502 }) }), false);
  assert.equal(await check({ fetchImpl: async () => new Response('<html>', { headers: { 'content-type': 'text/html' } }) }), false);
  assert.equal(pc.away, true);
  assert.equal(await check({ fetchImpl: async () => Response.json({ ok: 1 }) }), true);
  assert.equal(pc.away, false);
});

test('version 13: the Android error screen only comes up when no page of the app is open', () => {
  const j = fs.readFileSync(new URL('../../android/app/src/main/java/app/jesse/comfyconcept/MainActivity.java', import.meta.url), 'utf8');
  // showError is only called by checkPage, after it looked at the page
  assert.equal(j.match(/(?<!void )\bshowError\(/g).length, 1);
  const check = j.slice(j.indexOf('private void checkPage()'), j.indexOf('private final class Client'));
  assert.match(check, /getElementById\('app'\)/);
  assert.match(check, /isServerUrl\(url, server\)\) \{\s+pageShown = true;\s+hideError\(\);\s+\} else if \(pageProblem != null\) \{\s+showError\(pageProblem\);/);
});

test('the app shell has every script of the app and the 3D libraries, so all of it opens while the PC is away', () => {
  const app = new URL('../../app/', import.meta.url), sw = fs.readFileSync(new URL('sw.js', app), 'utf8');
  const shell = new Set(sw.slice(sw.indexOf('const SHELL'), sw.indexOf('];', sw.indexOf('const SHELL'))).match(/'\/[^']*'/g).map((s) => s.slice(1, -1)));
  const files = ['js', 'vendor'].flatMap((d) => fs.readdirSync(new URL(d, app), { recursive: true }).map((f) => `/${d}/${String(f).replaceAll('\\', '/')}`)).filter((f) => f.endsWith('.js'));
  // used by the server and by ComfyUI's own page only
  const notApp = ['/js/comfy-tweaks.js', '/js/lib/graph-validate.js', '/js/lib/memory-profiles.js'];
  assert.deepEqual(files.filter((f) => !shell.has(f) && !notApp.includes(f)), []);
});
