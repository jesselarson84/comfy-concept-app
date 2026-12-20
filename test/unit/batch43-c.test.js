// Batch 43 (agent C): form, seeds, aspect, run queue, Qwen sheets, LoRA Build / Train / Queue, trainer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { clampSeed, batchSeeds, MAX_SEED } from '../../app/js/lib/seed.js';
import { parseAspect, aspectKey } from '../../app/js/lib/aspect.js';
import { sampleCost, jobMinutes } from '../../app/js/lib/loras.js';
import { JobQueue } from '../../app/js/job-queue.js';
import { LoraBuilder } from '../../app/js/ui/lora-builder.js';
import { createTrainer } from '../../server/trainer.js';
import { LoraMeta } from '../../server/lora-library.js';
import { createLoraBuilds } from '../../server/lora-builds.js';

const ROOT = new URL('../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const touch = (f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); };

// ---- seeds (267, 332, 280) ------------------------------------------------------------------------
test('267: the seed limit is 2^50 (as the scheduler and Claude); a big locked seed survives', () => {
  assert.equal(MAX_SEED, 2 ** 50);
  assert.equal(clampSeed(928032271224074), 928032271224074);
  assert.deepEqual(batchSeeds(2, 'locked', 928032271224074), [928032271224074, 928032271224075]);
  assert.equal(clampSeed(2 ** 51), 2 ** 50);
  assert.match(read('server/scheduler.js'), /MAX_SEED = 2 \*\* 50/);
});
test('280: Vary per picture makes one seed per variant picture (no 200 cap)', () => {
  assert.equal(batchSeeds(384, 'random', 0, 384).length, 384);
  assert.match(read('app/js/main.js'), /batchSeeds\(batch, v\.seedMode, v\.seed, prompts\?\.length \? prompts\.length : 20\)/);
});
test('332: an emptied seed box keeps the last seed; Claude / setSeed numbers are clamped, non-numbers ignored', () => {
  const src = read('app/js/ui/prompt-panel.js');
  assert.match(src, /e\.seed\.value\.trim\(\) === '' \|\| !Number\.isFinite\(Number\(e\.seed\.value\)\) \? null/);
  assert.match(src, /Number\.isFinite\(Number\(changes\.seed\)\)\) \{ s\.seed = clampSeed\(changes\.seed\)/);
  assert.match(src, /else if \(Number\.isFinite\(Number\(seed\)\)\) \{ this\.state\.seed = clampSeed\(seed\)/);
});

// ---- aspect (279) -----------------------------------------------------------------------------------
test('279: tall W:H ratios from Qwen / Claude stay tall', () => {
  assert.equal(aspectKey(parseAspect('9:16')), '16:9-portrait');
  assert.equal(aspectKey(parseAspect('3:4')), '4:3-portrait');
  assert.equal(aspectKey(parseAspect('2:3')), '3:2-portrait');
  assert.equal(aspectKey(parseAspect('16:9')), '16:9-landscape');
  assert.equal(aspectKey(parseAspect('7:3')), '1:1', 'unknown ratios still fall back to square');
});

// ---- form (282, 283, 322, 323, 327) -----------------------------------------------------------------
test('282: Hunyuan3D Refine faces reach Full; steppers never pass max; Batch minus steps from the shown count', () => {
  const f = JSON.parse(read('workflows/ai/hunyuan3d-refine.json')).preset.params.faces;
  assert.equal((f.max - f.min) % f.step, 0); assert.equal((f.default - f.min) % f.step, 0);
  const src = read('app/js/ui/prompt-panel.js');
  assert.match(src, /if \(x > max \+ 1e-9\) x -= step;/);
  assert.match(src, /#stepBatch\(Math\.min\(this\.state\.batch, this\.maxBatch\(\)\) - 1\)/);
  assert.match(src, /e\.batch\.value = Math\.min\(s\.batch, this\.maxBatch\(\)\); \/\/ Batch 43/);
});
test('283/322: stale enum falls back, decimals stay decimals, saved steps are reused', () => {
  const src = read('app/js/ui/prompt-panel.js');
  assert.match(src, /p\.options\.some\(\(o\) => String\(o\) === String\(stored\[k\]\)\)/);
  assert.match(src, /int: whole \}\)/);
  assert.match(src, /s\.steps\[this\.wf\.id\] = Math\.min\(200, st\)/);
  const main = read('app/js/main.js');
  assert.match(main, /let size = c\.width\.length && c\.height\.length \? panel\.renderSize\(\) : \{\};/);
  assert.match(main, /if \(!opts\.keepRandom\) toast\(/);
});
test('283d: batch drag uses the rows on screen and their real list places', () => {
  const src = read('app/js/ui/batch-sheet.js');
  assert.match(src, /index = els\.indexOf\(el\);/);
  assert.match(src, /reorderIds\(d\.waitingRows, from, to\)/);
});
test('323: a paste does not go to a slot of the last preset', () => {
  assert.match(read('app/js/ui/reference.js'), /if \(this\.active && !slots\.some\(\(s\) => s\.node === this\.active\)\) this\.active = null;/);
});
test('327: Back closes the Aspect grid, info tips and Claude\'s batch sheet', () => {
  assert.match(read('app/js/ui/prompt-panel.js'), /this\.aspectLayer = openLayer\(/);
  assert.match(read('app/js/ui/info-tip.js'), /layer \|\|= openLayer\(/);
  assert.match(read('app/js/ui/claude.js'), /this\.layer = openLayer\(\(\) => \{ this\.layer = null; this\.close\(\); \}\); \/\/ Batch 43/);
});

// ---- slots, Change it, LoRA picks (281, 320, 296, 277, 321) -----------------------------------------
test('281/320: restoring / loading slots empties the slots that were empty', () => {
  const src = read('app/js/main.js');
  const rs = /function restoreSlots\(keep\) \{[\s\S]*?\n\}/.exec(src)[0];
  assert.match(rs, /if \(!want\[node\]\) delete refs\.values\[node\]/);
  assert.match(src, /restoreSlots\(\{ refs: e\.prev\.refs, mask: e\.prev\.mask, corners: e\.prev\.corners \}\)/);
  assert.match(src, /function loadReference\(reference\)/);
  assert.ok(!/for \(const \[node, ref\] of Object\.entries\(refMap\)\) refs\.set\(node, ref\)/.test(src), 'no merge into old slots');
});
test('296: Change it / Re-roll wait for a PC job to load', () => {
  const src = read('app/js/main.js');
  assert.match(src, /onReuse: async \(it, opts = \{\}\) =>/);
  assert.match(src, /return await openPcJob\(/);
  assert.match(src, /await viewer\.hooks\.onReuse\(it\); \/\/ that result's preset/);
  assert.match(src, /await viewer\.hooks\.onReuse\(it, \{ keepRandom: true \}\)/);
});
test('277/321: builder pictures keep Klein picks, use no second picture, square 1K and no negative', () => {
  const src = read('app/js/main.js');
  const fn = /async function builderGenerateNow[\s\S]*?\n\}/.exec(src)[0];
  assert.match(fn, /fam = loraRow\.family; prevPicks = fam \? \[\.\.\.loraRow\.picks\] : null;/);
  assert.match(fn, /if \(lora && fam && loraRow\.family === fam\) loraRow\.picks = prevPicks;/);
  assert.ok(fn.indexOf('loraRow.picks = prevPicks') < fn.indexOf('selectPreset(keep.preset'), 'put back before switching back');
  assert.match(fn, /refs\.values = \{\}; refs\.render\(refs\.slots\);/);
  assert.match(fn, /negative: '', aspect: '1:1', res: '1k'/);
});
test('270: no "null" in the LoRA screen or the training banner', () => {
  assert.match(read('app/js/ui/lora-manager.js'), /this\.paintQueue\(\)\.filter\(Boolean\)/);
  assert.match(read('app/js/main.js'), /\.\.\.\(loraManager\.on \? \[\] : \[h\('button\.btn'/);
});
test('285 / kid: main wires the scope-deleted hook and clears kid caches', () => {
  const src = read('app/js/main.js');
  assert.match(src, /onScopeDeleted: \(\) => loadProjects\(\)/);
  assert.match(src, /if \(on\) clearKidCaches\(\)/);
});

// ---- run queue: Cancel unlocks a vanished job (312) ------------------------------------------------
class FakeComfy extends EventTarget {
  constructor() { super(); this.hist = {}; this.running = new Set(); this.interrupted = []; this.n = 0; }
  async queuePrompt() { return { prompt_id: `p${++this.n}` }; }
  async history(id) { return this.hist[id]; }
  async queueState() { return new Set(this.running); }
  async deleteQueued() {}
  async interrupt(id) { this.interrupted.push(id); }
}
test('312: Cancel unlocks a running job ComfyUI no longer has; a really running one waits for its message', async () => {
  const comfy = new FakeComfy();
  const q = new JobQueue(comfy);
  await q.submit([{ workflow: {}, meta: {} }, { workflow: {}, meta: {} }]);
  for (const it of q.items) it.status = 'running';
  comfy.running.add('p2');
  await q.cancelAll();
  assert.equal(q.items[0].status, 'cancelled', 'vanished: unlocked');
  assert.equal(q.items[1].status, 'running', 'still in ComfyUI: its interrupted message decides');
});
test('312: Cancel works while ComfyUI does not answer at all', async () => {
  const comfy = new FakeComfy();
  const q = new JobQueue(comfy);
  await q.submit([{ workflow: {}, meta: {} }]);
  q.items[0].status = 'running';
  comfy.interrupt = async () => { throw new TypeError('Failed to fetch'); };
  comfy.queueState = async () => { throw new TypeError('Failed to fetch'); };
  await q.cancelAll();
  assert.equal(q.active.length, 0);
});

// ---- LoRA builder (276, 278b, 274, 275) ------------------------------------------------------------
function make({ jobs = [], req } = {}) {
  const m = { tab: 'build', root: { hidden: true }, body: {}, paint() {}, toast() {}, queue: { jobs }, loadQueue: async () => {}, confirmReplaceDraft: async () => true };
  const b = new LoraBuilder({ m, req: async (...a) => (req ? req(...a) : {}), queue: { items: [], addEventListener() {} }, comfy: {} });
  return { b, m };
}
test('276: round 2 does not count round 1\'s finished job', () => {
  const jobs = [{ slug: 'pimbo', state: 'done', createdAt: 100 }];
  const { b } = make({ jobs });
  b.p = { id: 'b1', step: 'training', trainedSlug: 'pimbo', trainAfter: 100, vars: [] };
  assert.equal(b.training(), null, 'round 1 job is older');
  jobs.push({ slug: 'pimbo', state: 'waiting', createdAt: 200 });
  assert.equal(b.training().state, 'waiting');
  const dir = tmp('lb43-');
  const lb = createLoraBuilds({ dataDir: dir, trainer: { view: () => ({ jobs: [{ slug: 'pimbo', state: 'done', createdAt: 100 }] }) } });
  const p = lb.create({ project: { type: 'character', name: 'P' } });
  const saved = lb.put(p.id, { project: { ...p, step: 'training', trainedSlug: 'pimbo', trainAfter: 100 } });
  assert.equal(saved.trainAfter, 100);
  assert.equal(lb.list().builds[0].progress.who, 'you', 'no live job of this round yet');
});
test('274/275: the build gives back its Back entry when the tab changes; waiting pictures go out on refresh', async () => {
  const { b } = make({ req: (m, u) => (u === '/api/lora-builds' ? { builds: [] } : { running: false }) });
  let released = 0; b.layer = { release: () => released++ };
  b.detach(); assert.equal(released, 1); assert.equal(b.layer, null);
  let sent = 0; b.submitWaiting = async () => { sent++; };
  b.p = { id: 'b1', step: 'making', vars: [{ id: 'v', status: 'waiting', round: 1 }] };
  b.syncHistory = async () => {};
  await b.refresh();
  assert.equal(sent, 1);
  const src = read('app/js/ui/lora-manager.js');
  assert.match(src, /this\.builder\.detach\(\); \/\/ Batch 43/);
  assert.match(src, /if \(t !== 'build'\) this\.builder\.detach\(\); else this\.builder\.attach\(\);/);
});
test('278: round counts, the Build screen for Claude, the real ComfyUI refusal', () => {
  const src = read('app/js/ui/lora-builder.js');
  assert.match(src, /c = countsOf\(\{ vars: cur \}\)/);
  const lm = read('app/js/ui/lora-manager.js');
  assert.match(lm, /id: 'lora-build'/);
  assert.match(lm, /j\.error\?\.message \|\| \(Object\.keys\(j\.node_errors \|\| \{\}\)\.length \?/);
});
test('293/294: Replace is refused during a ComfyUI-node training; a network blip keeps the model', () => {
  const lm = read('app/js/ui/lora-manager.js');
  assert.match(lm, /d\?\.step === 'comfy-training' \|\| this\.comfyRun/);
  assert.match(lm, /const d = this\.comfyRun;/);
  assert.match(lm, /catch \{ this\.queue = null; \} \/\/ Batch 43/);
  assert.match(lm, /d\.wantFamily \?\?= d\.family/);
});
test('319: no preview prompts = no preview time', () => {
  assert.deepEqual(sampleCost('flux3', { steps: 1000, sampleEvery: 250 }, 0), { seconds: 0, rounds: 0 });
  assert.equal(jobMinutes('flux3', { steps: 1000, resolution: 1024, sampleEvery: 250 }, 0), jobMinutes('flux3', { steps: 1000, resolution: 1024, sampleEvery: 0 }, 0));
  assert.ok(sampleCost('zimage', { steps: 1000, sampleEvery: 250 }, 2).seconds > 0);
});

// ---- trainer (313, 292) ----------------------------------------------------------------------------
function fakeToolkit() {
  const dir = tmp('aitk43-');
  const py = process.platform === 'win32' ? path.join(dir, 'venv', 'Scripts', 'python.exe') : path.join(dir, 'venv', 'bin', 'python');
  fs.mkdirSync(path.dirname(py), { recursive: true }); fs.writeFileSync(py, ''); fs.writeFileSync(path.join(dir, 'run.py'), '');
  return dir;
}
function setup(data = tmp('d43-'), root = tmp('t43-')) {
  const d = { input: path.join(root, 'input'), output: path.join(root, 'output'), models: path.join(root, 'models') };
  const children = [];
  const spawnImpl = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 7; c.kill = () => {}; children.push(c); return c; };
  const fetchImpl = async () => ({ ok: true, json: async () => ({ queue_running: [] }) });
  const cfg = { aiToolkitDir: fakeToolkit(), dataDir: data, comfyInputDir: d.input, comfyOutputDir: d.output, comfyModelsDir: d.models };
  const meta = new LoraMeta(data);
  const t = createTrainer({ cfg, getComfyUrl: () => 'http://c', ollama: null, meta, fetchImpl, spawnImpl, env: {}, tickMs: 1e9 });
  return { d, data, root, cfg, meta, t, children };
}
const job = (slug, extra = {}) => ({ family: 'zimage', folder: `concept-train/${slug}`, slug, name: slug, kind: 'character', trigger: slug, pictures: 15, settings: { steps: 1000, saveEvery: 0, sampleEvery: 0 }, ...extra });
test('313: Start now trains that LoRA only; the queue and its start time stay', async () => {
  const s = setup();
  for (const n of ['one', 'two']) touch(path.join(s.d.input, 'concept-train', n, 'a.png'));
  await s.t.add(job('one'));
  const at = Date.now() + 3600e3;
  s.t.schedule(at);
  await s.t.add(job('two', { startNow: true }));
  let v = s.t.view();
  assert.equal(s.children.length, 1);
  assert.equal(v.jobs.find((j) => j.slug === 'two').running, true);
  assert.equal(v.jobs.find((j) => j.slug === 'one').state, 'waiting');
  assert.equal(v.startAt, at); assert.equal(v.active, false);
  s.children[0].emit('exit', 0);
  await new Promise((r) => setTimeout(r, 30));
  await s.t.pump();
  v = s.t.view();
  assert.equal(s.children.length, 1, 'the rest waits for its start time');
  assert.equal(v.jobs.find((j) => j.slug === 'one').state, 'waiting');
  s.t.close();
});
test('292: a LoRA interrupted by a server restart frees its name', async () => {
  const s = setup();
  touch(path.join(s.d.input, 'concept-train', 'nova', 'a.png'));
  await s.t.add(job('nova', { startNow: true }));
  assert.equal(s.meta.get('zimage', 'nova')?.state === 'waiting' || s.children.length === 1, true);
  s.meta.update('zimage', 'nova', { state: 'training' });
  s.t.close();
  const s2 = setup(s.data, s.root);
  assert.equal(s2.meta.get('zimage', 'nova').state, 'interrupted');
  touch(path.join(s2.d.input, 'concept-train', 'nova', 'a.png'));
  await assert.doesNotReject(s2.t.add(job('nova', { family: 'wan22', folder: 'concept-train/nova' })).catch((e) => { if (/already a LoRA/.test(e.message)) throw e; }));
  s2.t.close();
});

test('batch 43: a locked batch at the very top keeps the locked seed first, then wraps', async () => {
  const { batchSeeds, MAX_SEED } = await import('../../app/js/lib/seed.js');
  assert.deepEqual(batchSeeds(3, 'locked', MAX_SEED), [MAX_SEED, 0, 1]);
  assert.deepEqual(batchSeeds(2, 'locked', MAX_SEED - 1), [MAX_SEED - 1, MAX_SEED]);
});
