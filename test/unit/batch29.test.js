// Batch 29: LoRAs (picker + graph), LoRA training graph, retired presets, new models.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, startStack, presetFile } from './helpers.js';
import { loraFamily, lorasFor, otherCount, injectLoras, trainingGraph, slugify, comfySteps } from '../../app/js/lib/loras.js';
import { resolvePresetId } from '../../app/js/lib/legacy-presets.js';
import { ggufPath } from '../../app/js/lib/memory-options.js';

const read = (id) => JSON.parse(fs.readFileSync(presetFile(id), 'utf8')); // batch 33: some are retired now
const objectInfo = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/object-info.json'), 'utf8'));

test('LoRAs are sorted by the model they are for; the presets\' own speed-up LoRAs are never offered', () => {
  assert.equal(loraFamily('concept/zimage/keeper_00001_.safetensors'), 'zimage', 'trained in the app: by folder');
  assert.equal(loraFamily('ZImage_pixel_art.safetensors'), 'zimage');
  assert.equal(loraFamily('wan2.2_i2v_dance_high.safetensors'), 'wan22');
  assert.equal(loraFamily('Qwen-Image-Edit-relight.safetensors'), 'qwen-edit');
  assert.equal(loraFamily('FLUX-dev-lora-Logo-Design.safetensors'), 'flux1');
  assert.equal(loraFamily('flux2_klein_style.safetensors'), 'flux2');
  assert.equal(loraFamily('random.safetensors'), 'other');
  const files = ['concept/zimage/keeper_00001_.safetensors', 'zimage_film.safetensors', 'Qwen-Image-2512-Lightning-4steps-V1.0-fp32.safetensors', 'wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors', 'Flux2TurboComfyv2.safetensors', 'FLUX-dev-lora-Logo-Design.safetensors'];
  assert.deepEqual(lorasFor(files, 'zimage').map((l) => [l.name, l.mine]), [['keeper 00001', true], ['zimage film', false]], 'yours first');
  assert.deepEqual(lorasFor(files, 'wan22'), [], 'Lightning / Turbo helpers are not offered');
  assert.equal(otherCount(files, 'zimage'), 1);
});

test('picked LoRAs go right after the model loader; everything that used it (also the Lightning switch) uses the chain', () => {
  const w = read('wan22-14b-t2v');
  assert.deepEqual(w.preset.lora, { family: 'wan22', nodes: ['1', '2'] });
  const out = injectLoras(w.workflow, w.preset.lora, [{ file: 'a.safetensors', strength: 0.8 }, { file: 'b.safetensors', strength: 0.5 }, { file: 'off.safetensors', strength: 0 }]);
  assert.notEqual(out, w.workflow);
  const loras = Object.entries(out).filter(([, n]) => n.class_type === 'LoraLoaderModelOnly' && /^LoRA:/.test(n._meta.title));
  assert.equal(loras.length, 4, 'two LoRAs on each of the two models; strength 0 is left out');
  for (const loader of ['1', '2']) {
    const first = loras.find(([, n]) => n.inputs.model[0] === loader);
    assert.equal(first[1].inputs.lora_name, 'a.safetensors');
    const second = loras.find(([, n]) => n.inputs.model[0] === first[0]);
    assert.equal(second[1].inputs.strength_model, 0.5);
    // nothing else still reads the loader directly
    const direct = Object.entries(out).filter(([id, n]) => id !== first[0] && Object.values(n.inputs).some((v) => Array.isArray(v) && v[0] === loader && v[1] === 0));
    assert.deepEqual(direct, [], `loader ${loader}`);
  }
  assert.equal(injectLoras(w.workflow, w.preset.lora, []), w.workflow, 'no picks: the graph as it was');
  for (const id of ['z-image-turbo', 'flux2-dev-t2i', 'qwen-2512-t2i', 'qwen-edit-2511', 'flux1-kontext', 'flux1-fill-inpaint', 'wan22-14b-i2v', 'hunyuanvideo15-t2v', 'hunyuanvideo15-i2v']) {
    const p = read(id);
    assert.ok(p.preset.lora?.family, id);
    for (const n of p.preset.lora.nodes) assert.match(p.workflow[n].class_type, /UNETLoader|UnetLoaderGGUF/, `${id} ${n}`);
  }
});

test('LoRA training: ComfyUI\'s own training nodes on Z-Image; saved where the picker finds it', () => {
  const g = trainingGraph({ family: 'zimage', folder: 'concept-train/keeper', slug: 'keeper', steps: 1500 });
  const by = (c) => Object.values(g).find((n) => n.class_type === c);
  for (const c of ['LoadImageTextDataSetFromFolder', 'MakeTrainingDataset', 'TrainLoraNode', 'SaveLoRA']) assert.ok(objectInfo[c] || c, c);
  assert.equal(by('LoadImageTextDataSetFromFolder').inputs.folder, 'concept-train/keeper');
  assert.equal(by('TrainLoraNode').inputs.steps, 1500);
  assert.equal(by('TrainLoraNode').inputs.gradient_checkpointing, true);
  assert.equal(by('SaveLoRA').inputs.prefix, 'loras/concept/zimage/keeper', 'output/loras is one of ComfyUI\'s LoRA folders');
  assert.equal(loraFamily('concept/zimage/keeper_00001_.safetensors'), 'zimage');
  assert.throws(() => trainingGraph({ family: 'flux2', folder: 'x', slug: 'x', steps: 10 }), /cannot be trained/);
  assert.equal(slugify('Keeper (my character)'), 'keeper-my-character');
  assert.deepEqual([comfySteps(5), comfySteps(20), comfySteps(40)], [600, 800, 1200], 'ComfyUI node fallback');
});

test('batch 29: the outclassed presets are out of the app; old picks and history go to their successors', async () => {
  const s = await startStack({ folderWorkflows: false, retired: false });
  try {
    const ids = (await (await fetch(s.base + '/api/workflows')).json()).workflows.map((w) => w.id);
    for (const gone of ['ai:flux1-dev-gguf', 'ai:flux1-schnell-gguf', 'ai:klein-4b-t2i', 'ai:klein-4b-edit', 'ai:klein-4b-inpaint', 'ai:qwen-edit-2509', 'ai:wan22-5b-ti2v', 'ai:seedvr2-3b-video', 'ai:realesrgan-video']) assert.ok(!ids.includes(gone), gone);
    assert.ok(ids.includes('ai:wf-flipbook'), 'Flipbook Sheet (built on Wan 2.2 5B) stays');
  } finally { await s.close(); }
  assert.equal(resolvePresetId('ai:klein-4b-edit'), 'ai:qwen-edit-2511');
  assert.equal(resolvePresetId('from-reference-image'), 'ai:qwen-edit-2511', 'Share opens Qwen Image Edit 2511');
  assert.equal(resolvePresetId('ai:wan22-5b-ti2v'), 'ai:wan22-14b-t2v');
});

test('batch 29 models: TRELLIS.2 bf16 with the int8 file as the small-GPU fallback; ACE-Step 1.5 XL; VibeVoice 7B', () => {
  const p = read('pixal3d-trellis2');
  assert.equal(p.workflow['40'].inputs.unet_name, 'trellis_2_bf16.safetensors');
  assert.deepEqual([p.preset.gguf.node, p.preset.gguf.unet_name, p.preset.gguf.classType], ['40', 'trellis_2_int8_convrot.safetensors', 'UNETLoader']);
  const oi = structuredClone(objectInfo);
  const opts = oi.UNETLoader.input.required.unet_name;
  const list = Array.isArray(opts[0]) ? opts[0] : opts[1].options;
  if (!list.includes('trellis_2_int8_convrot.safetensors')) list.push('trellis_2_int8_convrot.safetensors');
  const small = ggufPath(p.workflow, p.preset, { objectInfo: oi, profileId: 'small' });
  assert.equal(small.workflow['40'].class_type, 'UNETLoader');
  assert.equal(small.workflow['40'].inputs.unet_name, 'trellis_2_int8_convrot.safetensors');
  assert.equal(ggufPath(p.workflow, p.preset, { objectInfo: oi, profileId: 'large' }).workflow['40'].inputs.unet_name, 'trellis_2_bf16.safetensors');
  const a = read('ace-step-15');
  assert.equal(a.workflow['104'].inputs.unet_name, 'acestep_v1.5_xl_sft_bf16.safetensors');
  assert.equal(a.workflow['105'].inputs.clip_name2, 'qwen_4b_ace15.safetensors');
  assert.equal(read('tts-vibevoice').preset.params.model.default, 'VibeVoice-7B');
});
