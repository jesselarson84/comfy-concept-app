// The ideas from the full check: a video or sound slot filled from Files, Reuse from Files on a phone,
// every picture of a result in This session, and the preset's own LoRA not offered twice.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startStack, pngBytes } from '../unit/helpers.js';
import { launch, menuAct } from './launch.js';

const sub = 'concept-app';
let s, browser, out;
const errors = [];
const ref = (filename, kind) => ({ filename, subfolder: sub, type: 'output', ...(kind ? { kind } : {}) });
const put = (name, data) => { fs.writeFileSync(path.join(out, sub, name), data); s.mock.files.set(`output/${sub}/${name}`, data); };
const add = (e) => s.app.history.add({ workflow: 'ai:z-image-turbo', images: [], files: [], ...e });

before(async () => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-id-'));
  fs.mkdirSync(path.join(out, sub));
  s = await startStack({ stepMs: 20, folderWorkflows: false, projects: true, outputDir: out });
  for (const n of ['a', 'b', 'c']) put(`${n}.png`, pngBytes());
  put('walk.mp4', Buffer.alloc(64, 1)); put('song.mp3', Buffer.alloc(64, 2));
  await add({ prompt: 'a red robot', seed: 77, images: [ref('a.png')] });
  await add({ prompt: 'walking', files: [ref('walk.mp4', 'video')] });
  await add({ prompt: 'a song', files: [ref('song.mp3', 'audio')] });
  browser = await launch();
});
after(async () => { await browser?.close(); await s?.close(); fs.rmSync(out, { recursive: true, force: true, maxRetries: 5 }); assert.deepEqual(errors, []); });

async function open(viewport = { width: 412, height: 860 }) {
  const page = await (await browser.newContext({ viewport, hasTouch: true })).newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
  return page;
}

for (const [preset, file, kind] of [['ai:ltx25-extend', 'walk.mp4', 'video'], ['ai:wf-change-my-voice', 'song.mp3', 'audio']]) {
  test(`${kind} slot: From Comfy UI lists the ${kind} files and puts the picked one in`, async () => {
    const page = await open();
    await page.evaluate((id) => window.conceptApp.selectPreset(id), preset);
    const btn = '#file-inputs [data-act="from-comfy"]';
    await page.waitForSelector(btn);
    // the buttons fit: none is cut off or outside the row
    assert.ok(await page.$$eval('#file-inputs .ref-buttons > *', (b) => b.every((x) => x.scrollWidth <= x.clientWidth + 1 && x.getBoundingClientRect().right <= x.parentElement.getBoundingClientRect().right + 1)));
    await page.click(btn);
    await page.waitForSelector('.op-tile');
    const names = await page.$$eval('.op-tile .thumb-label', (l) => l.map((x) => x.textContent));
    assert.deepEqual(names, [file.split('.')[0]]);
    await page.click('.op-tile .thumb-label');
    await page.waitForFunction((n) => document.querySelector('#file-inputs .ref-empty')?.textContent.includes(n), file.split('.')[0]);
    await page.context().close();
  });
}

test('Reuse in a picture from Files: a phone goes to the form, a tablet stays in Files', async () => {
  for (const [viewport, stays] of [[{ width: 412, height: 860 }, false], [{ width: 1280, height: 800 }, true]]) {
    const page = await open(viewport);
    await page.click('#btn-history'); await page.click('.history-session.unsorted h3');
    await page.click('.history .thumb[data-id] img');
    await page.waitForSelector('.viewer:not([hidden])');
    await page.evaluate(() => { const v = window.conceptApp.viewer; const i = v.items().findIndex((x) => x.image.filename === 'a.png'); v.open(v.getItems, i); });
    await menuAct(page, '.viewer', 'reuse');
    await page.waitForFunction(() => document.querySelector('#prompt').value === 'a red robot');
    await page.waitForFunction((on) => document.querySelector('.viewer').hidden && window.conceptApp.historyView.on === on, stays);
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => window.conceptApp.historyView.on), stays);
    if (!stays) assert.ok(await page.evaluate(() => { const r = document.querySelector('#prompt').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('#prompt'); }), 'the prompt is on the screen');
    await page.context().close();
  }
});

test('This session: a result with several pictures opens with all of them; a favorite counts for the result', async () => {
  const page = await open();
  await page.evaluate((images) => {
    const q = window.conceptApp.queue;
    const base = { status: 'done', progress: 1, files: [], meta: { prompt: 'x' }, historyId: null, favorite: false, error: null, at: Date.now() };
    q.items.unshift({ ...base, key: 'k1', image: images[0], extraImages: images.slice(1) }, { ...base, key: 'k2', image: images[0], extraImages: [] });
    q.dispatchEvent(new CustomEvent('change'));
  }, ['a', 'b', 'c'].map((n) => ref(`${n}.png`)));
  await page.waitForSelector('#thumbs .thumb-count');
  assert.equal(await page.textContent('#thumbs .thumb-count'), '3');
  const shown = () => page.evaluate(() => { const v = window.conceptApp.viewer; return [v.items().length, v.index, v.current().image.filename]; });
  await page.locator('#thumbs .thumb.s-done').nth(1).click();
  await page.waitForSelector('.viewer:not([hidden])');
  assert.deepEqual(await shown(), [4, 3, 'a.png'], 'the tapped result, after the three pictures before it');
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => window.conceptApp.viewer.current().image.filename === 'c.png');
  const both = await page.evaluate(() => { const v = window.conceptApp.viewer; v.current().favorite = true; return v.items().map((x) => x.favorite); });
  assert.deepEqual(both, [true, true, true, false]);
  await page.context().close();
});
