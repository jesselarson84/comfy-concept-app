// Batch 43: LoRA screen bug pass (Queue "null", Start now on one job, Build tab training / rounds / Back, queue blips,
// interrupted records, preview estimate, ComfyUI's error message).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createTrainer } from '../../server/trainer.js';
import { createLoraBuilds, cleanProject } from '../../server/lora-builds.js';
import { LoraMeta } from '../../server/lora-library.js';
import { sampleCost, jobMinutes } from '../../app/js/lib/loras.js';
import { trainingJob, progressOf } from '../../app/js/lib/lora-build.js';
import { LoraBuilder } from '../../app/js/ui/lora-builder.js';
import { LoraManager } from '../../app/js/ui/lora-manager.js';

const ROOT = new URL('../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const tmp = (p = 'b43-') => fs.mkdtempSync(path.join(os.tmpdir(), p));
const touch = (f, s = '') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };

/** Just enough of a DOM for dom.js h(): elements that keep their children. */
function fakeDocument() {
  const el = (tag) => ({ tagName: tag.toUpperCase(), nodeType: 1, className: '', dataset: {}, style: {}, attrs: {}, children: [],
    setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {}, append(...c) { this.children.push(...c); },
    get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); } });
  return { createElement: el };
}

function fakeToolkit() {
  const dir = tmp('aitk43-');
  const py = process.platform === 'win32' ? path.join(dir, 'venv', 'Scripts', 'python.exe') : path.join(dir, 'venv', 'bin', 'python');
  fs.mkdirSync(path.dirname(py), { recursive: true }); fs.writeFileSync(py, ''); fs.writeFileSync(path.join(dir, 'run.py'), '');
  return dir;
}
function setup() {
  const root = tmp('t43-'), d = { input: path.join(root, 'input'), output: path.join(root, 'output'), models: path.join(root, 'models') }, data = tmp('d43-');
  const children = [];
  const spawnImpl = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 7; c.kill = () => {}; children.push(c); return c; };
  const fetchImpl = async () => ({ ok: true, json: async () => ({ queue_running: [] }) });
  const cfg = { aiToolkitDir: fakeToolkit(), dataDir: data, comfyInputDir: d.input, comfyOutputDir: d.output, comfyModelsDir: d.models };
  const meta = new LoraMeta(data);
  const mk = () => createTrainer({ cfg, getComfyUrl: () => 'http://c', ollama: null, meta, fetchImpl, spawnImpl, env: {}, tickMs: 1e9 });
  for (const s of ['one', 'two', 'three']) touch(path.join(d.input, 'concept-train', s, 'a.png'));
  return { d, data, meta, mk, children };
}
const job = (slug, extra = {}) => ({ family: 'zimage', folder: `concept-train/${slug}`, slug, name: slug, kind: 'character', trigger: slug, pictures: 15, settings: { steps: 1000, saveEvery: 0, sampleEvery: 0 }, ...extra });

test('1. Queue tab: nothing finished -> no null child (it printed "null" under "Nothing waiting")', () => {
  const had = globalThis.document; globalThis.document = fakeDocument();
  try {
    const self = { queue: { available: true, jobs: [], active: false, startAt: null }, logOpen: new Set(), queueError: false, jobRow: LoraManager.prototype.jobRow };
    const out = LoraManager.prototype.paintQueue.call(self);
    assert.ok(out.every((x) => x !== null && x !== undefined), 'no null for replaceChildren');
    assert.match(out[0].textContent, /Nothing waiting/);
    assert.ok(!/null/.test(out.map((x) => x.textContent).join('')));
  } finally { globalThis.document = had; }
});

test('2. Start now on one LoRA runs only that one; the others keep their start time', async () => {
  const s = setup();
  let t = s.mk();
  await t.add(job('one'));
  await t.add(job('two'));
  const at = Date.now() + 3_600_000;
  t.schedule(at);
  await t.add(job('three', { startNow: true }));
  assert.equal(s.children.length, 1);
  assert.equal(t.status().slug, 'three', 'the Start now job runs');
  assert.equal(t.view().startAt, at, 'the start time of the rest is kept');
  assert.equal(t.view().active, false, 'the queue itself is not started');
  touch(path.join(s.data, 'training', 'three', 'three.safetensors'), 'final');
  s.children[0].emit('exit', 0);
  await t.pump();
  assert.equal(s.children.length, 1, 'nothing else starts before the start time');
  assert.deepEqual(t.view().jobs.filter((j) => j.state === 'waiting').map((j) => j.slug), ['one', 'two']);
  t.close();
  // the Queue tab's own Start now still runs the whole queue
  t = s.mk();
  await t.startNow();
  assert.equal(t.status().slug, 'one');
  assert.equal(t.view().active, true);
  t.close();
});

test('2b. Start now while another trains: it goes next, and the paused rest stays paused', async () => {
  const s = setup();
  const t = s.mk();
  await t.add(job('one', { startNow: true }));
  await t.add(job('two'));
  await t.add(job('three', { startNow: true }));
  assert.equal(s.children.length, 1);
  touch(path.join(s.data, 'training', 'one', 'one.safetensors'), 'final');
  s.children[0].emit('exit', 0);
  await t.pump();
  assert.equal(t.status().slug, 'three');
  touch(path.join(s.data, 'training', 'three', 'three.safetensors'), 'final');
  s.children[1].emit('exit', 0);
  await t.pump();
  assert.equal(s.children.length, 2, '"two" waits for Start now / a start time');
  t.close();
});

test('7. a job interrupted by a server restart: the LoRA record says interrupted too', async () => {
  const s = setup();
  let t = s.mk();
  await t.add(job('one', { startNow: true }));
  assert.equal(s.meta.get('zimage', 'one').state, 'training');
  t.close();
  t = s.mk();
  assert.equal(t.view().jobs[0].state, 'interrupted');
  assert.equal(s.meta.get('zimage', 'one').state, 'interrupted');
  t.close();
});

test('3. Build tab: a job from before the hand-off (same slug) is not this round\'s training', () => {
  const jobs = [{ id: 'tr1', slug: 'pimbo', state: 'done', value: 500, max: 500 }];
  const p = { trainedSlug: 'pimbo', oldJobs: ['tr1'], round: 2, step: 'training', vars: [], starts: [] };
  assert.equal(trainingJob(p, jobs), null, 'round 1\'s finished job does not show as done');
  jobs.push({ id: 'tr2', slug: 'pimbo', state: 'waiting', value: 0, max: 1500 });
  assert.equal(trainingJob(p, jobs).state, 'waiting');
  jobs[1].state = 'done';
  assert.equal(progressOf(p, { training: trainingJob(p, jobs) }).label, 'Final LoRA trained');
  assert.equal(progressOf({ ...p, round: 1 }, { training: { state: 'done' } }).label, 'Rough LoRA trained');
  // the server keeps the list and uses the same rule for the builds list
  const c = cleanProject({ ...p, oldJobs: ['tr1', 'bad id', 7] }, 'lbabc1');
  assert.deepEqual(c.oldJobs, ['tr1']);
  const b = createLoraBuilds({ dataDir: tmp(), trainer: { view: () => ({ jobs: [{ id: 'tr1', slug: 'pimbo', state: 'done' }] }) } });
  const made = b.create({ project: { type: 'character', name: 'Pimbo' } });
  b.put(made.id, { project: { ...made, step: 'training', trainedSlug: 'pimbo', oldJobs: ['tr1'], round: 2 } });
  assert.equal(b.list().builds[0].progress.label, 'Add it to the queue');
  // the app records the old jobs at the hand-off and words the done text by round
  const src = read('app/js/ui/lora-builder.js');
  assert.match(/async openTrain[\s\S]*?\n  \}/.exec(src)[0], /p\.oldJobs = /);
  assert.match(src, /The final LoRA is trained/);
});

test('5. round 2: Pick and Making count this round only', () => {
  const m = { tab: 'library', root: { hidden: true }, body: {}, paint() {}, toast() {}, queue: { jobs: [] } };
  const b = new LoraBuilder({ m, req: async () => ({}), queue: { items: [], addEventListener() {} }, comfy: {} });
  const v = (o) => ({ id: 'v' + Math.random(), cat: 'poses', label: 'x', preset: 'p', status: 'done', image: { filename: 'a.png' }, pick: null, round: 1, ...o });
  b.p = { id: 'b1', name: 'Pimbo', type: 'character', kind: 'character', step: 'pick', round: 2, starts: [{ filename: 's.png' }],
    vars: [v({ pick: 'keep' }), v({ pick: 'keep' }), v({ pick: 'reject' }), v({ round: 2 }), v({ round: 2, pick: 'keep' })] };
  const had = globalThis.document; globalThis.document = fakeDocument();
  try {
    const text = b.stepPick().textContent;
    assert.match(text, /Picture 1 of 2/, 'this round has 2 pictures');
    assert.match(text, /1 kept · 0 rejected/);
    assert.match(text, /4 kept, 1 not picked/, 'the set so far: 1 start + 2 round-1 + 1 round-2 keeps');
    b.p.step = 'making'; b.p.vars.push(v({ round: 2, status: 'making', image: null }));
    assert.match(b.stepMaking().textContent, /Making picture 3 of 3/);
  } finally { globalThis.document = had; }
});

test('4. the open build\'s Back entry goes when the LoRA screen closes or another tab opens', () => {
  const src = read('app/js/ui/lora-manager.js');
  assert.match(/\n  close\(fromPop\) \{[\s\S]*?\n  \}/.exec(src)[0], /this\.builder\.dropLayer\(\)/);
  assert.match(/\n  setTab\(t\) \{.*/.exec(src)[0], /if \(t !== 'build'\) this\.builder\.dropLayer\(\)/);
  const b = read('app/js/ui/lora-builder.js');
  assert.match(/\n  paint\(\) \{[\s\S]*?\n  \}/.exec(b)[0], /this\.#layer\(\)/, 'Build takes it again when shown');
  // dropLayer releases it once
  const m = { tab: 'library', root: { hidden: true }, body: {}, paint() {}, toast() {}, queue: { jobs: [] } };
  const lb = new LoraBuilder({ m, req: async () => ({}), queue: { items: [], addEventListener() {} }, comfy: {} });
  let n = 0; lb.layer = { release: () => { n++; } };
  lb.dropLayer(); lb.dropLayer();
  assert.equal(n, 1); assert.equal(lb.layer, null);
});

test('6. a failed queue poll keeps what was known (AI Toolkit, the queue)', async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw new Error('offline'); };
    const self = { toolkit: true, queue: { available: true, jobs: [] } };
    await LoraManager.prototype.loadQueue.call(self);
    assert.equal(self.toolkit, true, 'the Train tab keeps FLUX 3 Klein / Wan, not Z-Image');
    assert.deepEqual(self.queue, { available: true, jobs: [] });
    assert.equal(self.queueError, true);
    const fresh = { toolkit: null, queue: null };
    await LoraManager.prototype.loadQueue.call(fresh);
    assert.equal(fresh.toolkit, false, 'never answered: as before');
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ available: true, jobs: [] }) });
    await LoraManager.prototype.loadQueue.call(self);
    assert.equal(self.queueError, false);
  } finally { globalThis.fetch = realFetch; }
});

test('8. no preview prompts: the estimate counts no previews', () => {
  assert.deepEqual(sampleCost('flux3', { steps: 500, sampleEvery: 250 }, 0), { seconds: 0, rounds: 0 });
  assert.equal(jobMinutes('flux3', { steps: 500, resolution: 1024, sampleEvery: 250 }, 0), jobMinutes('flux3', { steps: 500, resolution: 1024, sampleEvery: 0 }, 0));
  assert.ok(sampleCost('flux3', { steps: 500, sampleEvery: 250 }, 1).seconds > 0);
});

test('9. ComfyUI\'s own error message is shown when it refuses the training job', () => {
  const src = read('app/js/ui/lora-manager.js');
  assert.match(src, /j\.error\?\.message \|\| \(j\.node_errors \? /);
});
