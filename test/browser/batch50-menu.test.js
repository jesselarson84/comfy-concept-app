// Batch 50: the build card's long-press menu (Move to project, Delete) in the real app.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from '../unit/helpers.js';
import { launch } from './launch.js';

let s, browser, page;
before(async () => {
  s = await startStack({ stepMs: 20, folderWorkflows: false, retired: false });
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 800, height: 1280 }, hasTouch: true });
  page = await ctx.newPage();
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
});
after(async () => { await browser?.close(); await s?.close(); });

test('long-press opens Move to project / Delete (no dots button); Delete asks, then deletes', async () => {
  await page.evaluate(() => fetch('/api/lora-builds', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: { type: 'character', name: 'Pimbo' } }) }));
  await page.evaluate(() => window.conceptApp.loraManager.open({ tab: 'build' }));
  await page.waitForSelector('.lb-row');
  assert.equal(await page.$('.lb-dots'), null, 'no three-dots button');
  const box = await (await page.$('.lb-open')).boundingBox();
  await page.mouse.move(box.x + 40, box.y + 30);
  await page.mouse.down();
  await page.waitForSelector('.lb-menu', { timeout: 3000 });
  await page.mouse.up();
  assert.match(await page.textContent('.lb-menu'), /Move to project[\s\S]*Delete/);
  assert.equal(await page.$('.lb-sheet, [data-step]'), null, 'the build did not open');
  await page.click('.lb-menu button.danger');
  await page.waitForSelector('.confirm', { timeout: 3000 });
  await page.click('.confirm [data-act="confirm"]');
  await page.waitForFunction(() => !document.querySelector('.lb-row'), null, { timeout: 5000 });
});
