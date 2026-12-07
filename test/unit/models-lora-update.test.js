// PBR LoRA in Remove Lighting, LTX-2.5 Video Control (Union Control IC-LoRA), and models.json "rekey".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validatePreset, clampPresetValues, applyPresetParams, menuParts } from '../../app/js/lib/presets.js';
import { rekeySafetensors, loadModels } from '../../scripts/check-models.mjs';
import { presetFile } from './helpers.js';

const load = (id) => validatePreset(id, JSON.parse(fs.readFileSync(presetFile(id), 'utf8')));
const run = (p, params = {}) => applyPresetParams(p.manifest, p.workflow, clampPresetValues(p.manifest, { params }).params);

test('Remove Lighting: the PBR LoRA sits after the Lightning switch, on by default, with its albedo instruction', () => {
  const p = load('wf-remove-lighting');
  assert.ok(p.ok, p.error);
  assert.equal(p.manifest.params.pbr.default, true);
  assert.match(p.manifest.promptDefault, /albedo map/);
  let g = run(p);
  assert.equal(g['21'].inputs.lora_name, 'qwen-image-edit-2511-pbr-v2.safetensors');
  assert.deepEqual(g['21'].inputs.model, ['20', 0]);
  assert.deepEqual(g['3'].inputs.model, ['22', 0]);
  assert.equal(g['22'].inputs.switch, true);
  g = run(p, { pbr: false });
  assert.equal(g['22'].inputs.switch, false);
  assert.equal(p.manifest.params.lightning.default, '4', 'Lightning 4 / 8-step like the Qwen Edit preset');
});

test('LTX-2.5 Video Control: Pose / Depth / Edges each keep only their preprocessor; the guide gets the IC-LoRA parameters', () => {
  const p = load('ltx25-control');
  assert.ok(p.ok, p.error);
  assert.deepEqual(menuParts('Video', p.manifest.menuPath, p.manifest.label), { subgroup: 'Video to Video', short: 'LTX-2.5 Control' });
  assert.equal(p.manifest.size.multiple, 128, 'the half-size latent must divide by the reference downscale factor 2');
  const pre = (g) => Object.values(g).map((n) => n.class_type).filter((c) => /Preprocessor/.test(c));
  assert.deepEqual(pre(run(p)), ['DWPreprocessor']);
  assert.deepEqual(pre(run(p, { control: 'depth' })), ['DepthAnythingV2Preprocessor']);
  const g = run(p, { control: 'canny', frames: 97 });
  assert.deepEqual(pre(g), ['CannyEdgePreprocessor']);
  assert.deepEqual(g['64'].inputs.iclora_parameters, ['51', 0]);
  assert.deepEqual(g['64'].inputs.image, ['70', 0]);
  assert.equal(g['62'].inputs.length, 97, 'the motion video is cut to the clip length');
  assert.equal(g['50'].inputs.lora_name, 'ltx-2.3-22b-ic-lora-union-control-ref0.5.safetensors');
});

test('models.json lists the new LoRAs; rekey renames tensors and keeps the data', () => {
  const m = loadModels();
  for (const f of ['qwen-image-edit-2511-pbr-v2.safetensors', 'ltx-2.3-22b-ic-lora-union-control-ref0.5.safetensors']) assert.ok(m.some((x) => x.file === f), f);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rekey-'));
  const head = Buffer.from(JSON.stringify({ __metadata__: { format: 'pt' }, 'blocks.0.to_q.lora_A.default.weight': { dtype: 'F32', shape: [1], data_offsets: [0, 4] } }));
  const len = Buffer.alloc(8); len.writeBigUInt64LE(BigInt(head.length));
  const data = Buffer.from([1, 2, 3, 4]);
  fs.writeFileSync(path.join(dir, 'a'), Buffer.concat([len, head, data]));
  rekeySafetensors(path.join(dir, 'a'), path.join(dir, 'b'), { prefix: 'diffusion_model.', remove: '.default' });
  const b = fs.readFileSync(path.join(dir, 'b'));
  const n = Number(b.readBigUInt64LE(0));
  assert.equal(n % 8, 0);
  const h = JSON.parse(b.subarray(8, 8 + n).toString());
  assert.deepEqual(Object.keys(h), ['__metadata__', 'diffusion_model.blocks.0.to_q.lora_A.weight']);
  assert.deepEqual([...b.subarray(8 + n)], [1, 2, 3, 4]);
  fs.rmSync(dir, { recursive: true, force: true });
});
