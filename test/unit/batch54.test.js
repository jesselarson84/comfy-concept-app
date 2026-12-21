// batch 54: LoRA Build quality (grey clean start, edits from the original, turnaround input + identity, close-ups, picture checks),
// the Files-only picker data, the Camera Angles Sharpen option and the Qwen check route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GREY_BG, CLEAN_START_PROMPT, CLEAN_START_STRONGER, planBase, planClaudeEdit, claudeEditPrompt, CLAUDE_EDIT_KEEP, planTurnaround, TURNAROUND_QUALITY, identityPrompt,
  planCharacter, defaultChanges, CHANGES, categoriesFor, coverage, CLOSEUP_COUNT, EXPRESSIONS,
} from '../../app/js/lib/lora-build.js';
import { cornerGrey, sharpness, isSoft } from '../../app/js/lib/pic-check.js';
import { historyOutputs } from '../../server/outputs.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const solid = (r, g, b, w = 40, h = 40) => { const data = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < data.length; i += 4) { data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255; } return { data, width: w, height: h }; };

test('clean start: one neutral grey constant is used for the clean start, Claude edits of it, and the plain background', () => {
  assert.match(GREY_BG, /neutral mid-grey/); assert.match(GREY_BG, /#808080/); assert.match(GREY_BG, /no warm or cream tint/);
  assert.ok(CLEAN_START_PROMPT.includes(GREY_BG), 'the clean start asks for the neutral grey');
  assert.doesNotMatch(CLEAN_START_PROMPT, /light-grey/);
  assert.match(CLEAN_START_PROMPT, /Eyes: both open, level, the same size/);
  assert.ok(planBase({ stronger: true }).prompt.endsWith(CLEAN_START_STRONGER) && !planBase().prompt.includes(CLEAN_START_STRONGER));
  const e = planClaudeEdit({ target: 'base', instruction: 'make the shirt blue', root: { filename: 'a.png' } });
  assert.ok(e.prompt.includes(GREY_BG) && /stays a/.test(e.prompt), 'a Claude edit of the clean start keeps the grey whatever is asked');
  assert.ok(!planClaudeEdit({ target: 'current', instruction: 'x', root: { filename: 'a.png' } }).prompt.includes(GREY_BG), 'later pictures may change the background');
  const own = planCharacter({ total: 2, changes: ['pose'] }).vars[0].prompt;
  assert.ok(own.includes(`Keep the plain ${GREY_BG}`), 'variety pictures keep the same grey, not just "the plain background"');
});

test('Claude edits are made from the original once, with every request together', () => {
  const root = { filename: 'start.png', subfolder: 'x', type: 'input' };
  const one = planClaudeEdit({ target: 'base', instructions: ['make the shirt blue'], root });
  assert.deepEqual(one.root, root); assert.deepEqual(one.src, root); assert.deepEqual(one.instructions, ['make the shirt blue']);
  const two = planClaudeEdit({ target: 'base', instructions: ['make the shirt blue', 'add a smile'], root });
  assert.deepEqual(two.src, root, 'the second request is still an edit of the ORIGINAL, not of the first result');
  assert.match(two.prompt, /1\) make the shirt blue\. 2\) add a smile\./);
  assert.match(two.prompt, /natural skin pores and texture, no smoothing/);
  assert.ok(CLAUDE_EDIT_KEEP.includes('Keep natural skin pores'));
  assert.equal(claudeEditPrompt(['smile']).includes('1)'), false, 'a single request is written plainly');
  // old call shape still works: src = the picture to edit
  assert.deepEqual(planClaudeEdit({ target: 'current', instruction: 'smile', src: root }).root, root);
});

test('turnaround: identity line, 8-step Lightning, strength 0.8 and the Sharpen pass; never the empty prompt', () => {
  const t = planTurnaround({ identity: 'grey hair, glasses on his head, blue-grey shirt' });
  assert.equal(t.length, 7);
  for (const v of t) {
    assert.match(v.prompt, /The same person: grey hair, glasses on his head, blue-grey shirt\./); assert.match(v.prompt, /Only the camera angle changes/);
    assert.equal(v.settings.lightning, '8'); assert.equal(v.settings.steps, 8); assert.equal(v.settings.strength, 0.8); assert.equal(v.settings.sharp, 'on');
    assert.ok(v.settings.azimuth && v.settings.elevation && v.settings.distance);
  }
  assert.deepEqual(TURNAROUND_QUALITY, { lightning: '8', steps: 8, strength: 0.8, sharp: 'on' });
  assert.match(identityPrompt(''), /^The same person\. /);
  assert.deepEqual(planTurnaround({ have: [{ cat: 'angles' }] }), []);
});

test('Camera Angles has the Sharpen option and a keep note the build fills', () => {
  const j = JSON.parse(read('workflows/ai/wf-camera-angles.json'));
  assert.deepEqual(j.preset.params.sharp.options, ['off', 'on']); assert.equal(j.preset.params.sharp.default, 'off');
  assert.equal(j.workflow['12'].inputs.images[0], '47', 'the saved picture is the sharpen switch');
  assert.equal(j.workflow['47'].inputs.on_false[0], '43'); assert.equal(j.workflow['47'].inputs.on_true[0], '46');
  assert.equal(j.workflow['45'].class_type, 'ImageUpscaleWithModel');
  assert.equal(j.workflow['7'].inputs.prompt[0], '49', 'the camera instruction is followed by the keep note');
  assert.match(j.workflow['48']._meta.title, /#prompt/);
});

test('Expression chip is on by default for characters and brings the face close-ups', () => {
  assert.ok(CHANGES.some((c) => c.id === 'expression' && c.label === 'Expression'));
  assert.ok(defaultChanges(false).includes('expression') && defaultChanges(true).includes('expression'));
  const r = planCharacter({ total: 6, changes: defaultChanges(false) });
  const close = r.vars.filter((v) => v.cat === 'closeups');
  assert.equal(close.length, CLOSEUP_COUNT); assert.equal(r.counts.closeups, CLOSEUP_COUNT);
  assert.equal(new Set(close.map((v) => v.label)).size, CLOSEUP_COUNT, 'a different expression each');
  for (const v of close) { assert.match(v.prompt, /Head-and-shoulders close-up/); assert.ok(v.prompt.includes(GREY_BG)); }
  assert.ok(r.vars.filter((v) => v.cat !== 'closeups').every((v) => /Their expression: /.test(v.prompt)), 'the variety pictures mix an expression in');
  assert.ok(EXPRESSIONS.length >= 6);
  const off = planCharacter({ total: 6, changes: ['pose', 'place'] });
  assert.equal(off.vars.filter((v) => v.cat === 'closeups').length, 0); assert.equal(off.counts.closeups, 0);
  assert.ok(categoriesFor('character').some((c) => c.id === 'closeups'));
  assert.ok(!coverage({ type: 'character', counts: { closeups: 0 }, vars: [] }).some((c) => c.id === 'closeups'), 'no close-up row in "what is missing" when none were asked for');
  assert.ok(coverage({ type: 'character', counts: { closeups: 4 }, vars: [] }).some((c) => c.id === 'closeups'));
  assert.equal(r.vars.filter((v) => v.prompt.includes('Both eyes are open, level')).length, r.vars.length, 'every edit prompt asks for good eyes');
});

test('picture checks: corner grey (warm beige fails) and sharpness', () => {
  assert.equal(cornerGrey(solid(128, 128, 128)).ok, true);
  const beige = cornerGrey(solid(190, 180, 160)); assert.equal(beige.ok, false); assert.equal(beige.warm, true);
  assert.equal(cornerGrey(solid(238, 238, 238)).ok, false, 'too light');
  assert.equal(cornerGrey(solid(60, 60, 60)).ok, false, 'too dark');
  assert.equal(cornerGrey(solid(130, 128, 126)).ok, true, 'a tiny drift is fine');
  const flat = solid(120, 120, 120, 32, 32), noisy = solid(120, 120, 120, 32, 32);
  for (let i = 0; i < noisy.data.length; i += 4) { const v = (i / 4) % 2 ? 60 : 180; noisy.data[i] = noisy.data[i + 1] = noisy.data[i + 2] = v; }
  assert.equal(sharpness(flat), 0); assert.ok(sharpness(noisy) > 1000);
  assert.equal(isSoft(10, 100), true); assert.equal(isSoft(80, 100), false); assert.equal(isSoft(5, 0), false);
});

test('Files picker data: history entries carry project, folder and device; the device never leaves the server', () => {
  const h = { list: () => [{ entries: [{ id: 'e1', promptId: 'p1', createdAt: 5, images: [{ filename: 'a.png', subfolder: 'concept-app' }], files: [], project: 'pr1', folder: 'f', device: 'tag1' }] }] };
  const [f] = historyOutputs(h);
  assert.equal(f.project, 'pr1'); assert.equal(f.folder, 'f'); assert.equal(f.device, 'tag1');
  const idx = read('server/index.js');
  assert.doesNotMatch(idx, /scanAppFolder\(dir/, '/api/outputs no longer scans the disk');
  assert.match(idx, /items\.map\(\(\{ device, \.\.\.f \}\) => f\)/);
  assert.match(idx, /if \(req\.kid\) list = list\.filter\(\(f\) => tag && f\.device === tag\)/);
  assert.match(idx, /kidsafe\.viewAllowed\(q, req\.deviceId\)/);
});

test('Qwen check route exists and the full-screen tap is more forgiving than 8 px', () => {
  assert.match(read('server/index.js'), /caption\|check\)\$/);
  assert.match(read('server/qwen.js'), /async function check\(/);
  const c = read('app/js/ui/claude.js');
  assert.doesNotMatch(c, /> 8\) moved = true/);
  assert.match(c, /wobble < 24 && Date\.now\(\) - t0 < 500/);
});
