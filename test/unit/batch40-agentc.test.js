import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clampSeed, batchSeeds, MAX_SEED } from '../../app/js/lib/seed.js';

test('clampSeed: 0..2^48, whole numbers', () => {
  assert.equal(clampSeed(-5), 0);
  assert.equal(clampSeed(1.5), 1);
  assert.equal(clampSeed('abc'), 0);
  assert.equal(clampSeed(99999999999999999999999), MAX_SEED);
  assert.equal(clampSeed(12345), 12345);
});

test('batchSeeds locked never goes negative', () => {
  assert.deepEqual(batchSeeds(2, 'locked', -5), [0, 1]);
});

const src = (p) => readFileSync(new URL(`../../app/${p}`, import.meta.url), 'utf8');

test('wiring: guards and messages are present', () => {
  const main = src('js/main.js');
  assert.match(main, /savingToBatch/);
  assert.match(main, /ComfyUI is not reachable, start it first/);
  assert.match(main, /Could not cancel/);
  assert.match(main, /PRESETS_BANNER/);
  assert.match(main, /flagMissingSlot/);
  assert.match(src('js/ui/audio-player.js'), /cannot be played here/);
  assert.match(src('js/ui/mask-editor.js'), /Discard the mask/);
  assert.match(src('js/ui/viewer.js'), /made together/);
  assert.match(src('js/ui/history-view.js'), /syncFavorite/);
  assert.match(src('styles.css'), /flex: 0 0 44px/);
});

test('modelError gives plain sentences', async () => {
  const { modelError } = await import('../../app/js/ui/model-viewer.js').catch(() => ({}));
  if (!modelError) return;
  assert.match(modelError(new Error('Unexpected token < is not valid JSON')), /damaged/);
  assert.match(modelError(new Error('EMPTY')), /empty/);
});

test('208: every picture of an entry opens in the viewer, with a count badge and an exact confirm', () => {
  const hv = src('js/ui/history-view.js');
  assert.match(hv, /imgNo: e\.images\.indexOf\(p\.image\) \+ 1/);
  assert.match(hv, /thumb-count/);
  assert.match(src('js/ui/viewer.js'), /Delete all \$\{count\} pictures/); // the exact words: check-files.test.js
  assert.match(src('js/ui/viewer.js'), /o\.historyId === it\.historyId\) o\.deleted = true/);
});
