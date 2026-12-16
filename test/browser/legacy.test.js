// Browser migration test: an app opened with state saved before batch 1
// (localStorage preset "from-reference-image", old panel shape, an old
// data/chats.json, old history entries) loads without errors, lands on the
// Klein 4B presets, and Reuse on the old results works.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startStack, ROOT } from '../unit/helpers.js';
import { launch, pickAspect, menuAct, toggleFiles } from './launch.js';
import { oldHistory, oldChats, oldLocalStorage } from '../fixtures/legacy-state.js';

const SHOTS = path.join(ROOT, 'test/browser/screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
let s, browser;
const errors = [];

before(async () => {
  s = await startStack({ stepMs: 30, folderWorkflows: false, data: { 'history.json': oldHistory(), 'chats.json': oldChats() } });
  browser = await launch();
});
after(async () => { await browser?.close(); await s?.close(); });

let ctx;
// One context (headless Chromium here runs single-process: closing a context
// would close the browser); each test opens a page that starts from the given
// localStorage (cleared first, seeded once per page load).
async function openWith(storage) {
  ctx ||= await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await page.addInitScript((st) => { if (!sessionStorage.getItem('seeded')) { localStorage.clear(); for (const [k, v] of Object.entries(st)) localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); } }, storage);
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text() + ' @ ' + (m.location()?.url || '?')); });
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
  return { ctx: page, page };
}

test('saved preset "from-reference-image" opens Qwen Image Edit 2511 (batch 29); old panel state (aspect "portrait") loads into the dropdown', async () => {
  const { ctx, page } = await openWith(oldLocalStorage('from-reference-image'));
  try {
    assert.equal(await page.evaluate(() => window.conceptApp.current.id), 'ai:qwen-edit-2511'); // batch 29
    // Migration on read: the stored old id is left as it is until the user picks something.
    assert.equal(await page.evaluate(() => localStorage.getItem('preset')), 'from-reference-image');
    assert.equal(await page.inputValue('#prompt'), 'same castle, winter');
    assert.equal(await page.evaluate(() => window.conceptApp.panel.state.aspect), '3:2-portrait');
    await page.evaluate(() => window.conceptApp.selectPreset('ai:klein-4b-t2i'));
    assert.equal(await page.textContent('#aspect-label'), '2:3', 'batch 8 ratio button: 3:2 portrait shown as it comes out');
    assert.equal(await page.getAttribute('#aspect-btn', 'data-aspect'), '3:2-portrait');
    assert.match(await page.textContent('#aspect-size'), /^\d+ × \d+$/);
  } finally { await ctx.close(); }
});

test('saved preset "fast-concept" opens Z-Image Turbo (batch 29); no saved preset also defaults to it', async () => {
  for (const st of [oldLocalStorage('fast-concept'), {}]) {
    const { ctx, page } = await openWith(st);
    try {
      // an old "fast-concept" pick maps to Klein 4B; a fresh client opens on Z-Image Turbo (batch 17)
      const want = 'ai:z-image-turbo'; // batch 29: Klein 4B is retired, fast-concept maps to Z-Image Turbo
      assert.equal(await page.evaluate(() => window.conceptApp.current.id), want);
      if (st.preset) assert.match(await page.getAttribute('#preset-btn', 'title'), /Z-Image Turbo Text to Image/);
      assert.equal(await page.textContent('#preset-crumb'), 'Text to Image');
    } finally { await ctx.close(); }
  }
});

test('old history: Reuse on a From reference image result -> Qwen Image Edit 2511 with the old reference in its slot; Fast concept result -> Z-Image Turbo (batch 29)', async () => {
  const { ctx, page } = await openWith(oldLocalStorage('fast-concept'));
  try {
    await toggleFiles(page);
    await page.waitForSelector('.history-session .thumb img');
    assert.equal(await page.$$eval('.history-session .thumb', (t) => t.length), 3);
    // newest first: upscale, reference, fast
    await page.click('.history-session .thumb >> nth=1');
    await page.waitForSelector('.viewer:not([hidden])');
    await menuAct(page, '.viewer', 'reuse');
    await page.waitForFunction(() => window.conceptApp.current?.id === 'ai:qwen-edit-2511');
    await page.waitForFunction(() => window.conceptApp.refs.values['6'] === 'old-ref.png');
    assert.equal(await page.inputValue('#prompt'), 'same castle, winter');
    assert.equal(await page.inputValue('#seed'), '77');
        await page.screenshot({ path: path.join(SHOTS, 'legacy-reuse-edit.png') });
    if (await page.locator('.viewer:not([hidden])').count()) await page.keyboard.press('Escape');
    if (await page.locator('.history:not([hidden])').count()) await toggleFiles(page).catch(() => {});
    await page.evaluate(() => window.conceptApp.viewer.open(() => [{ image: { filename: 'concept_00001_.png', subfolder: 'concept-app', type: 'output' }, meta: { workflow: 'ai:klein-4b-t2i', legacyWorkflow: 'fast-concept', prompt: 'a brass airship over a canyon', seed: 4242 } }], 0));
    await page.waitForSelector('.viewer:not([hidden])');
    await menuAct(page, '.viewer', 'reuse');
    await page.waitForFunction(() => window.conceptApp.current?.id === 'ai:z-image-turbo');
    // A result recorded with the raw old id (no server mapping) also works.
    await page.evaluate(() => window.conceptApp.viewer.open(() => [{ image: { filename: 'reference_00001_.png', subfolder: 'concept-app', type: 'output' }, meta: { workflow: 'from-reference-image', reference: { 10: 'raw.png' }, prompt: 'x', seed: 1 } }], 0));
    await menuAct(page, '.viewer', 'reuse');
    await page.waitForFunction(() => window.conceptApp.current?.id === 'ai:qwen-edit-2511' && window.conceptApp.refs.values['6'] === 'raw.png');
  } finally { await ctx.close(); }
});

test('no page errors with the old state', () => {
  // The old result images are not in the mock's output folder (404 from /view); nothing else may fail.
  // A thumbnail is the PC's poster now (/api/poster), which sends a picture it has none for to /view.
  assert.deepEqual(errors.filter((e) => !/404 \(Not Found\) @ http:\/\/127\.0\.0\.1:\d+\/(comfy\/view|api\/poster)\?/.test(e)), []);
});
