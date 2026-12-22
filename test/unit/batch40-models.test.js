// Batch 40, COMFY-169: ACE Music V1 Flash, Direct3D-V3 refine, BiRefNet v2 cut-out, Unlimited SVG.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.js';
import { validatePreset, applyPresetParams } from '../../app/js/lib/presets.js';
import { validateGraph } from '../../app/js/lib/graph-validate.js';
import { ABOUT, presetAbout } from '../../app/js/lib/preset-about.js';

const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const load = (id) => validatePreset(id, read(`workflows/ai/${id}.json`));
const objectInfo = read('test/fixtures/object-info.json');
const models = read('config/models.json').models;
const BIREF = 'birefnet_v2_dis5k_bf16.safetensors';

/** Graph errors that are not just "model file not installed" on the test fixture. */
const graphErrors = (g) => validateGraph(g, objectInfo).filter((e) => !/needs download/.test(e));

test('ACE Music V1 Flash: the template graph (ABC score + codes + ab3 sampler), one seed, mp3 out', () => {
  const p = load('ace-music-flash');
  assert.ok(p.ok, p.error);
  const g = p.workflow;
  const by = (c) => Object.entries(g).filter(([, n]) => n.class_type === c);
  const [ckId, ck] = by('CheckpointLoaderSimple')[0];
  assert.equal(ck.inputs.ckpt_name, 'ace_music_v1_flash_int8_convrot.safetensors');
  const [abcId, abc] = by('AceMusicFlashGenerateABC')[0];
  const [encId, enc] = by('TextEncodeAceMusicFlash')[0];
  assert.deepEqual(enc.inputs['plan_mode.plan'], [abcId, 1]);
  assert.deepEqual(enc.inputs.abc, [abcId, 0]);
  assert.equal(enc.inputs.plan_mode, 'use supplied plan');
  assert.deepEqual(by('EmptyAceMusicFlashLatentAudio')[0][1].inputs.seconds, [encId, 1], 'the real length comes from the encoder');
  const ks = by('KSampler')[0][1];
  assert.equal(ks.inputs.sampler_name, 'ab3'); assert.equal(ks.inputs.steps, 15); assert.equal(ks.inputs.cfg, 1);
  const [seedId] = by('SeedNode')[0];
  for (const n of [abc, enc, ks]) assert.deepEqual(n.inputs.seed, [seedId, 0], 'one seed drives score, codes and sampler');
  assert.deepEqual(ks.inputs.model, [ckId, 0]);
  assert.equal(p.manifest.output, 'audio');
  assert.equal(p.manifest.group, 'Audio'); assert.equal(p.manifest.subgroup, 'Music');
  assert.deepEqual(graphErrors(g), []);
  // the prompt box is the caption, the Length setting is the duration ceiling
  assert.ok(/#prompt/.test(by('PrimitiveStringMultiline').map(([, n]) => n._meta.title).join(' ')));
  const out = applyPresetParams(p.manifest, structuredClone(g), { seconds: 120, steps: 20 });
  assert.equal(Object.values(out).find((n) => n.class_type === 'PrimitiveFloat').inputs.value, 120);
  assert.equal(Object.values(out).find((n) => n.class_type === 'KSampler').inputs.steps, 20);
});

test('ACE Music V1 Flash: the About card carries the attribution rule; models.json carries the license', () => {
  const a = ABOUT['ace-music-flash'];
  assert.ok(a, 'has an About entry');
  assert.match(a.notice, /"ACE Music" linked to acemusic\.ai/);
  assert.match(a.notice, /US\$500K/);
  const card = presetAbout({ id: 'ai:ace-music-flash', label: 'ACE Music V1 Flash', description: 'x', controls: {}, ai: {} });
  const lic = card.sections.find((s) => s.head === 'License');
  assert.ok(lic && /acemusic\.ai/.test(lic.text));
  const m = models.find((x) => x.file === 'ace_music_v1_flash_int8_convrot.safetensors');
  assert.equal(m.folder, 'checkpoints');
  assert.equal(m.size, 6916029163);
  assert.match(m.sha256, /^[0-9a-f]{64}$/);
  assert.match(m.license, /ACE Music/);
});

test('BiRefNet v2: every 3D preset cuts the object out with birefnet_v2_dis5k_bf16 (LoadBackgroundRemovalModel > RemoveBackground)', () => {
  for (const id of ['hunyuan3d-21', 'pixal3d-trellis2', 'wf-photo-to-3d', 'hunyuan3d-refine']) {
    const g = load(id).workflow;
    const loaders = Object.values(g).filter((n) => n.class_type === 'LoadBackgroundRemovalModel');
    assert.ok(loaders.length, id);
    for (const l of loaders) assert.equal(l.inputs.bg_removal_name, BIREF, id);
    const rb = Object.values(g).filter((n) => n.class_type === 'RemoveBackground');
    assert.ok(rb.length, id);
  }
  const m = models.find((x) => x.file === BIREF);
  assert.equal(m.folder, 'background_removal');
  assert.deepEqual([...m.presets].sort(), ['hunyuan3d-21', 'hunyuan3d-refine', 'pixal3d-trellis2', 'wf-photo-to-3d', 'wf-texture-model']); // batch 44: Texture a Model cuts the reference out the same way
  assert.ok(!models.some((x) => x.file === 'birefnet.safetensors'), 'the first BiRefNet is no longer used by any preset');
});

test('Image to SVG: Unlimited SVG loader > image to SVG > core Save SVG, in the Image Edit section', () => {
  const p = load('unlimited-svg');
  assert.ok(p.ok, p.error);
  const g = p.workflow;
  const by = (c) => Object.entries(g).filter(([, n]) => n.class_type === c);
  const [ldId, ld] = by('UnlimitedSVGLoader')[0];
  assert.equal(ld.inputs.model_name, 'unlimited_svg.safetensors');
  const [svId, sv] = by('UnlimitedSVGImageToSVG')[0];
  assert.deepEqual(sv.inputs.clip, [ldId, 0]);
  assert.equal(by('SaveSVGNode')[0][1].inputs.svg[0], svId);
  assert.match(by('SaveSVGNode')[0][1].inputs.filename_prefix, /^concept-app\//);
  assert.equal(p.manifest.subgroup, 'Image Edit');
  assert.deepEqual(p.manifest.files, [{ folder: 'text_encoders', file: 'unlimited_svg.safetensors' }]);
  assert.deepEqual(graphErrors(g), []);
  const m = models.find((x) => x.file === 'unlimited_svg.safetensors');
  assert.equal(m.folder, 'text_encoders'); assert.equal(m.size, 6681443528);
  assert.match(m.sha256, /^[0-9a-f]{64}$/);
});

test('Hunyuan3D 2.1 + Direct3D Refine: coarse mesh + front picture + BiRefNet mask > one refine stage > decode > save', () => {
  const p = load('hunyuan3d-refine');
  assert.ok(p.ok, p.error);
  const g = p.workflow;
  const by = (c) => Object.entries(g).filter(([, n]) => n.class_type === c);
  const [condId, cond] = by('Direct3DV3Conditioning')[0];
  const vox = by('VoxelToMesh')[0];
  assert.deepEqual(cond.inputs.mesh, [vox[0], 0], 'the coarse mesh is the Hunyuan3D surface-net mesh');
  const lo = g[cond.inputs.front_image[0]]; assert.equal(lo.class_type, 'LoadImage');
  const rb = g[cond.inputs.front_mask[0]]; assert.equal(rb.class_type, 'RemoveBackground');
  assert.equal(g[rb.inputs.bg_removal_model[0]].inputs.bg_removal_name, BIREF);
  assert.equal(g[cond.inputs.clip_vision[0]].inputs.clip_name, 'dino_v3_vit_h_bf16.safetensors');
  const ks = by('KSampler').find(([, n]) => n.inputs.positive[0] === condId)[1];
  assert.deepEqual(ks.inputs.latent_image, [condId, 2], 'the sampler starts from the mesh\'s own SDF');
  assert.ok(ks.inputs.denoise < 1, 'refines, does not redraw');
  const dec = by('Direct3DV3Decode')[0];
  assert.deepEqual(dec[1].inputs.samples, [by('KSampler').find(([, n]) => n === ks)[0], 0]);
  const save = by('SaveGLB');
  assert.equal(save.length, 1);
  assert.equal(g[save[0][1].inputs.mesh[0]].class_type, 'DecimateMesh');
  assert.deepEqual(g[save[0][1].inputs.mesh[0]].inputs.mesh, [dec[0], 0]);
  assert.equal(p.manifest.output, '3d'); assert.equal(p.manifest.group, '3D');
  assert.equal(p.manifest.files.length, 6); // Batch 42: includes the 2.1 checkpoint and BiRefNet (they were missing from the manifest)
  assert.deepEqual(graphErrors(g), []);
  // the Refine detail setting picks the grid and the model of the same size together
  for (const r of ['512', '1024', '1536']) {
    const out = applyPresetParams(p.manifest, structuredClone(g), { stage: r });
    assert.equal(out[condId].inputs.resolution, r);
    assert.equal(g[cond.inputs.clip_vision[0]] && Object.values(out).find((n) => n.class_type === 'UNETLoader').inputs.unet_name, `direct3d_v3_1.1_${r}_bf16.safetensors`);
  }
  for (const r of [512, 1024, 1536]) {
    const m = models.find((x) => x.file === `direct3d_v3_1.1_${r}_bf16.safetensors`);
    assert.equal(m.folder, 'diffusion_models'); assert.equal(m.size, 3041896250); assert.match(m.sha256, /^[0-9a-f]{64}$/);
  }
  assert.equal(models.find((x) => x.file === 'dino_v3_vit_h_bf16.safetensors').folder, 'clip_vision');
});

test('TTS Audio Suite v6.0.0: the presets that use it still match its node inputs (checked against the installed code)', () => {
  const g = load('wf-change-my-voice').workflow;
  const eng = Object.values(g).find((n) => n.class_type === 'Qwen3TTSEngineNode').inputs;
  // v6 kept the display name of the VoiceDesign checkpoint and every engine input the preset sets
  assert.equal(eng.model_variant, 'Voice Design - 1.7B VoiceDesign');
  for (const k of ['device', 'voice_preset', 'language', 'instruct', 'top_k', 'top_p', 'temperature', 'repetition_penalty', 'max_new_tokens', 'runtime_mode']) assert.ok(k in eng, k);
  const des = Object.values(g).find((n) => n.class_type === 'UnifiedVoiceDesignerNode').inputs;
  assert.deepEqual(Object.keys(des).sort(), ['TTS_engine', 'reference_text', 'seed', 'voice_instruction']);
  const vr = Object.values(load('wf-split-stems').workflow).find((n) => n.class_type === 'VocalRemovalNode').inputs;
  assert.equal(vr.model, 'MELBAND/MelBandRoformer_fp16.safetensors');
  assert.deepEqual(Object.keys(vr).sort(), ['aggressiveness', 'audio', 'format', 'model', 'use_cache']);
});

test('Refine shape with Direct3D: optional (off by default) in Pixal3D / TRELLIS.2 and Photo to 3D Model', () => {
  for (const id of ['pixal3d-trellis2', 'wf-photo-to-3d']) {
    const p = load(id);
    assert.ok(p.ok, `${id}: ${p.error}`);
    const g = p.workflow, m = p.manifest;
    assert.equal(m.pruneSwitches, true, id);
    const sw = g[m.params.d3dRefine.node];
    assert.equal(sw.class_type, 'ComfySwitchNode');
    assert.equal(sw.inputs.switch, false, 'off by default');
    assert.equal(m.params.d3dRefine.default, false);
    assert.equal(g[sw.inputs.on_true[0]].class_type, 'Direct3DV3Decode');
    const cond = Object.values(g).find((n) => n.class_type === 'Direct3DV3Conditioning');
    assert.equal(g[cond.inputs.front_mask[0]].class_type, id === 'pixal3d-trellis2' ? 'ComfySwitchNode' : 'RemoveBackground');
    assert.deepEqual(sw.inputs.on_false, cond.inputs.mesh, 'off = the very mesh the refine would have started from');
    assert.deepEqual(graphErrors(g), []);
    // off: no Direct3D node is sent; on: the conditioning, sampler and decode are
    const off = applyPresetParams(m, structuredClone(g), { d3dRefine: false, cleanup: false });
    assert.ok(!Object.values(off).some((n) => /Direct3D/.test(n.class_type)), `${id}: off sends nothing of Direct3D`);
    const on = applyPresetParams(m, structuredClone(g), { d3dRefine: true, d3dStage: '1024', cleanup: false });
    assert.ok(Object.values(on).some((n) => n.class_type === 'Direct3DV3Decode'));
    assert.equal(Object.values(on).find((n) => n.class_type === 'UNETLoader' && /direct3d/.test(n.inputs.unet_name)).inputs.unet_name, 'direct3d_v3_1.1_1024_bf16.safetensors');
  }
  const pix = load('pixal3d-trellis2').workflow;
  for (const [k, i] of [['186', 'mesh'], ['224', 'high_poly'], ['233', 'high_poly']]) assert.deepEqual(pix[k].inputs[i], ['d6', 0], 'the baked maps use the refined mesh when on');
  for (const r of [512, 1024, 1536]) assert.ok(models.find((x) => x.file === `direct3d_v3_1.1_${r}_bf16.safetensors`).presets.includes('hunyuan3d-refine'));
});
