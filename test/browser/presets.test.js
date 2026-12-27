// Batch 1: ComfyUI-style picker with the AI Workflow presets (live
// availability), preset param clamps and a TTS preset run. (Batch 15: the
// chat builder tests went with the builder.)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startStack, ROOT } from '../unit/helpers.js';
import { launch, pickAspect } from './launch.js';

const SHOTS = path.join(ROOT, 'test/browser/screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
let s, browser, ctx, page;
const errors = [];

before(async () => {
  // VibeVoice files are checked on disk via ComfyUI's folder_paths: give the mock a fake tts folder
  const tts = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-tts-'));
  const d = path.join(tts, 'VibeVoice', 'VibeVoice-1.5B'); fs.mkdirSync(d, { recursive: true });
  for (let i = 1; i <= 3; i++) fs.writeFileSync(path.join(d, `model-0000${i}-of-00003.safetensors`), 'x');
  // folderWorkflows: false = like the live folder (no imported workflows): AI presets only.
  s = await startStack({ stepMs: 30, folderWorkflows: false, comfyOptions: { folderPaths: { tts: [[tts], ['.safetensors']] } } });
  browser = await launch();
  ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text() + ' @ ' + (m.location()?.url || '?')); });
  await page.goto(s.base + '/');
  await page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10);
});
after(async () => { await browser?.close(); await s?.close(); });

const comfyReqs = async () => (await (await fetch(s.mockBase + '/mock/requests')).json());
const comfyGraph = async (pid) => (await (await fetch(`${s.mockBase}/history/${pid}`)).json())[pid].prompt[2];
async function pick(id) { await page.evaluate((x) => window.conceptApp.goSection(window.conceptApp.sectionOf(x)), id); await page.click('#preset-btn'); await page.click(`#picker .ent[data-preset="${id}"] .nm`); await page.waitForFunction((x) => window.conceptApp.current?.id === x, id); }
const doneCount = () => page.$$eval('#thumbs .thumb', (els) => els.filter((e) => e.className.includes('s-done')).length);
async function runAndWait() {
  const n = await doneCount();
  await page.click('#btn-generate');
  await page.waitForFunction((n) => [...document.querySelectorAll('#thumbs .thumb')].filter((e) => e.className.includes('s-done')).length > n, n, { timeout: 10000 });
  return page.evaluate(() => window.conceptApp.queue.items.at(-1));
}

test('header says Comfy UI; Run button is the only blue element; picker has 3D / Image / Video / Audio with live availability', async () => {
  assert.equal(await page.title(), 'Comfy UI');
  const run = await page.$eval('#btn-generate', (b) => getComputedStyle(b).backgroundColor);
  assert.equal(run, 'rgb(11, 140, 233)');
  assert.ok(await page.locator('#btn-generate .i-play').count());
  // Batch 8: the ratio is one button that opens a grid, in the gray ComfyUI look.
  assert.equal(await page.locator('#aspect-field .chip').count(), 0);
  const dd = await page.$eval('#aspect-btn', (b) => { const c = getComputedStyle(b); return [c.backgroundColor, c.color, c.borderTopColor]; });
  assert.deepEqual(dd, ['rgb(38, 39, 41)', 'rgb(255, 255, 255)', 'rgba(0, 0, 0, 0)'], 'ratio button = ComfyUI card gray, never blue');
  await pickAspect(page, '3:2-landscape');
  await page.click('#aspect-btn');
  const seg = await page.$eval('#aspect-pop .ar-opt[aria-checked="true"]', (b) => getComputedStyle(b).backgroundColor);
  assert.equal(seg, 'rgb(60, 61, 66)', 'selected = gray, not blue');
  await pickAspect(page, '1:1');
  // Default preset (no saved choice): Z-Image Turbo (batch 17).
  assert.equal(await page.evaluate(() => window.conceptApp.current.id), 'ai:z-image-turbo'); // batch 17: the fresh-client default
  assert.match(await page.textContent('#preset-crumb'), /Image/);
  await page.click('#preset-btn');
  const sections = await page.$$eval('#picker .grp', (els) => els.map((e) => e.dataset.section));
  assert.deepEqual(sections, ['Image'], 'the frame: the open section only; no App presets section');
  assert.doesNotMatch(await page.textContent('#picker'), /App presets|Fast concept|From reference image/);
  // Batch 4: Image rows sit in sub sections and show their short name there.
  assert.equal((await page.locator('#picker .ent[data-preset="ai:qwen-2512-t2i"] .nm').textContent()).trim(), 'Qwen 2512');
  assert.equal(await page.locator('#picker .ent[data-preset="ai:qwen-2512-t2i"] .hint').count(), 0); // batch 33: no hint text
  assert.equal(await page.locator('#picker .tg').count(), 0);
  assert.equal((await page.textContent('#picker .mt')).trim(), 'AI Workflow');
  assert.doesNotMatch(await page.textContent('#picker'), /tight on|RAM offload|needs download|same list/);
  // A search looks in every section: Video's Wan row shows up, grayed out (its model is not downloaded).
  await page.fill('#picker .picker-search', 'wan 2.2 5b');
  const wan = page.locator('#picker .ent[data-preset="ai:wan22-5b-ti2v"]');
  // Rows show the name; no tags, no header note; unavailable rows are grayed out.
  assert.equal((await wan.textContent()).trim(), 'Wan 2.2 5B'); // batch 27: under Video › Text to Video, short name
  assert.equal(await wan.getAttribute('aria-disabled'), 'true');
  assert.ok(await wan.evaluate((e) => e.classList.contains('dis') && Number(getComputedStyle(e).opacity) < 1));
  await page.screenshot({ path: path.join(SHOTS, 'b1-picker.png') });
  await wan.click({ force: true }); // aria-disabled: Playwright would wait forever
  await page.waitForFunction(() => /needs download/.test(document.getElementById('toast')?.textContent || ''));
  assert.notEqual(await page.evaluate(() => window.conceptApp.current.id), 'ai:wan22-5b-ti2v', 'an unavailable preset is not selected');
  await page.keyboard.press('Escape');
});

test('AI preset: params shown with ranges; out-of-range values are clamped before queueing; ratio dropdown + orientation flip', async () => {
  await pick('ai:klein-4b-t2i');
  assert.equal(await page.textContent('#preset-name'), 'FLUX.2 Klein 4B');
  assert.equal(await page.textContent('#preset-crumb'), 'Text to Image');
  // Steps is under the Settings twirl-down (batch 3).
  assert.equal(await page.locator('#more').count(), 0);
  if (!(await page.$eval('#settings', (d) => d.open))) await page.click('#settings > summary');
  const steps = page.locator('#steps[data-param="steps"]');
  assert.equal(await steps.isVisible(), true);
  await steps.fill('99');
  await pickAspect(page, '16:9-portrait');
  assert.match(await page.textContent('#aspect-size'), /^\d+ × \d+$/);
  assert.equal(await page.evaluate(() => window.conceptApp.panel.state.aspect), '16:9-portrait');
  assert.equal(await page.getAttribute('#aspect-btn', 'data-aspect'), '16:9-portrait');
  await page.fill('#prompt', 'a lighthouse at dusk');
  await page.fill('#batch', '1'); await page.locator('#batch').dispatchEvent('change');
  await page.screenshot({ path: path.join(SHOTS, 'b1-klein-params.png') });
  const it = await runAndWait();
  const g = await comfyGraph(it.promptId);
  const sched = Object.values(g).find((n) => n.class_type === 'Flux2Scheduler');
  assert.equal(sched.inputs.steps, 30, 'steps clamped to the preset max');
  assert.ok(it.meta.height > it.meta.width, 'portrait');
  for (const n of Object.values(g)) if (n.class_type === 'SaveImage') assert.match(n.inputs.filename_prefix, /^concept-app\//);
  assert.equal(it.meta.params.steps, 30);
});

test('TTS preset (Chatterbox): text goes to the TTS node, the result is an "Audio" tile', async () => {
  await pick('ai:tts-chatterbox');
  await page.fill('#prompt', 'Testing one two three.');
  const it = await runAndWait();
  const g = await comfyGraph(it.promptId);
  const tts = Object.values(g).find((n) => n.class_type === 'ChatterboxTTS');
  assert.equal(tts.inputs.text, 'Testing one two three.');
  assert.equal(tts.inputs.model_pack_name, 'chatterbox');
  assert.match(await page.locator('#thumbs .thumb').last().textContent(), /Audio/);
  await page.screenshot({ path: path.join(SHOTS, 'b1-tts.png') });
});

test('VibeVoice preset: voice-sample slot uses verify-voice.flac by default; plain text gets "[1] "', async () => {
  await pick('ai:tts-vibevoice');
  assert.match(await page.textContent('#file-inputs'), /Using verify-voice\.flac/);
  await page.fill('#prompt', 'Hello from the app.');
  const it = await runAndWait();
  const g = await comfyGraph(it.promptId);
  const vv = Object.values(g).find((n) => n.class_type === 'VibeVoiceTTS');
  assert.equal(vv.inputs.text, '[1] Hello from the app.');
  assert.equal(g[vv.inputs.speaker_1_voice[0]].inputs.audio, 'verify-voice.flac');
});

test('no page errors in the batch 1 run', () => { assert.deepEqual(errors, []); });
