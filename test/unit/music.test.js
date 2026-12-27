// The Music pages: songs out of Files (app/js/lib/songs.js) and what the PC keeps about
// them, lengths and play counts (server/music.js, POST /api/music/play, a song's name).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { titleOf, songsOf, playlistsOf, homeOf, searchSongs, playOrder, stepIndex, fmtTotal, countSongs, playedAgo, lengthOf, coverUrl, songMeta } from '../../app/js/lib/songs.js';
import { createMusic, songKey } from '../../server/music.js';
import { startStack } from './helpers.js';

const SAVED = { tags: 'surf rock, twangy guitar', lyrics: '[Verse]\nwaves keep rolling in' };
const f = (name) => ({ filename: name, subfolder: 'concept-app', type: 'output' });
const entry = (id, o = {}) => ({ id, prompt: 'rock, guitar', workflow: 'ai:ace-step-15', createdAt: id * 1000, files: [f(`s${id}.mp3`)], ...o });

test('a song is named by its given name, else its first sung line, else the start of its prompt', () => {
  assert.equal(titleOf({ title: 'Mustang Sunset', params: { lyrics: 'x' } }), 'Mustang Sunset');
  assert.equal(titleOf({ params: { lyrics: '[Verse 1]\n\nriding out past the county line tonight.\nmore' } }), 'Riding out past the county');
  assert.equal(titleOf({ prompt: 'synthwave drive at night, 110 BPM', params: { lyrics: '[instrumental]' } }), 'Synthwave drive at night');
  assert.equal(titleOf({}), 'Untitled');
  // a song made straight in ComfyUI: named from the lyrics or tags saved in the file, else from the file name
  assert.equal(titleOf({ prompt: '' }, { filename: 'x.mp3', saved: SAVED }), 'Waves keep rolling in');
  assert.equal(titleOf({}, { filename: 'x.mp3', saved: { tags: 'surf rock, twangy guitar' } }), 'Surf rock');
  assert.equal(titleOf({}, { filename: 'acestep_song_00012_.mp3' }), 'Acestep song 12');
  assert.equal(songsOf([{ id: 1, files: [{ filename: 'x.mp3', saved: SAVED }] }])[0].tags, 'surf rock, twangy guitar');
});

test('songs come from the audio files of Files, newest first, with length, plays and favorite', () => {
  const songs = songsOf([
    entry(1, { favorite: true, project: 'p1', files: [{ ...f('a.mp3'), dur: 61.2, plays: 3, playedAt: 50, cover: true }] }),
    entry(2, { params: { seconds: 90 }, files: [f('b.flac'), f('b2.wav'), f('model.glb')] }),
    entry(3, { files: [], images: [f('pic.png')] }),
    entry(4, { other: true, prompt: 'someone else', files: [f('k.mp3')] }),
  ], { labelOf: (id) => (id === 'ai:ace-step-15' ? 'ACE-Step 1.5 XL' : '') });
  assert.deepEqual(songs.map((s) => s.file.filename), ['k.mp3', 'b.flac', 'b2.wav', 'a.mp3']);
  assert.deepEqual(songs.map((s) => s.title), ['Someone else', 'Rock · 1', 'Rock · 2', 'Rock']);
  const a = songs[3];
  assert.deepEqual([a.key, a.dur, a.plays, a.playedAt, a.favorite, a.project, a.cover, a.model], ['1:concept-app/a.mp3', 61.2, 3, 50, true, 'p1', true, 'ACE-Step 1.5 XL']);
  assert.equal(songs[1].dur, 90, 'the asked length until the real one is known');
  assert.equal(songs[0].tags, '', 'another device\'s prompt is not shown under the name');
  assert.equal(lengthOf({ prompt: 'x' }, f('a.mp3')), null);
  assert.equal(songMeta(a).historyId, 1);
  assert.match(coverUrl(a.file, 'lg'), /^\/api\/cover\?filename=a\.mp3&subfolder=concept-app&type=output&size=lg/);
});

test('playlists: All songs, Favorites, one per project with songs, Not in a project', () => {
  const songs = songsOf([entry(1, { project: 'p1', favorite: true, files: [{ ...f('a.mp3'), dur: 120 }] }), entry(2, { project: 'p1', files: [{ ...f('b.mp3'), dur: 60 }] }), entry(3), entry(4, { project: 'gone' })]);
  const lists = playlistsOf(songs, [{ id: 'p1', name: 'Road' }, { id: 'p2', name: 'Empty' }]);
  assert.deepEqual(lists.map((l) => [l.key, l.name, l.n]), [['all', 'All songs', 4], ['fav', 'Favorites', 1], ['p:p1', 'Road', 2], ['none', 'Not in a project', 2]]);
  assert.equal(lists[2].sec, 180);
  assert.deepEqual(playlistsOf(songsOf([entry(1)]), []).map((l) => l.key), ['all'], 'no "Not in a project" when that is every song');
  assert.deepEqual([fmtTotal(48), fmtTotal(2160), fmtTotal(3900), fmtTotal(3600), countSongs(1), countSongs(2)], ['48 sec', '36 min', '1 h 5 min', '1 h', '1 song', '2 songs']);
});

test('Home: the open project first, Favorites last, then what was played last, the newest, the starred, the most played', () => {
  const day = 864e5, now = 40 * day;
  const songs = songsOf([
    entry(1, { project: 'p1', files: [{ ...f('a.mp3'), plays: 9, playedAt: now - 3 * day }] }),
    entry(2, { project: 'p2', favorite: true, files: [{ ...f('b.mp3'), plays: 2, playedAt: now }] }),
    entry(3, { project: 'p3' }), entry(4, { project: 'p4' }), entry(5),
  ]);
  const projects = ['p1', 'p2', 'p3', 'p4'].map((id) => ({ id, name: id.toUpperCase() }));
  const home = homeOf(songs, projects, { current: 'p1', now });
  assert.deepEqual(home.cards.map((c) => c.key), ['p:p1', 'p:p4', 'fav']);
  assert.deepEqual(home.jump.map((j) => [j.song.id, j.note]), [[2, 'Played today'], [1, 'Played 3 days ago']]);
  assert.deepEqual(home.newest.map((s) => s.id), [5, 4, 3, 2]);
  assert.deepEqual(home.favorites.map((s) => s.id), [2]);
  assert.deepEqual(home.most.map((s) => s.id), [1, 2]);
  assert.deepEqual(homeOf(songsOf([entry(1)]), []).cards.map((c) => c.key), ['all'], 'with no project and no star, one card: All songs');
  assert.deepEqual(homeOf([], []).cards, []);
  assert.deepEqual([playedAgo(0), playedAgo(now - day, now)], ['', 'Played yesterday']);
});

test('search, play order and stepping through the queue', () => {
  const songs = songsOf([entry(1, { title: 'Storm Coast', prompt: 'epic, choir' }), entry(2, { title: 'White Flower', prompt: 'solo piano' }), entry(3, { title: 'Rain', prompt: 'indie pop, piano' })]);
  assert.deepEqual(searchSongs(songs, 'PIANO').map((s) => s.id), [3, 2]);
  assert.deepEqual(searchSongs(songs, 'piano white').map((s) => s.id), [2]);
  assert.equal(searchSongs(songs, '  ').length, 3);
  assert.deepEqual(playOrder(songs, songs[1].key), { list: songs, index: 1 });
  const mixed = playOrder(songs, songs[2].key, { shuffle: true, rand: () => 0 });
  assert.equal(mixed.index, 0); assert.equal(mixed.list[0].id, 1); assert.equal(mixed.list.length, 3);
  assert.deepEqual([stepIndex(0, 3, 1), stepIndex(2, 3, 1), stepIndex(2, 3, 1, 'all'), stepIndex(0, 3, -1, 'all'), stepIndex(1, 3, 1, 'one'), stepIndex(0, 0, 1)], [1, -1, 0, 2, 1, -1]);
});

test('the PC keeps a song\'s play count and length; lengths are read in the background', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-music-'));
  const out = path.join(dir, 'out'); fs.mkdirSync(path.join(out, 'concept-app'), { recursive: true });
  fs.writeFileSync(path.join(out, 'concept-app', 'a.mp3'), 'x'); fs.writeFileSync(path.join(out, 'concept-app', 'bad.mp3'), 'x');
  const calls = [];
  const make = () => createMusic({ dataDir: dir, outputDirOf: async () => out, run: async (cmd, args) => { calls.push([cmd, args.at(-1)]); if (/bad/.test(args.at(-1))) throw new Error('no'); return JSON.stringify({ format: { duration: '183.456', tags: /a\.mp3/.test(args.at(-1)) ? { PROMPT: JSON.stringify({ 1: { inputs: { tags: 'surf rock, twangy guitar', lyrics: '[Verse]\nwaves keep rolling in', seed: 4 } } }) } : {} } }); } });
  const m = make();
  assert.deepEqual(m.info(f('a.mp3')), {});
  m.kick([f('a.mp3'), f('bad.mp3'), f('gone.mp3'), f('pic.png'), { filename: '../x.mp3', subfolder: '' }]);
  await m.settled();
  assert.deepEqual(m.info(f('a.mp3')), { dur: 183.46, saved: { tags: 'surf rock, twangy guitar', lyrics: '[Verse]\nwaves keep rolling in' } });
  assert.deepEqual(m.info(f('bad.mp3')), {});
  assert.deepEqual(calls.map((c) => c[0]), ['ffprobe', 'ffprobe']);
  m.kick([f('a.mp3'), f('bad.mp3')]); await m.settled();
  assert.equal(calls.length, 2, 'a known length and a file that could not be read are not read again');
  // a length a device reported is read properly once (for the text inside the file)
  fs.writeFileSync(path.join(out, 'concept-app', 'dev.mp3'), 'x');
  await m.play(f('dev.mp3'), { now: 1, dur: 10 });
  m.kick([f('dev.mp3')]); await m.settled();
  assert.equal(m.info(f('dev.mp3')).dur, 183.46); assert.equal(calls.length, 3);
  assert.deepEqual(await m.play(f('a.mp3'), { now: 5 }), { dur: 183.46, saved: SAVED, plays: 1, playedAt: 5 });
  assert.deepEqual(await m.play(f('a.mp3'), { now: 9, dur: 12 }), { dur: 183.46, saved: SAVED, plays: 2, playedAt: 9 });
  assert.deepEqual(await m.play(f('new.mp3'), { now: 9, dur: 12.345 }), { dur: 12.35, plays: 1, playedAt: 9 }, 'the device\'s length is kept when the PC has none');
  assert.equal(await m.play(f('pic.png')), null);
  assert.equal(await m.play({ filename: 'a.mp3', subfolder: '../..', type: 'output' }), null);
  assert.equal(songKey(f('a.mp3')), 'concept-app/a.mp3');
  // kept in data/music.json: a restart knows it
  const again = make();
  assert.deepEqual(again.info(f('a.mp3')), { dur: 183.46, saved: SAVED, plays: 2, playedAt: 9 });
  await again.forget([f('a.mp3')]);
  assert.deepEqual(make().info(f('a.mp3')), {});
});

test('GET /api/history carries a song\'s length and plays; POST /api/music/play counts; PATCH sets its name', async () => {
  const s = await startStack({ stepMs: 5, folderWorkflows: false });
  try {
    s.mock.files.set('output/concept-app/api_song.mp3', Buffer.from('x'));
    const file = f('api_song.mp3');
    const e = await s.app.history.add({ workflow: 'x', prompt: 'slow piano', status: 'done', files: [file] });
    const post = (p, body, method = 'POST') => fetch(s.base + p, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const r = await post('/api/music/play', { ...file, dur: 42 });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).plays, 1);
    await post('/api/music/play', file);
    assert.equal((await post('/api/music/play', { filename: 'pic.png', subfolder: 'concept-app' })).status, 400);
    assert.equal((await post(`/api/history/${e.id}`, { title: '  My   Song ' }, 'PATCH')).status, 200);
    const got = (await (await fetch(s.base + '/api/history')).json()).sessions.flatMap((x) => x.entries).find((x) => x.id === e.id);
    assert.equal(got.title, 'My Song');
    assert.equal(got.files[0].plays, 2); assert.equal(got.files[0].dur, 42); assert.ok(got.files[0].playedAt > 0);
    await post(`/api/history/${e.id}`, { title: '' }, 'PATCH');
    assert.equal((await s.app.history.get?.(e.id))?.title, undefined);
  } finally { await s.close(); }
});
