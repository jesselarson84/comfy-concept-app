// prompt-panel.js - the left/top form. Shows only the controls the selected
// preset actually has (from detectControls on the server) and remembers what
// you typed in localStorage, so reopening the app keeps your prompt.
// Layout (batch 3, the owner Nov 22 10:17): the open row holds Aspect (+orientation
// and the size readout), Batch and Seed (full row). Every other setting sits in
// one "Settings" twirl-down (collapsed by default, open state remembered), in a
// 2-column grid: steppers for small integer ranges, gray-fill sliders for
// floats, compact dropdowns for lists, segmented Off/On for switches; group
// titles for long sets; settings that don't apply are dimmed (manifest hints in
// lib/presets.js). Lyrics (manifest "open") stay a visible text box.
import { h, $ } from './dom.js';
import { randomSeed, clampSeed } from '../lib/seed.js';
import { realTap, mouseOnly } from '../lib/real-tap.js';
import { parseAspect, aspectKey, sizeFor, aspectShape, aspectLabel, aspectOf, ASPECT_GRID } from '../lib/aspect.js';
import { resolutionApplies, renderSize, normRes, resOf, RESOLUTIONS } from '../lib/resolution.js';
import { controlFor, formatParam, paramRange, paramActive, manifestWhen, outputFactor } from '../lib/presets.js';
import { infoFor } from '../lib/setting-info.js';
import { infoButton } from './info-tip.js';
import { dropdown, tapOutScrim, closeDropdownIn } from './dropdown.js';
import { openLayer } from './layers.js';
import { onViewport } from './viewport.js';
import { makesSongs, cleanTitle } from '../lib/songs.js';

const STORE = 'conceptPanel.v1';
const OPEN_KEY = 'conceptSettingsOpen';
const pct = (v, min, max) => `${max > min ? Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100)) : 0}%`;
const decimals = (st) => (st >= 1 ? 0 : String(st).split('.')[1]?.length || 2);

/** Batch 42: the nearest ancestor that scrolls (else the document scroller). */
export function scroller(el) {
  for (let n = el?.parentElement; n; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n;
  }
  return document.scrollingElement || null;
}

export class PromptPanel {
  constructor() {
    // Batch 15: resolution uses the app's own dropdown (stays open after a pick).
    const res = dropdown({ options: [['1k', '1K'], ['2k', '2K'], ['4k', '4K']], label: 'Resolution' });
    res.id = 'aspect-res';
    res.pop.classList.add('res-pop'); // batch 19: a plain list (no outlined boxes); the picked size gets a grey fill
    $('#res-select').append(res);
    this.el = {
      songName: $('#song-name'), prompt: $('#prompt'), negAdd: $('#neg-add'), negRow: $('#neg-row'), negative: $('#negative'),
      msg: $('#preset-msg'), strengthField: $('#strength-field'), strength: $('#strength'), strengthOut: $('#strength-out'),
      aspectField: $('#aspect-field'), aspectSize: $('#aspect-size'), aspectBtn: $('#aspect-btn'), aspectLabel: $('#aspect-label'), aspectShape: $('#aspect-shape'), aspectPop: $('#aspect-pop'), resSelect: $('#res-select'), batch: $('#batch'), batchMinus: $('#batch-minus'), batchPlus: $('#batch-plus'),
      res, seedField: $('#seed-field'), seedLock: $('#seed-lock'), seed: $('#seed'), seedDice: $('#seed-dice'),
      params: $('#params'), paramsOpen: $('#params-open'), settings: $('#settings'), batchField: $('#batch-field'),
    };
    const saved = this.#load();
    this.state = { songName: '', prompt: '', negative: '', negOn: false, batch: 1, aspect: '1:1', res: '1k', seedMode: 'random', seed: 0, strength: null, steps: {}, expose: {}, params: {}, b32: !Object.keys(saved).length, ...saved };
    // Saved state from before the ratio chips: square/portrait/landscape -> chips.
    this.state.aspect = aspectKey(parseAspect(this.state.aspect));
    this.state.res = normRes(this.state.res);
    this.state.params ||= {};
    // Batch 32: the default batch is 1; a device that kept the old default of 4 starts on 1 once.
    if (!this.state.b32) { this.state.batch = 1; this.state.b32 = true; this.save(); }
    this.#wire();
    this.#paint();
  }

  #load() { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } }
  /** held() (set by main.js): the form is lent out, its own state stays the saved one. */
  save() { if (!this.held?.()) localStorage.setItem(STORE, JSON.stringify(this.state)); }

  #wire() {
    const e = this.el; // Batch 42: handlers read this.state at call time (restore() used to swap the object)
    e.prompt.addEventListener('input', () => { this.state.prompt = e.prompt.value; this.fit(e.prompt); this.save(); });
    e.songName.addEventListener('input', () => { this.state.songName = e.songName.value; this.save(); });
    e.negative.addEventListener('input', () => { this.state.negative = e.negative.value; this.fit(e.negative); this.save(); });
    // Batch 17: "+ Negative prompt" turns it on (and puts the cursor in it); its ⋮ Remove turns it off.
    e.negAdd.addEventListener('click', () => { this.setNegOn(true); e.negative.focus(); });
    let lastW = innerWidth; // Batch 42: only a width change needs a re-fit (the keyboard changes the height)
    window.addEventListener('resize', () => { if (innerWidth !== lastW) { lastW = innerWidth; this.fitAll(); } });
    e.strength.addEventListener('input', () => { this.state.strength = Number(e.strength.value); e.strengthOut.textContent = this.state.strength.toFixed(2); this.save(); });
    // Batch 8: the ratio button opens a grid of every ratio in both orientations
    // (9:16 and 16:9 side by side) with a preview of the shape and its size.
    e.aspectBtn.addEventListener('click', () => (e.aspectPop.hidden ? this.openAspect() : this.closeAspect()));
    // Batch 15: a tap outside lands on a see-through scrim, so it only closes the grid.
    this.aspectScrim = tapOutScrim(() => this.closeAspect(), 'dd-scrim.ar-scrim');
    e.res.addEventListener('change', () => { this.state.res = normRes(e.res.value); this.#paintAspect(); this.save(); });
    e.batch.addEventListener('change', () => this.#stepBatch(Number(e.batch.value)));
    // Batch 43: step from the shown (clamped) batch, so the first minus after a switch to a smaller preset counts.
    e.batchMinus.addEventListener('click', () => this.#stepBatch(Math.min(this.state.batch, this.maxBatch()) - 1));
    e.batchPlus.addEventListener('click', () => this.#stepBatch(Math.min(this.state.batch, this.maxBatch()) + 1));
    e.seedLock.addEventListener('change', () => { this.state.seedMode = e.seedLock.checked ? 'locked' : 'random'; this.#paintSeed(); this.save(); });
    // Batch 43: an emptied (or half-typed) box keeps the last real seed instead of saving 0.
    const typed = () => (e.seed.value.trim() === '' || !Number.isFinite(Number(e.seed.value)) ? null : clampSeed(e.seed.value));
    e.seed.addEventListener('input', () => { const n = typed(); if (n === null) return; this.state.seed = n; this.save(); });
    // Batch 40: when the field is left, show the value that will really be used.
    e.seed.addEventListener('change', () => { const n = typed(); if (n !== null) this.state.seed = n; e.seed.value = this.state.seed; this.save(); });
    // Batch 42: the dice only touches the seed (a full #paint() re-fitted the boxes and jumped the page).
    e.seedDice.addEventListener('click', () => { this.state.seed = randomSeed(); this.state.seedMode = 'locked'; this.#paintSeed(); this.save(); });
    // The Settings twirl-down: collapsed by default, open state remembered on this device.
    e.settings.open = localStorage.getItem(OPEN_KEY) === '1';
    e.settings.addEventListener('toggle', () => localStorage.setItem(OPEN_KEY, e.settings.open ? '1' : '0'));
  }

  maxBatch() { return Math.min(20, this.wf?.ai?.maxBatch || 20); }

  setAspect(key) { this.state.aspect = aspectKey(parseAspect(key)); this.#paintAspect(); this.save(); }

  #paintSeed() {
    const e = this.el, s = this.state;
    e.seedLock.checked = s.seedMode === 'locked';
    e.seedLock.closest('.toggle')?.classList.toggle('on', s.seedMode === 'locked');
    e.seed.disabled = s.seedMode !== 'locked' || !this.seedMatters();
    e.seed.value = s.seed;
  }

  /** Base size of the selected preset (its own latent size, or the manifest's). */
  baseSize() {
    const c = this.wf?.controls, sz = this.wf?.ai?.size;
    if (sz) return sz.base;
    return [c?.defaults?.width || 1024, c?.defaults?.height || 1024];
  }

  /** The ratio grid, in both orientations: [key, "9:16"] in reading order. */
  aspectChoices() { return ASPECT_GRID.map((k) => [k, aspectLabel(k)]); }

  /** A ratio this preset can't really make: its allowed size range bends the shape (> 4 % off). */
  aspectOff(key) {
    const [rw, rh] = aspectShape(key);
    const { width, height } = this.renderSizeFor(key);
    return Math.abs(width / height / (rw / rh) - 1) > 0.04;
  }

  openAspect() {
    const e = this.el, cur = aspectKey(parseAspect(this.state.aspect));
    const shape = h('i.ar-preview'), name = h('b'), size = h('span.muted');
    const show = (key) => {
      const [rw, rh] = aspectShape(key), k = 64 / Math.max(rw, rh);
      shape.style.width = `${Math.round(rw * k)}px`; shape.style.height = `${Math.round(rh * k)}px`;
      name.textContent = aspectLabel(key);
      const s = this.outputSizeFor(key);
      size.textContent = `${s.width} × ${s.height}`;
    };
    const grid = h('div.ar-grid', { role: 'radiogroup', 'aria-label': 'Aspect ratio' }, ...this.aspectChoices().map(([key, label]) => {
      const off = this.aspectOff(key);
      return h('button.ar-opt', { type: 'button', role: 'radio', 'aria-checked': String(key === cur), disabled: off, title: off ? 'This preset can\'t make this shape' : undefined, dataset: { aspect: key },
        // batch 40: the S Pen hovering must not change anything: the preview follows a mouse only,
        // and a choice needs a real press (realTap).
        onpointerenter: mouseOnly(() => !off && show(key)), onfocus: () => !off && show(key),
        // Stays open after a pick (the owner Nov 24): tap outside, Escape or the button closes it.
        ...realTap(() => { this.setAspect(key); for (const b of grid.children) b.setAttribute('aria-checked', String(b.dataset.aspect === key)); show(key); }) }, label);
    }));
    show(cur);
    e.aspectPop.replaceChildren(h('div.ar-head', {}, h('div.ar-box', {}, shape), h('div.ar-info', {}, name, size)), grid);
    e.aspectPop.hidden = false;
    document.body.append(this.aspectScrim);
    // Batch 43: Android Back closes the grid (and only the grid).
    this.aspectLayer?.release();
    this.aspectLayer = openLayer(() => { this.aspectLayer = null; this.closeAspect(); }, { panel: e.aspectPop, first: grid.querySelector('[aria-checked="true"]:not(:disabled)') });
    this.#placeAspect();
    // Keyboard sweep: the keyboard hiding moves the form after the grid opened; follow the button.
    this.aspectUnwatch?.(); this.aspectUnwatch = onViewport(() => this.#placeAspect());
    e.aspectBtn.setAttribute('aria-expanded', 'true'); e.aspectBtn.classList.add('open');
  }

  /** Fixed position (the form scrolls and the Run bar covers its bottom): below the button when it fits, else above it. */
  #placeAspect() {
    const e = this.el, pop = e.aspectPop;
    if (pop.hidden || !e.aspectBtn.isConnected) return;
    const r = e.aspectBtn.getBoundingClientRect(), ph = pop.offsetHeight, pw = pop.offsetWidth;
    const below = r.bottom + 6 + ph <= innerHeight - 8;
    pop.style.top = `${Math.max(8, below ? r.bottom + 6 : r.top - 6 - ph)}px`;
    pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pw - 8))}px`;
  }

  closeAspect() {
    this.aspectUnwatch?.(); this.aspectUnwatch = null;
    const e = this.el, l = this.aspectLayer;
    this.aspectLayer = null; l?.release();
    this.aspectScrim?.remove(); e.aspectPop.hidden = true; e.aspectBtn.setAttribute('aria-expanded', 'false'); e.aspectBtn.classList.remove('open'); }

  #paintAspect() {
    const a = parseAspect(this.state.aspect), e = this.el;
    const key = aspectKey(a), [rw, rh] = aspectShape(key), k = 16 / Math.max(rw, rh);
    e.aspectLabel.textContent = aspectLabel(key);
    e.aspectShape.style.width = `${Math.max(6, Math.round(rw * k))}px`; e.aspectShape.style.height = `${Math.max(6, Math.round(rh * k))}px`;
    e.aspectBtn.dataset.aspect = key;
    const res = this.usesResolution();
    e.resSelect.hidden = !res;
    if (res) {
      const can = this.resChoices();
      if (String(can) !== this.resShown) { this.resShown = String(can); e.res.setOptions(can.map((k) => [k, RESOLUTIONS[k].label])); }
      e.res.value = this.res();
    }
    const shown = this.outputSizeFor(this.state.aspect);
    e.aspectSize.textContent = `${shown.width} × ${shown.height}`;
  }

  /** The 1K / 2K / 4K picker is shown (text-to-image presets with a size block). */
  usesResolution() { return resolutionApplies(this.wf); }

  /** The size the sampler renders at (before a 4K upscale). */
  renderSize() { return this.renderSizeFor(this.state.aspect); }

  /** The resolutions that make a different size: the preset's own limits can turn 2K into 1K (Flipbook). */
  resChoices(aspect = this.state.aspect) {
    const seen = new Set();
    return Object.keys(RESOLUTIONS).filter((k) => {
      const s = this.clampSize(renderSize(aspect, k, this.wf?.ai?.size?.multiple || 16)), id = `${s.width * RESOLUTIONS[k].upscale}x${s.height * RESOLUTIONS[k].upscale}`;
      return !seen.has(id) && seen.add(id);
    });
  }
  /** The resolution in use: the picked one, or the next lower one when the preset cannot make it (the pick is kept). */
  res(aspect = this.state.aspect) {
    const all = Object.keys(RESOLUTIONS), can = this.resChoices(aspect);
    return can.filter((k) => all.indexOf(k) <= all.indexOf(this.state.res)).at(-1) || '1k';
  }

  /** How many times bigger than the render the saved picture is: the preset's own upscale (Refine), else 4K's. */
  upscaleBy(aspect = this.state.aspect) {
    const own = this.wf?.ai ? outputFactor(this.wf.ai, this.paramValues()) : 1;
    return own > 1 ? own : this.usesResolution() ? RESOLUTIONS[this.res(aspect)].upscale : 1;
  }
  /** The size of the saved picture, as buildRun (main.js) makes it. */
  outputSizeFor(aspect) {
    const s = this.renderSizeFor(aspect), k = this.upscaleBy(aspect);
    return { width: s.width * k, height: s.height * k };
  }

  renderSizeFor(aspect) {
    const m = this.wf?.ai?.size?.multiple || 16;
    if (this.usesResolution()) return this.clampSize(renderSize(aspect, this.res(aspect), m));
    const [bw, bh] = this.baseSize();
    return this.clampSize(sizeFor(aspect, bw, bh, m));
  }

  /** Keep a size inside the preset's allowed range (AI presets only). */
  clampSize({ width, height }) {
    const sz = this.wf?.ai?.size;
    if (!sz) return { width, height };
    const m = sz.multiple || 16;
    const f = (v) => Math.max(m, Math.round(Math.min(sz.max, Math.max(sz.min, v)) / m) * m);
    return { width: f(width), height: f(height) };
  }

  #paint() {
    const e = this.el, s = this.state;
    e.prompt.value = s.prompt; e.negative.value = s.negative; e.songName.value = s.songName || '';
    this.#paintBatch(); // Batch 43: the count that will really run
    this.fitAll();
    this.#paintAspect();
    this.#paintSeed();
  }

  /** Show/hide controls for a preset ({ id, label, controls, ok, error, ai?, availability? }). */
  setWorkflow(wf) {
    // Keyboard sweep: the list refreshing in the background (server event, coming back to the app, going online) must not rebuild
    // the Settings grid under a box being typed in: the box was destroyed, the keyboard dropped and the typing was lost.
    { const a = document.activeElement, pe = this.el;
      if (wf && this.wf && wf.id === this.wf.id && a && (pe.params.contains(a) || pe.paramsOpen.contains(a)) && /^(INPUT|TEXTAREA)$/.test(a.tagName)) { this.wf = wf; return; } }
    // a reload of the same preset (the list refreshing in the background) must not shut an open aspect menu
    const switched = wf?.id !== this.wf?.id;
    if (switched) this.closeAspect();
    // The last preset's own negative list (filled in by "+ Negative prompt") does not follow to another preset.
    const own = this.#ownNegative();
    if (switched && own && this.state.negative === own && wf?.controls?.defaults?.negative !== own) { this.state.negative = this.el.negative.value = ''; this.state.negOn = false; this.save(); }
    this.wf = wf;
    const e = this.el, s = this.state, c = wf?.ok ? wf.controls : null;
    const show = (el, on) => { el.hidden = !on; };
    // No description box: only real problems with the selected preset show here
    // (an unusable file, a missing model/node, an imported graph with no controls).
    const msgs = [];
    if (wf && !wf.ok) msgs.push(`This file can't be used: ${wf.error}`);
    else if (wf) {
      const av = wf.availability;
      if (av?.status === 'unavailable') msgs.push(`Unavailable: ${av.reason}`);
      if (c?.message && !wf.ai) msgs.push(c.message);
      if (c && !wf.ai && !wf.graph) msgs.push(...c.warnings);
    }
    e.msg.textContent = msgs.join(' ');
    e.msg.hidden = !msgs.length;
    e.msg.classList.toggle('warn', !!msgs.length);
    this.#staticInfo();
    show(e.songName.closest('.field'), !!c && makesSongs(wf));
    show(e.prompt.closest('.field'), !!c?.prompt.length || !c);
    // Workflows with a built-in instruction: shown as the placeholder; an empty prompt uses it.
    e.prompt.placeholder = wf?.ai?.promptDefault ? `${wf.ai.promptDefault} (or type your own)` : this.promptHint();
    this.#paintNeg();
    show(e.strengthField, !!c?.strength.length);
    if (c?.strength.length) {
      const v = s.strength ?? c.defaults.strength ?? 0.75;
      e.strength.value = v; e.strengthOut.textContent = Number(v).toFixed(2);
    }
    show(e.aspectField, !!(c?.width.length && c?.height.length));
    this.#paintAspect();
    show(e.seedField, !!c?.seed.length);
    // Batch 42: only what is shown/sent is clamped (values() does); the saved batch is kept when switching presets.
    e.batch.max = this.maxBatch();
    this.renderSettings();
    this.fitAll();
  }

  /** The grey text of an empty Prompt box. */
  promptHint() { return this.wf?.ai?.promptHint || 'Describe the concept…'; }

  /** Does the seed change anything with the settings as they are? (Make Seamless: only for AI redraw) */
  seedMatters() { return !this.wf?.ai || manifestWhen(this.wf.ai, this.wf.ai.seedWhen, this.paramValues()); }

  /** Batch stays visible but grayed when a run makes one result; so does Seed when it changes nothing. */
  #paintRuns() {
    const e = this.el, seed = this.seedMatters(), one = this.maxBatch() <= 1 || !seed;
    e.batchField.classList.toggle('is-off', one);
    e.batchField.querySelector('.stepper').classList.toggle('is-off', one);
    for (const el of [e.batch, e.batchMinus, e.batchPlus]) el.disabled = one;
    e.seedField.classList.toggle('is-off', !seed);
    for (const el of [e.seedLock, e.seedDice]) el.disabled = !seed;
    e.seed.disabled = !seed || this.state.seedMode !== 'locked';
    this.#paintBatch();
  }
  /** The count that will really run (the saved one is kept). */
  #paintBatch() { this.el.batch.value = this.seedMatters() ? Math.min(this.state.batch, this.maxBatch()) : 1; }

  /** Batch 17: off = the "+ Negative prompt" line; on = its title row and box (presets with a negative only). */
  #paintNeg() {
    const e = this.el, has = !!this.wf?.controls?.negative?.length && !!this.wf?.ok;
    e.negAdd.hidden = !has || this.state.negOn;
    e.negRow.hidden = !has || !this.state.negOn;
  }

  /** The preset's own negative prompt (Wan and LTX come with a list). */
  #ownNegative() { return this.wf?.ok ? this.wf.controls?.defaults?.negative || '' : ''; }

  setNegOn(on) {
    this.state.negOn = !!on;
    if (on && !this.state.negative.trim()) this.el.negative.value = this.state.negative = this.#ownNegative(); // start from the preset's list
    this.#paintNeg(); this.fitAll(); this.save();
  }

  /**
   * Batch 17: the boxes size themselves to their text: the prompt is 3 lines when
   * empty and grows to 6 lines on a phone (15 on a tablet), then scrolls inside;
   * the negative prompt 2 lines, up to 4. No drag handle.
   */
  fit(ta) {
    if (!ta || !ta.isConnected || ta.offsetParent === null) return;
    const cs = getComputedStyle(ta);
    const line = parseFloat(cs.lineHeight) || 21;
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    const wide = matchMedia('(min-width: 700px)').matches;
    const [minL, maxL] = ta === this.el.prompt ? [3, wide ? 15 : 6] : [2, 4];
    // Batch 42: 'auto' briefly shrinks the page and the browser clamps the scroll; remember and restore it.
    const sc = scroller(ta), top = sc ? sc.scrollTop : 0;
    ta.style.height = 'auto';
    const full = ta.scrollHeight + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    const height = Math.min(Math.max(full, minL * line + pad), maxL * line + pad);
    const next = `${Math.ceil(height)}px`;
    ta.style.height = next;
    ta.style.overflowY = full > height + 1 ? 'auto' : 'hidden';
    if (sc && sc.scrollTop !== top) sc.scrollTop = top;
  }
  fitAll() { this.fit(this.el.prompt); this.fit(this.el.negative); }

  /** Clear the prompt / negative; -> the old text (for Undo). */
  clearPrompt() { const old = this.state.prompt; this.setPrompt(''); return old; }
  clearNegative() { const old = this.state.negative; this.state.negative = ''; this.#paint(); this.save(); return old; }
  setNegative(text) { this.state.negative = text ?? ''; this.#paint(); this.save(); }

  /** (i) buttons of the fixed controls; texts can differ per preset (manifest info). */
  #staticInfo() {
    const e = this.el, m = this.wf?.ok ? this.wf.ai : null;
    const spots = [
      ['prompt', e.prompt.closest('.field').querySelector('.label'), 'Prompt'],
      ['negative', e.negRow.querySelector('.label'), 'Negative prompt'],
      ['aspect', e.aspectField.querySelector('.label'), 'Aspect'],
      ['batch', e.batchField.querySelector('.label'), 'Batch'],
      ['seed', e.seedField.querySelector('.label'), 'Seed'],
      ['strength', e.strengthField.querySelector('.label'), 'Strength'],
    ];
    for (const [key, spot, label] of spots) {
      spot.querySelector(':scope > .info-btn')?.remove();
      const b = infoButton(label, infoFor(key, { manifest: m }));
      if (!b) continue;
      const first = spot.firstElementChild;
      if (first) first.after(b); else spot.append(b);
      b.dataset.key = key;
    }
  }

  /** Current value of every manifest param of the preset (stored or default). */
  paramValues() {
    const wf = this.wf, s = this.state;
    const ps = wf?.ok ? wf.ai?.params || {} : {};
    const stored = s.params[wf?.id] || {};
    const out = {};
    // a number saved before the preset's range got smaller: the new limit (the controls themselves never leave it)
    const inRange = (p, v) => (['int', 'number'].includes(p.type) && Number.isFinite(v) ? Math.min(p.max, Math.max(p.min, v)) : v);
    // Batch 43: a saved choice that is no longer offered (a model that was removed) falls back to the default.
    const ok = (k, p) => stored[k] !== undefined && stored[k] !== null && (p.type !== 'enum' || !Array.isArray(p.options) || p.options.some((o) => String(o) === String(stored[k])));
    for (const [k, p] of Object.entries(ps)) if (!p.modes) out[k] = ok(k, p) ? inRange(p, stored[k]) : p.default;
    for (const [k, p] of Object.entries(ps)) if (p.modes) { const r = paramRange(p, out); out[k] = Math.min(r.max, Math.max(r.min, stored[k] ?? r.default)); }
    return out;
  }

  setParam(key, v) {
    const wf = this.wf, s = this.state;
    const ps = wf.ai.params;
    const bag = (s.params[wf.id] ||= {});
    bag[key] = v;
    // Settings whose range follows this one go back to that mode's default.
    let rerender = false;
    for (const [k, p] of Object.entries(ps)) {
      if (p.modes?.param === key || p.modes?.and === key) { delete bag[k]; rerender = true; }
      if (p.when?.param === key) rerender = true;
    }
    this.save();
    const m = wf.ai;
    if (m.outputScale?.param === key) this.#paintAspect();
    if (m.seedWhen?.param === key) this.#paintRuns();
    if (!rerender) return;
    // Keyboard sweep: typing the first digit of a setting that others depend on rebuilt the whole grid (focus and keyboard lost).
    // While a box in the grid is focused the rebuild waits until the person leaves it.
    const a = document.activeElement, pe = this.el;
    if (a && (pe.params.contains(a) || pe.paramsOpen.contains(a)) && /^(INPUT|TEXTAREA)$/.test(a.tagName)) {
      if (!this.rerenderWait) {
        this.rerenderWait = true;
        const again = () => { pe.params.removeEventListener('focusout', again); pe.paramsOpen.removeEventListener('focusout', again); setTimeout(() => { const b = document.activeElement; this.rerenderWait = false; if (b && (pe.params.contains(b) || pe.paramsOpen.contains(b)) && /^(INPUT|TEXTAREA)$/.test(b.tagName)) { this.rerenderWait = true; pe.params.addEventListener('focusout', again); pe.paramsOpen.addEventListener('focusout', again); return; } this.renderSettings(); }, 350); };
        pe.params.addEventListener('focusout', again); pe.paramsOpen.addEventListener('focusout', again);
      }
      return;
    }
    this.renderSettings();
  }

  /** Builds the Settings grid (and the open text boxes, e.g. Lyrics). */
  renderSettings() {
    const e = this.el, s = this.state, wf = this.wf;
    const c = wf?.ok ? wf.controls : null;
    const ps = wf?.ok ? wf.ai?.params || {} : {};
    const vals = this.paramValues();
    for (const el of [e.params, e.paramsOpen]) { closeDropdownIn(el); el.replaceChildren(); } // an open list would write to a button that is gone
    let group = null;
    const add = (el, p) => {
      if (p?.group && p.group !== group) { group = p.group; e.params.append(h('div.sg-h', {}, p.group)); }
      e.params.append(el);
    };
    // Steps of an imported workflow (detected sampler steps).
    if (c?.steps.length && !ps.steps) {
      const v = s.steps[wf.id] ?? c.defaults.steps ?? 4;
      add(this.#stepper({ label: 'Steps', info: infoFor('steps'), min: 1, max: 200, step: 1, value: v, id: 'steps', onChange: (n) => { s.steps[wf.id] = n; this.save(); } }));
    }
    for (const [key, p] of Object.entries(ps)) {
      const active = paramActive(p, vals, ps);
      const el = this.#paramControl(key, p, vals);
      el.classList.toggle('is-off', !active);
      el.querySelectorAll('input, select, textarea, button:not(.info-btn)').forEach((x) => { x.disabled = !active; }); // (i) stays: it explains why it is off
      if (p.open) { e.paramsOpen.append(el); continue; }
      add(el, p);
    }
    // Generic "#expose" controls of imported workflows.
    for (const x of c?.expose || []) {
      const key = `${x.node}.${x.input}`;
      const val = s.expose[wf.id]?.[key] ?? x.value;
      const set = (v) => { (s.expose[wf.id] ||= {})[key] = v; this.save(); };
      let el;
      const info = infoFor('expose', { input: x.input, label: x.label });
      if (x.type === 'boolean') el = this.#seg({ label: x.label, info, options: [false, true], labels: { false: 'Off', true: 'On' }, value: !!val, onChange: set });
      // Batch 43: a decimal setting (0.75, 3.5) keeps its decimals (int: false), whole numbers stay whole.
      else if (x.type === 'number') { const whole = Number.isInteger(Number(x.value)) && Number.isInteger(Number(val)); el = this.#stepper({ label: x.label, info, min: -1e9, max: 1e9, step: whole ? 1 : 0.01, value: val, onChange: set, int: whole }); }
      else el = h('label.ctl.span2', {}, this.#label(x.label, undefined, info), h('input', { type: 'text', value: val, 'aria-label': x.label, oninput: (ev) => set(ev.target.value) }));
      add(el);
    }
    this.#paintRuns();
    e.settings.hidden = !e.params.children.length;
    e.paramsOpen.hidden = !e.paramsOpen.children.length;
  }

  #label(text, readout, info) {
    return h('span.label', {}, h('span', {}, text), infoButton(text, info), readout === undefined ? null : h('span.val', {}, readout));
  }

  #paramControl(key, p, vals) {
    const v = vals[key];
    const onChange = (nv) => this.setParam(key, nv);
    const kind = controlFor(p);
    const info = infoFor(key, { param: p, manifest: this.wf?.ai });
    let el;
    if (kind === 'text') {
      const ta = h('textarea', { rows: 3, dataset: { param: key }, oninput: (ev) => onChange(ev.target.value) }, String(v ?? ''));
      el = h('label.ctl.span2', {}, this.#label(p.label, undefined, info), ta);
      if (p.open) el.classList.add('field');
    } else if (kind === 'seg' && p.type === 'enum') {
      el = this.#seg({ label: p.label, info, options: p.options, labels: p.labels, value: v, onChange, param: key });
    } else if (kind === 'select' && p.type === 'enum') {
      el = this.#select({ label: p.label, info, options: p.options, labels: p.labels, value: v, onChange, param: key });
    } else if (kind === 'stepper') {
      const r = paramRange(p, vals);
      el = this.#stepper({ label: p.label, info, min: r.min, max: r.max, step: p.step || 1, value: v, onChange, param: key, id: key === 'steps' ? 'steps' : undefined, int: p.type === 'int' });
    } else {
      const r = paramRange(p, vals);
      el = this.#slider({ label: p.label, info, min: r.min, max: r.max, step: p.step || (p.type === 'int' ? 1 : 0.05), value: v, onChange, param: key, fmt: (x) => formatParam(p, x, this.paramValues()) });
    }
    if (p.span2) el.classList.add('span2');
    el.dataset.key = key;
    return el;
  }

  #stepper({ label, info, min, max, step = 1, value, onChange, param, id, int = true }) {
    const dec = decimals(step);
    const clamp = (n) => {
      let x = Math.min(max, Math.max(min, Number.isFinite(n) ? n : min));
      x = Math.round((x - min) / step) * step + min;
      if (x > max + 1e-9) x -= step; // Batch 43: a max off the step grid must not round past it
      return Number(x.toFixed(int ? 0 : dec));
    };
    const input = h('input.num', { type: 'number', min, max, step, value: Number(value).toFixed(int ? 0 : dec), inputmode: int ? 'numeric' : 'decimal', 'aria-label': label });
    if (id) input.id = id;
    if (param) input.dataset.param = param;
    const set = (n) => { const x = clamp(n); input.value = x.toFixed(int ? 0 : dec); onChange(x); };
    input.addEventListener('change', () => set(Number(input.value)));
    input.addEventListener('input', () => { const n = Number(input.value); if (Number.isFinite(n) && n >= min && n <= max) onChange(n); });
    const btn = (icon, d, aria) => h('button.btn.icon', { type: 'button', 'aria-label': aria, onclick: () => set(Number(input.value) + d) }, h(`i.i.${icon}`));
    return h('div.ctl', {}, this.#label(label, undefined, info), h('div.stepper.fill', {}, btn('i-minus', -step, 'Less'), input, btn('i-plus', step, 'More')));
  }

  #slider({ label, info, min, max, step, value, onChange, param, fmt }) {
    const out = h('span.val', {}, fmt(value));
    const input = h('input.sl', { type: 'range', min, max, step, value, 'aria-label': label });
    if (param) input.dataset.param = param;
    const paint = () => { input.style.setProperty('--p', pct(Number(input.value), min, max)); out.textContent = fmt(Number(input.value)); };
    input.addEventListener('input', () => { paint(); onChange(Number(input.value)); });
    paint();
    return h('div.ctl', {}, h('span.label', {}, h('span', {}, label), infoButton(label, info), out), h('div.slider-box', {}, input));
  }

  #select({ label, info, options, labels = {}, value, onChange, param }) {
    // Batch 15: the app's own dropdown (ui/dropdown.js), not the phone's menu; stays open after a pick.
    const sel = dropdown({ options: options.map((o) => [String(o), labels[String(o)] ?? String(o).replace(/\.(safetensors|pth|gguf)$/, '')]), value: String(value), label,
      onChange: (v) => onChange(options.find((o) => String(o) === v) ?? v) });
    if (param) sel.dataset.param = param;
    return h('div.ctl', {}, this.#label(label, undefined, info), sel);
  }

  #seg({ label, info, options, labels = {}, value, onChange, param }) {
    const seg = h('div.seg.text', { role: 'radiogroup', 'aria-label': label });
    if (param) seg.dataset.param = param;
    const paint = (v) => { for (const b of seg.children) { const on = b.dataset.value === String(v); b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); } };
    for (const o of options) {
      seg.append(h('button', { type: 'button', role: 'radio', dataset: { value: String(o) }, onclick: () => { paint(o); onChange(o); } }, labels[String(o)] ?? String(o)));
    }
    paint(value);
    return h('div.ctl', {}, this.#label(label, undefined, info), seg);
  }

  /** Values the user chose, for this preset. */
  values() {
    const s = this.state, c = this.wf?.controls;
    return {
      songName: makesSongs(this.wf) ? cleanTitle(s.songName) : '', // COMFY-625
      prompt: s.prompt, negative: c?.negative.length && s.negOn ? s.negative : (c?.negative.length ? '' : undefined),
      batch: this.seedMatters() ? Math.min(s.batch, this.maxBatch()) : 1, aspect: s.aspect, res: this.usesResolution() ? this.res() : undefined, seedMode: s.seedMode, seed: s.seed,
      strength: c?.strength.length ? Number(this.el.strength.value) : undefined,
      steps: c?.steps.length && !this.wf?.ai?.params?.steps ? Number(this.state.steps[this.wf.id] ?? c.defaults.steps ?? 4) : undefined,
      expose: s.expose[this.wf?.id] || {},
      params: this.wf?.ai ? this.paramValues() : {},
    };
  }

  /** "Reuse" from the viewer: same prompt, locked to the same seed. */
  reuse(meta, opts = {}) {
    const s = this.state;
    if (meta.prompt !== undefined) s.prompt = meta.prompt;
    if (!opts.keepRandom) s.songName = meta.title || '';
    // Batch 42: no negative in the old picture -> no negative now (it used to keep the current one).
    if (meta.negative) { s.negative = meta.negative; s.negOn = true; } else { s.negative = ''; s.negOn = false; }
    if (meta.seed !== undefined && meta.seed !== null && !opts.keepRandom && Number.isFinite(Number(meta.seed))) { s.seed = clampSeed(meta.seed); s.seedMode = 'locked'; }
    // Results from before these were kept: worked out from the size.
    const sized = !meta.aspect && meta.width > 0 && meta.height > 0, res = meta.res || (sized && resOf(meta.width, meta.height));
    if (meta.aspect || sized) s.aspect = meta.aspect ? aspectKey(parseAspect(meta.aspect)) : aspectOf(meta.width, meta.height);
    if (res) s.res = normRes(res);
    if (meta.strength !== undefined && meta.strength !== null) s.strength = meta.strength;
    if (meta.params && this.wf && meta.workflow === this.wf.id) s.params[this.wf.id] = { ...meta.params };
    // Batch 43: the steps it was made with (imported / PC presets keep steps outside params).
    const st = Math.round(Number(meta.steps));
    if (this.wf?.controls?.steps?.length && !this.wf.ai?.params?.steps && Number.isFinite(st) && st >= 1 && (!meta.workflow || meta.workflow === this.wf.id)) s.steps[this.wf.id] = Math.min(200, st);
    this.#paint(); this.save();
    if (this.wf) this.setWorkflow(this.wf);
  }

  setSongName(text) { this.state.songName = text || ''; this.el.songName.value = this.state.songName; this.save(); }
  setPrompt(text) { this.state.prompt = text; this.#paint(); this.save(); }

  /**
   * Batch 16: what Claude changed (already checked on the PC). changes: { prompt,
   * negative, aspect, res, batch, seed: number | 'random' }; settings: { key: value }
   * for the current preset. -> the keys that really changed.
   */
  applyChanges(changes = {}, settings = null) {
    const s = this.state, done = [];
    const set = (k, v) => { if (JSON.stringify(s[k]) !== JSON.stringify(v)) { s[k] = v; return true; } return false; };
    if (changes.prompt !== undefined && set('prompt', changes.prompt)) done.push('prompt');
    if (changes.negative !== undefined) { const a = set('negative', changes.negative), b = set('negOn', !!changes.negative); if (a || b) done.push('negative'); }
    if (changes.aspect !== undefined && set('aspect', aspectKey(parseAspect(changes.aspect)))) done.push('aspect');
    if (changes.res !== undefined && set('res', normRes(changes.res))) done.push('res');
    if (changes.batch !== undefined && set('batch', Math.max(1, Math.min(this.maxBatch(), Number(changes.batch) || 1)))) done.push('batch');
    if (changes.seed !== undefined) {
      const before = `${s.seedMode}:${s.seed}`;
      // Batch 43: a seed that is not a number is ignored; a number is clamped like the Seed box.
      if (changes.seed === 'random') s.seedMode = 'random'; else if (changes.seed !== null && changes.seed !== '' && Number.isFinite(Number(changes.seed))) { s.seed = clampSeed(changes.seed); s.seedMode = 'locked'; }
      if (`${s.seedMode}:${s.seed}` !== before) done.push('seed');
    }
    if (settings && this.wf?.ai) {
      const bag = (s.params[this.wf.id] ||= {});
      const cur = this.paramValues();
      for (const [k, v] of Object.entries(settings)) if (k in this.wf.ai.params && cur[k] !== v) { bag[k] = v; done.push(`param:${k}`); }
    }
    this.#paint(); this.save();
    if (this.wf) this.setWorkflow(this.wf);
    return done;
  }

  /** Batch 13 (Edit a batch job): how many runs, and a copy of / back to the whole form state. */
  setBatch(n) { this.state.batch = Math.max(1, Math.min(this.maxBatch(), Number(n) || 1)); this.el.batch.value = this.state.batch; this.#paint(); this.save(); }
  /** Batch 42: the +/- / box handlers: same clamp, no full repaint. */
  #stepBatch(n) { this.state.batch = Math.max(1, Math.min(this.maxBatch(), n || 1)); this.el.batch.value = this.state.batch; this.save(); }
  snapshot() { return JSON.parse(JSON.stringify(this.state)); }
  restore(state) {
    if (!state) return;
    // Batch 42: copy INTO the one state object (handlers and values() must never see two).
    const next = JSON.parse(JSON.stringify(state));
    for (const k of Object.keys(this.state)) delete this.state[k];
    Object.assign(this.state, next);
    this.#paint(); this.save(); if (this.wf) this.setWorkflow(this.wf); }

  /** Seed = number locks it, undefined = random (batch jobs loaded into the form). */
  setSeed(seed) {
    if (seed === undefined || seed === null) this.state.seedMode = 'random';
    else if (Number.isFinite(Number(seed))) { this.state.seed = clampSeed(seed); this.state.seedMode = 'locked'; } // Batch 43: clamped
    this.#paint(); this.save();
  }
}
