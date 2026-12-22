// Settings says so when the settings file on the PC cannot be used.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from '../unit/helpers.js';
import { launch } from './launch.js';

let s, browser, page;
before(async () => {
  s = await startStack({ folderWorkflows: false });
  browser = await launch();
  page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
});
after(async () => { await browser?.close(); await s?.close(); });
const open = async () => { await page.$eval('#btn-settings', (b) => b.click()); await page.waitForSelector('.settings-sheet .st-group'); };

test('Settings: no warning normally; with a typing slip in the file a readable one above the first card', async () => {
  await open(); await page.waitForTimeout(400);
  assert.equal(await page.locator('.st-warn').count(), 0);
  await page.keyboard.press('Escape'); await page.goto(s.base + '/'); await page.waitForFunction(() => window.conceptApp?.current);
  s.app.cfg.configError = 'config.local.json has a typing mistake near line 3 (a \\ in a path must be written as \\\\), so none of its settings are used.';
  await open();
  const w = page.locator('.st-warn'); await w.waitFor();
  assert.match(await w.textContent(), /config\.local\.json has a typing mistake near line 3.*restart the app/);
  const box = await w.boundingBox(), first = await page.locator('.settings-sheet .st-group').first().boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.y + box.height <= first.y);
});
