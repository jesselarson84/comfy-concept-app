// Batch 51: the top-bar Claude button on a LoRA build step edits the picture on screen (clean start: 'undershirt').
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { startStack, ROOT } from '../unit/helpers.js';
import { launch } from './launch.js';

const SHOTS = path.join(ROOT, 'test/browser/screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
let s, browser, page;
const errors = [];
/** A real (decodable) 16x16 PNG of one colour. */
function solidPng(r, g, b) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(16, 0); ihdr.writeUInt32BE(16, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: 16 }, () => Buffer.from([0, ...Array.from({ length: 16 }, () => [r, g, b]).flat()])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const app = (fn, arg) => page.evaluate(fn, arg);
const trainer = { status: () => ({ available: true, state: 'idle', families: ['zimage', 'flux3'] }), view: () => ({ available: true, state: 'idle', jobs: [], now: Date.now() }), start: async () => ({}), busySlugs: () => new Set(), available: () => true, add: async (b) => ({ ok: true, b }) };
const pic = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-b51-')), 'pimbo.png');
const post = (p, b) => fetch(s.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });

before(async () => {
  fs.writeFileSync(pic, solidPng(200, 120, 60));
  s = await startStack({ stepMs: 20, folderWorkflows: false, retired: false, claude: true, appOptions: { trainer } });
  await post('/api/claude/key', { key: 'sk-ant-test-0123456789abcdefghijklmnop' });
  await post('/api/claude', { enabled: true });
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current && window.conceptApp.claude.status?.enabled);
});
after(async () => { await browser?.close(); await s?.close(); });

test('on the clean start step the Claude button sees the picture and "undershirt" queues a Klein edit as the new candidate', async () => {
  await app(() => window.conceptApp.loraManager.open({ tab: 'build' }));
  await page.click('[data-act="lb-new"]');
  await page.click('[data-act="lb-type-next"]');
  await page.click('[data-act="lb-plus"]');
  await page.setInputFiles('.lb-plus input[data-src="files"]', pic);
  await page.waitForSelector('.lb-pgrid3 .lb-ptile');
  await page.fill('input[aria-label="Name"]', 'Pimbo');
  await page.click('[data-act="lb-pictures-next"]');
  await page.waitForSelector('[data-step="base"]', { timeout: 15000 });
  await page.waitForFunction(() => !document.querySelector('[data-act="lb-base-use"]')?.disabled, null, { timeout: 20000 });
  await app(() => sessionStorage.removeItem('claudeChat.v1'));
  const nBase = await app(() => window.conceptApp.loraManager.builder.p.vars.filter((v) => v.cat === 'base').length); // the grey check may have remade the solid-colour test picture
  await page.click('.claude-fab');
  await page.waitForSelector('.claude-sheet[data-screen="lora-build"]');
  assert.match(await page.textContent('.claude-sheet [data-act="chat-screen"]'), /LoRA Build, Pimbo/);
  assert.equal(await page.$$eval('.claude-sheet .cl-bigpic img', (x) => x.length), 1, 'the clean start picture is shown big in the panel');
  await page.fill('.claude-sheet .cl-input', 'UNDERSHIRT make him wear an undershirt');
  await page.click('.claude-sheet [data-act="send"]');
  await page.waitForSelector('.claude-sheet .cl-changed', { timeout: 15000 });
  assert.match(await page.textContent('.claude-sheet .cl-changed'), /picture edit queued/);
  const reqs = await (await fetch(s.claudeBase + '/mock/requests')).json();
  assert.ok(reqs[0].body.tools.some((t) => t.name === 'edit_build_picture'));
  assert.equal(reqs[0].body.messages.at(-1).content.filter((c) => c.type === 'image').length, 1);
  // the edit's result shows big in the chat with Before / After; the picture opens full screen and a tap closes it
  await page.waitForSelector('.claude-sheet .cl-ba .cl-bigpic');
  assert.equal(await page.$$eval('.claude-sheet .cl-ba .cl-seg button', (b) => b.map((x) => x.textContent)).then((x) => x.join()), 'Before,After');
  await page.waitForSelector('.claude-sheet .cl-ba .cl-bigpic img', { timeout: 30000 });
  await page.click('.claude-sheet .cl-ba .cl-bigpic');
  await page.waitForSelector('.cl-full img');
  await page.screenshot({ path: path.join(SHOTS, 'b56-claude-full.png') });
  await page.mouse.click(300, 300);
  await page.waitForSelector('.cl-full', { state: 'detached' });
  await page.screenshot({ path: path.join(SHOTS, 'b56-claude-panel.png') });
  await app(() => window.conceptApp.claude.chat.close());
  await page.waitForFunction((n) => window.conceptApp.loraManager.builder.p.vars.filter((v) => v.cat === 'base').length >= n + 1, nBase, { timeout: 10000 });
  const vars = await app(() => window.conceptApp.loraManager.builder.p.vars.filter((v) => v.cat === 'base').map((v) => ({ pick: v.pick, preset: v.preset, prompt: v.prompt, src: v.src, status: v.status })));
  assert.equal(vars[nBase - 1].pick, 'reject');
  const last = vars[nBase];
  assert.equal(last.preset, 'ai:flux3-klein-edit');
  assert.match(last.prompt, /Also change ONLY this about them: he is wearing a white undershirt\./);
  assert.ok(last.src?.filename, 'edited from the picture on screen');
  await page.waitForFunction(() => window.conceptApp.loraManager.builder.p.vars.filter((v) => v.cat === 'base')[0].status && window.conceptApp.loraManager.builder.p.vars.filter((v) => v.cat === 'base').every((v) => v.status === 'done'), null, { timeout: 20000 });
  assert.equal(errors.length, 0, errors.join('\n'));
  await page.screenshot({ path: path.join(SHOTS, 'b51-claude-edit.png') });
});

test('from the Plan step, tapping Pictures goes back to the clean start screen (not the add-pictures screen)', async () => {
  await page.waitForFunction(() => !document.querySelector('[data-act="lb-base-use"]')?.disabled, null, { timeout: 20000 });
  await page.click('[data-act="lb-base-use"]');
  await page.waitForSelector('[data-step="plan"]');
  await page.click('[data-act="lb-goto"][data-step="base"]');
  await page.waitForSelector('[data-step="base"]');
  assert.match(await page.textContent('.lb-step[data-step="base"]'), /Same person, no room/);
  await page.click('[data-act="lb-base-use"]');
  await page.waitForSelector('[data-step="plan"]');
  // Keep clothing on turns New outfit off; off turns it back on
  await page.click('.lb-see .lb-chip[data-keep="clothing"]');
  assert.equal(await page.getAttribute('.lb-chip[data-change="outfit"]', 'aria-pressed'), 'false');
  await page.click('.lb-see .lb-chip[data-keep="clothing"]');
  assert.equal(await page.getAttribute('.lb-chip[data-change="outfit"]', 'aria-pressed'), 'true');
  await page.screenshot({ path: path.join(SHOTS, 'b56-plan.png') });
  assert.equal(errors.length, 0, errors.join('\n'));
});
