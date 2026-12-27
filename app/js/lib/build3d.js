// build3d.js - COMFY-617: what the 3D builds screen (ui/builds3d.js) and the server (server/builds3d.js) agree on.
// -----------------------------------------------------------------------------
// A 3D build turns ONE item of a picture into a Blender model, in five steps:
//   item     the picture, a box around the item, what it is, its real height
//   whole    the item cut out, with its hidden parts filled in (checked by the person)
//   views    six level, flat views at one size: front, back, left, right, top, bottom
//   blender  Claude Opus 5.6 builds it from the views and the picture, on the PC
//   model    the finished model: look at it, ask for a change, export it to Google Drive
// -----------------------------------------------------------------------------
export const STEPS = ['item', 'whole', 'views', 'blender', 'model'];
export const STEP_NAMES = { item: 'Item', whole: 'Whole item', views: 'Views', blender: 'Blender', model: 'Model' };
export const VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom'];
export const VIEW_NAMES = { front: 'Front', back: 'Back', left: 'Left', right: 'Right', top: 'Top', bottom: 'Bottom' };
export const MAX_ROUNDS = 5;
/** What a finished model can be exported as (server/builds3d.js: model.<id>). */
export const FORMATS = [
  { id: 'blend', label: 'Blender', about: 'Separate parts in quads, ready to edit' },
  { id: 'glb', label: 'GLB', about: 'For the web, Unreal and Unity (always triangles)' },
  { id: 'fbx', label: 'FBX', about: 'For Maya, 3ds Max and game engines, in quads' },
];
/** Usual time and cost of the Blender step, measured on three items (COMFY-617). */
export const USUAL = { minutes: '5 to 12 minutes', cost: '$1.50 to $4 of API credit' };

const text = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** A box in fractions of the picture, kept inside it and at least 3 % wide and high. null: no box. */
export function cleanBox(b) {
  if (!b || typeof b !== 'object') return null;
  let [x, y, w, h] = [b.x, b.y, b.w, b.h].map(Number);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  if (w < 0) { x += w; w = -w; }
  if (h < 0) { y += h; h = -h; }
  const x2 = Math.min(1, x + w), y2 = Math.min(1, y + h);
  x = Math.max(0, x); y = Math.max(0, y); w = x2 - x; h = y2 - y;
  if (w < 0.03 || h < 0.03) return null;
  const r = (v) => Math.round(v * 1e4) / 1e4;
  return { x: r(x), y: r(y), w: r(w), h: r(h) };
}

/** { value, unit } -> metres between 1 mm and 1 km, or null (not known). */
export function heightMetres(h) {
  const v = Number(String(h?.value ?? '').replace(',', '.'));
  if (!Number.isFinite(v) || v <= 0) return null;
  const m = h.unit === 'm' ? v : v / 100;
  return m >= 0.001 && m <= 1000 ? m : null;
}
/** 1.1 -> "110 cm", 12.5 -> "12.5 m". */
export function heightText(m) {
  if (!m) return '';
  return m < 3 ? `${Number((m * 100).toFixed(1))} cm` : `${Number(m.toFixed(2))} m`;
}

/** "Carved wooden armchair, green leather" -> "Carved wooden armchair". */
export function nameOf(what) {
  const s = text(what, 120).split(/[,.;(]/)[0].trim().split(' ').slice(0, 5).join(' ');
  return s ? s[0].toUpperCase() + s.slice(1) : 'New 3D build';
}
/** The fields a person may set, checked. */
export function cleanFields(p = {}) {
  const what = text(p.what, 120), unit = p.height?.unit === 'm' ? 'm' : 'cm';
  const height = heightMetres(p.height) ? { value: String(p.height.value).replace(',', '.').trim(), unit } : null;
  return { what, name: text(p.name, 60) || nameOf(what), note: text(p.note, 300), height };
}

export const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const money = (usd) => `$${(Number(usd) || 0).toFixed(2)}`;

/** How long the parts of the Blender step take, in seconds, until this PC has finished builds to go by: writing the first script, one run in
 *  Blender, one look at it with the corrections, and how many rounds Claude needs. A change to a finished model is shorter. */
export const TIMES = { build: { write: 190, blender: 8, compare: 40, rounds: 3.5 }, change: { write: 30, blender: 8, compare: 20, rounds: 1.5 } };

/** The usual times and those of earlier builds ([{ write, blender, compare, rounds }]) together: the more builds, the more they count. */
export function timesOf(usual, earlier = []) {
  const all = [usual, ...earlier.slice(-10)];
  return Object.fromEntries(Object.keys(usual).map((k) => [k, all.reduce((n, t) => n + t[k], 0) / all.length]));
}

/** What one build took: marks is [[phase, ms], ...], the moment each phase began. Phase 0 is writing the script, 1 and 2 are round 1 in Blender
 *  and Claude's look at it, 3 and 4 round 2, and so on. null: it never got to a round. */
export function timesFrom(marks, end) {
  const took = marks.map(([p, at], i) => [p, ((marks[i + 1]?.[1] ?? end) - at) / 1000]);
  const mean = (a) => a.reduce((n, [, s]) => n + s, 0) / a.length, runs = took.filter(([p]) => p % 2), looks = took.filter(([p]) => p && p % 2 === 0);
  return runs.length && looks.length && took[0][0] === 0 ? { write: took[0][1], blender: mean(runs), compare: mean(looks), rounds: looks.length } : null;
}

/** How far a Blender step is: { fraction, left (seconds) }. It moves on with the clock inside a phase, but never past the end of it, and never back:
 *  how many rounds Claude needs is only known when it stops. The time left never goes up either: job.leftMax is what it said when this phase began,
 *  so one more round than usual holds it still. */
export function buildAt(job, now) {
  const t = job?.times;
  if (!t || job.state === 'waiting') return { fraction: job?.frac || 0, left: null };
  const phase = job.phase || 0, spent = Math.max(0, now - (job.phaseAt ?? job.startedAt ?? now)) / 1000, one = t.blender + t.compare;
  const usual = (p) => (p === 0 ? t.write : p % 2 ? t.blender : t.compare);
  /** from the start of phase p to the end of the build */
  const toGo = (p) => (p === 0 ? t.write + t.rounds * one : (p % 2 ? one : t.compare) + Math.max(0, t.rounds - Math.ceil(p / 2)) * one);
  let at = 0;
  const share = (p) => (1 - at) * Math.min(Math.ceil(p / 2) >= job.maxRounds ? 0.95 : 0.7, usual(p) / toGo(p));
  for (let p = 0; p < phase; p++) at += share(p);
  const x = spent / usual(phase), done = x < 0.8 ? x : 1 - 0.2 * Math.exp((0.8 - x) / 0.4); // slower and slower when it takes longer than usual
  return { fraction: Math.max(job.frac || 0, Math.min(0.97, at + share(phase) * done)), left: Math.min(job.leftMax ?? Infinity, toGo(phase) - usual(phase) * done) };
}
/** "about 4 min left" */
export const leftText = (s) => (s === null ? '' : s < 50 ? 'less than a minute left' : `about ${Math.max(1, Math.round(s / 60))} min left`);

/** Where a build stands: { who: 'pc' | 'you', label, fraction } for its thin bar in the list. */
export function progressOf(b, now = Date.now()) {
  const at = Math.max(0, STEPS.indexOf(b.step));
  if (b.job) return { who: 'pc', label: b.job.state === 'waiting' ? 'Waiting for the PC' : 'The PC is working', fraction: Math.min(0.97, (at + 0.2 + 0.6 * buildAt(b.job, now).fraction) / 5) };
  if (b.error) return { who: 'you', label: 'Needs a look', fraction: (at + 0.2) / 5 };
  if (b.step === 'model') return { who: 'you', label: 'Model ready', fraction: 1 };
  const label = { item: 'Pick the item', whole: 'Check the whole item', views: 'Check the views', blender: 'Ready to build' }[b.step] || '';
  return { who: 'you', label, fraction: (at + 0.6) / 5 };
}
