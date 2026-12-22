// Batch 41 (COMFY-225 to 229): the guided LoRA builder, rare trigger words + class word, Klein timings and no
// previews by default, the tagger and Qwen stay off the GPU while a LoRA trains, Claude chat on-topic only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStack, pngBytes, ROOT } from './helpers.js';
import { HistoryStore } from '../../server/history.js';
import { createTagger } from '../../server/tagger.js';
import { createQwen } from '../../server/qwen.js';
import { createLoraBuilds, cleanProject } from '../../server/lora-builds.js';
import {
  defaultTrigger, triggerAdvice, useLine, cleanClassWord, defaultSettings, cleanSettings, jobMinutes, sampleCost, samplePromptTemplates, TRAINABLE, SAMPLE_SECONDS,
} from '../../app/js/lib/loras.js';
import {
  BUILD_TYPES, typeOf, categoriesFor, defaultCounts, planVariations, planRound2, keptSet, coverage, hasBackView, counts, progressOf, summary, newProject, makeMinutes, TRAIN_MIN, KLEIN_EDIT, CAMERA_ANGLES, KLEIN_T2I,
} from '../../app/js/lib/lora-build.js';

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// ---- 229: a rare trigger plus a class word --------------------------------------------------
test('229: the default trigger is a rare made-up token, and name-like words are warned about', () => {
  assert.match(defaultTrigger('pimbo'), /^pimbo\dx$/);
  assert.equal(defaultTrigger('pimbo'), defaultTrigger('pimbo'), 'the same name always gives the same token');
  assert.match(defaultTrigger('keeper-my-character'), /^keeper\dx$/);
  assert.equal(defaultTrigger(''), 'ztok7x');
  assert.equal(triggerAdvice('pimbo7x').level, 'ok');
  assert.equal(triggerAdvice('').level, 'ok');
  const name = triggerAdvice('Sarah', 'sarah');
  assert.equal(name.level, 'warn'); assert.match(name.text, /common first name/); assert.match(name.suggestion, /^sarah\dx$/);
  const word = triggerAdvice('pimbo', 'pimbo');
  assert.equal(word.level, 'note'); assert.match(word.text, /made-up word with a number/);
  assert.equal(cleanClassWord('  Robot!! '), 'robot'); assert.equal(cleanClassWord('big  Dog 2'), 'big dog');
});

test('229: "use it like" line, sample prompts with the class word, Qwen caption form', async () => {
  assert.equal(useLine('pimbo7x', 'robot'), 'Use it like: pimbo7x robot, <what it is doing and where>');
  assert.match(useLine('pimbo7x', ''), /<class word, e\.g\. robot or woman>/);
  assert.equal(useLine('inkx3', '', 'style'), 'Use it like: <what you want>, in inkx3 style');
  assert.deepEqual(samplePromptTemplates('pimbo7x', 'character', 'robot'), ['pimbo7x robot, portrait', 'pimbo7x robot, full body', 'pimbo7x robot in a forest, side view']);
  assert.match(samplePromptTemplates('inkx3', 'style', 'robot')[0], /in inkx3 style/, 'a style has no class word');
  const seen = [];
  const qwen = createQwen({ getOllamaUrl: () => 'http://o', getComfyUrl: () => 'http://c', fetchImpl: async (url, o = {}) => {
    const u = String(url);
    if (u.endsWith('/queue')) return new Response(JSON.stringify({ queue_running: [], queue_pending: [] }));
    if (u.includes('/view?')) return new Response(pngBytes());
    seen.push(JSON.parse(o.body)); return new Response(JSON.stringify({ message: { content: '{"prompt":"sitting on a sofa, front view, warm light"}' } }));
  } });
  const r = await qwen.caption({ image: { filename: 'a.png', subfolder: 'concept-train/x', type: 'input' }, trigger: 'pimbo7x', classWord: 'robot', kind: 'character' });
  assert.equal(r.caption, 'photo of pimbo7x robot, sitting on a sofa, front view, warm light');
  assert.match(seen[0].messages[0].content, /photo of pimbo7x robot,/);
  const st = await qwen.caption({ image: { filename: 'a.png', subfolder: 'x', type: 'input' }, trigger: 'inkx3', classWord: 'robot', kind: 'style' });
  assert.doesNotMatch(st.caption, /robot/);
});

test('229: the trainer keeps the class word with the job and the LoRA record', () => {
  const src = read('server/trainer.js');
  assert.match(src, /classWord: kind === 'style' \? '' : cleanClassWord\(body\.classWord\)/);
  assert.match(src, /classWord: job\.classWord \|\| null/);
});

// ---- 228: Klein timings, previews off ---------------------------------------------------------
test('228: Klein is 3.0 s/step, ~25 s load, previews off by default and priced when on', () => {
  assert.equal(TRAINABLE.flux3.secPerStep, 3.0); assert.equal(TRAINABLE.flux3.loadSec, 25);
  assert.equal(SAMPLE_SECONDS.flux3, 180);
  assert.equal(defaultSettings('character', 'flux3', 15).sampleEvery, 0);
  assert.equal(defaultSettings('character', 'flux3', 15).saveEvery, 250, 'checkpoints every 250 stay');
  assert.equal(defaultSettings('character', 'zimage', 15).sampleEvery, 250, 'other models keep their previews');
  assert.equal(cleanSettings({}, { kind: 'character', family: 'flux3', pictures: 15 }).sampleEvery, 0);
  // 500 steps = 26 min; 1500 steps = 82 min (steps 1500 * 3.0 + 25 s); the rounding is to 5 minutes
  assert.equal(jobMinutes('flux3', { steps: 500, resolution: 1024, sampleEvery: 0 }, 1), 25);
  assert.equal(jobMinutes('flux3', { steps: 1500, resolution: 1024, sampleEvery: 0 }, 1), 75);
  const withPreviews = jobMinutes('flux3', { steps: 500, resolution: 1024, sampleEvery: 250 }, 1);
  assert.ok(withPreviews > 3 * 25, `previews make it far slower (${withPreviews} min)`);
  assert.deepEqual(sampleCost('flux3', { steps: 500, sampleEvery: 250 }, 1), { seconds: 3 * (180 + 300), rounds: 3 });
  assert.equal(sampleCost('flux3', { steps: 500, sampleEvery: 0 }, 1).seconds, 0);
  const ui = read('app/js/ui/lora-manager.js');
  assert.match(ui, /Previews slow FLUX 3 Klein training a lot/);
});

// ---- 227: the tagger and Qwen stay off the GPU while a LoRA trains ---------------------------------
function tagRig({ blocked }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-b41-'));
  const history = new HistoryStore(dir);
  const calls = []; let t = 0;
  const fetchImpl = async (url, o = {}) => {
    const u = String(url); calls.push({ url: u, body: o.body ? JSON.parse(o.body) : null });
    if (u.endsWith('/queue')) return new Response(JSON.stringify({ queue_running: [], queue_pending: [] }));
    if (u.includes('/view?')) return new Response(pngBytes());
    if (u.endsWith('/api/generate')) return new Response(JSON.stringify({ response: JSON.stringify({ genre: ['sci-fi'], mood: ['epic'], palette: ['neon'], setting: ['city-street'], lighting: ['neon-lit'], medium: ['3d-render'] }), done: true }));
    return new Response('{}', { status: 404 });
  };
  const tagger = createTagger({ history, dataDir: dir, getComfyUrl: () => 'http://comfy', getOllamaUrl: () => 'http://ollama', gpuUtil: async () => 3, fetchImpl, now: () => t, quietMs: 1000, blocked });
  return { history, tagger, calls, advance: (ms) => { t += ms; } };
}

test('227: while a LoRA trains the tagger pauses, unloads Ollama, and never calls it to tag', async () => {
  const state = { why: 'a LoRA ("pimbo") is training' };
  const r = tagRig({ blocked: () => state.why });
  await r.history.add({ workflow: 'x', prompt: 'a', images: [{ filename: 'a.png', subfolder: 'concept-app', type: 'output' }] });
  for (let i = 0; i < 3; i++) { r.advance(5000); const s = await r.tagger.tick(); assert.deepEqual([s.status, s.reason], ['paused', 'a LoRA ("pimbo") is training']); }
  const gens = r.calls.filter((c) => c.url.endsWith('/api/generate'));
  assert.ok(gens.length >= 3 && gens.every((c) => c.body.keep_alive === 0 && !c.body.images), 'only unload calls, no tagging');
  assert.equal(r.history.data.entries[0].tags, undefined);
  state.why = null; r.advance(5000);
  assert.equal((await r.tagger.tick()).status, 'waiting', 'training over: the quiet clock starts again');
  r.advance(2000);
  assert.equal((await r.tagger.tick()).tagged, 1, 'then it tags again');
});

test('227: Qwen refuses while a LoRA trains (code busy, so kid mode waits) and unloads', async () => {
  const calls = [];
  let training = 'a LoRA ("pimbo") is training';
  const qwen = createQwen({ getOllamaUrl: () => 'http://o', getComfyUrl: () => 'http://c', trainingNow: () => training, fetchImpl: async (url, o = {}) => {
    calls.push({ url: String(url), body: o.body ? JSON.parse(o.body) : null });
    if (String(url).endsWith('/queue')) return new Response(JSON.stringify({ queue_running: [], queue_pending: [] }));
    return new Response(JSON.stringify({ message: { content: '{"ok":true,"category":"","reason":""}' } }));
  } });
  await assert.rejects(() => qwen.moderate({ text: 'a cat' }), (e) => e.code === 'busy' && e.status === 409 && /training/.test(e.message));
  assert.ok(calls.some((c) => c.url.endsWith('/api/generate') && c.body.keep_alive === 0), 'unloaded');
  assert.ok(!calls.some((c) => c.url.endsWith('/api/chat')), 'no chat call');
  training = null;
  assert.equal((await qwen.moderate({ text: 'a cat' })).ok, true);
});

test('227: the server wires the trainer into the tagger and Qwen', async () => {
  const s = await startStack({ stepMs: 20, folderWorkflows: false, appOptions: { trainer: { status: () => ({ running: true, name: 'pimbo' }), view: () => ({ jobs: [] }), busySlugs: () => new Set(), available: () => true } } });
  try {
    assert.deepEqual([s.app.tagger.status().status], ['waiting']);
    const r = await fetch(`${s.base}/api/qwen/write`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ field: 'prompt', text: 'a cat', form: {} }) });
    assert.equal(r.status, 409); const b = await r.json(); assert.equal(b.code, 'busy'); assert.match(b.error, /pimbo/);
  } finally { await s.close(); }
});

// ---- 226: Claude chat only about Comfy UI -----------------------------------------------------------
test('226: the Claude chat prompt declines anything unrelated, for every user', () => {
  const src = read('server/claude.js');
  assert.match(src, /You are here only to help the user make things in this app/);
  assert.match(src, /You do NOT answer anything unrelated, for any user: no weather, news, games/);
  assert.match(src, /offer one concrete thing you can do here/);
});

// ---- 225: the guided LoRA builder ---------------------------------------------------------------------
test('225: eight types, each with a plan; characters get angles (Camera Angles), poses, outfits, light (Klein edit)', () => {
  assert.deepEqual(BUILD_TYPES.map((t) => t.id), ['character', 'style', 'theme', 'environment', 'architecture', 'mood', 'asset', 'concept']);
  assert.deepEqual(BUILD_TYPES.map((t) => t.kind), ['character', 'style', 'style', 'style', 'style', 'style', 'style', 'style'], 'the two training presets are reused');
  const cats = categoriesFor('character');
  assert.deepEqual(cats.map((c) => [c.id, c.preset]), [['angles', CAMERA_ANGLES], ['poses', KLEIN_EDIT], ['outfits', KLEIN_EDIT], ['light', KLEIN_EDIT], ['closeups', KLEIN_EDIT]]);
  for (const t of BUILD_TYPES) for (const c of categoriesFor(t.id)) { assert.ok(c.list.length >= 7 && c.target >= 3, `${t.id}/${c.id}`); for (const i of c.list) assert.ok(i.label); }
  for (const f of ['wf-camera-angles', 'flux3-klein-edit', 'flux3-klein-t2i']) assert.ok(fs.existsSync(path.join(ROOT, 'workflows/ai', f + '.json')), f);
  assert.equal(CAMERA_ANGLES, 'ai:wf-camera-angles'); assert.equal(KLEIN_T2I, 'ai:flux3-klein-t2i');
  // the camera angle settings are real options of the preset
  const params = JSON.parse(read('workflows/ai/wf-camera-angles.json')).preset.params;
  for (const a of categoriesFor('character')[0].list) { assert.ok(params.azimuth.options.includes(a.settings.azimuth), a.label); assert.ok(params.elevation.options.includes(a.settings.elevation)); assert.ok(params.distance.options.includes(a.settings.distance)); }
  const klein = JSON.parse(read('workflows/ai/flux3-klein-edit.json')).preset.params.change;
  for (const t of BUILD_TYPES) for (const c of categoriesFor(t.id)) for (const i of c.list) if (i.settings?.change !== undefined) assert.ok(i.settings.change >= klein.min && i.settings.change <= klein.max, `${t.id}: change ${i.settings.change}`);
});

test('225: the plan, round 2, kept set, coverage and progress', () => {
  const p = newProject({ type: 'character', name: 'Pimbo', starts: [{ filename: 'a.png', subfolder: 'concept-build/x', type: 'input' }] });
  assert.equal(p.kind, 'character'); assert.equal(p.step, 'pictures');
  assert.deepEqual(p.counts, { angles: 7, poses: 6, outfits: 4, light: 4, closeups: 4 });
  assert.equal(defaultCounts('theme', 1).objects, 12);
  const vars = planVariations('character', p.counts, { starts: 1 });
  assert.equal(vars.length, 25);
  assert.equal(vars.filter((v) => v.cat === 'angles').length, 7);
  assert.ok(vars.filter((v) => v.cat === 'angles').every((v) => v.preset === CAMERA_ANGLES && v.settings.azimuth));
  assert.ok(vars.filter((v) => v.cat === 'poses').every((v) => v.preset === KLEIN_EDIT && /keep the same facial features, age, skin, hair and body build/.test(v.prompt) && !/clothing/.test(v.prompt)));
  assert.equal(new Set(vars.map((v) => v.id)).size, 25);
  // a second round of the same plan uses the next ideas / a new lap, never the same prompt twice in a row
  const more = planVariations('character', { poses: 8 }, { starts: 1, have: vars });
  assert.equal(more.length, 8); assert.notEqual(more[0].prompt, vars.find((v) => v.cat === 'poses').prompt);
  assert.equal(makeMinutes(21), 14);
  p.vars = vars.map((v, i) => ({ ...v, status: i < 12 ? 'done' : 'making', image: i < 12 ? { filename: `p${i}.png`, subfolder: '', type: 'output' } : null, pick: i < 6 ? 'keep' : i < 8 ? 'reject' : null }));
  assert.deepEqual(counts(p), { total: 25, done: 12, making: 13, failed: 0, keep: 6, reject: 2, toPick: 4 });
  assert.equal(keptSet(p).length, 7, 'the starting picture + 6 kept');
  assert.deepEqual(coverage(p).map((c) => [c.id, c.kept]), [['angles', 6], ['poses', 0], ['outfits', 0], ['light', 0], ['closeups', 0]]);
  assert.equal(hasBackView(p), true, 'the back angle is among the kept angles');
  p.step = 'making';
  const pr = progressOf(p);
  assert.equal(pr.who, 'pc'); assert.ok(pr.fraction > 0.3 && pr.fraction < 0.5);
  p.step = 'pick'; assert.equal(progressOf(p).who, 'pc', 'still making while picking'); p.vars.forEach((v) => { v.status = 'done'; }); assert.equal(progressOf(p).who, 'you');
  p.step = 'done'; assert.equal(progressOf(p).fraction, 1);
  assert.equal(summary(p).thumb.filename, 'a.png');
  const r2 = planRound2({ ...p, trigger: 'pimbo7x', classWord: 'robot', vars: [] }, 4, { slug: 'pimbo', file: 'concept/flux3/pimbo.safetensors' });
  assert.equal(r2.length, 4); assert.ok(r2.every((v) => v.preset === KLEIN_T2I && v.lora === 'concept/flux3/pimbo.safetensors' && v.round === 2 && /^photo of pimbo7x robot, /.test(v.prompt)));
  const r2s = planRound2({ ...newProject({ type: 'style' }), trigger: 'inkx3', vars: [] }, 3, {});
  assert.ok(r2s.every((v) => /, in inkx3 style$/.test(v.prompt)));
  assert.ok(TRAIN_MIN === 15);
});

test('225: projects are saved on the PC, checked, listed with a progress bar, and deleted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-lb-'));
  const jobs = [{ slug: 'pimbo', state: 'training', running: true, value: 100, max: 500 }];
  const lb = createLoraBuilds({ dataDir: dir, trainer: { view: () => ({ jobs }) } });
  assert.deepEqual(lb.list(), { builds: [] });
  const p = lb.create({ project: { type: 'theme', name: 'Primal axe', starts: [{ filename: 'a.png', subfolder: 'concept-build/q', type: 'input' }, { filename: '../evil.png' }], trigger: 'axe 7x!', classWord: 'Axe!!' } });
  assert.match(p.id, /^lb[a-z0-9]+$/); assert.equal(p.kind, 'style'); assert.equal(p.starts.length, 1, 'an unsafe picture name is dropped'); assert.equal(p.trigger, 'axe7x');
  const saved = lb.put(p.id, { project: { ...p, step: 'making', vars: [{ id: 'v1', cat: 'objects', label: 'a bow', preset: KLEIN_EDIT, prompt: 'x', settings: { change: 1, bad: { x: 1 }, 'bad key': 2 }, status: 'done', pick: 'keep', image: { filename: 'o.png', subfolder: 'concept-app', type: 'output' } }, { id: 'v2', status: 'weird', pick: 'maybe' }] } });
  assert.deepEqual(saved.vars[0].settings, { change: 1 }); assert.equal(saved.vars[1].status, 'waiting'); assert.equal(saved.vars[1].pick, null);
  const l = lb.list().builds;
  assert.equal(l.length, 1); assert.equal(l[0].name, 'Primal axe'); assert.equal(l[0].typeLabel, 'Theme / design language'); assert.equal(l[0].progress.who, 'pc'); assert.equal(l[0].thumb.filename, 'a.png');
  lb.put(p.id, { project: { ...saved, step: 'training', trainedSlug: 'pimbo' } });
  const t = lb.list().builds[0].progress;
  assert.equal(t.who, 'pc'); assert.ok(t.fraction > 0.82 && t.fraction < 0.92, `training moves the bar (${t.fraction})`);
  assert.throws(() => lb.get('lb../../x'), /Not found/); assert.throws(() => lb.put('nope', { project: {} }), /Not found/);
  assert.deepEqual(lb.remove(p.id), { ok: true }); assert.deepEqual(lb.list(), { builds: [] });
  assert.throws(() => cleanProject(null, 'lbabc'), /No project/);
});

test('225: the server routes (list / create / save / read / delete)', async () => {
  const s = await startStack({ stepMs: 20, folderWorkflows: false });
  try {
    const j = async (m, u, b) => { const r = await fetch(s.base + u, { method: m, headers: b ? { 'Content-Type': 'application/json' } : undefined, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: await r.json() }; };
    assert.deepEqual((await j('GET', '/api/lora-builds')).body, { builds: [] });
    const c = await j('POST', '/api/lora-builds', { project: { type: 'character', name: 'Pimbo' } });
    assert.equal(c.status, 201); const id = c.body.id;
    const u = await j('PUT', `/api/lora-builds/${id}`, { project: { ...c.body, step: 'plan', classWord: 'robot' } });
    assert.equal(u.status, 200); assert.equal(u.body.step, 'plan');
    assert.equal((await j('GET', `/api/lora-builds/${id}`)).body.classWord, 'robot');
    assert.equal((await j('GET', '/api/lora-builds')).body.builds[0].stepLabel, 'Plan');
    assert.equal((await j('GET', '/api/lora-builds/lbmissing')).status, 404);
    assert.equal((await j('DELETE', `/api/lora-builds/${id}`)).status, 200);
    assert.equal((await j('DELETE', `/api/lora-builds/${id}`)).status, 404);
  } finally { await s.close(); }
});

test('225: the Build tab is wired (tab, hand-off to Train, generation through the queue, offline shell)', () => {
  const m = read('app/js/ui/lora-manager.js'), b = read('app/js/ui/lora-builder.js'), main = read('app/js/main.js'), sw = read('app/sw.js');
  assert.match(m, /tab\('library', 'Library'\), tab\('build', 'Build'\), tab\('train', 'Train'\), tab\('queue'/);
  assert.match(m, /startTrainFrom\(\{ files, name, trigger, classWord, kind, about, family, steps, buildId \}\)/);
  assert.match(main, /generate: \(job\) => builderGenerate\(job\), queue, comfy/);
  assert.match(main, /async function builderGenerateNow\(/);
  assert.match(b, /Camera/); assert.match(b, /Files on this device/); assert.match(b, /'Comfy UI'/);
  assert.match(sw, /\/js\/ui\/lora-builder\.js/); assert.match(sw, /\/js\/lib\/lora-build\.js/);
  assert.match(sw, /shell-v\d+/);
  const css = read('app/styles.css');
  assert.match(css, /\.lb-bar i \{[^}]*background: #5b8def/); assert.match(css, /\.lb-bar\.pc i \{ background: #c9a14a/);
});

import { planCharacter, defaultChanges, CAMERA_VIEWS } from '../../app/js/lib/lora-build.js';
test('claude panel batch: one-screen character plan mixes the ticked changes, every Klein picture has a camera view and a head direction', () => {
  const { vars, counts } = planCharacter({ total: 14, changes: defaultChanges(false), ideas: 'rainy street, red scarf', starts: 1 });
  assert.equal(vars.length, 18, '14 + 4 face close-ups (Expression chip)');
  assert.equal(vars.filter((v) => v.cat === 'angles').length, 0, 'the turnaround is its own step, not part of the plan');
  const klein = vars.filter((v) => v.cat !== 'closeups');
  assert.ok(klein.every((v) => /CAMERA \(important, follow it\): seen/.test(v.prompt) && /NOT copied/.test(v.prompt) && /Lit by/.test(v.prompt) && /wearing/.test(v.prompt)));
  assert.ok(klein.some((v) => /rainy street/.test(v.prompt)) && klein.some((v) => /red scarf/.test(v.prompt)));
  assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), 18);
  assert.ok(new Set(klein.map((v) => v.prompt.match(/CAMERA \(important, follow it\): ([^.]*)\./)[1])).size >= 3);
  assert.ok(CAMERA_VIEWS.length >= 6);
});
import { planTurnaround, TURNAROUND, trainSet } from '../../app/js/lib/lora-build.js';
test('turnaround: 7 fixed Camera Angles views from the clean start, made once, kept for training', () => {
  assert.equal(TURNAROUND.length, 7);
  const t = planTurnaround({ starts: 1 });
  assert.deepEqual(t.map((v) => v.label), ['Front right, eye level', 'Right side', 'Back right', 'Back view', 'Back left', 'Left side', 'Front left']);
  assert.ok(t.every((v) => v.cat === 'angles' && v.preset === CAMERA_ANGLES && v.from === 0 && v.round === 1));
  assert.deepEqual(planTurnaround({ starts: 1, have: t }), [], 'made once');
  const p = { starts: [{ filename: 's.png' }], vars: [...t.map((v, i) => ({ ...v, pick: 'keep', image: { filename: `t${i}.png` } })), ...Array.from({ length: 30 }, (_, i) => ({ id: `k${i}`, cat: 'poses', label: 'x', pick: 'keep', round: 1, image: { filename: `k${i}.png` } }))] };
  const { use } = trainSet(p, 20);
  assert.equal(use.filter((x) => x.cat === 'angles').length, 7, 'the turnaround always goes to training');
  assert.equal(defaultCounts('character', 1).angles, 7); assert.equal(defaultCounts('character', 6).angles, 7);
});
test('claude panel batch: Keep clothing on means no New outfit; off means New outfit', () => {
  assert.ok(defaultChanges(false).includes('outfit'));
  assert.ok(!defaultChanges(true).includes('outfit'));
  const { vars } = planCharacter({ total: 8, changes: defaultChanges(true), starts: 1 });
  assert.ok(vars.every((v) => !/wearing/.test(v.prompt)));
});
test('claude panel batch: running pose names where the head points', () => {
  const { vars } = planCharacter({ total: 24, changes: ['pose'], starts: 1 });
  assert.ok(vars.some((v) => /running hard[^.]*head and eyes turned the way they run/.test(v.prompt)));
});

test('PR 56 follow-ups: no invented scars, a strong behind view, running early, class word in the heading', () => {
  const { vars } = planCharacter({ total: 14, changes: defaultChanges(false), starts: 1 });
  const klein = vars.filter((v) => v.cat !== 'angles' && v.cat !== 'closeups');
  assert.ok(klein.every((v) => /Add no scars, cuts, tattoos or marks/.test(v.prompt)));
  assert.ok(CAMERA_VIEWS.some((c) => /directly behind: the back of the head and the shoulders toward the camera, the face not visible/.test(c)));
  assert.ok(klein.slice(0, 4).some((v) => /running hard/.test(v.prompt)), 'running is among the first Klein pictures');
  assert.ok(klein.every((v) => v.prompt.indexOf('CAMERA (important') < v.prompt.indexOf('Show them')), 'the camera view comes first');
  const src = fs.readFileSync(path.join(ROOT, 'app/js/ui/lora-builder.js'), 'utf8');
  assert.match(src, /defaultKeeps\(\) \{ return this\.p\.kind === 'character' \? \[\] :/);
  assert.match(src, /noun\(\) \{ const w = String\(this\.p\?\.classWord/);
});

test('Camera Angles has a Turntable choice that main.js turns into one job per other view', () => {
  const a = JSON.parse(read('workflows/ai/wf-camera-angles.json')).preset.params.azimuth;
  assert.equal(a.options.at(-1), 'turntable'); assert.match(a.labels.turntable, /Turntable: all 7 other views/);
  const others = a.options.filter((o) => o !== 'turntable' && !/\bfront view$/.test(o));
  assert.equal(others.length, 7);
  assert.deepEqual(others, TURNAROUND.map((t) => t.settings.azimuth), 'the same 7 views as the LoRA Build turnaround, in the same order');
  assert.deepEqual(TURNAROUND.map((t) => !!t.settings.mirror), [false, false, false, false, false, false, false], 'left views are asked for natively, not mirrored');
  assert.deepEqual(a.options && JSON.parse(read('workflows/ai/wf-camera-angles.json')).preset.params.mirror.options, ['off', 'on']);
  const main = read('app/js/main.js');
  assert.match(main, /params\.azimuth === 'turntable'/); assert.match(main, /applyPresetParams\(ai, workflow, jp, filled\)/);
});
