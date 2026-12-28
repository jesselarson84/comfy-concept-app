// The big song player (COMFY-634): the lyrics card's blocks, the colours from the cover, and lyrics read from the file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lyricBlocks } from '../../app/js/lib/songs.js';
import { mainHue, paletteOf, onWhite, hsl, GRAY } from '../../app/js/lib/cover-colors.js';
import { createMusic } from '../../server/music.js';

test('lyrics: a block per [Verse] line or empty line; none for an instrumental', () => {
  assert.deepEqual(lyricBlocks('[Verse 1]\nOne\n two \n\n[Chorus]\nThree\n\nFour'), [
    { head: 'Verse 1', lines: ['One', 'two'] }, { head: 'Chorus', lines: ['Three'] }, { head: '', lines: ['Four'] }]);
  assert.deepEqual(lyricBlocks('[Intro]\n[Verse]\r\nHi'), [{ head: 'Verse', lines: ['Hi'] }]);
  for (const x of ['[instrumental]', '', null, undefined]) assert.deepEqual(lyricBlocks(x), []);
});

test('the colours follow the cover\'s hue and white text can be read on all of them', () => {
  const px = (...cs) => new Uint8ClampedArray(cs.flatMap((c) => [...c, 255]));
  for (const h of [0, 45, 60, 120, 180, 240, 300, 355]) {
    const m = mainHue(px(hsl(h, 0.9, 0.5), hsl(h, 0.7, 0.6), [250, 250, 250], [5, 5, 5]));
    const d = Math.abs(m.h - h); assert.ok(Math.min(d, 360 - d) < 3, `${h} -> ${m.h}`);
    const p = paletteOf(m);
    for (const k of ['top', 'mid', 'end', 'card']) assert.ok(onWhite(p[k]) >= 4.5, `${h} ${k} ${onWhite(p[k])}`);
  }
  assert.equal(mainHue(px([128, 128, 128], [20, 20, 20])).s, 0);
  assert.deepEqual(paletteOf({ h: 200, s: 0 }), GRAY);
});

test('lyrics in the file are kept whole; ones cut short by an older version are read once more', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-words-')), out = path.join(dir, 'out');
  fs.mkdirSync(path.join(out, 'x'), { recursive: true });
  const f = (n) => ({ filename: n, subfolder: 'x', type: 'output' }), long = '[Verse]\n' + 'la la la '.repeat(150).trim();
  const dur = {};
  for (const [n, lyrics] of [['long.mp3', long.slice(0, 400)], ['short.mp3', 'hi']]) { fs.writeFileSync(path.join(out, 'x', n), 'x'); dur[`x/${n}`] = { sec: 9, mtime: 1, t: 1, lyrics }; }
  fs.writeFileSync(path.join(dir, 'music.json'), JSON.stringify({ version: 1, plays: {}, dur }));
  const calls = [];
  const m = createMusic({ dataDir: dir, outputDirOf: async () => out, run: async (c, a) => { calls.push(path.basename(a.at(-1))); return JSON.stringify({ format: { duration: '9', tags: { PROMPT: JSON.stringify({ 1: { inputs: { tags: 'pop', lyrics: long } } }) } } }); } });
  for (let i = 0; i < 2; i++) { m.kick([f('long.mp3'), f('short.mp3')]); await m.settled(); }
  assert.deepEqual(calls, ['long.mp3']);
  assert.equal(m.info(f('long.mp3')).saved.lyrics, long);
});
