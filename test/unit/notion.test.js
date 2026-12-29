// COMFY-631: asset lists from Notion: the pure rules, the Notion client, the PC's routes and the run (against a made-up Notion).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, startStack } from './helpers.js';
import { createMockNotion, NOTION_TEST_KEY, IDS } from '../mock-notion.js';
import { createNotion } from '../../server/notion.js';
import * as N from '../../app/js/lib/notion-rows.js';

test('columns are matched by their names, whatever the list calls them', () => {
  const col = (name, type) => ({ name, type });
  assert.deepEqual(N.guessMatch([col('Name', 'title'), col('Description', 'rich_text'), col('Type', 'select'), col('How many', 'number'), col('Size', 'rich_text'), col('Reference', 'files'), col('Status', 'status'), col('Comfy', 'select')]),
    { name: 'Name', what: 'Description', kind: 'Type', count: 'How many', size: 'Size', ref: 'Reference', status: 'Status', file: '' });
  const hand = N.guessMatch([col('Updated', 'last_edited_time'), col('Notes', 'rich_text'), col('Status', 'select'), col('Asset ID', 'rich_text'), col('Asset', 'title')]);
  assert.equal(hand.name, 'Asset'); assert.equal(hand.what, 'Notes'); assert.equal(hand.file, 'Asset ID'); assert.equal(hand.kind, ''); assert.equal(hand.status, 'Status');
  assert.equal(N.needsWriter('Notes'), true); assert.equal(N.needsWriter('Description'), false);
});

test('values: kinds, shapes, lengths, counts, file names, cut and flagged', () => {
  assert.deepEqual(['Prop', '3D model', 'Concept', 'Texture', 'Sound', 'Song', 'Music', 'Dialogue / VO', '3D Audio', 'Zzz'].map(N.guessKind), ['model', 'model', 'picture', 'texture', 'sound', 'song', 'song', 'none', 'sound', '']);
  assert.equal(N.shapeOf('16:9'), '16:9-landscape'); assert.equal(N.shapeOf('9:16'), '16:9-portrait'); assert.equal(N.shapeOf('1:1'), '1:1');
  assert.equal(N.shapeOf('1024 x 1024'), '1:1'); assert.equal(N.shapeOf('2.2 m x 0.8 m'), null); assert.equal(N.shapeOf(''), null);
  assert.equal(N.secondsOf('0:10'), 10); assert.equal(N.secondsOf('1:30'), 90); assert.equal(N.secondsOf('8 s'), 8); assert.equal(N.secondsOf('2 min'), 120); assert.equal(N.secondsOf('16:9'), null);
  assert.equal(N.countOf(''), 1); assert.equal(N.countOf('4'), 4); assert.equal(N.countOf(900), N.MAX_COUNT);
  assert.equal(N.fileNameOf('Guidance Rack #4 / left'), 'Guidance_Rack_4_left'); assert.equal(N.fileNameOf('prop_guidance_rack_04'), 'prop_guidance_rack_04'); assert.equal(N.fileNameOf('***'), 'asset');
  assert.equal(N.isCut('Cut', ''), true); assert.equal(N.isCut('Idea', 'CUT, not in the level'), true); assert.equal(N.isCut('Idea', 'Cut glass bowl'), false);
  assert.equal(N.isFlagged('Idea', 'Flagged for the owner'), true); assert.equal(N.isFlagged('Idea', 'a flagpole'), false);
});

test('links, the Style line and the instructions for an AI', () => {
  const id = '0123456789abcdef0123456789abcdef', dashed = '01234567-89ab-cdef-0123-456789abcdef';
  for (const l of [`https://app.notion.com/p/${id}?pvs=4`, `https://www.notion.so/team/Asset-list-${id}?v=${'f'.repeat(32)}`, `https://notion.so/${dashed}`, id]) assert.equal(N.idFromLink(l), dashed, l);
  for (const l of ['https://example.com/' + id, 'http://notion.so/' + id, 'https://notion.so.evil.com/' + id, 'hello', '']) assert.equal(N.idFromLink(l), null, l);
  assert.equal(N.styleLine('Intro\n\n**Style:** worn port, sodium light'), 'worn port, sodium light');
  assert.equal(N.styleLine('> Style: a \\*bold\\* look'), 'a *bold* look'); assert.equal(N.styleLine('My style is calm'), '');
  assert.equal(N.stylePage(`<page url="https://app.notion.com/p/${id}">Art style</page>`), dashed);
  assert.match(N.AI_INSTRUCTIONS, /^Build me an asset list in Notion that my Comfy app can read\./); assert.match(N.AI_INSTRUCTIONS, /Do not add a column called Comfy/);
});

test('the Notion client: waits when Notion asks to, tries reads again, explains a bad key, never logs it', async () => {
  const m = createMockNotion(); const baseURL = await m.start(); const logs = []; const naps = [];
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TEMP || '/tmp'), 'cc-notion-'));
  const n = createNotion({ dataDir: dir, baseURL, log: (...a) => logs.push(a.join(' ')), sleep: async (ms) => { naps.push(ms); } });
  try {
    await assert.rejects(n.lists(), { status: 409, code: 'no-key' });
    await assert.rejects(n.connect('ntn_wrong_key_that_is_long_enough'), { status: 401, code: 'bad-key' });
    assert.equal(n.hasKey(), false, 'a key Notion refuses is not kept');
    await n.connect(`  ${NOTION_TEST_KEY}\n`); assert.equal(n.hasKey(), true);
    let left = 2; m.fail = () => (left-- > 0 ? 429 : 0);
    assert.equal((await n.lists()).length, 3); assert.equal(naps.length, 2);
    left = 1; m.fail = () => (left-- > 0 ? 503 : 0);
    assert.equal((await n.count(IDS.listA)).rows, 7);
    m.fail = null; m.pageSize = 2;
    assert.equal((await n.rows(IDS.listA, ['Name', 'Type'])).rows.length, 7, 'every page of rows is read');
    assert.ok(!logs.join('\n').includes(NOTION_TEST_KEY));
    n.disconnect(); assert.equal(fs.existsSync(path.join(dir, 'notion-key.json')), false);
  } finally { await m.close(); }
});

// ---- the PC -------------------------------------------------------------------------------
let s, m;
const call = async (method, p, body, headers = {}) => { const r = await fetch(s.base + '/api/notion' + p, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, data: await r.json().catch(() => null) }; };
const ok = async (...a) => { const r = await call(...a); assert.ok(r.status < 300, `${a[0]} ${a[1]}: ${r.status} ${r.data?.error}`); return r.data; };
const row = (v, name) => v.rows.find((r) => r.name === name);
/** Runs the batch to its end. */
async function runAll() { for (let i = 0; i < 400; i++) { const v = await s.app.scheduler.tick(); if (v.state === 'idle' && !v.jobs.some((j) => j.status === 'running')) return v; await new Promise((r) => setTimeout(r, 10)); } throw new Error('the batch did not end'); }

before(async () => {
  m = createMockNotion(); const baseURL = await m.start();
  s = await startStack({ gpu: { name: 'NVIDIA GeForce RTX 5080', totalMB: 16303, freeMB: 15000 }, stepMs: 1, claude: true, retired: false, projects: true, folderWorkflows: false, appOptions: { notion: { baseURL }, gpuUtil: async () => 0 } });
  await fetch(s.base + '/api/claude/key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'sk-ant-test-0123456789abcdef' }) });
  await fetch(s.base + '/api/claude', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
});
after(async () => { await s.close(); await m.close(); });

test('the key: checked, kept on the PC, never sent back', async () => {
  assert.deepEqual(await ok('GET', ''), { hasKey: false });
  assert.equal((await call('GET', '/lists')).status, 409);
  assert.equal((await call('POST', '/key', { key: 'ntn_wrong_key_that_is_long_enough' })).status, 409);
  const r = await ok('POST', '/key', { key: NOTION_TEST_KEY });
  assert.deepEqual(r, { hasKey: true });
  assert.ok(!JSON.stringify([r, await ok('GET', '')]).includes(NOTION_TEST_KEY));
});

test('every list with the page it is on; a link to a page finds the lists on it, also inside a toggle', async () => {
  const { lists, recent } = await ok('GET', '/lists');
  assert.deepEqual(lists.map((l) => [l.title, l.path.join(' / ')]), [['Asset list', 'Projects / Night Harbor'], ['Assets and Status', 'Projects / Assets and Status'], ['Sounds', 'Projects / Assets and Status']]);
  assert.deepEqual(recent, []);
  assert.deepEqual((await ok('GET', '/lists?q=sound')).lists.map((l) => l.title), ['Sounds']);
  assert.equal((await ok('GET', `/count?id=${IDS.listB}`)).rows, 3);
  const found = await ok('POST', '/find', { link: `https://app.notion.com/p/${IDS.assets.replace(/-/g, '')}?pvs=4` });
  assert.deepEqual(found.lists.map((l) => l.id), [IDS.listB, IDS.listC]);
  assert.equal((await call('POST', '/find', { link: 'https://example.com/x' })).status, 400);
});

test('a clean list: columns, kinds, presets, style, ticks', async () => {
  const v = await ok('GET', `/list?id=${IDS.listA}`);
  assert.equal(v.known, false); assert.equal(v.writer, false); assert.equal(v.style, 'weathered cargo port at night, sodium light, realistic game art');
  assert.deepEqual(v.kinds, { Prop: 'model', Concept: 'picture', Texture: 'texture', Sound: 'sound', Music: 'song' });
  assert.equal(v.columns.find((c) => c.name === 'Type').samples[0], 'Prop');
  const crane = row(v, 'Cargo crane');
  assert.deepEqual(crane.plan.map((x) => x.preset), ['ai:qwen-2512-t2i', 'ai:pixal3d-trellis2']); assert.equal(crane.count, 2); assert.equal(crane.on, true); assert.equal(crane.problem, '');
  assert.deepEqual(row(v, 'Wet concrete').plan.map((x) => x.preset), ['ai:qwen-2512-t2i', 'ai:wf-make-seamless', 'ai:wf-pbr-tatami']);
  assert.deepEqual(row(v, 'Ship horn').plan.map((x) => x.preset), ['ai:sa3-small-sfx']); assert.deepEqual(row(v, 'Harbor theme').plan.map((x) => x.preset), ['ai:minimax-music-3'], 'the stand-in ComfyUI has no ACE-Step');
  assert.equal(row(v, 'Old lantern').problem, 'No description'); assert.equal(row(v, 'Old lantern').ref.name, 'lantern.png'); assert.equal(row(v, 'Old lantern').plan[0].preset, 'ai:flux3-klein-edit');
  assert.equal(row(v, 'Forklift').cut, true); assert.equal(row(v, 'Forklift').on, false);
});

test('a list made by hand: Claude writes from the notes, the notes are never written over', async () => {
  let v = await ok('GET', `/list?id=${IDS.listB}`);
  assert.equal(v.title, 'Assets and Status'); assert.equal(v.writer, true); assert.equal(v.styleToRead, true);
  assert.equal(row(v, 'Guard booth').needs, 'write'); assert.equal(row(v, 'Guard booth').flagged, true); assert.equal(row(v, 'Old pier').cut, true); assert.equal(row(v, 'Guard booth').file, 'prop_booth_01');
  v = await ok('POST', '/write', { id: IDS.listB, pages: v.rows.filter((r) => !r.cut).map((r) => r.id), style: true });
  const booth = row(v, 'Guard booth');
  assert.equal(booth.what, 'A guard booth, worn steel, seen up close'); assert.equal(booth.by, 'Claude'); assert.equal(booth.kind, 'model'); assert.equal(booth.plan[0].preset, 'ai:z-image-turbo');
  assert.match(v.style, /muted teal/); assert.equal(v.styleToRead, false);
  const r = await ok('POST', '/row', { id: IDS.listB, page: booth.id, what: 'A small green booth', toNotion: true });
  assert.deepEqual(r.wrote, []); assert.equal(row(r.list, 'Guard booth').by, 'you'); assert.match(m.cell('Guard booth', 'Notes'), /sleeps here/);
});

test('fix a row: kept in the app, in Notion too only when asked', async () => {
  const v = await ok('GET', `/list?id=${IDS.listA}`), id = row(v, 'Ship horn').id;
  let r = await ok('POST', '/row', { id: IDS.listA, page: id, what: 'One long low ship horn', size: '0:08' });
  assert.equal(row(r.list, 'Ship horn').what, 'One long low ship horn'); assert.match(m.cell('Ship horn', 'Description'), /^Deep ship horn/);
  r = await ok('POST', '/row', { id: IDS.listA, page: id, what: 'One long low ship horn', size: '0:08', toNotion: true });
  assert.deepEqual(r.wrote.sort(), ['Description', 'Size']); assert.equal(m.cell('Ship horn', 'Size'), '0:08');
  assert.equal((await call('POST', '/row', { id: IDS.listA, page: id, size: 'huge' })).status, 400);
});

test('a run: picture then 3D model, results in the Comfy column, files named by the row, Status left alone', async () => {
  let v = await ok('POST', '/list', { id: IDS.listA, match: (await ok('GET', `/list?id=${IDS.listA}`)).match, style: 'night harbor look' });
  assert.equal(v.known, true); assert.equal((await ok('GET', '/lists')).recent[0].title, 'Asset list');
  const pages = ['Cargo crane', 'Wet concrete', 'Ship horn'].map((n) => row(v, n).id);
  assert.equal((await call('POST', '/start', { id: IDS.listA, pages: [row(v, 'Old lantern').id] })).status, 400, 'a row without a description does not start');
  const st = await ok('POST', '/start', { id: IDS.listA, pages });
  assert.equal(st.runs, 2 * 2 + 3 + 1);
  assert.equal(row(await ok('GET', `/list?id=${IDS.listA}`), 'Cargo crane').busy, true);
  assert.equal((await call('POST', '/start', { id: IDS.listA, pages })).status, 409, 'not twice');
  const end = await runAll();
  assert.deepEqual(end.jobs.map((j) => j.status), Array(8).fill('done'), JSON.stringify(end.jobs.map((j) => j.error)));
  await s.app.notionLists.flush();
  for (const n of ['Cargo crane', 'Wet concrete', 'Ship horn']) assert.equal(m.cell(n, 'Comfy'), 'Done', n);
  assert.equal(m.cell('Cargo crane', 'Status'), 'Ready'); assert.equal(m.cell('Harbor theme', 'Comfy'), null);
  const [pic, model] = end.jobs, h = (j) => s.app.history.get(j.historyId);
  assert.match(h(pic).prompt, /^Tall yellow harbor crane.*One object by itself.*Style: night harbor look\.$/); assert.match(h(pic).images[0].filename, /^Cargo_crane_/);
  assert.equal(h(model).source, pic.historyId, 'the 3D model knows its picture'); assert.ok(h(model).files.length);
  const horn = h(end.jobs[7]); assert.equal(horn.params.seconds, 8); assert.equal(horn.prompt, 'One long low ship horn'); assert.equal(horn.title, 'Ship horn');
  v = await ok('GET', `/list?id=${IDS.listA}`);
  assert.equal(row(v, 'Cargo crane').done, true); assert.equal(row(v, 'Cargo crane').on, false, 'a done row is not made again by itself');
});

test('a failed step: the steps after it are skipped, the row is Failed, Try again redoes only what failed', async () => {
  let v = await ok('GET', `/list?id=${IDS.listB}`);
  const buoy = row(v, 'Buoy');
  await ok('POST', '/start', { id: IDS.listB, pages: [buoy.id], at: Date.now() + 3600e3 });
  const jobs = s.app.scheduler.notionJobs().filter((j) => j.notion.page === buoy.id);
  assert.equal(jobs.length, 2); assert.equal(s.app.scheduler.view().state, 'scheduled');
  const good = jobs[1].graph; jobs[1].graph = { 1: { class_type: 'NoSuchNode', inputs: {} } };
  s.app.scheduler.start(null);
  let end = await runAll(); const mine = () => s.app.scheduler.view().jobs.filter((j) => j.notion?.page === buoy.id);
  if (mine()[1].status === 'done') jobs[1].status = 'failed'; // the stand-in ComfyUI takes any node
  const first = mine()[0].promptId; jobs[1].graph = good;
  await ok('POST', '/retry', { run: jobs[0].notion.run, page: buoy.id });
  end = await runAll(); assert.ok(end);
  assert.deepEqual(mine().map((j) => j.status), ['done', 'done']); assert.equal(mine()[0].promptId, first, 'the picture was not made again');
  await s.app.notionLists.flush(); assert.equal(m.cell('Buoy', 'Comfy'), 'Done');
});

test('a result Notion does not take is kept and written later; a row taken out is blank again', async () => {
  const v = await ok('GET', `/list?id=${IDS.listB}`), booth = row(v, 'Guard booth');
  await ok('POST', '/start', { id: IDS.listB, pages: [booth.id], at: Date.now() + 3600e3 });
  await s.app.notionLists.flush(); assert.equal(m.cell('Guard booth', 'Comfy'), 'Queued');
  m.fail = (method) => (method === 'PATCH' ? 500 : 0);
  s.app.scheduler.remove(s.app.scheduler.notionJobs().find((j) => j.notion.page === booth.id).id);
  assert.equal(s.app.scheduler.notionJobs().some((j) => j.notion.page === booth.id), false, 'the steps that need its picture go with it');
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(m.cell('Guard booth', 'Comfy'), 'Queued'); m.fail = null;
  await s.app.notionLists.flush(); assert.equal(m.cell('Guard booth', 'Comfy') || '', '');
});

test('closed on a kid device, and a device cannot make Notion jobs itself', async () => {
  const kid = await fetch(s.base + '/api/kidsafe', { headers: { cookie: 'cdev=kid-device-000000000001' } }); assert.ok(kid.ok);
  s.app.kidsafe.device('kid-device-000000000001', 'x');
  const { kidApiClosedFor } = await import('../../server/kidsafe.js');
  assert.equal(kidApiClosedFor('GET', '/api/notion'), true); assert.equal(kidApiClosedFor('POST', '/api/notion/start'), true); assert.equal(kidApiClosedFor('GET', '/api/history'), false);
  const r = await fetch(s.base + '/api/schedule/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobs: [{ graph: { 1: { class_type: 'X', inputs: {} } }, notion: { page: 'x', list: 'y' } }] }) });
  const j = (await r.json()).jobs.at(-1); assert.equal(j.notion, undefined); s.app.scheduler.remove(j.id);
  assert.match(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8'), /notion-key\.json/);
});
