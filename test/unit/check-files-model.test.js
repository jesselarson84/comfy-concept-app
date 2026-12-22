// The edit model under many random edits: the PC (which arranges what it is sent once more) must
// see the same edit as the screen, and only the clip that is worked on may move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitOutputs } from '../../app/js/lib/outputs.js';
import * as M from '../../app/js/lib/edit-model.js';

const src = (n) => ({ h: 'h_1', name: n });
const clip = (id, start, len, more = {}) => ({ id, kind: 'video', src: src(`${id}.mp4`), track: 0, start, in: 1, len, max: 20, vol: 1, fi: 0, fo: 0, trans: null, ...more });
/** a 0-4, a 0.6 s crossfade, b 3.4-7.4, c 7.4-11.4 */
const three = (more = {}) => M.sanitize({ video: [clip('a', 0, 4, { trans: { type: 'fade', d: 0.6 } }), clip('b', 3.4, 4, more), clip('c', more.trans ? 6.8 : 7.4, 4)] });
const starts = (d) => Object.fromEntries(d.video.map((c) => [c.id, c.start]));
const drag = (d, id, edge, dt, from = { ...d.video.find((c) => c.id === id) }) => { M.trim(d, id, edge, dt, from); return M.sanitize(d); };
const same = (d, why) => assert.deepEqual(M.sanitize(JSON.parse(JSON.stringify(d))), d, why);

test('trim the right end inside a crossfade: it gets shorter, nothing else moves', () => {
  const d = drag(three(), 'a', 'r', -0.3);
  same(d);
  assert.deepEqual(starts(d), { a: 0, b: 3.4, c: 7.4 });
  assert.equal(d.video[0].len, 3.7);
  assert.deepEqual(d.video[0].trans, { type: 'fade', d: 0.3 });
  const cut = drag(three(), 'a', 'r', -0.58); // less than a transition is left: they touch
  assert.equal(cut.video[0].len, 3.4); assert.equal(cut.video[0].trans, null);
  assert.deepEqual(starts(cut), { a: 0, b: 3.4, c: 7.4 });
});

test('trim the left end after a crossfade: it gets shorter, nothing else moves', () => {
  const d = drag(three(), 'b', 'l', 0.1);
  same(d);
  assert.deepEqual(starts(d), { a: 0, b: 3.5, c: 7.4 });
  assert.deepEqual(d.video[0].trans, { type: 'fade', d: 0.5 });
  assert.equal(d.video[1].in, 1.1);
  assert.deepEqual(starts(drag(three(), 'b', 'l', 0.57)), { a: 0, b: 4, c: 7.4 });
  assert.deepEqual(starts(drag(three(), 'b', 'l', 1.5)), { a: 0, b: 4.9, c: 7.4 });
});

test('dragging an end away and back in one drag brings the crossfade back', () => {
  for (const [id, edge, away] of [['a', 'r', -2], ['b', 'l', 2]]) {
    const d = three(), was = structuredClone(d), from = { ...d.video.find((c) => c.id === id) };
    M.trim(d, id, edge, away, from); assert.equal(d.video[0].trans, null);
    M.trim(d, id, edge, 0, from);
    assert.deepEqual(M.sanitize(d), was);
  }
});

test('a clip never gets shorter than its other crossfade needs', () => {
  const d = drag(three(), 'b', 'r', -3.9);
  assert.equal(d.video[1].len, 1.2);
  assert.deepEqual(starts(d), { a: 0, b: 3.4, c: 7.4 });
});

test('split: not in or right beside a crossfade, and later clips stay', () => {
  for (const t of [3.7, 3.0]) { const d = three(), was = structuredClone(d); assert.equal(M.split(d, 'a', t), null); assert.deepEqual(d, was); }
  assert.equal(M.split(three(), 'b', 3.9), null);
  const d = three(), id = M.split(d, 'a', 1.5), e = M.sanitize(d);
  same(e);
  assert.deepEqual(starts(e), { a: 0, [id]: 1.5, b: 3.4, c: 7.4 });
  assert.deepEqual(e.video.map((c) => c.trans?.d ?? 0), [0, 0.6, 0, 0]);
});

test('a title is not split into pieces shorter than a title can be', () => {
  const d = M.sanitize({ text: [{ id: 't', start: 0, len: 1.2, text: 'Hi' }] });
  assert.equal(M.split(d, 't', 0.3), null);
  M.split(d, 't', 0.6);
  assert.deepEqual(M.sanitize(d).text.map((t) => [t.start, t.len]), [[0, 0.6], [0.6, 0.6]]);
});

test('fades fit in the clip, so the picture gets to full strength', () => {
  const d = M.sanitize({ video: [clip('a', 0, 1, { fi: 3, fo: 2 })], music: [{ id: 'm', src: src('m.wav'), start: 0, in: 0, len: 2, max: 9, fi: 0.5, fo: 9 }] });
  assert.deepEqual([d.video[0].fi, d.video[0].fo], [1, 0]);
  assert.ok(M.opacityAt(d, d.video[0], 0.999) > 0.99);
  assert.deepEqual([d.music[0].fi, d.music[0].fo], [0.5, 1.5]);
  assert.deepEqual(M.heard({ start: 3, len: 10, fi: 0, fo: 3 }, 4), { len: 1, fi: 0, fo: 1 });
  same(d);
});

test('many random edits: the PC sees what the screen shows, and only the clip worked on moves', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const r = (lo, hi) => lo + rnd() * (hi - lo), pick = (l) => l[Math.floor(rnd() * l.length)];
  const all = (d) => new Map([...d.video, ...d.music, ...d.text].map((c) => [c.id, c.start]));
  let did = 0;
  for (let run = 0; run < 150; run++) {
    let d = M.sanitize({ video: Array.from({ length: 5 }, () => M.videoClip({ h: 'h', name: 'v.mp4', kind: rnd() < 0.2 ? 'image' : 'video', dur: pick([0.08, 0.31, 1.2345, r(1, 9)]) })), music: [M.musicClip({ h: 'h', name: 'm.wav', dur: 12 }), { ...M.musicClip({ h: 'h', name: 'n.wav', dur: 3.33 }), start: 13 }], text: [{ id: 't', start: 1, len: 3, text: 'x' }] });
    same(d, 'new');
    for (let step = 0; step < 150; step++) {
      const list = [...d.video, ...d.video, ...d.music, ...d.text];
      if (!d.video.length || list.length > 40) break;
      const c = pick(list), was = all(d), op = pick(['trim', 'trim', 'trim', 'split', 'move', 'trans', 'trans', 'dup', 'del', 'fade']);
      let may = () => false; // which clips are allowed to move
      if (op === 'trim') {
        const edge = pick(['l', 'r']), from = { ...c };
        for (let k = 0; k < 3; k++) M.trim(d, c.id, edge, pick([r(-0.7, 0.7), r(-6, 6), r(-0.06, 0.06)]), from);
        may = (id) => id === c.id && edge === 'l';
      } else if (op === 'split') { if (!M.split(d, c.id, c.start + pick([r(0, c.len), r(0, 1), c.len - r(0, 1)]))) continue; } else if (op === 'move') { M.moveClip(d, c.id, Math.floor(r(0, 3)), r(0, 25)); may = (id) => id === c.id; } else if (op === 'dup') M.duplicate(d, c.id);
      else if (op === 'del') { if (rnd() < 0.6) continue; M.remove(d, c.id); } else if (op === 'fade') { if (c.src) { c.fi = r(0, 5); c.fo = r(0, 5); } } else {
        if (!M.setTransition(d, c.id, pick(['fade', 'black', null]), Math.round(r(2, 20)) / 10)) continue;
        may = (id) => { const x = d.video.find((y) => y.id === id); return x && x.track === c.track && x.start >= c.start && id !== c.id; };
      }
      const shown = M.sanitize(d), at = `run ${run} step ${step} ${op}`;
      same(shown, at);
      for (const [id, start] of all(shown)) if (was.has(id) && !may(id)) assert.ok(Math.abs(start - was.get(id)) < 0.0015, `${at}: ${id} moved from ${was.get(id)} to ${start}`);
      for (const x of shown.video) { const tr = M.transAfter(shown.video, shown.video.indexOf(x)), n = M.nextOnTrack(shown.video, x); assert.ok(!n || tr || x.start + x.len <= n.start + 0.002, `${at}: clips overlap without a transition`); assert.ok(x.fi + x.fo <= x.len + 0.001, at); }
      d = shown; did++;
    }
  }
  assert.ok(did > 5000, `${did} edits tried`);
});

test('a loaded video or picture (type input) is the source, not a result: it is never kept with the result', () => {
  const src = { filename: 'me.mp4', subfolder: 'clips', type: 'input' }, out = { filename: 'new.mp4', subfolder: 'concept-app', type: 'output' };
  const both = splitOutputs({ 70: { images: [src], animated: [true] }, 9: { images: [out], animated: [true] }, 6: { images: [{ filename: 'a.png', type: 'input' }] } });
  assert.deepEqual(both.files.map((f) => f.filename), ['new.mp4']); assert.deepEqual(both.images, []);
  assert.deepEqual(splitOutputs({ 70: { images: [src], animated: [true] } }), { images: [], files: [] }); // one live message of the load node
  assert.deepEqual(splitOutputs({ 2: { images: [{ filename: 't.png', type: 'temp' }] } }).images.length, 1); // a preview alone still counts
});
