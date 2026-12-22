// Batch 26: presets for 16 GB cards (RTX 5080): Wan 2.2 14B (text + image), FLUX.1 Kontext,
// FLUX.2 Dev, SeedVR2 7B video, HunyuanVideo 1.5 (text + image, 720p / 1080p upscale).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, presetFile } from './helpers.js';
import { applyPresetParams, validatePreset, dropEmptyOptional, modelRefs } from '../../app/js/lib/presets.js';
import { detectControls } from '../../app/js/lib/workflow-detect.js';
import { validateGraph } from '../../app/js/lib/graph-validate.js';

const IDS = ['wan22-14b-t2v', 'wan22-14b-i2v', 'flux1-kontext', 'flux2-dev-t2i', 'seedvr2-7b-video', 'hunyuanvideo15-t2v', 'hunyuanvideo15-i2v'];
const read = (id) => JSON.parse(fs.readFileSync(presetFile(id), 'utf8'));
const objectInfo = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/object-info.json'), 'utf8'));
const models = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/models.json'), 'utf8')).models;
const defaults = (pr, over = {}) => ({ ...Object.fromEntries(Object.entries(pr.params).map(([k, p]) => [k, p.default])), ...over });

test('batch 26: every new preset validates, saves under concept-app/ and only uses nodes ComfyUI has', () => {
  for (const id of IDS) {
    const j = read(id);
    const v = validatePreset(id, j);
    assert.ok(v.ok, `${id}: ${v.error}`);
    for (const n of Object.values(j.workflow)) {
      assert.ok(objectInfo[n.class_type], `${id}: ${n.class_type}`);
      if (/^Save/.test(n.class_type)) assert.match(n.inputs.filename_prefix, /^concept-app\//, id);
    }
    // only missing model files may be reported (the fixture lists the 0.46 model folders)
    const errs = validateGraph(dropEmptyOptional(j.preset, structuredClone(j.workflow)), objectInfo).filter((e) => !/needs download|not installed|model/i.test(e));
    assert.deepEqual(errs, [], id);
    assert.ok(j.preset.vram.measuredMB && j.preset.vram.measuredTime, `${id}: measured on the 5080`);
  }
});

test('batch 26: config/models.json lists every model file the new presets load', () => {
  for (const id of IDS.filter((x) => fs.existsSync(path.join(ROOT, 'workflows/ai', x + '.json')))) { // batch 33: Kontext / FLUX.2 Dev retired
    for (const r of modelRefs(read(id).workflow)) {
      const m = models.find((x) => x.file === r.file);
      assert.ok(m, `${id}: ${r.file} missing from models.json`);
      assert.ok(m.presets.includes(id), `${id}: models.json entry for ${r.file} names the preset`);
    }
  }
});

test('Wan 2.2 14B: one Lightning switch picks both LoRAs; steps split in half between the two samplers', () => {
  for (const id of ['wan22-14b-t2v', 'wan22-14b-i2v']) {
    const j = read(id); const g = j.workflow; const P = j.preset.params;
    const sw = Object.values(g).filter((n) => n.class_type === 'ComfySwitchNode');
    assert.equal(sw.length, 2);
    for (const s of sw) assert.deepEqual(s.inputs.switch, [P.lightning.node, 0], 'both switches follow the one Lightning value');
    const ks = Object.values(g).filter((n) => n.class_type === 'KSamplerAdvanced');
    assert.deepEqual(ks.map((k) => k.inputs.add_noise), ['enable', 'disable']);
    assert.deepEqual(ks[0].inputs.end_at_step, ks[1].inputs.start_at_step, 'the low-noise model starts where the high-noise one stops');
    assert.match(g[ks[0].inputs.end_at_step[0]].inputs.expression, /a \/\/ 2/);
    const on = applyPresetParams(j.preset, g, defaults(j.preset));
    assert.equal(on[P.lightning.node].inputs.value, true); assert.equal(on[P.steps.node].inputs.value, 4); assert.equal(on[P.cfg.node].inputs.value, 1, 'guidance 1 with Lightning');
    const off = applyPresetParams(j.preset, g, defaults(j.preset, { lightning: false, steps: 20 }));
    assert.equal(off[P.cfg.node].inputs.value, 3.5);
    assert.ok(Object.values(g).every((n) => n.class_type !== 'UNETLoader' || /14B_fp8_scaled/.test(n.inputs.unet_name)));
    assert.ok(Object.values(g).some((n) => n.class_type === 'UNETLoader' && n.inputs.unet_name.includes(`_${id.slice(-3)}_`)), 'text and image versions load their own models');
  }
  const i2v = read('wan22-14b-i2v').workflow;
  const c = detectControls(i2v);
  assert.equal(c.images.length, 1, 'one start frame');
  assert.equal(c.width[0].node, c.height[0].node, 'size goes into WanImageToVideo (#width #height)');
  assert.equal(i2v[c.width[0].node].class_type, 'WanImageToVideo');
});

test('FLUX.2 Dev: Turbo switch (8 steps) or the full model (24); Kontext edits the picture it is given', () => {
  const f = read('flux2-dev-t2i'); const P = f.preset.params;
  assert.equal(f.preset.params.steps.modes.values.true.default, 8);
  assert.equal(f.preset.params.steps.modes.values.false.default, 24);
  const sw = Object.values(f.workflow).find((n) => n.class_type === 'ComfySwitchNode');
  assert.deepEqual(sw.inputs.switch, [P.turbo.node, 0]);
  const c = detectControls(f.workflow);
  assert.deepEqual(c.width.map((t) => f.workflow[t.node].class_type).sort(), ['EmptyFlux2LatentImage', 'Flux2Scheduler'], 'size reaches the latent and the scheduler');
  const k = read('flux1-kontext');
  const kc = detectControls(k.workflow);
  assert.equal(kc.images.length, 1); assert.equal(kc.width.length, 0, 'the result follows the picture');
  assert.ok(Object.values(k.workflow).some((n) => n.class_type === 'ReferenceLatent'));
  assert.equal(k.preset.menuPath, 'Image/Image Edit/FLUX.1 Kontext');
});

test('SeedVR2 7B video: the 3B graph with the 7B int8 model (fp8 gave black video with --fast)', () => {
  const a = read('seedvr2-3b-video'), b = read('seedvr2-7b-video');
  assert.equal(b.workflow['66:52'].inputs.unet_name, 'seedvr2_7b_int8_convrot.safetensors');
  assert.deepEqual(Object.keys(b.preset.params), Object.keys(a.preset.params));
  const strip = (w) => JSON.stringify(Object.fromEntries(Object.entries(w).map(([k, n]) => [k, { ...n, inputs: { ...n.inputs, unet_name: 0, filename_prefix: 0 } }])));
  const unsplit = (w) => ({ ...w, '66:105': { ...w['66:105'], inputs: { ...w['66:105'].inputs, value: false } }, '66:99': a.workflow['66:99'] }); // Dec 2026: the 7B splits into chunks by default (4x 720p: 8.5 min vs 34)
  assert.equal(b.workflow['66:105'].inputs.value, true);
  const overlap = Object.entries(b.workflow).filter(([k, n]) => JSON.stringify(n.inputs.temporal_overlap) !== JSON.stringify(a.workflow[k]?.inputs.temporal_overlap)).map(([k]) => k);
  assert.deepEqual(overlap, ['66:99'], 'the chunks overlap (check-presets); nothing else differs');
  assert.equal(strip(unsplit(b.workflow)), strip(a.workflow), 'same graph otherwise');
});

test('HunyuanVideo 1.5: Upscale Off / 720p / 1080p sets the two switches; 1080p goes through 720p', () => {
  for (const id of ['hunyuanvideo15-t2v', 'hunyuanvideo15-i2v']) {
    const j = read(id); const g = j.workflow; const up = j.preset.params.upscale;
    assert.deepEqual(up.options, ['off', '720p', '1080p']);
    const [b720, b1080] = [up.set['720p'][0].node, up.set['1080p'][1].node];
    for (const [v, want] of [['off', [false, false]], ['720p', [true, false]], ['1080p', [true, true]]]) {
      const w = applyPresetParams(j.preset, g, defaults(j.preset, { upscale: v }));
      assert.deepEqual([w[b720].inputs.value, w[b1080].inputs.value], want, `${id} ${v}`);
    }
    const sr = Object.entries(g).filter(([, n]) => n.class_type === 'HunyuanVideo15LatentUpscaleWithModel');
    assert.equal(sr.length, 2);
    const s1080 = sr.find(([, n]) => g[n.inputs.model[0]].inputs.model_name.includes('1080p'))[1];
    assert.equal(g[s1080.inputs.samples[0]].class_type, 'SamplerCustomAdvanced');
    assert.match(g[s1080.inputs.samples[0]]._meta.title, /^720p:/, '1080p upscales the 720p result');
    const c = detectControls(g);
    assert.equal(g[c.width[0].node].class_type, 'PrimitiveInt', 'size = the tagged Width / Height numbers (the upscalers follow them)');
    assert.equal(c.width.length, 1);
    if (id.endsWith('i2v')) assert.equal(c.images.length, 1);
  }
});
