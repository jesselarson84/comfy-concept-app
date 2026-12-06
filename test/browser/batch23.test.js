// Batch 23 in the app: the local model in the prompt maker next to Claude, Vary per
// picture (one prompt per picture), Change it… in the viewer.
// Batch 36: Qwen 4 replaced Qwen: auto-check after a run (best / ⚠ badges, the viewer's
// "Qwen found a problem" with Keep / Re-roll), Prompt from a photo…, variants Tonight.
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
  s = await startStack({ stepMs: 20, folderWorkflows: false, claude: true });
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current && window.conceptApp.qwen.status?.available);
});
after(async () => { await browser?.close(); await s?.close(); });

const menu = async (btn, act) => { await page.click(btn); await page.click(`.amenu [data-act="${act}"]`); };

test('prompt maker with Claude off: Qwen only; it writes the prompt (free) and nothing else changes', async () => {
  await page.fill('#prompt', '');
  const before_ = await app(() => ({ ...window.conceptApp.panel.state }));
  await menu('#prompt-more', 'write-prompt');
  await page.waitForSelector('.claude-sheet[data-mode="prompt"]');
  assert.equal(await page.locator('.claude-sheet .cl-seg').count(), 0, 'Qwen only: no switch');
  await page.fill('.claude-sheet .cl-input', 'a lighthouse in a storm');
  await page.click('.claude-sheet [data-act="send"]');
  await page.waitForFunction(() => !document.querySelector('.claude-sheet'));
  const st = await app(() => window.conceptApp.panel.state);
  assert.match(st.prompt, /a lighthouse in a storm, cinematic/);
  assert.equal(st.aspect, before_.aspect); assert.equal(st.batch, before_.batch);
});

test('batch 31: with Claude on the prompt maker is still Qwen only (Claude lives in the one chat button)', async () => {
  await fetch(s.base + '/api/claude/key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'sk-ant-test-0123456789abcdefghijklmnop' }) });
  await fetch(s.base + '/api/claude', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
  await app(() => window.conceptApp.claude.loadClaude());
  await menu('#prompt-more', 'write-prompt');
  await page.waitForSelector('.claude-sheet[data-mode="prompt"]');
  assert.equal(await page.locator('.claude-sheet .cl-seg, .claude-sheet .claude-logo').count(), 0);
  await page.screenshot({ path: path.join(SHOTS, 'b23-prompt-maker.png') });
  await app(() => window.conceptApp.claude.sheet.close());
});

test('Vary per picture: Qwen writes one prompt per picture; Run makes that many jobs, each with its own prompt', async () => {
  await page.fill('#prompt', 'a red rocket'); await page.locator('#prompt').dispatchEvent('input');
  await page.fill('#batch', '3'); await page.locator('#batch').dispatchEvent('change');
  await menu('#prompt-more', 'vary-per-picture');
  await page.waitForSelector('.gm-sheet .gm-var');
  assert.equal(await page.locator('.gm-sheet .gm-var').count(), 3);
  await page.screenshot({ path: path.join(SHOTS, 'b23-variations.png') });
  await page.click('.gm-sheet [data-act="run-variations"]');
  await page.waitForFunction(() => window.conceptApp.queue.items.filter((i) => i.status === 'done').length >= 3, null, { timeout: 20000 });
  const prompts = await app(() => window.conceptApp.queue.items.map((i) => i.meta.prompt));
  assert.deepEqual(prompts.slice(-3), ['a red rocket, take 1', 'a red rocket, take 2', 'a red rocket, take 3']);
  await page.waitForFunction(() => !window.conceptApp.lock.locked());
});

test('batch 36: after the run Qwen checks every picture by itself: "Qwen checked 3" and teal best badges', async () => {
  await page.waitForSelector('#qwen-checked:not([hidden])', { timeout: 10000 });
  assert.match(await page.textContent('#qwen-checked'), /Qwen checked 3/);
  assert.ok(await page.locator('#thumbs .thumb.rank-best').count() >= 1);
  assert.equal(await page.locator('#btn-pick-best:not([hidden])').count(), 0, 'Pick best take is for video takes only');
  await page.screenshot({ path: path.join(SHOTS, 'b36-auto-check.png') });
});

test('batch 36: a picture with a problem gets an amber "⚠ hands"; the viewer says what is wrong; Re-roll makes one more with a new seed', async () => {
  await page.fill('#prompt', 'BROKEN hands'); await page.locator('#prompt').dispatchEvent('input');
  await page.fill('#batch', '1'); await page.locator('#batch').dispatchEvent('change');
  await page.click('#btn-generate');
  await page.waitForSelector('#thumbs .thumb.rank-flag', { timeout: 20000 });
  assert.match(await page.textContent('#thumbs .thumb.rank-flag'), /⚠ hands/);
  const n = await app(() => window.conceptApp.queue.items.length);
  const seed = await app(() => window.conceptApp.queue.items.at(-1).meta.seed);
  await page.click('#thumbs .thumb.rank-flag');
  await page.waitForSelector('.viewer-problem:not([hidden])');
  assert.match(await page.textContent('.viewer-problem'), /Qwen found a problem[\s\S]*Melted fingers/);
  await page.screenshot({ path: path.join(SHOTS, 'b36-viewer-problem.png') });
  await page.click('.viewer-problem [data-act="reroll"]');
  await page.waitForFunction((k) => window.conceptApp.queue.items.length === k + 1 && window.conceptApp.queue.items.at(-1).status === 'done', n, { timeout: 20000 });
  assert.notEqual(await app(() => window.conceptApp.queue.items.at(-1).meta.seed), seed);
  await page.waitForFunction(() => !window.conceptApp.lock.locked());
});

test('batch 36: Prompt from a photo… writes a prompt from a phone photo; the chip says it is not a reference', async () => {
  const chooser = page.waitForEvent('filechooser');
  await menu('#prompt-more', 'prompt-from-photo');
  await (await chooser).setFiles({ name: 'mood.png', mimeType: 'image/png', buffer: fs.readFileSync(path.join(ROOT, 'app/icons/icon-192.png')) });
  await page.waitForSelector('.qw-chip:not([hidden]) [data-act="photo-again"]:not([disabled])', { timeout: 10000 });
  assert.match(await page.textContent('.qw-chip'), /Written by Qwen from your photo[\s\S]*not used as a reference/);
  assert.match(await app(() => window.conceptApp.panel.state.prompt), /seen: 1 picture/);
  await page.screenshot({ path: path.join(SHOTS, 'b36-photo-prompt.png') });
  await page.click('.qw-chip [data-act="photo-remove"]');
  assert.equal(await page.locator('.qw-chip:not([hidden])').count(), 0);
});

test('viewer ⋮ Change it…: Qwen rewrites that picture\'s prompt from my notes and the form gets it', async () => {
  await page.click('#thumbs .thumb.s-done');
  await page.click('.viewer [data-act="more"]');
  await page.click('.amenu [data-act="change-it"]');
  await page.waitForSelector('.gm-change .cl-input');
  await page.fill('.gm-change .cl-input', 'more moody');
  await page.click('.gm-change [data-act="send"]');
  await page.waitForFunction(() => !document.querySelector('.gm-change') && /more moody, cinematic, seen: 1 picture/.test(window.conceptApp.panel.state.prompt), null, { timeout: 10000 });
  assert.equal(await page.isVisible('.viewer'), false, 'back on the form');
});

test('batch 36: Vary per picture → Tonight puts the variants in the Batch as one set starting at 11:30 PM', async () => {
  await page.fill('#prompt', 'a red rocket'); await page.locator('#prompt').dispatchEvent('input');
  await page.fill('#batch', '7'); await page.locator('#batch').dispatchEvent('change');
  await menu('#prompt-more', 'vary-per-picture');
  await page.waitForSelector('.gm-sheet [data-act="tonight"]');
  assert.match(await page.textContent('.gm-sheet'), /Pictures each/);
  await page.click('.gm-sheet [data-act="tonight"]');
  await page.waitForSelector('.batch-sheet .bs-vset');
  assert.match(await page.textContent('.batch-sheet .bs-vset'), /Qwen variants of "a red rocket"/);
  assert.match(await page.textContent('.batch-sheet'), /Variant 1 of 7/);
  assert.match(await page.textContent('.batch-sheet .bs-vmore'), /\+ 2 more variants/);
  const d = await (await fetch(s.base + '/api/schedule')).json();
  assert.equal(d.state, 'scheduled');
  assert.equal(new Date(d.start.at).getHours() * 60 + new Date(d.start.at).getMinutes(), 23 * 60 + 30);
  await page.screenshot({ path: path.join(SHOTS, 'b36-variants-tonight.png') });
  await fetch(s.base + '/api/schedule/stop', { method: 'POST' }).catch(() => {});
  assert.deepEqual(errors, []);
});
