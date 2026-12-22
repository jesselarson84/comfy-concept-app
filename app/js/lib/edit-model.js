// edit-model.js - an edit (video editor) as plain data, and everything that
// changes it. Shared by the app (preview, timeline) and the PC (export), so both
// put every clip at the same moment.
//
//   { v:1, id, name, project, folder, aspect:'16:9', res:1080,
//     video: [{ id, kind:'video'|'image', src:{h,name}, track, start, in, len, max, vol, fi, fo,
//               trans: null | {type:'fade'|'black', d} }],   // trans = into the next clip on its track
//     music: [{ id, src, track, start, in, len, max, vol, fi, fo }],
//     text:  [{ id, start, len, text, pos:'bottom'|'center'|'top' }] }
//
// Clips sit anywhere on their track (track 0 is the bottom one), gaps allowed.
// An upper video track covers the lower ones. Two clips on one track never
// overlap, except by the length of the transition between them.
export const MIN_LEN = 0.2;
export const TINY = 0.05; // a source shorter than MIN_LEN keeps its own length
/** The shortest a clip may be: MIN_LEN, or the whole source when that is shorter. */
const floorOf = (max) => Math.min(MIN_LEN, max);
export const IMAGE_LEN = 4;
export const PAD = 0.5; // the preview copy starts with 0.5 s of its first picture (pre-roll room)
export const TRANS_D = 0.6;
const MIN_TRANS = 0.05; // seconds two clips must overlap to count as a transition
const MIN_TEXT = 0.5;
export const MAX_TRACKS = 4;
export const ASPECTS = { '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:3': [4, 3], '3:4': [3, 4], '21:9': [21, 9] };
export const RESOLUTIONS = [720, 1080];

const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, Number(v))) : d);
const round = (x) => Math.round(x * 1000) / 1000;
export const uid = (p) => `${p}_${Math.random().toString(36).slice(2, 10)}`;
const str = (v, n) => String(v ?? '').slice(0, n);
const end = (c) => c.start + c.len;
/** Seconds clip a still plays after clip b has started. */
const overlap = (a, b) => (a && b ? Math.max(0, round(end(a) - b.start)) : 0);

/** Width x height of the finished video: res is the shorter side (1080p), both even. */
export function frameSize(doc) {
  const [a, b] = ASPECTS[doc.aspect] || ASPECTS['16:9'];
  const short = RESOLUTIONS.includes(doc.res) ? doc.res : 1080;
  const even = (x) => Math.round(x / 2) * 2;
  return a >= b ? [even((short * a) / b), short] : [short, even((short * b) / a)];
}

const cleanSrc = (s) => ({ h: str(s?.h, 80), name: str(s?.name, 260) });
const okSrc = (c) => c && c.src && typeof c.src.h === 'string' && typeof c.src.name === 'string' && c.src.h && c.src.name && !/[\\/]/.test(c.src.name);
const trackNo = (v) => Math.round(num(v, 0, MAX_TRACKS - 1, 0));

/** The clips of one track, in time order. */
export const onTrack = (list, track) => list.filter((c) => c.track === track).sort((a, b) => a.start - b.start);

const overlapWanted = (a, b) => {
  if (!a.trans) return 0;
  const d = Math.min(a.trans.d, a.len / 2, b.len / 2);
  return d >= MIN_TRANS ? d : 0;
};

/**
 * Put every track in order: no overlaps (a later clip is pushed along), and a
 * transition only between two clips that touch. A clip without a start (a new
 * one, or an edit from before there were gaps) goes after the last one.
 * Doing it again changes nothing: the PC arranges what it is sent once more, so
 * the screen and the export would otherwise disagree.
 */
function arrange(list, video) {
  for (let t = 0; t < MAX_TRACKS; t++) {
    const mine = list.filter((c) => c.track === t);
    let prev = null;
    for (const c of mine) {
      if (c.start === null) {
        const last = Math.max(0, ...mine.filter((x) => x.start !== null).map(end));
        c.start = round(prev && end(prev) >= last - 0.001 ? end(prev) - (video ? overlapWanted(prev, c) : 0) : last);
      }
      prev = c;
    }
    mine.sort((a, b) => a.start - b.start);
    for (let i = 0; i < mine.length; i++) {
      const a = mine[i], b = mine[i + 1];
      if (!b) { if (video) a.trans = null; break; }
      const want = video ? overlapWanted(a, b) : 0;
      if (b.start < end(a) - want - 0.001) b.start = round(end(a) - want);
      else if (video && b.start > end(a) - want + 0.02) {
        // they overlap less than the transition asks: it gets as short as the overlap is
        const left = overlap(a, b);
        if (left >= MIN_TRANS) a.trans.d = left;
        else { a.trans = null; if (left > 0.001) b.start = round(end(a)); }
      }
    }
  }
  return list.sort((a, b) => a.track - b.track || a.start - b.start);
}

/** Which part of its source a clip shows: rounded before it is limited, so a second pass gives the same. */
function span(c, imageLen = null) {
  const image = imageLen !== null;
  const max = image ? 600 : round(num(c.max, TINY, 36000, 36000));
  const inn = image ? 0 : round(num(c.in, 0, Math.max(0, max - floorOf(max)), 0));
  return { max, inn, len: round(num(c.len, Math.min(MIN_LEN, max - inn), max - inn, image ? imageLen : max - inn)) };
}

/** Fades that fit in `len` seconds: fade in first, fade out gets what is left. */
export function fadesIn(fi, fo, len) {
  const a = Math.min(fi, len);
  return { fi: a, fo: Math.min(fo, round(Math.max(0, len - a))) };
}

/** A document from anywhere (client, disk) with only known fields in their allowed ranges. */
export function sanitize(d = {}) {
  const video = (Array.isArray(d.video) ? d.video : []).filter(okSrc).slice(0, 500).map((c) => {
    const kind = c.kind === 'image' ? 'image' : 'video';
    const { max, inn, len } = span(c, kind === 'image' ? IMAGE_LEN : null);
    const t = c.trans && (c.trans.type === 'fade' || c.trans.type === 'black') ? { type: c.trans.type, d: num(c.trans.d, MIN_TRANS, 3, TRANS_D) } : null;
    const start = num(c.start, 0, 36000, null);
    return { id: str(c.id, 40) || uid('c'), kind, src: cleanSrc(c.src), track: trackNo(c.track), start: start === null ? null : round(start), in: inn, len, max, vol: num(c.vol, 0, 2, 1), ...fadesIn(num(c.fi, 0, 10, 0), num(c.fo, 0, 10, 0), len), trans: t };
  });
  const music = (Array.isArray(d.music) ? d.music : []).filter(okSrc).slice(0, 100).map((c) => {
    const { max, inn, len } = span(c);
    return { id: str(c.id, 40) || uid('m'), src: cleanSrc(c.src), track: trackNo(c.track), start: round(num(c.start, 0, 36000, 0)), in: inn, len, max, vol: num(c.vol, 0, 2, 0.8), ...fadesIn(num(c.fi, 0, 10, 0), num(c.fo, 0, 10, 1), len) };
  });
  const text = (Array.isArray(d.text) ? d.text : []).filter((t) => t && String(t.text || '').trim()).slice(0, 100).map((t) => (
    { id: str(t.id, 40) || uid('t'), start: round(num(t.start, 0, 36000, 0)), len: round(num(t.len, MIN_TEXT, 600, 3)), text: str(t.text, 200), pos: ['top', 'center', 'bottom'].includes(t.pos) ? t.pos : 'bottom' }
  )).sort((a, b) => a.start - b.start);
  return { v: 1, id: str(d.id, 40), name: str(d.name, 80).trim() || 'New edit', project: d.project ? str(d.project, 40) : null, folder: str(d.folder, 500), aspect: ASPECTS[d.aspect] ? d.aspect : '16:9', res: RESOLUTIONS.includes(d.res) ? d.res : 1080, video: arrange(video, true), music: arrange(music, false), text };
}

/** The video clip that follows c on its track. */
export function nextOnTrack(video, c) {
  let best = null;
  for (const x of video) if (x !== c && x.track === c.track && x.start > c.start && (!best || x.start < best.start)) best = x;
  return best;
}
export const prevOnTrack = (video, c) => video.find((x) => x !== c && nextOnTrack(video, x) === c) || null;

/** The transition after video clip i as it really plays: { type, d, to } or null. */
export function transAfter(video, i) {
  const c = video[i];
  if (!c?.trans) return null;
  const n = nextOnTrack(video, c);
  if (!n) return null;
  const d = c.start + c.len - n.start;
  return d > 0.04 ? { type: c.trans.type, d, to: n } : null;
}

/** Set (type null: take away) the transition after clip id. The clips that touch after it move with it. */
export function setTransition(doc, id, type, d = TRANS_D) {
  const a = doc.video.find((c) => c.id === id), b = a && nextOnTrack(doc.video, a);
  if (!b) return false;
  const old = Math.max(0, a.start + a.len - b.start);
  const chain = [b];
  for (let x = b, n; (n = nextOnTrack(doc.video, x)) && n.start <= x.start + x.len + 0.02; x = n) chain.push(n);
  a.trans = type ? { type, d } : null;
  const by = old - overlapWanted(a, b);
  for (const c of chain) c.start = round(Math.max(0, c.start + by));
  return true;
}

/** { starts: [seconds per video clip], total }. The picture sets the length: the end of the
 *  last video clip (gaps count). Music and titles are cut there; with no video at all, the
 *  length is theirs. */
export function layout(doc) {
  const ends = doc.video.length ? doc.video.map(end) : [...doc.music, ...doc.text].map(end);
  return { starts: doc.video.map((c) => c.start), total: round(Math.max(0, ...ends)) };
}

/** What is heard of a music clip in a video of `total` seconds: { len, fi, fo } (it is cut at the end). */
export function heard(m, total) {
  const len = Math.max(0, Math.min(m.len, total - m.start));
  return { len, ...fadesIn(m.fi, m.fo, len) };
}

/** Video clips on screen or sounding at time t, bottom track first (two of a track in a transition). */
export const activeAt = (doc, t) => doc.video.filter((c) => t >= c.start && t < c.start + c.len).sort((a, b) => a.track - b.track || a.start - b.start);

/** How strongly clip c's picture shows at time t: its own fades and the transitions into and out of it. */
export function opacityAt(doc, c, t) {
  const into = t - c.start;
  if (into < 0 || into >= c.len) return 0;
  let o = Math.min(1, c.fi ? into / c.fi : 1, c.fo ? (c.len - into) / c.fo : 1);
  const before = prevOnTrack(doc.video, c);
  const tIn = before && transAfter(doc.video, doc.video.indexOf(before));
  if (tIn && into < tIn.d) { const k = into / tIn.d; o *= tIn.type === 'black' ? Math.max(0, 2 * k - 1) : k; }
  const tOut = transAfter(doc.video, doc.video.indexOf(c));
  if (tOut && tOut.type === 'black' && c.len - into < tOut.d) o *= Math.max(0, 1 - 2 * (1 - (c.len - into) / tOut.d));
  return Math.max(0, o);
}

/** How loud clip c is at time t (0..vol): the same shape, the outgoing side of a crossfade going down. */
export function gainAt(doc, c, t) {
  let g = opacityAt(doc, c, t);
  const into = t - c.start, tOut = transAfter(doc.video, doc.video.indexOf(c));
  if (tOut && tOut.type === 'fade' && c.len - into < tOut.d) g *= Math.max(0, (c.len - into) / tOut.d);
  return c.vol * g;
}

/** The video clip to act on at time t: the topmost one there, or -1. */
export function clipAt(doc, t) {
  const on = activeAt(doc, t);
  return on.length ? doc.video.indexOf(on.at(-1)) : -1;
}

/** The start nearest `want` where a clip of `len` fits on a track without covering another. */
export function freeStart(list, track, want, len, skip) {
  const others = list.filter((c) => c.track === track && c.id !== skip);
  const fits = (s) => s >= 0 && others.every((c) => s + len <= c.start + 0.001 || s >= end(c) - 0.001);
  if (fits(Math.max(0, want))) return round(Math.max(0, want));
  const spots = [0, ...others.flatMap((c) => [end(c), c.start - len])].filter(fits);
  return round(spots.sort((a, b) => Math.abs(a - want) - Math.abs(b - want))[0] ?? Math.max(0, ...others.map(end)));
}

/** The lowest track with room for a clip of `len` at `start`, or -1. */
export function freeTrack(list, start, len) {
  for (let t = 0; t < MAX_TRACKS; t++) if (list.every((c) => c.track !== t || start + len <= c.start + 0.001 || start >= end(c) - 0.001)) return t;
  return -1;
}

/** Where the last clip of a track ends. */
export const trackEnd = (list, track = 0) => round(Math.max(0, ...list.filter((c) => c.track === track).map(end)));

/** A new clip from a media item { h, name, kind, dur }. No start yet: after the last one. */
export function videoClip(m) {
  const image = m.kind === 'image';
  return { id: uid('c'), kind: image ? 'image' : 'video', src: { h: m.h, name: m.name }, track: 0, start: null, in: 0, len: image ? IMAGE_LEN : round(Math.max(TINY, m.dur)), max: image ? 600 : round(Math.max(TINY, m.dur)), vol: 1, fi: 0, fo: 0, trans: null };
}
export function musicClip(m, start = 0) {
  const len = round(Math.max(TINY, m.dur));
  return { id: uid('m'), src: { h: m.h, name: m.name }, track: 0, start: round(Math.max(0, start)), in: 0, len, max: len, vol: 0.8, fi: 0, fo: 1 };
}

export const trackOf = (doc, id) => ['video', 'music', 'text'].find((k) => doc[k].some((c) => c.id === id)) || null;

/** Cut the clip in two at time t. Returns the second half's id, or null when t is too close to an end
 *  or to a crossfade (each half must be at least twice as long as its crossfade, or later clips would move). */
export function split(doc, id, t) {
  const track = trackOf(doc, id);
  if (!track) return null;
  const i = doc[track].findIndex((c) => c.id === id), c = doc[track][i];
  const at = round(t - c.start), min = track === 'text' ? MIN_TEXT : MIN_LEN;
  if (at < min || c.len - at < min) return null;
  if (track === 'video' && (at < 2 * overlap(prevOnTrack(doc.video, c), c) || c.len - at < 2 * overlap(c, nextOnTrack(doc.video, c)))) return null;
  const b = { ...structuredClone(c), id: uid(track[0]), start: round(c.start + at), len: round(c.len - at) };
  if (track !== 'text') {
    if (track === 'music' || c.kind === 'video') b.in = round(c.in + at);
    b.fi = 0; c.fo = 0;
  }
  if (track === 'video') c.trans = null; // the old transition stays after the second half
  c.len = round(at);
  doc[track].splice(i + 1, 0, b);
  return b.id;
}

/** Taking a clip out leaves its place empty. */
export function remove(doc, id) {
  const track = trackOf(doc, id);
  if (!track) return false;
  const i = doc[track].findIndex((c) => c.id === id);
  if (track === 'video') { const before = prevOnTrack(doc.video, doc.video[i]); if (before) before.trans = null; }
  doc[track].splice(i, 1);
  return true;
}

/** A copy in the first free place after the clip, on the same track. */
export function duplicate(doc, id) {
  const track = trackOf(doc, id);
  if (!track) return null;
  const c = doc[track].find((x) => x.id === id);
  const b = { ...structuredClone(c), id: uid(track[0]) };
  let at = round(end(c));
  if (track !== 'text') {
    for (const x of onTrack(doc[track], c.track)) if (x.id !== c.id && at < end(x) && at + b.len > x.start) at = round(end(x));
    if (track === 'video') b.trans = null;
  }
  b.start = at;
  doc[track].push(b);
  return b.id;
}

/** Move a video or music clip: to a track, at (or nearest to) a time. */
export function moveClip(doc, id, track, start) {
  const kind = trackOf(doc, id);
  if (kind !== 'video' && kind !== 'music') return false;
  const c = doc[kind].find((x) => x.id === id);
  const to = trackNo(track);
  const at = freeStart(doc[kind], to, start, c.len, id);
  if (to === c.track && Math.abs(at - c.start) < 0.001) return false;
  if (kind === 'video') { const before = prevOnTrack(doc.video, c); if (before) before.trans = null; c.trans = null; }
  c.track = to; c.start = at;
  return true;
}

/**
 * Drag a white end: edge 'l' or 'r', dt = seconds the finger moved (right is +),
 * from the clip as it was when the drag started. It stops at the clip next to it.
 * A crossfade at the dragged end gets shorter with it, and is gone once the clips
 * only touch (dragging back in the same drag brings it back). A clip never gets shorter
 * than twice the crossfade at its other end. So no other clip ever moves.
 */
export function trim(doc, id, edge, dt, from) {
  const track = trackOf(doc, id);
  if (!track) return;
  const c = doc[track].find((x) => x.id === id);
  if (track === 'text') {
    if (edge === 'l') { const d = Math.max(-from.start, Math.min(from.len - MIN_TEXT, dt)); c.start = round(from.start + d); c.len = round(from.len - d); }
    else c.len = round(Math.max(MIN_TEXT, Math.min(600, from.len + dt)));
    return;
  }
  const video = track === 'video', image = video && c.kind === 'image';
  const others = onTrack(doc[track], c.track).filter((x) => x.id !== id);
  const before = others.filter((x) => x.start < from.start).at(-1), next = others.find((x) => x.start > from.start);
  const ovIn = video ? overlap(before, from) : 0, ovOut = video ? overlap(from, next) : 0;
  const shorter = (tr, left) => (tr && left >= MIN_TRANS ? { ...tr, d: Math.min(tr.d, left) } : null);
  if (edge === 'r') {
    let max = image ? 600 : from.max - from.in;
    if (next) max = Math.min(max, next.start - from.start + ovOut);
    const min = Math.min(from.len, Math.max(MIN_LEN, 2 * ovIn));
    let len = round(Math.max(min, Math.min(max, from.len + dt)));
    if (ovOut) {
      const touch = round(next.start - from.start);
      if (len > touch && len < touch + MIN_TRANS) len = touch >= min ? touch : round(touch + MIN_TRANS);
      c.trans = shorter(from.trans, round(len - touch));
    }
    c.len = len;
    return;
  }
  if (before && !('transIn' in from)) from.transIn = before.trans; // as it was when the drag started
  const lo = Math.max(image ? from.len - 600 : -from.in, (before ? Math.min(from.start, end(before)) : 0) - from.start);
  const hi = from.len - Math.min(from.len, Math.max(MIN_LEN, 2 * ovOut));
  let d = round(Math.max(lo, Math.min(hi, dt)));
  if (ovIn) {
    if (d < ovIn && d > ovIn - MIN_TRANS) d = ovIn <= hi ? ovIn : round(ovIn - MIN_TRANS);
    before.trans = shorter(from.transIn, round(ovIn - d));
  }
  c.len = round(from.len - d);
  c.start = round(from.start + d);
  if (!image) c.in = round(from.in + d);
}

/** Small facts for the Edits list and Files. */
export function summary(doc) {
  const seen = new Set();
  const strip = [];
  for (const c of [...doc.video].sort((a, b) => a.start - b.start)) {
    const k = `${c.src.h}/${c.src.name}`;
    if (!seen.has(k) && strip.length < 4) { seen.add(k); strip.push(c.src); }
  }
  return { duration: layout(doc).total, clips: doc.video.length, hasMusic: doc.music.length > 0, strip };
}
