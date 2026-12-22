// Check of the presets: settings that reached only a part of the graph, controls that did nothing,
// limits that let a run fail, names and licenses in models.json and the ⓘ cards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, presetFile } from './helpers.js';
import { validatePreset, clampPresetValues, applyPresetParams, paramRange, paramActive, checkInstalled } from '../../app/js/lib/presets.js';
import { presetControls } from '../../server/presets.js';
import { withUpscale } from '../../app/js/lib/resolution.js';
import { ABOUT, presetCaution } from '../../app/js/lib/preset-about.js';
import { GLOSSARY } from '../../app/js/lib/setting-info.js';

const ids = fs.readdirSync(path.join(ROOT, 'workflows/ai')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
const load = (id) => { const v = validatePreset(id, JSON.parse(fs.readFileSync(presetFile(id), 'utf8'))); assert.ok(v.ok, `${id}: ${v.error}`); return v; };
const run = (p, params = {}) => applyPresetParams(p.manifest, p.workflow, clampPresetValues(p.manifest, { params }).params);
const nodes = (g, type) => Object.entries(g).filter(([, n]) => n.class_type === type);
const models = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/models.json'), 'utf8')).models;

test('LTX-2.5: Guidance reaches both passes (sound and picture) of every preset', () => {
  for (const id of ids.filter((x) => x.startsWith('ltx25-'))) {
    const p = load(id);
    if (!p.manifest.params.cfg) continue;
    const guiders = nodes(run(p, { cfg: 2.5 }), 'LTXVDualCFGGuider');
    assert.ok(guiders.length, id);
    for (const [k, n] of guiders) assert.deepEqual([n.inputs.video_cfg, n.inputs.audio_cfg], [2.5, 2.5], `${id} ${k}`);
  }
});

test('LTX-2.5 Extend: the new sound starts with the new picture; picture and sound use the same frame rate', () => {
  const g = run(load('ltx25-extend'));
  const save = nodes(g, 'CreateVideo')[0][1];
  const join = g[save.inputs.audio[0]];
  assert.equal(join.class_type, 'ConceptAudioJoin');
  const clip = nodes(g, 'GetVideoComponents')[0][0];
  assert.deepEqual([join.inputs.frames, join.inputs.clip_audio, join.inputs.fps], [[clip, 0], [clip, 1], [clip, 2]]);
  assert.equal(nodes(g, 'AudioConcat').length, 0, '"after" with no clip sound gave the new sound back at 0:00');
  const rate = nodes(g, 'LTXVEmptyLatentAudio')[0][1].inputs.frame_rate;
  assert.equal(rate[1], 0, 'the exact rate (29.97), not the rounded one (30)');
  for (const [, n] of nodes(g, 'LTXVConditioning')) assert.deepEqual(n.inputs.frame_rate, rate);
});

test('LTX-2.5 Video Control: the motion video is read by time, only as long as the clip', () => {
  const g = run(load('ltx25-control'), { frames: 97 });
  assert.equal(nodes(g, 'GetVideoComponents').length, 0, 'the whole clip is not decoded');
  const [id, m] = nodes(g, 'ConceptMotionFrames')[0];
  assert.equal(m.inputs.frames, 97);
  assert.equal(m.inputs.fps, nodes(g, 'CreateVideo')[0][1].inputs.fps);
  assert.ok(Object.values(g).some((n) => n.inputs.image?.[0] === id));
});

test('VFX Flipbook: the clip always has at least as many frames as the sheet', () => {
  const p = load('wf-flipbook');
  for (const [grid, least] of [[16, 33], [36, 37], [64, 65]]) {
    const v = clampPresetValues(p.manifest, { params: { grid, frames: 33 } }).params;
    assert.equal(v.frames, least, `${grid} cells`);
    const r = paramRange(p.manifest.params.frames, { grid });
    assert.deepEqual([r.min, r.max, r.default], [least, 121, 81]);
  }
});

test('Negative prompt: hidden where guidance is fixed at 1, kept where a setting can turn it on', () => {
  const neg = (id) => { const p = load(id); return presetControls(p.workflow, p.manifest).negative.length > 0; };
  for (const id of ['flux3-klein-t2i', 'hunyuanvideo15-t2v', 'hunyuanvideo15-i2v', 'sa3-small-music', 'sa3-medium-music', 'sa3-small-sfx', 'wf-music-variation']) assert.equal(neg(id), false, id);
  for (const id of ['ltx25-t2v', 'wan22-14b-t2v', 'qwen-2512-t2i', 'wf-photo-texture', 'wf-camera-angles', 'wf-render-to-photo', 'wf-remove-lighting']) assert.equal(neg(id), true, id);
  for (const id of ids) if (!neg(id)) assert.equal(load(id).manifest.info?.negative, undefined, `${id}: no help text for a box that is not there`);
  assert.match(GLOSSARY.negative, /no effect in the fast \(Lightning\) mode/);
});

test('A preset with a fixed size has no Aspect; one with a size block keeps it', () => {
  const c = (id) => { const p = load(id); return presetControls(p.workflow, p.manifest); };
  assert.deepEqual([c('wf-texture-model').width.length, c('wf-texture-model').height.length], [0, 0]);
  for (const id of ids) { const p = load(id); if (p.manifest.size) assert.ok(c(id).width.length, id); }
});

test('Edge detail stays at or under the upper Canny threshold', () => {
  const p = load('wf-concept-looks');
  const g = run(p, { guide: 'edges', detail: 0.6 }); // an older saved value
  const [, canny] = nodes(g, 'Canny')[0];
  assert.ok(canny.inputs.low_threshold <= canny.inputs.high_threshold, JSON.stringify(canny.inputs));
});

test('Lightning Off: the full steps and real guidance; the fast mode is unchanged', () => {
  for (const id of ['wf-photo-texture', 'wf-camera-angles', 'wf-render-to-photo', 'wf-photo-to-3d']) {
    const p = load(id);
    const sampler = (v) => { const s = nodes(run(p, v), 'KSampler').map(([, n]) => n.inputs).find((i) => i.negative && i.latent_image); return [s.steps, s.cfg]; };
    assert.deepEqual(sampler({}), [4, 1], `${id}: default`);
    assert.deepEqual(sampler({ lightning: '8' }), [8, 1], `${id}: 8-step`);
    const [steps, cfg] = sampler({ lightning: 'off' });
    assert.ok(steps >= 20 && cfg > 1, `${id}: off ran ${steps} steps at guidance ${cfg}`);
    if (id !== 'wf-photo-to-3d') assert.equal(paramActive(p.manifest.params.cfg, { lightning: '4' }, p.manifest.params), false);
  }
});

test('Texture a Model: "Also save maps" leaves the file names alone', () => {
  const p = load('wf-texture-model');
  const names = (v) => nodes(run(p, v), 'SaveImage').map(([, n]) => n.inputs.filename_prefix);
  const all = p.manifest.params.maps.options.map((maps) => names({ maps }));
  for (const list of all) for (const f of list) assert.match(f, /^concept-app\//);
  assert.ok(Math.max(...all.map((x) => x.length)) >= 5 && Math.min(...all.map((x) => x.length)) < 5, 'on saves them, off does not');
});

test('PBR maps: no blur that mirrors at the edges; the shader blur wraps round', () => {
  for (const id of ['wf-pbr-maps', 'wf-pbr-chord']) {
    const g = load(id).workflow;
    assert.equal(nodes(g, 'ImageBlur').length, 0, id);
    assert.ok(nodes(g, 'GLSLShader').some(([, n]) => /% size/.test(n.inputs.fragment_shader)), id);
  }
  // a tile stays a tile: resized with its other side as neighbour, and CHORD's dark rim falls on a border that is cut off
  assert.equal(nodes(load('wf-pbr-maps').workflow, 'ConceptTileResize').length, 1);
  const g = load('wf-pbr-chord').workflow, [pad] = nodes(g, 'ConceptWrapPad'), crops = nodes(g, 'ConceptWrapCrop');
  assert.equal(nodes(g, 'ChordMaterialEstimation')[0][1].inputs.image[0], pad[0]);
  assert.equal(crops.length, 5);
  for (const [, c] of crops) assert.equal(c.inputs.blend, true, 'CHORD guesses each side by itself');
  for (const [, c] of crops) assert.deepEqual([c.inputs.direction, c.inputs.pixels, c.inputs.original], [pad[1].inputs.direction, pad[1].inputs.pixels, pad[1].inputs.image]);
});

test('Photo to Texture: a square tile, upscaled with its other side round it; Tiling Off is plain', () => {
  const p = load('wf-photo-texture');
  assert.equal(nodes(p.workflow, 'ConceptPatternTile')[0][1].inputs.square, true);
  assert.equal(nodes(load('wf-make-seamless').workflow, 'ConceptPatternTile')[0][1].inputs.square, undefined, 'Make Seamless keeps its shape');
  for (const [tiling, want] of [['both', 'both'], ['x', 'x'], ['y', 'y'], ['off', 'off']]) {
    const g = run(p, { tiling });
    const [crop] = nodes(g, 'ConceptWrapCrop'), [pad] = nodes(g, 'ConceptWrapPad'), up = nodes(g, 'ImageUpscaleWithModel')[0];
    assert.deepEqual([pad[1].inputs.direction, crop[1].inputs.direction], [want, want]);
    assert.deepEqual([up[1].inputs.image[0], crop[1].inputs.image[0]], [pad[0], up[0]]);
    assert.deepEqual([crop[1].inputs.original, crop[1].inputs.pixels], [pad[1].inputs.image, pad[1].inputs.pixels]);
  }
});

test('4K size: a tiling picture is enlarged with its other side round it, any other as before', () => {
  const wf = { 1: { class_type: 'LoadImage', inputs: { image: 'a.png' } }, 2: { class_type: 'SaveImage', inputs: { images: ['1', 0] } } };
  const chain = (g) => { const out = []; for (let l = g[2].inputs.images; l; l = g[l[0]].inputs.image) { if (!Array.isArray(l)) break; out.push(g[l[0]].class_type); } return out; };
  assert.deepEqual(chain(withUpscale(wf, 'm', 2)), ['ImageScaleBy', 'ImageUpscaleWithModel', 'LoadImage']);
  const g = withUpscale(wf, 'm', 2, 'x');
  assert.deepEqual(chain(g), ['ImageScaleBy', 'ConceptWrapCrop', 'ImageUpscaleWithModel', 'ConceptWrapPad', 'LoadImage']);
  const crop = nodes(g, 'ConceptWrapCrop')[0][1].inputs;
  assert.deepEqual([crop.original, crop.direction], [['1', 0], 'x']);
});

test('Image to SVG gets the picture\'s transparency; Outpaint steps reach both passes', () => {
  assert.deepEqual(nodes(load('unlimited-svg').workflow, 'UnlimitedSVGImageToSVG')[0][1].inputs.mask, ['1', 1]);
  const steps = nodes(run(load('flux1-fill-outpaint'), { steps: 30 }), 'KSampler').map(([, n]) => n.inputs.steps);
  assert.deepEqual(steps, [30, 30]);
});

test('The audio and video graphs open in ComfyUI on the app\'s own defaults', () => {
  for (const id of ids) {
    const p = load(id);
    if (!['Video', 'Audio'].includes(p.manifest.group)) continue;
    for (const [k, d] of Object.entries(p.manifest.params)) {
      if (id === 'ace-step-15' && /auto/i.test(String(d.default))) continue; // the app works the key out itself
      if (!paramActive(d, {}, p.manifest.params)) continue; // greyed out: does nothing until another setting is on
      const now = p.workflow[d.node].inputs[d.input];
      if (now === undefined || Array.isArray(now)) continue;
      assert.equal(String(now), String(d.default), `${id}: ${k}`);
    }
  }
});

test('An older add-on: the reason says what to do', () => {
  const p = load('ltx25-control');
  const objectInfo = Object.fromEntries(Object.values(p.workflow).map((n) => [n.class_type, { input: { required: {} } }]));
  delete objectInfo.ConceptMotionFrames;
  const r = checkInstalled(run(p), { objectInfo });
  assert.equal(r.ok, false);
  assert.match(r.reason || r.reasons?.join() || '', /ConceptMotionFrames.*update the app's ComfyUI add-on, then restart ComfyUI/);
});

test('models.json: every file a preset loads by default names that preset', () => {
  for (const id of ids) {
    const p = load(id);
    const text = JSON.stringify(run(p));
    for (const m of models) if (m.file !== 'model.safetensors' && text.includes(`"${m.file}"`)) assert.ok(m.presets.includes(id), `${m.file}: ${id}`);
  }
  const up = load('upscale-4x-model').manifest.params;
  const offered = Object.values(up).find((d) => d.options?.includes('4x-UltraSharp.safetensors')).options;
  for (const f of offered) assert.ok(models.some((m) => m.file === f && m.url), `${f} has a row with a link`);
});

test('A model with a limit on use: its presets say so on the ⓘ card', () => {
  const limited = models.filter((m) => /non-commercial|research-only|excluded|Stability/i.test(m.license || ''));
  assert.ok(limited.length > 20);
  for (const m of limited) for (const id of m.presets) if (ids.includes(id)) assert.ok(ABOUT[id].notice, `${id} (${m.file})`);
  for (const m of models) {
    if (/^hunyuan/.test(m.file)) assert.match(m.license || '', /EU, UK and South Korea/, m.file);
    if (/^dino_v3/.test(m.file)) assert.match(m.license || '', /^DINOv3 License/, m.file);
  }
});

test('ⓘ card times name the size they were measured at', () => {
  assert.match(ABOUT['z-image-turbo'].time, /about 50 s with Refine \+ upscale at 1K/);
  for (const id of ['hunyuanvideo15-t2v', 'hunyuanvideo15-i2v']) {
    assert.match(ABOUT[id].time, /848x480.*960x544/);
    assert.match(presetCaution({ id: `ai:${id}` }).text, /960x544.*848x480/);
    assert.match(load(id).manifest.params.upscale.info, /960x544/);
  }
});

test('Z-Image Refine and Camera Angles Sharpen use an upscale model that is free for commercial work', () => {
  for (const id of ['z-image-turbo', 'wf-camera-angles']) {
    const s = fs.readFileSync(new URL(`../../workflows/ai/${id}.json`, import.meta.url), 'utf8');
    assert.match(s, /"model_name": "RealESRGAN_x4plus\.safetensors"/, id);
    assert.doesNotMatch(s, /"model_name": "4x-UltraSharp/, id);
  }
});
