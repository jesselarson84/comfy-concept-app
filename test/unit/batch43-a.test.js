// Batch 43, agent A: Kid mode server fixes, batch list, history edits, deletes, websocket first bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createKidSafe, modelTextures, graphFiles, videoFrameCount } from '../../server/kidsafe.js';
import { createScheduler, redactJob } from '../../server/scheduler.js';
import { createComfyProxy } from '../../server/proxy.js';
import { kidEntry, scrubText, deviceTag, stringsOf } from '../../server/index.js';
import { SCREENS } from '../../server/claude.js';
import { startStack, ROOT } from './helpers.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'b43a-'));
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');

/** A .glb with one embedded PNG texture. */
function glb(png = PNG) {
  const pad = (b, c) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, c)]);
  const bin = pad(png, 0);
  const json = pad(Buffer.from(JSON.stringify({ asset: { version: '2.0' }, buffers: [{ byteLength: bin.length }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: png.length }], images: [{ bufferView: 0, mimeType: 'image/png' }] })), 0x20);
  const chunk = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.writeUInt32LE(type, 4); return Buffer.concat([h, data]); };
  const body = Buffer.concat([chunk(0x4e4f534a, json), chunk(0x004e4942, bin)]);
  const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + body.length, 8);
  return Buffer.concat([head, body]);
}

test('nsfw_check.py: long animations are sampled over the whole clip, last frame included', (t) => {
  let out;
  try {
    out = execFileSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), ['-I', '-c', `import sys; sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'server'))}); import nsfw_check as n; print(n.frame_indexes(5)); print(n.frame_indexes(100)); print(n.MAX_FRAMES)`], { encoding: 'utf8' });
  } catch { t.skip('python3 not available'); return; }
  const [short, long, max] = out.trim().split(/\r?\n/);
  assert.equal(short, '[0, 1, 2, 3, 4]');
  const idx = JSON.parse(long);
  assert.equal(idx[0], 0); assert.equal(idx.at(-1), 99, 'the last frame is checked');
  assert.equal(idx.length, Number(max));
});

test('videos: more frames for long videos, spread over all of it', () => {
  assert.equal(videoFrameCount(0), 8);
  assert.equal(videoFrameCount(10), 8);
  assert.equal(videoFrameCount(60), 15);
  assert.equal(videoFrameCount(3600), 24);
  const src = fs.readFileSync(path.join(ROOT, 'server/kidsafe.js'), 'utf8');
  assert.ok(!src.includes('Math.max(0.05, (n / dur))'), 'no 0.05 fps floor (that only looked at the first 160 s)');
});

test('3D: textures inside a .glb / .gltf are found; external files are left to /view', () => {
  const t = modelTextures(glb(), 'a.glb');
  assert.equal(t.length, 1); assert.equal(t[0].ext, '.png'); assert.deepEqual(t[0].data, PNG);
  const gltf = Buffer.from(JSON.stringify({ images: [{ uri: `data:image/png;base64,${PNG.toString('base64')}` }, { uri: 'tex.png' }] }));
  assert.equal(modelTextures(gltf, 'a.gltf').length, 1);
  assert.throws(() => modelTextures(Buffer.from('nope nope nope nope nope'), 'a.glb'));
});

test('graphFiles: every picture / video / 3D a graph loads, with [output] and sub folders', () => {
  const g = { 1: { class_type: 'LoadImage', inputs: { image: 'cam photo 1.jpg' } }, 2: { class_type: 'Load3D', inputs: { model_file: 'concept-app/m_0001.glb [output]' } }, 3: { class_type: 'X', inputs: { text: 'a cat', ckpt: 'm.safetensors', l: ['1', 0] } } };
  assert.deepEqual(graphFiles(g), [{ filename: 'cam photo 1.jpg', subfolder: '', type: 'input' }, { filename: 'm_0001.glb', subfolder: 'concept-app', type: 'output' }]);
});

/** createKidSafe with a fake ComfyUI /view and classifier. */
function kidsafe({ files = {}, score = () => 0.01, threshold, dir = tmp() } = {}) {
  const calls = [];
  const fetchImpl = async (u, init = {}) => {
    const q = new URL(u).searchParams; const f = files[`${q.get('type')}/${q.get('subfolder')}/${q.get('filename')}`];
    if (!f) return new Response('no', { status: 404 });
    return new Response(init.headers?.Range ? f.subarray(0, 1) : f, { status: init.headers?.Range ? 206 : 200, headers: { etag: `"${f.length}"` } });
  };
  const classifier = { scores: async (paths) => { calls.push(paths); return paths.map((p) => score(p)); }, status: () => ({ state: 'ready' }), start: async () => {} };
  const qwen = { moderate: async ({ text }) => ({ ok: !/BAD/.test(text), reason: '' }) };
  const k = createKidSafe({ cfg: {}, dataDir: dir, getComfyUrl: () => 'http://comfy', qwen, classifier, fetchImpl, ...(threshold ? { threshold } : {}) });
  return { k, calls, dir };
}

test('kid: a .glb is checked by its textures; a flagged texture hides it', async () => {
  const a = kidsafe({ files: { 'output//m.glb': glb() }, score: () => 0.9 });
  try { const v = await a.k.scanFile({ filename: 'm.glb', subfolder: '', type: 'output' }); assert.equal(v.ok, false); assert.equal(a.calls[0].length, 1); } finally { a.k.close(); }
  const b = kidsafe({ files: { 'output//m.glb': glb() } });
  try { assert.equal((await b.k.scanFile({ filename: 'm.glb', subfolder: '', type: 'output' })).ok, true); } finally { b.k.close(); }
});

test('kid: a cached verdict is not reused under a lowered threshold', async () => {
  const dir = tmp(); const files = { 'output//p.png': PNG };
  const a = kidsafe({ dir, files, score: () => 0.2 });
  try { assert.equal((await a.k.scanFile({ filename: 'p.png', subfolder: '', type: 'output' })).ok, true); a.k.close(); await new Promise((r) => setTimeout(r, 5200)); } finally { a.k.close(); }
  const b = kidsafe({ dir, files, score: () => 0.2, threshold: 0.1 });
  try { assert.equal((await b.k.scanFile({ filename: 'p.png', subfolder: '', type: 'output' })).ok, false); assert.equal(b.calls.length, 1, 'scanned again'); } finally { b.k.close(); }
});

test('kid: inputs of a kid job pass the picture check; a missing input is fine; text check alone', async () => {
  const a = kidsafe({ files: { 'input//hot.png': PNG, 'output/concept-app/ok.png': PNG }, score: (p) => (/hot|in\.png/.test(p) ? 0.95 : 0.01) });
  try {
    const g = (image) => ({ 1: { class_type: 'LoadImage', inputs: { image } }, 2: { class_type: 'CLIPTextEncode', inputs: { text: 'a cat' } } });
    assert.equal((await a.k.checkGraph(g('hot.png'), 'd')).ok, false);
    assert.equal((await a.k.checkGraph(g('gone.png'), 'd')).ok, true);
    assert.equal((await a.k.checkText('a BAD thing', 'd', 'text')).ok, false);
    assert.equal((await a.k.checkText('a happy dog', 'd', 'text')).ok, true);
    assert.equal(a.k.textHit('nude'), 'nude');
  } finally { a.k.close(); }
});

test('kid: sourceAllowed hides what ComfyUI no longer has; scanPath / scanBuffer fail closed', async () => {
  const a = kidsafe({ score: () => 0.9 });
  const dir = tmp(); const f = path.join(dir, 'x.webp'); fs.writeFileSync(f, PNG);
  try {
    assert.equal((await a.k.viewAllowed(new URLSearchParams({ filename: 'gone.png', subfolder: '', type: 'output' }), 'd')).ok, true);
    assert.equal((await a.k.sourceAllowed(new URLSearchParams({ filename: 'gone.png', subfolder: '', type: 'output' }), 'd')).ok, false);
    assert.equal((await a.k.scanPath(f)).ok, false);
    assert.equal((await a.k.scanPath(path.join(dir, 'none.png'))).ok, false);
    assert.equal((await a.k.scanBuffer(PNG, '.png')).ok, false);
  } finally { a.k.close(); }
  const b = createKidSafe({ cfg: {}, dataDir: tmp(), getComfyUrl: () => 'http://127.0.0.1:9' });
  try { assert.equal((await b.scanBuffer(PNG)).ok, false, 'no classifier = not shown'); } finally { b.close(); }
});

test('kid PIN: a kid request (no cookie, new devices start in Kid mode) cannot change the PIN', () => {
  const k = createKidSafe({ cfg: {}, dataDir: tmp(), getComfyUrl: () => 'http://127.0.0.1:9' });
  try {
    k.setPin({ pin: '1234' }, 'parent-device-0000000');
    assert.throws(() => k.setPin({ pin: '9999', oldPin: '1234' }, 'fresh-id-0000000000', true), /parent/);
  } finally { k.close(); }
});

test('history text: a kid device sees only its own results\' text; device ids never go out', () => {
  const tag = deviceTag('abc'); assert.equal(tag.length, 16); assert.notEqual(tag, deviceTag('abd'));
  const e = { id: 'h_1', prompt: 'p', negative: 'n', tags: { mood: ['x'], caption: 'c' }, images: [{ filename: 'a.png' }], device: deviceTag('other'), filed: { x: 1 }, parent: { historyId: 'h_0', image: {}, prompt: 'q' }, claudeGraph: { graph: {} } };
  const o = kidEntry(e, tag);
  assert.equal(o.prompt, ''); assert.equal(o.negative, undefined); assert.deepEqual(o.tags, {}); assert.equal(o.device, undefined); assert.equal(o.filed, undefined); assert.equal(o.claudeGraph, undefined);
  assert.deepEqual(o.parent, { historyId: 'h_0', image: {} }); assert.equal(o.other, true);
  const mine = kidEntry({ ...e, device: tag }, tag);
  assert.equal(mine.prompt, 'p'); assert.equal(mine.device, undefined);
  assert.equal(kidEntry({ ...e, device: undefined }, tag).prompt, '', 'no device = not the kid\'s');
});

test('scrubText: listed words hidden in any answer to a kid device; name lists drop them', () => {
  const hit = (t) => (/nude/i.test(t) ? 'nude' : null);
  assert.deepEqual(scrubText({ a: 'Nude edit', b: ['ok.safetensors', 'nude.safetensors'], c: [{ name: 'x' }], n: 5 }, hit), { a: 'Hidden by Kid mode', b: ['ok.safetensors'], c: [{ name: 'x' }], n: 5 });
  assert.deepEqual(scrubText({ workflow: { 1: { inputs: { text: 'nude, lowres' } } }, label: 'nude' }, hit), { workflow: { 1: { inputs: { text: 'nude, lowres' } } }, label: 'Hidden by Kid mode' }, 'graphs kept as they are');
  assert.deepEqual(stringsOf({ prompt: 'a', list: ['b', { c: 'd' }], n: 1 }), ['a', 'b', 'd']);
});

test('Claude knows the LoRA builder screen', () => { assert.ok(SCREENS.includes('lora-build')); });

test('batch: other devices\' jobs lose prompt and label on a kid device; removed / stopped jobs never launch; seeds only into numbers', async () => {
  const dir = tmp(); let release; const posted = [];
  const fetchImpl = async (u, init = {}) => {
    const p = new URL(u).pathname.replace(/^\/api(?=\/)/, '');
    if (p === '/queue') return Response.json({ queue_running: [], queue_pending: [] });
    if (p === '/prompt') { posted.push(JSON.parse(init.body).prompt); return Response.json({ prompt_id: 'p' + posted.length }); }
    return Response.json({});
  };
  const history = { add: async () => ({ id: 'h' }), update: async () => {} };
  const s = createScheduler({ dataDir: dir, history, getComfyUrl: () => 'http://c', fetchImpl, beforeQueue: () => new Promise((r) => { release = r; }) });
  const graph = { 1: { class_type: 'KSampler', inputs: { seed: 5 } }, 2: { class_type: 'CLIPTextEncode', inputs: { text: 'neg, nsfw' } } };
  s.add([{ graph, meta: { prompt: 'secret cat', workflow: 'ai:x' }, label: 'secret', device: 'tagA', seeds: [{ node: '1', input: 'seed' }, { node: '2', input: 'text' }], randomSeed: true }]);
  s.add([{ graph, meta: { prompt: 'mine' }, label: 'mine', device: 'tagB' }]);
  const kv = s.kidView('tagB');
  assert.equal(kv.jobs[0].meta.prompt, undefined); assert.equal(kv.jobs[0].label, 'Another device\u2019s job'); assert.equal(kv.jobs[0].meta.workflow, 'ai:x');
  assert.equal(kv.jobs[1].meta.prompt, 'mine');
  assert.equal(s.view().jobs[0].device, undefined, 'device tags stay on the PC');
  assert.equal(redactJob({ id: 'x', label: 'l', meta: { prompt: 'p', negative: 'n' } }).meta.negative, undefined);
  // removed while the memory step ran: not launched
  s.start(null);
  const t1 = s.tick(); await new Promise((r) => setTimeout(r, 20));
  s.remove(s.view().jobs[0].id); release();
  await t1;
  assert.equal(posted.length, 0, 'the removed job was not sent to ComfyUI');
  // the next one runs; its seed only lands in the number input
  const t2 = s.tick(); await new Promise((r) => setTimeout(r, 20)); release(); await t2;
  assert.equal(posted.length, 1);
  s.stopTimer();
  // stopped while waiting: not launched
  const dir2 = tmp(); posted.length = 0;
  const s2 = createScheduler({ dataDir: dir2, history, getComfyUrl: () => 'http://c', fetchImpl, beforeQueue: () => new Promise((r) => { release = r; }) });
  s2.add([{ graph, meta: {}, seeds: [{ node: '1', input: 'seed' }, { node: '2', input: 'text' }], randomSeed: true }]);
  s2.start(null);
  const t3 = s2.tick(); await new Promise((r) => setTimeout(r, 20)); s2.stop(); release(); await t3;
  assert.equal(posted.length, 0);
  s2.start(null);
  const t4 = s2.tick(); await new Promise((r) => setTimeout(r, 20)); release(); await t4;
  assert.equal(posted.length, 1);
  assert.equal(typeof posted[0]['1'].inputs.seed, 'number'); assert.equal(posted[0]['2'].inputs.text, 'neg, nsfw', 'a text target is never overwritten');
});

test('websocket: ComfyUI\'s first bytes (sent with its 101) go through the kid filter too', async () => {
  const frame = (op, s) => { const p = Buffer.from(s); return Buffer.concat([Buffer.from([0x80 | op, p.length]), p]); };
  const text = frame(1, '{"type":"status"}');
  const up = net.createServer((c) => { c.once('data', () => c.write(Buffer.concat([Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'), frame(2, 'PICTURE'), text]))); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const proxy = createComfyProxy(() => `http://127.0.0.1:${up.address().port}`, '/comfy');
  const front = http.createServer();
  front.on('upgrade', (req, socket, head) => proxy.upgrade(req, socket, head, { dropBinary: true }));
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  try {
    const got = await new Promise((resolve, reject) => {
      const c = net.connect(front.address().port, '127.0.0.1', () => c.write('GET /comfy/ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'));
      let buf = Buffer.alloc(0);
      c.on('data', (d) => { buf = Buffer.concat([buf, d]); if (buf.includes(text)) { c.destroy(); resolve(buf); } });
      c.on('error', reject); setTimeout(() => { c.destroy(); resolve(buf); }, 1500);
    });
    const body = got.subarray(got.indexOf('\r\n\r\n') + 4);
    assert.deepEqual(body, text, 'only the text frame reaches a kid device');
  } finally { front.close(); up.close(); }
});

async function client(base) {
  let cookie = '';
  const go = async (method, p, body, headers = {}) => {
    const r = await fetch(base + p, { method, headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get('set-cookie'); if (sc && !cookie) cookie = sc.split(';')[0];
    return r;
  };
  await go('GET', '/api/config');
  return { go };
}

test('stack: kid device sees other devices\' results without text; ComfyUI routes allowlisted and filtered; desktop files locked', async () => {
  const st = await startStack({});
  try {
    const parent = await client(st.base), kid = await client(st.base);
    await parent.go('POST', '/api/kidsafe/pin', { pin: '2468' });
    await parent.go('POST', '/api/history', { prompt: 'parent secret', workflow: 'w', images: [{ filename: 'a.png', subfolder: 'concept-app', type: 'output' }] });
    assert.equal((await kid.go('POST', '/api/kidsafe/device', { on: true })).status, 200);
    const mine = await (await kid.go('POST', '/api/history', { prompt: 'my cat', workflow: 'w', images: [] })).json();
    assert.equal(mine.device, undefined);
    const list = (await (await kid.go('GET', '/api/history')).json()).sessions.flatMap((s) => s.entries);
    assert.equal(list.find((e) => e.id === mine.id).prompt, 'my cat');
    const other = list.find((e) => e.id !== mine.id);
    assert.equal(other.prompt, ''); assert.equal(other.device, undefined);
    const plist = (await (await parent.go('GET', '/api/history')).json()).sessions.flatMap((s) => s.entries);
    assert.ok(plist.some((e) => e.prompt === 'parent secret')); assert.ok(plist.every((e) => e.device === undefined));
    // ComfyUI: a parent's job is not in the kid's history / queue view; unknown routes closed
    st.mock.history.pX = { outputs: {}, status: { completed: true }, prompt: [0, 'pX', { 1: { inputs: { text: 'parent prompt' } } }] };
    assert.deepEqual(await (await kid.go('GET', '/comfy/history')).json(), {});
    assert.deepEqual(await (await kid.go('GET', '/comfy/history/pX')).json(), {});
    assert.ok('pX' in (await (await parent.go('GET', '/comfy/history')).json()));
    assert.equal((await kid.go('GET', '/comfy/api/userdata?dir=workflows')).status, 403);
    assert.equal((await kid.go('GET', '/comfy/api/experiment/models/preview/loras/0/x.safetensors')).status, 403);
    assert.equal((await kid.go('GET', '/api/userdata', undefined, { Referer: `${st.base}/comfy/` })).status, 404, 'no ComfyUI /api route through a faked Referer');
    assert.equal((await kid.go('GET', '/comfy/queue')).status, 200);
    // a text result with a listed word is hidden from the kid device, a plain one is shown
    st.mock.files.set('output/concept-app/t.txt', Buffer.from('a nude story')); st.mock.files.set('output/concept-app/u.txt', Buffer.from('a cat story'));
    assert.equal(await (await kid.go('GET', '/comfy/view?filename=t.txt&subfolder=concept-app&type=output')).text(), 'Hidden by Kid mode');
    assert.equal(await (await kid.go('GET', '/comfy/view?filename=u.txt&subfolder=concept-app&type=output')).text(), 'a cat story');
    // a desktop entry's files cannot be rewritten by a client
    const d = await st.app.history.addExternal({ prompt: 'desk', images: [{ filename: 'd.png', subfolder: '', type: 'output' }], origin: 'desktop' });
    assert.equal((await parent.go('PATCH', `/api/history/${d.id}`, { files: [{ filename: 'important.txt', subfolder: '..' }] })).status, 403);
    assert.equal((await parent.go('PATCH', `/api/history/${d.id}`, { favorite: true })).status, 200);
  } finally { await st.close(); }
});

test('stack: cookieless request with "new devices start in Kid mode" is checked on the batch and Claude routes', async () => {
  const st = await startStack({});
  try {
    const parent = await client(st.base);
    await parent.go('POST', '/api/kidsafe/pin', { pin: '2468' });
    await parent.go('POST', '/api/kidsafe/parent', { pin: '2468', newDevicesKid: true });
    const bare = (method, p, body) => fetch(st.base + p, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const g = { 1: { class_type: 'CLIPTextEncode', inputs: { text: 'a nude person' } }, 2: { class_type: 'SaveImage', inputs: {} } };
    assert.equal((await bare('POST', '/api/schedule/jobs', { jobs: [{ graph: g, meta: {} }] })).status, 403);
    assert.equal((await bare('POST', '/api/claude', { enabled: true })).status, 403);
    assert.equal((await bare('POST', '/api/kidsafe/pin', { pin: '1111', oldPin: '2468' })).status, 403);
  } finally { await st.close(); }
});

test('stack: deleting an older result whose file name ComfyUI reused keeps the newer result\'s file', async () => {
  const out = tmp();
  const st = await startStack({ outputDir: out });
  try {
    const c = await client(st.base);
    fs.mkdirSync(path.join(out, 'concept-app'), { recursive: true });
    const f = path.join(out, 'concept-app', 'img_00001_.png'); fs.writeFileSync(f, PNG);
    const img = [{ filename: 'img_00001_.png', subfolder: 'concept-app', type: 'output' }];
    const old = await (await c.go('POST', '/api/history', { prompt: 'old', images: img, createdAt: Date.now() - 3600e3 })).json();
    await c.go('POST', '/api/history', { prompt: 'new', images: img });
    const r = await (await c.go('POST', '/api/history/delete', { ids: [old.id] })).json();
    assert.deepEqual(r.deleted, [old.id]);
    assert.ok(fs.existsSync(f), 'the newer result keeps its file');
  } finally { await st.close(); }
});

test('stack: project folder delete ignores capitals; the dry answer counts edits', async () => {
  const st = await startStack({ projects: true });
  try {
    const c = await client(st.base);
    const pj = await (await c.go('POST', '/api/projects/new', { name: 'Zoo', parent: '' })).json();
    for (const folder of ['Cats', 'cats', 'cats/kittens', 'Dogs']) await c.go('POST', '/api/history', { prompt: 'x', project: pj.id, folder, images: [{ filename: `${folder.replace('/', '-')}.png`, subfolder: 'concept-app', type: 'output' }] });
    const dry = await (await c.go('POST', '/api/projects/delete', { project: pj.id, folder: 'cats', dry: true })).json();
    assert.equal(dry.entries, 3);
    const edits = path.join(st.projectsDir, 'Zoo', '__comfy outputs', 'Edits');
    fs.mkdirSync(edits, { recursive: true }); fs.writeFileSync(path.join(edits, 'e_0123456789ab.edit.json'), JSON.stringify({ id: 'e_0123456789ab', name: 'x' }));
    const dp = await (await c.go('POST', '/api/projects/delete', { project: pj.id, dry: true })).json();
    assert.equal(typeof dp.edits, 'number');
  } finally { await st.close(); }
});

test('wiring: Drive-only results are closed to kids where the copy is served; filer drops a copy whose entry went; Qwen and LoRA checks', () => {
  const idx = fs.readFileSync(path.join(ROOT, 'server/index.js'), 'utf8');
  assert.match(idx, /kidsafe\.sourceAllowed\(url\.searchParams/);
  assert.match(idx, /viewOk: async \(img\) => \(await kidsafe\.sourceAllowed/);
  assert.match(idx, /req\.kid && \(p === '\/api\/train' \|\| p === '\/api\/train\/jobs'\)/);
  assert.match(idx, /req\.kid && !\(await kidsafe\.scanPath\(f\)\)\.ok/);
  assert.match(idx, /Kid mode hides that picture/);
  assert.ok(!/Connection: 'close'/.test(idx), 'a 413 keeps the connection');
  assert.match(fs.readFileSync(path.join(ROOT, 'server/editor/routes.js'), 'utf8'), /kidsafe\.sourceAllowed\(q, req\.deviceId\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'server/filer.js'), 'utf8'), /if \(!now \|\| !outputsOf\(now\)\.some/);
  assert.ok(!/req\.destroy\(\)/.test(fs.readFileSync(path.join(ROOT, 'server/lora-library.js'), 'utf8')));
});

test('batch 43: Save to Drive and the video player honour Kid mode', () => {
  const idx = fs.readFileSync(path.join(ROOT, 'server/index.js'), 'utf8');
  const drive = idx.slice(idx.indexOf("p === '/api/drive/save'"));
  assert.match(drive.slice(0, 900), /req\.kid[\s\S]*kidsafe\.sourceAllowed\(q, req\.deviceId\)[\s\S]*403/);
  const main = fs.readFileSync(path.join(ROOT, 'app/js/main.js'), 'utf8');
  const save = main.slice(main.indexOf('async function saveToDrive('));
  assert.ok(save.indexOf('api.kidHides') > 0 && save.indexOf('api.kidHides') < save.indexOf('driveSheet.choose'), 'checked before the Save sheet opens');
  assert.match(fs.readFileSync(path.join(ROOT, 'app/js/ui/video-player.js'), 'utf8'), /X-Kid-Mode[\s\S]{0,80}Hidden by Kid mode/);
});
