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
  // the rail: LoRAs is a page of Image, Create goes back to the form
  assert.deepEqual(await page.$$eval('#rail #pages [data-page]', (b) => b.map((x) => x.dataset.page)), ['create', 'library', 'loras']);
  await shot('rail');
  await page.click('#nav-loras');
  await page.waitForFunction(() => document.body.classList.contains('lora-on'));
  assert.equal(await page.textContent('#page-title'), 'LoRAs');
  await page.click('#nav-create');
  await page.waitForFunction(() => !document.body.classList.contains('lora-on'));

  // Settings is a page like the others: the button takes its icon, Back leaves it
  await page.click('#rail #btn-settings');
  await page.waitForSelector('#settings-host .settings-sheet');
  assert.equal(await page.textContent('#page-title'), 'Settings');
  assert.equal(await page.isVisible('#panel'), false);
  await shot('settings');
  await page.goBack();
  await page.waitForSelector('.settings-sheet', { state: 'detached' });
  assert.equal(await page.isVisible('#panel'), true);

  await page.click('#sec-video'); await page.click('#nav-editor');
  await page.waitForSelector('.ed-home:not([hidden]) [data-act="new-edit"]');
  await page.click('[data-act="new-edit"]');
  await page.fill('input[aria-label="Edit name"]', 'Trailer');
  await page.click('[data-act="create-edit"]');
  await page.waitForSelector('.ed-media .ed-item');
  for (const where of ['Unsorted', 'All files']) { // the list closes on a pick
    await page.click('.ed-where .dd-btn');
    await page.locator('.dd-pop:not([hidden]) .dd-opt', { hasText: where }).click();
    await page.waitForFunction((w) => !document.querySelector('.dd-pop:not([hidden])') && document.querySelector('.ed-where .dd-text')?.textContent === w, where);
  }
  await page.waitForFunction(() => document.querySelectorAll('.ed-media .ed-item').length === 2);
  // several at once: tap them, then Import
  await page.click('.ed-media [aria-label="Select street"]');
  await page.click('.ed-media [aria-label="Select chase"]');
  assert.deepEqual(await page.$$eval('.ed-media .ed-item.picked .ed-num', (n) => n.map((x) => x.textContent).sort()), ['1', '2']);
  await shot('picked');
  assert.equal(await page.textContent('.ed-media [data-act="import"]'), 'Import 2');
  await page.click('.ed-media [data-act="import"]');
  await page.waitForFunction(() => document.querySelectorAll('.ed-row.video .ed-clip').length === 2, null, { timeout: 60000 });
  const names = await page.$$eval('.ed-row.video .ed-clip-name', (e) => e.map((x) => x.textContent.split(' ')[0]));
  assert.deepEqual(names, ['street', 'chase'], 'in the order picked');
  await page.click('.ed-tabs [data-kind="audio"]');
  await page.click('.ed-media [aria-label="Select theme"]');
  await page.click('.ed-media [data-act="import"]');
  await page.waitForSelector('.ed-row.music .ed-clip', { timeout: 60000 });
  await page.waitForFunction(() => !document.querySelector('.ed-clip.busy'), null, { timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll('.ed-item.in-edit').length === 1);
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

  // select, trim the end
  const widths = () => page.$$eval('.ed-row.video .ed-clip', (e) => e.map((x) => Math.round(x.getBoundingClientRect().width)));
  await page.click('[data-act="prev"]'); await page.click('[data-act="prev"]');
  await page.click('.ed-row.video:not(.empty) .ed-clip >> nth=0', { position: { x: 20, y: 30 } });
  await page.waitForSelector('.ed-handle.r');
  const h = await page.locator('.ed-handle.r').boundingBox();
  const before_ = await widths();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2); await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 - 70, h.y + h.height / 2, { steps: 5 }); await page.mouse.up();
  assert.ok((await widths())[0] < before_[0]);
  await shot('editor-selected');
  await page.click('[data-act="undo"]');

  // tap on nothing deselects; then transition and title
  const empty = await page.locator('.ed-tl-view').boundingBox();
  await page.mouse.click(empty.x + 10, empty.y + 10);
  await page.click('.ed-row.video .ed-join'); // the tap's own click must not shut the sheet
  await page.waitForTimeout(500);
  assert.equal(await page.isVisible('.ed-sheet'), true);
  assert.equal(await page.isDisabled('.ed-sheet input[type="range"]'), true, 'no length for a cut');
  // Back closes the sheet, not the editor
  await page.goBack();
  await page.waitForSelector('.ed-sheet', { state: 'detached' });
  assert.equal(await page.isVisible('.ed-tl'), true);
  await page.click('.ed-row.video .ed-join');
  await page.click('.ed-sheet .htag[data-v="fade"]');
  await page.waitForSelector('.ed-join.on');
  await page.click('.sheet-scrim', { position: { x: 5, y: 5 } });
  await page.click('.ed-tools [data-act="text"]');
  await page.fill('textarea[aria-label="Title text"]', 'Night City');
  await page.click('[data-act="save-text"]');
  await page.waitForSelector('.ed-row.text .ed-clip');

  // frame shape drops down under its button
  await page.click('[data-act="shape"]');
  const btnBox = await page.locator('[data-act="shape"]').boundingBox(), drop = await page.locator('.ed-drop').boundingBox();
  assert.ok(drop.y >= btnBox.y + btnBox.height && drop.y < btnBox.y + btnBox.height + 12, `under the button (${drop.y})`);
  await shot('shape');
  await page.click('.sheet-scrim', { position: { x: 5, y: 700 } });
  await page.waitForSelector('.ed-drop', { state: 'detached' });

  // full screen and back
  await page.click('[data-act="fullscreen"]');
  const full = await page.locator('.ed-preview.ed-full').boundingBox();
  assert.ok(full.width >= 1279 && full.height >= 799);
  await shot('fullscreen');
  await page.goBack();
  await page.waitForFunction(() => !document.querySelector('.ed-full'));
  assert.equal(await page.isVisible('.ed-tl'), true);

  // move the second clip to the right (a gap) and up to the empty track
  const boxOf = (n) => page.locator('.ed-row.video .ed-clip', { hasText: n }).boundingBox();
  const drag = async (n, dx, dy) => {
    const b = await boxOf(n);
    const x = b.x + 60, y0 = b.y + b.height / 2; // right of the + at the join
    await page.mouse.move(x, y0); await page.mouse.down();
    await page.waitForTimeout(450);
    await page.mouse.move(x + dx, y0 + dy, { steps: 6 }); await page.mouse.up();
  };
  await page.click('.ed-tl-zoom [aria-label="Zoom out"]');
  const a0 = await boxOf('chase');
  await drag('chase', 120, 0);
  const a1 = await boxOf('chase'), street = await boxOf('street');
  assert.ok(a1.x - (street.x + street.width) > 20, `a gap stays ${JSON.stringify([a0, a1, street])}`);
  await shot('gap');
  await drag('chase', -200, -(a0.height / 2 + 16));
  assert.equal(await page.$$eval('.ed-row.video:not(.empty)', (r) => r.length), 2, 'on the upper track');
  assert.equal(await page.$$eval('.ed-row.video', (r) => r.length), 3, 'with an empty one above');
  await shot('two-tracks');
  await page.click('[data-act="undo"]');
  await page.click('[data-act="undo"]');
  assert.equal(await page.$$eval('.ed-row.video:not(.empty)', (r) => r.length), 1);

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
  // Batch 42: Files never shows edit projects (they only show on the Edit page)
  await page.click('#nav-library');
  await page.waitForSelector('.history');
  await expandFiles(page);
  assert.equal(await page.locator('.thumb.is-edit').count(), 0);
  await shot('files');
  // Files took over the Edit tab's Back entry (sections swap, they don't stack), so tap Edit to go back to it
  await page.click('#sec-video'); await page.click('#nav-editor');
  await page.waitForSelector('.ed-card');
  await page.click('#nav-create'); // Create leaves the editor page
  await page.waitForFunction(() => !document.body.classList.contains('edit-on'));
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const [name, viewport] of [['tablet portrait', { width: 800, height: 1280 }], ['phone', { width: 384, height: 832 }], ['phone sideways', { width: 832, height: 384 }]]) {
  test(`${name}: the editor fits, and media comes from a sheet`, { skip: !hasFfmpeg && 'no ffmpeg', timeout: 120000 }, async () => {
    const { ctx, page, errors, shot } = await open(viewport);
    await page.click('#sec-video'); await page.click('#nav-editor');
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
  await page.click('#sec-video'); // clips are in the Video section's library
  await page.click('#nav-library');
  assert.equal(await page.textContent('#page-title'), 'Library');
  await page.waitForSelector('.history');
  await expandFiles(page);
  await page.click('.thumb[data-file="street.mp4"]');
  await page.click('[data-act="more"] >> visible=true');
  await page.click('.amenu [data-act="editor"]');
  await page.click('[data-act="send-new"]');
  await page.waitForFunction(async (n) => (await (await fetch('/api/editor/edits')).json()).edits.length > n, made, { timeout: 60000 });
  await page.waitForFunction(() => /^Added to ".*" \(0:05\)$/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 10000 });
  // batch 43: added to an edit that has a clip: the new length (it used to show the old one)
  const id = (await (await fetch(`${s.base}/api/editor/edits`)).json()).edits.find((e) => e.name === 'street.mp4')?.id;
  assert.ok(id);
  await page.click('[data-act="more"] >> visible=true');
  await page.click('.amenu [data-act="editor"]');
  await page.click(`[data-send="${id}"]`);
  await page.waitForFunction(() => /^Added to ".*" \(0:10\)$/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 30000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('leaving an open edit for Files and coming back shows the edits, not a blank page', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 60000 }, async () => {
  const { ctx, page, errors } = await open({ width: 800, height: 1280 });
  await page.click('#sec-video'); await page.click('#nav-editor');
  await page.click('.ed-card-open >> nth=0');
  await page.waitForSelector('.ed-head');
  await page.click('#nav-library');
  await page.waitForSelector('.history');
  await page.click('#sec-video'); await page.click('#nav-editor');
  await page.waitForSelector('.ed-card', { timeout: 10000 });
  await page.click('.ed-card-open >> nth=0'); // and it opens again
  await page.waitForSelector('.ed-head');
  await page.goBack();
  await page.waitForSelector('.ed-card', { timeout: 10000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: the frame shape menu is all on screen; Back closes a sheet that replaced another in one press', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 60000 }, async () => {
  // batch 43
  const viewport = { width: 360, height: 780 };
  const { ctx, page, errors } = await open(viewport);
  await page.click('#sec-video'); await page.click('#nav-editor');
  await page.click('.ed-card-open >> nth=0');
  await page.waitForSelector('.ed-head');
  await page.click('.ed-head [data-act="shape"]');
  await page.waitForSelector('.ed-drop .ar-opt');
  const opts = await page.$$eval('.ed-drop .ar-opt', (bs) => bs.map((b) => { const r = b.getBoundingClientRect(); return { t: b.textContent, l: r.left, r: r.right, b: r.bottom }; }));
  assert.equal(opts.length, 8);
  for (const o of opts) assert.ok(o.l >= 0 && o.r <= viewport.width && o.b <= viewport.height, `${o.t} on screen ${JSON.stringify(o)}`);
  await page.goBack();
  await page.waitForSelector('.ed-drop', { state: 'detached' });
  // the name sheet, then the shape menu straight over it (one sheet replaces the other)
  await page.click('.ed-head [data-act="rename"]');
  await page.waitForSelector('.sheet .sheet-input');
  await page.evaluate(() => document.querySelector('.ed-head [data-act="shape"]').click());
  await page.waitForSelector('.ed-drop .ar-opt');
  assert.equal(await page.locator('.sheet').count(), 1);
  await page.goBack();
  await page.waitForSelector('.sheet', { state: 'detached', timeout: 3000 });
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.ed-head').count(), 1, 'the editor stays open');
  await page.goBack(); // the next Back leaves the editor
  await page.waitForSelector('.ed-card', { timeout: 5000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});
