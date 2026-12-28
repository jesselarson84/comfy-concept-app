// COMFY-630: the app with the PC really away (the server is stopped): it looks the same, Run is grey, what was
// kept opens, and it comes back by itself. Service worker and caches are the real ones.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from '../unit/helpers.js';
import { allFiles, launch } from './launch.js';
import { encodePng } from '../../scripts/png.js';

let s, browser, ctx, page, port;
const errors = [];
const png = (w, h, rgb) => encodePng(w, h, () => rgb);
function wav(sec = 2) { const sr = 8000, n = sr * sec, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(9000 * Math.sin(i / 5)), 44 + i * 2); return b; }
const off = async () => { s.app.server.closeAllConnections(); await new Promise((r) => { s.app.server.close(r); s.app.server.closeAllConnections(); }); };
const on = () => new Promise((r) => s.app.server.listen(port, '127.0.0.1', r));
const ready = (p) => p.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current, null, { timeout: 20000 });
const away = (v, p = page) => p.waitForFunction((x) => document.body.classList.contains('pc-away') === x, v, { timeout: 20000 });
const keptKeys = (p = page) => p.evaluate(async () => (await (await caches.open('kept-v1')).keys()).map((r) => decodeURIComponent(new URL(r.url).pathname + new URL(r.url).search)));

before(async () => {
  s = await startStack({ stepMs: 20, folderWorkflows: false, projects: true }); port = s.port;
  for (const [i, name] of ['kept', 'big'].entries()) {
    const f = { filename: `of_${name}.png`, subfolder: 'concept-app', type: 'output' };
    s.mock.files.set(`output/concept-app/${f.filename}`, name === 'big' ? Buffer.concat([png(900, 600, [40, 90, 200]), Buffer.alloc(3e6)]) : png(64, 64, [200, 60, 40]));
    await s.app.history.add({ workflow: 'ai:z-image-turbo', prompt: `a ${name} harbor`, seed: 1, status: 'done', images: [f], promptId: `j${i}`, favorite: name === 'kept', createdAt: Date.now() - i * 1000 });
  }
  const f = { filename: 'of_song.wav', subfolder: 'concept-app', type: 'output' };
  s.mock.files.set('output/concept-app/of_song.wav', wav());
  const e = await s.app.history.add({ workflow: 'ai:ace-step-15', prompt: 'slow', seed: 1, status: 'done', files: [f], promptId: 'j9', createdAt: Date.now() - 9000 });
  await s.app.history.update(e.id, { title: 'Harbor Song' });
  browser = await launch();
  ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (x) => errors.push(x.message));
  await page.addInitScript(() => { try { localStorage.setItem('keepLimitMB', '2'); } catch { /* the browser's own error page */ } }); // the 3 MB picture does not fit
  await page.goto(s.base); await ready(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await page.reload(); await ready(page); // every list passes the service worker once
  await page.waitForTimeout(600);
  await page.evaluate(() => window.conceptApp.keeper.sync());
});
after(async () => { await browser?.close(); await s?.close().catch(() => {}); });

test('the device keeps the favorite picture and the song, not the one over the limit', async () => {
  const k = await keptKeys();
  assert.ok(k.some((x) => /of_kept\.png/.test(x)) && k.some((x) => /of_song\.wav/.test(x)), k.join('\n'));
  assert.ok(!k.some((x) => /view.*of_big\.png/.test(x)));
});

test('the PC goes away while the app is open: only Run and what needs the PC turn grey', async () => {
  assert.equal(await page.isDisabled('#btn-generate'), false);
  await off();
  await away(true);
  assert.equal(await page.isDisabled('#btn-generate'), true);
  await page.waitForTimeout(4500); // past the "retrying" banner's grace period
  assert.equal(await page.isVisible('#banner'), false);
  assert.ok(await page.$eval('#btn-batch-add', (b) => Number(getComputedStyle(b).opacity)) < 0.5);
});

test('opened with the PC away: the same Files, songs and presets, nothing said about it', async () => {
  await page.reload(); await ready(page); await away(true);
  assert.equal(await page.isVisible('#banner'), false);
  assert.equal(await page.isDisabled('#btn-generate'), true);
  assert.equal(await page.isVisible('#comfy-launch'), false);
  await page.fill('#prompt', 'still typing'); // the form works
  await page.evaluate(() => window.conceptApp.openFiles()); await allFiles(page);
  await page.click('.history-session.unsorted h3');
  await page.waitForFunction(() => document.querySelectorAll('.history .thumb[data-id]').length === 3);
  await page.waitForFunction(() => [...document.querySelectorAll('.history .thumb:not(.is-file) img')].filter((i) => i.src).every((i) => i.complete && i.naturalWidth));
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/off-files.png` });
});

test('a kept picture opens whole, the other shows its thumbnail and says where the full one is', async () => {
  const open = async (name) => { await page.evaluate(async (n) => {
    const list = (await (await fetch('/api/history')).json()).sessions.flatMap((x) => x.entries).filter((e) => e.images.length).map((e) => ({ key: e.id, historyId: e.id, image: e.images[0], meta: e }));
    window.conceptApp.viewer.open(() => list, list.findIndex((x) => x.image.filename.includes(n)));
  }, name); };
  await open('kept');
  await page.waitForFunction(() => [...document.querySelectorAll('.viewer img')].some((i) => /^\/kept/.test(i.getAttribute('src') || '') && /of_kept/.test(i.src) && i.naturalWidth === 64));
  await page.keyboard.press('Escape'); await page.waitForTimeout(400);
  await open('big');
  await page.waitForFunction(() => [...document.querySelectorAll('.viewer .away-note')].some((n) => { const r = n.getBoundingClientRect(); return r.left > 0 && r.right < innerWidth; }));
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/off-viewer.png` });
  assert.match(await page.textContent('.viewer .away-note'), /on the PC/);
  await page.click('.viewer [data-act="more"]');
  const del = '.amenu [data-act="delete"]';
  assert.ok(await page.$eval(del, (b) => Number(getComputedStyle(b).opacity)) < 0.5);
  await page.click(del); await page.waitForTimeout(200);
  assert.ok(await page.isVisible(del), 'a grey Delete does nothing');
  await page.keyboard.press('Escape'); await page.waitForTimeout(200); await page.keyboard.press('Escape');
});

test('a kept song plays, by name, and can be moved through (parts of the file)', async () => {
  const r = await page.evaluate(async () => {
    const e = (await (await fetch('/api/history')).json()).sessions.flatMap((x) => x.entries).find((x) => x.files.length);
    const url = `/kept?${new URLSearchParams({ filename: e.files[0].filename, subfolder: e.files[0].subfolder, type: 'output', v: e.files[0].v })}`;
    const part = await fetch(url, { headers: { Range: 'bytes=100-199' } });
    const a = new Audio(url); await new Promise((ok, no) => { a.onloadedmetadata = ok; a.onerror = () => no(new Error('not playable')); });
    return { title: e.title, status: part.status, n: (await part.arrayBuffer()).byteLength, range: part.headers.get('content-range'), dur: Math.round(a.duration) };
  });
  assert.deepEqual(r, { title: 'Harbor Song', status: 206, n: 100, range: `bytes 100-199/${wav().length}`, dur: 2 });
  // COMFY-633: the big player opens on the song that plays, also with the PC away
  const big = await page.evaluate(async () => {
    const c = window.conceptApp; await c.openMusic({ page: 'library', list: 'all' });
    const song = c.musicView.songs.find((x) => x.title === 'Harbor Song'); c.musicBar.repeat = 'one'; c.musicBar.play([song], song.key);
    const until = async (f) => { for (let i = 0; i < 80 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); };
    await until(() => c.musicBar.audio.currentTime > 0); c.audioPlayer.openSong(); await until(() => document.querySelector('.audio-player .ap-name')?.textContent);
    const r = { name: document.querySelector('.audio-player .ap-name').textContent, playing: c.musicBar.playing, failed: !!c.musicBar.failed };
    c.audioPlayer.close(); await new Promise((r) => setTimeout(r, 200)); r.after = c.musicBar.playing; c.musicBar.repeat = 'off'; c.musicBar.stop(); return r;
  });
  assert.deepEqual(big, { name: 'Harbor Song', playing: true, failed: false, after: true });
  await page.goBack().catch(() => {});
});

test('Settings open too; how much is kept can be changed there', async () => {
  await page.click('#btn-settings'); await page.waitForSelector('[data-group="keep"]');
  await page.locator('[data-group="keep"]').scrollIntoViewIfNeeded();
  assert.match(await page.textContent('[data-part="kept"]'), /file/);
  assert.equal(await page.$eval('[data-group="keep"] .dd-btn', (b) => Number(getComputedStyle(b).opacity)), 1);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/off-settings.png` });
});

test('the way to the PC works but the app on it does not run (502): the same as away', async () => {
  const http = await import('node:http');
  const front = http.createServer((q, r) => { r.writeHead(502); r.end(); }); await new Promise((r) => front.listen(port, '127.0.0.1', r));
  await page.goto(s.base); await ready(page); await away(true);
  assert.equal(await page.isDisabled('#btn-generate'), true);
  front.closeAllConnections(); await new Promise((r) => { front.close(r); front.closeAllConnections(); });
});

test('the PC is back: Run comes back by itself, the lists are fresh, no reload', async () => {
  await page.evaluate(() => { window.sameP = true; });
  await on();
  await s.app.history.add({ workflow: 'ai:z-image-turbo', prompt: 'new one', seed: 1, status: 'done', images: [{ filename: 'of_kept.png', subfolder: 'concept-app', type: 'output' }], promptId: 'j20' });
  await away(false);
  await page.waitForFunction(() => !document.querySelector('#btn-generate').disabled);
  await page.waitForFunction(() => window.conceptApp.comfy.connected, null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => window.sameP), true);
  const n = await page.evaluate(async () => { const r = await fetch('/api/history'); return [r.headers.get('X-Kept'), (await r.json()).sessions.flatMap((x) => x.entries).length]; });
  assert.deepEqual(n, [null, 4]);
});

test('switching the device to Kid mode empties what was kept, also while files are being fetched; later starts keep it', async () => {
  const left = () => page.evaluate(async () => { const out = []; for (const n of ['kept-v1', 'posters-v1', 'models-v1']) if (await caches.has(n)) out.push(...(await (await caches.open(n)).keys()).map((r) => r.url)); return out; });
  assert.ok((await left()).length > 0);
  await page.evaluate(async () => { const k = window.conceptApp.keeper; await caches.delete('kept-v1'); k.sync(); });
  await page.evaluate(async () => { await window.conceptApp.setKidMode(true); });
  await page.waitForTimeout(1000);
  assert.deepEqual(await left(), []);
  await page.evaluate(async () => { const c = await caches.open('kept-v1'); await c.put('/kid-ok', new Response('x')); await window.conceptApp.setKidMode(true); });
  assert.equal((await left()).length, 1, 'what a kid device kept stays at the next start');
  await page.evaluate(() => window.conceptApp.setKidMode(false));
});

test('no page errors', () => assert.deepEqual(errors, []));
