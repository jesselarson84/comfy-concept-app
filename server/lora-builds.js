// lora-builds.js - batch 41: the guided LoRA builder's saved projects (Build tab, app/js/ui/lora-builder.js).
// -----------------------------------------------------------------------------
// One JSON file per project in data/lora-builds/<id>.json (data/ is git-ignored). The app does all the work
// (it knows the presets and makes the pictures); the server only keeps the projects, so a build can be left
// and picked up later, also from another device. Like the video editor's projects.
//   GET    /api/lora-builds        summaries (name, type, step, progress bar, thumbnail)
//   POST   /api/lora-builds        { project }   new (the server gives the id)
//   GET    /api/lora-builds/:id    the whole project
//   PUT    /api/lora-builds/:id    { project }   save
//   DELETE /api/lora-builds/:id
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import { summary, BUILD_TYPES, CHANGES, STEPS, newProject } from '../app/js/lib/lora-build.js';

const ID = /^lb[a-z0-9]{3,24}$/;
const bad = (status, message) => Object.assign(new Error(message), { status });
const MAX_BYTES = 2 * 1024 * 1024;
const text = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const image = (i) => (i && typeof i === 'object' && i.filename && !/[\\/]|\.\./.test(String(i.filename)) && !/\.\.|:/.test(String(i.subfolder || ''))
  ? { filename: text(i.filename, 200), subfolder: text(i.subfolder || '', 200), type: ['input', 'output', 'temp'].includes(i.type) ? i.type : 'input' } : null);

/** Preset settings of a variation: short names, numbers and short strings only. */
const settingsOf = (s) => Object.fromEntries(Object.entries(s && typeof s === 'object' && !Array.isArray(s) ? s : {}).filter(([k, x]) => /^\w{1,24}$/.test(k) && (typeof x === 'number' || typeof x === 'string')).slice(0, 12).map(([k, x]) => [k, typeof x === 'string' ? x.slice(0, 80) : x]));

/** Free text the user may write on several lines (the ideas box splits on them). */
const lines = (s, n) => String(s ?? '').split('\n').map((l) => text(l, n)).join('\n').slice(0, n);
const requests = (a) => (Array.isArray(a) ? a : []).slice(-10).map((x) => text(x, 300)).filter(Boolean);
/** What the picture checks found (kept, so a reopened build does not check, or make again, everything it already did). */
const checksOf = (v) => ({
  checked: !!v.checked, attempt: Math.max(0, Math.min(2, Math.round(Number(v.attempt) || 0))), retry: v.retry ? 1 : 0, flag: text(v.flag, 40), soft: !!v.soft, sharp: Number.isFinite(v.sharp) ? v.sharp : undefined, note: text(v.note, 200),
  bg: v.bg && typeof v.bg === 'object' ? { ok: !!v.bg.ok, reason: text(v.bg.reason, 80), lum: Math.round(Number(v.bg.lum) || 0) } : null,
  eyes: v.eyes && typeof v.eyes === 'object' ? { ok: !!v.eyes.ok, same: !!v.eyes.same, problem: text(v.eyes.problem, 80) } : null,
});

/** A project from the app, checked: known keys only, sizes capped. */
export function cleanProject(p, id) {
  if (!p || typeof p !== 'object') throw bad(400, 'No project');
  const type = BUILD_TYPES.find((t) => t.id === p.type) || BUILD_TYPES[0];
  const vars = (Array.isArray(p.vars) ? p.vars : []).slice(0, 400).map((v) => ({
    id: text(v.id, 24) || 'v' + Math.random().toString(36).slice(2, 9), cat: text(v.cat, 24), label: text(v.label, 80), preset: text(v.preset, 80), prompt: text(v.prompt, 4000), // the stronger clean start and an edit with several requests are longer than 1200
    settings: settingsOf(v.settings), lora: /^[\w./\\ -]{0,160}$/.test(v.lora || '') ? v.lora || '' : '',
    from: Math.max(0, Math.min(50, Math.round(Number(v.from) || 0))), lap: Math.max(0, Math.round(Number(v.lap) || 0)), round: v.round === 2 ? 2 : v.round === 0 ? 0 : 1,
    status: ['waiting', 'making', 'done', 'failed'].includes(v.status) ? v.status : 'waiting', pick: v.pick === 'keep' || v.pick === 'reject' ? v.pick : null, reason: text(v.reason, 40),
    src: image(v.src), promptId: text(v.promptId, 80) || null, historyId: text(v.historyId, 80) || null, image: image(v.image), error: text(v.error, 200), srcLabel: text(v.srcLabel, 40),
    ...(v.after ? { after: text(v.after, 40) } : {}), ...checksOf(v), ...(v.root || v.instructions ? { root: image(v.root), instructions: requests(v.instructions) } : {}),
  }));
  const counts = {};
  for (const [k, n] of Object.entries(p.counts && typeof p.counts === 'object' ? p.counts : {})) if (/^\w{1,24}$/.test(k)) counts[k] = Math.max(0, Math.min(40, Math.round(Number(n) || 0)));
  return {
    id, name: text(p.name, 60), type: type.id, kind: type.kind, step: STEPS.includes(p.step) ? p.step : 'pictures',
    starts: (Array.isArray(p.starts) ? p.starts : []).slice(0, 12).map(image).filter(Boolean),
    trigger: text(p.trigger, 24).replace(/[^\p{L}\p{N}_-]/gu, ''), classWord: text(p.classWord, 24).toLowerCase().replace(/[^a-z\s-]/g, '').trim(),
    fproject: /^[\w-]{0,80}$/.test(p.fproject || '') ? p.fproject || '' : '', keepNote: text(p.keepNote, 200), baseImg: image(p.baseImg), look: text(p.look, 400), keeps: Array.isArray(p.keeps) ? p.keeps.slice(0, 8).map((k) => text(k, 20)).filter((k) => /^\w+$/.test(k)) : undefined, counts, countsTouched: !!p.countsTouched, vars,
    total: Number.isFinite(p.total) ? Math.max(0, Math.min(40, Math.round(p.total))) : undefined, changes: Array.isArray(p.changes) ? CHANGES.map((c) => c.id).filter((id) => p.changes.includes(id)) : undefined, ideas: lines(p.ideas, 400), identity: text(p.identity, 300), baseSkipped: !!p.baseSkipped, baseEdits: requests(p.baseEdits),
    round: p.round === 2 ? 2 : 1, trainedSlug: /^[\w-]{0,60}$/.test(p.trainedSlug || '') ? p.trainedSlug || '' : '', trainedFamily: /^[\w-]{1,20}$/.test(p.trainedFamily || '') ? p.trainedFamily : '', trainedTrigger: text(p.trainedTrigger, 24).replace(/[^\p{L}\p{N}_-]/gu, ''), trainAfter: Math.max(0, Number(p.trainAfter) || 0),
    createdAt: Number(p.createdAt) || Date.now(), updatedAt: Date.now(),
  };
}

// Kid mode: the texts of a build a kid device sees only for its own builds (names, types and pictures stay visible).
const KID_TEXT = ['look', 'keepNote', 'ideas', 'identity'], KID_VAR_TEXT = ['prompt', 'label', 'instructions'];
const blank = (o, keys) => ({ ...o, ...Object.fromEntries(keys.filter((k) => o[k]).map((k) => [k, Array.isArray(o[k]) ? [] : ''])) });
export const kidBuild = (p) => ({ ...blank(p, KID_TEXT), vars: p.vars.map((v) => blank(v, KID_VAR_TEXT)), other: true });
/** A kid device's save, with the stored text put back where it was sent none of it (own false) or a placeholder (hidden). */
export function keepBuildText(sent, was, { own, hidden }) {
  const shown = (s, w) => (s === hidden && typeof w === 'string' ? w : !s || !w || typeof s !== 'object' || typeof w !== 'object' ? s
    : Array.isArray(s) ? s.map((x, i) => shown(x, w[i])) : Object.fromEntries(Object.entries(s).map(([k, x]) => [k, shown(x, w[k])])));
  const keep = (s, w, keys) => (!s || !w ? s : { ...shown(s, w), ...(own ? {} : Object.fromEntries(keys.filter((k) => w[k]).map((k) => [k, w[k]]))) });
  const old = new Map(was.vars.map((v) => [v.id, v]));
  const { vars, ...rest } = sent;
  return { ...keep(rest, was, KID_TEXT), vars: (Array.isArray(vars) ? vars : []).map((v) => keep(v, old.get(v?.id), KID_VAR_TEXT)) };
}

export function createLoraBuilds({ dataDir, trainer = null, log = () => {} }) {
  const dir = path.join(dataDir, 'lora-builds');
  const file = (id) => path.join(dir, `${id}.json`);
  const read = (id) => { try { return JSON.parse(fs.readFileSync(file(id), 'utf8')); } catch { return null; } };

  function trainingOf(p) {
    if (p.step !== 'training' || !p.trainedSlug || !trainer) return null;
    try {
      // Batch 42: round 2 trains the final LoRA under the same slug: prefer a running/waiting job, else the newest one
      // Batch 43: only jobs queued after this build's last Open in Train (trainAfter, the PC's clock)
      const all = (trainer.view?.().jobs || []).filter((x) => x.slug === p.trainedSlug && (!p.trainAfter || (Number(x.createdAt) || 0) > p.trainAfter));
      const j = all.find((x) => x.running) || all.find((x) => x.state === 'waiting') || all[all.length - 1];
      return j ? { state: j.state, running: j.running, value: j.value, max: j.max } : null;
    } catch { return null; }
  }

  function list() {
    let names = [];
    try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { /* none yet */ }
    const out = [];
    for (const n of names) {
      const p = read(n.replace(/\.json$/, ''));
      if (p) out.push(summary(p, { training: trainingOf(p) }));
    }
    return { builds: out.sort((a, b) => b.updatedAt - a.updatedAt) };
  }

  const get = (id) => { if (!ID.test(id)) throw bad(404, 'Not found'); const p = read(id); if (!p) throw bad(404, 'Not found'); return p; };

  function save(id, body, { create = false, device } = {}) {
    // Batch 42: an autosave (put) for a build that was deleted must not bring it back.
    if (!create && !fs.existsSync(file(id))) throw bad(404, 'Not found');
    const p = { ...cleanProject(body?.project ?? body, id), device }; // device: the tag of the device that made it (server/index.js), never the client's
    if (JSON.stringify(p).length > MAX_BYTES) throw bad(413, 'This build is too big to save');
    fs.mkdirSync(dir, { recursive: true });
    const tmp = file(id) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(p));
    fs.renameSync(tmp, file(id));
    return p;
  }

  function create(body, device) {
    const seed = newProject({ type: body?.project?.type });
    const id = seed.id;
    return save(id, { project: { ...seed, ...(body?.project || {}), id } }, { create: true, device });
  }

  function put(id, body, device) {
    if (!ID.test(id)) throw bad(404, 'Not found');
    return save(id, body, { device: read(id)?.device || device });
  }

  function remove(id) {
    if (!ID.test(id) || !read(id)) throw bad(404, 'Not found');
    fs.rmSync(file(id), { force: true });
    log(`lora-builds: deleted ${id}`);
    return { ok: true };
  }

  return { list, get, create, put, remove };
}
