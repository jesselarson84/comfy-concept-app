// Second look at the server changes of the full check: where several of them meet, and the first start after the update.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStack } from './helpers.js';
import { HistoryStore } from '../../server/history.js';
import { createScheduler } from '../../server/scheduler.js';
import { createPcSync } from '../../server/pc-sync.js';
import { createKidSafe } from '../../server/kidsafe.js';

const alive = setInterval(() => {}, 1000); after(() => clearInterval(alive)); // the server's own waits do not keep a process open
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-rev-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reply = (b) => new Response(JSON.stringify(b));
/** name in any folder cannot be read (an antivirus holds it) until .restore(). */
function jam(name) {
  const real = fs.readFileSync;
  fs.readFileSync = (p, ...a) => { if (typeof p === 'string' && path.basename(p) === name) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return real(p, ...a); };
  return { restore() { fs.readFileSync = real; } };
}

const GRAPH = { 1: { class_type: 'SaveImage', inputs: {} } };
const JOB = { graph: GRAPH, meta: { workflow: 'w', prompt: 'a ship' }, label: 'one' };
const done = (mark) => ({ prompt: [1, 'p1', GRAPH, { concept_job: mark }, []], outputs: { 9: { images: [{ filename: 'a.png', subfolder: '', type: 'output' }] } }, status: { completed: true, status_str: 'success', messages: [['execution_start', { timestamp: 1000 }], ['execution_success', { timestamp: 2000 }]] } });
/** A batch and the desktop sync on one data folder and one fake ComfyUI (env.history), as in index.js. */
function pair(dir, env) {
  const history = new HistoryStore(dir);
  const fetchImpl = async (url) => {
    const p = new URL(url).pathname.replace(/^\/api(?=\/)/, '');
    if (p === '/queue') return reply({ queue_running: [], queue_pending: [] });
    if (p === '/prompt') { env.sent = (env.sent || 0) + 1; return reply({ prompt_id: 'p1' }); }
    if (p === '/history') return reply(env.history);
    const id = p.slice('/history/'.length); return reply(env.history[id] ? { [id]: env.history[id] } : {});
  };
  const s = createScheduler({ dataDir: dir, history, getComfyUrl: () => 'http://c', gpuUtil: async () => 0, fetchImpl });
  const pc = createPcSync({ history, dataDir: dir, getComfyUrl: () => 'http://c', fetchImpl, isScheduled: (id, mark) => s.has(id, mark) });
  return { history, s, pc };
}

test('a batch job that finished while the app was off is one result in History, not also a "desktop" one', async () => {
  const dir = tmp();
  // the app ended after it sent the job and before ComfyUI's answer was kept
  fs.writeFileSync(path.join(dir, 'schedule.json'), JSON.stringify({ start: null, jobs: [{ ...JOB, id: 'j1', seeds: [], randomSeed: false, status: 'running', addedAt: 1, startedAt: 1, sentAt: 1 }] }));
  const r = pair(dir, { history: { p1: done('j1') } });
  await r.pc.tick(); // on a start the desktop sync looks first
  await r.s.tick(); await r.s.tick();
  assert.equal(r.s.view().jobs[0].status, 'done');
  assert.deepEqual(r.history.data.entries.map((e) => [e.promptId, e.origin, e.status, e.images.length]), [['p1', 'schedule', 'done', 1]]);
});

test('a batch job already in History when the app ended is not added a second time', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'schedule.json'), JSON.stringify({ start: null, jobs: [{ ...JOB, id: 'j1', seeds: [], randomSeed: false, status: 'running', addedAt: 1, startedAt: 1, sentAt: 1 }] }));
  await new HistoryStore(dir).add({ ...JOB.meta, promptId: 'p1', status: 'queued', origin: 'schedule' }, { trusted: true });
  const r = pair(dir, { history: { p1: done('j1') } });
  await r.s.tick(); await r.s.tick();
  assert.deepEqual(r.history.data.entries.map((e) => [e.promptId, e.status, e.images.length]), [['p1', 'done', 1]]);
});

test('a job the batch gave up on that ComfyUI made after all still gets into History', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'schedule.json'), JSON.stringify({ start: null, jobs: [{ ...JOB, id: 'j1', seeds: [], randomSeed: false, status: 'failed', addedAt: 1 }] }));
  const r = pair(dir, { history: { p1: done('j1') } });
  await r.pc.tick();
  assert.equal(r.history.data.entries.length, 1);
});

test('batch: nothing is sent to ComfyUI while History cannot be read (its result would be recorded nowhere)', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'history.json'), JSON.stringify({ version: 1, sessions: [], entries: [] }));
  const env = { history: {} }, j = jam('history.json');
  let r;
  try {
    r = pair(dir, env);
    r.s.add([JOB]); r.s.start(null); await r.s.tick();
    assert.equal(r.history.locked, true); assert.equal(env.sent, undefined);
    assert.equal(r.s.view().jobs[0].status, 'waiting');
  } finally { j.restore(); }
  r.history.store.load();
  await r.s.tick();
  assert.equal(env.sent, 1); assert.equal(r.history.data.entries.length, 1);
});

// ---- Kid mode settings ----
const DEVICES = { version: 1, pin: { salt: 'aa', hash: 'bb', at: 1 }, newDevicesKid: false, devices: { kid1: { name: 'Tablet', kid: true, firstSeen: 1, lastSeen: 1 }, mum1: { name: 'Phone', kid: false, firstSeen: 1, lastSeen: 1 } } };
const kidSafe = (dataDir) => createKidSafe({ cfg: {}, dataDir, getComfyUrl: () => 'http://127.0.0.1:9', classifier: { scores: async () => [], async start() {}, warm() {}, stop() {}, status: () => ({ state: 'ready' }) }, storeOptions: { waits: [1], healMs: 20, log() {} } });

test('Kid mode settings that cannot be read at the start: nobody gets out of Kid mode, nothing is written over', async () => {
  const dir = tmp(), f = path.join(dir, 'kid-safe.json'), text = JSON.stringify(DEVICES, null, 2);
  fs.writeFileSync(f, text);
  const j = jam('kid-safe.json');
  let k;
  try {
    k = kidSafe(dir);
    assert.equal(k.device('kid1', 'x').kid, true); assert.equal(k.isKid('kid1'), true); assert.equal(k.kidForNew(), true);
    assert.equal(k.device('other', 'x').kid, true);
    assert.throws(() => k.setPin({ pin: '1234' }, 'kid1', false));
    assert.throws(() => k.setThisDevice('kid1', { on: false, pin: '1234' }));
    assert.equal(fs.statSync(f).size, text.length);
  } finally { j.restore(); }
  for (let i = 0; i < 200 && k.isKid('mum1'); i++) await sleep(10);
  assert.equal(k.isKid('kid1'), true); assert.equal(k.isKid('mum1'), false); assert.equal(k.device('mum1', 'x').kid, false);
  assert.equal(k.status('kid1').pinSet, true);
  k.close();
});

test('Kid mode settings damaged by a power cut: the kid devices and the PIN come back from the backup', () => {
  const dir = tmp(), f = path.join(dir, 'kid-safe.json');
  fs.writeFileSync(f, JSON.stringify(DEVICES, null, 2));
  const a = kidSafe(dir); a.device('new1', 'x'); a.close(); // a save, which makes the backup
  fs.writeFileSync(f, '\0\0\0');
  const b = kidSafe(dir);
  assert.equal(b.isKid('kid1'), true); assert.equal(b.status('kid1').pinSet, true);
  b.close();
});

// ---- the History answer a device keeps ----
test('a device keeps no answer from before Kid mode went on or off (304, zipped or not)', async () => {
  const entries = Array.from({ length: 60 }, (_, i) => ({ id: `h_${i}`, sessionId: 's_1', createdAt: i, workflow: 'w', prompt: `secret prompt ${i} `.repeat(8), images: [], files: [], favorite: false, status: 'done' }));
  const s = await startStack({ data: { 'history.json': { version: 1, sessions: [{ id: 's_1', startedAt: 1, lastAt: 1 }], entries } } });
  try {
    const ask = (h = {}) => fetch(`${s.base}/api/history`, { headers: { cookie: 'cdev=device-000000000000000001', ...h } });
    const adult = await ask(), etag = adult.headers.get('etag');
    assert.match(await adult.text(), /secret prompt/);
    assert.equal(adult.headers.get('content-encoding'), 'gzip');
    assert.equal((await ask({ 'if-none-match': etag })).status, 304);
    const post = (p, b) => fetch(`${s.base}${p}`, { method: 'POST', headers: { cookie: 'cdev=device-000000000000000001', 'content-type': 'application/json' }, body: JSON.stringify(b) });
    await post('/api/kidsafe/pin', { pin: '4321' }); assert.equal((await post('/api/kidsafe/device', { on: true })).status, 200);
    for (const enc of ['gzip', 'identity']) {
      const kid = await ask({ 'if-none-match': etag, 'accept-encoding': enc });
      assert.equal(kid.status, 200); assert.equal(kid.headers.get('etag'), null); assert.equal(kid.headers.get('cache-control'), 'no-store');
      assert.doesNotMatch(await kid.text(), /secret prompt/);
    }
    assert.equal((await post('/api/kidsafe/device', { on: false, pin: '4321' })).status, 200);
    assert.match(await (await ask()).text(), /secret prompt/);
  } finally { await s.close(); }
});
