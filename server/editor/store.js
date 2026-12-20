// store.js - edit projects (video editor): one small JSON file per edit in the
// project's "__comfy outputs/Edits" folder (ACTIVE/__Comfy UI/Edits with no
// project). Only History ids and file names are in it, never paths, and the
// originals are never touched.
// Saving carries the revision it started from: an edit changed on another device
// in between is refused (409) instead of overwritten. The last 20 versions of
// every edit are kept on the PC (data/editor/versions).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sanitize, summary } from '../../app/js/lib/edit-model.js';

export const EDITS_DIR = 'Edits';
const EXT = '.edit.json';
const err = (status, message, extra) => Object.assign(new Error(message), { status, ...extra });
const okId = (id) => /^e_[a-f0-9]{8,24}$/.test(id);

/** Temp file + rename, tried again while Google Drive holds the file. */
async function writeSafe(file, text) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.promises.writeFile(tmp, text);
  for (let i = 1; ; i++) {
    try { await fs.promises.rename(tmp, file); return; } catch (e) {
      if (i >= 5 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
      await new Promise((r) => setTimeout(r, 100 * i));
    }
  }
}

export function createEditStore({ projects, dataDir, now = Date.now }) {
  const versions = path.join(dataDir, 'editor', 'versions');
  let chain = Promise.resolve(); // one write at a time: two saves can never both pass the revision check
  const locked = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

  const need = () => { if (!projects.available()) throw err(503, 'Google Drive is not available on the PC.'); };
  const dirOf = (projectId) => {
    const base = projects.outputsDir(projectId || null);
    if (!base) throw err(404, 'The folder of that project was not found on Drive');
    return path.join(base, EDITS_DIR);
  };
  const read = (file) => { try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); return okId(d?.id) ? d : null; } catch { return null; } };
  function filesIn(projectId) {
    let dir; try { dir = dirOf(projectId); } catch { return []; }
    let ents; try { ents = fs.readdirSync(dir); } catch { return []; }
    return ents.filter((n) => n.endsWith(EXT) && okId(n.slice(0, -EXT.length))).map((n) => ({ project: projectId, file: path.join(dir, n) }));
  }
  /** Batch 43: how many edits the projects hold (null = the no-project folder), for the delete confirm. */
  const countIn = (ids) => (projects.available() ? ids.reduce((n, id) => n + filesIn(id).length, 0) : 0);
  const allFiles = () => [null, ...projects.list().filter((p) => !p.missing).map((p) => p.id)].flatMap(filesIn);
  function find(id) {
    need();
    if (!okId(id)) throw err(404, 'No such edit');
    for (const pid of [null, ...projects.list().filter((p) => !p.missing).map((p) => p.id)]) {
      let file; try { file = path.join(dirOf(pid), id + EXT); } catch { continue; }
      const d = read(file);
      if (d) return { file, doc: { ...d, project: pid } }; // the folder it sits in decides the project (renames, moves)
    }
    throw err(404, 'No such edit');
  }
  const full = (stored, pid) => ({ ...sanitize({ ...stored, project: pid }), rev: Number(stored.rev) || 1, updatedAt: Number(stored.updatedAt) || 0, createdAt: Number(stored.createdAt) || 0, exportedAt: Number(stored.exportedAt) || 0 });

  async function keepVersion(id, stored) {
    const dir = path.join(versions, id);
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(path.join(dir, `${now()}-${stored.rev || 0}.json`), JSON.stringify(stored));
    const old = (await fs.promises.readdir(dir)).sort().slice(0, -20);
    for (const n of old) await fs.promises.rm(path.join(dir, n), { force: true });
  }

  return {
    available: () => projects.available(),
    countIn,
    /** Every edit, newest first (light: what the list and Files need). */
    list() {
      if (!projects.available()) return [];
      return allFiles().flatMap(({ project, file }) => {
        const d = read(file);
        if (!d) return [];
        const e = full(d, project);
        return [{ id: e.id, project, folder: e.folder, name: e.name, rev: e.rev, updatedAt: e.updatedAt, exportedAt: e.exportedAt, aspect: e.aspect, ...summary(e) }];
      }).sort((a, b) => b.updatedAt - a.updatedAt);
    },
    get(id) { const { doc } = find(id); return full(doc, doc.project); },
    create: (input = {}) => locked(async () => {
      need();
      const project = input.project && projects.get(input.project) ? input.project : null;
      const doc = sanitize({ ...input, project, id: 'e_' + crypto.randomBytes(8).toString('hex') });
      const stored = { ...doc, rev: 1, createdAt: now(), updatedAt: now(), exportedAt: 0 };
      await writeSafe(path.join(dirOf(project), doc.id + EXT), JSON.stringify(stored, null, 1));
      return stored;
    }),
    /** Save `input` made from revision `rev`. force skips the check ("Save mine" over theirs is never offered; used for exportedAt). */
    save: (id, input, rev) => locked(async () => {
      const { file, doc: old } = find(id);
      if ((Number(old.rev) || 1) !== Number(rev)) throw err(409, 'This edit was changed on another device.', { current: full(old, old.project) });
      const doc = sanitize({ ...input, id, project: old.project });
      const stored = { ...doc, rev: (Number(old.rev) || 1) + 1, createdAt: old.createdAt || now(), updatedAt: now(), exportedAt: old.exportedAt || 0 };
      await keepVersion(id, old);
      await writeSafe(file, JSON.stringify(stored, null, 1));
      return stored;
    }),
    markExported: (id) => locked(async () => {
      const { file, doc } = find(id);
      await writeSafe(file, JSON.stringify({ ...doc, exportedAt: now() }, null, 1));
    }),
    remove: (id) => locked(async () => {
      const { file, doc } = find(id);
      await keepVersion(id, doc);
      await fs.promises.rm(file, { force: true });
    }),
  };
}
