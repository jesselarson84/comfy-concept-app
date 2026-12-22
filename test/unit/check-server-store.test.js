// server/json-store.js: History and the other lists in data/ survive locked, damaged and missing files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { JsonStore } from '../../server/json-store.js';
import { HistoryStore } from '../../server/history.js';
import { FolderStore } from '../../server/folders.js';
import { ProjectStore, MARKER } from '../../server/projects.js';
import { GraphPresetStore } from '../../server/graph-presets.js';
import { LoraMeta, LoraPrefs } from '../../server/lora-library.js';
import { createScheduler } from '../../server/scheduler.js';
import { createTrainer } from '../../server/trainer.js';
import { createPcSync } from '../../server/pc-sync.js';
import { ROOT } from './helpers.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-store-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const locked = (code) => Object.assign(new Error(`${code}: resource busy or locked`), { code });
/** Makes fs[name] fail for paths that match, `times` times. -> { restore, hits } */
function jam(obj, name, match, times, code = 'EBUSY') {
  const real = obj[name]; const s = { hits: 0, restore() { obj[name] = real; } };
  obj[name] = (...a) => { if (match(...a) && s.hits < times) { s.hits++; if (obj === fs.promises) return Promise.reject(locked(code)); throw locked(code); } return real.apply(obj, a); };
  return s;
}
const isFile = (name) => (p) => typeof p === 'string' && path.basename(p) === name;
const quiet = { waits: [1, 1, 1], healMs: 20, log() {} };
const HIST = { version: 1, sessions: [{ id: 's_1', startedAt: 1, lastAt: 1 }], entries: [{ id: 'h_1', sessionId: 's_1', createdAt: 1, workflow: 'w', prompt: 'one', images: [], files: [] }, { id: 'h_2', sessionId: 's_1', createdAt: 1, workflow: 'w', prompt: 'two', images: [], files: [] }] };

test('locked once at the start: read again, nothing lost', async () => {
  const dir = tmp(), f = path.join(dir, 'history.json');
  fs.writeFileSync(f, JSON.stringify(HIST, null, 1));
  const j = jam(fs, 'readFileSync', isFile('history.json'), 2);
  let h; try { h = new HistoryStore(dir); } finally { j.restore(); }
  assert.equal(h.locked, false); assert.equal(h.data.entries.length, 2);
  await h.add({ prompt: 'three' });
  assert.deepEqual(read(f).entries.map((e) => e.prompt), ['one', 'two', 'three']);
});

test('locked for good: every save is refused, the file stays byte for byte, and it loads by itself once it can be read', async () => {
  const dir = tmp(), f = path.join(dir, 'history.json');
  const text = JSON.stringify(HIST, null, 1);
  fs.writeFileSync(f, text);
  const j = jam(fs, 'readFileSync', isFile('history.json'), 1e9);
  let loaded = 0;
  const s = new JsonStore(f, { ...quiet, empty: () => ({ entries: [], sessions: [] }), valid: (d) => Array.isArray(d?.entries), onLoad: () => { loaded++; } });
  try {
    s.load();
    assert.equal(s.locked, true); assert.deepEqual(s.data.entries, []);
    await assert.rejects(s.save(), (e) => e.status === 503 && /cannot be read/.test(e.message));
    assert.throws(() => s.saveSync(), { status: 503 });
    await sleep(60);
    assert.equal(s.locked, true);
  } finally { j.restore(); }
  assert.equal(fs.readFileSync(f, 'utf8'), text);
  assert.deepEqual(fs.readdirSync(dir), ['history.json'], 'no tmp, no .corrupt');
  for (let i = 0; i < 100 && s.locked; i++) await sleep(10);
  assert.equal(s.locked, false); assert.equal(loaded, 1); assert.equal(s.data.entries.length, 2);
  s.data.entries.push({ id: 'h_3' }); await s.save();
  assert.equal(read(f).entries.length, 3);
});

test('History locked at the start: add is refused before anything changes', async () => {
  const dir = tmp(), f = path.join(dir, 'history.json');
  fs.writeFileSync(f, JSON.stringify(HIST, null, 1));
  const j = jam(fs, 'readFileSync', isFile('history.json'), 1e9, 'EPERM');
  try {
    const h = new HistoryStore(dir);
    assert.equal(h.locked, true);
    await assert.rejects(h.add({ prompt: 'x' }), { status: 503 });
    await assert.rejects(h.addExternal({ prompt: 'x' }), { status: 503 });
    assert.deepEqual(h.data, { version: 1, sessions: [], entries: [] });
  } finally { j.restore(); }
  assert.deepEqual(read(f), HIST);
});

test('damaged file: kept aside, the backup is loaded and written back, and a second start is clean', async () => {
  const dir = tmp(), f = path.join(dir, 'history.json');
  const a = new HistoryStore(dir);
  await a.add({ prompt: 'kept' });
  assert.deepEqual(read(f + '.bak').entries.map((e) => e.prompt), ['kept'], 'the first save makes the backup');
  for (const bad of ['{"version":1,"entr', '', '{"version":1}', '\0\0\0\0']) {
    fs.writeFileSync(f, bad);
    const b = new HistoryStore(dir);
    assert.deepEqual(b.data.entries.map((e) => e.prompt), ['kept'], JSON.stringify(bad));
    assert.deepEqual(read(f).entries.map((e) => e.prompt), ['kept'], 'the good data is back in place');
    await sleep(2);
  }
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('.corrupt-')).map((n) => fs.readFileSync(path.join(dir, n), 'utf8')).sort(), ['', '\0\0\0\0', '{"version":1,"entr', '{"version":1}'].sort());
  new HistoryStore(dir);
  assert.equal(fs.readdirSync(dir).filter((n) => n.includes('.corrupt-')).length, 4, 'not found damaged again');
});

test('damaged file that cannot be copied aside is not written over', () => {
  const f = path.join(tmp(), 'a.json');
  fs.writeFileSync(f, '{half');
  const j = jam(fs, 'copyFileSync', () => true, 1e9, 'EACCES');
  try { const s = new JsonStore(f, quiet); s.load(); assert.equal(s.locked, true); assert.throws(() => s.saveSync(), { status: 503 }); } finally { j.restore(); }
  assert.equal(fs.readFileSync(f, 'utf8'), '{half');
});

test('missing file: empty on a first start, the backup when there is one', async () => {
  const dir = tmp(), f = path.join(dir, 'history.json');
  const h = new HistoryStore(dir);
  assert.deepEqual(h.data, { version: 1, sessions: [], entries: [] });
  assert.deepEqual(fs.readdirSync(dir), [], 'starting writes nothing');
  await h.add({ prompt: 'one' });
  fs.unlinkSync(f);
  assert.deepEqual(new HistoryStore(dir).data.entries.map((e) => e.prompt), ['one']);
});

test('killed between writing the new file and the rename: the old file is whole, the leftover is ignored', () => {
  const dir = tmp(), f = path.join(dir, 'history.json');
  fs.writeFileSync(f, JSON.stringify(HIST, null, 1));
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import { HistoryStore } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'server/history.js')).href)};
    fs.promises.rename = async () => { process.kill(process.pid, 'SIGKILL'); await new Promise(() => {}); };
    await new HistoryStore(${JSON.stringify(dir)}).add({ prompt: 'three' });`]);
  // Windows ends the process at once too, but reports an exit code and no signal
  if (process.platform === 'win32') assert.notEqual(child.status, 0, String(child.stderr)); else assert.equal(child.signal, 'SIGKILL', String(child.stderr));
  assert.ok(fs.existsSync(f + '.tmp'), 'it did stop in between');
  assert.deepEqual(read(f), HIST);
  // half a .tmp (killed while writing it) does not matter either
  fs.writeFileSync(f + '.tmp', '{"version":1,"entr');
  assert.deepEqual(new HistoryStore(dir).data, HIST);
});

test('rename refused for a moment (antivirus): tried again, sync and async; refused for good: an error, and the next save has it all', async () => {
  const f = path.join(tmp(), 'a.json');
  const s = new JsonStore(f, quiet); s.load();
  const main = (from, to) => path.basename(String(to)) === 'a.json';
  let j = jam(fs, 'renameSync', main, 2, 'EPERM');
  try { s.data.a = 1; s.saveSync(); } finally { j.restore(); }
  assert.equal(j.hits, 2); assert.deepEqual(read(f), { a: 1 });
  j = jam(fs.promises, 'rename', main, 2, 'EACCES');
  try { s.data.b = 2; await s.save(); } finally { j.restore(); }
  assert.equal(j.hits, 2); assert.deepEqual(read(f), { a: 1, b: 2 });
  j = jam(fs.promises, 'rename', main, 1e9);
  try { s.data.c = 3; await assert.rejects(s.save(), { code: 'EBUSY' }); } finally { j.restore(); }
  assert.deepEqual(read(f), { a: 1, b: 2 });
  s.data.d = 4; await s.save();
  assert.deepEqual(read(f), { a: 1, b: 2, c: 3, d: 4 });
});

test('many changes at once: at most 3 writes, every one of them on disk when its call answers', async () => {
  const dir = tmp(), f = path.join(dir, 'history.json');
  const h = new HistoryStore(dir);
  const es = []; for (let i = 0; i < 20; i++) es.push(await h.add({ prompt: `p${i}` }));
  const real = fs.promises.rename; let writes = 0;
  fs.promises.rename = (a, b) => { if (b === f) writes++; return real.call(fs.promises, a, b); };
  try {
    await Promise.all(es.map(async (e, i) => {
      if (i % 3 === 0) await new Promise((r) => setImmediate(r));
      await h.update(e.id, { favorite: true });
      assert.equal(read(f).entries.find((x) => x.id === e.id).favorite, true, 'saved before it answered');
    }));
  } finally { fs.promises.rename = real; }
  assert.ok(writes <= 3, `${writes} writes`);
  assert.equal(new HistoryStore(dir).data.entries.filter((e) => e.favorite).length, 20);
});

test('the backup is refreshed at most once a day', async () => {
  const f = path.join(tmp(), 'a.json');
  const s = new JsonStore(f, quiet); s.load();
  s.data.n = 1; await s.save(); s.data.n = 2; await s.save();
  assert.deepEqual(read(f + '.bak'), { n: 1 });
  const old = new Date(Date.now() - 25 * 3600e3); fs.utimesSync(f + '.bak', old, old);
  const t = new JsonStore(f, quiet); t.load();
  t.data.n = 3; t.saveSync(); t.data.n = 4; t.saveSync();
  assert.deepEqual(read(f + '.bak'), { n: 3 });
});

test('the files look exactly as before', async () => {
  const dir = tmp(), at = (n) => fs.readFileSync(path.join(dir, n), 'utf8');
  const h = new HistoryStore(dir); await h.add({ prompt: 'é' }); assert.equal(at('history.json'), JSON.stringify(h.data, null, 1));
  const fo = new FolderStore(dir); await fo.create('Cats'); assert.equal(at('folders.json'), JSON.stringify({ version: 1, folders: fo.list() }, null, 1));
  const m = new LoraMeta(dir); m.put({ family: 'zimage', slug: 'a' }); assert.equal(at('loras.json'), JSON.stringify(m.all(), null, 1));
  const s = createScheduler({ dataDir: dir, history: h, getComfyUrl: () => 'http://c' }); s.add([{ graph: { 1: {} } }]);
  assert.equal(at('schedule.json'), JSON.stringify(read(path.join(dir, 'schedule.json')))); assert.deepEqual(Object.keys(read(path.join(dir, 'schedule.json'))), ['start', 'jobs']);
});

test('LoRA records: one failed read or a damaged file no longer drops the other records', () => {
  const dir = tmp(), f = path.join(dir, 'loras.json');
  new LoraMeta(dir).put({ family: 'zimage', slug: 'a' }); new LoraMeta(dir).put({ family: 'zimage', slug: 'b' });
  const j = jam(fs, 'readFileSync', isFile('loras.json'), 1);
  let m; try { m = new LoraMeta(dir); m.put({ family: 'zimage', slug: 'c' }); } finally { j.restore(); }
  assert.deepEqual(Object.keys(read(f)), ['zimage/a', 'zimage/b', 'zimage/c']);
  const p = new LoraPrefs(dir); p.set('k', { fav: true }); fs.writeFileSync(path.join(dir, 'lora-prefs.json'), '{');
  assert.deepEqual(new LoraPrefs(dir).get('k'), { fav: true });
});

test('folders, projects and saved presets: damaged file -> backup', async () => {
  const dir = tmp(), root = path.join(tmp(), 'ACTIVE'); fs.mkdirSync(root);
  await new FolderStore(dir).create('Cats');
  const p = await new ProjectStore(dir, { projectsDir: root }).create('', 'Rocket');
  await new GraphPresetStore(dir).add({ name: 'Mine', workflow: { 1: { class_type: 'SaveImage', inputs: {} } } });
  for (const n of ['folders.json', 'projects.json', 'graph-presets.json']) fs.writeFileSync(path.join(dir, n), 'x');
  assert.deepEqual(new FolderStore(dir).list().map((x) => x.name), ['Cats']);
  assert.deepEqual(new ProjectStore(dir, { projectsDir: root }).data.projects.map((x) => x.id), [p.id]);
  assert.deepEqual(new GraphPresetStore(dir).list().map((x) => x.name), ['Mine']);
});

test('batch and training queue from a backup never start by themselves (their jobs may have run already)', () => {
  const dir = tmp(), job = { id: 'b_1', label: 'x', graph: {}, meta: {}, seeds: [], status: 'waiting' };
  fs.writeFileSync(path.join(dir, 'schedule.json'), '{'); fs.writeFileSync(path.join(dir, 'schedule.json.bak'), JSON.stringify({ start: { at: 1 }, jobs: [job] }));
  const s = createScheduler({ dataDir: dir, history: new HistoryStore(dir), getComfyUrl: () => 'http://c' });
  assert.equal(s.view().start, null); assert.equal(s.view().jobs.length, 1);
  fs.mkdirSync(path.join(dir, 'training'));
  fs.writeFileSync(path.join(dir, 'training/queue.json.bak'), JSON.stringify({ active: true, startAt: 5, only: 't1', jobs: [{ id: 't1', slug: 'a', family: 'zimage', state: 'waiting' }] }));
  const t = createTrainer({ cfg: { dataDir: dir }, getComfyUrl: () => 'http://c', env: {}, tickMs: 1e9 });
  assert.equal(t.view().active, false); assert.equal(t.view().startAt, null); assert.equal(t.view().waiting, 1);
  t.close();
});

test('desktop sync: idle rounds write nothing; the same failure is logged once, and once when it works again', async () => {
  const dir = tmp(), history = new HistoryStore(dir), log = [];
  let up = true;
  const sync = createPcSync({ history, dataDir: dir, getComfyUrl: () => 'http://c', log: (m) => log.push(m), fetchImpl: async () => { if (!up) throw new Error('fetch failed'); return Response.json({}); } });
  await sync.tick();
  const real = fs.renameSync; let writes = 0; fs.renameSync = (...a) => { writes++; return real(...a); };
  try { for (let i = 0; i < 5; i++) await sync.tick(); } finally { fs.renameSync = real; }
  assert.equal(writes, 0);
  log.length = 0; up = false; for (let i = 0; i < 10; i++) await sync.tick();
  assert.deepEqual(log, ['pc-sync: fetch failed']);
  up = true; await sync.tick(); await sync.tick();
  assert.deepEqual(log, ['pc-sync: fetch failed', 'pc-sync: ComfyUI answers again']);
  sync.forget(['p1']); assert.deepEqual(read(path.join(dir, 'pc-sync.json')), { imported: true, skip: ['p1'] });
});

test('an app run after desktop work gets its own session', async () => {
  const h = new HistoryStore(tmp());
  const now = Date.now();
  await h.addExternal({ prompt: 'desktop', createdAt: now - 1000 });
  const a = await h.add({ prompt: 'app', createdAt: now }), b = await h.add({ prompt: 'app 2', createdAt: now + 1 });
  assert.notEqual(a.sessionId, 's_desktop'); assert.equal(b.sessionId, a.sessionId);
});

test('a copied project folder is a project of its own; the original keeps its id and place', async () => {
  const dir = tmp(), root = path.join(tmp(), 'ACTIVE'); fs.mkdirSync(root);
  const st = new ProjectStore(dir, { projectsDir: root });
  const p = await st.create('', 'Cats');
  fs.cpSync(path.join(root, 'Cats'), path.join(root, 'Cats - Copy'), { recursive: true });
  st.scan({ force: true }); st.scan({ force: true });
  assert.equal(st.get(p.id).rel, 'Cats');
  assert.deepEqual(st.list().map((x) => x.rel).sort(), ['Cats', 'Cats - Copy']);
  const c = st.byRel('Cats - Copy');
  assert.notEqual(c.id, p.id); assert.equal(read(path.join(root, 'Cats - Copy', MARKER)).id, c.id);
  // opening the folder list, and Use as project, before a scan saw the copy
  fs.cpSync(path.join(root, 'Cats'), path.join(root, 'A copy'), { recursive: true });
  assert.notEqual(st.browse('').folders.find((f) => f.name === 'A copy').project, p.id);
  fs.cpSync(path.join(root, 'Cats'), path.join(root, 'B copy'), { recursive: true });
  assert.equal((await st.mark('B copy')).rel, 'B copy');
  assert.equal(st.get(p.id).rel, 'Cats');
  // a real move still takes the project along
  fs.renameSync(path.join(root, 'Cats'), path.join(root, 'Dogs'));
  st.scan({ force: true });
  assert.equal(st.get(p.id).rel, 'Dogs');
});
