// COMFY-620: Retake a part of a song: the graph, the part's limits, and the add-on's paste.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { presetFile, ROOT } from './helpers.js';
import { validatePreset, resolveAutoKey } from '../../app/js/lib/presets.js';
import { detectControls } from '../../app/js/lib/workflow-detect.js';
import { canRetake, songLength, clampPart, typedPart, firstPart, readTime, takeTime, annotated, buildRetake, buildKeep, keptMeta, isInstrumental } from '../../app/js/lib/retake.js';
import { HistoryStore } from '../../server/history.js';

const v = validatePreset('ace-step-15', JSON.parse(fs.readFileSync(presetFile('ace-step-15'), 'utf8')));
const preset = { id: 'ai:ace-step-15', ok: true, ai: v.manifest, workflow: v.workflow, controls: detectControls(v.workflow) };
const file = { filename: 'song_00001.mp3', subfolder: 'concept-app', type: 'output' };
const song = { historyId: 'h_1', workflow: 'ai:ace-step-15', prompt: 'pop ballad, piano', seed: 77, params: { lyrics: '[verse]\nla la la', seconds: 60, bpm: 76, key: 'auto', time: '4', language: 'en', tagCfg: 2, temperature: 0.85, steps: 60 } };
const node = (g, cls) => Object.values(g).find((n) => n.class_type === cls);

test('a take: starts from the song, a new sound seed, the song\'s own text seed, key and length', () => {
  const g = buildRetake(preset, { file, song, from: 19, to: 33, lyrics: song.params.lyrics, seed: 1234 });
  assert.equal(node(g, 'LoadAudio').inputs.audio, 'concept-app/song_00001.mp3 [output]');
  const s = node(g, 'KSampler').inputs, t = node(g, 'TextEncodeAceStepAudio1.5').inputs;
  assert.equal(s.seed, 1234); assert.equal(s.steps, 60); assert.equal(s.cfg, 3); assert.equal(s.denoise, 1);
  assert.equal(g[s.latent_image[0]].class_type, 'ConceptAudioRangeMask');
  assert.equal(t.seed, 77); assert.equal(t.bpm, 76); assert.equal(t.tags, 'pop ballad, piano'); assert.equal(t.duration, 60);
  assert.equal(t.keyscale, resolveAutoKey(v.manifest.params.key.options, song.prompt, 77), 'the key Auto gave the song');
  for (const c of ['ConceptAudioRangeMask', 'ConceptAudioPasteRange']) assert.deepEqual([node(g, c).inputs.start, node(g, c).inputs.end], [19, 33]);
  assert.equal(node(g, 'EmptyAceStep1.5LatentAudio'), undefined);
  assert.ok(!Object.values(g).some((n) => /^Save/.test(n.class_type)), 'a take is a preview, not a file in Files');
  for (const n of Object.values(g)) for (const x of Object.values(n.inputs)) if (Array.isArray(x)) assert.ok(g[x[0]], `link to ${x[0]}`);
  assert.ok(v.workflow['3'].inputs.latent_image[0] === '98', 'the preset itself is not touched');
});

test('changed lyrics are sung, but the song keeps its length', () => {
  const long = '[verse]\n' + 'a'.repeat(400);
  assert.equal(songLength({ lyrics: long, seconds: 60 }), 70);
  assert.equal(songLength({ lyrics: '[instrumental]', seconds: 45 }), 45);
  assert.equal(songLength({ lyrics: 'a'.repeat(4000), seconds: 60 }), 240);
  const t = node(buildRetake(preset, { file, song, from: 1, to: 9, lyrics: long, seed: 1 }), 'TextEncodeAceStepAudio1.5').inputs;
  assert.equal(t.lyrics, long); assert.equal(t.duration, 60);
  assert.equal(t.generate_audio_codes, false, 'no plan: the one for other words does not fit the kept music');
  const plan = (s, l) => node(buildRetake(preset, { file, song: s, from: 1, to: 9, lyrics: l, seed: 1 }), 'TextEncodeAceStepAudio1.5').inputs.generate_audio_codes;
  assert.equal(plan(song, `${song.params.lyrics}\n`), true, 'the same words keep the song\'s plan');
  // a retake of a kept retake still uses the first song's length and text seed
  const kept = keptMeta(song, { from: 1, to: 9, lyrics: long, seed: 5 });
  assert.equal(kept.seed, 77); assert.equal(kept.params.lyrics, long); assert.deepEqual(kept.retake, { from: 1, to: 9, seed: 5, length: 60, words: true });
  assert.equal(plan(kept, long), false, 'also when the kept song is retaken with its new words');
  const again = keptMeta(song, { from: 1, to: 9, lyrics: song.params.lyrics, seed: 5 });
  assert.equal(again.retake.words, undefined); assert.equal(plan(again, song.params.lyrics), true);
  assert.ok(canRetake(file, kept));
  assert.equal(node(buildRetake(preset, { file, song: kept, from: 1, to: 9, lyrics: long, seed: 1 }), 'TextEncodeAceStepAudio1.5').inputs.duration, 60);
});

test('keeping a take only saves it, the way the preset saves its songs', () => {
  const g = buildKeep(preset, { filename: 't.flac', subfolder: '', type: 'temp' }, 'concept-app');
  assert.deepEqual(Object.values(g).map((n) => n.class_type).sort(), ['LoadAudio', 'SaveAudioAdvanced']);
  assert.equal(node(g, 'LoadAudio').inputs.audio, 't.flac [temp]');
  const s = node(g, 'SaveAudioAdvanced').inputs;
  assert.equal(s.format, 'mp3'); assert.equal(s['format.quality'], 'V0'); assert.equal(s.filename_prefix, 'concept-app/ace_step15');
  assert.equal(annotated({ filename: 'a.mp3', subfolder: '' }), 'a.mp3 [output]');
});

test('only songs the app knows how it made', () => {
  assert.ok(canRetake(file, song));
  for (const x of [{ workflow: 'ai:ace-music-flash' }, { seed: undefined }, { params: undefined }, { params: {} }, { legacyWorkflow: 'old' }, { prompt: '' }]) assert.equal(canRetake(file, { ...song, ...x }), false, JSON.stringify(x));
  assert.ok(isInstrumental('[instrumental]\n')); assert.ok(!isInstrumental('[verse] la'));
});

test('the part stays inside the song and at least 2 s long; times are read', () => {
  assert.deepEqual(clampPart({ from: -3, to: 99 }, 60), { from: 0, to: 60 });
  assert.deepEqual(clampPart({ from: 40, to: 30 }, 60, 'from'), { from: 28, to: 30 });
  assert.deepEqual(clampPart({ from: 40, to: 30 }, 60, 'to'), { from: 40, to: 42 });
  assert.deepEqual(clampPart({ from: 60, to: 60 }, 60, 'to'), { from: 58, to: 60 });
  assert.deepEqual(clampPart({ from: 0, to: 0 }, 60, 'from'), { from: 0, to: 2 });
  assert.deepEqual(firstPart(60), { from: 20, to: 35 });
  assert.deepEqual(clampPart({ from: 0, to: 9 }, 1), { from: 0, to: 1 });
  // a typed time is kept; past the other end, the part moves there
  assert.deepEqual(typedPart({ from: 19, to: 33 }, 'from', 40, 60), { from: 40, to: 54 });
  assert.deepEqual(typedPart({ from: 19, to: 33 }, 'from', 50, 60), { from: 50, to: 60 });
  assert.deepEqual(typedPart({ from: 19, to: 33 }, 'from', 99, 60), { from: 58, to: 60 });
  assert.deepEqual(typedPart({ from: 19, to: 33 }, 'to', 16, 60), { from: 2, to: 16 });
  assert.deepEqual(typedPart({ from: 19, to: 33 }, 'to', 0, 60), { from: 0, to: 2 });
  assert.deepEqual(typedPart({ from: 19, to: 33 }, 'from', 25, 60), { from: 25, to: 33 });
  assert.deepEqual(['0:19', '19', '1:05.5', '1:00:01', 'x', '', '1:'].map(readTime), [19, 19, 65.5, 3601, null, null, null]);
  assert.equal(takeTime(60), 'About 20 seconds'); assert.equal(takeTime(120), 'About a minute'); assert.equal(takeTime(240), 'About 3 minutes');
});

test('History keeps what was redone, and drops anything else sent there', async () => {
  const st = new HistoryStore(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-rt-')));
  const e = await st.add({ ...keptMeta(song, { from: 1, to: 9, lyrics: 'x', seed: 5 }), images: [] });
  assert.deepEqual(e.retake, { from: 1, to: 9, seed: 5, length: 60, words: true });
  assert.equal((await st.add({ workflow: 'x', retake: { from: 'a', to: 1, seed: 1, length: 2 } })).retake, undefined);
});

const PY = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const skip = spawnSync(PY, ['-c', 'import numpy, scipy']).status !== 0 && 'numpy / scipy not installed';
test('paste: the rest of the song is bit for bit the same, no jump at the joins, a new ending is kept', { skip }, () => {
  const code = `
import sys, types, json
import numpy as np
sys.dont_write_bytecode = True
sys.modules.setdefault('torch', types.ModuleType('torch'))
sys.path.insert(0, sys.argv[1])
import audio_tools as a
sr = 48000; n = sr * 10; t = np.arange(n) / sr
o = np.stack([np.sin(2*np.pi*220*t), np.sin(2*np.pi*220*t+1)]).astype(np.float32) * .4
new = np.stack([np.sin(2*np.pi*330*t), np.sin(2*np.pi*330*t+1)]) * .1
new[:, :3*sr] = o[:, :3*sr] * .5; new[:, 6*sr:] = o[:, 6*sr:] * .5   # outside the part: the song at half its level
y = a.paste_range(o, new, sr, 3, 6)
same = bool(np.array_equal(y[:, :3*sr], o[:, :3*sr]) and np.array_equal(y[:, 6*sr:], o[:, 6*sr:]))
rms = lambda x: float(np.sqrt((x**2).mean()))
jump = float(np.abs(np.diff(y, axis=1)).max())
quiet = rms(y[:, 4*sr:5*sr]) / rms(new[:, 4*sr:5*sr])
end = a.paste_range(o, new[:, :int(9.9*sr)], sr, 6, 9.95)
z = np.stack([np.sin(2*np.pi*330*t)]*2) * .2
end2 = a.paste_range(o, np.where(np.arange(n) < 6*sr, o, z), sr, 6, 10)
start = a.paste_range(o, new, sr, 0, 3)
loud = a.paste_range(o, new * np.where((np.arange(n) >= 3*sr) & (np.arange(n) < 6*sr), 40, 1), sr, 3, 6)
try: a.paste_range(o, new, sr, 20, 30); bad = 'ran'
except ValueError as e: bad = str(e)
print(json.dumps(dict(same=same, jump=jump, quiet=quiet, tail=float(np.abs(end[:, int(9.9*sr):]).max()), last=float(np.abs(end2[:, -20:]).max()),
  sung=rms(end2[:, 7*sr:8*sr]), startsame=bool(np.array_equal(start[:, 3*sr:], o[:, 3*sr:])), loud=float(np.abs(loud).max()), bad=bad, shape=list(end.shape))))`;
  const r = spawnSync(PY, ['-I', '-c', code, path.join(ROOT, 'comfyui/ComfyUI-AIWorkflowMenu')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.ok(o.same && o.startsame, 'outside is untouched');
  assert.ok(o.jump < 0.03, `jump ${o.jump}`);
  assert.ok(Math.abs(o.quiet - 2) < 0.02, `one gain, from the music around it: ${o.quiet}`);
  assert.equal(o.tail, 0, 'nothing of the old ending comes back');
  assert.ok(o.last < 0.001 && Math.abs(o.sung - 0.1414) < 0.01, `new ending ${o.last} ${o.sung}`);
  assert.ok(o.loud <= 0.8913, `peak ${o.loud}`);
  assert.match(o.bad, /outside the song/); assert.deepEqual(o.shape, [2, 480000]);
});
