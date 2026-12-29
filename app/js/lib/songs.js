// songs.js - the Music pages' view of Files: every audio result as a song with a name, a
// length and a play count, the playlists they fall into, and what Home shows. No DOM here.
import { AUDIO_EXT } from './outputs.js';
import { songLength, isInstrumental } from './retake.js';

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const words = (s, n) => String(s || '').trim().split(/\s+/).filter(Boolean).slice(0, n).join(' ');

const LONGEST = 80;
/** A song's name as it is kept: one line, at most 80 characters. */
export const cleanTitle = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, LONGEST);
/** The names of n songs made in one go: "Upbeat Rock", "Upbeat Rock 2", "Upbeat Rock 3" ('' stays ''). */
export function titlesFor(name, n) {
  const t = cleanTitle(name);
  return Array.from({ length: n }, (_, i) => (t && i ? `${t.slice(0, LONGEST - String(i + 1).length - 1).trimEnd()} ${i + 1}` : t));
}
/** Does this preset make songs (not voices or sound effects)? Those have a name box on the form, and Qwen names what is left blank. */
export const makesSongs = (w) => !!w && ((w.group === 'Audio' && w.subgroup === 'Music') || (w.group === 'Sound' && /\bmusic\b/i.test(w.label || '')));
/** The same for a History entry. One made straight in ComfyUI ("desktop:<model>") has no preset, so its model tells. */
const SONG_MODEL = /^desktop:(ace[_-]?step|ace[_-]?music|minimax[_-]?music|stable_audio_3_(medium|small_music))/i;
export const isSongEntry = (e, presetOf = () => null) => SONG_MODEL.test(e?.workflow || '') || makesSongs(presetOf(e?.workflow));

/**
 * A song's name: the one it was given (entry.title), else the one Qwen wrote for it (entry.autoTitle,
 * server/covers.js), else its first sung line, else the
 * start of its prompt (for a song made straight in ComfyUI: the lyrics and style tags saved
 * inside the file, f.saved), else its file name. Lyrics tags like [Verse] are not lines; an instrumental has none.
 */
export function titleOf(e, f) {
  if (e?.title || e?.autoTitle) return String(e.title || e.autoTitle);
  const lyric = String(e?.params?.lyrics || f?.saved?.lyrics || '').split(/\r?\n/).map((l) => l.replace(/\[[^\]]*\]/g, '').trim()).find((l) => /[\p{L}\p{N}]/u.test(l));
  if (lyric) return cap(words(lyric.replace(/[.,;:!?…"“”]+$/u, ''), 5));
  const first = String(e?.prompt || f?.saved?.tags || '').split(/[,.;\n]/).map((s) => s.trim()).find(Boolean);
  return first ? cap(words(first, 4)) : nameFromFile(f) || 'Untitled';
}

/** "acestep_song_00012_.mp3" -> "Acestep song 12": the last resort for a song the app knows nothing about. */
export function nameFromFile(f) {
  const base = String(f?.filename || '').replace(/\.[a-z0-9]+$/i, '').replace(/[_\-.]+/g, ' ').replace(/\b0+(\d)/g, '$1').replace(/\s+/g, ' ').trim();
  return base ? cap(base).slice(0, 60) : '';
}

/** The length to show: the file's real one, else the one the preset was asked for (ACE-Step), else null. */
export function lengthOf(e, f) {
  if (Number(f?.dur) > 0) return Number(f.dur);
  const p = e?.params;
  if (p && (Number(p.seconds) > 0 || typeof p.lyrics === 'string')) return songLength(p);
  return null;
}

/**
 * Every audio file of these History entries as a song, newest first.
 * labelOf(workflowId) names the preset ("ACE-Step 1.5 XL").
 */
export function songsOf(entries, { labelOf = () => '' } = {}) {
  const out = [];
  for (const e of entries || []) {
    const files = (e.files || []).filter((f) => AUDIO_EXT.test(f.filename || ''));
    files.forEach((f, i) => {
      const title = titleOf(e, f);
      out.push({
        key: `${e.id}:${f.subfolder || ''}/${f.filename}`, id: e.id, entry: e, file: f,
        title: files.length > 1 ? `${title} · ${i + 1}` : title,
        tags: e.other ? '' : String(e.prompt || f.saved?.tags || '').replace(/\s+/g, ' ').trim(),
        model: labelOf(e.workflow) || '', retake: !!e.retake,
        dur: lengthOf(e, f), favorite: !!e.favorite, plays: Number(f.plays) || 0, playedAt: Number(f.playedAt) || 0,
        project: e.project || null, at: Number(e.createdAt) || 0, cover: !!f.cover,
      });
    });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** What the players are handed with a song (the same fields Files passes). */
export const songMeta = (s) => ({ prompt: s.entry.prompt, seed: s.entry.seed, workflow: s.entry.workflow, legacyWorkflow: s.entry.legacyWorkflow, params: s.entry.params, steps: s.entry.steps,
  retake: s.entry.retake, tags: s.entry.tags || null, historyId: s.id, favorite: s.favorite, title: s.title, other: s.entry.other });

/** "36 min", "1 h 5 min", "48 sec". */
export function fmtTotal(sec) {
  const s = Math.round(Number(sec) || 0);
  if (s < 60) return `${s} sec`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}
export const countSongs = (n) => `${n} ${n === 1 ? 'song' : 'songs'}`;
const total = (list) => list.reduce((t, s) => t + (s.dur || 0), 0);

/**
 * The playlists the songs fall into: All songs, Favorites, one per project that has songs,
 * and Not in a project. projects: [{ id, name }]. Empty ones are left out, except All songs.
 */
export function playlistsOf(songs, projects = []) {
  const make = (key, name, kind, list, note) => ({ key, name, kind, note, songs: list, n: list.length, sec: total(list), cover: list.find((s) => s.cover) || null });
  const out = [make('all', 'All songs', 'Listen', songs, 'Every song, newest first')];
  const fav = songs.filter((s) => s.favorite);
  if (fav.length) out.push(make('fav', 'Favorites', 'Playlist', fav, 'Every song you starred'));
  for (const p of projects) {
    const list = songs.filter((s) => s.project === p.id);
    if (list.length) out.push(make(`p:${p.id}`, p.name, 'Project', list, 'Songs made in this project, newest first'));
  }
  const known = new Set(projects.map((p) => p.id));
  const loose = songs.filter((s) => !s.project || !known.has(s.project));
  if (loose.length && loose.length < songs.length) out.push(make('none', 'Not in a project', 'Playlist', loose, 'Songs made outside a project'));
  return out;
}

/** "Played today", "Played yesterday", "Played 4 days ago", "Played on Dec 3". */
export function playedAgo(at, now = Date.now()) {
  if (!at) return '';
  const day = (t) => { const d = new Date(t); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()); };
  const n = Math.round((day(now) - day(at)) / 864e5);
  if (n <= 0) return 'Played today';
  if (n === 1) return 'Played yesterday';
  if (n < 30) return `Played ${n} days ago`;
  return `Played on ${new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

/**
 * What Home shows. cards: the open project first (when it has songs), then the other
 * projects by their newest song, then Favorites; at most `cards`. jump: the songs played
 * last. Each list holds at most `rows` songs.
 */
export function homeOf(songs, projects = [], { current = null, cards = 3, rows = 4, now = Date.now() } = {}) {
  const lists = playlistsOf(songs, projects);
  const proj = lists.filter((l) => l.kind === 'Project').sort((a, b) => (b.key === `p:${current}`) - (a.key === `p:${current}`) || b.songs[0].at - a.songs[0].at);
  const fav = lists.find((l) => l.key === 'fav');
  const picked = [...proj.slice(0, fav ? cards - 1 : cards), ...(fav ? [fav] : [])];
  if (!picked.length && songs.length) picked.push(lists[0]);
  const played = songs.filter((s) => s.playedAt).sort((a, b) => b.playedAt - a.playedAt);
  return {
    cards: picked,
    jump: played.slice(0, rows).map((s) => ({ song: s, note: playedAgo(s.playedAt, now) })),
    newest: songs.slice(0, rows),
    favorites: songs.filter((s) => s.favorite).slice(0, rows),
    most: songs.filter((s) => s.plays > 0).sort((a, b) => b.plays - a.plays || b.playedAt - a.playedAt).slice(0, rows),
  };
}

/** Songs whose name, prompt or model has every word of q. */
export function searchSongs(songs, q) {
  const terms = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return songs;
  return songs.filter((s) => { const text = `${s.title} ${s.tags} ${s.model}`.toLowerCase(); return terms.every((t) => text.includes(t)); });
}

/**
 * The order a list plays in. shuffle: the start song first, the rest mixed (rand: 0..1).
 * Returns { list, index } with index = where the start song is.
 */
export function playOrder(songs, startKey, { shuffle = false, rand = Math.random } = {}) {
  const list = [...songs];
  let index = Math.max(0, list.findIndex((s) => s.key === startKey));
  if (!shuffle || list.length < 2) return { list, index };
  const [first] = list.splice(index, 1);
  for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
  return { list: [first, ...list], index: 0 };
}

/** The next place in the queue: +1 / -1; repeat 'all' wraps, 'one' stays, 'off' stops at the ends (-1). */
export function stepIndex(index, length, dir, repeat = 'off') {
  if (!length) return -1;
  if (repeat === 'one') return index;
  const n = index + dir;
  if (n >= 0 && n < length) return n;
  return repeat === 'all' ? (n + length) % length : -1;
}

/**
 * A song's words for the lyrics card: [{ head, lines }], a block per [Verse] / [Chorus] line or
 * empty line. An instrumental has none.
 */
export function lyricBlocks(text) {
  if (isInstrumental(text)) return [];
  const out = [];
  let b = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const m = /^\s*\[([^\]]*)\]\s*(.*)$/.exec(raw), line = (m ? m[2] : raw).trim();
    if (m) { b = { head: m[1].trim(), lines: [] }; out.push(b); }
    if (!line) { if (!m && b?.lines.length) b = null; continue; }
    if (!b) { b = { head: '', lines: [] }; out.push(b); }
    b.lines.push(line);
  }
  return out.filter((x) => x.lines.length);
}

/** A song's cover picture (the PC answers 204 when it has none). size: 'sm' (rows, the bar) or 'lg'. */
export function coverUrl(f, size = 'sm') {
  return `/api/cover?${new URLSearchParams({ filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output', size, v: f.v ?? '' })}`;
}
