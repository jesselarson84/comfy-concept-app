// COMFY-635, 636, 637: Tatami in place of CHORD, Kandinsky in place of SeedVR2 for pictures, MiniMax Music 3 in place of ACE Flash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.js';
import { validatePreset, applyPresetParams, clampPresetValues } from '../../app/js/lib/presets.js';
import { validateGraph } from '../../app/js/lib/graph-validate.js';
import { songLyrics, songCaption, songNote, noVocals } from '../../app/js/lib/song-words.js';
import { resolvePresetId, LEGACY_PRESETS } from '../../app/js/lib/legacy-presets.js';
import { ABOUT } from '../../app/js/lib/preset-about.js';
import { groupLoras } from '../../app/js/lib/loras.js';
import { canRetake } from '../../app/js/lib/retake.js';

const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const load = (id) => validatePreset(id, read(`workflows/ai/${id}.json`));
const info = read('test/fixtures/object-info.json');
const nodes = (g, c) => Object.entries(g).filter(([, n]) => n.class_type === c);
const graph = (p, params = {}) => applyPresetParams(p.manifest, p.workflow, clampPresetValues(p.manifest, { params }).params);
const titled = (g, re) => Object.values(g).find((n) => re.test(n._meta.title));

test('the retired presets lead to the new ones; their files, cards and models are in place', () => {
  for (const [old, now] of [['wf-pbr-chord', 'wf-pbr-tatami'], ['seedvr2-7b-image', 'kandinsky-sr-image'], ['ace-music-flash', 'minimax-music-3']]) {
    assert.equal(resolvePresetId(`ai:${old}`, []), `ai:${now}`);
    assert.equal(LEGACY_PRESETS[`ai:${old}`].toLabel, load(now).manifest.label);
    assert.ok(fs.existsSync(path.join(ROOT, 'workflows/retired', `${old}.json`)));
    assert.ok(!ABOUT[old] && ABOUT[now].when.length > 40);
    assert.deepEqual(validateGraph(load(now).workflow, info), [], now);
    assert.ok(read('config/models.json').models.some((m) => m.presets.includes(now)));
  }
  assert.ok(read('config/models.json').models.every((m) => !m.presets.some((p) => /chord|ace-music-flash|seedvr2-7b-image/.test(p))));
  assert.match(ABOUT['minimax-music-3'].notice, /MiniMax-Music3 on screen/);
});

test('Tatami: normal flipped for Unreal only, Metal fills the green of RMA, tiling is seen or picked, height is 16-bit', () => {
  const p = load('wf-pbr-tatami'), g = graph(p);
  const sw = nodes(g, 'ComfySwitchNode')[0][1].inputs;
  assert.equal(sw.switch, true); // Unreal by default
  assert.equal(g[sw.on_true[0]].class_type, 'ImageInvert', 'Tatami makes OpenGL');
  assert.equal(g[sw.on_false[0]].class_type, 'SplitImageChannels');
  assert.equal(titled(g, /^Metallic/).inputs.color, 0);
  assert.equal(titled(graph(p, { metal: 0xFFFFFF }), /^Metallic/).inputs.color, 0xFFFFFF);
  const [[sides, s]] = nodes(g, 'ConceptTileSides');
  assert.equal(s.inputs.direction, 'auto');
  assert.equal(nodes(graph(p, { tiling: 'x' }), 'ConceptTileSides')[0][1].inputs.direction, 'x');
  for (const [, n] of [...nodes(g, 'SeamlessTiling'), ...nodes(g, 'SeamlessTilingVAE')]) assert.deepEqual([n.inputs.tile_x, n.inputs.tile_y], [[sides, 0], [sides, 1]]);
  assert.equal(nodes(g, 'SeamlessTilingVAE').length, 3);
  assert.deepEqual(nodes(g, 'LoraLoaderModelOnly').map(([, n]) => n.inputs.lora_name).sort(), ['ao', 'basecolor', 'height', 'normal', 'roughness'].map((x) => `comfy_tatami_${x}.safetensors`));
  assert.equal(nodes(g, 'SaveImageAdvanced')[0][1].inputs['format.bit_depth'], '16-bit');
  assert.equal(nodes(g, 'SaveImage').length, 5);
});

test('Tatami saves roughness and AO as plain grey, from the channels the RMA map takes', () => {
  const g = graph(load('wf-pbr-tatami'), {}), from = (x) => g[x[0]];
  for (const [name, channel] of [['roughness', 'red'], ['ao', 'blue']]) {
    const [, saved] = nodes(g, 'SaveImage').find(([, x]) => x.inputs.filename_prefix.endsWith(`tatami_${name}`));
    assert.equal(from(saved.inputs.images).class_type, 'MaskToImage'); assert.equal(from(from(saved.inputs.images).inputs.mask).inputs.channel, channel);
  }
});

test('the LoRA lists leave Tatami\'s own parts out', () => {
  assert.deepEqual(groupLoras(['comfy_tatami_ao.safetensors', 'my_style.safetensors']).map((x) => x.slug), ['my_style']);
});

test('Kandinsky: scale reaches the size and the scheduler; Tiles off leaves the tile nodes out', () => {
  const p = load('kandinsky-sr-image'), g = graph(p, { scale: 4, creativity: 1 });
  assert.equal(titled(g, /^Scale$/).inputs.value, 4);
  assert.deepEqual([nodes(g, 'KandinskyImageSRScheduler')[0][1].inputs.scale, nodes(g, 'KandinskyImageSRScheduler')[0][1].inputs.creativity], [4, 1]);
  assert.equal(nodes(g, 'SplitImageToTileList').length, 1); assert.equal(nodes(g, 'ImageMergeTileList').length, 1); assert.equal(nodes(g, 'ComfySwitchNode').length, 0);
  const off = graph(p, { tiles: false });
  assert.equal(nodes(off, 'SplitImageToTileList').length + nodes(off, 'ImageMergeTileList').length, 0);
  assert.equal(off[nodes(off, 'VAEEncode')[0][1].inputs.pixels[0]].class_type, 'ImageScale');
  const one = off[nodes(off, 'VAEEncode')[0][1].inputs.pixels[0]].inputs;
  for (const side of ['width', 'height']) assert.equal(off[one[side][0]].inputs.expression, 'ceil(a * b / 16) * 16', `${side}: whole steps of 16 in one piece`);
  assert.deepEqual(validateGraph(off, info), []);
});

const SONG = '[Verse]\nPorch light burning on an empty street\nI still hear the rhythm of your feet\n[Chorus]\nSo come home, come home slow\nLeave the heavy things out in the snow\nCome home, come home now\nWe\'ll work it out somehow';
const tags = (t) => [...t.matchAll(/^\[(.+)\]$/gm)].map((m) => m[1]);

test('short lyrics are filled to the length: instrumental parts first, then the chorus again (and it says so)', () => {
  assert.deepEqual(tags(songLyrics(SONG, 60).lyrics), ['Intro', 'Verse', 'Chorus', 'Instrumental', 'Chorus', 'Outro']); // the shape tested on the PC
  assert.equal(songLyrics(SONG, 60).repeats, 1);
  assert.equal(songLyrics(SONG, 30).repeats, 0);
  assert.equal(songLyrics(SONG, 300).repeats, 3, 'never more than three times');
  assert.equal(songLyrics(songLyrics(SONG, 60).lyrics, 60).repeats, 0, 'a filled song stays as it is');
  const long = SONG.replace('[Chorus]', `${'so many words to sing here\n'.repeat(20)}[Chorus]`);
  assert.deepEqual(tags(songLyrics(long, 60).lyrics), ['Verse', 'Chorus'], 'enough words: nothing is added');
  const m = load('minimax-music-3').manifest;
  assert.match(songNote(m, { lyrics: SONG, seconds: 60 }), /chorus is sung once more/);
  assert.equal(songNote(m, { lyrics: '[instrumental]', seconds: 60 }), '');
  assert.equal(songNote(load('ace-step-15').manifest, { lyrics: SONG, seconds: 60 }), '');
});

test('lyrics without tags get them; an instrumental gets empty sections, and sections typed by hand stay', () => {
  assert.deepEqual(tags(songLyrics('la la la\n\nhey there you\n\nla la la', 10).lyrics).filter((t) => /Verse|Chorus/.test(t)), ['Chorus', 'Verse', 'Chorus']);
  assert.ok(noVocals('') && noVocals('[instrumental]') && !noVocals('[Verse]\nhey'));
  for (const empty of ['', '[instrumental]']) assert.deepEqual(tags(songLyrics(empty, 60).lyrics), ['Intro', 'Verse', 'Chorus', 'Bridge', 'Chorus', 'Outro']);
  assert.deepEqual(tags(songLyrics('[intro]\n[solo]\n[outro]', 60).lyrics), ['intro', 'solo', 'outro']);
});

test('a short style becomes the three-part description; one written that way is left alone', () => {
  const c = songCaption('pop ballad, 76 BPM, intimate female vocals, piano and warm strings');
  assert.match(c, /^Global Metadata: Pop ballad, 76 BPM.*\n\nVocal Details: Intimate female vocals\.\n\nArrangement: Piano and warm strings\./);
  assert.match(songCaption('dark techno', true), /Vocal Details: No vocals\. Purely instrumental\./);
  const own = 'Global Metadata: Rock.\n\nVocal Details: Gritty.\n\nArrangement: Guitars.';
  assert.equal(songCaption(own), own);
});

test('MiniMax: what the graph gets, one seed, the real length from the encoder, no Retake', () => {
  const p = load('minimax-music-3');
  const wf = structuredClone(p.workflow); wf[p.manifest.song.caption].inputs.value = 'upbeat rock, gritty male vocals';
  const g = applyPresetParams(p.manifest, wf, clampPresetValues(p.manifest, { params: { lyrics: SONG, seconds: 60 } }).params);
  const [[id, enc]] = nodes(g, 'MiniMaxMusic3TextEncode');
  assert.match(g[enc.inputs.caption[0]].inputs.value, /^Global Metadata: Upbeat rock/);
  assert.equal(tags(g[enc.inputs.lyrics[0]].inputs.value).length, 6);
  assert.equal(wf[p.manifest.song.lyrics].inputs.value, '[instrumental]', 'the preset itself is not changed');
  assert.deepEqual(nodes(g, 'EmptyMiniMaxMusic3LatentAudio')[0][1].inputs.seconds, [id, 1]);
  assert.deepEqual(nodes(g, 'KSampler')[0][1].inputs.seed, enc.inputs.seed);
  assert.equal(p.manifest.params.seconds.max, 300);
  assert.equal(canRetake({ filename: 'a.mp3' }, { workflow: 'ai:minimax-music-3', seed: 1, prompt: 'x', params: { lyrics: 'x', seconds: 60 } }), false);
});
