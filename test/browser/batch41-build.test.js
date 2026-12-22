// Batch 41 (COMFY-225): the guided LoRA builder in the real app, against the mock ComfyUI:
// new build -> type -> starting picture -> plan -> the PC makes the pictures -> keep / reject -> what is missing
// -> hand off to Train (nothing starts) -> projects list with its progress bar -> a build left and picked up again.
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
const fake = { st: { available: true, state: 'idle', families: ['zimage', 'wan22', 'flux3'] } };
const trainer = { status: () => fake.st, view: () => ({ ...fake.st, jobs: [], now: Date.now() }), start: async () => fake.st, busySlugs: () => new Set(), available: () => true, add: async (b) => ({ ok: true, b }) };
const pic = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-b41-')), 'pimbo.png');
const B = () => app(() => { const b = window.conceptApp.loraManager.builder; return { view: b.view, step: b.p?.step, vars: b.p?.vars?.map((v) => ({ cat: v.cat, status: v.status, pick: v.pick, preset: v.preset })) || [] }; });

before(async () => {
  fs.writeFileSync(pic, solidPng(200, 120, 60));
  s = await startStack({ stepMs: 20, folderWorkflows: false, retired: false, appOptions: { trainer } });
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: Number(process.env.B41_W) || 1280, height: Number(process.env.B41_H) || 800 }, hasTouch: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
});
after(async () => { await browser?.close(); await s?.close(); });

test('the Build tab sits with Library, Train and Queue, and starts empty with an explanation', async () => {
  await app(() => window.conceptApp.loraManager.open({ tab: 'build' }));
  await page.waitForSelector('.lb-intro');
  assert.deepEqual(await page.$$eval('.lm-tab', (b) => b.map((x) => x.textContent)), ['Library', 'Build', 'Train', 'Queue']);
  assert.match(await page.textContent('.lb-intro'), /Make a LoRA from one good picture/);
  await page.screenshot({ path: path.join(SHOTS, 'b41-build-empty.png') });
});

test('type -> starting picture (the + sheet) -> name, rare trigger, class word -> plan', async () => {
  await page.click('[data-act="lb-new"]');
  await page.waitForSelector('.lb-kind');
  await page.click('.lb-kind .dd-btn');
  const types = await page.$$eval('.dd-pop .dd-opt', (o) => o.map((x) => x.firstChild.textContent));
  await page.keyboard.press('Escape');
  assert.equal(await page.$eval('.lb-kind', (x) => x.value), 'character', 'Character is the default'); assert.ok((await page.textContent('.lb-kindhint')).length > 10);
  assert.deepEqual(types, ['Character', 'Style / rendering look', 'Theme / design language', 'Environment / location', 'Architecture', 'Mood / lighting', 'Hard-surface asset collection', 'Concept (pose, action, effect)']);
  await page.click('[data-act="lb-type-next"]');
  await page.waitForSelector('[data-step="pictures"]');
  assert.equal(await page.isDisabled('[data-act="lb-pictures-next"]'), true, 'at least one picture first');
  assert.match(await page.textContent('.lb-stepno'), /Step 2 of 6 · Pictures/);
  await page.click('[data-act="lb-plus"]');
  await page.waitForSelector('.lb-plus');
  assert.deepEqual(await page.$$eval('.lb-plus .sheet-row', (r) => r.map((x) => x.querySelector('span').firstChild.textContent)), ['Camera', 'Files on this device', 'Comfy UI']);
  assert.equal(await page.getAttribute('.lb-plus input[data-src="camera"]', 'capture'), 'environment');
  await page.setInputFiles('.lb-plus input[data-src="files"]', pic);
  await page.waitForSelector('.lb-pgrid3 .lb-ptile');
  assert.equal(await page.textContent('.lb-pgrid3 .lb-badge'), 'Main');
  await page.fill('input[aria-label="Name"]', 'Pimbo');
  assert.match(await page.getAttribute('input[aria-label="Trigger word"]', 'placeholder'), /^pimbo\dx$/);
  await page.fill('input[aria-label="Trigger word"]', 'sarah');
  assert.match(await page.textContent('.lt-trigadv'), /common first name/);
  await page.fill('input[aria-label="Trigger word"]', '');
  await page.fill('input[aria-label="Class word"]', 'robot');
  assert.match(await page.textContent('.lt-useline'), /Use it like: pimbo\dx robot, /);
  await page.screenshot({ path: path.join(SHOTS, 'b41-build-pictures.png') });
  await page.click('[data-act="lb-pictures-next"]');
  // batch 49: a character first gets a clean start (same person, plain background); the others are made from it
  await page.waitForSelector('[data-step="base"]', { timeout: 15000 });
  assert.match(await page.textContent('[data-step="base"]'), /Same robot, no room/);
  await page.waitForFunction(() => !document.querySelector('[data-act="lb-base-use"]')?.disabled, null, { timeout: 20000 });
  const base = await app(() => window.conceptApp.loraManager.builder.p.vars.filter((v) => v.cat === 'base').map((v) => ({ round: v.round, preset: v.preset, prompt: v.prompt })));
  assert.ok(base.length >= 1 && base.length <= 3, 'the grey check may remake the solid-colour test picture (up to 2 more)'); assert.equal(base[0].round, 0); assert.match(base[0].prompt, /neutral mid-grey studio background[^]*no furniture, no props/);
  await page.click('[data-act="lb-base-use"]');
  await page.waitForSelector('[data-step="plan"]');
  assert.ok(await app(() => window.conceptApp.loraManager.builder.p.baseImg?.filename), 'the clean start is the base of the rest');
  assert.deepEqual(await page.$$eval('.lb-chip[data-change]', (b) => b.map((x) => x.textContent.trim())), ['New angle', 'New pose', 'New place', 'New outfit', 'New light', 'Close-ups'], 'a robot has close-ups instead of expressions');
  assert.ok(await page.$('.lb-cleanbig img'), 'the clean start is shown big on the plan screen');
  assert.match(await page.textContent('.lb-see'), /What I see/);
  assert.equal(await page.$$eval('.lb-see .lb-chip', (c) => c.length), 2);
  assert.match(await page.textContent('.lb-turn'), /Turnaround: 7 views, always made[^]*back-left/);
  assert.match(await page.textContent('.lb-total'), /14 new pictures plus the 7 turnaround views/);
  assert.match(await page.textContent('[data-act="lb-make"]'), /Make the first 25/);
  const starts = await app(() => window.conceptApp.loraManager.builder.p.starts);
  assert.equal(starts.length, 1); assert.match(starts[0].subfolder, /^concept-build\/lb/);
  await page.screenshot({ path: path.join(SHOTS, 'b41-build-plan.png') });
});

test('make pictures with the presets: the PC makes them, they arrive, and picking works', async () => {
  // a small plan: only 2 poses (the mock has no Camera Angles model, so angles are tested separately)
  // 2 pictures, no angle shots (the mock has no Camera Angles model, so angles are tested separately)
  // the turnaround (7 Camera Angles views) is made with the first Make; the mock has no Camera Angles model, so a made one stands in for it
  await app(() => { const b = window.conceptApp.loraManager.builder; b.p.vars.push({ id: 'vturn', cat: 'angles', label: 'Back view', preset: 'ai:wf-camera-angles', prompt: '', settings: {}, from: 0, status: 'done', image: { filename: 'turn.png', subfolder: '', type: 'output' }, pick: 'reject', round: 1 }); });
  await page.click('.lb-chip[data-change="angle"]');
  await page.click('.lb-chip[data-change="expression"]'); // no face close-ups in this small plan
  for (let i = 0; i < 6; i++) await page.click('[data-act="lb-less"]');
  assert.match(await page.textContent('.lb-total'), /2 new pictures/);
  await page.click('[data-act="lb-make"]');
  await page.waitForSelector('[data-step="making"]');
  await page.waitForFunction(() => window.conceptApp.loraManager.builder.p.vars.every((v) => v.status === 'done'), null, { timeout: 20000 }).catch(async () => { console.log('VARS', JSON.stringify(await app(() => ({ e: window.conceptApp.loraManager.builder.error, v: window.conceptApp.loraManager.builder.p.vars })))); });
  const st = await B();
  assert.deepEqual(st.vars.filter((v) => v.cat !== 'base' && v.cat !== 'angles').map((v) => v.preset), ['ai:flux3-klein-edit', 'ai:flux3-klein-edit']);
  assert.equal(errors.length, 0, errors.join('\n'));
  await page.screenshot({ path: path.join(SHOTS, 'b41-build-making.png') });
  await page.click('[data-act="lb-to-pick"]');
  await page.waitForSelector('[data-step="pick"] .lb-big');
  await page.click('[data-act="lb-keep"]');
  await page.waitForSelector('.lb-big');
  await page.click('[data-act="lb-reject"]');
  await page.waitForSelector('.lb-why');
  await page.click('.lb-why [data-reason="Wrong look"]');
  assert.deepEqual((await B()).vars.filter((v) => v.cat !== 'base' && v.cat !== 'angles').map((v) => v.pick), ['keep', 'reject']);
  assert.equal(await app(() => window.conceptApp.loraManager.builder.p.vars.filter((v) => v.cat !== 'angles' && v.cat !== 'base')[1].reason), 'Wrong look');
  await page.screenshot({ path: path.join(SHOTS, 'b41-build-pick.png') });
  await page.click('[data-act="lb-to-gaps"]');
  await page.waitForSelector('[data-step="gaps"] .lb-cov');
  assert.match(await page.textContent('[data-step="gaps"]'), /What your set covers/);
  assert.match(await page.textContent('[data-step="gaps"]'), /3 pictures kept so far[^]*Training wants at least 15/);
  await page.screenshot({ path: path.join(SHOTS, 'b41-build-gaps.png') });
});

test('hand off: the kept pictures, name, rare trigger, class word and type are in Train; nothing starts', async () => {
  await page.click('[data-act="lb-to-handoff"]');
  await page.waitForSelector('[data-step="handoff"]');
  assert.match(await page.textContent('[data-step="handoff"]'), /Train needs at least 15 pictures \(you have 3\)/);
  assert.match(await page.textContent('[data-step="handoff"]'), /500 steps \(about 26 min\)/);
  await page.click('[data-act="lb-open-train"]');
  await page.waitForSelector('.lm-tab.on[data-tab="train"]');
  assert.equal(await page.inputValue('input[aria-label="Name"]'), 'Pimbo');
  assert.match(await page.inputValue('input[aria-label="Class word"]'), /robot/);
  assert.match(await page.getAttribute('input[aria-label="Trigger word"]', 'placeholder'), /^pimbo\dx$/);
  assert.equal(await page.$$eval('.lt-grid .lt-tile', (t) => t.length), 3, 'the starting picture + the clean start + the kept one');
  assert.equal(await app(() => window.conceptApp.loraManager.draft.family), 'flux3');
  assert.equal(await app(() => window.conceptApp.loraManager.settingsFor().steps), 500, 'the rough round');
  assert.equal(await app(() => window.conceptApp.loraManager.settingsFor().sampleEvery), 0, 'no Klein previews');
  assert.match(await page.textContent('.lt-useline'), /Use it like: pimbo\dx robot/);
  await page.screenshot({ path: path.join(SHOTS, 'b41-build-train.png') });
});

test('the build is a saved project: the list shows its bar; leaving and coming back keeps everything', async () => {
  await page.click('.lm-tab[data-tab="build"]');
  await page.waitForSelector('[data-step="training"]');
  assert.match(await page.textContent('[data-step="training"]'), /Waiting for you to add it to the queue/);
  await page.click('[data-act="lb-back"]');
  await page.waitForSelector('.lb-row');
  const row = await page.$eval('.lb-row', (r) => ({ name: r.querySelector('.lm-name').textContent, meta: r.querySelector('.lm-meta').textContent, bar: r.querySelector('.lb-bar').className, now: r.querySelector('.lb-bar').getAttribute('aria-valuenow') }));
  assert.equal(row.name, 'Pimbo'); assert.match(row.meta, /Character/);
  assert.match(row.bar, /you/); assert.ok(Number(row.now) > 70, `the bar is far along (${row.now} %)`);
  await page.screenshot({ path: path.join(SHOTS, 'b41-build-list.png') });
  await page.reload();
  await page.waitForFunction(() => window.conceptApp?.current);
  await app(() => window.conceptApp.loraManager.open({ tab: 'build' }));
  await page.waitForSelector('.lb-row [data-act="lb-open"]');
  await page.click('.lb-row [data-act="lb-open"]');
  await page.waitForSelector('[data-step="training"]');
  const p = await app(() => window.conceptApp.loraManager.builder.p);
  assert.equal(p.vars.filter((v) => v.cat !== 'base').length, 3); assert.equal(p.name, 'Pimbo'); assert.equal(p.trainedSlug, 'pimbo');
});

test('no pictures are made while a LoRA trains', async () => {
  fake.st = { available: true, state: 'training', running: true, name: 'Pimbo', slug: 'pimbo', family: 'flux3', steps: 500, value: 10, max: 500 };
  const r = await app(async () => {
    const b = window.conceptApp.loraManager.builder;
    b.p.vars.push({ id: 'vx', cat: 'poses', label: 'x', preset: 'ai:flux3-klein-edit', prompt: 'x', settings: {}, from: 0, status: 'waiting', pick: null, round: 1 });
    await b.submitWaiting();
    return b.p.vars.at(-1).status;
  });
  assert.equal(r, 'waiting', 'it stays waiting');
  assert.match(await page.textContent('#toast'), /is training/);
  fake.st = { available: true, state: 'idle', families: ['flux3'] };
});

// batch 49: the walkthrough: every step has its card and "Next:" line, and every box has an info icon with text
test('every field of the builder has an ⓘ with what it is, an example and what happens if it is wrong', async () => {
  await page.click('.lb-row [data-act="lb-open"]').catch(() => {});
  const walk = [];
  const check = async (step) => {
    await page.waitForSelector(`[data-step="${step}"]`);
    const r = await page.evaluate((st) => {
      const root = document.querySelector(`[data-step="${st}"]`);
      const bad = [];
      for (const el of root.querySelectorAll('input.lt-input, select.lt-input, .dd, textarea.lt-input, .lb-stepper')) {
        const row = el.closest('.lb-plan-row');
        const label = row ? row : el.previousElementSibling?.classList.contains('lt-label') ? el.previousElementSibling : (el.previousElementSibling?.previousElementSibling?.classList.contains('lt-label') ? el.previousElementSibling.previousElementSibling : null);
        if (!label?.querySelector('.info-btn')) bad.push(el.getAttribute('aria-label') || el.className);
      }
      const guide = document.querySelector(`[data-guide="${st}"]`), next = document.querySelector(`[data-next="${st}"]`);
      return { bad, guide: !!guide && guide.textContent.length > 60, next: !!next };
    }, step);
    walk.push(step);
    assert.deepEqual(r.bad, [], `${step}: fields without an ⓘ`);
    assert.ok(r.guide, `${step}: the what-happens-here card`); assert.ok(r.next, `${step}: the Next: line`);
  };
  for (const st of ['pictures', 'plan', 'base', 'gaps', 'handoff', 'training', 'round2']) { await app((x) => window.conceptApp.loraManager.builder.go(x), st); await check(st); }
  await app(() => window.conceptApp.loraManager.builder.go('pictures')); await page.waitForSelector('[data-step="pictures"]');
  await page.click('[data-step="pictures"] .info-btn[data-field="trigger"]');
  await page.waitForSelector('.info-pop:not([hidden])');
  const t = await page.textContent('.info-pop');
  assert.match(t, /What it is/); assert.match(t, /Example/); assert.match(t, /pimbo7x/); assert.match(t, /If it is empty or wrong/);
  assert.equal(walk.length, 7);
});
