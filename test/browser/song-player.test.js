// COMFY-633, 634: a song plays in one place. The big player (app/js/ui/audio-player.js) shows the bar's song
// (music-bar.js): it goes on when the view opens and closes, and both show the same one.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStack } from '../unit/helpers.js';
import { launch, menuAct } from './launch.js';

const SHOTS = process.env.SHOTS_DIR || '', COVER = process.env.COVER_PNG || '';
let s, browser, page;
const errors = [];
const app = (fn, a) => page.evaluate(fn, a);
function wav(sec, hz) { const sr = 8000, n = sr * sec, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / sr * hz * 6.283) * 3000), 44 + i * 2); return b; }
const LYRICS = '[Verse]\nSunlight on the open field\nEvery quiet mile feels real\nShoes off, running through the gold\nGot a hand I want to hold\n\n[Chorus]\nThere is no place I would rather be\nThan right here with the sky on me\nLet the whole world turn, let it all run free\nNo place I would rather be\n\n[Verse 2]\nEvening paints the hills in blue\nEvery road runs back to you';
const SONGS = [
  ['The Night We Drove All the Way to the Ocean and Never Looked Back Again', 'country rock, male vocals, slide guitar, 112 BPM, warm and wide', 60, LYRICS],
  ['Short One', 'solo piano', 3, '[instrumental]'],
  ['City Between Us', 'instrumental, synthwave, piano, 96 BPM', 60, '[instrumental]'],
  ['No Place I Would Rather Be', 'Pop, teenage female vocals, uplifting', 60, LYRICS],
];
const now = () => app(() => { const c = window.conceptApp, b = c.musicBar, p = c.audioPlayer; return { bar: b.current?.title || null, big: p.ov.isOpen ? document.querySelector('.ap-name').textContent : null, t: b.audio.currentTime, paused: b.audio.paused, own: !!p.own.getAttribute('src'), same: p.ov.isOpen && p.audio === b.audio }; });
const at = (sec) => app((v) => window.conceptApp.musicBar.seek(v), sec);
const shown = () => page.waitForSelector('.audio-player:not([hidden])');
const closed = () => page.waitForSelector('.audio-player', { state: 'hidden' });
const shut = async () => { await page.click('.audio-player [data-act="close"]'); await closed(); await page.waitForTimeout(100); };
const start = async (title) => { await app(() => window.conceptApp.openMusic({ page: 'library', list: 'all' })); await page.click(`.mv-rows .mv-row:has-text("${title}") .mv-row-name`); await page.waitForFunction((t) => window.conceptApp.musicBar.current?.title === t && window.conceptApp.musicBar.audio.currentTime > 0, title); };

before(async () => {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-song-'));
  fs.mkdirSync(path.join(outputDir, 'concept-app'));
  s = await startStack({ stepMs: 30, folderWorkflows: false, outputDir });
  let t = Date.now() - 10 * 864e5;
  for (const [i, [title, prompt, sec, lyrics]] of SONGS.entries()) {
    const f = { filename: `sp_${i}.wav`, subfolder: 'concept-app', type: 'output' };
    s.mock.files.set(`output/concept-app/${f.filename}`, wav(sec, 200 + i * 40));
    fs.writeFileSync(path.join(outputDir, 'concept-app', f.filename), s.mock.files.get(`output/concept-app/${f.filename}`));
    const e = await s.app.history.add({ workflow: 'ai:ace-step-15', prompt, seed: 7, status: 'done', files: [f], createdAt: (t += 864e5), params: { seconds: sec, lyrics } });
    await s.app.history.update(e.id, { title });
  }
  s.mock.files.set('output/concept-app/sp_voice.wav', wav(5, 300));
  await s.app.history.add({ workflow: 'x', prompt: 'a spoken line', status: 'done', files: [{ filename: 'sp_voice.wav', subfolder: 'concept-app', type: 'output' }], createdAt: t + 1000 });
  browser = await launch();
  page = await (await browser.newContext({ viewport: { width: 1280, height: 717 }, serviceWorkers: 'block' })).newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  if (COVER) {
    await page.route('**/api/history', async (r) => { const a = await r.fetch(), d = await a.json(); for (const x of d.sessions || []) for (const e of x.entries) for (const f of e.files || []) if (/sp_3/.test(f.filename)) f.cover = true; await r.fulfill({ response: a, json: d }); });
    await page.route('**/api/cover?*', (r) => r.fulfill({ contentType: 'image/png', body: fs.readFileSync(COVER) }));
  }
  await page.goto(s.base + '/');
  await page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
});
after(async () => { await browser?.close(); await s?.close(); });

test('a song that plays goes on when the big player opens and when it closes; one play is counted', async () => {
  await start('No Place I Would Rather Be');
  await at(20);
  await app(() => { const a = window.conceptApp.musicBar.audio; window.gaps = []; for (const e of ['pause', 'emptied', 'loadstart', 'seeking']) a.addEventListener(e, () => window.gaps.push(e)); });
  await page.waitForTimeout(150); await app(() => { window.gaps = []; });
  await page.click('#mbar .mb-now'); await shown();
  let n = await now();
  assert.deepEqual([n.big, n.paused, n.own, n.same], ['No Place I Would Rather Be', false, false, true]);
  assert.ok(n.t >= 20, `at ${n.t}`);
  assert.equal(await page.textContent('.ap-from'), 'Playing fromAll songs');
  assert.equal(await page.getAttribute('.audio-player .ap-play', 'aria-label'), 'Pause');
  await shut();
  n = await now();
  assert.equal(n.paused, false); assert.ok(n.t >= 20);
  assert.deepEqual(await app(() => window.gaps), [], 'the sound was never stopped, moved or loaded again');
  assert.equal(s.app.history.data.entries.length, 5);
  assert.equal(await app(() => window.conceptApp.musicBar.current.plays), 1);
});

test('paused stays paused at the same spot; seek, Play, shuffle, repeat, volume and the star are the bar\'s', async () => {
  await page.click('#mbar .mb-play'); await at(30);
  await page.click('#mbar .mb-now'); await shown();
  let n = await now();
  assert.equal(n.paused, true); assert.ok(Math.abs(n.t - 30) < 0.1);
  assert.deepEqual(await page.$$eval('.audio-player .ap-time', (x) => x.map((e) => e.textContent)), ['0:30', '1:00']);
  await page.$eval('.audio-player .ap-scrub', (r) => { r.value = '12'; r.dispatchEvent(new Event('input')); });
  assert.ok(Math.abs((await now()).t - 12) < 0.1);
  await page.click('.ap-shuffle'); await page.click('.ap-repeat');
  await page.$eval('.ap-vol', (r) => { r.value = '0.5'; r.dispatchEvent(new Event('input')); });
  assert.deepEqual(await app(() => { const b = window.conceptApp.musicBar; return [b.shuffle, b.repeat, b.audio.volume, b.vol.value]; }), [true, 'all', 0.5, '0.5']);
  assert.equal(await page.getAttribute('.ap-shuffle', 'aria-pressed'), 'true');
  await page.click('.ap-star');
  await page.waitForFunction(() => document.querySelector('.ap-star').classList.contains('on') && document.querySelector('#mbar .mb-star').classList.contains('on'));
  await page.click('.ap-shuffle'); await page.click('.ap-repeat'); await page.click('.ap-repeat');
  await page.click('.audio-player .ap-play');
  await page.waitForFunction(() => !window.conceptApp.musicBar.audio.paused);
  await shut();
  assert.equal((await now()).paused, false);
});

test('Next, a song that ends and Previous change both; an instrumental has no lyrics card', async () => {
  await page.click('#mbar .mb-now'); await shown();
  assert.deepEqual(await page.$$eval('.ap-verse small', (x) => x.map((e) => e.textContent)), ['Verse', 'Chorus', 'Verse 2']);
  assert.equal(await page.textContent('.ap-verse p'), 'Sunlight on the open field');
  await page.click('.ap-next');
  await page.waitForFunction(() => document.querySelector('.ap-name').textContent === 'City Between Us');
  assert.equal(await page.isVisible('.ap-lyrics'), false);
  if (SHOTS) for (const [n, w, hh] of [['nolyrics-sideways', 1280, 717], ['nolyrics-phone', 412, 870]]) { await page.setViewportSize({ width: w, height: hh }); await page.waitForTimeout(400); await page.screenshot({ path: `${SHOTS}/${n}.png` }); }
  await page.setViewportSize({ width: 1280, height: 717 });
  await page.keyboard.press('ArrowRight'); // like a swipe
  await page.waitForFunction(() => document.querySelector('.ap-name').textContent === 'Short One');
  await page.waitForFunction(() => /^The Night/.test(document.querySelector('.ap-name').textContent), null, { timeout: 9000 }); // it ended by itself
  let n = await now(); assert.equal(n.bar, n.big); assert.equal(n.paused, false);
  await page.click('.ap-back');
  await page.waitForFunction(() => document.querySelector('.ap-name').textContent === 'Short One');
  n = await now(); assert.equal(n.bar, 'Short One');
  await shut();
});

test('Open the player from a song\'s menu plays that song; Files: another song takes over, a voice has its own player', async () => {
  await start('City Between Us');
  await page.click('.mv-row:has-text("The Night We Drove") [data-act="more"]'); await page.click('.amenu [data-act="open-player"]'); await shown();
  let n = await now();
  assert.match(n.big, /^The Night/); assert.equal(n.bar, n.big); assert.equal(n.paused, false);
  await shut();
  const open = (name) => app((f) => { const c = window.conceptApp, x = c.musicView.songs.find((y) => y.file.filename === f); c.openFile(x.file, { ...x.entry, historyId: x.id }); }, name);
  await open('sp_3.wav'); await shown();
  await page.waitForFunction(() => window.conceptApp.musicBar.current.title === 'No Place I Would Rather Be' && !window.conceptApp.musicBar.audio.paused);
  await shut();
  await open('sp_voice.wav'); await shown();
  n = await now();
  assert.equal(n.paused, true, 'the music pauses'); assert.equal(n.own, true); assert.equal(n.same, false); assert.equal(n.bar, 'No Place I Would Rather Be');
  assert.equal(await page.isVisible('.ap-next'), false);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/voice.png` });
  await page.click('.audio-player .ap-play'); await page.waitForFunction(() => !window.conceptApp.audioPlayer.own.paused);
  await app(() => window.conceptApp.musicBar.resume()); // the lock screen's Play
  await page.waitForFunction(() => window.conceptApp.audioPlayer.own.paused);
  await app(() => window.conceptApp.musicBar.pause());
  await shut();
  assert.equal((await now()).own, false, 'it stops with its view');
  // a song opened while nothing plays waits for Play
  await open('sp_2.wav'); await shown();
  n = await now(); assert.equal(n.big, 'City Between Us'); assert.equal(n.paused, true);
  await shut();
});

test('it fits: nothing is cut off or on top of something else, on a tablet both ways and on phones', async () => {
  await start('No Place I Would Rather Be');
  await page.click('#mbar .mb-now'); await shown();
  for (const [name, w, hh] of [['tablet-sideways', 1280, 717], ['tablet-upright', 800, 1195], ['phone', 412, 870], ['phone-small', 360, 640], ['phone-sideways', 870, 390], ['window', 1000, 600]]) {
    await page.setViewportSize({ width: w, height: hh });
    for (const title of ['No Place I Would Rather Be', 'The Night We Drove']) {
      await app((t) => { const b = window.conceptApp.musicBar, i = b.queue.findIndex((x) => x.title.startsWith(t)); while (b.index !== i) b.step(b.index < i ? 1 : -1); }, title);
      await page.waitForTimeout(350);
      const g = await app(() => {
        const r = (q) => { const x = document.querySelector('.audio-player ' + q).getBoundingClientRect(); return { l: x.left, r: x.right, t: x.top, b: x.bottom }; };
        const list = ['.ap-art', '.ap-head', '.ap-pos', '.ap-ctl', '.ap-lyrics'].map((q) => [q, r(q)]), bad = [];
        for (const [q, x] of list) if (x.l < 0 || x.r > innerWidth + 0.5) bad.push(`${q} off the side`);
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { const a = list[i][1], b = list[j][1]; if (a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1) bad.push(`${list[i][0]} on ${list[j][0]}`); }
        const art = r('.ap-art'); if (Math.abs((art.r - art.l) - (art.b - art.t)) > 1) bad.push('the cover is not square');
        if (r('.ap-ctl').b > innerHeight) bad.push('the buttons are below the screen');
        const body = document.querySelector('.ap-body'); if (body.scrollWidth > body.clientWidth) bad.push('scrolls sideways');
        return bad;
      });
      assert.deepEqual(g, [], `${name}, ${title}`);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${title.slice(0, 3).trim()}.png` });
    }
  }
  await page.setViewportSize({ width: 1280, height: 717 });
  await shut();
});

test('Delete stops the song and closes the player', async () => {
  await page.click('#mbar .mb-now'); await shown();
  await menuAct(page, '.audio-player', 'delete');
  await page.click('.confirm [data-act="confirm"]');
  await closed();
  const n = await now(); assert.equal(n.bar, null); assert.equal(n.paused, true);
  assert.deepEqual(errors, []);
});
