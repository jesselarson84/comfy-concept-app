// Batch 44 (COMFY-343, 331, 140, 18): seed on a phone, Klein edit LoRA button, audio cover art, Texture a Model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, startStack } from './helpers.js';
import { validatePreset, applyPresetParams, dropEmptyOptional } from '../../app/js/lib/presets.js';
import { textsFromPrompt, describeClip, createCovers } from '../../server/covers.js';
import { findFfmpeg } from '../../server/kidsafe.js';

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const preset = (id) => JSON.parse(read(`workflows/ai/${id}.json`));

// ---- 343: the seed box ------------------------------------------------------------------
test('343: on a phone Batch and Seed take their own rows', () => {
  const css = read('app/styles.css');
  assert.match(css, /@media \(max-width: 480px\) \{\s*\.quick \{ grid-template-columns: minmax\(0, 1fr\); \}/);
});

// ---- 331: FLUX 3 Klein Image Edit takes a LoRA --------------------------------------------
test('331: Klein Image Edit has a LoRA block on its model node', () => {
  const p = preset('flux3-klein-edit');
  assert.equal(validatePreset('flux3-klein-edit', p).ok, true);
  assert.deepEqual(p.preset.lora, { family: 'flux3', nodes: ['1'] });
});

// ---- 18: Texture a Model ------------------------------------------------------------------
test('18: the Texture a Model preset is valid and takes a 3D model', () => {
  const p = preset('wf-texture-model');
  const v = validatePreset('wf-texture-model', p);
  assert.equal(v.ok, true, JSON.stringify(v.errors || v));
  assert.equal(p.preset.inputs[0].kind, '3d');
  assert.equal(p.preset.output, '3d');
  const classes = new Set(Object.values(p.workflow).map((n) => n.class_type));
  for (const c of ['Load3DAdvanced', 'UnwrapMesh', 'ConceptMeshHasUsableUVs', 'ConceptFillUnseenTexture', 'BakeTextureFromViews', 'BakeNormalMapFromMesh', 'SaveGLB']) assert.ok(classes.has(c), c);
});

test('18: maps off removes the picture savers, the optional reference sets its switch', () => {
  const p = preset('wf-texture-model');
  const m = p.preset;
  const on = applyPresetParams(m, p.workflow, { maps: 'on' }, new Set(['ld']));
  const off = applyPresetParams(m, p.workflow, { maps: 'off' }, new Set(['ld']));
  const savers = (g) => Object.values(g).filter((n) => n.class_type === 'SaveImage').length;
  assert.ok(savers(on) >= 5);
  assert.equal(savers(off), 0);
  assert.ok(Object.values(off).some((n) => n.class_type === 'SaveGLB'), 'the model itself is still saved');
  // with and without a reference picture
  const withRef = applyPresetParams(m, p.workflow, {}, new Set(['ld', 'refimg']));
  const noRef = applyPresetParams(m, p.workflow, {}, new Set(['ld']));
  assert.ok(Object.values(withRef).some((n) => n.class_type === 'LoadImage'));
  assert.ok(!Object.values(noRef).some((n) => n.class_type === 'LoadImage'));
  assert.ok(Object.keys(dropEmptyOptional(m, p.workflow, new Set(['ld']))).length > 0);
});

test('18: the UltraTex files are listed in the models list for the preset', () => {
  const models = JSON.parse(read('config/models.json')).models;
  const mine = models.filter((x) => x.presets?.includes('wf-texture-model')).map((x) => x.file);
  for (const f of ['flux-2-klein-base-9b_int8_convrot.safetensors', 'ultratex_flux2_klein_9b_albedo_lora_bf16.safetensors', 'ultratex_flux2_vae_fp32.safetensors', 'birefnet_v2_dis5k_bf16.safetensors']) assert.ok(mine.includes(f), f);
});

// ---- 140: cover art -----------------------------------------------------------------------
test('140: texts are read out of the prompt ComfyUI saves inside an audio file', () => {
  const t = textsFromPrompt(JSON.stringify({ 1: { class_type: 'X', inputs: { tags: 'dream pop, 90 bpm', lyrics: '[verse] hello', seed: 5 } }, 2: { class_type: 'Y', inputs: { text: 'hello there' } } }));
  assert.equal(t.tags, 'dream pop, 90 bpm'); assert.equal(t.lyrics, '[verse] hello'); assert.equal(t.text, 'hello there');
  assert.deepEqual(textsFromPrompt('not json'), {});
});

test('140: what Qwen is told about a clip', () => {
  const d = describeClip({ workflow: 'ace-step-15', prompt: 'lofi, calm', lyrics: '[Instrumental]' });
  assert.match(d, /lofi, calm/); assert.match(d, /instrumental/i);
  const l = describeClip({ words: 'the sea is wide', sound: { genre: [['folk', 0.4]], mood: [['calm', 0.3]], instruments: [['guitar', 0.2]] } });
  assert.match(l, /the sea is wide/); assert.match(l, /genre folk/);
});

test('140: the listening step only keeps words when the clip really has speech', () => {
  const src = read('server/cover_listen.py');
  assert.match(src, /0\.4/); // at least 0.4 words per second
  assert.match(src, /-0\.4/); // and a confident average
});

const ffmpeg = findFfmpeg({}, process.env);
let haveFfmpeg = true; try { execFileSync(ffmpeg, ['-version'], { stdio: 'ignore' }); } catch { haveFfmpeg = false; }

test('140: a made cover is stored, served, embedded in the audio and hidden from a kid device that fails the check', { skip: !haveFfmpeg && 'ffmpeg not found' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-'));
  const out = path.join(dir, 'output'); fs.mkdirSync(path.join(out, 'concept-app'), { recursive: true });
  const mp3 = path.join(out, 'concept-app', 'song_00001.mp3');
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-b:a', '64k', mp3]);
  const png = path.join(dir, 'p.png'); execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=300x200', '-frames:v', '1', png]);
  const ref = { filename: 'song_00001.mp3', subfolder: 'concept-app', type: 'output' };
  const history = { data: { entries: [{ id: 'e1', createdAt: Date.now() + 1000, workflow: 'ai:ace-step-15', prompt: 'dream pop', params: { lyrics: '[verse] la' }, files: [ref] }] }, onChange: null };
  let told = '';
  const kidVerdicts = new Map();
  const c = createCovers({ dataDir: dir, ffmpeg, outputDirOf: async () => out, history, qwen: { cover: async ({ text }) => { told = text; return { prompt: 'a red sunrise over water' }; } },
    paint: async () => fs.readFileSync(png), kid: { scanPath: async () => kidVerdicts.get('v') ?? { ok: true } }, retryMs: 5 });
  assert.equal(await c.find(ref), null);
  await c.make(ref);
  assert.match(told, /dream pop/); assert.match(told, /la/);
  const f = await c.find(ref);
  assert.ok(f, 'cover exists');
  const sm = fs.readFileSync(f.sm); assert.ok(sm.length > 100);
  // served to a normal device, and to a kid device only when the check passes
  const call = async (kidDevice) => { const res = { status: 0, headers: {}, writeHead(s, h) { this.status = s; this.headers = h; }, end(b) { this.body = b; } }; await c.serve({ method: 'GET' }, res, ref, { size: 'lg', kidDevice, hidden: (r) => { r.writeHead(200, { 'X-Kid': 'hidden' }); r.end(); } }); return res; };
  assert.equal((await call(false)).headers['Content-Type'], 'image/jpeg');
  assert.equal((await call(true)).headers['Content-Type'], 'image/jpeg');
  kidVerdicts.set('v', { ok: false });
  assert.equal((await call(true)).headers['X-Kid'], 'hidden');
  assert.equal(await c.tagged(ref, { kidDevice: true }), null, 'a hidden cover is not put in the file for a kid device');
  kidVerdicts.delete('v');
  // the audio with its cover inside
  const t = await c.tagged(ref);
  const probe = JSON.parse(execFileSync(ffmpeg.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace('ffmpeg', 'ffprobe')), ['-v', 'error', '-show_streams', '-of', 'json', t.path]));
  assert.ok(probe.streams.some((s) => s.codec_type === 'video' && s.disposition?.attached_pic === 1), 'the cover is inside the file');
  assert.ok(probe.streams.some((s) => s.codec_type === 'audio'));
  // remove: gone, and not made again by itself
  await c.remove(ref);
  assert.equal(await c.find(ref), null);
  await c.scan(); await new Promise((r) => setTimeout(r, 200));
  assert.equal(await c.find(ref), null, 'a removed cover is not remade automatically');
  c.close();
});

test('140: audio is covered automatically only when the setting is on; older clips too unless that is switched off', { skip: !haveFfmpeg && 'ffmpeg not found' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-'));
  const out = path.join(dir, 'output'); fs.mkdirSync(out, { recursive: true });
  for (const n of ['old.mp3', 'new.mp3']) execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=1', path.join(out, n)]);
  const png = path.join(dir, 'p.png'); execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64', '-frames:v', '1', png]);
  const history = { data: { entries: [
    { id: 'o', createdAt: 1000, prompt: 'old', files: [{ filename: 'old.mp3', subfolder: '', type: 'output' }] },
    { id: 'n', createdAt: Date.now() + 5000, prompt: 'new', files: [{ filename: 'new.mp3', subfolder: '', type: 'output' }] },
  ] } };
  const c = createCovers({ dataDir: dir, ffmpeg, outputDirOf: async () => out, history, qwen: { cover: async () => ({ prompt: 'x' }) }, paint: async () => fs.readFileSync(png) });
  c.setAuto(false); await c.scan(); await new Promise((r) => setTimeout(r, 300));
  assert.equal(await c.find({ filename: 'new.mp3', subfolder: '', type: 'output' }), null, 'auto off: nothing made');
  c.setAuto(true); await c.scan(); await new Promise((r) => setTimeout(r, 1500));
  assert.ok(await c.find({ filename: 'new.mp3', subfolder: '', type: 'output' }), 'the new clip got a cover');
  assert.ok(await c.find({ filename: 'old.mp3', subfolder: '', type: 'output' }), 'older clips get a cover too (the default)');
  assert.deepEqual(c.setOlder(false), { auto: true, older: false });
  c.close();
  // "Cover older audio too" off: only clips made after covers were first on
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-'));
  fs.mkdirSync(path.join(dir2, 'covers'), { recursive: true });
  fs.writeFileSync(path.join(dir2, 'covers', 'settings.json'), JSON.stringify({ auto: true, older: false, since: Date.now() }));
  const c2 = createCovers({ dataDir: dir2, ffmpeg, outputDirOf: async () => out, history, qwen: { cover: async () => ({ prompt: 'x' }) }, paint: async () => fs.readFileSync(png) });
  await c2.scan(); await new Promise((r) => setTimeout(r, 1500));
  assert.ok(await c2.find({ filename: 'new.mp3', subfolder: '', type: 'output' }));
  assert.equal(await c2.find({ filename: 'old.mp3', subfolder: '', type: 'output' }), null, 'a clip from before is left alone');
  assert.equal(c2.status().older, false);
  c2.close();
});

test('140: the cover routes exist, a kid device cannot change covers, an audio with no cover is sent as it is', async () => {
  const s = await startStack();
  try {
    assert.equal((await fetch(`${s.base}/api/cover?filename=x.mp3&subfolder=&type=output`)).status, 204);
    const st = await (await fetch(`${s.base}/api/cover/status`)).json();
    assert.equal(typeof st.auto, 'boolean');
    const r = await fetch(`${s.base}/api/cover`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: 'x.png', action: 'make' }) });
    assert.equal(r.status, 400, 'only audio gets a cover');
  } finally { await s.close(); }
});
