// COMFY-617: 3D builds: one item of a picture becomes a Blender model (server/builds3d.js, server/builds3d/).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStack, ROOT } from './helpers.js';
import { createMock3d } from '../mock-builds3d.js';
import { cleanBox, cleanFields, heightMetres, heightText, nameOf, progressOf, buildAt, leftText, timesFrom, timesOf, TIMES, VIEWS } from '../../app/js/lib/build3d.js';
import { createBuilds3d } from '../../server/builds3d.js';
import { createPipeline, cropBox, hiddenText } from '../../server/builds3d/pipeline.js';
import { createBlender, applyEdits, MAX_USD } from '../../server/builds3d/blender.js';
import { findClaude, onPlan } from '../../server/builds3d/plan.js';
import { findRefs, searchesFor } from '../../server/builds3d/refs.js';
import { findBlender, run } from '../../server/builds3d/run.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-b3-'));
const wait = async (fn, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end;) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 15)); } throw new Error('did not happen in time'); };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const NEW = { picture: { filename: 'a.png' }, box: { x: 0.1, y: 0.1, w: 0.5, h: 0.8 }, what: 'Wooden armchair, green', height: { value: '110', unit: 'cm' } };

test('the bar of the Blender step: it moves on, never back, the time left never goes up, and it learns from finished builds', () => {
  for (const [write, look, rounds] of [[200, 90, 3], [40, 20, 1], [600, 300, 5]]) { // as usual, much faster, much slower
    const job = { state: 'running', startedAt: 0, phase: 0, phaseAt: 0, times: TIMES.build, maxRounds: 5 }; let last = -1, least = Infinity, t = 0;
    for (let p = 0; p <= rounds * 2; p++) {
      Object.assign(job, { ...(p ? { leftMax: buildAt(job, t * 1000).left } : {}), phase: p, phaseAt: t * 1000 });
      for (const end = t + (p === 0 ? write : p % 2 ? 15 : look); t < end; t += 5) { const { fraction, left } = buildAt(job, t * 1000); assert.ok(fraction >= last && fraction <= 0.97 && left > 0 && left <= least, `${p} ${t} ${fraction} ${last} ${left} ${least}`); last = fraction; least = left; }
    }
    if (rounds > 1) assert.ok(last > 0.75, String(last)); // done after one round: nobody could know, so the bar leaps
  }
  const start = buildAt({ state: 'running', startedAt: 0, times: TIMES.build, maxRounds: 5 }, 0); assert.deepEqual([start.fraction, leftText(start.left)], [0, 'about 6 min left']);
  assert.deepEqual([buildAt({ state: 'running', frac: 0.4 }, 5).fraction, buildAt({ state: 'waiting', times: TIMES.build }, 5).fraction, leftText(null), leftText(20)], [0.4, 0, '', 'less than a minute left']);
  const took = timesFrom([[0, 0], [1, 100000], [2, 110000], [3, 170000], [4, 190000]], 230000); assert.deepEqual(took, { write: 100, blender: 15, compare: 50, rounds: 2 });
  assert.equal(timesFrom([[0, 0], [1, 5000]], 9000), null); assert.deepEqual(timesOf(TIMES.build, [took]), { write: 145, blender: 11.5, compare: 45, rounds: 2.75 });
});
test('the shared rules: box, height, name, progress', () => {
  assert.deepEqual(cleanBox({ x: 0.8, y: 0.9, w: -0.5, h: 0.4 }), { x: 0.3, y: 0.9, w: 0.5, h: 0.1 });
  assert.equal(cleanBox({ x: 0.1, y: 0.1, w: 0.01, h: 0.5 }), null);
  assert.equal(heightMetres({ value: '1,5', unit: 'm' }), 1.5); assert.equal(heightMetres({ value: '110', unit: 'cm' }), 1.1); assert.equal(heightMetres({ value: 'tall' }), null);
  assert.equal(heightText(1.1), '110 cm'); assert.equal(heightText(12.5), '12.5 m');
  assert.equal(nameOf('carved wooden armchair, green leather'), 'Carved wooden armchair');
  assert.equal(cleanFields({ what: 'x'.repeat(500) }).what.length, 120);
  assert.equal(progressOf({ step: 'model' }).fraction, 1); assert.equal(progressOf({ step: 'views', job: { state: 'running', frac: 0.5 } }).who, 'pc');
});

/** The server module on its own, with the mock PC. */
function make(o = {}) {
  const dir = tmp(), drive = path.join(dir, 'My Drive'); fs.mkdirSync(path.join(drive, 'Props'), { recursive: true });
  const m = createMock3d({ any: PNG }, { stepMs: o.stepMs ?? 5 });
  const make1 = () => createBuilds3d({ dataDir: dir, pipeline: m.pipeline3d, blender: m.blender3d, askClaude: (x) => m.pipeline3d.ask(x), fetchPicture: async () => ({ buf: PNG, ext: 'png' }), driveDir: path.join(drive, 'Comfy UI'), waitMs: 20, ...o });
  const s = make1();
  const until = (id, step) => wait(async () => { const b = await s.handle('GET', id); if (b.error) throw new Error(b.error); return !b.job && b.step === step && b; });
  return { s, m, dir, drive, until, again: make1, go: (id, act, body = {}) => s.handle('POST', `${id}/${act}`, body) };
}

test('a build goes through its five steps and is exported to Drive, never over a file that is there', async () => {
  const { s, dir, drive, until, go } = make();
  const { id } = await s.handle('POST', '', NEW, { device: 'd1' });
  let b = await until(id, 'whole');
  assert.equal(b.name, 'Wooden armchair'); assert.ok(b.files['whole.png']); assert.equal(b.device, undefined, 'the device is not told');
  await assert.rejects(go(id, 'build'), /six views/);
  b = await go(id, 'ask', { text: 'The back legs are wrong' }); assert.equal(b.whole.chat.length, 2); assert.equal(b.costUsd, 0.02);
  await go(id, 'views'); b = await until(id, 'views'); assert.equal(Object.keys(b.views).length, 6);
  await go(id, 'views', { only: 'back' }); await until(id, 'views');
  await go(id, 'accept'); await go(id, 'build'); b = await until(id, 'model');
  await go(id, 'change', { text: 'plain legs', plan: true }); b = await until(id, 'model'); assert.deepEqual([b.model.by, b.model.changes], ['plan', ['plain legs']]);
  await go(id, 'views', { only: 'top' }); b = await until(id, 'model'); // one view again leaves the finished model on the screen
  assert.equal(b.model.parts, 28); assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'builds3d/times.json'), 'utf8')).build.length, 1); assert.equal(Math.round(b.costUsd * 100), 256);
  const want = { folder: 'Props', formats: ['blend', 'glb'] };
  assert.deepEqual((await go(id, 'export', want)).names, ['Wooden armchair.blend', 'Wooden armchair.glb']);
  assert.deepEqual((await go(id, 'export', want)).names, ['Wooden armchair (2).blend', 'Wooden armchair (2).glb']);
  assert.equal(fs.readdirSync(path.join(drive, 'Props')).length, 4);
  await assert.rejects(go(id, 'export', { folder: '../..', formats: ['blend'] })); await assert.rejects(go(id, 'export', { formats: ['blend'] }), /folder/);
  assert.throws(() => s.fileOf(id, 'build.json'), /Not found/); assert.throws(() => s.fileOf(id, '../x.png'), /Not found/);
  await s.handle('DELETE', id); assert.equal(fs.existsSync(path.join(dir, 'builds3d', id)), false);
});

test('one step at a time; Stop, a failure and a restart leave the build usable', async () => {
  const { s, until, go, again } = make({ stepMs: 150 });
  const a = (await s.handle('POST', '', NEW)).id, c = (await s.handle('POST', '', NEW)).id;
  await wait(async () => (await s.handle('GET', a)).job?.state === 'running');
  assert.equal((await s.handle('GET', c)).job.state, 'waiting');
  await assert.rejects(go(a, 'views')); // still at work
  const after = again().handle('GET', a); // the app restarts in the middle
  assert.match((await after).error, /restarted/);
  await go(c, 'stop'); assert.equal((await s.handle('GET', c)).job, null);
  await until(a, 'whole'); await go(a, 'whole', { change: 'plain legs' }); await go(a, 'stop');
  const b = await wait(async () => { const x = await s.handle('GET', a); return !x.job && x; });
  assert.equal(b.error, ''); assert.equal(b.step, 'whole');
  const f = (await s.handle('POST', '', { ...NEW, what: 'FAIL thing' })).id;
  assert.match((await wait(async () => { const x = await s.handle('GET', f); return !x.job && x; })).error, /not found in the box/);
});

test('while a LoRA trains, a step waits', async () => {
  let why = 'a LoRA is training';
  const { s, until } = make({ blocked: () => why });
  const { id } = await s.handle('POST', '', NEW);
  assert.match((await s.handle('GET', id)).job.label, /LoRA is training/);
  why = null; await until(id, 'whole');
});

// ---- the picture steps, with a stand-in for Python and Blender ------------------------------
function pipelineWith({ fail = '', found = 1, model = 'item_A' } = {}) {
  const dir = tmp(), ran = [], posted = [];
  const py = path.join(dir, 'python'), bl = path.join(dir, 'blender'); fs.writeFileSync(py, ''); fs.writeFileSync(bl, '');
  const put = (cwd, f, v) => { const p = path.join(cwd, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v)); };
  const runImpl = async (cmd, args, o = {}) => {
    if (args[0] === '-c') { if (/SIZE/.test(args[1])) return { code: 0, out: 'SIZE 1000 500\n' }; fs.writeFileSync(args[3], PNG); return { code: 0, out: '' }; }
    const name = path.basename(args.find((a) => a.endsWith('.py'))), rest = args.slice(args.findIndex((a) => a.endsWith('.py')) + 1), step = `${name} ${rest.join(' ')}`;
    ran.push({ step, env: o.env || {} });
    if (fail && step.startsWith(fail)) return { code: 1, out: 'Traceback\nurllib.error.URLError: <urlopen error [WinError 10061]>' };
    if (name === 'a_name.py') { put(o.cwd, 'v2/a.json', { item: { type: 'wooden armchair', style: 'old', hidden: [{ part: 'Back legs', why: 'behind something' }] } }); put(o.cwd, 'v2/item_src.png', PNG); }
    if (name === 'a1_refs.py') { const n = fs.readdirSync(path.join(o.cwd, 'found/item')).length; assert.ok(n); put(o.cwd, 'v3/item/refs.json', { refs: found ? [{ caption: 'a chair' }] : [{ caption: 'Your picture', own: true }], meas: [] }); put(o.cwd, 'v3/item/ref1.png', PNG); }
    if (step.startsWith('auto.py notes')) put(o.cwd, 'v2/b.json', { item: { parts: [] } });
    if (step.startsWith('auto.py pick')) { put(o.cwd, 'v3/item/state.json', { comp: 3, comp_rank: [3, 1] }); put(o.cwd, 'v3/item/comp3.png', PNG); }
    if (name === 'loop.py') { o.onLine?.('[item] item_A SCORE 80'); put(o.cwd, 'v3/item/state.json', { comp: 3, model, rounds: [{ model, facts: { iou: 0.93 } }] }); }
    if (name === 'plain.py') { for (const v of VIEWS) { put(o.cwd, `v2/gd/item/g_${v}.png`, PNG); put(o.cwd, `v2/gd/item/m_${v}.png`, PNG); } put(o.cwd, 'v2/gd/item/seen.json', { front: 0.9, right: 0.5, top: 0.4, back: 0, left: 0.1, bottom: 0 }); }
    if (step.startsWith('auto.py views')) for (const v of VIEWS) { put(o.cwd, `v2/f/item/${v}.png`, PNG); put(o.cwd, `v2/f/item/m_${v}.png`, PNG); }
    return { code: 0, out: '' };
  };
  const fetchImpl = async (u, o = {}) => {
    const url = String(u);
    if (url.includes('openverse')) return Response.json({ results: found ? [{ title: 'Chair', thumbnail: 'https://pics.example/1' }] : [] });
    if (url.includes('wikimedia')) return Response.json({});
    if (url.endsWith('/queue') && !o.method) return Response.json({ queue_running: [[1, 'r-ours', {}, { client_id: 'build3d' }]], queue_pending: [[2, 'p-ours', {}, { client_id: 'build3d' }], [3, 'p-theirs', {}, { client_id: 'phone' }]] });
    if (o.method) { posted.push([new URL(url).pathname, JSON.parse(o.body)]); return Response.json({}); }
    return new Response(Buffer.alloc(3000), { headers: { 'content-type': 'image/jpeg' } });
  };
  const turns = [];
  const claude = { ready() {}, turn: async (r) => { turns.push(r); return { res: { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"reply":"The legs are turned.","change":"plain back legs"}' }] }, costUsd: 0.03 }; } };
  let unloaded = 0;
  const p = createPipeline({ cfg: { comfyUrl: 'http://c', ollamaUrl: 'http://o', qwenModel: 'q', blenderPath: bl }, claude, ollama: { unloadAll: async () => { unloaded++; } }, python: () => py, runImpl, fetchImpl });
  const b = { id: 'x', what: 'Armchair', note: 'brass studs', pictureFile: 'picture.png', box: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, views: {} };
  const ctx = (o = {}) => ({ dir, b, signal: new AbortController().signal, progress() {}, ...o });
  return { p, b, dir, ran, posted, turns, ctx, unloaded: () => unloaded };
}

test('the whole item: named, photos found, completed four ways, the best kept; a change edits that one', async () => {
  const t = pipelineWith();
  const r = await t.p.whole(t.ctx());
  assert.deepEqual(t.ran.map((x) => x.step.split(' ').slice(0, 2).join(' ')), ['a_name.py item', 'a1_refs.py item', 'auto.py notes', 'auto.py comp', 'auto.py pick']);
  assert.match(t.ran[0].step, /80 40 620 310$/); assert.equal(t.ran[0].env.WHAT, 'Armchair. brass studs');
  assert.equal(r.refs, 1); assert.match(r.hidden, /does not show the back legs/); assert.ok(fs.existsSync(path.join(t.dir, 'whole.png'))); assert.equal(t.unloaded(), 1);
  t.ran.length = 0; await t.p.whole(t.ctx({ change: 'plain back legs' }));
  assert.deepEqual(t.ran.map((x) => x.step), ['auto.py change item']); assert.equal(t.ran[0].env.CHANGE, 'plain back legs');
  t.ran.length = 0; await t.p.whole(t.ctx()); // again: the photos are known, other seeds
  assert.deepEqual(t.ran.map((x) => x.step), ['auto.py comp item', 'auto.py pick item']); assert.equal(t.ran[0].env.SEED, '30');
  t.b.whole = { hidden: '', chat: [] };
  const a = await t.p.ask({ dir: t.dir, b: t.b, text: 'legs?' });
  assert.deepEqual(a, { reply: 'The legs are turned.', change: 'plain back legs', costUsd: 0.03 });
  assert.equal(t.turns[0].messages[0].content.filter((c) => c.type === 'image').length, 2);
});

test('the six views say what is a guess; one again is painted; no photos and no answer are told plainly', async () => {
  const t = pipelineWith({ found: 0 });
  assert.match((await t.p.whole(t.ctx())).hidden, /no photos/); assert.equal(fs.existsSync(path.join(t.dir, 'ref1.png')), false);
  const { views } = await t.p.views(t.ctx());
  assert.equal(views.front.ok, true); assert.equal(views.back.ok, false); assert.match(views.back.note, /guess/);
  assert.ok(t.ran.some((x) => x.step.startsWith('ortho.py'))); assert.ok(!t.ran.some((x) => x.step.startsWith('paint.py')));
  assert.deepEqual(Object.keys((await t.p.views(t.ctx({ only: 'back' }))).views), ['back']); assert.equal(t.ran.at(-1).step, 'paint.py item item_A 3 back');
  const full = pipelineWith({ model: 'item_A_full' }); await full.p.whole(full.ctx()); await full.p.views(full.ctx());
  assert.equal(full.ran.at(-1).step, 'auto.py views item');
  const logf = path.join(full.dir, 'work/v2/f/item/log.json'); fs.writeFileSync(logf, '{"front":[],"back":[]}'); // one view again: only that one leaves the painter's log
  await full.p.views(full.ctx({ only: 'back' })); assert.deepEqual(JSON.parse(fs.readFileSync(logf)), { front: [] }); assert.equal(full.ran.at(-1).env.SEED, '2');
  assert.ok(!full.ran.some((x) => x.step.startsWith('plain.py')));
  const off = pipelineWith({ fail: 'auto.py comp' });
  await assert.rejects(off.p.whole(off.ctx()), /ComfyUI or Ollama did not answer/);
  assert.deepEqual(off.posted, [['/api/queue', { delete: ['p-ours'] }], ['/api/interrupt', { prompt_id: 'r-ours' }]], 'only its own jobs leave the queue');
});

test('the photo search sends the kind of object only, and lives without an answer', async () => {
  assert.deepEqual(searchesFor('Wooden armchair', [{ part: 'back legs' }]).slice(0, 4), ['wooden armchair side view', 'wooden armchair back view', 'wooden armchair underside', 'wooden armchair back legs']);
  const dir = path.join(tmp(), 'found');
  assert.equal(await findRefs({ type: 'chair', hidden: [], dir, fetchImpl: async () => { throw new Error('offline'); } }), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, '0/captions.json'))), {});
  assert.deepEqual(cropBox([1000, 500], { x: 0, y: 0, w: 1, h: 1 }), [0, 0, 1000, 500]);
  assert.match(hiddenText([], 3), /nearly all of it/);
});
test('a picture library that is busy is asked again; one that is closed is left alone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b3busy-')), asked = {};
  const fetchImpl = async (u) => {
    if (String(u).includes('openverse')) { asked.openverse = (asked.openverse || 0) + 1; return new Response('{}', { status: 429 }); }
    if (String(u).startsWith('https://pics/')) return new Response(Buffer.alloc(3000), { headers: { 'content-type': 'image/jpeg' } });
    const q = new URL(u).searchParams.get('gsrsearch'), n = asked[q] = (asked[q] || 0) + 1;
    if (n === 1) return new Response(JSON.stringify({ error: { code: 'cirrussearch-too-busy-error' } }));
    return new Response(JSON.stringify({ query: { pages: { 1: { index: 1, title: `File:${q}.jpg`, imageinfo: [{ thumburl: `https://pics/${encodeURIComponent(q)}` }] } } } }));
  };
  assert.ok(await findRefs({ type: 'chair', hidden: [], dir, fetchImpl, wait: 1 }) >= 4);
  assert.equal(asked.openverse, 1);
});

test('Blender is found by its newest version, and a program that runs too long is ended with what it started', async () => {
  const pf = tmp();
  for (const v of ['4.5', '5.3', '5.10']) { fs.mkdirSync(path.join(pf, 'Blender Foundation', `Blender ${v}`), { recursive: true }); fs.writeFileSync(path.join(pf, 'Blender Foundation', `Blender ${v}`, 'blender.exe'), ''); }
  assert.match(findBlender({}, { ProgramFiles: pf }), /5\.10/); assert.equal(findBlender({}, {}), null); assert.equal(findBlender({ blenderPath: '/none' }, { ProgramFiles: pf }), null);
  assert.deepEqual(await run(process.execPath, ['-e', 'console.log("a");process.exit(3)']), { code: 3, out: 'a\n' });
  const t0 = Date.now(); await assert.rejects(run(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { timeoutMs: 200 }), /took longer/); assert.ok(Date.now() - t0 < 4000);
  const c = new AbortController(); setTimeout(() => c.abort(), 50); await assert.rejects(run(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { signal: c.signal }), /stopped/);
});

// ---- Claude in Blender, with a stand-in for Blender ------------------------------------------
function blenderWith(replies, { usd = 0.2, change = '', plan, exe } = {}) {
  const dir = tmp(), py = path.join(dir, 'python'), bl = path.join(dir, 'blender'), sent = []; fs.writeFileSync(py, ''); fs.writeFileSync(bl, '');
  fs.mkdirSync(path.join(dir, 'work/v2/f/item'), { recursive: true }); fs.writeFileSync(path.join(dir, 'work/v2/item_src.png'), PNG); fs.writeFileSync(path.join(dir, 'whole.png'), PNG);
  for (const v of VIEWS) { fs.writeFileSync(path.join(dir, `view_${v}.png`), PNG); fs.writeFileSync(path.join(dir, `work/v2/f/item/m_${v}.png`), PNG); }
  const runImpl = async (cmd, args, o = {}) => {
    if (args[0] === '-c') { fs.writeFileSync(args[3], PNG); return { code: 0, out: '' }; }
    if (cmd === bl) {
      const script = fs.readFileSync(path.join(o.cwd, 'build.py'), 'utf8'), R = path.join(o.cwd, 'r');
      if (/BROKEN/.test(script)) { fs.writeFileSync(path.join(R, 'result.json'), '{"ok":false,"error":"NameError: BROKEN"}'); return { code: 0, out: '' }; }
      for (const f of ['model.blend', 'model.glb', 'model.fbx', 'model.edges', 'q1.png']) fs.writeFileSync(path.join(R, f), script);
      fs.writeFileSync(path.join(R, 'result.json'), JSON.stringify({ ok: true, parts: 3, faces: 90, pieces: 3, checked: true, problems: /CLASH/.test(script) ? ['Leg cuts into Seat by 9'] : [], open: [], other: [['Sign', 6]], names: [], lo: [0, 0, 0], hi: [1, 1, 1], size: [0.5, 0.5, 1.1] }));
      return { code: 0, out: '' };
    }
    if (args[1] === 'intro') { fs.mkdirSync(path.join(o.cwd, 'see'), { recursive: true }); fs.writeFileSync(path.join(o.cwd, 'frame.json'), JSON.stringify({ floor: 1900, height: 1760, size: Object.fromEntries(VIEWS.map((v) => [v, { across: ['x', -1, 1], up: ['z', 0, 1] }])) })); }
    return { code: 0, out: args[1] === 'round' ? 'MATCH {"front":97.2,"back":93.1}' : '' };
  };
  const claude = { ready() {}, turn: async (r) => { sent.push(structuredClone(r.messages.at(-1))); const x = replies.shift(); if (x instanceof Error) throw x; return { res: x || { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] }, costUsd: usd }; } };
  const b3 = createBlender({ cfg: { blenderPath: bl, claudePath: exe }, claude, env: {}, python: () => py, runImpl, planImpl: plan });
  const b = { id: 'x', name: 'Chair', what: 'Armchair', note: '', height: { value: '110', unit: 'cm' }, views: { back: { ok: false } } };
  return { b3, dir, sent, b, py, bl, go: (o = {}) => b3.build({ dir, b, change, signal: null, progress() {}, ...o }) };
}
const call = (input, name = 'build', stop_reason = 'tool_use') => ({ stop_reason, content: [{ type: 'tool_use', id: `t${Math.random()}`, name, input }] });

test('Claude builds, corrects with edits, and the last round that worked is the model', async () => {
  const t = blenderWith([call({ script: 'BROKEN' }), call({ edits: [{ old: 'nowhere', new: 'x' }] }), call({ edits: [{ old: 'BROKEN', new: 'CLASH' }] }), call({ edits: [{ old: 'CLASH', new: 'good' }] }), call({ edits: [{ old: 'good', new: 'BROKEN' }] })]);
  const r = await t.go();
  assert.deepEqual([r.parts, r.faces, r.heightM, r.match, r.notes, Math.round(r.costUsd * 10)], [3, 90, 1.1, [93, 97], 'Done.', 12]);
  assert.equal(fs.readFileSync(path.join(t.dir, 'model.glb'), 'utf8'), 'good'); assert.equal(fs.readFileSync(path.join(t.dir, 'work/model/build.py'), 'utf8'), 'good');
  assert.deepEqual(r.corner, [0.8, -1, 0.45], 'where the model is looked at from first');
  const said = t.sent.slice(1).map((m) => m.content[0]);
  assert.match(said[0].content, /NameError/); assert.match(said[1].content, /occurs 0 times/); assert.match(said[2].content[0].text, /Round 1 of 5[\s\S]*Leg cuts into Seat/); assert.equal(said[4].is_error, true);
  assert.equal(t.sent[0].content.filter((c) => c.type === 'image').length, 8); assert.match(t.sent[0].content.at(-1).text, /1\.1 m.*1600\.0 sheet units[\s\S]*guess: back/);
  // a change starts from that script and leaves the finished model alone until it is done
  const c = blenderWith([]); fs.cpSync(path.join(t.dir, 'work/model'), path.join(c.dir, 'work/model'), { recursive: true });
  await assert.rejects(c.go({ change: 'wider seat' }).then((x) => { if (x.costUsd) throw new Error('no change was made'); }));
  assert.match(c.sent[0].content.at(-1).text, /wider seat[\s\S]*good/);
  // a new build that is stopped does not cost the finished model its script or its picture
  const again = blenderWith([call({ script: 'other' })]);
  fs.cpSync(path.join(t.dir, 'work/model'), path.join(again.dir, 'work/model'), { recursive: true });
  const stop = new AbortController(); again.b3.build({ dir: again.dir, b: again.b, signal: stop.signal, progress: (p) => { if (p.rendered) stop.abort(); } }).catch(() => {});
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(fs.readFileSync(path.join(again.dir, 'render.png'), 'utf8'), 'good');
  const ch = blenderWith([call({ edits: [{ old: 'good', new: 'good, wider' }] })]); fs.cpSync(path.join(again.dir, 'work/model'), path.join(ch.dir, 'work/model'), { recursive: true });
  await ch.go({ change: 'wider seat' }); assert.equal(fs.readFileSync(path.join(ch.dir, 'model.glb'), 'utf8'), 'good, wider');
});

test('rounds, money and cut-off replies have their limits; a paid model is kept when Claude stops halfway', async () => {
  const many = blenderWith(Array.from({ length: 8 }, (_, i) => call({ script: `v${i}` }))); await many.go();
  assert.equal(fs.readFileSync(path.join(many.dir, 'model.glb'), 'utf8'), 'v4'); assert.match(many.sent[5].content[0].content.at(-1).text, /last round/);
  const dear = blenderWith([call({ script: 'a' }), call({ script: 'b' })], { usd: MAX_USD }); await dear.go();
  assert.match(dear.sent[1].content[0].content.at(-1).text, /money/); assert.match(dear.sent[2].content[0].content, /money/); assert.equal(fs.readFileSync(path.join(dear.dir, 'model.glb'), 'utf8'), 'a');
  const cut = blenderWith([call({ script: 'half' }, 'build', 'max_tokens'), call({ script: 'whole' })]); await cut.go();
  assert.match(cut.sent[1].content[0].content, /cut off/); assert.equal(fs.readFileSync(path.join(cut.dir, 'model.glb'), 'utf8'), 'whole');
  const gone = blenderWith([call({ script: 'kept' }), new Error('Monthly limit reached')]); assert.match((await gone.go()).notes, /could not finish checking.*Monthly limit/);
  const none = blenderWith([new Error('Monthly limit reached')]); await assert.rejects(none.go(), /Monthly limit/);
  await assert.rejects(blenderWith([{ stop_reason: 'refusal', content: [] }]).go(), /declined/);
  assert.equal(applyEdits('a b', [{ old: 'b', new: '$&' }]), 'a $&');
});

test('on the plan: Claude Code gets the same tools and nothing else, and never an API key', async () => {
  const exe = path.join(tmp(), process.platform === 'win32' ? 'claude.exe' : 'claude'); fs.writeFileSync(exe, '');
  assert.equal(findClaude({}, { PATH: path.dirname(exe) }), exe); assert.equal(findClaude({ claudePath: '/nowhere' }, {}), null); assert.equal(findClaude({}, {}), null);
  // a stand-in for the program: it reads its settings and uses the tools as Claude Code does
  let seen, says = { type: 'result', subtype: 'success', is_error: false, result: ' Done. ' }, key = 'none';
  const runImpl = async (cmd, args, o) => {
    seen = { args, env: o.env, input: JSON.parse(o.input) };
    o.onLine(JSON.stringify({ type: 'system', subtype: 'init', apiKeySource: key })); if (o.signal.aborted) throw new Error('stopped');
    const { url } = JSON.parse(fs.readFileSync(path.join(o.cwd, 'tools.json'))).mcpServers.blender;
    const rpc = async (method, params, id = 1, to = url) => { const r = await fetch(to, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', ...(id && { id }), method, params }) }); return r.status === 200 ? (await r.json()).result : r.status; };
    seen.other = await rpc('tools/list', {}, 1, url.slice(0, -4) + 'zzzz'); seen.note = await rpc('notifications/initialized', {}, null);
    seen.names = (await rpc('tools/list')).tools.map((t) => [t.name, t.inputSchema.type]);
    seen.wrong = await rpc('tools/call', { name: 'build', arguments: { script: 'BROKEN' } }); seen.right = await rpc('tools/call', { name: 'build', arguments: { script: 'good' } });
    o.onLine(JSON.stringify(says)); return { code: 0, out: 'x' };
  };
  const t = blenderWith([], { plan: (o) => onPlan({ ...o, runImpl, env: { ANTHROPIC_API_KEY: 'k', CLAUDECODE: '1', CLAUDE_CONFIG_DIR: 'c', PATH: 'p' } }), exe });
  const r = await t.go({ plan: true });
  assert.deepEqual([r.parts, r.costUsd, r.notes], [3, 0, 'Done.']); assert.equal(t.sent.length, 0, 'the API is not asked');
  assert.deepEqual([seen.other, seen.note, seen.names], [404, 202, [['build', 'object'], ['look', 'object']]]);
  assert.equal(seen.wrong.isError, true); assert.match(seen.wrong.content[0].text, /NameError/); assert.match(seen.right.content[0].text, /Round 1 of 5/); assert.equal(seen.right.content.find((c) => c.type === 'image').mimeType, 'image/jpeg');
  assert.equal(seen.args[seen.args.indexOf('--tools') + 1], ''); assert.ok('ANTHROPIC_API_KEY' in seen.env && seen.env.ANTHROPIC_API_KEY === undefined && seen.env.CLAUDECODE === undefined && !('CLAUDE_CONFIG_DIR' in seen.env));
  assert.equal(seen.input.message.content.filter((c) => c.type === 'image').length, 8); assert.equal(fs.existsSync(path.join(t.dir, 'work/model/plan')), false);
  // what the person reads when it cannot run; a round that worked is kept
  const ask = (o) => onPlan({ exe, dir: path.join(tmp(), 'p'), system: 's', tools: [], content: [], call: async () => ({ err: 'x' }), runImpl, env: {}, ...o });
  key = 'ANTHROPIC_API_KEY'; await assert.rejects(ask(), /signed in with an API key/); key = 'none';
  says = { type: 'result', subtype: 'success', is_error: true, result: 'Not logged in. Please run /login' }; await assert.rejects(ask(), /not signed in/);
  says.result = "You've hit your session limit, resets 11pm"; await assert.rejects(ask(), /plan's limit is reached.*11pm/);
  assert.match((await t.go({ plan: true })).notes, /could not finish checking.*limit/);
  assert.throws(() => blenderWith([]).b3.ready({ plan: true }), /Claude Code was not found/);
});

// ---- through the app's own server -------------------------------------------------------------
let s;
before(async () => { const m = createMock3d({ any: PNG }); s = await startStack({ appOptions: { pipeline3d: m.pipeline3d, blender3d: m.blender3d, fetchImpl: async (u, o) => (String(u).includes('study.png') ? new Response(PNG) : fetch(u, o)) } }); });
after(() => s.close());
test('the API: needs a picture of ComfyUI and a box; files are served, nothing else', async () => {
  const api = async (method, p, body) => { const r = await fetch(`${s.base}/api/builds3d${p}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); return [r.status, await r.json()]; };
  assert.equal((await api('POST', '', { ...NEW, box: null }))[0], 400); assert.equal((await api('POST', '', { ...NEW, picture: { filename: '../x.png' } }))[0], 400);
  const [st, b] = await api('POST', '', { ...NEW, picture: { filename: 'study.png', type: 'output' } }); assert.equal(st, 200);
  await wait(async () => !(await api('GET', `/${b.id}`))[1].job);
  const f = await fetch(`${s.base}/api/builds3d/${b.id}/f/whole.png`); assert.equal(f.status, 200); assert.equal(f.headers.get('content-type'), 'image/png');
  assert.equal((await fetch(`${s.base}/api/builds3d/${b.id}/f/build.json`)).status, 404);
  assert.equal((await api('GET', ''))[1].builds?.length ?? (await api('GET', ''))[1].length, 1);
  assert.equal((await api('DELETE', `/${b.id}`))[0], 200); assert.equal((await api('GET', `/${b.id}`))[0], 404);
});

test('the presets the picture steps use are there', () => {
  const src = fs.readdirSync(path.join(ROOT, 'server/builds3d/picture')).filter((f) => f.endsWith('.py')).map((f) => fs.readFileSync(path.join(ROOT, 'server/builds3d/picture', f), 'utf8')).join('\n');
  const names = [...new Set([...src.matchAll(/graph\('([\w-]+)'\)/g)].map((m) => m[1]))]; assert.ok(names.length >= 3);
  for (const n of names) assert.ok(fs.existsSync(path.join(ROOT, 'workflows/ai', `${n}.json`)), n);
});
