// The frame (app/js/ui/shell.js): four sections, their pages, the project card.
//  phone / tablet portrait: sections in a bar at the bottom, pages as tabs under the top bar, Settings in the top bar
//  tablet landscape / PC:   a rail on the left with the project card, sections, pages, the PC line and Settings
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from '../unit/helpers.js';
import { launch } from './launch.js';

let s, browser, page;
const errors = [];
const app = (fn, a) => page.evaluate(fn, a);
const sectionOfCurrent = () => app(() => window.conceptApp.sectionOf(window.conceptApp.current.id));
const pagesShown = () => page.$$eval('#pages [data-page]', (b) => b.map((x) => [x.dataset.page, x.textContent.trim()]));
const bg = (sel) => page.$eval(sel, (e) => getComputedStyle(e).backgroundColor);

before(async () => {
  s = await startStack({ stepMs: 30, folderWorkflows: false });
  // one picture, one clip, one song and one model in Files, none in a project
  for (const [n, sub] of [['shell_pic.png', 'images'], ['shell_clip.mp4', 'files'], ['shell_song.mp3', 'files'], ['shell_model.glb', 'files']]) {
    s.mock.files.set(`output/concept-app/${n}`, Buffer.from('x'));
    const f = { filename: n, subfolder: 'concept-app', type: 'output' };
    await s.app.history.add({ workflow: 'x', prompt: n, status: 'done', images: sub === 'images' ? [f] : [], files: sub === 'files' ? [f] : [] });
  }
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, hasTouch: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.goto(s.base + '/');
  await page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
});
after(async () => { await browser?.close(); await s?.close(); });

test('phone: four sections in a bar at the bottom, the pages as tabs, Settings in the top bar; no Files, Nodes or menu button', async () => {
  assert.equal(await app(() => document.body.classList.contains('shell-wide')), false);
  assert.deepEqual(await page.$$eval('#bnav .sec:not([hidden])', (b) => b.map((x) => x.textContent.trim())), ['Image', 'Video', 'Music', '3D', 'Files']);
  assert.equal(await page.isVisible('#rail'), false);
  assert.equal(await page.getAttribute('#sec-image', 'aria-pressed'), 'true');
  assert.deepEqual(await pagesShown(), [['create', 'Create'], ['library', 'Library'], ['loras', 'LoRAs']]);
  assert.equal(await page.getAttribute('#nav-create', 'aria-pressed'), 'true');
  assert.equal(await page.$eval('#pages', (p) => p.parentElement.className), 'topbar');
  assert.equal(await page.isVisible('.topbar > #btn-settings'), true);
  assert.equal(await page.$('#btn-history, #btn-menu, #btn-canvas, #btn-edit, #btn-lora, #btn-build3d'), null);
  // the bar sits under the app, never over Run
  const g = await app(() => ({ run: document.querySelector('#btn-generate').getBoundingClientRect().bottom, nav: document.querySelector('#bnav').getBoundingClientRect().top, vh: innerHeight, navB: document.querySelector('#bnav').getBoundingClientRect().bottom }));
  assert.ok(g.run <= g.nav && g.navB === g.vh, JSON.stringify(g));
  assert.equal(await app(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll');
});

test('a section opens on its own presets, pages and colour; the list holds that section only', async () => {
  const want = { video: ['Video', 'rgb(155, 123, 255)', ['Create', 'Library', 'Editor']], music: ['Audio', 'rgb(255, 107, 74)', ['Home', 'Create', 'Library']], d3: ['3D', 'rgb(63, 207, 111)', ['Create', 'Library', 'Build']], image: ['Image', 'rgb(11, 140, 233)', ['Create', 'Library', 'LoRAs']] };
  for (const [key, [group, color, pages]] of Object.entries(want)) {
    await page.click(`#sec-${key}`);
    await page.waitForFunction((k) => document.body.dataset.sec === k, key);
    if (key === 'music') { // Music opens on its Home page; Create holds the form
      await page.waitForFunction(() => document.body.classList.contains('music-on'));
      assert.equal(await page.textContent('#page-title'), 'Home');
      await page.click('#nav-create');
      await page.waitForFunction(() => !document.body.classList.contains('music-on'));
    }
    assert.equal(await sectionOfCurrent(), key, `${key}: a preset of the section is on the form`);
    assert.deepEqual((await pagesShown()).map((x) => x[1]), pages);
    assert.equal(await bg('#btn-generate'), color, `${key}: Run takes the section colour`);
    assert.equal(await page.getAttribute(`#sec-${key}`, 'aria-pressed'), 'true');
    await page.click('#preset-btn');
    assert.deepEqual(await page.$$eval('#picker .grp', (g) => g.map((x) => x.dataset.section)), [group]);
    await page.keyboard.press('Escape');
  }
});

test('a section remembers its last preset; a search still finds every preset and picking one moves to its section', async () => {
  await page.click('#preset-btn');
  await page.click('#picker .ent[data-preset="ai:klein-4b-t2i"] .nm');
  await page.waitForFunction(() => window.conceptApp.current?.id === 'ai:klein-4b-t2i');
  await page.click('#sec-d3');
  await page.waitForFunction(() => document.body.dataset.sec === 'd3');
  await page.click('#sec-image');
  await page.waitForFunction(() => window.conceptApp.current?.id === 'ai:klein-4b-t2i');
  // search from Image for a 3D preset
  await page.click('#preset-btn');
  await page.fill('#picker .picker-search', 'hunyuan3d');
  await page.click('#picker .ent[data-preset="ai:hunyuan3d-21"] .nm');
  await page.waitForFunction(() => document.body.dataset.sec === 'd3' && window.conceptApp.current?.id === 'ai:hunyuan3d-21');
  assert.equal(await page.getAttribute('#sec-d3', 'aria-pressed'), 'true');
  await page.click('#sec-image');
  await page.waitForFunction(() => document.body.dataset.sec === 'image');
});

test('Library shows only the section kind: pictures in Image, clips in Video, songs in Music, models in 3D', async () => {
  const want = { image: ['Library', 'shell_pic.png'], video: ['Library', 'shell_clip.mp4'], music: ['Library', 'shell_song.mp3'], d3: ['Library', 'shell_model.glb'] };
  for (const [key, [title, file]] of Object.entries(want)) {
    await page.click(`#sec-${key}`);
    await page.click('#nav-library');
    if (key === 'music') { // Music has its own song list
      await page.waitForSelector('#music-host .mv-row');
      assert.equal(await page.textContent('#page-title'), title);
      assert.equal(await page.locator('#music-host .mv-row').count(), 1);
      assert.equal(await app(() => window.conceptApp.musicView.songs[0].file.filename), file);
      continue;
    }
    // one plain grid with chips: no folders, no New folder (those are in Files)
    await page.waitForSelector('.history.flat .thumb[data-id]');
    assert.equal(await page.textContent('#page-title'), title);
    assert.equal(await page.getAttribute('#nav-library', 'aria-pressed'), 'true');
    assert.equal(await page.isVisible('#preset-btn'), false);
    assert.deepEqual(await page.$$eval('.lib-chip', (c) => c.map((x) => x.dataset.list)), ['all']);
    assert.equal(await page.locator('.history-list h3:visible, .hgroup:visible').count(), 0);
    assert.equal(await page.isVisible('.history-top:not(.sel-bar)'), false);
    const shown = await app(() => window.conceptApp.historyView.allEntries().map((e) => (e.images[0] || e.files[0]).filename));
    assert.deepEqual(shown, [file], key);
    assert.equal(await page.locator('.history .thumb[data-id]').count(), 1);
  }
  await page.click('#nav-create');
  await page.waitForSelector('.history', { state: 'hidden' });
  assert.equal(await app(() => !!history.state?.history), false, 'no Back entry left behind');
});

test('pages: LoRAs under Image, Editor under Video, Build under 3D; Create goes back; Back leaves too', async () => {
  for (const [sec, nav, cls, title] of [['image', 'loras', 'lora-on', 'LoRAs'], ['video', 'editor', 'edit-on', 'Editor'], ['d3', 'build', 'builds3d-on', 'Build']]) {
    await page.click(`#sec-${sec}`);
    await page.click(`#nav-${nav}`);
    await page.waitForFunction((c) => document.body.classList.contains(c), cls);
    assert.equal(await page.textContent('#page-title'), title);
    assert.equal(await page.getAttribute(`#nav-${nav}`, 'aria-pressed'), 'true');
    assert.equal(await page.getAttribute(`#sec-${sec}`, 'aria-pressed'), 'true');
    await page.click('#nav-create');
    await page.waitForFunction((c) => !document.body.classList.contains(c), cls);
    assert.equal(await page.isVisible('#panel'), true);
  }
  await page.click('#sec-image'); await page.click('#nav-loras');
  await page.waitForFunction(() => document.body.classList.contains('lora-on'));
  await page.goBack();
  await page.waitForFunction(() => !document.body.classList.contains('lora-on'));
  // one page straight to another takes over its Back entry: one Back is the form again
  await page.click('#nav-library'); await page.waitForSelector('.history');
  await page.click('#nav-loras'); await page.waitForFunction(() => document.body.classList.contains('lora-on') && !document.body.classList.contains('history-on'));
  await page.goBack();
  await page.waitForFunction(() => !document.body.classList.contains('lora-on') && !document.body.classList.contains('history-on'));
  assert.equal(await page.isVisible('#panel'), true);
});

test('Settings holds Nodes as one line; it opens the node view and any section leaves it', async () => {
  await page.click('#btn-settings');
  await page.waitForSelector('.settings-sheet #btn-canvas');
  assert.equal(await page.textContent('#page-title'), 'Settings');
  assert.match(await page.textContent('#btn-canvas'), /Open the node view/);
  for (const k of ['image', 'video', 'music', 'd3']) assert.equal(await page.getAttribute(`#sec-${k}`, 'aria-pressed'), 'false', 'Settings belongs to no section');
  await page.click('#btn-canvas');
  await page.waitForFunction(() => document.body.classList.contains('node-view-on') && !document.body.classList.contains('settings-on'));
  await page.click('#sec-image');
  await page.waitForFunction(() => !document.body.classList.contains('node-view-on'));
  assert.equal(await page.isVisible('#panel'), true);
});

test('while something runs: the form stays on its preset, another section opens on its library, the running section has a dot', async () => {
  await app(() => window.conceptApp.selectPreset('ai:z-image-turbo'));
  await page.fill('#prompt', 'a long run');
  s.mock.stepMs = 400;
  await page.click('#btn-generate');
  await page.waitForFunction(() => window.conceptApp.queue.active.length > 0);
  await page.waitForFunction(() => !document.querySelector('#sec-image .sec-dot').hidden);
  assert.equal(await page.$eval('#sec-video .sec-dot', (d) => d.hidden), true);
  await page.click('#sec-video');
  await page.waitForSelector('.history');
  assert.equal(await page.textContent('#page-title'), 'Library');
  assert.equal(await app(() => window.conceptApp.current.id), 'ai:z-image-turbo', 'the running preset stays on the form');
  await page.click('#nav-create');
  await page.waitForFunction(() => /Running/.test(document.getElementById('toast')?.textContent || ''));
  assert.equal(await page.isVisible('.history'), true);
  await page.click('#sec-image');
  await page.waitForSelector('.history', { state: 'hidden' });
  s.mock.stepMs = 30;
  await page.waitForFunction(() => window.conceptApp.queue.active.length === 0, null, { timeout: 30000 });
  await page.waitForFunction(() => document.querySelector('#sec-image .sec-dot').hidden);
});

test('tablet landscape: the rail holds the project card, sections, pages, the PC line and Settings', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForFunction(() => document.body.classList.contains('shell-wide'));
  assert.equal(await page.isVisible('#bnav'), false);
  for (const sel of ['#rail', '#rail #proj-card', '#rail #proj-switch', '#rail #sections', '#rail #pages', '#rail #rail-status', '#rail #btn-settings']) assert.equal(await page.isVisible(sel), true, sel);
  assert.deepEqual(await page.$$eval('#rail .sec', (b) => b.map((x) => x.textContent.trim())), ['Image', 'Video', 'Music', '3D', 'Files']);
  assert.equal(await page.isVisible('#project-row'), false, 'the form does not repeat the project');
  assert.match(await page.textContent('#proj-card'), /Project\s*No project/);
  assert.equal(await page.textContent('#rail-status'), 'PC ready');
  const g = await app(() => { const r = document.querySelector('#rail').getBoundingClientRect(), a = document.querySelector('#app').getBoundingClientRect(), p = document.querySelector('#panel').getBoundingClientRect(), q = document.querySelector('#results').getBoundingClientRect(); return { rail: r.right, app: a.left, panel: p.left, res: q.left, pr: p.right, vw: innerWidth, sw: document.documentElement.scrollWidth }; });
  assert.ok(g.rail > 150 && Math.abs(g.app - g.rail) < 1 && g.panel >= g.rail && g.res >= g.pr - 1 && g.sw <= g.vw, JSON.stringify(g));
  // icon and label sit in the middle of every section tile (the label must fit inside it)
  const off = await app(() => [...document.querySelectorAll('#rail .sec')].map((t) => { const r = t.getBoundingClientRect(), c = r.x + r.width / 2, i = t.querySelector('.i').getBoundingClientRect(), l = t.querySelector('span').getBoundingClientRect(); return [Math.abs(i.x + i.width / 2 - c), Math.abs(l.x + l.width / 2 - c), l.width <= r.width - 6]; }));
  for (const [icon, label, fits] of off) assert.ok(icon < 0.6 && label < 0.6 && fits, JSON.stringify(off));
  // the Files tile: everything, of every kind, in its projects and folders; it belongs to no section
  await page.click('#sec-files');
  await page.waitForSelector('.history-session.unsorted h3');
  assert.equal(await page.textContent('#page-title'), 'Files');
  assert.equal(await page.getAttribute('#sec-files', 'aria-pressed'), 'true');
  for (const k of ['image', 'video', 'music', 'd3']) assert.equal(await page.getAttribute(`#sec-${k}`, 'aria-pressed'), 'false');
  assert.equal(await page.isVisible('#pages'), false, 'no section pages beside Files');
  assert.equal(await page.isVisible('.history-top:not(.sel-bar) [data-act], .history-top:not(.sel-bar) button'), true, 'New folder is here');
  assert.equal(await page.evaluate(() => document.querySelector('.history').classList.contains('flat')), false);
  assert.equal(await app(() => window.conceptApp.historyView.allEntries().length), 5, 'four seeded results and the run above');
  // the arrow: the same project list as the chip in the form, dropped from the card
  await page.click('#proj-switch');
  await page.waitForFunction(() => /No project/.test(document.querySelector('.pj-pop')?.textContent || ''));
  await page.keyboard.press('Escape');
  await page.click('#rail #btn-settings');
  await page.waitForSelector('.settings-sheet');
  await page.click('#nav-create');
  await page.waitForSelector('.settings-sheet', { state: 'detached' });
  await page.setViewportSize({ width: 412, height: 860 });
  await page.waitForFunction(() => !document.body.classList.contains('shell-wide'));
  assert.equal(await page.isVisible('#bnav #sec-image'), true);
  assert.equal(await page.isVisible('.topbar > #btn-settings'), true);
});

test('no page errors in the frame run', () => { assert.deepEqual(errors, []); });
