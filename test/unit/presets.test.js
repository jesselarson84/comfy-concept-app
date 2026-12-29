// AI Workflow presets: shipped files, clamps, live availability (installed
// nodes/models from ComfyUI + VRAM fit), TTS presets, memory "free" decision.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStack, GPU_5080, ROOT, presetFile } from './helpers.js';
import { validatePreset, clampPresetValues, applyPresetParams, formatPrompt, checkInstalled, vramFit, dropEmptyOptional } from '../../app/js/lib/presets.js';
import { decideFreeBeforeQueue, workflowNeedMB, DEFAULT_MEMORY_CONFIG } from '../../app/js/lib/memory-profiles.js';
import { splitOutputs, fileKind } from '../../app/js/lib/outputs.js';
import { validateGraph } from '../../app/js/lib/graph-validate.js';

const AI_DIR = path.join(ROOT, 'workflows', 'ai');
const load = (id) => validatePreset(id, JSON.parse(fs.readFileSync(presetFile(id), 'utf8')));
const objectInfo = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/object-info.json'), 'utf8'));
const models = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/models.json'), 'utf8'));
const j = (r) => r.json();
const avail = (ws, id) => ws.find((w) => w.id === 'ai:' + id).availability;

// The AI Workflow manifest entries (MoGe Image to Mesh removed in batch 3) + the two TTS presets.
const MANIFEST_17 = ['qwen-2512-t2i', 'qwen-edit-2509', 'qwen-edit-2511', 'z-image-turbo', 'klein-4b-t2i', 'klein-4b-edit', 'klein-4b-inpaint', 'flux1-dev-gguf', 'flux1-schnell-gguf',
  'seedvr2-7b-image', 'upscale-4x-model', 'seedvr2-3b-video', 'realesrgan-video', 'wan22-5b-ti2v', 'hunyuan3d-21', 'pixal3d-trellis2', 'ace-step-15'];
// AI Workflows (kind: workflow): multi-step pipelines from the Comfy UI Ideas doc.
const WORKFLOWS_7 = ['wf-texture-upscale', 'wf-remove-lighting', 'wf-make-seamless', 'wf-grunge-map', 'wf-flipbook'];
// Batch 7: Photo to Texture, PBR maps (image math + CHORD), Depth + Normal; Stable Audio 3 SFX + voice swap (models).
const BATCH7 = ['wf-photo-texture', 'wf-pbr-maps', 'wf-pbr-chord', 'wf-depth-normal', 'sa3-small-sfx', 'chatterbox-voice-swap'];
// Batch 8: Photo to 3D Model (3D Assets) and three Sound workflows.
const BATCH8 = ['wf-photo-to-3d', 'wf-voice-line-swap', 'wf-sfx-set'];
// batch 14: the helper models (FLUX.1 Fill, two ControlNets, DWPose)
const BATCH14 = ['flux1-fill-inpaint', 'flux1-fill-outpaint'];
// batch 32: the five Concept Looks are one; Change My Voice
const BATCH32 = ['wf-concept-looks', 'wf-change-my-voice'];
const RETIRED_32 = ['wf-concept-pose', 'wf-concept-flux', 'wf-concept-qwen'];
// batch 26: models for 16 GB cards (RTX 5080)
const BATCH26 = ['wan22-14b-t2v', 'wan22-14b-i2v', 'flux1-kontext', 'flux2-dev-t2i', 'seedvr2-7b-video', 'hunyuanvideo15-t2v', 'hunyuanvideo15-i2v'];
// batch 29: taken out (a better preset does the same job); the files live on in workflows/retired
// batch 33: LTX-2.5, FLUX 3 Klein, VoxCPM2 in; FLUX.2 Dev, FLUX.1 Kontext, VibeVoice, Chatterbox TTS retired
const BATCH33 = ['ltx25-t2v', 'ltx25-i2v', 'flux3-klein-t2i', 'flux3-klein-edit', 'tts-voxcpm2'];
// batch 34: LTX-2.5 First + Last Frame and Extend Video
const BATCH34 = ['ltx25-flf2v', 'ltx25-extend'];
// batch 35: Qwen Camera Angles + Render to Photo, Stable Audio 3 Music, music edits
const BATCH35 = ['wf-camera-angles', 'wf-render-to-photo', 'sa3-small-music', 'sa3-medium-music', 'wf-fix-pops', 'wf-smooth-seams', 'wf-key-tempo', 'wf-split-stems', 'wf-music-variation'];
// LoRA update (no batch): LTX-2.5 Video Control (Union Control IC-LoRA)
const LORAS_1 = ['ltx25-control'];
// COMFY-169 (batch 40): ACE Music V1 Flash, Image to SVG (Unlimited SVG), Hunyuan3D 2.1 + Direct3D Refine
const BATCH40_169 = ['ace-music-flash', 'unlimited-svg', 'hunyuan3d-refine', 'wf-texture-model']; // batch 44: Texture a Model
// COMFY-635, 636, 637: Tatami for CHORD, Kandinsky for SeedVR2 (pictures), MiniMax Music 3 for ACE Flash
const MODELS_DEC28 = ['wf-pbr-tatami', 'kandinsky-sr-image', 'minimax-music-3'];
const RETIRED_DEC28 = ['wf-pbr-chord', 'seedvr2-7b-image', 'ace-music-flash'];
const RETIRED_33 = ['flux2-dev-t2i', 'flux1-kontext', 'tts-vibevoice', 'tts-chatterbox'];
// batch 38 (Notion): merged or doubled, deleted outright (no retired copy)
const REMOVED_38 = ['wf-texture-upscale', 'wf-voice-line-swap', 'wf-sfx-set'];
const RETIRED_29 = ['flux1-dev-gguf', 'flux1-schnell-gguf', 'klein-4b-t2i', 'klein-4b-edit', 'klein-4b-inpaint', 'qwen-edit-2509', 'wan22-5b-ti2v', 'seedvr2-3b-video', 'realesrgan-video'];

test('every shipped AI preset validates: 17 manifest entries (MoGe out, Qwen Edit 2511 + Klein Inpaint in) + Chatterbox + VibeVoice, prefixes under concept-app/', () => {
  const ids = fs.readdirSync(AI_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
  assert.deepEqual(ids, [...MANIFEST_17, ...WORKFLOWS_7, ...BATCH7, ...BATCH8, ...BATCH14, ...BATCH26, ...BATCH32, ...BATCH33, ...BATCH34, ...BATCH35, ...LORAS_1, ...BATCH40_169, ...MODELS_DEC28].filter((x) => !RETIRED_DEC28.includes(x) && !RETIRED_29.includes(x) && !RETIRED_33.includes(x) && !REMOVED_38.includes(x)).sort());
  assert.deepEqual(fs.readdirSync(path.join(ROOT, 'workflows/retired')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort(), [...RETIRED_29, ...RETIRED_32, ...RETIRED_33, ...RETIRED_DEC28].sort());
  for (const id of ids) {
    const p = load(id);
    assert.ok(p.ok, `${id}: ${p.error}`);
    assert.ok(p.manifest.vram.estMB > 0, `${id}: VRAM estimate`);
    for (const [k, n] of Object.entries(p.workflow)) if (/^Save/.test(n.class_type)) assert.match(n.inputs.filename_prefix, /^concept-app\//, `${id} node ${k}`);
    // every class exists in the real object_info fixture (trimmed from ComfyUI 0.46.2)
    for (const n of Object.values(p.workflow)) assert.ok(objectInfo[n.class_type], `${id}: ${n.class_type}`);
  }
});

test('every installed preset graph passes the graph validator against object_info (Wan/ACE only miss model files)', () => {
  for (const id of [...MANIFEST_17, 'tts-chatterbox', 'tts-vibevoice', ...BATCH33, ...BATCH34, ...BATCH35, ...MODELS_DEC28]) {
    const p = load(id);
    // optional slots (Wan start frame, Chatterbox voice sample) are dropped when left empty
    const g = dropEmptyOptional(p.manifest, structuredClone(p.workflow));
    // batch 35 music edits: the track is a file the user uploads; use the fixture's sample
    if (BATCH35.includes(id)) for (const n of Object.values(g)) if (n.class_type === 'LoadAudio') n.inputs.audio = 'verify-voice.flac';
    const errs = validateGraph(g, objectInfo);
    if (id === 'wan22-5b-ti2v' || id === 'ace-step-15') assert.match(errs.join(' '), /needs download/, id);
    else assert.deepEqual(errs, [], id);
  }
});

test('preset clamps: params to [min,max], size to range + multiple, batch to maxBatch, enums to options', () => {
  const p = load('flux1-schnell-gguf');
  const r = clampPresetValues(p.manifest, { params: { steps: 99 }, width: 5000, height: 100, batch: 50 });
  assert.equal(r.params.steps, p.manifest.params.steps.max);
  assert.ok(r.size.width <= p.manifest.size.max && r.size.height >= p.manifest.size.min);
  assert.equal(r.size.width % (p.manifest.size.multiple || 16), 0);
  assert.equal(r.batch, p.manifest.maxBatch);
  assert.ok(r.notes.length >= 3);
  const q = load('qwen-2512-t2i');
  assert.equal(clampPresetValues(q.manifest, { params: { steps: 1 } }).params.steps, 2);
  const px = load('pixal3d-trellis2');
  const e = clampPresetValues(px.manifest, { params: { texture: 999, faces: 10 } });
  assert.equal(e.params.texture, 2048); // not an option -> default
  assert.equal(e.params.faces, px.manifest.params.faces.min);
  // values land in the graph (and `also` targets)
  const ace = load('ace-step-15');
  const g = applyPresetParams(ace.manifest, ace.workflow, clampPresetValues(ace.manifest, { params: { seconds: 9999 } }).params);
  const sec = ace.manifest.params.seconds;
  assert.equal(g[sec.node].inputs[sec.input], sec.max);
  for (const t of sec.also || []) assert.equal(g[t.node].inputs[t.input], sec.max);
});

test('checkInstalled: missing node class and missing model file give plain reasons', () => {
  const p = load('klein-4b-t2i');
  const ok = checkInstalled(p.workflow, { objectInfo, models }, p.manifest.files);
  assert.ok(ok.ok, ok.reasons.join());
  const noNode = { ...objectInfo }; delete noNode.Flux2Scheduler;
  assert.match(checkInstalled(p.workflow, { objectInfo: noNode, models }, p.manifest.files).reasons.join(), /missing custom node: Flux2Scheduler/);
  const wan = load('wan22-5b-ti2v');
  assert.match(checkInstalled(wan.workflow, { objectInfo, models }, wan.manifest.files).reasons.join(), /needs download: wan2\.2_ti2v_5B_fp16\.safetensors/);
});

test('vramFit: ok / tight / RAM offload / unavailable; only unavailable carries a label', () => {
  assert.equal(vramFit({ estMB: 3000, gpuTotalMB: 11264, ramFreeMB: 60000 }).status, 'ok');
  assert.equal(vramFit({ estMB: 9600, gpuTotalMB: 11264, ramFreeMB: 60000 }).status, 'tight');
  const off = vramFit({ estMB: 21500, gpuTotalMB: 11264, ramFreeMB: 60000, profileId: 'small' });
  assert.equal(off.status, 'offload'); assert.equal(off.label, ''); assert.equal(off.reason, undefined);
  assert.equal(vramFit({ estMB: 9600, gpuTotalMB: 11264, ramFreeMB: 60000 }).label, '');
  assert.equal(vramFit({ estMB: 21500, gpuTotalMB: 11264, ramFreeMB: 12000 }).status, 'unavailable');
});

test('vramFit with total RAM: low free RAM never blocks (the server frees ComfyUI first); only the PC total does', () => {
  // LTX-2.5 on the 5080: 15.5 GB GPU estimate + ~36 GB in RAM, 96 GB PC with only 9 GB free right now
  const ltx = vramFit({ estMB: 15500, ramMB: 36000, gpuTotalMB: 16303, ramFreeMB: 9000, ramTotalMB: 95927 });
  assert.equal(ltx.status, 'offload'); assert.equal(ltx.ramShort, true); assert.equal(ltx.label, '');
  assert.equal(vramFit({ estMB: 15500, ramMB: 36000, gpuTotalMB: 16303, ramFreeMB: 70000, ramTotalMB: 95927 }).ramShort, undefined);
  // the same preset on a 32 GB PC cannot hold the weights at all
  const small = vramFit({ estMB: 15500, ramMB: 36000, gpuTotalMB: 16303, ramFreeMB: 20000, ramTotalMB: 32768 });
  assert.equal(small.status, 'unavailable'); assert.match(small.reason, /36\.0? ?GB of system RAM|35\.2 GB of system RAM/);
  // a GPU-only preset is still ok / tight by its estimate
  assert.equal(vramFit({ estMB: 3000, gpuTotalMB: 16303, ramFreeMB: 2000, ramTotalMB: 95927 }).status, 'ok');
});

test('TTS presets: Chatterbox uses the real node inputs; VibeVoice wraps plain text as "[1] ..."', () => {
  const cb = load('tts-chatterbox');
  const node = Object.values(cb.workflow).find((n) => n.class_type === 'ChatterboxTTS');
  assert.equal(node.inputs.model_pack_name, 'chatterbox');
  for (const k of Object.keys(node.inputs)) if (!Array.isArray(node.inputs[k])) assert.ok(k in { ...objectInfo.ChatterboxTTS.input.required, ...objectInfo.ChatterboxTTS.input.optional }, `ChatterboxTTS.${k}`);
  const vv = load('tts-vibevoice');
  const vn = Object.values(vv.workflow).find((n) => n.class_type === 'VibeVoiceTTS');
  assert.equal(vn.inputs.model_name, 'VibeVoice-7B'); // batch 29: the 7B is the default
  assert.equal(vn.inputs.force_offload, true);
  for (const k of Object.keys(vn.inputs)) if (!Array.isArray(vn.inputs[k])) assert.ok(k in { ...objectInfo.VibeVoiceTTS.input.required, ...objectInfo.VibeVoiceTTS.input.optional }, `VibeVoiceTTS.${k}`);
  assert.equal(formatPrompt(vv.manifest, 'Hello there.'), '[1] Hello there.');
  // standard VibeVoice clones a reference voice: a LoadAudio sample feeds speaker 1, with a default file
  assert.equal(vv.workflow[vn.inputs.speaker_1_voice[0]].class_type, 'LoadAudio');
  assert.deepEqual(vv.manifest.inputs.map((s) => [s.kind, s.default]), [['audio', 'verify-voice.flac']]);
  assert.equal(formatPrompt(vv.manifest, '[1] Hi\n[2] Hey'), '[1] Hi\n[2] Hey');
  assert.equal(formatPrompt(cb.manifest, 'Hello'), 'Hello');
});

test('outputs: SaveVideo / SaveAudio / SaveGLB become files, temp previews dropped when a saved result exists', () => {
  const r = splitOutputs({ 1: { images: [{ filename: 'a.mp4', subfolder: 'concept-app', type: 'output' }], animated: [true] }, 2: { audio: [{ filename: 'b.flac', subfolder: '', type: 'output' }] }, 3: { '3d': [{ filename: 'c.glb', subfolder: '', type: 'output' }] }, 4: { images: [{ filename: 'p.png', type: 'temp' }] } });
  assert.deepEqual(r.files.map(fileKind).sort(), ['3d', 'audio', 'video']);
  assert.equal(r.images.length, 0);
});

test('memory: the small profile frees ComfyUI VRAM when switching to a workflow that does not fit; large never', () => {
  const cfg = DEFAULT_MEMORY_CONFIG;
  const small = { id: 'small', ...cfg.profiles.small, freeComfyBeforeQueue: 'on-switch' };
  assert.equal(workflowNeedMB(cfg, 'ai:x', 9600), 9600);
  assert.equal(decideFreeBeforeQueue({ profile: small, freeMB: 3000, needMB: 9600, lastWorkflow: 'ai:a', workflow: 'ai:b' }).freeComfy, true);
  assert.equal(decideFreeBeforeQueue({ profile: small, freeMB: 3000, needMB: 9600, lastWorkflow: 'ai:b', workflow: 'ai:b' }).freeComfy, false);
  assert.equal(decideFreeBeforeQueue({ profile: small, freeMB: 10000, needMB: 2000, lastWorkflow: 'ai:a', workflow: 'ai:b' }).freeComfy, false);
  assert.equal(decideFreeBeforeQueue({ profile: { id: 'large', freeComfyBeforeQueue: 'never' }, freeMB: 100, needMB: 9600, lastWorkflow: 'a', workflow: 'b' }).freeComfy, false);
});

// ---- live availability through the server (mock ComfyUI with real object_info / model lists) ----
let s, vvDir;
before(async () => {
  vvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-tts-'));
  const d = path.join(vvDir, 'VibeVoice', 'VibeVoice-1.5B'); fs.mkdirSync(d, { recursive: true });
  for (let i = 1; i <= 3; i++) fs.writeFileSync(path.join(d, `model-0000${i}-of-00003.safetensors`), 'x');
  s = await startStack({ comfyOptions: { folderPaths: { tts: [[vvDir], ['.safetensors']] } } });
});
after(() => s.close());

test('/api/workflows: availability is computed live; Wan 2.2 5B and ACE-Step 1.5 need download; heavy = RAM offload on 11 GB (no label)', async () => {
  const { workflows, comfy } = await j(await fetch(s.base + '/api/workflows?fresh=1'));
  assert.equal(comfy.reachable, true);
  assert.equal(avail(workflows, 'wan22-5b-ti2v').status, 'unavailable');
  assert.equal(avail(workflows, 'wan22-5b-ti2v').label, 'needs download');
  assert.equal(avail(workflows, 'ace-step-15').label, 'needs download');
  assert.match(avail(workflows, 'ace-step-15').reason, /acestep_v1\.5_xl_sft_bf16/); // batch 29: the XL model
  for (const id of ['qwen-2512-t2i', 'qwen-edit-2509', 'z-image-turbo']) { assert.equal(avail(workflows, id).status, 'offload', id); assert.equal(avail(workflows, id).label, '', id); }
  assert.doesNotMatch(JSON.stringify(workflows.map((w) => w.availability)), /RAM offload|tight on|slow/);
  for (const id of ['upscale-4x-model', 'tts-chatterbox']) assert.equal(avail(workflows, id).status, 'ok', id);
  assert.equal(avail(workflows, 'tts-vibevoice').status, 'offload', 'batch 29: the 7B model does not fit an 11 GB card whole');
  // the enum of upscale models only offers installed files
  const up = workflows.find((w) => w.id === 'ai:upscale-4x-model');
  for (const o of up.ai.params.model.options) assert.ok(models.upscale_models.includes(o), o);
});

test('availability follows the live model list: a removed file makes the preset unavailable with the reason', async () => {
  const r = await startStack({ comfyOptions: { models: { ...models, chatterbox: [] } } });
  try {
    const { workflows } = await j(await fetch(r.base + '/api/workflows'));
    assert.equal(avail(workflows, 'tts-chatterbox').status, 'unavailable');
    assert.match(avail(workflows, 'tts-chatterbox').reason, /needs download: t3_cfg\.safetensors/);
    assert.equal(avail(workflows, 'tts-vibevoice').status, 'unavailable'); // folder_paths has no tts folder here
  } finally { await r.close(); }
});

test('5080 (16 GB): klein / Pixal3D fit; Qwen 2512 fits too (Q4_K_S GGUF, measured on the 5080); ComfyUI down: "unknown", app still lists presets', async () => {
  const r = await startStack({ gpu: GPU_5080 });
  try {
    const { workflows } = await j(await fetch(r.base + '/api/workflows'));
    assert.equal(avail(workflows, 'klein-4b-t2i').status, 'ok');
    assert.equal(avail(workflows, 'pixal3d-trellis2').status, 'tight'); // batch 29: TRELLIS.2 bf16, 13.4 GB peak measured on the 5080
    assert.equal(avail(workflows, 'qwen-2512-t2i').status, 'ok'); // Q4_K_S GGUF, fully on the RTX 5080 (12.5 GB)
  } finally { await r.close(); }
  const d = await startStack({ comfyDown: true });
  try {
    const { workflows, comfy } = await j(await fetch(d.base + '/api/workflows'));
    assert.equal(comfy.reachable, false);
    assert.equal(avail(workflows, 'klein-4b-t2i').status, 'unknown');
    assert.ok(workflows.some((w) => w.id === 'basic-txt2img' && w.ok));
  } finally { await d.close(); }
});

test('a TTS preset runs end to end through /comfy/prompt and the audio file comes back', async () => {
  const { workflows } = await j(await fetch(s.base + '/api/workflows'));
  const p = workflows.find((w) => w.id === 'ai:tts-chatterbox');
  const r = await j(await fetch(s.base + '/comfy/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: p.workflow, client_id: 't' }) }));
  assert.ok(r.prompt_id);
  let h;
  for (let i = 0; i < 100 && !h?.outputs; i++) { await new Promise((x) => setTimeout(x, 30)); h = (await j(await fetch(`${s.base}/comfy/history/${r.prompt_id}`)))[r.prompt_id]; }
  const { files } = splitOutputs(h.outputs);
  assert.equal(fileKind(files[0]), 'audio');
  assert.match(files[0].subfolder, /^concept-app/);
});

test('batch 3: the MoGe Image to Mesh preset is gone, but Pixal3D still uses the MoGe nodes and model', () => {
  assert.equal(fs.existsSync(path.join(AI_DIR, 'moge-mesh.json')), false);
  const px = load('pixal3d-trellis2');
  assert.ok(px.ok, px.error);
  const classes = Object.values(px.workflow).map((n) => n.class_type);
  for (const c of ['LoadMoGeModel', 'MoGeInference', 'MoGeGeometryToFOV']) assert.ok(classes.includes(c), c);
  const loader = Object.values(px.workflow).find((n) => n.class_type === 'LoadMoGeModel');
  assert.match(loader.inputs.model_name, /moge_2_vitl_normal_fp16/);
});
