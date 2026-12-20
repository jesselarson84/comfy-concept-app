// Batch 24 in the app: ComfyUI not running -> "ComfyUI isn't running" over the app;
// Launch ComfyUI starts it on the PC (a test seam here), Starting… then goes away by itself.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startStack, ROOT } from '../unit/helpers.js';
import { launch } from './launch.js';

const SHOTS = path.join(ROOT, 'test/browser/screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
let s, browser, page, launches = 0;
const errors = [];

before(async () => {
  process.env.COMFY_LAUNCH_PATH ||= 'Comfy Desktop.exe'; // batch 43: launchPath() needs LOCALAPPDATA (Windows) or this
  // ComfyUI "closed": the app points at a port nothing listens on. Launch = point it at the mock.
  s = await startStack({ stepMs: 20, folderWorkflows: false, comfyDown: true, appOptions: { launchComfy: () => { launches++; setTimeout(() => { s.app.cfg.comfyUrl = s.mockBase; }, 1500); } } });
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(s.base + '/');
});
after(async () => { await browser?.close(); await s?.close(); });

test('ComfyUI closed: the "isn\'t running" card covers the app, with Launch ComfyUI and Browse Files instead', async () => {
  await page.waitForSelector('.lc-scrim:not([hidden]) [data-act="launch-comfy"]', { timeout: 15000 });
  assert.match(await page.textContent('.lc-card'), /ComfyUI isn't running/);
  assert.equal(await page.isVisible('.lc-card [data-act="browse-files"]'), true);
  assert.equal(await page.isVisible('#banner'), false, 'the card, not the banner');
  await page.screenshot({ path: path.join(SHOTS, 'b24-not-running.png') });
});

test('Launch ComfyUI: Starting… with steps, then the card goes away once ComfyUI answers', async () => {
  await page.click('.lc-card [data-act="launch-comfy"]');
  await page.waitForSelector('.lc-card .lc-steps');
  assert.match(await page.textContent('.lc-card'), /Starting ComfyUI…/);
  await page.screenshot({ path: path.join(SHOTS, 'b24-starting.png') });
  await page.waitForSelector('.lc-scrim', { state: 'hidden', timeout: 20000 });
  assert.equal(launches, 1);
  await page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10, null, { timeout: 15000 });
  assert.deepEqual(errors, []);
});
