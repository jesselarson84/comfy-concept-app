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

/** Where a build stands: { who: 'pc' | 'you', label, fraction } for its thin bar in the list. */
export function progressOf(b) {
  const at = Math.max(0, STEPS.indexOf(b.step));
  if (b.job) return { who: 'pc', label: b.job.state === 'waiting' ? 'Waiting for the PC' : 'The PC is working', fraction: Math.min(0.97, (at + 0.2 + 0.6 * (b.job.frac || 0)) / 5) };
  if (b.error) return { who: 'you', label: 'Needs a look', fraction: (at + 0.2) / 5 };
  if (b.step === 'model') return { who: 'you', label: 'Model ready', fraction: 1 };
  const label = { item: 'Pick the item', whole: 'Check the whole item', views: 'Check the views', blender: 'Ready to build' }[b.step] || '';
  return { who: 'you', label, fraction: (at + 0.6) / 5 };
}
