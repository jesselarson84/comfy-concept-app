// Batch 30 in the app: Train a LoRA with AI Toolkit on the PC (Z-Image or Wan 2.2), and a
// training that is already running shows its progress when the screen opens.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startStack, ROOT } from '../unit/helpers.js';
import { launch } from './launch.js';

const SHOTS = path.join(ROOT, 'test/browser/screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
let s, browser, page;
const errors = [];
const app = (fn, arg) => page.evaluate(fn, arg);
const fake = { st: { available: true, state: 'idle', families: ['zimage', 'wan22'] }, stopped: 0 };
const trainer = { status: () => fake.st, start: async () => fake.st, stop: () => { fake.stopped++; fake.st = { ...fake.st, state: 'stopped', running: false }; return fake.st; } };

before(async () => {
  s = await startStack({ stepMs: 20, folderWorkflows: false, retired: false, appOptions: { trainer } });
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
});
after(async () => { await browser?.close(); await s?.close(); });

test('with AI Toolkit on the PC: Z-Image Turbo or Wan 2.2 (video)', async () => {
  await app(() => window.conceptApp.selectPreset('ai:wan22-14b-t2v'));
  await page.click('#lora-row [data-act="lora"]');
  await page.click('.lr-sheet [data-act="lora-train"]');
  await page.waitForSelector('.lt-models [data-v="wan22"]');
  assert.deepEqual(await page.$$eval('.lt-models button', (b) => b.map((x) => x.textContent)), ['Z-Image Turbo', 'Wan 2.2 (video)']);
  assert.equal(await page.getAttribute('.lt-models [data-v="wan22"]', 'class'), 'on', 'opened from a Wan preset: Wan is picked');
  assert.match(await page.textContent('.lt-screen'), /for the Wan 2\.2 video presets/);
  await page.screenshot({ path: path.join(SHOTS, 'b30-train-models.png') });
  await page.click('[data-act="lt-close"]');
});

test('a LoRA already training on the PC: the screen shows its steps; Stop ends it', async () => {
  fake.st = { available: true, state: 'training', running: true, family: 'zimage', name: 'Keeper', slug: 'keeper', steps: 1500, value: 300, max: 1500, startedAt: Date.now() - 15 * 60000 };
  await app(() => window.conceptApp.selectPreset('ai:z-image-turbo'));
  await page.click('#lora-row [data-act="lora"]');
  await page.click('.lr-sheet [data-act="lora-train"]');
  await page.waitForSelector('[data-act="lt-stop"]');
  assert.match(await page.textContent('.lt-screen'), /Step 300 of 1500/);
  assert.match(await page.textContent('.lt-screen'), /about 1 h/);
  await page.screenshot({ path: path.join(SHOTS, 'b30-training.png') });
  await page.click('[data-act="lt-stop"]');
  await page.waitForSelector('.lt-screen', { state: 'detached' });
  assert.equal(fake.stopped, 1);
  assert.equal(await page.locator('.lt-screen').count(), 0);
});

test('no page errors in the batch 30 run', () => { assert.deepEqual(errors, []); });
