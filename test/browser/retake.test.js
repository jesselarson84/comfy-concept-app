// COMFY-620: Retake a part of a song, start to end on a phone: mark, make, compare, keep.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startStack } from '../unit/helpers.js';
import { launch, menuAct } from './launch.js';

/** A quiet 12 s mono tone. */
function wav(seconds, sr = 8000) {
  const n = seconds * sr, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(6000 * Math.sin(i / 6) * (0.4 + 0.6 * Math.abs(Math.sin(i / sr)))), 44 + i * 2);
  return b;
}
let s, browser, ctx, page;
const errors = [], sub = 'concept-app';
const models = JSON.parse(fs.readFileSync(new URL('../fixtures/models.json', import.meta.url), 'utf8'));
const info = JSON.parse(fs.readFileSync(new URL('../fixtures/object-info.json', import.meta.url), 'utf8'));
const addOption = (cls, input, file) => { const spec = info[cls].input.required[input]; const list = Array.isArray(spec[0]) ? spec[0] : spec[1].options; if (!list.includes(file)) list.push(file); };
addOption('UNETLoader', 'unet_name', 'acestep_v1.5_xl_sft_bf16.safetensors');
addOption('DualCLIPLoader', 'clip_name1', 'qwen_0.6b_ace15.safetensors');
addOption('DualCLIPLoader', 'clip_name2', 'qwen_4b_ace15.safetensors');
addOption('VAELoader', 'vae_name', 'ace_1.5_vae.safetensors');
const lyrics = '[Verse]\nPorch light burning on an empty street\n\n[Chorus]\nSo come home, come home slow';
const app = (f, a) => page.evaluate(f, a);
const prompts = () => Object.values(s.mock.history).map((x) => x.prompt[2]).filter((g) => g.rt_take);
const node = (g, c) => Object.values(g).find((n) => n.class_type === c);

before(async () => {
  s = await startStack({ stepMs: 12, folderWorkflows: false, comfyOptions: { models, objectInfo: info } });
  s.mock.files.set(`output/${sub}/song_00001.mp3`, wav(12));
  s.mock.files.set(`output/${sub}/flash_00001.mp3`, wav(12));
  const add = (workflow, name, x = {}) => s.app.history.add({ workflow, prompt: 'pop ballad, piano', seed: 77, params: { lyrics, seconds: 12, bpm: 76, key: 'G major' }, images: [], files: [{ filename: name, subfolder: sub, type: 'output', kind: 'audio' }], ...x });
  await add('ai:ace-step-15', 'song_00001.mp3'); await add('ai:ace-music-flash', 'flash_00001.mp3');
  browser = await launch();
  ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
  page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
  await openSong('song_00001.mp3');
});
after(async () => { await browser?.close(); await s?.close(); });
async function openSong(name) {
  if (!(await page.isVisible('.history'))) await page.click('#btn-history');
  await page.waitForSelector('.history-session.unsorted h3');
  if (await page.$('.history-session.unsorted.closed')) await page.click('.history-session.unsorted h3');
  await page.click(`.thumb.is-file[data-file="${name}"]`);
}

test('the menu offers it for an ACE-Step 1.5 XL song only', async () => {
  await page.click('.audio-player [data-act="close"]');
  await openSong('flash_00001.mp3');
  await page.click('.audio-player [data-act="more"]');
  assert.equal(await page.$('.amenu [data-act="retake"]'), null);
  await page.keyboard.press('Escape');
  await page.click('.audio-player [data-act="close"]');
  await openSong('song_00001.mp3');
  await menuAct(page, '.audio-player', 'retake');
  await page.waitForSelector('.retake-view .rt-grip');
  assert.equal(await page.inputValue('[data-act="retake-lyrics"]'), lyrics);
});

test('the part: typed times, dragged handles, no sideways scroll', async () => {
  await page.fill('[data-act="retake-from"]', '0:03'); await page.press('[data-act="retake-from"]', 'Tab');
  await page.fill('[data-act="retake-to"]', '0:07'); await page.press('[data-act="retake-to"]', 'Tab');
  assert.equal(await page.textContent('.rt-tag'), '4 seconds');
  const wave = await page.locator('.rt-wave').boundingBox(), grip = await page.locator('.rt-grip.to').boundingBox();
  await page.mouse.move(grip.x + 12, grip.y + 22); await page.mouse.down();
  await page.mouse.move(grip.x + 12 + wave.width / 6, grip.y + 22, { steps: 4 }); await page.mouse.up();
  assert.equal(await page.inputValue('[data-act="retake-to"]'), '0:09');
  await page.locator('.rt-grip.to').press('ArrowLeft'); await page.locator('.rt-grip.to').press('ArrowLeft');
  assert.equal(await page.inputValue('[data-act="retake-to"]'), '0:08');
  assert.ok(await app(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('.rt-body').scrollWidth <= innerWidth));
  await page.click('.retake-view [data-act="more-takes"]');
  assert.equal(await page.textContent('[data-act="make"]'), 'Make 3 takes');
  await page.click('.retake-view [data-act="fewer"]');
});

test('Make: two takes with their own seeds; Files stays clean; they play at the same moment', async () => {
  await page.click('[data-act="make"]');
  await page.waitForFunction(() => { const b = [...document.querySelectorAll('.rt-versions button')]; return b.length === 3 && b.every((x) => !x.disabled); });
  assert.deepEqual(await page.$$eval('.rt-versions button', (b) => b.map((x) => x.textContent)), ['Original', 'Take 1', 'Take 2']);
  const g = prompts();
  assert.equal(g.length, 2);
  assert.notEqual(node(g[0], 'KSampler').inputs.seed, node(g[1], 'KSampler').inputs.seed);
  for (const x of g) {
    const m = node(x, 'ConceptAudioRangeMask').inputs;
    assert.ok(m.start === 3 && Math.abs(m.end - 8) < 0.1, `${m.start} ${m.end}`);
    assert.equal(node(x, 'TextEncodeAceStepAudio1.5').inputs.seed, 77);
  }
  assert.equal(s.app.history.data.entries.length, 2, 'no takes in History');
  assert.equal(await page.textContent('[data-act="keep"]'), 'Keep take 1');
  await page.click('.rt-versions button:nth-child(3)');
  assert.equal(await page.textContent('[data-act="keep"]'), 'Keep take 2');
});

test('closed and opened again (also after a reload): the takes are still there', async () => {
  await page.click('.retake-view [data-act="close"]');
  await page.waitForSelector('.retake-view', { state: 'hidden' });
  assert.ok(await page.isVisible('.audio-player'), 'back on the song');
  await page.reload();
  await page.waitForFunction(() => window.conceptApp?.current);
  await openSong('song_00001.mp3');
  await menuAct(page, '.audio-player', 'retake');
  await page.waitForSelector('.rt-versions button:nth-child(3):not([disabled])');
  assert.equal(await page.textContent('.rt-h'), 'Which one do you like?');
});

test('more takes, and Stop ends only the unfinished ones', async () => {
  await page.click('[data-act="again"]');
  await page.waitForFunction(() => document.querySelector('[data-act="again"]').textContent === 'Stop');
  await page.click('[data-act="again"]');
  await page.waitForFunction(() => /more takes/.test(document.querySelector('[data-act="again"]').textContent));
  const n = await page.$$eval('.rt-versions button', (b) => b.length);
  assert.ok(n >= 3 && n < 5, `${n} versions`);
  await page.waitForTimeout(300);
  const q = await (await fetch(`${s.mockBase}/mock/state`)).json();
  assert.equal(q.queue, 0); assert.equal(q.running, null);
});

test('Keep: a new song next to the original, opened in the player; it can be retaken again', async () => {
  await page.click('.rt-versions button:nth-child(2)');
  await page.click('[data-act="keep"]');
  await page.waitForSelector('.retake-view', { state: 'hidden' });
  await page.waitForFunction(() => /^ace_step15/.test(document.querySelector('.audio-player .ov-title').textContent));
  assert.ok(await page.isVisible('.audio-player'));
  const e = s.app.history.data.entries;
  assert.equal(e.length, 3);
  const k = e.at(-1);
  assert.equal(k.workflow, 'ai:ace-step-15'); assert.equal(k.status, 'done'); assert.equal(k.seed, 77); assert.equal(k.params.lyrics, lyrics);
  assert.equal(k.retake.from, 3); assert.equal(k.parent.historyId, e[0].id); assert.equal(k.files[0].type, 'output');
  assert.equal(e[0].files[0].filename, 'song_00001.mp3', 'the original is as it was');
  await menuAct(page, '.audio-player', 'retake');
  await page.waitForSelector('.retake-view .rt-grip');
  await page.click('.retake-view [data-act="close"]');
  await page.waitForSelector('.retake-view', { state: 'hidden' });
  await page.goBack(); // the player's own Back entry
  await page.waitForSelector('.audio-player', { state: 'hidden' });
  assert.ok(await page.isVisible('.history'), 'Back lands in Files');
  assert.deepEqual(errors, []);
});

test('an add-on without the retake nodes says what to do', async () => {
  const had = info.ConceptAudioRangeMask; delete info.ConceptAudioRangeMask;
  await openSong('song_00001.mp3');
  await menuAct(page, '.audio-player', 'retake');
  await page.click('[data-act="make"]');
  await page.waitForFunction(() => /update the add-on, then restart ComfyUI/.test(document.querySelector('#toast').textContent));
  assert.equal(await page.textContent('[data-act="make"]'), 'Make 2 takes');
  info.ConceptAudioRangeMask = had;
});
