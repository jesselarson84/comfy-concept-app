// The Music pages (app/js/ui/music-view.js) and the player that stays at the bottom (music-bar.js).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from '../unit/helpers.js';
import { launch } from './launch.js';

let s, browser, page, phone;
const errors = [];
const app = (fn, a) => page.evaluate(fn, a);
function wav(sec = 4, hz = 220) { const sr = 8000, n = sr * sec, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / sr * hz * 6.283) * 3000), 44 + i * 2); return b; }
const SONGS = [['Old Road', 'country, slow', 'ai:ace-step-15', 'p', false], ['Night Bus', 'lofi, soft keys', 'x', null, true], ['Red Sky', 'rock, big drums', 'ai:ace-step-15', 'p', false], ['Last One', 'solo piano', 'ai:ace-step-15', null, false]];
const watch = (p) => { p.on('pageerror', (e) => errors.push('pageerror: ' + e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); }); };
const ready = (p) => p.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
const playing = (p = page) => p.evaluate(() => { const b = window.conceptApp.musicBar; return { title: b.current?.title || null, paused: b.audio.paused, on: document.body.classList.contains('mbar-on') }; });

before(async () => {
  s = await startStack({ stepMs: 30, folderWorkflows: false, projects: true });
  const proj = await (await fetch(`${s.base}/api/projects/new`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Road Trip' }) })).json();
  const pid = proj.id || proj.project?.id;
  let t = Date.now() - 10 * 864e5;
  for (const [i, [title, prompt, wf, p, fav]] of SONGS.entries()) {
    const f = { filename: `mt_song_${i}.wav`, subfolder: 'concept-app', type: 'output' };
    s.mock.files.set(`output/concept-app/${f.filename}`, wav(4, 200 + i * 40));
    const e = await s.app.history.add({ workflow: wf, prompt, seed: 7, status: 'done', files: [f], favorite: fav, project: p ? pid : null, createdAt: (t += 864e5), params: { seconds: 100 + i, lyrics: '[instrumental]' } });
    await s.app.history.update(e.id, { title });
  }
  // a picture too: it must not show among the songs
  s.mock.files.set('output/concept-app/mt_pic.png', Buffer.from('x'));
  await s.app.history.add({ workflow: 'x', prompt: 'pic', status: 'done', images: [{ filename: 'mt_pic.png', subfolder: 'concept-app', type: 'output' }] });
  browser = await launch();
  page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage(); watch(page);
  await page.goto(s.base + '/'); await ready(page);
});
after(async () => { await browser?.close(); await s?.close(); });

test('Listen: a card per project with songs and Favorites, the newest songs, the search box and Create a song', async () => {
  await page.click('#sec-music'); await page.click('#nav-listen');
  await page.waitForSelector('#music-host .mv-card');
  assert.equal(await page.textContent('#page-title'), 'Listen');
  assert.equal(await page.getAttribute('#nav-listen', 'aria-pressed'), 'true');
  assert.deepEqual(await page.$$eval('#pages [data-page], #rail [data-page]', (b) => [...new Set(b.map((x) => x.textContent.trim()))]), ['Create', 'Listen']);
  assert.deepEqual(await page.$$eval('.mv-card', (c) => c.map((x) => x.dataset.list)), [`p:${await app(() => window.conceptApp.musicView.songs.find((x) => x.project).project)}`, 'fav']);
  assert.match(await page.textContent('.mv-card'), /Road Trip/);
  assert.match(await page.textContent('.mv-card'), /2 songs/);
  const cols = await page.$$eval('.mv-col', (c) => c.map((x) => [x.querySelector('h3').textContent, [...x.querySelectorAll('.mv-row .mv-row-name b')].map((n) => n.textContent.trim())]));
  assert.deepEqual(cols[0], ['Newest', ['Last One', 'Red Sky', 'Night Bus', 'Old Road']]);
  assert.deepEqual(cols.find((c) => c[0] === 'Favorites')[1], ['Night Bus']);
  assert.equal(await page.isVisible('#music-q'), true);
  assert.equal(await page.isVisible('#music-create'), true);
  assert.equal(await page.isVisible('#mbar'), false, 'no player until a song is started');
});

test('tap a song: it plays in the bar at the bottom, the play is counted, the page stays; pause, next and close work', async () => {
  await page.click('.mv-col .mv-row:nth-child(2)');
  await page.waitForFunction(() => document.body.classList.contains('mbar-on') && !window.conceptApp.musicBar.audio.paused);
  assert.deepEqual(await playing(), { title: 'Red Sky', paused: false, on: true });
  assert.equal(await page.textContent('#mbar .mb-title'), 'Red Sky');
  assert.equal(await page.textContent('#page-title'), 'Listen', 'the page did not change');
  // the bar sits under the page, it covers nothing
  const g = await app(() => ({ host: document.querySelector('#music-host').getBoundingClientRect().bottom, bar: document.querySelector('#mbar').getBoundingClientRect().top, barB: document.querySelector('#mbar').getBoundingClientRect().bottom, vh: innerHeight }));
  assert.ok(g.host <= g.bar + 1 && Math.abs(g.barB - g.vh) <= 1, JSON.stringify(g));
  await page.waitForFunction(() => window.conceptApp.musicView.songs.find((x) => x.title === 'Red Sky').plays === 1);
  assert.match(await page.textContent('.mv-jump'), /Red Sky/);
  await page.click('#mbar .mb-play');
  await page.waitForFunction(() => window.conceptApp.musicBar.audio.paused);
  await page.click('#mbar .mb-next');
  await page.waitForFunction(() => window.conceptApp.musicBar.current?.title === 'Night Bus' && !window.conceptApp.musicBar.audio.paused);
  // it keeps playing on another section's page
  await page.click('#sec-image');
  await page.waitForFunction(() => !document.body.classList.contains('music-on'));
  assert.deepEqual(await playing(), { title: 'Night Bus', paused: false, on: true });
  const run = await app(() => ({ run: document.querySelector('#btn-generate').getBoundingClientRect().bottom, bar: document.querySelector('#mbar').getBoundingClientRect().top }));
  assert.ok(run.run <= run.bar + 1, 'Run is not under the player ' + JSON.stringify(run));
  await page.click('#mbar .mb-close');
  await page.waitForFunction(() => !document.body.classList.contains('mbar-on'));
  assert.equal((await playing()).paused, true);
});

test('Listen, one list: playlists as chips, a card opens its list, Play starts it, a star and a new name are kept, search narrows', async () => {
  await page.click('#sec-music'); await page.click('#nav-listen');
  await page.waitForSelector('.mv-card');
  await page.click('.mv-card');
  await page.waitForSelector('.mv-rows .mv-row');
  assert.equal(await page.textContent('#page-title'), 'Listen');
  assert.equal(await page.getAttribute('#nav-listen', 'aria-pressed'), 'true');
  assert.deepEqual(await page.$$eval('.mv-chip[data-list]', (c) => c.map((x) => x.textContent.replace(/\s+/g, ' ').trim())), ['All songs4', 'Favorites1', 'Road Trip2', 'Not in a project2']);
  assert.match(await page.textContent('.mv-head'), /Road Trip/);
  assert.deepEqual(await page.$$eval('.mv-rows .mv-row-name b', (n) => n.map((x) => x.textContent.trim())), ['Red Sky', 'Old Road']);
  assert.equal(await page.locator('.mv-rows .mv-row [data-act="retake"]').count(), 2, 'ACE-Step songs offer Retake');
  await page.click('.mv-head [data-act="play-all"]');
  await page.waitForFunction(() => window.conceptApp.musicBar.current?.title === 'Red Sky' && !window.conceptApp.musicBar.audio.paused);
  assert.equal(await page.locator('.mv-rows .mv-row.current').count(), 1);
  await page.click('#mbar .mb-play');
  // star
  await page.click('.mv-rows .mv-row[aria-label="Play Old Road"] .mv-star');
  await page.waitForFunction(() => window.conceptApp.musicView.songs.find((x) => x.title === 'Old Road').favorite);
  assert.match(await page.textContent('.mv-chip[data-list="fav"]'), /2/);
  // rename from the row menu
  await page.click('.mv-rows .mv-row[aria-label="Play Old Road"] .more-btn');
  await page.click('text=Rename');
  await page.fill('.name-dialog input', 'Older Road');
  await page.click('.name-dialog [data-act="save-name"]');
  await page.waitForFunction(() => [...document.querySelectorAll('.mv-rows .mv-row-name b')].some((n) => n.textContent.trim() === 'Older Road'));
  const kept = (await (await fetch(s.base + '/api/history')).json()).sessions.flatMap((x) => x.entries).find((e) => e.title === 'Older Road');
  assert.equal(kept.favorite, true);
  // all songs + search
  await page.click('.mv-chip[data-list="all"]');
  await page.waitForFunction(() => document.querySelectorAll('.mv-rows .mv-row').length === 4);
  await page.fill('#music-q', 'piano');
  await page.waitForFunction(() => document.querySelectorAll('.mv-rows .mv-row').length === 1);
  assert.equal((await page.textContent('.mv-rows .mv-row-name b')).trim(), 'Last One');
  await page.fill('#music-q', '');
  // Create a song goes to the form, Back entries are not left behind
  await page.click('#music-create');
  await page.waitForFunction(() => !document.body.classList.contains('music-on'));
  assert.equal(await app(() => window.conceptApp.sectionOf(window.conceptApp.current.id)), 'music');
  assert.equal(await app(() => !!history.state?.music), false);
  await app(() => window.conceptApp.musicBar.stop());
});

test('phone: pages as tabs, the small player above the section bar, nothing runs off the side; Back leaves the page', async () => {
  phone = await (await browser.newContext({ viewport: { width: 412, height: 860 }, hasTouch: true })).newPage(); watch(phone);
  await phone.goto(s.base + '/'); await ready(phone);
  await phone.click('#sec-music'); await phone.click('#nav-listen');
  await phone.waitForSelector('#music-host .mv-card');
  assert.deepEqual(await phone.$$eval('#pages [data-page]', (b) => b.map((x) => x.textContent.trim())), ['Create', 'Listen']);
  await phone.click('.mv-col .mv-row');
  await phone.waitForFunction(() => document.body.classList.contains('mbar-on') && !window.conceptApp.musicBar.audio.paused);
  const g = await phone.evaluate(() => { const r = (q) => document.querySelector(q).getBoundingClientRect(); return { bar: r('#mbar').bottom, nav: r('#bnav').top, navB: r('#bnav').bottom, host: r('#music-host').bottom, barT: r('#mbar').top, vh: innerHeight, side: document.documentElement.scrollWidth - innerWidth, prev: getComputedStyle(document.querySelector('#mbar .mb-prev')).display }; });
  assert.ok(Math.abs(g.bar - g.nav) <= 1 && g.navB === g.vh && g.host <= g.barT + 1, JSON.stringify(g));
  assert.equal(g.side, 0); assert.equal(g.prev, 'none');
  await phone.click('.mv-see');
  await phone.waitForSelector('.mv-rows .mv-row');
  await phone.click('.mv-back'); await phone.waitForSelector('.mv-col'); // back to the first view of Listen
  await phone.click('.mv-see'); await phone.waitForSelector('.mv-rows .mv-row');
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  await phone.goBack();
  await phone.waitForFunction(() => !document.body.classList.contains('music-on'));
  assert.equal((await playing(phone)).on, true, 'the song plays on');
  await phone.evaluate(() => window.conceptApp.musicBar.stop());
});

test('COMFY-628: holding a song in Listen, or a right-click, opens its menu with Rename; the song does not play; a scroll opens nothing', async () => {
  const cdp = await phone.context().newCDPSession(phone), touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y]) => ({ x, y })) });
  const spot = async (loc) => { await loc.scrollIntoViewIfNeeded(); await phone.waitForTimeout(80); const b = await loc.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const hold = async (loc) => { const at = await spot(loc); await touch('touchStart', [at]); await phone.waitForTimeout(700); await touch('touchEnd', []); await phone.waitForTimeout(150); return at; };
  const quiet = async (what) => assert.deepEqual([(await playing(phone)).on, (await playing(phone)).paused], [false, true], `${what}: nothing plays`);
  const shut = async () => { await phone.keyboard.press('Escape'); await phone.waitForSelector('.amenu', { state: 'detached' }); };
  await phone.evaluate(() => window.conceptApp.musicBar.stop());
  await phone.click('#sec-music'); await phone.click('#nav-listen'); await phone.waitForSelector('.mv-col .mv-row'); await phone.waitForTimeout(400); // read again, drawn again
  const places = { 'Jump back in': '.mv-jump .mv-tile', Newest: '.mv-col[data-list^="all"] .mv-row', Favorites: '.mv-col[data-list="fav"] .mv-row', 'Most played': '.mv-col[data-list="all:plays"] .mv-row' };
  for (const [what, sel] of Object.entries(places)) {
    await hold(phone.locator(sel).first());
    assert.equal(await phone.locator('.amenu [data-act="rename"]').count(), 1, `${what}: the menu stays open, with Rename`);
    const m = await phone.locator('.amenu').boundingBox(); assert.ok(m.x >= 0 && m.x + m.width <= 412 && m.y >= 0 && m.y + m.height <= 860, `${what}: all of it on the screen ${JSON.stringify(m)}`);
    await quiet(what); await shut();
  }
  // rename from there
  await hold(phone.locator('.mv-col .mv-row[aria-label="Play Last One"]').first());
  await phone.tap('.amenu [data-act="rename"]'); await phone.fill('.name-dialog input', 'Final One'); await phone.tap('.name-dialog [data-act="save-name"]');
  await phone.waitForSelector('.mv-col .mv-row[aria-label="Play Final One"]'); await quiet('rename');
  // a list, and what a search finds
  await phone.click('.mv-see'); await phone.waitForSelector('.mv-rows .mv-row'); await phone.waitForTimeout(400);
  await hold(phone.locator('.mv-rows .mv-row').nth(1)); assert.equal(await phone.locator('.amenu').count(), 1); await quiet('a list'); await shut();
  await hold(phone.locator('.mv-rows .mv-star').first()); assert.equal(await phone.locator('.amenu').count(), 1, 'also with the finger on the star'); await shut();
  // a finger that moves scrolls: no menu, no song
  const at = await spot(phone.locator('.mv-rows .mv-row').first());
  await touch('touchStart', [at]); for (let i = 1; i <= 6; i++) { await touch('touchMove', [[at[0], at[1] - i * 8]]); await phone.waitForTimeout(20); }
  await phone.waitForTimeout(700); await touch('touchEnd', []); assert.equal(await phone.locator('.amenu').count(), 0); await quiet('a scroll');
  // a tap still plays, right after a hold too
  await hold(phone.locator('.mv-rows .mv-row').first()); await shut(); await phone.tap('.mv-rows .mv-row');
  await phone.waitForFunction(() => window.conceptApp.musicBar.current && !window.conceptApp.musicBar.audio.paused);
  await phone.evaluate(() => window.conceptApp.musicBar.stop());
  // PC: the right button
  await app(() => window.conceptApp.musicBar.stop());
  await page.click('#sec-music'); await page.click('#nav-listen'); await page.waitForSelector('.mv-col .mv-row');
  for (const sel of ['.mv-jump .mv-tile', '.mv-col .mv-row']) {
    await page.click(sel, { button: 'right' }); assert.equal(await page.locator('.amenu [data-act="rename"]').count(), 1, sel);
    assert.equal((await playing()).on, false); await page.keyboard.press('Escape'); await page.waitForSelector('.amenu', { state: 'detached' });
  }
  await page.click('#music-q'); await page.fill('#music-q', 'piano'); await page.waitForFunction(() => document.querySelectorAll('.mv-rows .mv-row').length === 1);
  await page.click('.mv-rows .mv-row', { button: 'right' }); assert.equal(await page.locator('.amenu').count(), 1, 'found songs'); await page.keyboard.press('Escape'); await page.fill('#music-q', '');
});

test('no errors on the page', () => { assert.deepEqual(errors, []); });
