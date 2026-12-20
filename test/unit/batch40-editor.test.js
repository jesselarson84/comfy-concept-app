// batch 40: video editor fixes (export graph in a file, tiny clips, ruler ticks, pen-safe taps).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../app/js/lib/edit-model.js';
import { joinArgs, joinGraph } from '../../server/editor/export.js';
import { rulerSteps } from '../../app/js/ui/editor/timeline.js';
import { realTap, mouseOnly } from '../../app/js/lib/real-tap.js';

const item = (name, dur = 0.3) => ({ h: 'h_1', name, kind: 'video', dur });

test('export: 130 clips keep the graph out of the command line (-/filter_complex file; -filter_complex_script on ffmpeg < 7)', () => {
  const doc = M.sanitize({ name: 't', video: Array.from({ length: 130 }, (_, i) => M.videoClip(item(`c${i}.mp4`))) });
  const segs = doc.video.map((_, i) => `${'a'.repeat(40)}${i}.mp4`);
  const inline = joinArgs(doc, segs, [], [], 'out.mp4', false);
  assert.ok(inline.join(' ').length > 32000 - 20000, 'the inline graph is long');
  const args = joinArgs(doc, segs, [], [], 'out.mp4', false, 'graph.txt');
  assert.ok(args.includes('-/filter_complex') && !args.includes('-filter_complex') && !args.includes('-filter_complex_script'));
  const old = joinArgs(doc, segs, [], [], 'out.mp4', false, 'graph.txt', true);
  assert.ok(old.includes('-filter_complex_script') && !old.includes('-/filter_complex'));
  assert.ok(args.join(' ').length < 12000, 'short command line: ' + args.join(' ').length);
  assert.equal(joinGraph(doc, segs, [], []).graph, inline[inline.indexOf('-filter_complex') + 1]);
});

test('edit model: a source shorter than 0.2 s keeps its own length', () => {
  const d = M.sanitize({ name: 't', video: [M.videoClip(item('a.mp4', 0.1))] });
  assert.equal(d.video[0].len, 0.1);
  assert.equal(d.video[0].max, 0.1);
  const e = M.sanitize({ name: 't', video: [M.videoClip(item('a.mp4', 3))] });
  M.trim(e, e.video[0].id, 'r', -99, { ...e.video[0] });
  assert.equal(e.video[0].len, M.MIN_LEN, 'a longer source still stops at 0.2 s');
});

test('timeline ruler: minor ticks follow the zoom', () => {
  assert.deepEqual(rulerSteps(14), { step: 5, minor: 1 });
  const z = rulerSteps(200);
  assert.ok(z.step <= 0.5 && z.minor > 0 && z.minor < z.step);
  assert.ok(rulerSteps(60).minor * 60 >= 10);
});

test('real taps: hovering never picks, a press then click does', () => {
  let n = 0;
  const t = realTap(() => n++);
  t.onclick({ detail: 1 });            // a click with no press (pen hover): ignored
  assert.equal(n, 0);
  t.onpointerdown(); t.onclick({ detail: 1 });
  assert.equal(n, 1);
  t.onclick({ detail: 0 });            // keyboard
  assert.equal(n, 2);
  let m = 0;
  const hover = mouseOnly(() => m++);
  hover({ pointerType: 'pen' }); hover({ pointerType: 'touch' });
  assert.equal(m, 0);
  hover({ pointerType: 'mouse' });
  assert.equal(m, 1);
});
