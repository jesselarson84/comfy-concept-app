// Batch 40 (item 208): an entry with several pictures shows a count badge, opens with every picture,
// and Delete says how many go.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startStack, pngBytes } from '../unit/helpers.js';
import { launch } from './launch.js';

let s, browser, page;
before(async () => {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-b40m-'));
  fs.mkdirSync(path.join(outputDir, 'concept-app'));
  const images = [];
  for (const n of ['a', 'b', 'c']) { fs.writeFileSync(path.join(outputDir, 'concept-app', `${n}.png`), pngBytes()); s?.mock; images.push({ filename: `${n}.png`, subfolder: 'concept-app', type: 'output' }); }
  s = await startStack({ stepMs: 20, folderWorkflows: false, projects: true, outputDir });
  for (const i of images) s.mock.files.set(`output/concept-app/${i.filename}`, pngBytes());
  await s.app.history.add({ workflow: 'ai:z-image-turbo', prompt: 'multi', images });
  browser = await launch();
  page = await (await browser.newContext({ viewport: { width: 412, height: 860 } })).newPage();
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
});
after(async () => { await browser?.close(); await s?.close(); });

test('count badge, every picture in the viewer, exact delete confirm', async () => {
  await page.click('#btn-history');
  await page.waitForSelector('.history-session h3');
  if (!(await page.$('.history-session .thumb'))) await page.click('.history-session h3');
  await page.waitForSelector('.history-session .thumb-count');
  assert.equal((await page.textContent('.thumb-count')).trim(), '3');
  await page.click('.history-session .thumb.s-done');
  await page.waitForSelector('.viewer:not([hidden])');
  const n = await page.evaluate(() => window.conceptApp.viewer.items().length);
  assert.equal(n, 3);
  await page.evaluate(() => { window.conceptApp.viewer.remove(); });
  const text = await page.textContent('.confirm p');
  assert.match(text, /picture 1 of 3 made together\. Delete all 3 pictures/);
  await page.click('.confirm [data-act="cancel"]');
  assert.equal(await page.evaluate(() => window.conceptApp.viewer.items().length), 3);
});
