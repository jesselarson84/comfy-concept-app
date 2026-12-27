// Batch 29 in the app: + LoRA under the prompt, the LoRA sheet, LoRAs in the queued graph,
// the Train a LoRA screen (batch 31: the Train tab of the LoRA Manager).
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

before(async () => {
  s = await startStack({ stepMs: 20, folderWorkflows: false, retired: false });
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
});
after(async () => { await browser?.close(); await s?.close(); });

test('+ LoRA only on presets that take LoRAs; the sheet lists only LoRAs for that model, never the Lightning ones', async () => {
  await app(() => window.conceptApp.selectPreset('ai:z-image-turbo'));
  await page.waitForSelector('#lora-row:not([hidden]) [data-act="lora"]');
  await app(() => window.conceptApp.selectPreset('ai:ace-step-15'));
  assert.equal(await page.isHidden('#lora-row'), true, 'music: no LoRAs');
  await app(() => window.conceptApp.selectPreset('ai:flux1-fill-inpaint'));
  await page.click('#lora-row [data-act="lora"]');
  await page.waitForSelector('.lr-sheet');
  const names = await page.$$eval('.lr-sheet .lr-name', (n) => n.map((x) => x.textContent));
  assert.deepEqual(names, ['FLUX-dev-lora-Logo-Design'], 'the FLUX.1 LoRA; the Qwen Lightning LoRAs are hidden');
  await page.click('.lr-sheet .lr-item .lr-top');
  assert.equal(await page.isVisible('.lr-sheet .lr-range'), true, 'a strength slider once it is ticked');
  await page.screenshot({ path: path.join(SHOTS, 'b29-lora-sheet.png') });
  await page.click('.lr-sheet [data-act="lora-done"]');
  await page.waitForSelector('#lora-row .lr-chip');
  assert.match(await page.textContent('#lora-row .lr-chip'), /FLUX-dev-lora-Logo-Design\s*0\.8/);
  await page.screenshot({ path: path.join(SHOTS, 'b29-lora-chip.png') });
});

test('a run with a picked LoRA sends LoraLoaderModelOnly after the model loader', async () => {
  await app(() => window.conceptApp.selectPreset('ai:z-image-turbo'));
  await page.waitForTimeout(500); // the row has checked which LoRAs ComfyUI has (a pick that is gone is dropped)
  // a LoRA trained in the app (the mock ComfyUI does not list it, so it is put in the picks directly)
  await app(() => { localStorage.setItem('loraPicks.v1', JSON.stringify({ zimage: [{ file: 'concept/zimage/keeper_00001_.safetensors', strength: 0.7 }] })); });
  await app(() => window.conceptApp.panel.setPrompt('photo of keeper on a pier'));
  const before = Object.keys(s.mock.history).length;
  await page.click('#btn-generate');
  for (let i = 0; i < 100 && Object.keys(s.mock.history).length === before; i++) await new Promise((r) => setTimeout(r, 100));
  const job = Object.values(s.mock.history).at(-1);
  const wf = job.prompt?.[2] || job.prompt;
  const lora = Object.values(wf).find((n) => n.class_type === 'LoraLoaderModelOnly' && /keeper/.test(n.inputs.lora_name));
  assert.ok(lora, 'the LoRA is in the graph');
  assert.deepEqual(lora.inputs.model, ['57:28', 0]);
  assert.equal(lora.inputs.strength_model, 0.7);
});

test('Train a LoRA: pictures, name, Character / Style, Z-Image; Next needs 15 pictures and a name', async () => {
  await app(() => window.conceptApp.selectPreset('ai:z-image-turbo'));
  await page.click('#lora-row [data-act="lora"]');
  await page.click('.lr-sheet [data-act="lora-train"]');
  await page.waitForSelector('.lora-manager .lm-tab[data-tab="train"].on');
  assert.match(await page.textContent('.lora-manager'), /0 of 15-30/);
  assert.match(await page.textContent('.lora-manager'), /Qwen writes the captions on the PC/);
  await page.click('[data-act="lt-captions"]');
  assert.match(await page.textContent('.lt-err'), /at least 15 pictures/);
  await page.screenshot({ path: path.join(SHOTS, 'b29-train.png') });
  await page.evaluate(() => window.conceptApp.goPage('create'));
  await page.waitForSelector('.lora-manager', { state: 'hidden' });
});

test('no page errors in the batch 29 run', () => { assert.deepEqual(errors, []); });
