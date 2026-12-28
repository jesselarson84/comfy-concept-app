// Batch 31 in the app: the LoRA Manager (Library / Train / Queue) and the one Claude
// button on the LoRA Train screen (it writes the preview prompts, never starts anything).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { startStack, ROOT } from '../unit/helpers.js';
import { launch } from './launch.js';

const SHOTS = path.join(ROOT, 'test/browser/screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
let s, browser, page;
const errors = [];
const app = (fn, arg) => page.evaluate(fn, arg);
/** A real (decodable) 16x16 PNG of one colour. */
function solidPng(r, g, b) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(16, 0); ihdr.writeUInt32BE(16, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: 16 }, () => Buffer.from([0, ...Array.from({ length: 16 }, () => [r, g, b]).flat()])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const claudeReqs = async () => (await fetch(s.claudeBase + '/mock/requests')).json();

// A stand-in trainer (AI Toolkit "installed"): keeps what was queued.
const added = [];
const trainer = {
  status: () => ({ available: true, state: 'idle', families: ['zimage', 'wan22'], active: false, startAt: null, waiting: added.length }),
  view: () => ({ available: true, state: 'idle', active: false, startAt: null, now: Date.now(), jobs: added.map((b, i) => ({ id: `t${i}`, family: b.family, name: b.name, slug: b.slug, steps: b.settings.steps, state: 'waiting', value: 0, max: b.settings.steps, createdAt: Date.now(), settings: b.settings, samplePrompts: b.samplePrompts, pictures: b.pictures, log: [], checkpoints: [], files: [] })) }),
  add: async (b) => { added.push(b); return { id: `t${added.length - 1}` }; },
  busySlugs: () => new Set(added.map((b) => b.slug)), available: () => true,
  start: async () => trainer.status(), stop: () => trainer.view(), remove: async () => trainer.view(), order: () => trainer.view(), schedule: () => trainer.view(), startNow: async () => trainer.view(), clearFinished: () => trainer.view(),
};

before(async () => {
  s = await startStack({ stepMs: 20, folderWorkflows: false, retired: false, claude: true, appOptions: { trainer } });
  await fetch(s.base + '/api/claude/key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'sk-ant-test-0123456789abcdefghijklmnop' }) });
  await fetch(s.base + '/api/claude', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current && window.conceptApp.claude.status?.enabled);
});
after(async () => { await browser?.close(); await s?.close(); });

test('the LoRA button opens the LoRA Manager: Library lists ComfyUI\'s LoRAs (no Lightning helpers); the form hides', async () => {
  await page.$eval('#nav-loras', (b) => b.click());
  await page.waitForSelector('.lora-manager .lm-row');
  assert.equal(await page.getAttribute('#nav-loras', 'aria-pressed'), 'true');
  assert.deepEqual(await page.$$eval('.lora-manager .lm-tab', (b) => b.map((x) => x.textContent)), ['Library', 'Build', 'Train', 'Queue']);
  assert.deepEqual(await page.$$eval('.lora-manager .lm-name', (b) => b.map((x) => x.textContent)), ['FLUX-dev-lora-Logo-Design', 'Remove Lighting']); // the Union Control IC-LoRA is hidden like Lightning
  assert.equal(await page.isVisible('#btn-generate'), false, 'Run hides while it is open');
  await page.screenshot({ path: path.join(SHOTS, 'b31-library.png') });
  // details: a LoRA made elsewhere says what is unknown
  await page.click('.lora-manager .lm-row');
  await page.waitForSelector('.lora-manager .lm-detail');
  assert.match(await page.textContent('.lora-manager .lm-detail'), /unknown \(made elsewhere\)/);
  await page.click('.lora-manager [data-act="lm-back"]');
  await page.waitForSelector('.lora-manager .lm-row');
});

test('Train: Advanced is collapsed with today\'s values; Style fills in its own; 15 pictures -> captions -> preview prompts from the trigger', async () => {
  await page.click('.lora-manager .lm-tab[data-tab="train"]');
  await page.waitForSelector('.lora-manager details.lm-adv');
  assert.equal(await page.getAttribute('.lora-manager details.lm-adv', 'open'), null, 'collapsed');
  await page.click('.lora-manager details.lm-adv summary');
  assert.equal(await page.inputValue('.lm-adv [data-key="rank"]'), '16');
  assert.equal(await page.inputValue('.lm-adv [data-key="saveEvery"]'), '250');
  await page.click('.lora-manager .lt-seg [data-v="style"]');
  assert.equal(await page.inputValue('.lm-adv [data-key="rank"]'), '32', 'Style preset');
  assert.match(await page.textContent('.lora-manager .lm-adv'), /untested guesses/);
  await page.click('.lora-manager .lt-seg [data-v="character"]');
  await page.screenshot({ path: path.join(SHOTS, 'b31-train.png') });
  await page.setInputFiles('.lora-manager input[type="file"]', Array.from({ length: 15 }, (_, i) => ({ name: `p${i}.png`, mimeType: 'image/png', buffer: solidPng(i * 15, 90, 200) })));
  await page.fill('.lora-manager .lt-input[aria-label="Name"]', 'Keeper');
  await page.click('.lora-manager [data-act="lt-captions"]');
  await page.waitForSelector('.lora-manager .lm-sp', { timeout: 20000 });
  assert.deepEqual(await page.$$eval('.lora-manager .lm-sp', (t) => t.map((x) => x.value)), ['keeper3x, portrait', 'keeper3x, full body', 'keeper3x in a forest, side view']);
  assert.match(await page.textContent('.lora-manager'), /Tell Claude \(bottom right\)/);
});

test('the Claude button on LoRA Train: label, the job and its pictures; it writes the preview prompts and starts nothing', async () => {
  await app(() => sessionStorage.removeItem('claudeChat.v1'));
  await page.click('.claude-fab');
  await page.waitForSelector('.claude-sheet[data-screen="lora-train"]');
  assert.equal(await page.textContent('.claude-sheet [data-act="chat-screen"]'), 'Image LoRA Train');
  // the training pictures are files on this device: the big slot shows them too (it stopped the panel from painting)
  await page.waitForFunction(() => { const i = document.querySelector('.claude-sheet .cl-bigpic img'); return i?.src.startsWith('blob:') && i.naturalWidth === 16; });
  assert.match(await page.textContent('.claude-sheet .cl-attach-note'), /12 pictures sent with each message/);
  await page.fill('.claude-sheet .cl-input', 'SAMPLES she should keep her red coat');
  await page.click('.claude-sheet [data-act="send"]');
  await page.waitForSelector('.claude-sheet .cl-changed');
  assert.match(await page.textContent('.claude-sheet .cl-changed'), /2 preview prompts written/);
  const req = (await claudeReqs())[0].body;
  assert.ok(req.tools.some((t) => t.name === 'set_sample_prompts'));
  const last = req.messages.at(-1).content;
  assert.equal(last.filter((c) => c.type === 'image').length, 12, 'the training pictures, up to the 12 a message');
  assert.match(last.filter((c) => c.type === 'text').map((c) => c.text).join('\n'), /\[Screen: Image LoRA Train\][^]*"trigger":"keeper3x"/);
  assert.match(await page.textContent('.claude-sheet .cl-said'), /I can see 12 picture/);
  await app(() => window.conceptApp.claude.chat.close());
  assert.deepEqual(await page.$$eval('.lora-manager .lm-sp', (t) => t.map((x) => x.value)), ['kpr, portrait', 'kpr, full body, rain']);
  assert.equal(added.length, 0, 'nothing was queued');
  await page.screenshot({ path: path.join(SHOTS, 'b31-prompts.png') });
});

test('Add to queue sends the job with its settings and prompts, then shows the Queue', async () => {
  await page.click('.lora-manager [data-act="lt-queue"]');
  await page.waitForSelector('.lora-manager .lm-tab[data-tab="queue"].on');
  assert.equal(added.length, 1);
  const b = added[0];
  assert.deepEqual([b.family, b.slug, b.kind, b.pictures, b.startNow], ['zimage', 'keeper', 'character', 15, false]);
  assert.deepEqual(b.samplePrompts, ['kpr, portrait', 'kpr, full body, rain']);
  assert.deepEqual([b.settings.rank, b.settings.saveEvery, b.settings.sampleEvery], [16, 250, 250]);
  await page.waitForSelector('.lora-manager .lm-job[data-state="waiting"]');
  assert.match(await page.textContent('.lora-manager .lm-tab[data-tab="queue"]'), /Queue \(1\)/);
  await page.screenshot({ path: path.join(SHOTS, 'b31-queue.png') });
  await page.evaluate(() => window.conceptApp.goPage('create'));
  await page.waitForSelector('.lora-manager', { state: 'hidden' });
  assert.equal(await page.isVisible('#btn-generate'), true);
});

test('no page errors in the batch 31 run', () => { assert.deepEqual(errors, []); });
