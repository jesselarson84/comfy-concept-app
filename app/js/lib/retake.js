// retake.js - "Retake a part" (COMFY-620): redo one stretch of a finished song and
// keep the rest. Pure logic (no DOM, no fetch), shared by ui/retake.js and the tests.
// -----------------------------------------------------------------------------
// The graph is the ACE-Step 1.5 XL preset's own (workflows/ai/ace-step-15.json),
// filled in with what the song was made with, then changed in four places:
//   - the sampler starts from the song itself (LoadAudio > VAEEncodeAudio) with a
//     mask over the chosen part (ConceptAudioRangeMask), not from an empty latent;
//   - the text step keeps the SONG's seed (it writes the plan of the whole song: a new
//     one sang the wrong lines) and only the sampler gets a new seed per take; with changed
//     lyrics it writes no plan at all (see newWords);
//   - the length is the song's, also when the lyrics were changed;
//   - ConceptAudioPasteRange puts only the new part into the original.
// A take is a preview file (ComfyUI's temp folder), so Files and Drive stay clean;
// "Keep" saves the chosen one as a song (buildKeep).
// -----------------------------------------------------------------------------
import { injectParams } from './workflow-inject.js';
import { applyPresetParams, clampPresetValues, formatPrompt } from './presets.js';
import { isLink } from './workflow-detect.js';

export const RETAKE_PRESET = 'ai:ace-step-15';
export const RETAKE_NODES = ['ConceptAudioRangeMask', 'ConceptAudioPasteRange'];
export const MIN_PART = 2;      // seconds
export const MAX_TAKES = 4;     // in one go
export const MAX_SHOWN = 8;     // on the pick screen

/** Can this result be retaken? Only ACE-Step 1.5 XL songs that know how they were made. */
export function canRetake(file, meta) {
  return !!file && (file.type || 'output') === 'output' && meta?.workflow === RETAKE_PRESET && !meta.legacyWorkflow
    && Number.isFinite(meta.seed) && !!meta.params && typeof meta.params.lyrics === 'string' && typeof meta.prompt === 'string' && !!meta.prompt.trim();
}

export const isInstrumental = (lyrics) => !String(lyrics || '').replace(/\[[^\]]*\]|\s+/g, '');

/** The seconds the preset made the song for: Length, or more when the lyrics need it (its node 112). */
export function songLength(params = {}) {
  const letters = [...String(params.lyrics || '').replace(/\[[^\]]*\]|\s+/g, '')].length;
  return Math.min(240, Math.max(Number(params.seconds) || 60, letters > 20 ? letters / 8 + 20 : 0));
}

const r2 = (v) => Math.round(v * 100) / 100;
/** The part, inside the song and at least MIN_PART long. moved: the end that was dragged ('from' | 'to'); the other one stays. */
export function clampPart({ from, to }, duration, moved = 'to') {
  const d = Math.max(0, Number(duration) || 0), min = Math.min(MIN_PART, d);
  let a = Math.min(d, Math.max(0, Number(from) || 0)), b = Math.min(d, Math.max(0, Number(to) || 0));
  if (b - a < min) {
    if (moved === 'from') { a = Math.max(0, b - min); b = Math.max(b, a + min); } else { b = Math.min(d, a + min); a = Math.min(a, b - min); }
  }
  return { from: r2(a), to: r2(b) };
}
/** A typed time counts as typed: past the other end, the whole part moves there and keeps its length. */
export function typedPart(part, end, time, duration) {
  const crosses = end === 'from' ? time > part.to - MIN_PART : time < part.from + MIN_PART;
  if (!crosses) return clampPart({ ...part, [end]: time }, duration, end);
  const d = Math.max(0, Number(duration) || 0), len = part.to - part.from;
  return clampPart(end === 'from' ? { from: Math.min(time, d - MIN_PART), to: time + len } : { from: time - len, to: Math.max(time, MIN_PART) }, d, end);
}
/** Where the handles start: about a quarter of the song, a third of the way in. */
export function firstPart(duration) {
  const d = Number(duration) || 0;
  return clampPart({ from: Math.round(d / 3), to: Math.round(d / 3 + Math.max(8, d / 4)) }, d);
}

/** "1:05", "65", "1:05.5" -> seconds; null when it is not a time. */
export function readTime(text) {
  const t = String(text ?? '').trim().replace(',', '.');
  if (!/^(\d+:)?(\d+:)?\d+(\.\d*)?$/.test(t)) return null;
  return t.split(':').reduce((s, p) => s * 60 + Number(p), 0);
}

/** "About 20 seconds" for a take: measured 13-24 s for a 60 s song, about 200 s for 240 s. */
export function takeTime(duration) {
  const s = 20 + Math.max(0, (Number(duration) || 0) - 60);
  return s < 55 ? `About ${Math.round(s / 10) * 10} seconds` : s < 90 ? 'About a minute' : `About ${Math.round(s / 60)} minutes`;
}

/** "sub/song.mp3 [output]": how a Load node names a file outside ComfyUI's input folder. */
export const annotated = (f) => `${f.subfolder ? `${f.subfolder}/` : ''}${f.filename} [${f.type || 'output'}]`;

const byClass = (wf, cls) => Object.keys(wf).find((id) => wf[id]?.class_type === cls);
/** Only what the output node needs. */
function only(wf, out) {
  const keep = new Set(), todo = [out];
  while (todo.length) {
    const id = todo.pop();
    if (keep.has(id) || !wf[id]) continue;
    keep.add(id);
    for (const v of Object.values(wf[id].inputs)) if (isLink(v)) todo.push(String(v[0]));
  }
  return Object.fromEntries(Object.entries(wf).filter(([id]) => keep.has(id)));
}

/**
 * One take. preset: the ACE-Step entry of /api/workflows; file: the song; song: { prompt, seed, params, retake? }
 * (its History entry); from / to in seconds; lyrics: as edited; seed: this take's own.
 */
export function buildRetake(preset, { file, song, from, to, lyrics, seed }) {
  const { params } = clampPresetValues(preset.ai, { params: song.params });
  // the song's seed goes everywhere first: Auto key is worked out from it, as it was for the song
  let wf = injectParams(preset.workflow, preset.controls, { prompt: formatPrompt(preset.ai, song.prompt), seed: song.seed });
  wf = applyPresetParams(preset.ai, wf, params);
  const sampler = byClass(wf, 'KSampler'), text = byClass(wf, 'TextEncodeAceStepAudio1.5'), decode = byClass(wf, 'VAEDecodeAudio');
  if (!sampler || !text || !decode) throw new Error('The ACE-Step preset has changed: Retake cannot use it');
  wf[text].inputs.lyrics = String(lyrics ?? '').trim() || '[instrumental]';
  wf[text].inputs.duration = songLengthOf(song);
  if (newWords(song, lyrics)) wf[text].inputs.generate_audio_codes = false;
  const add = (id, class_type, inputs, title) => { wf[id] = { class_type, inputs, _meta: { title } }; };
  add('rt_song', 'LoadAudio', { audio: annotated(file) }, 'The song');
  add('rt_encode', 'VAEEncodeAudio', { audio: ['rt_song', 0], vae: wf[decode].inputs.vae }, 'VAE Encode Audio');
  add('rt_mask', 'ConceptAudioRangeMask', { latent: ['rt_encode', 0], audio: ['rt_song', 0], start: from, end: to }, 'The part to redo');
  Object.assign(wf[sampler].inputs, { seed, latent_image: ['rt_mask', 0], denoise: 1 });
  add('rt_paste', 'ConceptAudioPasteRange', { original: ['rt_song', 0], redrawn: [decode, 0], start: from, end: to, fade_ms: 120 }, 'Put the new part in the song');
  add('rt_take', 'PreviewAudio', { audio: ['rt_paste', 0] }, 'Take');
  return only(wf, 'rt_take');
}
const words = (t) => String(t ?? '').trim() || '[instrumental]';
/**
 * Were the words changed since the song was first made? Then the song's seed writes a different plan, with the lines at
 * other moments than in the kept music, and the new line was not sung (0 of 5 takes). Without a plan the model goes by
 * the lyrics and the music around the part.
 */
export const newWords = (song, lyrics) => !!song.retake?.words || words(lyrics) !== words(song.params.lyrics);
/** The planned length of a song; a kept retake carries the first song's (its lyrics may have changed since). */
export const songLengthOf = (song) => (Number(song.retake?.length) > 0 ? Number(song.retake.length) : songLength(song.params));

/** Save the chosen take as a song, the way the preset saves its songs. No model runs. */
export function buildKeep(preset, take, outputPrefix = '') {
  const id = byClass(preset.workflow, 'SaveAudioAdvanced');
  if (!id) throw new Error('The ACE-Step preset has changed: Retake cannot use it');
  const save = structuredClone(preset.workflow[id]);
  const base = String(save.inputs.filename_prefix || 'song').split('/').pop();
  save.inputs = { ...save.inputs, audio: ['rt_take', 0], filename_prefix: outputPrefix ? `${outputPrefix}/${base}` : save.inputs.filename_prefix };
  return { rt_take: { class_type: 'LoadAudio', inputs: { audio: annotated(take) }, _meta: { title: 'The take to keep' } }, [id]: save };
}

/** What History keeps of the new song: the first song's settings (so it can be retaken again) and what was redone. */
export function keptMeta(song, { from, to, lyrics, seed }) {
  return {
    workflow: RETAKE_PRESET, prompt: song.prompt, seed: song.seed, output: 'audio', steps: song.steps,
    params: { ...song.params, lyrics: String(lyrics ?? '').trim() || '[instrumental]' },
    retake: { from, to, seed, length: songLengthOf(song), ...(newWords(song, lyrics) ? { words: true } : {}) },
    title: song.title || song.autoTitle || undefined, // the same song: it keeps its name
    parent: song.historyId ? { historyId: song.historyId } : undefined,
  };
}
