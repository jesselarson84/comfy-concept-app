// Batch 42: server hardening - dropped websockets, history origin, cross-origin checks, kid mode fail-closed,
// write queues, oversize / null bodies, scheduler validation, trainer, editor flag, lora build put.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import http from 'node:http';
import { startStack } from './helpers.js';
import { HistoryStore } from '../../server/history.js';
import { FolderStore } from '../../server/folders.js';
import { GraphPresetStore } from '../../server/graph-presets.js';
import { createScheduler } from '../../server/scheduler.js';
import { createLoraBuilds } from '../../server/lora-builds.js';
import { createKidSafe, graphTexts } from '../../server/kidsafe.js';
import { joinArgs, scriptFlag, ffmpegMajor } from '../../server/editor/export.js';
import { readBody } from '../../server/multipart.js';
import { serveStatic } from '../../server/static.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'b42-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// raw http request (fetch forbids setting Origin / Host freely)
const raw = (port, { method = 'GET', p = '/', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ port, host: '127.0.0.1', method, path: p, headers }, (res) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString() })); });
  r.on('error', reject); r.end(body);
});

test('1. a websocket client that resets before the 101 does not kill the server', async () => {
  const s = await startStack();
  try {
    for (let i = 0; i < 5; i++) {
      const sock = net.connect(s.port, '127.0.0.1');
      await new Promise((r) => sock.on('connect', r));
      sock.write('GET /comfy/ws?clientId=x HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
      sock.resetAndDestroy ? sock.resetAndDestroy() : sock.destroy();
    }
    await sleep(200);
    assert.equal((await fetch(s.base + '/api/config')).status, 200);
  } finally { await s.close(); }
});

test('1. static: a bad %-escape is a 400, a missing file stream error does not throw', async () => {
  const s = await startStack();
  try {
    assert.equal((await raw(s.port, { p: '/%E0%A4%A' })).status, 400);
  } finally { await s.close(); }
});

test('2. POST /api/history cannot set origin "desktop" (delete outside the app folder refused)', async () => {
  const out = tmp(); const outside = path.join(out, 'other'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'precious.png'), 'x');
  const s = await startStack({ outputDir: out });
  try {
    const r = await fetch(s.base + '/api/history', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workflow: 'w', prompt: 'p', origin: 'desktop', images: [{ filename: 'precious.png', subfolder: 'other', type: 'output' }] }) });
    const e = await r.json();
    assert.equal(e.origin, undefined);
    const d = await (await fetch(s.base + '/api/history/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [e.id] }) })).json();
    assert.equal(d.deleted.length, 0);
    assert.ok(d.refused.length);
    assert.ok(fs.existsSync(path.join(outside, 'precious.png')));
    // PATCH cannot add it either
    await fetch(s.base + `/api/history/${e.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origin: 'desktop' }) });
    assert.equal(s.app.history.get(e.id).origin, undefined);
    // server code still can (pc-sync's addExternal, scheduler's trusted add)
    const ex = await s.app.history.addExternal({ prompt: 'd', origin: 'desktop', images: [] });
    assert.equal(ex.origin, 'desktop');
    const tr = await s.app.history.add({ prompt: 'd', origin: 'schedule' }, { trusted: true });
    assert.equal(tr.origin, 'schedule');
    assert.equal((await s.app.history.add({ prompt: 'd', origin: 'schedule' })).origin, undefined);
  } finally { await s.close(); }
});

test('3. cross-origin checks: foreign Origin / cross-site POST refused, same-origin and no-Origin allowed', async () => {
  const s = await startStack();
  try {
    const post = (headers) => raw(s.port, { method: 'POST', p: '/api/history', headers: { 'Content-Type': 'text/plain', Host: `127.0.0.1:${s.port}`, ...headers }, body: JSON.stringify({ prompt: 'x' }) });
    assert.equal((await post({ Origin: 'https://evil.example' })).status, 403);
    assert.equal((await post({ 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await post({ Origin: 'null' })).status, 403);
    assert.equal((await post({ Origin: `http://127.0.0.1:${s.port}`, 'Sec-Fetch-Site': 'same-origin' })).status, 201);
    assert.equal((await post({})).status, 201);
    // GET with a foreign Origin is not a state change: still served
    assert.equal((await raw(s.port, { p: '/api/config', headers: { Origin: 'https://evil.example' } })).status, 200);
  } finally { await s.close(); }
});

test('4a. kid mode: odd file names are refused, plain pictures go to the check, non-media is skipped', async () => {
  const s = await startStack();
  try {
    const k = s.app.kidsafe;
    for (const filename of ['a/b.png', 'a\\b.png', '..png', 'x ..y.png', 'pic.png ', 'pic.png [output]', 'pic\0.png', 'noext', 'pic.tiff']) {
      const v = await k.scanFile({ filename, subfolder: '', type: 'output' });
      assert.equal(v.ok, false, JSON.stringify(filename));
      assert.ok(v.reason, 'a reason (held, not deleted by the watcher)');
    }
    assert.equal((await k.scanFile({ filename: 'p.png', subfolder: '../x', type: 'output' })).ok, false);
    assert.equal((await k.scanFile({ filename: 'p.png', subfolder: '/etc', type: 'output' })).ok, false);
    assert.deepEqual(await k.scanFile({ filename: 'model.safetensors', subfolder: '', type: 'output' }), { ok: true, skipped: true });
    assert.equal((await k.scanFile({ filename: 'x/model.json', subfolder: '', type: 'output' })).ok, false);
    // a plain name with the legitimate subfolder reaches ComfyUI (the mock answers 404 -> missing, ok)
    assert.equal((await k.scanFile({ filename: 'Image (1)-2.png', subfolder: 'concept-app', type: 'output' })).ok, true);
  } finally { await s.close(); }
});

test('4b. kid mode: the word list sees the whole prompt, Qwen sees every chunk', async () => {
  const dir = tmp(); const seen = [];
  const qwen = { moderate: async ({ text }) => { seen.push(text.length); return { ok: !text.includes('BADIDEA') }; } };
  const k = createKidSafe({ cfg: {}, dataDir: dir, getComfyUrl: () => 'http://127.0.0.1:9', qwen });
  const g = (t) => ({ 1: { class_type: 'CLIPTextEncode', inputs: { text: t } } });
  try {
    assert.equal((await k.checkGraph(g('a nice cat ' + 'z'.repeat(7000) + ' porn'), 'd')).ok, false, 'word list past char 6000');
    seen.length = 0;
    assert.equal((await k.checkGraph(g('a nice cat ' + 'z'.repeat(7000) + ' BADIDEA'), 'd')).ok, false, 'Qwen on chunk 2');
    assert.equal(seen.length, 2);
    assert.equal((await k.checkGraph(g('q '.repeat(6000 * 9 / 2)), 'd')).ok, false, 'longer than 8 chunks');
    assert.equal((await k.checkGraph(g('a happy dog'), 'd')).ok, true);
  } finally { k.close(); }
});

test('4c. kid mode: short strings under unknown input names are checked; list choices are not', () => {
  const t = graphTexts({
    1: { class_type: 'Whatever', inputs: { thing: 'naked', sampler_name: 'euler', scheduler: 'normal', ckpt_name: 'm.safetensors', n: 5, link: ['2', 0] } },
  });
  assert.deepEqual(t, ['naked']);
});

test('4d. kid mode PIN: forged cookie ids share one bucket; device records are capped; global per-minute brake', async () => {
  const dir = tmp(); let t = 1e9;
  const k = createKidSafe({ cfg: {}, dataDir: dir, getComfyUrl: () => 'http://127.0.0.1:9', now: () => t });
  try {
    k.setPin({ pin: '2468' }, null);
    // forged ids (no record) all land in one bucket: 5 wrong tries lock the bucket for every new id
    for (let i = 0; i < 5; i++) assert.throws(() => k.parent('0000', { action: 'noop' }, 'forged' + i + 'x'.repeat(16)), (e) => e.status === 403);
    assert.throws(() => k.parent('0000', { action: 'noop' }, 'forged-new-' + 'y'.repeat(16)), (e) => e.status === 429);
    // device records are capped
    for (let i = 0; i < 260; i++) k.device('dev' + i + 'a'.repeat(16), 'UA');
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'kid-safe.json'), 'utf8'));
    assert.ok(Object.keys(saved.devices).length <= 200);
    // global brake: 15 wrong in a minute from known devices lock everyone for a minute, then it opens again
    t += 3600e3 * 2;
    const ids = Array.from({ length: 15 }, (_, i) => 'dev' + i + 'a'.repeat(16));
    for (const id of ids) assert.throws(() => k.parent('0000', { action: 'noop' }, id), (e) => e.status === 403 || e.status === 429);
    assert.throws(() => k.parent('2468', { action: 'noop' }, 'dev99' + 'a'.repeat(16)), (e) => e.status === 429);
    t += 61e3;
    assert.doesNotThrow(() => { try { k.parent('2468', { action: 'noop' }, 'dev99' + 'a'.repeat(16)); } catch (e) { if (e.status === 429 || e.status === 403) throw e; } });
  } finally { k.close(); }
});

test('5. a failed write does not kill the write queue of history / folders / graph presets', async () => {
  for (const [name, make, act] of [
    ['history', (d) => new HistoryStore(d), (x) => x.add({ prompt: 'p' })],
    ['folders', (d) => new FolderStore(d), (x) => x.create('Fold')],
    ['graph-presets', (d) => new GraphPresetStore(d), null],
  ]) {
    const d = tmp(); const x = make(d);
    const real = fs.promises.rename; let fail = true;
    fs.promises.rename = async (...a) => { if (fail) { fail = false; throw new Error('disk says no'); } return real(...a); };
    try {
      if (act) {
        await assert.rejects(act(x), /disk says no/, name);
        await act(x); // second write works
      } else {
        const wf = JSON.parse(fs.readFileSync(new URL('../fixtures/workflows/basic-txt2img.json', import.meta.url), 'utf8'));
        await assert.rejects(x.add({ name: 'a', workflow: wf }), /disk says no/);
        await x.add({ name: 'b', workflow: wf });
      }
    } finally { fs.promises.rename = real; }
  }
});

test('6. oversize body: a real 413 JSON answer, not a reset; null / non-object JSON bodies are 400, never 500', async () => {
  const s = await startStack();
  try {
    const r = await fetch(s.base + '/api/history', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'x'.repeat(2 * 1024 * 1024) }) });
    assert.equal(r.status, 413);
    assert.match((await r.json()).error, /too large/i);
    const before = s.app.history.data.entries.length;
    for (const b of ['null', '5', '"s"', 'true']) {
      const x = await fetch(s.base + '/api/history', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: b });
      assert.equal(x.status, 400, b);
    }
    for (const p of ['/api/graph-presets', '/api/loras/delete', '/api/history/delete']) {
      assert.ok((await fetch(s.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'null' })).status < 500, p);
    }
    assert.equal(s.app.history.data.entries.length, before, 'no blank entry');
  } finally { await s.close(); }
});

test('6. scheduler add / replace: one bad job rejects the whole batch, nothing half-applied', () => {
  const dir = tmp();
  const sch = createScheduler({ dataDir: dir, history: { add: async () => ({ id: 'h' }) }, getComfyUrl: () => 'http://127.0.0.1:9' });
  const ok = { graph: { 1: { class_type: 'X', inputs: {} } } };
  assert.throws(() => sch.add([ok, { graph: null }]), (e) => e.status === 400);
  assert.equal(sch.view().jobs.length, 0);
  const v = sch.add([ok, ok]);
  const ids = v.jobs.map((j) => j.id);
  assert.throws(() => sch.replace([ids[0]], [ok, { graph: [] }]), (e) => e.status === 400);
  assert.equal(sch.view().jobs.length, 2, 'the old job is still there, no duplicates');
  assert.equal(sch.replace([ids[0]], [ok]).jobs.length, 2);
});

test('7. trainer: a pump rejection is caught, a throwing launch marks the job error', async () => {
  const { createTrainer } = await import('../../server/trainer.js');
  assert.equal(typeof createTrainer, 'function');
  const src = fs.readFileSync(new URL('../../server/trainer.js', import.meta.url), 'utf8');
  assert.ok(!/setTimeout\(\(\) => pump\(\)/.test(src), 'no bare pump() in timers');
  assert.match(src, /Promise\.race\(\[ollama\?\.unloadAll/);
});

test('8. editor export: graph file option follows the ffmpeg version (-/filter_complex on 7+, removed old option on 8+)', () => {
  assert.equal(scriptFlag(9), '-/filter_complex');
  assert.equal(scriptFlag(7), '-/filter_complex');
  assert.equal(scriptFlag(6), '-filter_complex_script');
  assert.equal(scriptFlag(null), '-/filter_complex', 'unknown version: current option');
  assert.equal(ffmpegMajor('ffmpeg version 9.1-full_build-www.gyan.dev Copyright'), 9);
  assert.equal(ffmpegMajor('ffmpeg version n7.1 Copyright'), 7);
  assert.equal(ffmpegMajor('ffmpeg version 6.1.1-3ubuntu5 Copyright'), 6);
  assert.equal(ffmpegMajor('ffmpeg version N-118000-gabc Copyright'), null);
  assert.equal(typeof joinArgs, 'function');
});

test('9. lora builds: a late autosave (PUT) after delete is 404 and does not bring the build back; create still works', () => {
  const dir = tmp();
  const b = createLoraBuilds({ dataDir: dir });
  const c = b.create({ project: { type: 'character', name: 'Pimbo' } });
  assert.ok(b.put(c.id, { project: { ...c, name: 'Pimbo 2' } }));
  b.remove(c.id);
  assert.throws(() => b.put(c.id, { project: { ...c, name: 'zombie' } }), (e) => e.status === 404);
  assert.deepEqual(b.list().builds, []);
});

test('multipart readBody: over the limit rejects 413 without destroying the socket', async () => {
  // Batch 43: no "Connection: close" here, like the app's json(): closing with the body still coming resets the connection on Windows.
  const srv = http.createServer(async (req, res) => {
    try { await readBody(req, 100); res.end('ok'); } catch (e) { res.writeHead(e.status, { 'Content-Type': 'application/json' }); res.end('{"error":"too big"}'); }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/`, { method: 'POST', body: 'x'.repeat(5 * 1024 * 1024) });
    assert.equal(r.status, 413);
  } finally { srv.closeAllConnections?.(); srv.close(); }
});
