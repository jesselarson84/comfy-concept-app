// Batch 52: LoRA Build shows numbered steps, and a spinner + percent + elapsed time + bar in the slot of a picture being made.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startStack, ROOT } from '../unit/helpers.js';
import { launch } from './launch.js';

const SHOTS = path.join(ROOT, 'test/browser/screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
let s, browser, page;
const trainer = { status: () => ({ available: true, state: 'idle' }), view: () => ({ available: true, state: 'idle', jobs: [], now: Date.now() }), start: async () => ({}), busySlugs: () => new Set(), available: () => true, add: async () => ({ ok: true }) };
const W = Number(process.env.B52_W) || 1280;

before(async () => {
  s = await startStack({ stepMs: 20, folderWorkflows: false, retired: false, appOptions: { trainer } });
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: W, height: Number(process.env.B52_H) || 900 }, hasTouch: true });
  page = await ctx.newPage();
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
  await page.evaluate(() => window.conceptApp.loraManager.open({ tab: 'build' }));
  await page.waitForSelector('.lb-intro');
  await page.click('[data-act="lb-new"]');
  await page.waitForSelector('select.lb-kind');
  await page.click('[data-act="lb-type-next"]');
  await page.waitForSelector('[data-step="pictures"]');
});
after(async () => { await browser?.close(); await s?.close(); });

test('steps are numbered circles: done = check, now = highlighted, later = gray', async () => {
  const dots = await page.$$eval('.lb-seg .lb-dot', (d) => d.map((x) => x.textContent.trim()));
  assert.deepEqual(dots, ['', '2', '3', '4', '5', '6'], 'step 1 shows a check (an icon, no text)');
  assert.equal(await page.$$eval('.lb-seg.done .lb-dot .i-check', (x) => x.length), 1);
  assert.equal(await page.$$eval('.lb-seg.now', (x) => x.length), 1);
  assert.equal(await page.getAttribute('.lb-seg.now', 'aria-current'), 'step');
  const bg = (sel) => page.$eval(sel, (e) => getComputedStyle(e).backgroundColor);
  assert.notEqual(await bg('.lb-seg.now .lb-dot'), await bg('.lb-seg:not(.on) .lb-dot'));
  await page.evaluate(() => { window.conceptApp.loraManager.root.scrollTop = 0; });
  await page.screenshot({ path: path.join(SHOTS, 'b52-steps.png') });
});

test('the clean-start slot shows spinner, percent, elapsed time and a bar while it is made', async () => {
  await page.evaluate(() => {
    const b = window.conceptApp.loraManager.builder;
    b.p.step = 'base'; b.p.starts = b.p.starts?.length ? b.p.starts : [];
    const v = { id: 'vb', cat: 'base', status: 'making', label: 'Clean start', preset: 'x', prompt: 'x', round: 1 };
    b.p.vars = [v];
    b.queue.items.push({ key: 'k1', status: 'running', progress: 0.6, at: Date.now() - 24000 });
    b.byKey.set('k1', 'vb');
    b.paintLater();
  });
  await page.waitForSelector('[data-step="base"] .lb-live .lb-spin');
  await page.waitForFunction(() => /60%/.test(document.querySelector('.lb-live .lb-pct')?.textContent));
  assert.match(await page.textContent('.lb-live .lb-live-time'), /^0:2\d$/);
  assert.equal(await page.$eval('.lb-livebar i', (e) => e.style.width), '60%');
  assert.match(await page.textContent('.lb-live .lb-live-txt'), /Making the clean version/);
  const t1 = await page.textContent('.lb-live .lb-live-time');
  await page.waitForTimeout(1300);
  assert.notEqual(await page.textContent('.lb-live .lb-live-time'), t1, 'the clock ticks without a redraw');
  await page.screenshot({ path: path.join(SHOTS, 'b52-base-progress.png') });
});

test('Make tiles show the same, small; a waiting one says nothing but is not empty', async () => {
  await page.evaluate(() => {
    const b = window.conceptApp.loraManager.builder;
    b.p.step = 'making';
    b.p.vars = [
      { id: 'a', cat: 'poses', status: 'making', label: 'A', round: 1, preset: 'x', prompt: 'x' },
      { id: 'b', cat: 'poses', status: 'waiting', label: 'B', round: 1, preset: 'x', prompt: 'x' }];
    b.queue.items.push({ key: 'k2', status: 'running', progress: 0.25, at: Date.now() - 5000 });
    b.byKey.clear(); b.byKey.set('k2', 'a');
    b.paintLater();
  });
  await page.waitForSelector('.lb-tile .lb-live');
  assert.equal(await page.$$eval('.lb-tile .lb-live', (x) => x.length), 2);
  assert.equal(await page.$$eval('.lb-tile .lb-spin', (x) => x.filter((e) => e.offsetParent).length), 1, 'only the one being made spins');
  await page.waitForFunction(() => /25%/.test(document.querySelector('.lb-tile .lb-pct')?.textContent));
  assert.equal(await page.$eval('.lb-tile .lb-live[data-state=waiting] .lb-live-txt', (e) => e.offsetHeight > 0 && getComputedStyle(e).display !== 'none'), true, 'a waiting tile shows its text');
  await page.screenshot({ path: path.join(SHOTS, 'b52-make-progress.png') });
});

test('a job still waiting in the queue says so: no spinner, no clock', async () => {
  await page.evaluate(() => {
    const b = window.conceptApp.loraManager.builder;
    b.p.step = 'base';
    b.p.vars = [{ id: 'vw', cat: 'base', status: 'making', label: 'Clean start', preset: 'x', prompt: 'x', round: 1, promptId: 'pw' }];
    b.queue.items.push({ key: 'k3', status: 'queued', progress: 0, at: Date.now() });
    b.byKey.clear(); b.byKey.set('k3', 'vw'); b.since?.clear();
    b.paintLater();
  });
  await page.waitForSelector('[data-step="base"] .lb-live[data-state="waiting"]');
  assert.match(await page.textContent('.lb-live .lb-live-txt'), /Waiting for the PC/);
  assert.equal(await page.isVisible('.lb-live .lb-spin'), false);
  assert.equal(await page.textContent('.lb-live .lb-live-time'), '');
  // the PC starts on it: the same slot turns into "making" without a redraw
  await page.evaluate(() => { window.conceptApp.loraManager.builder.queue.items.find((i) => i.key === 'k3').status = 'running'; });
  await page.waitForSelector('.lb-live[data-state="making"] .lb-spin', { state: 'visible' });
  assert.match(await page.textContent('.lb-live .lb-live-txt'), /Making the clean version/);
});

test('a finish message that never arrives: the 5 s check picks the picture up from ComfyUI history', async () => {
  const done = await page.evaluate(async () => {
    const b = window.conceptApp.loraManager.builder;
    b.p.step = 'making';
    b.p.vars = [{ id: 'vm', cat: 'poses', status: 'making', label: 'M', preset: 'x', prompt: 'x', round: 1, promptId: 'pm' }];
    b.queue.items.push({ key: 'k4', status: 'running', progress: 0.06, at: Date.now() - 60000 });
    b.byKey.clear(); b.byKey.set('k4', 'vm'); (b.sentAt ||= new Map()).set('vm', Date.now() - 60000);
    b.comfy.history = async () => ({ status: { status_str: 'success' }, outputs: { 9: { images: [{ filename: 'lost.png', subfolder: '', type: 'output' }] } } });
    await b.syncHistory();
    return { status: b.p.vars[0].status, file: b.p.vars[0].image?.filename, followed: b.byKey.size };
  });
  assert.deepEqual(done, { status: 'done', file: 'lost.png', followed: 0 });
});
