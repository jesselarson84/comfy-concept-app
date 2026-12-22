// Second look at the server changes of the full check: where several of them meet, and the first start after the update.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HistoryStore } from '../../server/history.js';
import { createScheduler } from '../../server/scheduler.js';
import { createPcSync } from '../../server/pc-sync.js';

const alive = setInterval(() => {}, 1000); after(() => clearInterval(alive)); // the server's own waits do not keep a process open
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-rev-'));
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
    const p = new URL(url).pathname;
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
