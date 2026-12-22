// projects.js - batch 11: projects are real folders on Google Drive.
// -----------------------------------------------------------------------------
// Projects live under the ACTIVE folder (default Q:\My Drive\Creative\PROJECTS\
// ACTIVE, "projectsDir" in config.local.json or PROJECTS_DIR). A project can sit
// right in ACTIVE or inside plain grouping folders (ACTIVE\Apps\Cache). A project
// never sits inside another project.
//
//   <project>\__comfy outputs\Images | 3D | Video | Audio   every output is filed here
//   ACTIVE\__Comfy UI\Images | ...                         no project set (Unsorted)
//   <project>\.comfy-project                               marker {id, name}: the project
//                                                          stays linked after a rename / move
//
// data/projects.json holds the list (id, name, rel path inside ACTIVE, last used).
// Batch 12: which project new outputs go to is picked per device in the app (and
// starts on No project every load); the app sends it with each run.
// Folders starting with "." "__" or "$" are never shown or used as projects.
// Batch 32: folders inside a project, as deep as you like (T-Minus Tequila >
// Rockets, Yachts > Night): real folders inside "__comfy outputs", each with its
// own Images | 3D | Video | Audio. A project record keeps them in `folders`
// ("Yachts/Night"), so an empty one still shows; ones made in Drive are found too.
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { JsonStore } from './json-store.js';

export const DEFAULT_PROJECTS_DIR = 'Q:\\My Drive\\Creative\\PROJECTS\\ACTIVE';
export const OUTPUTS_DIR = '__comfy outputs';
export const UNSORTED_DIR = '__Comfy UI';
export const MARKER = '.comfy-project';
export const KIND_DIRS = { image: 'Images', '3d': '3D', video: 'Video', audio: 'Audio' };

const err = (status, message) => Object.assign(new Error(message), { status });
const BAD = /[\\/:*?"<>|\u0000-\u001f]/;
/** A folder name the app may create or use. */
export const goodName = (s) => typeof s === 'string' && !!s && s === s.trim() && s.length <= 120 && !BAD.test(s) && s !== '.' && s !== '..' && !s.endsWith('.');
/** Folders the app never lists: hidden, system and the app's own "__" folders. */
export const hiddenDir = (n) => n.startsWith('.') || n.startsWith('__') || n.startsWith('$') || n === 'desktop.ini' || n === 'System Volume Information';
const splitRel = (rel) => String(rel ?? '').split('/').filter((p) => p !== '');
const KIND_NAMES = new Set([...Object.values(KIND_DIRS), 'Edits'].map((k) => k.toLowerCase())); // Edits: the video editor's
export const MAX_FOLDER_DEPTH = 16;
/** Batch 32: a folder inside a project ("Yachts/Night"; '' = the project itself), or null when not allowed. */
export function cleanFolder(s) {
  if (s === undefined || s === null || s === '') return '';
  if (typeof s !== 'string') return null;
  const parts = splitRel(s.replace(/\\/g, '/')).map((x) => x.trim().replace(/\s+/g, ' '));
  if (parts.length > MAX_FOLDER_DEPTH) return null;
  if (parts.some((x) => !goodName(x) || hiddenDir(x) || KIND_NAMES.has(x.toLowerCase()))) return null;
  return parts.join('/');
}
/** "Yachts/Night" -> ["Yachts", "Yachts/Night"]. */
/** Removes dir if nothing is in it (deep: empty sub folders don't count). True when it is gone. */
async function rmdirIfEmpty(dir, { deep = false } = {}) {
  let ents; try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { return e.code === 'ENOENT'; }
  for (const e of ents) {
    if (e.name === 'desktop.ini') continue;
    if (!(deep && e.isDirectory() && !e.isSymbolicLink() && (await rmdirIfEmpty(path.join(dir, e.name), { deep })))) return false;
  }
  try { await fs.promises.rm(dir, { recursive: true, force: true }); return true; } catch { return false; }
}
const withParents = (f) => splitRel(f).map((_, i, a) => a.slice(0, i + 1).join('/'));

export class ProjectStore {
  constructor(dataDir, { projectsDir = DEFAULT_PROJECTS_DIR, now = Date.now } = {}) {
    this.root = path.resolve(projectsDir);
    this.file = path.join(dataDir, 'projects.json');
    this.now = now;
    fs.mkdirSync(dataDir, { recursive: true });
    this.store = new JsonStore(this.file, { empty: () => ({ version: 1, projects: [] }), valid: (d) => Array.isArray(d?.projects) });
    this.store.load();
    this.lastScan = 0;
  }

  get data() { return this.store.data; }
  #save() { return this.store.save().catch((e) => { this.store.log(`projects: could not save: ${e.message}`); }); }

  /** ACTIVE is there (Drive for Desktop running, Q: mounted). */
  available() { try { return fs.statSync(this.root).isDirectory(); } catch { return false; } }
  #need() { if (!this.available()) throw err(503, `Google Drive is not available: ${this.root} was not found.`); }

  /** "Apps/Cache" -> absolute, refusing anything that leads out of ACTIVE. */
  abs(rel) {
    const parts = splitRel(rel);
    if (parts.some((p) => !goodName(p))) throw err(400, 'Bad folder');
    const dir = path.resolve(this.root, ...parts);
    if (dir !== this.root && !dir.startsWith(this.root + path.sep)) throw err(400, 'Bad folder');
    return dir;
  }

  get(id) { return this.data.projects.find((p) => p.id === id) || null; }
  byRel(rel) { const r = splitRel(rel).join('/').toLowerCase(); return this.data.projects.find((p) => p.rel.toLowerCase() === r) || null; }

  #readMarker(dir) { try { const m = JSON.parse(fs.readFileSync(path.join(dir, MARKER), 'utf8')); return typeof m?.id === 'string' ? m : null; } catch { return null; } }
  #writeMarker(dir, p) { fs.writeFileSync(path.join(dir, MARKER), JSON.stringify({ id: p.id, name: p.name, app: 'Comfy UI' }, null, 1)); }

  /** Is the project's folder still where we think? If not, look for its marker (rename / move). */
  #check(p) {
    let dir; try { dir = this.abs(p.rel); } catch { dir = null; }
    if (dir && this.#readMarker(dir)?.id === p.id) { delete p.missing; return true; }
    return false;
  }

  /** Walk ACTIVE (a few levels) for marker files; adopts unknown ones, re-links moved ones. */
  scan({ depth = 3, force = false } = {}) {
    if (!this.available()) return false;
    if (!force && this.now() - this.lastScan < 60000) return false;
    this.lastScan = this.now();
    const found = new Map();
    const walk = (dir, rel, d) => {
      let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      const m = rel.length ? this.#readMarker(dir) : null;
      if (m) { found.set(m.id, [...(found.get(m.id) || []), { rel: rel.join('/'), name: path.basename(dir) }]); return; } // never look inside a project
      if (d >= depth) return;
      for (const e of ents) if (e.isDirectory() && !hiddenDir(e.name)) walk(path.join(dir, e.name), [...rel, e.name], d + 1);
    };
    walk(this.root, [], 0);
    let changed = false;
    const copies = []; // a copied project folder has the original's marker in it
    for (const p of [...this.data.projects]) {
      const all = found.get(p.id) || [];
      // Its known place first; a moved one: the folder that kept its name, else the first.
      const f = all.find((x) => x.rel === p.rel) || all.find((x) => x.name === p.name) || all[0];
      for (const x of all) if (x !== f) copies.push([x, p]);
      if (f) { if (p.rel !== f.rel || p.missing) { p.rel = f.rel; p.name = f.name; delete p.missing; changed = true; } found.delete(p.id); }
      else if (!this.#check(p) && !p.missing) { p.missing = true; changed = true; }
    }
    for (const [id, [f, ...rest]] of found) {
      const p = { id, name: f.name, rel: f.rel, createdAt: this.now(), lastUsedAt: 0 };
      this.data.projects.push(p); changed = true;
      for (const x of rest) copies.push([x, p]);
    }
    for (const [x, p] of copies) if (this.#adoptCopy(x, p)) changed = true;
    if (changed) this.#save();
    return changed;
  }

  /** The folder at `rel` is a copy of project `p` (same marker, and p is still in its place): a project of its own. */
  #adoptCopy({ rel, name }, p) {
    const c = { id: 'p_' + crypto.randomUUID().slice(0, 8), name, rel, createdAt: this.now(), lastUsedAt: 0, ...(p.folders?.length ? { folders: [...p.folders] } : {}) };
    try { this.#writeMarker(this.abs(rel), c); } catch { return null; } // not writable now: looked at again at the next scan
    this.data.projects.push(c);
    return c;
  }

  /** Every project, most recently used first; missing ones are looked for first. */
  list() {
    if (this.available()) {
      const lost = this.data.projects.filter((p) => !this.#check(p));
      if (lost.length) this.scan({ force: lost.some((p) => !p.missing) });
    }
    return this.data.projects.map((p) => ({ ...p, group: splitRel(p.rel).slice(0, -1), missing: !!p.missing }))
      .sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0) || a.name.localeCompare(b.name));
  }

  /** Inside ACTIVE: a folder's sub folders, each marked as a project or a grouping folder. */
  browse(rel = '') {
    this.#need();
    const parts = splitRel(rel);
    const dir = this.abs(rel);
    for (let i = 1; i <= parts.length; i++) if (this.#readMarker(this.abs(parts.slice(0, i).join('/')))) throw err(400, 'Projects cannot hold other projects');
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { throw err(404, 'Folder not found'); }
    const folders = ents.filter((e) => e.isDirectory() && !hiddenDir(e.name)).map((e) => {
      const r = [...parts, e.name].join('/');
      const m = this.#readMarker(path.join(dir, e.name));
      let p = m ? this.get(m.id) : null;
      if (m && !p) { p = { id: m.id, name: e.name, rel: r, createdAt: this.now(), lastUsedAt: 0 }; this.data.projects.push(p); this.#save(); }
      else if (p && p.rel.toLowerCase() !== r.toLowerCase() && this.#check(p)) { p = this.#adoptCopy({ rel: r, name: e.name }, p); if (p) this.#save(); }
      else if (p && p.rel !== r) { p.rel = r; p.name = e.name; delete p.missing; this.#save(); }
      const inside = this.data.projects.filter((x) => x.rel.toLowerCase().startsWith(r.toLowerCase() + '/')).length;
      return { name: e.name, path: r, project: p ? p.id : null, projects: inside };
    }).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    // here: the open folder itself (its "Use … as project" button shows when it holds no project).
    const low = parts.join('/').toLowerCase();
    const here = { name: parts.at(-1) || path.basename(this.root), projects: parts.length ? this.data.projects.filter((x) => x.rel.toLowerCase().startsWith(low + '/')).length : this.data.projects.length };
    return { root: path.basename(this.root), path: parts.join('/'), here, folders };
  }

  /** The folder under `rel` is a project from now on. */
  async mark(rel) {
    this.#need(); this.store.ensureWritable();
    const parts = splitRel(rel);
    if (!parts.length) throw err(400, 'Pick a folder inside ' + path.basename(this.root));
    if (parts.some(hiddenDir)) throw err(400, 'That folder cannot be a project');
    const dir = this.abs(rel);
    try { if (!fs.statSync(dir).isDirectory()) throw new Error(); } catch { throw err(404, 'Folder not found'); }
    const m = this.#readMarker(dir);
    const known = m && this.get(m.id);
    if (known && known.rel.toLowerCase() !== parts.join('/').toLowerCase() && this.#check(known)) {
      const c = this.#adoptCopy({ rel: parts.join('/'), name: parts.at(-1) }, known);
      if (!c) throw err(503, 'Google Drive did not let the app write to that folder. Try again.');
      await this.#save(); return c;
    }
    if (known) return known;
    for (let i = 1; i < parts.length; i++) if (this.#readMarker(this.abs(parts.slice(0, i).join('/')))) throw err(400, 'Projects cannot hold other projects');
    const r = parts.join('/').toLowerCase();
    if (this.data.projects.some((p) => p.rel.toLowerCase().startsWith(r + '/'))) throw err(400, 'This folder already holds a project; projects cannot hold other projects');
    const p = { id: m?.id || 'p_' + crypto.randomUUID().slice(0, 8), name: parts.at(-1), rel: parts.join('/'), createdAt: this.now(), lastUsedAt: this.now() };
    fs.mkdirSync(path.join(dir, OUTPUTS_DIR), { recursive: true }); // already there (made by hand) is fine
    this.#writeMarker(dir, p);
    this.data.projects.push(p);
    await this.#save();
    return p;
  }

  /** New project folder `name` in ACTIVE or a grouping folder, with "__comfy outputs" inside. */
  async create(parentRel, name) {
    this.#need(); this.store.ensureWritable();
    const n = String(name ?? '').trim().replace(/\s+/g, ' ');
    if (!goodName(n) || hiddenDir(n)) throw err(400, 'Project names cannot start with "." or "__" or contain \\ / : * ? " < > |');
    const parts = splitRel(parentRel);
    if (parts.some(hiddenDir)) throw err(400, 'Bad folder');
    const parent = this.abs(parentRel);
    try { if (!fs.statSync(parent).isDirectory()) throw new Error(); } catch { throw err(404, 'Folder not found'); }
    for (let i = 1; i <= parts.length; i++) if (this.#readMarker(this.abs(parts.slice(0, i).join('/')))) throw err(400, 'Projects cannot hold other projects');
    const dir = path.join(parent, n);
    const taken = (() => { try { return fs.readdirSync(parent).some((x) => x.toLowerCase() === n.toLowerCase()); } catch { return false; } })();
    if (taken) throw err(409, `"${n}" already exists there. Pick another name.`);
    fs.mkdirSync(path.join(dir, OUTPUTS_DIR), { recursive: true });
    const p = { id: 'p_' + crypto.randomUUID().slice(0, 8), name: n, rel: [...parts, n].join('/'), createdAt: this.now(), lastUsedAt: this.now() };
    this.#writeMarker(dir, p);
    this.data.projects.push(p);
    await this.#save();
    return p;
  }

  async touch(id) { const p = this.get(id); if (p) { p.lastUsedAt = this.now(); await this.#save(); } }

  /** Where a project's outputs go (null = Unsorted). null when the project folder is lost. */
  outputsDir(id) {
    if (!id) return path.join(this.root, UNSORTED_DIR);
    const p = this.get(id);
    if (!p || p.missing) return null;
    let dir; try { dir = this.abs(p.rel); } catch { return null; }
    return this.#readMarker(dir)?.id === p.id ? path.join(dir, OUTPUTS_DIR) : null;
  }

  /** Batch 32: where a folder inside a project keeps its outputs (null when the project folder is lost). */
  folderDir(id, folder = '') {
    const base = this.outputsDir(id);
    if (!base || !id) return base;
    const f = cleanFolder(folder);
    if (f === null) return null;
    return path.join(base, ...splitRel(f));
  }

  /** Batch 32: remember a folder (and its parents) in the project record, nothing on disk. */
  async noteFolder(id, folder) {
    const p = this.get(id), f = cleanFolder(folder);
    if (!p || !f) return;
    const have = new Set((p.folders ||= []).map((x) => x.toLowerCase()));
    let changed = false;
    for (const x of withParents(f)) if (!have.has(x.toLowerCase())) { p.folders.push(x); have.add(x.toLowerCase()); changed = true; }
    if (changed) { p.folders.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })); await this.#save(); }
  }

  /** Batch 32: a new folder inside a project (made on Drive now, so Drive matches the app). */
  async addFolder(id, folder) {
    this.#need();
    const p = this.get(id);
    if (!p) throw err(404, 'No such project');
    const f = cleanFolder(folder);
    if (!f) throw err(400, 'Folder names cannot start with "." or "__", be Images / 3D / Video / Audio, or contain \\ / : * ? " < > |');
    const dir = this.folderDir(id, f);
    if (!dir) throw err(404, `The folder of "${p.name}" was not found on Drive`);
    fs.mkdirSync(dir, { recursive: true });
    await this.noteFolder(id, f);
    return { project: id, folder: f, folders: p.folders };
  }

  /** Batch 32: a project's folders: the ones the app knows plus any made in Drive (a few levels deep). */
  async folders(id, { depth = 8 } = {}) {
    const p = this.get(id);
    if (!p) throw err(404, 'No such project');
    const base = this.outputsDir(id);
    if (base) {
      const found = [];
      const walk = (dir, rel, d) => {
        let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
          if (!e.isDirectory() || hiddenDir(e.name) || KIND_NAMES.has(e.name.toLowerCase())) continue; // Images | 3D | Video | Audio are output folders, not yours
          const r = [...rel, e.name];
          if (cleanFolder(r.join('/')) === null) continue;
          found.push(r.join('/'));
          if (d < depth) walk(path.join(dir, e.name), r, d + 1);
        }
      };
      walk(base, [], 1);
      for (const f of found) await this.noteFolder(id, f);
    }
    return p.folders || [];
  }

  /**
   * Batch 36: what a delete takes. {project} = the project; {project, folder} = a folder in it
   * (and its sub folders); {group} = a grouping folder in ACTIVE and every project in it.
   * Returns { kind, ids: project ids, folder, label }.
   */
  scope({ project, folder, group } = {}) {
    if (group != null && group !== '') {
      const parts = splitRel(group);
      if (!parts.length || parts.some((x) => !goodName(x) || hiddenDir(x))) throw err(400, 'Bad folder');
      const low = parts.join('/').toLowerCase();
      const ids = this.data.projects.filter((x) => x.rel.toLowerCase().startsWith(low + '/')).map((x) => x.id);
      this.abs(group);
      return { kind: 'group', ids, group: parts.join('/'), label: parts.at(-1) };
    }
    const p = this.get(project);
    if (!p) throw err(404, 'No such project');
    if (folder) {
      const f = cleanFolder(folder);
      if (!f) throw err(400, 'Bad folder');
      return { kind: 'folder', ids: [p.id], folder: f, label: `${p.name} › ${splitRel(f).join(' › ')}` };
    }
    return { kind: 'project', ids: [p.id], label: p.name };
  }

  /** Batch 36: a folder inside a project goes, with everything in it (Drive for Desktop: to the Drive trash). */
  async removeFolder(id, folder) {
    const p = this.get(id), f = cleanFolder(folder);
    if (!p || !f) throw err(400, 'Bad folder');
    const dir = this.folderDir(id, f);
    if (dir) await fs.promises.rm(dir, { recursive: true, force: true });
    const low = f.toLowerCase();
    p.folders = (p.folders || []).filter((x) => x.toLowerCase() !== low && !x.toLowerCase().startsWith(low + '/'));
    await this.#save();
  }

  /**
   * Batch 36: a project stops being one: its "__comfy outputs" and marker go, and its folder
   * too when nothing else is left in it (a project folder can hold your own files: those stay).
   * Returns { kept: true } when the folder stayed because of other files.
   */
  async removeProject(id) {
    const p = this.get(id);
    if (!p) throw err(404, 'No such project');
    let kept = false;
    let dir = null; try { dir = this.abs(p.rel); } catch {}
    if (dir && this.#readMarker(dir)?.id === p.id) {
      await fs.promises.rm(path.join(dir, OUTPUTS_DIR), { recursive: true, force: true });
      await fs.promises.rm(path.join(dir, MARKER), { force: true });
      kept = !(await rmdirIfEmpty(dir));
    }
    this.data.projects = this.data.projects.filter((x) => x.id !== id);
    await this.#save();
    return { kept };
  }

  /** Batch 36: a grouping folder goes when it is empty after its projects went (else it stays, with your files). */
  async removeGroup(group) {
    const dir = this.abs(group);
    if (dir === this.root) throw err(400, 'Bad folder');
    return { kept: !(await rmdirIfEmpty(dir, { deep: true })) };
  }

  /** "Apps › Cache" / "Unsorted" (for the viewer's Details). */
  label(id) { const p = id ? this.get(id) : null; return p ? [...splitRel(p.rel).slice(0, -1), p.name].join(' › ') : 'Unsorted'; }
}
