// Batch 23: a local model as a free prompt helper; tagger captions.
// Batch 36: Qwen 4 (qwen4:35b-a3b) replaced Gemma: unloaded after every answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack, pngBytes } from './helpers.js';
import { parseJson, cleanPrompt, createQwen } from '../../server/qwen.js';
import { normalizeTags, TAG_SCHEMA } from '../../server/tagger.js';
import { haystack } from '../../app/js/lib/history-filter.js';

let s;
before(async () => { s = await startStack({ stepMs: 20, folderWorkflows: false, }); s.mock.files.set('output/concept-app/g1.png', pngBytes()); s.mock.files.set('input//ref.png', pngBytes()); });
after(async () => { await s?.close(); });

const post = async (task, body) => { const r = await fetch(`${s.base}/api/qwen/${task}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const chats = async () => (await (await fetch(s.ollamaBase + '/mock/requests')).json()).filter((r) => r.path === '/api/chat');
const img = (f, type = 'output') => ({ filename: f, subfolder: type === 'output' ? 'concept-app' : '', type });

test('parsing: JSON with fences or prose around it; prompts are one clean paragraph', () => {
  assert.deepEqual(parseJson('```json\n{"prompt":"a"}\n```'), { prompt: 'a' });
  assert.deepEqual(parseJson('Sure! {"prompt": "b"} enjoy'), { prompt: 'b' });
  assert.equal(parseJson('nothing'), null);
  assert.equal(cleanPrompt('"a red car,\n at night"'), 'a red car, at night');
  assert.equal(cleanPrompt('   '), null);
});

test('status: available when Ollama has qwen4:35b-a3b', async () => {
  const st = await (await fetch(s.base + '/api/qwen')).json();
  assert.deepEqual([st.available, st.model], [true, 'qwen4:35b-a3b']);
});

test('write: the prompt or the negative prompt only, free, unloaded after the answer, JSON schema, no thinking', async () => {
  const r = await post('write', { field: 'prompt', text: 'a lighthouse in a storm', form: { presetName: 'Z-Image Turbo', prompt: '' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.actions, [{ type: 'form', changes: { prompt: 'a lighthouse in a storm, cinematic' } }]);
  assert.deepEqual([r.body.model, r.body.costUsd], ['qwen', 0]);
  const neg = await post('write', { field: 'negative', text: 'no blur' });
  assert.deepEqual(Object.keys(neg.body.actions[0].changes), ['negative']);
  const c = (await chats()).at(-1).body;
  assert.equal(c.model, 'qwen4:35b-a3b'); assert.equal(c.stream, false); assert.equal(c.keep_alive, 0); assert.equal(c.think, false);
  assert.ok(c.format?.properties?.prompt);
  assert.equal((await post('write', { text: '' })).status, 400);
});

test('describe / revise send the picture; variations give N prompts; rank scores each picture', async () => {
  const d = await post('describe', { image: img('ref.png', 'input') });
  assert.match(d.body.actions[0].changes.prompt, /seen: 1 picture/);
  const v = await post('variations', { prompt: 'a red rocket', n: 5 });
  assert.equal(v.body.prompts.length, 5);
  assert.equal(new Set(v.body.prompts).size, 5, 'each one different');
  const rk = await post('rank', { items: [{ image: img('g1.png'), prompt: 'a cat' }, { image: img('g1.png'), prompt: 'BROKEN hands' }] });
  assert.deepEqual(rk.body.ranks, [{ score: 9, note: '', tag: '' }, { score: 3, note: 'Melted fingers on the left hand.', tag: 'hands' }]);
  const rv = await post('revise', { image: img('g1.png'), prompt: 'a cat', feedback: 'more moody' });
  assert.match(rv.body.actions[0].changes.prompt, /more moody, cinematic, seen: 1 picture/);
  assert.equal((await post('describe', { image: { filename: '../x.png' } })).status, 400, 'no paths outside ComfyUI');
});

test('never while ComfyUI is generating: 409 with a plain message, and Ollama is not called', async () => {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(String(url)); return new Response(JSON.stringify({ queue_running: [[1, 'p1']], queue_pending: [] })); };
  const g = createQwen({ getOllamaUrl: () => 'http://ollama', getComfyUrl: () => 'http://comfy', fetchImpl });
  await assert.rejects(g.write({ text: 'a cat' }), (e) => e.status === 409 && e.code === 'busy' && /ComfyUI is generating/.test(e.message));
  assert.deepEqual(calls, ['http://comfy/api/queue', 'http://ollama/api/ps']);
  // batch 25: on a 16 GB card it runs next to the job when enough is free (batch 36, Qwen: 10 GB+)
  const roomy = createQwen({ getOllamaUrl: () => 'http://ollama', getComfyUrl: () => 'http://comfy', freeVramMB: async () => 10500, fetchImpl: async (url) => (String(url).endsWith('/queue') ? new Response(JSON.stringify({ queue_running: [[1]], queue_pending: [] })) : String(url).endsWith('/api/ps') ? new Response('{"models":[]}') : new Response(JSON.stringify({ message: { content: '{"prompt":"ok"}' } }))) });
  assert.equal((await roomy.write({ text: 'a cat' })).actions[0].changes.prompt, 'ok');
});

test('tagger: a one-line caption with the tags, searchable in Files', () => {
  assert.ok(TAG_SCHEMA.properties.caption && TAG_SCHEMA.required.includes('caption'));
  const t = normalizeTags({ genre: ['sci-fi'], caption: '  A red   car\n at night  ' });
  assert.equal(t.caption, 'A red car at night');
  assert.match(haystack({ prompt: 'x', images: [{}], tags: { genre: ['sci-fi'], caption: 'A red car at night' } }), /red car at night/);
});
