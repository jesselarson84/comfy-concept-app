// Audio and video in Files can be deleted on a phone: long-press to select then the trash,
// and (new) Delete in the audio / video player's ⋮ menu, like the picture viewer has.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startStack } from '../unit/helpers.js';
import { launch, menuAct } from './launch.js';

let s, browser, page, outDir;
const errors = [];
const sub = 'concept-app';
const put = (name) => { fs.writeFileSync(path.join(outDir, sub, name), Buffer.alloc(64, 1)); };
before(async () => {
  outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-dav-'));
  fs.mkdirSync(path.join(outDir, sub));
  s = await startStack({ stepMs: 20, folderWorkflows: false, outputDir: outDir });
  for (const [name, kind, prompt] of [['song_00001.mp3', 'audio', 'a song'], ['clip_00001_.mp4', 'video', 'a clip'], ['song_00002.mp3', 'audio', 'tune two'], ['clip_00002_.mp4', 'video', 'clip two']]) {
    put(name);
    await s.app.history.add({ workflow: 'ai:z-image-turbo', prompt, images: [], files: [{ filename: name, subfolder: sub, type: 'output', kind }] });
  }
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, hasTouch: true, isMobile: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
  await page.click('#btn-history');
  await page.click('.history-session.unsorted h3');
  await page.waitForSelector('.thumb.is-file');
});
after(async () => { await browser?.close(); await s?.close(); });

const gone = (name) => !fs.existsSync(path.join(outDir, sub, name));

test('audio player ⋮ has Delete: confirm, file gone from the PC, the player closes, the tile leaves Files', async () => {
  await page.click('.thumb.is-file[data-file="song_00001.mp3"]');
  await menuAct(page, '.audio-player', 'delete');
  assert.match(await page.textContent('.confirm p'), /Delete this audio from the PC/);
  await page.click('.confirm [data-act="confirm"]');
  await page.waitForFunction(() => !document.querySelector('.thumb.is-file[data-file="song_00001.mp3"]'));
  assert.ok(gone('song_00001.mp3'));
  await page.waitForSelector('.audio-player', { state: 'hidden' });
});

test('video player ⋮ has Delete too', async () => {
  await page.click('.thumb.is-file[data-file="clip_00001_.mp4"]');
  await menuAct(page, '.video-player', 'delete');
  assert.match(await page.textContent('.confirm p'), /Delete this video from the PC/);
  await page.click('.confirm [data-act="confirm"]');
  await page.waitForFunction(() => !document.querySelector('.thumb.is-file[data-file="clip_00001_.mp4"]'));
  assert.ok(gone('clip_00001_.mp4'));
  await page.waitForSelector('.video-player', { state: 'hidden' });
});

test('touch: long-press an audio tile, tap a video tile, trash deletes both', async () => {
  await page.waitForTimeout(600); // the confirm dialog's tap shield (item 210) is gone by now
  const box = await page.locator('.thumb.is-file[data-file="song_00002.mp3"]').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const pt = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
  await page.waitForTimeout(700);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForSelector('.history.selecting');
  await page.tap('.thumb.is-file[data-file="clip_00002_.mp4"]');
  assert.equal(await page.textContent('.sel-count'), '2');
  await page.click('.sel-bar [data-act="delete"]');
  await page.click('.confirm [data-act="confirm"]');
  await page.waitForFunction(() => !document.querySelector('.thumb.is-file'));
  assert.ok(gone('song_00002.mp3') && gone('clip_00002_.mp4'));
  assert.deepEqual(errors, []);
});
