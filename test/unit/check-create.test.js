// The Create form's full check: what a result remembers, one seed for a Turntable, plain error texts,
// lengths on their step grid, preset manifest hints, and runs that load no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStack, ROOT } from './helpers.js';
import { HistoryStore } from '../../server/history.js';
import { createScheduler } from '../../server/scheduler.js';
import { kidEntry } from '../../server/index.js';
import { clampPresetValues, applyPresetParams, validatePreset, outputFactor, isLightRun, manifestWhen } from '../../app/js/lib/presets.js';
import { presetNeeds } from '../../app/js/lib/preset-about.js';
import { aspectOf, ASPECT_GRID, sizeFor } from '../../app/js/lib/aspect.js';
import { resOf, renderSize, RESOLUTIONS } from '../../app/js/lib/resolution.js';
import { isOom } from '../../app/js/lib/memory-options.js';

globalThis.sessionStorage ||= { getItem: () => 'x', setItem() {} };
const { describeError } = await import('../../app/js/comfy-client.js');
const { JobQueue } = await import('../../app/js/job-queue.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-data-'));
const file = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows/ai', `${id}.json`), 'utf8'));
const load = (id) => { const v = validatePreset(id, file(id)); assert.ok(v.ok, v.error); return v; };

test('history: keeps what Reuse needs, drops malformed values, leaves them out when not recorded', async () => {
  const h = new HistoryStore(tmp());
  const good = { aspect: '16:9-portrait', res: '2k', loras: [{ file: 'a/b.safetensors', strength: 0.8 }], mask: 'mask.png', corners: '0.1,0.1;0.9,0.1;0.9,0.9;0.1,0.9', inputs: { '3.video': 'v.mp4' } };
  const pick = (e) => Object.fromEntries(Object.keys(good).map((k) => [k, e[k]]));
  assert.deepEqual(pick(await h.add({ workflow: 'ai:x', ...good })), good);
  const none = await h.add({ workflow: 'ai:x', loras: [], corners: '', inputs: {} });
  assert.deepEqual([none.loras, none.corners, none.inputs], [[], '', {}], 'made without: recorded as empty');
  const bad = await h.add({ workflow: 'ai:x', aspect: '<b>', res: '9k', loras: [{ file: 5, strength: 1 }, { file: 'ok', strength: 'x', extra: 1 }], mask: { a: 1 }, corners: 'x', inputs: { a: 3, b: 'x'.repeat(400) } });
  assert.deepEqual([bad.aspect, bad.res, bad.loras, bad.mask, bad.corners, bad.inputs], [undefined, undefined, [], undefined, undefined, {}]);
  const old = await h.add({ workflow: 'ai:x', prompt: 'p' });
  assert.deepEqual(Object.keys(good).filter((k) => old[k] !== undefined), []);
});

test('history: the new fields never reach a kid device for another device\'s result', async () => {
  const h = new HistoryStore(tmp());
  const e = await h.add({ workflow: 'ai:x', device: 'dev_a', aspect: '1:1', res: '1k', loras: [{ file: 'secret-name', strength: 1 }], mask: 'm.png', corners: '', inputs: { '1.video': 'private.mp4' } });
  const other = kidEntry(e, 'dev_b');
  for (const k of ['aspect', 'res', 'loras', 'mask', 'corners', 'inputs']) assert.equal(k in other, false, k);
  assert.deepEqual(kidEntry(e, 'dev_a').inputs, { '1.video': 'private.mp4' }, 'its own');
});

test('older results: shape and resolution are worked out from the size', () => {
  for (const k of ASPECT_GRID) { const s = sizeFor(k); assert.equal(aspectOf(s.width, s.height), k); }
  for (const r of Object.keys(RESOLUTIONS)) { const s = renderSize('3:2-portrait', r), k = RESOLUTIONS[r].upscale; assert.equal(resOf(s.width * k, s.height * k), r); }
  assert.equal(resOf(704, 480), null);
});

test('scheduler: jobs of one seedGroup share one random seed, also when finished ones are cleared; no group = one each', async () => {
  const sent = [], done = {};
  const fetchImpl = async (url, o) => {
    const ok = (b) => new Response(JSON.stringify(b), { status: 200 });
    if (url.endsWith('/queue')) return ok({ queue_running: [], queue_pending: [] });
    if (url.endsWith('/prompt')) { const id = `p${sent.length}`; sent.push(JSON.parse(o.body).prompt); done[id] = { status: { completed: true }, outputs: { 9: { images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }] } } }; return ok({ prompt_id: id }); }
    const id = url.split('/').pop(); return ok({ [id]: done[id] });
  };
  const s = createScheduler({ dataDir: tmp(), history: new HistoryStore(tmp()), getComfyUrl: () => 'http://c', fetchImpl });
  const job = (seedGroup) => ({ graph: { 3: { class_type: 'KSampler', inputs: { seed: 1 } } }, meta: { workflow: 'x' }, seeds: [{ node: '3', input: 'seed' }], randomSeed: true, seedGroup });
  s.add([job('a'), job('a'), job('a'), job('b'), job('b'), job(), job()]);
  s.start();
  for (let i = 0; i < 8; i++) { await s.tick(); if (i === 1) s.clearFinished(); }
  const seeds = sent.map((g) => g[3].inputs.seed);
  assert.equal(seeds.length, 7);
  assert.equal(new Set(seeds.slice(0, 3)).size, 1); assert.equal(new Set(seeds.slice(3, 5)).size, 1);
  assert.equal(new Set([seeds[0], seeds[3], seeds[5], seeds[6]]).size, 4);
});

test('describeError: ComfyUI away, a plain text error, and node errors as before', () => {
  assert.match(describeError({ error: 'ComfyUI unreachable', detail: 'x' }, 502), /^ComfyUI is not running or not reachable/);
  assert.equal(describeError({ error: 'Body too large' }, 413), 'Body too large');
  assert.equal(describeError({ error: { message: 'Prompt outputs failed validation' }, node_errors: { 4: { class_type: 'X', errors: [{ message: 'Value not in list', details: 'a' }] } } }, 400), 'Prompt outputs failed validation - X #4: Value not in list (a)');
  assert.equal(describeError({}, 400), 'ComfyUI rejected the job (400)');
});

test('job queue: a failure learned from /history gives its real message (out of memory is recognised)', async () => {
  globalThis.localStorage ||= { getItem: () => null, setItem() {}, removeItem() {} };
  const comfy = new EventTarget();
  let messages = [['execution_error', { node_type: 'KSampler', exception_message: 'Allocation on device 0 would exceed allowed memory. (out of memory)' }]];
  comfy.history = async () => ({ status: { status_str: 'error', completed: false, messages }, outputs: {} });
  const q = new JobQueue(comfy);
  const item = () => { const it = { key: 'k', promptId: 'p', status: 'running', files: [], extraImages: [], meta: {} }; q.items = [it]; return it; };
  let it = item(); await q.resync();
  assert.equal(it.status, 'error'); assert.match(it.error, /^KSampler: Allocation on device/); assert.equal(isOom(it.error), true);
  messages = []; it = item(); await q.resync();
  assert.equal(it.error, 'Failed (see ComfyUI)');
  messages = [['execution_interrupted', {}]]; it = item(); await q.resync();
  assert.equal(it.status, 'cancelled');
});

test('lengths snap to the preset\'s step; every bundled default and limit survives the check unchanged', () => {
  const run = (id, params) => clampPresetValues(load(id).manifest, { params });
  const r = run('ltx25-t2v', { frames: 100 });
  assert.equal((r.params.frames - 1) % 8, 0); assert.ok(Math.abs(r.params.frames - 100) <= 4); assert.match(r.notes.join(), /steps of 8/);
  assert.equal((run('wan22-14b-t2v', { frames: 60 }).params.frames - 1) % 4, 0);
  assert.deepEqual(run('ltx25-t2v', { frames: 121 }).notes, []);
  assert.equal(run('unlimited-svg', { length: 32768 }).params.length, 32000, 'a limit off the grid does not round past it');
  for (const f of fs.readdirSync(path.join(ROOT, 'workflows/ai'))) {
    const { manifest } = load(f.replace('.json', ''));
    const params = Object.fromEntries(Object.entries(manifest.params).map(([k, p]) => [k, p.default]));
    const c = clampPresetValues(manifest, { params });
    assert.deepEqual(c.notes.filter((n) => /steps of/.test(n)), [], f);
  }
});

test('ACE-Step 1.5: empty lyrics are sent as [instrumental]; other text settings stay as typed', () => {
  const ace = load('ace-step-15');
  const lyr = ace.manifest.params.lyrics;
  const g = (lyrics) => applyPresetParams(ace.manifest, ace.workflow, clampPresetValues(ace.manifest, { params: { lyrics } }).params)[lyr.node].inputs[lyr.input];
  assert.equal(g(''), '[instrumental]'); assert.equal(g('  \n'), '[instrumental]'); assert.equal(g('[verse]\nhey'), '[verse]\nhey');
  const flash = load('ace-music-flash'), l2 = flash.manifest.params.lyrics;
  assert.equal(applyPresetParams(flash.manifest, flash.workflow, { lyrics: '' })[l2.node].inputs[l2.input], '');
});

test('manifests: prompt hints on every audio preset with a prompt, optional prompt, own upscale, seed and model conditions', () => {
  for (const f of fs.readdirSync(path.join(ROOT, 'workflows/ai'))) {
    const v = load(f.replace('.json', ''));
    const asks = Object.values(v.workflow).some((n) => /#prompt/.test(n?._meta?.title || ''));
    if (v.manifest.output === 'audio' && asks) assert.ok(v.manifest.promptHint || v.manifest.promptDefault, f);
  }
  const cam = load('wf-camera-angles');
  assert.equal(cam.manifest.promptOptional, true);
  assert.deepEqual(presetNeeds({ ai: cam.manifest, controls: { prompt: [{}] } }), ['A prompt (optional)']);
  const z = load('z-image-turbo').manifest;
  assert.deepEqual([outputFactor(z, { refine: true }), outputFactor(z, { refine: false }), outputFactor(z)], [3, 1, 1]);
  const seam = load('wf-make-seamless').manifest, svg = load('unlimited-svg').manifest;
  assert.deepEqual([manifestWhen(seam, seam.seedWhen, { method: 'auto' }), manifestWhen(seam, seam.seedWhen, { method: 'redraw' })], [false, true]);
  assert.deepEqual([manifestWhen(svg, svg.seedWhen, { variation: 0 }), manifestWhen(svg, svg.seedWhen, { variation: 0.3 }), manifestWhen(z, z.seedWhen, {})], [false, true, true]);
  assert.deepEqual([isLightRun(seam, { method: 'pattern' }), isLightRun(seam, { method: 'redraw' }), isLightRun(z, {})], [true, false, false]);
  const bad = file('wf-make-seamless'); bad.preset.seedWhen = { param: 'nope', is: 1 };
  assert.match(validatePreset('x', bad).error, /seedWhen names unknown param/);
});

test('memory step: a run without a model unloads nothing; the same preset with its model does', async () => {
  const s = await startStack({ retired: false });
  try {
    s.ollama.loaded.add('qwen4:35b-a3b');
    const ask = async (body) => (await fetch(s.base + '/api/memory/before-queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workflow: 'ai:wf-make-seamless', ...body }) })).json();
    const light = await ask({ light: true });
    assert.equal(light.unload, false); assert.equal(light.result, undefined); assert.equal(light.comfyFree, undefined);
    assert.equal((await ask({})).unload, true);
  } finally { await s.close(); }
});
