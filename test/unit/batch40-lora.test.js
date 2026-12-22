// Batch 40: LoRA training fixes (items 170-180, 195-201) and FLUX 3 Klein training (item 17).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { toolkitJob, createTrainer } from '../../server/trainer.js';
import { LoraMeta, createLoraLibrary, deleteTargets } from '../../server/lora-library.js';
import {
  lorasFor, groupLoras, otherCount, cleanSettings, slugify, cleanTrigger, defaultTrigger, fmtStrength, loraFamily, TRAINABLE, FAMILIES, jobMinutes, trainingChecklist,
} from '../../app/js/lib/loras.js';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const touch = (f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); };

test('195: LoRAs trained in the app are listed whatever their name says; other helpers stay hidden', () => {
  const list = ['concept/zimage/turbo-fox.safetensors', 'concept/zimage/lightning-mcqueen.safetensors', 'concept/zimage/magic-ic-lora.safetensors', 'concept/zimage/alcmene.safetensors', 'z-image-turbo-lightning.safetensors', 'wan_lightx2v.safetensors'];
  assert.deepEqual(lorasFor(list, 'zimage').map((l) => l.name).sort(), ['alcmene', 'lightning-mcqueen', 'magic-ic-lora', 'turbo-fox']);
  assert.deepEqual(groupLoras(list).map((e) => e.slug).sort(), ['alcmene', 'lightning-mcqueen', 'magic-ic-lora', 'turbo-fox']);
  assert.equal(otherCount(list, 'zimage'), 0);
});

test('196: an empty number means the default, not the minimum', () => {
  const d = cleanSettings({}, {}), e = cleanSettings({ steps: '', rank: '', learningRate: '', captionDropout: '', saveEvery: '  ', sampleEvery: null }, {});
  assert.deepEqual(e, d);
  assert.equal(cleanSettings({ steps: '0' }).steps, 100, 'a real 0 is still clamped');
});

test('198: trigger words and names that used to collide', () => {
  assert.notEqual(slugify('日本語'), slugify('!!!'));
  assert.match(slugify('日本語'), /^lora-[a-z0-9]+$/);
  assert.equal(slugify(''), 'lora');
  const a = slugify('A very long name that goes on and on and on and on A'), b = slugify('A very long name that goes on and on and on and on B');
  assert.notEqual(a, b); assert.ok(a.length <= 40 && /^[a-z0-9][a-z0-9-]*$/.test(a));
  assert.equal(slugify('Keeper (my character)'), 'keeper-my-character');
  assert.equal(cleanTrigger(' my trig!! '), 'mytrig'); assert.match(defaultTrigger('keeper-my-character'), /^keeper\dx$/, 'batch 41: a rare made-up token (name + a digit + x)');
});

test('201: strength shows what is applied', () => {
  assert.equal(fmtStrength(0.85), '0.85'); assert.equal(fmtStrength(0.8), '0.8'); assert.equal(fmtStrength(1), '1.0'); assert.equal(fmtStrength(1.05), '1.05');
});

test('17: FLUX 3 Klein trains with AI Toolkit arch flux3, and its LoRAs are the Klein family', () => {
  assert.ok(TRAINABLE.flux3.toolkit); assert.equal(FAMILIES.flux3, 'FLUX 3 Klein');
  const p = toolkitJob({ family: 'flux3', datasetDir: 'd', trainingDir: 't', slug: 'k', steps: 1500 }).config.process[0];
  assert.equal(p.model.arch, 'flux3'); assert.equal(p.model.name_or_path, 'black-forest-labs/flux-3-image-klein-base');
  assert.equal(p.model.qtype, 'qfloat8'); assert.equal(p.model.low_vram, true);
  assert.equal(p.sample.guidance_scale, 4); assert.equal(p.sample.sample_steps, 25);
  assert.equal(loraFamily('concept/flux3/k.safetensors'), 'flux3'); assert.equal(loraFamily('flux-klein-style.safetensors'), 'flux3');
  assert.ok(jobMinutes('flux3', cleanSettings({ steps: 1500 }, { family: 'flux3' })) > 60);
  assert.ok(trainingChecklist({ family: 'flux3', pictures: 15 }).sections.some((s) => /Klein/.test(s.list.join(' '))));
  const wf = JSON.parse(fs.readFileSync(new URL('../../workflows/ai/flux3-klein-t2i.json', import.meta.url), 'utf8'));
  assert.equal(wf.preset.lora.family, 'flux3');
});

function fakeToolkit() {
  const dir = tmp('aitk40-');
  const py = process.platform === 'win32' ? path.join(dir, 'venv', 'Scripts', 'python.exe') : path.join(dir, 'venv', 'bin', 'python');
  fs.mkdirSync(path.dirname(py), { recursive: true }); fs.writeFileSync(py, ''); fs.writeFileSync(path.join(dir, 'run.py'), '');
  return dir;
}
function setup() {
  const root = tmp('t40-'), d = { input: path.join(root, 'input'), output: path.join(root, 'output'), models: path.join(root, 'models') }, data = tmp('d40-');
  const children = [];
  const spawnImpl = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 7; c.kill = () => {}; children.push(c); return c; };
  let comfyUp = true;
  const gate = { wait: null };
  const fetchImpl = async (u) => { if (!comfyUp) throw new Error('fetch failed'); if (String(u).endsWith('/free') && gate.wait) await gate.wait; return { ok: true, json: async () => ({ queue_running: [] }) }; };
  const cfg = { aiToolkitDir: fakeToolkit(), dataDir: data, comfyInputDir: d.input, comfyOutputDir: d.output, comfyModelsDir: d.models };
  const meta = new LoraMeta(data);
  const t = createTrainer({ cfg, getComfyUrl: () => 'http://c', ollama: null, meta, fetchImpl, spawnImpl, env: {}, tickMs: 1e9 });
  return { d, data, cfg, meta, t, children, gate, comfy: (v) => { comfyUp = v; } };
}
const job = (slug, extra = {}) => ({ family: 'zimage', folder: `concept-train/${slug}`, slug, name: slug, kind: 'character', trigger: slug, pictures: 15, settings: { steps: 1000, saveEvery: 0, sampleEvery: 0 }, ...extra });

test('177 + 200: a double add queues once; a null body is a 400-class error, not a crash', async () => {
  const s = setup(); touch(path.join(s.d.input, 'concept-train', 'one', 'a.png'));
  const r = await Promise.allSettled([s.t.add(job('one')), s.t.add(job('one'))]);
  assert.deepEqual(r.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(s.t.view().jobs.length, 1);
  await assert.rejects(s.t.add(null), (e) => e.status >= 400 && e.status < 500 && !/destructure/.test(e.message));
  s.t.close();
});

test('173: pictures removed after upload are deleted before training', async () => {
  const s = setup(); const dir = path.join(s.d.input, 'concept-train', 'cat');
  for (const n of ['img01.png', 'img01.txt', 'img02.png', 'img02.txt', 'img03.png']) touch(path.join(dir, n));
  await s.t.add(job('cat', { images: ['img01.png', 'img02.png'] }));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['img01.png', 'img01.txt', 'img02.png', 'img02.txt']);
  s.t.close();
});

test('197: Stop during loading does not spawn, and a late progress line does not undo Stopped', async () => {
  const s = setup(); touch(path.join(s.d.input, 'concept-train', 'one', 'a.png'));
  await s.t.add(job('one'));
  let open; s.gate.wait = new Promise((r) => { open = r; });
  const p = s.t.startNow(); // the job is 'starting' while /free is awaited
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(s.t.view().jobs[0].state, 'starting');
  s.t.stop(); open(); await p;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(s.children.length, 0, 'stopped before the spawn: nothing runs');
  assert.equal(s.t.view().jobs[0].state, 'stopped');
  s.t.close();
  // a progress line after Stop
  const s2 = setup(); touch(path.join(s2.d.input, 'concept-train', 'two', 'a.png'));
  await s2.t.add(job('two', { startNow: true }));
  assert.equal(s2.children.length, 1);
  s2.children[0].stdout.emit('data', 'two: 1%|#| 5/1000 [00:01<..]');
  s2.t.stop();
  s2.children[0].stdout.emit('data', 'two: 1%|#| 6/1000 [00:02<..]');
  s2.children[0].emit('exit', 1);
  assert.equal(s2.t.view().jobs[0].state, 'stopped');
  s2.t.close();
});

test('199: a start time still works when ComfyUI is closed (folders remembered)', async () => {
  const s = setup(); touch(path.join(s.d.input, 'concept-train', 'one', 'a.png'));
  const cfg2 = { ...s.cfg }; delete cfg2.comfyInputDir; delete cfg2.comfyOutputDir; delete cfg2.comfyModelsDir;
  let up = true;
  const fetchImpl = async (u) => { if (!up) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); return String(u).endsWith('/system_stats') ? { ok: true, json: async () => ({ system: { argv: ['--base-directory', path.join(s.d.input, '..')] } }) } : { ok: true, json: async () => ({ queue_running: [] }) }; };
  const kids = []; const spawnImpl = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 7; kids.push(c); return c; };
  const t = createTrainer({ cfg: cfg2, getComfyUrl: () => 'http://c', ollama: null, meta: s.meta, fetchImpl, spawnImpl, env: {}, tickMs: 1e9 });
  await t.add(job('one'));            // remembers the folders
  up = false;
  await t.startNow();
  assert.equal(kids.length, 1, 'trained although ComfyUI is off');
  t.close(); s.t.close();
});

test('200 + 201: import input checks, no empty folder left, delete keeps a hand-added LoRA\'s siblings', async () => {
  const s = setup(); const head = Buffer.alloc(64); head.writeBigUInt64LE(20n, 0); head[8] = 0x7b;
  const lib = createLoraLibrary({ cfg: s.cfg, getComfyUrl: () => 'http://c', meta: s.meta, trainer: s.t, fetchImpl: async () => ({ ok: true, json: async () => [] }) });
  for (const family of ['constructor', 'toString', '__proto__']) await assert.rejects(lib.importFile(Readable.from([head]), { family, name: 'x' }), /Pick the model/);
  await assert.rejects(lib.importFile(Readable.from([head]), { family: 'zimage', name: '  ' }), /name/);
  await assert.rejects(lib.importFile(Readable.from([Buffer.from('nope nope nope')]), { family: 'wan22', name: 'junk' }), /not a \.safetensors/);
  assert.ok(!fs.existsSync(path.join(s.d.output, 'loras', 'concept', 'wan22')), 'no empty folder left behind');
  const e = { mine: true, slug: 'kpr', files: [], checkpoints: [] };
  assert.equal(deleteTargets(e, { inputDir: 'i', dataDir: 'd', trained: false }).dirs.length, 0);
  assert.equal(deleteTargets(e, { inputDir: 'i', dataDir: 'd' }).dirs.length, 2);
  s.t.close();
});

test('201 (5): a failed job\'s record does not make the name "already a LoRA"', async () => {
  const s = setup();
  s.meta.put({ family: 'zimage', slug: 'ghost', state: 'error' });
  const lib = createLoraLibrary({ cfg: s.cfg, getComfyUrl: () => 'http://c', meta: s.meta, trainer: s.t, fetchImpl: async () => ({ ok: true, json: async () => [] }) });
  assert.equal((await lib.check('ghost')).exists, false);
  s.meta.put({ family: 'zimage', slug: 'real', state: 'done' });
  assert.equal((await lib.check('real')).exists, true);
  s.t.close();
});

test('client source: no full redraw on number edits, queue keeps logs open, one-run guards, hints', () => {
  const m = fs.readFileSync(new URL('../../app/js/ui/lora-manager.js', import.meta.url), 'utf8');
  assert.match(m, /snapshot\(\)/); assert.match(m, /syncAdv\(\)/); assert.match(m, /logOpen/); assert.match(m, /if \(d\.busy\) return/); assert.match(m, /d\.queueing/);
  assert.match(m, /long-press the first picture/); assert.match(m, /lt-undo/); assert.match(m, /already added/); assert.match(m, /could not be opened/);
});

test('families keep Qwen and Qwen Edit next to FLUX 3 Klein', () => {
  assert.equal(FAMILIES.qwen, 'Qwen-Image'); assert.equal(FAMILIES['qwen-edit'], 'Qwen Image Edit'); assert.equal(FAMILIES.flux3, 'FLUX 3 Klein');
  assert.equal(TRAINABLE.flux3.secPerStep, 3.0); // measured 2026-12-17 on the 5080 (batch 41; was 4.1)
});
