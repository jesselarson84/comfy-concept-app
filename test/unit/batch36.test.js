// Batch 36: Qwen 4 replaced Gemma. Unloaded after every answer; thinking only where it
// helps (routing, checks, tags), and then no JSON `format` (it loops with one).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startStack, pngBytes, ROOT } from './helpers.js';
import { THINK, QWEN_MODEL, parseJson, problemWord } from '../../server/qwen.js';
import { tagSource, normalizeTags, CLIP_PROMPT, TAG_PROMPT } from '../../server/tagger.js';
import { stem, highlight, matches, queryWords, TAG_GROUPS } from '../../app/js/lib/history-filter.js';

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
let s;
before(async () => { s = await startStack({ stepMs: 20, folderWorkflows: false }); s.mock.files.set('output/concept-app/g1.png', pngBytes()); s.mock.files.set('input//ref.png', pngBytes()); });
after(async () => { await s?.close(); });

const post = async (task, body) => { const r = await fetch(`${s.base}/api/qwen/${task}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const chats = async () => (await (await fetch(s.ollamaBase + '/mock/requests')).json()).filter((r) => r.path === '/api/chat');
const img = (f, type = 'output') => ({ filename: f, subfolder: type === 'output' ? 'concept-app' : '', type });
const PRESETS = [{ id: 'z-image-turbo', label: 'Z-Image Turbo', output: 'image' }, { id: 'wan22-t2v', label: 'Wan 2.2 14B', output: 'video' }];

test('Qwen is the only model: config, thinking map, <think> blocks are dropped from answers', () => {
  assert.equal(QWEN_MODEL, 'qwen4:35b-a3b');
  assert.match(read('server/config.js'), /qwenModel: 'qwen4:35b-a3b'/);
  assert.doesNotMatch(read('server/config.js'), /gemmaModel/);
  assert.equal(fs.existsSync(path.join(ROOT, 'server/gemma.js')), false);
  assert.deepEqual([THINK.write, THINK.route, THINK.rank, THINK.review, THINK.tags, THINK.caption], [false, 'high', 'low', 'low', 'low', false]);
  assert.deepEqual(parseJson('<think>hmm {"x":1}</think>\n{"prompt":"a"}'), { prompt: 'a' });
  assert.equal(problemWord('Eyes.'), 'eyes');
});

test('smarter routing: with presets Qwen thinks (high), sends no format, and may switch the preset and shape', async () => {
  const r = await post('write', { field: 'prompt', text: 'a wide video of waves', form: { preset: 'z-image-turbo', presetName: 'Z-Image Turbo', prompt: '' }, presets: PRESETS });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.actions[0].changes, { prompt: 'a wide video of waves, cinematic', preset: 'wan22-t2v', aspect: '16:9' });
  const c = (await chats()).at(-1).body;
  assert.deepEqual([c.think, c.format, c.keep_alive], ['high', undefined, 0]);
  const same = await post('write', { field: 'prompt', text: 'a red car', form: { preset: 'z-image-turbo', prompt: '' }, presets: PRESETS });
  assert.deepEqual(Object.keys(same.body.actions[0].changes), ['prompt'], 'keeps the preset');
});

test('auto-check: a problem word for the badge; the model stays loaded until the last picture, then unloads', async () => {
  const rk = await post('rank', { items: [{ image: img('g1.png'), prompt: 'a cat' }, { image: img('g1.png'), prompt: 'BROKEN' }] });
  assert.deepEqual(rk.body.ranks.map((x) => x.tag), ['', 'hands']);
  const cs = (await chats()).slice(-2).map((x) => x.body);
  assert.deepEqual(cs.map((c) => c.keep_alive), ['2m', 0]);
  assert.deepEqual(cs.map((c) => [c.think, c.format]), [['low', undefined], ['low', undefined]]);
});

test('video review: each take scored on motion / prompt / quality with a note; bad frames refused', async () => {
  const frames = Buffer.from(pngBytes()).toString('base64').padEnd(200, 'A');
  const r = await post('review', { takes: [{ frames, prompt: 'a woman walks', seconds: 5 }, { frames, prompt: 'BROKEN walk' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.takes.map((t) => [t.motion, t.prompt, t.quality, t.problem]), [[9, 9, 8, false], [3, 4, 4, true]]);
  assert.equal(r.body.takes[0].score, 8.7);
  assert.match(r.body.takes[1].note, /melts/);
  assert.equal((await chats()).at(-1).body.options.num_ctx, 16384);
  assert.equal((await post('review', { takes: [{ frames: 'not base64!', prompt: 'x' }] })).status, 400);
});

test('LoRA captions: one style, and hold keeps Qwen loaded between pictures', async () => {
  const r = await post('caption', { image: img('ref.png', 'input'), trigger: 'mydog', kind: 'character', hold: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.caption, /^photo of mydog, /i);
  const c = (await chats()).at(-1).body;
  assert.equal(c.keep_alive, '2m');
  assert.match(c.messages[0].content, /photo of mydog, <pose or framing>/);
  assert.match(c.messages[0].content, /Never describe the mydog itself/);
});

test('video tags: the app sends a frame grid (?clip=1); Qwen adds motion and camera tags', async () => {
  const v = { id: 'v', status: 'done', images: [], files: [{ filename: 'c.mp4', subfolder: 'concept-app', type: 'output' }] };
  assert.deepEqual(tagSource(v, false, true), { kind: 'preview', clip: true });
  assert.deepEqual(tagSource({ ...v, tags: { genre: ['x'] } }, true, true), { kind: 'preview', clip: true }, 'tagged from one frame before: again from the clip');
  assert.equal(tagSource({ ...v, tags: { genre: ['x'], clip: true } }, true, true), null);
  assert.match(CLIP_PROMPT, /motion: 1-3/); assert.doesNotMatch(TAG_PROMPT, /motion/);
  const t = normalizeTags({ genre: ['drama'], motion: ['Walking', 'toward camera', 'a', 'b'], camera: ['slow push in'], caption: 'x' });
  assert.deepEqual([t.motion.length, t.camera], [3, ['slow-push-in']]);

  const add = (b) => fetch(s.base + '/api/history', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
  const e = await add({ workflow: 'ai:wan22-t2v', prompt: 'a woman walks', images: [], files: [{ filename: 'w.mp4', subfolder: 'concept-app', type: 'output' }], status: 'done' });
  assert.equal((await fetch(`${s.base}/api/history/${e.id}/preview?clip=1`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: pngBytes() })).status, 200);
  const listed = (await (await fetch(s.base + '/api/history')).json()).sessions.flatMap((x) => x.entries).find((x) => x.id === e.id);
  assert.deepEqual([listed.preview, listed.clip], [true, true]);
});

test('search by word root: walking finds "walks", small words skipped, caption words highlighted', () => {
  assert.deepEqual(['walking', 'walks', 'walked', 'running', 'cities', 'glass'].map(stem), ['walk', 'walk', 'walk', 'run', 'city', 'glass']);
  assert.deepEqual(queryWords('the woman, walking'), ['woman', 'walking']);
  assert.ok(TAG_GROUPS.includes('motion') && TAG_GROUPS.includes('camera'));
  const e = { prompt: 'portrait', images: [{}], tags: { caption: 'A woman walks toward the camera', motion: ['walking'], camera: ['slow-push-in'] }, createdAt: 1 };
  assert.equal(matches(e, { q: 'woman walking' }), true);
  assert.equal(matches(e, { q: 'push' }), true);
  assert.equal(matches(e, { q: 'running' }), false);
  assert.deepEqual(highlight('A woman walks', 'walking').filter((p) => p.hit).map((p) => p.t), ['walks']);
});

test('app wiring: the approved UI text for every Qwen feature', () => {
  const main = read('app/js/main.js'), viewer = read('app/js/ui/viewer.js'), qwen = read('app/js/ui/qwen.js');
  const hv = read('app/js/ui/history-view.js'), vp = read('app/js/ui/video-player.js'), bs = read('app/js/ui/batch-sheet.js'), lm = read('app/js/ui/lora-manager.js');
  assert.match(viewer, /Qwen found a problem/);
  assert.match(read('app/index.html'), /id="qwen-checked"/);
  assert.match(main, /Pick best take/); assert.match(qwen, /Re-roll the worst/); assert.match(qwen, /Keep best only/);
  assert.match(main, /Prompt from a photo…/); assert.match(main, /Written by Qwen from your photo/);
  assert.match(main, /TONIGHT = '23:30'/); assert.match(qwen, /Pictures each/); assert.match(bs, /more variants/);
  assert.match(hv, /Qwen matched what happens in the clip, not just the prompt/);
  assert.match(vp, /Purple = motion and camera tags, new with Qwen/);
  assert.match(lm, /Caption all with Qwen/); assert.match(lm, /askQwen\('caption'/);
  assert.match(read('app/sw.js'), /'\/js\/ui\/qwen\.js'/);
  for (const f of ['app/js/main.js', 'app/js/api.js', 'app/js/ui/claude.js', 'app/js/ui/lora-manager.js']) assert.doesNotMatch(read(f), /askGemma|gemmaOn|\/api\/gemma/, f);
});

test('audio previews: a saved result drops temp audio/video previews; an entry left with only a preview can be deleted', async () => {
  const { splitOutputs } = await import('../../app/js/lib/outputs.js');
  const out = splitOutputs({ 1: { audio: [{ filename: 'v_00001.flac', subfolder: 'concept-app', type: 'output' }] }, 2: { audio: [{ filename: 'ComfyUI_temp_ab_00001.flac', subfolder: '', type: 'temp' }] } });
  assert.deepEqual(out.files.map((f) => f.filename), ['v_00001.flac'], 'PreviewAudio beside SaveAudio is not recorded');
  assert.equal(splitOutputs({ 2: { audio: [{ filename: 't.flac', type: 'temp' }] } }).files.length, 1, 'a preview-only graph keeps its preview');

  const root = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'cc-del36-'));
  const outputDir = path.join(root, 'output'); fs.mkdirSync(path.join(outputDir, 'concept-app'), { recursive: true });
  const st = await startStack({ outputDir });
  try {
    const post = (p, b) => fetch(st.base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
    const e = await post('/api/history', { workflow: 'ai:wf-change-my-voice', prompt: '', files: [{ filename: 'ComfyUI_temp_ab_00001.flac', subfolder: '', type: 'temp', kind: 'audio' }] });
    const r = await post('/api/history/delete', { ids: [e.id] });
    assert.deepEqual(r.deleted, [e.id]);
    assert.deepEqual(r.refused, []);
  } finally { await st.close(); }
});

test('delete folders and projects: outputs inside go too; your own files keep a project folder on Drive', async () => {
  const os = await import('node:os');
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-pdel-'));
  fs.mkdirSync(path.join(outputDir, 'concept-app'));
  for (const n of ['a.png', 'b.png', 'c.png', 'd.png']) fs.writeFileSync(path.join(outputDir, 'concept-app', n), pngBytes());
  const st = await startStack({ projects: true, outputDir, appOptions: { filer: { fetchImpl: async () => new Response(pngBytes()) } } });
  const post = (p, b) => fetch(st.base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const im = (n) => ({ filename: n, subfolder: 'concept-app', type: 'output' });
  try {
    const cache = (await post('/api/projects/new', { name: 'Cache', parent: '' })).body;
    fs.mkdirSync(path.join(st.projectsDir, 'Mods'));
    const tq = (await post('/api/projects/new', { name: 'Tequila', parent: 'Mods' })).body;
    fs.writeFileSync(path.join(st.projectsDir, 'Mods', 'Tequila', 'brief.txt'), 'mine');
    await post('/api/projects/folder', { project: cache.id, path: 'Rockets/Night' });
    const a = await st.app.history.add({ prompt: 'a', images: [im('a.png')], project: cache.id, folder: 'Rockets' });
    const b = await st.app.history.add({ prompt: 'b', images: [im('b.png')], project: cache.id, folder: 'Rockets/Night' });
    const c = await st.app.history.add({ prompt: 'c', images: [im('c.png')], project: cache.id });
    const d = await st.app.history.add({ prompt: 'd', images: [im('d.png')], project: tq.id });

    // a folder in a project: dry run counts, then it goes with its sub folder and outputs
    assert.deepEqual((await post('/api/projects/delete', { project: cache.id, folder: 'Rockets', dry: true })).body.entries, 2);
    let r = (await post('/api/projects/delete', { project: cache.id, folder: 'Rockets' })).body;
    assert.deepEqual(r.deleted.sort(), [a.id, b.id].sort());
    assert.equal(r.removed, true);
    assert.ok(!fs.existsSync(path.join(st.projectsDir, 'Cache', '__comfy outputs', 'Rockets')));
    assert.ok(!fs.existsSync(path.join(outputDir, 'concept-app', 'a.png')) && st.app.history.get(c.id), 'only that folder\'s outputs');

    // a project: its outputs and its folder (nothing else in it)
    r = (await post('/api/projects/delete', { project: cache.id })).body;
    assert.deepEqual(r.deleted, [c.id]);
    assert.equal(r.kept, false);
    assert.ok(!fs.existsSync(path.join(st.projectsDir, 'Cache')));
    assert.equal((await (await fetch(st.base + '/api/projects')).json()).projects.some((p) => p.id === cache.id), false);

    // a grouping folder: its projects and outputs go; a project folder with your own file stays
    assert.deepEqual((await post('/api/projects/delete', { group: 'Mods', dry: true })).body.ids, [tq.id]);
    r = (await post('/api/projects/delete', { group: 'Mods' })).body;
    assert.deepEqual(r.deleted, [d.id]);
    assert.equal(r.kept, true);
    assert.ok(fs.existsSync(path.join(st.projectsDir, 'Mods', 'Tequila', 'brief.txt')));
    assert.ok(!fs.existsSync(path.join(st.projectsDir, 'Mods', 'Tequila', '__comfy outputs')) && !fs.existsSync(path.join(st.projectsDir, 'Mods', 'Tequila', '.comfy-project')));
    assert.equal((await post('/api/projects/delete', { group: '../x' })).status, 400);
    assert.equal((await post('/api/projects/delete', { project: 'p_nope' })).status, 404);
  } finally { await st.close(); }
});
