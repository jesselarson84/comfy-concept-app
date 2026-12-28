// board.js - what the project board shows (ui/project-board.js), worked out from the History
// entries. Pure: no DOM, so it is unit tested.
//   A result's kind: 'image' | 'video' | '3d' | 'audio'.
//   "Made from": an entry's `source` (the History entry its starting picture or clip came
//   from) or, for an action run on a picture (upscale, 3D...), its `parent`.
import { mainFile, fileKind } from './outputs.js';

export const KINDS = ['image', 'video', '3d', 'audio'];
/** The section (lib/sections.js key) that makes each kind. */
export const SECTION_OF = { image: 'image', video: 'video', '3d': 'd3', audio: 'music' };
export const KIND_ICON = { image: 'i-image', video: 'i-video', '3d': 'i-box', audio: 'i-music' };

export function kindOf(e) {
  const f = mainFile(e);
  if (f) { const k = fileKind(f); return KINDS.includes(k) ? k : null; }
  return e?.images?.length ? 'image' : null;
}

/** The History id this result was made from, or null. */
export const sourceOf = (e) => e?.source || e?.parent?.historyId || null;

/**
 * The board of one project (project: its id, or null for what is in no project).
 * entries: every History entry; edits: the video edits ({ id, name, project, duration, ... }).
 * -> { image, video, '3d', audio: entries newest first, edits, total,
 *      from(e) -> the entry it was made from (any project) or null,
 *      made(e) -> the entries made from it, newest first (any project) }
 */
export function boardOf(entries = [], edits = [], project = null) {
  const done = entries.filter((e) => kindOf(e) && (e.status || 'done') === 'done');
  const byId = new Map(done.map((e) => [e.id, e]));
  const kids = new Map();
  for (const e of done) {
    const s = sourceOf(e);
    if (!s || s === e.id || !byId.has(s)) continue;
    if (!kids.has(s)) kids.set(s, []);
    kids.get(s).push(e);
  }
  const newest = (a, b) => (b.createdAt || 0) - (a.createdAt || 0);
  for (const list of kids.values()) list.sort(newest);
  const mine = done.filter((e) => (e.project || null) === (project || null)).sort(newest);
  const out = { edits: edits.filter((x) => (x.project || null) === (project || null)), total: mine.length };
  for (const k of KINDS) out[k] = mine.filter((e) => kindOf(e) === k);
  out.from = (e) => byId.get(sourceOf(e)) || null;
  out.made = (e) => kids.get(e.id) || [];
  return out;
}

/** The kinds already made from an entry, in the order of the sections: ['video', '3d']. */
export const madeKinds = (board, e) => KINDS.filter((k) => board.made(e).some((x) => kindOf(x) === k));

/**
 * What a result can be handed to. target: the section it opens ('image' | 'video' | 'd3' |
 * 'music'), or an action of its own ('cover', 'editor').
 */
export const HANDOFFS = {
  image: [
    { act: 'to-video', target: 'video', kind: 'video', label: 'Make a video from it', sub: 'Opens Video with this as the first frame' },
    { act: 'to-3d', target: 'd3', kind: '3d', label: 'Build a 3D model', sub: 'Opens 3D with this picture loaded' },
    { act: 'to-image', target: 'image', kind: 'image', label: 'Edit or make more like it', sub: 'Opens Image with this as the reference' },
    { act: 'to-cover', target: 'cover', kind: 'audio', label: 'Use as cover art', sub: 'Pick a song in this project' },
  ],
  video: [
    { act: 'to-music', target: 'music', kind: 'audio', label: 'Make music for it', sub: 'Opens Music with the length set to match' },
    { act: 'to-editor', target: 'editor', kind: 'video', label: 'Put it in an edit', sub: 'Opens the editor with this clip' },
  ],
  audio: [
    { act: 'to-editor', target: 'editor', kind: 'video', label: 'Put it in an edit', sub: 'Adds this song to a video edit' },
  ],
  '3d': [],
};

/** "24 pictures", "1 clip". */
const WORDS = { image: ['picture', 'pictures'], video: ['clip', 'clips'], '3d': ['model', 'models'], audio: ['song', 'songs'], edit: ['edit', 'edits'] };
export const countOf = (n, kind) => `${n} ${WORDS[kind][n === 1 ? 0 : 1]}`;

/** A length for a music preset from a clip's: whole seconds, inside the preset's limits. */
export function matchLength(sec, { min = 1, max = 600 } = {}) {
  const s = Math.round(Number(sec) || 0);
  return s > 0 ? Math.min(max, Math.max(min, s)) : null;
}
