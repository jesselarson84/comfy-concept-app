// The app server: one copy per port, small answers (gzip, 304), the output folder, tidying History, the settings file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { startStack, ROOT } from './helpers.js';
import { loadConfig } from '../../server/config.js';
import { createOutputDirMemo } from '../../server/outputs.js';
import { createPruneGuard } from '../../server/vanished.js';
import { HistoryStore } from '../../server/history.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-srv-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end;) { const v = await f(); if (v) return v; await sleep(50); } throw new Error('waited too long'); };
/** The bytes as sent (fetch unzips by itself). */
const raw = (url, headers = {}) => new Promise((ok, no) => http.get(url, { headers }, (r) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => ok({ status: r.statusCode, headers: r.headers, body: Buffer.concat(c) })); }).on('error', no));
const entry = (i, extra = {}) => ({ id: `h_${i}`, sessionId: 's_1', createdAt: 1000 + i, workflow: 'w', prompt: `prompt number ${i}`, images: [{ filename: `f${i}.png`, subfolder: 'concept-app', type: 'output' }], files: [], ...extra });
const historyOf = (n, make = entry) => ({ version: 1, sessions: [{ id: 's_1', startedAt: 1, lastAt: 1 }], entries: Array.from({ length: n }, (_, i) => make(i)) });

test('big answers are zipped when asked for; an unchanged History is a 304', async () => {
  const s = await startStack({ comfyDown: true, data: { 'history.json': historyOf(300) } });
  try {
    const gz = await raw(`${s.base}/api/history`, { 'accept-encoding': 'gzip, br' }), plain = await raw(`${s.base}/api/history`);
    assert.equal(gz.headers['content-encoding'], 'gzip'); assert.equal(gz.headers.vary, 'Accept-Encoding');
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.ok(zlib.gunzipSync(gz.body).equals(plain.body)); assert.ok(gz.body.length < plain.body.length / 4);
    assert.equal(plain.headers['cache-control'], 'private, no-cache');
    const same = await raw(`${s.base}/api/history`, { 'if-none-match': gz.headers.etag });
    assert.deepEqual([same.status, same.body.length], [304, 0]);
    await fetch(`${s.base}/api/history/h_1`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{"favorite":true}' });
    assert.equal((await raw(`${s.base}/api/history`, { 'if-none-match': gz.headers.etag })).status, 200);
    const wf = await raw(`${s.base}/api/workflows`, { 'accept-encoding': 'gzip' });
    assert.equal(wf.headers['content-encoding'], 'gzip'); assert.equal(wf.headers['cache-control'], 'no-store');
    assert.ok(JSON.parse(zlib.gunzipSync(wf.body)).workflows.length > 10);
    assert.equal((await raw(`${s.base}/api/pc/now`, { 'accept-encoding': 'gzip' })).headers['content-encoding'], undefined, 'small ones are not');
  } finally { await s.close(); }
});

test('a kid device: its zipped History has no text of others and is never kept', async () => {
  const s = await startStack({ comfyDown: true, data: { 'history.json': historyOf(300) } });
  try {
    const cookie = 'cdev=kid-device-0123456789';
    const post = (p, b) => fetch(s.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(b) });
    await post('/api/kidsafe/pin', { pin: '4821' });
    await post('/api/kidsafe/device', { on: true, pin: '4821' });
    const open = await raw(`${s.base}/api/history`);
    const r = await raw(`${s.base}/api/history`, { cookie, 'accept-encoding': 'gzip', 'if-none-match': open.headers.etag });
    assert.deepEqual([r.status, r.headers['content-encoding'], r.headers['cache-control'], r.headers.etag], [200, 'gzip', 'no-store', undefined]);
    assert.doesNotMatch(zlib.gunzipSync(r.body).toString(), /prompt number/);
  } finally { await s.close(); }
});

test('ComfyUI is asked for its output folder once for many files, also when it is slow; a new folder is noticed', async () => {
  let calls = 0, dir = tmp(), slow = 0, up = true, t = 0;
  const fetchImpl = async () => { calls++; await sleep(slow); if (!up) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); return new Response(JSON.stringify({ system: { argv: ['main.py', '--output-directory', dir] } })); };
  const lines = [];
  const ask = createOutputDirMemo({ comfyUrl: 'http://127.0.0.1:8188' }, { fetchImpl, now: () => t, log: (m) => lines.push(m) });
  slow = 30;
  assert.deepEqual([...new Set(await Promise.all(Array.from({ length: 60 }, () => ask())))], [dir]);
  assert.equal(calls, 1);
  const old = dir; dir = tmp(); slow = 300; t = 61000;
  const at = Date.now(); assert.equal(await ask(), old); assert.ok(Date.now() - at < 100, 'the known folder at once');
  assert.equal(await ask({ fresh: true }), dir, 'a delete waits for the real answer');
  assert.equal(calls, 2); assert.equal(await ask(), dir);
  // ComfyUI off: asked again only every 15 s, and one line in the log
  const off = createOutputDirMemo({ comfyUrl: 'http://127.0.0.1:8188' }, { fetchImpl, now: () => t, log: (m) => lines.push(m) });
  up = false; slow = 0; calls = 0; lines.length = 0;
  for (let i = 0; i < 60; i++) { t += 1000; assert.equal(await off(), null); }
  assert.ok(calls <= 5, `${calls} questions`); assert.equal(lines.length, 1);
});

test('60 songs in History cost one question to ComfyUI', async () => {
  const s = await startStack({ data: { 'history.json': historyOf(60, (i) => entry(i, { images: [], files: [{ filename: `s${i}.mp3`, subfolder: '', type: 'output' }] })) } });
  try {
    let asked = 0;
    s.mock.server.prependListener('request', (q) => { if (/system_stats/.test(q.url)) asked++; });
    await raw(`${s.base}/api/history`); await raw(`${s.base}/api/history`);
    assert.ok(asked <= 1, `${asked} questions`);
  } finally { await s.close(); }
});

test('History tidy-up: another output folder or a mass loss removes nothing; a few deleted files still go', () => {
  const dataDir = tmp(), A = tmp(), B = tmp(), lines = [];
  fs.writeFileSync(path.join(dataDir, 'history.json'), JSON.stringify(historyOf(100)));
  const history = new HistoryStore(dataDir), ids = history.data.entries.map((e) => e.id);
  const mk = (now = 5000) => createPruneGuard({ dataDir, history, log: (m) => lines.push(m), now: () => now });
  let g = mk();
  assert.deepEqual(g(ids.slice(0, 3), A), ids.slice(0, 3), 'the first time: as always');
  assert.deepEqual(g(ids.slice(0, 40), A), []); assert.deepEqual(g(ids.slice(0, 40), A), []);
  assert.equal(lines.length, 1, 'said once');
  g = mk(); // after a restart the folder is still known
  assert.deepEqual(g(ids, B), [], 'a new, empty folder');
  assert.deepEqual(g(ids.slice(0, 5), B), [], 'older results stay later too');
  history.data.entries.push({ ...ids && entry(500), createdAt: 6000 });
  assert.deepEqual(g(['h_1', 'h_500'], B), ['h_500'], 'results made since are tidied as before');
  assert.deepEqual(g(ids.slice(0, 2), A), [], 'back to the old folder: nothing at once');
  assert.deepEqual(g(ids.slice(0, 2), A), ids.slice(0, 2));
  g.note(['h_0']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'history-removed.jsonl'), 'utf8')).entry.prompt, 'prompt number 0');
});

test('pruneVanished in the app: a switched folder keeps History, a deleted file still leaves it (and stays on record)', async () => {
  const out = tmp(), other = tmp(), n = 6;
  fs.mkdirSync(path.join(out, 'concept-app'));
  for (let i = 0; i < n; i++) fs.writeFileSync(path.join(out, 'concept-app', `f${i}.png`), 'x');
  const s = await startStack({ comfyDown: true, projects: true, outputDir: out, data: { 'history.json': historyOf(n) } });
  try {
    assert.deepEqual(await s.app.pruneVanished(), []);
    fs.unlinkSync(path.join(out, 'concept-app', 'f2.png'));
    assert.deepEqual(await s.app.pruneVanished(), ['h_2']);
    assert.match(fs.readFileSync(path.join(s.dataDir, 'history-removed.jsonl'), 'utf8'), /"id":"h_2"/);
    s.app.cfg.comfyOutputDir = other;
    for (let i = 0; i < 3; i++) assert.deepEqual(await s.app.pruneVanished(), []);
    assert.equal(s.app.history.data.entries.length, n - 1);
  } finally { await s.close(); }
});

test('settings file: a BOM is fine, no file is silent, a typing slip is reported without its contents', () => {
  const load = (text) => { const root = tmp(); if (text !== null) fs.writeFileSync(path.join(root, 'config.local.json'), text); return loadConfig({}, { root }); };
  const err = console.error; console.error = () => {};
  try {
    const bom = load('\uFEFF{"port": 4000}'); assert.deepEqual([bom.port, bom.configError], [4000, undefined]);
    assert.equal(load(null).configError, undefined);
    const bad = load('{\n "port": 4000,\n "driveDir": "Q:\\My Drive"\n}');
    assert.equal(bad.port, 3100); assert.match(bad.configError, /config\.local\.json has a typing mistake/); assert.doesNotMatch(bad.configError, /My Drive/);
    assert.match(load('[1]').configError, /config\.local\.json/);
  } finally { console.error = err; }
});

test('the settings problem reaches the app, not a kid device', async () => {
  const s = await startStack({ comfyDown: true });
  try {
    const get = async () => (await (await fetch(`${s.base}/api/config`)).json()).configError;
    assert.equal(await get(), undefined);
    s.app.cfg.configError = 'config.local.json has a typing mistake.';
    assert.match(await get(), /typing mistake/);
    const cookie = 'cdev=kid-device-0123456789';
    const post = (p, b) => fetch(s.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(b) });
    await post('/api/kidsafe/pin', { pin: '4821' }); await post('/api/kidsafe/device', { on: true, pin: '4821' });
    assert.equal((await (await fetch(`${s.base}/api/config`, { headers: { cookie } })).json()).configError, undefined);
  } finally { await s.close(); }
});

// ---- the real server process -----------------------------------------------------------------
const freePort = () => new Promise((ok) => { const x = net.createServer().listen(0, '127.0.0.1', () => { const { port } = x.address(); x.close(() => ok(port)); }); });
function run(dataDir, port) {
  const p = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], { env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, COMFY_URL: 'http://127.0.0.1:9', OLLAMA_URL: 'http://127.0.0.1:9', PROJECTS_DIR: path.join(dataDir, 'none'), DRIVE_DIR: path.join(dataDir, 'none') }, stdio: ['ignore', 'pipe', 'pipe'] });
  const r = { p, out: '', code: null }; for (const x of [p.stdout, p.stderr]) x.on('data', (d) => { r.out += d; });
  r.ended = new Promise((ok) => p.on('exit', (c) => { r.code = c; ok(c); }));
  r.up = () => until(async () => { if (r.code !== null) throw new Error(r.out); try { return (await fetch(`http://127.0.0.1:${port}/api/pc/now`)).ok; } catch { return false; } });
  return r;
}

test('started twice: the second copy says so, ends with code 1 and touches nothing; after a stop the port is free again', { timeout: 60000 }, async () => {
  const dataDir = tmp(), port = await freePort(), started = [];
  const go = () => { const r = run(dataDir, port); started.push(r); return r; };
  try {
    const one = go(); await one.up(); assert.match(one.out, /Comfy UI app:/);
    // a training as the running copy would have it: a second copy used to mark it "interrupted"
    const q = path.join(dataDir, 'training', 'queue.json'); fs.mkdirSync(path.dirname(q), { recursive: true });
    fs.writeFileSync(q, '{"jobs":[{"id":"t_1","slug":"a","state":"training"}],"active":true}');
    await until(() => ['tagger.json', 'notion-lists.json'].every((f) => fs.existsSync(path.join(dataDir, f)))); // the running copy's own start-up writes
    const snap = () => fs.readdirSync(dataDir, { recursive: true }).sort().map((f) => { const st = fs.statSync(path.join(dataDir, f)); return st.isFile() ? `${f} ${fs.readFileSync(path.join(dataDir, f), 'hex')}` : f; });
    const was = snap(), t = Date.now(), two = go();
    assert.equal(await two.ended, 1); assert.ok(Date.now() - t < 10000);
    assert.match(two.out, new RegExp(`Already running on port ${port}`)); assert.doesNotMatch(two.out, /uncaughtException/);
    assert.deepEqual(snap(), was);
    assert.equal(one.code, null); assert.ok((await fetch(`http://127.0.0.1:${port}/`)).ok);
    // restart: the new copy is started while the old one is just closing
    const three = go(); await sleep(150); one.p.kill('SIGKILL'); await one.ended;
    await three.up(); assert.equal(three.code, null);
  } finally { for (const r of started) if (r.code === null) { r.p.kill('SIGKILL'); await r.ended; } }
});

test('a request that comes in while the app is still loading waits for it', { timeout: 60000 }, async () => {
  const port = await freePort(), r = run(tmp(), port);
  try {
    const res = await until(async () => { try { return await fetch(`http://127.0.0.1:${port}/api/pc/now`); } catch { return null; } });
    assert.equal(res.status, 200);
  } finally { r.p.kill('SIGKILL'); await r.ended; }
});
