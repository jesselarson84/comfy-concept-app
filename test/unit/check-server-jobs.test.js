// What the server does by itself (batch, training, tags, covers, thumbnails): busy or switched-off programs lose nothing.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { startStack, pngBytes, ROOT } from './helpers.js';
import { HistoryStore } from '../../server/history.js';
import { createScheduler } from '../../server/scheduler.js';
import { createTrainer } from '../../server/trainer.js';
import { createTagger } from '../../server/tagger.js';
import { createCovers } from '../../server/covers.js';
import { createPosters } from '../../server/posters.js';
import { createComfyProxy } from '../../server/proxy.js';
import { findFfmpeg } from '../../server/kidsafe.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-jobs-'));
const alive = setInterval(() => {}, 1000); after(() => clearInterval(alive)); // the server's own waits do not keep a process open
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end;) { const v = await f(); if (v) return v; await sleep(10); } throw new Error('waited too long'); };
const reply = (b, status = 200) => new Response(JSON.stringify(b), { status });
const closed = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
const listen = (srv) => new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv.address().port)));

// ---- the batch ---------------------------------------------------------------------------------
function batch({ dir = tmp(), env = { queue: [], history: {}, sent: 0 } } = {}) {
  const history = new HistoryStore(dir);
  let t = 1000; const clock = { add(ms) { t += ms; } };
  const fetchImpl = async (url, o = {}) => {
    const p = new URL(url).pathname.replace(/^\/api(?=\/)/, '');
    if (p === '/prompt') { env.sent++; const b = JSON.parse(o.body); return env.onPrompt(b, o.signal); }
    if (p === '/queue') { const q = env.queue; env.afterQueue?.(); return reply({ queue_running: q, queue_pending: [] }); }
    if (p === '/history') return reply(env.history);
    const id = p.slice('/history/'.length); return reply(env.history[id] ? { [id]: env.history[id] } : {});
  };
  const s = createScheduler({ dataDir: dir, history, getComfyUrl: () => 'http://c', gpuUtil: async () => 0, fetchImpl, now: () => t, promptTimeoutMs: 40 });
  return { s, env, history, clock, dir };
}
const JOB = { graph: { 1: { class_type: 'SaveImage', inputs: {} } }, meta: { workflow: 'w', prompt: 'p' }, label: 'one' };
const DONE = { outputs: { 9: { images: [{ filename: 'a.png', subfolder: '', type: 'output' }] } }, status: { completed: true, status_str: 'success' } };
const hang = (signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason)));

test('batch: ComfyUI takes a job but answers too late: the job is found again, not failed and not sent twice', async () => {
  const r = batch();
  r.env.onPrompt = (b, signal) => { r.env.queue = [[1, 'p1', b.prompt, b.extra_data, []]]; return hang(signal); };
  r.s.add([JOB]); r.s.start(null); await r.s.tick();
  const j = r.s.view().jobs[0];
  assert.deepEqual([j.status, r.env.sent], ['running', 1]);
  r.env.history = { p1: DONE }; r.env.queue = [];
  await r.s.tick();
  assert.deepEqual([r.s.view().jobs[0].status, r.env.sent], ['done', 1]);
  assert.equal(r.history.data.entries[0].images[0].filename, 'a.png');
});

test('batch: a job ComfyUI never got fails after a minute; one sent before the app stopped is found after a restart', async () => {
  const r = batch(); r.env.onPrompt = (b, signal) => hang(signal);
  r.s.add([JOB]); r.s.start(null); await r.s.tick();
  assert.equal(r.s.view().jobs[0].status, 'running');
  r.clock.add(61000); await r.s.tick();
  assert.equal(r.s.view().jobs[0].status, 'failed');
  const a = batch(); a.env.onPrompt = (b, signal) => { a.env.mine = b.extra_data; return hang(signal); };
  a.s.add([JOB]); a.s.start(null); await a.s.tick();
  const b = batch({ dir: a.dir, env: { ...a.env, sent: 0, queue: [[1, 'p9', {}, a.env.mine, []]] } });
  await b.s.tick();
  assert.deepEqual([b.s.has('p9'), b.env.sent], [true, 0]);
});

test('batch: a job that finishes between the two questions is done, not "lost"', async () => {
  const r = batch(); r.env.onPrompt = async (b) => { r.env.queue = [[1, 'p1', b.prompt, {}, []]]; return reply({ prompt_id: 'p1' }); };
  r.s.add([JOB]); r.s.start(null); await r.s.tick();
  r.env.queue = []; r.env.afterQueue = () => { r.env.history = { p1: DONE }; };
  await r.s.tick();
  assert.equal(r.s.view().jobs[0].status, 'done');
});

// ---- training ------------------------------------------------------------------------------------
function training(queue) {
  const root = tmp(), input = path.join(root, 'input');
  for (const n of ['a', 'b']) { fs.mkdirSync(path.join(input, 'concept-train', n), { recursive: true }); fs.writeFileSync(path.join(input, 'concept-train', n, '1.png'), pngBytes()); fs.writeFileSync(path.join(input, 'concept-train', n, '1.txt'), n); }
  const tk = path.join(root, 'tk'), py = process.platform === 'win32' ? path.join(tk, 'venv', 'Scripts', 'python.exe') : path.join(tk, 'venv', 'bin', 'python');
  fs.mkdirSync(path.dirname(py), { recursive: true }); fs.writeFileSync(py, ''); fs.writeFileSync(path.join(tk, 'run.py'), '');
  const kids = [];
  const spawnImpl = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 0; c.kill = () => {}; kids.push(c); return c; };
  const fetchImpl = async (url, o = {}) => (url.endsWith('/queue') ? queue(o.signal) : reply({ system: { argv: ['main.py', '--input-directory', input, '--output-directory', path.join(root, 'output')] } }));
  const t = createTrainer({ cfg: { aiToolkitDir: tk, dataDir: path.join(root, 'data') }, getComfyUrl: () => 'http://c', ollama: null, fetchImpl, spawnImpl, env: {}, tickMs: 1e9, queueTimeoutMs: 30 });
  return { t, kids, add: (n) => t.add({ family: 'zimage', folder: `concept-train/${n}`, slug: n, name: n, steps: 100 }) };
}

test('training: after Stop the next one waits until the stopped one is really gone', async () => {
  const r = training(async () => reply({ queue_running: [] }));
  await r.add('a'); await r.add('b'); await r.t.startNow();
  await until(() => r.kids.length === 1);
  r.t.stop(); await r.t.startNow(); await sleep(50);
  assert.equal(r.kids.length, 1, 'two at once would fill the graphics card');
  r.kids[0].emit('exit', 1);
  await r.t.startNow(); await until(() => r.kids.length === 2);
});

test('training: a ComfyUI that does not answer is busy; only a closed one is free', async () => {
  const slow = training((signal) => hang(signal));
  await slow.add('a'); await slow.t.startNow(); await sleep(120);
  assert.equal(slow.kids.length, 0);
  assert.match(JSON.stringify(slow.t.view()), /not answering/);
  const off = training(async () => { throw closed(); });
  await off.add('a'); await off.t.startNow(); await sleep(50);
  assert.doesNotMatch(JSON.stringify(off.t.view()), /not answering/);
});

// ---- tags ------------------------------------------------------------------------------------------
test('tags: with Ollama switched off no picture is given up; it is tagged when Ollama is back', async () => {
  const dir = tmp(), history = new HistoryStore(dir); let on = false, t = 0;
  await history.add({ workflow: 'x', prompt: 'a', images: [{ filename: 'a.png', subfolder: '', type: 'output' }] });
  await history.add({ workflow: 'x', prompt: 'b', images: [{ filename: 'b.png', subfolder: '', type: 'output' }] });
  history.data.entries[1].tagFails = 3; // given up on by the old version
  const fetchImpl = async (u) => {
    if (u.endsWith('/queue')) return reply({ queue_running: [], queue_pending: [] });
    if (u.includes('/view?')) return new Response(pngBytes());
    if (!on) throw closed();
    return reply({ response: JSON.stringify({ genre: ['sci-fi'], mood: ['epic'], palette: ['neon'], setting: ['city-street'], lighting: ['neon-lit'], medium: ['3d-render'] }), done: true });
  };
  const g = createTagger({ history, dataDir: dir, getComfyUrl: () => 'http://c', getOllamaUrl: () => 'http://o', gpuUtil: async () => 0, fetchImpl, now: () => t, quietMs: 1000, intervalMs: 1e9 });
  g.start(); await until(() => !history.data.entries[1].tagFails); g.stop();
  for (let i = 0; i < 30; i++) { t += 60000; await g.tick(); }
  assert.deepEqual(history.data.entries.map((e) => e.tagFails), [undefined, undefined]);
  on = true; for (let i = 0; i < 6; i++) { t += 60000; await g.tick(); }
  assert.ok(history.data.entries.every((e) => e.tags));
  history.data.entries[0].tagFails = 3; delete history.data.entries[0].tags;
  const again = createTagger({ history, dataDir: dir, getComfyUrl: () => 'http://c', getOllamaUrl: () => 'http://o', gpuUtil: async () => 0, fetchImpl, now: () => t, intervalMs: 1e9 });
  again.start(); await sleep(50); again.stop();
  assert.equal(history.data.entries[0].tagFails, 3, 'the second try is given once');
});

// ---- covers + thumbnails (ffmpeg) --------------------------------------------------------------------
const ffmpeg = findFfmpeg({}, process.env);
let have = true; try { execFileSync(ffmpeg, ['-version'], { stdio: 'ignore' }); } catch { have = false; }
const skip = !have && 'ffmpeg not found';
function coverRig(paint, retryMs) {
  const dir = tmp(), out = path.join(dir, 'output'); fs.mkdirSync(path.join(out, 'x'), { recursive: true });
  for (const f of ['s.mp3', 'x/s.mp3']) fs.writeFileSync(path.join(out, f), 'not really music');
  const song = (id, subfolder) => ({ id, createdAt: 1, workflow: 'ai:ace-step-15', prompt: 'dream pop', params: { lyrics: 'la' }, files: [{ filename: 's.mp3', subfolder, type: 'output' }] });
  const history = { data: { entries: [song('e1', ''), song('e2', 'x')] } };
  const c = createCovers({ dataDir: dir, ffmpeg, outputDirOf: async () => out, history, qwen: { cover: async () => ({ prompt: 'x' }) }, paint, retryMs });
  return { c, ref: { filename: 's.mp3', subfolder: '', type: 'output' }, other: { filename: 's.mp3', subfolder: 'x', type: 'output' } };
}
const busy = () => Object.assign(new Error('busy'), { status: 409, code: 'busy' });

test('covers: busy for a long time, then free: the cover is made; who asked hears "busy" and keeps the place', { skip }, async () => {
  let tries = 0;
  const r = coverRig(async () => { if (++tries <= 15) throw busy(); return pngBytes(); }, 10);
  await assert.rejects(r.c.make(r.ref), (e) => e.status === 409 && /GPU is busy/.test(e.message));
  await until(() => r.c.find(r.ref)); assert.equal(tries, 16);
});

test('covers: asked twice while it is being made: both get it; the same name in another folder is another song', { skip }, async () => {
  let painted = 0;
  const r = coverRig(async () => { painted++; await sleep(60); return pngBytes(); }, 1000);
  assert.deepEqual(await Promise.all([r.c.make(r.ref), r.c.make(r.ref), r.c.make(r.other)]), [{ ok: true }, { ok: true }, { ok: true }]);
  assert.equal(painted, 2);
});

test('thumbnails: a picture that cannot be read is tried once, and again when the file changes', { skip }, async () => {
  const dir = tmp(), out = tmp(), f = path.join(out, 'bad.png'), lines = [];
  fs.writeFileSync(f, 'not a picture');
  const ref = { filename: 'bad.png', subfolder: '', type: 'output' };
  const p = createPosters({ dataDir: dir, ffmpeg, outputDirOf: async () => out, history: { data: { entries: [{ id: 'h', images: [ref] }] } }, log: (m) => lines.push(m) });
  try {
    for (let i = 0; i < 4; i++) await p.scan({ full: true });
    assert.equal(lines.filter((l) => /bad\.png/.test(l)).length, 1);
    fs.copyFileSync(path.join(ROOT, 'app/icons/icon-192.png'), f);
    await p.scan({ full: true });
    assert.ok(p.lqip(ref), 'made now');
  } finally { p.close(); }
});

// ---- downloads, app files, LoRA import -----------------------------------------------------------------
test('ComfyUI stops halfway through a file: the phone\'s download ends too', async () => {
  const up = http.createServer((q, r) => { r.writeHead(200, { 'Content-Length': 1000, 'Content-Type': 'video/mp4' }); r.write('half'); setTimeout(() => r.destroy(), 50); });
  const port = await listen(up), proxy = createComfyProxy(() => `http://127.0.0.1:${port}`);
  const app = http.createServer((q, r) => proxy.web(q, r)), ap = await listen(app);
  try {
    const how = await Promise.race([sleep(3000).then(() => 'still waiting'), new Promise((ok) => http.get(`http://127.0.0.1:${ap}/comfy/view?filename=a.mp4`, (r) => { r.resume(); r.on('error', () => ok('cut')); r.on('end', () => ok('end')); }))]);
    assert.equal(how, 'cut');
  } finally { app.closeAllConnections(); up.closeAllConnections(); app.close(); up.close(); }
});

test('app files that did not change answer 304; a LoRA upload that breaks off leaves nothing behind', async () => {
  const out = tmp(), s = await startStack({ outputDir: out });
  try {
    const one = await fetch(`${s.base}/js/api.js`), tag = one.headers.get('etag');
    assert.ok(tag); await one.arrayBuffer();
    assert.equal((await fetch(`${s.base}/js/api.js`, { headers: { 'If-None-Match': tag } })).status, 304);
    assert.equal((await fetch(`${s.base}/js/api.js`, { headers: { 'If-None-Match': 'W/"other"' } })).status, 200);
    const files = () => fs.readdirSync(out, { recursive: true }).filter((f) => /part|safetensors/.test(f));
    const q = http.request(`${s.base}/api/loras/import?family=zimage&name=half`, { method: 'POST', headers: { 'Content-Length': 1e6 } });
    q.on('error', () => {}); q.write(Buffer.alloc(1000)); await until(() => files().length === 1);
    q.destroy(); await until(() => !files().length);
  } finally { await s.close(); }
});
