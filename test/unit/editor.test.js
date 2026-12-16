// Video editor: the edit model, the store (revisions) and a real export with ffmpeg.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as M from '../../app/js/lib/edit-model.js';
import { HistoryStore } from '../../server/history.js';
import { ProjectStore } from '../../server/projects.js';
import { createEditor } from '../../server/editor/routes.js';
import { findFfmpeg } from '../../server/kidsafe.js';
import { probe, probeOf } from '../../server/editor/media.js';

const item = (name, dur = 5, kind = 'video') => ({ h: 'h_1', name, kind, dur });
const doc = () => M.sanitize({ name: 't', video: [M.videoClip(item('a.mp4')), M.videoClip(item('b.mp4', 3))], music: [M.musicClip(item('m.mp3', 20))] });

test('edit model: an old edit opens as a row of clips, a transition overlaps them', () => {
  const d = doc();
  assert.deepEqual(M.layout(d), { starts: [0, 5], total: 8 });
  M.setTransition(d, d.video[0].id, 'fade', 1);
  assert.deepEqual(M.layout(M.sanitize(d)), { starts: [0, 4], total: 7 });
  assert.equal(M.clipAt(d, 3.9), 0);
  assert.equal(M.clipAt(d, 4.1), 1);
  M.setTransition(d, d.video[0].id, null);
  assert.deepEqual(M.layout(d).starts, [0, 5]);
});

test('edit model: clips stay where they are put, gaps included, on several tracks', () => {
  let d = doc();
  const [a, b] = d.video.map((c) => c.id);
  M.moveClip(d, b, 0, 9);
  d = M.sanitize(d);
  assert.deepEqual(M.layout(d), { starts: [0, 9], total: 12 });
  assert.deepEqual(M.activeAt(d, 7), [], 'a gap shows nothing');
  M.moveClip(d, b, 0, 2);
  d = M.sanitize(d);
  assert.deepEqual(M.layout(d).starts, [0, 5], 'never on top of another clip of its track');
  M.moveClip(d, b, 1, 2);
  d = M.sanitize(d);
  assert.deepEqual(M.activeAt(d, 3).map((c) => c.id), [a, b], 'the upper track is drawn last');
  M.remove(d, a);
  assert.deepEqual(M.layout(d).starts, [2], 'deleting leaves the others in place');
});

test('edit model: split, trim, duplicate, delete, fades', () => {
  let d = doc();
  const id = d.video[0].id;
  assert.equal(M.split(d, id, 0.05), null, 'too close to the start');
  const second = M.split(d, id, 2);
  assert.deepEqual(d.video.map((c) => [c.in, c.len, c.start]), [[0, 2, 0], [2, 3, 2], [0, 3, 5]]);
  M.trim(d, second, 'l', 1, { ...d.video[1] });
  assert.deepEqual([d.video[1].in, d.video[1].len, d.video[1].start], [3, 2, 3]);
  M.trim(d, second, 'r', 99, { ...d.video[1] });
  assert.equal(d.video[1].len, 2, 'never past the end of the file');
  M.duplicate(d, second);
  assert.equal(d.video.length, 4);
  M.remove(d, second);
  assert.equal(d.video.length, 3);
  d.video[0].fi = 1;
  assert.equal(M.opacityAt(d, d.video[0], 0), 0);
  assert.equal(M.opacityAt(d, d.video[0], 0.5), 0.5);
  assert.equal(M.gainAt(d, d.video[0], 1.5), 1);
  assert.equal(M.sanitize({ video: [{ src: { h: 'x', name: '../secret' } }] }).video.length, 0, 'no paths in sources');
});

test('edit model: frame sizes', () => {
  assert.deepEqual(M.frameSize({ aspect: '16:9', res: 1080 }), [1920, 1080]);
  assert.deepEqual(M.frameSize({ aspect: '9:16', res: 720 }), [720, 1280]);
  assert.deepEqual(M.frameSize({ aspect: '1:1', res: 1080 }), [1080, 1080]);
});

const ffmpeg = findFfmpeg({});
const hasFfmpeg = (() => { try { execFileSync(ffmpeg, ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

test('editor: saving, preview copies and export', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 180000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));
  const out = path.join(tmp, 'output'), active = path.join(tmp, 'ACTIVE'), dataDir = path.join(tmp, 'data');
  fs.mkdirSync(path.join(out, 'concept-app'), { recursive: true });
  fs.mkdirSync(active);
  const ff = (...a) => execFileSync(ffmpeg, ['-v', 'error', '-y', ...a]);
  const at = (n) => path.join(out, 'concept-app', n);
  ff('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=16:d=3', '-f', 'lavfi', '-i', 'sine=f=440:d=3', '-shortest', '-pix_fmt', 'yuv420p', at('a.mp4'));
  ff('-f', 'lavfi', '-i', 'testsrc=s=360x640:r=24:d=2', '-pix_fmt', 'yuv420p', at('b.mp4'));
  ff('-f', 'lavfi', '-i', 'color=c=red:s=512x512', '-frames:v', '1', at('c.png'));
  ff('-f', 'lavfi', '-i', 'sine=f=220:d=10', at('m.wav'));

  const history = new HistoryStore(dataDir);
  const projects = new ProjectStore(dataDir, { projectsDir: active });
  const project = await projects.create('', 'Trailer');
  const made = {};
  for (const n of ['a.mp4', 'b.mp4', 'c.png', 'm.wav']) made[n] = await history.add({ workflow: 'x', files: n.endsWith('png') ? [] : [{ filename: n, subfolder: 'concept-app', type: 'output' }], images: n.endsWith('png') ? [{ filename: n, subfolder: 'concept-app', type: 'output' }] : [] });
  let kicked = 0;
  const ed = createEditor({ cfg: { dataDir, outputSubfolder: 'concept-app' }, ffmpeg, history, filer: { kick: () => kicked++, pathOf: () => null }, projects, outputDirOf: async () => out, kidsafe: null, log: () => {} });

  const src = (n) => ({ h: made[n].id, name: n });
  let status;
  for (let i = 0; i < 600; i++) {
    status = await ed.media.status([src('a.mp4'), src('b.mp4'), src('c.png'), src('m.wav'), { h: made['a.mp4'].id, name: 'nope.mp4' }]);
    if (status.every((s) => s.status !== 'working')) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.deepEqual(status.map((s) => s.status), ['ready', 'ready', 'ready', 'ready', 'missing'], JSON.stringify(status.map((s) => s.error)));
  assert.ok(ed.media.file(status[0].key, 'proxy.mp4') && ed.media.file(status[0].key, 'strip.jpg'));
  assert.equal(ed.media.file(status[0].key, '../info.json'), null);
  const proxy = await probe(probeOf(ffmpeg), ed.media.file(status[0].key, 'proxy.mp4'));
  assert.ok(Math.abs(proxy.dur - 3.5) < 0.2, `half a second of pre-roll room: ${proxy.dur}`);
  assert.ok(status[3].peaks.length > 150);

  const created = await ed.store.create({ project: project.id, name: 'My trailer' });
  assert.ok(fs.existsSync(path.join(active, 'Trailer', '__comfy outputs', 'Edits', `${created.id}.edit.json`)));
  assert.deepEqual(await projects.folders(project.id), [], 'Edits is not a user folder');
  const d = { ...created, res: 720, video: [{ ...M.videoClip({ ...src('a.mp4'), kind: 'video', dur: 3 }), start: 0, trans: { type: 'fade', d: 0.5 } }, { ...M.videoClip({ ...src('b.mp4'), kind: 'video', dur: 2 }), start: 2.5 }, { ...M.videoClip({ ...src('c.png'), kind: 'image' }), start: 5.5, fi: 0.5, len: 1.5 }, { ...M.videoClip({ ...src('c.png'), kind: 'image' }), track: 1, start: 7.5, len: 1 }], music: [M.musicClip({ ...src('m.wav'), dur: 10 })], text: [{ start: 0.5, len: 2, text: 'Hello' }] };
  const saved = await ed.store.save(created.id, d, created.rev);
  assert.equal(saved.rev, 2);
  await assert.rejects(ed.store.save(created.id, d, 1), (e) => e.status === 409 && e.current.rev === 2);
  assert.equal(ed.store.list()[0].clips, 4);

  const title = path.join(tmp, 't.png');
  ff('-f', 'lavfi', '-i', 'color=c=white@0.0:s=1280x720,format=rgba', '-frames:v', '1', title);
  ed.exporter.start(saved, [{ id: saved.text[0].id, png: fs.readFileSync(title).toString('base64') }]);
  assert.throws(() => ed.exporter.start(saved), (e) => e.status === 409, 'one export at a time');
  await ed.exporter.idle();
  const r = ed.exporter.status();
  assert.equal(r.state, 'done', r.error);
  const file = path.join(out, ...r.result.file.subfolder.split('/'), r.result.file.filename);
  const made2 = await probe(probeOf(ffmpeg), file);
  assert.equal(made2.w, 1280); assert.equal(made2.h, 720); assert.ok(made2.audio);
  assert.ok(Math.abs(made2.dur - M.layout(saved).total) < 0.15, `${made2.dur} vs ${M.layout(saved).total}`);
  // one pixel of the finished film at time t
  const pixel = (t) => [...execFileSync(ffmpeg, ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', 'crop=2:2:640:360,format=rgb24', '-f', 'rawvideo', '-'])].slice(0, 3);
  assert.ok(pixel(4.9).every((v) => v < 30), 'a gap is black');
  assert.ok(pixel(5.52)[0] < 60, 'a picture fades in from black');
  assert.ok(pixel(6.6)[0] > 200 && pixel(6.6)[1] < 40, 'and is then fully there');
  assert.ok(pixel(8)[0] > 200, 'the upper track shows where the lower one has ended');
  assert.equal(history.get(r.result.historyId).project, project.id);
  assert.equal(kicked, 1);
  await ed.store.remove(created.id);
  assert.equal(ed.store.list().length, 0);
});
