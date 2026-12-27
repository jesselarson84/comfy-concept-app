// The full check, screens part: every sheet has the same top and closes the same way (X, Escape, Back), Escape closes only
// what is on top, the keyboard focus goes in and comes back without ever touching the phone's on-screen keyboard,
// and the small things that did not match from screen to screen.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack, pngBytes, GPU_5080 } from '../unit/helpers.js';
import { allFiles, launch } from './launch.js';

let s, browser, phone, desk;
const errors = [];
const trainer = { status: () => ({ available: true, state: 'idle', families: ['zimage', 'flux3'] }), view: () => ({ available: true, state: 'idle', jobs: [], now: Date.now() }), start: async () => ({}), busySlugs: () => [] };
async function open(opts) {
  const p = await (await browser.newContext(opts)).newPage();
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errors.push(e.message));
  return p;
}
async function fresh(p) {
  await p.goto(s.base + '/');
  await p.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
}
const post = (u, b) => fetch(s.base + u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
const settle = (p) => p.waitForTimeout(450); // our own history.back() has landed
const visible = (p, sel) => p.locator(sel).first().isVisible();
const focusIn = (p, sel) => p.evaluate((q) => !!document.activeElement?.closest(q), sel);
const box = (p, sel) => p.locator(sel).first().boundingBox();
const openFiles = async (p) => { await allFiles(p); await p.waitForSelector('.history-session.unsorted h3'); if (!await visible(p, '.history .thumb[data-id]')) await p.click('.history-session.unsorted h3'); await p.waitForSelector('.history .thumb[data-id]'); };

before(async () => {
  s = await startStack({ stepMs: 5, folderWorkflows: false, retired: false, claude: true, gpu: GPU_5080, projects: true, appOptions: { trainer } });
  await post('/api/claude/key', { key: 'sk-ant-test-0123456789abcdefghijklmnop' });
  await post('/api/claude', { enabled: true });
  s.mock.files.set('output/concept-app/p.png', pngBytes());
  const ref = (filename, kind) => ({ filename, subfolder: 'concept-app', type: 'output', ...(kind ? { kind } : {}) });
  for (const e of [{ prompt: 'a lighthouse', images: [ref('p.png')] }, { prompt: 'waves', files: [ref('v.mp4', 'video')] }]) await s.app.history.add({ workflow: 'ai:z-image-turbo', images: [], files: [], ...e });
  browser = await launch();
  phone = await open({ viewport: { width: 412, height: 860 }, hasTouch: true, isMobile: true });
  desk = await open({ viewport: { width: 1280, height: 800 } });
  await fresh(phone); await fresh(desk);
});
after(async () => { await browser?.close(); await s?.close(); });

const SHEETS = {
  'LoRAs': ['.lr-sheet', (p) => p.click('#lora-row .lr-btn')],
  'Batch': ['.sheet[aria-label="Batch"]', (p) => p.$eval('#btn-batch', (b) => b.click())],
  'Attach': ['.import-sheet', (p) => p.$eval('#btn-attach', (b) => b.click())],
  'Claude': ['.cl-chat-sheet', (p) => p.$eval('.claude-fab', (b) => b.click())],
  'Filters': ['.sheet[aria-label="Filters"]', async (p) => { await openFiles(p); await p.click('.hfilter-btn'); }],
  'New edit': ['.sheet[aria-label="New edit"]', async (p) => { await p.click('#sec-video'); await p.click('#nav-editor'); await p.click('[data-act="new-edit"]'); }],
  'Add a LoRA': ['.sheet[aria-label="Add a LoRA"]', async (p) => { await p.evaluate(() => window.conceptApp.loraManager.open({ tab: 'library' })); await p.waitForSelector('.lm-tabs, [data-act="lm-import"]').catch(() => {}); await p.evaluate(() => window.conceptApp.loraManager.openImport()); }],
};
test('every sheet: a title with an X beside it on one line; X, Escape and Back close it and nothing else', async () => {
  for (const [name, [sel, go]] of Object.entries(SHEETS)) {
    await fresh(phone);
    if (name === 'Attach') await phone.evaluate(() => { const a = window.conceptApp; a.selectPreset(a.workflows.find((w) => w.ok && w.controls?.images?.length).id); });
    for (const how of ['x', 'escape', 'back']) {
      // the 2nd and 3rd time from the page it was opened from
      if (how !== 'x' && name === 'Filters') await phone.click('.hfilter-btn');
      else if (how !== 'x' && name === 'New edit') await phone.click('[data-act="new-edit"]');
      else await go(phone);
      await phone.waitForSelector(sel);
      const x = await box(phone, `${sel} .sheet-x`), t = await box(phone, `${sel} .sheet-title`), b = await box(phone, sel);
      assert.ok(Math.abs(x.y + x.height / 2 - (t.y + t.height / 2)) < 4, `${name}: X on the title's line`);
      assert.ok(b.x + b.width - (x.x + x.width) < 20, `${name}: X at the right edge`);
      if (how === 'x') await phone.click(`${sel} .sheet-x`);
      else if (how === 'escape') await phone.keyboard.press('Escape');
      else await phone.goBack();
      await phone.waitForSelector(sel, { state: 'hidden' });
      await settle(phone);
      if (name === 'Filters') assert.ok(await visible(phone, '.history-top'), `${how}: Files stays open`);
    }
  }
});

test('Escape closes only the top one: list over sheet, info card over picker, details over viewer over Files', async () => {
  await fresh(desk);
  await desk.click('#sec-video'); await desk.click('#nav-editor'); await desk.click('[data-act="new-edit"]');
  await desk.click('.sheet .dd-btn');
  await desk.keyboard.press('Escape');
  assert.equal(await visible(desk, '.dd-pop:not([hidden])'), false);
  assert.ok(await visible(desk, '.sheet[aria-label="New edit"]'), 'the sheet stays');
  await settle(desk);
  await desk.keyboard.press('Escape');
  await desk.waitForSelector('.sheet[aria-label="New edit"]', { state: 'detached' });
  assert.ok(await visible(desk, '.ed-home'));

  await fresh(desk);
  await desk.click('#preset-btn');
  await desk.locator('.picker-pop .preset-info').first().click();
  await desk.waitForSelector('.info-pop:not([hidden])');
  await desk.keyboard.press('Escape');
  await settle(desk);
  assert.equal(await visible(desk, '.info-pop:not([hidden])'), false);
  assert.ok(await visible(desk, '.picker-pop'), 'the picker stays');
  await desk.keyboard.press('Escape');
  await settle(desk);
  assert.equal(await visible(desk, '.picker-pop'), false);

  await openFiles(desk);
  await desk.locator('.history .thumb[aria-label^="Picture"]').first().click();
  await desk.waitForSelector('.viewer');
  await desk.click('.viewer-details-link');
  await desk.waitForSelector('.sheet-x >> visible=true');
  await desk.keyboard.press('Escape');
  await settle(desk);
  assert.equal(await visible(desk, '.sheet-x >> visible=true'), false);
  assert.ok(await visible(desk, '.viewer'), 'the picture stays');
  await desk.keyboard.press('Escape');
  await settle(desk);
  assert.equal(await visible(desk, '.viewer'), false);
  assert.ok(await visible(desk, '.history-top'), 'Files stays');
});

test('keyboard: focus goes into a sheet, Tab stays in it, and it comes back to the button', async () => {
  await fresh(desk);
  await desk.focus('#lora-row .lr-btn');
  await desk.keyboard.press('Enter');
  await desk.waitForSelector('.lr-sheet');
  assert.ok(await focusIn(desk, '.lr-sheet'));
  for (const key of [...Array(8).fill('Tab'), ...Array(8).fill('Shift+Tab')]) { await desk.keyboard.press(key); assert.ok(await focusIn(desk, '.lr-sheet'), key); }
  await desk.keyboard.press('Escape');
  assert.ok(await focusIn(desk, '#lora-row .lr-btn'));
});

test('keyboard: arrows, Home, End and Enter work a list; Tab closes it', async () => {
  await fresh(desk);
  await desk.click('#sec-video'); await desk.click('#nav-editor'); await desk.click('[data-act="new-edit"]');
  await desk.focus('.sheet .dd-btn');
  await desk.keyboard.press('ArrowDown');
  const at = () => desk.evaluate(() => [...document.querySelectorAll('.dd-pop:not([hidden]) .dd-opt')].indexOf(document.activeElement));
  const n = await desk.locator('.dd-pop:not([hidden]) .dd-opt').count();
  assert.equal(await at(), 0, 'starts on the chosen one');
  await desk.keyboard.press('End'); assert.equal(await at(), n - 1);
  await desk.keyboard.press('Home'); assert.equal(await at(), 0);
  if (n > 1) { await desk.keyboard.press('ArrowDown'); assert.equal(await at(), 1); }
  await desk.keyboard.press('Tab');
  assert.equal(await visible(desk, '.dd-pop:not([hidden])'), false);
  assert.ok(await focusIn(desk, '.sheet[aria-label="New edit"]'));
});

test('phone: a text box keeps the cursor when something opens, and never gets it from a sheet closing', async () => {
  await fresh(phone);
  await phone.tap('#prompt');
  const top = await phone.evaluate(() => scrollY);
  await phone.evaluate(async () => { const l = await import('/js/ui/layers.js'); const d = document.createElement('div'); d.className = 'sheet t-sheet'; d.setAttribute('role', 'dialog'); d.append(document.createElement('button')); document.body.append(d); window.t = l.openLayer(() => d.remove(), { panel: d }); });
  assert.equal(await phone.evaluate(() => document.activeElement.id), 'prompt', 'the keyboard stays up');
  await phone.evaluate(() => { document.activeElement.blur(); window.t.release(); document.querySelector('.t-sheet')?.remove(); });
  await settle(phone);
  assert.notEqual(await phone.evaluate(() => document.activeElement.id), 'prompt', 'and does not pop up by itself');
  assert.equal(await phone.evaluate(() => scrollY), top);
});

test('short messages: one status line that is there from the start', async () => {
  await fresh(phone);
  assert.deepEqual(await phone.$$eval('#toast', (t) => t.map((x) => [x.getAttribute('role'), x.getAttribute('aria-live')])), [['status', 'polite']]);
});

test('the hint in an empty text box is the readable gray', async () => {
  await fresh(phone);
  assert.equal(await phone.$eval('#prompt', (e) => getComputedStyle(e, '::placeholder').color), 'rgb(156, 156, 161)');
});

test('a long file name in a message stays inside it on a narrow phone', async () => {
  await fresh(phone);
  await phone.setViewportSize({ width: 360, height: 780 });
  const wide = await phone.$eval('#preset-msg', (m) => { m.hidden = false; m.className = 'msg warn'; m.textContent = 'Missing: diffusion_models/wan2.2_t2v_high_noise_14B_fp8_scaled_and_a_very_long_name.safetensors'; return m.scrollWidth - m.clientWidth; });
  assert.ok(wide <= 0, `${wide}px too wide`);
  await phone.setViewportSize({ width: 412, height: 860 });
});

test('the Claude chat: X beside the title at 360 px; sideways on a tablet it sits at the right edge and the page stays in use', async () => {
  await fresh(phone);
  await phone.setViewportSize({ width: 360, height: 780 });
  await phone.$eval('.claude-fab', (b) => b.click());
  await phone.waitForSelector('.cl-chat-sheet');
  const x = await box(phone, '.cl-chat-sheet .sheet-x'), t = await box(phone, '.cl-chat-sheet .sheet-title');
  assert.ok(Math.abs(x.y + x.height / 2 - (t.y + t.height / 2)) < 4);
  await phone.setViewportSize({ width: 412, height: 860 });

  await fresh(desk);
  await desk.$eval('.claude-fab', (b) => b.click());
  await desk.waitForSelector('.cl-chat-sheet');
  await desk.waitForTimeout(400);
  const b = await box(desk, '.cl-chat-sheet');
  assert.equal(Math.round(b.x + b.width), 1280);
  await desk.click('#prompt');
  assert.equal(await desk.evaluate(() => document.activeElement.id), 'prompt');
});

test('New folder, New edit and New build are the same button', async () => {
  await fresh(phone);
  const look = (sel) => phone.$eval(sel, (e) => { const c = getComputedStyle(e); return [Math.round(e.getBoundingClientRect().height), c.backgroundColor, c.fontSize, c.borderRadius]; });
  await openFiles(phone);
  const folder = await look('.hnew-folder');
  // the button sits beside the search box, on the same line and at the same height
  const row = await phone.evaluate(() => { const b = document.querySelector('.hnew-folder').getBoundingClientRect(), r = document.querySelector('.history-host .hsearch-row').getBoundingClientRect(); return [Math.round(b.top - r.top), Math.round(b.height - r.height), b.left >= r.right]; });
  assert.deepEqual(row, [0, 0, true]);
  await phone.click('#sec-video'); await phone.click('#nav-editor');
  await phone.waitForSelector('[data-act="new-edit"]');
  assert.deepEqual(await look('[data-act="new-edit"]'), folder);
  await fresh(phone);
  await phone.evaluate(() => window.conceptApp.loraManager.open({ tab: 'build' }));
  await phone.waitForSelector('[data-act="lb-new"]');
  assert.deepEqual(await look('[data-act="lb-new"]'), folder);
});

test('a small info button can be hit 20 px from its middle; the video label is as small as the 3D one', async () => {
  await fresh(phone);
  const hit = await phone.evaluate(() => { const b = document.querySelector('#panel .info-btn'), r = b.getBoundingClientRect(); const e = document.elementFromPoint(r.x + r.width / 2 + 20, r.y + r.height / 2); return e === b || b.contains(e); });
  assert.ok(hit);
  await openFiles(phone);
  const kind = phone.locator('.history .thumb', { hasText: 'Video' }).first();
  const size = await kind.evaluate((t) => { const e = [...t.querySelectorAll('*')].find((x) => x.textContent === 'Video' && !x.children.length); return getComputedStyle(e).fontSize; });
  assert.equal(size, '11px');
});

test('Settings: every on/off is the sliding switch', async () => {
  await fresh(phone);
  await phone.click('#btn-settings');
  await phone.waitForSelector('.settings-sheet input[type=checkbox]', { state: 'attached' });
  assert.equal(await phone.$$eval('.settings-sheet input[type=checkbox]', (l) => l.filter((i) => !i.closest('.hswitch')).length), 0);
});

test('"Reduce motion": things appear without sliding', async () => {
  const p = await open({ viewport: { width: 412, height: 860 }, reducedMotion: 'reduce' });
  await fresh(p);
  const slow = await p.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => Math.max(...getComputedStyle(e).transitionDuration.split(',').map(parseFloat)) > 0.01).length);
  assert.equal(slow, 0);
  await p.context().close();
});

test('no errors on the page', () => assert.deepEqual(errors, []));
