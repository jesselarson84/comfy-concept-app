// history-filter.js - batch 9: History search, filters and stats (pure, no DOM).
// Search: every word must appear somewhere in the entry - its prompt, model
// name, type, or its tags (genre, mood, palette, setting, lighting, medium),
// so "neon studio" finds a picture tagged neon + studio. Batch 13: plain color
// tags (an older tagger wrote them) are ignored everywhere - not searched, not shown.
// Filters: type (image / video / 3D / audio), model, date range, tags; batch 19: Favorites.
// Batch 36: Qwen's motion and camera tags (from watching the whole clip), and search by
// word root: "walking" finds "walks", and small words (a, the, of) are skipped.

export const TYPES = [
  { key: 'image', label: 'Images' }, { key: 'video', label: 'Video' },
  { key: '3d', label: '3D' }, { key: 'audio', label: 'Audio' },
];
export const DATES = [
  { key: 'today', label: 'Today' }, { key: 'yesterday', label: 'Yesterday' },
  { key: 'week', label: 'Last 7 days' }, { key: 'month', label: 'This month' },
];
export const TAG_GROUPS = ['genre', 'mood', 'palette', 'setting', 'lighting', 'medium', 'motion', 'camera'];
/** Batch 36: the groups Qwen only sets after watching a clip. */
export const CLIP_GROUPS = ['motion', 'camera'];

const STOP = new Set('a an the of in on at to and or with by for from is are it its this that'.split(' '));
/** Batch 36: a word's root, so walking / walks / walked all match walk. */
export function stem(w) {
  w = String(w || '').toLowerCase();
  if (w.length > 5 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  for (const x of ['ing', 'ed', 'es', 's']) {
    if (w.length - x.length >= 3 && w.endsWith(x) && !(x === 's' && w.endsWith('ss'))) {
      w = w.slice(0, -x.length);
      return x !== 's' && w.length > 3 && w.at(-1) === w.at(-2) ? w.slice(0, -1) : w; // running -> runn -> run
    }
  }
  return w;
}
/** The search's words: lower case, no small words. */
export const queryWords = (q) => String(q || '').toLowerCase().split(/[\s,]+/).filter((w) => w && !STOP.has(w));
const words = (t) => String(t || '').toLowerCase().split(/[^a-z0-9']+/).filter(Boolean);

/** Batch 36: [{ t, hit }] pieces of a text, hit = a search word (by root) - for highlighting a caption. */
export function highlight(text, q) {
  const want = new Set(queryWords(q).map(stem));
  if (!want.size) return [{ t: String(text || ''), hit: false }];
  return String(text || '').split(/([A-Za-z0-9']+)/).filter((t) => t !== '').map((t) => ({ t, hit: /[A-Za-z0-9]/.test(t) && want.has(stem(t)) }));
}

/** image | video | 3d | audio | file for a History entry. */
export const entryType = (e) => (e.images?.length ? 'image' : typeOf(e.files?.[0]));
/** Every type in an entry: a textured 3D model with its map pictures is both 3D and image. */
export const entryTypes = (e) => [...new Set([...(e.images?.length ? ['image'] : []), ...(e.files || []).map(typeOf)])];
function typeOf(f) {
  if (!f) return 'file';
  if (f.kind) return f.kind;
  const n = String(f.filename || '').toLowerCase();
  if (/\.(glb|gltf|obj|ply|stl)$/.test(n)) return '3d';
  if (/\.(mp4|webm|mov|mkv|gif)$/.test(n)) return 'video';
  if (/\.(wav|mp3|flac|ogg|m4a|opus)$/.test(n)) return 'audio';
  return 'file';
}

/** Every tag of an entry, flat. */
export const entryTags = (e) => (e.tags ? TAG_GROUPS.flatMap((g) => e.tags[g] || []) : []);

const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** [from, to) in ms for a date filter ({ key } or { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' }). */
export function dateRange(f, now = new Date()) {
  if (!f) return null;
  const today = dayStart(now), DAY = 864e5;
  if (f.key === 'today') return [today, Infinity];
  if (f.key === 'yesterday') return [today - DAY, today];
  if (f.key === 'week') return [today - 6 * DAY, Infinity];
  if (f.key === 'month') return [new Date(now.getFullYear(), now.getMonth(), 1).getTime(), Infinity];
  const parse = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : null; };
  const from = parse(f.from), to = parse(f.to);
  if (from === null && to === null) return null;
  return [from ?? -Infinity, to === null ? Infinity : to + DAY];
}

/** Search words of an entry (lower case). labelOf(workflowId) -> the model's name. */
export function haystack(e, labelOf = () => '') {
  const types = entryTypes(e);
  // batch 23: the tagger's one-line caption is searched too ("red car", "night")
  return [e.title || e.autoTitle, e.prompt, e.negative, labelOf(e.workflow), e.workflow, ...types.map((x) => TYPES.find((t) => t.key === x)?.label), ...types, ...entryTags(e), e.tags?.caption].filter(Boolean).join(' ').toLowerCase();
}

/**
 * Does an entry pass?  f = { q, types: Set, models: Set, date, tags: Set, fav }
 * (empty sets / missing = no filter).
 */
export function matches(e, f = {}, { labelOf, now } = {}) {
  if (f.fav && !e.favorite) return false;
  if (f.types?.size && !entryTypes(e).some((t) => f.types.has(t))) return false;
  if (f.models?.size && !f.models.has(e.workflow)) return false;
  const r = dateRange(f.date, now);
  if (r && !(e.createdAt >= r[0] && e.createdAt < r[1])) return false;
  if (f.tags?.size) { const t = new Set(entryTags(e)); for (const x of f.tags) if (!t.has(x)) return false; }
  const q = queryWords(f.q);
  if (q.length) {
    const hay = haystack(e, labelOf), roots = new Set(words(hay).map(stem));
    if (!q.every((w) => hay.includes(w) || roots.has(stem(w)))) return false;
  }
  return true;
}

export const isFiltering = (f = {}) => !!(String(f.q || '').trim() || f.fav || f.types?.size || f.models?.size || f.date || f.tags?.size);

/** Batch 19: how many filters are on (the number on the search box's filter button; the search text is not one). */
export const filterCount = (f = {}) => (f.fav ? 1 : 0) + (f.types?.size || 0) + (f.models?.size || 0) + (f.date ? 1 : 0) + (f.tags?.size || 0);

/** Batch 19: the stats' period toggle - entries made today / this month. */
export function inPeriod(e, period, now = new Date()) {
  const from = period === 'today' ? dayStart(now) : new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  return e.createdAt >= from;
}

/** Counts for the stats strip: total, by type, today, this month, top models, top tags. */
export function statsOf(entries, { now = new Date(), labelOf = (id) => id } = {}) {
  const today = dayStart(now), month = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const byType = {}, models = new Map(), tags = new Map(), groupOf = new Map(), firstSeen = new Map(), madeBy = new Map();
  let todayN = 0, monthN = 0;
  for (const e of entries) {
    // Batch 12: each tag's kind (genre, mood, ...) and when each model was first used (its color).
    for (const g of TAG_GROUPS) for (const t of e.tags?.[g] || []) if (!groupOf.has(t)) groupOf.set(t, g);
    if (e.workflow) firstSeen.set(e.workflow, Math.min(firstSeen.get(e.workflow) ?? Infinity, e.createdAt || 0));
    const t = entryType(e);
    for (const x of entryTypes(e)) byType[x] = (byType[x] || 0) + 1;
    if (e.createdAt >= today) todayN++;
    if (e.createdAt >= month) monthN++;
    if (e.workflow) {
      const k = e.workflow; models.set(k, (models.get(k) || 0) + 1);
      if (!madeBy.has(k)) madeBy.set(k, {});
      madeBy.get(k)[t] = (madeBy.get(k)[t] || 0) + 1;
    }
    for (const g of new Set(entryTags(e))) tags.set(g, (tags.get(g) || 0) + 1); // a tag in two groups counts once
  }
  const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n);
  // A model keeps its color slot: the order models were first used in, not their rank.
  const slot = new Map([...firstSeen.entries()].sort((a, b) => a[1] - b[1] || String(a[0]).localeCompare(String(b[0]))).map(([id], i) => [id, i]));
  // Batch 19: the type a model makes (its most common output), for its bar color.
  const makes = (id) => Object.entries(madeBy.get(id) || {}).sort((a, b) => b[1] - a[1])[0]?.[0] || 'image';
  return {
    total: entries.length, byType, today: todayN, month: monthN,
    models: top(models, 5).map(([id, n]) => ({ id, label: labelOf(id) || id, n, slot: slot.get(id) ?? 0, type: makes(id) })),
    allModels: top(models, 99).map(([id, n]) => ({ id, label: labelOf(id) || id, n, slot: slot.get(id) ?? 0, type: makes(id) })),
    tags: top(tags, 200).map(([tag, n]) => ({ tag, n, group: groupOf.get(tag) || null })),
  };
}

/** "3:04 PM" */
export const timeLabel = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

// ---- colors (Files stats) ------------------------------------------------------
// Batch 19 (mockup v2): one color per type; the Top models bars take the color of
// the type the model makes. Text never takes these colors. (Batch 19 also dropped
// the per-model colors and the tag-kind dots.)
export const TYPE_COLORS = { image: '#0b8ce9', '3d': '#8F939C', video: '#9B7CF0', audio: '#E6A33A' };
/** The key's order: Images, 3D, Video, Audio. */
export const TYPE_KEY = ['image', '3d', 'video', 'audio'];

/**
 * Batch 43: is `next` the same search as `prev` (so the groups the user closed in it stay closed)?
 * Same Favorites / types / models / date / tags, and search text that only grew or shrank from the
 * same start (typing on, or a backspace). Anything else is a new search: every group opens again.
 */
export function sameSearch(prev, next) {
  if (!prev || !next) return false;
  const set = (a, b) => (a?.size || 0) === (b?.size || 0) && [...(a || [])].every((x) => b.has(x));
  const date = (a, b) => (a?.key || '') === (b?.key || '') && (a?.from || '') === (b?.from || '') && (a?.to || '') === (b?.to || '');
  if (!!prev.fav !== !!next.fav || !set(prev.types, next.types) || !set(prev.models, next.models) || !set(prev.tags, next.tags) || !date(prev.date, next.date)) return false;
  const p = String(prev.q || '').trim().toLowerCase(), n = String(next.q || '').trim().toLowerCase();
  return !p || !n ? p === n : n.startsWith(p) || p.startsWith(n);
}
