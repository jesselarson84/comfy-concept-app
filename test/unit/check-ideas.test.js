// The ideas from the full check: captions for places and concepts, sound levels, the preset's own LoRA.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createQwen } from '../../server/qwen.js';
import { useLine, samplePromptTemplates, aboutOf, ownLoras, isOwn, ABOUT } from '../../app/js/lib/loras.js';
import { pngBytes } from './helpers.js';

const load = (id) => JSON.parse(fs.readFileSync(new URL(`../../workflows/ai/${id}.json`, import.meta.url), 'utf8')).workflow;

test('a place or concept LoRA is named by its trigger in captions, preview prompts and the "Use it like" line', async () => {
  let answer = '', seen;
  const qwen = createQwen({ getOllamaUrl: () => 'http://o', getComfyUrl: () => 'http://c', fetchImpl: async (url, o = {}) => {
    const u = String(url);
    if (u.endsWith('/queue')) return new Response(JSON.stringify({ queue_running: [], queue_pending: [] }));
    if (u.includes('/view?')) return new Response(pngBytes());
    seen = JSON.parse(o.body); return new Response(JSON.stringify({ message: { content: JSON.stringify({ prompt: answer }) } }));
  } });
  const cap = async (about, a) => { answer = a; return (await qwen.caption({ image: { filename: 'a.png', subfolder: 'x', type: 'input' }, trigger: 'vaultx7', classWord: 'robot', kind: 'style', about })).caption; };
  assert.equal(await cap('place', 'the vaultx7 place, from above, at dusk'), 'the vaultx7 place, from above, at dusk');
  assert.match(seen.messages[0].content, /Never describe the place itself/);
  assert.match(seen.messages[0].content, /The viewpoint is only where the camera is/, 'else every caption said "courtyard view", which names the kind of place');
  assert.equal(await cap('place', 'from above, at dusk'), 'the vaultx7 place, from above, at dusk', 'the trigger is put in when Qwen leaves it out');
  assert.equal(await cap('concept', 'an old man, a street.'), 'an old man, a street, doing the vaultx7 pose or effect');
  assert.match(seen.messages[0].content, /Never describe the pose/);
  await cap('', 'a street, in vaultx7 style'); assert.match(seen.messages[0].content, /NOT its art style/);

  for (const about of Object.values(ABOUT)) {
    assert.ok(samplePromptTemplates('vaultx7', 'style', '', about).every((p) => p.includes(`the vaultx7 ${about === 'place' ? 'place' : 'pose or effect'}`)));
    assert.doesNotMatch(useLine('vaultx7', '', 'style', about), /style/);
  }
  assert.match(useLine('vaultx7', '', 'style'), /in vaultx7 style/);
  assert.equal(aboutOf('<x>'), '');
});

test('LTX Text to Video and Stable Audio 3 Music set their sound level right before saving', () => {
  const t2v = load('ltx25-t2v');
  const video = Object.values(t2v).find((n) => n.class_type === 'CreateVideo');
  assert.equal(t2v[video.inputs.audio[0]].class_type, 'ConceptAudioFinish');
  assert.equal(t2v[video.inputs.audio[0]].inputs.level, 'loudness');
  for (const id of ['sa3-small-music', 'sa3-medium-music']) {
    const wf = load(id), save = Object.values(wf).find((n) => /^SaveAudio/.test(n.class_type)), fin = wf[save.inputs.audio[0]];
    assert.equal(fin.class_type, 'ConceptAudioFinish', id);
    assert.deepEqual([fin.inputs.level, fin.inputs.peak_db, fin.inputs.fade_in_ms, fin.inputs.fade_out_ms], ['peak', -1.5, 0, 0], id); // MP3 encoding adds up to 0.5 dB: -1 in the file
  }
});

test('the LoRA a preset loads itself is known, whatever its folder or slashes', () => {
  const own = ownLoras(load('wf-camera-angles'));
  assert.ok(own.length > 0);
  assert.ok(isOwn(`some\\folder\\${own[0].split(/[\\/]/).pop()}`, own));
  assert.equal(isOwn('mine.safetensors', own), false);
  assert.deepEqual(ownLoras(undefined), []);
});
