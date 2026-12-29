// COMFY-639: ComfyUI's /api addresses. COMFY-640: its "list index out of range" memory error: the run goes once more by itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStack } from './helpers.js';
import { apiPath } from '../../server/proxy.js';
import { isMemorySlip } from '../../app/js/lib/memory-slip.js';
import { JobQueue, persistable } from '../../app/js/job-queue.js';
import { createScheduler } from '../../server/scheduler.js';
import { HistoryStore } from '../../server/history.js';

const GRAPH = { 3: { class_type: 'KSampler', inputs: { seed: 1, steps: 1 } }, 9: { class_type: 'SaveImage', inputs: { images: ['3', 0], filename_prefix: 'concept-app/x' } } };

test('the old addresses go to /api; the page, its files and the websocket stay', () => {
  for (const p of ['/prompt', '/queue', '/view?filename=a.png', '/history/abc', '/upload/image', '/object_info/KSampler', '/models/loras', '/concept/progress', '/extensions', '/userdata/a%2Fb.json']) assert.equal(apiPath(p), `/api${p}`);
  for (const p of ['/', '/?x=1', '/index.html', '/ws?clientId=1', '/extensions/core/a.js', '/assets/index.js', '/api/prompt', '/internal/folder_paths', '/viewer.js', '/scripts/api.js']) assert.equal(apiPath(p), p);
});

test('nothing the app or its server asks ComfyUI uses an old address', async () => {
  const s = await startStack({ stepMs: 1 });
  try {
    const get = (p) => fetch(s.base + p).then((r) => r.arrayBuffer());
    const post = (p, body) => fetch(s.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    const { prompt_id: id } = await post('/comfy/prompt', { prompt: GRAPH, client_id: 'c' });
    await post('/api/history', { prompt: 'x', workflow: 'ai:z', promptId: id, status: 'queued' });
    await Promise.all(['/comfy/queue', `/comfy/history/${id}`, '/comfy/object_info', '/comfy/view?filename=a.png', '/comfy/models/loras', '/api/config', '/api/workflows', '/api/history', '/api/hardware', '/api/pc/now', '/api/loras/library'].map(get));
    const fd = new FormData(); fd.append('image', new Blob(['x']), 'a.png');
    await fetch(s.base + '/comfy/upload/image', { method: 'POST', body: fd });
    const seen = await (await fetch(s.mockBase + '/mock/requests')).json();
    assert.ok(seen.length > 10);
    assert.deepEqual(seen.filter((r) => r.old && r.method !== 'UPGRADE').map((r) => r.path), []);
  } finally { await s.close(); }
});

const SLIP = { node_type: 'SamplerCustomAdvanced', exception_type: 'IndexError', exception_message: 'list index out of range', traceback: ['  File "C:\\ComfyUI\\comfy\\model_management.py", line 700, in free_memory\n    shift_model = current_loaded_models[i]\n'] };

test('only that error counts as the memory slip', () => {
  assert.ok(isMemorySlip(SLIP));
  assert.ok(isMemorySlip({ ...SLIP, traceback: SLIP.traceback[0] }));
  assert.ok(!isMemorySlip({ ...SLIP, traceback: ['  File "nodes.py", line 3, in run\n'] }), 'an index error of a node');
  assert.ok(!isMemorySlip({ ...SLIP, exception_type: 'torch.OutOfMemoryError', exception_message: 'out of memory' }));
  assert.ok(!isMemorySlip(null) && !isMemorySlip({}));
});

class FakeComfy extends EventTarget {
  constructor() { super(); this.hist = {}; this.sent = []; this.gone = []; }
  async queuePrompt(g) { this.sent.push(g); return { prompt_id: `p${this.sent.length}` }; }
  async history(id) { return this.hist[id]; }
  async queueState() { return new Set([`p${this.sent.length}`]); }
  async deleteQueued(ids) { this.gone.push(...ids); }
  async interrupt(id) { this.gone.push(id); }
  say(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
}
const settle = () => new Promise((r) => setTimeout(r, 30));
const broken = (g, d) => ({ prompt: [0, 'x', g], outputs: {}, status: { status_str: 'error', completed: false, messages: [['execution_error', d]] } });

test('the app sends the same graph once more, on the same tile; a second time the error shows', async () => {
  const c = new FakeComfy(), q = new JobQueue(c);
  await q.submit([{ workflow: GRAPH, meta: {} }]);
  const it = q.items[0];
  c.hist.p1 = broken(GRAPH, SLIP);
  c.say('execution_error', { prompt_id: 'p1', ...SLIP });
  assert.equal(it.status, 'queued', 'no error on the tile meanwhile');
  await q.resync(); // must not read the first failure as the end
  await settle();
  assert.equal(c.sent.length, 2); assert.deepEqual(c.sent[1], GRAPH);
  assert.equal(it.promptId, 'p2'); assert.equal(q.items.length, 1); assert.equal(it.status, 'queued');
  assert.equal(persistable(q.items)[0].again, true, 'still once after a reload');
  c.say('execution_error', { prompt_id: 'p2', ...SLIP });
  await settle();
  assert.equal(c.sent.length, 2); assert.equal(it.status, 'error'); assert.match(it.error, /list index out of range/);
});

test('any other error shows at once; a cancel during the second try sticks', async () => {
  const c = new FakeComfy(), q = new JobQueue(c);
  await q.submit([{ workflow: GRAPH, meta: {} }]);
  c.say('execution_error', { prompt_id: 'p1', node_type: 'KSampler', exception_type: 'RuntimeError', exception_message: 'bad shape', traceback: [] });
  assert.equal(q.items[0].status, 'error'); assert.equal(c.sent.length, 1);
  await q.submit([{ workflow: GRAPH, meta: {} }]);
  c.hist.p2 = broken(GRAPH, SLIP);
  c.say('execution_error', { prompt_id: 'p2', ...SLIP });
  await q.cancelAll(); await settle();
  assert.equal(q.items[1].status, 'cancelled');
  if (c.sent.length === 3) assert.ok(c.gone.includes('p3'), 'taken out of ComfyUI again');
});

test('a batch on the PC does the same, and History follows the new job', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-slip-'));
  const history = new HistoryStore(dataDir), hist = {}, sent = [];
  const fetchImpl = async (url, o) => {
    const p = new URL(url).pathname; let r = {};
    if (p === '/api/prompt') { sent.push(JSON.parse(o.body)); r = { prompt_id: `p${sent.length}` }; }
    else if (p === '/api/queue') r = { queue_running: [], queue_pending: [] };
    else if (p.startsWith('/api/history')) r = hist;
    return new Response(JSON.stringify(r));
  };
  const s = createScheduler({ dataDir, history, getComfyUrl: () => 'http://comfy', fetchImpl });
  s.add([{ graph: GRAPH, meta: { workflow: 'ai:ltx', prompt: 'x', seed: 1 }, seeds: [{ node: '3', input: 'seed' }], randomSeed: true, label: 'x' }]);
  s.start(null); await s.tick();
  const g = sent[0].prompt;
  hist.p1 = broken(g, SLIP); await s.tick();
  assert.equal(sent.length, 2); assert.deepEqual(sent[1].prompt, g, 'same seed');
  assert.equal(s.view().jobs[0].status, 'running');
  assert.deepEqual(history.data.entries.map((e) => [e.promptId, e.status]), [['p2', 'queued']]);
  assert.ok(s.has('p1') && s.has('p2'));
  hist.p2 = broken(g, SLIP); await s.tick();
  assert.equal(sent.length, 2); assert.equal(s.view().jobs[0].status, 'failed');
});

test('History: an open run can move to its new job, a finished one cannot', async () => {
  const s = await startStack({ stepMs: 1 });
  try {
    const call = (m, p, body) => fetch(s.base + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    const e = await call('POST', '/api/history', { prompt: 'x', workflow: 'ai:z', promptId: 'a', status: 'queued' });
    assert.equal((await call('PATCH', `/api/history/${e.id}`, { promptId: 'b', status: 'queued' })).promptId, 'b');
    await call('PATCH', `/api/history/${e.id}`, { images: [{ filename: 'a.png', subfolder: '', type: 'output' }], status: 'done' });
    assert.equal((await call('PATCH', `/api/history/${e.id}`, { promptId: 'c' })).promptId, 'b');
  } finally { await s.close(); }
});
