// builds3d.js - COMFY-617: the 3D builds section (three lines menu, or a picture's menu > Build in Blender).
// -----------------------------------------------------------------------------
// One item of a picture becomes a Blender model, step by step (lib/build3d.js has the steps):
//   list     every build, with the thin bar of how far it is
//   item     drag a box around the item; what it is, its real height, what to get right
//   whole    the picture next to the completed item; tell Claude what is wrong, it says what it would change
//   views    the six flat views, each with a check mark and Remake
//   blender  PC Build (Claude Code on the PC, on the Claude plan) or API Build (API credit), both Claude Opus 5.6; then its progress
//   model    turn the model, ask for a change, export it to Google Drive
// The PC does the work and keeps the builds (server/builds3d.js), so the app may be closed meanwhile.
// The look (steps, cards, buttons) is the LoRA builder's: the lb- and lt- classes.
// -----------------------------------------------------------------------------
import { h, toast } from './dom.js';
import { openLayer, whenIdle } from './layers.js';
import { ActionMenu } from './action-menu.js';
import { claudeLogo, TalkInput, openFullPicture } from './claude.js';
import { confirmDialog } from './history-view.js';
import { ModelStage } from './model-stage.js';
import { viewUrl } from '../comfy-client.js';
import { STEPS, STEP_NAMES, VIEWS, VIEW_NAMES, FORMATS, USUAL, MAX_ROUNDS, cleanBox, nameOf, heightText, clock, money, buildAt, leftText } from '../lib/build3d.js';

const BUILD_STAGES = [
  ['Study the picture and views', 'Lists the parts and sizes'],
  ['Block out the shape', 'Until the outlines match the views'],
  ['Add detail and compare', `Up to ${MAX_ROUNDS} rounds`],
  ['Final check', 'Looks for gaps and parts cutting into each other'],
];
const icon = (n) => h(`i.i.i-${n}`, { 'aria-hidden': 'true' });
const head = (title, lead) => [h('h2.lb-h', {}, title), lead ? h('p.lb-lead.muted', {}, lead) : null];
const kv = (k, v) => h('div.b3-kv', {}, h('span', {}, k), h('b', {}, v));

async function req(method, path = '', body) {
  let r;
  try { r = await fetch(`/api/builds3d${path}`, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) }); } catch { throw new Error('The PC did not answer. Check the connection and try again.'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || `The PC answered ${r.status}`), { status: r.status });
  return d;
}
const enc = (id) => `/${encodeURIComponent(id)}`;

export class Builds3D {
  /**
   * @param o.host, o.button   the section under the top bar and its (hidden) toggle
   * @param o.onChange(on)
   * @param o.fromComfy(onPick)      the app's picture picker
   * @param o.chooseFolder()         -> a Google Drive folder, or null; o.rememberFolder(path)
   * @param o.claude()               -> the Claude settings ({ enabled, hasKey, limitReached }) or null
   */
  constructor(o) {
    Object.assign(this, o);
    this.view = 'list';        // 'list' | 'new' | 'build'
    this.list = null; this.b = null; this.draft = null;
    this.show = null;          // an earlier step being looked at again
    this.busy = false;
    this.formats = new Set(['blend']);
    this.body = h('div.lm-body');
    this.root = h('div.lora-manager.builds3d', { hidden: true }, this.body);
    this.host.append(this.root);
    this.menu = new ActionMenu();
    this.stage = new ModelStage();
    window.addEventListener('popstate', () => { if (this.on && !history.state?.builds3d) this.close(true); });
    document.addEventListener('visibilitychange', () => { if (this.on && !document.hidden) this.poll(true); });
  }
  get on() { return !this.root.hidden; }

  /** @param o.picture  a picture of Files: starts a new build with it; o.replace: take over the current Back entry */
  async open({ picture = null, replace = false } = {}) {
    if (!this.on) {
      const st = { history: true, builds3d: true };
      if (replace) history.replaceState(st, ''); else history.pushState(st, '');
      this.#paintOn(true);
    }
    if (picture) this.startNew(picture);
    else if (this.view !== 'list') this.#layer();
    this.paint();
    await this.poll(true);
  }
  close(fromPop) {
    if (!this.on) return;
    clearTimeout(this.timer); clearInterval(this.clockTimer);
    this.stage.clear();
    if (this.layer) { const l = this.layer; this.layer = null; l.release(); }
    this.#paintOn(false);
    if (!fromPop) whenIdle(() => { if (history.state?.builds3d) history.back(); });
  }
  #paintOn(on) {
    this.root.hidden = !on; this.host.hidden = !on;
    document.body.classList.toggle('lora-on', on); // the same page layout as the LoRA section
    document.body.classList.toggle('builds3d-on', on);
    this.button?.classList.toggle('on', on); this.button?.setAttribute('aria-pressed', String(on));
    this.onChange?.(on);
  }
  /** An open build has its own Back entry: Back goes to the list first. */
  #layer() { if (!this.layer) this.layer = openLayer(() => { this.layer = null; this.toList(true); }, { escape: false }); }
  toList(fromBack) {
    if (this.layer && !fromBack) { const l = this.layer; this.layer = null; l.release(); }
    this.view = 'list'; this.b = null; this.draft = null; this.show = null; this.stage.clear();
    this.paint(); this.root.scrollTop = 0; this.poll(true);
  }

  // ---- talking to the PC ------------------------------------------------------------
  /** Reads what is on the screen again; every 2 s while the PC works on it, else every 15 s. */
  async poll(now) {
    clearTimeout(this.timer);
    if (!this.on) return;
    if (now || !document.hidden) {
      const id = this.view === 'build' ? this.b?.id : null;
      try {
        if (id) { const b = await req('GET', enc(id)); if (this.b?.id === id && !this.busy) this.got(b); }
        else if (this.view === 'list') { const l = (await req('GET')).builds; if (this.view === 'list') { this.list = l; this.error = ''; this.paintSoon(); } }
      } catch (e) {
        if (id && e.status === 404) { toast('This build was deleted', 5000); return this.toList(); }
        if (this.view === 'list') { this.error = e.message; this.paintSoon(); }
      }
    }
    clearTimeout(this.timer);
    const works = this.view === 'build' ? this.b?.job : this.list?.some((b) => b.job);
    if (this.on) this.timer = setTimeout(() => this.poll(), works ? 2000 : 15000);
  }
  /** A newer state of the open build. */
  got(b) {
    const was = this.b;
    this.skew = b.now - Date.now();
    this.b = b;
    if (was && was.step !== b.step) { this.show = null; this.root.scrollTop = 0; }
    const sig = JSON.stringify({ ...b, now: 0, job: b.job && { ...b.job, frac: 0, costUsd: 0 } });
    if (sig !== this.sig || !was) { this.sig = sig; this.paintSoon(); } else this.tick();
  }
  /** Redraws, but never under a text box someone is typing in. */
  paintSoon() {
    const a = document.activeElement;
    if (a && this.body.contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName) && (a.value || a.tagName === 'INPUT')) { this.dirty = true; a.addEventListener('blur', () => setTimeout(() => { if (this.dirty) this.paintSoon(); }, 350), { once: true }); return; }
    this.dirty = false; this.paint();
  }
  /** One tap that asks the PC for something; the answer is the new state of the build. */
  async act(path, body, method = 'POST') {
    if (this.busy) return null;
    this.busy = true; this.body.classList.add('b3-busy');
    try { const b = await req(method, enc(this.b.id) + path, body || {}); this.show = null; this.got(b); return b; } catch (e) { toast(e.message, 7000); return null; } finally { this.busy = false; this.body.classList.remove('b3-busy'); this.poll(); }
  }
  url(name) { const v = this.b.files?.[name]; return v ? `/api/builds3d${enc(this.b.id)}/f/${name}?v=${v}` : ''; }

  async openBuild(id) {
    try { const b = await req('GET', enc(id)); this.view = 'build'; this.show = null; this.b = null; this.#layer(); this.got(b); this.root.scrollTop = 0; this.poll(); } catch (e) { toast(e.message, 6000); }
  }
  startNew(picture = null) {
    this.view = 'new'; this.b = null; this.show = null;
    this.draft = { picture, box: null, what: '', height: '', unit: 'cm', note: '' };
    this.#layer(); this.paint(); this.root.scrollTop = 0;
  }
  async create() {
    const d = this.draft;
    if (this.busy) return;
    if (!d.box) return toast('Drag a box around the item first');
    if (d.what.trim().length < 2) return toast('Say what the item is');
    this.busy = true; this.body.classList.add('b3-busy');
    try {
      const b = await req('POST', '', { picture: d.picture, box: d.box, what: d.what, note: d.note, height: d.height ? { value: d.height, unit: d.unit } : null });
      this.view = 'build'; this.draft = null; this.b = null; this.got(b); this.root.scrollTop = 0;
    } catch (e) { toast(e.message, 7000); } finally { this.busy = false; this.body.classList.remove('b3-busy'); this.poll(); }
  }
  async remove(b) {
    if (!(await confirmDialog(`Delete the 3D build "${b.name}"? Its views and its model go too. What you exported to Google Drive stays.`, 'Delete'))) return;
    try { await req('DELETE', enc(b.id)); } catch (e) { return toast(e.message, 6000); }
    if (this.b?.id === b.id) this.toList(); else this.poll(true);
  }

  // ---- drawing --------------------------------------------------------------------------
  paint() {
    if (!this.on) return;
    clearInterval(this.clockTimer); this.clockTimer = null;
    if (this.view !== 'build' || this.stepShown() !== 'model') this.stage.clear();
    const kids = this.view === 'new' ? this.paintNew() : this.view === 'build' && this.b ? this.paintBuild() : this.paintList();
    this.body.replaceChildren(...kids.flat(3).filter(Boolean));
    if (this.b?.job) { this.tick(); this.clockTimer = setInterval(() => this.tick(), 1000); }
  }
  /** Once a second: the clock, the cost and the bar, without drawing the page again. */
  tick() {
    const j = this.b?.job; if (!j) return;
    const set = (sel, v) => { const el = this.body.querySelector(sel); if (el) el.textContent = v; };
    set('.b3-clock', j.startedAt ? clock(Date.now() + (this.skew || 0) - j.startedAt) : '');
    set('.b3-cost', j.costUsd ? `${money(j.costUsd)} so far` : '');
    const { fraction, left } = buildAt(j, Date.now() + (this.skew || 0));
    set('.b3-pct', `${Math.floor(fraction * 100)}%`); set('.b3-left', leftText(left));
    const bar = this.body.querySelector('.b3-bar i'); if (bar) bar.style.width = `${(fraction * 100).toFixed(1)}%`;
  }
  cta(...btns) { return h('div.lb-cta', {}, ...btns.filter(Boolean)); }
  btn(label, onclick, { act, primary, ic, disabled } = {}) { return h(`button.btn${primary ? '.primary' : ''}`, { type: 'button', dataset: { act }, disabled, onclick }, ic ? icon(ic) : null, label); }

  paintList() {
    const l = this.list, bar = h('div.lb-listhead', {}, h('b.lb-title', {}, '3D builds'), h('span.spacer'));
    // The three ways to a 3D model: built part by part here, a quick one from a 3D preset, or new paint on one you have.
    const start = (act, ic, title, sub, fn) => h('button.b3-start', { type: 'button', dataset: { act }, onclick: fn }, icon(ic), h('b', {}, title), h('small', {}, sub));
    const add = h('div.b3-starts', {},
      start('b3-new', 'image-plus', 'Build from a picture', 'One item from a picture becomes a Blender model', () => this.fromComfy((img) => this.startNew(img))),
      this.onQuick ? start('b3-quick', 'box', 'Quick 3D from a picture', 'A rough model in about a minute', () => this.onQuick()) : null,
      this.canTexture?.() ? start('b3-texture', 'layers', 'Texture a model', 'Paint a model you already have', () => this.onTexture()) : null);
    const tip = h('p.lb-next.muted', {}, 'Or open any picture and choose ', h('b', {}, 'Build in Blender'), ' from its menu.');
    if (!l) return [bar, h('p.muted.lm-empty', {}, this.error || 'Loading…'), this.error ? [add, tip] : null];
    if (!l.length) return [bar, add, h('div.lb-intro', {}, h('b', {}, 'Turn one item of a picture into a Blender model'), h('p.muted', {}, 'Draw a box around it. The PC fills in what is hidden and makes six flat views, and Claude builds it in Blender. You check every step.')), tip];
    return [bar, add, h('div.lb-listhead.b3-yours', {}, h('b', {}, 'Your builds'), h('span.spacer')), h('div.lb-list', {}, ...l.map((b) => this.row(b))), h('p.lb-lead.muted', {}, 'Press and hold a build to delete it.')];
  }
  row(b) {
    const p = b.progress, pc = p.who === 'pc';
    const meta = [b.model?.parts ? `${b.model.parts} parts` : null, b.height ? `${b.height.value} ${b.height.unit}` : null].filter(Boolean).join(' · ') || (b.job?.label || STEP_NAMES[b.step]);
    const src = b.thumb ? `/api/builds3d${enc(b.id)}/f/${b.thumb}?v=${b.files[b.thumb]}` : '';
    let hold = null, held = false, at = null;
    const menu = (x, y) => { held = true; navigator.vibrate?.(15); this.menu.open({ getBoundingClientRect: () => ({ left: x, right: x + 90, top: y, bottom: y }), setAttribute() {} }, [{ items: [{ act: 'delete', icon: 'i-trash-2', label: 'Delete', danger: true, fn: () => this.remove(b) }] }]); };
    const clear = () => clearTimeout(hold);
    return h('div.lb-row', { dataset: { id: b.id } }, h('button.lb-open', {
      type: 'button', dataset: { act: 'b3-open' }, onclick: () => { if (held) { held = false; return; } this.openBuild(b.id); },
      onpointerdown: (e) => { held = false; at = [e.clientX, e.clientY]; clear(); hold = setTimeout(() => menu(...at), 500); },
      onpointermove: (e) => { if (at && Math.hypot(e.clientX - at[0], e.clientY - at[1]) > 10) clear(); }, onpointerup: clear, onpointercancel: clear, onpointerleave: clear,
      oncontextmenu: (e) => { e.preventDefault(); clear(); menu(e.clientX, e.clientY); },
    }, src ? h(`span.lb-thumb${b.thumb === 'whole.png' ? '.g' : b.thumb === 'render.png' ? '.m' : ''}`, {}, h('img', { src, alt: '', loading: 'lazy' })) : null,
    h('span.lm-text', {}, h('span.lm-name', {}, b.name), h('span.lm-meta', {}, meta), h('span.lb-pills', {}, h(`span.lb-pill${pc ? '.pc' : ''}`, {}, p.label)),
      h(`div.lb-bar${pc ? '.pc' : ''}`, {}, h('i', { style: { width: `${Math.round(p.fraction * 100)}%` } }))),
    h('i.i.i-chevron-right.lb-go')));
  }

  /** Back, name, Switch; the five steps (a finished one can be tapped to look at it again). */
  top(title, at, right = '') {
    const to = STEPS.indexOf(this.b?.step || 'item'), there = (id, k) => k <= to || (id === 'model' && this.b?.model); // a finished model stays in reach while its views are made again
    const seg = (id, k) => {
      const cls = `lb-seg${k <= at ? '.on' : ''}${k === at ? '.now' : ''}${k < at ? '.done' : ''}`;
      const kids = [h('b.lb-dot', {}, k < at ? icon('check') : String(k + 1)), h('span', {}, STEP_NAMES[id])];
      if (!this.b || k === at || k === 0 || !there(id, k) || this.b.job) return h(`div.${cls}`, k === at ? { 'aria-current': 'step' } : {}, ...kids);
      return h(`button.${cls}`, { type: 'button', 'aria-label': `Step ${k + 1}, ${STEP_NAMES[id]}`, dataset: { act: 'b3-goto', step: id }, onclick: () => { this.show = id === this.b.step ? null : id; this.paint(); this.root.scrollTop = 0; } }, ...kids);
    };
    return [h('div.lb-top', {}, h('button.lb-back', { type: 'button', 'aria-label': 'Back to 3D builds', dataset: { act: 'b3-back' }, onclick: () => this.toList() }, icon('chevron-left')),
      h('b.lb-title', {}, title), h('span.spacer'), h('span.lb-saved', {}, right), h('button.lb-switch', { type: 'button', dataset: { act: 'b3-switch' }, onclick: () => this.toList() }, 'Switch')),
    h('div.lb-steps6.b3-5', { 'aria-label': 'Steps' }, ...STEPS.map(seg)), h('p.lb-stepno', {}, 'Step ', h('b', {}, String(at + 1)), ` of 5 · ${STEP_NAMES[STEPS[at]]}`)];
  }

  // ---- step 1: the item
  paintNew() {
    const d = this.draft, set = (k) => (e) => { d[k] = e.target.value; };
    const units = h('div.lt-seg', { role: 'radiogroup', 'aria-label': 'Unit' });
    const paintUnits = () => units.replaceChildren(...['cm', 'm'].map((u) => h(`button${d.unit === u ? '.on' : ''}`, { type: 'button', role: 'radio', 'aria-checked': String(d.unit === u), onclick: () => { d.unit = u; paintUnits(); } }, u)));
    paintUnits();
    return [this.top(d.what ? nameOf(d.what) : 'New 3D build', 0), head('Which item do you want in 3D?', 'Drag a box around it. It can be partly hidden behind something.'),
      h('div.b3-two', {}, this.boxStage(d), h('div.b3-col', {},
        h('div', {}, h('div.lt-label', {}, h('span', {}, 'What is it?')), h('input.lt-input', { value: d.what, maxlength: 120, placeholder: 'Carved wooden armchair, green leather', 'aria-label': 'What is it?', dataset: { key: 'what' }, oninput: set('what') })),
        h('div', {}, h('div.lt-label', {}, h('span', {}, 'Real height'), h('span', {}, 'If you know it')), h('div.b3-size', {}, h('input.lt-input', { value: d.height, inputmode: 'decimal', maxlength: 8, 'aria-label': 'Real height', dataset: { key: 'height' }, oninput: set('height') }), units)),
        h('div', {}, h('div.lt-label', {}, h('span', {}, 'Anything to get right?'), h('span', {}, 'Optional')), h('textarea.lt-input.lb-keep', { rows: 2, maxlength: 300, value: d.note, 'aria-label': 'Anything to get right?', dataset: { key: 'note' }, oninput: set('note') })),
        this.cta(this.btn('Cut it out and complete it', () => this.create(), { act: 'b3-create', primary: true })),
        h('p.lb-next.muted', {}, h('b', {}, 'Next: '), 'the PC takes it out of the picture and fills in the hidden parts.')))];
  }
  /** The picture with the box: drag to draw it, its corners to change it, inside it to move it. */
  boxStage(d) {
    const box = h('div.b3-box', { hidden: true }, ...['nw', 'ne', 'sw', 'se'].map((c) => h('i', { dataset: { c } })));
    const el = h('div.b3-stage.b3-pick', { dataset: { act: 'b3-box' } }, h('img', { src: viewUrl(d.picture), alt: 'Your picture', draggable: 'false' }), box);
    const paint = () => { const b = d.box; box.hidden = !b; if (b) Object.assign(box.style, { left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }); };
    let from = null, kind = '', old = null;
    const at = (e) => { const r = el.getBoundingClientRect(), c = (v) => Math.min(1, Math.max(0, v)); return { x: c((e.clientX - r.left) / r.width), y: c((e.clientY - r.top) / r.height) }; };
    el.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary) return;
      e.preventDefault(); document.activeElement?.blur?.(); el.setPointerCapture(e.pointerId);
      const p = at(e), b = d.box, r = el.getBoundingClientRect();
      old = b; from = p; kind = 'new';
      if (!b) return;
      // a corner within a fingertip (28 px), else inside = move
      for (const c of ['nw', 'ne', 'sw', 'se']) {
        const cx = c[1] === 'w' ? b.x : b.x + b.w, cy = c[0] === 'n' ? b.y : b.y + b.h;
        if (Math.hypot((p.x - cx) * r.width, (p.y - cy) * r.height) < 28) { kind = 'new'; from = { x: c[1] === 'w' ? b.x + b.w : b.x, y: c[0] === 'n' ? b.y + b.h : b.y }; return; }
      }
      if (p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h) kind = 'move';
    });
    el.addEventListener('pointermove', (e) => {
      if (!from || !e.isPrimary) return;
      const p = at(e);
      if (kind === 'move') d.box = { ...old, x: Math.min(1 - old.w, Math.max(0, old.x + p.x - from.x)), y: Math.min(1 - old.h, Math.max(0, old.y + p.y - from.y)) };
      else d.box = cleanBox({ x: from.x, y: from.y, w: p.x - from.x, h: p.y - from.y }) || d.box;
      paint();
    });
    for (const t of ['pointerup', 'pointercancel']) el.addEventListener(t, () => { from = null; });
    paint();
    return el;
  }

  // ---- steps 2 to 5
  stepShown() { return this.b?.job ? null : this.show || this.b?.step; }
  paintBuild() {
    const b = this.b, j = b.job;
    if (j) return j.kind === 'build' ? this.paintBuilding() : this.paintWorking();
    const step = this.stepShown(), at = STEPS.indexOf(step);
    const page = { item: () => this.paintItem(), whole: () => this.paintWhole(), views: () => this.paintViews(), blender: () => this.paintBlender(), model: () => this.paintModel() }[step];
    return [this.top(b.name, at, step === 'model' ? 'Finished' : 'Saved'), b.error ? h('p.lt-warn', { role: 'alert' }, icon('alert-triangle'), h('span', {}, b.error)) : null, page()];
  }
  pic(name, cap, cls = '', extra = {}) {
    const src = this.url(name);
    return h(`div.b3-stage${cls}`, extra, src ? h('img', { src, alt: cap, onclick: () => openFullPicture(src, cap) }) : null, h('span.b3-cap', {}, cap));
  }
  /** Only the part of the picture around the item: the box and a little more. */
  mine(cls = '') {
    const { x, y, w, h: t } = this.b.box, el = this.pic(this.b.pictureFile, 'Your picture', cls), img = el.querySelector('img'), m = 0.12;
    const side = (v) => `${(Math.max(0, v) * 100).toFixed(2)}%`;
    if (img) img.style.objectViewBox = `inset(${side(y - t * m)} ${side(1 - x - w - w * m)} ${side(1 - y - t - t * m)} ${side(x - w * m)})`;
    return el;
  }

  paintWorking() {
    const b = this.b, j = b.job, w = j.kind === 'whole', at = w ? 1 : 2;
    const title = w ? 'Filling in the hidden parts' : j.view ? `Making the ${VIEW_NAMES[j.view].toLowerCase()} view again` : 'Making the six views';
    return [this.top(b.name, at, 'Saved'), head(title, 'You can close this. It keeps going on your PC and shows up under 3D builds.'),
      h('div.b3-two.even', {}, w ? this.mine('.b3-fit') : this.pic('whole.png', 'Completed', '.b3-grey'), h('div.b3-col', {}, this.progressCard(j.state === 'waiting' ? j.label || 'Waiting for the PC' : j.label || 'Starting'),
        this.cta(this.btn('Stop', () => this.act('/stop'), { act: 'b3-stop' }))))];
  }
  progressCard(label) {
    return h('div.lb-card', {}, h('b', { role: 'status' }, label), h('div.lb-row2', {}, h('span.b3-clock'), h('b.b3-cost')), h('div.lb-bar.big.good.b3-bar', {}, h('i')));
  }
  /** The first step went wrong before there was anything to look at. */
  paintItem() {
    return [head('Cut it out and complete it'), h('div.b3-two.even', {}, this.mine('.b3-fit'), h('div.b3-col', {}, this.factsCard(), this.cta(this.btn('Try again', () => this.act('/whole'), { act: 'b3-whole', primary: true, ic: 'rotate-ccw' }))))];
  }
  factsCard() { const b = this.b; return h('div.lb-card', {}, kv('Item', b.what), kv('Real height', b.height ? `${b.height.value} ${b.height.unit}` : 'Not known'), b.note ? kv('Get right', b.note) : null); }

  paintWhole() {
    const b = this.b, w = b.whole, noun = b.name.split(' ').pop().toLowerCase(), refs = Object.keys(b.files).filter((n) => /^ref\d/.test(n)).sort();
    const later = STEPS.indexOf(b.step) > 1;
    return [head(`Is this the whole ${noun}?`, w.hidden || 'The hidden parts were filled in from photos of the real thing.'),
      h('div.b3-three', {}, this.mine('.b3-tall'), this.pic('whole.png', 'Completed', '.b3-tall.b3-gr'), this.claudeCard()),
      refs.length ? [h('div.lt-label.b3-reflabel', {}, h('span', {}, 'Real photos it was checked against')), h('div.b3-refs', {}, ...refs.map((n) => h('img', { src: this.url(n), alt: 'Reference photo', loading: 'lazy', onclick: () => openFullPicture(this.url(n), 'Reference photo') })))] : null,
      this.cta(later ? this.btn('Back to where you were', () => { this.show = null; this.paint(); }, { act: 'b3-forward', primary: true }) : this.btn('Looks right, make the views', () => this.act('/views'), { act: 'b3-views', primary: true }))];
  }
  claudeCard() {
    const chat = this.b.whole.chat || [], on = this.claude?.();
    const log = h('div.b3-log', { 'aria-live': 'polite' });
    const say = (m, last) => (m.role === 'you' ? h('div.cl-you', {}, m.text) : h('div.b3-say', {}, h('p', {}, m.text),
      last && m.change && !m.used ? h('button.btn.lb-btn.b3-do', { type: 'button', dataset: { act: 'b3-remake' }, onclick: () => this.remakeWhole(m.change) }, icon('rotate-ccw'), 'Remake with this change') : null));
    if (chat.length) log.replaceChildren(...chat.slice(-6).map((m, i, l) => say(m, i === l.length - 1)));
    else log.append(h('p.muted', {}, 'Claude looks at your picture, the completed item and the real photos. It tells you what it would change before anything is remade.'));
    const off = on && (!on.enabled || !on.hasKey);
    const talk = new TalkInput({ placeholder: chat.length ? 'Tell Claude something else…' : 'For example: the back legs should be plain', onSend: async (text) => {
      talk.busy = true;
      log.append(h('div.cl-you', {}, text), h('div.cl-wait', {}, claudeLogo(14), h('span', {}, 'Claude is looking…')));
      const id = this.b.id;
      try { const b = await req('POST', `${enc(id)}/ask`, { text }); if (this.b?.id === id) { document.activeElement?.blur?.(); this.got(b); } } catch (e) { log.lastElementChild?.remove(); log.append(h('div.cl-error', { role: 'alert' }, e.message)); }
      talk.busy = false;
    } });
    return h('div.b3-cl', {}, h('div.b3-clh', {}, claudeLogo(18), h('b', {}, chat.length ? 'Claude' : 'Something wrong? Tell Claude')), log,
      off ? h('p.lb-hint.muted.left', {}, on.hasKey ? 'Claude is switched off in Settings.' : 'Add the Claude API key in Settings to use this.') : talk.root);
  }
  async remakeWhole(change) {
    if (STEPS.indexOf(this.b.step) > 1 && !(await confirmDialog('Remake the whole item? The six views are made from it, so they are made again too.', 'Remake'))) return;
    this.act('/whole', { change });
  }

  paintViews() {
    const b = this.b, all = VIEWS.every((v) => b.views[v]), any = Object.keys(b.views).length > 0, later = STEPS.indexOf(b.step) > 2;
    if (!any) return [head('Make the six views'), this.cta(this.btn('Make the views', () => this.act('/views'), { act: 'b3-views', primary: true }))];
    const card = (v) => {
      const s = b.views[v], name = `view_${v}.png`, src = this.url(name), mark = !s ? null : s.ok ? h('i.b3-ok', { title: 'Checked' }, icon('check')) : h('i.b3-q', { title: 'Have a look' }, '?');
      return h('div.b3-v', { dataset: { view: v } }, h('div.p', {}, src ? h('img', { src, alt: VIEW_NAMES[v], onclick: () => openFullPicture(src, VIEW_NAMES[v]) }) : null),
        h('div.t', {}, h('b', {}, VIEW_NAMES[v], mark), h('small', {}, s?.note || 'Not made yet'),
          h('button.btn.lb-btn', { type: 'button', dataset: { act: 'b3-view' }, onclick: () => this.remakeView(v, later) }, icon('rotate-ccw'), 'Remake')));
    };
    return [head('Check the six views', 'All level, flat and at one size. A blue check means it matches your picture and the other views. Tap a view to see it big.'), h('div.b3-views', {}, ...VIEWS.map(card)),
      h('div.b3-foot', {}, h('button.btn', { type: 'button', dataset: { act: 'b3-compare' }, onclick: () => openFullPicture(this.url(b.pictureFile), 'Your picture') }, icon('image'), 'See my picture'),
        later ? h('button.btn.primary', { type: 'button', dataset: { act: 'b3-forward' }, onclick: () => { this.show = null; this.paint(); } }, 'Back to where you were') : h('button.btn.primary', { type: 'button', disabled: !all, dataset: { act: 'b3-accept' }, onclick: () => this.act('/accept') }, 'Use these views'))];
  }
  async remakeView(v, later) {
    if (later && !(await confirmDialog(`Make the ${VIEW_NAMES[v].toLowerCase()} view again?${this.b.model ? ' The finished model stays as it is until you build it again.' : ''}`, 'Remake'))) return;
    this.act('/views', { only: v });
  }

  paintBlender() {
    const b = this.b, c = this.claude?.() || {}, why = !c.hasKey ? 'API Build needs the Claude API key in Settings.' : !c.enabled ? 'API Build is off: Claude is switched off in Settings.' : c.limitReached ? `API Build has to wait: the monthly Claude limit is reached. It is back on ${c.resetsOn}.` : '';
    const pics = [[b.pictureFile, 'Picture', true], ['whole.png', 'Whole'], ...VIEWS.map((v) => [`view_${v}.png`, VIEW_NAMES[v]])];
    return [head('Build it in Blender', `Claude builds it on your PC, compares it with the views and corrects it, up to ${MAX_ROUNDS} rounds.`),
      h('div.b3-two.even', {}, h('div.lb-card', {}, h('b', {}, 'What Claude gets'), h('div.b3-inc', {}, ...pics.map(([n, l, full]) => h(`div${full ? '.full' : ''}`, {}, h('img', { src: this.url(n), alt: l, onclick: () => openFullPicture(this.url(n), l) }), h('small', {}, l)))),
        kv('Real height', b.height ? `${b.height.value} ${b.height.unit}` : 'Not known'), b.note ? kv('Get right', b.note) : null),
      h('div.b3-col', {}, h('div.b3-cl.b3-usual', {}, h('div.b3-clh', {}, claudeLogo(18), h('b', {}, 'Claude Opus 5.6')), kv('Usually takes', USUAL.minutes), kv('PC Build', 'Your Claude plan'), kv('API Build', USUAL.cost)),
        this.cta(this.btn('API Build', () => this.build(), { act: 'b3-build', primary: true, ic: 'box', disabled: !!why }), this.btn('PC Build', () => this.build(true), { act: 'b3-plan', ic: 'box' })),
        why ? h('p.lb-next.muted', {}, why) : null,
        h('p.lb-next.muted', {}, 'Both make the same build on your PC. PC Build uses Claude Code there: no API credit, but it counts toward your plan\'s limits.')))];
  }
  async build(plan = false) {
    if (this.b.model && !(await confirmDialog('Build it again from the views? The model you have now is replaced when the new one is ready.', 'Build again'))) return;
    this.act('/build', { plan });
  }
  paintBuilding() {
    const j = this.b.job, wait = j.state === 'waiting', render = this.b.files['render.png'];
    const line = ([t, about], k) => {
      const done = k < j.stage, now = !wait && k === j.stage;
      return h(`div.lb-tl${done ? '.done' : ''}${now ? '.now' : ''}`, {}, h('span.lb-tlno', {}, done ? icon('check') : String(k + 1)), h('div', {}, h('b', {}, t), h('small', {}, now && j.label ? j.label : k === 2 && now && j.round ? `Round ${j.round} of up to ${MAX_ROUNDS}` : about)));
    };
    return [this.top(this.b.name, 3, 'Saved'), head(wait ? 'Waiting for the PC' : j.change ? 'Claude is changing it' : 'Claude is building it', wait && j.label ? j.label : 'You can close this. It keeps going on your PC and shows up under 3D builds.'),
      h('div.b3-two.even', {}, render && j.rendered ? this.pic('render.png', j.round ? `Latest render, round ${j.round}` : 'Latest render', '.b3-model.b3-latest') : this.pic('view_front.png', 'Front view', '.b3-grey.b3-latest'),
        h('div.b3-col', {}, h('div.lb-card.lb-timeline', {}, ...BUILD_STAGES.map(line)), h('div.lb-card', {}, h('div.lb-row2', {}, h('b.b3-pct'), h('span.b3-left')), h('div.lb-bar.big.good.b3-bar', {}, h('i')), h('div.lb-row2.b3-sofar.muted', {}, h('span.b3-clock'), h('span.b3-cost'))),
          this.cta(this.btn('Stop the build', () => this.stopBuild(), { act: 'b3-stop' }))))];
  }
  async stopBuild() { if (await confirmDialog(`Stop the build? ${this.b.job?.plan ? 'T' : 'What it cost so far is spent, and t'}he unfinished model is thrown away.`, 'Stop')) this.act('/stop'); }

  paintModel() {
    const b = this.b, m = b.model, facts = [m.heightM ? kv('Height', heightText(m.heightM)) : null, kv('Separate parts', String(m.parts)), kv('Faces', Number(m.faces).toLocaleString('en-US')),
      m.match ? kv('Outline match', m.match[0] === m.match[1] ? `${m.match[0]}%` : `${m.match[0]} to ${m.match[1]}%`) : null, m.costUsd ? kv('Cost', `${money(m.costUsd)} of API credit`) : m.by === 'plan' ? kv('Built with', 'PC Build') : null];
    const talk = new TalkInput({ placeholder: 'For example: make the back legs plain', onSend: (text) => this.act('/change', { text, plan: this.onPlan ?? m.by === 'plan' }) });
    const pay = h('div.lb-chips', { role: 'group', 'aria-label': 'PC Build or API Build' }), paintPay = () => pay.replaceChildren(...[[true, 'PC Build'], [false, 'API Build']].map(([v, name]) => { const on = (this.onPlan ?? m.by === 'plan') === v; return h(`button.lb-chip${on ? '.on' : ''}`, { type: 'button', 'aria-pressed': String(on), dataset: { plan: String(v) }, onclick: () => { this.onPlan = v; paintPay(); } }, name); }));
    paintPay();
    const ask = h('div.b3-cl', { hidden: !this.asking }, h('div.b3-clh', {}, claudeLogo(18), h('b', {}, 'Ask for a change')), h('p.lb-hint.muted.left', {}, 'Claude Opus 5.6 changes this model in Blender. Choose how:'), pay, talk.root);
    return h('div.b3-two.b3-modelpage', {}, this.stage.show(this.url('model.glb'), m.corner, b.name, this.url('model.edges')),
      h('div.b3-col', {}, this.mine('.b3-small'), h('div.lb-card', {}, ...facts), m.notes ? h('p.lb-hint.muted.left', {}, m.notes) : null, this.exportCard(),
        this.cta(this.btn('Ask for a change', () => { this.asking = !this.asking; ask.hidden = !this.asking; if (this.asking) talk.ta.focus(); }, { act: 'b3-ask', ic: 'pencil' })), ask));
  }
  exportCard() {
    const chips = h('div.lb-chips', { role: 'group', 'aria-label': 'File types' }), about = h('p.lb-hint.muted.left');
    const go = this.btn('Export to Google Drive', () => this.export(), { act: 'b3-export', primary: true, ic: 'cloud-upload' });
    const paint = () => {
      chips.replaceChildren(...FORMATS.filter((f) => this.b.files[`model.${f.id}`]).map((f) => h(`button.lb-chip${this.formats.has(f.id) ? '.on' : ''}`, { type: 'button', 'aria-pressed': String(this.formats.has(f.id)), dataset: { format: f.id }, onclick: () => { if (this.formats.has(f.id)) this.formats.delete(f.id); else this.formats.add(f.id); paint(); } }, f.label)));
      const on = FORMATS.filter((f) => this.formats.has(f.id));
      about.textContent = on.length ? on.map((f) => `${f.label}: ${f.about[0].toLowerCase()}${f.about.slice(1)}`).join('. ') + '.' : 'Choose at least one file type.';
      go.disabled = !on.length;
    };
    paint();
    return h('div.lb-card.b3-export', {}, h('b', {}, 'Export'), chips, about, go, this.b.exportedTo ? h('p.lb-hint.muted.left', {}, `Last exported to ${this.b.exportedTo}`) : null);
  }
  async export() {
    const folder = await this.chooseFolder(); if (folder === null) return;
    const id = this.b?.id; if (!id) return;
    try {
      const r = await req('POST', `${enc(id)}/export`, { folder, formats: [...this.formats] });
      this.rememberFolder?.(r.folder);
      if (this.b?.id === id) { this.b.exportedTo = r.folder; this.paint(); }
      toast(`Exported to Google Drive: ${r.folder ? `${r.folder}/` : ''}${r.names.join(', ')}`, 6000);
    } catch (e) { toast(e.message, 8000); }
  }

  /** What the Claude button may tell Claude about this screen. */
  screen() {
    const b = this.view === 'build' ? this.b : null;
    if (!b) return { id: 'build3d', label: '3D builds', context: `3D builds turn one item of a picture into a Blender model. Builds: ${(this.list || []).map((x) => `"${x.name}" (${x.progress.label})`).join(', ') || 'none yet'}.` };
    return { id: 'build3d', label: `3D build: ${STEP_NAMES[b.step]}`, context: `3D build "${b.name}" (${b.what}), step ${STEP_NAMES[b.step]}. ${b.job ? 'The PC is working on it.' : ''} You can explain and advise; the changes are made with the buttons of this screen.` };
  }
}
