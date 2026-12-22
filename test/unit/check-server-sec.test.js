// Security and Kid mode checks (server/index.js, kidsafe.js, covers.js, lora-builds.js, trainer.js, proxy.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { startStack, pngBytes } from './helpers.js';
import { createKidSafe, wordHit, compileWords } from '../../server/kidsafe.js';
import { createCovers } from '../../server/covers.js';
import { createComfyProxy } from '../../server/proxy.js';
import { hostAllowed, attachmentNamed, scrubObjectInfo } from '../../server/index.js';

const PIN = '2468';
const DAY = 864e5;
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await f()) return true; return false; };
const okClassifier = { start: async () => {}, status: () => ({ state: 'ready', error: '' }), scores: async (paths) => paths.map(() => 0.02) };
const okQwen = { moderate: async () => ({ ok: true, category: '', reason: '' }) };

function client(base) {
  let cookie = '';
  const go = async (method, p, body, headers = {}) => {
    const r = await fetch(base + p, { method, redirect: 'manual', headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), 'user-agent': 'Mozilla/5.0 (Linux; Android 14; SM-X710) Chrome', ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const sc = r.headers.get('set-cookie'); if (sc && !cookie) cookie = sc.split(';')[0];
    return r;
  };
  const j = async (...a) => { const r = await go(...a); return { status: r.status, body: await r.json().catch(() => null) }; };
  return { go, j };
}
/** A stack with one ordinary device and one kid device. */
async function kidStack(opts = {}) {
  const st = await startStack({ ...opts, appOptions: { classifier: okClassifier, kidsafeOptions: { qwen: okQwen, pollMs: 40 }, ...(opts.appOptions || {}) } });
  const adult = client(st.base), kid = client(st.base);
  await adult.go('GET', '/api/config'); await kid.go('GET', '/api/config');
  await adult.j('POST', '/api/kidsafe/pin', { pin: PIN });
  assert.equal((await kid.j('POST', '/api/kidsafe/device', { on: true })).status, 200);
  return { ...st, st, adult, kid };
}
const graph = (text) => ({
  1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sd15.safetensors' } },
  2: { class_type: 'CLIPTextEncode', inputs: { text, clip: ['1', 1] } },
  3: { class_type: 'CLIPTextEncode', inputs: { text: 'blurry', clip: ['1', 1] } },
  4: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
  5: { class_type: 'KSampler', inputs: { seed: 1, steps: 4, cfg: 7, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0] } },
  6: { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
  7: { class_type: 'SaveImage', inputs: { filename_prefix: 'concept-app/x', images: ['6', 0] } },
});
/** One raw request, exactly these bytes. -> the answer's text */
const raw = (port, text) => new Promise((resolve, reject) => {
  const s = net.connect(port, '127.0.0.1', () => s.write(text)); let out = '';
  s.setTimeout(3000, () => { s.destroy(); resolve(out); });
  s.on('data', (d) => { out += d; if (/^HTTP\/1.1 101/.test(out)) s.destroy(); else if (out.includes('\r\n\r\n')) s.end(); }); s.on('close', () => resolve(out)); s.on('error', reject);
});

test('a replaced audio cover is checked again on a kid device', async () => {
  const dataDir = tmp('sec-cov-'), out = tmp('sec-out-');
  fs.writeFileSync(path.join(out, 'song.mp3'), 'x');
  fs.writeFileSync(path.join(out, 'a.png'), 'fine'); fs.writeFileSync(path.join(out, 'b.png'), 'flagged!');
  const ks = createKidSafe({ cfg: {}, dataDir: tmp('sec-ks-'), getComfyUrl: () => 'http://127.0.0.1:9', qwen: okQwen, classifier: { start: async () => {}, scores: async (ps) => ps.map((p) => (/flagged/.test(fs.readFileSync(p, 'utf8')) ? 0.97 : 0.02)) } });
  // "ffmpeg": copies its picture input (the last -i) to the output
  const run = async (_c, args) => { fs.copyFileSync(args[args.lastIndexOf('-i') + 1], args.at(-1)); return ''; };
  const covers = createCovers({ dataDir, outputDirOf: async () => out, history: { data: { entries: [] } }, kid: ks, run, enabled: false });
  const ref = { filename: 'song.mp3', subfolder: '' };
  const see = async (kidDevice) => { let hidden = false, body = null; await covers.serve({ method: 'GET' }, { writeHead() {}, end(b) { body = b; } }, ref, { size: 'lg', kidDevice, hidden: () => { hidden = true; } }); return hidden ? 'hidden' : String(body); };
  await covers.use(ref, { filename: 'a.png' });
  assert.equal(await see(true), 'fine');
  assert.ok(await covers.tagged(ref, { kidDevice: true }));
  await covers.use(ref, { filename: 'b.png' }); // the audio file itself is not touched
  assert.equal(await see(true), 'hidden');
  assert.equal(await covers.tagged(ref, { kidDevice: true }), null);
  assert.equal(await see(false), 'flagged!');
  ks.close(); covers.close();
});

test("a kid device opens only its own jobs' workflows and prompts, and cannot claim another one's", async () => {
  const { st, adult, kid, mockBase } = await kidStack({ stepMs: 150 });
  try {
    const a = (await adult.j('POST', '/comfy/prompt', { prompt: graph('the adult prompt'), client_id: 'a' })).body.prompt_id;
    assert.ok(await until(async () => (await adult.j('GET', '/api/pc/now')).body.running?.promptId === a));
    assert.match((await adult.j('GET', '/api/pc/now')).body.running.prompt, /adult prompt/);
    const now = (await kid.j('GET', '/api/pc/now')).body.running;
    assert.equal(now.promptId, a); assert.equal(now.prompt, '');
    assert.equal((await adult.j('GET', `/api/pc/job/${a}`)).status, 200);
    assert.equal((await kid.j('GET', `/api/pc/job/${a}`)).status, 404);
    // its own, with a prompt_id it chose itself (another device's): ComfyUI never gets that id
    const k = (await kid.j('POST', '/comfy/prompt', { prompt: graph('a kid prompt'), client_id: 'k', prompt_id: a })).body.prompt_id;
    assert.notEqual(k, a);
    assert.match((await kid.j('GET', `/api/pc/job/${k}`)).body.meta.prompt, /kid prompt/);
    assert.ok(await until(async () => (await (await fetch(`${mockBase}/history/${k}`)).json())[k]));
    // History: a claim on the other device's job is dropped, its own is kept
    const claim = await kid.j('POST', '/api/history', { promptId: a, prompt: 'mine?', workflow: 'x' });
    assert.equal(claim.status, 201); assert.equal(claim.body.promptId ?? null, null);
    assert.deepEqual((await kid.j('GET', `/comfy/history/${a}`)).body, {});
    assert.equal((await kid.j('POST', '/api/history', { promptId: k, prompt: 'a kid prompt', workflow: 'x' })).body.promptId, k);
    assert.ok((await kid.j('GET', `/comfy/history/${k}`)).body[k]);
    assert.equal((await adult.j('POST', '/api/history', { promptId: a, prompt: 'p', workflow: 'x' })).body.promptId, a);
  } finally { await st.close(); }
});

test('the prompt_id a kid device sends is not forwarded', async () => {
  const sent = [];
  const fetchImpl = async (u, o) => { if (o?.method === 'POST' && String(u).endsWith('/prompt')) sent.push(JSON.parse(o.body)); return fetch(u, o); };
  const { st, kid } = await kidStack({ appOptions: { fetchImpl } });
  try {
    assert.equal((await kid.j('POST', '/comfy/prompt', { prompt: graph('a dog'), prompt_id: 'abc', client_id: 'k' })).status, 200);
    assert.equal(sent.length, 1); assert.equal('prompt_id' in sent[0], false); assert.equal(sent[0].client_id, 'k');
  } finally { await st.close(); }
});

test('LoRA builds: a kid device sees the texts of its own only and cannot wipe the others', async () => {
  const { st, adult, kid } = await kidStack();
  try {
    const project = { type: 'character', name: 'Robo', look: 'a rusty robot', keepNote: 'the yellow eye', vars: [{ id: 'v1', cat: 'poses', label: 'Waving hello', prompt: 'the robot waves', status: 'done' }] };
    const made = (await adult.j('POST', '/api/lora-builds', { project })).body;
    assert.equal('device' in made, false);
    const url = `/api/lora-builds/${made.id}`;
    const seen = (await kid.j('GET', url)).body;
    assert.equal(seen.name, 'Robo'); assert.equal(seen.other, true); assert.equal('device' in seen, false);
    assert.deepEqual([seen.look, seen.keepNote, seen.vars[0].prompt, seen.vars[0].label], ['', '', '', '']);
    // the kid saves it back, with a pick and a picture of its own
    seen.vars[0].pick = 'keep'; seen.vars.push({ id: 'v2', cat: 'light', label: 'Night', prompt: 'at night' });
    const back = await kid.j('PUT', url, { project: { ...seen, device: 'x' } });
    assert.equal(back.status, 200); assert.equal(back.body.look, '');
    const real = (await adult.j('GET', url)).body;
    assert.deepEqual([real.look, real.keepNote, real.vars[0].prompt, real.vars[0].label, real.vars[0].pick, real.vars[1].prompt], ['a rusty robot', 'the yellow eye', 'the robot waves', 'Waving hello', 'keep', 'at night']);
    assert.equal((await kid.j('GET', url)).body.other, true, 'saving it does not make it the kid\'s');
    assert.equal((await kid.j('PUT', url, { project: 'x' })).status, 400);
    // the kid's own build keeps everything
    const own = (await kid.j('POST', '/api/lora-builds', { project })).body;
    assert.equal(own.look, 'a rusty robot');
    own.look = 'a blue robot'; own.vars[0].prompt = 'it sits';
    await kid.j('PUT', `/api/lora-builds/${own.id}`, { project: own });
    const o2 = (await kid.j('GET', `/api/lora-builds/${own.id}`)).body;
    assert.deepEqual([o2.look, o2.vars[0].prompt, o2.other], ['a blue robot', 'it sits', undefined]);
    // a name with a listed word shows as a placeholder there; saving that does not rename the build
    real.name = 'nude study'; await adult.j('PUT', url, { project: real });
    const hid = (await kid.j('GET', url)).body; assert.equal(hid.name, 'Hidden by Kid mode');
    await kid.j('PUT', url, { project: hid });
    assert.equal((await adult.j('GET', url)).body.name, 'nude study');
  } finally { await st.close(); }
});

test('LoRA builds from before the device was kept: the one whose pictures the kid made is still its own', async () => {
  const { st, dataDir, kid } = await kidStack();
  try {
    const e = (await kid.j('POST', '/api/history', { prompt: 'x', workflow: 'x' })).body;
    const old = (historyId) => ({ name: 'Old', type: 'character', kind: 'character', step: 'pictures', starts: [], look: 'old look', keepNote: '', counts: {}, vars: [{ id: 'v1', prompt: 'p', label: 'l', status: 'waiting', historyId }], createdAt: 1, updatedAt: 1 });
    fs.mkdirSync(path.join(dataDir, 'lora-builds'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'lora-builds', 'lbkids1.json'), JSON.stringify({ id: 'lbkids1', ...old(e.id) }));
    fs.writeFileSync(path.join(dataDir, 'lora-builds', 'lbother.json'), JSON.stringify({ id: 'lbother', ...old(null) }));
    const mine = (await kid.j('GET', '/api/lora-builds/lbkids1')).body;
    assert.deepEqual([mine.look, mine.vars[0].prompt, mine.other], ['old look', 'p', undefined]);
    assert.equal((await kid.j('GET', '/api/lora-builds/lbother')).body.look, '');
    await kid.j('PUT', '/api/lora-builds/lbkids1', { project: { ...mine, vars: [] } });
    assert.equal((await kid.j('GET', '/api/lora-builds/lbkids1')).body.look, 'old look', 'kept as its own from then on');
  } finally { await st.close(); }
});

test('training queue and LoRA Library: preview prompts of other devices are blank on a kid device', async () => {
  const root = tmp('sec-train-');
  for (const d of ['input', 'output', 'models', 'aitk/venv/bin', 'aitk/venv/Scripts']) fs.mkdirSync(path.join(root, d), { recursive: true });
  for (const f of ['venv/bin/python', 'venv/Scripts/python.exe', 'run.py']) fs.writeFileSync(path.join(root, 'aitk', f), '');
  const fetchImpl = async (u, o) => (String(u).endsWith('/models/loras') ? Response.json(['concept/zimage/grownup.safetensors', 'concept/zimage/kiddo.safetensors']) : fetch(u, o));
  const { st, adult, kid } = await kidStack({ appOptions: { fetchImpl } });
  Object.assign(st.app.cfg, { aiToolkitDir: path.join(root, 'aitk'), comfyInputDir: path.join(root, 'input'), comfyOutputDir: path.join(root, 'output'), comfyModelsDir: path.join(root, 'models') });
  try {
    const add = (c, slug) => { fs.mkdirSync(path.join(root, 'input/concept-train', slug), { recursive: true }); return c.j('POST', '/api/train/jobs', { family: 'zimage', slug, folder: `concept-train/${slug}`, name: slug, kind: 'character', trigger: slug, steps: 100, samplePrompts: [`${slug} on a hill`] }); };
    assert.equal((await add(adult, 'grownup')).status, 201);
    const k = await add(kid, 'kiddo'); assert.equal(k.status, 201); assert.deepEqual(k.body.samplePrompts, ['kiddo on a hill']); assert.equal('device' in k.body, false);
    const q = async (c) => Object.fromEntries((await c.j('GET', '/api/train/queue')).body.jobs.map((x) => [x.slug, x.samplePrompts]));
    assert.deepEqual(await q(kid), { grownup: [], kiddo: ['kiddo on a hill'] });
    assert.deepEqual(await q(adult), { grownup: ['grownup on a hill'], kiddo: ['kiddo on a hill'] });
    const ids = (await kid.j('GET', '/api/train/queue')).body.jobs.map((x) => x.id);
    assert.deepEqual((await kid.j('POST', '/api/train/order', { ids })).body.jobs[0].samplePrompts, []);
    // the Library: the records behind the LoRAs ComfyUI lists
    const lib = async (c) => { const l = (await c.j('GET', '/api/loras')).body.loras; assert.equal(l.some((e) => e.meta && 'device' in e.meta), false); return Object.fromEntries(l.map((e) => [e.slug, e.meta.samplePrompts])); };
    assert.deepEqual(await lib(adult), { grownup: ['grownup on a hill'], kiddo: ['kiddo on a hill'] });
    assert.deepEqual(await lib(kid), { grownup: [], kiddo: ['kiddo on a hill'] });
  } finally { await st.close(); }
});

test('only the app\'s own addresses are answered (DNS rebinding)', async () => {
  const ok = (host, allowed) => hostAllowed({ headers: { host } }, allowed);
  for (const h of ['localhost:3100', '127.0.0.1:3100', '[::1]:3100', 'my-pc', 'MY-PC:3100', 'pc.example-tailnet.ts.net', 'PC.Example-Tailnet.TS.NET:443', 'pc.example-tailnet.ts.net.', '100.101.102.103:3100', '192.168.1.20:3100', '10.0.0.5', '[fd7a:115c:a1e0::1]', 'pc.local', 'pc.home.arpa', '', undefined]) assert.equal(ok(h), true, String(h));
  for (const h of ['evil.example:3100', 'evil.example', 'ts.net.evil.example', 'evilts.net', '127.0.0.1.evil.example', 'localhost.evil.example', 'a b']) assert.equal(ok(h), false, h);
  assert.equal(ok('comfy.example.com:8443', ['Comfy.Example.com']), true);
  assert.equal(ok('x.comfy.example.com', ['comfy.example.com']), false);
  const st = await startStack();
  try {
    const http1 = (line, host, extra = '') => raw(st.port, `${line} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n${extra}\r\n`);
    const ws = 'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n';
    assert.match(await http1('GET /api/history', 'evil.example:3100'), /^HTTP\/1.1 403/);
    assert.match(await http1('GET /', 'evil.example:3100'), /^HTTP\/1.1 403/);
    assert.match(await http1('POST /api/folders', 'evil.example:3100', 'Origin: http://evil.example:3100\r\nContent-Length: 0\r\n'), /^HTTP\/1.1 403/);
    assert.match(await http1('GET /api/history', 'pc.example-tailnet.ts.net'), /^HTTP\/1.1 200/);
    const up = (host) => raw(st.port, `GET /comfy/ws?clientId=x HTTP/1.1\r\nHost: ${host}\r\nOrigin: https://${host}\r\n${ws}\r\n`);
    assert.match(await up('evil.example:3100'), /^HTTP\/1.1 403/);
    assert.match(await up('pc.example-tailnet.ts.net'), /^HTTP\/1.1 101/);
    st.app.cfg.allowedHosts = ['evil.example'];
    assert.match(await http1('GET /api/history', 'evil.example:3100'), /^HTTP\/1.1 200/);
  } finally { await st.close(); }
});

test('the word list is read once for thousands of texts, and a changed list still counts', async () => {
  const dir = tmp('sec-words-'), file = path.join(dir, 'kid-safe-words.txt');
  fs.writeFileSync(file, 'wombat\n');
  const ks = createKidSafe({ cfg: {}, dataDir: dir, getComfyUrl: () => 'http://127.0.0.1:9', qwen: okQwen, classifier: okClassifier });
  const real = fs.readFileSync; let reads = 0;
  fs.readFileSync = (f, ...a) => { if (String(f) === file) reads++; return real(f, ...a); };
  try { for (let i = 0; i < 5000; i++) assert.equal(ks.textHit(`a shiny wombat ${i}`), 'wombat'); } finally { fs.readFileSync = real; }
  assert.ok(reads <= 1, `${reads} reads`);
  assert.equal(ks.textHit('a naked mole'), null);
  fs.writeFileSync(file, 'naked\nplatypus\n'); // edited by hand
  assert.ok(await until(() => ks.textHit('a naked mole') === 'naked', 3000));
  assert.equal(ks.textHit('a wombat'), null);
  ks.setPin({ pin: PIN }, 'd'); ks.parent(PIN, { words: ['koala'] }, 'd');
  assert.equal(ks.textHit('a koala'), 'koala', 'saved in the app: at once');
  ks.parent(PIN, { words: [] }, 'd'); assert.equal(ks.textHit('a naked mole'), null);
  ks.parent(PIN, { resetWords: true }, 'd'); assert.equal(ks.textHit('a naked mole'), 'naked');
  assert.equal(wordHit('a shiny wombat', compileWords(['wombat'])), 'wombat');
  ks.close();
});

test('a song with a non-Latin name downloads with its cover', async () => {
  for (const name of ['песня.mp3', 'it’s (1) "ok" 🎵.mp3', 'plain.mp3', 'bad\ud800.mp3']) {
    const h = attachmentNamed(name);
    http.validateHeaderValue('Content-Disposition', h);
    assert.match(h, /^attachment; filename="[\x20-\x7e]*"; filename\*=UTF-8''[\w%.!~-]+$/);
    assert.equal(decodeURIComponent(h.split("UTF-8''")[1]), name.toWellFormed());
  }
  const f = path.join(tmp('sec-tag-'), 't.mp3'); fs.writeFileSync(f, 'audio');
  const st = await startStack({ appOptions: { covers: { tagged: async () => ({ path: f, name: 'песня.mp3' }), kick() {}, close() {}, find: async () => null, serve: async () => false } } });
  try {
    for (const method of ['GET', 'HEAD']) {
      const r = await fetch(`${st.base}/api/cover/audio?filename=${encodeURIComponent('песня.mp3')}`, { method });
      assert.equal(r.status, 200); if (method === 'GET') assert.equal(await r.text(), 'audio');
    }
  } finally { await st.close(); }
});

test('kid jobs waiting for the picture check survive a restart of the server', async () => {
  const dir = tmp('sec-jobs-'), out = tmp('sec-jout-'); fs.writeFileSync(path.join(out, 'k.png'), 'x');
  let done = false; const deleted = [];
  const fetchImpl = async (u) => (String(u).includes('/history/') ? Response.json(done ? { p1: { status: { completed: true }, outputs: { 7: { images: [{ filename: 'k.png', subfolder: '', type: 'output' }] } } } } : {}) : new Response(pngBytes(), { headers: { etag: '"1"' } }));
  const make = (o = {}) => createKidSafe({ cfg: {}, dataDir: dir, getComfyUrl: () => 'http://comfy', qwen: okQwen, classifier: { start: async () => {}, scores: async (p) => p.map(() => 0.97) }, fetchImpl, outputDirOf: async () => out, deleteFile: async (f) => { deleted.push(f.filename); return { ok: true }; }, pollMs: 20, ...o });
  const a = make(); a.device('kid-device', 'Android'); a.track('p1', 'kid-device', 'a prompt'); a.close();
  const later = make({ now: () => Date.now() + 7 * 3600e3 }); assert.equal(later.holds('p1'), false, 'past the 6 hours'); assert.equal(later.ownerOf('p1'), 'kid-device'); later.close();
  const b = make();
  assert.equal(b.holds('p1'), true); assert.equal(b.ownerOf('p1'), 'kid-device'); assert.equal(b.ownerOf('p2'), null);
  done = true;
  assert.ok(await until(() => !b.holds('p1')));
  assert.deepEqual(deleted, ['k.png']); assert.equal(b.readLog(5)[0].prompt, 'a prompt'); b.close();
  const c = make(); assert.equal(c.holds('p1'), false, 'done stays done'); c.close();
  fs.writeFileSync(path.join(dir, 'kid-safe-jobs.json'), '{"jobs":{"x":null},"owners":7}'); make().close(); // a damaged file is no crash
});

test("ComfyUI's node list hides flagged file names from a kid device, and nothing else", async () => {
  const hit = (t) => /nude/.test(t);
  const info = {
    LoraLoader: { display_name: 'nude stays (not a choice)', input: { required: { lora_name: [['a.safetensors', 'nude_b.safetensors'], { tooltip: 'nude?' }], strength: ['FLOAT', { default: 1 }] }, optional: { x: [['only', 'nude']] } }, input_order: { required: ['lora_name'] }, output: ['MODEL', ['a', 'nude']] },
    New: { input: { required: { m: ['COMBO', { options: ['a', 'nude.pt', 3], default: 'nude.pt' }], d: ['COMFY_DYNAMICCOMBO_V3', { options: [{ key: 'k', inputs: { required: { f: [['nude', 'z']] } } }] }] } } },
    Odd: null,
  };
  const before = JSON.stringify(info), o = scrubObjectInfo(info, hit);
  assert.equal(JSON.stringify(info), before);
  assert.deepEqual(o, {
    LoraLoader: { ...info.LoraLoader, input: { required: { lora_name: [['a.safetensors'], { tooltip: 'nude?' }], strength: ['FLOAT', { default: 1 }] }, optional: { x: [['only']] } }, output: ['MODEL', ['a']] },
    New: { input: { required: { m: ['COMBO', { options: ['a', 3] }], d: ['COMFY_DYNAMICCOMBO_V3', { options: [{ key: 'k', inputs: { required: { f: [['z']] } } }] }] } } },
    Odd: null,
  });
  const { st, adult, kid } = await kidStack();
  try {
    const all = (await adult.j('GET', '/comfy/object_info')).body;
    assert.deepEqual((await kid.j('GET', '/comfy/object_info')).body, all, 'nothing listed: the same answer');
    const name = all.LoraLoaderModelOnly ? 'LoraLoaderModelOnly' : Object.keys(all).find((k) => JSON.stringify(all[k].input || {}).includes('.safetensors'));
    const word = /([a-z0-9]{4,})[\w.-]*\.safetensors/i.exec(JSON.stringify(all[name].input))[1].toLowerCase();
    await adult.j('POST', '/api/kidsafe/parent', { pin: PIN, words: [`${word}*`] });
    const r = await kid.go('GET', '/comfy/object_info'); const etag = r.headers.get('etag');
    assert.equal(r.headers.get('content-encoding'), 'gzip');
    assert.notDeepEqual(await r.json(), all);
    assert.deepEqual((await kid.j('GET', `/comfy/object_info/${name}`)).status, 200);
    assert.equal((await kid.go('GET', '/comfy/object_info', undefined, { 'If-None-Match': etag })).status, 304);
    assert.deepEqual((await adult.j('GET', '/comfy/object_info')).body, all);
  } finally { await st.close(); }
});

test('the 201st device can be set up with the PIN; kid devices are never dropped', () => {
  const dir = tmp('sec-dev-'), devices = {}, t = Date.now();
  for (let i = 0; i < 200; i++) devices[`dev${i}`] = { name: `d${i}`, kid: i === 0, firstSeen: 1, lastSeen: t - (200 - i) * DAY };
  fs.writeFileSync(path.join(dir, 'kid-safe.json'), JSON.stringify({ newDevicesKid: true, devices }));
  const read = () => JSON.parse(fs.readFileSync(path.join(dir, 'kid-safe.json'), 'utf8')).devices;
  const make = () => createKidSafe({ cfg: {}, dataDir: dir, getComfyUrl: () => 'http://127.0.0.1:9', qwen: okQwen, classifier: okClassifier });
  const ks = make(); ks.setPin({ pin: PIN }, 'dev5');
  assert.equal(ks.device('fresh', 'Android').kid, true);
  assert.throws(() => ks.setThisDevice('fresh', { on: false, pin: '0000' }, 'Android'), /Wrong PIN/);
  assert.throws(() => ks.setThisDevice('fresh', { on: true }, 'Android'), /list is full/);
  assert.equal(Object.keys(read()).length, 200); assert.ok(read().dev1);
  assert.equal(ks.setThisDevice('fresh', { on: false, pin: PIN }, 'Mozilla (Linux; Android 14; Mobile)').device.kid, false);
  let d = read(); assert.equal(Object.keys(d).length, 200); assert.equal(d.fresh.name, 'Android phone'); assert.ok(d.dev0, 'the kid device stays'); assert.equal(d.dev1, undefined);
  assert.equal(ks.setThisDevice('fresh3', { on: true, pin: PIN }, 'iPad').device.kid, true);
  // opening Parent controls there also puts it on the list (as a kid device, like any new one here)
  assert.throws(() => ks.parent('0000', {}, 'fresh2', 'iPad'), /Wrong PIN/); assert.equal(read().fresh2, undefined);
  assert.ok(ks.parent(PIN, {}, 'fresh2', 'iPad').devices.find((x) => x.id === 'fresh2' && x.kid));
  ks.close();
});

test('a malformed address is answered with 400', async () => {
  const st = await startStack();
  try {
    for (const p of ['//', '//x/comfy/queue', '/\\x', 'http://x/comfy/queue', '*']) assert.match(await raw(st.port, `${p === '*' ? 'OPTIONS' : 'GET'} ${p} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`), /^HTTP\/1.1 400[\s\S]*Bad URL/, p);
    assert.doesNotMatch(await raw(st.port, 'GET // HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'), /101/);
    assert.equal((await fetch(`${st.base}/?from=share`)).status, 200);
  } finally { await st.close(); }
});

test('empty JSON bodies are a 400 on the cover and video editor routes', async () => {
  const st = await startStack({ projects: true });
  try {
    const c = client(st.base);
    for (const [m, p] of [['POST', '/api/cover'], ['POST', '/api/cover/settings'], ['POST', '/api/editor/media'], ['POST', '/api/editor/edits'], ['PUT', '/api/editor/edits/e_abc'], ['POST', '/api/editor/export']]) {
      for (const b of ['null', '[]', '3']) assert.equal((await c.go(m, p, b)).status, 400, `${m} ${p} ${b}`);
    }
  } finally { await st.close(); }
});

test('protection headers on every answer; an SVG result is sandboxed', async () => {
  const st = await startStack();
  try {
    for (const p of ['/', '/api/config', '/comfy/', '/comfy/view?filename=nope.png', '/nope.txt']) {
      const r = await fetch(st.base + p);
      assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN', p); assert.equal(r.headers.get('x-content-type-options'), 'nosniff', p);
    }
  } finally { await st.close(); }
  const up = http.createServer((req, res) => { res.setHeader('Content-Type', /svg/.test(req.url) ? 'image/svg+xml' : 'image/png'); res.end('x'); });
  const proxy = createComfyProxy(() => `http://127.0.0.1:${up.address().port}`); const srv = http.createServer((q, s) => proxy.web(q, s));
  for (const s of [up, srv]) await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const get = async (n) => (await fetch(`http://127.0.0.1:${srv.address().port}/comfy/view?filename=${n}`)).headers.get('content-security-policy');
  assert.equal(await get('a.svg'), 'sandbox'); assert.equal(await get('a.png'), null);
  for (const s of [up, srv]) { s.closeAllConnections(); s.close(); }
});
