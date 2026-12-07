// Batch 36: Files rows have Delete (right-click / long-press) for projects, folders in them
// and grouping folders; a confirm says how many outputs go with it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startStack, pngBytes } from '../unit/helpers.js';
import { launch } from './launch.js';

let s, browser, page;
const errors = [];
const j = async (method, url, body) => (await fetch(s.base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
before(async () => {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-b36d-'));
  fs.mkdirSync(path.join(outputDir, 'concept-app')); fs.writeFileSync(path.join(outputDir, 'concept-app', 'x.png'), pngBytes());
  s = await startStack({ stepMs: 20, folderWorkflows: false, projects: true, outputDir });
  fs.mkdirSync(path.join(s.projectsDir, 'Apps'), { recursive: true });
  const cache = await j('POST', '/api/projects/new', { name: 'Cache', parent: 'Apps' });
  s.mock.files.set('output/concept-app/x.png', pngBytes());
  await s.app.history.add({ workflow: 'ai:z-image-turbo', prompt: 'x', images: [{ filename: 'x.png', subfolder: 'concept-app', type: 'output' }], project: cache.id });
  browser = await launch();
  page = await (await browser.newContext({ viewport: { width: 412, height: 860 } })).newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
});
after(async () => { await browser?.close(); await s?.close(); });

test('right-click a project: Delete, a confirm with the count, then it is gone from Files and Drive', async () => {
  await page.click('#btn-history');
  await page.waitForSelector('.history-session:has-text("Cache") h3');
  await page.click('.history-session:has-text("Cache") h3', { button: 'right' });
  await page.click('.amenu-row[data-act="delete-folder"]');
  const text = await page.textContent('.confirm p');
  assert.match(text, /Delete the project "Cache"\? 1 output in it is deleted from the PC too/);
  await page.click('.confirm [data-act="confirm"]');
  await page.waitForFunction(() => !document.querySelector('.history')?.innerText.includes('Cache'));
  assert.ok(!fs.existsSync(path.join(s.projectsDir, 'Apps', 'Cache')));
  assert.deepEqual(errors, []);
});
