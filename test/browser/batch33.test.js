// Batch 33 in the app: picker rows without hint text (ⓘ right after the name), Files folders
// without separator lines, no prompt tooltip on thumbnails, drag and drop to move.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startStack, ROOT, pngBytes } from '../unit/helpers.js';
import { launch } from './launch.js';

const SHOTS = path.join(ROOT, 'test/browser/screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
let s, browser, page, proj;
const errors = [];
const img = (f) => ({ filename: f, subfolder: 'concept-app', type: 'output' });
const j = async (method, url, body) => (await fetch(s.base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();

before(async () => {
  s = await startStack({ stepMs: 40, folderWorkflows: false, projects: true });
  proj = await j('POST', '/api/projects/new', { name: 'T-Minus Tequila', parent: '' });
  await j('POST', '/api/projects/folder', { project: proj.id, path: 'Yachts' });
  await j('POST', '/api/projects/folder', { project: proj.id, path: 'Rockets/Boosters' });
  const h = s.app.history;
  const now = Date.now();
  const add = async (f, project, folder, ago) => { s.mock.files.set(`output/concept-app/${f}`, pngBytes()); return h.add({ workflow: 'ai:z-image-turbo', prompt: 'a prompt for ' + f, images: [img(f)], project, folder, createdAt: now - ago }); };
  await add('y1.png', proj.id, 'Yachts', 1000);
  await add('r1.png', proj.id, 'Rockets', 2000);
  await add('u1.png', undefined, undefined, 3000);
  await add('u2.png', undefined, undefined, 4000);
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 900, height: 900 } });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.goto(s.base + '/');
  await page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
});
after(async () => { await browser?.close(); await s?.close(); });

test('picker: no hint text in the rows; the ⓘ sits right after the name', async () => {
  await page.click('#preset-btn');
  await page.waitForSelector('.picker-pop .ent[data-preset] .preset-info');
  assert.equal(await page.locator('.picker-pop .ent .hint').count(), 0);
  const gap = await page.$eval('.picker-pop .ent[data-preset="ai:z-image-turbo"]', (r) => {
    const nm = r.querySelector('.nm').getBoundingClientRect(), i = r.querySelector('.preset-info').getBoundingClientRect();
    return i.left - nm.right;
  });
  assert.ok(gap >= -8 && gap < 12, `ⓘ right after the name (gap ${gap})`);
  await page.screenshot({ path: path.join(SHOTS, 'b33-picker.png') });
  await page.keyboard.press('Escape');
});

test('Files: folders have no guide line or dividers; thumbnails have no prompt tooltip', async () => {
  await page.click('#btn-history');
  const top = page.locator(`.history-session[data-project="${proj.id}"]`).first();
  await top.locator(':scope > h3').click();
  await page.waitForSelector('.history-session.hfolder');
  const lines = await page.$$eval('.history-session.hfolder', (els) => els.map((e) => { const c = getComputedStyle(e); return [c.borderLeftWidth, c.borderTopWidth]; }));
  for (const [l, t] of lines) { assert.equal(l, '0px'); assert.equal(t, '0px'); }
  await page.click(`.history-session.hfolder[data-folder="${proj.id}/Yachts"] > h3`);
  await page.waitForSelector(`.history-session.hfolder[data-folder="${proj.id}/Yachts"] .thumb`);
  assert.equal(await page.locator('.history .thumb[title]').count(), 0);
});

test('drag and drop: long-press a tile, drag it onto a folder (a closed one opens while hovering), it moves', async () => {
  await page.click('.history-session.unsorted > h3');
  const tile = page.locator('.history-session.unsorted .thumb').first();
  await tile.waitFor();
  const id = await tile.getAttribute('data-id');
  const b = await tile.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(600); // long-press: selection starts
  assert.equal(await page.isVisible('.history .sel-bar, .history [data-act="move"]'), true);
  // over Rockets (closed): it highlights, then opens to show Boosters
  const rockets = page.locator(`.history-session.hfolder[data-folder="${proj.id}/Rockets"] > h3`);
  const rb = await rockets.boundingBox();
  await page.mouse.move(rb.x + 40, rb.y + rb.height / 2, { steps: 8 });
  await page.waitForSelector(`.history-session.hfolder[data-folder="${proj.id}/Rockets"].drop-on`);
  assert.equal(await page.locator('.drag-ghost').count(), 1);
  await page.waitForSelector(`.history-session.hfolder[data-folder="${proj.id}/Rockets/Boosters"]`, { timeout: 3000 });
  await page.screenshot({ path: path.join(SHOTS, 'b33-drag.png') });
  const boosters = page.locator(`.history-session.hfolder[data-folder="${proj.id}/Rockets/Boosters"] > h3`);
  const bb = await boosters.boundingBox();
  await page.mouse.move(bb.x + 40, bb.y + bb.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.waitForFunction(async (id) => { const r = await (await fetch('/api/history')).json(); const e = r.sessions.flatMap((x) => x.entries).find((x) => x.id === id); return e?.folder === 'Rockets/Boosters'; }, id);
  await page.waitForSelector('.history .sel-bar', { state: 'hidden' }); // the page follows the server's answer
  assert.equal(await page.locator('.drag-ghost').count(), 0);
  assert.ok(fs.existsSync(path.join(s.projectsDir, 'T-Minus Tequila', '__comfy outputs', 'Rockets', 'Boosters')));
});

test('drag a selected tile with the mouse straight away; dropping on Unsorted moves it out of the project', async () => {
  const tile = page.locator(`.history-session.hfolder[data-folder="${proj.id}/Yachts"] .thumb`).first();
  await tile.waitFor();
  const id = await tile.getAttribute('data-id');
  const b = await tile.boundingBox();
  await page.mouse.move(b.x + 20, b.y + 20); await page.mouse.down(); await page.waitForTimeout(600); await page.mouse.up(); // select it
  await page.mouse.move(b.x + 20, b.y + 20); await page.mouse.down();
  const ub = await page.locator('.history-session.unsorted > h3').boundingBox();
  await page.mouse.move(ub.x + 40, ub.y + ub.height / 2, { steps: 10 });
  await page.waitForSelector('.history-session.unsorted.drop-on');
  await page.mouse.up();
  await page.waitForFunction(async (id) => { const r = await (await fetch('/api/history')).json(); const e = r.sessions.flatMap((x) => x.entries).find((x) => x.id === id); return e && !e.project; }, id);
});

test('touch (phone): long-press then drag onto a folder moves it, the page does not scroll instead', async () => {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  await p.goto(s.base + '/');
  await p.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
  await p.click('#btn-history');
  await p.click('.history-session.unsorted > h3');
  await p.click(`.history-session[data-project="${proj.id}"] > h3`);
  const tile = p.locator('.history-session.unsorted .thumb').first();
  await tile.waitFor();
  const id = await tile.getAttribute('data-id');
  const b = await tile.boundingBox();
  const cdp = await ctx.newCDPSession(p);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const x0 = b.x + b.width / 2, y0 = b.y + b.height / 2;
  await touch('touchStart', x0, y0);
  await p.waitForTimeout(650);
  const yb = await p.locator(`.history-session.hfolder[data-folder="${proj.id}/Yachts"] > h3`).boundingBox();
  const x1 = yb.x + 60, y1 = yb.y + yb.height / 2;
  for (let i = 1; i <= 12; i++) { await touch('touchMove', x0 + (x1 - x0) * i / 12, y0 + (y1 - y0) * i / 12); await p.waitForTimeout(16); }
  await p.waitForSelector(`.history-session.hfolder[data-folder="${proj.id}/Yachts"].drop-on`, { timeout: 2000 });
  await touch('touchEnd');
  await p.waitForFunction(async (id) => { const r = await (await fetch('/api/history')).json(); const e = r.sessions.flatMap((x) => x.entries).find((x) => x.id === id); return e?.folder === 'Yachts'; }, id);
  await ctx.close();
});

test('Move to still works from the selection bar', async () => {
  assert.equal(await page.locator('.history [data-act="move"]').count(), 1);
});

test('no page errors', () => { assert.deepEqual(errors, []); });
