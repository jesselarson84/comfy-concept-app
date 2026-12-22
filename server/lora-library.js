// lora-library.js - batch 31: the LoRA Manager's Library (server side).
// -----------------------------------------------------------------------------
// Lists every LoRA ComfyUI can see (GET /models/loras), with its file size and date
// from disk and what the app knows about it (data/loras.json: trigger word, settings,
// pictures, ... saved when a training is queued; "unknown" for LoRAs made elsewhere).
//
// Delete: ComfyUI has no API for deleting files, so the app server deletes from disk
// itself, the same way Files does (outputs.js unlinkWithRetry: a locked file is tried
// for a second, then reported "in use"). Only regular files inside ComfyUI's
// models/loras or output/loras are touched. Deleting a LoRA trained in the app also
// deletes its whole training: the pictures + captions (input/concept-train/<slug>/),
// the job, samples and AI Toolkit files (data/training/<slug>/, <slug>.yaml) and all
// its checkpoints. A Wan 2.2 pair goes as one.
// Add: a .safetensors file from the phone goes to output/loras/concept/<family>/, the
// same tree as trained LoRAs.
// Keep: a checkpoint becomes the LoRA (renamed to the main name), the others go.
//
//   GET  /api/loras                 { loras, available }
//   GET  /api/loras/check?slug=     { queued, exists }  (before uploading a new set)
//   POST /api/loras/delete {keys}   { deleted, refused: [{ key, file, reason }] }
//   POST /api/loras/import?family=&name=&replace=1   raw .safetensors body
//   POST /api/loras/keep {key, step}
//   POST /api/loras/prefs {key, fav?, label?, note?}   batch 45: star, display name, note (data/lora-prefs.json; the file is never renamed)
//   GET  /api/loras/samples/<slug>/<file>   a preview picture made while training
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import { groupLoras, FAMILIES, slugify, isHelper } from '../app/js/lib/loras.js';
import { comfyFolders, listSamples, SLUG } from './trainer.js';
import { unlinkWithRetry } from './outputs.js';

const err = (status, message) => Object.assign(new Error(message), { status });

/** data/loras.json: what the app knows about each LoRA, keyed "<family>/<slug>". */
export class LoraMeta {
  constructor(dataDir) { this.file = path.join(dataDir, 'loras.json'); }
  all() { try { const d = JSON.parse(fs.readFileSync(this.file, 'utf8')); return d && typeof d === 'object' ? d : {}; } catch { return {}; } }
  #write(d) { fs.mkdirSync(path.dirname(this.file), { recursive: true }); const tmp = this.file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(d, null, 1)); fs.renameSync(tmp, this.file); }
  get(family, slug) { return this.all()[`${family}/${slug}`] || null; }
  /** A new record (a queued training or an import) replaces an old one of the same name. */
  put(rec) { const d = this.all(); d[`${rec.family}/${rec.slug}`] = { ...rec, savedAt: Date.now() }; this.#write(d); }
  update(family, slug, patch) { const d = this.all(); const k = `${family}/${slug}`; if (!d[k]) return; d[k] = { ...d[k], ...patch }; this.#write(d); }
  remove(family, slug, { onlyIf } = {}) { const d = this.all(); const k = `${family}/${slug}`; if (!d[k] || (onlyIf && d[k].state !== onlyIf)) return; delete d[k]; this.#write(d); }
}

/** Batch 45: data/lora-prefs.json: a star, a display name and a note per Library key (any LoRA, also ones made elsewhere). */
export class LoraPrefs {
  constructor(dataDir) { this.file = path.join(dataDir, 'lora-prefs.json'); }
  all() { try { const d = JSON.parse(fs.readFileSync(this.file, 'utf8')); return d && typeof d === 'object' && !Array.isArray(d) ? d : {}; } catch { return {}; } }
  #write(d) { fs.mkdirSync(path.dirname(this.file), { recursive: true }); const tmp = this.file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(d, null, 1)); fs.renameSync(tmp, this.file); }
  get(key) { return Object.hasOwn(this.all(), key) ? this.all()[key] : null; }
  /** patch: { fav?: boolean, label?: string (<= 60), note?: string (<= 200) }; an empty value removes it. */
  set(key, patch) {
    if (typeof key !== 'string' || !key || key.length > 300) throw err(400, 'Which LoRA?');
    const d = this.all();
    const cur = { ...(Object.hasOwn(d, key) ? d[key] : {}) };
    if (patch && 'fav' in patch) { if (patch.fav) cur.fav = true; else delete cur.fav; }
    if (patch && 'label' in patch) { const v = String(patch.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 60); if (v) cur.label = v; else delete cur.label; }
    if (patch && 'note' in patch) { const v = String(patch.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 200); if (v) cur.note = v; else delete cur.note; }
    if (Object.keys(cur).length) d[key] = cur; else delete d[key];
    this.#write(d);
    return Object.keys(cur).length ? cur : null;
  }
  remove(key) { const d = this.all(); if (Object.hasOwn(d, key)) { delete d[key]; this.#write(d); } }
}

/** Is `full` (already resolved) inside `root`? */
const inside = (root, full) => full.startsWith(root + path.sep);

/**
 * What deleting a Library entry removes. entry: from groupLoras (+ mine). -> { files, dirs }
 * files: LoRA files relative to a loras folder; dirs / extra: training leftovers (absolute).
 */
export function deleteTargets(entry, { inputDir, dataDir, trained = entry.mine }) {
  const files = [...entry.files, ...entry.checkpoints.flatMap((c) => c.files)];
  const dirs = [], extra = [];
  if (trained && SLUG.test(entry.slug)) { // item 201 (7): only what the app trained (its record says so), not any file under concept/
    if (inputDir) dirs.push(path.join(inputDir, 'concept-train', entry.slug));
    dirs.push(path.join(dataDir, 'training', entry.slug));
    extra.push(path.join(dataDir, 'training', `${entry.slug}.yaml`));
  }
  return { files, dirs, extra };
}

/** safetensors starts with an 8-byte little-endian header length, then a JSON header. */
export function looksLikeSafetensors(head) {
  if (!head || head.length < 10) return false;
  const n = Number(head.readBigUInt64LE(0));
  return n > 1 && n < 100 * 1024 * 1024 && head[8] === 0x7b; // '{'
}

export function createLoraLibrary({ cfg, getComfyUrl, meta, prefs = null, trainer, log = () => {}, fetchImpl = fetch, unlink, wait }) {
  let lastDirs = null;
  async function dirs() {
    try { lastDirs = await comfyFolders({ cfg, getComfyUrl, fetchImpl }); } catch (e) { if (!lastDirs) throw err(503, `ComfyUI is needed to find its folders: ${e.message}`); }
    return lastDirs;
  }
  /** The folders ComfyUI's LoRA names are relative to (trained / imported ones: output/loras). */
  const roots = (d) => [d.output && path.join(d.output, 'loras'), d.models && path.join(d.models, 'loras'), ...(Array.isArray(cfg.loraDirs) ? cfg.loraDirs : [])].filter(Boolean);

  /** A LoRA name from ComfyUI's list -> its file on disk (or null). */
  function onDisk(rel, d) {
    for (const r of roots(d)) {
      const full = path.resolve(r, ...String(rel).split('/'));
      if (!inside(path.resolve(r), full)) continue;
      try { const st = fs.statSync(full); if (st.isFile()) return { full, root: r, size: st.size, mtime: st.mtimeMs }; } catch { /* next */ }
    }
    return null;
  }

  async function comfyList() {
    const r = await fetchImpl(getComfyUrl() + '/models/loras', { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw err(503, `ComfyUI answered ${r.status}`);
    const j = await r.json();
    return Array.isArray(j) ? j : [];
  }

  async function entries() {
    let names;
    try { names = await comfyList(); } catch (e) { throw err(503, 'ComfyUI is not reachable (is it running?), so its LoRAs cannot be listed.'); }
    return groupLoras(names);
  }
  async function helperCount() { try { return (await comfyList()).filter((f) => typeof f === 'string' && isHelper(f)).length; } catch { return 0; } }

  async function list() {
    const d = await dirs().catch(() => ({}));
    const m = meta.all();
    const busy = trainer?.busySlugs?.() || new Set();
    const allPrefs = prefs ? prefs.all() : {};
    const loras = (await entries()).map((e) => {
      const sizeOf = (files) => files.reduce((a, f) => a + (onDisk(f, d)?.size || 0), 0);
      const disk = e.files.map((f) => onDisk(f, d)).filter(Boolean);
      const rec = e.mine ? m[`${e.family}/${e.slug}`] || null : null;
      const samples = e.mine && SLUG.test(e.slug) ? listSamples(path.join(cfg.dataDir, 'training', e.slug, 'samples')) : [];
      return {
        ...e, familyName: FAMILIES[e.family] || e.family,
        size: sizeOf(e.files), date: disk.length ? Math.max(...disk.map((x) => x.mtime)) : rec?.savedAt || null,
        trigger: rec?.trigger || null, meta: rec, prefs: Object.hasOwn(allPrefs, e.key) ? allPrefs[e.key] : null, training: busy.has(e.slug) && e.mine,
        checkpoints: e.checkpoints.map((c) => ({ ...c, size: sizeOf(c.files) })),
        samples: samples.map((s) => ({ ...s, url: `/api/loras/samples/${e.slug}/${encodeURIComponent(s.file)}` })),
      };
    });
    return { loras, helpers: await helperCount(), available: !!trainer?.available?.() };
  }

  /** Before a new set is uploaded: is the name queued (refused) or already a LoRA (warn)? */
  async function check(slug, family = null) {
    if (!SLUG.test(String(slug || ''))) throw err(400, 'Bad name');
    const queued = !!trainer?.busySlugs?.().has(slug);
    // item 201 (5): a failed / stopped / waiting record is not a LoRA
    let exists = Object.entries(meta.all()).some(([k, r]) => k.endsWith(`/${slug}`) && !['error', 'stopped', 'interrupted', 'waiting'].includes(r?.state));
    if (!exists) { try { exists = (await entries()).some((e) => e.mine && e.slug === slug); } catch { /* ComfyUI off */ } }
    const otherFamily = Object.entries(meta.all()).find(([k, r]) => k.endsWith(`/${slug}`) && !['error', 'stopped', 'interrupted'].includes(r?.state) && (!family || !k.startsWith(`${family}/`)))?.[0].split('/')[0] || null;
    return { queued, exists, ...(family ? { otherFamily } : {}) };
  }

  async function removeFile(rel, d) {
    const f = onDisk(rel, d);
    if (!f) return { ok: true, missing: true };
    const st = fs.lstatSync(f.full);
    if (st.isSymbolicLink() || !st.isFile()) return { ok: false, reason: 'Not a plain file' };
    const real = fs.realpathSync(f.full);
    let rootReal; try { rootReal = fs.realpathSync(f.root); } catch { return { ok: false, reason: 'LoRA folder is missing' }; }
    if (!inside(rootReal, real)) return { ok: false, reason: 'Outside the LoRA folders' };
    return unlinkWithRetry(real, { ...(unlink ? { unlink } : {}), ...(wait ? { wait } : {}) });
  }

  async function remove(keys) {
    const want = new Set((Array.isArray(keys) ? keys : []).map(String));
    if (!want.size) throw err(400, 'Nothing to delete');
    const d = await dirs();
    const all = await entries();
    const busy = trainer?.busySlugs?.() || new Set();
    const deleted = [], refused = [];
    for (const key of want) {
      const e = all.find((x) => x.key === key);
      if (!e) { refused.push({ key, reason: 'Not found' }); continue; }
      if (e.mine && busy.has(e.slug)) { refused.push({ key, reason: 'It is in the training queue. Remove it there first.' }); continue; }
      const rec = meta.get(e.family, e.slug);
      const t = deleteTargets(e, { inputDir: d.input, dataDir: cfg.dataDir, trained: e.mine && !!rec && rec.source !== 'imported' }); // batch 43: no record = not app-trained, keep its folders
      let ok = true;
      for (const rel of t.files) {
        let r;
        try { r = await removeFile(rel, d); } catch (x) { r = { ok: false, reason: x.message }; }
        if (!r.ok) { ok = false; refused.push({ key, file: rel, reason: r.reason }); }
      }
      for (const dir of t.dirs) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch (x) { ok = false; refused.push({ key, file: dir, reason: /EBUSY|EPERM/.test(x.code || '') ? 'A file in it is in use, try again' : x.message }); } }
      for (const f of t.extra) { try { fs.rmSync(f, { force: true }); } catch { /* not important */ } }
      if (ok) { deleted.push(key); if (e.mine) meta.remove(e.family, e.slug); prefs?.remove(key); }
    }
    if (refused.length) log(`loras: ${refused.length} not deleted (${refused.slice(0, 3).map((x) => `${x.file || x.key}: ${x.reason}`).join('; ')})`);
    return { deleted, refused };
  }

  /**
   * Add a LoRA file: streams `req` into output/loras/concept/<family>/<name>.safetensors.
   * Refuses a name that exists unless replace, and anything that is not a safetensors file.
   */
  async function importFile(req, { family, name, replace = false, maxBytes = 4 * 1024 ** 3 }) {
    if (typeof family !== 'string' || !Object.hasOwn(FAMILIES, family) || family === 'other') throw err(400, 'Pick the model it is for'); // item 200: 'constructor' is not a model
    if (!String(name || '').replace(/\.safetensors$/i, '').trim()) throw err(400, 'Give it a name');
    // lora-11: one half of a Wan 2.2 pair keeps its _high_noise / _low_noise ending, by which the app knows the two belong together
    const half = family === 'wan22' ? /^(.*[^-_ ])[-_ ]+(high|low)[-_ ]?noise$/i.exec(String(name).replace(/\.safetensors$/i, '').trim()) : null;
    const slug = slugify(half ? half[1] : String(name || '').replace(/\.safetensors$/i, ''));
    const base = half ? `${slug}_${half[2].toLowerCase()}_noise` : slug;
    const d = await dirs();
    if (!d.output) throw err(503, 'ComfyUI\'s output folder is unknown. Set "comfyOutputDir" in config.local.json.');
    const dir = path.join(d.output, 'loras', 'concept', family);
    const to = path.join(dir, `${base}.safetensors`);
    if (fs.existsSync(to) && !replace) throw err(409, `There is already a LoRA called "${base}" for ${FAMILIES[family]}.`);
    if (trainer?.busySlugs?.().has(slug)) throw err(409, `"${slug}" is in the training queue. Pick another name.`);
    const madeDir = !fs.existsSync(dir);
    fs.mkdirSync(dir, { recursive: true });
    const dropDir = () => { if (madeDir) { try { fs.rmdirSync(dir); } catch { /* not empty */ } } };
    const tmp = `${to}.part`;
    let size = 0, head = Buffer.alloc(0), over = false;
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(tmp);
      req.on('data', (c) => {
        size += c.length;
        if (head.length < 16) head = Buffer.concat([head, c]).subarray(0, 16);
        // Batch 43: the rest is read and dropped instead of destroying the request: a destroy (or "Connection: close"
        // with the body still coming) reset the connection on Windows, so the phone saw a network error, not the 413.
        if (size > maxBytes && !over) { over = true; req.unpipe(out); out.destroy(); req.resume(); reject(err(413, 'That file is too big')); }
      });
      req.on('error', reject);
      out.on('error', reject);
      out.on('finish', resolve);
      req.pipe(out);
    }).catch((e) => { fs.rmSync(tmp, { force: true }); dropDir(); throw e; });
    if (!looksLikeSafetensors(head)) { fs.rmSync(tmp, { force: true }); dropDir(); throw err(400, 'That is not a .safetensors LoRA file'); }
    fs.renameSync(tmp, to);
    const rel = `concept/${family}/${base}.safetensors`, old = half ? meta.get(family, slug) : null;
    const files = [...new Set([...(old?.source === 'imported' ? old.files || [] : []), rel])].sort();
    meta.put({ family, slug, name: slug.replace(/-/g, ' '), kind: null, trigger: null, steps: null, settings: null, source: 'imported', state: 'done', files });
    log(`loras: added ${rel} (${Math.round(size / 1e6)} MB)`);
    return { file: rel, size };
  }

  /** Keep one checkpoint: it becomes the LoRA (main name), every other checkpoint is deleted. */
  async function keep(key, step) {
    const d = await dirs();
    const e = (await entries()).find((x) => x.key === key);
    if (!e) throw err(404, 'Not found');
    if (e.mine && trainer?.busySlugs?.().has(e.slug)) throw err(409, 'It is still in the training queue.');
    const c = e.checkpoints.find((x) => x.step === Number(step));
    if (!c) throw err(404, 'No checkpoint at that step');
    const refused = [];
    // Batch 43: copy every half to <main>.part first and rename only when all copies worked,
    // so a Wan high/low pair is never left half old, half new.
    const done = [];
    for (const rel of c.files) {
      const f = onDisk(rel, d);
      if (!f) { refused.push({ file: rel, reason: 'Missing' }); continue; }
      const half = /_(high|low)_noise\.safetensors$/i.exec(rel)?.[1];
      const main = path.join(path.dirname(f.full), `${e.slug}${half ? `_${half.toLowerCase()}_noise` : ''}.safetensors`);
      try { fs.copyFileSync(f.full, main + '.part'); done.push(main); } catch (x) { refused.push({ file: rel, reason: x.message }); }
    }
    if (!refused.length) {
      for (const main of done) {
        try { fs.renameSync(main + '.part', main); } catch (x) { refused.push({ file: path.basename(main), reason: /EBUSY|EPERM/.test(x.code || '') ? 'The LoRA file is in use (ComfyUI may have it loaded), try again' : x.message }); break; }
      }
    }
    for (const main of done) { try { fs.rmSync(main + '.part', { force: true }); } catch { /* gone */ } }
    if (refused.length) return { kept: null, refused };
    for (const other of e.checkpoints) for (const rel of other.files) {
      const r = await removeFile(rel, d).catch((x) => ({ ok: false, reason: x.message }));
      if (!r.ok) refused.push({ file: rel, reason: r.reason });
    }
    if (e.mine) meta.update(e.family, e.slug, { keptStep: Number(step), checkpoints: [] });
    log(`loras: kept step ${step} of ${key}`);
    return { kept: Number(step), refused };
  }

  /** A preview picture's file (inside data/training/<slug>/samples), or null. */
  function sampleFile(slug, file) {
    if (!SLUG.test(String(slug)) || !/^[\w.-]+\.(jpe?g|png|webp)$/i.test(String(file))) return null;
    const dir = path.join(cfg.dataDir, 'training', slug, 'samples');
    const full = path.join(dir, file);
    return inside(dir, full) && fs.existsSync(full) ? full : null;
  }

  /** Batch 45: star / display name / note for one Library key (it must be a LoRA ComfyUI lists). */
  async function setPrefs(key, patch) {
    const k = String(key || '');
    if (!prefs) throw err(503, 'Not available');
    if (!(await entries()).some((e) => e.key === k)) throw err(404, 'That LoRA is gone.');
    return { prefs: prefs.set(k, patch || {}) };
  }

  return { list, check, remove, importFile, keep, sampleFile, setPrefs };
}
