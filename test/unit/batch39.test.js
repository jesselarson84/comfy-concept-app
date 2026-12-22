// Batch 39: fixes picked by ear and by measurement (Work board COMFY-128 to 132).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.js';
import { validatePreset } from '../../app/js/lib/presets.js';

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const preset = (id) => JSON.parse(read(`workflows/ai/${id}.json`));

test('ACE-Step 1.5 XL: CFG 3 and 60 steps (clear vocals)', () => {
  const d = preset('ace-step-15');
  assert.equal(d.workflow['3'].class_type, 'KSampler');
  assert.equal(d.workflow['3'].inputs.cfg, 3);
  assert.equal(d.workflow['3'].inputs.steps, 60);
  assert.equal(d.preset.params.steps.default, 60);
});

test('Split into Stems: vocals and instrumental from MelBand RoFormer, the rest from Demucs', () => {
  const w = preset('wf-split-stems').workflow;
  assert.equal(w['2'].class_type, 'VocalRemovalNode');
  assert.equal(w['2'].inputs.model, 'MELBAND/MelBandRoformer_fp16.safetensors');
  assert.deepEqual(w['3'].inputs.vocals, ['2', 0]);
  assert.deepEqual(w['3'].inputs.instrumental, ['2', 1]);
  assert.match(read('comfyui/ComfyUI-AIWorkflowMenu/audio_tools.py'), /def run\(self, audio, vocals=None, instrumental=None\)/);
});

test('LTX-2.5: every preset brightens its sound with the treble shelf (+8 dB from 10 kHz)', () => {
  for (const id of ['ltx25-t2v', 'ltx25-i2v', 'ltx25-flf2v', 'ltx25-control', 'ltx25-extend']) {
    const w = preset(id).workflow;
    const t = Object.entries(w).find(([, n]) => n.class_type === 'ConceptAudioTreble');
    assert.ok(t, id);
    assert.deepEqual(t[1].inputs, { audio: ['41', 0], gain_db: 8, freq: 10000, slope: 0.7 }, id);
    const users = Object.values(w).filter((n) => Object.values(n.inputs).some((v) => Array.isArray(v) && v[0] === '41'));
    assert.deepEqual(users.map((n) => n.class_type), ['ConceptAudioTreble'], `${id}: the decoded sound only goes through the shelf`);
  }
});

test('VoxCPM2: the voice tip asks for one full sentence (who, texture, pace, mood)', () => {
  const info = preset('tts-voxcpm2').preset.params.voice.info;
  assert.match(info, /full sentence/);
  assert.match(info, /who .*texture.*pace.*mood/);
});

test('Photo to Texture: optional corners straighten the photo first, deskew after the edit', () => {
  const d = preset('wf-photo-texture');
  const c = d.preset.corners;
  assert.equal(d.workflow[c.node].class_type, 'ConceptPerspective');
  assert.equal(d.workflow[c.node].inputs.corners, '', 'no corners: the photo passes through');
  assert.deepEqual(d.workflow[c.node].inputs.image, [c.image, 0]);
  assert.deepEqual(d.workflow['14'].inputs.image, [c.node, 0], 'the square crop takes the straightened photo');
  const desk = Object.entries(d.workflow).find(([, n]) => n.class_type === 'ConceptDeskew');
  assert.deepEqual(desk[1].inputs.image, ['11', 0], 'deskew reads the edit');
  assert.ok(Object.values(d.workflow).some((n) => Object.values(n.inputs).some((v) => Array.isArray(v) && v[0] === desk[0])), 'its result is used');
  const r = validatePreset('wf-photo-texture', d);
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.manifest.corners, { node: c.node, input: 'corners', image: '6' });
  assert.ok(!validatePreset('x', { ...d, preset: { ...d.preset, corners: { node: c.node, input: 'nope', image: '6' } } }).ok);
});

test('corner editor: the slot writes its value into the graph and history', () => {
  const src = read('app/js/ui/corner-editor.js');
  assert.match(src, /export function parseCorners/);
  assert.match(read('app/index.html'), /<div id="corner-slot" class="refs" hidden><\/div>/);
  assert.match(read('app/js/main.js'), /cornerSlot\.apply\(workflow\)/);
  assert.match(read('app/js/main.js'), /corners: ai\?\.corners \? cornerSlot\.value \|\| '' : undefined/);
  assert.match(read('app/sw.js'), /'\/js\/ui\/corner-editor\.js'/);
});
