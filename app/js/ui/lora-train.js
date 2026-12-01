// lora-train.js - batch 29: "Train a LoRA" (full screen, trained on the PC).
// Batch 30: AI Toolkit trains it (server/trainer.js, /api/train): Z-Image in about an hour,
// Wan 2.2 (video) in two or three. Without AI Toolkit on the PC, ComfyUI's own training
// node trains Z-Image (slow: a night).
//   1. Set up   15-30 pictures, a name, Character / object or Style, the base model
//   2. Captions Gemma writes one caption per picture (on the PC); edit any of them
//   3. Training the set + captions go to ComfyUI's input/concept-train/<name>/; the PC
//               trains it (AI Toolkit, or the fallback graph lib/loras.js trainingGraph);
//               progress from /api/train/status (or /concept/progress); Stop ends it
// The finished LoRA lands in output/loras/concept/<family>/ and shows up in the picker.
import { h } from './dom.js';
import { askGemma } from '../api.js';
import { TRAINABLE, FAMILIES, slugify, trainSteps, comfySteps, trainMinutes, durationText, trainingGraph } from '../lib/loras.js';

const MIN = 15, MAX = 30;

/** A picture scaled so its long side is at most px (and a multiple of 16), as a PNG blob. */
async function shrink(file, px = 512) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, px / Math.max(bmp.width, bmp.height));
  const w = Math.max(16, Math.round(bmp.width * s / 16) * 16), hgt = Math.max(16, Math.round(bmp.height * s / 16) * 16);
  const c = document.createElement('canvas'); c.width = w; c.height = hgt;
  c.getContext('2d').drawImage(bmp, 0, 0, w, hgt);
  return new Promise((res) => c.toBlob(res, 'image/png'));
}

async function upload(blob, name, subfolder) {
  const fd = new FormData();
  fd.append('image', blob, name); fd.append('type', 'input'); fd.append('subfolder', subfolder); fd.append('overwrite', 'true');
  const r = await fetch('/comfy/upload/image', { method: 'POST', body: fd });
  if (!r.ok) throw new Error(`Upload failed (${r.status})`);
  return r.json();
}

export class LoraTrainer {
  constructor({ toast, onDone }) { this.toast = toast; this.onDone = onDone; this.root = null; this.toolkit = false; }

  close() { clearInterval(this.timer); this.root?.remove(); this.root = null; }

  async open({ family } = {}) {
    this.close();
    this.state = { files: [], name: '', kind: 'character', family: TRAINABLE[family] ? family : 'zimage' };
    const root = this.root = h('div.lt-screen', { role: 'dialog', 'aria-label': 'Train a LoRA' });
    document.body.append(root);
    this.toolkit = false;
    if (!TRAINABLE[this.state.family].unet) this.state.family = 'zimage';
    this.paintSetup();
    let st = null;
    try { st = await (await fetch('/api/train/status')).json(); } catch { /* no AI Toolkit route: ComfyUI's node */ }
    if (this.root !== root) return;
    this.toolkit = !!st?.available;
    if (this.toolkit && TRAINABLE[family]?.toolkit) this.state.family = family;
    if (st?.running) {
      // a LoRA is already training on the PC: show it
      Object.assign(this.state, { name: st.name, family: st.family, steps: st.steps, started: st.startedAt, items: [] });
      this.paintTraining({ value: st.value, max: st.max });
      this.timer = setInterval(() => this.poll(), 3000);
      return;
    }
    this.paintSetup();
  }

  /** Models that can be trained now: AI Toolkit's, or only Z-Image (ComfyUI's node). */
  models() { return Object.entries(TRAINABLE).filter(([, m]) => (this.toolkit ? m.toolkit : m.unet)); }

  head(title) {
    return h('div.lt-head', {}, h('button.icon-btn', { type: 'button', 'aria-label': 'Close', dataset: { act: 'lt-close' }, onclick: () => this.close() }, h('i.i.i-x')), h('span.lt-title', {}, title));
  }

  paintSetup(error = '') {
    const s = this.state;
    const pick = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: (e) => { s.files = [...s.files, ...e.target.files].slice(0, MAX); this.paintSetup(); } });
    const urls = s.files.map((f) => (f._url ||= URL.createObjectURL(f)));
    const name = h('input.lt-input', { value: s.name, placeholder: 'e.g. Keeper (my character)', 'aria-label': 'Name', oninput: (e) => { s.name = e.target.value; } });
    const seg = (key, opts) => h('div.lt-seg', {}, ...opts.map(([v, label]) => h(`button${s[key] === v ? '.on' : ''}`, { type: 'button', dataset: { v }, onclick: () => { s[key] = v; this.paintSetup(); } }, label)));
    const video = s.family === 'wan22' ? 'A Wan 2.2 LoRA is for the Wan 2.2 video presets; it learns from still pictures. ' : '';
    this.root.replaceChildren(this.head('Train a LoRA'),
      h('div.lt-label', {}, h('span', {}, 'Pictures'), h('span', {}, `${s.files.length} of ${MIN}-${MAX}`)),
      h('div.lt-grid', {}, ...urls.map((u) => h('img', { src: u, alt: '' })), s.files.length < MAX ? h('button.lt-add', { type: 'button', 'aria-label': 'Add pictures', onclick: () => pick.click() }, '+') : null), pick,
      h('div.lt-label', {}, 'Name'), name,
      h('div.lt-label', {}, 'What it is'), seg('kind', [['character', 'Character / object'], ['style', 'Style']]),
      h('div.lt-label', {}, 'Base model'), h('div.lt-models', {}, seg('family', this.models().map(([k, m]) => [k, m.label]))),
      h('p.lt-note', {}, `${video}FLUX.2 is too big to train on a 16 GB card. Gemma writes the captions on the PC; you can check and edit them before training.`),
      error ? h('p.lt-err', { role: 'alert' }, error) : null,
      h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lt-captions' }, onclick: () => this.captions() }, 'Next: captions'));
  }

  async captions() {
    const s = this.state;
    if (s.files.length < MIN) return this.paintSetup(`Add at least ${MIN} pictures (${s.files.length} so far).`);
    if (!s.name.trim()) return this.paintSetup('Give it a name.');
    s.slug = slugify(s.name);
    s.folder = `concept-train/${s.slug}`;
    s.trigger = s.slug.replace(/-/g, '').slice(0, 12) || 'subject';
    const prog = h('div.lt-row', {}, 'Uploading…');
    this.root.replaceChildren(this.head(`Captions: ${s.name}`), h('div.lt-prog', {}, prog));
    s.items = [];
    const px = this.toolkit ? TRAINABLE[s.family].px : 512;
    try {
      for (let i = 0; i < s.files.length; i++) {
        prog.textContent = `Uploading picture ${i + 1} of ${s.files.length}…`;
        const up = await upload(await shrink(s.files[i], px), `img${String(i + 1).padStart(2, '0')}.png`, s.folder);
        s.items.push({ name: up.name, url: s.files[i]._url, caption: '' });
      }
      for (let i = 0; i < s.items.length; i++) {
        prog.textContent = `Gemma is writing caption ${i + 1} of ${s.items.length}…`;
        const r = await askGemma('caption', { image: { filename: s.items[i].name, subfolder: s.folder, type: 'input' }, trigger: s.trigger, kind: s.kind });
        s.items[i].caption = r.caption;
      }
    } catch (e) {
      // no Gemma: a plain caption with the trigger word still trains
      for (const it of s.items) it.caption ||= s.kind === 'style' ? `a picture in ${s.trigger} style` : `photo of ${s.trigger}`;
      this.toast?.(`Captions: ${e.message}. Plain captions were used; edit them if you like.`, 8000);
      if (s.items.length < s.files.length) return this.paintSetup(e.message);
    }
    this.paintCaptions();
  }

  steps() { return this.toolkit ? trainSteps(this.state.items.length) : comfySteps(this.state.items.length); }

  paintCaptions() {
    const s = this.state;
    const boxes = s.items.map((it) => { const ta = h('textarea', { rows: 2, 'aria-label': `Caption for ${it.name}` }); ta.value = it.caption; ta.oninput = () => { it.caption = ta.value; }; return h('div.lt-cap', {}, h('img', { src: it.url, alt: '' }), ta); });
    const n = this.steps();
    this.root.replaceChildren(this.head(`Captions: ${s.name}`),
      h('p.lt-note', {}, `Trigger word: "${s.trigger}". Use it in a prompt to bring in what the LoRA learned.`),
      h('div.lt-caps', {}, ...boxes),
      h('p.lt-note', {}, this.toolkit
        ? `About ${n} training steps, ${durationText(trainMinutes(s.family, n))} on the PC. You can close the app; training goes on on the PC. ComfyUI cannot make pictures meanwhile (one graphics card).`
        : `About ${n} training steps, ${durationText(trainMinutes(s.family, n, { toolkit: false }))} on the PC with ComfyUI's training node (AI Toolkit is not set up): start it in the evening. Nothing else runs in ComfyUI meanwhile.`),
      h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lt-train' }, onclick: () => this.train() }, 'Train on the PC'));
  }

  async train() {
    const s = this.state;
    try {
      for (const it of s.items) await upload(new Blob([it.caption.trim() || `photo of ${s.trigger}`], { type: 'text/plain' }), it.name.replace(/\.png$/i, '.txt'), s.folder);
      s.steps = this.steps();
      if (this.toolkit) {
        const r = await fetch('/api/train', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ family: s.family, folder: s.folder, slug: s.slug, name: s.name, steps: s.steps }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || `The PC answered ${r.status}`);
        s.started = d.startedAt || Date.now();
      } else {
        const r = await fetch('/comfy/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: trainingGraph({ family: s.family, folder: s.folder, slug: s.slug, steps: s.steps }) }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.prompt_id) throw new Error(d.error?.message || d.node_errors ? 'ComfyUI refused the training job (its training nodes may be missing)' : `ComfyUI answered ${r.status}`);
        s.promptId = d.prompt_id; s.started = Date.now();
      }
    } catch (e) { return this.paintSetup(e.message); }
    this.paintTraining();
    this.timer = setInterval(() => this.poll(), 3000);
  }

  paintTraining(p = { value: 0, max: this.state.steps }) {
    const s = this.state;
    const pct = p.max ? Math.min(100, Math.round(p.value / p.max * 100)) : 0;
    const el = (Date.now() - s.started) / 1000;
    const left = p.value > 5 ? Math.round(el / p.value * (p.max - p.value) / 60) : null;
    this.root.replaceChildren(this.head(`Training: ${s.name}`),
      h('div.lt-prog', {}, h('div', { style: 'font-weight:600' }, 'Training on the PC'), h('div.lt-bar', {}, h('i', { style: `width:${pct}%` })),
        h('div.lt-row', {}, h('span', {}, p.max && p.value ? `Step ${p.value} of ${p.max}` : 'Loading the model…'), h('span', {}, left !== null ? `${durationText(Math.max(1, left))} left` : ''))),
      h('p.lt-note', {}, `${s.items?.length ? `${s.items.length} pictures with captions. ` : ''}When it is done, "${s.name}" is in the LoRA list for ${FAMILIES[s.family]}.`),
      h('button.btn.lt-go', { type: 'button', dataset: { act: 'lt-stop' }, onclick: () => this.stop() }, 'Stop training'));
  }

  async poll() {
    const s = this.state;
    if (this.toolkit) {
      try {
        const st = await (await fetch('/api/train/status')).json();
        if (st.state === 'done') { clearInterval(this.timer); this.toast?.(`LoRA "${s.name}" is ready`, 6000); this.close(); this.onDone?.(); }
        else if (st.state === 'error') { clearInterval(this.timer); this.paintSetup(st.error || 'Training stopped with an error.'); }
        else if (st.state === 'stopped' || st.state === 'idle') { clearInterval(this.timer); this.close(); }
        else if (this.root) this.paintTraining({ value: st.value, max: st.max });
      } catch { /* keep polling */ }
      return;
    }
    try {
      const hist = await (await fetch(`/comfy/history/${encodeURIComponent(s.promptId)}`)).json();
      const done = hist?.[s.promptId]?.status;
      if (done?.completed || done?.status_str === 'error') {
        clearInterval(this.timer);
        if (done.status_str === 'error') { this.paintSetup('Training stopped with an error in ComfyUI (see its log on the PC).'); return; }
        this.toast?.(`LoRA "${s.name}" is ready`, 6000);
        this.close(); this.onDone?.();
        return;
      }
      const p = await (await fetch('/comfy/concept/progress')).json();
      if (p?.prompt_id === s.promptId && p.max) this.paintTraining(p);
    } catch { /* keep polling */ }
  }

  async stop() {
    clearInterval(this.timer);
    if (this.toolkit) { try { await fetch('/api/train/stop', { method: 'POST' }); } catch {} }
    else { try { await fetch('/comfy/interrupt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt_id: this.state.promptId }) }); } catch {} }
    this.toast?.('Training stopped');
    this.close();
  }
}
