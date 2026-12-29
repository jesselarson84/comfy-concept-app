// COMFY-623 "finishing…", COMFY-624 runs of other devices + kid devices cannot cancel them, COMFY-625 song names.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { finishingNodes, isFinishing, wholeRun } from '../../app/js/lib/run-phase.js';
import { titleOf, titlesFor, cleanTitle, makesSongs, isSongEntry } from '../../app/js/lib/songs.js';
import { haystack } from '../../app/js/lib/history-filter.js';
import { keptMeta } from '../../app/js/lib/retake.js';
import { JobQueue } from '../../app/js/job-queue.js';
import { HistoryStore } from '../../server/history.js';
import { createPcSync } from '../../server/pc-sync.js';
import { createCovers } from '../../server/covers.js';
import { songTitle } from '../../server/qwen.js';
import { deviceJob, deviceTag } from '../../server/index.js';
import { startStack } from './helpers.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'names-'));
const ace = JSON.parse(fs.readFileSync(new URL('../../workflows/ai/ace-step-15.json', import.meta.url)));
const GRAPH = {
  1: { class_type: 'CheckpointLoaderSimple', inputs: {} },
  2: { class_type: 'KSampler', inputs: { model: ['1', 0] } },
  3: { class_type: 'KSampler', inputs: { model: ['1', 0], latent_image: ['2', 0] } },
  4: { class_type: 'VAEDecodeAudio', inputs: { samples: ['3', 0], vae: ['1', 2] } },
  5: { class_type: 'SaveAudioMP3', inputs: { audio: ['4', 0] } },
};

test('finishing: only the nodes after every sampler', () => {
  assert.deepEqual(finishingNodes(GRAPH), ['4', '5']);
  assert.deepEqual(finishingNodes({ 1: { class_type: 'LoadImage', inputs: {} } }), []);
  assert.deepEqual(finishingNodes(null), []);
  assert.deepEqual(finishingNodes({ 1: { class_type: 'KSampler', inputs: { a: ['2', 0] } }, 2: { class_type: 'X', inputs: { a: ['1', 0] } } }).includes('2'), true, 'a loop ends');
  const real = finishingNodes(ace.workflow || ace.graph || ace);
  const wf = ace.workflow || ace.graph || ace;
  assert.ok(real.some((id) => /VAEDecode/.test(wf[id].class_type)), 'the song preset has a decode after its sampler');
  assert.equal(isFinishing('4', ['4', '5']), true);
  assert.equal(isFinishing('2', ['4', '5'], 1), false);
  assert.equal(isFinishing('9', [], 1), true, 'no sampler known: a full percentage');
  assert.equal(isFinishing(null, [], 1), false);
});

class Comfy extends EventTarget {
  constructor() { super(); this.log = []; this.q = new Set(); this.h = {}; }
  say(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  async queuePrompt() { this.q.add('p1'); return { prompt_id: 'p1' }; }
  async history(id) { return this.h[id] || null; }
  async queueState() { return this.q; }
  async deleteQueued(ids) { this.log.push(['delete', ...ids]); for (const i of ids) this.q.delete(i); }
  async interrupt(id) { this.log.push(['interrupt', id]); this.q.delete(id); this.h[id] = { status: { status_str: 'error', messages: [['execution_interrupted', {}]] } }; }
}

test('own run: 100% turns into finishing when the decode starts, and back for a real percentage', async () => {
  const was = globalThis.fetch; globalThis.fetch = async () => new Response('{"id":"h_1"}', { status: 201 });
  try {
    const c = new Comfy(), q = new JobQueue(c);
    const [it] = await q.submit([{ workflow: GRAPH, meta: {} }]);
    c.say('progress', { prompt_id: 'p1', node: '2', value: 8, max: 8 });
    assert.equal(it.finishing, false, 'the first of two samplers');
    c.say('executing', { prompt_id: 'p1', node: '3' });
    assert.ok(!it.finishing);
    c.say('progress', { prompt_id: 'p1', node: '3', value: 8, max: 8 });
    c.say('executing', { prompt_id: 'p1', node: '4' });
    assert.equal(it.finishing, true);
    c.say('progress', { prompt_id: 'p1', node: '4', value: 1, max: 4 });
    assert.equal(it.finishing, false, 'a decode that counts shows its count');
  } finally { globalThis.fetch = was; }
});

test('another device\'s run: followed, never written to History from here, cancelled in the right order', async () => {
  const c = new Comfy(), q = new JobQueue(c), sent = [];
  const was = globalThis.fetch; globalThis.fetch = async (u, o) => { sent.push([u, o?.method]); return new Response('{}'); };
  try {
    c.q = new Set(['a', 'b']);
    const a = q.follow('a', { prompt: 'x' }, { historyId: 'h_a', status: 'running', other: true });
    const b = q.follow('b', {}, { historyId: 'h_b', status: 'queued', other: true });
    assert.equal(b.status, 'queued'); assert.equal(q.active.length, 0, 'it never locks Run');
    q.progressOf('a', 0.5); assert.equal(a.progress, 0.5);
    q.progressOf('a', 1, true); assert.equal(a.finishing, true);
    await q.cancelElsewhere([{ promptId: 'a', state: 'running' }, { promptId: 'b', state: 'queued' }]);
    assert.deepEqual(c.log, [['delete', 'b'], ['interrupt', 'a']]);
    assert.equal(a.status, 'cancelled'); assert.equal(b.status, 'cancelled');
    assert.deepEqual(sent, [], 'nothing patched');
  } finally { globalThis.fetch = was; }
});

test('/api/pc/now: the app\'s own jobs of every device, with progress and finishing; batch and desktop jobs are not among them', async () => {
  const history = new HistoryStore(tmp());
  await history.add({ promptId: 'run', workflow: 'ai:ace-step-15', prompt: 'secret', device: 'tablet' });
  await history.add({ promptId: 'late', workflow: 'ai:x', prompt: 'b' });
  await history.add({ promptId: 'soon', workflow: 'ai:x', prompt: 'c' });
  await history.add({ promptId: 'sched', workflow: 'ai:x', prompt: 'd' });
  const prog = { prompt_id: 'run', node: '3', value: 2, max: 8, nodes_done: 2 };
  const queue = { queue_running: [[1, 'run', GRAPH, {}]], queue_pending: [[9, 'late', {}, {}], [3, 'soon', {}, {}], [4, 'sched', {}, {}], [5, 'desk', {}, {}]] };
  const s = createPcSync({ history, dataDir: tmp(), getComfyUrl: () => 'http://x', isScheduled: (id) => id === 'sched', fetchImpl: async (u) => new Response(JSON.stringify(/progress/.test(u) ? prog : queue)) });
  let st = await s.now();
  assert.deepEqual(st.jobs.map((j) => [j.promptId, j.state, j.progress, j.finishing]), [['run', 'running', 0.25, false], ['soon', 'queued', 0, false], ['late', 'queued', 0, false]]);
  Object.assign(prog, { node: '4', value: 0, max: 0 });
  st = await s.now();
  assert.equal(st.jobs[0].finishing, true); assert.equal(st.jobs[0].progress, 1); assert.equal(st.running.progress.finishing, true);
  // what each device is told
  const e = history.data.entries[0], j = { promptId: 'run', state: 'running', progress: 0.25, finishing: false };
  assert.deepEqual(deviceJob(j, e, 'kidtag', true), { ...j, mine: false, meta: { workflow: 'ai:ace-step-15' } });
  const adult = deviceJob(j, e, 'phone', false);
  assert.equal(adult.mine, false); assert.equal(adult.meta.prompt, 'secret'); assert.equal(adult.historyId, e.id); assert.ok(!JSON.stringify(adult).includes('tablet'), 'whose device it is stays on the PC');
  assert.equal(deviceJob(j, e, 'tablet', true).meta.prompt, 'secret', 'its own run, on a kid device');
  assert.equal(typeof deviceTag('x'), 'string');
});

test('song names: typed, else Qwen\'s, else the old rule; a run of several is numbered', () => {
  const e = { prompt: 'Upbeat rock, guitars' };
  assert.equal(titleOf(e, {}), 'Upbeat rock');
  assert.equal(titleOf({ ...e, autoTitle: 'Neon Highway' }, {}), 'Neon Highway');
  assert.equal(titleOf({ ...e, autoTitle: 'Neon Highway', title: 'Mine' }, {}), 'Mine');
  assert.deepEqual(titlesFor('  My   song ', 3), ['My song', 'My song 2', 'My song 3']);
  assert.deepEqual(titlesFor('', 2), ['', '']);
  assert.ok(titlesFor('x'.repeat(100), 12).every((t) => t.length <= 80)); assert.match(titlesFor('x'.repeat(100), 12)[11], / 12$/);
  assert.equal(cleanTitle(null), '');
  assert.ok(makesSongs({ group: 'Audio', subgroup: 'Music' })); assert.ok(makesSongs({ group: 'Sound', label: 'Music Variation' }));
  assert.ok(!makesSongs({ group: 'Audio', subgroup: 'Text to Speech' })); assert.ok(!makesSongs(null));
  // made straight in ComfyUI: no preset, the model tells
  for (const m of ['acestep_v1.5_xl_sft_bf16', 'ace_music_v1_flash_int8_convrot', 'minimax_music3_dit_int8_convrot', 'stable_audio_3_small_music']) assert.ok(isSongEntry({ workflow: `desktop:${m}` }), m);
  for (const m of ['stable_audio_3_small_sfx', 'MelBandRoformer_fp16', 'z_image_turbo_bf16']) assert.ok(!isSongEntry({ workflow: `desktop:${m}` }), m);
  assert.ok(isSongEntry({ workflow: 'ai:x' }, () => ({ group: 'Audio', subgroup: 'Music' }))); assert.ok(!isSongEntry({}));
  assert.match(haystack({ title: 'Neon Highway', files: [] }), /neon highway/);
  assert.equal(keptMeta({ params: { lyrics: 'a' }, title: 'Mine' }, { from: 0, to: 1, lyrics: 'a', seed: 1 }).title, 'Mine');
  assert.equal(songTitle('"Neon Highway."'), 'Neon Highway'); assert.equal(songTitle('Title: “Glass Hearts”'), 'Glass Hearts');
  assert.equal(songTitle('This is a long sentence about why the song has that name'), ''); assert.equal(songTitle(undefined), '');
  assert.equal(songTitle("Don't Stop"), "Don't Stop");
});

test('History keeps a typed name from the start; an empty rename goes back to Qwen\'s', async () => {
  const h = new HistoryStore(tmp());
  const e = await h.add({ workflow: 'ai:ace-step-15', title: ' My  song ', autoTitle: 'from a client' });
  assert.equal(e.title, 'My song'); assert.equal(e.autoTitle, undefined);
  await h.setAutoTitle(e.id, 'Neon Highway');
  await h.update(e.id, { title: '' });
  assert.equal(titleOf(h.get(e.id), {}), 'Neon Highway');
});

test('Qwen names a song together with its cover, a song that has a cover on its own, and leaves named songs and voices alone', async () => {
  const dir = tmp(), out = tmp(), history = new HistoryStore(dir);
  for (const n of ['new', 'typed', 'voice', 'old']) fs.writeFileSync(path.join(out, `${n}.mp3`), n);
  const f = (n) => ({ files: [{ filename: `${n}.mp3`, subfolder: '', type: 'output' }], prompt: n });
  const song = { workflow: 'song' };
  await history.add({ ...song, ...f('typed'), title: 'Mine' });
  await history.add({ workflow: 'voice', ...f('voice') });
  await history.add({ ...song, ...f('old') });
  await history.add({ ...song, ...f('new') });
  const asked = [], told = [];
  let offline = true;
  const qwen = {
    cover: async ({ text, title, avoid }) => { asked.push(['cover', /typed|voice|old|new/.exec(text)[0], !!title, avoid]); return { prompt: 'p', ...(title ? { title: 'Neon Highway' } : {}) }; },
    nameSong: async ({ text }) => { asked.push(['name', /old/.exec(text)[0]]); if (offline) throw Object.assign(new Error('off'), { status: 503 }); return { title: 'Old Roads' }; },
  };
  const run = async (_c, args) => { fs.writeFileSync(args.at(-1), 'jpg'); return ''; };
  const c = createCovers({ dataDir: dir, outputDirOf: async () => out, history, qwen, run, paint: async () => Buffer.from('x'), isSong: (e) => e.workflow === 'song', onTitled: (id) => told.push(id), offlineMs: 40 });
  const idle = async () => { for (let i = 0; i < 200; i++) { await new Promise((r) => setTimeout(r, 5)); const s = c.status(); if (!s.busy && !s.queued) return; } throw new Error('busy'); };
  await c.remove({ filename: 'old.mp3' }); // no cover wanted: only a name
  await c.scan(); await idle();
  const by = (n) => history.data.entries.find((e) => e.prompt === n);
  assert.equal(by('new').autoTitle, 'Neon Highway'); assert.equal(by('typed').autoTitle, undefined); assert.equal(by('voice').autoTitle, undefined);
  assert.deepEqual(asked.filter((a) => a[0] === 'cover').map((a) => [a[1], a[2]]).sort(), [['new', true], ['typed', false], ['voice', false]]);
  assert.ok(asked.find((a) => a[1] === 'new')[3].includes('Mine'), 'names in use are passed on');
  assert.equal(by('old').autoTitle, undefined, 'Ollama was off');
  offline = false;
  await new Promise((r) => setTimeout(r, 50));
  await c.scan(); await idle();
  assert.equal(by('old').autoTitle, 'Old Roads', 'tried again later');
  assert.deepEqual(told.sort(), [by('new').id, by('old').id].sort());
  const n = asked.length; await c.scan(); await idle(); assert.equal(asked.length, n, 'nothing left to do');
  c.close();
});

test('kid devices cannot cancel other devices\' runs, however they ask; their own they can', async () => {
  const s = await startStack({ stepMs: 400 });
  try {
    const dev = (id) => async (method, p, body) => { const r = await fetch(s.base + p, { method, headers: { cookie: `cdev=${id}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: r.status, body: await r.json().catch(() => null) }; };
    const dad = dev('dad-device-0000000000001'), kid = dev('kid-device-0000000000001');
    await dad('GET', '/api/kidsafe'); await kid('GET', '/api/kidsafe');
    await dad('POST', '/api/kidsafe/pin', { pin: '2468' });
    assert.equal((await kid('POST', '/api/kidsafe/device', { on: true })).status, 200);
    const graph = { 1: { class_type: 'EmptyLatentImage', inputs: { width: 64, height: 64 } }, 3: { class_type: 'KSampler', inputs: { seed: 1, steps: 20, latent_image: ['1', 0] } }, 4: { class_type: 'SaveImage', inputs: { images: ['3', 0], filename_prefix: 'x' } } };
    const run = async (who, prompt) => { const r = await who('POST', '/comfy/prompt', { prompt: graph, client_id: 'c' }); assert.equal(r.status, 200, JSON.stringify(r.body)); await who('POST', '/api/history', { promptId: r.body.prompt_id, workflow: 'ai:x', prompt }); return r.body.prompt_id; };
    const a = await run(dad, 'dads secret song'), b = await run(dad, 'second'), mine = await run(kid, 'a cat');
    const now = async () => { const q = (await dad('GET', '/comfy/queue')).body; return [...q.queue_running, ...q.queue_pending].map((x) => x[1]); };
    assert.deepEqual(await now(), [a, b, mine]);
    for (const [p, body] of [['/comfy/interrupt', {}], ['/comfy/interrupt', { prompt_id: a }], ['/comfy/api/interrupt', { prompt_id: a }], ['/comfy/queue', { clear: true }], ['/comfy/queue', { delete: [b] }], ['/comfy/api/queue', { delete: [mine, b] }], ['/comfy/queue', { delete: [mine], clear: true, }]]) {
      const r = await kid('POST', p, body);
      if (body.clear && body.delete) { assert.equal(r.status, 200); continue; } // its own job goes; "clear" is not passed on
      assert.equal(r.status, 403, `${p} ${JSON.stringify(body)}`);
    }
    assert.deepEqual(await now(), [a, b], 'his runs are still there; the kid\'s own is gone');
    const again = await run(kid, 'a dog');
    assert.equal((await kid('POST', '/comfy/interrupt', { prompt_id: again })).status, 200, 'its own, but not the one running');
    assert.equal((await now())[0], a, 'the running one goes on');
    // what each device is told
    const k = (await kid('GET', '/api/pc/now')).body;
    assert.equal(k.jobs.length, 3); assert.ok(!JSON.stringify(k).includes('secret')); assert.equal(k.jobs[0].historyId, undefined); assert.equal(k.jobs[2].mine, true);
    const d = (await dad('GET', '/api/pc/now')).body;
    assert.equal(d.jobs[0].mine, true); assert.equal(d.jobs[2].mine, false); assert.equal(d.jobs[2].meta.prompt, 'a dog');
    assert.equal((await dad('POST', '/comfy/interrupt', { prompt_id: a })).status, 200);
    // saved batches: the kid's device cannot take out, replace or stop his
    const job = { graph, meta: { workflow: 'ai:x' }, label: 'L' };
    const his = (await dad('POST', '/api/schedule/jobs', { jobs: [job] })).body.jobs[0].id;
    assert.equal((await kid('DELETE', `/api/schedule/jobs/${his}`)).status, 403);
    assert.equal((await kid('POST', '/api/schedule/replace', { ids: [his], jobs: [job] })).status, 403);
    assert.equal((await kid('POST', '/api/schedule/stop')).status, 403);
    const own = (await kid('POST', '/api/schedule/jobs', { jobs: [job] })).body.jobs.at(-1).id;
    assert.equal((await kid('DELETE', `/api/schedule/jobs/${own}`)).status, 200);
    assert.equal((await dad('DELETE', `/api/schedule/jobs/${his}`)).status, 200);
  } finally { await s.close(); }
});

test('an ACE-Step song is one bar from 0 to 100%, on the device that made it and on the others', async () => {
  const g = { 3: { class_type: 'KSampler', inputs: { a: ['94', 0] } }, 94: { class_type: 'TextEncodeAceStepAudio1.5', inputs: { generate_audio_codes: true } }, 18: { class_type: 'VAEDecodeAudio', inputs: { samples: ['3', 0] } } };
  const w = wholeRun(g);
  assert.deepEqual([w('94', 0), w('94', 1), w('3', 0), w('3', 1), w('7', 0.5), w('3', null)], [0, 0.8, 0.8, 1, null, null]);
  const m = wholeRun({ 11: { class_type: 'KSampler', inputs: { positive: ['8', 0] } }, 8: { class_type: 'MiniMaxMusic3TextEncode', inputs: {} } });
  assert.deepEqual([m('8', 0), m('8', 1), m('11', 0), m('11', 1)], [0, 0.6, 0.6, 1], 'MiniMax Music 3 writes first too');
  assert.equal(wholeRun({ ...g, 94: { class_type: g[94].class_type, inputs: { generate_audio_codes: false } } })('3', 0.5), 0.5, 'no writing stage: the sampler is all');
  assert.equal(wholeRun(GRAPH)('2', 0.5), 0.5);
  // what the server tells: the steps of the real run, the model load between the stages included
  const history = new HistoryStore(tmp()); await history.add({ promptId: 'run', workflow: 'ai:ace-step-15', prompt: 'x' });
  let prog;
  const s = createPcSync({ history, dataDir: tmp(), getComfyUrl: () => 'http://x', fetchImpl: async (u) => new Response(JSON.stringify(/progress/.test(u) ? prog : { queue_running: [[0, 'run', g, {}, []]], queue_pending: [] })) });
  const seen = [];
  for (const [node, value, max] of [['94', 0, 300], ['94', 150, 300], ['94', 300, 300], ['104', 0, 0], ['3', 0, 60], ['3', 30, 60], ['18', 0, 0]]) { prog = { prompt_id: 'run', node, value, max, nodes_done: 1 }; const j = (await s.now()).jobs[0]; seen.push([j.progress, j.finishing]); }
  assert.deepEqual(seen, [[0, false], [0.4, false], [0.8, false], [0.8, false], [0.8, false], [0.9, false], [1, true]]);
});
