// Batch 32 in the app: folders inside a project (picker drill-down, chip, nested
// Files rows), the ⓘ card on presets, batch 1 by default, Gallery, LoRA icon.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startStack, ROOT, pngBytes } from '../unit/helpers.js';
import { allFiles, launch } from './launch.js';

const SHOTS = path.join(ROOT, 'test/browser/screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
let s, browser, page, proj;
const errors = [];
const img = (f) => ({ filename: f, subfolder: 'concept-app', type: 'output' });
const j = async (method, url, body) => (await fetch(s.base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();

before(async () => {
  s = await startStack({ stepMs: 40, folderWorkflows: false, projects: true });
  proj = await j('POST', '/api/projects/new', { name: 'T-Minus Tequila', parent: '' });
  await j('POST', '/api/projects/folder', { project: proj.id, path: 'Yachts/Night' });
  await j('POST', '/api/projects/folder', { project: proj.id, path: 'Rockets' });
  const h = s.app.history;
  const now = Date.now();
  const add = async (f, folder, ago) => { s.mock.files.set(`output/concept-app/${f}`, pngBytes()); return h.add({ workflow: 'ai:z-image-turbo', prompt: f, images: [img(f)], project: proj.id, folder, createdAt: now - ago }); };
  await add('top.png', '', 1000);
  await add('r1.png', 'Rockets', 2000);
  await add('r2.png', 'Rockets', 3000);
  await add('y1.png', 'Yachts', 4000);
  await add('n1.png', 'Yachts/Night', 5000);
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.addInitScript(() => localStorage.setItem('conceptPanel.v1', JSON.stringify({ batch: 4 })));
  await page.goto(s.base + '/');
  await page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
});
after(async () => { await browser?.close(); await s?.close(); });

test('batch 1 by default (a device on the old 4 starts on 1 once); LoRA button has the stacked slabs icon', async () => {
  assert.equal(await page.inputValue('#batch'), '1');
  assert.equal(await page.locator('#nav-loras .i-lora-stack').count(), 1);
});

test('ⓘ on a preset opens a card: what it does, steps, when to use it, what you give it, time on the 5080', async () => {
  await page.click('#preset-btn');
  await page.waitForSelector('.picker-pop .picker-tab');
  // Models tab: Image first, 3D after Video
  const secs = await page.$$eval('.picker-pop .grp', (els) => els.map((e) => e.dataset.section));
  assert.deepEqual(secs, ['Image'], 'the frame: the open section only');
  await page.click('.picker-pop .picker-tab[data-tab="workflow"]');
  await page.click('.picker-pop .ent[data-preset="ai:wf-concept-looks"] .preset-info');
  await page.waitForSelector('#info-pop.card:not([hidden])');
  const heads = await page.$$eval('#info-pop .about-head', (els) => els.map((e) => e.textContent));
  assert.deepEqual(heads, ['What it does', 'Steps', 'When to use it', 'You give it', 'License', 'Time on the RTX 5080']);
  await page.screenshot({ path: path.join(SHOTS, 'b32-preset-info.png') });
  assert.equal(await page.isVisible('.picker-pop'), true, 'the ⓘ does not pick the preset');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
});

test('project picker: › opens the folders inside, any depth, Use picks it; the chip shows the folder', async () => {
  await page.click('.project-chip');
  await page.waitForSelector('.pj-pop [data-act="folders"]');
  await page.click('.pj-pop [data-act="folders"]');
  await page.waitForSelector('.pj-pop [data-act="open-folder"]');
  const names = await page.$$eval('.pj-pop [data-act="open-folder"] .nm', (els) => els.map((e) => e.textContent));
  assert.deepEqual(names.sort(), ['Rockets', 'Yachts']);
  await page.click('.pj-pop [data-act="open-folder"][data-folder="Yachts"]');
  await page.waitForSelector('.pj-pop [data-folder="Yachts/Night"]');
  await page.screenshot({ path: path.join(SHOTS, 'b32-project-folders.png') });
  // make a folder there, it opens into it
  await page.fill('.pj-pop .pj-newfolder .pj-name', 'Dock');
  await page.click('.pj-pop [data-act="create-folder"]');
  await page.waitForFunction(() => /Dock/.test(document.querySelector('.pj-pop .df-crumbs')?.textContent || ''));
  assert.ok(fs.existsSync(path.join(s.projectsDir, 'T-Minus Tequila', '__comfy outputs', 'Yachts', 'Dock')));
  await page.click('.pj-pop [data-act="use-folder"]');
  await page.waitForSelector('.pj-pop', { state: 'detached' });
  await page.waitForFunction(() => document.querySelector('.project-chip .name').textContent === 'Dock');
  assert.match(await page.textContent('.project-chip .crumb'), /T-Minus Tequila › Yachts ›/);
  assert.match(await page.textContent('.project-where'), /__comfy outputs\/Yachts\/Dock/);
  await page.screenshot({ path: path.join(SHOTS, 'b32-chip-folder.png') });
});

test('Files: the project opens into its folders, each collapsible with a count that includes everything below', async () => {
  await allFiles(page);
  await page.waitForSelector('.history .history-session[data-project]');
  const top = page.locator(`.history-session[data-project="${proj.id}"]`).first();
  assert.equal((await top.locator(':scope > h3 .day-n').textContent()).trim(), '5');
  // the project page opens the project being worked in; any other project opens on a tap
  if (await top.evaluate((e) => e.classList.contains('closed'))) await top.locator(':scope > h3').click();
  await page.waitForSelector('.history-session.hfolder');
  const rows = await page.$$eval(`.history-session[data-project="${proj.id}"] > .history-session.hfolder > h3`, (els) => els.map((e) => [e.querySelector('.day').firstChild.textContent, e.querySelector('.day-n').textContent]));
  assert.deepEqual(rows, [['Rockets', '2'], ['Yachts', '2']], 'most recent first; Yachts counts Night too');
  await page.click(`.history-session.hfolder[data-folder="${proj.id}/Yachts"] > h3`);
  await page.waitForSelector(`.history-session.hfolder[data-folder="${proj.id}/Yachts/Night"]`);
  await page.click(`.history-session.hfolder[data-folder="${proj.id}/Yachts/Night"] > h3`);
  await page.waitForSelector(`.history-session.hfolder[data-folder="${proj.id}/Yachts/Night"] .thumbs .thumb`);
  await page.screenshot({ path: path.join(SHOTS, 'b32-files-folders.png'), fullPage: true });
  await page.evaluate(() => window.conceptApp.goPage('create'));
});

test('Gallery replaces Pick on the reference image', async () => {
  await page.evaluate(() => window.conceptApp.selectPreset('ai:qwen-edit-2511'));
  await page.waitForSelector('.ref-buttons [data-from="gallery"]');
  assert.equal(await page.textContent('.ref-buttons [data-from="gallery"]'), 'Gallery');
  assert.equal(await page.locator('.ref-buttons button:text-is("Pick")').count(), 0);
});

test('no page errors', () => { assert.deepEqual(errors, []); });
