// Batch 37: Android import pickers. "From this device" pickers open the file picker
// (Drive, Downloads, gallery) with no Camera choice; reference slots get a Files
// button; audio slots list audio files only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.js';

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const java = read('android/app/src/main/java/app/jesse/comfyconcept/MainActivity.java');
const chooser = java.slice(java.indexOf('private void launchFileChooser'), java.indexOf('private static boolean acceptsOnly('));

test('Android: no camera offered beside the file picker', () => {
  assert.doesNotMatch(java, /EXTRA_INITIAL_INTENTS/, 'the camera is never added to the picker');
  // the camera intents are only built inside the isCaptureEnabled branch
  const cap = chooser.indexOf('params.isCaptureEnabled() && !audioOnly');
  assert.ok(cap > 0);
  for (const m of chooser.matchAll(/captureIntent\(/g)) assert.ok(m.index > cap && m.index < cap + 600, 'captureIntent only for <input capture>');
  assert.match(chooser, /startActivityForResult\(pick, REQ_FILE_CHOOSER\)/, 'the document picker opens directly (Drive in its side menu)');
  assert.match(chooser, /Intent\.ACTION_OPEN_DOCUMENT/);
});

test('Android: audio pickers list audio only', () => {
  assert.match(chooser, /EXTRA_MIME_TYPES, new String\[\] \{"audio\/\*", "application\/ogg"\}/);
  assert.match(java, /private static boolean acceptsOnlyAudio/);
  assert.match(read('app/js/ui/file-inputs.js'), /audio: 'audio\/\*'/);
  assert.match(read('app/js/ui/import-sheet.js'), /audioFile: input\('audio\/\*'\)/);
});

test('Reference slots: Files button next to Gallery, no capture on it', () => {
  const ref = read('app/js/ui/reference.js');
  assert.match(ref, /dataset: \{ from: 'files' \}, onclick: \(\) => fileIn\.click\(\) \}, 'Files'/);
  assert.ok(ref.indexOf("'Gallery'") < ref.indexOf("'Files'") && ref.indexOf("'Files'") < ref.indexOf("'Camera'"));
  assert.match(ref, /const fileIn = h\('input', \{ type: 'file', accept: 'image\/\*', hidden: true/);
});

test('Picker inputs that are not cameras carry no capture attribute', () => {
  assert.match(read('app/js/ui/import-sheet.js'), /device: input\('image\/\*,video\/\*'\)/);
  assert.match(read('app/js/main.js'), /const photoPick = h\('input', \{ type: 'file', accept: 'image\/\*', hidden: true \}\)/);
  const lora = read('app/js/ui/lora-manager.js');
  assert.doesNotMatch(lora, /capture:/);
});

test('versionCode 8 and shell-v72', () => {
  assert.match(read('android/app/build.gradle'), /versionCode = 11/);
  assert.match(read('app/sw.js'), /shell-v([7-9][0-9]|[1-9][0-9]{2,})\b/);
});

// ---- Make Seamless: Pattern method, Auto by default (COMFY-78, COMFY-79) ----------------
import { applyPresetParams } from '../../app/js/lib/presets.js';

test('Make Seamless: Method is Auto / Join / Pattern / AI redraw, Auto by default', () => {
  const p = JSON.parse(read('workflows/ai/wf-make-seamless.json'));
  const m = p.preset.params.method;
  assert.deepEqual([m.options, m.default], [['auto', 'blend', 'pattern', 'redraw'], 'auto']);
  const wf = p.workflow;
  const id = (cls) => Object.keys(wf).find((k) => wf[k].class_type === cls);
  const pat = id('ConceptPatternTile');
  assert.ok(pat, 'the Pattern Tile node is in the graph');
  const save = wf[id('SaveImage')];
  const out = (params) => {
    const g = applyPresetParams(p.preset, wf, { ...Object.fromEntries(Object.entries(p.preset.params).map(([k, d]) => [k, d.default])), ...params });
    // follow the switches from Save Image back to what feeds it
    let link = save.inputs.images;
    for (;;) { const n = g[link[0]]; if (n.class_type !== 'ComfySwitchNode') return [n.class_type, n.inputs.mode]; link = g[n.inputs.switch[0]].inputs.value ? n.inputs.on_true : n.inputs.on_false; }
  };
  assert.deepEqual(out({}), ['ConceptPatternTile', 'auto'], 'Auto: the pattern tile, which falls back to the cut join');
  assert.deepEqual(out({ method: 'pattern' }), ['ConceptPatternTile', 'pattern']);
  assert.deepEqual(out({ method: 'redraw' }), ['ConceptVAEDecodeSeamless', undefined]);
  assert.deepEqual(out({ method: 'blend' }), ['ConceptPatternTile', 'cut'], 'batch 38: Join is the cut join (the option keeps its id, blend)');
  // batch 38: no fallback input any more; it works on the evened-out picture
  assert.equal(wf[pat].inputs.fallback, undefined);
  assert.equal(wf[wf[pat].inputs.image[0]]._meta.title, 'Even out lighting (on / off)');
  // redraw settings only show with AI redraw
  assert.deepEqual(p.preset.params.strength.when, { param: 'method', is: 'redraw' });
  assert.deepEqual(p.preset.params.steps.when, { param: 'method', is: 'redraw' });
  assert.match(m.info, /cannot undo perspective/);
});

test('Pattern Tile node: registered in the pack, same inputs as the object_info fixture', () => {
  const py = read('comfyui/ComfyUI-AIWorkflowMenu/pattern_tile.py');
  assert.match(py, /class ConceptPatternTile/);
  assert.match(py, /"mode": \(\["auto", "pattern", "cut"\]/);
  assert.match(read('comfyui/ComfyUI-AIWorkflowMenu/__init__.py'), /from \.pattern_tile import NODE_CLASS_MAPPINGS/);
  const oi = JSON.parse(read('test/fixtures/object-info.json')).ConceptPatternTile;
  assert.deepEqual([oi.input_order.required, oi.input_order.optional], [['image', 'direction', 'mode'], ['fallback', 'square']]);
  assert.ok(JSON.parse(read('comfyui/ComfyUI-AIWorkflowMenu/web/workflows/api/wf-make-seamless.json')), 'menu copy rebuilt');
});

// ---- Qwen check: no "empty prompt" flag; compare with the input picture (COMFY-80) --------
import { before, after } from 'node:test';
import { startStack, pngBytes } from './helpers.js';
let s;
before(async () => { s = await startStack({ stepMs: 20, folderWorkflows: false }); s.mock.files.set('output/concept-app/g1.png', pngBytes()); s.mock.files.set('input//carpet.png', pngBytes()); });
after(async () => { await s?.close(); });
const post = async (task, body) => { const r = await fetch(`${s.base}/api/qwen/${task}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const chats = async () => (await (await fetch(s.ollamaBase + '/mock/requests')).json()).filter((r) => r.path === '/api/chat');
const out = { filename: 'g1.png', subfolder: 'concept-app', type: 'output' };
const input = { filename: 'carpet.png', subfolder: '', type: 'input' };

test('auto-check with no prompt: compared with the input picture, never about the prompt', async () => {
  const r = await post('rank', { items: [{ image: out, prompt: '', task: 'Make Seamless: makes a texture tile', input }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.ranks[0].score, r.body.ranks[0].tag], [8, '']);
  const c = (await chats()).at(-1).body;
  const sys = c.messages.find((m) => m.role === 'system').content, user = c.messages.find((m) => m.role === 'user');
  assert.match(sys, /never mention a prompt/);
  assert.match(sys, /Compare the result with the picture it started from/);
  assert.equal(user.images.length, 2, 'the input picture first, then the result');
  assert.match(user.content, /^Tool: Make Seamless/);
  assert.doesNotMatch(user.content, /Prompt:/);
});

test('auto-check: a real problem still flags; an "empty prompt" answer never does', async () => {
  const r = await post('rank', { items: [{ image: out, prompt: '', task: 'GHOST', input }, { image: out, prompt: '', task: 'EMPTYBUG', input }, { image: out, prompt: '', task: 'EMPTYBUG' }] });
  assert.deepEqual(r.body.ranks.map((x) => x.tag), ['ghosting', '', '']);
  assert.equal(r.body.ranks[1].note, '');
  // with a prompt the usual check (and the input picture when there is one)
  const p = await post('rank', { items: [{ image: out, prompt: 'a cat', task: 'Qwen Edit', input }] });
  assert.equal(p.body.ranks[0].tag, '');
  const c = (await chats()).at(-1).body;
  assert.match(c.messages.find((m) => m.role === 'system').content, /You check AI-generated pictures/);
  assert.match(c.messages.find((m) => m.role === 'user').content, /Prompt: """a cat"""/);
});

test('the app sends the tool and the reference picture with each picture it checks', () => {
  const main = read('app/js/main.js');
  assert.match(main, /api\.askQwen\('rank', \{ items: items\.map\(checkItem\) \}\)/);
  assert.match(main, /function checkItem\(it\)[\s\S]*it\.meta\?\.reference[\s\S]*type: 'input'[\s\S]*return \{ image: it\.image, prompt: it\.meta\?\.prompt \|\| '', task, input \}/);
});
