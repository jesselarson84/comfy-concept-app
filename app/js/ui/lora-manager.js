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
import { h } from './dom.js';
import { viewUrl } from '../comfy-client.js';
import { askQwen } from '../api.js';
import { confirmDialog } from './history-view.js';
import {
  TRAINABLE, FAMILIES, RESOLUTIONS, SETTING_LIMITS, slugify, comfySteps, trainMinutes, durationText, trainingGraph,
  defaultSettings, cleanSettings, samplePromptTemplates, cleanPrompts, jobMinutes, sampleCost, fmtSize, trainingChecklist,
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
  if (!r.ok) throw new Error(d.error || `The PC answered ${r.status}`);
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
  constructor({ host, button, toast, onChange, onLorasChanged, claudeOn, fromComfy } = {}) {
    Object.assign(this, { host, button, toast: toast || (() => {}), onChange, onLorasChanged, claudeOn: claudeOn || (() => false), fromComfy });
    this.tab = 'library';
    this.toolkit = null;           // AI Toolkit on the PC (null = not asked yet)
    this.lib = null;               // last /api/loras
    this.queue = null;             // last /api/train/queue
    this.selected = new Set();     // Library keys
    this.selecting = false;
    this.detail = null;            // a Library key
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
    if (family && TRAINABLE[family] && this.draft.step === 'setup' && !this.draft.files.length) this.draft.family = family;
    if (this.root.hidden) {
      if (replace) history.replaceState({ history: true, loras: true }, ''); else history.pushState({ history: true, loras: true }, '');
      this.#paintOn(true);
    }
    this.paint();
    await this.refresh();
  }

  close(fromPop) {
    if (this.root.hidden) return;
    clearInterval(this.timer); this.timer = null;
    const depth = history.state?.loraDetail ? 2 : 1;
    this.detail = null;
    this.endSelect();
    this.#paintOn(false);
    if (!fromPop && history.state?.loras) history.go(-depth);
  }

  #paintOn(on) {
    this.root.hidden = !on;
    this.host.hidden = !on;
    document.body.classList.toggle('lora-on', on);
    this.button?.setAttribute('aria-pressed', String(on));
    this.button?.classList.toggle('on', on);
    clearInterval(this.timer); this.timer = null;
    if (on) this.timer = setInterval(() => { if (!document.hidden && this.tab === 'queue') this.loadQueue().then(() => this.paint()); }, 4000);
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
    try { this.queue = await req('GET', '/api/train/queue'); this.toolkit = !!this.queue.available; } catch { this.toolkit = false; this.queue = null; }
  }

  setTab(t) { this.tab = t; this.detail = null; this.endSelect(); this.paint(); if (t === 'queue') this.loadQueue().then(() => this.paint()); }

  paint() {
    if (this.root.hidden) return;
    const n = (this.queue?.jobs || []).filter((j) => j.state === 'waiting' || j.running).length;
    const tab = (k, label) => h(`button.lm-tab${this.tab === k ? '.on' : ''}`, { type: 'button', role: 'tab', 'aria-selected': String(this.tab === k), dataset: { tab: k }, onclick: () => this.setTab(k) }, label);
    this.tabsEl.replaceChildren(tab('library', 'Library'), tab('train', 'Train'), tab('queue', n ? `Queue (${n})` : 'Queue'));
    if (this.tab === 'library') this.body.replaceChildren(...(this.detail ? this.paintDetail() : this.paintLibrary()));
    else if (this.tab === 'queue') this.body.replaceChildren(...this.paintQueue());
    else this.paintTrain();
  }

  // ---- Library ------------------------------------------------------------------
  entries() { return this.lib?.loras || []; }

  endSelect() { this.selecting = false; this.selected.clear(); }

  paintLibrary() {
    const list = this.entries();
    const head = this.selecting
      ? h('div.lm-bar.sel', {},
        h('button.icon-btn', { type: 'button', 'aria-label': 'Cancel selection', dataset: { act: 'lm-cancel-sel' }, onclick: () => { this.endSelect(); this.paint(); } }, h('i.i.i-x')),
        h('span.lm-count', {}, `${this.selected.size} selected`), h('span.spacer'),
        h('button.btn.danger', { type: 'button', dataset: { act: 'lm-delete' }, disabled: !this.selected.size, onclick: () => this.deleteSelected() }, h('i.i.i-trash-2'), 'Delete'))
      : h('div.lm-bar', {},
        h('span.lm-count', {}, this.lib ? `${list.length} ${list.length === 1 ? 'LoRA' : 'LoRAs'}` : ''), h('span.spacer'),
        list.length ? h('button.btn', { type: 'button', dataset: { act: 'lm-select' }, onclick: () => { this.selecting = true; this.paint(); } }, 'Select') : null,
        h('button.btn', { type: 'button', dataset: { act: 'lm-add' }, onclick: () => this.openImport() }, h('i.i.i-plus'), 'Add'));
    if (this.libError) return [head, h('p.muted.lm-empty', {}, this.libError)];
    if (!this.lib) return [head, h('p.muted.lm-empty', {}, 'Loading…')];
    if (!list.length) return [head, h('p.muted.lm-empty', {}, 'No LoRAs yet. Train one, or add a .safetensors file you already have.')];
    return [head, h('div.lm-list', {}, ...list.map((e) => this.row(e)))];
  }

  row(e) {
    const on = this.selected.has(e.key);
    const thumb = e.samples?.length ? h('img.lm-thumb', { src: e.samples[e.samples.length - 1].url, alt: '', loading: 'lazy' }) : h('span.lm-thumb.letter', { 'aria-hidden': 'true' }, e.name.slice(0, 1).toUpperCase());
    const bits = [e.familyName, e.trigger ? `“${e.trigger}”` : (e.mine ? 'trigger unknown' : null), e.size ? fmtSize(e.size) : null, e.date ? day(e.date) : null].filter(Boolean);
    return h(`button.lm-row${on ? '.on' : ''}`, { type: 'button', dataset: { key: e.key }, 'aria-pressed': this.selecting ? String(on) : undefined,
      onclick: () => {
        if (this.selecting) { if (on) this.selected.delete(e.key); else this.selected.add(e.key); this.paint(); return; }
        this.openDetail(e.key);
      } },
    this.selecting ? h('span.lm-check', { 'aria-hidden': 'true' }, on ? h('i.i.i-check') : null) : null,
    thumb,
    h('span.lm-text', {}, h('span.lm-name', {}, e.name),
      h('span.lm-meta', {}, bits.join(' · ')),
      h('span.lm-tags', {}, e.pair ? h('span.lm-tag', {}, 'Wan pair') : null, e.checkpoints?.length ? h('span.lm-tag', {}, `${e.checkpoints.length} checkpoint${e.checkpoints.length === 1 ? '' : 's'}`) : null,
        e.training ? h('span.lm-tag.hot', {}, 'In the queue') : null, e.meta?.source === 'imported' ? h('span.lm-tag', {}, 'Added') : e.mine ? h('span.lm-tag', {}, 'Yours') : null)),
    this.selecting ? null : h('i.i.i-chevron-right.lm-go', { 'aria-hidden': 'true' }));
  }

  openDetail(key) {
    this.detail = key;
    history.pushState({ history: true, loras: true, loraDetail: true }, '');
    this.paint();
    this.body.scrollTop = 0;
  }

  closeDetail() { if (history.state?.loraDetail) history.back(); else { this.detail = null; this.paint(); } }

  paintDetail() {
    const e = this.entries().find((x) => x.key === this.detail);
    const back = h('div.lm-bar', {}, h('button.icon-btn', { type: 'button', 'aria-label': 'Back', dataset: { act: 'lm-back' }, onclick: () => this.closeDetail() }, h('i.i.i-chevron-left')), h('b.lm-dname', {}, e?.name || 'LoRA'));
    if (!e) return [back, h('p.muted.lm-empty', {}, 'This LoRA is gone.')];
    const m = e.meta || {};
    const s = m.settings || {};
    const kv = (k, v) => h('div.lm-kv', {}, h('span', {}, k), h('b', {}, v ?? 'unknown'));
    const facts = h('div.lm-card', {},
      kv('Model', e.familyName), kv('Trigger word', e.trigger || (e.mine ? 'unknown' : 'unknown (made elsewhere)')),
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
    return [back, h('div.lm-detail', {}, facts, settings, samples, cps,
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
    const fam = h('select.lt-input', { 'aria-label': 'Model it is for', onchange: (ev) => { st.family = ev.target.value; } }, ...fams.map(([k, v]) => h('option', { value: k }, v)));
    const go = h('button.btn.primary', { type: 'button', dataset: { act: 'lm-upload' }, onclick: () => send() }, 'Add');
    const el = h('div.sheet.lm-import', { role: 'dialog', 'aria-label': 'Add a LoRA' },
      h('div.cl-grab', { 'aria-hidden': 'true' }), h('b.lm-sheet-t', {}, 'Add a LoRA'),
      fileBtn, pick, h('div.lt-label', {}, 'Name'), name, h('div.lt-label', {}, 'Model it is for'), fam,
      h('p.muted.lm-note', {}, 'It goes in ComfyUI\'s output/loras/concept/<model>/ folder with the LoRAs you trained, and shows up in the picker for that model.'),
      status, go);
    const close = () => { xhr?.abort(); scrim.remove(); el.remove(); };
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
  }

  // ---- Train ----------------------------------------------------------------------
  newDraft() {
    return { step: 'setup', files: [], name: '', kind: 'character', family: 'zimage', items: [], trigger: '', samplePrompts: [], settings: null, touched: {}, advOpen: false, error: '' };
  }

  /** Models that can be trained now: AI Toolkit's, or only Z-Image (ComfyUI's node). */
  models() { return Object.entries(TRAINABLE).filter(([, m]) => (this.toolkit ? m.toolkit : m.unet)); }

  /** The settings shown: defaults for kind / model / pictures, with what you changed kept. */
  settingsFor() {
    const d = this.draft;
    const def = defaultSettings(d.kind, d.family, Math.max(d.items.length || d.files.length, 1));
    const s = { ...def };
    for (const k of Object.keys(d.touched)) if (d.settings && k in d.settings) s[k] = d.settings[k];
    return cleanSettings(s, { kind: d.kind, family: d.family, pictures: d.files.length });
  }

  paintTrain() {
    const d = this.draft;
    if (this.toolkit === false && !TRAINABLE[d.family]?.unet) d.family = 'zimage'; // null = not asked yet: keep the pick
    if (d.step === 'captions') return this.paintCaptions();
    if (d.step === 'comfy-training') return this.paintComfyTraining();
    const pick = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: (e) => { d.files = [...d.files, ...e.target.files].slice(0, MAX); this.paint(); } });
    const urls = d.files.map((f) => (f._url ||= URL.createObjectURL(f)));
    const name = h('input.lt-input', { value: d.name, placeholder: 'e.g. Keeper (my character)', 'aria-label': 'Name', oninput: (e) => { d.name = e.target.value; } });
    const seg = (key, opts) => h('div.lt-seg', {}, ...opts.map(([v, label]) => h(`button${d[key] === v ? '.on' : ''}`, { type: 'button', dataset: { v }, onclick: () => { d[key] = v; this.paint(); } }, label)));
    const video = d.family === 'wan22' ? 'A Wan 2.2 LoRA is for the Wan 2.2 video presets; it learns from still pictures. ' : '';
    this.body.replaceChildren(h('div.lm-train', {},
      h('div.lt-label', {}, h('span', {}, 'Pictures'), h('span', {}, `${d.files.length} of ${MIN}-${MAX}`)),
      h('div.lt-grid', {}, ...urls.map((u, i) => h('button.lt-pic', { type: 'button', 'aria-label': `Remove picture ${i + 1}`, onclick: () => { d.files.splice(i, 1); this.paint(); } }, h('img', { src: u, alt: '' }))),
        d.files.length < MAX ? h('button.lt-add', { type: 'button', 'aria-label': 'Add pictures from this device', title: 'From this device', onclick: () => pick.click() }, '+') : null,
        // batch 32: or pick several of the app's own results
        d.files.length < MAX && this.fromComfy ? h('button.lt-add.lt-comfy', { type: 'button', dataset: { act: 'lt-from-comfy' }, 'aria-label': 'Add pictures from Comfy UI', title: 'From Comfy UI', onclick: () => this.addFromComfy() }, h('i.i.i-image', { 'aria-hidden': 'true' }), h('span', {}, 'Comfy UI')) : null), pick,
      h('div.lt-label', {}, 'Name'), name,
      h('div.lt-label', {}, 'What it is'), seg('kind', [['character', 'Character / object'], ['style', 'Style']]),
      h('div.lt-label', {}, 'Base model'), h('div.lt-models', {}, seg('family', this.models().map(([k, m]) => [k, m.label]))),
      this.checklist(),
      this.toolkit ? this.advanced() : null,
      h('p.lt-note', {}, `${video}FLUX.2 is too big to train on a 16 GB card. Qwen writes the captions on the PC, all in one style; you can check and edit them before training.${this.toolkit === false ? ' AI Toolkit is not set up on the PC, so ComfyUI\'s own (slow) training node trains it: one at a time, no queue.' : ''}`),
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
      Promise.all(pending.map((f) => pictureHash(f).then((x) => { f._hash = x; }, () => { f._hash = null; })))
        .finally(() => { this._hashing = false; if (this.draft === d && d.step === 'setup') this.paint(); });
    }
    const c = trainingChecklist({ kind: d.kind, family: d.family, pictures: d.files.length, hashes: d.files.map((f) => f._hash || null), toolkit: this.toolkit !== false });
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
      for (const img of imgs) {
        try {
          const r = await fetch(viewUrl(img));
          if (!r.ok) throw new Error(String(r.status));
          const blob = await r.blob();
          d.files.push(new File([blob], img.filename, { type: blob.type || 'image/png' }));
        } catch { failed++; }
      }
      d.files = d.files.slice(0, MAX);
      if (failed) this.toast(`${failed} picture${failed > 1 ? 's' : ''} could not be loaded`, 6000);
      this.paint();
    });
  }

  /** The collapsed Advanced section (AI Toolkit only). */
  advanced() {
    const d = this.draft;
    const s = this.settingsFor();
    const set = (k, v) => { d.settings = { ...s, [k]: v }; d.touched[k] = true; };
    const num = (k, label, step, hint) => {
      const [lo, hi] = SETTING_LIMITS[k];
      return h('label.lm-field', {}, h('span', {}, label, hint ? h('small.muted', {}, hint) : null),
        h('input.lt-input', { type: 'number', min: lo, max: hi, step, value: String(s[k]), inputmode: 'decimal', dataset: { key: k }, onchange: (e) => { set(k, Number(e.target.value)); this.paint(); } }));
    };
    const res = h('label.lm-field', {}, h('span', {}, 'Resolution'), h('select.lt-input', { dataset: { key: 'resolution' }, onchange: (e) => { set('resolution', Number(e.target.value)); this.paint(); } },
      ...RESOLUTIONS.map((r) => h('option', { value: String(r), selected: s.resolution === r }, `${r} px${r === TRAINABLE[d.family]?.px ? ' (default)' : ''}`))));
    const det = h('details.lm-adv', { open: d.advOpen, ontoggle: (e) => { d.advOpen = e.target.open; } },
      h('summary', {}, h('i.i.i-sliders-horizontal'), 'Advanced'),
      h('div.lm-grid', {},
        num('steps', 'Steps', 50), num('rank', 'LoRA rank', 4, 'alpha follows rank'), num('learningRate', 'Learning rate', 0.00001), res,
        num('captionDropout', 'Caption dropout', 0.01), num('saveEvery', 'Checkpoint every', 50, 'steps, 0 = only the end'), num('sampleEvery', 'Previews every', 50, 'steps, 0 = none')),
      h('p.lt-note', {}, d.kind === 'style'
        ? 'Style defaults (rank 32, caption dropout 0.1) are untested guesses; Character / object uses the values every LoRA here was trained with.'
        : 'These are the values every LoRA here was trained with so far, plus a checkpoint and previews every 250 steps.'),
      Object.keys(d.touched).length ? h('button.link', { type: 'button', dataset: { act: 'lm-defaults' }, onclick: () => { d.touched = {}; d.settings = null; this.paint(); } }, 'Back to the defaults') : null);
    return det;
  }

  async captions() {
    const d = this.draft;
    d.error = '';
    if (d.files.length < MIN) { d.error = `Add at least ${MIN} pictures (${d.files.length} so far).`; return this.paint(); }
    if (!d.name.trim()) { d.error = 'Give it a name.'; return this.paint(); }
    d.slug = slugify(d.name);
    d.folder = `concept-train/${d.slug}`;
    // a name that is queued would overwrite that job's pictures; one that exists trains afresh
    try {
      const c = await req('GET', `/api/loras/check?${new URLSearchParams({ slug: d.slug })}`);
      if (c.queued) { d.error = `"${d.slug}" is already in the queue. Pick another name.`; return this.paint(); }
      if (c.exists && !(await confirmDialog(`There is already a LoRA called "${d.slug}". Training it again replaces it, with its pictures, captions, preview pictures and checkpoints.`, 'Replace it'))) return;
    } catch { /* an older server: carry on */ }
    d.trigger = d.slug.replace(/-/g, '').slice(0, 12) || 'subject';
    d.settings = this.settingsFor();
    const prog = h('div.lt-row', {}, 'Uploading…');
    this.body.replaceChildren(h('div.lm-train', {}, h('b.lm-dname', {}, `Captions: ${d.name}`), h('div.lt-prog', {}, prog)));
    d.items = [];
    const px = this.toolkit ? Math.max(d.settings.resolution, TRAINABLE[d.family].px) : 512;
    try {
      for (let i = 0; i < d.files.length; i++) {
        prog.textContent = `Uploading picture ${i + 1} of ${d.files.length}…`;
        const up = await upload(await shrink(d.files[i], px), `img${String(i + 1).padStart(2, '0')}.png`, d.folder);
        d.items.push({ name: up.name, url: d.files[i]._url, file: d.files[i], caption: '' });
      }
      await this.captionAll((i) => { prog.textContent = `Qwen is writing caption ${i + 1} of ${d.items.length}…`; });
    } catch (e) {
      // no Qwen: a plain caption with the trigger word still trains
      for (const it of d.items) it.caption ||= d.kind === 'style' ? `a picture in ${d.trigger} style` : `photo of ${d.trigger}`;
      this.toast(`Captions: ${e.message}. Plain captions were used; edit them if you like.`, 8000);
      if (d.items.length < d.files.length) { d.error = e.message; d.step = 'setup'; return this.paint(); }
    }
    if (!d.samplePrompts.length) d.samplePrompts = samplePromptTemplates(d.trigger, d.kind);
    d.step = 'captions';
    this.paint();
  }

  /** Batch 36: Qwen captions every picture in one style; it stays loaded until the last one. */
  async captionAll(onEach = () => {}) {
    const d = this.draft;
    for (let i = 0; i < d.items.length; i++) {
      onEach(i);
      d.items[i].caption = (await this.captionOne(i, i < d.items.length - 1)).caption;
    }
    d.qwenCaptioned = true;
  }
  captionOne(i, hold = false) {
    const d = this.draft;
    return askQwen('caption', { image: { filename: d.items[i].name, subfolder: d.folder, type: 'input' }, trigger: d.trigger, kind: d.kind, hold });
  }

  steps() { return this.toolkit ? this.draft.settings?.steps || this.settingsFor().steps : comfySteps(this.draft.items.length); }

  paintCaptions() {
    const d = this.draft;
    // Batch 36: a redo per caption, and Caption all with Qwen (one style for the whole set).
    const boxes = d.items.map((it, i) => {
      const ta = h('textarea', { rows: 2, 'aria-label': `Caption for ${it.name}` }); ta.value = it.caption; ta.oninput = () => { it.caption = ta.value; };
      const redo = h('button.icon-btn.lt-redo', { type: 'button', 'aria-label': `Write caption ${i + 1} again`, title: 'Write it again', dataset: { act: 'lt-redo' }, onclick: async () => {
        redo.disabled = true; redo.classList.add('busy');
        try { it.caption = ta.value = (await this.captionOne(i)).caption; } catch (e) { this.toast(e.message, 6000); }
        redo.disabled = false; redo.classList.remove('busy');
      } }, h('i.i.i-rotate-cw'));
      return h('div.lt-cap', {}, h('img', { src: it.url, alt: '' }), ta, redo);
    });
    const all = h('button.btn.lt-capall', { type: 'button', dataset: { act: 'lt-caption-all' }, onclick: async () => {
      all.disabled = true;
      try { await this.captionAll((i) => { all.lastChild.textContent = `Captioning ${i + 1} of ${d.items.length}…`; }); } catch (e) { this.toast(e.message, 6000); }
      this.paint();
    } }, h('i.i.i-sparkles.gm-icon', { 'aria-hidden': 'true' }), h('span', {}, 'Caption all with Qwen'));
    const what = d.kind === 'style' ? 'what is shown, ending with the style word' : 'the trigger word first, then only what changes (pose, angle, light, background)';
    const n = this.steps();
    const head = h('div.lm-bar', {}, h('button.icon-btn', { type: 'button', 'aria-label': 'Back to set up', dataset: { act: 'lt-back' }, onclick: () => { d.step = 'setup'; this.paint(); } }, h('i.i.i-chevron-left')), h('b.lm-dname', {}, `Captions: ${d.name}`));
    const kids = [head, h('p.lt-note', {}, `Trigger word: "${d.trigger}". Use it in a prompt to bring in what the LoRA learned.`),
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
    for (const it of d.items) await upload(new Blob([it.caption.trim() || `photo of ${d.trigger}`], { type: 'text/plain' }), it.name.replace(/\.png$/i, '.txt'), d.folder);
  }

  async queueJob(startNow) {
    const d = this.draft;
    d.error = '';
    const prompts = cleanPrompts(d.samplePrompts);
    try {
      await this.writeCaptions();
      await req('POST', '/api/train/jobs', { family: d.family, folder: d.folder, slug: d.slug, name: d.name, kind: d.kind, trigger: d.trigger, pictures: d.items.length, settings: d.settings, samplePrompts: prompts, startNow });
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
      if (!r.ok || !j.prompt_id) throw new Error(j.error?.message || j.node_errors ? 'ComfyUI refused the training job (its training nodes may be missing)' : `ComfyUI answered ${r.status}`);
      d.promptId = j.prompt_id; d.started = Date.now(); d.step = 'comfy-training'; d.progress = { value: 0, max: d.steps };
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
    const d = this.draft;
    try {
      const hist = await (await fetch(`/comfy/history/${encodeURIComponent(d.promptId)}`)).json();
      const done = hist?.[d.promptId]?.status;
      if (done?.completed || done?.status_str === 'error') {
        clearInterval(this.comfyTimer);
        if (done.status_str === 'error') { d.step = 'setup'; d.error = 'Training stopped with an error in ComfyUI (see its log on the PC).'; this.paint(); return; }
        this.toast(`LoRA "${d.name}" is ready`, 6000);
        this.draft = this.newDraft(); this.onLorasChanged?.(); await this.loadLibrary(); this.paint();
        return;
      }
      const p = await (await fetch('/comfy/concept/progress')).json();
      if (p?.prompt_id === d.promptId && p.max) { d.progress = p; if (this.tab === 'train') this.paint(); }
    } catch { /* keep polling */ }
  }

  async stopComfy() {
    clearInterval(this.comfyTimer);
    try { await fetch('/comfy/interrupt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt_id: this.draft.promptId }) }); } catch { /* gone */ }
    this.toast('Training stopped');
    this.draft = this.newDraft(); this.paint();
  }

  // ---- Queue ----------------------------------------------------------------------
  paintQueue() {
    const q = this.queue;
    if (!q) return [h('p.muted.lm-empty', {}, 'The PC did not answer.')];
    if (!q.available) return [h('p.muted.lm-empty', {}, 'AI Toolkit is not set up on the PC, so there is no queue: the Train tab trains one LoRA at a time with ComfyUI\'s own node (SETUP.md, "LoRA training").')];
    const jobs = q.jobs || [];
    const waiting = jobs.filter((j) => j.state === 'waiting');
    const run = jobs.find((j) => j.running);
    const time = h('input.lt-input.lm-time', { type: 'time', value: this.startTime || '23:00', 'aria-label': 'Start time', onchange: (e) => { this.startTime = e.target.value; } });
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
    const est = j.state === 'waiting' && j.settings?.resolution ? ` · about ${durationText(jobMinutes(j.family, j.settings, j.samplePrompts?.length || 0))}` : '';
    return h('div.lm-job', { dataset: { id: j.id, state: j.state } },
      h('div.lm-job-top', {}, h('b', {}, j.name), h('span.lm-chip', { dataset: { state: j.state } }, STATE_TEXT[j.state] || j.state)),
      h('div.lm-meta', {}, `${FAMILIES[j.family] || j.family} · ${j.steps} steps${j.pictures ? ` · ${j.pictures} pictures` : ''}${est}`),
      j.running ? h('div.lt-prog.lm-prog', {}, h('div.lt-bar', {}, h('i', { style: `width:${pct}%` })),
        h('div.lt-row', {}, h('span', {}, j.value ? `Step ${j.value} of ${j.max}` : 'Loading the model…'), h('span', {}, left ? `${left} left` : ''))) : null,
      times ? h('div.lm-meta', {}, times) : null,
      j.error ? h('p.lt-err', {}, j.error) : null,
      j.log?.length ? h('details.lm-log', {}, h('summary', {}, 'Last lines of the log'), h('pre', {}, j.log.join('\n'))) : null,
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
          trigger: d.trigger || null, pictures: d.items.length || d.files.length, captions: d.items.map((it) => it.caption),
          samplePrompts: d.samplePrompts, settings: this.toolkit ? (d.step === 'captions' ? d.settings : this.settingsFor()) : null,
          previewsPossible: !!this.toolkit,
        },
        files: d.items.length ? d.items.map((it) => it.file).filter(Boolean) : d.files,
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
