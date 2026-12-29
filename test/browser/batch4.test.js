// Batch 4 browser tests: run lock covers the whole form, reconnect banner
// grace period, info popovers, Image sub sections, canvas (node view) toggle,
// History delete error handling. Screenshots go to test/browser/screenshots/b4-*.png.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStack, ROOT } from '../unit/helpers.js';
import { launch, pickAspect, toggleFiles } from './launch.js';

const SHOTS = path.join(ROOT, 'test/browser/screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
let s, browser, ctx, page, outDir;
const errors = [];

before(async () => {
  outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-out4-'));
  fs.mkdirSync(path.join(outDir, 'concept-app'), { recursive: true });
  s = await startStack({ stepMs: 80, folderWorkflows: false, outputDir: outDir });
  browser = await launch();
  ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text() + ' @ ' + (m.location()?.url || '?')); });
  await page.goto(s.base + '/');
  await page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10);
});
after(async () => { await browser?.close(); await s?.close(); });

const app = (fn, arg) => page.evaluate(fn, arg);
const shot = (name) => page.screenshot({ path: path.join(SHOTS, `b4-${name}.png`), fullPage: false });
async function pick(id) { await page.evaluate((x) => window.conceptApp.goSection(window.conceptApp.sectionOf(x)), id); await page.click('#preset-btn'); await page.click(`#picker .ent[data-preset="${id}"] .nm`); await page.waitForFunction((x) => window.conceptApp.current?.id === x, id); }
const idle = () => page.waitForFunction(() => !document.querySelector('#btn-generate').disabled && window.conceptApp.queue.active.length === 0, null, { timeout: 20000 });
async function setBatch(n) { await page.fill('#batch', String(n)); await page.locator('#batch').dispatchEvent('change'); }

// Every form control and whether it can be used right now.
const formState = () => app(() => {
  const st = (el) => (el ? (el.tagName === 'TEXTAREA' ? !el.readOnly && el.getAttribute('aria-disabled') !== 'true' : !el.disabled) : null);
  const q = (sel) => st(document.querySelector(sel));
  return {
    prompt: q('#prompt'), ratio: q('#aspect-btn'), batch: q('#batch'), batchPlus: q('#batch-plus'),
    seedLock: q('#seed-lock'), seedDice: q('#seed-dice'), seedVal: q('#seed'),
    params: [...document.querySelectorAll('#params input, #params button:not(.info-btn)')].map(st),
    cancel: q('#btn-cancel'), history: q('#sec-files'), canvas: st(window.conceptApp.nodesBtn),
  };
});

// ---- B. no interaction while a run is going ----------------------------------
test('B: the whole form is locked during a run and comes back exactly as it was', async () => {
  await pick('ai:z-image-turbo');
  await page.fill('#prompt', 'a red mech in the rain');
  await app(() => { const d = document.querySelector('#settings'); d.open = true; });
  await setBatch(3);
  await shot('default-view');
  const before = await formState();
  assert.equal(before.prompt, true); assert.equal(before.seedVal, false, 'random seed: the value box is off before the run');
  // batch 34: Refine strength / Upscale strength are greyed out while Refine + upscale is off
  assert.ok(before.params.filter(Boolean).length >= 4);
  await page.click('#btn-generate');
  await page.waitForFunction(() => document.querySelector('#prompt').readOnly);
  const during = await formState();
  for (const k of ['prompt', 'ratio', 'batch', 'batchPlus', 'seedLock', 'seedDice', 'seedVal']) assert.equal(during[k], false, `${k} is locked`);
  assert.ok(during.params.every((x) => x === false), 'Settings are locked');
  assert.equal(during.cancel, true, 'Cancel stays usable');
  assert.equal(during.history, true, 'History stays usable');
  assert.equal(during.canvas, true, 'the canvas toggle stays usable');
  assert.equal(await page.getAttribute('#prompt', 'aria-disabled'), 'true');
  // typing does nothing; a tap on a locked stepper does nothing
  await page.click('#prompt', { force: true }); await page.keyboard.type('XYZ');
  assert.equal(await page.inputValue('#prompt'), 'a red mech in the rain');
  await page.click('#batch-plus', { force: true });
  assert.equal(await page.inputValue('#batch'), '3');
  await shot('form-locked');
  // a finished thumbnail can still be opened while the rest render
  await page.waitForFunction(() => window.conceptApp.queue.items.some((i) => i.image));
  await page.click('#thumbs .thumb.s-done');
  await page.waitForFunction(() => !document.querySelector('.viewer').hidden);
  await page.keyboard.press('Escape').catch(() => {});
  await app(() => window.conceptApp.viewer.close());
  await idle();
  assert.deepEqual(await formState(), before, 'every control is back to its pre-run state');
});

test('B: the lock lifts after an error and after Cancel', async () => {
  await page.route('**/comfy/prompt', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"boom"}}' }));
  await setBatch(1);
  await page.click('#btn-generate');
  await idle();
  assert.equal((await formState()).prompt, true, 'unlocked after a failed queue');
  await page.unroute('**/comfy/prompt');
  await setBatch(4);
  await page.click('#btn-generate');
  await page.waitForFunction(() => document.querySelector('#prompt').readOnly);
  await page.click('#btn-cancel');
  await idle();
  const st = await formState();
  assert.equal(st.prompt, true); assert.equal(st.batchPlus, true);
});

test('B: viewer Reuse waits for the run to end', async () => {
  await setBatch(2);
  await page.click('#btn-generate');
  await page.waitForFunction(() => window.conceptApp.queue.items.slice(-2).some((i) => i.image));
  const promptBefore = await page.inputValue('#prompt');
  await app(() => { const v = window.conceptApp.viewer; v.open(() => window.conceptApp.queue.items, 0); });
  await app(() => window.conceptApp.panel.state.prompt);
  const changed = await app(() => { const it = window.conceptApp.queue.items.find((i) => i.image); const before = window.conceptApp.panel.state.seed; window.conceptApp.viewer.hooks.onReuse({ ...it, meta: { ...it.meta, prompt: 'REUSED', seed: 42 } }); return window.conceptApp.panel.state.prompt === 'REUSED' || window.conceptApp.panel.state.seed !== before; });
  assert.equal(changed, false);
  assert.equal(await page.inputValue('#prompt'), promptBefore);
  await app(() => window.conceptApp.viewer.close());
  await idle();
});

// ---- C. no "Not connected" banner after switching apps ---------------------------
// Simulates Android: the page is hidden, its socket dies, then it is shown again.
const setHidden = (hidden) => app((h) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);
const bannerShown = () => app(() => !document.querySelector('#banner').hidden && /Not connected/.test(document.querySelector('#banner').textContent));

test('C: back from another app: the dead socket is replaced at once and the banner never shows', async () => {
  await page.waitForFunction(() => window.conceptApp.comfy.connected);
  await setHidden(true);
  await app(() => { window.__sockets = 0; const c = window.conceptApp.comfy; const old = c.ws; c.retry = 4; old.close(); }); // killed in the background
  await page.waitForFunction(() => !window.conceptApp.comfy.connected);
  await page.waitForTimeout(300);
  await setHidden(false);
  await page.waitForFunction(() => window.conceptApp.comfy.connected, null, { timeout: 3000 });
  for (let i = 0; i < 6; i++) { assert.equal(await bannerShown(), false); await page.waitForTimeout(800); }
});

test('C: a socket that still says "open" after a long time away is replaced on resume', async () => {
  await page.waitForTimeout(1100); // resume() runs at most once a second
  const first = await app(() => { window.__old = window.conceptApp.comfy.ws; return window.__old.readyState; });
  assert.equal(first, 1);
  await setHidden(true);
  // pretend the page was hidden 30 s ago
  await app(() => { const real = Date.now; window.__realNow = real; Date.now = () => real() + 30000; });
  await setHidden(false);
  await page.waitForFunction(() => window.conceptApp.comfy.ws !== window.__old && window.conceptApp.comfy.connected, null, { timeout: 3000 });
  assert.equal(await bannerShown(), false);
  await app(() => { Date.now = window.__realNow; });
});

test('C: when ComfyUI really is gone the banner appears after the grace period, and resume restarts it', async () => {
  await page.waitForTimeout(1100);
  await app(() => {
    const Real = window.WebSocket;
    window.__RealWS = Real;
    window.WebSocket = class extends Real { constructor(u, p) { super(window.__wsDown ? 'ws://127.0.0.1:9/' : u, p); } };
    window.__wsDown = true;
    window.conceptApp.comfy.ws.close();
  });
  await page.waitForFunction(() => !window.conceptApp.comfy.connected);
  await page.waitForTimeout(2500);
  assert.equal(await bannerShown(), false, 'not within the first seconds');
  await page.waitForFunction(() => !document.querySelector('#banner').hidden, null, { timeout: 4000 });
  assert.equal(await bannerShown(), true);
  await shot('banner-after-grace');
  await page.waitForTimeout(1100);
  await app(() => window.conceptApp.resume());
  assert.equal(await bannerShown(), false, 'resume hides it (fresh grace period)');
  await app(() => { window.__wsDown = false; window.conceptApp.resume(); });
  await page.waitForTimeout(1100);
  await app(() => window.conceptApp.resume());
  await page.waitForFunction(() => window.conceptApp.comfy.connected, null, { timeout: 4000 });
  assert.equal(await bannerShown(), false);
  await app(() => { window.WebSocket = window.__RealWS; });
});

// ---- D. (i) info popovers ------------------------------------------------------
test('D: every visible setting has an (i) button; tap opens a plain-language popover, outside tap / Escape close it', async () => {
  await pick('ai:z-image-turbo');
  await app(() => { document.querySelector('#settings').open = true; });
  const names = await page.$$eval('#panel .info-btn', (bs) => bs.filter((b) => b.offsetParent).map((b) => b.getAttribute('aria-label')));
  for (const n of ['About Prompt', 'About Aspect', 'About Batch', 'About Seed', 'About Steps', 'About Shift', 'About Sampler', 'About Scheduler']) assert.ok(names.includes(n), `${n} in ${names.join(', ')}`);
  // every labelled control in the Settings grid and the quick row has one
  const bare = await page.$$eval('#params .ctl, .quick .ctl', (cs) => cs.filter((c) => c.offsetParent && !c.querySelector('.info-btn')).map((c) => c.textContent.trim()));
  assert.deepEqual(bare, []);
  await page.click('#params .info-btn[aria-label="About Steps"]');
  await page.waitForSelector('#info-pop:not([hidden])');
  assert.match(await page.textContent('#info-pop'), /about 8 steps/);
  assert.equal(await page.getAttribute('#params .info-btn[aria-label="About Steps"]', 'aria-expanded'), 'true');
  assert.equal(await page.getAttribute('#info-pop', 'role'), 'dialog');
  await shot('info-popover');
  // the popover stays on screen
  const box = await page.$eval('#info-pop', (p) => { const r = p.getBoundingClientRect(); return { l: r.left, r: r.right, w: innerWidth }; });
  assert.ok(box.l >= 0 && box.r <= box.w, JSON.stringify(box));
  await page.click('#panel', { position: { x: 4, y: 4 } }); // outside
  await page.waitForSelector('#info-pop', { state: 'hidden' });
  await page.click('.quick .info-btn[aria-label="About Seed"]');
  assert.match(await page.textContent('#info-pop'), /same prompt, settings and seed/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#info-pop', { state: 'hidden' });
  // tapping the same (i) again closes it too
  await page.click('.quick .info-btn[aria-label="About Batch"]');
  await page.click('.quick .info-btn[aria-label="About Batch"]');
  await page.waitForSelector('#info-pop', { state: 'hidden' });
});

test('D: texts follow the preset, dimmed settings still explain themselves, and (i) works during a run', async () => {
  await pick('ai:qwen-2512-t2i');
  await app(() => { document.querySelector('#settings').open = true; });
  // Guidance is dimmed with Lightning on, but its (i) still opens
  const g = '#params .ctl[data-key="cfg"] .info-btn';
  assert.equal(await page.$eval('#params .ctl[data-key="cfg"]', (c) => c.classList.contains('is-off')), true);
  await page.click(g);
  assert.match(await page.textContent('#info-pop'), /Lightning off/);
  await page.keyboard.press('Escape');
  await pick('ai:klein-4b-edit');
  await page.click('#refs .info-btn');
  assert.match(await page.textContent('#info-pop'), /picture to edit/i);
  await page.keyboard.press('Escape');
  await page.click('.prompt-field .info-btn');
  assert.match(await page.textContent('#info-pop'), /edit instruction/);
  await page.keyboard.press('Escape');
  // during a run
  await pick('ai:z-image-turbo');
  await page.fill('#prompt', 'info during a run');
  await setBatch(2);
  await page.click('#btn-generate');
  await page.waitForFunction(() => document.querySelector('#prompt').readOnly);
  assert.equal(await page.isEnabled('.quick .info-btn[aria-label="About Seed"]'), true);
  await page.click('.quick .info-btn[aria-label="About Seed"]');
  await page.waitForSelector('#info-pop:not([hidden])');
  await page.keyboard.press('Escape');
  await idle();
});

// ---- E. Image sub sections ----------------------------------------------------
test('E: the picker splits Image into Text to Image / Image Edit / Inpainting / Upscale; the button reads Image › Text to Image › Z-Image Turbo', async () => {
  await pick('ai:z-image-turbo');
  assert.equal(await page.textContent('#preset-crumb'), 'Text to Image'); // batch 17: the name first, the grey line after
  assert.equal(await page.textContent('#preset-name'), 'Z-Image Turbo');
  assert.equal(await page.getAttribute('#preset-btn', 'title'), 'Image › Text to Image › Z-Image Turbo Text to Image');
  await page.click('#preset-btn');
  const layout = await page.$$eval('#picker > *', (els) => els.map((e) => (e.classList.contains('grp') ? `# ${e.dataset.section}` : e.classList.contains('sub') ? `## ${e.dataset.sub}` : e.dataset.preset || '')).filter(Boolean));
  assert.ok(!layout.includes('# Video') && !layout.includes('# Audio'), 'the frame: the list holds the open section only');
  const img = layout.slice(layout.indexOf('# Image'));
  assert.deepEqual(img, ['# Image',
    '## Text to Image', 'ai:z-image-turbo', 'ai:flux3-klein-t2i', 'ai:klein-4b-t2i', 'ai:qwen-2512-t2i', 'ai:flux1-dev-gguf', 'ai:flux1-schnell-gguf', 'ai:flux2-dev-t2i',
    '## Image Edit', 'ai:klein-4b-edit', 'ai:flux3-klein-edit', 'ai:qwen-edit-2509', 'ai:qwen-edit-2511', 'ai:flux1-kontext', 'ai:unlimited-svg',
    '## Inpainting', 'ai:klein-4b-inpaint', 'ai:flux1-fill-inpaint',
    '## Outpainting', 'ai:flux1-fill-outpaint',
    '## Upscale', 'ai:kandinsky-sr-image', 'ai:seedvr2-7b-image', 'ai:upscale-4x-model']);
  await page.locator('#picker [data-sub="Text to Image"]').scrollIntoViewIfNeeded();
  await shot('picker-subsections');
  await page.click('#picker .ent[data-preset="ai:klein-4b-inpaint"] .nm');
  await page.waitForFunction(() => window.conceptApp.current?.id === 'ai:klein-4b-inpaint');
  assert.equal(await page.textContent('#preset-crumb'), 'Inpainting');
  assert.equal(await page.textContent('#preset-name'), 'FLUX.2 Klein 4B');
});

test('E: on a narrow phone the crumb goes under the preset name and the name stays readable', async () => {
  await page.setViewportSize({ width: 340, height: 740 });
  await pick('ai:flux1-schnell-gguf');
  const m = await page.evaluate(() => { const c = document.querySelector('#preset-crumb'), n = document.querySelector('#preset-name'); return { cw: c.clientWidth, cs: c.scrollWidth, nw: n.clientWidth, ns: n.scrollWidth, ct: c.getBoundingClientRect().top, nt: n.getBoundingClientRect().top, btn: document.querySelector('#preset-btn').getBoundingClientRect().right, vw: innerWidth }; });
  assert.ok(m.btn <= m.vw, 'button fits');
  // batch 17: under 700 px the crumb has its own line under the preset name, so nothing is cut
  assert.ok(m.ns <= m.nw, `name is not cut (${m.ns} > ${m.nw})`);
  assert.ok(m.ct > m.nt, 'crumb sits under the name');
  assert.ok(m.nw >= 60, `name keeps room (${m.nw}px)`);
  await shot('picker-narrow');
  await page.setViewportSize({ width: 412, height: 860 });
});

test('E: "Use as reference" chooser shows the same sub sections', async () => {
  await pick('ai:z-image-turbo');
  await app(() => window.conceptApp.presetChooser.open(window.conceptApp.referencePresets(), () => {}));
  const subs = await page.$$eval('.preset-chooser .sub', (els) => els.map((e) => e.dataset.sub));
  assert.ok(subs.includes('Image Edit'), subs.join());
  assert.equal(await page.textContent('.preset-chooser .ent[data-preset="ai:klein-4b-edit"]'), 'FLUX.2 Klein 4B');
  await app(() => window.conceptApp.presetChooser.close());
  await page.waitForTimeout(300);
});

// ---- F. ComfyUI page: Agent button and Agent toasts hidden ---------------------------
test('F: on the proxied ComfyUI page the Agent button and the Comfy Agent toast are hidden; other toasts and buttons stay', async () => {
  const p2 = await ctx.newPage();
  try {
    await p2.goto(s.base + '/comfy/');
    await p2.waitForFunction(() => document.querySelectorAll('.p-toast-message').length === 2);
    await p2.waitForFunction(() => document.querySelector('.p-toast-message-error')?.getAttribute('data-concept-hidden') === 'agent-toast');
    const st = await p2.evaluate(() => ({
      agentBtn: getComputedStyle([...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Agent')).display,
      queueBtn: getComputedStyle(document.querySelector('button[aria-label="Queue"]')).display === 'none' ? 'none' : 'inline-block',
      agentToast: getComputedStyle(document.querySelector('.p-toast-message-error')).display,
      infoToast: getComputedStyle(document.querySelector('.p-toast-message-info')).display,
      stack: getComputedStyle(document.querySelector('#toasts')).display,
      embedded: document.documentElement.classList.contains('concept-embedded'),
    }));
    assert.deepEqual(st, { agentBtn: 'none', queueBtn: 'inline-block', agentToast: 'none', infoToast: 'block', stack: 'block', embedded: false });
  } finally { await p2.close(); }
});

// ---- G. node view toggle -------------------------------------------------------
test('G: canvas toggle shows ComfyUI under the persistent top bar; menu has no "ComfyUI canvas" any more', async () => {
  await page.goto(s.base + '/');
  await page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
  const dialogs = [];
  page.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  assert.equal(await page.$('details.menu'), null, 'batch 5: no ⋮ menu');
  assert.equal(await page.$('#node-view iframe'), null, 'nothing loaded before the first toggle');
  await page.evaluate(() => window.conceptApp.nodesBtn.click());
  await page.waitForSelector('#node-view iframe');
  const frame = page.frame({ url: /\/comfy\/$/ }) || (await (await page.$('#node-view iframe')).contentFrame());
  await frame.waitForSelector('h1');
  assert.equal(await page.evaluate(() => window.conceptApp.nodesBtn.getAttribute('aria-pressed')), 'true');
  assert.equal(await page.isVisible('#preset-btn'), false, 'batch 5: workflow dropdown hidden in node view');
  for (const sel of ['.topbar', '#sec-image', '#btn-settings']) assert.equal(await page.isVisible(sel), true, sel);
  for (const sel of ['#panel', '#results', '.actionbar']) assert.equal(await page.isVisible(sel), false, sel);
  const geo = await page.evaluate(() => { const t = document.querySelector('.topbar').getBoundingClientRect(), f = document.querySelector('#node-view iframe').getBoundingClientRect(); return { top: t.bottom, ft: f.top, fb: f.bottom, fw: f.width, vh: innerHeight, vw: innerWidth }; });
  assert.ok(geo.ft >= geo.top - 1 && geo.fb <= geo.vh + 1 && geo.vh - geo.fb < 40 + 58 /* the section bar */ && geo.fw >= geo.vw - 2, JSON.stringify(geo));
  // inside: node-view mode, Agent button hidden by the injected snippet
  await frame.waitForFunction(() => document.documentElement.classList.contains('concept-embedded'));
  assert.equal(await frame.evaluate(() => getComputedStyle([...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Agent')).display), 'none');
  await frame.waitForFunction(() => document.querySelector('.p-toast-message-error')?.getAttribute('data-concept-hidden'));
  await shot('node-view');
  // graph state survives toggling: same document, no unload prompt
  await frame.evaluate(() => { window.__graphState = 'edited'; });
  await page.evaluate(() => window.conceptApp.nodesBtn.click());
  assert.equal(await page.evaluate(() => window.conceptApp.nodesBtn.getAttribute('aria-pressed')), 'false');
  assert.equal(await page.isVisible('#panel'), true);
  assert.equal(await page.isEnabled('#preset-btn'), true);
  await page.evaluate(() => window.conceptApp.nodesBtn.click());
  assert.equal(await frame.evaluate(() => window.__graphState), 'edited', 'iframe was not reloaded');
  assert.equal(await frame.evaluate(() => window.__unloadPrompt), 0);
  assert.equal(await page.$$eval('#node-view iframe', (f) => f.length), 1);
  await page.evaluate(() => window.conceptApp.nodesBtn.click());
  assert.deepEqual(dialogs, [], 'no "Changes you made may not be saved" prompt');
  assert.equal(new URL(page.url()).pathname, '/');
});

test('G: Back (Android back button) in node view returns to the default view, not away from the app', async () => {
  await page.evaluate(() => window.conceptApp.nodesBtn.click());
  await page.waitForFunction(() => document.body.classList.contains('node-view-on'));
  await page.goBack();
  await page.waitForFunction(() => !document.body.classList.contains('node-view-on'));
  assert.equal(await page.evaluate(() => window.conceptApp.nodesBtn.getAttribute('aria-pressed')), 'false');
  assert.equal(new URL(page.url()).pathname, '/');
  assert.ok(await app(() => !!window.conceptApp), 'still the app page');
  // Batch 5: History and the node view are one or the other. Switching takes
  // over the Back entry, so Back from either returns to the default view.
  await page.evaluate(() => window.conceptApp.nodesBtn.click());
  await toggleFiles(page);
  await page.waitForFunction(() => document.body.classList.contains('history-on') && !document.body.classList.contains('node-view-on'));
  assert.equal(await page.evaluate(() => window.conceptApp.nodesBtn.getAttribute('aria-pressed')), 'false');
  assert.equal(await page.isVisible('.actionbar'), false, 'Run hidden in History');
  await page.evaluate(() => window.conceptApp.nodesBtn.click());
  await page.waitForFunction(() => document.body.classList.contains('node-view-on') && !document.body.classList.contains('history-on'));
  await page.goBack();
  await page.waitForFunction(() => !document.body.classList.contains('node-view-on') && !document.body.classList.contains('history-on'));
  assert.equal(new URL(page.url()).pathname, '/');
  assert.ok(await app(() => !!window.conceptApp), 'still the app page');
});

test('G: a run keeps going and stays locked across node-view toggles; canvas toggle works during it; tablet layout', async () => {
  await pick('ai:z-image-turbo');
  await page.fill('#prompt', 'toggle while running');
  await setBatch(2);
  await page.click('#btn-generate');
  await page.waitForFunction(() => document.querySelector('#prompt').readOnly);
  assert.equal(await page.evaluate(() => window.conceptApp.nodesBtn.disabled), false);
  await page.evaluate(() => window.conceptApp.nodesBtn.click());
  assert.equal(await page.isDisabled('#preset-btn'), true);
  await page.evaluate(() => window.conceptApp.nodesBtn.click());
  assert.equal(await page.isDisabled('#btn-generate'), true, 'still locked');
  await idle();
  assert.equal(await page.isEnabled('#preset-btn'), true);
  // tablet: node view spans the full width beside the rail, under the top bar
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.waitForFunction(() => document.body.classList.contains('shell-wide'));
  await page.evaluate(() => window.conceptApp.nodesBtn.click());
  const geo = await page.evaluate(() => { const f = document.querySelector('#node-view iframe').getBoundingClientRect(); return { w: f.width, h: f.height, vw: innerWidth, rail: document.querySelector('#rail').getBoundingClientRect().width }; });
  assert.ok(geo.rail > 150 && geo.w >= geo.vw - geo.rail - 2 && geo.h > 600, JSON.stringify(geo));
  await shot('node-view-tablet');
  await page.evaluate(() => window.conceptApp.nodesBtn.click());
  await page.setViewportSize({ width: 412, height: 860 });
});

// ---- 1. History delete: errors still end selection mode and reload ---------------------
test('History delete: an error from the server still ends selection mode and reloads the list', async () => {
  await toggleFiles(page);
  await page.waitForSelector('.history .thumb');
  const before = await page.$$eval('.history .thumb', (t) => t.length);
  const loads = [];
  page.on('request', (r) => { if (/\/api\/history(\?|$)/.test(r.url()) && r.method() === 'GET') loads.push(r.url()); });
  await page.route('**/api/history/delete', (r) => r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'ComfyUI output folder is unknown, nothing was deleted' }) }));
  await app(() => { const hv = window.conceptApp.historyView; const id = [...hv.entries.keys()][0]; hv.startSelect(id); hv.selected.add(id); hv.paintSelection(); });
  assert.equal(await app(() => window.conceptApp.historyView.selecting), true);
  const p = app(() => window.conceptApp.historyView.confirmDelete());
  await page.click('.confirm [data-act="confirm"]');
  await p;
  await page.waitForFunction(() => /nothing was deleted/.test(document.getElementById('toast')?.textContent || ''));
  assert.equal(await app(() => window.conceptApp.historyView.selecting), false, 'selection mode ended');
  assert.ok(loads.length >= 1, 'list reloaded');
  assert.equal(await page.$$eval('.history .thumb', (t) => t.length), before);
  await page.unroute('**/api/history/delete');
  await app(() => window.conceptApp.historyView.close());
});

test('no page errors in batch 4 tests', () => {
  // expected: the deliberately failing websocket of the "ComfyUI really is gone" test
  assert.deepEqual(errors.filter((e) => !/ws:\/\/127\.0\.0\.1:9\//.test(e)), []);
});
