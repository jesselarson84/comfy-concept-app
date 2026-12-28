// COMFY-623 / 624 / 625 on two devices: "finishing…", another device's run (tile, card, dot, Cancel), song names.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startStack } from '../unit/helpers.js';
import { launch } from './launch.js';

let s, browser, tablet, phone, kid;
const errors = [];
const info = JSON.parse(fs.readFileSync(new URL('../fixtures/object-info.json', import.meta.url), 'utf8'));
const addOption = (cls, input, file) => { const spec = info[cls].input.required[input]; const list = Array.isArray(spec[0]) ? spec[0] : spec[1].options; if (!list.includes(file)) list.push(file); };
addOption('UNETLoader', 'unet_name', 'acestep_v1.5_xl_sft_bf16.safetensors');
addOption('DualCLIPLoader', 'clip_name1', 'qwen_0.6b_ace15.safetensors');
addOption('DualCLIPLoader', 'clip_name2', 'qwen_4b_ace15.safetensors');
addOption('VAELoader', 'vae_name', 'ace_1.5_vae.safetensors');
const watch = (p) => { p.on('pageerror', (e) => errors.push('pageerror: ' + e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); }); };
const ready = (p) => p.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
async function device(width, height, setup) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  const p = await ctx.newPage(); watch(p);
  await p.goto(s.base + '/'); await ready(p);
  if (setup) { await setup(p); await p.reload(); await ready(p); }
  return p;
}
const post = (p, url, body) => p.evaluate(async ([u, b]) => (await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).status, [url, body]);
const song = async (p, { name = '', prompt = 'upbeat rock, electric guitars' } = {}) => {
  await p.evaluate(() => window.conceptApp.selectPreset('ai:ace-step-15'));
  await p.fill('#prompt', prompt); await p.fill('#song-name', name);
  await p.click('#btn-generate');
};
const label = (p) => p.evaluate(() => [...document.querySelectorAll('#thumbs .thumb')].map((x) => [x.querySelector('.thumb-label').textContent, x.classList.contains('is-finishing')]));
const settled = (p) => p.waitForFunction(() => window.conceptApp.queue.items.every((i) => ['done', 'cancelled', 'error'].includes(i.status)) && !window.conceptApp.lock.locked(), null, { timeout: 40000 });

before(async () => {
  s = await startStack({ stepMs: 60, folderWorkflows: false, retired: false, comfyOptions: { decodeMs: 7000, objectInfo: info } });
  browser = await launch();
  tablet = await device(1280, 800);
  phone = await device(412, 860);
  await post(tablet, '/api/kidsafe/pin', { pin: '2468' });
  kid = await device(412, 860, (p) => post(p, '/api/kidsafe/device', { on: true }));
  assert.equal(await kid.evaluate(() => document.body.classList.contains('kid-mode')), true);
});
after(async () => { await browser?.close(); await s?.close(); });

test('the name box shows for song presets only, and a run shows everywhere until it is done', async () => {
  await tablet.evaluate(() => window.conceptApp.selectPreset('ai:sa3-small-sfx'));
  assert.equal(await tablet.isVisible('#song-name'), false, 'sound effects have no song name');
  await song(tablet, { name: 'Neon Highway' });
  // the device that started it: a moving bar during the decode, never "100%"
  await tablet.waitForFunction(() => document.querySelector('#thumbs .thumb.is-finishing'), null, { timeout: 20000 });
  assert.deepEqual(await label(tablet), [['finishing…', true]]);
  assert.equal(await tablet.inputValue('#song-name'), '', 'the box is empty for the next song');
  assert.equal(await tablet.isVisible('#away-card'), false, 'its own run is no other device');
  // the phone: a tile, the card, the section dot, the status; Run stays usable
  await phone.waitForSelector('#away-card:not([hidden])', { timeout: 15000 });
  await phone.waitForFunction(() => document.querySelector('#thumbs .thumb.is-finishing'));
  assert.match(await phone.textContent('#away-card'), /Running on another devicefinishing… · ACE-Step 1\.5 XL.*Cancel/);
  assert.equal(await phone.evaluate(() => document.querySelector('#btn-generate').disabled), false);
  assert.equal(await phone.evaluate(() => [...document.querySelectorAll('[data-sec="music"] .sec-dot')].some((d) => !d.hidden)), true, 'the Music section is marked');
  // the kid's device: something runs, no prompt, no tile, no Cancel
  await kid.waitForSelector('#away-card:not([hidden])', { timeout: 15000 });
  assert.equal(await kid.isVisible('#away-card [data-act="cancel-away"]'), false);
  assert.equal(await kid.evaluate(() => document.querySelectorAll('#thumbs .thumb').length), 0);
  assert.ok(!(await kid.evaluate(() => document.body.innerHTML)).includes('electric guitars'));
  await settled(tablet); await settled(phone);
  await phone.waitForSelector('#away-card', { state: 'hidden', timeout: 15000 });
  assert.deepEqual(await phone.evaluate(() => window.conceptApp.queue.items.map((i) => [i.status, i.files.length, i.meta.title])), [['done', 1, 'Neon Highway']]);
});

test('Cancel from another device stops the running one and the waiting ones, and the first device sees it', async () => {
  await tablet.evaluate(() => document.querySelector('#batch').value = 2); await tablet.evaluate(() => document.querySelector('#batch').dispatchEvent(new Event('change')));
  await song(tablet, { name: 'Two' });
  await phone.waitForFunction(() => /1 waiting/.test(document.querySelector('#away-card').textContent), null, { timeout: 15000 });
  await phone.click('#away-card [data-act="cancel-away"]');
  await phone.waitForSelector('.confirm'); assert.match(await phone.textContent('.confirm'), /2 runs/);
  await phone.click('.confirm button:last-child');
  await phone.waitForSelector('#away-card', { state: 'hidden', timeout: 15000 });
  await settled(tablet);
  assert.deepEqual(await tablet.evaluate(() => window.conceptApp.queue.items.slice(-2).map((i) => [i.status, i.meta.title])), [['cancelled', 'Two'], ['cancelled', 'Two 2']]);
  await tablet.evaluate(() => { document.querySelector('#batch').value = 1; document.querySelector('#batch').dispatchEvent(new Event('change')); });
});

test('a reload in the middle keeps the run its own, with its progress', async () => {
  await song(phone, { prompt: 'slow piano' });
  await phone.waitForFunction(() => window.conceptApp.queue.active.length === 1 && window.conceptApp.queue.active[0].historyId);
  await phone.reload(); await ready(phone);
  await phone.waitForFunction(() => document.querySelector('#thumbs .thumb.is-finishing'), null, { timeout: 15000 });
  assert.equal(await phone.isVisible('#away-card'), false);
  assert.equal(await phone.evaluate(() => window.conceptApp.queue.items.length), 1);
  await settled(phone);
});

test('the player shows the name and renames it, and the new name is everywhere', async () => {
  await tablet.evaluate(() => { const q = window.conceptApp.queue, it = q.items.find((i) => i.meta.title === 'Neon Highway'); window.conceptApp.openFile(it.files[0], { ...it.meta, historyId: it.historyId }); });
  await tablet.waitForSelector('.audio-player');
  assert.equal(await tablet.textContent('.audio-player .ov-title'), 'Neon Highway');
  assert.match(await tablet.textContent('.audio-player .ap-file'), /\.(mp3|flac|wav)$/);
  await tablet.click('.audio-player [data-act="more"]'); await tablet.click('.amenu [data-act="rename"]');
  assert.equal(await tablet.inputValue('.name-input'), 'Neon Highway');
  await tablet.fill('.name-input', 'Glass Hearts');
  assert.equal(await tablet.evaluate(() => { const r = document.querySelector('.name-dialog').getBoundingClientRect(); return !!document.elementFromPoint(r.x + r.width / 2, r.y + 20).closest('.name-dialog'); }), true, 'the box is above the player');
  await tablet.click('[data-act="save-name"]');
  await tablet.waitForFunction(() => document.querySelector('.audio-player .ov-title').textContent === 'Glass Hearts');
  await tablet.click('.audio-player [data-act="close"]');
  await tablet.waitForFunction(() => /Glass Hearts/.test(document.querySelector('#sec-recent').textContent));
  // Qwen names one that has none: the open pages hear of it
  const e = s.app.history.data.entries.find((x) => x.prompt === 'slow piano');
  await s.app.history.setAutoTitle(e.id, 'Quiet Rooms');
  await tablet.evaluate(() => window.conceptApp.openMusic({ page: 'library', list: 'all' }));
  await tablet.waitForFunction(() => /Glass Hearts/.test(document.querySelector('#music-host').textContent) && /Quiet Rooms/.test(document.querySelector('#music-host').textContent));
});

test('no page errors', () => { assert.deepEqual(errors, []); });
