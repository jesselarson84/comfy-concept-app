// builds3d.js - COMFY-617: 3D builds. One item of a picture becomes a Blender model (the screen: app/js/ui/builds3d.js).
// -----------------------------------------------------------------------------
// Every build is a folder on this PC, data/builds3d/<id>/ (data/ is git-ignored):
//   build.json   what the app shows (step, texts, checks, costs)
//   picture.png, whole.png, ref1.jpg.., view_front.png.., render.png, model.blend / .glb / .fbx / .edges (the real edges, for the wireframe)
// The PC does the work, not the phone: a step goes on while the app is closed, one step at a time over all builds.
// How the pictures are made is in builds3d/pipeline.js, how Claude builds in builds3d/blender.js.
//   GET    /api/builds3d                 the list, newest first
//   POST   /api/builds3d                 { picture, box, what, name, height, note }  new; starts finding the whole item
//   GET    /api/builds3d/:id             one build     PATCH { name, what, note, height }     DELETE
//   GET    /api/builds3d/:id/f/<file>    a file of the build (pictures, model.glb)
//   POST   /api/builds3d/:id/ask         { text }      Claude looks at the whole item and says what it would change
//   POST   /api/builds3d/:id/whole       { change? }   make the whole item (again)
//   POST   /api/builds3d/:id/views       { only? }     make the six views, or one again
//   POST   /api/builds3d/:id/accept      the views are good: on to Blender
//   POST   /api/builds3d/:id/build       { plan? }     Claude Opus 5.6 builds it: with API credit, or plan: with Claude Code on the PC
//   POST   /api/builds3d/:id/change      { text, plan? }  Claude changes the finished model
//   POST   /api/builds3d/:id/stop        stop what runs
//   POST   /api/builds3d/:id/export      { folder, formats }  copy the finished model into a Google Drive folder
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { VIEWS, FORMATS, MAX_ROUNDS, TIMES, cleanBox, cleanFields, progressOf, buildAt, timesFrom, timesOf } from '../app/js/lib/build3d.js';
import { driveRoot, resolveDriveFolder, relDriveFolder, openUnique } from './drive.js';

const ID = /^b3[a-z0-9]{10}$/;
/** The only files of a build the app may ask for. */
const FILE = /^(picture|whole|render|ref[1-8]|view_(front|back|left|right|top|bottom))\.(png|jpg|webp)$|^model\.(blend|glb|fbx|edges)$/;
const TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', glb: 'model/gltf-binary', blend: 'application/octet-stream', fbx: 'application/octet-stream', edges: 'application/octet-stream' };
const bad = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const line = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * @param o.dataDir
 * @param o.pipeline   { whole(ctx), views(ctx) }: the picture steps (builds3d/pipeline.js)
 * @param o.blender    { ready({ plan }), build(ctx) }: the Blender step (builds3d/blender.js)
 * @param o.askClaude({ dir, b, text }) -> { reply, change, costUsd }: the talk on the Whole item step
 * @param o.fetchPicture(image) -> { buf, ext }   the full-size picture the build starts from
 * @param o.blocked()  a reason the graphics card may not be used now, or null
 */
export function createBuilds3d({ dataDir, pipeline, blender, askClaude, fetchPicture, driveDir, blocked = () => null, log = () => {}, now = () => Date.now(), waitMs = 5000 }) {
  const root = path.join(dataDir, 'builds3d');
  const dirOf = (id) => path.join(root, id);
  const file = (id) => path.join(dirOf(id), 'build.json');
  const cache = new Map();
  /** The step being worked on, and those waiting for it. */
  let running = null, timer = null, closed = false;
  const waiting = [];

  function read(id) {
    if (!ID.test(id)) return null;
    if (cache.has(id)) return cache.get(id);
    let b; try { b = JSON.parse(fs.readFileSync(file(id), 'utf8')); } catch { return null; }
    // The app was restarted in the middle of a step: nothing is running any more.
    if (b.job) { b.error = 'The app on the PC restarted in the middle of this. Start the step again.'; b.job = null; }
    cache.set(id, b);
    return b;
  }
  const get = (id) => { const b = read(id); if (!b) throw bad(404, 'Not found'); return b; };
  function save(b, { touch = true } = {}) {
    if (touch) b.updatedAt = now();
    cache.set(b.id, b);
    fs.mkdirSync(dirOf(b.id), { recursive: true });
    const tmp = file(b.id) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(b));
    fs.renameSync(tmp, file(b.id));
    return b;
  }
  /** Changes when the file changes, so the app may keep a picture and still sees a new one. */
  const stamp = (id, name) => { try { return Math.round(fs.statSync(path.join(dirOf(id), name)).mtimeMs).toString(36); } catch { return null; } };

  /** What the app gets: the build, with the files that exist. */
  function view(b) {
    const { device, ...rest } = b;
    const files = {};
    try { for (const n of fs.readdirSync(dirOf(b.id))) if (FILE.test(n)) files[n] = stamp(b.id, n); } catch { /* no folder yet */ }
    return { ...rest, files, now: now() };
  }
  function summary(b) {
    const v = view(b), has = (n) => (v.files[n] ? n : null);
    return { id: b.id, name: b.name, step: b.step, error: b.error || '', job: b.job, height: b.height, model: b.model ? { parts: b.model.parts } : null, updatedAt: b.updatedAt,
      thumb: (b.step === 'model' && has('render.png')) || has('whole.png') || has(b.pictureFile), files: v.files, progress: progressOf(b, now()) };
  }
  function ids() { try { return fs.readdirSync(root).filter((n) => ID.test(n)); } catch { return []; } }
  const list = () => ({ builds: ids().map(read).filter(Boolean).map(summary).sort((a, b) => b.updatedAt - a.updatedAt) });

  // ---- the work, one step at a time ---------------------------------------------------
  function start(b, kind, run, extra = {}) {
    if (b.job) throw bad(409, 'The PC is still working on this build');
    b.error = '';
    b.job = { kind, state: 'waiting', label: '', frac: 0, at: now(), ...extra };
    save(b);
    waiting.push({ b, run, stop: new AbortController() });
    next();
    return view(b);
  }
  async function next() {
    if (running || closed || !waiting.length) return;
    const task = waiting[0], { b } = task;
    const why = blocked();
    if (why) {
      if (b.job.label !== `Waiting: ${why}`) { b.job.label = `Waiting: ${why}`; save(b, { touch: false }); }
      clearTimeout(timer); timer = setTimeout(next, waitMs); timer.unref?.();
      return;
    }
    waiting.shift(); running = task;
    b.job.state = 'running'; b.job.startedAt = now(); b.job.label = ''; save(b);
    const progress = (p) => { if (b.job && !task.stop.signal.aborted) { Object.assign(b.job, p); save(b, { touch: false }); } };
    try {
      await task.run({ dir: dirOf(b.id), b, signal: task.stop.signal, progress });
      b.error = '';
    } catch (e) {
      if (!task.stop.signal.aborted) { log(`builds3d ${b.id}: ${b.job?.kind}: ${e.stack || e.message}`); b.error = e.status || e.plain ? e.message : `This step did not work: ${line(e.message, 300)}`; }
    }
    b.job = null; running = null;
    if (!task.gone) save(b);
    next();
  }
  function stop(id) {
    const b = get(id);
    const i = waiting.findIndex((t) => t.b === b);
    if (i >= 0) { waiting.splice(i, 1); b.job = null; return view(save(b)); }
    if (running?.b === b) { b.job.label = 'Stopping'; running.stop.abort(); }
    return view(b);
  }

  // ---- the steps -------------------------------------------------------------------------
  async function create(body = {}, device) {
    const box = cleanBox(body.box);
    if (!box) throw bad(400, 'Drag a box around the item first');
    const f = cleanFields(body);
    if (f.what.length < 2) throw bad(400, 'Say what the item is');
    const pic = await fetchPicture(body.picture);
    const id = 'b3' + crypto.randomBytes(8).toString('hex').slice(0, 10);
    fs.mkdirSync(dirOf(id), { recursive: true });
    const pictureFile = `picture.${pic.ext}`;
    fs.writeFileSync(path.join(dirOf(id), pictureFile), pic.buf);
    const b = { id, ...f, picture: body.picture, pictureFile, box, step: 'item', job: null, error: '', whole: null, views: {}, build: null, model: null, costUsd: 0, createdAt: now(), updatedAt: now(), device };
    save(b);
    return whole(id, {});
  }

  function whole(id, { change } = {}) {
    const b = get(id), c = line(change, 400);
    return start(b, 'whole', async (ctx) => {
      const r = await pipeline.whole({ ...ctx, change: c });
      const old = b.whole || {};
      b.whole = { hidden: line(r.hidden, 300), refs: r.refs || 0, changes: [...(old.changes || []), ...(c ? [c] : [])].slice(-10), chat: old.chat || [] };
      for (const m of b.whole.chat) if (m.change) m.used = true;
      // The views and the model were made from the item as it was.
      b.views = {}; b.step = 'whole';
      for (const v of VIEWS) fs.rmSync(path.join(dirOf(id), `view_${v}.png`), { force: true });
    });
  }

  async function ask(id, { text } = {}) {
    const b = get(id), t = line(text, 600);
    if (!t) throw bad(400, 'Say what looks wrong first');
    if (b.job) throw bad(409, 'The PC is still working on this build');
    if (!b.whole) throw bad(409, 'There is no completed item yet');
    const r = await askClaude({ dir: dirOf(id), b, text: t });
    if (read(id) !== b) throw bad(404, 'Not found'); // deleted meanwhile
    b.costUsd = (b.costUsd || 0) + (r.costUsd || 0);
    b.whole.chat = [...(b.whole.chat || []), { role: 'you', text: t }, { role: 'claude', text: line(r.reply, 1200), change: line(r.change, 400) }].slice(-20);
    return view(save(b));
  }

  function views(id, { only } = {}) {
    const b = get(id);
    if (!b.whole) throw bad(409, 'There is no completed item yet');
    const one = VIEWS.includes(only) ? only : null;
    return start(b, 'views', async (ctx) => {
      const r = await pipeline.views({ ...ctx, only: one });
      b.views = { ...(one ? b.views : {}), ...r.views };
      // One view made again does not take a finished model, or the Blender step, off the screen.
      if (!one || !['blender', 'model'].includes(b.step)) b.step = 'views';
    }, one ? { view: one } : {});
  }

  function accept(id) {
    const b = get(id);
    if (b.job) throw bad(409, 'The PC is still working on this build');
    if (!VIEWS.every((v) => b.views[v])) throw bad(409, 'The six views are not all there yet');
    b.step = 'blender'; b.error = '';
    return view(save(b));
  }

  /** What earlier builds on this PC took, for the bar: { build: [...], change: [...] }, the last ten of each. */
  const timesFile = path.join(root, 'times.json');
  function took() { try { const t = JSON.parse(fs.readFileSync(timesFile, 'utf8')); return { build: t.build || [], change: t.change || [] }; } catch { return { build: [], change: [] }; } }
  function remember(kind, t) {
    if (!t) return;
    const all = took(); all[kind] = [...all[kind], t].slice(-10);
    try { fs.writeFileSync(timesFile, JSON.stringify(all)); } catch (e) { log(`builds3d: times: ${e.message}`); }
  }

  /** change: null = build it from the views; a text = change the finished model. */
  function build(id, { text, plan: own } = {}, changing = false) {
    const b = get(id), plan = own === true, change = changing ? line(text, 600) : '';
    if (changing && !change) throw bad(400, 'Say what to change');
    if (changing && !b.model) throw bad(409, 'There is no finished model yet');
    if (!changing && !VIEWS.every((v) => b.views[v])) throw bad(409, 'The six views are not all there yet');
    blender.ready({ plan });
    const kind = change ? 'change' : 'build';
    return start(b, 'build', async (ctx) => {
      const marks = [];
      const before = b.costUsd || 0;
      const spent = (usd) => { b.costUsd = before + usd; };
      const r = await blender.build({ ...ctx, change, plan, spent, progress: (p) => {
        if (p.costUsd !== undefined) spent(p.costUsd);
        const next = p.phase !== undefined && p.phase !== marks.at(-1)?.[0]; // a script that failed is run again in the same phase
        if (next) marks.push([p.phase, now()]);
        ctx.progress(next ? { ...p, phaseAt: now(), ...(marks.length > 1 ? { leftMax: buildAt(b.job, now()).left } : {}) } : p);
      } });
      remember(kind, timesFrom(marks, now()));
      finish(b, { ...r, by: plan ? 'plan' : 'app' });
      if (change) b.model.changes = [...(b.model.changes || []), change].slice(-10);
    }, { stage: 0, round: 0, phase: 0, costUsd: 0, plan, times: timesOf(TIMES[kind], took()[kind]), maxRounds: change ? 3 : MAX_ROUNDS, ...(change ? { change } : {}) });
  }
  function finish(b, r) {
    const height = b.model?.changes ? { changes: b.model.changes } : {};
    b.model = { ...height, parts: r.parts, faces: r.faces, heightM: r.heightM, match: r.match || null, corner: r.corner || null, notes: line(r.notes, 600), costUsd: r.costUsd || 0, seconds: r.seconds || 0, by: r.by || 'app', at: now() };
    b.step = 'model';
  }
  function patch(id, body = {}) {
    const b = get(id);
    const f = cleanFields({ name: b.name, what: b.what, note: b.note, height: b.height, ...body });
    Object.assign(b, { ...f, what: f.what || b.what });
    return view(save(b));
  }
  function remove(id) {
    const b = get(id);
    if (running?.b === b) { running.gone = true; running.stop.abort(); }
    const i = waiting.findIndex((t) => t.b === b); if (i >= 0) waiting.splice(i, 1);
    cache.delete(id);
    fs.rmSync(dirOf(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    log(`builds3d: deleted ${id}`);
    return { ok: true };
  }

  /** Copies the finished model into a folder of Google Drive (the only place it is exported to); nothing there is overwritten. */
  async function exportTo(id, { folder, formats } = {}) {
    const b = get(id);
    if (!b.model) throw bad(409, 'There is no finished model yet');
    if (typeof folder !== 'string') throw bad(400, 'Choose a Google Drive folder');
    const want = FORMATS.filter((f) => (Array.isArray(formats) ? formats : ['blend']).includes(f.id));
    if (!want.length) throw bad(400, 'Choose at least one file type');
    const missing = want.find((f) => !stamp(id, `model.${f.id}`));
    if (missing) throw bad(404, `The ${missing.label} file of this model is not on the PC`);
    const base = driveRoot(driveDir), dir = resolveDriveFolder(base, folder);
    const stem = b.name.replace(/[\\/:*?"<>|]/g, '').replace(/[. ]+$/, '').trim() || '3D build';
    const names = [];
    for (const f of want) {
      const out = openUnique(dir, `${stem}.${f.id}`);
      fs.closeSync(out.fd);
      try { await fs.promises.copyFile(path.join(dirOf(id), `model.${f.id}`), out.full); } catch (e) {
        fs.rmSync(out.full, { force: true }); // only the empty file made just now
        throw bad(502, `Could not copy to Google Drive: ${e.message}`);
      }
      names.push(out.name);
    }
    b.exportedTo = relDriveFolder(base, dir); save(b);
    return { names, folder: b.exportedTo };
  }

  /** -> { path, type } of a file of a build, or a 404. */
  function fileOf(id, name) {
    const b = get(id);
    if (!FILE.test(name)) throw bad(404, 'Not found');
    const p = path.join(dirOf(b.id), name);
    if (!fs.existsSync(p)) throw bad(404, 'Not found');
    return { path: p, type: TYPES[name.split('.').pop()] };
  }

  /** The API. -> what to answer, or undefined for an unknown route. ctx.device: who asks. */
  async function handle(method, sub, body, ctx = {}) {
    if (sub === '') return method === 'GET' ? list() : method === 'POST' ? create(body, ctx.device) : undefined;
    const [id, act, ...more] = sub.split('/');
    if (more.length) return undefined;
    if (!act) {
      if (method === 'GET') return view(get(id));
      return method === 'PATCH' ? patch(id, body) : method === 'DELETE' ? remove(id) : undefined;
    }
    if (method !== 'POST') return undefined;
    switch (act) {
      case 'whole': return whole(id, body);
      case 'ask': return ask(id, body);
      case 'views': return views(id, body);
      case 'accept': return accept(id);
      case 'build': return build(id, body);
      case 'change': return build(id, body, true);
      case 'stop': return stop(id);
      case 'export': return exportTo(id, body);
      default: return undefined;
    }
  }

  function close() { closed = true; clearTimeout(timer); waiting.length = 0; running?.stop.abort(); }
  return { handle, list, get, view, fileOf, deviceOf: (id) => read(id)?.device, close, busy: () => !!running };
}

/** A build made on another device, for a kid device: the pictures and the name, not what was typed or said. */
export const kidBuild3d = (b) => ({ ...b, what: b.name, note: '', job: b.job && { ...b.job, change: '' }, whole: b.whole && { ...b.whole, hidden: '', changes: [], chat: [] }, model: b.model && { ...b.model, notes: '', changes: [] }, other: true });
