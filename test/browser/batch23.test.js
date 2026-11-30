// Batch 23 in the app: Gemma (local) in the prompt maker next to Claude, Prompt from
// reference, Vary per picture (one prompt per picture), Pick best, Change it… in the viewer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startStack, ROOT } from '../unit/helpers.js';
import { GEMMA_12B } from '../mock-ollama.js';
import { launch } from './launch.js';

const SHOTS = path.join(ROOT, 'test/browser/screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
let s, browser, page;
const errors = [];
const app = (fn, arg) => page.evaluate(fn, arg);

before(async () => {
  s = await startStack({ stepMs: 20, folderWorkflows: false, claude: true, ollamaOptions: { extraModels: [GEMMA_12B] } });
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current && window.conceptApp.gemma.status?.available);
});
after(async () => { await browser?.close(); await s?.close(); });

const menu = async (btn, act) => { await page.click(btn); await page.click(`.amenu [data-act="${act}"]`); };

test('prompt maker with Claude off: Gemma only; it writes the prompt (free) and nothing else changes', async () => {
  await page.fill('#prompt', '');
  const before_ = await app(() => ({ ...window.conceptApp.panel.state }));
  await menu('#prompt-more', 'write-prompt');
  await page.waitForSelector('.claude-sheet[data-mode="prompt"]');
  assert.deepEqual(await page.$$eval('.claude-sheet .cl-seg button', (b) => b.map((x) => x.dataset.model)), ['gemma'], 'Claude is off: Gemma only');
  await page.fill('.claude-sheet .cl-input', 'a lighthouse in a storm');
  await page.click('.claude-sheet [data-act="send"]');
  await page.waitForFunction(() => !document.querySelector('.claude-sheet'));
  const st = await app(() => window.conceptApp.panel.state);
  assert.match(st.prompt, /a lighthouse in a storm, cinematic/);
  assert.equal(st.aspect, before_.aspect); assert.equal(st.batch, before_.batch);
});

test('with Claude on: the switch offers Gemma and Claude\'s models', async () => {
  await fetch(s.base + '/api/claude/key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'sk-ant-test-0123456789abcdefghijklmnop' }) });
  await fetch(s.base + '/api/claude', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
  await app(() => window.conceptApp.claude.loadClaude());
  await menu('#prompt-more', 'write-prompt');
  await page.waitForSelector('.claude-sheet .cl-seg');
  assert.deepEqual(await page.$$eval('.claude-sheet .cl-seg button', (b) => b.map((x) => x.dataset.model)), ['gemma', 'haiku', 'sonnet', 'opus']);
  await page.screenshot({ path: path.join(SHOTS, 'b23-prompt-maker.png') });
  await app(() => window.conceptApp.claude.sheet.close());
});

test('Vary per picture: Gemma writes one prompt per picture; Run makes that many jobs, each with its own prompt', async () => {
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

test('Pick best marks the best pictures of the session', async () => {
  await page.waitForSelector('#btn-pick-best:not([hidden])');
  await page.click('#btn-pick-best');
  await page.waitForSelector('#thumbs .thumb.rank-best');
  assert.ok(await page.locator('#thumbs .thumb.rank-best').count() >= 1);
  await page.screenshot({ path: path.join(SHOTS, 'b23-pick-best.png') });
});

test('viewer ⋮ Change it…: Gemma rewrites that picture\'s prompt from my notes and the form gets it', async () => {
  await page.click('#thumbs .thumb.s-done');
  await page.click('.viewer [data-act="more"]');
  await page.click('.amenu [data-act="change-it"]');
  await page.waitForSelector('.gm-change .cl-input');
  await page.fill('.gm-change .cl-input', 'more moody');
  await page.click('.gm-change [data-act="send"]');
  await page.waitForFunction(() => !document.querySelector('.gm-change') && /more moody, cinematic, seen: 1 picture/.test(window.conceptApp.panel.state.prompt), null, { timeout: 10000 });
  assert.equal(await page.isVisible('.viewer'), false, 'back on the form');
});

test('Prompt from reference shows only with a picture loaded', async () => {
  await page.click('#prompt-more');
  assert.equal(await page.locator('.amenu [data-act="prompt-from-ref"]').count(), 0);
  await page.keyboard.press('Escape');
  assert.deepEqual(errors, []);
});
