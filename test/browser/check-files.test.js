// Files: every file of a result can be opened, stars and names on all tiles, thousands of results,
// a PC that does not answer; the 3D viewer at rest; the editor's music, split and export notes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { startStack, pngBytes } from '../unit/helpers.js';
import { makeGlb } from '../fixtures/media.js';
import { findFfmpeg } from '../../server/kidsafe.js';
import { allFiles, launch, menuAct } from './launch.js';

const ffmpeg = findFfmpeg({});
const hasFfmpeg = (() => { try { execFileSync(ffmpeg, ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const sub = 'concept-app';
let s, browser, out;
const errors = [];
const ref = (filename, kind) => ({ filename, subfolder: sub, type: 'output', ...(kind ? { kind } : {}) });
const put = (name, data) => { fs.writeFileSync(path.join(out, sub, name), data); s.mock.files.set(`output/${sub}/${name}`, data); };
const add = (e) => s.app.history.add({ workflow: 'ai:z-image-turbo', images: [], files: [], ...e });
const STEMS = ['vocals', 'instrumental', 'drums', 'bass', 'other'];

before(async () => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-cf-'));
  fs.mkdirSync(path.join(out, sub));
  s = await startStack({ stepMs: 20, folderWorkflows: false, projects: true, outputDir: out });
  browser = await launch();
});
after(async () => { await browser?.close(); await s?.close(); fs.rmSync(out, { recursive: true, force: true, maxRetries: 5 }); });

async function open({ files = true, viewport = { width: 412, height: 860 }, init } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  if (init) await page.addInitScript(init);
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
  if (files) { await allFiles(page); await page.click('.history-session.unsorted h3'); await page.waitForSelector('.history .thumb[data-id]'); }
  return page;
}
const toast = (page, re) => page.waitForFunction((r) => { const t = document.querySelector('#toast'); return t?.classList.contains('show') && new RegExp(r).test(t.textContent); }, re, { timeout: 15000 });

let pic, stems, boot;
test('stems: a badge with 5, Next steps through all five and then the next result; Delete says 5 files', async () => {
  put('p.png', pngBytes()); for (const n of STEMS) put(`${n}.wav`, Buffer.alloc(64, 1));
  put('late.mp3', Buffer.alloc(64, 1));
  await add({ prompt: 'late song', files: [ref('late.mp3', 'audio')] });
  stems = await add({ prompt: 'my song', files: STEMS.map((n) => ref(`${n}.wav`, 'audio')) });
  pic = await add({ prompt: 'robot in rain', images: [ref('p.png')] });
  const page = await open();
  const tile = `.history .thumb[data-id="${stems.id}"]`;
  assert.equal(await page.textContent(`${tile} .thumb-count`), '5');
  assert.equal(await page.getAttribute(tile, 'aria-label'), 'Audio, 5 files: my song');
  assert.equal(await page.getAttribute(`.history .thumb[data-id="${pic.id}"]`, 'aria-label'), 'Picture: robot in rain');
  await page.click(tile);
  const seen = [];
  for (let i = 0; i < 6; i++) {
    seen.push(await page.textContent('.audio-player .ap-file'));
    if (i < 5) { await page.keyboard.press('ArrowRight'); await page.waitForFunction((was) => document.querySelector('.audio-player .ap-file').textContent !== was, seen[i]); }
  }
  assert.deepEqual(seen, [...STEMS.map((n) => `${n}.wav`), 'late.mp3']);
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.querySelector('.audio-player .ap-file').textContent === 'other.wav');
  await menuAct(page, '.audio-player', 'delete');
  assert.match(await page.textContent('.confirm p'), /Delete all 5 files of this result/);
  await page.click('.confirm [data-act="cancel"]');
  // Favorite in the player: the star is on the tile, and still there after a reload
  await page.waitForTimeout(500); // the confirm's tap shield
  await menuAct(page, '.audio-player', 'favorite');
  await toast(page, 'Added to Favorites');
  await page.keyboard.press('Escape');
  await page.waitForSelector(`${tile} .thumb-fav`);
  assert.equal(await page.textContent(`${tile} .thumb-label`), 'Audio');
  assert.match(await page.getAttribute(tile, 'aria-label'), /, favorite$/);
  await page.evaluate(() => window.conceptApp.historyView.load());
  await page.waitForSelector(`${tile} .thumb-fav`);
  // the selection's Delete counts files too
  await page.evaluate((id) => { const v = window.conceptApp.historyView; v.startSelect(id); v.confirmDelete(); }, stems.id);
  assert.match(await page.textContent('.confirm p'), /Delete 1 item \(5 files\) from the PC/);
  await page.click('.confirm [data-act="confirm"]');
  await page.waitForSelector(tile, { state: 'detached' });
  assert.deepEqual(STEMS.filter((n) => fs.existsSync(path.join(out, sub, `${n}.wav`))), []);
  await page.context().close();
});

test('a textured 3D model opens as 3D, its map pictures are next to it, and the 3D filter finds it', async () => {
  put('t.glb', makeGlb()); put('m1.png', pngBytes()); put('m2.png', pngBytes());
  boot = await add({ prompt: 'boot', images: [ref('m1.png'), ref('m2.png')], files: [ref('t.glb', '3d')] });
  const page = await open();
  const tile = `.history .thumb[data-id="${boot.id}"]`;
  assert.equal(await page.textContent(`${tile} .thumb-label`), '3D');
  await page.click(tile);
  await page.waitForFunction(() => window.conceptApp.modelViewer.state === 'ready');
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('.viewer:not([hidden])');
  assert.match(await page.textContent('.viewer-counter'), /^1 \/ 2/);
  await page.evaluate(() => { window.conceptApp.viewer.remove(); });
  assert.match(await page.textContent('.confirm p'), /picture 1 of 2 made together\. Delete all 2 pictures and the other file made with them/);
  await page.click('.confirm [data-act="cancel"]');
  await page.keyboard.press('ArrowLeft'); // back over the edge to the model
  await page.waitForFunction(() => window.conceptApp.modelViewer.state === 'ready' && document.querySelector('.viewer').hidden);
  await page.keyboard.press('Escape');
  await page.evaluate(() => { const v = window.conceptApp.historyView; v.filter.types = new Set(['3d']); v.render(); });
  assert.deepEqual(await page.$$eval('.history .thumb[data-id]', (t) => t.map((x) => x.dataset.id)), [boot.id]);
  const n = await page.evaluate((id) => { const v = window.conceptApp.historyView; v.startSelect(id); return v.selectedFiles().length; }, boot.id);
  assert.equal(n, 3);
  await page.context().close();
});

test('an open 3D model draws only while something changes', async () => {
  const page = await open();
  await page.click(`.history .thumb[data-id="${boot.id}"]`);
  await page.waitForFunction(() => window.conceptApp.modelViewer.state === 'ready');
  const frames = () => page.evaluate(() => window.conceptApp.modelViewer.renderer.info.render.frame);
  await page.waitForTimeout(800);
  const rest = await frames();
  assert.ok(rest > 0, 'drawn');
  await page.waitForTimeout(1500);
  assert.equal(await frames(), rest, 'nothing drawn at rest');
  const box = await page.locator('.model-viewer canvas').boundingBox();
  await page.mouse.move(box.x + 100, box.y + 200); await page.mouse.down(); await page.mouse.move(box.x + 220, box.y + 230, { steps: 6 }); await page.mouse.up();
  await page.waitForTimeout(100);
  const moved = await frames();
  assert.ok(moved > rest + 2, `drag draws: ${moved - rest}`);
  await page.waitForTimeout(2500);
  const still = await frames(); await page.waitForTimeout(700);
  assert.equal(await frames(), still, 'glides out, then stops');
  await page.click('.model-viewer .mv-modes button[data-mode="wireframe"]'); await page.waitForTimeout(300);
  assert.ok((await frames()) > still, 'another look is drawn');
  await page.context().close();
});

test('This session: a result with several files opens all of them', async () => {
  const page = await open({ files: false });
  await page.evaluate(({ a, b }) => {
    const q = window.conceptApp.queue, base = { progress: 1, status: 'done', image: null, extraImages: [], meta: { prompt: 'x' }, favorite: false, at: Date.now() };
    q.items.push({ ...base, key: 'k1', historyId: 'h1', files: a }, { ...base, key: 'k2', historyId: 'h2', files: b }); q.dispatchEvent(new Event('change'));
  }, { a: [ref('late.mp3', 'audio')], b: [ref('one.wav', 'audio'), ref('two.wav', 'audio')] });
  await page.waitForSelector('#thumbs .thumb[data-key="k2"] .thumb-count');
  assert.equal(await page.getAttribute('#thumbs .thumb[data-key="k2"]', 'aria-label'), 'Audio, 2 files: x');
  await page.click('#thumbs .thumb[data-key="k2"]');
  assert.equal(await page.textContent('.audio-player .ap-file'), 'one.wav');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('.audio-player .ap-file').textContent === 'two.wav');
  await menuAct(page, '.audio-player', 'delete');
  assert.match(await page.textContent('.confirm p'), /all 2 files/);
  await page.context().close();
});

test('the PC does not answer: a drawn list stays, a first open can be tried again', async () => {
  const page = await open();
  const n = await page.$$eval('.history .thumb[data-id]', (t) => t.length);
  await page.route('**/api/history', (r) => r.abort());
  await page.evaluate(() => { window.conceptApp.historyView.load(); });
  await toast(page, 'The PC did not answer. This list may be out of date.');
  assert.equal(await page.$$eval('.history .thumb[data-id]', (t) => t.length), n);
  await page.context().close();
  const fresh = await open({ files: false });
  await fresh.route('**/api/history', (r) => r.abort());
  await allFiles(fresh);
  await fresh.waitForSelector('.history [data-act="try-again"]');
  assert.match(await fresh.textContent('.history-list'), /^The PC did not answer\./);
  await fresh.unroute('**/api/history');
  await fresh.click('.history [data-act="try-again"]');
  await fresh.waitForSelector('.history-session');
  await fresh.context().close();
});

test('Android share: 51 files say so, 50 go through', async () => {
  const page = await open({ init: () => { window.shared = []; window.AndroidBridge = { shareImages: (j) => window.shared.push(JSON.parse(j).length) }; } });
  const share = (n) => page.evaluate(async (k) => { const v = window.conceptApp.historyView; v.selectedFiles = () => Array.from({ length: k }, (_, i) => ({ filename: `${i}.png`, type: 'output' })); await v.share(); return window.shared; }, n);
  assert.deepEqual(await share(51), []);
  await toast(page, 'Only 50 files can be shared at once');
  assert.deepEqual(await share(50), [50]);
  await page.context().close();
});

test('4000 results: tiles and strip come in parts, everything is still reachable', { timeout: 120000 }, async () => {
  const big = Array.from({ length: 4000 }, (_, i) => ({ id: `big${i}`, createdAt: 1e12 + i, status: 'done', images: [ref('p.png')], files: [], prompt: `n${i}`, workflow: 'w', project: null, folder: '', tags: null, favorite: false }));
  const page = await open({ files: false });
  await page.route('**/api/history', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: { sessions: [{ entries: big }] } }) : r.continue()));
  await allFiles(page);
  await page.click('.history-session.unsorted h3');
  await page.waitForSelector('.history .thumb[data-id]');
  const tiles = () => page.$$eval('.history .thumb[data-id]', (t) => t.length);
  assert.ok((await tiles()) <= 600, `${await tiles()} tiles`);
  // select all counts everything, and tiles made later are marked too
  await page.evaluate(() => window.conceptApp.historyView.startSelect('big3999')); // (the circle shows while selecting)
  await page.click('.history-session.unsorted .sel-all');
  assert.equal(await page.textContent('.sel-count'), '4000');
  for (let i = 0; i < 6; i++) { const n = await tiles(); await page.evaluate(() => { const r = document.querySelector('.history'); r.scrollTop = r.scrollHeight; }); await page.waitForFunction((k) => document.querySelectorAll('.history .thumb[data-id]').length > k, n); }
  const made = await tiles();
  assert.ok(made > 1000);
  assert.equal(await page.$$eval('.history .thumb.selected', (t) => t.length), made);
  await page.evaluate(() => window.conceptApp.historyView.endSelect());
  // a reload keeps the place
  const top = await page.evaluate(() => { const r = document.querySelector('.history'); r.scrollTop -= 3000; return r.scrollTop; });
  await page.evaluate(() => window.conceptApp.historyView.load());
  assert.equal(await page.evaluate(() => document.querySelector('.history').scrollTop), top);
  // the viewer: the whole list, a short strip
  await page.evaluate(() => { document.querySelector('.history').scrollTop = 0; });
  await page.click('.history .thumb[data-id] >> nth=0');
  assert.match(await page.textContent('.viewer-counter'), /^1 \/ 4000/);
  const strip = () => page.$$eval('.viewer-strip-item', (b) => b.length);
  const on = () => page.$eval('.viewer-strip-item.on', (b) => { const r = b.getBoundingClientRect(); return { i: Number(b.dataset.i), seen: r.left >= -1 && r.right <= innerWidth + 1 }; });
  assert.ok((await strip()) <= 81);
  for (let i = 1; i <= 45; i++) await page.evaluate(() => { const v = window.conceptApp.viewer; v.jump(v.index + 1); });
  await page.waitForTimeout(700);
  assert.deepEqual(await on(), { i: 45, seen: true });
  await page.evaluate(() => { document.querySelector('.viewer-strip').scrollLeft = 1e9; });
  await page.waitForSelector('.viewer-strip-item[data-i="3999"]');
  await page.click('.viewer-strip-item[data-i="3999"]');
  await page.waitForFunction(() => /^4000 \/ 4000/.test(document.querySelector('.viewer-counter').textContent));
  await page.waitForTimeout(500);
  assert.deepEqual(await on(), { i: 3999, seen: true });
  assert.ok((await strip()) <= 81);
  await page.context().close();
});

test('stats: 1 output, not 1 outputs', async () => {
  const page = await open({ files: false });
  await page.route('**/api/history', (r) => r.fulfill({ json: { sessions: [{ entries: [{ id: 'a', createdAt: Date.now(), images: [ref('p.png')], files: [], prompt: '', workflow: 'w' }] }] } }));
  await allFiles(page);
  await page.waitForSelector('.hstats span');
  assert.match(await page.textContent('.hstats'), /^1output(?!s)/);
  await page.click('.hstats');
  assert.match(await page.textContent('.hnums'), /^1output(?!s)/);
  await page.context().close();
});

test('editor: music that arrives late joins in; Split beside a crossfade says why; a finished export is told once', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 180000 }, async () => {
  const ff = (...a) => execFileSync(ffmpeg, ['-v', 'error', '-y', ...a]);
  ff('-f', 'lavfi', '-i', 'testsrc=s=320x180:r=24:d=5', '-pix_fmt', 'yuv420p', path.join(out, sub, 'v.mp4'));
  ff('-f', 'lavfi', '-i', 'sine=d=12', path.join(out, sub, 'tune.wav'));
  const v = await add({ files: [ref('v.mp4', 'video')] }), m = await add({ files: [ref('tune.wav', 'audio')] });
  const src = (e, name) => ({ h: e.id, name });
  const edit = await (await fetch(`${s.base}/api/editor/edits`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Film', res: 720,
    video: [{ id: 'a', kind: 'video', src: src(v, 'v.mp4'), start: 0, len: 5, max: 5, trans: { type: 'fade', d: 1 } }, { id: 'b', kind: 'video', src: src(v, 'v.mp4'), start: 4, len: 5, max: 5 }], music: [{ id: 'm', src: src(m, 'tune.wav'), start: 0, len: 12, max: 12 }] }) })).json();
  const page = await open({ files: false, init: () => {
    window.starts = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...a) { window.starts.push({ at: a[0] - this.context.currentTime, offset: a[1] }); return start.apply(this, a); };
  } });
  let release; const held = new Promise((r) => { release = r; });
  await page.route('**/audio.m4a', async (r) => { await held; await r.continue(); });
  await page.click('#sec-video'); await page.click('#nav-editor');
  await page.click('.ed-card-open[aria-label="Open Film"]');
  await page.waitForSelector('.ed-row.music .ed-clip.busy');
  assert.match(await page.textContent('.ed-row.music .ed-clip'), /getting ready/);
  await page.waitForFunction(() => document.querySelectorAll('.ed-row.video .ed-clip:not(.busy)').length === 2, null, { timeout: 60000 });
  await page.click('.ed-play');
  await page.waitForFunction(() => /0:0[1-9]/.test(document.querySelector('.ed-time b').textContent));
  assert.equal(await page.evaluate(() => window.starts.length), 0);
  release();
  await page.waitForFunction(() => window.starts.length === 1, null, { timeout: 15000 });
  const { at, offset } = await page.evaluate(() => window.starts[0]);
  const T = await page.evaluate(() => { const t = document.querySelector('.ed-time b').textContent.split(':'); return Number(t[0]) * 60 + Number(t[1]); });
  assert.ok(offset > 0.9 && Math.abs(offset - T) < 1 && Math.abs(at) < 0.1, `offset ${offset} at ${T}, in ${at}`);
  await page.click('.ed-play');
  // Play again: decoded, so it starts with the picture
  await page.evaluate(() => { window.starts.length = 0; }); await page.click('.ed-play');
  await page.waitForFunction(() => window.starts.length === 1);
  await page.click('.ed-play');

  const box = await page.locator('.ed-tl-view').boundingBox();
  await page.mouse.move(box.x + 50, box.y + 10);
  for (let i = 0; i < 60; i++) { const t = await page.evaluate(() => Number(document.querySelector('.ed-time b').textContent.split(':')[1])); if (t >= 4.2 && t <= 4.8) break; await page.mouse.wheel(t < 4.2 ? 12 : -12, 0); await page.waitForTimeout(30); }
  await page.click('.ed-tool[data-act="split"]');
  await toast(page, 'further from the crossfade');

  // the window is closed while the PC works: a note, then the result once in the window
  await page.click('[data-act="export"]'); await page.click('[data-act="start-export"]');
  await page.waitForSelector('[data-act="cancel-export"]');
  await page.evaluate(() => document.querySelector('.sheet-scrim').click());
  await page.waitForFunction(() => /Video finished: Film/.test(document.querySelector('#toast')?.textContent), null, { timeout: 90000 });
  await page.click('[data-act="export"]');
  await page.waitForSelector('[data-act="play-export"]');
  await page.evaluate(() => document.querySelector('.sheet-scrim').click());
  await page.click('[data-act="export"]');
  await page.waitForSelector('[data-act="start-export"]'); await page.waitForTimeout(500);
  assert.ok(await page.isVisible('[data-act="start-export"]'));
  await page.context().close();
});

test('no errors on the page', () => assert.deepEqual(errors, []));
