// The video editor in the browser: the menu button, the Edit tab, a new edit,
// adding clips and music, split, undo, title, transition, export, the Files
// tile and Send to editor. Tablet landscape and portrait, and a phone.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startStack } from '../unit/helpers.js';
import { findFfmpeg } from '../../server/kidsafe.js';
import { launch, expandFiles } from './launch.js';

const ffmpeg = findFfmpeg({});
const hasFfmpeg = (() => { try { execFileSync(ffmpeg, ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const SHOTS = process.env.EDITOR_SHOTS || '';
let s, browser, out;

before(async () => {
  if (!hasFfmpeg) return;
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-ui-'));
  fs.mkdirSync(path.join(out, 'concept-app'));
  const ff = (...a) => execFileSync(ffmpeg, ['-v', 'error', '-y', ...a]);
  const at = (n) => path.join(out, 'concept-app', n);
  ff('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=5', '-f', 'lavfi', '-i', 'sine=f=440:d=5', '-shortest', '-pix_fmt', 'yuv420p', at('street.mp4'));
  ff('-f', 'lavfi', '-i', 'testsrc=s=640x360:r=24:d=4', '-pix_fmt', 'yuv420p', at('chase.mp4'));
  ff('-f', 'lavfi', '-i', 'sine=f=220:d=20', at('theme.wav'));
  s = await startStack({ outputDir: out, projects: true });
  for (const n of ['street.mp4', 'chase.mp4', 'theme.wav']) await s.app.history.add({ workflow: 'x', prompt: n, files: [{ filename: n, subfolder: 'concept-app', type: 'output' }], images: [], status: 'done' });
  browser = await launch();
});
after(async () => { await browser?.close(); await s?.close(); if (out) fs.rmSync(out, { recursive: true, force: true, maxRetries: 5 }); });

async function open(viewport) {
  const ctx = await browser.newContext({ viewport, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(s.base + '/');
  await page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 0 && window.conceptApp.current);
  const shot = async (name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
  return { ctx, page, errors, shot };
}
const clips = (page, row) => page.$$eval(`.ed-row.${row} .ed-clip`, (els) => els.length);

test('tablet landscape: make an edit, cut it, add music and a title, export', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 180000 }, async () => {
  const { ctx, page, errors, shot } = await open({ width: 1280, height: 800 });
  // the menu holds Nodes, LoRAs, Settings
  await page.click('#btn-menu');
  assert.deepEqual(await page.$$eval('.amenu [data-act]', (b) => b.map((x) => x.dataset.act)), ['nodes', 'loras', 'settings']);
  await shot('menu');
  await page.click('.amenu [data-act="loras"]');
  await page.waitForFunction(() => document.body.classList.contains('lora-on'));
  assert.equal(await page.getAttribute('#btn-menu', 'aria-label'), 'LoRAs');
  await page.click('#btn-menu'); // tapping it again goes back
  await page.waitForFunction(() => !document.body.classList.contains('lora-on'));

  await page.click('#btn-edit');
  await page.waitForSelector('.ed-home:not([hidden]) [data-act="new-edit"]');
  await page.click('[data-act="new-edit"]');
  await page.fill('input[aria-label="Edit name"]', 'Trailer');
  await page.click('[data-act="create-edit"]');
  await page.waitForSelector('.ed-media .ed-item');
  await page.selectOption('.ed-where', 'all');
  await page.waitForFunction(() => document.querySelectorAll('.ed-media .ed-item').length === 2);
  for (const n of ['street', 'chase']) {
    await page.click(`.ed-media [aria-label="Add ${n}"]`);
    await page.waitForFunction((x) => [...document.querySelectorAll('.ed-row.video .ed-clip')].some((c) => c.textContent.includes(x)), n, { timeout: 60000 });
  }
  await page.click('.ed-tabs [data-kind="audio"]');
  await page.click('.ed-media [aria-label="Add theme"]');
  await page.waitForSelector('.ed-row.music .ed-clip', { timeout: 60000 });
  await page.waitForFunction(() => !document.querySelector('.ed-clip.busy'), null, { timeout: 60000 });
  assert.equal(await page.$$eval('.ed-item.in-edit', (e) => e.length), 1);
  await shot('editor-landscape');

  // play moves the playhead
  await page.click('[data-act="play"]');
  await page.waitForFunction(() => Number(document.querySelector('.ed-time b').textContent.split(':')[1]) > 1.2, null, { timeout: 15000 });
  await shot('editor-playing');
  await page.click('[data-act="play"]');

  // swipe the timeline: it scrubs and rolls on
  const view = await page.locator('.ed-tl-view').boundingBox();
  const time = () => page.$eval('.ed-time b', (b) => { const [m, sec] = b.textContent.split(':'); return Number(m) * 60 + Number(sec); });
  await page.click('[data-act="prev"]'); await page.click('[data-act="prev"]');
  const y = view.y + 15;
  await page.mouse.move(view.x + view.width / 2, y); await page.mouse.down();
  for (let i = 1; i <= 6; i++) { await page.mouse.move(view.x + view.width / 2 - i * 25, y); await page.waitForTimeout(16); }
  await page.mouse.up();
  const atLift = await time();
  await page.waitForTimeout(900);
  assert.ok((await time()) > atLift, `rolls on after the swipe (${atLift} -> ${await time()})`);

  // split the clip under the playhead, undo, redo
  await page.click('[data-act="prev"]'); await page.click('[data-act="prev"]');
  await page.click('[data-act="next"]');
  await page.mouse.move(view.x + view.width / 2, y); await page.mouse.down();
  await page.mouse.move(view.x + view.width / 2 + 120, y, { steps: 4 }); await page.waitForTimeout(150); await page.mouse.up();
  assert.equal(await clips(page, 'video'), 2);
  await page.click('.ed-tools [data-act="split"]');
  await page.waitForFunction(() => document.querySelectorAll('.ed-row.video .ed-clip').length === 3);
  await page.click('[data-act="undo"]');
  assert.equal(await clips(page, 'video'), 2);
  await page.click('[data-act="redo"]');
  assert.equal(await clips(page, 'video'), 3);
  await page.click('[data-act="undo"]');

  // select, trim the end, delete the selection bar's buttons exist
  await page.click('[data-act="prev"]'); await page.click('[data-act="prev"]');
  await page.click('.ed-row.video .ed-clip >> nth=0', { position: { x: 20, y: 30 } });
  await page.waitForSelector('.ed-handle.r');
  const h = await page.locator('.ed-handle.r').boundingBox();
  const before_ = await page.textContent('.ed-sel small');
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2); await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 - 70, h.y + h.height / 2, { steps: 5 }); await page.mouse.up();
  assert.notEqual(await page.textContent('.ed-sel small'), before_);
  await shot('editor-selected');

  // tap on nothing deselects; then transition and title
  const empty = await page.locator('.ed-tl-view').boundingBox();
  await page.mouse.click(empty.x + 10, empty.y + 10);
  await page.click('.ed-row.video .ed-join');
  await page.click('.ed-sheet .htag[data-v="fade"]');
  await page.waitForSelector('.ed-join.on');
  await page.click('.sheet-scrim', { position: { x: 5, y: 5 } });
  await page.click('.ed-tools [data-act="text"]');
  await page.fill('textarea[aria-label="Title text"]', 'Night City');
  await page.click('[data-act="save-text"]');
  await page.waitForSelector('.ed-row.text .ed-clip');

  // saved on the PC
  await page.waitForFunction(() => /^Saved/.test(document.querySelector('.ed-saved').textContent), null, { timeout: 10000 });
  const saved = (await (await fetch(`${s.base}/api/editor/edits`)).json()).edits;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].clips, 2);
  assert.equal(saved[0].hasMusic, true);

  await page.click('[data-act="export"]');
  await page.waitForSelector('[data-act="start-export"]');
  await shot('export');
  await page.click('[data-act="start-export"]');
  await page.waitForSelector('[data-act="play-export"]', { timeout: 120000 });
  await page.click('[data-act="play-export"]');
  await page.waitForSelector('.video-player, .viewer:not([hidden])');
  await shot('exported');
  await page.goBack();

  await page.click('.ed-head [data-act="back"]');
  await page.waitForSelector('.ed-card');
  await shot('edit-tab');
  // Files shows the edit among its project's tiles
  await page.click('#btn-history');
  await page.waitForSelector('.history');
  await expandFiles(page);
  await page.waitForSelector('.thumb.is-edit');
  await shot('files');
  await page.click('.thumb.is-edit');
  await page.waitForSelector('.ed-row.video .ed-clip');
  await page.goBack();
  await page.waitForSelector('.ed-card');
  await page.click('#btn-edit');
  await page.waitForFunction(() => !document.body.classList.contains('edit-on'));
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const [name, viewport] of [['tablet portrait', { width: 800, height: 1280 }], ['phone', { width: 384, height: 832 }], ['phone sideways', { width: 832, height: 384 }]]) {
  test(`${name}: the editor fits, and media comes from a sheet`, { skip: !hasFfmpeg && 'no ffmpeg', timeout: 120000 }, async () => {
    const { ctx, page, errors, shot } = await open(viewport);
    await page.click('#btn-edit');
    await page.click('.ed-card-open');
    await page.waitForSelector('.ed-row.video .ed-clip');
    await page.waitForFunction(() => !document.querySelector('.ed-clip.busy'), null, { timeout: 60000 });
    await page.waitForTimeout(500);
    const boxes = await page.evaluate(() => ['.ed-head', '.ed-stage', '.ed-tl', '.ed-tools', '[data-act="export"]'].map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return { q, l: r.left, r: r.right, t: r.top, b: r.bottom, h: r.height }; }));
    for (const b of boxes) assert.ok(b.l >= -1 && b.r <= viewport.width + 1 && b.b <= viewport.height + 1 && b.h > 20, `${b.q} inside the screen ${JSON.stringify(b)}`);
    assert.ok(boxes[1].h >= 90, `preview has room (${boxes[1].h})`);
    await shot(`editor-${name.replace(/ /g, '-')}`);
    await page.click('.ed-tools [data-act="add-media"]');
    await page.waitForSelector('.ed-media-sheet .ed-item');
    await shot(`add-${name.replace(/ /g, '-')}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test('a result sends into the editor', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 120000 }, async () => {
  const { ctx, page, errors } = await open({ width: 800, height: 1280 });
  const made = (await (await fetch(`${s.base}/api/editor/edits`)).json()).edits.length;
  await page.click('#btn-history');
  await page.waitForSelector('.history');
  await expandFiles(page);
  await page.click('.thumb[data-file="street.mp4"]');
  await page.click('[data-act="more"] >> visible=true');
  await page.click('.amenu [data-act="editor"]');
  await page.click('[data-act="send-new"]');
  await page.waitForFunction(async (n) => (await (await fetch('/api/editor/edits')).json()).edits.length > n, made, { timeout: 60000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('leaving an open edit for Files and coming back shows the edits, not a blank page', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 60000 }, async () => {
  const { ctx, page, errors } = await open({ width: 800, height: 1280 });
  await page.click('#btn-edit');
  await page.click('.ed-card-open >> nth=0');
  await page.waitForSelector('.ed-head');
  await page.click('#btn-history');
  await page.waitForSelector('.history');
  await page.click('#btn-edit');
  await page.waitForSelector('.ed-card', { timeout: 10000 });
  await page.click('.ed-card-open >> nth=0'); // and it opens again
  await page.waitForSelector('.ed-head');
  await page.goBack();
  await page.waitForSelector('.ed-card', { timeout: 10000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});
