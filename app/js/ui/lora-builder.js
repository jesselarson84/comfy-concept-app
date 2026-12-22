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
import { h, sheetHead } from './dom.js';
import { dropdown } from './dropdown.js';
import { openLayer } from './layers.js';
import { openInfo } from './info-tip.js';
import { onViewport } from './viewport.js';
import { viewUrl } from '../comfy-client.js';
import { confirmDialog } from './history-view.js';
import { splitOutputs } from '../lib/outputs.js';
import { slugify, defaultTrigger, cleanTrigger, cleanClassWord, triggerAdvice, useLine, ABOUT, FAMILIES } from '../lib/loras.js';
import {
  BUILD_TYPES, typeOf, categoriesFor, planVariations, planMore, planRound2, makeMinutes, keptSet, trainSet, coverage, hasBackView, counts as countsOf, progressOf,
  newProject, triggerOf, trainedTriggerOf, classOf, planBase, planCharacter, planTurnaround, turnSource, changesFor, defaultChanges, planClaudeEdit, needsBase, CLOSEUP_COUNT, strongerFor, thingOf, STEP_LABEL, TRAIN_MIN, TRAIN_MAX, ROUGH_STEPS, FINAL_STEPS, defaultCounts,
} from '../lib/lora-build.js';
import { STEP_HELP, FIELD_HELP } from '../lib/lora-build-help.js';
import { pixelsOf, cornerGrey, sharpness, isSoft } from '../lib/pic-check.js';

const REASONS = ['Face changed', 'Eyes look wrong', 'Wrong look', 'Odd anatomy', 'Too like another'];
const newId = () => 'v' + Math.random().toString(36).slice(2, 9);
const STEP6 = ['Type', 'Pictures', 'Plan', 'Make', 'Pick', 'Train'];
const IDX6 = { pictures: 1, base: 1, plan: 2, making: 3, pick: 4, gaps: 4, handoff: 5, training: 5, round2: 5, done: 5 };
const PRESET_NAME = { 'ai:wf-camera-angles': 'Camera Angles', 'ai:flux3-klein-edit': 'FLUX 3 Klein edit', 'ai:flux3-klein-t2i': 'FLUX 3 Klein with your LoRA' };
const SENDS = ['base', 'making', 'pick', 'gaps', 'round2']; // steps whose waiting pictures are sent by themselves
const sameImage = (a, b) => !!a && !!b && a.filename === b.filename && (a.subfolder || '') === (b.subfolder || '');
const presetName = (id) => PRESET_NAME[id] || String(id || '').replace(/^ai:/, '');
/** "just now", "5 min ago", "yesterday"... */
function ago(t) {
  const s = Math.max(0, (Date.now() - (Number(t) || 0)) / 1000);
  if (!t || s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 172800) return 'yesterday';
  return `${Math.round(s / 86400)} days ago`;
}

export class LoraBuilder {
  /**
   * @param o.m          the LoraManager (toast, body, queue, setTab, draft)
   * @param o.req        JSON fetch helper (throws with the server's message)
   * @param o.shrink, o.upload   picture helpers of the LoRA screen
   * @param o.generate   async ({ preset, prompt, settings, image, lora }) -> a queue item { key, promptId, historyId }
   * @param o.queue, o.comfy     the job queue (change events) and the ComfyUI client (history)
   * @param o.fromComfy  (max, onPickMany) the app's own Files picker
   * @param o.openPictures  (getItems, index) batch 54: the Files viewer (swipe through, pinch, close) for the build's pictures
   */
  constructor({ m, req, shrink, upload, generate, queue, comfy, fromComfy, pickProject, projectName, openPictures }) {
    Object.assign(this, { m, req, shrink, upload, generate, queue, comfy, fromComfy, pickProject, projectName, openPictures });
    this.pre = new Map();      // batch 54: next pictures of the Pick step, loaded ahead (no blank frame after Keep / Reject)
    this.checking = new Set(); // batch 54: pictures being checked now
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
  /** Keyboard sweep: a redraw (timers, the queue, a finished picture) replaces the box being typed in, so the keyboard dropped
   *  and typed text could go. While a text box is focused the redraw waits and happens once the person leaves the box. */
  paintLater() {
    if (!this.on) return;
    const a = document.activeElement;
    if (a && this.m.body.contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName) && !/^(range|checkbox|radio|file)$/.test(a.type)) {
      this.dirty = true;
      if (!this.foBound) {
        this.foBound = true;
        // 350 ms after leaving the box (not at once): the tap that caused the blur must land on its button before the page is redrawn.
        this.m.body.addEventListener('focusout', () => { clearTimeout(this.foT); this.foT = setTimeout(() => { const b = document.activeElement; if (this.dirty && this.on && !(b && this.m.body.contains(b) && /^(INPUT|TEXTAREA)$/.test(b.tagName))) { this.dirty = false; this.m.paint(); } }, 350); });
      }
      return;
    }
    this.dirty = false; this.m.paint();
  }
  toast(msg, ms) { this.m.toast(msg, ms); }

  // ---- loading and saving ---------------------------------------------------------
  async load() {
    try { this.list = (await this.req('GET', '/api/lora-builds')).builds; this.listError = ''; } catch (e) { this.listError = e.message; }
  }

  async save(project) {
    const p = project || this.p; if (!p) return;
    clearTimeout(this.saveTimer);
    try { const s = await this.req('PUT', `/api/lora-builds/${p.id}`, { project: p }); p.updatedAt = s.updatedAt; } catch (e) {
      // Batch 42: a deleted build answers 404: stop autosaving it and go back to the list
      if (e.status === 404 || /^not found$/i.test(String(e.message))) { if (this.p === p) { this.#leave(); this.toast('This build was deleted', 6000); } return; }
      this.toast(`Could not save the build: ${e.message}`, 6000);
    }
  }
  saveSoon() { clearTimeout(this.saveTimer); this.saveTimer = setTimeout(() => this.save(), 600); }

  /** Called when the tab opens or the LoRA screen refreshes. */
  async refresh() {
    await this.load(); if (this.p) await this.syncHistory(); this.#poll(); this.paintLater();
    // Batch 43: pictures that waited for a training (the LoRA screen was closed meanwhile) are sent now
    if (this.p?.vars?.some((v) => v.status === 'waiting') && SENDS.includes(this.p.step)) this.submitWaiting();
  }
  /** Batch 43: the LoRA screen left the Build tab (or closed): give back the open build's Back entry. */
  detach() { if (this.layer) { const l = this.layer; this.layer = null; l.release(); } }
  /** Batch 43: back on the Build tab with a build (or a new one) open: it takes a Back entry again. */
  attach() { if (this.view === 'project' || this.view === 'new') this.#layer(); }

  #poll() {
    clearInterval(this.timer); this.timer = null; clearInterval(this.liveTimer); this.liveTimer = null;
    if (!this.p || !this.p.vars?.some((v) => v.status === 'making')) return;
    this.liveTimer = setInterval(() => { if (!document.hidden) this.#tickLive(); }, 1000);
    this.timer = setInterval(async () => { if (!this.p || document.hidden) return; await this.syncHistory(); this.paintLater(); if (!this.p?.vars.some((v) => v.status === 'making')) { clearInterval(this.timer); this.timer = null; clearInterval(this.liveTimer); this.liveTimer = null; } }, 5000);
  }
  stop() { clearInterval(this.timer); this.timer = null; clearInterval(this.liveTimer); this.liveTimer = null; clearInterval(this.trainTimer); this.trainTimer = null; this.blocked = ''; clearInterval(this.runTimer); this.runTimer = null; this.held = false; }

  /** Batch 42: drop the open build without saving it (deleted on the PC): no timers, no layer, back to the list. */
  #leave() {
    clearTimeout(this.saveTimer); this.stop();
    if (this.layer) { const l = this.layer; this.layer = null; l.release(); }
    this.p = null; this.view = 'list'; this.files = [];
    this.load().then(() => this.paintLater());
    this.paintLater();
  }

  /** Batch 42: pictures wait while a LoRA trains: check the training every ~10 s and go on when it is done. */
  #waitTrain(p) {
    if (this.trainTimer) return;
    this.trainTimer = setInterval(async () => {
      if (this.p !== p) { clearInterval(this.trainTimer); this.trainTimer = null; return; }
      if (document.hidden) return;
      let running = true;
      try { running = !!(await this.req('GET', '/api/train/status')).running; } catch { running = false; }
      if (running || this.p !== p) return;
      clearInterval(this.trainTimer); this.trainTimer = null; this.blocked = '';
      this.paintLater(); this.submitWaiting();
    }, 10000);
  }
  /** lora-20: a run from the Create screen is going: the pictures wait (they are not failed) and go out when it is done. */
  #waitRun(p) {
    this.held = true;
    if (this.runTimer) return;
    this.runTimer = setInterval(() => {
      if (this.p === p && (document.hidden || this.queue?.active.some((i) => !i.meta?.build))) return;
      clearInterval(this.runTimer); this.runTimer = null; this.held = false;
      if (this.p === p) { this.paintLater(); this.submitWaiting(); }
    }, 2000);
  }
  /** Batch 52: what the PC is doing for one picture: { state: 'making' | 'waiting', frac (0..1 or null), since (ms) }.
   *  'making' only once the PC is really working on it (queue item running, or no queue item after a reload); a job still
   *  waiting behind another one says so, with no spinner and no clock. */
  liveOf(v) {
    let key = null; for (const [k, id] of this.byKey) if (id === v.id) { key = k; break; }
    const it = key ? this.queue?.items.find((i) => i.key === key) : null;
    const state = v.status !== 'making' ? 'waiting' : it && it.status !== 'running' ? 'waiting' : 'making';
    this.since ||= new Map();
    if (state === 'making' && !this.since.has(v.id)) this.since.set(v.id, Number(it?.at) || Date.now());
    return { state, frac: state === 'making' && it && it.progress > 0 ? Math.min(1, it.progress) : null, since: this.since.get(v.id) || Date.now() };
  }
  /** Batch 52: spinner, percent, elapsed time and a bar for a picture being made (clean start slot, Make tiles). */
  liveTile(v, label) {
    const el = h('div.lb-live', { role: 'status', dataset: { vid: v.id, label: label || '' } },
      h('span.lb-spin', { 'aria-hidden': 'true' }),
      h('b.lb-pct'), h('span.lb-live-txt'), h('span.lb-live-time'),
      h('div.lb-livebar', { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('i')));
    this.fillLive(el, v);
    if (!this.liveTimer) this.liveTimer = setInterval(() => { if (!document.hidden) this.#tickLive(); }, 1000);
    return el;
  }
  fillLive(el, v) {
    const { state, frac, since } = this.liveOf(v), pct = frac == null ? null : Math.round(frac * 100), making = state === 'making';
    el.dataset.state = state;
    el.querySelector('.lb-live-txt').textContent = making ? (el.dataset.label || 'Making it') : 'Waiting for the PC';
    el.querySelector('.lb-pct').textContent = pct == null ? '' : `${pct}%`;
    const secs = Math.max(0, Math.floor((Date.now() - since) / 1000));
    el.querySelector('.lb-live-time').textContent = making ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : '';
    const bar = el.querySelector('.lb-livebar'); bar.classList.toggle('indeterminate', pct == null && making);
    bar.firstChild.style.width = pct == null ? (making ? '' : '0%') : `${pct}%`;
    if (pct != null) bar.setAttribute('aria-valuenow', String(pct)); else bar.removeAttribute('aria-valuenow');
  }
  /** Batch 52: once a second, refresh the percent and the clock without redrawing the screen. */
  #tickLive() {
    const p = this.p; if (!p || !this.m.body) return;
    const els = this.m.body.querySelectorAll('.lb-live[data-vid]');
    if (!els.length && !this.p.vars.some((v) => v.status === 'making')) { clearInterval(this.liveTimer); this.liveTimer = null; return; }
    for (const el of els) { const v = p.vars.find((x) => x.id === el.dataset.vid); if (v) this.fillLive(el, v); }
  }

  /** Batch 42: the line shown while pictures wait for a training run. */
  waitLine() { return this.blocked ? h('p.lt-note.lb-trainwait', { role: 'status' }, `Waiting for training to finish ("${this.blocked}"). The pictures start by themselves after it.`) : this.held ? h('p.lt-note.lb-trainwait', { role: 'status' }, 'Waiting for the run on the Create screen. The pictures start by themselves after it.') : null; }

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
    if (changed) { this.saveSoon(); this.paintLater(); this.#sendReady(); }
  }
  /** COMFY-615: a picture that waited for another one (the left side for the back view) goes to the PC as soon as that one is finished. */
  #sendReady() {
    const p = this.p;
    if (p && SENDS.includes(p.step) && p.vars.some((v) => v.status === 'waiting' && v.after && !turnSource(p.vars, v).wait)) this.submitWaiting();
  }

  /** After a reload (or while away): ask ComfyUI's history for the pictures that were being made. */
  async syncHistory() {
    const p = this.p; if (!p) return;
    let changed = false, q = null;
    const live = new Set(this.byKey.values()); // followed by the queue's own events
    for (const v of p.vars) {
      if (v.status !== 'making' || !v.promptId) continue;
      // a picture followed by the queue's events is only checked here when it has taken over 20 s: a missed finish message must not leave it 'making' for ever
      const followed = live.has(v.id);
      if (followed && Date.now() - (this.sentAt?.get(v.id) || Date.now()) < 20000) continue;
      const hst = await this.comfy.history(v.promptId).catch(() => null);
      const imgs = splitOutputs(hst?.outputs || {}).images || [];
      const img = imgs.find((i) => i.type !== 'temp') || imgs[0];
      if (img) { v.status = 'done'; v.image = { filename: img.filename, subfolder: img.subfolder || '', type: img.type || 'output' }; changed = true; for (const [k, id] of this.byKey) if (id === v.id) this.byKey.delete(k); }
      else if (hst?.status?.status_str === 'error') { v.status = 'failed'; v.error = 'ComfyUI failed on this one'; changed = true; for (const [k, id] of this.byKey) if (id === v.id) this.byKey.delete(k); }
      else if (!hst && !followed) {
        q ||= await this.comfy.queueState?.().catch(() => null);
        if (q && !q.has(v.promptId)) { v.status = 'failed'; v.error = 'It was lost (ComfyUI restarted?)'; changed = true; }
      }
    }
    if (changed) { this.saveSoon(); this.#sendReady(); }
  }

  /** Send every waiting variation to ComfyUI, one after another (the PC works through them). */
  async submitWaiting() {
    const p = this.p; if (!p) return;
    if (this.submitting) { this.again = true; return; } // lora-19: another build opened, or more pictures were added, while sending: look again after it
    // Kid mode: a build made on another device comes without its prompts (p.other), so its planned pictures can't be made here.
    const waiting = p.vars.filter((v) => v.status === 'waiting' && (v.prompt || !p.other));
    if (!waiting.length) { if (p.vars.some((v) => v.status === 'waiting')) this.toast('These pictures were planned on another device, so they are made there.', 6000); return; }
    this.submitting = true;
    try {
      try {
        const t = await this.req('GET', '/api/train/status');
        if (t.running) { this.blocked = t.name || 'a LoRA'; this.toast(`A LoRA ("${t.name}") is training. Nothing else may use the graphics card meanwhile, so no pictures are made until it is done.`, 8000); this.#waitTrain(p); this.paintLater(); return; }
        this.blocked = '';
      } catch { /* an older server: carry on */ }
      for (const v of waiting) {
        if (this.p !== p) { await this.save(p); return; } // Batch 42: the user left: keep what was already sent
        try {
          const lora = v.lora ? { file: v.lora, strength: 1 } : null;
          // batch 54: a turnaround picture is a Camera Angles job with its own identity line, so no 'Also keep' note is added to it
          const kt = lora || v.cat === 'base' || v.cat === 'angles' || v.cat === 'claude' ? '' : this.keepText(v); const keepNote = kt ? ` Also keep: ${kt}.` : '';
          const turn = turnSource(p.vars, v); if (turn.wait) continue; // COMFY-615: sent by #sendReady once its back view is there
          if (turn.image) { v.src = turn.image; v.settings = turn.settings; }
          const image = lora ? null : this.inputFor(v); // batch 54: throws 'Use this clean start first' when a character build has none
          if (image && !v.src) { v.src = image; }
          v.srcLabel = lora ? '' : this.srcLabelOf(v, image);
          const it = await this.generate({ preset: v.preset, prompt: `${v.prompt}${keepNote}`.trim(), settings: v.settings, image, lora });
          v.status = 'making'; v.promptId = it.promptId || null; v.historyId = it.historyId || null;
          if (this.p === p) { this.byKey.set(it.key, v.id); (this.sentAt ||= new Map()).set(v.id, Date.now()); }
        } catch (e) { if (e.code === 'busy') { this.#waitRun(p); this.paintLater(); break; } v.status = 'failed'; v.error = e.message || 'Could not queue it'; this.toast(e.message, 6000); if (/not reachable/i.test(String(e.message))) break; }
        // written down at once: a build opened again (the app closed while it was sending) must know what is already with the PC, or it is made twice
        this.paintLater(); await this.save(p);
      }
      this.#fromQueue();
    } finally { this.submitting = false; if (this.again) { this.again = false; queueMicrotask(() => this.submitWaiting()); } }
    await this.save(p);
    if (this.p !== p) return;
    this.#poll();
    this.paintLater();
  }

  // ---- navigation ---------------------------------------------------------------------
  openProject(id) {
    return this.req('GET', `/api/lora-builds/${id}`).then(async (p) => {
      this.p = p; this.view = 'project'; this.files = []; this.error = ''; this.byKey.clear(); this.blocked = '';
      // Batch 42: 'making' with no promptId never reached ComfyUI (the app closed mid-send): send it again
      for (const v of p.vars || []) if (v.status === 'making' && !v.promptId) v.status = 'waiting';
      this.#layer();
      await this.syncHistory();
      this.paintLater(); this.#poll();
      if (p.vars.some((v) => v.status === 'waiting') && SENDS.includes(p.step)) this.submitWaiting();
    }).catch((e) => this.toast(e.message, 6000));
  }
  #layer() { if (!this.layer) this.layer = openLayer(() => { this.layer = null; this.closeProject(true); }, { escape: false }); }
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
    try { await this.req('DELETE', `/api/lora-builds/${id}`); } catch (e) { this.toast(e.message, 6000); await this.load(); return this.paintLater(); }
    if (this.p?.id === id) this.#leave(); // Batch 42: do not stay on (or save back) the deleted build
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

  /** The bar at the top of a build: back, name, saved, Switch (the list of builds). */
  top(title, saved, back) {
    return h('div.lb-top', {}, h('button.lb-back', { type: 'button', 'aria-label': 'Back to the builds', dataset: { act: 'lb-back' }, onclick: back }, h('i.i.i-chevron-left')),
      h('b.lb-title', {}, title), h('span.spacer'), h('span.lb-saved', {}, saved), h('button.lb-switch', { type: 'button', dataset: { act: 'lb-switch' }, onclick: back }, 'Switch'));
  }
  /** Six numbered steps (Type, Pictures, Plan, Make, Pick, Train): done = check, now = blue ring; on a phone the labels fold into "Step N of 6". */
  steps(i) {
    // Batch 50: a finished step can be tapped to go back to it (Type shares the Pictures screen)
    const go = ['pictures', this.p && needsBase(this.p) && this.p.vars.some((v) => v.cat === 'base') ? 'base' : 'pictures', 'plan', 'making', 'pick', null];
    const seg = (s, k) => {
      const cls = `lb-seg${k <= i ? '.on' : ''}${k === i ? '.now' : ''}${k < i ? '.done' : ''}`;
      const kids = [h('b.lb-dot', {}, k < i ? h('i.i.i-check', { 'aria-hidden': 'true' }) : String(k + 1)), h('span', {}, s)];
      if (!this.p || k >= i || !go[k]) return h(`div.${cls}`, k === i ? { 'aria-current': 'step' } : {}, ...kids);
      return h(`button.${cls}`, { type: 'button', 'aria-label': `Back to step ${k + 1}, ${s}`, dataset: { act: 'lb-goto', step: go[k] }, onclick: () => this.goBack(go[k]) }, ...kids);
    };
    return [h('div.lb-steps6', { 'aria-label': 'Steps' }, ...STEP6.map(seg)),
      h('p.lb-stepno', {}, 'Step ', h('b', {}, String(i + 1)), ` of 6 · ${STEP6[i]}`)];
  }
  /** Batch 50: look at an earlier step again (nothing is thrown away; "Start this step over" does that). */
  goBack(step) { if (this.p.step !== step) this.go(step); }
  /** Batch 50: the step's own "start over" button (asks first, says what goes). */
  overButton() {
    const p = this.p, made = p.vars.filter((v) => v.image && v.cat !== 'base').length;
    const spec = { plan: ['plan', 'Start over: plan the pictures again'], base: ['plan', null], making: ['plan', 'Start over: plan the pictures again'], pick: ['pick', 'Start over: pick again'], gaps: ['pick', 'Start over: pick again'] }[p.step];
    if (!spec || !spec[1]) return null;
    if (spec[0] === 'plan' && !p.vars.some((v) => v.cat !== 'base')) return null;
    return h('button.btn.lb-btn.danger', { type: 'button', dataset: { act: 'lb-over' }, onclick: () => this.startOver(spec[0], made) }, h('i.i.i-rotate-ccw'), spec[1]);
  }
  async startOver(kind, made) {
    const p = this.p;
    if (p.vars.some((v) => v.status === 'making')) return this.toast('The PC is still making pictures. Wait until it is done, then start over.', 6000);
    const msg = kind === 'plan' ? `Throw away the ${made} picture${made === 1 ? '' : 's'} made so far and plan them again? Your starting pictures${p.baseImg ? ' and the clean start' : ''} stay.`
      : `Clear the Keep and Reject of this round and pick again from its first picture?${p.round === 2 ? ' Your round 1 keeps stay.' : ''}`;
    if (!(await confirmDialog(msg, 'Start over'))) return;
    if (kind === 'plan') { p.vars = p.vars.filter((v) => v.cat === 'base'); p.round = 1; p.step = 'plan'; this.byKey.clear(); }
    else { for (const v of p.vars) if (v.round === (p.round || 1) && v.cat !== 'base') { v.pick = null; v.reason = ''; } this.lastReject = null; this.focusId = null; p.step = 'pick'; }
    await this.save(); this.paintLater(); this.m.root.scrollTop = 0;
  }
  cta(...btns) { return h('div.lb-cta', {}, ...btns.filter(Boolean)); }
  /** Batch 49: the ⓘ of a field (what it is, an example, what happens if it is wrong). */
  info(id) {
    const e = FIELD_HELP[id], title = e.title;
    const card = () => h('div.about', {}, ...[['What it is', e.what], ['Example', e.example], ['If it is empty or wrong', e.ifWrong]].map(([hd, tx]) => h('div.about-sec', {}, h('div.about-head', {}, hd), h('p', {}, tx))));
    const b = h('span.info-btn.preset-info.lb-info', {
      role: 'button', tabindex: '0', 'aria-label': `About ${title}`, 'aria-expanded': 'false', 'aria-controls': 'info-pop', 'aria-haspopup': 'dialog', dataset: { act: 'lb-info', field: id },
      onclick: (ev) => { ev.preventDefault(); ev.stopPropagation(); openInfo(b, title, card()); },
      onkeydown: (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); openInfo(b, title, card()); } },
    }, h('i.i.i-info', { 'aria-hidden': 'true' }));
    return b;
  }
  /** A field label with its ⓘ (and the optional note on the right). */
  lbl(text, id, right) { return h('div.lt-label', {}, h('span', {}, text, ' ', this.info(id)), right ? h('span', {}, right) : null); }
  /** The "what happens here" card at the top of a step: open the first time, folded after that (remembered on this device). */
  guide(step) {
    const g = STEP_HELP[step]; if (!g) return null;
    let seen = {}; try { seen = JSON.parse(localStorage.getItem('lb-guide-seen') || '{}'); } catch { /* private mode */ }
    // Keyboard sweep: open the first time, then folded; one the person opens by hand stays open through redraws (it used to fold shut and move the page).
    const opened = this.guideOpen ||= new Set();
    const d = h('details.lb-guide', { dataset: { guide: step }, open: !seen[step] || opened.has(step), ontoggle: (e) => { if (e.target.open) opened.add(step); else opened.delete(step); } }, h('summary', {}, h('i.i.i-info', { 'aria-hidden': 'true' }), h('b', {}, g.goal), h('span.muted', {}, ' What happens here')), h('p', {}, g.what));
    if (!seen[step]) { opened.add(step); seen[step] = 1; try { localStorage.setItem('lb-guide-seen', JSON.stringify(seen)); } catch { /* private mode */ } }
    return d;
  }
  /** "Next: ..." at the bottom of a step. */
  nextLine(step) { const g = STEP_HELP[step]; return g ? h('p.lb-next.muted', { dataset: { next: step } }, h('b', {}, 'Next: '), g.next.replace(/^Next,? /, '')) : null; }
  noun() { const w = String(this.p?.classWord || '').trim() || String(this.p?.name || '').trim().split(/\s+/).pop(); return (w || typeOf(this.p?.type).unit).toLowerCase(); }

  paintList() {
    const n = this.list?.length || 0;
    const head = h('div.lb-listhead', {}, h('span.lm-count', {}, this.list ? `${n} ${n === 1 ? 'build' : 'builds'}` : ''), h('span.spacer'),
      h('button.btn.head-btn.lb-new', { type: 'button', dataset: { act: 'lb-new' }, onclick: () => this.startNew() }, h('i.i.i-plus'), 'New build'));
    if (this.listError) return [head, h('p.muted.lm-empty', {}, this.listError)];
    if (!this.list) return [head, h('p.muted.lm-empty', {}, 'Loading…')];
    if (!n) return [head, h('div.lb-intro', {},
      h('b', {}, 'Make a LoRA from one good picture'),
      h('p.muted', {}, 'Drop in a picture you like and the app walks you through it: it makes more pictures of the same thing, you keep the good ones, and the kept set goes to training. You decide at every step.'))];
    const training = this.list.find((b) => b.step === 'training' && b.progress.who === 'pc'), making = this.list.find((b) => b.step === 'making');
    const note = training && making && training !== making ? `The PC does one thing at a time: ${training.name} is training, so ${making.name} waits for it. You can still pick and plan in any build meanwhile.`
      : 'The PC does one thing at a time. You can still pick and plan in any build while it works.';
    const hold = h('p.lb-lead.muted', {}, 'Press and hold a build to move it to a project or delete it.');
    return [head,
      h('p.lb-lead.muted', {}, 'Each build is saved. Leave any time and pick it up later. Only one trains at a time. The thin bar on each picture shows how far along it is: blue while it is waiting for you, amber while the PC is working.'),
      ...this.groupedRows(),
      h('p.lb-lead.muted', {}, note), hold];
  }

  row(b) {
    const i6 = IDX6[b.step] ?? 1, pc = b.progress.who === 'pc';
    const meta = b.step === 'pick' || b.step === 'gaps' ? `Round ${b.round} · ${b.picked} kept of ${b.total}` : b.step === 'making' ? `making ${b.total} pictures` : b.step === 'training' ? `${b.kept} kept` : `${b.starts} starting ${b.starts === 1 ? 'picture' : 'pictures'}`;
    const pills = b.step === 'making' && pc ? [h('span.lb-pill.pc', {}, 'Making pictures on the PC')]
      : b.step === 'training' && pc ? [h('span.lb-pill.pc', {}, 'Training now'), b.round === 2 ? null : h('span.lb-pill', {}, 'Round 2 ready after')]
      : b.step === 'training' ? [h('span.lb-pill', {}, b.progress.label)]
      : [h('span.lb-pill', {}, `Step ${i6 + 1} of 6: ${STEP6[i6]}`)];
    const open = h('button.lb-open', { type: 'button', dataset: { act: 'lb-open' }, onclick: () => { if (this.pressed) { this.pressed = false; return; } this.openProject(b.id); } },
      // batch 53: the build's real picture if it has one, otherwise no box at all (no first-letter box)
      b.thumb ? h('span.lb-thumb', {}, h('img', { src: viewUrl(b.thumb, { thumb: true }), alt: '', loading: 'lazy' }), this.bar(b.progress)) : null,
      h('span.lm-text', {}, h('span.lm-name', {}, b.name), h('span.lm-meta', {}, `${b.typeLabel} · ${meta} · changed ${ago(b.updatedAt)}`), h('span.lb-pills', {}, ...pills)),
      h('i.i.i-chevron-right.lb-go'));
    const dots = null;
    // long-press on the card opens the same menu
    let t = null, x0 = 0, y0 = 0;
    const clear = () => { clearTimeout(t); t = null; };
    open.addEventListener('pointerdown', (e) => { x0 = e.clientX; y0 = e.clientY; clear(); t = setTimeout(() => { t = null; this.pressed = true; navigator.vibrate?.(15); this.buildMenu(b, open, { x: x0, y: y0 }); }, 500); });
    open.addEventListener('pointermove', (e) => { if (t && Math.hypot(e.clientX - x0, e.clientY - y0) > 10) clear(); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) open.addEventListener(ev, clear);
    open.addEventListener('contextmenu', (e) => { e.preventDefault(); clear(); this.pressed = true; this.buildMenu(b, open, { x: e.clientX, y: e.clientY }); });
    return h('div.lb-row', { dataset: { id: b.id } }, open);
  }

  /** Batch 50: the long-press menu of a build (no dots button): Move to project, Delete (red). */
  buildMenu(b, anchor, at) {
    document.querySelector('.lb-menu')?.remove(); document.querySelector('.lb-menu-scrim')?.remove();
    let lay = null;
    let offVp = null;
    const close = () => { offVp?.(); offVp = null; scrim.remove(); el.remove(); const l = lay; lay = null; l?.release(); setTimeout(() => { this.pressed = false; }, 0); };
    const item = (cls, icon, label, fn) => h(`button${cls}`, { type: 'button', role: 'menuitem', onclick: () => { close(); fn(); } }, h(`i.i.${icon}`), label);
    const scrim = h('div.sheet-scrim.lb-menu-scrim', { style: { background: 'transparent' }, onclick: close });
    const el = h('div.lb-menu', { role: 'menu', 'aria-label': `${b.name}` },
      this.pickProject ? item('', 'i-folder-input', 'Move to project', () => this.moveBuild(b)) : null,
      item('.danger', 'i-trash-2', 'Delete', () => this.remove(b.id, b.name)));
    document.body.append(scrim, el);
    // Keyboard sweep: placed again when the window resizes (keyboard hiding, turning the tablet).
    const place = () => {
      if (!el.isConnected) return;
      const r = anchor.isConnected ? anchor.getBoundingClientRect() : { right: at?.x ?? 0, bottom: at?.y ?? 0 }, w = el.offsetWidth || 220;
      el.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, (at?.x ?? r.right) - w / 2))}px`;
      el.style.top = `${Math.max(8, Math.min(innerHeight - el.offsetHeight - 8, (at?.y ?? r.bottom) + 8))}px`;
    };
    place(); offVp = onViewport(place);
    lay = openLayer(() => close(), { panel: el });
  }
  async moveBuild(b) {
    const to = await this.pickProject(b.project || '');
    if (to === undefined) return;
    try {
      const p = await this.req('GET', `/api/lora-builds/${b.id}`);
      p.fproject = to.project || '';
      await this.req('PUT', `/api/lora-builds/${b.id}`, { project: p });
      if (this.p?.id === b.id) this.p.fproject = p.fproject;
      this.toast(`Moved "${b.name}" to ${this.projectName ? this.projectName(to.project) : 'the project'}`);
    } catch (e) { this.toast(e.message, 6000); }
    await this.load(); this.paintLater();
  }

  /** Batch 50: builds grouped under the Files project they were moved to (Unsorted ones first, no heading). */
  groupedRows() {
    const groups = new Map();
    for (const b of this.list) { const k = b.project || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(b); }
    if (groups.size === 1 && groups.has('')) return [h('div.lm-list.lb-list', {}, ...this.list.map((b) => this.row(b)))];
    const out = [];
    for (const [k, rows] of [...groups].sort((a, c) => (a[0] === '' ? -1 : c[0] === '' ? 1 : String(this.projectName?.(a[0])).localeCompare(String(this.projectName?.(c[0])))))) {
      if (k) out.push(h('div.lb-group', {}, this.projectName ? this.projectName(k) : 'Project'));
      out.push(h('div.lm-list.lb-list', {}, ...rows.map((b) => this.row(b))));
    }
    return out;
  }

  paintNew() {
    return [this.top('New build', 'Not saved yet', () => this.closeNew()), ...this.steps(0), this.guide('type'), h('div.lb-step', { dataset: { step: 'type' } },
      h('h2.lb-h', {}, 'What are you making a LoRA of?'),
      h('p.lb-lead.muted', {}, 'The answer changes what pictures the app helps you make.'),
      this.lbl('Kind of LoRA', 'kind'),
      // batch 54: one dropdown (default Character), each option with its one-line hint; the chosen kind's hint sits under it
      this.kindDropdown('Kind of LoRA', 'newtype', this.newType, (id) => { this.newType = id; }),
      h('p.lt-note.lb-kindhint', { dataset: { act: 'lb-kindhint' } }, typeOf(this.newType).hint),
      this.error ? h('p.lt-err', { role: 'alert' }, this.error) : null,
      this.cta(h('button.btn.primary', { type: 'button', dataset: { act: 'lb-type-next' }, onclick: () => this.create() }, 'Next: add pictures')), this.nextLine('type'))];
  }
  /** The kind of LoRA: the app's own dropdown, each kind with its one-line hint. It closes on a pick: the step under it changes with the kind. */
  kindDropdown(label, key, value, onPick) {
    const dd = dropdown({ className: 'lb-kind', label, value, options: BUILD_TYPES.map((x) => [x.id, x.label, x.blurb]), onChange: (id) => { dd.close(); onPick(id); this.paintLater(); } });
    dd.dataset.key = key;
    return dd;
  }
  closeNew() { if (this.layer) { const l = this.layer; this.layer = null; l.release(); } this.view = 'list'; this.paintLater(); }

  paintProject() {
    const p = this.p, i6 = IDX6[p.step] ?? 1;
    const body = ({
      pictures: () => this.stepPictures(), base: () => this.stepBase(), plan: () => this.stepPlan(), making: () => this.stepMaking(), pick: () => this.stepPick(), gaps: () => this.stepGaps(),
      handoff: () => this.stepHandoff(), training: () => this.stepTraining(), round2: () => this.stepRound2(), done: () => this.stepDone(),
    }[p.step] || (() => this.stepPictures()))();
    queueMicrotask(() => this.maybeCheckSet());
    return [this.top(p.name || 'New build', p.updatedAt ? `Saved ${ago(p.updatedAt)}` : 'Not saved yet', () => this.closeProject()), ...this.steps(i6), this.guide(p.step), body, this.overButton(), this.nextLine(p.step)];
  }

  training() {
    const p = this.p;
    if (!p?.trainedSlug) return null;
    // Batch 42: round 2 trains the same slug again: the newest job counts, and a live one beats a finished one
    // Batch 43: only jobs queued after this build's last Open in Train (round 1's finished job is not round 2's)
    const all = (this.m.queue?.jobs || []).filter((x) => x.slug === p.trainedSlug && (!p.trainAfter || (Number(x.createdAt) || 0) > p.trainAfter));
    const j = all.filter((x) => x.running || x.state === 'waiting').pop() || all[all.length - 1];
    return j ? { state: j.state, running: j.running, value: j.value, max: j.max } : null;
  }

  async go(step) { this.p.step = step; this.error = ''; await this.save(); this.#poll(); this.paintLater(); this.m.root.scrollTop = 0; if (step === 'plan') this.#look(); if (step === 'base') this.ensureBase(); }

  /** "What I see": Qwen looks at the first starting picture (best effort; the plan works without it). */
  async #look() {
    const p = this.p; if (!p || p.look || this.lookTried === p.id || !p.starts.length) return;
    this.lookTried = p.id;
    try {
      const r = await this.req('POST', '/api/qwen/describe', { image: p.starts[0], text: 'Describe this picture for a person in two short sentences: what it shows, its main colours and markings, and the setting. Plain words, no prompt style.' });
      if (this.p === p && r.prompt) { p.look = String(r.prompt).slice(0, 400); this.saveSoon(); this.paintLater(); }
    } catch { /* Qwen busy or not installed: the card says what the app will do instead */ }
  }
  keepChips() {
    const thing = this.p.kind === 'character' && thingOf(this.p.classWord);
    if (thing) return [{ id: 'markings', label: 'Keep markings', phrase: 'only the markings already on it in the picture' }, { id: 'clothing', label: 'Keep what it wears', phrase: 'everything it wears' }];
    return this.p.kind === 'character'
      ? [{ id: 'markings', label: 'Keep markings', phrase: 'only the markings already on the person in the picture (add no new scars, cuts or tattoos)' }, { id: 'clothing', label: 'Keep clothing', phrase: 'the clothing' }]
      : [{ id: 'colours', label: 'Keep colours', phrase: 'the colours' }, { id: 'materials', label: 'Keep materials', phrase: 'the materials and textures' }, { id: 'rendering', label: 'Keep the rendering', phrase: 'the rendering style' }];
  }
  changesOn() { const p = this.p; return p.changes ?? defaultChanges((p.keeps ?? this.defaultKeeps()).includes('clothing'), p.classWord); }
  defaultKeeps() { return this.p.kind === 'character' ? [] : ['colours']; }
  /** What this picture must keep. Never what its own prompt changes: another light changes the colours (lora-22), new clothes the clothing. */
  keepText(v) {
    const p = this.p, on = (p.keeps ?? this.defaultKeeps()).filter((id) => !(id === 'colours' && v?.cat === 'times') && !(id === 'clothing' && /\bwearing |Dress them in/.test(v?.prompt || '')));
    return [...this.keepChips().filter((c) => on.includes(c.id)).map((c) => c.phrase), (p.keepNote || '').trim()].filter(Boolean).join(', ');
  }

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
      useEl.textContent = useLine(t, p.classWord, p.kind, ABOUT[p.type]);
      trig.placeholder = defaultTrigger(slugify(p.name || 'build'));
    };
    const trig = h('input.lt-input', { value: p.trigger || '', placeholder: defaultTrigger(slug), 'aria-label': 'Trigger word', dataset: { key: 'trigger' }, oninput: (e) => { p.trigger = e.target.value; upd(); this.saveSoon(); } });
    const name = h('input.lt-input', { value: p.name, placeholder: 'e.g. Pimbo (my robot)', 'aria-label': 'Name', dataset: { key: 'name' }, oninput: (e) => { p.name = e.target.value; upd(); this.saveSoon(); } });
    const cw = h('input.lt-input', { value: p.classWord || '', placeholder: 'robot', 'aria-label': 'Class word', dataset: { key: 'classWord' }, oninput: (e) => { p.classWord = e.target.value; upd(); this.saveSoon(); } });
    queueMicrotask(upd);
    const total = p.starts.length + this.files.length;
    const rm = (fn) => h('button.lt-x', { type: 'button', 'aria-label': 'Remove this picture', onclick: fn }, '×');
    const tiles = [
      ...p.starts.map((s, i) => h('div.lb-ptile', {}, h('img', { src: viewUrl(s, { thumb: true }), alt: `Starting picture ${i + 1}` }), i === 0 ? h('span.lb-badge', {}, 'Main') : null, rm(() => { p.starts.splice(i, 1); if (!i) { p.look = ''; this.lookTried = null; } this.saveSoon(); this.paintLater(); }))),
      ...this.files.map((f, i) => h('div.lb-ptile', {}, h('img', { src: (f._url ||= URL.createObjectURL(f)), alt: `New starting picture ${i + 1}` }), !p.starts.length && i === 0 ? h('span.lb-badge', {}, 'Main') : null, rm(() => { this.files.splice(i, 1); this.paintLater(); }))),
      total < 6 ? h('button.lb-padd', { type: 'button', 'aria-label': 'Add starting pictures', dataset: { act: 'lb-plus' }, onclick: () => this.plusSheet() }, '+') : null,
    ];
    const typeSel = this.kindDropdown('What kind of LoRA?', 'type', p.type, (id) => {
      const t = typeOf(id); if (t.id === p.type) return;
      p.type = t.id; p.kind = t.kind; p.counts = defaultCounts(t.id, Math.max(1, total)); p.countsTouched = false; p.keeps = undefined; p.changes = undefined;
      this.dropBase(); // lora-08: a clean start is for a character only: the other kinds are made from the picture itself
      this.saveSoon();
    });
    const made = p.vars.some((v) => v.cat !== 'base');
    typeSel.disabled = made;
    return h('div.lb-step', { dataset: { step: 'pictures' } },
      h('h2.lb-h', {}, 'Drop in your starting pictures'),
      h('p.lb-lead.muted', {}, 'At least 1, as many as you like. More than one helps the app see what must stay the same.'),
      this.lbl('What kind of LoRA?', 'kind'), typeSel,
      made ? h('p.lt-note', { dataset: { act: 'lb-kindfixed' } }, 'This build already has pictures. Tap Start over in the Plan step to change the kind.') : null,
      this.lbl('Starting pictures', 'starts', `${total} added`),
      h('div.lb-pgrid3', {}, ...tiles),
      h('p.lb-lead.muted', {}, "Tap + to add from the camera, this device's files (Google Drive too) or Comfy UI."),
      this.lbl('Name', 'name'),  name,
      this.lbl('Trigger word', 'trigger', 'optional'), trig,
      p.kind === 'style' ? null : this.lbl('Class word', 'classWord', 'what it is, e.g. robot, woman, dog'),
      p.kind === 'style' ? null : cw, useEl, trigAdv, // keyboard sweep: the trigger advice sits BELOW the class word box, so it appearing while typing no longer moves the box you are about to tap
      this.error ? h('p.lt-err', { role: 'alert' }, this.error) : null,
      this.busy ? h('p.lt-note', { role: 'status', dataset: { act: 'lb-busy' } }, this.busy) : null,
      this.cta(h('button.btn.primary', { type: 'button', dataset: { act: 'lb-pictures-next' }, disabled: !total || !!this.busy, onclick: () => this.picturesNext() }, needsBase(p) && (!p.vars.some((v) => v.cat === 'base') || this.baseStale()) ? 'Next: make a clean start' : 'Next: look at my pictures')));
  }

  /** The + button: Camera, Files on this device (includes Google Drive), Comfy UI. */
  plusSheet() {
    const scrim = h('div.sheet-scrim', { onclick: () => close() });
    let lay = null;
    const close = () => { scrim.remove(); el.remove(); const l = lay; lay = null; l?.release(); };
    const input = (attrs) => h('input', { type: 'file', accept: 'image/*', hidden: true, ...attrs, onchange: (e) => { this.addFiles([...e.target.files]); e.target.value = ''; close(); } });
    const cam = input({ capture: 'environment', dataset: { src: 'camera' } }), files = input({ multiple: true, dataset: { src: 'files' } });
    const row = (icon, title, sub, act, fn) => h('button.sheet-row', { type: 'button', dataset: { act }, onclick: fn }, h(`i.i.${icon}`), h('span', {}, title, sub ? h('small.muted', {}, sub) : null), h('i.i.i-chevron-right'));
    const el = h('div.sheet.lb-plus', { role: 'dialog', 'aria-label': 'Add pictures' }, sheetHead('Add starting pictures from', () => close()),
      row('i-smartphone', 'Camera', '', 'lb-src-camera', () => cam.click()),
      row('i-folder-open', 'Files on this device', 'Includes Google Drive', 'lb-src-files', () => files.click()),
      this.fromComfy ? row('i-images', 'Comfy UI', "Pictures already in the app's Files", 'lb-src-comfy', () => { close(); this.fromComfy(6 - this.p.starts.length - this.files.length, async (imgs) => { await this.addFromComfy(imgs); }); }) : null,
      cam, files);
    document.body.append(scrim, el);
    lay = openLayer(() => close(), { panel: el });
  }

  addFiles(list) {
    const room = Math.max(0, 6 - this.p.starts.length - this.files.length);
    const take = list.filter((f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp|heic)$/i.test(f.name)).slice(0, room);
    if (list.length > take.length) this.toast(take.length < room ? 'Only pictures can be added' : 'Six starting pictures is the most', 5000);
    this.files.push(...take);
    this.paintLater();
    this.uploadFiles(); // batch 53: saved as soon as it is added, so the card, the thumbnail and a later reopen all see it
  }
  async addFromComfy(imgs) {
    const out = [];
    for (const img of imgs) {
      try { const r = await fetch(viewUrl(img)); if (!r.ok) throw new Error(String(r.status)); const blob = await r.blob(); out.push(new File([blob], img.filename, { type: blob.type || 'image/png' })); } catch { this.toast(`Could not load ${img.filename}`, 5000); }
    }
    this.addFiles(out);
  }

  /** Batch 53: upload the added pictures into p.starts and save, one after another (also run by "Next" for any left over). */
  uploadFiles() {
    const p = this.p; if (!p) return Promise.resolve();
    this.upChain = (this.upChain || Promise.resolve()).then(async () => {
      if (this.p !== p) return;
      const folder = `concept-build/${p.id}`;
      let n = 0;
      for (const f of [...this.files]) {
        if (this.p !== p) return;
        this.busy = 'Uploading the pictures…'; this.paintLater();
        const blob = await this.shrink(f, 1024);
        if (!blob) { this.files = this.files.filter((x) => x !== f); this.error = `${f.name} could not be opened. It may be damaged or a format the browser cannot read (HEIC?).`; continue; }
        const up = await this.upload(blob, `start${Date.now().toString(36)}${p.starts.length}.png`, folder);
        p.starts.push({ filename: up.name, subfolder: up.subfolder || folder, type: 'input' });
        this.files = this.files.filter((x) => x !== f); // uploaded: a retry must not upload it again
        n++;
      }
      if (n && this.p === p) await this.save();
    }).catch((e) => { this.error = e.message; }).finally(() => {
      if (this.p === p && !this.files.length) this.busy = '';
      this.paintLater();
      // a redraw waits while a box is being typed in (keyboard sweep): free the Next button and drop the busy line directly
      if (this.p === p && !this.busy) { const b = this.m.body?.querySelector('[data-act="lb-pictures-next"]'); if (b && p.starts.length) b.disabled = false; this.m.body?.querySelector('[data-act="lb-busy"]')?.remove(); }
    });
    return this.upChain;
  }

  /** Is the clean start made from a picture that is no longer the first starting picture? (src: what it was made from) */
  baseStale() {
    // a change Claude made before batch 54 was drawn from the clean start itself: that says nothing about the starting picture
    const p = this.p, bases = p.vars.filter((v) => v.cat === 'base'), b = bases.findLast((v) => v.src && !bases.some((x) => sameImage(x.image, v.src)));
    return !!b && !!p.starts[0] && !sameImage(b.src, p.starts[0]);
  }
  /** Forget the clean start and everything known from it (the other pictures are the caller's business). */
  dropBase() {
    const p = this.p;
    p.vars = p.vars.filter((v) => v.cat !== 'base');
    p.baseImg = null; p.baseSkipped = false; p.baseEdits = []; p.identity = ''; this.identityP = null;
  }

  async picturesNext() {
    const p = this.p;
    if (!(p.name || '').trim()) { this.error = 'Give it a name.'; return this.paintLater(); }
    if (!p.starts.length && !this.files.length) { this.error = 'Add at least one starting picture.'; return this.paintLater(); }
    this.busy = 'Uploading the pictures…'; this.error = ''; this.paintLater();
    try {
      await this.uploadFiles();
      if (this.error) throw new Error(this.error);
      if (!p.starts.length) throw new Error('Add at least one starting picture.');
      // lora-28: more starting pictures need fewer new ones, unless the user set the numbers or pictures were made from them
      if (!p.countsTouched && !p.vars.some((v) => v.cat !== 'base')) p.counts = defaultCounts(p.type, p.starts.length);
      if (needsBase(p) && this.baseStale()) { // lora-07: another first picture: the old clean start shows the old one
        const n = p.vars.filter((v) => v.cat !== 'base').length;
        if (p.vars.some((v) => v.status === 'making')) throw new Error('The PC is still making pictures. Wait until it is done.');
        if (!n || await confirmDialog(`Your starting picture changed. Make a new clean start from it? The ${n} picture${n === 1 ? '' : 's'} made from the old one ${n === 1 ? 'is' : 'are'} thrown away.`, 'Make a new one')) { this.dropBase(); p.vars = []; p.round = 1; }
      }
      p.step = needsBase(p) && !p.vars.some((v) => v.cat === 'base') ? 'base' : 'plan';
      await this.save();
    } catch (e) { this.error = e.message; } finally { this.busy = ''; }
    this.paintLater(); this.m.root.scrollTop = 0; this.#look();
    if (p.step === 'base') this.ensureBase();
  }

  // ---- batch 54: where a picture came from, the viewer, and the picture checks -----------------------
  /** The picture a made picture is built from: the clean start for a character (never silently the original photo). */
  inputFor(v) {
    const p = this.p;
    if (v.src) return v.src;
    if (v.cat === 'base') return p.starts[0];
    if (needsBase(p) && (v.cat === 'angles' || v.cat === 'closeups')) {
      const nb = [...p.vars].reverse().find((x) => x.cat === 'base' && x.image && x.pick !== 'reject');
      const b = p.baseImg || nb?.image;
      if (b) return b;
      if (p.baseSkipped) return p.starts[0];
      throw new Error('Use this clean start first');
    }
    return p.baseImg || p.starts[v.from] || p.starts[0];
  }
  srcLabelOf(v, img) {
    const p = this.p;
    if (sameImage(p.baseImg, img) || p.vars.some((x) => x.cat === 'base' && sameImage(x.image, img))) return 'clean start';
    if (p.starts.some((x) => sameImage(x, img))) return 'your picture';
    return v.cat === 'claude' ? 'original' : v.after ? v.after.toLowerCase() : 'earlier picture';
  }
  /** One short line about the person (hair, glasses, clothes) for the turnaround's "same person" line (best effort). */
  async fetchIdentity(img) {
    const p = this.p; if (!p || !img) return;
    try { const r = await this.req('POST', '/api/qwen/check', { image: img, what: 'who', classWord: p.classWord || '' }); if (r?.who) { p.identity = r.who; this.saveSoon(); } } catch { /* Qwen busy or off: the line just says "the same person" */ }
  }
  /** Items for the Files viewer from build pictures (no Reuse / Favorite / Delete: the viewer opens bare). */
  picItems(list) {
    return list.map((v) => ({ image: v.image, id: v.id, meta: { prompt: [v.label, v.srcLabel ? `from the ${v.srcLabel}` : '', v.flag || '', v.soft ? 'soft' : ''].filter(Boolean).join(' · ') } }));
  }
  /** Tap a picture: the viewer opens on it and swipes through getList() (read again each time, so new ones join). */
  openVars(getList, v) {
    if (!this.openPictures || !v?.image) return;
    const i = Math.max(0, getList().findIndex((x) => x.id === v.id));
    this.openPictures(() => this.picItems(getList()), i);
  }
  openImages(images, i = 0, labels = []) {
    if (!this.openPictures) return;
    const items = images.filter(Boolean).map((image, k) => ({ image, id: 'img' + k, meta: { prompt: labels[k] || '' } }));
    this.openPictures(() => items, Math.max(0, i));
  }
  roundDone() { const r = this.p?.round || 1; return (this.p?.vars || []).filter((v) => v.status === 'done' && v.image && v.round === r); }
  /** The face of the clean start, big, so the eyes can be checked before "Use this". */
  zoomFace(image) {
    let lay = null;
    const close = () => { ov.remove(); const l = lay; lay = null; l?.release(); };
    const ov = h('div.lb-zoom', { role: 'dialog', 'aria-label': 'Face close-up', dataset: { act: 'lb-zoom' }, onclick: close }, h('img', { src: viewUrl(image), alt: 'The face, zoomed in', draggable: false }), h('span.lb-zoom-hint', {}, 'Tap to go back'));
    document.body.append(ov);
    lay = openLayer(() => { lay = null; ov.remove(); }, { panel: ov });
  }
  /** The next pictures of the Pick step are loaded ahead as ready <img> elements: Keep / Reject shows the next one at once. */
  preloadNext(queue) {
    const keep = new Set();
    for (const v of queue.slice(1, 4)) {
      const url = viewUrl(v.image); keep.add(url);
      if (!this.pre.has(url)) { const im = new Image(); im.decoding = 'async'; im.src = url; im.decode?.().catch(() => {}); this.pre.set(url, im); }
    }
    for (const k of [...this.pre.keys()]) if (!keep.has(k) && this.pre.size > 6) this.pre.delete(k);
  }
  bigPicture(v) {
    const url = viewUrl(v.image), ready = this.pre.get(url);
    if (ready && ready.complete && ready.naturalWidth) { this.pre.delete(url); ready.className = 'lb-big'; ready.alt = v.label; ready.draggable = false; return ready; }
    return h('img.lb-big', { src: url, alt: v.label, draggable: false });
  }

  /** The clean start check: background grey? eyes level and the same size? the same person? A bad one is made again (up to 2 more tries). */
  async runBaseCheck(v) {
    const p = this.p; if (!p || this.checking.has(v.id) || v.checked) return;
    this.checking.add(v.id); this.paintLater();
    try {
      try { const g = cornerGrey(await pixelsOf(viewUrl(v.image), 256)); v.bg = { ok: g.ok, reason: g.reason, lum: Math.round(g.lum) }; } catch { v.bg = null; }
      let c = null;
      if (!this.noQwen) { try { c = await this.req('POST', '/api/qwen/check', { image: v.image, other: p.starts[0], what: 'face', classWord: p.classWord || '' }); } catch (e) { if (!(e.status === 409 || /busy/i.test(String(e.message)))) this.noQwen = true; } }
      v.eyes = c ? { ok: c.eyes_ok, same: c.same_person, problem: c.problem } : null;
      v.checked = true;
      const badBg = v.bg && !v.bg.ok, badEyes = c && (!c.eyes_ok || !c.same_person);
      if ((badBg || badEyes) && !v.pick && (v.attempt || 0) < 2 && !p.vars.some((x) => x.cat === 'base' && x.status !== 'done' && x.status !== 'failed')) {
        const why = badEyes ? (c.eyes_ok ? `it did not look like the same ${this.who()}` : 'the eyes looked off') : 'the background was not neutral grey';
        v.pick = 'reject';
        const nv = { ...v, id: newId(), status: 'waiting', pick: null, reason: '', image: undefined, promptId: null, historyId: null, error: '', checked: false, bg: null, eyes: null, attempt: (v.attempt || 0) + 1, note: `I made it again because ${why}.`, prompt: v.prompt.includes(strongerFor(p.classWord)) ? v.prompt : v.prompt + strongerFor(p.classWord) };
        delete nv.image;
        p.vars.push(nv);
        await this.save(p); this.checking.delete(v.id); this.paintLater(); this.submitWaiting();
        return;
      }
    } finally { this.checking.delete(v.id); }
    this.saveSoon(); this.paintLater();
  }
  /** Make step: once the PC is free, each made picture is checked (eyes, the same person for the turnaround, how crisp it is). */
  maybeCheckSet() {
    const p = this.p;
    if (!p || this.setChecking || this.noQwen === 'all') return;
    if (!['making', 'pick', 'gaps'].includes(p.step) || this.blocked) return;
    if (p.vars.some((v) => v.status === 'making' || v.status === 'waiting')) return; // the card is busy: later
    const todo = p.vars.filter((v) => v.status === 'done' && v.image && !v.checked && v.cat !== 'base' && v.round !== 2 && v.round !== 0 && !v.lora);
    if (!todo.length) return;
    this.setChecking = true; this.setCheckN = todo.length;
    this.runSetChecks(p, todo).catch(() => {}).finally(() => { this.setChecking = false; this.setCheckN = 0; this.paintLater(); });
  }
  async runSetChecks(p, todo) {
    const nb = [...p.vars].reverse().find((x) => x.cat === 'base' && x.image && x.pick !== 'reject');
    const ref = p.baseImg || nb?.image || p.starts[0];
    let refSharp = 0; try { refSharp = sharpness(await pixelsOf(viewUrl(ref), 512)); } catch { /* no crispness reference */ }
    for (let i = 0; i < todo.length; i++) {
      if (this.p !== p) return;
      const v = todo[i]; this.checking.add(v.id); this.setCheckN = todo.length - i;
      try { const px = await pixelsOf(viewUrl(v.image), 512); v.sharp = Math.round(sharpness(px)); v.soft = isSoft(v.sharp, refSharp); } catch { /* unreadable: no crispness mark */ }
      let c = null;
      if (!this.noQwen && needsBase(p)) { // lora-21: only a character has a face to compare
        try { c = await this.req('POST', '/api/qwen/check', { image: v.image, other: v.cat === 'angles' || v.cat === 'closeups' ? ref : null, what: 'face', classWord: p.classWord || '', hold: i < todo.length - 1 }); }
        catch (e) { if (e.status === 409 || /busy/i.test(String(e.message))) { this.checking.delete(v.id); clearTimeout(this.chkT); this.chkT = setTimeout(() => this.maybeCheckSet(), 30000); return; } this.noQwen = true; }
      }
      v.checked = true; this.checking.delete(v.id);
      if (c && (!c.eyes_ok || !c.same_person)) {
        v.flag = !c.eyes_ok ? 'Eyes off' : `Not the same ${this.who()}`;
        // lora-03: a picture the user already kept or rejected stays as they decided: it only gets the badge
        if (!v.retry && !v.pick) { // made again once, from the same input with a new seed; the flagged one is rejected
          v.pick = 'reject'; v.reason = !c.eyes_ok ? 'Eyes look wrong' : 'Face changed';
          const nv = { ...v, id: newId(), status: 'waiting', pick: null, reason: '', flag: '', checked: false, promptId: null, historyId: null, error: '', retry: 1, sharp: undefined, soft: undefined };
          delete nv.image; p.vars.push(nv);
        }
      }
      this.saveSoon(); this.paintLater();
    }
    await this.save(p); this.submitWaiting();
  }
  /** "person", or the class word of something else ("dog"). */
  who() { return thingOf(this.p?.classWord) || 'person'; }

  // ---- step: clean start (characters) -------------------------------------------------------
  /** Batch 49: one Klein edit of the first starting picture: the same person alone on a plain background. */
  async ensureBase() {
    const p = this.p; if (!p || !needsBase(p) || p.vars.some((v) => v.cat === 'base')) return;
    p.vars.push(planBase({ classWord: p.classWord })); p.baseEdits = [];
    await this.save(); this.paintLater(); this.submitWaiting();
  }
  /** Batch 51: the picture on screen for the Claude button (the clean start candidate, or the one being picked). */
  screenPicture() {
    const p = this.p; if (!p || this.view !== 'project') return null;
    if (p.step === 'base') {
      const b = [...p.vars].reverse().find((v) => v.cat === 'base' && v.image), img = b?.image || p.starts[0];
      return img ? { image: img, label: b?.label || 'Starting picture' } : null;
    }
    if (['pick', 'gaps', 'round2'].includes(p.step)) {
      const round = p.round || 1, v = this.currentVar() || [...p.vars].reverse().find((x) => x.round === round && x.status === 'done' && x.image);
      return v?.image ? { image: v.image, label: v.label } : null;
    }
    return null;
  }
  /** Batch 51: Claude's edit_build_picture. The step decides what is edited; the result is a NEW picture (the original stays).
   *  Batch 54: always made from the ORIGINAL once, with every request of this picture together (a Klein pass over a Klein result
   *  made the skin blotchier each time). Clean start: the original is the starting picture and p.baseEdits holds the requests;
   *  other steps: a picture that is itself an edit carries its own root and instructions. */
  async claudeEdit(instruction) {
    const p = this.p, sp = this.screenPicture();
    if (!p || !sp) throw new Error('there is no picture on screen to change');
    const base = p.step === 'base';
    if (base && p.vars.some((v) => v.cat === 'base' && (v.status === 'making' || v.status === 'waiting'))) throw new Error('the clean start is still being made');
    let root, list, replaced = null;
    if (base) { root = p.starts[0]; p.baseEdits = [...(p.baseEdits || []), instruction]; list = p.baseEdits; }
    else {
      const cur = p.vars.find((x) => sameImage(x.image, sp.image));
      if (cur?.cat === 'claude' && cur.root) { root = cur.root; list = [...(cur.instructions || []), instruction]; replaced = cur; }
      else { root = sp.image; list = [instruction]; }
    }
    const v = planClaudeEdit({ target: base ? 'base' : 'current', instructions: list, root, round: p.round || 1, classWord: needsBase(p) ? p.classWord : '' });
    if (base) { const last = [...p.vars].reverse().find((x) => x.cat === 'base'); if (last) last.pick = 'reject'; }
    if (replaced && !replaced.pick) { replaced.pick = 'reject'; replaced.reason = ''; }
    p.vars.push(v);
    await this.save(); this.paintLater(); this.submitWaiting();
    return v;
  }
  /** Batch 54: "Undo last request": drop the newest instruction of an edit and make the picture again from the original.
   *  -> the new picture, or null when nothing is left to apply (the original is back). */
  async undoEdit(v) {
    const p = this.p; if (!p || !v || !v.root) return null;
    if (v.status === 'making' || v.status === 'waiting') throw new Error('wait until it is made');
    const rest = (v.instructions || []).slice(0, -1), base = v.cat === 'base';
    v.pick = 'reject';
    if (base) p.baseEdits = rest;
    if (!rest.length) { if (base) { const prev = [...p.vars].reverse().find((x) => x.cat === 'base' && x !== v && x.image && !x.instructions?.length); if (prev) prev.pick = null; } await this.save(); this.paintLater(); return null; }
    const n = planClaudeEdit({ target: base ? 'base' : 'current', instructions: rest, root: v.root, round: v.round || p.round || 1, classWord: needsBase(p) ? p.classWord : '' });
    p.vars.push(n);
    await this.save(); this.paintLater(); this.submitWaiting();
    return n;
  }
  async baseAgain() {
    const p = this.p, last = [...p.vars].reverse().find((v) => v.cat === 'base');
    if (last) { last.pick = 'reject'; if (last.status === 'failed') last.error = ''; }
    p.baseEdits = []; // batch 54: a fresh clean start has no Claude requests yet
    p.vars.push(planBase({ classWord: p.classWord }));
    await this.save(); this.paintLater(); this.submitWaiting();
  }
  /** Batch 54: the clean start was the cause: a new one is made, and the pictures made from the old one are cleared (the starting pictures stay). */
  async redoBase() {
    const p = this.p;
    if (p.vars.some((v) => v.status === 'making')) return this.toast('The PC is still making pictures. Wait until it is done.', 6000);
    if (!(await confirmDialog('Make a new clean start? The pictures made from the old one are thrown away and made again from the new one. Your starting pictures stay.', 'Make a new one'))) return;
    p.vars = []; this.dropBase(); p.round = 1; p.counts = { ...(p.counts || {}), angles: 0 };
    p.vars.push(planBase({ classWord: p.classWord })); p.step = 'base'; this.byKey.clear();
    await this.save(); this.paintLater(); this.m.root.scrollTop = 0; this.submitWaiting();
  }
  async baseUse(img) {
    const p = this.p, last = [...p.vars].reverse().find((v) => v.cat === 'base');
    if (img && last) { last.pick = 'keep'; p.baseImg = img; p.baseSkipped = false; p.identity = ''; this.identityP = this.fetchIdentity(img); }
    else { if (last && !last.pick) last.pick = 'reject'; p.baseImg = null; p.baseSkipped = true; p.identity = ''; this.identityP = this.fetchIdentity(p.starts[0]); }
    await this.go('plan');
  }
  stepBase() {
    const p = this.p, cur = [...p.vars].reverse().find((v) => v.cat === 'base');
    const st = cur?.status || 'waiting';
    // batch 54: the face and the background are checked before "Use this" (a bad one is made again by itself)
    if (st === 'done' && cur && !cur.checked) queueMicrotask(() => this.runBaseCheck(cur));
    const checking = !!cur && this.checking.has(cur.id) || (st === 'done' && cur && !cur.checked);
    const text = st === 'done' ? (checking ? `Checking the ${thingOf(p.classWord) ? 'likeness' : 'eyes'} and the background…` : `Here is the clean version. Does it look like the same ${this.who()}?`) : st === 'failed' ? `It could not be made${cur.error ? `: ${cur.error}` : ''}.` : cur?.attempt ? 'Making it again (about 40 seconds)…' : 'Making the clean version on the PC (about 40 seconds)…';
    const verdict = st !== 'done' || checking ? null : (() => {
      const bits = [];
      if (cur.bg && !cur.bg.ok) bits.push(`The background is not a neutral grey (${cur.bg.reason}).`);
      if (cur.eyes && !cur.eyes.ok) bits.push('The eyes look off.');
      if (cur.eyes && !cur.eyes.same) bits.push(`It may not look like the same ${this.who()}.`);
      if (bits.length) return h('p.lt-warn.lb-chk', { role: 'status', dataset: { act: 'lb-chk', ok: '0' } }, bits.join(' '), ' Tap Make another, or look closer with Zoom in on the face.');
      return h('p.lt-note.lb-chk', { role: 'status', dataset: { act: 'lb-chk', ok: cur.eyes || cur.bg ? '1' : '' } }, cur.eyes || cur.bg ? thingOf(p.classWord) ? 'Background and likeness checked: they look right.' : 'Eyes and background checked: they look right.' : `Not checked (the checker is busy). Look at ${thingOf(p.classWord) ? 'it' : 'the eyes'} yourself.`);
    })();
    const own = p.starts[0], img = cur?.image;
    const tap = (k) => () => this.openImages([own, img].filter(Boolean), k, ['Your picture', 'Clean start']);
    return h('div.lb-step', { dataset: { step: 'base' } },
      h('h2.lb-h', {}, `Same ${this.who()}, no room`),
      h('p.lb-lead.muted', {}, text),
      cur?.note ? h('p.lt-note.lb-chk', { role: 'status' }, cur.note) : null,
      this.waitLine(),
      h('div.lb-basepair', {},
        h('div.lb-basecol', {}, h('div.lb-ptile.lb-tap', { onclick: tap(0) }, own ? h('img', { src: viewUrl(own, { thumb: true }), alt: 'Your picture' }) : null), h('small', {}, 'Your picture')),
        h('div.lb-basecol', {}, h(`div.lb-ptile.s-${st}${img ? '.lb-tap' : ''}`, { dataset: { status: st }, onclick: img ? tap(1) : undefined }, img ? h('img', { src: viewUrl(img), alt: 'Clean start' }) : (st === 'failed' ? h('span.lb-wait', {}, '!') : cur && (st === 'making' || st === 'waiting') ? this.liveTile(cur, 'Making the clean version') : null)), h('small', {}, h('span', {}, 'Clean start '), this.info('base')))),
      verdict,
      img ? h('button.link.lb-zoombtn', { type: 'button', dataset: { act: 'lb-zoom-face' }, onclick: () => this.zoomFace(img) }, h('i.i.i-maximize-2'), 'Zoom in on the face') : null,
      this.error ? h('p.lt-err', { role: 'alert' }, this.error) : null,
      this.cta(h('button.btn.primary', { type: 'button', dataset: { act: 'lb-base-use' }, disabled: st !== 'done' || checking, onclick: () => this.baseUse(cur.image) }, 'Use this'),
        h('button.btn', { type: 'button', dataset: { act: 'lb-base-again' }, disabled: st === 'waiting' || st === 'making' || checking, onclick: () => this.baseAgain() }, h('i.i.i-sparkles'), 'Make another')),
      h('button.link.lb-del', { type: 'button', dataset: { act: 'lb-base-skip' }, onclick: () => this.baseUse(null) }, 'Use my original instead'),
      h('button.link.lb-del', { type: 'button', dataset: { act: 'lb-base-back' }, onclick: () => this.go('pictures') }, 'Back to my pictures'));
  }

  // ---- step: plan --------------------------------------------------------------------------
  stepPlan() {
    const p = this.p, cats = categoriesFor(p.type), noun = this.noun(), ch = p.kind === 'character';
    const n = cats.reduce((a, c) => a + (Number(p.counts?.[c.id]) || 0), 0);
    const rows = cats.map((c) => h('div.lb-plan-row', { dataset: { cat: c.id } },
      h('span.lb-ico', {}, h(`i.i.${c.icon || 'i-box'}`)),
      h('span.lb-plan-name', {}, h('b', {}, c.label, ' ', this.info('count')), h('small', {}, c.how)),
      h('span.lb-stepper', {},
        h('button', { type: 'button', 'aria-label': `Fewer ${c.label}`, dataset: { act: 'lb-less' }, onclick: () => this.bump(c.id, -1) }, h('i.i.i-minus')),
        h('b.lb-count', { 'aria-label': `${c.label} count` }, String(p.counts?.[c.id] ?? 0)),
        h('button', { type: 'button', 'aria-label': `More ${c.label}`, dataset: { act: 'lb-more' }, onclick: () => this.bump(c.id, 1) }, h('i.i.i-plus')))));
    const on = p.keeps ?? this.defaultKeeps();
    const chips = this.keepChips().map((c) => h(`button.lb-chip${on.includes(c.id) ? '.on' : ''}`, { type: 'button', dataset: { keep: c.id }, 'aria-pressed': String(on.includes(c.id)), onclick: () => { p.keeps = on.includes(c.id) ? on.filter((x) => x !== c.id) : [...on, c.id]; if (c.id === 'clothing' && p.kind === 'character') { const cur = this.changesOn().filter((x) => x !== 'outfit'); p.changes = p.keeps.includes('clothing') || thingOf(p.classWord) ? cur : [...cur, 'outfit']; } else if (c.id === 'clothing' && p.keeps.includes('clothing') && p.counts) p.counts.outfits = 0; this.saveSoon(); this.paintLater(); } }, c.label));
    const keep = h('textarea.lt-input.lb-keep', { rows: 2, placeholder: ch ? 'e.g. the single yellow eye and the cracked glaze on the left arm' : 'e.g. the hand-drawn white lines on blue paper', 'aria-label': 'Also keep', dataset: { key: 'keepNote' }, oninput: (e) => { p.keepNote = e.target.value; this.saveSoon(); } });
    keep.value = p.keepNote || '';
    const see = h('div.lb-card.lb-see', {}, h('b', {}, ch ? 'What I see' : 'The look I see', ' ', this.info('keepChips')),
      h('p', {}, p.look || (ch ? `Your ${noun}. I keep it the same and change only what you plan.` : `Your ${noun} look. I keep it the same and make new things in it.`)), h('div.lb-chips', {}, ...chips));
    const strip = ch ? null : h('div.lb-startstrip', {}, ...p.starts.map((s, i) => h('div.lb-ptile.lb-tap', { onclick: () => this.openImages(p.starts, i, p.starts.map((_, k) => `Starting picture ${k + 1}`)) }, h('img', { src: viewUrl(s, { thumb: true }), alt: `Starting picture ${i + 1}` }), i === 0 ? h('span.lb-badge', {}, 'Main') : null)));
    if (ch) return this.stepPlanCharacter(see, keep);
    return h('div.lb-step', { dataset: { step: 'plan' } },
      h('h2.lb-h', {}, `Here is my plan for your ${noun}`),
      h('p.lb-lead.muted', {}, ch ? `I looked at your ${p.starts.length} picture${p.starts.length === 1 ? '' : 's'}. Every new picture changes the pose, place, outfit or light, and keeps the face and body${p.baseImg ? ', all made from your clean start' : ''}. Change any number, or leave it.` : `A ${typeOf(p.type).label.toLowerCase()} LoRA needs many different things in one look, so I'll make new things in it, not more of the same.`),
      h('div.lb-cols', {}, h('div.lb-col', {}, see, strip,
        this.lbl('Anything else it must keep', 'keepNote', 'optional'), keep),
        h('div.lb-col', {}, h('div.lb-plan', {}, ...rows))),
      h('p.lt-note.lb-total', {}, `${n} new picture${n === 1 ? '' : 's'}, about ${makeMinutes(n)} min on the PC. You can start picking as soon as the first ones arrive. About ${TRAIN_MIN}-${TRAIN_MAX} kept pictures train well.`),
      this.error ? h('p.lt-err', { role: 'alert' }, this.error) : null,
      this.cta(h('button.btn.primary', { type: 'button', dataset: { act: 'lb-make' }, disabled: !n, onclick: () => this.makeFromPlan() }, this.makeLabel(n))),
      h('button.link.lb-del', { type: 'button', dataset: { act: 'lb-plan-back' }, onclick: () => this.go('pictures') }, 'Back to my pictures'));
  }
  /** The one-screen character plan: the clean start big, one count, what can change, and your own ideas. */
  stepPlanCharacter(see, keep) {
    const p = this.p, on = this.changesOn(), total = Math.max(0, Math.min(40, Number(p.total ?? 14)));
    const big = h('div.lb-cleanbig.lb-tap', { onclick: () => this.openImages([p.baseImg || p.starts[0]], 0, [p.baseImg ? 'Clean start' : 'Your picture']) }, h('img', { src: viewUrl(p.baseImg || p.starts[0]), alt: 'Clean start' }), h('span.lb-badge', {}, p.baseImg ? 'Clean start' : 'Main'));
    const chips = changesFor(p.classWord).map((c) => h(`button.lb-chip${on.includes(c.id) ? '.on' : ''}`, { type: 'button', dataset: { change: c.id }, 'aria-pressed': String(on.includes(c.id)), onclick: () => {
      p.changes = on.includes(c.id) ? on.filter((x) => x !== c.id) : [...on, c.id];
      if (c.id === 'outfit') { const k = (p.keeps ?? this.defaultKeeps()).filter((x) => x !== 'clothing'); p.keeps = p.changes.includes('outfit') ? k : [...k, 'clothing']; }
      this.saveSoon(); this.paintLater(); } }, c.label));
    const ideas = h('textarea.lt-input.lb-keep', { rows: 2, placeholder: 'e.g. rainy street at night, a red scarf, a snowy cabin', 'aria-label': 'Your ideas', dataset: { key: 'ideas' }, oninput: (e) => { p.ideas = e.target.value; this.saveSoon(); } });
    ideas.value = p.ideas || '';
    const extra = (p.vars.some((v) => v.cat === 'angles') ? 0 : 7) + (on.includes('expression') && !p.vars.some((v) => v.cat === 'closeups') ? CLOSEUP_COUNT : 0);
    const setTotal = (d) => { p.total = Math.max(0, Math.min(40, total + d)); this.saveSoon(); this.paintLater(); };
    return h('div.lb-step', { dataset: { step: 'plan' } },
      h('h2.lb-h', {}, `Here is my plan for your ${this.noun()}`),
      h('p.lb-lead.muted', {}, 'Pick how many pictures and what can change. I mix it up so no two look alike. Nothing is made until you tap Make.'),
      h('div.lb-cols', {}, h('div.lb-col', {}, see, big, h('p.lt-note', {}, 'Every new picture is made from this one.'), this.lbl('Anything else it must keep', 'keepNote', 'optional'), keep),
        h('div.lb-col', {},
          h('div.lb-card.lb-turn', { dataset: { turn: '1' } }, h('b', {}, 'Turnaround: 7 views, always made ', this.info('turn')), h('p.lt-note', {}, p.vars.some((v) => v.cat === 'angles') ? 'Already made. They stay as they are.' : 'Front-right, right side, back-right, back, back-left, left side and front-left, from your clean start on the plain background. These are on top of the number below.')),
          h('div.lb-plan-row.lb-total-row', {}, h('span.lb-plan-name', {}, h('b', {}, 'How many other pictures ', this.info('count')), h('small', {}, `About ${makeMinutes(total + extra)} min on the PC`)),
            h('span.lb-stepper', {}, h('button', { type: 'button', 'aria-label': 'Fewer pictures', dataset: { act: 'lb-less' }, onclick: () => setTotal(-2) }, h('i.i.i-minus')), h('b.lb-count', { 'aria-label': 'Picture count' }, String(total)), h('button', { type: 'button', 'aria-label': 'More pictures', dataset: { act: 'lb-more' }, onclick: () => setTotal(2) }, h('i.i.i-plus')))),
          h('div.lb-card', {}, h('b', {}, 'What can change in each picture ', this.info('change')), h('p.lt-note', {}, 'Each picture mixes the ones you tick, so one picture can have a new angle and new light together.'), h('div.lb-chips', {}, ...chips)),
          h('div.lb-card', {}, this.lbl('Your ideas', 'ideas', 'optional'), h('p.lt-note', {}, 'Places, clothes, moods or things you want to see. I work them in.'), ideas))),
      h('p.lt-note.lb-total', {}, `${total} new pictures${p.vars.some((v) => v.cat === 'angles') ? '' : ' plus the 7 turnaround views'}${on.includes('expression') && !p.vars.some((v) => v.cat === 'closeups') ? ` plus ${CLOSEUP_COUNT} ${thingOf(p.classWord) ? '' : 'face '}close-ups` : ''}, about ${makeMinutes(total + extra)} min on the PC. You can start picking as soon as the first ones arrive. About ${TRAIN_MIN}-${TRAIN_MAX} kept pictures train well.`),
      this.error ? h('p.lt-err', { role: 'alert' }, this.error) : null,
      this.cta(h('button.btn.primary', { type: 'button', dataset: { act: 'lb-make' }, disabled: !(total + extra), onclick: () => this.makeFromPlan() }, this.makeLabel(total + extra))),
      h('button.link.lb-del', { type: 'button', dataset: { act: 'lb-plan-back' }, onclick: () => this.go('pictures') }, 'Back to my pictures'));
  }
  makeLabel(n) { return this.p.vars.some((v) => v.cat !== 'base') ? `Make ${n} more` : `Make the first ${n}`; }
  bump(cat, d) { const p = this.p; p.countsTouched = true; p.counts[cat] = Math.max(0, Math.min(24, (Number(p.counts[cat]) || 0) + d)); this.saveSoon(); this.paintLater(); }

  async makeFromPlan() {
    const p = this.p;
    let add;
    if (p.kind === 'character') {
      // batch 54: the turnaround and the close-ups are made from the clean start, never silently from the original photo
      if (needsBase(p) && !p.baseImg && !p.baseSkipped) {
        const nb = [...p.vars].reverse().find((x) => x.cat === 'base' && x.image && x.pick !== 'reject');
        if (nb) p.baseImg = nb.image; else { this.error = 'Use this clean start first.'; return this.go('base'); }
      }
      if (!p.identity && this.identityP) await Promise.race([this.identityP, new Promise((r) => setTimeout(r, 45000))]);
      const r = planCharacter({ total: p.total ?? 14, changes: this.changesOn(), ideas: p.ideas, starts: p.starts.length, have: p.vars, classWord: p.classWord }); const turn = planTurnaround({ have: p.vars, identity: p.identity || '', classWord: p.classWord }); add = [...turn, ...r.vars]; p.counts = { ...(p.counts || {}), ...r.counts, ...(p.vars.some((v) => v.cat === 'closeups') ? { closeups: p.counts?.closeups || CLOSEUP_COUNT } : {}), angles: 7 };
    }
    else add = planVariations(p.type, p.counts, { starts: p.starts.length, have: p.vars });
    if (!add.length) return;
    p.vars.push(...add);
    p.step = 'making';
    await this.save(); this.paintLater(); this.m.root.scrollTop = 0;
    this.submitWaiting();
  }

  // ---- step: making ------------------------------------------------------------------------
  stepMaking() {
    // Batch 43: this round's pictures only (round 2 said "Picture 3 of 40" counting round 1 too)
    const p = this.p, cur = p.vars.filter((v) => v.round === (p.round || 1)), c = countsOf({ vars: cur });
    const nowV = cur.find((v) => v.status === 'making' || v.status === 'waiting');
    const catLabel = nowV ? categoriesFor(p.type).find((k) => k.id === nowV.cat)?.label || '' : '';
    const made = c.done + c.failed;
    // batch 54: tap a finished tile: the viewer opens on it and swipes through the finished pictures of this round
    const tile = (v) => h(`div.lb-tile.s-${v.status}${v.pick ? `.pick-${v.pick}` : ''}${v.image ? '.lb-tap' : ''}`, { dataset: { id: v.id, status: v.status }, title: v.label, ...(v.image ? { role: 'button', tabindex: '0', 'aria-label': `Open ${v.label}`, onclick: () => this.openVars(() => this.roundDone(), v) } : {}) },
      v.image ? h('img', { src: viewUrl(v.image, { thumb: true }), alt: v.label, loading: 'lazy' }) : (v.status === 'failed' ? h('span.lb-wait', {}, '!') : (v.status === 'making' || v.status === 'waiting') ? this.liveTile(v) : null),
      v.image ? h('small', {}, v.label, v.srcLabel && v.cat === 'angles' ? h('em.lb-from', {}, ` · from: ${v.srcLabel}`) : null) : null,
      v.flag ? h('span.lb-flag', {}, v.flag) : v.soft ? h('span.lb-flag.soft', {}, 'Soft') : null);
        return h('div.lb-step', { dataset: { step: 'making' } },
      h('h2.lb-h', {}, 'Making pictures'),
      h('p.lb-lead.muted', {}, 'You can start picking as they arrive, or close the app.'),
      h('div.lb-card.lb-making', {}, h('b', {}, c.making ? `Making picture ${Math.min(c.total, made + 1)} of ${c.total} · ${catLabel}` : `All ${c.total} pictures are made`),
        h('div.lb-bar.you.big', {}, h('i', { style: { width: `${c.total ? Math.round(made / c.total * 100) : 0}%` } })),
        h('div.lb-row2', {}, h('span.muted', {}, c.making ? `About ${makeMinutes(c.making)} min left on the PC` : 'Done'), h('span.muted', {}, nowV ? presetName(nowV.preset) : ''))),
      this.waitLine(),
      this.setChecking ? h('p.lt-note.lb-chk', { role: 'status', dataset: { act: 'lb-checking' } }, `Checking the pictures (${this.setCheckN} left)…`) : null,
      h('div.lt-label', {}, h('span', {}, 'Ready so far'), h('span', {}, `${c.done} of ${c.total}`)),
      h('div.lb-tiles', {}, ...cur.map(tile)),
      ...this.failedNote(cur),
      this.cta(h('button.btn.primary', { type: 'button', dataset: { act: 'lb-to-pick' }, disabled: !c.toPick && !c.keep && !c.reject, onclick: () => this.go('pick') }, h('i.i.i-play'), c.toPick ? `Start picking (${c.toPick} ready)` : 'Pick')));
  }

  /** What failed of these pictures, and the button that sends them again (Make and Round 2). */
  failedNote(vars) {
    const bad = vars.filter((v) => v.status === 'failed'); if (!bad.length) return [];
    return [h('p.lt-warn', { role: 'status' }, `${bad.length} picture${bad.length === 1 ? '' : 's'} could not be made${bad[0].error ? `: ${bad[0].error}` : ''}.`),
      h('button.btn', { type: 'button', dataset: { act: 'lb-retry' }, onclick: () => { for (const v of bad) { v.status = 'waiting'; v.error = ''; } this.submitWaiting(); this.paintLater(); } }, 'Try the failed ones again')];
  }

  // ---- step: pick --------------------------------------------------------------------------
  /** Batch 54: the pictures still to pick, soft ones last. */
  pickQueue() { const round = this.p.round || 1; return this.p.vars.filter((v) => v.status === 'done' && !v.pick && v.round === round).sort((a, b) => (a.soft ? 1 : 0) - (b.soft ? 1 : 0)); }
  currentVar() {
    const p = this.p, round = p.round || 1;
    const f = this.focusId && p.vars.find((v) => v.id === this.focusId && v.status === 'done' && !v.pick && v.round === round);
    return f || this.pickQueue()[0] || null;
  }

  stepPick() {
    const p = this.p, cur = this.currentVar(), round = p.round || 1, c = countsOf({ vars: p.vars.filter((v) => v.round === round) }); // Batch 43: this round
    const all = p.vars.filter((v) => v.status === 'done' && v.round === round);
    const grid = h('div.lb-pgrid', { 'aria-label': 'All the pictures' }, ...all.map((v) => h(`button.lb-pt${v.pick ? `.pick-${v.pick}` : ''}${cur && cur.id === v.id ? '.cur' : ''}`, { type: 'button', title: `${v.label}${v.pick ? (v.pick === 'keep' ? ': kept. Tap to decide again.' : ': rejected. Tap to decide again.') : ''}`, dataset: { id: v.id },
      onclick: () => { if (v.pick) { v.pick = null; v.reason = ''; if (this.lastReject?.v === v) this.lastReject = null; this.saveSoon(); } this.focusId = v.id; this.paintLater(); } },
      h('img', { src: viewUrl(v.image, { thumb: true }), alt: v.label }), v.pick === 'keep' ? h('span.lb-mark', {}, h('i.i.i-check')) : v.pick === 'reject' ? h('span.lb-mark', {}, h('i.i.i-x')) : null, v.flag ? h('span.lb-flag.soft', {}, v.flag) : null)));
    let main;
    if (cur) {
      const img = this.bigPicture(cur); this.preloadNext(this.pickQueue().slice(this.pickQueue().findIndex((x) => x.id === cur.id)));
      let x0 = null, y0 = null, t0 = 0;
      // batch 54: a swipe is still Keep / Reject; a plain tap opens the picture full screen (the viewer swipes through the whole round)
      const stage = h('div.lb-stage', { dataset: { id: cur.id }, style: { backgroundImage: `url("${viewUrl(cur.image, { thumb: true })}")` }, onpointerdown: (e) => { x0 = e.clientX; y0 = e.clientY; t0 = Date.now(); }, onpointerup: (e) => { if (x0 === null) return; const dx = e.clientX - x0, dy = e.clientY - y0, quick = Date.now() - t0 < 600; x0 = null; if (dx > 90) this.decide(cur, 'keep'); else if (dx < -90) this.decide(cur, 'reject'); else if (Math.hypot(dx, dy) < 24 && quick) this.openVars(() => this.roundDone(), cur); }, onpointercancel: () => { x0 = null; } },
        img, h('span.lb-badges', {}, h('span', {}, cur.label), h('span', {}, presetName(cur.preset)), cur.srcLabel && cur.cat === 'angles' ? h('span', {}, `from: ${cur.srcLabel}`) : null, cur.flag ? h('span.soft', {}, cur.flag) : null, cur.soft ? h('span.soft', {}, 'Soft') : null), h('span.lb-expand', { 'aria-hidden': 'true' }, h('i.i.i-maximize-2')));
      main = [stage,
        h('div.lb-decide', {},
          h('button.btn.lb-rej', { type: 'button', dataset: { act: 'lb-reject' }, onclick: () => this.decide(cur, 'reject') }, h('i.i.i-x'), 'Reject'),
          h('button.btn.lb-keepbtn', { type: 'button', dataset: { act: 'lb-keep' }, onclick: () => this.decide(cur, 'keep') }, h('i.i.i-check'), 'Keep')),
        h('p.lb-hint.muted', {}, 'Swipe left to reject, right to keep. Tap the picture to see it big.')];
    } else if (c.making) main = [h('p.lb-lead.lb-waiting', {}, 'Waiting for the next picture from the PC…'), h('button.btn', { type: 'button', dataset: { act: 'lb-back-making' }, onclick: () => this.go('making') }, 'See the progress')];
    else main = [h('p.lb-lead', {}, c.keep + c.reject ? 'That was the last one.' : 'Nothing to pick yet.')];
    const rj = this.lastReject && this.lastReject.v.pick === 'reject' ? this.lastReject.v : null;
    const why = h('div.lb-why', {}, ...REASONS.map((r) => h(`button.lb-rchip${rj && rj.reason === r ? '.on' : ''}`, { type: 'button', disabled: !rj, dataset: { reason: r }, onclick: () => { rj.reason = r; this.saveSoon(); this.paintLater(); } }, r)),
      rj ? h('button.link', { type: 'button', dataset: { act: 'lb-undo' }, onclick: () => { rj.pick = null; rj.reason = ''; this.lastReject = null; this.saveSoon(); this.paintLater(); } }, 'Undo') : null);
    const pos = cur ? all.indexOf(cur) + 1 : all.length;
    const kept = p.round === 2 ? c.keep : keptSet(p).length; // the same count as What is missing and Train
    return h('div.lb-step', { dataset: { step: 'pick' } },
      h('div.lb-pickcols', {}, h('div.lb-pickmain', {}, ...main),
        h('div.lb-pickside', {}, this.lbl(cur ? `Picture ${pos} of ${c.total}` : `${all.length} pictures`, 'pick', `${c.keep} kept · ${c.reject} rejected`),
          why, h('p.lb-hint.muted.left', {}, 'If you reject, tap why. I use it to avoid that in the next round.'), grid)),
      this.cta(h('button.btn.primary', { type: 'button', dataset: { act: 'lb-to-gaps' }, disabled: !c.keep && !c.reject, onclick: () => this.go('gaps') }, cur ? `Next: what is missing (${kept} kept, ${c.toPick} not picked)` : `Next: what is missing (${kept} kept)`)));
  }

  decide(v, pick) {
    v.pick = pick; v.reason = ''; this.focusId = null;
    this.lastReject = pick === 'reject' ? { v } : null;
    this.saveSoon(); this.paintLater();
  }

  // ---- step: gaps ----------------------------------------------------------------------------
  stepGaps() {
    const p = this.p, cov = coverage(p), set = keptSet(p), c = countsOf(p);
    const missing = cov.filter((x) => x.missing > 0), more = this.planMore(missing).length; // what the button really makes: a view still to pick is not made twice
    const ch = p.kind === 'character' && p.type === 'character';
    const backN = (p.vars || []).filter((v) => v.pick === 'keep' && v.cat === 'angles' && /back/i.test(String(v.settings?.azimuth || v.label))).length;
    const rejected = p.vars.filter((v) => v.pick === 'reject' && v.reason);
    const top = rejected.length ? Object.entries(rejected.reduce((a, v) => ((a[v.reason] = (a[v.reason] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1])[0] : null;
    const shown = set.slice(0, 10);
    return h('div.lb-step', { dataset: { step: 'gaps' } },
      h('h2.lb-h', {}, `${c.keep} kept of ${c.total}. What is missing?`),
      h('p.lb-lead.muted', {}, `${set.length} picture${set.length === 1 ? '' : 's'} kept so far (the starting ones count). ${set.length < TRAIN_MIN ? `Training wants at least ${TRAIN_MIN}.` : missing.length ? 'The set is good, but a few things are thin.' : 'That is enough to train.'}`),
      h('div.lb-card.lb-cov', {}, h('b', {}, 'What your set covers'), ...cov.map((x) => h('div.lb-cov-row', { dataset: { cat: x.id } }, h('span', {}, x.label), h(`div.lb-bar.big.${x.missing ? 'amber' : 'good'}`, {}, h('i', { style: { width: `${Math.min(100, Math.round(x.kept / x.target * 100))}%` } })), h('b', {}, `${x.kept}/${x.target}`))),
        ch ? h('div.lb-cov-row', { dataset: { cat: 'back' } }, h('span', {}, 'Back view'), h(`div.lb-bar.big.${backN ? 'good' : 'amber'}`, {}, h('i', { style: { width: backN ? '100%' : '0%' } })), h('b', {}, String(backN))) : null),
      ch && !backN ? h('p.lt-warn', { role: 'status' }, 'No back view kept yet. Without it the LoRA cannot draw the back of the character.') : null,
      top ? h('p.lt-note', {}, `Most rejects: "${top[0]}" (${top[1]}).`) : null,
      rejected.filter((v) => v.reason === 'Eyes look wrong').length >= 3 && needsBase(p) ? h('div.lb-card.lb-eyeshint', { dataset: { act: 'lb-eyes-hint' } }, h('b', {}, 'The clean start may be the cause.'), h('p.lt-note', {}, 'Three or more pictures were rejected for the eyes. Every picture is made from the clean start, so a bad eye there spreads to all of them.'), h('button.btn', { type: 'button', dataset: { act: 'lb-redo-base' }, onclick: () => this.redoBase() }, 'Make a new clean start')) : null,
      c.failed ? h('p.lt-warn', { role: 'status' }, `${c.failed} picture${c.failed === 1 ? '' : 's'} failed to make.`) : null,
      h('div.lb-pgrid.small', {}, ...shown.map((s) => h('div.lb-pt.pick-keep', {}, h('img', { src: viewUrl(s.image, { thumb: true }), alt: s.label }), h('span.lb-mark', {}, h('i.i.i-check'))))),
      set.length > shown.length ? h('p.lb-hint.muted.left', {}, `Only ${shown.length} of ${set.length} shown.`) : null,
      this.error ? h('p.lt-err', { role: 'alert' }, this.error) : null,
      this.cta(h('button.btn.primary', { type: 'button', dataset: { act: 'lb-to-handoff' }, onclick: () => this.go('handoff') }, 'Good enough: go to Train'),
        h('button.btn.primary.alt', { type: 'button', dataset: { act: 'lb-more-gaps' }, disabled: !more || (!missing.length && set.length >= TRAIN_MIN), onclick: () => this.makeMore(missing) }, h('i.i.i-sparkles'), missing.length && more ? `Make ${more} more for the gaps` : 'Make more')));
  }

  planMore(missing) { const p = this.p; return planMore(p, missing, { changes: this.changesOn(), round: p.round || 1 }); } // Batch 42: round-2 extras are round 2
  async makeMore(missing) {
    const p = this.p;
    const add = this.planMore(missing); if (!add.length) return;
    p.vars.push(...add); p.step = 'making';
    await this.save(); this.paintLater(); this.submitWaiting();
  }

  // ---- step: hand off ------------------------------------------------------------------------
  stepHandoff() {
    const p = this.p, slug = slugify(p.name || 'build');
    const { use, dropped } = trainSet(p), set = keptSet(p); // Batch 42: round-2 keeps are not the ones cut
    const final = p.round === 2;
    const useEl = h('p.lt-note', {}, h('b', {}, useLine(triggerOf(p, slug), classOf(p), p.kind, ABOUT[p.type])));
    const upd = () => { useEl.firstChild.textContent = useLine(triggerOf(p, slugify(p.name || 'build')), classOf(p), p.kind, ABOUT[p.type]); };
    const name = h('input.lt-input', { value: p.name, 'aria-label': 'Name', dataset: { key: 'name' }, oninput: (e) => { p.name = e.target.value; upd(); this.saveSoon(); } });
    const trig = h('input.lt-input', { value: p.trigger || triggerOf(p, slug), 'aria-label': 'Trigger word', dataset: { key: 'trigger' }, oninput: (e) => { p.trigger = e.target.value; upd(); this.saveSoon(); } });
    const cw = h('input.lt-input', { value: p.classWord || '', placeholder: 'robot', 'aria-label': 'Class word', dataset: { key: 'classWord' }, oninput: (e) => { p.classWord = e.target.value; upd(); this.saveSoon(); } });
    return h('div.lb-step', { dataset: { step: 'handoff' } },
      h('h2.lb-h', {}, 'Ready to train'),
      h('p.lb-lead.muted', {}, `I filled in the Train tab for you. Nothing starts until you tap Train.${dropped.length ? ` Train takes ${TRAIN_MAX}: ${dropped.length} of your ${set.length} stay out (${dropped.slice(0, 3).map((d) => d.label).join(', ')}${dropped.length > 3 ? '…' : ''}). Your starting pictures and round 2 keeps go first.` : ''}`),
      h('div.lt-label', {}, h('span', {}, 'Kept pictures'), h('span', {}, `${use.length} of ${TRAIN_MIN}-${TRAIN_MAX}`)),
      h('div.lb-pgrid.small', {}, ...use.map((s) => h('div.lb-pt', {}, h('img', { src: viewUrl(s.image, { thumb: true }), alt: s.label })))),
      this.lbl('Name', 'name'), name,
      this.lbl('Trigger word', 'trigger'), trig,
      p.kind === 'style' ? null : this.lbl('What it is', 'classWord', 'class word'),
      p.kind === 'style' ? null : cw,
      h('p.lt-note', {}, `${typeOf(p.type).label}, trained as ${p.kind === 'style' ? 'Style' : 'Character / object'} on FLUX 3 Klein.`), useEl,
      h('p.lt-note.lb-steps-note', {}, this.info('steps'), ' ', final ? `Final round: ${FINAL_STEPS} steps (about 82 min on the PC).` : `A rough first LoRA: ${ROUGH_STEPS} steps (about 26 min). With it you can make more pictures (round 2) and train the final one. 250 steps is too few.`),
      use.length < TRAIN_MIN ? h('p.lt-warn', { role: 'status' }, `Train needs at least ${TRAIN_MIN} pictures (you have ${use.length}). Go back and make more.`) : null,
      this.error ? h('p.lt-err', { role: 'alert' }, this.error) : null,
      this.cta(h('button.btn.primary', { type: 'button', dataset: { act: 'lb-open-train' }, disabled: use.length < 1 || !!this.busy, onclick: () => this.openTrain(final ? FINAL_STEPS : ROUGH_STEPS) }, 'Open in Train')),
      h('button.link.lb-del', { type: 'button', dataset: { act: 'lb-handoff-back' }, onclick: () => this.go('gaps') }, 'Back to what is missing'));
  }

  /** The kept pictures, name, trigger, class word and type go to the Train tab (fetched as files); nothing starts. */
  async openTrain(steps) {
    const p = this.p, slug = slugify(p.name || 'build');
    if (!(await this.m.confirmReplaceDraft())) return; // Batch 42: keep the user's Train draft if they say no
    const set = trainSet(p).use;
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
    // Batch 43: the newest job of this name so far (the PC's clock): later jobs are this round's
    await this.m.loadQueue();
    p.trainAfter = Math.max(0, ...(this.m.queue?.jobs || []).filter((x) => x.slug === slug).map((x) => Number(x.createdAt) || 0));
    p.trainedSlug = slug; p.trainedFamily = 'flux3'; p.trainedTrigger = ''; p.step = 'training';
    await this.save();
    this.m.startTrainFrom({ files, name: p.name, trigger: cleanTrigger(p.trigger) || '', classWord: classOf(p), kind: p.kind, about: ABOUT[p.type] || '', family: 'flux3', steps, buildId: p.id });
  }
  /** The Train tab queued this build's LoRA: remember the name, model and trigger word it really got (all three can be changed there, lora-09). */
  async trainQueued(id, { slug, family, trigger, createdAt }) {
    try {
      const p = this.p?.id === id ? this.p : await this.req('GET', `/api/lora-builds/${id}`);
      Object.assign(p, { trainedSlug: slug, trainedFamily: family, trainedTrigger: trigger }, createdAt ? { trainAfter: createdAt - 1 } : {});
      await this.save(p);
    } catch { /* the build was deleted meanwhile */ }
  }

  // ---- step: training ------------------------------------------------------------------------
  stepTraining() {
    const p = this.p, t = this.training(), what = p.round === 2 ? 'final' : 'rough';
    const state = t?.state, klein = (p.trainedFamily || 'flux3') === 'flux3';
    const text = !t ? 'Waiting for you to add it to the queue in the Train tab.' : state === 'done' ? `The ${what} LoRA is trained.` : state === 'error' || state === 'stopped' || state === 'interrupted' ? `Training ${state === 'error' ? 'failed' : state}. See the Queue tab.` : state === 'waiting' ? 'It is in the queue.' : `Training: step ${Math.round(t.value || 0)} of ${t.max || '?'}.`;
    return h('div.lb-step', { dataset: { step: 'training' } },
      h('h2.lb-h', {}, 'Training'),
      h('p.lb-lead', {}, text),
      h('p.lb-lead.muted', {}, 'Nothing else uses the graphics card while it trains: no pictures are made and the background tagger waits.'),
      state === 'done' && p.round !== 2 && !klein ? h('p.lt-note', { dataset: { act: 'lb-noround2' } }, `Round 2 makes its pictures with FLUX 3 Klein, and this LoRA was trained for ${FAMILIES[p.trainedFamily] || p.trainedFamily}, so there is no round 2 for it.`) : null,
      this.cta(
        state === 'done' && p.round !== 2 && klein ? h('button.btn.primary', { type: 'button', dataset: { act: 'lb-round2' }, onclick: () => this.go('round2') }, h('i.i.i-sparkles'), 'Round 2: make more with it') : null,
        h('button.btn', { type: 'button', dataset: { act: 'lb-open-train2' }, onclick: () => { this.m.setTab(t ? 'queue' : 'train'); } }, t ? 'Open the Queue' : 'Open Train'),
        state === 'done' ? h('button.btn', { type: 'button', dataset: { act: 'lb-finish' }, onclick: () => this.go('done') }, 'Finish: use this LoRA') : null),
      h('button.link.lb-del', { type: 'button', dataset: { act: 'lb-back-gaps' }, onclick: () => { p.trainedSlug = ''; this.go('gaps'); } }, 'Not training? Back to the pictures'));
  }

  // ---- step: round 2 -------------------------------------------------------------------------
  stepRound2() {
    const p = this.p, cur2 = p.vars.filter((v) => v.round === 2), c = countsOf({ vars: cur2 }), r1 = p.vars.filter((v) => v.round !== 2);
    const n = this.r2n ?? 12;
    const slug = p.trainedSlug || slugify(p.name || 'build');
    const item = (num, title, sub, state) => h(`div.lb-tl${state ? `.${state}` : ''}`, {}, h('span.lb-tlno', {}, state === 'done' ? h('i.i.i-check') : String(num)), h('span', {}, h('b', {}, title), h('small', {}, sub)));
    const timeline = h('div.lb-card.lb-timeline', {},
      item(1, 'Round 1', `${r1.length} made, ${r1.filter((v) => v.pick === 'keep').length} kept`, 'done'),
      item(2, `Rough LoRA "${p.name}"`, `Trained ${ROUGH_STEPS} steps`, 'done'),
      item(3, 'Round 2: new pictures with the LoRA', `New places, poses and moods, using the trigger word ${trainedTriggerOf(p, slug)}. About ${n} pictures.`, 'now'),
      item(4, 'Pick again, train the final LoRA', 'Older rejects stay out. Mixed with your round 1 keeps.', ''));
    if (!cur2.length) {
      return h('div.lb-step', { dataset: { step: 'round2' } },
        h('h2.lb-h', {}, `Round 2: let your ${this.noun()} make its own pictures`),
        h('p.lb-lead.muted', {}, 'The rough LoRA already knows your ' + this.noun() + '. Use it to make many more, pick the best, and train a stronger one.'),
        timeline,
        h('div.lb-plan-row', {}, h('span.lb-plan-name', {}, h('b', {}, 'Pictures to make ', this.info('r2count')), h('small', {}, `FLUX 3 Klein with your LoRA · about ${makeMinutes(n)} min`)),
          h('span.lb-stepper', {}, h('button', { type: 'button', 'aria-label': 'Fewer', onclick: () => { this.r2n = Math.max(2, n - 2); this.paintLater(); } }, h('i.i.i-minus')), h('b.lb-count', {}, String(n)), h('button', { type: 'button', 'aria-label': 'More', onclick: () => { this.r2n = Math.min(30, n + 2); this.paintLater(); } }, h('i.i.i-plus')))),
        this.cta(h('button.btn.primary', { type: 'button', dataset: { act: 'lb-r2-make' }, onclick: () => this.makeRound2(n) }, h('i.i.i-sparkles'), `Make ${n} with my LoRA`),
          h('button.btn', { type: 'button', dataset: { act: 'lb-finish' }, onclick: () => this.go('done') }, "Not now, I'm done")));
    }
    return h('div.lb-step', { dataset: { step: 'round2' } },
      h('h2.lb-h', {}, `Round 2: let your ${this.noun()} make its own pictures`),
      h('p.lb-lead.muted', {}, c.making ? `The PC is making ${c.making} picture${c.making === 1 ? '' : 's'} with your LoRA.` : c.done ? 'The pictures are made.' : 'No picture could be made yet.'),
      this.waitLine(),
      h('div.lb-tiles', {}, ...cur2.map((v) => h(`div.lb-tile.s-${v.status}${v.pick ? `.pick-${v.pick}` : ''}`, { dataset: { id: v.id } }, v.image ? h('img', { src: viewUrl(v.image, { thumb: true }), alt: v.label }) : (v.status === 'failed' ? h('span.lb-wait', {}, '!') : this.liveTile(v)), v.image ? h('span.lb-badge', {}, 'New') : null))),
      ...this.failedNote(cur2),
      this.cta(h('button.btn.primary', { type: 'button', dataset: { act: 'lb-r2-pick' }, disabled: !cur2.some((v) => v.status === 'done'), onclick: () => { p.round = 2; this.go('pick'); } }, 'Pick the good ones'),
        h('button.btn', { type: 'button', dataset: { act: 'lb-finish' }, onclick: () => this.go('done') }, "Not now, I'm done")));
  }

  async makeRound2(n) {
    const p = this.p, slug = p.trainedSlug || slugify(p.name || 'build');
    const add = planRound2(p, n, { slug, file: `concept/flux3/${slug}.safetensors` });
    p.vars.push(...add);
    await this.save(); this.paintLater(); this.submitWaiting();
  }

  stepDone() {
    const p = this.p, slug = p.trainedSlug || slugify(p.name || 'build');
    return h('div.lb-step', { dataset: { step: 'done' } },
      h('h2.lb-h', {}, `"${p.name}" is ready`),
      h('p.lb-lead', {}, `It is in the Library and in the LoRA picker for ${FAMILIES[p.trainedFamily] || FAMILIES.flux3}.`),
      h('p.lt-note', {}, h('b', {}, useLine(trainedTriggerOf(p, slug), classOf(p), p.kind, ABOUT[p.type]))),
      h('p.lb-lead.muted', {}, 'Use the step checkpoints in the Library (Keep this one) to pick the best step.'),
      this.cta(h('button.btn.primary', { type: 'button', dataset: { act: 'lb-to-library' }, onclick: () => this.m.setTab('library') }, 'Open the Library'),
        h('button.btn', { type: 'button', dataset: { act: 'lb-all-builds' }, onclick: () => this.closeProject() }, 'All builds')));
  }
}
