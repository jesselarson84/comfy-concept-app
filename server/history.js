// history.js - generation history, stored on the PC in data/history.json.
// -----------------------------------------------------------------------------
// Only METADATA lives here (prompt, seed, preset, size, favourite, and the
// filename/subfolder/type that ComfyUI's /view needs). Image bytes stay in
// ComfyUI's output folder, so deleting this file never deletes images.
//
// Safe reads and writes (a locked or damaged file never empties History, one
// daily history.json.bak, many changes at once = a few writes): json-store.js.
//
// Sessions: an entry joins the latest session if it was made within
// sessionGapMinutes of that session's last entry; otherwise a new session
// starts. This is device-independent: phone and tablet share sessions.
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { migrateHistoryEntry } from '../app/js/lib/legacy-presets.js';
import { cleanTitle } from '../app/js/lib/songs.js';
import { JsonStore } from './json-store.js';

export class HistoryStore {
  constructor(dataDir, { sessionGapMinutes = 90 } = {}) {
    this.file = path.join(dataDir, 'history.json');
    this.gapMs = sessionGapMinutes * 60 * 1000;
    fs.mkdirSync(dataDir, { recursive: true });
    this.store = new JsonStore(this.file, {
      empty: () => ({ version: 1, sessions: [], entries: [] }), valid: (d) => Array.isArray(d?.entries) && Array.isArray(d?.sessions),
      onLoad: () => this.#changed(),
    });
    this.store.load();
  }

  get data() { return this.store.data; }
  /** history.json could not be read (yet): the list is empty but the file is not, so nothing may be cleaned up by it. */
  get locked() { return this.store.locked; }
  get writing() { return this.store.writing; }

  #changed() { try { this.onChange?.(); } catch {} } // posters.js: make the new results' thumbnails
  #save() { this.#changed(); return this.store.save(); }

  #sessionFor(now) {
    const last = this.data.sessions.findLast((s) => s.id !== 's_desktop'); // desktop runs have their own group (addExternal)
    if (last && now - last.lastAt <= this.gapMs) { last.lastAt = now; return last; }
    const s = { id: 's_' + crypto.randomUUID().slice(0, 8), startedAt: now, lastAt: now };
    this.data.sessions.push(s);
    return s;
  }

  // Batch 42: `origin` (desktop / schedule) lifts the "only inside the app's output folder" limit on delete,
  // so it is only honoured for server code that passes { trusted: true } (addExternal, the scheduler);
  // POST /api/history never does, so a client cannot mark its own entry "desktop".
  async add(input, { sessionId = null, trusted = false } = {}) {
    this.store.ensureWritable();
    const now = Number(input.createdAt) || Date.now();
    const pick = (k) => (input[k] === undefined ? undefined : input[k]);
    const e = {
      id: 'h_' + crypto.randomUUID().slice(0, 12),
      sessionId: sessionId || this.#sessionFor(now).id,
      createdAt: now,
      promptId: pick('promptId'),
      workflow: String(input.workflow || ''),
      prompt: String(input.prompt ?? ''),
      negative: pick('negative'),
      seed: pick('seed'),
      width: pick('width'), height: pick('height'), steps: pick('steps'), strength: pick('strength'),
      reference: pick('reference'),
      // What else the form needs to make it again (Reuse settings from Files): shape, resolution, LoRAs, painted mask,
      // marked corners ('' = none), video / sound / 3D files. Absent = not recorded (older entries, other sources).
      ...reuseFields(input),
      // Workflow actions (upscale, 3D...): which action, its params, and the
      // image it was run on, so results link back to their parent.
      action: pick('action'), params: pick('params'), parent: pick('parent'),
      images: sanitizeImages(input.images),
      files: sanitizeImages(input.files), // non-image outputs, e.g. a .glb
      favorite: !!input.favorite,
      status: input.status || (input.images?.length ? 'done' : 'queued'),
      // Batch 11: the project (projects.js id) it belongs to; null = Unsorted.
      // source: the History entry its reference picture came from ("Use as reference").
      project: typeof input.project === 'string' && input.project ? input.project : null,
      // Batch 32: the folder inside the project ("Yachts/Night"); '' = the project itself.
      folder: input.project && typeof input.folder === 'string' ? input.folder : '',
      source: typeof input.source === 'string' && input.source ? input.source : undefined,
      // COMFY-625: a song's name, typed on the form before it was made.
      title: typeof input.title === 'string' && cleanTitle(input.title) ? cleanTitle(input.title) : undefined,
      // Batch 12: where the job came from when not this app's form ("desktop" ComfyUI, "schedule").
      origin: trusted && ['desktop', 'schedule'].includes(input.origin) ? input.origin : undefined,
      // Batch 19: made by a one-off workflow Claude built: that workflow, so it can be saved as a preset later.
      claudeGraph: claudeGraphOf(input.claudeGraph),
      // COMFY-620: a kept retake of a song: the part that was redone, that take's seed, the song's planned length, words: its lyrics were changed.
      retake: retakeOf(input.retake),
      // Batch 43: the device that made it (a hash set by the server, see index.js deviceTag): Kid mode shows a
      // kid device the text of its own results only.
      device: typeof input.device === 'string' && /^[\w-]{1,32}$/.test(input.device) ? input.device : undefined,
    };
    this.data.entries.push(e);
    await this.#save();
    return e;
  }

  /**
   * Batch 12: a job recorded from outside the app's form (desktop ComfyUI, possibly
   * long ago): one "desktop" session, so old runs never reshuffle the app's sessions.
   */
  async addExternal(input) {
    this.store.ensureWritable();
    const sid = 's_desktop';
    const at = Number(input.createdAt) || Date.now();
    let s = this.data.sessions.find((x) => x.id === sid);
    if (!s) { s = { id: sid, startedAt: at, lastAt: at }; this.data.sessions.unshift(s); }
    s.startedAt = Math.min(s.startedAt, at); s.lastAt = Math.max(s.lastAt, at);
    return this.add(input, { sessionId: sid, trusted: true });
  }

  async update(id, patch) {
    const e = this.data.entries.find((x) => x.id === id);
    if (!e) return null;
    if ('favorite' in patch) e.favorite = !!patch.favorite;
    if ('images' in patch) e.images = sanitizeImages(patch.images);
    if ('files' in patch) e.files = sanitizeImages(patch.files);
    if ('status' in patch) e.status = String(patch.status);
    if (typeof patch.promptId === 'string' && patch.promptId) e.promptId = patch.promptId.slice(0, 100); // COMFY-640: the same run, sent to ComfyUI once more
    // The Music pages: a song's name ('' = back to the one Qwen wrote, else what the app works out from its lyrics or prompt).
    if ('title' in patch) { const t = cleanTitle(patch.title); if (t) e.title = t; else delete e.title; }
    await this.#save();
    return e;
  }

  /** COMFY-625: the name Qwen wrote for a song that was not given one (server/covers.js). */
  async setAutoTitle(id, title) {
    const e = this.data.entries.find((x) => x.id === id), t = cleanTitle(title);
    if (!e || !t) return null;
    e.autoTitle = t;
    await this.#save();
    return e;
  }

  /** Batch 9: tags from the background tagger (server/tagger.js). */
  async setTags(id, tags) {
    const e = this.data.entries.find((x) => x.id === id);
    if (!e) return null;
    e.tags = tags; delete e.tagFails;
    await this.#save();
    return e;
  }

  /** Batch 11: where one output file was filed on Drive (server/filer.js). */
  async setFiled(id, key, rec) {
    const e = this.data.entries.find((x) => x.id === id);
    if (!e) return null;
    e.filed = { ...(e.filed || {}), [key]: rec };
    await this.#save();
    return e;
  }

  /** Batch 11: move entries to a project (null = Unsorted); the filer moves their files.
   *  Batch 32: and to a folder inside it ('' = the project itself). */
  async setProject(ids, project, folder = '') {
    const set = new Set(ids);
    const d = project ? folder || '' : '';
    let n = 0;
    for (const e of this.data.entries) if (set.has(e.id) && ((e.project ?? null) !== (project || null) || (e.folder || '') !== d)) { e.project = project || null; e.folder = d; n++; }
    if (n) await this.#save();
    return n;
  }

  /** The entries made from these ones (upscale / 3D of a picture, "Use as reference"), all the way down. */
  descendants(ids) {
    const all = new Set(ids);
    let grew = true;
    while (grew) {
      grew = false;
      for (const e of this.data.entries) {
        if (all.has(e.id)) continue;
        if ((e.parent?.historyId && all.has(e.parent.historyId)) || (e.source && all.has(e.source))) { all.add(e.id); grew = true; }
      }
    }
    return [...all];
  }

  /** A tagging attempt failed; after a few the entry is skipped. */
  async tagFailed(id, n = 1) {
    const e = this.data.entries.find((x) => x.id === id);
    if (!e) return null;
    e.tagFails = (e.tagFails || 0) + n;
    await this.#save();
    return e;
  }

  /** Untagged entries that were given up on get another try (tagger.js, once). */
  async clearTagFails() {
    let n = 0;
    for (const e of this.data.entries) if (!e.tags && e.tagFails) { delete e.tagFails; n++; }
    if (n) await this.#save();
    return n;
  }

  /** Newest session first, entries newest first. Entries made with a retired
   *  preset id come back mapped (copies; the stored data is never rewritten). */
  list({ favoritesOnly = false, only = null } = {}) {
    const bySession = new Map(this.data.sessions.map((s) => [s.id, { ...s, entries: [] }]));
    for (const e of this.data.entries) {
      if (favoritesOnly && !e.favorite) continue;
      if (only && !only.has(e.id)) continue;
      bySession.get(e.sessionId)?.entries.push(withViewVersion(migrateHistoryEntry(e)));
    }
    return [...bySession.values()].filter((s) => s.entries.length).reverse().map((s) => ({ ...s, entries: s.entries.reverse() }));
  }

  /** Removes entries (metadata only; files are deleted by the caller first). */
  async remove(ids) {
    const drop = new Set(ids);
    const before = this.data.entries.length;
    this.data.entries = this.data.entries.filter((e) => !drop.has(e.id));
    const used = new Set(this.data.entries.map((e) => e.sessionId));
    this.data.sessions = this.data.sessions.filter((s) => used.has(s.id) || s === this.data.sessions.at(-1));
    if (this.data.entries.length !== before) await this.#save();
    return before - this.data.entries.length;
  }

  get(id) { return this.data.entries.find((e) => e.id === id) || null; }

  pending() { return this.data.entries.filter((e) => e.promptId && !e.images.length && !e.files?.length && e.status !== 'error' && e.status !== 'cancelled'); }
}

/** Copy of an entry whose images/files carry v (prompt id, else entry id) for /view URLs. */
export function withViewVersion(e) {
  const v = e.promptId || e.id;
  if (!v) return e;
  const s = (list) => (Array.isArray(list) ? list.map((i) => (i && i.v == null ? { ...i, v: String(v) } : i)) : list);
  return { ...e, images: s(e.images), files: s(e.files) };
}

function reuseFields(x) {
  const str = (v, re, max = 300) => (typeof v === 'string' && v.length <= max && re.test(v) ? v : undefined);
  return {
    aspect: str(x.aspect, /^\d+:\d+(-portrait|-landscape)?$/, 24),
    res: str(x.res, /^[124]k$/),
    loras: Array.isArray(x.loras) ? x.loras.filter((l) => l && str(l.file, /\S/) && Number.isFinite(l.strength)).slice(0, 20).map((l) => ({ file: l.file, strength: l.strength })) : undefined,
    mask: str(x.mask, /\S/),
    corners: str(x.corners, /^([\d.]+,[\d.]+(;[\d.]+,[\d.]+){3})?$/),
    inputs: x.inputs && typeof x.inputs === 'object' && !Array.isArray(x.inputs) ? Object.fromEntries(Object.entries(x.inputs).filter(([k, v]) => k.length <= 80 && str(v, /\S/)).slice(0, 8)) : undefined,
  };
}

function retakeOf(r) {
  const n = (v, max) => (Number.isFinite(v) && v >= 0 && v <= max ? v : null);
  const out = r && typeof r === 'object' ? { from: n(r.from, 3600), to: n(r.to, 3600), seed: n(r.seed, Number.MAX_SAFE_INTEGER), length: n(r.length, 3600) } : null;
  return out && Object.values(out).every((v) => v !== null) ? { ...out, ...(r.words === true ? { words: true } : {}) } : undefined;
}

function sanitizeImages(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((i) => i && typeof i.filename === 'string').map((i) => ({
    filename: i.filename, subfolder: String(i.subfolder || ''), type: String(i.type || 'output'),
    ...(['3d', 'video', 'audio'].includes(i.kind) ? { kind: i.kind } : {}),
  }));
}

/** Batch 19: { key, name, graph } of a Claude workflow (API-format nodes), or undefined. */
export function claudeGraphOf(cg) {
  if (!cg || typeof cg !== 'object' || !cg.graph || typeof cg.graph !== 'object' || Array.isArray(cg.graph)) return undefined;
  const key = String(cg.key || '');
  if (!/^claude:[\w-]{1,80}$/.test(key)) return undefined;
  const nodes = Object.entries(cg.graph);
  if (!nodes.length || nodes.length > 80 || !nodes.every(([, n]) => n && typeof n.class_type === 'string' && n.inputs && typeof n.inputs === 'object')) return undefined;
  if (JSON.stringify(cg.graph).length > 200_000) return undefined;
  return { key, name: String(cg.name || 'Claude workflow').slice(0, 60), graph: cg.graph };
}
