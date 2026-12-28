// Batch 31: the LoRA Manager (library, training queue, checkpoints, previews) and the
// one Claude button (screen-aware chat, pictures per message, no Haiku).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { ROOT, startStack } from './helpers.js';
import { toolkitJob, checkpointTargets, parseSample, listSamples, createTrainer } from '../../server/trainer.js';
import { LoraMeta, deleteTargets, looksLikeSafetensors, createLoraLibrary } from '../../server/lora-library.js';
import { toolsFor, MODEL, DEFAULT_SETTINGS } from '../../server/claude.js';
import {
  KIND_PRESETS, defaultSettings, cleanSettings, samplePromptTemplates, cleanPrompts, sampleCost, jobMinutes,
  parseLoraFile, checkpointRel, groupLoras, fmtSize, trainSteps,
} from '../../app/js/lib/loras.js';
import { MODEL_NAMES } from '../../app/js/ui/claude.js';
import { picturesCost, PICTURE_USD } from '../../app/js/ui/settings-sheet.js';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// ---- settings, presets, previews ------------------------------------------------
test('job settings: Character = the batch 30 values, Style its own; everything clamped; Advanced off = batch 30 job', () => {
  const c = defaultSettings('character', 'zimage', 15);
  assert.deepEqual(c, { steps: trainSteps(15), rank: 16, learningRate: 1e-4, captionDropout: 0.05, resolution: 1024, saveEvery: 250, sampleEvery: 250 });
  assert.deepEqual(KIND_PRESETS.style, { rank: 32, learningRate: 1e-4, captionDropout: 0.1 });
  assert.equal(defaultSettings('style', 'wan22', 20).resolution, 512, 'Wan trains at 512');
  const x = cleanSettings({ steps: 99999, rank: 1, learningRate: 5, resolution: 640, captionDropout: 0.987, saveEvery: 5000, sampleEvery: -3, junk: 1 }, { kind: 'character', family: 'zimage', pictures: 15 });
  assert.deepEqual(x, { steps: 6000, rank: 4, learningRate: 1e-3, resolution: 1024, captionDropout: 0.5, saveEvery: 3000, sampleEvery: 0 });
  assert.equal(cleanSettings({ steps: 500, saveEvery: 500 }).saveEvery, 0, 'a checkpoint at the last step is just the LoRA');
});

test('the AI Toolkit job takes the settings: rank = alpha, checkpoints kept, previews with the prompts', () => {
  const s = cleanSettings({ steps: 2000, rank: 32, learningRate: 2e-4, resolution: 768, captionDropout: 0.1, saveEvery: 500, sampleEvery: 250 }, { family: 'zimage' });
  const p = toolkitJob({ family: 'zimage', datasetDir: 'd', trainingDir: 't', slug: 'kpr', steps: 1500, settings: s, samplePrompts: ['kpr, portrait', 'kpr, full body'] }).config.process[0];
  assert.equal(p.train.steps, 2000);
  assert.deepEqual(p.network, { type: 'lora', linear: 32, linear_alpha: 32 });
  assert.equal(p.train.lr, 2e-4);
  assert.deepEqual(p.datasets[0].resolution, [768]);
  assert.equal(p.datasets[0].caption_dropout_rate, 0.1);
  assert.deepEqual(p.save, { dtype: 'float16', save_every: 500, max_step_saves_to_keep: 12 });
  assert.equal(p.train.disable_sampling, false);
  assert.equal(p.sample.sample_every, 250);
  assert.deepEqual(p.sample.prompts, ['kpr, portrait', 'kpr, full body']);
  assert.equal(p.sample.width, 768);
  // no prompts -> no previews, even with an interval
  assert.equal(toolkitJob({ family: 'zimage', datasetDir: 'd', trainingDir: 't', slug: 'kpr', steps: 100, settings: s }).config.process[0].train.disable_sampling, true);
  // no settings -> exactly the batch 30 job
  const old = toolkitJob({ family: 'zimage', datasetDir: 'd', trainingDir: 't', slug: 'kpr', steps: 1500 }).config.process[0];
  assert.deepEqual([old.save.save_every, old.save.max_step_saves_to_keep, old.train.disable_sampling, old.network.linear], [100000, 1, true, 16]);
  // Wan previews: one frame
  const w = toolkitJob({ family: 'wan22', datasetDir: 'd', trainingDir: 't', slug: 'kpr', steps: 100, settings: cleanSettings({ steps: 1000, sampleEvery: 250 }, { family: 'wan22' }), samplePrompts: ['kpr'] }).config.process[0];
  assert.deepEqual([w.sample.num_frames, w.sample.sample_steps], [1, 20]);
});

test('preview prompts: templates from the trigger, cleaned to 1-6 lines; what previews add to the time', () => {
  assert.deepEqual(samplePromptTemplates('kpr'), ['kpr, portrait', 'kpr, full body', 'kpr in a forest, side view']);
  assert.match(samplePromptTemplates('inkwash', 'style')[0], /in inkwash style/);
  assert.deepEqual(cleanPrompts([' a ', '', null, 'b'.repeat(400), 1, 2, 3, 4, 5]), ['a', 'b'.repeat(300), '1', '2', '3', '4']);
  assert.deepEqual(sampleCost('zimage', { steps: 1500, sampleEvery: 250 }, 3), { seconds: 7 * 3 * 4, rounds: 7 });
  assert.deepEqual(sampleCost('zimage', { steps: 1500, sampleEvery: 0 }, 3), { seconds: 0, rounds: 0 });
  const plain = jobMinutes('zimage', { steps: 1500, resolution: 1024, sampleEvery: 0 });
  assert.ok(jobMinutes('wan22', { steps: 1500, resolution: 512, sampleEvery: 250 }) > jobMinutes('wan22', { steps: 1500, resolution: 512, sampleEvery: 0 }));
  assert.ok(jobMinutes('zimage', { steps: 1500, resolution: 512, sampleEvery: 0 }) < plain, 'smaller pictures train faster');
});

// ---- names, checkpoints, the Library list ------------------------------------------
test('checkpoint names: AI Toolkit\'s step files -> <slug>_step<N>, Wan halves kept; the Library groups them', () => {
  assert.deepEqual(parseLoraFile('concept/wan22/kpr_step500_high_noise.safetensors'), { file: 'concept/wan22/kpr_step500_high_noise.safetensors', dir: 'concept/wan22', base: 'kpr', step: 500, half: 'high' });
  assert.equal(checkpointRel('wan22', 'kpr', 500, 'low'), 'loras/concept/wan22/kpr_step500_low_noise.safetensors');
  const t = checkpointTargets('wan22', 'kpr', ['d/kpr_000000500_high_noise.safetensors', 'd/kpr_low_noise_000000500.safetensors', 'd/kpr_high_noise.safetensors', 'd/other_000000500.safetensors', 'd/kpr_000000250.safetensors']);
  assert.deepEqual(t.map((x) => [x.step, x.half, x.rel]), [
    [250, null, 'loras/concept/wan22/kpr_step250.safetensors'],
    [500, 'high', 'loras/concept/wan22/kpr_step500_high_noise.safetensors'],
    [500, 'low', 'loras/concept/wan22/kpr_step500_low_noise.safetensors'],
  ]);
  const g = groupLoras(['concept/wan22/kpr_high_noise.safetensors', 'concept/wan22/kpr_low_noise.safetensors', 'concept/wan22/kpr_step500_high_noise.safetensors', 'concept/wan22/kpr_step500_low_noise.safetensors', 'concept/zimage/ink.safetensors', 'downloaded_style.safetensors', 'wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors']);
  assert.deepEqual(g.map((e) => [e.key, e.mine, e.pair, e.files.length, e.checkpoints.map((c) => c.step)]), [
    ['concept/zimage/ink', true, false, 1, []],
    ['concept/wan22/kpr', true, true, 2, [500]],
    ['downloaded_style', false, false, 1, []],
  ], 'a Wan pair once with its checkpoint, Lightning left out, mine first');
  assert.equal(fmtSize(18e6), '18 MB');
  assert.equal(fmtSize(1.24e9), '1.2 GB');
});

test('preview pictures are read in step order', () => {
  const d = tmp('samples-');
  for (const f of ['1700__000000500_0.jpg', '1700__000000000_1.jpg', '1700__000000000_0.jpg', 'notes.txt']) fs.writeFileSync(path.join(d, f), 'x');
  assert.deepEqual(listSamples(d).map((s) => [s.step, s.n]), [[0, 0], [0, 1], [500, 0]]);
  assert.equal(parseSample('x.jpg'), null);
});

test('LoRA records (data/loras.json) and what a delete removes', () => {
  const data = tmp('meta-');
  const m = new LoraMeta(data);
  m.put({ family: 'zimage', slug: 'kpr', trigger: 'kpr', state: 'waiting' });
  m.update('zimage', 'kpr', { state: 'done' });
  assert.equal(m.get('zimage', 'kpr').state, 'done');
  m.remove('zimage', 'kpr', { onlyIf: 'waiting' });
  assert.ok(m.get('zimage', 'kpr'), 'only a waiting record goes with a removed queue job');
  m.remove('zimage', 'kpr');
  assert.equal(m.get('zimage', 'kpr'), null);
  const e = groupLoras(['concept/wan22/kpr_high_noise.safetensors', 'concept/wan22/kpr_low_noise.safetensors', 'concept/wan22/kpr_step250_high_noise.safetensors'])[0];
  const t = deleteTargets(e, { inputDir: '/in', dataDir: '/data' });
  assert.deepEqual(t.files, ['concept/wan22/kpr_high_noise.safetensors', 'concept/wan22/kpr_low_noise.safetensors', 'concept/wan22/kpr_step250_high_noise.safetensors'], 'both halves and the checkpoints');
  assert.deepEqual(t.dirs, [path.join('/in', 'concept-train', 'kpr'), path.join('/data', 'training', 'kpr')], 'its pictures and training folder');
  assert.deepEqual(deleteTargets(groupLoras(['downloaded.safetensors'])[0], { inputDir: '/in', dataDir: '/data' }).dirs, [], 'a downloaded LoRA has no training leftovers');
  const head = Buffer.alloc(16); head.writeBigUInt64LE(100n, 0); head[8] = 0x7b;
  assert.equal(looksLikeSafetensors(head), true);
  assert.equal(looksLikeSafetensors(Buffer.from('PK\x03\x04 not a lora')), false);
});

function comfyFolders() {
  const root = tmp('comfy31-');
  const d = { input: path.join(root, 'input'), output: path.join(root, 'output'), models: path.join(root, 'models') };
  for (const x of Object.values(d)) fs.mkdirSync(x, { recursive: true });
  return d;
}
const touch = (f, body = 'x') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };

test('the Library: lists sizes, records and previews; delete takes both halves, checkpoints and leftovers; keep one checkpoint; add a file', async () => {
  const d = comfyFolders();
  const data = tmp('data31-');
  const loras = path.join(d.output, 'loras');
  const names = ['concept/wan22/kpr_high_noise.safetensors', 'concept/wan22/kpr_low_noise.safetensors', 'concept/wan22/kpr_step250_high_noise.safetensors', 'concept/wan22/kpr_step250_low_noise.safetensors', 'concept/wan22/kpr_step500_high_noise.safetensors', 'concept/wan22/kpr_step500_low_noise.safetensors'];
  for (const n of names) touch(path.join(loras, ...n.split('/')), n.includes('step250') ? 'two-fifty' : 'final');
  touch(path.join(d.input, 'concept-train', 'kpr', 'a.png'));
  touch(path.join(data, 'training', 'kpr', 'samples', '1__000000250_0.jpg'));
  let list = [...names];
  const fetchImpl = async (url) => ({ ok: true, json: async () => (url.endsWith('/models/loras') ? list : {}) });
  const meta = new LoraMeta(data);
  meta.put({ family: 'wan22', slug: 'kpr', trigger: 'kpr', kind: 'character', state: 'done' });
  const busy = new Set();
  const lib = createLoraLibrary({ cfg: { dataDir: data, comfyInputDir: d.input, comfyOutputDir: d.output, comfyModelsDir: d.models }, getComfyUrl: () => 'http://c', meta, trainer: { busySlugs: () => busy, available: () => true }, fetchImpl });
  const l = (await lib.list()).loras;
  assert.equal(l.length, 1);
  assert.equal(l[0].trigger, 'kpr');
  assert.equal(l[0].size, 10, 'both halves');
  assert.deepEqual(l[0].checkpoints.map((c) => c.step), [250, 500]);
  assert.equal(l[0].samples[0].url, '/api/loras/samples/kpr/1__000000250_0.jpg');
  assert.ok(lib.sampleFile('kpr', '1__000000250_0.jpg'));
  assert.equal(lib.sampleFile('kpr', '../../x.jpg'), null);
  assert.deepEqual(await lib.check('kpr'), { queued: false, exists: true });
  // keep step 250: it becomes the LoRA, every checkpoint goes
  const k = await lib.keep('concept/wan22/kpr', 250);
  assert.equal(k.kept, 250);
  assert.equal(fs.readFileSync(path.join(loras, 'concept', 'wan22', 'kpr_low_noise.safetensors'), 'utf8'), 'two-fifty');
  assert.ok(!fs.existsSync(path.join(loras, 'concept', 'wan22', 'kpr_step500_high_noise.safetensors')));
  list = names.slice(0, 2);
  // in the queue: refused
  busy.add('kpr');
  assert.deepEqual((await lib.remove(['concept/wan22/kpr'])).deleted, []);
  busy.clear();
  const r = await lib.remove(['concept/wan22/kpr']);
  assert.deepEqual(r.deleted, ['concept/wan22/kpr']);
  assert.ok(!fs.existsSync(path.join(loras, 'concept', 'wan22', 'kpr_high_noise.safetensors')));
  assert.ok(!fs.existsSync(path.join(d.input, 'concept-train', 'kpr')), 'its pictures');
  assert.ok(!fs.existsSync(path.join(data, 'training', 'kpr')), 'its training folder and previews');
  assert.equal(meta.get('wan22', 'kpr'), null);
  // add a LoRA file
  const head = Buffer.alloc(64); head.writeBigUInt64LE(20n, 0); head[8] = 0x7b;
  const a = await lib.importFile(Readable.from([head]), { family: 'zimage', name: 'My Ink.safetensors' });
  assert.equal(a.file, 'concept/zimage/my-ink.safetensors');
  await assert.rejects(lib.importFile(Readable.from([head]), { family: 'zimage', name: 'my ink' }), /already a LoRA/);
  await assert.rejects(lib.importFile(Readable.from([Buffer.from('not a lora at all')]), { family: 'zimage', name: 'junk', replace: true }), /not a \.safetensors/);
  assert.ok(!fs.existsSync(path.join(loras, 'concept', 'zimage', 'junk.safetensors.part')));
  assert.equal(meta.get('zimage', 'my-ink').source, 'imported');
});

// ---- the training queue ------------------------------------------------------------
function fakeToolkit() {
  const dir = tmp('aitk31-');
  const py = process.platform === 'win32' ? path.join(dir, 'venv', 'Scripts', 'python.exe') : path.join(dir, 'venv', 'bin', 'python');
  fs.mkdirSync(path.dirname(py), { recursive: true });
  fs.writeFileSync(py, ''); fs.writeFileSync(path.join(dir, 'run.py'), '');
  return dir;
}

test('the queue: waits, runs one at a time, survives a restart (interrupted), start time, order, remove', async () => {
  const d = comfyFolders();
  const data = tmp('q31-');
  for (const s of ['one', 'two', 'three']) touch(path.join(d.input, 'concept-train', s, 'a.png'));
  let clock = 1_000_000;
  const children = [];
  const spawnImpl = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 7; c.kill = () => {}; children.push(c); return c; };
  const fetchImpl = async () => ({ ok: true, json: async () => ({ queue_running: [] }) });
  const cfg = { aiToolkitDir: fakeToolkit(), dataDir: data, comfyInputDir: d.input, comfyOutputDir: d.output, comfyModelsDir: d.models };
  const meta = new LoraMeta(data);
  const mk = () => createTrainer({ cfg, getComfyUrl: () => 'http://c', ollama: null, meta, fetchImpl, spawnImpl, env: {}, now: () => clock, tickMs: 1e9 });
  let t = mk();
  const job = (slug, extra = {}) => ({ family: 'zimage', folder: `concept-train/${slug}`, slug, name: slug, kind: 'character', trigger: slug, pictures: 15, settings: { steps: 1000, saveEvery: 250, sampleEvery: 0 }, samplePrompts: [`${slug}, portrait`], ...extra });
  await t.add(job('one'));
  await t.add(job('two'));
  assert.equal(children.length, 0, 'Add to queue does not start anything');
  assert.deepEqual(t.view().jobs.map((j) => j.state), ['waiting', 'waiting']);
  await assert.rejects(t.add(job('one')), /already in the queue/);
  await assert.rejects(t.add(job('nope')), /not found/);
  assert.equal(meta.get('zimage', 'one').state, 'waiting', 'the record is saved when it is queued');
  // reorder, then a start time tonight
  t.order([t.view().jobs[1].id, t.view().jobs[0].id]);
  assert.deepEqual(t.view().jobs.map((j) => j.slug), ['two', 'one']);
  t.schedule(clock + 3_600_000);
  assert.equal(t.view().startAt, clock + 3_600_000);
  t.close();
  // the app restarts before the start time: the plan is kept
  t = mk();
  assert.equal(t.view().startAt, clock + 3_600_000);
  await t.pump();
  assert.equal(children.length, 0);
  clock += 3_600_000;
  await t.pump();
  assert.equal(children.length, 1, 'the start time came: the first job runs');
  assert.equal(t.status().slug, 'two');
  children[0].stderr.emit('data', Buffer.from('two:  30%|###  | 300/1000 [01:00<02:00,  1.2s/it]'));
  assert.deepEqual([t.status().state, t.status().value], ['training', 300]);
  // a checkpoint is written, then the server dies
  touch(path.join(data, 'training', 'two', 'two_000000250.safetensors'), 'cp');
  t.close();
  t = mk();
  const two = t.view().jobs.find((j) => j.slug === 'two');
  assert.equal(two.state, 'interrupted');
  assert.deepEqual(two.checkpoints, ['concept/zimage/two_step250.safetensors'], 'its checkpoints so far are kept');
  assert.ok(fs.existsSync(path.join(d.output, 'loras', 'concept', 'zimage', 'two_step250.safetensors')));
  assert.equal(t.view().active, true, 'the queue was running: it goes on with the next one');
  await t.pump();
  assert.equal(t.status().slug, 'one');
  touch(path.join(data, 'training', 'one', 'one.safetensors'), 'final');
  children.at(-1).emit('exit', 0);
  assert.equal(t.view().jobs.find((j) => j.slug === 'one').state, 'done');
  assert.equal(meta.get('zimage', 'one').state, 'done');
  // Start now puts a job first and starts it
  await t.add(job('three', { startNow: true }));
  assert.equal(t.status().slug, 'three');
  t.stop();
  assert.equal(t.view().jobs.find((j) => j.slug === 'three').state, 'stopped');
  assert.equal(t.view().active, false, 'Stop pauses the queue');
  // a waiting job removed: its pictures go too
  touch(path.join(d.input, 'concept-train', 'four', 'a.png'));
  const four = await t.add(job('four'));
  await t.remove(four.id);
  assert.ok(!fs.existsSync(path.join(d.input, 'concept-train', 'four')));
  assert.equal(meta.get('zimage', 'four'), null);
  t.clearFinished();
  assert.deepEqual(t.view().jobs, []);
  t.close();
});

test('the queue waits while ComfyUI is making something', async () => {
  const d = comfyFolders();
  touch(path.join(d.input, 'concept-train', 'one', 'a.png'));
  let running = [['x']], spawned = 0;
  const t = createTrainer({
    cfg: { aiToolkitDir: fakeToolkit(), dataDir: tmp('qw-'), comfyInputDir: d.input, comfyOutputDir: d.output, comfyModelsDir: d.models },
    getComfyUrl: () => 'http://c', fetchImpl: async () => ({ ok: true, json: async () => ({ queue_running: running }) }),
    spawnImpl: () => { spawned++; const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); return c; }, env: {}, tickMs: 1e9,
  });
  await t.add({ family: 'zimage', folder: 'concept-train/one', slug: 'one', steps: 100, startNow: true });
  assert.equal(spawned, 0);
  assert.match(t.status().waitReason, /ComfyUI is still making something/);
  running = [];
  await t.pump();
  assert.equal(spawned, 1);
  t.close();
});

test('/api/train/queue and /api/loras answer; the Run block knows a LoRA is training', async () => {
  const s = await startStack({ folderWorkflows: false, env: { AI_TOOLKIT_DIR: '' } });
  try {
    const q = await (await fetch(s.base + '/api/train/queue')).json();
    assert.deepEqual([q.jobs, q.available], [[], false]);
    const c = await fetch(s.base + '/api/loras/check?slug=Bad Name');
    assert.equal(c.status, 400);
    const r = await fetch(s.base + '/api/train/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ family: 'zimage', folder: 'concept-train/k', slug: 'k' }) });
    assert.equal(r.status, 503, 'no AI Toolkit: nothing is queued');
  } finally { await s.close(); }
  assert.match(read('server/scheduler.js'), /blocked/);
});

// ---- the one Claude button --------------------------------------------------------
test('Claude: Opus 5.6 only; $50 and 12 pictures by default; the Train screen may write preview prompts', () => {
  assert.equal(MODEL, 'claude-opus-5-6');
  assert.deepEqual(Object.keys(MODEL_NAMES), ['opus']);
  assert.deepEqual(DEFAULT_SETTINGS, { enabled: false, limitUsd: 50, maxPictures: 12 });
  const names = (screen) => toolsFor(true, false, 'chat', screen).map((t) => t.name);
  assert.ok(names('lora-train').includes('set_sample_prompts'));
  assert.ok(!names('create').includes('set_sample_prompts'), 'only on the LoRA Train screen');
  assert.ok(!toolsFor(true).some((t) => t.name === 'set_sample_prompts'));
  for (const n of names('lora-train')) assert.doesNotMatch(n, /delete|queue|train$|start|run/, `${n}: never deletes, queues or starts`);
  assert.ok(names('files').includes('load_pictures') && names('files').includes('add_variations'), 'merge looks and variations from the chat');
  // the cost note in Settings
  assert.ok(Math.abs(PICTURE_USD - 0.00548) < 1e-6);
  assert.match(picturesCost(12), /12 pictures add up to about \$0\.07 to each message with Opus 5\.6/);
  assert.match(picturesCost(100), /That is high/);
});

test('Claude chat: told the screen, gets its pictures up to the limit, writes preview prompts (never starts training)', async () => {
  const s = await startStack({ claude: true, folderWorkflows: false });
  const call = async (method, p, body) => { const r = await fetch(s.base + p, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; };
  const requests = async () => (await fetch(s.claudeBase + '/mock/requests')).json();
  const reset = () => fetch(s.claudeBase + '/mock/reset', { method: 'POST' });
  try {
    await call('POST', '/api/claude/key', { key: 'sk-ant-test-0123456789abcdefghijklmnop' });
    const st = await call('POST', '/api/claude', { enabled: true, maxPictures: 3 });
    assert.equal(st.body.maxPictures, 3);
    assert.ok(!('defaultModel' in st.body), 'no model choice');
    const pic = (n) => ({ media: 'image/jpeg', data: 'AAAA', image: { filename: `p${n}.png`, subfolder: 'concept-app', type: 'output' }, meta: { prompt: `pic ${n}` } });
    await reset();
    const r = await call('POST', '/api/claude/ask', { mode: 'chat', text: 'PICTURES merge these', pictures: [1, 2, 3, 4, 5].map(pic), pictureTotal: 7, screen: { id: 'files', label: 'Files, 7 selected', context: 'The user selected 7 item(s)' }, form: { preset: 'ai:klein-4b-t2i' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.reply, /I can see 3 picture/);
    assert.equal(r.body.model, 'opus');
    const msg = JSON.stringify((await requests())[0].body.messages.at(-1));
    assert.match(msg, /\[Screen: Files, 7 selected\]/);
    assert.match(msg, /7 pictures are picked but only the first 3/);
    // the LoRA Train screen: preview prompts into the job's fields
    await reset();
    const t = await call('POST', '/api/claude/ask', { mode: 'chat', text: 'SAMPLES test her outfit', screen: { id: 'lora-train', label: 'LoRA Train', context: '{"trigger":"kpr"}' }, form: {} });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    assert.deepEqual(t.body.actions, [{ type: 'samplePrompts', prompts: ['kpr, portrait', 'kpr, full body, rain'] }]);
    // the same words on another screen: no such tool
    await reset();
    const o = await call('POST', '/api/claude/ask', { mode: 'chat', text: 'SAMPLES', screen: { id: 'create', label: 'Create' }, form: {} });
    assert.ok(!o.body.actions.some((a) => a.type === 'samplePrompts'));
    // a made-up screen is ignored
    await reset();
    await call('POST', '/api/claude/ask', { mode: 'chat', text: 'PICTURES', screen: { id: 'bank', label: 'Bank' }, form: {} });
    assert.doesNotMatch(JSON.stringify((await requests())[0].body.messages), /Screen: Bank/);
    // pictures per message: 1-200
    assert.equal((await call('POST', '/api/claude', { maxPictures: 201 })).status, 400);
  } finally { await s.close(); }
});

// ---- the app: one Claude button, LoRA Manager wiring --------------------------------
test('the app: no Claude in the prompt box or the Files selection bar; one chat; LoRA button and training banner', () => {
  const main = read('app/js/main.js');
  assert.doesNotMatch(main, /AskSheet|openAsk\(/, 'the separate Ask sheet is gone');
  assert.doesNotMatch(main, /claudeLogo\(18\), label: 'Write prompt/, 'Write prompt is Qwen only');
  assert.match(main, /onAskClaude: \(it\) => openChat\(\{ screen: viewerScreen\(it\) \}\)/, 'the viewer opens the same chat with the picture');
  assert.match(main, /historyView\.selection\(\)/, 'the chat reads the Files selection');
  assert.match(main, /loraManager\.setSamplePrompts/);
  assert.doesNotMatch(read('app/js/ui/history-view.js'), /sel-claude|askClaude/);
  assert.doesNotMatch(read('app/js/ui/claude.js'), /MODEL_NAMES = \{[^}]*haiku/);
  const html = read('app/index.html');
  assert.match(read('app/js/lib/sections.js'), /\['loras', 'LoRAs', 'i-lora-stack'\]/);
  assert.match(html, /id="lora-host"/);
  assert.match(html, /id="train-banner"/);
  assert.ok(!fs.existsSync(path.join(ROOT, 'app/js/ui/lora-train.js')), 'the old trainer screen is folded into the manager');
  assert.match(read('app/sw.js'), /'\/js\/ui\/lora-manager\.js'/);
});
