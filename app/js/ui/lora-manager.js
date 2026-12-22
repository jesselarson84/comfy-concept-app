// lora-manager.js - batch 31: the LoRA Manager (the puzzle button in the top bar).
// -----------------------------------------------------------------------------
// A top bar toggle like Files and the node view: it fills the area under the top bar;
// the button again or Back returns. Three tabs:
//   Library  every LoRA ComfyUI can see: model, trigger word, size, date, Wan pairs
//            once, checkpoints. Select + Delete (its training goes too), + Add (a
//            .safetensors file), tap = details: settings, preview pictures by step,
//            checkpoints with "Keep this one".
//   Train    batch 29/30's flow (pictures, name, kind, base model, captions; batch 36: Qwen,
//            one caption style for the set, Caption all with Qwen + a redo per caption)
//            plus a collapsed Advanced section and the preview prompts; ends with
//            "Add to queue" or "Start now".
//   Queue    the overnight queue on the PC (server/trainer.js): a start time, Start
//            now, every job's state, step and time left, failures with the last log
//            lines; remove, reorder, stop.
// Without AI Toolkit on the PC the Train tab falls back to ComfyUI's own training node
// (Z-Image only, one at a time, no queue, no Advanced / previews), as before.
// The floating Claude button knows this screen (screen()) and may fill in the preview
// prompts (setSamplePrompts); it never starts anything.
// -----------------------------------------------------------------------------
import { h, sheetHead } from './dom.js';
import { dropdown } from './dropdown.js';
import { openLayer, whenIdle } from './layers.js';
import { viewUrl } from '../comfy-client.js';
import { askQwen } from '../api.js';
import { confirmDialog } from './history-view.js';
import { LoraBuilder } from './lora-builder.js';
import { loraInfoButton, loraCard } from './lora-info-card.js';
import {
  TRAINABLE, FAMILIES, RESOLUTIONS, SETTING_LIMITS, slugify, comfySteps, trainMinutes, durationText, trainingGraph,
  defaultSettings, cleanSettings, samplePromptTemplates, cleanPrompts, jobMinutes, sampleCost, fmtSize, trainingChecklist,
  defaultTrigger, cleanTrigger, cleanClassWord, triggerAdvice, useLine, aboutOf, KLEIN_LICENSE,
  displayName, loraType, foldOlder, filterLibrary, sections,
} from '../lib/loras.js';

const MIN = 15, MAX = 30;
const STATE_TEXT = { waiting: 'Waiting', starting: 'Loading the model', training: 'Training', done: 'Done', error: 'Failed', stopped: 'Stopped', interrupted: 'Interrupted' };

/** Batch 35: a 64-bit average hash of a picture (16 hex digits), to spot near copies. */
export async function pictureHash(file) {
  const bmp = await createImageBitmap(file);
  const c = document.createElement('canvas'); c.width = 8; c.height = 8;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0, 8, 8);
  const px = g.getImageData(0, 0, 8, 8).data;
  const lum = [];
  for (let i = 0; i < 64; i++) lum.push(px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114);
  const avg = lum.reduce((a, b) => a + b, 0) / 64;
  let hex = '';
  for (let i = 0; i < 64; i += 4) hex += ((lum[i] > avg) << 3 | (lum[i + 1] > avg) << 2 | (lum[i + 2] > avg) << 1 | (lum[i + 3] > avg)).toString(16);
  return hex;
}

/** A picture scaled so its long side is at most px (and a multiple of 16), as a PNG blob. */
export async function shrink(file, px = 512, type = 'image/png') {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, px / Math.max(bmp.width, bmp.height));
  const w = Math.max(16, Math.round(bmp.width * s / 16) * 16), hgt = Math.max(16, Math.round(bmp.height * s / 16) * 16);
  const c = document.createElement('canvas'); c.width = w; c.height = hgt;
  c.getContext('2d').drawImage(bmp, 0, 0, w, hgt);
  return new Promise((res) => c.toBlob(res, type, 0.85));
}

async function upload(blob, name, subfolder) {
  const fd = new FormData();
  fd.append('image', blob, name); fd.append('type', 'input'); fd.append('subfolder', subfolder); fd.append('overwrite', 'true');
  const r = await fetch('/comfy/upload/image', { method: 'POST', body: fd });
  if (!r.ok) throw new Error(`Upload failed (${r.status})`);
  return r.json();
}

async function req(method, url, body) {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || `The PC answered ${r.status}`), { status: r.status }); // Batch 42: callers can tell a 404 from a network error
  return d;
}

const clock = (ms) => (ms ? new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
const day = (ms) => (ms ? new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '');
const when = (ms) => { if (!ms) return ''; const d = new Date(ms), t = new Date(); return d.toDateString() === t.toDateString() ? clock(ms) : `${day(ms)}, ${clock(ms)}`; };
const mins = (a, b) => durationText(Math.max(1, Math.round((b - a) / 60000)));

/** The next time the clock shows hh:mm (tonight, or tomorrow if that has passed). */
export function nextAt(hhmm, now = new Date()) {
  const [hh, mm] = String(hhmm || '23:00').split(':').map(Number);
  const d = new Date(now); d.setHours(hh || 0, mm || 0, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export class LoraManager {
  /**
   * @param o.host, o.button   the section under the top bar and the top bar toggle
   * @param o.toast(msg, ms)
   * @param o.onChange(on)     main hides the picker / repaints
   * @param o.onLorasChanged() the picker under the prompt reloads its list
   * @param o.claudeOn()       Use Claude is on (the hint on the Train tab)
   */
  constructor({ host, button, toast, onChange, onLorasChanged, claudeOn, fromComfy, generate, queue, comfy, pickProject, projectName, openPictures } = {}) {
    Object.assign(this, { host, button, toast: toast || (() => {}), onChange, onLorasChanged, claudeOn: claudeOn || (() => false), fromComfy });
    // batch 41: the guided builder (Build tab); makes its pictures through main.js's generate()
    this.builder = new LoraBuilder({ m: this, req, shrink, upload, generate: generate || (async () => { throw new Error('Making pictures is not available here'); }), queue, comfy, fromComfy, pickProject, projectName, openPictures });
    this.tab = 'library';
    this.toolkit = null;           // AI Toolkit on the PC (null = not asked yet)
    this.lib = null;               // last /api/loras
    this.queue = null;             // last /api/train/queue
    this.selected = new Set();     // Library keys
    this.selecting = false;
    this.logOpen = new Set();      // item 175: job ids whose log is open (survives a redraw)
    this.detail = null;            // a Library key
    this.q = '';                   // batch 45: Library search
    this.chip = 'all';             // batch 45: Library chip: all | fav | mine | other | a model
    this.collapsed = new Set();    // batch 45: Library sections folded shut
    this.olderOpen = new Set();    // batch 45: Library keys whose older versions are showing
    this.draft = this.newDraft();
    this.tabsEl = h('div.lm-tabs', { role: 'tablist' });
    this.body = h('div.lm-body');
    this.root = h('div.lora-manager', { hidden: true }, h('div.lm-top', {}, h('h2', {}, 'LoRAs'), this.tabsEl), this.body);
    this.host.append(this.root);
    window.addEventListener('popstate', () => {
      if (this.root.hidden) return;
      if (!history.state?.loras) { this.close(true); return; }
      if (this.detail && !history.state?.loraDetail) { this.detail = null; this.paint(); }
    });
  }

  get on() { return !this.root.hidden; }

  /** @param o.tab  'library' | 'train' | 'queue'; o.replace: take over the current Back entry; o.family: Train tab's base model */
  async open({ tab, replace = false, family } = {}) {
    if (tab) this.tab = tab;
    // Batch 43: back on Build (also when it was the last tab): its Back entry, and pictures that waited go out
    const build = (tab || this.tab) === 'build';
    if (!build) this.builder.detach();
    if (family && TRAINABLE[family] && this.draft.step === 'setup' && !this.draft.files.length) this.draft.family = family;
    if (this.root.hidden) {
      if (replace) history.replaceState({ history: true, loras: true }, ''); else history.pushState({ history: true, loras: true }, '');
      this.#paintOn(true);
    }
    if (build) { this.builder.attach(); this.builder.refresh(); }
    this.paint();
    await this.refresh();
  }

  close(fromPop) {
    if (this.root.hidden) return;
    clearInterval(this.timer); this.timer = null;
    this.builder.stop();
    this.builder.detach(); // Batch 43: an open build's Back entry left behind ate the next Back
    this.detail = null;
    this.endSelect();
    this.#paintOn(false);
    if (this.capLayer) { const l = this.capLayer; this.capLayer = null; l.release(); }
    if (!fromPop) whenIdle(() => { if (history.state?.loras) history.go(history.state?.loraDetail ? -2 : -1); });
  }

  #paintOn(on) {
    this.root.hidden = !on;
    this.host.hidden = !on;
    document.body.classList.toggle('lora-on', on);
    this.button?.setAttribute('aria-pressed', String(on));
    this.button?.classList.toggle('on', on);
    clearInterval(this.timer); this.timer = null;
    // item 175: redraw only when the queue changed and nothing is being typed in (open logs and the start time survive)
    if (on) this.timer = setInterval(() => {
      if (document.hidden || (this.tab !== 'queue' && this.tab !== 'build')) return;
      const a = document.activeElement;
      if (this.tab === 'build') { if (this.builder.p?.step === 'training' && !(a && this.body.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) this.loadQueue().then(() => { if (this.tab === 'build') this.paint(); }); return; }
      if (a && this.body.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
      this.loadQueue().then(() => { if (this.tab === 'queue' && JSON.stringify({ ...this.queue, now: 0 }) !== this._qsig) this.paint(); });
    }, 4000);
    this.onChange?.(on);
  }

  async refresh() {
    await Promise.all([this.loadLibrary(), this.loadQueue()]);
    this.paint();
  }

  async loadLibrary() {
    try { this.lib = await req('GET', '/api/loras'); this.libError = ''; } catch (e) { this.libError = e.message; }
  }

  async loadQueue() {
    try { this.queue = await req('GET', '/api/train/queue'); this.toolkit = !!this.queue.available; } catch { this.queue = null; } // Batch 43: a network blip keeps the last known toolkit
  }

  setTab(t) {
    if (t !== 'build') this.builder.detach(); else this.builder.attach(); // Batch 43: the build's Back entry only while it shows
    this.tab = t; this.detail = null; this.endSelect(); this.paint(); this.root.scrollTop = 0; if (t === 'queue') this.loadQueue().then(() => this.paint()); if (t === 'build') Promise.all([this.loadQueue(), this.builder.refresh()]).then(() => this.paint()); }

  /** Batch 42: true when the Train tab already holds the user's work (pictures, captions, a name). */
  draftInUse() { const d = this.draft; return !!(d && (d.files.length || d.items.length || (d.name || '').trim() || (d.trigIn || '').trim() || d.step !== 'setup')); }
  /** Batch 42: ask before the builder replaces a Train draft that has work in it. -> false if the user keeps their draft. */
  async confirmReplaceDraft() {
    // Batch 43: a running ComfyUI-node training or caption run lives in the draft: replacing it lost track of it.
    const d = this.draft;
    if (d?.step === 'comfy-training' || this.comfyRun) { this.toast('A LoRA is training in the Train tab: wait for it or stop it first', 6000); return false; }
    if (d?.busy) { this.toast('Captions are being written in the Train tab: wait for them first', 6000); return false; }
    if (!this.draftInUse()) return true;
    return confirmDialog('The Train tab already has a LoRA set up (pictures, captions or a name). Replace it with this build? The old setup is lost.', 'Replace');
  }

  /** Batch 41: the builder hands its kept pictures to the Train tab (nothing starts there until the user taps). */
  startTrainFrom({ files, name, trigger, classWord, kind, about, family, steps, buildId }) {
    const d = this.draft = this.newDraft();
    Object.assign(d, { name, trigIn: trigger || '', classWord: classWord || '', kind: kind === 'style' ? 'style' : 'character', about: kind === 'style' ? aboutOf(about) : '', family: TRAINABLE[family] ? family : 'zimage' });
    d.files = files.slice(0, MAX);
    d.buildId = buildId || null; // the build hears under which name, model and trigger word it was queued (#queueJob)
    if (steps) { d.settings = { steps }; d.touched = { steps: true }; }
    this.setTab('train');
  }

  /** Item 174: remember the scroll position and the focused field (and its caret) across a redraw. */
  snapshot() {
    // Keyboard sweep: the scroller is .lora-manager (this.root); .lm-body is only a grid, so its scrollTop was always 0.
    const b = this.body, sc = this.root, top = sc.scrollTop, a = document.activeElement;
    let key = null, sel = null;
    if (a && b.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) {
      key = { tag: a.tagName.toLowerCase(), label: a.getAttribute('aria-label'), k: a.dataset?.key, i: a.dataset?.i, type: a.type };
      try { sel = [a.selectionStart, a.selectionEnd]; } catch { /* not a text field */ }
    }
    return () => {
      sc.scrollTop = top;
      if (!key) return;
      const q = [...b.querySelectorAll(key.tag)].find((x) => x.getAttribute('aria-label') === key.label && x.dataset?.key === key.k && x.dataset?.i === key.i && x.type === key.type);
      if (!q) return;
      q.focus({ preventScroll: true });
      try { if (sel && sel[0] != null) q.setSelectionRange(sel[0], sel[1]); } catch { /* number inputs have no caret */ }
      sc.scrollTop = top;
    };
  }

  paint() {
    if (this.root.hidden) return;
    const keep = this.snapshot();
    this.#paint();
    keep();
  }

  #paint() {
    if (this.root.hidden) return;
    // batch 40 (item 176): Back on the captions step goes to set-up, not out of the LoRA screen
    const wantCap = this.tab === 'train' && this.draft.step === 'captions';
    if (wantCap && !this.capLayer) this.capLayer = openLayer(() => { this.capLayer = null; this.draft.step = 'setup'; this.paint(); }, { escape: false });
    else if (!wantCap && this.capLayer) { const l = this.capLayer; this.capLayer = null; l.release(); }
    const n = (this.queue?.jobs || []).filter((j) => j.state === 'waiting' || j.running).length;
    const tab = (k, label) => h(`button.lm-tab${this.tab === k ? '.on' : ''}`, { type: 'button', role: 'tab', 'aria-selected': String(this.tab === k), dataset: { tab: k }, onclick: () => this.setTab(k) }, label);
    this.tabsEl.replaceChildren(tab('library', 'Library'), tab('build', 'Build'), tab('train', 'Train'), tab('queue', n ? `Queue (${n})` : 'Queue'));
    // batch 50: inside a build the Library/Build/Train/Queue strip is hidden (the back arrow returns to the builds)
    this.tabsEl.hidden = this.tab === 'build' && this.builder.view !== 'list';
    if (this.tab === 'library') this.body.replaceChildren(...(this.detail ? this.paintDetail() : this.paintLibrary()).filter(Boolean));
    // Batch 43: DOM replaceChildren writes a null as the word "null" (h() drops them, the DOM does not)
    else if (this.tab === 'queue') this.body.replaceChildren(...this.paintQueue().filter(Boolean));
    else if (this.tab === 'build') this.body.replaceChildren(...this.builder.paint().filter(Boolean));
    else this.paintTrain();
  }

  // ---- Library ------------------------------------------------------------------
  entries() { return this.lib?.loras || []; }

  endSelect() { this.selecting = false; this.selected.clear(); }

  /** rest = true: only what sits under the search bar (typing in the search box redraws that, never the box itself). */
  paintLibrary(rest = false) { const a = this.paintLibraryAll(rest); return rest ? a.slice(1) : a; }
  paintLibraryAll(rest) {
    const list = this.entries();
    const head = rest ? null : this.selecting
      ? h('div.lm-bar.sel', {},
        h('button.icon-btn', { type: 'button', 'aria-label': 'Cancel selection', dataset: { act: 'lm-cancel-sel' }, onclick: () => { this.endSelect(); this.paint(); } }, h('i.i.i-x')),
        h('span.lm-count', {}, `${this.selected.size} selected`), h('span.spacer'),
        h('button.btn.danger', { type: 'button', dataset: { act: 'lm-delete' }, disabled: !this.selected.size, onclick: () => this.deleteSelected() }, h('i.i.i-trash-2'), 'Delete'))
      : h('div.lm-bar', {},
        h('label.lm-search', {}, h('i.i.i-search', { 'aria-hidden': 'true' }),
          h('input', { type: 'search', placeholder: 'Search LoRAs', 'aria-label': 'Search LoRAs', dataset: { key: 'lm-q' }, value: this.q,
            // Keyboard sweep: typing redraws only the list under the bar. Rebuilding the page replaced this very box on every key,
            // which made the Android keyboard flicker and broke autocorrect.
            oninput: (ev) => {
              this.q = ev.target.value;
              const bar = this.body.firstElementChild;
              if (this.tab !== 'library' || this.detail || !bar?.contains(ev.target)) { this.paint(); return; }
              while (bar.nextSibling) bar.nextSibling.remove();
              bar.after(...this.paintLibrary(true).filter(Boolean));
            } })),
        list.length ? h('button.btn', { type: 'button', dataset: { act: 'lm-select' }, onclick: () => { this.selecting = true; this.paint(); } }, 'Select') : null,
        h('button.btn', { type: 'button', dataset: { act: 'lm-add' }, onclick: () => this.openImport() }, h('i.i.i-plus'), 'Add'));
    if (this.libError) return [head, h('p.muted.lm-empty', {}, this.libError)];
    if (!this.lib) return [head, h('p.muted.lm-empty', {}, 'Loading…')];
    if (!list.length) return [head, h('p.muted.lm-empty', {}, 'No LoRAs yet. Train one, or add a .safetensors file you already have.')];
    // chips: only the ones that have something in them
    const fams = [...new Set(list.map((e) => e.family))].filter((f) => f !== 'other' && FAMILIES[f]);
    const chips = [['all', `All ${list.length}`]];
    const favN = list.filter((e) => e.prefs?.fav).length, mineN = list.filter((e) => e.mine).length, otherN = list.filter((e) => e.family === 'other').length;
    if (favN) chips.push(['fav', `★ Favorites ${favN}`]);
    if (mineN) chips.push(['mine', `Yours ${mineN}`]);
    for (const f of Object.keys(FAMILIES)) if (fams.includes(f)) chips.push([f, FAMILIES[f]]);
    if (otherN) chips.push(['other', `Other ${otherN}`]);
    if (!chips.some(([k]) => k === this.chip)) this.chip = 'all';
    const chipRow = h('div.lm-chips', { role: 'group', 'aria-label': 'Filter' }, ...chips.map(([k, label]) =>
      h(`button.lm-chip${this.chip === k ? '.on' : ''}`, { type: 'button', dataset: { chip: k }, 'aria-pressed': String(this.chip === k), onclick: () => { this.chip = k; this.paint(); } }, label)));
    const shown = foldOlder(filterLibrary(list, { q: this.q, chip: this.chip }));
    const out = [head, chipRow];
    if (!shown.length) return [...out, h('p.muted.lm-empty', {}, this.q ? `No LoRA matches "${this.q}".` : 'Nothing here.')];
    const narrowed = !!this.q.trim() || this.chip !== 'all';
    for (const sec of sections(shown, { showFavs: !narrowed })) {
      const shut = this.collapsed.has(sec.id) && !this.q.trim();
      const n = sec.id === 'fav' ? sec.items.length : sec.items.reduce((a, e) => a + 1 + e.older.length, 0);
      out.push(h('div.lm-sec', { dataset: { sec: sec.id } },
        h('button.lm-sec-h', { type: 'button', 'aria-expanded': String(!shut), onclick: () => { if (shut) this.collapsed.delete(sec.id); else this.collapsed.add(sec.id); this.paint(); } },
          h(`i.i.i-chevron-${shut ? 'right' : 'down'}`, { 'aria-hidden': 'true' }), h('b', {}, sec.id === 'fav' ? '★ Favorites' : sec.title), h('small', {}, String(n))),
        shut ? null : h('div.lm-list', {}, ...sec.items.flatMap((e) => this.rowWithOlder(e)))));
    }
    return out;
  }

  /** A row, and under it (batch 45) a fold for the older tries with the same trigger word. */
  rowWithOlder(e) {
    const rows = [this.row(e)];
    if (!e.older?.length) return rows;
    const open = this.olderOpen.has(e.key), n = e.older.length;
    rows.push(h('button.lm-fold', { type: 'button', dataset: { fold: e.key }, 'aria-expanded': String(open), onclick: () => { if (open) this.olderOpen.delete(e.key); else this.olderOpen.add(e.key); this.paint(); } },
      h('i.i.i-layers', { 'aria-hidden': 'true' }),
      h('span', {}, h('b', {}, `${n} older “${e.trigger}” ${n === 1 ? 'version' : 'versions'}`), h('br'), 'Same trigger word, so probably earlier tries.')));
    if (open) {
      rows.push(...e.older.map((o) => this.row(o)));
      rows.push(h('button.btn.danger.lm-del', { type: 'button', dataset: { act: 'lm-delete-older' }, onclick: () => this.deleteKeys(e.older.map((o) => o.key)) }, h('i.i.i-trash-2'), `Keep the newest, delete the ${n} older`));
    }
    return rows;
  }

  row(e) {
    const on = this.selected.has(e.key);
    const name = displayName(e), type = loraType(e);
    const thumb = e.samples?.length ? h('img.lm-thumb', { src: e.samples[e.samples.length - 1].url, alt: '', loading: 'lazy' }) : null; // batch 45: no first-letter box, only a real preview picture
    const bits = [e.familyName, e.trigger ? `“${e.trigger}”` : (e.mine ? 'trigger unknown' : null), e.size ? fmtSize(e.size) : null, e.date ? day(e.date) : null].filter(Boolean);
    const fav = !!e.prefs?.fav;
    const star = this.selecting ? null : h(`span.lm-star${fav ? '.on' : ''}`, { role: 'button', tabindex: '0', 'aria-label': fav ? 'Remove from Favorites' : 'Add to Favorites', dataset: { act: 'lm-fav' },
      onclick: (ev) => { ev.stopPropagation(); this.setFav(e, !fav); },
      onkeydown: (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); this.setFav(e, !fav); } } }, h(`i.i.i-star${fav ? '-fill' : ''}`));
    return h(`button.lm-row${on ? '.on' : ''}`, { type: 'button', dataset: { key: e.key }, 'aria-pressed': this.selecting ? String(on) : undefined,
      onclick: () => {
        if (this.selecting) { if (on) this.selected.delete(e.key); else this.selected.add(e.key); this.paint(); return; }
        this.openDetail(e.key);
      } },
    this.selecting ? h('span.lm-check', { 'aria-hidden': 'true' }, on ? h('i.i.i-check') : null) : null,
    thumb,
    h('span.lm-text', {}, h('span.lm-name', {}, name),
      h('span.lm-meta', {}, bits.join(' · ')),
      h('span.lm-tags', {}, type ? h('span.lm-tag', {}, type) : null, e.pair ? h('span.lm-tag', {}, 'Wan pair') : null, e.checkpoints?.length ? h('span.lm-tag', {}, `${e.checkpoints.length} checkpoint${e.checkpoints.length === 1 ? '' : 's'}`) : null,
        e.training ? h('span.lm-tag.hot', {}, 'In the queue') : null, e.meta?.source === 'imported' ? h('span.lm-tag', {}, 'Added') : e.mine ? h('span.lm-tag', {}, 'Yours') : null,
        e.prefs?.note ? h('span.lm-tag.warn', {}, e.prefs.note) : null)),
    this.selecting ? null : loraInfoButton(e, name),
    star,
    null);
  }

  /** Batch 45: star / display name / note, kept by the app server (the LoRA file is never touched). */
  async savePrefs(e, patch, okText = null) {
    try { const r = await req('POST', '/api/loras/prefs', { key: e.key, ...patch }); e.prefs = r.prefs || null; if (okText) this.toast(okText); }
    catch (x) { this.toast(x.message, 6000); }
    await this.loadLibrary(); this.paint();
  }
  setFav(e, on) { return this.savePrefs(e, { fav: on }); }

  openDetail(key) {
    this.detail = key;
    history.pushState({ history: true, loras: true, loraDetail: true }, '');
    this.paint();
    this.root.scrollTop = 0;
  }

  closeDetail() { if (history.state?.loraDetail) history.back(); else { this.detail = null; this.paint(); } }

  paintDetail() {
    const e = this.entries().find((x) => x.key === this.detail);
    const back = h('div.lm-bar', {}, h('button.icon-btn', { type: 'button', 'aria-label': 'Back', dataset: { act: 'lm-back' }, onclick: () => this.closeDetail() }, h('i.i.i-chevron-left')), h('b.lm-dname', {}, e ? displayName(e) : 'LoRA'));
    if (!e) return [back, h('p.muted.lm-empty', {}, 'This LoRA is gone.')];
    const m = e.meta || {};
    const s = m.settings || {};
    const kv = (k, v) => h('div.lm-kv', {}, h('span', {}, k), h('b', {}, v ?? 'unknown'));
    const nameIn = h('input.lt-input', { type: 'text', maxlength: '60', value: e.prefs?.label || '', placeholder: displayName({ name: e.name }), 'aria-label': 'Name shown in the list', dataset: { key: 'lm-label' } });
    const noteIn = h('input.lt-input', { type: 'text', maxlength: '200', value: e.prefs?.note || '', placeholder: 'e.g. Personal use only, not for client work', 'aria-label': 'Note', dataset: { key: 'lm-note' } });
    const mine = h('div.lm-card', {},
      h('div.lm-sub', {}, 'In the list'),
      h('label.lm-field', {}, h('span', {}, 'Name shown (the file keeps its name)'), nameIn),
      h('label.lm-field', {}, h('span', {}, 'Note (shows as a tag in the list)'), noteIn),
      h('div.lm-go2', {},
        h('button.btn', { type: 'button', dataset: { act: 'lm-fav-one' }, onclick: () => this.savePrefs(e, { fav: !e.prefs?.fav, label: nameIn.value, note: noteIn.value }) }, h(`i.i.i-star${e.prefs?.fav ? '-fill' : ''}`), e.prefs?.fav ? 'Favorite' : 'Add to Favorites'),
        h('button.btn', { type: 'button', dataset: { act: 'lm-prefs-save' }, onclick: () => this.savePrefs(e, { label: nameIn.value, note: noteIn.value }, 'Saved') }, 'Save')));
    const about = h('div.lm-card.lm-about', {}, h('div.lm-sub', {}, 'About this LoRA'), loraCard(e));
    const facts = h('div.lm-card', {},
      kv('Model', e.familyName), kv('Trigger word', e.trigger || (e.mine ? 'unknown' : 'unknown (made elsewhere)')),
      e.trigger && m.kind !== null ? kv('Use it like', useLine(e.trigger, m.classWord, m.kind, m.about).replace(/^Use it like: /, '')) : null,
      kv('What it is', m.kind === 'style' ? 'Style' : m.kind === 'character' ? 'Character / object' : null),
      kv('Size', e.size ? fmtSize(e.size) : null), kv('Date', e.date ? `${day(e.date)} ${clock(e.date)}` : null),
      kv('Files', e.files.map((f) => f.split('/').pop()).join(', ')),
      m.source === 'imported' ? kv('Source', 'Added from a file') : null);
    const settings = m.steps ? h('div.lm-card', {}, h('div.lm-sub', {}, 'Trained with'),
      kv('Steps', String(s.steps || m.steps)), kv('Pictures', m.captions ? String(m.captions) : null),
      s.rank ? kv('Rank (alpha = rank)', String(s.rank)) : null, s.learningRate ? kv('Learning rate', String(s.learningRate)) : null,
      s.resolution ? kv('Resolution', `${s.resolution} px`) : null, s.captionDropout !== undefined ? kv('Caption dropout', String(s.captionDropout)) : null,
      s.saveEvery !== undefined ? kv('Checkpoint every', s.saveEvery ? `${s.saveEvery} steps` : 'off') : null,
      s.sampleEvery !== undefined ? kv('Previews every', s.sampleEvery ? `${s.sampleEvery} steps` : 'off') : null,
      m.samplePrompts?.length ? h('div.lm-prompts', {}, h('span', {}, 'Preview prompts'), ...m.samplePrompts.map((p) => h('code', {}, p))) : null) : null;
    const bySteps = new Map();
    for (const x of e.samples || []) { if (!bySteps.has(x.step)) bySteps.set(x.step, []); bySteps.get(x.step).push(x); }
    const samples = bySteps.size ? h('div.lm-card', {}, h('div.lm-sub', {}, 'Preview pictures, by step'),
      ...[...bySteps].map(([step, xs]) => h('div.lm-step', {}, h('span.lm-step-n', {}, `Step ${step}`), h('div.lm-samples', {}, ...xs.map((x) => h('a', { href: x.url, target: '_blank', rel: 'noopener' }, h('img', { src: x.url, alt: `Step ${step}, prompt ${x.n + 1}`, loading: 'lazy' }))))))) : null;
    const cps = e.checkpoints?.length ? h('div.lm-card', {}, h('div.lm-sub', {}, 'Checkpoints (each is in the LoRA picker too)'),
      ...e.checkpoints.map((c) => h('div.lm-cp', { dataset: { step: String(c.step) } }, h('span', {}, `Step ${c.step}`, h('small.muted', {}, c.size ? ` · ${fmtSize(c.size)}` : '')),
        h('button.btn', { type: 'button', dataset: { act: 'lm-keep' }, disabled: e.training, onclick: () => this.keep(e, c.step) }, 'Keep this one'))),
      h('p.muted.lm-note', {}, 'Keep this one: it becomes the LoRA (under its main name) and the other checkpoints are deleted.')) : null;
    return [back, h('div.lm-detail', {}, about, mine, facts, settings, samples, cps,
      h('button.btn.danger.lm-del', { type: 'button', dataset: { act: 'lm-delete-one' }, disabled: e.training, onclick: () => this.deleteKeys([e.key]) }, h('i.i.i-trash-2'), 'Delete this LoRA'))];
  }

  async keep(e, step) {
    const ok = await confirmDialog(`Keep step ${step} of "${e.name}"? It replaces the final LoRA, and the other ${e.checkpoints.length - 1} checkpoint(s) are deleted.`, 'Keep');
    if (!ok) return;
    try {
      const r = await req('POST', '/api/loras/keep', { key: e.key, step });
      this.toast(r.refused?.length ? `Kept step ${step}; ${r.refused.length} not deleted: ${r.refused[0].reason}` : `Kept step ${step}`, 6000);
    } catch (x) { this.toast(x.message, 8000); }
    await this.loadLibrary(); this.paint(); this.onLorasChanged?.();
  }

  deleteSelected() { return this.deleteKeys([...this.selected]); }

  async deleteKeys(keys) {
    const list = this.entries().filter((e) => keys.includes(e.key));
    if (!list.length) return;
    const trained = list.some((e) => e.mine && e.meta?.source !== 'imported');
    const n = list.length;
    const ok = await confirmDialog(`Delete ${n === 1 ? `"${list[0].name}"` : `${n} LoRAs`} from the PC?${trained ? ' This also deletes everything from the training: the pictures and captions, the preview pictures, the job files and all checkpoints.' : ''}${list.some((e) => e.pair) ? ' A Wan pair goes as one.' : ''}`, 'Delete');
    if (!ok) return;
    try {
      const r = await req('POST', '/api/loras/delete', { keys: list.map((e) => e.key) });
      this.toast(r.refused.length ? `Deleted ${r.deleted.length}; ${r.refused.length} not deleted: ${r.refused[0].reason}` : `Deleted ${r.deleted.length}`, r.refused.length ? 8000 : 3500);
    } catch (x) { this.toast(x.message, 8000); }
    this.endSelect();
    if (this.detail && keys.includes(this.detail)) this.closeDetail();
    await this.loadLibrary(); this.paint(); this.onLorasChanged?.();
  }

  /** + Add: a .safetensors file you already have, for one model. */
  openImport() {
    const fams = Object.entries(FAMILIES).filter(([k]) => k !== 'other');
    const st = { file: null, family: 'zimage', name: '' };
    const scrim = h('div.sheet-scrim', { onclick: () => close() });
    const status = h('p.muted.lm-note');
    const name = h('input.lt-input', { placeholder: 'Name', 'aria-label': 'Name', oninput: (ev) => { st.name = ev.target.value; } });
    const pick = h('input', { type: 'file', accept: '.safetensors', hidden: true, onchange: (ev) => { st.file = ev.target.files[0] || null; if (st.file && !st.name) { st.name = st.file.name.replace(/\.safetensors$/i, ''); name.value = st.name; } fileBtn.textContent = st.file ? `${st.file.name} (${fmtSize(st.file.size)})` : 'Choose a .safetensors file'; } });
    const fileBtn = h('button.btn.lm-file', { type: 'button', dataset: { act: 'lm-choose' }, onclick: () => pick.click() }, 'Choose a .safetensors file');
    const fam = dropdown({ label: 'Model it is for', value: st.family, options: fams, onChange: (v) => { st.family = v; } });
    const go = h('button.btn.primary', { type: 'button', dataset: { act: 'lm-upload' }, onclick: () => send() }, 'Add');
    const el = h('div.sheet.lm-import', { role: 'dialog', 'aria-label': 'Add a LoRA' },
      sheetHead('Add a LoRA', () => close()),
      fileBtn, pick, h('div.lt-label', {}, 'Name'), name, h('div.lt-label', {}, 'Model it is for'), fam,
      h('p.muted.lm-note', {}, 'It goes in ComfyUI\'s output/loras/concept/<model>/ folder with the LoRAs you trained, and shows up in the picker for that model.'),
      status, go);
    let lay = null; // batch 40: Back closes this sheet only
    const close = () => { xhr?.abort(); scrim.remove(); el.remove(); const l = lay; lay = null; l?.release(); };
    let xhr = null;
    const send = (replace = false) => {
      if (!st.file) { status.textContent = 'Choose a file first.'; return; }
      if (!/\.safetensors$/i.test(st.file.name)) { status.textContent = 'Only .safetensors files.'; return; }
      go.disabled = true;
      xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/loras/import?${new URLSearchParams({ family: st.family, name: st.name || st.file.name, ...(replace ? { replace: '1' } : {}) })}`);
      xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) status.textContent = `Uploading… ${Math.round(ev.loaded / ev.total * 100)} %`; };
      xhr.onload = async () => {
        let d = {}; try { d = JSON.parse(xhr.responseText); } catch { /* empty */ }
        go.disabled = false;
        if (xhr.status === 409 && /already/.test(d.error || '') && await confirmDialog(`${d.error} Replace it?`, 'Replace')) { send(true); return; }
        if (xhr.status >= 300) { status.textContent = d.error || `The PC answered ${xhr.status}`; return; }
        close(); this.toast('LoRA added'); await this.loadLibrary(); this.paint(); this.onLorasChanged?.();
      };
      xhr.onerror = () => { go.disabled = false; status.textContent = 'Upload failed'; };
      xhr.send(st.file);
    };
    document.body.append(scrim, el);
    lay = openLayer(() => close(), { panel: el });
  }

  // ---- Train ----------------------------------------------------------------------
  newDraft() {
    return { step: 'setup', files: [], name: '', kind: 'character', about: '', family: 'zimage', items: [], trigger: '', trigIn: '', classWord: '', busy: false, undo: null, sig: null, samplePrompts: [], settings: null, touched: {}, advOpen: false, error: '' };
  }

  /** Models that can be trained now: AI Toolkit's, or only Z-Image (ComfyUI's node). */
  models() { return Object.entries(TRAINABLE).filter(([, m]) => (this.toolkit ? m.toolkit : m.unet)); }

  /** The settings shown: defaults for kind / model / pictures, with what you changed kept. */
  settingsFor() {
    const d = this.draft;
    const def = defaultSettings(d.kind, d.family, Math.max((d.step === 'setup' ? 0 : d.items.length) || d.files.length, 1)); // lora-17: in set-up the captioned set can be an older, smaller one
    const s = { ...def };
    for (const k of Object.keys(d.touched)) if (d.settings && k in d.settings) s[k] = d.settings[k];
    return cleanSettings(s, { kind: d.kind, family: d.family, pictures: d.files.length });
  }

  paintTrain() {
    const d = this.draft;
    // null = not asked yet: keep the pick. Batch 43: the pick is remembered and comes back when AI Toolkit answers again.
    if (this.toolkit === false && !TRAINABLE[d.family]?.unet) { d.wantFamily ??= d.family; d.family = 'zimage'; }
    else if (this.toolkit && d.wantFamily) { if (TRAINABLE[d.wantFamily]) d.family = d.wantFamily; d.wantFamily = undefined; }
    if (d.step === 'captions') return this.paintCaptions();
    if (d.step === 'comfy-training') return this.paintComfyTraining();
    if (d.busy) { // item 171: a run is going on: show it, never the set-up form (no second run on top)
      return this.body.replaceChildren(h('div.lm-train', {}, h('b.lm-dname', {}, `Captions: ${d.name}`), h('div.lt-prog', {}, d.progEl || h('div.lt-row', {}, 'Working…'))));
    }
    const pick = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: (e) => { this.addFiles([...e.target.files]); e.target.value = ''; } });
    const urls = d.files.map((f) => (f._url ||= URL.createObjectURL(f)));
    const trigWarn = h('p.lt-warn.lt-trigwarn', { role: 'status', hidden: true });
    const trigAdv = h('p.lt-note.lt-trigadv', { role: 'status', hidden: true });
    const useEl = h('p.lt-note.lt-useline', { dataset: { act: 'lt-useline' } });
    const trig = h('input.lt-input', { value: d.trigIn, placeholder: defaultTrigger(slugify(d.name)), 'aria-label': 'Trigger word', oninput: (e) => { d.trigIn = e.target.value; upd(); } });
    // item 198: the trigger word is editable; a clash with another LoRA's trigger word is warned about
    const upd = () => {
      trig.placeholder = defaultTrigger(slugify(d.name));
      const t = this.trigText(), slug = slugify(d.name);
      const clash = this.entries().find((e) => e.trigger && e.trigger.toLowerCase() === t.toLowerCase() && e.slug !== slug);
      const adv = triggerAdvice(t, slug); // batch 41 (item 229): a name-like or ordinary word does not bind
      trigAdv.hidden = adv.level === 'ok'; trigAdv.className = `lt-${adv.level === 'warn' ? 'warn' : 'note'} lt-trigadv`; trigAdv.textContent = adv.text;
      useEl.textContent = useLine(t, d.classWord, d.kind, d.about);
      trigWarn.hidden = !clash;
      trigWarn.textContent = clash ? `"${clash.name}" already uses the trigger word "${t}". Two LoRAs with one trigger word get mixed up: change it.` : '';
    };
    const name = h('input.lt-input', { value: d.name, placeholder: 'e.g. Keeper (my character)', 'aria-label': 'Name', oninput: (e) => { d.name = e.target.value; upd(); } });
    queueMicrotask(upd);
    const seg = (key, opts) => h('div.lt-seg', {}, ...opts.map(([v, label]) => h(`button${d[key] === v ? '.on' : ''}`, { type: 'button', dataset: { v }, onclick: () => { d[key] = v; if (key === 'kind') d.about = ''; this.paint(); } }, label)));
    const video = d.family === 'wan22' ? 'A Wan 2.2 LoRA is for the Wan 2.2 video presets; it learns from still pictures. ' : '';
    this.body.replaceChildren(h('div.lm-train', {},
      h('div.lt-label', {}, h('span', {}, 'Pictures'), h('span', {}, `${d.files.length} of ${MIN}-${MAX}`)),
      h('div.lt-grid', {}, ...urls.map((u, i) => h(`div.lt-pic.lt-tile${d.files[i]._bad ? '.lt-bad' : ''}`, { title: d.files[i]._bad ? 'The browser cannot open this picture' : undefined },
        h('img', { src: u, alt: `Picture ${i + 1}` }), h('button.lt-x', { type: 'button', 'aria-label': `Remove picture ${i + 1}`, onclick: () => this.removeFile(i) }, '×'))),
        d.files.length < MAX ? h('button.lt-add', { type: 'button', 'aria-label': 'Add pictures from this device', title: 'From this device', onclick: () => pick.click() }, '+') : null,
        // batch 32: or pick several of the app's own results
        d.files.length < MAX && this.fromComfy ? h('button.lt-add.lt-comfy', { type: 'button', dataset: { act: 'lt-from-comfy' }, 'aria-label': 'Add pictures from Comfy UI', title: 'From Comfy UI', onclick: () => this.addFromComfy() }, h('i.i.i-image', { 'aria-hidden': 'true' }), h('span', {}, 'Comfy UI')) : null), pick,
      // item 180: Android's file picker takes one picture per tap unless the first is long-pressed
      d.files.length < MAX ? h('p.lt-note.lt-hint', {}, 'Picking several from this device: in the file picker that opens, long-press the first picture, then tap the others. A single tap picks only one.') : null,
      d.undo ? h('p.lt-undo', {}, 'Picture removed.', h('button.link', { type: 'button', dataset: { act: 'lt-undo' }, onclick: () => { const u = d.undo; d.undo = null; d.files.splice(Math.min(u.index, d.files.length), 0, u.file); this.paint(); } }, 'Undo')) : null,
      h('div.lt-label', {}, 'Name'), name,
      h('div.lt-label', {}, h('span', {}, 'Trigger word'), h('span', {}, 'optional')), trig, trigWarn, trigAdv,
      d.kind === 'style' ? null : h('div.lt-label', {}, h('span', {}, 'Class word'), h('span', {}, 'what it is, e.g. robot, woman, dog')),
      d.kind === 'style' ? null : h('input.lt-input', { value: d.classWord, placeholder: 'robot', 'aria-label': 'Class word', dataset: { key: 'classWord' }, oninput: (e) => { d.classWord = e.target.value; upd(); } }),
      useEl,
      h('div.lt-label', {}, 'What it is'), seg('kind', [['character', 'Character / object'], ['style', 'Style']]),
      h('div.lt-label', {}, 'Base model'), h('div.lt-models', {}, seg('family', this.models().map(([k, m]) => [k, m.label]))),
      this.checklist(),
      this.toolkit ? this.advanced() : null,
      d.family === 'flux3' ? h('p.lt-license', { role: 'note', dataset: { act: 'lt-license' } }, KLEIN_LICENSE) : null,
      h('p.lt-note', {}, `${video}Qwen writes the captions on the PC, all in one style; you can check and edit them before training.${this.toolkit === false ? ' AI Toolkit is not set up on the PC, so ComfyUI\'s own (slow) training node trains it: one at a time, no queue.' : ''}`),
      d.error ? h('p.lt-err', { role: 'alert' }, d.error) : null,
      h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lt-captions' }, onclick: () => this.captions() }, 'Next: captions')));
  }

  /**
   * Batch 35: what a good run needs for the kind and model picked (pictures, captions,
   * base model, time and what it blocks), plus warnings when the pictures look too few
   * or too alike. Near copies are found from small picture hashes made in the browser.
   */
  checklist() {
    const d = this.draft;
    const pending = d.files.filter((f) => f._hash === undefined);
    if (pending.length && !this._hashing) {
      this._hashing = true;
      Promise.all(pending.map((f) => pictureHash(f).then((x) => { f._hash = x; }, () => { f._hash = null; f._bad = true; })))
        .finally(() => {
          this._hashing = false;
          if (this.draft !== d || d.step !== 'setup') return;
          // Keyboard sweep: not while a box is being typed in (the redraw replaced it and the keyboard dropped): redraw once the person leaves it.
          const a = document.activeElement;
          if (a && this.body.contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName)) this.body.addEventListener('focusout', () => setTimeout(() => { if (this.draft === d && d.step === 'setup') this.paint(); }, 350), { once: true });
          else this.paint();
        });
    }
    const c = trainingChecklist({ kind: d.kind, family: d.family, pictures: d.files.length, hashes: d.files.map((f) => f._hash || null), toolkit: this.toolkit !== false });
    const bad = d.files.filter((f) => f._bad).length;
    if (bad) c.warnings.push(`${bad} picture${bad === 1 ? '' : 's'} cannot be opened (marked red). It may be damaged or a format the browser cannot read, such as HEIC: remove it or convert it.`);
    return h('div.lt-check', {},
      ...c.warnings.map((w) => h('p.lt-warn', { role: 'status' }, h('i.i.i-info', { 'aria-hidden': 'true' }), w)),
      h('details.lt-checklist', { open: d.checkOpen ?? true, ontoggle: (e) => { d.checkOpen = e.target.open; } },
        h('summary', {}, h('i.i.i-clipboard-list', { 'aria-hidden': 'true' }), `What a good ${d.kind === 'style' ? 'style' : 'character / object'} LoRA needs`),
        ...c.sections.map((s) => h('div.lt-check-sec', {}, h('b', {}, s.head), h('ul', {}, ...s.list.map((x) => h('li', {}, x)))))));
  }

  /** Batch 32: training pictures from ComfyUI's results, fetched at full resolution. */
  addFromComfy() {
    const d = this.draft;
    this.fromComfy(MAX - d.files.length, async (imgs) => {
      let failed = 0;
      const fresh = [];
      for (const img of imgs) {
        try {
          const r = await fetch(viewUrl(img));
          if (!r.ok) throw new Error(String(r.status));
          const blob = await r.blob();
          const file = new File([blob], img.filename, { type: blob.type || 'image/png' });
          file._key = `comfy|${img.type || ''}|${img.subfolder || ''}|${img.filename}`; // item 179: the same result is not added twice
          fresh.push(file);
        } catch { failed++; }
      }
      if (failed) this.toast(`${failed} picture${failed > 1 ? 's' : ''} could not be loaded`, 6000);
      this.addFiles(fresh);
    });
  }

  /** Items 179/180: add pictures, skipping ones already added; say what was left out (no silent drops). */
  addFiles(list) {
    const d = this.draft;
    const keyOf = (f) => f._key || `${f.name}|${f.size}|${f.lastModified}`;
    const have = new Set(d.files.map(keyOf));
    let dup = 0, over = 0;
    for (const f of list) {
      const k = keyOf(f);
      if (have.has(k)) { dup++; continue; }
      if (d.files.length >= MAX) { over++; continue; }
      f._key = k; have.add(k); d.files.push(f);
    }
    const bits = [];
    if (dup) bits.push(`${dup} already added`);
    if (over) bits.push(`${over} not added: ${MAX} pictures is the most`);
    if (bits.length) this.toast(bits.join('; '), 6000);
    d.undo = null;
    this.paint();
  }

  /** Item 170: remove one picture (the X on its tile); Undo brings it back. */
  removeFile(i) {
    const d = this.draft;
    const [file] = d.files.splice(i, 1);
    d.undo = file ? { file, index: i } : null;
    this.paint();
  }

  /** Batch 41: the class word (character / object only). */
  cwText() { const d = this.draft; return d.kind === 'style' ? '' : cleanClassWord(d.classWord); }
  withClass() { return [this.draft.trigger, this.cwText()].filter(Boolean).join(' '); }

  /** A caption without Qwen, or for an emptied box: the trigger word still trains. */
  plainCaption() { const d = this.draft; if (d.about) return d.about === 'place' ? `the ${d.trigger} place` : `doing the ${d.trigger} pose or effect`; return d.kind === 'style' ? `a picture in ${d.trigger} style` : `photo of ${this.withClass()}`; }

  /** The trigger word: the typed one, else made from the name. */
  trigText() { const d = this.draft; return cleanTrigger(d.trigIn) || defaultTrigger(slugify(d.name)); }

  /** Item 174: after a number changed, refresh the other boxes in place (steps clamp checkpoint spacing) without a redraw. */
  syncAdv() {
    const s = this.settingsFor();
    for (const el of this.body.querySelectorAll('details.lm-adv [data-key]')) { const k = el.dataset.key; if (k in s && document.activeElement !== el) el.value = String(s[k]); }
    const b = this.body.querySelector('[data-act="lm-defaults"]'); if (b) b.hidden = !Object.keys(this.draft.touched).length;
  }

  /** The collapsed Advanced section (AI Toolkit only). */
  advanced() {
    const d = this.draft;
    const s = this.settingsFor();
    const set = (k, v) => { d.settings = { ...this.settingsFor(), [k]: v }; d.touched[k] = true; };
    const num = (k, label, step, hint) => {
      const [lo, hi] = SETTING_LIMITS[k];
      return h('label.lm-field', {}, h('span', {}, label, hint ? h('small.muted', {}, hint) : null),
        h('input.lt-input', { type: 'number', min: lo, max: hi, step, value: String(s[k]), inputmode: 'decimal', dataset: { key: k }, onchange: (e) => {
          // item 196: an empty box means "the default", never the minimum; item 174: update in place (no redraw)
          if (!String(e.target.value).trim()) { delete d.touched[k]; if (d.settings) d.settings[k] = undefined; e.target.value = ''; this.syncAdv(); e.target.value = String(this.settingsFor()[k]); return; }
          set(k, Number(e.target.value)); this.syncAdv(); e.target.value = String(this.settingsFor()[k]);
        } }));
    };
    const resDd = dropdown({ label: 'Resolution', value: s.resolution, options: RESOLUTIONS.map((r) => [r, `${r} px${r === TRAINABLE[d.family]?.px ? ' (default)' : ''}`]), onChange: (v) => { set('resolution', Number(v)); this.syncAdv(); } });
    resDd.dataset.key = 'resolution';
    const res = h('div.lm-field', {}, h('span', {}, 'Resolution'), resDd);
    const det = h('details.lm-adv', { open: d.advOpen, ontoggle: (e) => { d.advOpen = e.target.open; } },
      h('summary', {}, h('i.i.i-sliders-horizontal'), 'Advanced'),
      h('div.lm-grid', {},
        num('steps', 'Steps', 50), num('rank', 'LoRA rank', 4, 'alpha follows rank'), num('learningRate', 'Learning rate', 0.00001), res,
        num('captionDropout', 'Caption dropout', 0.01), num('saveEvery', 'Checkpoint every', 50, 'steps, 0 = only the end'), num('sampleEvery', 'Previews every', 50, 'steps, 0 = none')),
      h('p.lt-note', {}, d.kind === 'style'
        ? 'Style defaults (rank 32, caption dropout 0.1) are untested guesses; Character / object uses the values every LoRA here was trained with.'
        : 'These are the values every LoRA here was trained with so far, plus a checkpoint every 250 steps (and previews every 250 steps, except for FLUX 3 Klein: they slow it about 3x, so they are off).'),
      h('button.link', { type: 'button', hidden: !Object.keys(d.touched).length, dataset: { act: 'lm-defaults' }, onclick: () => { d.touched = {}; d.settings = null; this.paint(); } }, 'Back to the defaults'));
    return det;
  }

  async captions() {
    const d = this.draft;
    if (d.busy) return; // item 171: a second tap (or coming back to the tab) never starts a second run
    d.error = '';
    if (d.files.length < MIN) { d.error = `Add at least ${MIN} pictures (${d.files.length} so far).`; return this.paint(); }
    if (!d.name.trim()) { d.error = 'Give it a name.'; return this.paint(); }
    d.slug = slugify(d.name);
    d.folder = `concept-train/${d.slug}`;
    const trigger = this.trigText();
    d.settings = this.settingsFor();
    const px = this.toolkit ? Math.max(d.settings.resolution, TRAINABLE[d.family].px) : 512;
    const sig = JSON.stringify([d.slug, trigger, this.cwText(), d.kind, d.about, d.family, px, d.files.map((f) => f._key || `${f.name}|${f.size}|${f.lastModified}`)]);
    // item 172: the same pictures, name and trigger: keep the captions you edited, upload and caption nothing again
    if (d.items.length === d.files.length && d.sig === sig) { d.trigger = trigger; d.step = 'captions'; this.paint(); this.root.scrollTop = 0; return; }
    d.busy = true;
    try {
      // a name that is queued would overwrite that job's pictures; one that exists trains afresh
      try {
        const c = await req('GET', `/api/loras/check?${new URLSearchParams({ slug: d.slug, family: d.family })}`);
        if (c.otherFamily) { d.error = `"${d.slug}" is already a LoRA for ${FAMILIES[c.otherFamily] || c.otherFamily}. Pick another name.`; return this.paint(); }
        if (c.queued) { d.error = `"${d.slug}" is already in the queue. Pick another name.`; return this.paint(); }
        if (c.exists && !(await confirmDialog(`There is already a LoRA called "${d.slug}". Training it again replaces it, with its pictures, captions, preview pictures and checkpoints.`, 'Replace it'))) return this.paint();
      } catch { /* an older server: carry on */ }
      // item 198: another LoRA with the same trigger word
      const clash = this.entries().find((e) => e.trigger && e.trigger.toLowerCase() === trigger.toLowerCase() && e.slug !== d.slug);
      if (clash && !(await confirmDialog(`"${clash.name}" already uses the trigger word "${trigger}". Two LoRAs with one trigger word get mixed up. Use it anyway?`, 'Use it anyway'))) return this.paint();
      d.trigger = trigger;
      d.progEl = h('div.lt-row', {}, 'Uploading…');
      this.paint();
      d.items = [];
      try {
        for (let i = 0; i < d.files.length; i++) {
          d.progEl.textContent = `Uploading picture ${i + 1} of ${d.files.length}…`;
          let blob = null;
          try { blob = await shrink(d.files[i], px); } catch { /* below */ }
          if (!blob) { d.files[i]._bad = true; throw new Error(`Picture ${i + 1} (${d.files[i].name}) could not be opened. It may be damaged or a format the browser cannot read (HEIC?). Remove it, or convert it, and try again.`); }
          const up = await upload(blob, `img${String(i + 1).padStart(2, '0')}.png`, d.folder);
          d.items.push({ name: up.name, url: d.files[i]._url, file: d.files[i], caption: '' });
        }
      } catch (e) {
        // an upload / picture problem: nothing was captioned, say which picture, back to set-up
        d.items = []; d.error = e.message; d.step = 'setup';
        return;
      }
      try {
        await this.captionAll((i) => { d.progEl.textContent = `Qwen is writing caption ${i + 1} of ${d.items.length}…`; });
      } catch (e) {
        // no Qwen: a plain caption with the trigger word still trains
        for (const it of d.items) it.caption ||= this.plainCaption();
        this.toast(`Qwen did not answer (${String(e.message || '').replace(/[\s.?!…]+$/, '')}). Plain captions were used: every caption is the same, so edit them if you like.`, 8000);
      }
      d.sig = sig;
      this.followPrompts();
      d.step = 'captions';
    } finally {
      d.busy = false;
      this.paint();
      if (d.step === 'captions') this.root.scrollTop = 0;
    }
  }

  /** lora-18: the preview prompts follow the trigger word, class word and kind; edited ones keep their text and only get the new trigger word. */
  followPrompts() {
    const d = this.draft, auto = samplePromptTemplates(d.trigger, d.kind, d.classWord, d.about), old = d.promptTrigger;
    if (!d.samplePrompts.length || JSON.stringify(d.samplePrompts) === JSON.stringify(d.autoPrompts)) d.samplePrompts = [...auto];
    else if (old && old !== d.trigger) { const re = new RegExp(`(?<![\\p{L}\\p{N}_-])${old}(?![\\p{L}\\p{N}_-])`, 'gu'); d.samplePrompts = d.samplePrompts.map((p) => p.replace(re, d.trigger)); }
    d.autoPrompts = auto; d.promptTrigger = d.trigger;
  }

  /** Batch 36: Qwen captions every picture in one style; it stays loaded until the last one. */
  async captionAll(onEach = () => {}) {
    const d = this.draft;
    for (let i = 0; i < d.items.length; i++) {
      onEach(i);
      // Keyboard sweep: a caption the person edited while Qwen was writing is theirs: Qwen's text goes in only if the box is unchanged.
      const before = d.items[i].caption;
      const got = (await this.captionOne(i, i < d.items.length - 1)).caption;
      if (d.items[i].caption === before) d.items[i].caption = got;
    }
    d.qwenCaptioned = true;
  }
  captionOne(i, hold = false) {
    const d = this.draft;
    return askQwen('caption', { image: { filename: d.items[i].name, subfolder: d.folder, type: 'input' }, trigger: d.trigger, classWord: this.cwText(), kind: d.kind, about: d.about, hold });
  }

  steps() { return this.toolkit ? this.draft.settings?.steps || this.settingsFor().steps : comfySteps(this.draft.items.length); }

  paintCaptions() {
    const d = this.draft;
    // Batch 36: a redo per caption, and Caption all with Qwen (one style for the whole set).
    const boxes = d.items.map((it, i) => {
      const ta = h('textarea', { rows: 2, 'aria-label': `Caption for ${it.name}` }); ta.value = it.caption; ta.oninput = () => { it.caption = ta.value; };
      const redo = h('button.icon-btn.lt-redo', { type: 'button', 'aria-label': `Write caption ${i + 1} again`, title: 'Write it again', dataset: { act: 'lt-redo' }, onclick: async () => {
        redo.disabled = true; redo.classList.add('busy');
        try { const before = it.caption, got = (await this.captionOne(i)).caption; if (it.caption === before) it.caption = ta.value = got; } catch (e) { this.toast(e.message, 6000); }
        redo.disabled = false; redo.classList.remove('busy');
      } }, h('i.i.i-rotate-cw'));
      return h('div.lt-cap', {}, h('img', { src: it.url, alt: '' }), ta, redo);
    });
    const all = h('button.btn.lt-capall', { type: 'button', dataset: { act: 'lt-caption-all' }, onclick: async () => {
      all.disabled = true;
      try { await this.captionAll((i) => { all.lastChild.textContent = `Captioning ${i + 1} of ${d.items.length}…`; }); } catch (e) { this.toast(e.message, 6000); }
      this.paint();
    } }, h('i.i.i-sparkles.gm-icon', { 'aria-hidden': 'true' }), h('span', {}, 'Caption all with Qwen'));
    const what = d.about === 'place' ? 'the trigger word for the place, then only the viewpoint, light and weather' : d.about === 'concept' ? 'who and where, with the trigger word standing for the pose or effect' : d.kind === 'style' ? 'what is shown, ending with the style word' : 'the trigger word first, then only what changes (pose, angle, light, background)';
    const n = this.steps();
    const head = h('div.lm-bar', {}, h('button.icon-btn', { type: 'button', 'aria-label': 'Back to set up', dataset: { act: 'lt-back' }, onclick: () => { d.step = 'setup'; this.paint(); } }, h('i.i.i-chevron-left')), h('b.lm-dname', {}, `Captions: ${d.name}`));
    const kids = [head, h('p.lt-note', {}, `Trigger word: "${d.trigger}"${this.cwText() ? ` with the class word "${this.cwText()}"` : ''}. Use it in a prompt to bring in what the LoRA learned.`), h('p.lt-note.lt-useline', { dataset: { act: 'lt-useline' } }, useLine(d.trigger, d.classWord, d.kind, d.about)),
      h('div.lt-caphead', {}, h('span.muted', {}, `Captions (${d.items.length})`), all),
      d.qwenCaptioned ? h('p.lt-note.lt-capok', {}, h('i.i.i-check'), ` Qwen captioned all ${d.items.length} the same way: ${what}.${d.kind === 'style' ? '' : ` It never describes the ${d.kind === 'object' ? 'object' : 'subject'} itself, so the LoRA learns it.`}`) : null,
      h('div.lt-caps', {}, ...boxes)].filter(Boolean);
    if (this.toolkit) {
      const s = d.settings;
      const prompts = h('div.lm-prompts-edit', {}, ...d.samplePrompts.map((p, i) => {
        const ta = h('textarea.lm-sp', { rows: 1, 'aria-label': `Preview prompt ${i + 1}`, dataset: { i: String(i) } }); ta.value = p;
        ta.oninput = () => { d.samplePrompts[i] = ta.value; };
        return h('div.lm-sp-row', {}, ta, h('button.icon-btn', { type: 'button', 'aria-label': `Remove preview prompt ${i + 1}`, onclick: () => { d.samplePrompts.splice(i, 1); this.paint(); } }, h('i.i.i-x')));
      }), d.samplePrompts.length < 6 ? h('button.link', { type: 'button', dataset: { act: 'lm-add-prompt' }, onclick: () => { d.samplePrompts.push(`${d.trigger}, `); this.paint(); } }, h('i.i.i-plus'), 'Add a prompt') : null);
      const total = jobMinutes(d.family, s, d.samplePrompts.length);
      const sc = sampleCost(d.family, s, d.samplePrompts.length);
      const extra = Math.round(sc.seconds / 60);
      const slow = sc.seconds && sc.seconds / 60 > total * 0.1;
      kids.push(
        h('div.lt-label', {}, h('span', {}, 'Preview prompts'), h('span', {}, s.sampleEvery ? `every ${s.sampleEvery} steps` : 'previews off')),
        prompts,
        h('p.lt-note', {}, this.claudeOn() ? 'Tell Claude (bottom right) what the LoRA should learn: it can write these for you.' : 'Pictures made with these while it trains show whether it is learning or overfitting.'),
        d.family === 'flux3' && s.sampleEvery ? h('p.lt-warn', { role: 'note' }, 'Previews slow FLUX 3 Klein training a lot (about 3x, and each round reloads the model). Leave them off unless you need them: the checkpoints every 250 steps let you test the LoRA later.') : null,
        slow ? h('p.lt-warn', { role: 'note' }, `Previews add about ${durationText(Math.max(1, extra))} (${sc.rounds} rounds of ${d.samplePrompts.length}). Make them less often in Advanced if you want it faster.`) : null,
        h('p.lt-note', {}, `About ${n} steps, ${durationText(total)} on the PC${extra ? ` with previews (estimate)` : ''}. You can close the app; training goes on on the PC. ComfyUI cannot make pictures meanwhile (one graphics card).`),
        d.error ? h('p.lt-err', { role: 'alert' }, d.error) : null,
        h('div.lm-go2', {},
          h('button.btn.lt-go', { type: 'button', dataset: { act: 'lt-start' }, onclick: () => this.queueJob(true) }, 'Start now'),
          h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lt-queue' }, onclick: () => this.queueJob(false) }, 'Add to queue')));
    } else {
      kids.push(h('p.lt-note', {}, `About ${n} training steps, ${durationText(trainMinutes(d.family, n, { toolkit: false }))} on the PC with ComfyUI's training node (AI Toolkit is not set up): start it in the evening. Nothing else runs in ComfyUI meanwhile.`),
        d.error ? h('p.lt-err', { role: 'alert' }, d.error) : null,
        h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lt-train' }, onclick: () => this.trainComfy() }, 'Train on the PC'));
    }
    this.body.replaceChildren(h('div.lm-train', {}, ...kids));
  }

  async writeCaptions() {
    const d = this.draft;
    for (const it of d.items) await upload(new Blob([it.caption.trim() || this.plainCaption()], { type: 'text/plain' }), it.name.replace(/\.png$/i, '.txt'), d.folder);
  }

  async queueJob(startNow) {
    const d = this.draft;
    if (d.queueing) return; // item 177: a double tap sends one request
    d.queueing = true;
    for (const b of this.body.querySelectorAll('.lm-go2 button')) b.disabled = true;
    try { await this.#queueJob(startNow); } finally { d.queueing = false; }
  }

  async #queueJob(startNow) {
    const d = this.draft;
    d.error = '';
    const prompts = cleanPrompts(d.samplePrompts);
    try {
      await this.writeCaptions();
      const job = await req('POST', '/api/train/jobs', { family: d.family, folder: d.folder, slug: d.slug, name: d.name, kind: d.kind, about: d.about, trigger: d.trigger, classWord: this.cwText(), pictures: d.items.length, images: d.items.map((it) => it.name), settings: d.settings, samplePrompts: prompts, startNow });
      if (d.buildId) await this.builder.trainQueued(d.buildId, { slug: d.slug, family: d.family, trigger: d.trigger, createdAt: Number(job?.createdAt) || 0 });
    } catch (e) { d.error = e.message; return this.paint(); }
    this.toast(startNow ? `"${d.name}" is starting on the PC` : `"${d.name}" is in the queue`, 5000);
    this.draft = this.newDraft();
    this.draft.family = d.family;
    await this.loadQueue();
    this.setTab('queue');
  }

  // ComfyUI's own training node (no AI Toolkit): one at a time, as in batch 29.
  async trainComfy() {
    const d = this.draft;
    try {
      await this.writeCaptions();
      d.steps = comfySteps(d.items.length);
      const r = await fetch('/comfy/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: trainingGraph({ family: d.family, folder: d.folder, slug: d.slug, steps: d.steps }) }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.prompt_id) throw new Error(j.error?.message || (Object.keys(j.node_errors || {}).length ? 'ComfyUI refused the training job (its training nodes may be missing)' : `ComfyUI answered ${r.status}`)); // Batch 43: the real reason first
      d.promptId = j.prompt_id; d.started = Date.now(); d.step = 'comfy-training'; d.progress = { value: 0, max: d.steps };
      this.comfyRun = d; // Batch 43: the poll and Stop follow this run, not whatever the Train tab holds later
    } catch (e) { d.error = e.message; return this.paint(); }
    this.paint();
    clearInterval(this.comfyTimer);
    this.comfyTimer = setInterval(() => this.pollComfy(), 3000);
  }

  paintComfyTraining() {
    const d = this.draft, p = d.progress || { value: 0, max: d.steps };
    const pct = p.max ? Math.min(100, Math.round(p.value / p.max * 100)) : 0;
    const el = (Date.now() - d.started) / 1000;
    const left = p.value > 5 ? Math.round(el / p.value * (p.max - p.value) / 60) : null;
    this.body.replaceChildren(h('div.lm-train', {}, h('b.lm-dname', {}, `Training: ${d.name}`),
      h('div.lt-prog', {}, h('div', { style: 'font-weight:600' }, 'Training on the PC (ComfyUI)'), h('div.lt-bar', {}, h('i', { style: `width:${pct}%` })),
        h('div.lt-row', {}, h('span', {}, p.max && p.value ? `Step ${p.value} of ${p.max}` : 'Loading the model…'), h('span', {}, left !== null ? `${durationText(Math.max(1, left))} left` : ''))),
      h('button.btn.lt-go', { type: 'button', dataset: { act: 'lt-stop' }, onclick: () => this.stopComfy() }, 'Stop training')));
  }

  async pollComfy() {
    const d = this.comfyRun;
    if (!d?.promptId) { clearInterval(this.comfyTimer); return; }
    try {
      const hist = await (await fetch(`/comfy/history/${encodeURIComponent(d.promptId)}`)).json();
      const done = hist?.[d.promptId]?.status;
      if (done?.completed || done?.status_str === 'error') {
        clearInterval(this.comfyTimer); this.comfyRun = null;
        if (done.status_str === 'error') { d.step = 'setup'; d.error = 'Training stopped with an error in ComfyUI (see its log on the PC).'; this.paint(); return; }
        this.toast(`LoRA "${d.name}" is ready`, 6000);
        if (this.draft === d) this.draft = this.newDraft();
        this.onLorasChanged?.(); await this.loadLibrary(); this.paint();
        return;
      }
      const p = await (await fetch('/comfy/concept/progress')).json();
      if (p?.prompt_id === d.promptId && p.max) { d.progress = p; if (this.tab === 'train' && this.draft === d) this.paint(); }
    } catch { /* keep polling */ }
  }

  async stopComfy() {
    clearInterval(this.comfyTimer);
    const d = this.comfyRun || this.draft; this.comfyRun = null;
    try { await fetch('/comfy/interrupt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt_id: d.promptId }) }); } catch { /* gone */ }
    this.toast('Training stopped');
    if (this.draft === d) this.draft = this.newDraft();
    this.paint();
  }

  // ---- Queue ----------------------------------------------------------------------
  paintQueue() {
    const q = this.queue;
    if (!q) return [h('p.muted.lm-empty', {}, 'The PC did not answer.')];
    if (!q.available) return [h('p.muted.lm-empty', {}, 'AI Toolkit is not set up on the PC, so there is no queue: the Train tab trains one LoRA at a time with ComfyUI\'s own node (SETUP.md, "LoRA training").')];
    const jobs = q.jobs || [];
    const waiting = jobs.filter((j) => j.state === 'waiting');
    const run = jobs.find((j) => j.running);
    this._qsig = JSON.stringify({ ...q, now: 0 });
    const time = h('input.lt-input.lm-time', { type: 'time', value: this.startTime || '23:00', 'aria-label': 'Start time', oninput: (e) => { this.startTime = e.target.value; }, onchange: (e) => { this.startTime = e.target.value; } });
    const act = (fn) => async () => { try { this.queue = await fn(); } catch (e) { this.toast(e.message, 6000); } this.paint(); };
    const status = run ? `Training "${run.name}"${waiting.length ? `, then ${waiting.length} more` : ''}.`
      : q.startAt ? `Starts at ${when(q.startAt)} with ${waiting.length} LoRA${waiting.length === 1 ? '' : 's'}, one after another.`
        : q.active ? 'Starting…' : waiting.length ? `${waiting.length} waiting. Pick a start time or start now.` : 'Nothing waiting. Add LoRAs from the Train tab.';
    const plan = h('div.lm-card.lm-plan', {},
      h('div.lm-status', { dataset: { state: run ? 'running' : q.startAt ? 'scheduled' : 'idle' } }, status, q.waitReason ? h('small.muted', {}, ` ${q.waitReason}.`) : null),
      waiting.length && !run ? h('div.lm-plan-row', {},
        time, h('button.btn', { type: 'button', dataset: { act: 'lm-schedule' }, onclick: act(() => req('POST', '/api/train/schedule', { at: nextAt(time.value) })) }, h('i.i.i-clock'), 'Start at'),
        h('button.btn.primary', { type: 'button', dataset: { act: 'lm-start' }, onclick: act(() => req('POST', '/api/train/start', {})) }, h('i.i.i-play'), 'Start now')) : null,
      q.startAt ? h('button.link', { type: 'button', dataset: { act: 'lm-unschedule' }, onclick: act(() => req('POST', '/api/train/schedule', { at: null })) }, 'Cancel the start time') : null,
      h('p.lt-note', {}, 'The PC runs them one after another; you can close the app. ComfyUI cannot make pictures while one trains.'));
    const rows = jobs.map((j) => this.jobRow(j, waiting, act));
    const finished = jobs.some((j) => !j.running && j.state !== 'waiting');
    return [plan, h('div.lm-jobs', {}, ...rows),
      finished ? h('button.link.lm-clear', { type: 'button', dataset: { act: 'lm-clear' }, onclick: act(() => req('POST', '/api/train/clear', {})) }, 'Clear finished') : null];
  }

  jobRow(j, waiting, act) {
    const now = Date.now();
    const pct = j.max ? Math.min(100, Math.round(j.value / j.max * 100)) : 0;
    let left = '';
    if (j.running) {
      const el = (now - j.startedAt) / 1000;
      left = j.value > 5 ? durationText(Math.max(1, Math.round(el / j.value * (j.max - j.value) / 60))) : durationText(jobMinutes(j.family, j.settings?.resolution ? j.settings : { ...j.settings, resolution: TRAINABLE[j.family]?.px }, j.samplePrompts?.length || 0));
    }
    const i = waiting.indexOf(j);
    const move = (to) => act(() => { const ids = waiting.map((x) => x.id); ids.splice(i, 1); ids.splice(to, 0, j.id); return req('POST', '/api/train/order', { ids }); });
    const times = [j.createdAt ? `Queued ${when(j.createdAt)}` : null, j.startedAt ? `started ${when(j.startedAt)}` : null, j.endedAt ? `ended ${when(j.endedAt)}` : null, j.startedAt && j.endedAt ? `took ${mins(j.startedAt, j.endedAt)}` : null].filter(Boolean).join(' · ');
    const est = j.state === 'waiting' && j.settings?.resolution ? ` · ${durationText(jobMinutes(j.family, j.settings, j.samplePrompts?.length || 0))}` : '';
    return h('div.lm-job', { dataset: { id: j.id, state: j.state } },
      h('div.lm-job-top', {}, h('b', {}, j.name), h('span.lm-state', { dataset: { state: j.state } }, STATE_TEXT[j.state] || j.state)),
      h('div.lm-meta', {}, `${FAMILIES[j.family] || j.family} · ${j.steps} steps${j.pictures ? ` · ${j.pictures} pictures` : ''}${est}`),
      j.running ? h('div.lt-prog.lm-prog', {}, h('div.lt-bar', {}, h('i', { style: `width:${pct}%` })),
        h('div.lt-row', {}, h('span', {}, j.value ? `Step ${j.value} of ${j.max}` : 'Loading the model…'), h('span', {}, left ? `${left} left` : ''))) : null,
      times ? h('div.lm-meta', {}, times) : null,
      j.error ? h('p.lt-err', {}, j.error) : null,
      j.log?.length ? h('details.lm-log', { open: this.logOpen.has(j.id), ontoggle: (e) => { if (e.target.open) this.logOpen.add(j.id); else this.logOpen.delete(j.id); } }, h('summary', {}, 'Last lines of the log'), h('pre', {}, j.log.join('\n'))) : null,
      j.state === 'done' || j.checkpoints?.length ? h('div.lm-meta', {}, j.state === 'done' ? `In the LoRA picker for ${FAMILIES[j.family]}` : '', j.checkpoints?.length ? `${j.state === 'done' ? ' · ' : ''}${j.checkpoints.length / (j.family === 'wan22' ? 2 : 1)} checkpoint(s) saved` : '') : null,
      h('div.lm-job-btns', {},
        j.state === 'waiting' && i > 0 ? h('button.icon-btn', { type: 'button', 'aria-label': 'Move up', dataset: { act: 'lm-up' }, onclick: move(i - 1) }, h('i.i.i-chevron-up')) : null,
        j.state === 'waiting' && i < waiting.length - 1 ? h('button.icon-btn', { type: 'button', 'aria-label': 'Move down', dataset: { act: 'lm-down' }, onclick: move(i + 1) }, h('i.i.i-chevron-down')) : null,
        j.running ? h('button.btn.danger', { type: 'button', dataset: { act: 'lm-stop' }, onclick: async () => { if (await confirmDialog(`Stop training "${j.name}"? The queue pauses; checkpoints so far are kept.`, 'Stop')) await act(() => req('POST', '/api/train/stop', {}))(); } }, 'Stop')
          : h('button.btn', { type: 'button', dataset: { act: 'lm-remove' }, onclick: async () => { if (j.state !== 'waiting' || await confirmDialog(`Remove "${j.name}" from the queue? Its uploaded pictures are deleted too.`, 'Remove')) await act(() => req('POST', '/api/train/remove', { id: j.id }))(); } }, j.state === 'waiting' ? 'Remove' : 'Clear')));
  }

  // ---- Claude (the floating button) -----------------------------------------------
  /** What Claude is told about this screen. -> { id, label, context, pictures? } */
  screen() {
    if (this.tab === 'train') {
      const d = this.draft;
      return {
        id: 'lora-train', label: 'LoRA Train',
        context: {
          step: d.step === 'captions' ? 'captions written, ready to queue' : 'setting up', name: d.name || null, kind: d.kind, baseModel: TRAINABLE[d.family]?.label || d.family,
          trigger: d.trigger || null, classWord: this.cwText() || null, pictures: d.items.length || d.files.length, captions: d.items.map((it) => it.caption),
          samplePrompts: d.samplePrompts, settings: this.toolkit ? (d.step === 'captions' ? d.settings : this.settingsFor()) : null,
          previewsPossible: !!this.toolkit,
        },
        files: d.items.length ? d.items.map((it) => it.file).filter(Boolean) : d.files,
      };
    }
    if (this.tab === 'build') { // Batch 43: Claude was told this was the Library
      const b = this.builder, p = b.view === 'project' ? b.p : null;
      const round = p?.round || 1, vars = (p?.vars || []).filter((v) => v.round === round);
      const c = { total: vars.length, made: vars.filter((v) => v.status === 'done').length, kept: vars.filter((v) => v.pick === 'keep').length, rejected: vars.filter((v) => v.pick === 'reject').length, failed: vars.filter((v) => v.status === 'failed').length };
      const sp = p ? b.screenPicture() : null; // batch 51: Claude sees the picture on screen and can edit it
      return {
        pictures: sp ? [{ image: sp.image, thumb: viewUrl(sp.image, { thumb: true }), meta: {} }] : undefined,
        id: 'lora-build', label: p ? `LoRA Build, ${p.name || 'new build'}` : 'LoRA Build',
        context: p ? { build: p.name || null, kind: p.kind || null, type: p.type || null, step: p.step, round, startingPictures: (p.starts || []).length, pictures: c, ...(sp ? { picture1: `${sp.label} (the picture on screen; edit_build_picture changes it)` } : {}), trigger: p.trigger || null, classWord: p.classWord || null }
          : { open: b.view === 'new' ? 'starting a new build' : null, builds: (b.list || []).map((x) => ({ name: x.name, step: x.step, kept: x.kept, total: x.total })) },
      };
    }
    if (this.tab === 'queue') {
      return { id: 'lora-queue', label: 'LoRA Queue', context: { startAt: this.queue?.startAt ? new Date(this.queue.startAt).toString() : null, jobs: (this.queue?.jobs || []).map((j) => ({ name: j.name, model: FAMILIES[j.family], state: j.state, step: j.value, steps: j.max, error: j.error, started: j.startedAt ? new Date(j.startedAt).toString() : null })) } };
    }
    const open = this.detail ? this.entries().find((e) => e.key === this.detail) : null;
    return {
      id: 'lora-library', label: open ? `LoRA Library, ${open.name}` : this.selected.size ? `LoRA Library, ${this.selected.size} selected` : 'LoRA Library',
      context: {
        open: open?.name || null,
        selected: this.entries().filter((e) => this.selected.has(e.key)).map((e) => e.name),
        loras: this.entries().map((e) => ({ name: e.name, model: e.familyName, trigger: e.trigger || 'unknown', size: e.size ? fmtSize(e.size) : null, date: e.date ? new Date(e.date).toISOString().slice(0, 10) : null, wanPair: e.pair, checkpoints: e.checkpoints.map((c) => c.step), kind: e.meta?.kind || null, settings: e.meta?.settings || null, samplePrompts: e.meta?.samplePrompts || null, source: e.meta?.source || (e.mine ? 'trained' : 'other') })),
      },
    };
  }

  /** Claude's set_sample_prompts: fills in the editable preview prompts (never starts anything). */
  setSamplePrompts(list) {
    const p = cleanPrompts(list);
    if (!p.length) return false;
    this.draft.samplePrompts = p;
    if (this.on && this.tab === 'train') this.paint();
    return true;
  }
}
