import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { kidOddRawPath, kidApiClosedFor, wordHit, normalize } from '../../server/kidsafe.js';
import { createComfyProxy, pickEncoding, cachePolicyFor, isStaticish } from '../../server/proxy.js';

test('kid: odd /comfy paths are refused', () => {
  for (const u of ['/comfy/%70rompt', '/comfy/api/%70rompt', '/comfy/%76iew?x=1', '/comfy/%6danager/x', '/comfy//prompt', '/comfy/./prompt', '/comfy/a/../prompt', '/comfy/a\\prompt']) assert.equal(kidOddRawPath(u), true, u);
  for (const u of ['/comfy/prompt', '/comfy/view?filename=a%20b.png', '/comfy/', '/api/history', '/comfy']) assert.equal(kidOddRawPath(u), false, u);
});
test('kid: closed routes', () => {
  assert.equal(kidApiClosedFor('POST', '/api/claude/ask'), true);
  assert.equal(kidApiClosedFor('GET', '/api/train/status'), true);
  assert.equal(kidApiClosedFor('POST', '/api/train'), true);
  assert.equal(kidApiClosedFor('POST', '/api/loras/delete'), true);
  assert.equal(kidApiClosedFor('GET', '/api/loras'), false);
  assert.equal(kidApiClosedFor('POST', '/api/history/delete'), true);
  assert.equal(kidApiClosedFor('POST', '/api/editor/export'), true);
  assert.equal(kidApiClosedFor('GET', '/api/history'), false);
});
test('word list fixes', () => {
  for (const t of ['nu\u200bde woman', 'n\u00adaked', 'nud\u0435 pic', 'nuuude', 'sexxy girl', 'nakedness', 'pussy', 'underboob', 'bare breasts', 'without any clothes']) assert.ok(wordHit(t), t);
  for (const t of ['graduated cum laude', 'magna cum laude', 'a red bobs burger', 'chicken breast dinner', 'a cat']) assert.equal(wordHit(t), null, t);
  assert.equal(normalize('a\u200bb'), 'ab');
});

test('proxy: encoding, cache policy', () => {
  assert.equal(pickEncoding('gzip, deflate, br'), 'br');
  assert.equal(pickEncoding('gzip'), 'gzip');
  assert.equal(pickEncoding('br;q=0, gzip'), 'gzip');
  assert.equal(pickEncoding(''), null);
  assert.match(cachePolicyFor('/assets/a-1.js'), /immutable/);
  assert.match(cachePolicyFor('/api/global_subgraphs/abc'), /immutable/);
  assert.equal(cachePolicyFor('/api/object_info'), 'no-cache');
  assert.equal(cachePolicyFor('/extensions/x/y.js'), 'no-cache');
  assert.equal(cachePolicyFor('/prompt'), null);
  assert.equal(isStaticish('/view?filename=a.png'), false);
});

test('proxy: compresses, caches by ETag, 304', async () => {
  const body = JSON.stringify({ a: 'x'.repeat(5000) });
  const up = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(body); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const proxy = createComfyProxy(() => `http://127.0.0.1:${up.address().port}`, '/comfy', { optimize: true });
  const front = http.createServer((req, res) => proxy.web(req, res));
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  const get = (path, headers) => new Promise((resolve, reject) => http.get({ port: front.address().port, host: '127.0.0.1', path, headers }, (r) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => resolve({ r, buf: Buffer.concat(c) })); }).on('error', reject));
  const a = await get('/comfy/api/object_info', { 'Accept-Encoding': 'br, gzip' });
  assert.equal(a.r.headers['content-encoding'], 'br');
  assert.equal(a.r.headers['cache-control'], 'no-cache');
  assert.equal(zlib.brotliDecompressSync(a.buf).toString(), body);
  assert.ok(a.buf.length < body.length / 5);
  const b = await get('/comfy/api/object_info', { 'Accept-Encoding': 'gzip' });
  assert.equal(zlib.gunzipSync(b.buf).toString(), body);
  const c = await get('/comfy/api/object_info', { 'Accept-Encoding': 'gzip', 'If-None-Match': b.r.headers.etag });
  assert.equal(c.r.statusCode, 304);
  const d = await get('/comfy/api/object_info', {});
  assert.equal(d.buf.toString(), body);
  front.close(); up.close();
});

import { startStack } from './helpers.js';
async function cl(base) {
  let cookie = '';
  const go = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), 'user-agent': 'Mozilla/5.0 (Linux; Android 14; SM-X710) Chrome' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get('set-cookie'); if (sc && !cookie) cookie = sc.split(';')[0];
    return r;
  };
  await go('GET', '/api/config');
  return { go };
}
test('kid device: encoded paths, Claude chat, LoRA/train/delete closed; PIN lockout is per device', async () => {
  const st = await startStack({});
  try {
    const parent = await cl(st.base), kid = await cl(st.base);
    await parent.go('POST', '/api/kidsafe/pin', { pin: '2468' });
    await kid.go('POST', '/api/kidsafe/device', { on: true });
    for (const p of ['/comfy/%70rompt', '/comfy/api/%70rompt', '/comfy/%76iew?filename=a.png', '/comfy/%6danager/x', '/comfy//prompt']) {
      assert.equal((await kid.go(p.includes('prompt') ? 'POST' : 'GET', p, p.includes('prompt') ? { prompt: {} } : undefined)).status, 403, p);
    }
    assert.equal((await kid.go('POST', '/api/claude/ask', { text: 'hi' })).status, 403);
    assert.equal((await kid.go('POST', '/api/train/stop', {})).status, 403);
    assert.equal((await kid.go('POST', '/api/loras/delete', { keys: [] })).status, 403);
    assert.equal((await kid.go('POST', '/api/history/delete', { ids: [] })).status, 403);
    // 5 wrong PINs from the kid device do not lock the parent's device
    for (let i = 0; i < 5; i++) await kid.go('POST', '/api/kidsafe/parent', { pin: '0000' });
    assert.equal((await kid.go('POST', '/api/kidsafe/parent', { pin: '2468' })).status, 429);
    assert.equal((await parent.go('POST', '/api/kidsafe/parent', { pin: '2468' })).status, 200);
  } finally { await st.close(); }
});
