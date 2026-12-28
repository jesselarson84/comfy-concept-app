// Light copies of 3D results (server/model-lite.js) and swiping through every kind
// of result in Files (ui/swipe-nav.js, main.js browse()).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { createModelLite, lighten, textureArgs, MAX_TEX } from '../../server/model-lite.js';

const read = (p) => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8');

/** A small GLB: a 40x40 grid (1681 vertices) with normals, UVs and one PNG texture. */
async function sampleGlb() {
  const doc = new Document();
  const buf = doc.createBuffer();
  const n = 41, pos = [], nor = [], uv = [], idx = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { pos.push(x / 40, Math.sin(x / 5) * 0.1, y / 40); nor.push(0, 1, 0); uv.push(x / 40, y / 40); }
  for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) { const a = y * n + x; idx.push(a, a + 1, a + n, a + 1, a + n + 1, a + n); }
  const acc = (type, arr, T = Float32Array) => doc.createAccessor().setType(type).setArray(new T(arr)).setBuffer(buf);
  const tex = doc.createTexture('base').setImage(new Uint8Array([137, 80, 78, 71, 1, 2, 3])).setMimeType('image/png').setURI('base.png');
  const mat = doc.createMaterial('m').setBaseColorTexture(tex);
  const prim = doc.createPrimitive().setAttribute('POSITION', acc('VEC3', pos)).setAttribute('NORMAL', acc('VEC3', nor)).setAttribute('TEXCOORD_0', acc('VEC2', uv)).setIndices(acc('SCALAR', idx, Uint32Array)).setMaterial(mat);
  doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
  return Buffer.from(await new NodeIO().writeBinary(doc));
}
// Fake ffmpeg: "converts" a texture by writing a few bytes to the output (the last argument).
const fakeRun = (calls) => async (cmd, args) => { calls.push(args); fs.writeFileSync(args.at(-1), Buffer.from('RIFFxxxxWEBP')); return ''; };

test('lighten: every vertex kept, meshopt + quantized, textures to WebP at most 2048 px', async () => {
  const orig = await sampleGlb();
  const calls = [];
  const out = await lighten(orig, { run: fakeRun(calls) });
  assert.ok(out.length < orig.length, `${out.length} < ${orig.length}`);
  await MeshoptDecoder.ready;
  const doc = await new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder }).readBinary(new Uint8Array(out));
  const json = JSON.parse(Buffer.from(out.subarray(20, 20 + out.readUInt32LE(12))).toString('utf8'));
  assert.ok(json.extensionsUsed.includes('EXT_meshopt_compression'));
  assert.ok(json.extensionsUsed.includes('KHR_mesh_quantization'));
  assert.ok(json.extensionsUsed.includes('EXT_texture_webp'));
  const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
  assert.equal(prim.getAttribute('POSITION').getCount(), 41 * 41, 'no vertex dropped');
  assert.equal(prim.getIndices().getCount(), 40 * 40 * 6, 'no triangle dropped');
  assert.equal(doc.getRoot().listTextures()[0].getMimeType(), 'image/webp');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].at(-1).endsWith('.webp'), true);
});

test('texture arguments: WebP, longest side capped, never upscaled', () => {
  const a = textureArgs('in.png', 'out.webp').join(' ');
  assert.match(a, /libwebp/);
  assert.match(a, new RegExp(`min\\(${MAX_TEX},iw\\)`));
  assert.match(a, new RegExp(`min\\(${MAX_TEX},ih\\)`));
  assert.equal(textureArgs('a', 'b').at(-1), 'b');
});

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'model-lite-'));
  const out = path.join(root, 'output'); fs.mkdirSync(path.join(out, 'concept-app'), { recursive: true });
  fs.writeFileSync(path.join(out, 'concept-app', 'm.glb'), Buffer.alloc(5000, 1));
  fs.writeFileSync(path.join(out, 'concept-app', 'bad.glb'), 'x');
  const entries = [
    { id: 'h1', images: [], files: [{ filename: 'm.glb', subfolder: 'concept-app', type: 'output' }] },
    { id: 'h2', images: [], files: [{ filename: 'bad.glb', subfolder: 'concept-app', type: 'output' }] },
    { id: 'h3', images: [], files: [{ filename: 'v.mp4', subfolder: 'concept-app', type: 'output' }] },
  ];
  let made = 0;
  const make = async (buf) => { made++; if (buf.length < 10) throw new Error('not a GLB'); return Buffer.from('light-' + buf.length); };
  const m = createModelLite({ dataDir: path.join(root, 'data'), history: { data: { entries } }, outputDirOf: async () => out, make });
  return { m, root, out, made: () => made };
}
function fakeRes() {
  const r = { status: 0, headers: {}, body: null, writeHead(s, h = {}) { r.status = s; r.headers = h; return r; }, end(b) { r.body = b; } };
  return r;
}
const get = async (m, qs, headers = {}) => { const res = fakeRes(); await m.serve({ method: 'GET', headers }, res, new URL('http://x/api/model?' + new URLSearchParams(qs))); return res; };

test('serve: the light copy, made once, kept gzipped, cacheable for good with v', async () => {
  const { m, made } = setup();
  const r = await get(m, { filename: 'm.glb', subfolder: 'concept-app', type: 'output', v: 'h1' }, { 'accept-encoding': 'identity' });
  assert.equal(r.status, 200);
  assert.equal(String(r.body), 'light-5000');
  assert.equal(r.headers['Content-Type'], 'model/gltf-binary');
  assert.match(r.headers['Cache-Control'], /immutable/);
  assert.equal(r.headers['X-Model-Cache'], '1');
  const gz = fs.readdirSync(m.dir).filter((n) => n.endsWith('.glb.gz'));
  assert.equal(gz.length, 1);
  assert.equal(zlib.gunzipSync(fs.readFileSync(path.join(m.dir, gz[0]))).toString(), 'light-5000');
  await get(m, { filename: 'm.glb', subfolder: 'concept-app', type: 'output', v: 'h1' }, { 'accept-encoding': 'identity' });
  assert.equal(made(), 1, 'made once');
  const again = await get(m, { filename: 'm.glb', subfolder: 'concept-app', type: 'output' }, { 'if-none-match': r.headers.ETag });
  assert.equal(again.status, 304);
});

test('serve: a model that cannot be lightened (or a bad name) falls back to the original', async () => {
  const { m } = setup();
  const r = await get(m, { filename: 'bad.glb', subfolder: 'concept-app', type: 'output' });
  assert.equal(r.status, 302);
  assert.match(r.headers.Location, /^\/comfy\/view\?filename=bad\.glb/);
  assert.equal((await get(m, { filename: '../x.glb', subfolder: '' })).status, 404);
  assert.equal((await get(m, { filename: 'gone.glb', subfolder: 'concept-app' })).status, 302);
});

test('scan: light copies for every GLB in History, newest first; copies of removed files dropped', async () => {
  const { m } = setup();
  fs.writeFileSync(path.join(m.dir, 'oldkey-1.glb.gz'), 'x');
  await m.scan({ full: true });
  const names = fs.readdirSync(m.dir);
  assert.equal(names.filter((n) => n.endsWith('.glb.gz')).length, 1, names.join(','));
  assert.ok(!names.includes('oldkey-1.glb.gz'));
});

test('server: /api/model route, made when a result is recorded and at start', () => {
  const s = read('server/index.js');
  assert.match(s, /p === '\/api\/model'/);
  assert.match(s, /modelLite\.kick\(\)/);
  assert.match(s, /modelLite\.scan\(\{ full: true \}\)/);
});

test('phone: 3D loads the light copy first (meshopt decoder), the original as a fallback; three.js warmed in Files', () => {
  const g = read('app/js/lib/glb.js');
  assert.match(g, /setMeshoptDecoder\(MeshoptDecoder\)/);
  assert.match(g, /\/api\/model\?/);
  assert.match(g, /viewUrl\(file\)/);
  assert.ok(fs.existsSync(new URL('../../app/vendor/meshopt/meshopt_decoder.js', import.meta.url)));
  assert.match(read('app/js/ui/model-viewer.js'), /loadModel\(file/);
  assert.match(read('app/js/ui/model-thumbs.js'), /loadModel\(file/);
  assert.match(read('app/js/ui/history-view.js'), /warmThree\(\)/);
  const sw = read('app/sw.js');
  assert.match(sw, /MODELS = 'models-v1'/);
  assert.match(sw, /'\/js\/lib\/glb\.js'/);
  assert.match(sw, /url\.pathname\.startsWith\('\/vendor\/'\)/);
});

test('static files go out gzipped when the browser accepts it', async () => {
  const { serveStatic } = await import('../../server/static.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'static-'));
  fs.writeFileSync(path.join(root, 'big.js'), 'const a = 1;\n'.repeat(500));
  const res = fakeRes();
  serveStatic(root, { url: '/big.js', method: 'GET', headers: { 'accept-encoding': 'gzip, br' } }, res);
  assert.equal(res.headers['Content-Encoding'], 'gzip');
  assert.equal(zlib.gunzipSync(res.body).toString(), 'const a = 1;\n'.repeat(500));
});

test('Files: every result in a folder is swipeable (pictures, video, audio, 3D, other)', () => {
  const hv = read('app/js/ui/history-view.js');
  assert.match(hv, /list \|\|= \[\.\.\.pictures, \.\.\.files\]\.flatMap/); // every file of every result (browser: check-files.test.js)
  assert.match(hv, /this\.browse\(list, n\)/);
  const main = read('app/js/main.js');
  assert.match(main, /function browse\(list, i/);
  assert.match(main, /browse: \(list, i\) => browse\(list, i\)/);
  for (const f of ['video-player', 'audio-player', 'model-viewer', 'file-sheet']) {
    const s = read(`app/js/ui/${f}.js`);
    assert.match(s, /swipeNav\(/, f);
    assert.match(s, /this\.swipe\.set\(nav\)/, f);
  }
  assert.match(read('app/js/ui/viewer.js'), /this\.edge\?\.can\(dir\)/);
});

test('swipe hand-over: only the content slides in, the viewer / player itself stays solid (no flash of Files)', () => {
  for (const [f, el] of [['video-player', 'this.stage'], ['model-viewer', 'this.stage'], ['audio-player', 'this.body'], ['file-sheet', 'this.body'], ['viewer', 'this.stage']]) {
    const s = read(`app/js/ui/${f}.js`);
    assert.ok(s.includes(`slideIn(${el}, dir)`), f);
    assert.ok(!/slideIn\(this\.(ov\.)?root/.test(s), f);
  }
});

test('video to video swipe: the player stays black until the new poster or frame is ready (no flash of the last video)', () => {
  const src = fs.readFileSync(new URL('../../app/js/ui/video-player.js', import.meta.url), 'utf8');
  assert.match(src, /this\.video\.style\.visibility = 'hidden';/);
  assert.match(src, /pre\.onload = shown;[\s\S]{0,200}shown\(\); \};/);
  assert.match(src, /'loadeddata'[^\n]*v\.style\.visibility = ''/);
});
