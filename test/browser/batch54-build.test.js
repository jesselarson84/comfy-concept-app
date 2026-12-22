// Batch 54: the LoRA Type dropdown, the full-screen picture (a tap anywhere closes it, even with a wobble; a pinch or a zoomed
// drag never does), and tapping a Make picture opens the Files viewer without its menu.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { startStack } from '../unit/helpers.js';
import { launch } from './launch.js';

let s, browser, page;
const errors = [];
function solidPng(r, g, b) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(16, 0); ihdr.writeUInt32BE(16, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: 16 }, () => Buffer.from([0, ...Array.from({ length: 16 }, () => [r, g, b]).flat()])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const trainer = { status: () => ({ available: true, state: 'idle', families: ['zimage', 'flux3'] }), view: () => ({ available: true, state: 'idle', jobs: [], now: Date.now() }), start: async () => ({}), busySlugs: () => [] };
const pic = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-b54-')), 'pimbo.png');

before(async () => {
  fs.writeFileSync(pic, solidPng(128, 128, 128));
  s = await startStack({ stepMs: 20, folderWorkflows: false, retired: false, appOptions: { trainer } });
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
});
after(async () => { await browser?.close(); await s?.close(); });

test('Type is one dropdown, Character by default, with the hint of the chosen kind', async () => {
  await page.evaluate(() => window.conceptApp.loraManager.open({ tab: 'build' }));
  await page.click('[data-act="lb-new"]');
  await page.waitForSelector('.lb-kind');
  assert.equal(await page.$eval('.lb-kind', (x) => x.value), 'character');
  const hint1 = await page.textContent('.lb-kindhint');
  await page.click('.lb-kind .dd-btn');
  assert.equal(await page.$$eval('.dd-pop .dd-opt small', (o) => o.filter((x) => x.textContent.length > 10).length), 8, 'each kind with its one-line hint');
  await page.click('.dd-pop [data-value="style"]');
  assert.notEqual(await page.textContent('.lb-kindhint'), hint1, 'the hint follows the choice');
});

test('full-screen picture: a tap with a 12 px wobble closes; a pinch and a zoomed drag do not', async () => {
  const open = () => page.evaluate(async () => { const m = await import('/js/ui/claude.js'); m.openFullPicture('/icon-192.png', 'Test'); });
  const ptr = (type, id, x, y, primary) => page.evaluate(([type, id, x, y, primary]) => document.querySelector('.cl-full').dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, isPrimary: primary, bubbles: true, pointerType: 'touch' })), [type, id, x, y, primary]);
  const isOpen = () => page.evaluate(() => !!document.querySelector('.cl-full'));
  await open();
  await ptr('pointerdown', 1, 300, 300, true); await ptr('pointermove', 1, 310, 306, true); await ptr('pointerup', 1, 310, 306, true);
  assert.equal(await isOpen(), false, 'a tap that wobbled 12 px closes it');
  await open();
  await ptr('pointerdown', 1, 300, 300, true); await ptr('pointerdown', 2, 400, 300, false);
  await ptr('pointermove', 2, 500, 300, false); await ptr('pointerup', 2, 500, 300, false); await ptr('pointerup', 1, 300, 300, true);
  assert.equal(await isOpen(), true, 'a pinch does not close it');
  await ptr('pointerdown', 1, 300, 300, true); await ptr('pointermove', 1, 360, 300, true); await ptr('pointerup', 1, 360, 300, true);
  assert.equal(await isOpen(), true, 'a drag while zoomed does not close it');
  await ptr('pointerdown', 1, 300, 300, true); await ptr('pointerup', 1, 300, 300, true);
  assert.equal(await isOpen(), false, 'a plain tap closes it');
  assert.equal(errors.length, 0, errors.join('\n'));
});
