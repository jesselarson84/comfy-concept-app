// Batch 30: LoRA training with AI Toolkit (server/trainer.js), Wan 2.2 LoRA pairs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { ROOT, startStack } from './helpers.js';
import { toolkitJob, parseProgress, loraTargets, comfyDirs, createTrainer } from '../../server/trainer.js';
import { lorasFor, injectLoras, loraName, trainSteps, trainMinutes, durationText, TRAINABLE } from '../../app/js/lib/loras.js';

const read = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows/ai', id + '.json'), 'utf8'));

test('AI Toolkit jobs: Z-Image 8-bit with the training adapter at 1024; Wan 2.2 14B 4-bit at 512, both models', () => {
  const z = toolkitJob({ family: 'zimage', datasetDir: 'C:/in/concept-train/keeper', trainingDir: 'C:/data/training', slug: 'keeper', steps: 1500 }).config.process[0];
  assert.equal(z.model.arch, 'zimage');
  assert.match(z.model.assistant_lora_path, /zimage_turbo_training_adapter/);
  assert.equal(z.model.quantize_te, false, 'an 8-bit text encoder crashes AI Toolkit (measured)');
  assert.deepEqual(z.datasets[0].resolution, [1024]);
  assert.equal(z.train.steps, 1500);
  assert.equal(z.network.linear, 16);
  const w = toolkitJob({ family: 'wan22', datasetDir: 'x', trainingDir: 'y', slug: 'keeper', steps: 2000 }).config.process[0];
  assert.equal(w.model.arch, 'wan22_14b');
  assert.match(w.model.qtype, /^uint4\|/, '8-bit Wan 14B was 60 s a step, 4-bit 4 s');
  assert.deepEqual(w.model.model_kwargs, { train_high_noise: true, train_low_noise: true });
  assert.equal(w.train.switch_boundary_every, 10, 'its two models take turns every 10 steps: a third less time than every step (measured)');
  assert.ok(!('switch_boundary_every' in z.train), 'the others have one model');
  assert.equal(w.datasets[0].num_frames, 1);
  assert.deepEqual(w.datasets[0].resolution, [512]);
  assert.throws(() => toolkitJob({ family: 'flux2', datasetDir: 'x', trainingDir: 'y', slug: 'k', steps: 10 }), /cannot be trained/);
});

test('progress, output files and ComfyUI folders', () => {
  assert.deepEqual(parseProgress('keeper:  50%|#####     | 20/40 [00:24<00:13,  1.43it/s]\rkeeper:  52%|#####     | 21/40 [00:25<', 40), { value: 21, max: 40 });
  assert.equal(parseProgress('Caching latents 3/12 [00:01<', 40), null, 'other progress bars are not the training');
  assert.deepEqual(loraTargets('wan22', 'keeper', ['d/keeper_high_noise.safetensors', 'd/keeper_low_noise.safetensors', 'd/optimizer.pt']).map((t) => t.rel),
    ['loras/concept/wan22/keeper_high_noise.safetensors', 'loras/concept/wan22/keeper_low_noise.safetensors']);
  assert.deepEqual(loraTargets('zimage', 'keeper', ['d/keeper.safetensors', 'd/keeper_000000500.safetensors']).map((t) => t.rel), ['loras/concept/zimage/keeper.safetensors']);
  // this OS's own paths (C:\\S\\input on Windows, /S/input elsewhere): comfyDirs uses the platform's path module
  const S = path.join(path.parse(process.cwd()).root, 'S');
  const d = comfyDirs(['main.py', '--input-directory', path.join(S, 'input'), '--output-directory', path.join(S, 'output')]);
  assert.equal(d.input, path.join(S, 'input'));
  assert.equal(d.output, path.join(S, 'output'));
  assert.equal(d.models, path.join(S, 'models'), 'Comfy Desktop: models next to input');
  assert.equal(comfyDirs(['main.py', '--base-directory=/b']).output, path.join('/b', 'output'));
});

test('a trained Wan 2.2 LoRA is one entry; the high-noise model gets _high_noise, the low-noise model _low_noise', () => {
  const files = ['concept/wan22/keeper_high_noise.safetensors', 'concept/wan22/keeper_low_noise.safetensors', 'wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors'];
  assert.deepEqual(lorasFor(files, 'wan22').map((l) => [l.file, l.name]), [['concept/wan22/keeper_high_noise.safetensors', 'keeper']]);
  assert.equal(loraName('concept/wan22/keeper_high_noise.safetensors'), 'keeper');
  for (const id of ['wan22-14b-t2v', 'wan22-14b-i2v']) {
    const w = read(id);
    const out = injectLoras(w.workflow, w.preset.lora, [{ file: 'concept/wan22/keeper_high_noise.safetensors', strength: 1 }]);
    const byLoader = Object.fromEntries(Object.values(out).filter((n) => n.class_type === 'LoraLoaderModelOnly' && /^LoRA:/.test(n._meta.title)).map((n) => [n.inputs.model[0], n.inputs.lora_name]));
    assert.equal(byLoader['1'], 'concept/wan22/keeper_high_noise.safetensors', `${id} high`);
    assert.equal(byLoader['2'], 'concept/wan22/keeper_low_noise.safetensors', `${id} low`);
  }
});

test('steps and time: 100 a picture, 1500-3000; Z-Image about an hour and a quarter for 15 pictures', () => {
  assert.deepEqual([trainSteps(15), trainSteps(22), trainSteps(40)], [1500, 2200, 3000]);
  assert.equal(trainMinutes('zimage', 1500), 70);
  assert.equal(durationText(70), 'about 1 h 10 min');
  assert.equal(durationText(45), 'about 45 min');
  assert.ok(TRAINABLE.wan22.toolkit && !TRAINABLE.wan22.unet, 'Wan only with AI Toolkit');
});

function fakeToolkit() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitk-'));
  const py = process.platform === 'win32' ? path.join(dir, 'venv', 'Scripts', 'python.exe') : path.join(dir, 'venv', 'bin', 'python');
  fs.mkdirSync(path.dirname(py), { recursive: true });
  fs.writeFileSync(py, ''); fs.writeFileSync(path.join(dir, 'run.py'), '');
  return dir;
}

test('the trainer: frees the GPU, runs AI Toolkit on the uploaded set, reports steps, copies the LoRA to output/loras', async () => {
  const comfy = fs.mkdtempSync(path.join(os.tmpdir(), 'comfy-'));
  const input = path.join(comfy, 'input'), output = path.join(comfy, 'output');
  fs.mkdirSync(path.join(input, 'concept-train', 'keeper'), { recursive: true });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'data-'));
  const calls = [];
  const fetchImpl = async (url, o = {}) => {
    calls.push([url.replace(/^http:\/\/[^/]+/, ''), o.method || 'GET']);
    return { ok: true, json: async () => ({ system: { argv: ['main.py', '--input-directory', input, '--output-directory', output] } }) };
  };
  let child, spawned;
  const spawnImpl = (cmd, args, o) => {
    spawned = { cmd, args, o };
    child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.pid = 1;
    return child;
  };
  let unloaded = 0;
  const t = createTrainer({ cfg: { aiToolkitDir: fakeToolkit(), dataDir: data }, getComfyUrl: () => 'http://c', ollama: { unloadAll: async () => { unloaded++; } }, fetchImpl, spawnImpl, env: {} });
  assert.equal(t.status().available, true);
  await assert.rejects(t.start({ family: 'zimage', folder: 'concept-train/../x', slug: 'keeper', steps: 100 }), /Bad folder/);
  await assert.rejects(t.start({ family: 'zimage', folder: 'concept-train/other', slug: 'other', steps: 100 }), /not found/);
  const st = await t.start({ family: 'wan22', folder: 'concept-train/keeper', slug: 'keeper', name: 'Keeper', steps: 100 });
  assert.equal(st.state, 'starting');
  assert.ok(calls.some(([u, m]) => u === '/api/free' && m === 'POST'), 'ComfyUI lets go of the GPU');
  assert.equal(unloaded, 1, 'and Ollama');
  assert.equal(spawned.o.env.MODELS_PATH, path.join(comfy, 'models'), 'AI Toolkit uses ComfyUI\'s model files');
  const job = JSON.parse(fs.readFileSync(spawned.args[1], 'utf8'));
  assert.equal(job.config.process[0].datasets[0].folder_path, path.join(input, 'concept-train', 'keeper'));
  await assert.rejects(t.start({ family: 'zimage', folder: 'concept-train/keeper', slug: 'keeper', steps: 100 }), /still training/);
  child.stderr.emit('data', Buffer.from('keeper:  42%|####  | 42/100 [01:00<01:20,  1.2s/it]'));
  assert.deepEqual([t.status().state, t.status().value, t.status().max], ['training', 42, 100]);
  // AI Toolkit writes the pair and exits
  const out = path.join(data, 'training', 'keeper');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'keeper_high_noise.safetensors'), 'h');
  fs.writeFileSync(path.join(out, 'keeper_low_noise.safetensors'), 'l');
  child.emit('exit', 0);
  assert.equal(t.status().state, 'done');
  assert.deepEqual(t.status().files, ['concept/wan22/keeper_high_noise.safetensors', 'concept/wan22/keeper_low_noise.safetensors']);
  assert.equal(fs.readFileSync(path.join(output, 'loras', 'concept', 'wan22', 'keeper_low_noise.safetensors'), 'utf8'), 'l');
  // an error says what went wrong
  await t.start({ family: 'zimage', folder: 'concept-train/keeper', slug: 'keeper', steps: 100 });
  child.stderr.emit('data', Buffer.from('Traceback...\ntorch.OutOfMemoryError: CUDA out of memory.\n'));
  child.emit('exit', 1);
  assert.match(t.status().error, /OutOfMemoryError/);
});

test('/api/train without AI Toolkit: status says so and starting refuses (the app falls back to ComfyUI\'s node)', async () => {
  const s = await startStack({ folderWorkflows: false, env: { AI_TOOLKIT_DIR: '' } });
  try {
    const st = await (await fetch(s.base + '/api/train/status')).json();
    assert.equal(st.available, false);
    assert.equal(st.state, 'idle');
    const r = await fetch(s.base + '/api/train', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ family: 'zimage', folder: 'concept-train/k', slug: 'k', steps: 10 }) });
    assert.equal(r.status, 503);
    assert.match((await r.json()).error, /AI Toolkit is not set up/);
  } finally { await s.close(); }
});
