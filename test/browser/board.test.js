// The project board (app/js/ui/project-board.js), its hand-offs, and the "recent" block of the Create pages.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startStack } from '../unit/helpers.js';
import { launch } from './launch.js';

let s, browser, page, pid;
const errors = [], ids = {};
const app = (fn, a) => page.evaluate(fn, a);
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const watch = (p) => { p.on('pageerror', (e) => errors.push('pageerror: ' + e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); }); };
const ready = (p) => p.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
function clip(sec) {
  if (!hasFfmpeg) return Buffer.from('x');
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bt-')), 'c.mp4');
  spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=blue:s=64x64:d=${sec}`, '-pix_fmt', 'yuv420p', out]);
  return fs.readFileSync(out);
}
async function add(name, kind, o = {}) {
  const f = { filename: name, subfolder: 'concept-app', type: 'output' };
  s.mock.files.set(`output/concept-app/${name}`, o.bytes || Buffer.from('x'));
  const e = await s.app.history.add({ workflow: 'ai:z-image-turbo', prompt: o.prompt || name, status: 'done', images: kind === 'image' ? [f] : [], files: kind === 'image' ? [] : [f], project: o.none ? null : pid, source: o.source, createdAt: Date.now() - (o.ago || 0) * 6e4 });
  ids[name] = e.id;
  return e.id;
}
const pickProject = async () => { await page.click('#proj-switch'); await page.locator('.pj-pop').getByText('Road Trip').click(); await page.waitForFunction(() => /Road Trip/.test(document.querySelector('#proj-card').textContent)); };

before(async () => {
  s = await startStack({ stepMs: 30, folderWorkflows: false, projects: true });
  const proj = await (await fetch(`${s.base}/api/projects/new`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Road Trip' }) })).json();
  pid = proj.id || proj.project?.id;
  await add('bt_car.png', 'image', { prompt: 'a red car on a desert road', ago: 9 });
  await add('bt_sky.png', 'image', { prompt: 'a stormy sky', ago: 8 });
  await add('bt_drive.mp4', 'video', { prompt: 'the car driving', source: ids['bt_car.png'], ago: 7, bytes: clip(12) });
  await add('bt_car.glb', '3d', { prompt: 'the car as a model', source: ids['bt_car.png'], ago: 6 });
  await add('bt_song.mp3', 'audio', { prompt: 'southern rock, slide guitar', source: ids['bt_drive.mp4'], ago: 5 });
  await add('bt_loose.png', 'image', { prompt: 'not in a project', none: true, ago: 4 });
  browser = await launch();
  page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage(); watch(page);
  await page.goto(s.base + '/'); await ready(page);
});
after(async () => { await browser?.close(); await s?.close(); });

test('the project card opens the board: with no project it shows what is in none', async () => {
  await page.click('#proj-card');
  await page.waitForSelector('.pb-row[data-kind="image"] .pb-tile');
  assert.equal(await page.textContent('#page-title'), 'Project board');
  assert.equal(await page.getAttribute('#proj-card', 'aria-pressed'), 'true');
  for (const k of ['image', 'video', 'music', 'd3', 'files']) assert.equal(await page.getAttribute(`#sec-${k}`, 'aria-pressed'), 'false', 'the board belongs to no section');
  assert.equal(await page.isVisible('#pages'), false);
  assert.equal(await page.textContent('.pb-head h2'), 'No project');
  assert.deepEqual(await page.$$eval('.pb-tile[data-id]', (t) => t.length), 1);
  assert.match(await page.textContent('.pb-row[data-kind="video"]'), /No clips in this project yet/);
});

test('a project: a row per kind with counts, marks for what was made from an item and what it was made from', async () => {
  await pickProject();
  await page.waitForFunction(() => document.querySelector('.pb-head h2')?.textContent === 'Road Trip');
  assert.deepEqual(await page.$$eval('.pb-count', (c) => c.map((x) => x.textContent.trim())), ['2 pictures', '1 clip', '1 model', '1 song']);
  assert.deepEqual(await page.$$eval('.pb-row', (r) => r.map((x) => [x.dataset.kind, x.querySelector('h3').textContent, x.querySelector('.pb-new').textContent.trim()])),
    [['image', 'Pictures', 'New picture'], ['video', 'Clips and edits', 'New clip'], ['3d', '3D models', 'New model'], ['audio', 'Songs', 'New song']]);
  // newest first; the car was already used for a clip and a model
  assert.deepEqual(await page.$$eval('.pb-row[data-kind="image"] .pb-tile', (t) => t.map((x) => [...x.querySelectorAll('.pb-marks > span')].map((m) => m.dataset.kind))), [[], ['video', '3d']]);
  assert.equal(await app((id) => { const b = window.conceptApp.projectBoard.board; return b.from(b.video[0]).id === id; }, ids['bt_car.png']), true, 'the clip knows the picture it came from');
  assert.match(await page.textContent('.pb-song'), /For Clip: the car driving/);
  // the marks are centred in their boxes
  const off = await app(() => [...document.querySelectorAll('.pb-marks > span')].map((m) => { const a = m.getBoundingClientRect(), b = m.querySelector('.i').getBoundingClientRect(); return Math.abs(a.x + a.width / 2 - (b.x + b.width / 2)) + Math.abs(a.y + a.height / 2 - (b.y + b.height / 2)); }));
  assert.ok(off.every((d) => d < 0.6), JSON.stringify(off));
  assert.equal(await app(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test('tap an item: the use panel offers the hand-offs of its kind and shows what was made from it', async () => {
  await page.click(`.pb-tile[data-id="${ids['bt_car.png']}"]`);
  await page.waitForSelector('.pb-use:not([hidden]) .pb-act');
  assert.deepEqual(await page.$$eval('.pb-use .pb-act', (a) => a.map((x) => x.dataset.act)), ['open', 'to-video', 'to-3d', 'to-image', 'to-cover']);
  assert.match(await page.textContent('.pb-use'), /Already made from it/);
  assert.deepEqual(await page.$$eval('.pb-use .pb-mini', (m) => m.map((x) => x.dataset.kind)), ['3d', 'video']);
  assert.equal(await page.getAttribute(`.pb-tile[data-id="${ids['bt_car.png']}"]`, 'aria-pressed'), 'true');
  // a made-from tile goes on to that item
  await page.click('.pb-use .pb-mini[data-kind="video"]');
  await page.waitForFunction(() => document.querySelector('.pb-use').dataset.kind === 'video');
  assert.deepEqual(await page.$$eval('.pb-use .pb-act', (a) => a.map((x) => x.dataset.act)), ['open', 'to-music', 'to-editor']);
  assert.match(await page.textContent('.pb-use'), /Made from/);
  await page.click('.pb-use-x');
  await page.waitForSelector('.pb-use', { state: 'hidden' });
});

test('a picture to Video: pick the preset, the picture is in its slot, the form says what it is made from, the result keeps its source', async () => {
  await page.click(`.pb-tile[data-id="${ids['bt_car.png']}"]`);
  await page.click('.pb-act[data-act="to-video"]');
  await page.waitForSelector('.preset-chooser .ent');
  const all = await page.$$eval('.preset-chooser .ent', (e) => e.map((x) => x.dataset.preset));
  assert.ok(all.length >= 1 && await app((list) => list.every((id) => window.conceptApp.sectionOf(id) === 'video'), all), 'only Video presets that take a picture');
  await page.click('.preset-chooser .ent');
  await page.waitForFunction(() => !document.body.classList.contains('board-on') && document.body.dataset.sec === 'video' && !document.querySelector('#handoff').hidden);
  assert.match(await page.textContent('#handoff'), /Video from this picture/);
  assert.equal(await app(() => window.conceptApp.handoff.source), ids['bt_car.png']);
  await page.waitForFunction(() => Object.values(window.conceptApp.refs.values).some(Boolean));
  await page.fill('#prompt', 'the car pulls away');
  await page.click('#btn-generate');
  await page.waitForFunction(() => window.conceptApp.queue.items.some((i) => i.status === 'done' && i.historyId), null, { timeout: 30000 });
  const made = s.app.history.data.entries.find((e) => e.prompt === 'the car pulls away');
  assert.equal(made.source, ids['bt_car.png']);
  assert.equal(made.project, pid, 'filed in the project');
  // the X drops it; another preset drops it too
  await page.click('#handoff [data-act="handoff-clear"]');
  assert.equal(await page.isVisible('#handoff'), false);
});

test('a clip to Music: a music preset opens with the length set to the clip', async () => {
  await app(() => { for (const w of window.conceptApp.workflows) if (w.id === 'ai:ace-step-15') { w.ok = true; w.availability = { status: 'ok' }; } });
  await page.click('#proj-card');
  await page.click(`.pb-tile[data-id="${ids['bt_drive.mp4']}"]`);
  await page.click('.pb-act[data-act="to-music"]');
  await page.waitForFunction(() => !document.body.classList.contains('board-on') && !document.querySelector('#handoff').hidden, null, { timeout: 15000 });
  assert.equal(await app(() => window.conceptApp.current.id), 'ai:ace-step-15');
  assert.equal(await app(() => document.body.dataset.sec), 'music');
  assert.match(await page.textContent('#handoff'), /Music for the clip/);
  if (hasFfmpeg) {
    assert.match(await page.textContent('#handoff'), /0:12.*Length is set to match/s);
    assert.equal(await app(() => window.conceptApp.panel.values().params.seconds), 12);
  } else assert.match(await page.textContent('#handoff'), /could not be read/);
  assert.equal(await app(() => window.conceptApp.handoff.source), ids['bt_drive.mp4']);
});

test('New buttons open the section on Create; Files and the board lead to each other', async () => {
  await page.click('#proj-card');
  await page.waitForSelector('.pb-row');
  await page.click('.pb-new[data-act="new-image"]');
  await page.waitForFunction(() => !document.body.classList.contains('board-on') && document.body.dataset.sec === 'image');
  assert.equal(await page.getAttribute('#nav-create', 'aria-pressed'), 'true');
  assert.equal(await page.isVisible('#handoff'), false, 'another preset: nothing is "made from" any more');
  await page.click('#proj-card');
  await page.click('.pb-switch[data-act="board-files"]');
  await page.waitForSelector('.history');
  assert.equal(await page.textContent('#page-title'), 'Files');
  await page.click('.history [data-act="project-board"]');
  await page.waitForSelector('.pb-row');
  await page.goBack();
  await page.waitForFunction(() => !document.body.classList.contains('board-on') && !document.body.classList.contains('history-on'));
  assert.equal(await app(() => !!history.state?.history), false, 'one Back leaves: no entry left behind');
});

test('Create pages show the newest of their kind in the project; 3D Build offers the ways to start', async () => {
  await page.waitForSelector('#sec-recent:not([hidden]) .sr-tile');
  assert.match(await page.textContent('#sec-recent .sr-head'), /Recent pictures\s*in Road Trip/);
  assert.equal(await page.locator('#sec-recent .sr-tile').count(), 2);
  await page.click('#sec-video');
  await page.waitForFunction(() => /Recent clips/.test(document.querySelector('#sec-recent')?.textContent || ''));
  assert.equal(await page.locator('#sec-recent .sr-tile').count() >= 1, true);
  await page.click('#sec-music');
  await page.waitForFunction(() => /Recent songs/.test(document.querySelector('#sec-recent')?.textContent || ''));
  assert.equal(await page.locator('#sec-recent .sr-song').count(), 1);
  await page.click('#sec-d3');
  await page.waitForFunction(() => /Recent models/.test(document.querySelector('#sec-recent')?.textContent || ''));
  await page.click('#sec-recent [data-act="recent-build"]');
  await page.waitForSelector('.b3-starts .b3-start');
  assert.deepEqual((await page.$$eval('.b3-start', (b) => b.map((x) => x.dataset.act))).slice(0, 2), ['b3-new', 'b3-quick']);
  await page.click('.b3-start[data-act="b3-quick"]');
  await page.waitForFunction(() => !document.body.classList.contains('builds3d-on') && document.body.dataset.sec === 'd3');
  assert.equal(await page.getAttribute('#nav-create', 'aria-pressed'), 'true');
});

test('phone: the board fits, the use panel is a sheet that Back closes, Files leads to the board', async () => {
  const phone = await (await browser.newContext({ viewport: { width: 412, height: 860 }, hasTouch: true })).newPage(); watch(phone);
  await phone.goto(s.base + '/'); await ready(phone);
  await phone.click('#sec-files');
  await phone.click('.history [data-act="project-board"]');
  await phone.waitForSelector('.pb-row[data-kind="image"] .pb-tile');
  assert.equal(await phone.isVisible('.pb-switch[data-act="board-switch"]'), true, 'no rail here: the board switches the project itself');
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  await phone.click('.pb-tile[data-id]');
  await phone.waitForSelector('.pb-use:not([hidden]) .pb-act');
  const g = await phone.evaluate(() => { const r = document.querySelector('.pb-use').getBoundingClientRect(); return { bottom: Math.round(r.bottom), vh: innerHeight, left: r.left, w: r.width, vw: innerWidth }; });
  assert.ok(g.bottom === g.vh && g.left === 0 && g.w === g.vw, JSON.stringify(g));
  await phone.goBack();
  await phone.waitForSelector('.pb-use', { state: 'hidden' });
  assert.equal(await phone.evaluate(() => document.body.classList.contains('board-on')), true, 'Back closed the sheet, not the board');
  assert.equal(await phone.isVisible('#sec-recent'), false, 'the recent block is for wide screens');
  await phone.close();
});

test('the Claude panel names the section and page it looks at, in the section colour, and follows to another Create page', async () => {
  await app(() => window.conceptApp.projectBoard.close?.(true));
  await app(() => window.conceptApp.goSection('d3'));
  const sc = async () => app(async () => { const s = await window.conceptApp.currentScreen(); return [s.label, s.sec || null]; });
  assert.deepEqual(await sc(), ['3D Create', 'd3']);
  await app(() => window.conceptApp.goSection('music'));
  assert.deepEqual(await sc(), ['Music Create', 'music']);
  await page.click('#nav-listen');
  assert.deepEqual(await sc(), ['Music Listen', 'music']);
  await page.click('#proj-card');
  assert.deepEqual(await sc(), ['Project board', null]);
  await page.click('#sec-video'); await page.click('#nav-editor');
  await page.waitForFunction(() => document.body.classList.contains('edit-on'));
  assert.deepEqual(await sc(), ['Video edits', 'video']);
  await page.click('#sec-image');
});

test('no errors on the way', () => { assert.deepEqual(errors, []); });
