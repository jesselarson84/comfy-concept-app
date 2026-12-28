// The project board's data (app/js/lib/board.js): kinds, "made from", the hand-offs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boardOf, kindOf, sourceOf, madeKinds, HANDOFFS, countOf, matchLength, SECTION_OF } from '../../app/js/lib/board.js';

const f = (filename) => ({ filename, subfolder: 'x', type: 'output' });
const pic = (id, o = {}) => ({ id, images: [f(`${id}.png`)], files: [], status: 'done', createdAt: 1, ...o });
const file = (id, ext, o = {}) => ({ id, images: [], files: [f(`${id}.${ext}`)], status: 'done', createdAt: 1, ...o });

test('a result has one kind; a 3D model with texture pictures is a model', () => {
  assert.equal(kindOf(pic('a')), 'image');
  assert.equal(kindOf(file('b', 'mp4')), 'video');
  assert.equal(kindOf(file('c', 'mp3')), 'audio');
  assert.equal(kindOf({ id: 'd', images: [f('t.png')], files: [f('m.glb')] }), '3d');
  assert.equal(kindOf(file('e', 'txt')), null);
  assert.equal(kindOf({ id: 'z', images: [], files: [] }), null);
  assert.deepEqual(Object.values(SECTION_OF), ['image', 'video', 'd3', 'music']);
});

test('the board holds one project, newest first, and knows what was made from what', () => {
  const entries = [
    pic('p1', { project: 'A', createdAt: 5 }), pic('p2', { project: 'A', createdAt: 9 }), pic('p3', { createdAt: 7 }),
    file('v1', 'mp4', { project: 'A', source: 'p1', createdAt: 6 }), file('m1', 'glb', { project: 'B', source: 'p1', createdAt: 8 }),
    file('s1', 'mp3', { project: 'A', source: 'v1' }), pic('up', { project: 'A', parent: { historyId: 'p2' } }),
    file('bad', 'mp4', { project: 'A', status: 'error' }), file('lost', 'mp4', { project: 'A', source: 'gone' }),
  ];
  const b = boardOf(entries, [{ id: 'e1', project: 'A' }, { id: 'e2', project: null }], 'A');
  assert.deepEqual(b.image.map((e) => e.id), ['p2', 'p1', 'up']);
  assert.deepEqual(b.video.map((e) => e.id), ['v1', 'lost']);
  assert.deepEqual(b['3d'], [], 'the model is in project B');
  assert.deepEqual(b.audio.map((e) => e.id), ['s1']);
  assert.deepEqual(b.edits.map((e) => e.id), ['e1']);
  assert.equal(b.total, 6);
  const p1 = entries[0];
  assert.deepEqual(b.made(p1).map((e) => e.id), ['m1', 'v1'], 'from any project, newest first');
  assert.deepEqual(madeKinds(b, p1), ['video', '3d']);
  assert.equal(b.from(entries[3]).id, 'p1');
  assert.equal(b.from(entries[5]).id, 'v1');
  assert.equal(b.from(entries[6]).id, 'p2', 'an action run on a picture counts too');
  assert.equal(b.from(entries[8]), null, 'its source is gone');
  assert.equal(sourceOf(p1), null);
  // what is in no project
  const none = boardOf(entries, [{ id: 'e2', project: null }], null);
  assert.deepEqual(none.image.map((e) => e.id), ['p3']);
  assert.deepEqual(none.edits.map((e) => e.id), ['e2']);
});

test('hand-offs: a picture goes to Video, 3D, Image and cover art; a clip to Music and the editor', () => {
  assert.deepEqual(HANDOFFS.image.map((x) => x.target), ['video', 'd3', 'image', 'cover']);
  assert.deepEqual(HANDOFFS.video.map((x) => x.target), ['music', 'editor']);
  assert.deepEqual(HANDOFFS.audio.map((x) => x.target), ['editor']);
  assert.deepEqual(HANDOFFS['3d'], []);
  for (const list of Object.values(HANDOFFS)) for (const x of list) assert.ok(x.act && x.label && x.sub && x.kind);
});

test('counts read like words, and a song length follows the clip inside the preset limits', () => {
  assert.equal(countOf(1, 'image'), '1 picture'); assert.equal(countOf(24, 'image'), '24 pictures');
  assert.equal(countOf(1, 'edit'), '1 edit'); assert.equal(countOf(2, '3d'), '2 models');
  assert.equal(matchLength(8.4, { min: 10, max: 240 }), 10);
  assert.equal(matchLength(42.6, { min: 10, max: 240 }), 43);
  assert.equal(matchLength(900, { min: 10, max: 240 }), 240);
  assert.equal(matchLength(0, { min: 10, max: 240 }), null);
  assert.equal(matchLength(NaN), null);
});
