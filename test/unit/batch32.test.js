// Batch 32: folders inside projects (as deep as you like, real folders on Drive),
// Concept Looks as one preset (only the picked model's graph is sent), the ⓘ card
// on every preset, default batch 1, Gallery, and the other small changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStack, ROOT, pngBytes } from './helpers.js';
/** The routes start the filer too (kick, 50 ms), so a tick here may find it busy: go on until nothing waits. */
const fileAll = async (s) => { for (let i = 0; i < 100 && (await s.app.filer.tick()).waiting; i++) await new Promise((r) => setTimeout(r, 20)); };
import { HistoryStore } from '../../server/history.js';
import { ProjectStore, OUTPUTS_DIR, cleanFolder } from '../../server/projects.js';
import { createFiler } from '../../server/filer.js';
import { folderTree, driveInfo } from '../../app/js/ui/history-view.js';
import { validatePreset, applyPresetParams, paramActive, pruneGraph, checkInstalled } from '../../app/js/lib/presets.js';
import { withInstalledBranches } from '../../server/presets.js';
import { ABOUT, presetAbout } from '../../app/js/lib/preset-about.js';
import { resolvePresetId } from '../../app/js/lib/legacy-presets.js';

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const img = (f) => ({ filename: f, subfolder: 'concept-app', type: 'output' });
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const load = (id) => validatePreset(id, JSON.parse(read(`workflows/ai/${id}.json`)));

function rig() {
  const dataDir = tmp('cc-b32-');
  const root = path.join(tmp('cc-b32-active-'), 'ACTIVE');
  fs.mkdirSync(path.join(root, 'T-Minus Tequila'), { recursive: true });
  const history = new HistoryStore(dataDir);
  const projects = new ProjectStore(dataDir, { projectsDir: root });
  const fetchImpl = async () => new Response(pngBytes());
  const filer = createFiler({ history, projects, getComfyUrl: () => 'http://comfy', fetchImpl });
  return { dataDir, root, history, projects, filer };
}

test('folder names: any depth, Drive-safe, never hidden or an Images / 3D / Video / Audio folder', () => {
  assert.equal(cleanFolder(''), '');
  assert.equal(cleanFolder(undefined), '');
  assert.equal(cleanFolder('Yachts/Night'), 'Yachts/Night');
  assert.equal(cleanFolder(' Rockets '), 'Rockets');
  assert.equal(cleanFolder('a/b/c/d/e/f/g/h'), 'a/b/c/d/e/f/g/h', 'deep is fine');
  for (const bad of ['Images', 'Yachts/3D', '__x', '.hidden', 'a/b:c', 'x/..', 42]) assert.equal(cleanFolder(bad), null, String(bad));
  assert.equal(cleanFolder(Array(17).fill('a').join('/')), null, 'a sane limit');
});

test('projects: New folder makes a real folder inside __comfy outputs (and its parents); folders made in Drive are found', async () => {
  const r = rig();
  const t = await r.projects.mark('T-Minus Tequila');
  const out = await r.projects.addFolder(t.id, 'Yachts/Night');
  assert.deepEqual(out.folders, ['Yachts', 'Yachts/Night']);
  assert.ok(fs.statSync(path.join(r.root, 'T-Minus Tequila', OUTPUTS_DIR, 'Yachts', 'Night')).isDirectory());
  fs.mkdirSync(path.join(r.root, 'T-Minus Tequila', OUTPUTS_DIR, 'Rockets', 'Launch'), { recursive: true });
  fs.mkdirSync(path.join(r.root, 'T-Minus Tequila', OUTPUTS_DIR, 'Images'), { recursive: true });
  assert.deepEqual(await r.projects.folders(t.id), ['Rockets', 'Rockets/Launch', 'Yachts', 'Yachts/Night'], 'Images is an output folder, not yours');
  await assert.rejects(r.projects.addFolder(t.id, 'Video'), /Folder names/);
  await assert.rejects(r.projects.addFolder('p_nope', 'X'), /No such project/);
});

test('filer: outputs in a folder go to <project>/__comfy outputs/<folder>/<kind>; moving between folders moves the file', async () => {
  const r = rig();
  const t = await r.projects.mark('T-Minus Tequila');
  const a = await r.history.add({ prompt: 'yacht', images: [img('y.png')], project: t.id, folder: 'Yachts/Night' });
  const b = await r.history.add({ prompt: 'rocket', images: [img('r.png')], project: t.id });
  await r.filer.tick();
  const base = path.join(r.root, 'T-Minus Tequila', OUTPUTS_DIR);
  assert.ok(fs.existsSync(path.join(base, 'Yachts', 'Night', 'Images', 'y.png')));
  assert.ok(fs.existsSync(path.join(base, 'Images', 'r.png')));
  assert.deepEqual(r.history.get(a.id).filed['concept-app/y.png'], { p: t.id, d: 'Yachts/Night', f: 'Images/y.png', s: 'ok' });
  assert.deepEqual(r.history.get(b.id).filed['concept-app/r.png'], { p: t.id, f: 'Images/r.png', s: 'ok' }, 'no folder: same record as before');
  // move the rocket into Rockets, the yacht up to Yachts
  await r.history.setProject([b.id], t.id, 'Rockets');
  await r.history.setProject([a.id], t.id, 'Yachts');
  assert.equal(r.filer.status().waiting, 2);
  await r.filer.tick();
  assert.ok(fs.existsSync(path.join(base, 'Rockets', 'Images', 'r.png')));
  assert.ok(!fs.existsSync(path.join(base, 'Images', 'r.png')), 'moved, not copied');
  assert.ok(fs.existsSync(path.join(base, 'Yachts', 'Images', 'y.png')));
  assert.ok(!fs.existsSync(path.join(base, 'Yachts', 'Night', 'Images', 'y.png')));
  assert.equal(r.filer.status().waiting, 0);
  // Unsorted has no folders
  await r.history.setProject([a.id], null, 'Yachts');
  assert.equal(r.history.get(a.id).folder, '');
  await r.filer.tick();
  assert.deepEqual(r.history.get(a.id).filed['concept-app/y.png'], { p: null, f: 'Images/y.png', s: 'ok' });
  assert.equal(r.filer.pathOf({ p: t.id, d: '../x', f: 'Images/y.png' }), null, 'a bad folder in a record goes nowhere');
});

test('server: runs go to the device\'s folder (made-from pictures keep their parent\'s), move takes a folder, folder routes', async () => {
  let fetchImpl;
  const s = await startStack({ projects: true, appOptions: { filer: { fetchImpl: (...a) => fetchImpl(...a) } } });
  fetchImpl = async () => new Response(pngBytes());
  const j = async (method, url, body) => { const r = await fetch(s.base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; };
  try {
    const t = (await j('POST', '/api/projects/new', { name: 'T-Minus Tequila', parent: '' })).body;
    let r = await j('POST', '/api/projects/folder', { project: t.id, path: 'Rockets' });
    assert.equal(r.status, 201);
    assert.equal((await j('POST', '/api/projects/folder', { project: t.id, path: '__x' })).status, 400);
    assert.deepEqual((await j('GET', `/api/projects/folders?project=${t.id}`)).body.folders, ['Rockets']);
    const a = (await j('POST', '/api/history', { prompt: 'a', images: [img('a.png')], project: t.id, folder: 'Yachts/Night' })).body;
    assert.equal(a.folder, 'Yachts/Night');
    assert.equal((await j('POST', '/api/history', { prompt: 'b', images: [img('b.png')], folder: 'Yachts' })).body.folder, '', 'no project, no folder');
    assert.equal((await j('POST', '/api/history', { prompt: 'c', images: [img('c.png')], project: t.id, folder: 'Images' })).body.folder, '', 'a bad folder is dropped');
    const up = (await j('POST', '/api/history', { prompt: 'up', parent: { historyId: a.id, image: img('a.png') }, images: [img('a_up.png')], project: t.id, folder: 'Rockets' })).body;
    assert.equal(up.folder, 'Yachts/Night', 'made from a picture: its folder');
    r = (await j('GET', '/api/projects')).body;
    assert.deepEqual(r.projects.find((p) => p.id === t.id).folders, ['Rockets', 'Yachts', 'Yachts/Night']);
    await fileAll(s);
    assert.ok(fs.existsSync(path.join(s.projectsDir, 'T-Minus Tequila', OUTPUTS_DIR, 'Yachts', 'Night', 'Images', 'a_up.png')));
    r = (await j('POST', '/api/projects/move', { ids: [a.id], project: t.id, folder: 'Rockets/Old' })).body;
    assert.equal(r.moved, 2);
    assert.equal((await j('POST', '/api/projects/move', { ids: [a.id], project: t.id, folder: '../x' })).status, 400);
    await fileAll(s);
    assert.ok(fs.existsSync(path.join(s.projectsDir, 'T-Minus Tequila', OUTPUTS_DIR, 'Rockets', 'Old', 'Images', 'a.png')));
    const hist = (await j('GET', '/api/history')).body.sessions.flatMap((x) => x.entries);
    assert.equal(hist.find((e) => e.id === a.id).folder, 'Rockets/Old');
  } finally { await s.close(); }
});

test('Files: a project\'s folders nest (counts include everything below, newest first, empty folders still show)', () => {
  const e = (id, folder, at) => ({ id, folder, createdAt: at, images: [img(id + '.png')], files: [] });
  const tree = folderTree([e('r1', 'Rockets', 5), e('top', '', 9), e('y1', 'Yachts/Night', 3), e('y2', 'Yachts', 7), e('r2', 'Rockets', 8)], ['Rockets', 'Old']);
  assert.equal(tree.count, 5);
  assert.deepEqual(tree.entries.map((x) => x.id), ['top']);
  assert.deepEqual(tree.kids.map((k) => [k.name, k.count]), [['Rockets', 2], ['Yachts', 2], ['Old', 0]], 'most recent first, empty last');
  assert.deepEqual(tree.kids[0].entries.map((x) => x.id), ['r2', 'r1'], 'newest first');
  const y = tree.kids[1];
  assert.deepEqual(y.kids.map((k) => k.path), ['Yachts/Night']);
  assert.deepEqual(y.all.map((x) => x.id).sort(), ['y1', 'y2'], 'select all takes the folders inside');
  // viewer Details: the folder is in the Drive path
  const data = { root: 'ACTIVE', projects: [{ id: 'p1', name: 'T-Minus Tequila', group: [] }] };
  const ent = { project: 'p1', folder: 'Yachts/Night', images: [img('y.png')], filed: { 'concept-app/y.png': { p: 'p1', d: 'Yachts/Night', f: 'Images/y.png', s: 'ok' } } };
  assert.deepEqual(driveInfo(ent, data), { state: 'ok', path: 'ACTIVE/T-Minus Tequila/__comfy outputs/Yachts/Night/Images/y.png' });
  assert.equal(driveInfo({ ...ent, folder: 'Yachts' }, data).state, 'moving');
});

test('UI wiring: folder drill-down in the project picker, folder on the chip and with each run, nested sections in Files', () => {
  const pj = read('app/js/ui/projects.js');
  assert.match(pj, /showFolders\(p, /);
  assert.match(pj, /api\.newProjectFolder\(/);
  assert.match(pj, /export const getCurrentFolder/);
  assert.match(read('app/js/main.js'), /folder: getCurrentFolder\(\) \|\| undefined/);
  assert.match(read('app/js/main.js'), /api\.moveToProject\(ids, to\.project, to\.folder\)/);
  assert.match(read('app/js/ui/history-view.js'), /#folderSection\(/);
  assert.match(read('app/styles.css'), /\.history-session\.hfolder \{ margin-left: 12px/);
});

test('Concept Looks: one preset; only the picked model\'s graph is queued; the others are pruned', () => {
  const p = load('wf-concept-looks');
  assert.ok(p.ok, p.error);
  assert.deepEqual(p.manifest.params.model.options, ['zimage', 'flux']); // batch 38: Qwen-Image removed (it ignored the guide)
  assert.equal(p.manifest.params.model.default, 'zimage');
  assert.match(p.manifest.params.model.labels.flux, /FLUX\.1 Dev/);
  assert.match(p.manifest.params.model.info, /non-commercial/);
  assert.deepEqual(p.manifest.params.guide.options, ['edges', 'depth', 'pass', 'pose']);
  assert.equal(p.manifest.pruneSwitches, true);
  assert.deepEqual(p.manifest.branches, { param: 'model' });
  const loaders = (g) => Object.values(g).filter((n) => /UNETLoader|UnetLoaderGGUF|CheckpointLoader/.test(n.class_type)).map((n) => n.inputs.unet_name || n.inputs.ckpt_name);
  assert.deepEqual(loaders(applyPresetParams(p.manifest, p.workflow, { model: 'zimage' })), ['z_image_turbo_bf16.safetensors']);
  assert.deepEqual(loaders(applyPresetParams(p.manifest, p.workflow, { model: 'flux' })), ['flux1-dev-fp8-e4m3fn.safetensors']);
  for (const m of ['zimage', 'flux']) {
    const g = applyPresetParams(p.manifest, p.workflow, { model: m, guide: 'pose' });
    assert.ok(!Object.values(g).some((n) => n.class_type === 'ComfySwitchNode' && typeof n.inputs.switch === 'boolean'), 'fixed switches are gone');
    assert.equal(Object.values(g).filter((n) => n.class_type === 'SaveImage').length, 1);
    assert.ok(Object.values(g).some((n) => n.class_type === 'DWPreprocessor'), `${m}: pose`);
  }
  // when.all: Pose from shows for Z-Image + Pose only
  const pose = p.manifest.params.pose;
  assert.equal(paramActive(pose, { model: 'zimage', guide: 'pose' }, p.manifest.params), true);
  assert.equal(paramActive(pose, { model: 'flux', guide: 'pose' }, p.manifest.params), false);
  assert.equal(paramActive(pose, { model: 'zimage', guide: 'edges' }, p.manifest.params), false);
});

test('pruneGraph: a fixed switch is replaced by what it picks; nodes no output needs are dropped', () => {
  const g = pruneGraph({
    1: { class_type: 'LoadImage', inputs: { image: 'a.png' } },
    2: { class_type: 'Canny', inputs: { image: ['1', 0] } },
    3: { class_type: 'UNETLoader', inputs: { unet_name: 'missing.safetensors' } },
    4: { class_type: 'ComfySwitchNode', inputs: { switch: false, on_false: ['2', 0], on_true: ['3', 0] } },
    5: { class_type: 'SaveImage', inputs: { images: ['4', 0] } },
    6: { class_type: 'PrimitiveBoolean', inputs: { value: true } },
    7: { class_type: 'ComfySwitchNode', inputs: { switch: ['6', 0], on_false: ['1', 0], on_true: ['2', 0] } },
  });
  assert.deepEqual(Object.keys(g).sort(), ['1', '2', '5']);
  assert.deepEqual(g[5].inputs.images, ['2', 0]);
});

test('Concept Looks lists only the models that are installed (each checked on its own graph)', () => {
  const p = load('wf-concept-looks');
  // an object_info where every node exists and every file is listed, except FLUX.1 Dev
  const classes = new Set(Object.values(p.workflow).map((n) => n.class_type));
  const objectInfo = Object.fromEntries([...classes].map((c) => [c, { input: { required: {} } }]));
  objectInfo.UNETLoader = { input: { required: { unet_name: [['z_image_turbo_bf16.safetensors']] } } };
  const m = withInstalledBranches(p, p.manifest, { objectInfo });
  assert.deepEqual(m.params.model.options, ['zimage']);
  assert.equal(m.params.model.default, 'zimage');
  assert.ok(checkInstalled(applyPresetParams(p.manifest, p.workflow, { model: 'zimage' }), { objectInfo }).ok);
});

test('ⓘ card: every shipped preset has steps, when to use it and a time on the 5080; inputs come from its controls', () => {
  const ids = fs.readdirSync(path.join(ROOT, 'workflows/ai')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
  for (const id of ids) {
    const a = ABOUT[id];
    assert.ok(a && a.steps.length && a.when && a.time, `${id} needs an about entry`);
  }
  const p = load('wf-concept-looks');
  const card = presetAbout({ id: 'ai:wf-concept-looks', label: 'Concept Looks', description: p.manifest.description, ai: p.manifest, controls: { images: [{ title: 'Render or photo' }], prompt: [{ node: 'c2' }] } });
  assert.deepEqual(card.sections.map((s) => s.head), ['What it does', 'Steps', 'When to use it', 'You give it', 'License', 'Time on the RTX 5080']);
  assert.deepEqual(card.sections[3].list, ['Render or photo', 'A prompt']);
  const picker = read('app/js/ui/workflow-picker.js');
  assert.match(picker, /presetInfoButton\(rowName\(w\), \(\) => aboutCard\(w\)\)/);
});

test('small ones: batch 1 by default, Gallery opens the photos, models tab order, LoRA icon, retired presets map to their successors', () => {
  const panel = read('app/js/ui/prompt-panel.js');
  assert.match(panel, /negOn: false, batch: 1,/);
  assert.match(panel, /if \(!this\.state\.b32\) \{ this\.state\.batch = 1;/, 'a device on the old default of 4 starts on 1 once');
  const ref = read('app/js/ui/reference.js');
  assert.match(ref, /'Gallery'\)/);
  assert.doesNotMatch(ref, /'Pick'\)/);
  assert.match(ref, /startIn: 'pictures'/);
  const java = read('android/app/src/main/java/app/jesse/comfyconcept/MainActivity.java');
  assert.match(java, /MediaStore\.ACTION_PICK_IMAGES/);
  assert.match(read('android/app/src/main/java/app/jesse/comfyconcept/NativeBridge.java'), /public void galleryNext\(\)/);
  assert.match(read('app/index.html'), /id="btn-lora"[^>]*><i class="i i-lora-stack">/);
  assert.match(read('app/icons.css'), /\.i-lora-stack\{--svg:/);
  assert.match(read('app/js/ui/lora-manager.js'), /addFromComfy\(\)/);
  assert.match(read('app/js/ui/output-picker.js'), /multi = false, max = 100, onPickMany/);
  for (const old of ['ai:wf-concept-edges', 'ai:wf-concept-depth', 'ai:wf-concept-pose', 'ai:wf-concept-flux', 'ai:wf-concept-qwen']) assert.equal(resolvePresetId(old, []), 'ai:wf-concept-looks', old);
  assert.equal(resolvePresetId('ai:wf-voice-line-sfx', []), 'ai:tts-voxcpm2', 'batch 38: Voice from Prompt retired for VoxCPM2');
  const fb = load('wf-flipbook');
  assert.equal(fb.manifest.label, 'VFX Flipbook Sheet');
  assert.doesNotMatch(JSON.stringify(fb.manifest), /Ã/);
  const chord = load('wf-pbr-chord');
  assert.ok(Object.values(chord.workflow).some((n) => n.class_type === 'SaveImage' && /chord_rma$/.test(n.inputs.filename_prefix)));
});

test('Dec 2026: caution triangle by render time: none under 5 min, yellow 5-10, red 10+ (red: HunyuanVideo 1080p; yellow: SeedVR2 video 4x)', async () => {
  const { presetCaution } = await import('../../app/js/lib/preset-about.js');
  for (const id of ['ai:hunyuanvideo15-t2v', 'ai:hunyuanvideo15-i2v']) { const c = presetCaution({ id }); assert.equal(c.level, 'red'); assert.match(c.text, /1080p takes 80 to 90 minutes/); }
  assert.equal(presetCaution({ id: 'ai:seedvr2-7b-video' }).level, 'yellow');
  for (const c of Object.values(ABOUT).map((a) => a.caution).filter(Boolean)) assert.ok(['yellow', 'red'].includes(c.level) && c.text.length > 20);
  for (const id of ['ai:ltx25-t2v', 'ai:z-image-turbo', 'graph:x']) assert.equal(presetCaution({ id }), null);
  const picker = fs.readFileSync(new URL('../../app/js/ui/workflow-picker.js', import.meta.url), 'utf8');
  assert.match(picker, /presetCautionButton\(rowName\(w\), presetCaution\(w\)\)/);
  assert.match(fs.readFileSync(new URL('../../app/icons.css', import.meta.url), 'utf8'), /\.i-alert-triangle\{/);
});
