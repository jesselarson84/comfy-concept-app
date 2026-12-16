// edit-model.js - an edit (video editor) as plain data, and everything that
// changes it. Shared by the app (preview, timeline) and the PC (export), so both
// put every clip at the same moment.
//
//   { v:1, id, name, project, folder, aspect:'16:9', res:1080,
//     video: [{ id, kind:'video'|'image', src:{h,name}, in, len, max, vol, fi, fo,
//               trans: null | {type:'fade'|'black', d} }],   // trans = into the NEXT clip
//     music: [{ id, src, start, in, len, max, vol, fi, fo }],
//     text:  [{ id, start, len, text, pos:'bottom'|'center'|'top' }] }
//
// Video clips follow each other with no gaps; a transition overlaps the two.
export const MIN_LEN = 0.2;
export const IMAGE_LEN = 4;
export const PAD = 0.5; // the preview copy starts with 0.5 s of its first picture (pre-roll room)
export const TRANS_D = 0.6;
export const ASPECTS = { '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:3': [4, 3], '3:4': [3, 4], '21:9': [21, 9] };
export const RESOLUTIONS = [720, 1080];

const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, Number(v))) : d);
const round = (x) => Math.round(x * 1000) / 1000;
export const uid = (p) => `${p}_${Math.random().toString(36).slice(2, 10)}`;
const str = (v, n) => String(v ?? '').slice(0, n);

/** Width x height of the finished video: res is the shorter side (1080p), both even. */
export function frameSize(doc) {
  const [a, b] = ASPECTS[doc.aspect] || ASPECTS['16:9'];
  const short = RESOLUTIONS.includes(doc.res) ? doc.res : 1080;
  const even = (x) => Math.round(x / 2) * 2;
  return a >= b ? [even((short * a) / b), short] : [short, even((short * b) / a)];
}

const cleanSrc = (s) => ({ h: str(s?.h, 80), name: str(s?.name, 260) });
const okSrc = (c) => c && c.src && typeof c.src.h === 'string' && typeof c.src.name === 'string' && c.src.h && c.src.name && !/[\\/]/.test(c.src.name);

/** A document from anywhere (client, disk) with only known fields in their allowed ranges. */
export function sanitize(d = {}) {
  const video = (Array.isArray(d.video) ? d.video : []).filter(okSrc).slice(0, 500).map((c) => {
    const kind = c.kind === 'image' ? 'image' : 'video';
    const max = kind === 'image' ? 600 : num(c.max, MIN_LEN, 36000, 36000);
    const inn = kind === 'image' ? 0 : num(c.in, 0, Math.max(0, max - MIN_LEN), 0);
    const len = num(c.len, MIN_LEN, Math.max(MIN_LEN, max - inn), kind === 'image' ? IMAGE_LEN : max - inn);
    const t = c.trans && (c.trans.type === 'fade' || c.trans.type === 'black') ? { type: c.trans.type, d: num(c.trans.d, 0.1, 3, TRANS_D) } : null;
    return { id: str(c.id, 40) || uid('c'), kind, src: cleanSrc(c.src), in: round(inn), len: round(len), max: round(max), vol: num(c.vol, 0, 2, 1), fi: num(c.fi, 0, 10, 0), fo: num(c.fo, 0, 10, 0), trans: t };
  });
  const music = (Array.isArray(d.music) ? d.music : []).filter(okSrc).slice(0, 100).map((c) => {
    const max = num(c.max, MIN_LEN, 36000, 36000);
    const inn = num(c.in, 0, Math.max(0, max - MIN_LEN), 0);
    return { id: str(c.id, 40) || uid('m'), src: cleanSrc(c.src), start: round(num(c.start, 0, 36000, 0)), in: round(inn), len: round(num(c.len, MIN_LEN, Math.max(MIN_LEN, max - inn), max - inn)), max: round(max), vol: num(c.vol, 0, 2, 0.8), fi: num(c.fi, 0, 10, 0), fo: num(c.fo, 0, 10, 1) };
  }).sort((a, b) => a.start - b.start);
  const text = (Array.isArray(d.text) ? d.text : []).filter((t) => t && String(t.text || '').trim()).slice(0, 100).map((t) => (
    { id: str(t.id, 40) || uid('t'), start: round(num(t.start, 0, 36000, 0)), len: round(num(t.len, 0.5, 600, 3)), text: str(t.text, 200), pos: ['top', 'center', 'bottom'].includes(t.pos) ? t.pos : 'bottom' }
  )).sort((a, b) => a.start - b.start);
  return { v: 1, id: str(d.id, 40), name: str(d.name, 80).trim() || 'New edit', project: d.project ? str(d.project, 40) : null, folder: str(d.folder, 500), aspect: ASPECTS[d.aspect] ? d.aspect : '16:9', res: RESOLUTIONS.includes(d.res) ? d.res : 1080, video, music, text };
}

/** The transition after clip i as it really plays: never longer than half of either clip. */
export function transAfter(video, i) {
  const c = video[i], n = video[i + 1];
  if (!c || !n || !c.trans) return null;
  const d = Math.min(c.trans.d, c.len / 2, n.len / 2);
  return d > 0.04 ? { type: c.trans.type, d } : null;
}

/** { starts: [seconds per video clip], total } - total also covers music and text past the picture's end? No:
 *  the video track sets the length; music and titles are cut at its end. */
export function layout(doc) {
  const starts = [];
  let at = 0;
  for (let i = 0; i < doc.video.length; i++) {
    starts.push(at);
    at += doc.video[i].len - (transAfter(doc.video, i)?.d || 0);
  }
  return { starts, total: round(at) };
}

/** Index of the clip on screen at time t (the later one during a transition). */
export function clipAt(doc, t, L = layout(doc)) {
  let i = 0;
  while (i + 1 < doc.video.length && t >= L.starts[i + 1]) i++;
  return doc.video.length ? i : -1;
}

/** A new clip from a media item { h, name, kind, dur }. */
export function videoClip(m) {
  const image = m.kind === 'image';
  return { id: uid('c'), kind: image ? 'image' : 'video', src: { h: m.h, name: m.name }, in: 0, len: image ? IMAGE_LEN : round(Math.max(MIN_LEN, m.dur)), max: image ? 600 : round(Math.max(MIN_LEN, m.dur)), vol: 1, fi: 0, fo: 0, trans: null };
}
export function musicClip(m, start = 0) {
  const len = round(Math.max(MIN_LEN, m.dur));
  return { id: uid('m'), src: { h: m.h, name: m.name }, start: round(Math.max(0, start)), in: 0, len, max: len, vol: 0.8, fi: 0, fo: 1 };
}

/** Where a clip added "at the playhead" goes: before the clip under it, or after it past its middle. */
export function insertIndex(doc, t) {
  const L = layout(doc);
  if (t >= L.total - 0.05) return doc.video.length;
  const i = clipAt(doc, t, L);
  return i < 0 ? 0 : t - L.starts[i] > doc.video[i].len / 2 ? i + 1 : i;
}

export const trackOf = (doc, id) => ['video', 'music', 'text'].find((k) => doc[k].some((c) => c.id === id)) || null;

/** Cut the clip in two at time t. Returns the second half's id, or null when t is too close to an end. */
export function split(doc, id, t) {
  const track = trackOf(doc, id);
  if (!track) return null;
  const i = doc[track].findIndex((c) => c.id === id), c = doc[track][i];
  const start = track === 'video' ? layout(doc).starts[i] : c.start;
  const at = t - start;
  if (at < MIN_LEN || c.len - at < MIN_LEN) return null;
  const b = { ...structuredClone(c), id: uid(track[0]), len: round(c.len - at) };
  if (track === 'video') {
    if (c.kind === 'video') b.in = round(c.in + at);
    b.fi = 0; c.fo = 0; c.trans = null; // the old transition stays after the second half
  } else {
    b.start = round(c.start + at);
    if (track === 'music') { b.in = round(c.in + at); b.fi = 0; c.fo = 0; }
  }
  c.len = round(at);
  doc[track].splice(i + 1, 0, b);
  return b.id;
}

export function remove(doc, id) {
  const track = trackOf(doc, id);
  if (!track) return false;
  const i = doc[track].findIndex((c) => c.id === id);
  if (track === 'video' && i > 0) doc.video[i - 1].trans = i < doc.video.length - 1 ? doc.video[i - 1].trans : null;
  doc[track].splice(i, 1);
  return true;
}

export function duplicate(doc, id) {
  const track = trackOf(doc, id);
  if (!track) return null;
  const i = doc[track].findIndex((c) => c.id === id), c = doc[track][i];
  const b = { ...structuredClone(c), id: uid(track[0]) };
  if (track !== 'video') b.start = round(c.start + c.len);
  else c.trans = null;
  doc[track].splice(i + 1, 0, b);
  return b.id;
}

/** Move a video clip to position `to` (0 = first). */
export function moveClip(doc, id, to) {
  const i = doc.video.findIndex((c) => c.id === id);
  if (i < 0) return false;
  const [c] = doc.video.splice(i, 1);
  doc.video.splice(Math.max(0, Math.min(doc.video.length, to)), 0, c);
  if (doc.video.length) doc.video.at(-1).trans = null;
  return true;
}

/**
 * Drag a white end: edge 'l' or 'r', dt = seconds the finger moved (right is +),
 * from the clip as it was when the drag started.
 */
export function trim(doc, id, edge, dt, from) {
  const track = trackOf(doc, id);
  if (!track) return;
  const c = doc[track].find((x) => x.id === id);
  const image = track === 'video' && c.kind === 'image';
  if (track === 'text') {
    if (edge === 'l') { const d = Math.max(-from.start, Math.min(from.len - 0.5, dt)); c.start = round(from.start + d); c.len = round(from.len - d); }
    else c.len = round(Math.max(0.5, Math.min(600, from.len + dt)));
    return;
  }
  if (edge === 'r') { c.len = round(Math.max(MIN_LEN, Math.min((image ? 600 : from.max - from.in), from.len + dt))); return; }
  const lo = image ? from.len - 600 : Math.max(-from.in, track === 'music' ? -from.start : -Infinity);
  const d = Math.max(lo, Math.min(from.len - MIN_LEN, dt));
  c.len = round(from.len - d);
  if (!image) c.in = round(from.in + d);
  if (track === 'music') c.start = round(from.start + d);
}

/** Small facts for the Edits list and Files. */
export function summary(doc) {
  const seen = new Set();
  const strip = [];
  for (const c of doc.video) {
    const k = `${c.src.h}/${c.src.name}`;
    if (!seen.has(k) && strip.length < 4) { seen.add(k); strip.push(c.src); }
  }
  return { duration: layout(doc).total, clips: doc.video.length, hasMusic: doc.music.length > 0, strip };
}
