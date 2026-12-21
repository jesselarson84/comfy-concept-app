// Batch 35: Qwen Lightning 4 / 8 step, Camera Angles + Render to Photo (Qwen LoRAs),
// Stable Audio 3 Music, and the music edit workflows on the add-on's audio nodes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validatePreset, clampPresetValues, applyPresetParams, formatPrompt } from '../../app/js/lib/presets.js';
import { ROOT, presetFile } from './helpers.js';

const load = (id) => validatePreset(id, JSON.parse(fs.readFileSync(presetFile(id), 'utf8')));
const run = (p, params = {}) => applyPresetParams(p.manifest, p.workflow, clampPresetValues(p.manifest, { params }).params);

test('Qwen Edit 2511: Lightning Off / 4-step / 8-step picks the LoRA file and the switch together; 4-step is the default', () => {
  const p = load('qwen-edit-2511');
  assert.ok(p.ok, p.error);
  assert.deepEqual(p.manifest.params.lightning.options, ['off', '4', '8']);
  assert.equal(p.manifest.params.lightning.default, '4');
  let g = run(p);
  assert.deepEqual([g['20'].inputs.switch, g['2'].inputs.lora_name, g['10'].inputs.steps], [true, 'Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors', 4]);
  g = run(p, { lightning: '8' });
  assert.deepEqual([g['20'].inputs.switch, g['2'].inputs.lora_name, g['10'].inputs.steps, g['10'].inputs.cfg], [true, 'Qwen-Image-Edit-2511-Lightning-8steps-V1.0-bf16.safetensors', 8, 1]);
  g = run(p, { lightning: 'off' });
  assert.deepEqual([g['20'].inputs.switch, g['10'].inputs.steps, g['10'].inputs.cfg], [false, 40, 4]);
});

test('Camera Angles: the three choices build the LoRA prompt "<sks> view height distance"; no prompt box', () => {
  const p = load('wf-camera-angles');
  assert.ok(p.ok, p.error);
  assert.equal(p.manifest.params.azimuth.options.length, 9, '8 views + the Turntable choice');
  const g = run(p, { azimuth: '<sks> back-left quarter view', elevation: 'high-angle shot', distance: 'wide shot' });
  const a = g['31'].inputs, b = g['32'].inputs;
  assert.equal([a.string_a, a.string_b].join(a.delimiter) + b.delimiter + b.string_b, '<sks> back-left quarter view high-angle shot wide shot');
  assert.deepEqual(g['7'].inputs.prompt, ['49', 0]);
  assert.equal(Object.values(g).filter((n) => /#prompt/.test(n._meta?.title || '')).length, 1, 'only the optional keep note (batch 54), empty by default'); assert.equal(g['48'].inputs.value, '');
  assert.equal(g['30'].inputs.lora_name, 'qwen-image-edit-2511-multiple-angles-lora.safetensors');
  assert.deepEqual(g['3'].inputs.model, ['30', 0], 'the LoRA sits after the Lightning switch');
});

test('Render to Photo: the Anything2Real template wraps the prompt, and an empty prompt still works', () => {
  const p = load('wf-render-to-photo');
  assert.ok(p.ok, p.error);
  assert.equal(formatPrompt(p.manifest, ''), 'change the picture 1 to realistic photograph, keep the same people, objects, layout and colours');
  assert.equal(formatPrompt(p.manifest, 'a soldier by a jeep'), 'change the picture 1 to realistic photograph, a soldier by a jeep');
  assert.equal(formatPrompt(p.manifest, 'change the picture 1 to realistic photograph, x'), 'change the picture 1 to realistic photograph, x');
  assert.equal(run(p)['30'].inputs.strength_model, 0.9);
});

test('Stable Audio 3 Music: Small up to 2 min, Medium up to about 6 min, under Audio › Music', () => {
  for (const [id, ckpt, max] of [['sa3-small-music', 'stable_audio_3_small_music.safetensors', 120], ['sa3-medium-music', 'stable_audio_3_medium.safetensors', 380]]) {
    const p = load(id);
    assert.ok(p.ok, p.error);
    assert.equal(p.manifest.subgroup, 'Music');
    assert.equal(p.workflow['1'].inputs.ckpt_name, ckpt);
    assert.equal(p.manifest.params.seconds.max, max);
    assert.equal(run(p, { seconds: 999 })['5'].inputs.seconds, max);
  }
});

test('music edits: one preset per job, each on its own node; lengths kept by the seam and pop fixes', () => {
  const cls = (id) => Object.values(load(id).workflow).map((n) => n.class_type);
  assert.ok(cls('wf-fix-pops').includes('ConceptAudioDeclick'));
  assert.ok(cls('wf-key-tempo').includes('ConceptAudioPitchTempo'));
  assert.ok(cls('wf-split-stems').includes('ConceptStemSplit'));
  assert.ok(cls('wf-music-variation').includes('VAEEncodeAudio'));
  const s = load('wf-smooth-seams');
  const g = run(s, { times: '0:42.5, 1:31', width: 2 });
  assert.equal(g['20'].class_type, 'ConceptAudioSeamMask');
  assert.deepEqual(g['22'].inputs.latent_image, ['20', 0], 'the sampler redraws only the masked windows');
  assert.deepEqual(g['24'].inputs.windows, ['20', 1]);
  assert.deepEqual(g['24'].inputs.original, ['1', 0], 'windows go back into the original track');
  assert.equal(g['20'].inputs.times, '0:42.5, 1:31');
  // stems: five files, the instrumental is drums + bass + other
  const st = load('wf-split-stems').workflow;
  assert.equal(Object.values(st).filter((n) => n.class_type === 'SaveAudio').length, 5);
  // the add-on registers all five nodes
  const py = fs.readFileSync(path.join(ROOT, 'comfyui/ComfyUI-AIWorkflowMenu/audio_tools.py'), 'utf8');
  for (const n of ['ConceptAudioDeclick', 'ConceptAudioSeamMask', 'ConceptAudioPasteSeams', 'ConceptAudioPitchTempo', 'ConceptStemSplit']) assert.match(py, new RegExp(`"${n}": ${n}`));
  assert.match(fs.readFileSync(path.join(ROOT, 'comfyui/ComfyUI-AIWorkflowMenu/__init__.py'), 'utf8'), /from \.audio_tools import/);
});

test('LoRA training checklist: per kind and model, with warnings for too few or near-copy pictures', async () => {
  const { trainingChecklist, nearDuplicates, hashDistance, loraFamily, lorasFor } = await import('../../app/js/lib/loras.js');
  const c = trainingChecklist({ kind: 'character', family: 'zimage', pictures: 20 });
  assert.deepEqual(c.sections.map((s) => s.head), ['Pictures', 'Captions', 'Base model', 'Time and the PC']);
  assert.match(c.sections[1].list.join(' '), /Leave out what never changes/);
  assert.match(c.sections[3].list.join(' '), /cannot make pictures or video while it trains/);
  assert.deepEqual(c.warnings, []);
  const s = trainingChecklist({ kind: 'style', family: 'wan22', pictures: 16 });
  assert.match(s.sections[0].list[0], /^20-30 pictures in the style/);
  assert.match(s.sections[1].list.join(' '), /not the style itself/);
  assert.match(s.sections[2].list[0], /^Wan 2\.2/);
  assert.match(s.warnings[0], /16 pictures will work, but 20-30/);
  assert.match(trainingChecklist({ pictures: 5 }).warnings[0], /Only 5 pictures: 15 is the least/);
  assert.equal(hashDistance('ffff0000ffff0000', 'ffff0000ffff0001'), 1);
  assert.deepEqual(nearDuplicates(['ffff0000ffff0000', '0000ffff0000ffff', 'ffff0000ffff0003', null]), [2]);
  assert.match(trainingChecklist({ pictures: 20, hashes: ['ffff0000ffff0000', 'ffff0000ffff0000'] }).warnings[0], /picture 2/);
  // batch 35: LTX-2.5 takes LoRAs (Lightricks camera LoRAs); a Z-Image LoRA named for the picker
  assert.equal(loraFamily('ltx-2-19b-lora-camera-control-dolly-in.safetensors'), 'ltx');
  assert.deepEqual(lorasFor(['zimage_lenovo_ultrareal.safetensors'], 'zimage').map((l) => l.name), ['zimage lenovo ultrareal']);
  for (const id of ['ltx25-t2v', 'ltx25-i2v', 'ltx25-flf2v', 'ltx25-extend']) assert.deepEqual(load(id).manifest.lora, { family: 'ltx', nodes: ['1'] }, id);
});