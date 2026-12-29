// notion-rows.js - COMFY-631: a Notion list as things to make (pure; shared by the PC, the pages and the tests).
// -----------------------------------------------------------------------------
// A list is any Notion table with one row per asset. Column names may be anything:
//   guessMatch(columns)          which column is the name, the description, the kind ...
//   guessKind(value)             "Prop" -> a picture, then a 3D model from it
//   rowOf(raw, match, kinds)     one row, ready for the checklist
//   stepsFor(kind, ...)          the presets that make it, in order
// No Notion, no network and no page in here.
// -----------------------------------------------------------------------------
import { RATIOS, aspectKey } from './aspect.js';

/** The app's fields a Notion column can fill. [key, label, needed] */
export const FIELDS = [
  ['name', 'Name', true], ['what', 'What to make', true], ['kind', 'Kind'], ['count', 'How many'],
  ['size', 'Size or length'], ['ref', 'Reference'], ['status', 'Status'], ['file', 'File name'],
];
export const RESULT_COLUMN = 'Comfy';
export const MAX_COUNT = 12;

const TEXTY = ['rich_text', 'title', 'select', 'multi_select', 'status', 'formula', 'number', 'url', 'unique_id'];
const RULES = {
  name: { types: ['title'], re: [/^(name|asset|title|item)$/i] },
  what: { types: ['rich_text', 'title', 'formula'], re: [/^(description|prompt|what to make|look|looks)$/i, /descri|prompt|visual|appearance/i, /^(notes?|details?|brief)$/i, /note|detail|brief|spec/i] },
  kind: { types: ['select', 'multi_select', 'status', 'rich_text', 'formula'], re: [/^(type|kind|preset)$/i, /\b(type|kind|category|preset)\b/i] },
  count: { types: ['number', 'rich_text', 'select', 'formula'], re: [/^(how many|qty|quantity|count|amount|variations|versions)$/i, /quantity|how many|variations/i] },
  size: { types: ['rich_text', 'select', 'number', 'formula'], re: [/^(size|format|length|duration|aspect|ratio|size or length)$/i, /aspect|duration|length/i] },
  ref: { types: ['files', 'url'], re: [/^(ref|refs|reference|references|reference pictures?)$/i, /refer|image|picture|photo/i] },
  status: { types: ['status', 'select', 'rich_text', 'checkbox'], re: [/^(status|progress|state|stage)$/i, /status|progress/i] },
  file: { types: ['rich_text', 'unique_id', 'formula'], re: [/^(asset id|file ?name|id|asset ?name|slug)$/i, /\b(asset|file)[ _-]?(id|name)\b/i] },
};

/** columns: [{ name, type }] -> { name: 'Asset', what: 'Notes', ... } ('' = nothing fits). A column is used once. */
export function guessMatch(columns) {
  const out = {}, used = new Set([RESULT_COLUMN]);
  for (const [key] of FIELDS) {
    const { types, re } = RULES[key];
    const free = columns.filter((c) => !used.has(c.name) && types.includes(c.type));
    let hit = null;
    for (const r of re) { hit = free.find((c) => r.test(c.name.trim())); if (hit) break; }
    if (!hit && key === 'name') hit = free[0];
    out[key] = hit?.name || '';
    if (hit) used.add(hit.name);
  }
  return out;
}
/** The columns a field's dropdown offers. */
export const columnsFor = (key, columns) => columns.filter((c) => c.name !== RESULT_COLUMN && (key === 'name' ? TEXTY.includes(c.type) : RULES[key].types.includes(c.type)));
/** Notes hold more than the look (story, decisions): Claude writes the description from them, they are never used as they are. */
export const needsWriter = (column) => /note|detail|comment|brief|spec|remark|info/i.test(String(column || ''));

// ---- kinds ---------------------------------------------------------------------------
/** What a row can make: [key, label, icon, section]. */
export const KINDS = [
  ['picture', 'Picture', 'i-image', 'image'], ['model', 'Picture, then 3D model', 'i-box', 'd3'],
  ['texture', 'Seamless texture, then maps', 'i-blocks', 'image'], ['sound', 'Sound effect', 'i-volume-2', 'music'], ['song', 'Song', 'i-music', 'music'],
  ['none', 'Nothing (leave out)', 'i-x', 'image'],
];
export const kindLabel = (k) => KINDS.find((x) => x[0] === k)?.[1] || '';
export const isKind = (k) => KINDS.some((x) => x[0] === k);

/** "Prop" -> 'model'; '' when the word says nothing. */
export function guessKind(value) {
  const s = String(value || '').toLowerCase();
  if (!s.trim()) return '';
  if (/\b(vo|voice|dialog(ue)?|spoken|narration|line)\b/.test(s)) return 'none';
  if (/\b(sounds?|sfx|audio|ambien(ce|t)|foley|noise)\b/.test(s)) return 'sound';
  if (/\b(music|songs?|theme|track|score|soundtrack)\b/.test(s)) return 'song';
  if (/\b(texture|material|surface|tileable|tiling|seamless|pbr)s?\b/.test(s)) return 'texture';
  if (/\b(concept|picture|image|illustration|art|artwork|poster|photo|background|icon|sticker|decal|logo|2d|portrait|painting|screen)s?\b/.test(s)) return 'picture';
  if (/\b(prop|3d|model|mesh|asset|vehicle|weapon|character|furniture|object|set[- ]?piece|building|item)s?\b/.test(s)) return 'model';
  return '';
}

// ---- values --------------------------------------------------------------------------
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
/** "Cut" rows start unticked. Only the Status decides, or a note that starts with CUT. */
export const isCut = (status, text) => /^(cut|dropped|removed|cancell?ed|scrapped)\b/i.test(clean(status)) || /^CUT\b/.test(clean(text));
export const isFlagged = (status, text) => /\bflag(ged)?\b/i.test(clean(status)) || /\bflagged\b/i.test(clean(text)) || /\bFLAG\b/.test(clean(text));

/** "0:10" / "10 s" / "2 min" / 10 -> seconds, or null. */
export function secondsOf(v) {
  const s = clean(v).toLowerCase();
  let m = /^(\d+):(\d{2})$/.exec(s); if (m) return Number(m[1]) * 60 + Number(m[2]) || null;
  m = /^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?)$/.exec(s); if (m) return Number(m[1]) * 60;
  m = /^(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?)?$/.exec(s); return m && Number(m[1]) > 0 ? Number(m[1]) : null;
}
/** "16:9" / "1024x1024" / "portrait" -> a shape of the ratio grid, or null (also for real-world sizes like "2.2 m x 0.8 m"). */
export function shapeOf(v) {
  const s = clean(v).toLowerCase();
  if (/^(square|portrait|landscape)$/.test(s)) return { square: '1:1', portrait: '3:2-portrait', landscape: '3:2-landscape' }[s];
  const m = /^(\d+)\s*[:x×]\s*(\d+)(?:\s*(?:px|pixels))?(?:\s*(portrait|landscape))?$/.exec(s);
  if (!m) return null;
  const w = Number(m[1]), h = Number(m[2]);
  if (!w || !h) return null;
  const big = Math.max(w, h), small = Math.min(w, h);
  const ratio = Object.keys(RATIOS).find((k) => { const [a, b] = RATIOS[k]; return Math.abs(big / small - a / b) < 0.02; });
  return ratio ? aspectKey({ ratio, orient: m[3] || (h > w ? 'portrait' : 'landscape') }) : null;
}
export const clockOf = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
export const countOf = (v) => { const n = Math.round(Number(String(v ?? '').replace(/[^\d.]/g, ''))); return n >= 1 ? Math.min(MAX_COUNT, n) : 1; };

/** "Flight Rack #4" -> "flight_rack_4": the results' file name. */
export const fileNameOf = (s) => clean(s).normalize('NFKD').replace(/[^\w\s.-]/g, '').trim().replace(/[\s.-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 60) || 'asset';

/**
 * One row of the checklist.
 * raw: { id, url, values: { column: text }, refs: { column: [{ name, url }] } }
 * saved: what was changed in the app for this row (data/notion-lists.json).
 */
export function rowOf(raw, { match, kinds = {}, writer = false }, saved = {}) {
  const val = (key) => (match[key] ? raw.values[match[key]] || '' : '');
  const notes = clean(val('what')), status = clean(val('status')), type = clean(val('kind'));
  const written = saved.what !== undefined && (!saved.auto || saved.from === notes); // written from notes that changed since: written again
  const what = written ? saved.what : writer ? '' : notes;
  const kind = saved.kind || (type ? kinds[type] || guessKind(type) : '') || '';
  const pic = (match.ref && raw.refs?.[match.ref]?.[0]) || null;
  const size = saved.size !== undefined ? saved.size : clean(val('size'));
  const result = clean(raw.values[RESULT_COLUMN]);
  const cut = isCut(status, val('what'));
  const done = /^done$/i.test(result);
  return {
    id: raw.id, url: raw.url, name: clean(val('name')) || 'No name', notes: writer ? notes : undefined, what, by: written ? saved.auto || 'you' : undefined,
    kind, type, count: saved.count || countOf(val('count')), size, file: fileNameOf(val('file') || val('name')),
    ref: saved.ref === null ? null : saved.ref ? { own: saved.ref } : pic ? { name: pic.name } : null, hadRef: !!pic,
    steps: saved.steps, status, result, done, cut, flagged: !cut && isFlagged(status, val('what')),
    on: saved.skip === undefined ? !cut && !done && kind !== 'none' : !saved.skip,
  };
}

// ---- steps ---------------------------------------------------------------------------
const PICKS = {
  t2i: ['ai:qwen-2512-t2i', 'ai:z-image-turbo', 'ai:flux3-klein-t2i'], edit: ['ai:flux3-klein-edit', 'ai:qwen-edit-2511'],
  d3: ['ai:pixal3d-trellis2', 'ai:hunyuan3d-21'], seamless: ['ai:wf-make-seamless'], maps: ['ai:wf-pbr-tatami', 'ai:wf-pbr-maps'],
  sound: ['ai:sa3-small-sfx'], song: ['ai:ace-step-15', 'ai:minimax-music-3', 'ai:sa3-medium-music', 'ai:sa3-small-music'],
};
/** What a step does: [label for the panel, in "Picture, then ..." words]. */
export const STEP_NAMES = { t2i: 'Picture', edit: 'Picture', d3: '3D model from that picture', seamless: 'Seamless texture', maps: 'Texture maps', sound: 'Sound effect', song: 'Song', more: 'Next step' };
export const STEP_ICONS = { t2i: 'i-image', edit: 'i-image', d3: 'i-box', seamless: 'i-blocks', maps: 'i-layers', sound: 'i-volume-2', song: 'i-music', more: 'i-image' };
const usable = (w) => !!w?.ok && !!w.workflow && w.availability?.status !== 'unavailable';
const slots = (w) => (w?.controls?.images?.length || 0);
/** Presets a row can use as they are: no painted mask, no marked corners, no video or sound to pick. */
const plain = (w) => usable(w) && !w.ai?.mask && !(w.ai?.inputs || []).some((x) => !x.optional) && slots(w) - (w.ai?.optional || []).length <= 1;

/** Which presets fit a role: [[id, label]]. */
export function presetsFor(role, workflows) {
  const fits = {
    t2i: (w) => w.ai?.output === 'image' && slots(w) === 0 && !!w.controls?.prompt?.length,
    edit: (w) => w.ai?.output === 'image' && slots(w) > 0 && !!w.controls?.prompt?.length && w.subgroup === 'Image Edit',
    d3: (w) => w.ai?.output === '3d' && slots(w) > 0,
    seamless: (w) => PICKS.seamless.includes(w.id), maps: (w) => PICKS.maps.includes(w.id),
    sound: (w) => w.ai?.output === 'audio' && w.subgroup === 'Sound Effects', song: (w) => w.ai?.output === 'audio' && w.subgroup === 'Music' && slots(w) === 0,
    more: (w) => slots(w) > 0 && (w.ai?.output === 'image' || w.ai?.output === '3d'),
  }[role] || (() => false);
  const order = PICKS[role] || [];
  const rank = (w) => { const i = order.indexOf(w.id); return i < 0 ? 99 : i; };
  return (workflows || []).filter((w) => plain(w) && fits(w)).sort((a, b) => rank(a) - rank(b));
}
export const ROLES = { picture: ['t2i'], model: ['t2i', 'd3'], texture: ['t2i', 'seamless', 'maps'], sound: ['sound'], song: ['song'], none: [] };
/** What kind of file a step's preset leaves for the next one ('image' can go on). */
export const goesOn = (steps, workflows) => { const w = workflows.find((x) => x.id === steps.at(-1)?.preset); return !steps.length || (w?.ai?.output === 'image' && steps.at(-1).role !== 'maps'); };

/** [{ role, preset }] for a row; preset is null where nothing installed fits. picked: the picture preset Claude chose. */
export function stepsFor(row, workflows, picked = null) {
  if (row.steps?.length) return row.steps.map((s) => ({ role: s.role, preset: (workflows || []).some((w) => w.id === s.preset && plain(w)) ? s.preset : presetsFor(s.role, workflows)[0]?.id || null }));
  return (ROLES[row.kind] || []).map((r) => {
    const role = r === 't2i' && row.ref ? 'edit' : r, list = presetsFor(role, workflows);
    return { role, preset: (role === 't2i' && list.find((w) => w.id === picked)?.id) || list[0]?.id || null };
  });
}
/** How many jobs the ticked rows are. */
export const runsOf = (rows) => rows.filter((r) => r.on).reduce((n, r) => n + r.count * r.plan.length, 0);
/** Can this row run? '' or what is missing. */
export function problemOf(row) {
  if (!row.kind || row.kind === 'none') return 'Pick what it makes';
  if (!row.what) return 'No description';
  if (!row.plan.length || row.plan.some((s) => !s.preset)) return 'A preset for this is not installed';
  return '';
}

/** The words a picture step gets on top of the description. */
export const EXTRA = {
  model: 'One object by itself, the whole object in view, three-quarter view, on a plain light gray background, soft even light.',
  texture: 'A flat surface texture seen straight on, filling the whole picture, even light, no objects, no borders.',
};
export function promptOf(row, role, style) {
  const base = clean(row.what).replace(/[.,;\s]+$/, '');
  if (['sound', 'song'].includes(role)) return base;
  if (role === 'seamless') return base;
  if (['d3', 'maps'].includes(role)) return '';
  const look = clean(style).replace(/[.\s]+$/, '');
  return [`${base}.`, EXTRA[row.kind] || '', look ? `Style: ${look}.` : ''].filter(Boolean).join(' ');
}

/** "https://app.notion.com/p/…", "https://www.notion.so/x/Title-<32 hex>?v=…" -> the id with dashes, or null. */
export function idFromLink(link) {
  const s = String(link || '').trim();
  const bare = /^[0-9a-f]{8}-?(?:[0-9a-f]{4}-?){3}[0-9a-f]{12}$/i.test(s) ? s : null;
  let path = null;
  if (!bare) { try { const u = new URL(s); if (u.protocol === 'https:' && /(^|\.)(notion\.(so|com|site))$/i.test(u.hostname)) path = u.pathname; } catch { return null; } }
  const m = [...String(bare || path || '').replace(/-/g, '').matchAll(/[0-9a-f]{32}(?![0-9a-f])/gi)].at(-1)?.[0]?.toLowerCase();
  return m ? dashed(m) : null;
}
export const dashed = (id) => String(id).replace(/-/g, '').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

/** The style line: "Style: ..." near the top of the page, as plain text. */
export function styleLine(markdown) {
  for (const line of String(markdown || '').split('\n').slice(0, 60)) {
    const m = /^\W*(?:<[^>]+>\W*)*style\W*?:\W*(.+)$/i.exec(line.replace(/\\([\\*_~`$[\]<>{}|^])/g, '$1'));
    if (m) return clean(m[1].replace(/<[^>]+>/g, '').replace(/\*\*|__/g, '')).slice(0, 600);
  }
  return '';
}
/** The "Art style" page under a page, from its Markdown -> its id, or null. */
export function stylePage(markdown) {
  for (const m of String(markdown || '').matchAll(/<page url="([^"]+)"[^>]*>\s*([^<]*?)\s*<\/page>/g)) if (/\b(art|visual)[ -]?(style|direction)\b|\bstyle (guide|sheet)\b|^style$/i.test(m[2])) { const id = idFromLink(m[1]); if (id) return id; }
  return null;
}

// ---- the info card -------------------------------------------------------------------
export const AI_INSTRUCTIONS = `Build me an asset list in Notion that my Comfy app can read.

Ask me first what the project is, what assets I need, and which Notion page the list goes in.

1. Make one table (a Notion database) on that page. One row per asset.
2. Add these columns:
   - Name (title): short and different for every row.
   - Description (text): only what it looks or sounds like. Shape, material, color, wear, light. No story, no plans, no questions.
   - Type (select): Picture, 3D model, Texture, Sound or Song. A 3D model is made from a picture first, so describe the object by itself.
   - Size (text): a shape like 1:1 or 16:9 for pictures, a length like 0:10 for sounds and songs. Blank is fine.
   - How many (number): how many versions to make. Blank means 1.
   - Reference (files): leave it empty. I add pictures myself.
3. Above the table, write one line that starts with "Style:" and says the look all the assets share.
4. Do not add a column called Comfy. The app adds it and writes the results there.

Write every description so it works without reading the other rows. When you finish, give me the link to the page.`;
