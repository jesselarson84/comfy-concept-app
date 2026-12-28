// Batch 30 in the app: Train a LoRA with AI Toolkit on the PC (Z-Image or Wan 2.2), and a
// training that is already running shows its progress (batch 31: the banner, the LoRA
// Manager's Queue tab, and Run says why it waits).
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
const jobs = () => (fake.st.running ? [{ id: 't1', family: 'zimage', name: fake.st.name, slug: fake.st.slug, steps: fake.st.steps, state: 'training', value: fake.st.value, max: fake.st.max, startedAt: fake.st.startedAt, running: true, settings: {}, samplePrompts: [], log: [], checkpoints: [], files: [] }] : []);
const trainer = {
  status: () => fake.st, view: () => ({ ...fake.st, jobs: jobs(), now: Date.now() }), start: async () => fake.st, busySlugs: () => new Set(), available: () => true,
  stop: () => { fake.stopped++; fake.st = { ...fake.st, state: 'stopped', running: false }; return { ...fake.st, jobs: jobs() }; },
};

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

test('with AI Toolkit on the PC: Z-Image Turbo, Wan 2.2 (video) or FLUX 3 Klein', async () => {
  await app(() => window.conceptApp.selectPreset('ai:wan22-14b-t2v'));
  await page.click('#lora-row [data-act="lora"]');
  await page.click('.lr-sheet [data-act="lora-train"]');
  await page.waitForSelector('.lt-models [data-v="wan22"]');
  assert.deepEqual(await page.$$eval('.lt-models button', (b) => b.map((x) => x.textContent)), ['Z-Image Turbo', 'Wan 2.2 (video)', 'FLUX 3 Klein']);
  assert.equal(await page.getAttribute('.lt-models [data-v="wan22"]', 'class'), 'on', 'opened from a Wan preset: Wan is picked');
  assert.match(await page.textContent('.lora-manager'), /for the Wan 2\.2 video presets/);
  await page.screenshot({ path: path.join(SHOTS, 'b30-train-models.png') });
  await page.evaluate(() => window.conceptApp.goPage('create'));
  await page.waitForSelector('.lora-manager', { state: 'hidden' });
});

test('a LoRA already training on the PC: a banner, Run says why it waits, the Queue shows its steps; Stop ends it', async () => {
  fake.st = { available: true, state: 'training', running: true, family: 'zimage', name: 'Keeper', slug: 'keeper', steps: 1500, value: 300, max: 1500, startedAt: Date.now() - 15 * 60000 };
  await app(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForSelector('#train-banner:not([hidden])');
  assert.match(await page.textContent('#train-banner'), /Training "Keeper" on the PC[^]*Step 300 of 1500/);
  // Run while it trains: a plain reason, nothing queued
  await app(() => window.conceptApp.selectPreset('ai:z-image-turbo'));
  await page.fill('#prompt', 'a lighthouse');
  await page.click('#btn-generate');
  await page.waitForSelector('.confirm');
  assert.match(await page.textContent('.confirm'), /"Keeper" is training on the PC/);
  await page.click('.confirm [data-act="cancel"]');
  assert.equal(await app(() => window.conceptApp.queue.items.length), 0);
  // the banner's Queue button opens the LoRA Manager's Queue tab
  await page.click('#train-banner [data-act="open-queue"]');
  await page.waitForSelector('.lora-manager .lm-job[data-state="training"]');
  assert.match(await page.textContent('.lora-manager .lm-job'), /Step 300 of 1500/);
  await page.screenshot({ path: path.join(SHOTS, 'b30-training.png') });
  await page.click('.lora-manager [data-act="lm-stop"]');
  await page.click('.confirm [data-act="confirm"]');
  await page.waitForFunction(() => !document.querySelector('.lora-manager .lm-job[data-state="training"]'));
  assert.equal(fake.stopped, 1);
  await page.evaluate(() => window.conceptApp.goPage('create'));
});

test('no page errors in the batch 30 run', () => { assert.deepEqual(errors, []); });
