// The editor's finished video, made with a real ffmpeg: pictures (speed, colour, see-through parts),
// the last frame under longer sound, music fades, files that cannot be read, and Cancel then Export.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as M from '../../app/js/lib/edit-model.js';
import { HistoryStore } from '../../server/history.js';
import { ProjectStore } from '../../server/projects.js';
import { createEditor } from '../../server/editor/routes.js';
import { joinGraph, segmentArgs } from '../../server/editor/export.js';
import { findFfmpeg } from '../../server/kidsafe.js';
import { startStack } from './helpers.js';

const ffmpeg = findFfmpeg({});
const has = (() => { try { execFileSync(ffmpeg, ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const real = { skip: !has && 'no ffmpeg', timeout: 180000 };
const ff = (...a) => execFileSync(ffmpeg, ['-v', 'error', '-y', ...a], { maxBuffer: 1 << 28 });
const near = (got, want, by, what) => assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= by), `${what}: ${got} is not ${want}`);
let tmp, at, ed, history, made = {}, n = 0;

/** A PNG whose left half is `left` and right half `right` ([r,g,b,a]). */
function png(name, [left, right], w = 640, h = 360) {
  const raw = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) raw.set(i % w < w / 2 ? left : right, i * 4);
  const f = path.join(tmp, `raw-${n++}`); fs.writeFileSync(f, raw);
  ff('-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w}x${h}`, '-i', f, at(name));
}
/** One pixel (x in 0..1) as a player shows a HD video: BT.709. */
function pixel(file, t, x = 0.5) {
  const raw = execFileSync(ffmpeg, ['-v', 'error', ...(t ? ['-ss', String(t)] : []), '-i', file, '-frames:v', '1', '-vf', `crop=4:4:(iw-4)*${x}:ih/2${/\.mp4$/.test(file) ? ',scale=in_color_matrix=bt709:in_range=tv' : ''},format=rgb24`, '-f', 'rawvideo', '-']);
  return [...raw].slice(0, 3);
}
const src = (f) => ({ h: made[f].id, name: f });
const add = async (f) => { made[f] = await history.add({ workflow: 'x', files: /\.png$/.test(f) ? [] : [{ filename: f, subfolder: 'concept-app', type: 'output' }], images: /\.png$/.test(f) ? [{ filename: f, subfolder: 'concept-app', type: 'output' }] : [] }); };
async function status(f) {
  for (let i = 0; i < 600; i++) { const [s] = await ed.media.status([src(f)]); if (s.status !== 'working') return s; await new Promise((r) => setTimeout(r, 50)); }
}
async function exported(d) {
  ed.exporter.start({ name: 'x', res: 720, ...d });
  await ed.exporter.idle();
  const r = ed.exporter.status();
  return { ...r, file: r.result && path.join(tmp, 'out', ...r.result.file.subfolder.split('/'), r.result.file.filename) };
}

before(async () => {
  if (!has) return;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-exp-'));
  at = (f) => path.join(tmp, 'out', 'concept-app', f);
  fs.mkdirSync(path.dirname(at('x')), { recursive: true }); fs.mkdirSync(path.join(tmp, 'data')); fs.mkdirSync(path.join(tmp, 'active'));
  history = new HistoryStore(path.join(tmp, 'data'));
  ed = createEditor({ cfg: { dataDir: path.join(tmp, 'data'), outputSubfolder: 'concept-app' }, ffmpeg, history, filer: { kick() {}, pathOf: () => null }, projects: new ProjectStore(path.join(tmp, 'data'), { projectsDir: path.join(tmp, 'active') }), outputDirOf: async () => path.join(tmp, 'out'), kidsafe: null, log: () => {} });
});
after(() => { ed?.stop(); if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); });

test('a still picture is decoded once and gives every frame', real, async () => {
  ff('-f', 'lavfi', '-i', 'nullsrc=s=4096x4096,geq=random(1)*255:128:128', '-frames:v', '1', at('big.png'));
  const c = M.sanitize({ video: [{ ...M.videoClip({ h: 'h', name: 'big.png', kind: 'image' }), len: 4 }] }).video[0];
  const out = path.join(tmp, 'seg.mp4'), args = segmentArgs(c, at('big.png'), {}, [1280, 720], out, false);
  assert.ok(!args.includes('-loop'));
  const t0 = Date.now(); ff(...args.slice(args.indexOf('-y') + 1));
  assert.ok(Date.now() - t0 < 30000, `${Date.now() - t0} ms`);
  const frames = execFileSync(ffmpeg, ['-v', 'error', '-i', out, '-map', '0:v', '-f', 'framemd5', '-']).toString().split('\n').filter((l) => l && !l.startsWith('#')).length;
  assert.equal(frames, 120);
});

test('pictures keep their colour, and see-through parts are black with nothing below', real, async () => {
  png('red.png', [[200, 60, 40, 255], [0, 169, 0, 0]]);
  await add('red.png');
  const s = await status('red.png');
  assert.equal(s.alpha, true);
  const alphaAt = (x) => execFileSync(ffmpeg, ['-v', 'error', '-i', ed.media.file(s.key, 'image.png'), '-vf', `crop=4:4:(iw-4)*${x}:ih/2,format=rgba`, '-f', 'rawvideo', '-']).subarray(0, 4);
  near([...alphaAt(0.2)], [200, 60, 40, 255], 3, 'preview');
  assert.equal(alphaAt(0.8)[3], 0, 'preview, see-through part');
  const r = await exported({ video: [{ ...M.videoClip({ ...src('red.png'), kind: 'image' }), len: 1 }] });
  assert.equal(r.state, 'done', r.error);
  near(pixel(r.file, 0.5, 0.2), [200, 60, 40], 3, 'export');
  near(pixel(r.file, 0.5, 0.8), [0, 0, 0], 3, 'export, see-through part');
});

test('a cut-out picture on an upper track lies over the video below; a solid one covers it', real, async () => {
  ff('-f', 'lavfi', '-i', 'color=c=0x2040c0:s=1280x720:r=30:d=2', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-colorspace', 'bt709', at('blue.mp4'));
  png('cut.png', [[200, 60, 40, 255], [0, 169, 0, 0]], 400, 400); // square: the space beside it is see-through too
  png('solid.png', [[200, 60, 40, 255], [0, 169, 0, 255]], 400, 400);
  const blue = pixel(at('blue.mp4'), 1); // as this ffmpeg made it: versions differ by a few steps
  for (const f of ['blue.mp4', 'cut.png', 'solid.png']) await add(f);
  assert.equal((await status('solid.png')).alpha, false, 'an alpha channel that is solid everywhere is no cut-out');
  const over = async (f, more = {}) => {
    const r = await exported({ video: [{ ...M.videoClip({ ...src('blue.mp4'), dur: 2 }), track: 0 }, { ...M.videoClip({ ...src(f), kind: 'image' }), len: 2, track: 1, ...more }] });
    assert.equal(r.state, 'done', r.error); return r.file;
  };
  const cut = await over('cut.png');
  near(pixel(cut, 1, 0.35), [200, 60, 40], 4, 'the picture');
  near(pixel(cut, 1, 0.65), blue, 4, 'its see-through part');
  near(pixel(cut, 1, 0.05), blue, 4, 'beside it');
  const half = pixel(await over('cut.png', { fi: 2 }), 1, 0.35);
  near(half, [116, 62, 116], 10, 'halfway its fade');
  near(pixel(await over('solid.png'), 1, 0.05), [0, 0, 0], 3, 'beside a solid picture');
});

test('a small video without a colour tag looks as in Files (BT.601), in the preview and the export', real, async () => {
  ff('-i', at('red.png'), '-vf', 'format=rgb24,scale=640:360:out_color_matrix=bt601:out_range=tv,format=yuv420p,loop=-1:1:0,fps=24,setpts=N/24/TB,trim=duration=1,setparams=colorspace=unknown', at('small.mp4')); // ffmpeg 8 and later would name the matrix by itself
  await add('small.mp4');
  const s = await status('small.mp4');
  near(pixel(ed.media.file(s.key, 'proxy.mp4'), 0.8, 0.2), [200, 60, 40], 5, 'preview');
  near(pixel(ed.media.file(s.key, 'strip.jpg'), 0, 0.05), [200, 60, 40], 8, 'filmstrip');
  const r = await exported({ video: [{ ...M.videoClip({ ...src('small.mp4'), dur: 1 }) }] });
  assert.equal(r.state, 'done', r.error);
  near(pixel(r.file, 0.5, 0.2), [200, 60, 40], 4, 'export');
});

test('a video keeps its colours as a player shows them, tagged or not', real, async () => {
  // the same colour: no tags (read as BT.709 when HD), tagged BT.709, tagged BT.601
  const make = (name, matrix, tags) => ff('-i', at('red.png'), '-vf', `format=rgb24,scale=1280:720:out_color_matrix=${matrix}:out_range=tv,format=yuv420p,loop=-1:1:0,fps=24,setpts=N/24/TB,trim=duration=1${tags ? `,setparams=colorspace=${tags}:color_primaries=${tags}:color_trc=${tags}:range=tv` : ''}`, ...(tags ? ['-colorspace', tags, '-color_primaries', tags, '-color_trc', tags] : []), '-pix_fmt', 'yuv420p', at(name));
  make('plain.mp4', 'bt709', ''); make('hd.mp4', 'bt709', 'bt709'); make('sd.mp4', 'bt601', 'smpte170m');
  for (const f of ['plain.mp4', 'hd.mp4', 'sd.mp4']) await add(f);
  const r = await exported({ video: ['plain.mp4', 'hd.mp4', 'sd.mp4'].map((f, i) => ({ ...M.videoClip({ ...src(f), dur: 1 }), start: i })) });
  assert.equal(r.state, 'done', r.error);
  for (const [i, f] of ['plain', 'hd', 'sd'].entries()) near(pixel(r.file, i + 0.5, 0.2), [200, 60, 40], 4, f);
});

test('the last frame stays while the sound goes on', real, async () => {
  ff('-f', 'lavfi', '-i', 'color=c=white:s=640x360:r=24:d=1.5', '-f', 'lavfi', '-i', 'sine=d=6', '-pix_fmt', 'yuv420p', at('long.mp4'));
  await add('long.mp4');
  const r = await exported({ video: [M.videoClip({ ...src('long.mp4'), dur: 6 })] });
  assert.equal(r.state, 'done', r.error);
  assert.ok(pixel(r.file, 5.5).every((v) => v > 240), String(pixel(r.file, 5.5)));
});

test('music that is cut at the end of the video fades out in what is left', () => {
  const d = M.sanitize({ video: [{ ...M.videoClip({ h: 'h', name: 'a.mp4', dur: 5 }) }], music: [{ ...M.musicClip({ h: 'h', name: 'm.wav', dur: 10 }), start: 4, fo: 3 }] });
  const { graph, inputs } = joinGraph(d, ['a'], [], [{ ...d.music[0], file: 'm.wav' }]);
  assert.match(graph, /afade=t=out:st=0\.000:d=1\.000/);
  assert.equal(inputs[inputs.lastIndexOf('-t') + 1], '1.000');
});

test('a file that cannot be read: a plain sentence, and the export names it', real, async () => {
  fs.writeFileSync(at('broken.mp4'), Buffer.from('not a video at all'));
  await add('broken.mp4');
  const s = await status('broken.mp4');
  assert.equal(s.status, 'error');
  assert.ok(!/[\\/]|ffprobe|Command/.test(s.error), s.error);
  const r = await exported({ video: [M.videoClip({ ...src('broken.mp4'), dur: 2 })] });
  assert.equal(r.state, 'error');
  assert.equal(r.error, '"broken.mp4" could not be read. Take it out or replace it.');
});

test('Export works right after Cancel', real, async () => {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-canc-'));
  fs.mkdirSync(path.join(outputDir, 'concept-app'));
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30:d=20', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(outputDir, 'concept-app', 'a.mp4'));
  const s = await startStack({ outputDir, projects: true });
  try {
    const e = await s.app.history.add({ workflow: 'x', files: [{ filename: 'a.mp4', subfolder: 'concept-app', type: 'output' }], images: [] });
    const post = (url, b) => fetch(`${s.base}/api/editor/export${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    const doc = { id: 'e_1', name: 'T', video: [M.videoClip({ h: e.id, name: 'a.mp4', dur: 20 })] };
    assert.equal((await post('', { doc })).status, 202);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal((await (await post('/cancel', {})).json()).state, 'cancelled');
    assert.equal((await post('', { doc })).status, 202);
    await post('/cancel', {});
  } finally { await s.close(); fs.rmSync(outputDir, { recursive: true, force: true, maxRetries: 5 }); }
});
