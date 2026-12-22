// Premade posters (server/posters.js): made for every picture / video / audio in
// History, served small and cacheable, sizes and fallbacks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPosters, posterKind, ffmpegArgs } from '../../server/posters.js';

const read = (p) => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8');

function setup({ outDir = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'posters-'));
  const out = path.join(root, 'output'); fs.mkdirSync(path.join(out, 'concept-app'), { recursive: true });
  for (const f of ['a.png', 'v.mp4', 'm.mp3', 'x.glb']) fs.writeFileSync(path.join(out, 'concept-app', f), 'data');
  const entries = [
    { id: 'h1', images: [{ filename: 'a.png', subfolder: 'concept-app', type: 'output' }], files: [] },
    { id: 'h2', images: [], files: [{ filename: 'v.mp4', subfolder: 'concept-app', type: 'output', kind: 'video' }] },
    { id: 'h3', images: [], files: [{ filename: 'm.mp3', subfolder: 'concept-app', type: 'output', kind: 'audio' }] },
    { id: 'h4', images: [], files: [{ filename: 'x.glb', subfolder: 'concept-app', type: 'output', kind: '3d' }] },
    { id: 'h5', images: [{ filename: 'gone.png', subfolder: 'concept-app', type: 'output' }], files: [] },
  ];
  const calls = [];
  // Fake ffmpeg / ffprobe: writes a few bytes to the output file (the last argument).
  const run = async (cmd, args) => { calls.push([cmd, args]); if (/ffprobe/.test(cmd)) return '4.0\n'; fs.writeFileSync(args.at(-1), 'webp:' + args.join(' ')); return ''; };
  const p = createPosters({ dataDir: path.join(root, 'data'), ffmpeg: 'C:/ff/ffmpeg.exe', history: { data: { entries } }, outputDirOf: async () => (outDir ? out : null), run });
  return { root, out, p, calls, entries };
}

function fakeRes() {
  const r = { status: 0, headers: {}, body: null, writeHead(s, h = {}) { r.status = s; r.headers = h; return r; }, end(b) { r.body = b; } };
  return r;
}
const get = async (p, qs, headers = {}) => { const res = fakeRes(); await p.serve({ method: 'GET', headers }, res, new URL('http://x/api/poster?' + new URLSearchParams(qs))); return res; };

test('poster kinds: pictures, videos (gif = picture), audio, GLB from a still', () => {
  assert.equal(posterKind({ filename: 'a.png' }), 'image');
  assert.equal(posterKind({ filename: 'a.webp' }), 'image');
  assert.equal(posterKind({ filename: 'a.gif' }), 'image');
  assert.equal(posterKind({ filename: 'a.mp4' }), 'video');
  assert.equal(posterKind({ filename: 'a.bin', kind: 'video' }), 'video');
  assert.equal(posterKind({ filename: 'a.flac' }), 'audio');
  assert.equal(posterKind({ filename: 'a.glb' }), '3d');
  assert.equal(posterKind({ filename: 'a.obj' }), null);
});

test('ffmpeg: a video frame from a quarter in (thumbnail filter), audio waveform, webp out', () => {
  const v = ffmpegArgs('video', 'in.mp4', 'o.webp', { seek: 1.5 });
  assert.deepEqual(v.slice(v.indexOf('-ss'), v.indexOf('-ss') + 2), ['-ss', '1.50']);
  assert.match(v.join(' '), /thumbnail=30,scale=/);
  assert.match(v.join(' '), /-c:v libwebp/);
  assert.match(ffmpegArgs('video', 'in.mp4', 'o.webp', { size: 'lg' }).join(' '), /min\(1280/);
  assert.match(ffmpegArgs('audio', 'in.mp3', 'o.webp').join(' '), /showwavespic/);
  assert.match(ffmpegArgs('image', 'in.png', 'o.lq.jpg', { size: 'lq' }).join(' '), /scale=24:-2/);
});

test('backfill: posters for every picture, video (+ player size) and audio in History; blur placeholders; stale ones removed', async () => {
  const { p, calls } = setup();
  fs.writeFileSync(path.join(p.dir, 'deadbeef-1.sm.webp'), 'old');
  await p.scan({ full: true });
  const names = fs.readdirSync(p.dir);
  assert.equal(names.filter((n) => n.endsWith('.sm.webp')).length, 3, names.join());
  assert.equal(names.filter((n) => n.endsWith('.lg.webp')).length, 1, 'only the video gets a player poster');
  assert.equal(names.filter((n) => n.endsWith('.lq.jpg')).length, 3);
  assert.ok(!names.includes('deadbeef-1.sm.webp'), 'a poster of a file no longer in History is removed');
  assert.ok(calls.some(([c]) => /ffprobe\.exe$/.test(c)), 'ffprobe next to ffmpeg finds the video length');
  assert.match(p.lqip({ filename: 'a.png', subfolder: 'concept-app', type: 'output' }), /^data:image\/jpeg;base64,/);
  assert.equal(p.lqip({ filename: 'x.glb', subfolder: 'concept-app', type: 'output' }), null);
  // A second pass makes nothing new.
  const n = calls.length; await p.scan(); assert.equal(calls.length, n);
  p.close();
});

test('serve: a cacheable webp (with v), 304 on a repeat, video player size, 204 (no poster) for a lost video, ComfyUI preview for a lost picture', async () => {
  const { p } = setup();
  const r = await get(p, { filename: 'a.png', subfolder: 'concept-app', type: 'output', v: 'pid1' });
  assert.equal(r.status, 200);
  assert.equal(r.headers['Content-Type'], 'image/webp');
  assert.match(r.headers['Cache-Control'], /max-age=31536000, immutable/);
  assert.equal(r.headers['X-Poster-Cache'], '1');
  const again = await get(p, { filename: 'a.png', subfolder: 'concept-app', type: 'output', v: 'pid1' }, { 'if-none-match': r.headers.ETag });
  assert.equal(again.status, 304);
  const noV = await get(p, { filename: 'a.png', subfolder: 'concept-app', type: 'output' });
  assert.match(noV.headers['Cache-Control'], /no-cache/);
  const lg = await get(p, { filename: 'v.mp4', subfolder: 'concept-app', type: 'output', size: 'lg', v: 'x' });
  assert.equal(lg.status, 200); assert.match(String(lg.body), /min\(1280/);
  const lost = await get(p, { filename: 'gone.png', subfolder: 'concept-app', type: 'output' });
  assert.equal(lost.status, 302); assert.match(lost.headers.Location, /^\/comfy\/view\?.*preview=webp%3B70/);
  fs.unlinkSync(path.join(p.dir, '..', '..', 'output', 'concept-app', 'v.mp4'));
  const lostV = await get(p, { filename: 'v.mp4', subfolder: 'concept-app', type: 'output' });
  assert.equal(lostV.status, 204);
  assert.equal((await get(p, { filename: '../x.png', subfolder: 'concept-app', type: 'output' })).status, 204, 'a bad name: nothing');
  assert.equal((await get(p, { filename: 'a.png', subfolder: '../..', type: 'output' })).status, 204, 'a bad folder: nothing');
  p.close();
});

test('3D: no poster until a still exists (the tagger still, or one a phone sends); then served like the rest', async () => {
  const { p, root } = setup();
  const glb = { filename: 'x.glb', subfolder: 'concept-app', type: 'output' };
  await p.scan({ full: true });
  assert.equal((await get(p, glb)).status, 204, 'no still yet: the phone renders it');
  await assert.rejects(p.saveStill({ filename: 'a.png', subfolder: 'concept-app', type: 'output' }, Buffer.from('png')), /Only 3D/);
  assert.equal(await p.saveStill(glb, Buffer.from('png')), true);
  const r = await get(p, { ...glb, v: 'h4' });
  assert.equal(r.status, 200); assert.match(String(r.body), /\.still/);
  assert.ok(p.lqip(glb));
  // The tagger's still of a model (data/previews/<history id>.img) works too.
  const q = setup();
  fs.mkdirSync(path.join(q.root, 'data', 'previews'), { recursive: true });
  fs.writeFileSync(path.join(q.root, 'data', 'previews', 'h4.img'), 'jpeg');
  await q.p.scan({ full: true });
  assert.equal((await get(q.p, glb)).status, 200);
  p.close(); q.p.close();
});

test('a file gone from ComfyUI\'s folder gets its poster from its Drive copy', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'posters-'));
  const copy = path.join(root, 'drive-v.mp4'); fs.writeFileSync(copy, 'data');
  const run = async (cmd, args) => { if (/ffprobe/.test(cmd)) return '4\n'; fs.writeFileSync(args.at(-1), 'from ' + args.join(' ')); return ''; };
  const entries = [{ id: 'h1', images: [], files: [{ filename: 'v.mp4', subfolder: 'concept-app', type: 'output' }] }];
  const p = createPosters({ dataDir: path.join(root, 'data'), history: { data: { entries } }, outputDirOf: async () => path.join(root, 'output'), run, copyOf: (f) => (f.filename === 'v.mp4' ? copy : null) });
  const r = await get(p, { filename: 'v.mp4', subfolder: 'concept-app', type: 'output', v: 'h1' });
  assert.equal(r.status, 200); assert.match(String(r.body), /drive-v\.mp4/);
  p.close();
});

test('serve: no output folder known -> pictures go to ComfyUI as before', async () => {
  const { p } = setup({ outDir: false });
  const r = await get(p, { filename: 'a.png', subfolder: 'concept-app', type: 'output' });
  assert.equal(r.status, 302);
  p.close();
});

test('wiring: History saves kick the posters; /api/poster with the Kid mode check; tiles, strip and player use posters; SW keeps them', () => {
  assert.match(read('server/history.js'), /this\.onChange\?\.\(\)/);
  const idx = read('server/index.js');
  assert.match(idx, /history\.onChange = \(\) => \{ posters\.kick\(\);/);
  assert.match(idx, /p === '\/api\/poster'[\s\S]{0,300}kidsafe\.viewAllowed/);
  assert.match(idx, /if \(!req\.kid\)[^\n]*posters\.lqip/);
  assert.match(read('app/js/comfy-client.js'), /if \(thumb && \(img\.type \|\| 'output'\) === 'output'\) return posterUrl\(img\)/);
  assert.match(read('app/js/ui/history-view.js'), /posterUrl\(f, \{ v: f\.v \?\? e\.promptId/);
  assert.match(read('app/js/ui/thumbs.js'), /posterUrl\(f,/);
  assert.match(read('app/js/ui/video-player.js'), /const url = posterUrl\(file, \{ size: 'lg'[^\n]*\n[\s\S]*this\.video\.poster = url;/);
  assert.match(read('app/js/ui/video-player.js'), /removed from the PC/, 'a video gone everywhere says so, over no grey play icon');
  const sw = read('app/sw.js');
  assert.match(sw, /k !== VERSION && k !== POSTERS/);
  assert.match(sw, /X-Poster-Cache/);
  assert.match(read('app/js/main.js'), /caches\?\.delete\('posters-v1'\)|clearKidCaches\(\)/); // batch 43: clearKidCaches() deletes posters-v1 too
});
