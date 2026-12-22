// Files: what a result is made of, type filters, delete words, long titles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mainFile, resultParts, partCount, resultName } from '../../app/js/lib/outputs.js';
import { entryTypes, matches, statsOf } from '../../app/js/lib/history-filter.js';

const img = (n) => ({ filename: `${n}.png`, subfolder: 'concept-app', type: 'output' });
const glb = { filename: 't.glb', kind: '3d' }, wav = (n) => ({ filename: `${n}.wav`, kind: 'audio' });
const textured = { id: 't', prompt: 'old  boot\nwith laces', images: [img('base'), img('normal')], files: [glb], createdAt: 1, workflow: 'w' };

test('a result: the 3D model first, then its map pictures; stems in order; pictures first otherwise', () => {
  assert.equal(mainFile(textured), glb);
  assert.deepEqual(resultParts(textured).map((p) => (p.file || p.image).filename), ['t.glb', 'base.png', 'normal.png']);
  assert.deepEqual(resultParts({ images: [], files: [wav('vocals'), wav('drums')] }).map((p) => p.file.filename), ['vocals.wav', 'drums.wav']);
  const pic = { images: [img('a')], files: [wav('b')] };
  assert.equal(mainFile(pic), null);
  assert.deepEqual(resultParts(pic).map((p) => (p.file || p.image).filename), ['a.png', 'b.wav']);
  assert.equal(mainFile({}), null); assert.equal(partCount(undefined), 0);
});

test('tile names for a screen reader', () => {
  assert.equal(resultName(textured), '3D model, 3 files: old boot with laces');
  assert.equal(resultName({ images: [img('a')], files: [], prompt: 'x'.repeat(80), favorite: true }), `Picture: ${'x'.repeat(60)}, favorite`);
  assert.equal(resultName({ images: [], files: [wav('song')] }), 'Audio: song.wav');
});

test('the type filter and the counts know every type in a result', () => {
  assert.deepEqual(entryTypes(textured), ['image', '3d']);
  for (const t of ['image', '3d']) assert.ok(matches(textured, { types: new Set([t]) }), t);
  assert.ok(!matches(textured, { types: new Set(['video']) }));
  assert.ok(matches(textured, { q: '3d' }));
  const s = statsOf([textured]);
  assert.deepEqual([s.total, s.byType], [1, { image: 1, '3d': 1 }]);
});

test('a long title gets smaller instead of losing words', async () => {
  const { fit } = await import('../../app/js/ui/editor/title-draw.js');
  // every letter is 0.6 of the font size wide
  const g = { font: '', measureText(t) { return { width: t.length * 0.6 * Number(/(\d+)px/.exec(this.font)[1]) }; } };
  const short = fit(g, 'Hello there', 1000, 100);
  assert.deepEqual(short, { lines: ['Hello there'], size: 100 });
  const text = Array.from({ length: 21 }, (_, i) => `word${i}`).join(' '); // seven lines at full size
  const long = fit(g, text, 1000, 100);
  assert.ok(long.size < 100 && long.size >= 50, String(long.size));
  assert.ok(long.lines.length <= 5);
  assert.equal(long.lines.join(' '), text);
  const cut = fit(g, Array.from({ length: 60 }, () => 'abcdefgh').join(' '), 1000, 100);
  assert.equal(cut.lines.length, 5); assert.equal(cut.size, 50); assert.match(cut.lines[4], /…$/);
});
