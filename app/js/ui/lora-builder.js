// lora-builder.js - batch 41: the Build tab of the LoRAs screen, a guided way from ONE good picture to a
// trained LoRA. It holds the user's hand and keeps them in charge at every step:
//   Projects  saved builds (like the video editor's), each with a thin progress bar (blue = waiting for you,
//             amber = the PC is working); several can be in progress, only one trains at a time
//   Type      what is being made (Character, Style, Theme, Environment, Architecture, Mood, Asset, Concept)
//   Pictures  1+ starting pictures from Camera / Files on the device / Comfy UI; name, trigger + class word
//   Plan      how many new pictures of what (Camera Angles + the Klein edit preset)
//   Making    the PC makes them; picking can start while it works
//   Pick      big picture, Keep or Reject (swipe too), a reason for rejects
//   Gaps      what is still missing; make more, or go on
//   Hand off  the kept pictures, name, trigger and type go to the Train tab; nothing starts until the user taps
//   Round 2   with the rough LoRA trained: make more with it, pick again, train the final one
// The logic (plans, progress, coverage) is in lib/lora-build.js; the saved projects in server/lora-builds.js.
// The pictures are made by main.js (generate): the same presets and queue as the Run button.
// -----------------------------------------------------------------------------
import { h } from './dom.js';
import { openLayer } from './layers.js';
import { viewUrl } from '../comfy-client.js';
import { confirmDialog } from './history-view.js';
import { splitOutputs } from '../lib/outputs.js';
import { slugify, defaultTrigger, cleanTrigger, cleanClassWord, triggerAdvice, useLine } from '../lib/loras.js';
import {
  BUILD_TYPES, typeOf, categoriesFor, planVariations, planRound2, makeMinutes, keptSet, coverage, hasBackView, counts as countsOf, progressOf,
  newProject, triggerOf, classOf, STEP_LABEL, TRAIN_MIN, TRAIN_MAX, ROUGH_STEPS, FINAL_STEPS, defaultCounts,
} from '../lib/lora-build.js';

const REASONS = ['Not the same character', 'Bad hands or body', 'Wrong style', 'Blurry or noisy', 'Not what I asked'];
const SHOW = ['pictures', 'plan', 'making', 'pick', 'gaps', 'handoff'];

export class LoraBuilder {
  /**
   * @param o.m          the LoraManager (toast, body, queue, setTab, draft)
   * @param o.req        JSON fetch helper (throws with the server's message)
   * @param o.shrink, o.upload   picture helpers of the LoRA screen
   * @param o.generate   async ({ preset, prompt, settings, image, lora }) -> a queue item { key, promptId, historyId }
   * @param o.queue, o.comfy     the job queue (change events) and the ComfyUI client (history)
   * @param o.fromComfy  (max, onPickMany) the app's own Files picker
   */
  constructor({ m, req, shrink, upload, generate, queue, comfy, fromComfy }) {
    Object.assign(this, { m, req, shrink, upload, generate, queue, comfy, fromComfy });
    this.list = null;        // /api/lora-builds
    this.p = null;           // the open project
    this.view = 'list';      // 'list' | 'new' | 'project'
    this.files = [];         // new starting pictures not uploaded yet
    this.byKey = new Map();  // queue item key -> variation id
    this.layer = null;
    this.timer = null;
    this.lastReject = null;
    this.newType = 'character';
    this.error = '';
    this.queue?.addEventListener('change', () => this.#fromQueue());
  }

  get on() { return this.m.tab === 'build' && !this.m.root.hidden; }
  paintLater() { if (this.on) this.m.paint(); }
  toast(msg, ms) { this.m.toast(msg, ms); }

  // ---- loading and saving ---------------------------------------------------------
  async load() {
    try { this.list = (await this.req('GET', '/api/lora-builds')).builds; this.listError = ''; } catch (e) { this.listError = e.message; }
  }

  async save() {
    const p = this.p; if (!p) return;
    clearTimeout(this.saveTimer);
    try { const s = await this.req('PUT', `/api/lora-builds/${p.id}`, { project: p }); p.updatedAt = s.updatedAt; } catch (e) { this.toast(`Could not save the build: ${e.message}`, 6000); }
  }
  saveSoon() { clearTimeout(this.saveTimer); this.saveTimer = setTimeout(() => this.save(), 600); }

  /** Called when the tab opens or the LoRA screen refreshes. */
  async refresh() { await this.load(); if (this.p) await this.syncHistory(); this.#poll(); this.paintLater(); }

  #poll() {
    clearInterval(this.timer); this.timer = null;
    if (!this.p || !this.p.vars?.some((v) => v.status === 'making')) return;
    this.timer = setInterval(async () => { if (!this.p || document.hidden) return; await this.syncHistory(); this.paintLater(); if (!this.p?.vars.some((v) => v.status === 'making')) { clearInterval(this.timer); this.timer = null; } }, 5000);
  }
  stop() { clearInterval(this.timer); this.timer = null; }

  // ---- making pictures: follow the queue and ComfyUI's history -----------------------
  #fromQueue() {
    if (!this.p || !this.byKey.size) return;
    let changed = false;
    for (const [key, id] of this.byKey) {
      const it = this.queue.items.find((i) => i.key === key);
      const v = this.p.vars.find((x) => x.id === id);
      if (!it || !v) continue;
      if (it.promptId && v.promptId !== it.promptId) { v.promptId = it.promptId; changed = true; }
      if (it.historyId && v.historyId !== it.historyId) { v.historyId = it.historyId; changed = true; }
      if (it.status === 'done' && it.image && v.status !== 'done') { v.status = 'done'; v.image = { filename: it.image.filename, subfolder: it.image.subfolder || '', type: it.image.type || 'output' }; this.byKey.delete(key); changed = true; }
      else if ((it.status === 'error' || it.status === 'cancelled') && v.status === 'making') { v.status = 'failed'; v.error = it.error || it.status; this.byKey.delete(key); changed = true; }
    }
    if (changed) { this.saveSoon(); this.paintLater(); }
  }

  /** After a reload (or while away): ask ComfyUI's history for the pictures that were being made. */
  async syncHistory() {
    const p = this.p; if (!p) return;
    let changed = false, q = null;
    const live = new Set(this.byKey.values()); // followed by the queue's own events
    for (const v of p.vars) {
      if (v.status !== 'making' || !v.promptId || live.has(v.id)) continue;
      const hst = await this.comfy.history(v.promptId).catch(() => null);
      const imgs = splitOutputs(hst?.outputs || {}).images || [];
      const img = imgs.find((i) => i.type !== 'temp') || imgs[0];
      if (img) { v.status = 'done'; v.image = { filename: img.filename, subfolder: img.subfolder || '', type: img.type || 'output' }; changed = true; }
      else if (hst?.status?.status_str === 'error') { v.status = 'failed'; v.error = 'ComfyUI failed on this one'; changed = true; }
      else if (!hst) {
        q ||= await this.comfy.queueState?.().catch(() => null);
        if (q && !q.has(v.promptId)) { v.status = 'failed'; v.error = 'It was lost (ComfyUI restarted?)'; changed = true; }
      }
    }
    if (changed) this.saveSoon();
  }

  /** Send every waiting variation to ComfyUI, one after another (the PC works through them). */
  async submitWaiting() {
    const p = this.p; if (!p || this.submitting) return;
    const waiting = p.vars.filter((v) => v.status === 'waiting');
    if (!waiting.length) return;
    this.submitting = true;
    try {
      try {
        const t = await this.req('GET', '/api/train/status');
        if (t.running) { this.toast(`A LoRA ("${t.name}") is training. Nothing else may use the graphics card meanwhile, so no pictures are made until it is done.`, 8000); return; }
      } catch { /* an older server: carry on */ }
      for (const v of waiting) {
        if (this.p !== p) return;
        try {
          const lora = v.lora ? { file: v.lora, strength: 1 } : null;
          const keepNote = p.keepNote && !lora ? ` Also keep: ${p.keepNote}.` : '';
          const it = await this.generate({ preset: v.preset, prompt: `${v.prompt}${keepNote}`.trim(), settings: v.settings, image: lora ? null : p.starts[v.from] || p.starts[0], lora });
          v.status = 'making'; v.promptId = it.promptId || null; v.historyId = it.historyId || null;
          this.byKey.set(it.key, v.id);
        } catch (e) { v.status = 'failed'; v.error = e.message || 'Could not queue it'; this.toast(e.message, 6000); if (/not reachable/i.test(String(e.message))) break; }
        this.saveSoon(); this.paintLater();
      }
      this.#fromQueue();
    } finally { this.submitting = false; }
    await this.save();
    this.#poll();
    this.paintLater();
  }

  // ---- navigation ---------------------------------------------------------------------
  openProject(id) {
    return this.req('GET', `/api/lora-builds/${id}`).then(async (p) => {
      this.p = p; this.view = 'project'; this.files = []; this.error = ''; this.byKey.clear();
      this.#layer();
      await this.syncHistory();
      this.paintLater(); this.#poll();
      if (p.vars.some((v) => v.status === 'waiting') && ['making', 'pick', 'round2'].includes(p.step)) this.submitWaiting();
    }).catch((e) => this.toast(e.message, 6000));
  }
  #layer() { if (!this.layer) this.layer = openLayer(() => { this.layer = null; this.closeProject(true); }); }
  closeProject(fromBack) {
    if (this.layer && !fromBack) { const l = this.layer; this.layer = null; l.release(); }
    this.stop(); this.save(); this.p = null; this.view = 'list'; this.files = [];
    this.load().then(() => this.paintLater());
    this.paintLater();
  }
  startNew() { this.view = 'new'; this.newType = 'character'; this.error = ''; this.#layer(); this.paintLater(); }

  async create() {
    const p = newProject({ type: this.newType });
    try { this.p = await this.req('POST', '/api/lora-builds', { project: p }); } catch (e) { this.error = e.message; return this.paintLater(); }
    this.view = 'project'; this.files = []; this.error = '';
    this.paintLater();
  }

  async remove(id, name) {
    if (!(await confirmDialog(`Delete the build "${name}"? The pictures it made stay in Files, and a LoRA trained from it stays in the Library.`, 'Delete'))) return;
    try { await this.req('DELETE', `/api/lora-builds/${id}`); } catch (e) { this.toast(e.message, 6000); }
    await this.load(); this.paintLater();
  }

  // ---- painting ------------------------------------------------------------------------
  paint() {
    if (this.view === 'project' && this.p) return this.paintProject();
    if (this.view === 'new') return this.paintNew();
    return this.paintList();
  }

  bar(prog) {
    return h(`div.lb-bar.${prog.who === 'pc' ? 'pc' : 'you'}`, { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(prog.fraction * 100)), title: prog.label },
      h('i', { style: { width: `${Math.round(prog.fraction * 100)}%` } }));
  }

  paintList() {
    const head = h('div.lm-bar', {}, h('span.lm-count', {}, this.list ? `${this.list.length} ${this.list.length === 1 ? 'build' : 'builds'}` : ''), h('span.spacer'),
      h('button.btn.primary', { type: 'button', dataset: { act: 'lb-new' }, onclick: () => this.startNew() }, h('i.i.i-plus'), 'New build'));
    if (this.listError) return [head, h('p.muted.lm-empty', {}, this.listError)];
    if (!this.list) return [head, h('p.muted.lm-empty', {}, 'Loading…')];
    if (!this.list.length) return [head, h('div.lb-intro', {},
      h('b', {}, 'Make a LoRA from one good picture'),
      h('p.muted', {}, 'Drop in a picture you like and the app walks you through it: it makes more pictures of the same thing, you keep the good ones, and the kept set goes to training. You decide at every step.'))];
    return [head, h('div.lm-list.lb-list', {}, ...this.list.map((b) => h('div.lb-row', { dataset: { id: b.id } },
      h('button.lb-open', { type: 'button', dataset: { act: 'lb-open' }, onclick: () => this.openProject(b.id) },
        b.thumb ? h('img.lm-thumb', { src: viewUrl(b.thumb, { thumb: true }), alt: '', loading: 'lazy' }) : h('span.lm-thumb.letter', { 'aria-hidden': 'true' }, (b.name || '?').slice(0, 1).toUpperCase()),
        h('span.lm-text', {}, h('span.lm-name', {}, b.name),
          h('span.lm-meta', {}, `${b.typeLabel} · ${b.progress.label || b.stepLabel}`),
          this.bar(b.progress))),
      h('button.icon-btn', { type: 'button', 'aria-label': `Delete ${b.name}`, dataset: { act: 'lb-delete' }, onclick: () => this.remove(b.id, b.name) }, h('i.i.i-trash-2')))))];
  }

  paintNew() {
    const t = typeOf(this.newType);
    const sel = h('select.lt-input', { 'aria-label': 'What type of LoRA am I making?', dataset: { key: 'type' }, onchange: (e) => { this.newType = e.target.value; this.paintLater(); } },
      ...BUILD_TYPES.map((x) => h('option', { value: x.id, selected: x.id === this.newType }, x.label)));
    return [this.topBar('New build', () => this.closeNew()), h('div.lm-train.lb-step', { dataset: { step: 'type' } },
      h('div.lt-label', {}, 'What type of LoRA am I making?'), sel,
      h('p.lt-note', {}, t.hint),
      h('p.lt-note', {}, t.kind === 'character' ? 'It is trained as "Character / object": one subject, many views.' : 'It is trained as "Style": many different subjects, one look.'),
      this.error ? h('p.lt-err', { role: 'alert' }, this.error) : null,
      h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lb-type-next' }, onclick: () => this.create() }, 'Next: add pictures'))];
  }
  closeNew() { if (this.layer) { const l = this.layer; this.layer = null; l.release(); } this.view = 'list'; this.paintLater(); }

  topBar(title, back) {
    return h('div.lm-bar', {}, h('button.icon-btn', { type: 'button', 'aria-label': 'Back', dataset: { act: 'lb-back' }, onclick: back }, h('i.i.i-chevron-left')), h('b.lm-dname', {}, title));
  }

  paintProject() {
    const p = this.p, prog = progressOf(p, { training: this.training() });
    const idx = SHOW.indexOf(p.step === 'training' || p.step === 'round2' ? 'handoff' : p.step);
    const dots = h('div.lb-steps', { 'aria-label': 'Steps' }, ...SHOW.map((s, i) => h(`span.lb-dot${i < idx ? '.past' : i === idx ? '.now' : ''}`, { title: STEP_LABEL[s] }, String(i + 1))));
    const body = ({
      pictures: () => this.stepPictures(), plan: () => this.stepPlan(), making: () => this.stepMaking(), pick: () => this.stepPick(), gaps: () => this.stepGaps(),
      handoff: () => this.stepHandoff(), training: () => this.stepTraining(), round2: () => this.stepRound2(), done: () => this.stepDone(),
    }[p.step] || (() => this.stepPictures()))();
    return [this.topBar(p.name || 'New build', () => this.closeProject()), h('div.lb-head', {}, dots, this.bar(prog), h('span.lb-stage', {}, `${typeOf(p.type).label} · ${STEP_LABEL[p.step] || ''}${prog.who === 'pc' ? ' · the PC is working' : ''}`)), body];
  }

  training() {
    const p = this.p;
    if (!p?.trainedSlug) return null;
    const j = (this.m.queue?.jobs || []).find((x) => x.slug === p.trainedSlug);
    return j ? { state: j.state, running: j.running, value: j.value, max: j.max } : null;
  }

  async go(step) { this.p.step = step; this.error = ''; await this.save(); this.#poll(); this.paintLater(); this.m.body.scrollTop = 0; }

  // ---- step: pictures ----------------------------------------------------------------------
  stepPictures() {
    const p = this.p;
    const slug = slugify(p.name || 'build');
    const trigAdv = h('p.lt-note.lt-trigadv', { role: 'status', hidden: true });
    const useEl = h('p.lt-note.lt-useline', { dataset: { act: 'lt-useline' } });
    const upd = () => {
      const t = cleanTrigger(p.trigger) || defaultTrigger(slugify(p.name || 'build'));
      const a = triggerAdvice(t, slugify(p.name || 'build'));
      trigAdv.hidden = a.level === 'ok'; trigAdv.className = `lt-${a.level === 'warn' ? 'warn' : 'note'} lt-trigadv`; trigAdv.textContent = a.text;
      useEl.textContent = useLine(t, p.classWord, p.kind);
      trig.placeholder = defaultTrigger(slugify(p.name || 'build'));
    };
    const trig = h('input.lt-input', { value: p.trigger || '', placeholder: defaultTrigger(slug), 'aria-label': 'Trigger word', dataset: { key: 'trigger' }, oninput: (e) => { p.trigger = e.target.value; upd(); this.saveSoon(); } });
    const name = h('input.lt-input', { value: p.name, placeholder: 'e.g. Pimbo (my robot)', 'aria-label': 'Name', dataset: { key: 'name' }, oninput: (e) => { p.name = e.target.value; upd(); this.saveSoon(); } });
    const cw = h('input.lt-input', { value: p.classWord || '', placeholder: 'robot', 'aria-label': 'Class word', dataset: { key: 'classWord' }, oninput: (e) => { p.classWord = e.target.value; upd(); this.saveSoon(); } });
    queueMicrotask(upd);
    const total = p.starts.length + this.files.length;
    const tiles = [
      ...p.starts.map((s, i) => h('div.lt-pic.lt-tile', {}, h('img', { src: viewUrl(s, { thumb: true }), alt: `Starting picture ${i + 1}` }),
        h('button.lt-x', { type: 'button', 'aria-label': `Remove starting picture ${i + 1}`, onclick: () => { p.starts.splice(i, 1); this.saveSoon(); this.paintLater(); } }, '×'))),
      ...this.files.map((f, i) => h('div.lt-pic.lt-tile', {}, h('img', { src: (f._url ||= URL.createObjectURL(f)), alt: `New starting picture ${i + 1}` }),
        h('button.lt-x', { type: 'button', 'aria-label': `Remove new picture ${i + 1}`, onclick: () => { this.files.splice(i, 1); this.paintLater(); } }, '×'))),
      total < 6 ? h('button.lt-add', { type: 'button', 'aria-label': 'Add starting pictures', dataset: { act: 'lb-plus' }, onclick: () => this.plusSheet() }, '+') : null,
    ];
    return h('div.lm-train.lb-step', { dataset: { step: 'pictures' } },
      h('div.lt-label', {}, h('span', {}, 'Starting pictures'), h('span', {}, `${total} (at least 1)`)),
      h('div.lt-grid.lb-grid', {}, ...tiles),
      h('p.lt-note', {}, p.kind === 'character' ? 'One strong picture is enough: a clear view of the whole character on a plain or simple background works best. More pictures of it help.' : 'Pictures that show the look clearly. One is enough; more of them (different subjects in the same look) help.'),
      h('div.lt-label', {}, 'Name'), name,
      h('div.lt-label', {}, h('span', {}, 'Trigger word'), h('span', {}, 'optional')), trig, trigAdv,
      p.kind === 'style' ? null : h('div.lt-label', {}, h('span', {}, 'Class word'), h('span', {}, 'what it is, e.g. robot, woman, dog')),
      p.kind === 'style' ? null : cw, useEl,
      this.error ? h('p.lt-err', { role: 'alert' }, this.error) : null,
      h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lb-pictures-next' }, disabled: !total, onclick: () => this.picturesNext() }, 'Next: plan'));
  }

  /** The + button: Camera, Files on this device (includes Google Drive), Comfy UI. */
  plusSheet() {
    const scrim = h('div.sheet-scrim', { onclick: () => close() });
    let lay = null;
    const close = () => { scrim.remove(); el.remove(); const l = lay; lay = null; l?.release(); };
    const input = (attrs) => h('input', { type: 'file', accept: 'image/*', hidden: true, ...attrs, onchange: (e) => { this.addFiles([...e.target.files]); e.target.value = ''; close(); } });
    const cam = input({ capture: 'environment', dataset: { src: 'camera' } }), files = input({ multiple: true, dataset: { src: 'files' } });
    const row = (icon, title, sub, act, fn) => h('button.sheet-row', { type: 'button', dataset: { act }, onclick: fn }, h(`i.i.${icon}`), h('span', {}, title, h('small.muted', {}, sub)), h('i.i.i-chevron-right'));
    const el = h('div.sheet.lb-plus', { role: 'dialog', 'aria-label': 'Add pictures' }, h('div.sheet-title', {}, 'Add starting pictures'),
      row('i-smartphone', 'Camera', 'Take a picture with this tablet or phone', 'lb-src-camera', () => cam.click()),
      row('i-folder-open', 'Files on this device', 'Includes Google Drive', 'lb-src-files', () => files.click()),
      this.fromComfy ? row('i-images', 'Comfy UI', 'Pictures you already made in this app', 'lb-src-comfy', () => { close(); this.fromComfy(6 - this.p.starts.length - this.files.length, async (imgs) => { await this.addFromComfy(imgs); }); }) : null,
      cam, files);
    document.body.append(scrim, el);
    lay = openLayer(() => close());
  }

  addFiles(list) {
    const room = Math.max(0, 6 - this.p.starts.length - this.files.length);
    const take = list.filter((f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp|heic)$/i.test(f.name)).slice(0, room);
    if (list.length > take.length) this.toast(take.length < room ? 'Only pictures can be added' : 'Six starting pictures is the most', 5000);
    this.files.push(...take);
    this.paintLater();
  }
  async addFromComfy(imgs) {
    const out = [];
    for (const img of imgs) {
      try { const r = await fetch(viewUrl(img)); if (!r.ok) throw new Error(String(r.status)); const blob = await r.blob(); out.push(new File([blob], img.filename, { type: blob.type || 'image/png' })); } catch { this.toast(`Could not load ${img.filename}`, 5000); }
    }
    this.addFiles(out);
  }

  async picturesNext() {
    const p = this.p;
    if (!(p.name || '').trim()) { this.error = 'Give it a name.'; return this.paintLater(); }
    if (!p.starts.length && !this.files.length) { this.error = 'Add at least one starting picture.'; return this.paintLater(); }
    this.busy = 'Uploading the pictures…'; this.error = ''; this.paintLater();
    try {
      const folder = `concept-build/${p.id}`;
      for (const f of this.files) {
        const blob = await this.shrink(f, 1024);
        if (!blob) throw new Error(`${f.name} could not be opened. It may be damaged or a format the browser cannot read (HEIC?).`);
        const up = await this.upload(blob, `start${Date.now().toString(36)}${p.starts.length}.png`, folder);
        p.starts.push({ filename: up.name, subfolder: up.subfolder || folder, type: 'input' });
      }
      this.files = [];
      if (!Object.keys(p.counts || {}).length || p.step === 'pictures') p.counts = { ...defaultCounts(p.type, p.starts.length), ...(p.counts || {}) };
      p.step = 'plan';
      await this.save();
    } catch (e) { this.error = e.message; } finally { this.busy = ''; }
    this.paintLater(); this.m.body.scrollTop = 0;
  }

  // ---- step: plan --------------------------------------------------------------------------
  stepPlan() {
    const p = this.p, cats = categoriesFor(p.type);
    const n = cats.reduce((a, c) => a + (Number(p.counts?.[c.id]) || 0), 0);
    const rows = cats.map((c) => h('div.lb-plan-row', { dataset: { cat: c.id } },
      h('span.lb-plan-name', {}, h('b', {}, c.label), h('small.muted', {}, c.how)),
      h('span.lb-stepper', {},
        h('button.icon-btn', { type: 'button', 'aria-label': `Fewer ${c.label}`, dataset: { act: 'lb-less' }, onclick: () => this.bump(c.id, -1) }, h('i.i.i-minus')),
        h('b.lb-count', { 'aria-label': `${c.label} count` }, String(p.counts?.[c.id] ?? 0)),
        h('button.icon-btn', { type: 'button', 'aria-label': `More ${c.label}`, dataset: { act: 'lb-more' }, onclick: () => this.bump(c.id, 1) }, h('i.i.i-plus')))));
    const keep = h('textarea.lt-input.lb-keep', { rows: 2, placeholder: p.kind === 'character' ? 'e.g. the single yellow eye and the cracked glaze on the left arm' : 'e.g. the hand-drawn white lines on blue paper', 'aria-label': 'Also keep', dataset: { key: 'keepNote' }, oninput: (e) => { p.keepNote = e.target.value; this.saveSoon(); } });
    keep.value = p.keepNote || '';
    return h('div.lm-train.lb-step', { dataset: { step: 'plan' } },
      h('p.lb-lead', {}, p.kind === 'character'
        ? 'The app keeps the character the same (face, body shape, colours, markings, clothing) and changes only what you plan here.'
        : 'The app keeps the look the same (style, materials, colours) and makes new subjects in it.'),
      h('div.lt-label', {}, 'New pictures to make'), h('div.lb-plan', {}, ...rows),
      h('div.lt-label', {}, h('span', {}, 'Anything else it must keep'), h('span', {}, 'optional')), keep,
      h('p.lt-note.lb-total', {}, `${n} new picture${n === 1 ? '' : 's'}, about ${makeMinutes(n)} min on the PC. You can start picking as soon as the first ones arrive. About ${TRAIN_MIN}-${TRAIN_MAX} kept pictures train well.`),
      this.error ? h('p.lt-err', { role: 'alert' }, this.error) : null,
      h('div.lm-go2', {},
        h('button.btn.lt-go', { type: 'button', dataset: { act: 'lb-plan-back' }, onclick: () => this.go('pictures') }, 'Back'),
        h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lb-make' }, disabled: !n, onclick: () => this.makeFromPlan() }, `Make ${n} picture${n === 1 ? '' : 's'}`)));
  }
  bump(cat, d) { const p = this.p; p.counts[cat] = Math.max(0, Math.min(24, (Number(p.counts[cat]) || 0) + d)); this.saveSoon(); this.paintLater(); }

  async makeFromPlan() {
    const p = this.p;
    const add = planVariations(p.type, p.counts, { starts: p.starts.length, have: p.vars });
    if (!add.length) return;
    p.vars.push(...add);
    p.step = 'making';
    await this.save(); this.paintLater(); this.m.body.scrollTop = 0;
    this.submitWaiting();
  }

  // ---- step: making ------------------------------------------------------------------------
  stepMaking() {
    const p = this.p, c = countsOf(p), cur = p.vars.filter((v) => v.round === (p.round || 1));
    const tile = (v) => h(`div.lb-tile.s-${v.status}${v.pick ? `.pick-${v.pick}` : ''}`, { dataset: { id: v.id, status: v.status }, title: v.label },
      v.image ? h('img', { src: viewUrl(v.image, { thumb: true }), alt: v.label, loading: 'lazy' }) : h('span.lb-wait', {}, v.status === 'failed' ? '!' : v.status === 'making' ? '…' : ''),
      h('small', {}, v.label));
    const failed = c.failed;
    return h('div.lm-train.lb-step', { dataset: { step: 'making' } },
      h('p.lb-lead', {}, c.making ? `The PC is making ${c.making} more picture${c.making === 1 ? '' : 's'}. ${c.toPick ? `${c.toPick} ready to pick.` : 'The first ones arrive in a minute or two.'}` : 'All the pictures are made.'),
      h('div.lb-tiles', {}, ...cur.map(tile)),
      failed ? h('p.lt-warn', { role: 'status' }, `${failed} picture${failed === 1 ? '' : 's'} could not be made${p.vars.find((v) => v.status === 'failed')?.error ? `: ${p.vars.find((v) => v.status === 'failed').error}` : ''}.`) : null,
      failed ? h('button.btn', { type: 'button', dataset: { act: 'lb-retry' }, onclick: () => { for (const v of p.vars) if (v.status === 'failed') { v.status = 'waiting'; v.error = ''; } this.submitWaiting(); this.paintLater(); } }, 'Try the failed ones again') : null,
      h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lb-to-pick' }, disabled: !c.toPick && !c.keep && !c.reject, onclick: () => this.go('pick') }, c.toPick ? `Start picking (${c.toPick} ready)` : 'Pick'));
  }

  // ---- step: pick --------------------------------------------------------------------------
  currentVar() { return this.p.vars.find((v) => v.status === 'done' && !v.pick && v.round === (this.p.round || 1)) || null; }

  stepPick() {
    const p = this.p, c = countsOf(p), cur = this.currentVar();
    const decided = p.vars.filter((v) => v.pick && v.round === (p.round || 1));
    const strip = h('div.lb-strip', { 'aria-label': 'Earlier picks' }, ...decided.map((v) => h(`button.lb-st.pick-${v.pick}`, { type: 'button', title: `${v.label}: ${v.pick === 'keep' ? 'kept' : 'rejected'}. Tap to decide again.`, dataset: { id: v.id }, onclick: () => { v.pick = null; v.reason = ''; this.lastReject = null; this.saveSoon(); this.paintLater(); } }, h('img', { src: viewUrl(v.image, { thumb: true }), alt: v.label }))));
    let main;
    if (cur) {
      const img = h('img.lb-big', { src: viewUrl(cur.image), alt: cur.label, draggable: false });
      let x0 = null;
      const stage = h('div.lb-stage', { dataset: { id: cur.id }, onpointerdown: (e) => { x0 = e.clientX; }, onpointerup: (e) => { if (x0 === null) return; const dx = e.clientX - x0; x0 = null; if (dx > 90) this.decide(cur, 'keep'); else if (dx < -90) this.decide(cur, 'reject'); }, onpointercancel: () => { x0 = null; } }, img);
      main = [stage, h('p.lb-cap', {}, h('b', {}, cur.label), ` · ${categoriesFor(p.type).find((k) => k.id === cur.cat)?.label || ''}`),
        h('div.lm-go2.lb-decide', {},
          h('button.btn.danger.lt-go', { type: 'button', dataset: { act: 'lb-reject' }, onclick: () => this.decide(cur, 'reject') }, h('i.i.i-x'), 'Reject'),
          h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lb-keep' }, onclick: () => this.decide(cur, 'keep') }, h('i.i.i-check'), 'Keep')),
        h('p.lt-note', {}, 'Keep only pictures that clearly show the same ' + (p.kind === 'character' ? 'character' : 'look') + '. Swipe right to keep, left to reject.')];
    } else if (c.making) main = [h('p.lb-lead.lb-waiting', {}, 'Waiting for the next picture from the PC…'), h('button.btn', { type: 'button', dataset: { act: 'lb-back-making' }, onclick: () => this.go('making') }, 'See the progress')];
    else main = [h('p.lb-lead', {}, c.keep + c.reject ? 'That was the last one.' : 'Nothing to pick yet.')];
    const why = this.lastReject && this.lastReject.v.pick === 'reject' ? h('div.lb-why', {}, h('span.muted', {}, 'Rejected. Why? (optional)'), ...REASONS.map((r) => h(`button.chip${this.lastReject.v.reason === r ? '.on' : ''}`, { type: 'button', dataset: { reason: r }, onclick: () => { this.lastReject.v.reason = r; this.saveSoon(); this.paintLater(); } }, r)),
      h('button.link', { type: 'button', dataset: { act: 'lb-undo' }, onclick: () => { this.lastReject.v.pick = null; this.lastReject.v.reason = ''; this.lastReject = null; this.saveSoon(); this.paintLater(); } }, 'Undo')) : null;
    const kept = c.keep + (p.round === 2 ? 0 : p.starts.length);
    return h('div.lm-train.lb-step', { dataset: { step: 'pick' } }, ...main, why, h('div.lt-label', {}, h('span', {}, 'Your picks'), h('span', {}, `${c.keep} kept · ${c.reject} rejected`)), strip,
      h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lb-to-gaps' }, disabled: !!cur, onclick: () => this.go('gaps') }, cur ? `${c.toPick} left to pick` : `Next: what is missing (${kept} kept)`));
  }

  decide(v, pick) {
    v.pick = pick; v.reason = '';
    this.lastReject = pick === 'reject' ? { v } : null;
    this.saveSoon(); this.paintLater();
  }

  // ---- step: gaps ----------------------------------------------------------------------------
  stepGaps() {
    const p = this.p, cov = coverage(p), set = keptSet(p), c = countsOf(p);
    const missing = cov.filter((x) => x.missing > 0);
    const back = p.kind === 'character' && p.type === 'character' ? hasBackView(p) : true;
    const rejected = p.vars.filter((v) => v.pick === 'reject' && v.reason);
    const top = rejected.length ? Object.entries(rejected.reduce((a, v) => ((a[v.reason] = (a[v.reason] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1])[0] : null;
    return h('div.lm-train.lb-step', { dataset: { step: 'gaps' } },
      h('p.lb-lead', {}, `${set.length} picture${set.length === 1 ? '' : 's'} kept so far (the starting ones count). ${set.length < TRAIN_MIN ? `Training wants at least ${TRAIN_MIN}.` : 'That is enough to train.'}`),
      h('div.lb-cov', {}, ...cov.map((x) => h('div.lb-cov-row', { dataset: { cat: x.id } }, h('span', {}, x.label), h(`div.lb-bar.${x.missing ? 'pc' : 'you'}`, {}, h('i', { style: { width: `${Math.min(100, Math.round(x.kept / x.target * 100))}%` } })), h('b', {}, `${x.kept} of ${x.target}`)))),
      !back ? h('p.lt-warn', { role: 'status' }, 'No back view kept yet. Without it the LoRA cannot draw the back of the character.') : null,
      top ? h('p.lt-note', {}, `Most rejects: "${top[0]}" (${top[1]}).`) : null,
      c.failed ? h('p.lt-warn', { role: 'status' }, `${c.failed} picture${c.failed === 1 ? '' : 's'} failed to make.`) : null,
      this.error ? h('p.lt-err', { role: 'alert' }, this.error) : null,
      h('div.lm-go2', {},
        h('button.btn.lt-go', { type: 'button', dataset: { act: 'lb-more-gaps' }, disabled: !missing.length && set.length >= TRAIN_MIN, onclick: () => this.makeMore(missing) }, missing.length ? `Make ${missing.reduce((a, x) => a + x.missing, 0)} more for the gaps` : 'Make more'),
        h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lb-to-handoff' }, onclick: () => this.go('handoff') }, 'Go to Train')));
  }

  async makeMore(missing) {
    const p = this.p;
    const cn = {}; for (const x of missing) cn[x.id] = x.missing;
    if (!Object.keys(cn).length) for (const cat of categoriesFor(p.type)) cn[cat.id] = 3;
    const add = planVariations(p.type, cn, { starts: p.starts.length, have: p.vars });
    p.vars.push(...add); p.step = 'making';
    await this.save(); this.paintLater(); this.submitWaiting();
  }

  // ---- step: hand off ------------------------------------------------------------------------
  stepHandoff() {
    const p = this.p, set = keptSet(p), slug = slugify(p.name || 'build');
    const use = set.slice(0, TRAIN_MAX);
    const final = p.round === 2;
    return h('div.lm-train.lb-step', { dataset: { step: 'handoff' } },
      h('p.lb-lead', {}, `${use.length} picture${use.length === 1 ? '' : 's'} go to the Train tab${set.length > TRAIN_MAX ? ` (the first ${TRAIN_MAX} of ${set.length}; Train takes ${TRAIN_MAX})` : ''}. Nothing starts until you tap Add to queue or Start now there.`),
      h('div.lb-tiles.small', {}, ...use.map((s) => h('div.lb-tile', {}, h('img', { src: viewUrl(s.image, { thumb: true }), alt: s.label })))),
      h('div.lm-card', {},
        h('div.lm-kv', {}, h('span', {}, 'Name'), h('b', {}, p.name || slug)),
        h('div.lm-kv', {}, h('span', {}, 'Type'), h('b', {}, `${typeOf(p.type).label} (trained as ${p.kind === 'style' ? 'Style' : 'Character / object'})`)),
        h('div.lm-kv', {}, h('span', {}, 'Trigger word'), h('b', {}, triggerOf(p, slug))),
        p.kind === 'style' ? null : h('div.lm-kv', {}, h('span', {}, 'Class word'), h('b', {}, classOf(p) || 'none')),
        h('div.lm-kv', {}, h('span', {}, 'Base model'), h('b', {}, 'FLUX 3 Klein'))),
      h('p.lt-note', {}, h('b', {}, useLine(triggerOf(p, slug), classOf(p), p.kind))),
      h('p.lt-note', {}, final ? `Final round: ${FINAL_STEPS} steps (about 82 min on the PC).` : `A rough first LoRA: ${ROUGH_STEPS} steps (about 26 min). With it you can make more pictures (round 2) and train the final one. 250 steps is too few.`),
      use.length < TRAIN_MIN ? h('p.lt-warn', { role: 'status' }, `Train needs at least ${TRAIN_MIN} pictures (you have ${use.length}). Go back and make more.`) : null,
      h('div.lm-go2', {},
        h('button.btn.lt-go', { type: 'button', dataset: { act: 'lb-handoff-back' }, onclick: () => this.go('gaps') }, 'Back'),
        h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lb-open-train' }, disabled: use.length < 1, onclick: () => this.openTrain(final ? FINAL_STEPS : ROUGH_STEPS) }, 'Open in Train')));
  }

  /** The kept pictures, name, trigger, class word and type go to the Train tab (fetched as files); nothing starts. */
  async openTrain(steps) {
    const p = this.p, slug = slugify(p.name || 'build');
    const set = keptSet(p).slice(0, TRAIN_MAX);
    this.busy = 'Loading the pictures…';
    const files = [];
    try {
      for (let i = 0; i < set.length; i++) {
        const r = await fetch(viewUrl(set[i].image)); if (!r.ok) throw new Error(`Could not load picture ${i + 1} (${r.status})`);
        const blob = await r.blob();
        const f = new File([blob], `${slug}-${String(i + 1).padStart(2, '0')}.png`, { type: blob.type || 'image/png' });
        f._key = `build|${p.id}|${set[i].image.filename}`;
        files.push(f);
      }
    } catch (e) { this.error = e.message; this.busy = ''; return this.paintLater(); }
    this.busy = '';
    p.trainedSlug = slug; p.step = 'training';
    await this.save();
    this.m.startTrainFrom({ files, name: p.name, trigger: cleanTrigger(p.trigger) || '', classWord: classOf(p), kind: p.kind, family: 'flux3', steps });
  }

  // ---- step: training ------------------------------------------------------------------------
  stepTraining() {
    const p = this.p, t = this.training();
    const state = t?.state;
    const text = !t ? 'Waiting for you to add it to the queue in the Train tab.' : state === 'done' ? 'The rough LoRA is trained.' : state === 'error' || state === 'stopped' || state === 'interrupted' ? `Training ${state === 'error' ? 'failed' : state}. See the Queue tab.` : state === 'waiting' ? 'It is in the queue.' : `Training: step ${Math.round(t.value || 0)} of ${t.max || '?'}.`;
    return h('div.lm-train.lb-step', { dataset: { step: 'training' } },
      h('p.lb-lead', {}, text),
      h('p.lt-note', {}, 'Nothing else uses the graphics card while it trains: no pictures are made and the background tagger waits.'),
      h('div.lm-go2', {},
        h('button.btn.lt-go', { type: 'button', dataset: { act: 'lb-open-train2' }, onclick: () => { this.m.setTab(t ? 'queue' : 'train'); } }, t ? 'Open the Queue' : 'Open Train'),
        state === 'done' && p.round !== 2 ? h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lb-round2' }, onclick: () => this.go('round2') }, 'Round 2: make more with it') : null),
      state === 'done' ? h('button.btn.lt-go', { type: 'button', dataset: { act: 'lb-finish' }, onclick: () => this.go('done') }, 'Finish: use this LoRA') : null,
      h('button.link', { type: 'button', dataset: { act: 'lb-back-gaps' }, onclick: () => { p.trainedSlug = ''; this.go('gaps'); } }, 'Not training? Back to the pictures'));
  }

  // ---- step: round 2 -------------------------------------------------------------------------
  stepRound2() {
    const p = this.p, c = countsOf(p), cur2 = p.vars.filter((v) => v.round === 2);
    const n = this.r2n ?? 12;
    if (!cur2.length) {
      return h('div.lm-train.lb-step', { dataset: { step: 'round2' } },
        h('p.lb-lead', {}, 'Make more pictures with the rough LoRA, keep the good ones, then train the final one on the bigger set.'),
        h('div.lb-plan-row', {}, h('span.lb-plan-name', {}, h('b', {}, 'Pictures to make'), h('small.muted', {}, 'FLUX 3 Klein with your LoRA')),
          h('span.lb-stepper', {}, h('button.icon-btn', { type: 'button', 'aria-label': 'Fewer', onclick: () => { this.r2n = Math.max(2, n - 2); this.paintLater(); } }, h('i.i.i-minus')), h('b.lb-count', {}, String(n)), h('button.icon-btn', { type: 'button', 'aria-label': 'More', onclick: () => { this.r2n = Math.min(30, n + 2); this.paintLater(); } }, h('i.i.i-plus')))),
        h('p.lt-note', {}, `About ${makeMinutes(n)} min on the PC.`),
        h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lb-r2-make' }, onclick: () => this.makeRound2(n) }, `Make ${n} pictures`));
    }
    return h('div.lm-train.lb-step', { dataset: { step: 'round2' } },
      h('p.lb-lead', {}, c.making ? `The PC is making ${c.making} picture${c.making === 1 ? '' : 's'} with your LoRA.` : 'The pictures are made.'),
      h('div.lb-tiles', {}, ...cur2.map((v) => h(`div.lb-tile.s-${v.status}${v.pick ? `.pick-${v.pick}` : ''}`, { dataset: { id: v.id } }, v.image ? h('img', { src: viewUrl(v.image, { thumb: true }), alt: v.label }) : h('span.lb-wait', {}, v.status === 'failed' ? '!' : '…'), h('small', {}, v.label)))),
      h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lb-r2-pick' }, disabled: !cur2.some((v) => v.status === 'done'), onclick: () => { p.round = 2; this.go('pick'); } }, 'Pick the good ones'));
  }

  async makeRound2(n) {
    const p = this.p, slug = p.trainedSlug || slugify(p.name || 'build');
    const add = planRound2(p, n, { slug, file: `concept/flux3/${slug}.safetensors` });
    p.vars.push(...add);
    await this.save(); this.paintLater(); this.submitWaiting();
  }

  stepDone() {
    const p = this.p, slug = p.trainedSlug || slugify(p.name || 'build');
    return h('div.lm-train.lb-step', { dataset: { step: 'done' } },
      h('p.lb-lead', {}, `"${p.name}" is ready. It is in the Library and in the LoRA picker for FLUX 3 Klein.`),
      h('p.lt-note', {}, h('b', {}, useLine(triggerOf(p, slug), classOf(p), p.kind))),
      h('p.lt-note', {}, 'Use the step checkpoints in the Library (Keep this one) to pick the best step.'),
      h('div.lm-go2', {}, h('button.btn.lt-go', { type: 'button', dataset: { act: 'lb-to-library' }, onclick: () => this.m.setTab('library') }, 'Open the Library'),
        h('button.btn.lt-go', { type: 'button', dataset: { act: 'lb-all-builds' }, onclick: () => this.closeProject() }, 'All builds')));
  }
}
