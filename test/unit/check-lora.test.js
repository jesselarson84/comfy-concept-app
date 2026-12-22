// The overnight check, LoRA area: what a saved build keeps, "make more" and round 2 prompts, class words that are not people,
// the training queue's records, Wan pairs added from files, and the picker's names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import {
  BUILD_TYPES, CLOSEUP_COUNT, TURNAROUND_QUALITY, categoriesFor, coverage, defaultChanges, identityPrompt, keptSet, newProject, planBase, planCharacter,
  planClaudeEdit, planMore, planRound2, planTurnaround, progressOf, summary, thingOf,
  CAMERA_ANGLES, KLEIN_EDIT,
} from '../../app/js/lib/lora-build.js';
import { groupLoras, lorasFor, pickerName, pairFor } from '../../app/js/lib/loras.js';
import { cleanProject, createLoraBuilds } from '../../server/lora-builds.js';
import { LoraMeta, createLoraLibrary } from '../../server/lora-library.js';
import { createTrainer } from '../../server/trainer.js';
import { createQwen } from '../../server/qwen.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-lora-'));
const img = (filename) => ({ filename, subfolder: 'concept-app', type: 'output' });
const done = (v, pick = 'keep') => ({ ...v, status: 'done', pick, image: img(`${v.id}.png`) });

test('a saved build keeps everything the screens use (lora-02, lora-09, lora-28)', () => {
  const v = { ...done(planClaudeEdit({ target: 'current', instructions: ['a'.repeat(300), 'b'.repeat(300), 'c'.repeat(300)], root: img('root.png') })), srcLabel: 'clean start', checked: true, attempt: 2, retry: 1, flag: 'Eyes off', soft: true, sharp: 812, note: 'I made it again.', bg: { ok: false, reason: 'warm', lum: 140 }, eyes: { ok: false, same: true, problem: 'left eye' } };
  v.prompt = v.prompt.padEnd(2111, '.');
  const p = { ...newProject({ name: 'Pim' }), vars: [v], total: 16, changes: ['angle', 'place'], ideas: 'snow\na red scarf', identity: 'grey hair', baseSkipped: true, baseEdits: ['smile'], countsTouched: true, trainedSlug: 'pim-two', trainedFamily: 'zimage', trainedTrigger: 'pimtw3x' };
  const got = JSON.parse(JSON.stringify(cleanProject(JSON.parse(JSON.stringify(p)), p.id)));
  for (const k of ['total', 'changes', 'ideas', 'identity', 'baseSkipped', 'baseEdits', 'countsTouched', 'trainedSlug', 'trainedFamily', 'trainedTrigger']) assert.deepEqual(got[k], p[k], k);
  for (const k of ['prompt', 'srcLabel', 'checked', 'attempt', 'retry', 'flag', 'soft', 'sharp', 'note', 'bg', 'eyes', 'root', 'instructions']) assert.deepEqual(got.vars[0][k], v[k], k);
  // the values are capped, not trusted
  const bad = cleanProject({ ...p, total: 999, changes: ['angle', 'nope'], baseEdits: 'x', trainedFamily: '../x', vars: [{ ...v, attempt: 50, bg: 'x', root: { filename: '../../etc' }, instructions: { a: 1 } }] }, p.id);
  assert.equal(bad.total, 40); assert.deepEqual(bad.changes, ['angle']); assert.deepEqual(bad.baseEdits, []); assert.equal(bad.trainedFamily, '');
  assert.equal(bad.vars[0].attempt, 2); assert.equal(bad.vars[0].bg, null); assert.equal(bad.vars[0].root, null); assert.deepEqual(bad.vars[0].instructions, []);
});

test('a build saved before these keys existed opens and lists as before', () => {
  const dataDir = tmp(), dir = path.join(dataDir, 'lora-builds'); fs.mkdirSync(dir, { recursive: true });
  const old = { id: 'lbold123', name: 'Old', type: 'character', kind: 'character', step: 'pick', starts: [img('s.png')], trigger: '', classWord: 'dog', counts: { poses: 2 }, vars: [{ id: 'v1', cat: 'poses', label: 'x', preset: 'ai:flux3-klein-edit', prompt: 'x', settings: {}, from: 0, status: 'done', pick: 'keep', round: 1, image: img('a.png') }], round: 1, trainedSlug: '', updatedAt: 5 };
  fs.writeFileSync(path.join(dir, 'lbold123.json'), JSON.stringify(old));
  const b = createLoraBuilds({ dataDir });
  assert.equal(b.list().builds[0].kept, 2); assert.equal(b.list().builds[0].picked, 1);
  const p = b.put('lbold123', { project: b.get('lbold123') });
  assert.equal(p.total, undefined, 'absent stays absent: the screens use their defaults'); assert.equal(p.changes, undefined);
  assert.equal(p.vars.length, 1); assert.equal('root' in p.vars[0], false);
});

test('make more makes exactly the missing turnaround view, like the turnaround itself (lora-05)', () => {
  const p = { ...newProject({ name: 'Pim' }), starts: [img('s.png')], classWord: 'woman', identity: 'grey hair', counts: { angles: 7, poses: 1, closeups: 0, outfits: 1, light: 1 } };
  p.vars = planTurnaround({ identity: p.identity }).map((v) => done(v, v.label === 'Back view' ? 'reject' : 'keep'));
  const angles = coverage(p).filter((x) => x.id === 'angles');
  const add = planMore(p, angles, { changes: ['pose'] });
  assert.deepEqual(add.map((v) => v.label), ['Back view']);
  assert.equal(add[0].prompt, identityPrompt('grey hair'));
  for (const [k, x] of Object.entries(TURNAROUND_QUALITY)) assert.equal(add[0].settings[k], x);
  p.vars.push(add[0]);
  assert.deepEqual(planMore(p, angles, { changes: ['pose'] }), [], 'a view that is still being made is not made twice');
  assert.equal(planMore(p, [], { changes: defaultChanges(false) }).filter((v) => v.cat === 'angles').length, 0, 'no odd views when nothing is missing');
});

test('make more follows Keep clothing, the chips and the ideas, and still fills each group (lora-06)', () => {
  const p = { ...newProject({ name: 'Pim' }), starts: [img('s.png')], ideas: 'a red kite', counts: { angles: 7, poses: 6, outfits: 2, light: 3, closeups: 4 }, vars: [] };
  const add = planMore(p, [{ id: 'poses', missing: 6 }, { id: 'outfits', missing: 2 }, { id: 'light', missing: 3 }, { id: 'closeups', missing: 2 }], { changes: defaultChanges(true) });
  const n = (c) => add.filter((v) => v.cat === c).length;
  assert.deepEqual([n('poses'), n('outfits'), n('light'), n('closeups')], [6, 2, 3, 2]);
  assert.ok(add.every((v) => !/wearing|Dress them/.test(v.prompt)), 'the clothes are kept');
  assert.ok(add.filter((v) => v.cat !== 'closeups').every((v) => v.prompt.includes('a red kite')));
  assert.equal(planMore(p, [{ id: 'poses', missing: 60 }], { changes: ['pose'] }).length, 40, 'capped, no crash');
  assert.equal(planMore({ ...newProject({ type: 'style' }), vars: [] }, [{ id: 'subjects', missing: 3 }]).length, 3, 'other types as before');
});

test('the face close-ups are planned once (lora-16)', () => {
  const first = planCharacter({ total: 14, changes: defaultChanges(false) });
  assert.equal(first.vars.length, 14 + CLOSEUP_COUNT);
  assert.equal(planCharacter({ total: 14, changes: defaultChanges(false), have: first.vars }).vars.length, 14);
});

test('people: every prompt is word for word what was tuned with real renders; other class words get no person text (lora-15)', () => {
  const all = (classWord) => {
    const o = [];
    for (const stronger of [false, true]) o.push(planBase({ stronger, classWord }).prompt);
    for (const changes of [defaultChanges(false), defaultChanges(true), ['pose'], ['light', 'place']]) o.push(...planCharacter({ total: 40, changes, ideas: 'red scarf, snow', classWord }).vars.map((v) => `${v.label}|${v.prompt}`));
    o.push(...planTurnaround({ identity: 'grey hair', classWord }).map((v) => v.prompt), identityPrompt(''));
    o.push(planClaudeEdit({ target: 'base', instructions: ['a', 'b'], classWord }).prompt, planClaudeEdit({ target: 'x', instructions: ['a'], classWord }).prompt);
    return o;
  };
  const lists = BUILD_TYPES.flatMap((t) => categoriesFor(t.id).flatMap((c) => c.list.map((i) => `${i.label}|${i.prompt || ''}`)));
  const SAME = '3f8cc709502093ef8b72d296d109804f89da047ecf7e7066192726f2ad006b61'; // made with the texts of batch 54
  for (const w of ['', 'woman', 'old man', 'fisherman']) assert.equal(crypto.createHash('sha256').update([...all(w), ...lists].join('\n')).digest('hex'), SAME, w || '(empty)');
  for (const w of ['girls', 'old man with a beard', 'knight', 'model']) assert.equal(thingOf(w), '', w);
  for (const w of ['dog', 'guard dog', 'german shepherd', 'snowman', 'car model', 'robot']) assert.equal(thingOf(w), w);
  assert.equal(defaultChanges(false, 'dog').includes('outfit'), false); assert.equal(defaultChanges(false, 'woman').includes('outfit'), true);
  const dog = [planBase({ stronger: true, classWord: 'dog' }), ...planCharacter({ total: 20, changes: defaultChanges(false, 'dog'), classWord: 'dog' }).vars, ...planTurnaround({ classWord: 'dog' }), planClaudeEdit({ target: 'base', instructions: ['x'], classWord: 'dog' }), planClaudeEdit({ target: 'x', instructions: ['x'], classWord: 'dog' })];
  for (const v of dog) { assert.match(v.prompt, /same dog/i); assert.doesNotMatch(v.prompt, /person|skin|hair|\beyes?\b|wearing|shoulders|expression|\bthem\b/i); }
  const r2 = planRound2({ ...newProject(), classWord: 'dog', trigger: 'rex7x' }, 8);
  for (const v of r2) assert.doesNotMatch(v.prompt, /wearing|smiling|hands/);
});

test('round 2 asks each kind of build for something that makes sense (lora-14)', () => {
  const make = (type, x = {}) => planRound2({ ...newProject({ type }), trigger: 'pimbo6x', ...x }, 20).map((v) => v.prompt);
  const env = make('environment');
  assert.ok(env.includes('the pimbo6x place, seen from a high balcony') && env.includes('the pimbo6x place at sunrise') && env.every((s) => s.startsWith('the pimbo6x place')));
  assert.ok(make('architecture').includes('a building in pimbo6x style at sunrise')); assert.ok(make('architecture').includes('a small house, in pimbo6x style'));
  const asset = make('asset'); assert.ok(asset.includes('a hand tool in pimbo6x style')); assert.ok(asset.every((s) => !/the machine|the same family/.test(s)));
  const concept = make('concept'); assert.ok(concept.includes('a child doing the pimbo6x pose or effect') && concept.includes('an old man doing the pimbo6x pose or effect'));
  assert.ok(make('character', { classWord: 'woman' }).some((s) => s.includes('in a forest clearing, wearing')));
  assert.match(make('character', { trainedTrigger: 'newtok9x' })[0], /newtok9x/, 'the word the LoRA was really trained with');
});

test('the thin bar says what the training is doing (lora-13)', () => {
  const at = (state, round = 1, running = false) => progressOf({ ...newProject(), step: 'training', round }, { training: { state, running, value: 5, max: 10 } });
  assert.deepEqual([at('training', 1, true).who, at('training', 1, true).label], ['pc', 'Training']);
  assert.deepEqual([at('waiting').who, at('waiting').label], ['you', 'In the training queue']);
  for (const [s, l] of [['error', 'Training failed'], ['stopped', 'Training stopped'], ['interrupted', 'Training stopped']]) assert.deepEqual([at(s).who, at(s).label], ['you', l]);
  assert.equal(at('done').label, 'Rough LoRA trained'); assert.equal(at('done', 2).label, 'Final LoRA trained');
});

test('the builds list counts the kept pictures like Train does (lora-25)', () => {
  const p = { ...newProject(), starts: [img('s.png')], vars: [done(planBase()), done({ id: 'a', cat: 'poses', round: 1 })] };
  assert.equal(summary(p).kept, keptSet(p).length); assert.equal(summary(p).picked, 1);
});

// ---- the training queue's records ----
function trainerSetup() {
  const root = tmp(), dirs = Object.fromEntries(['input', 'output', 'models', 'data', 'tk'].map((d) => [d, path.join(root, d)]));
  for (const d of Object.values(dirs)) fs.mkdirSync(d);
  fs.mkdirSync(path.join(dirs.input, 'concept-train', 'pim'), { recursive: true });
  const meta = new LoraMeta(dirs.data);
  meta.put({ family: 'flux3', slug: 'pim', name: 'pim', trigger: 'pim7x', steps: 1500, state: 'done', source: 'trained', files: ['concept/flux3/pim.safetensors'] });
  const cfg = { dataDir: dirs.data, aiToolkitDir: dirs.tk, comfyInputDir: dirs.input, comfyOutputDir: dirs.output, comfyModelsDir: dirs.models };
  const fetchImpl = async (u) => ({ ok: true, json: async () => (String(u).endsWith('/queue') ? { queue_running: [] } : { system: { argv: [] } }) });
  let proc = null;
  const spawnImpl = () => { proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {}, pid: 0 }); return proc; };
  const t = createTrainer({ cfg, getComfyUrl: () => 'http://c', ollama: null, meta, fetchImpl, spawnImpl, env: {}, exists: () => true, tickMs: 1e9 });
  const add = (o = {}) => t.add({ family: 'flux3', folder: 'concept-train/pim', slug: 'pim', name: 'pim', trigger: 'other9x', steps: 500, ...o });
  return { t, meta, add, proc: () => proc, dataDir: dirs.data };
}
test('taking a re-training out of the queue leaves the finished LoRA its trigger word (lora-10)', async () => {
  const { t, meta, add } = trainerSetup();
  const j = await add(); assert.equal(meta.get('flux3', 'pim').trigger, 'other9x');
  await t.remove(j.id);
  assert.equal(meta.get('flux3', 'pim').trigger, 'pim7x'); assert.equal(meta.get('flux3', 'pim').state, 'done'); t.close();
});
test('a re-training that fails or is stopped does too; one that finishes replaces the record (lora-10)', async () => {
  for (const how of ['fail', 'stop']) {
    const { t, meta, add, proc } = trainerSetup();
    await add({ startNow: true }); assert.equal(meta.get('flux3', 'pim').state, 'training');
    if (how === 'stop') t.stop();
    proc().emit('exit', 1);
    assert.equal(meta.get('flux3', 'pim').trigger, 'pim7x', how); assert.equal(meta.get('flux3', 'pim').state, 'done', how); t.close();
  }
  const { t, meta, add, proc, dataDir } = trainerSetup();
  await add({ startNow: true });
  fs.mkdirSync(path.join(dataDir, 'training', 'pim'), { recursive: true }); fs.writeFileSync(path.join(dataDir, 'training', 'pim', 'pim.safetensors'), 'x');
  proc().emit('exit', 0);
  assert.deepEqual([meta.get('flux3', 'pim').trigger, meta.get('flux3', 'pim').state], ['other9x', 'done']); t.close();
});

test('the two halves of a Wan 2.2 LoRA added from files stay one pair (lora-11)', async () => {
  const root = tmp(), output = path.join(root, 'output'); fs.mkdirSync(output);
  const cfg = { dataDir: root, comfyInputDir: root, comfyOutputDir: output, comfyModelsDir: root };
  const meta = new LoraMeta(root);
  const lib = createLoraLibrary({ cfg, getComfyUrl: () => 'http://c', meta, fetchImpl: async () => ({ ok: true, json: async () => ({ system: { argv: [] } }) }) });
  const body = () => { const b = Buffer.alloc(32, 0x20); b.writeBigUInt64LE(20n, 0); b[8] = 0x7b; return Readable.from([b]); };
  const a = await lib.importFile(body(), { family: 'wan22', name: 'My_Style_high_noise.safetensors' });
  const b = await lib.importFile(body(), { family: 'wan22', name: 'My Style LowNoise' });
  assert.deepEqual([a.file, b.file], ['concept/wan22/my-style_high_noise.safetensors', 'concept/wan22/my-style_low_noise.safetensors']);
  const files = [a.file, b.file];
  const [e, ...more] = groupLoras(files); assert.equal(more.length, 0); assert.equal(e.pair, true); assert.equal(e.slug, 'my-style');
  assert.deepEqual(meta.get('wan22', 'my-style').files, files); assert.equal(lorasFor(files, 'wan22').length, 1);
  assert.equal((await lib.importFile(body(), { family: 'zimage', name: 'x_high_noise' })).file, 'concept/zimage/x-high-noise.safetensors', 'only Wan has halves');
  assert.equal(pairFor(files[0], 'wan2.2_t2v_low_noise_14B.safetensors'), files[1]);
});

test('the picker shows the Library\'s names (lora-24)', () => {
  assert.equal(pickerName('zimage_flow_dpo_lighting.safetensors'), 'Lighting Fix');
  const prefs = { 'concept/flux3/pim': { label: 'My robot' } };
  assert.equal(pickerName('concept\\flux3\\pim.safetensors', prefs), 'My robot'); assert.equal(pickerName('concept/flux3/pim_step250.safetensors', prefs), 'My robot (step 250)');
  assert.equal(pickerName('concept/flux3/pim.safetensors'), 'pim');
});

test('Qwen is told what it looks at: a dog is not checked as a person (lora-15)', async () => {
  const sent = [];
  const fetchImpl = async (u, o) => {
    if (/\/api\/chat|\/api\/generate/.test(u) && o?.body) { const b = JSON.parse(o.body); if (b.messages) sent.push(b.messages.map((m) => m.content).join('\n')); return { ok: true, status: 200, json: async () => ({ message: { content: '{"eyes_ok": false, "same_person": true, "problem": "", "who": "brown dog"}' } }) }; }
    if (/\/view/.test(u)) return { ok: true, status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => new ArrayBuffer(64) };
    return { ok: true, status: 200, json: async () => ({ models: [{ name: 'qwen4:35b-a3b' }], queue_running: [], queue_pending: [] }) };
  };
  const q = createQwen({ getOllamaUrl: () => 'http://o', getComfyUrl: () => 'http://c', fetchImpl, freeVramMB: async () => 99999 });
  const dog = await q.check({ image: img('a.png'), other: img('b.png'), classWord: 'dog' });
  assert.equal(dog.eyes_ok, true, 'never judged by its eyes'); assert.match(sent.at(-1), /same dog/); assert.doesNotMatch(sent.at(-1), /person made|hair/);
  const who = await q.check({ image: img('a.png'), other: img('b.png'), classWord: 'woman' });
  assert.equal(who.eyes_ok, false); assert.match(sent.at(-1), /pictures of a person/);
});

test('close-ups of an animal or an object: the other sides are made with Camera Angles (Klein kept the front view)', () => {
  const close = (classWord) => planCharacter({ total: 1, changes: ['expression'], classWord }).vars.filter((v) => v.cat === 'closeups');
  const [front, left, right, top] = close('teapot');
  assert.equal(front.preset, KLEIN_EDIT);
  for (const [v, view, height] of [[left, 'left side view', 'eye-level'], [right, 'right side view', 'eye-level'], [top, 'front view', 'high-angle']]) {
    assert.equal(v.preset, CAMERA_ANGLES, v.label);
    assert.ok(v.settings.azimuth.includes(view) && v.settings.elevation.includes(height) && v.settings.distance === 'close-up' && v.settings.sharp === 'on', JSON.stringify(v.settings));
    assert.match(v.prompt, /^The same teapot\. .*Only the camera angle changes\.$/);
  }
  assert.ok(close('woman').every((v) => v.preset === KLEIN_EDIT), 'a person keeps the face close-ups with an expression each');
});
