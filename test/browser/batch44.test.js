// Batch 44 in the app: a long seed fits on a phone, Klein Image Edit shows its LoRA row, Texture a Model asks for a 3D model.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from '../unit/helpers.js';
import { launch } from './launch.js';

let s, browser, page;
const errors = [];
before(async () => {
  s = await startStack({ stepMs: 40, folderWorkflows: false });
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(s.base + '/');
  await page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
});
after(async () => { await browser?.close(); await s?.close(); });

test('343: a 16-digit seed is fully visible in its box on a 360 px phone', async () => {
  await page.evaluate(() => window.conceptApp.selectPreset('ai:z-image-turbo'));
  await page.waitForFunction(() => !document.querySelector('#seed-field')?.hidden, null, { timeout: 5000 }).catch(async () => { throw new Error('seed field hidden: ' + await page.evaluate(() => window.conceptApp.current?.id + ' ' + document.querySelector('#seed-field')?.outerHTML.slice(0, 120))); });
  await page.evaluate(() => { const l = document.querySelector('#seed-lock'); if (!l.checked) l.click(); });
  await page.fill('#seed', '1125899906842623');
  const r = await page.$eval('#seed', (el) => { const c = document.createElement('canvas').getContext('2d'); const cs = getComputedStyle(el); c.font = `${cs.fontSize} ${cs.fontFamily}`; return { text: c.measureText(el.value).width, box: el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), scroll: el.scrollWidth, client: el.clientWidth }; });
  assert.ok(r.text <= r.box + 1, `text ${r.text} fits box ${r.box}`);
  assert.ok(r.scroll <= r.client + 1, 'no hidden overflow');
});

test('331: Klein Image Edit has a LoRA row', async () => {
  await page.evaluate(() => window.conceptApp.selectPreset('ai:flux3-klein-edit'));
  await page.waitForSelector('#lora-row:not([hidden])', { timeout: 5000 });
  assert.ok(await page.$('#lora-row *'));
});

test('18: Texture a Model asks for a 3D model and offers From Comfy UI', async () => {
  await page.evaluate(() => window.conceptApp.selectPreset('ai:wf-texture-model'));
  await page.waitForSelector('#file-inputs .ref-slot');
  const labels = await page.$$eval('#file-inputs .ref-slot button', (b) => b.map((x) => x.textContent));
  assert.ok(labels.includes('Pick 3D model'), labels.join('|'));
  assert.ok(labels.includes('From Comfy UI'));
  assert.deepEqual(errors, []);
});
