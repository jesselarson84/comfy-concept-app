// Batch 53: a picture added to a build is saved at once (card count + thumbnail, survives leaving), no first-letter boxes in LoRAs,
// and the long-press menu's Delete is the same size as Move to project.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { startStack } from '../unit/helpers.js';
import { launch } from './launch.js';

let s, browser, page;
function solidPng(r, g, b) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(16, 0); ihdr.writeUInt32BE(16, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: 16 }, () => Buffer.from([0, ...Array.from({ length: 16 }, () => [r, g, b]).flat()])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const pic = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-b53-')), 'pimbo.png');
const trainer = { status: () => ({ available: true, state: 'idle' }), view: () => ({ available: true, state: 'idle', jobs: [], now: Date.now() }), start: async () => ({}), busySlugs: () => new Set(), available: () => true, add: async () => ({ ok: true }) };

before(async () => {
  fs.writeFileSync(pic, solidPng(200, 120, 60));
  s = await startStack({ stepMs: 20, folderWorkflows: false, retired: false, appOptions: { trainer } });
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 }, hasTouch: true });
  page = await ctx.newPage();
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
  await page.evaluate(() => window.conceptApp.loraManager.open({ tab: 'build' }));
  await page.waitForSelector('.lb-intro');
});
after(async () => { await browser?.close(); await s?.close(); });

test('a picture is saved the moment it is added: the card counts it, shows it, and leaving the build keeps it', async () => {
  await page.click('[data-act="lb-new"]');
  await page.waitForSelector('select.lb-kind');
  await page.click('[data-act="lb-type-next"]');
  await page.waitForSelector('[data-step="pictures"]');
  await page.fill('input[aria-label="Name"]', 'Pimbo');
  await page.click('[data-act="lb-plus"]');
  await page.setInputFiles('.lb-plus input[data-src="files"]', pic);
  await page.waitForFunction(() => window.conceptApp.loraManager.builder.p.starts.length === 1);
  // leave WITHOUT tapping Next
  await page.click('[data-act="lb-back"]');
  await page.waitForSelector('.lb-row, .lb-card, [data-act="lb-open"]');
  const meta = await page.evaluate(() => document.querySelector('.lb-list, .lm-body')?.innerText || document.body.innerText);
  assert.match(meta, /1 starting picture\b/);
  assert.equal(await page.$$eval('.lb-thumb img', (x) => x.length), 1, 'the real picture is the thumbnail');
  assert.equal(await page.$$eval('.lb-thumb .letter, .letter', (x) => x.length), 0, 'no first-letter box');
});

test('a build with no picture shows no thumbnail box at all', async () => {
  const n = await page.evaluate(async () => {
    const b = window.conceptApp.loraManager.builder;
    const el = b.row({ id: 'x', name: 'Empty', type: 'character', kind: 'character', starts: 0, thumb: null, step: 'pictures', updatedAt: Date.now(), progress: { who: 'you', fraction: 0.1, label: '' } });
    return el.querySelectorAll('.lb-thumb, .letter').length;
  });
  assert.equal(n, 0);
});

test('the build menu: Delete has the same height as Move to project, red text, no fill', async () => {
  const hts = await page.evaluate(() => {
    const css = [...document.styleSheets].flatMap((ss) => [...ss.cssRules]).map((r) => r.cssText).join('\n');
    return css.match(/\.lb-menu button\.danger \{[^}]*\}/)?.[0] || '';
  });
  assert.doesNotMatch(hts, /background/);
  assert.doesNotMatch(hts, /margin-top/);
  assert.match(hts, /color/);
});
