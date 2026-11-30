// lora-train.js - batch 29: "Train a LoRA" (full screen, trained by ComfyUI on the PC).
//   1. Set up   15-30 pictures, a name, Character / object or Style, the base model
//   2. Captions Gemma writes one caption per picture (on the PC); edit any of them
//   3. Training the set + captions go to ComfyUI's input/concept-train/<name>/; ComfyUI's
//               own training nodes train it (lib/loras.js trainingGraph); progress from
//               /concept/progress (our ComfyUI add-on); Stop interrupts it
// The finished LoRA lands in output/loras/concept/<family>/ and shows up in the picker.
import { h } from './dom.js';
import { askGemma } from '../api.js';
import { TRAINABLE, FAMILIES, slugify, trainSteps, trainHours, trainingGraph } from '../lib/loras.js';

const MIN = 15, MAX = 30;

/** A picture scaled so its long side is at most 512 (and a multiple of 16), as a PNG blob: training at 512 fits the 16 GB card. */
async function shrink(file) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, 512 / Math.max(bmp.width, bmp.height));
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
  constructor({ toast, onDone }) { this.toast = toast; this.onDone = onDone; this.root = null; }

  close() { clearInterval(this.timer); this.root?.remove(); this.root = null; }

  open({ family } = {}) {
    this.close();
    this.state = { files: [], name: '', kind: 'character', family: TRAINABLE[family] ? family : 'zimage' };
    this.root = h('div.lt-screen', { role: 'dialog', 'aria-label': 'Train a LoRA' });
    document.body.append(this.root);
    this.paintSetup();
  }

  head(title) {
    return h('div.lt-head', {}, h('button.icon-btn', { type: 'button', 'aria-label': 'Close', dataset: { act: 'lt-close' }, onclick: () => this.close() }, h('i.i.i-x')), h('span.lt-title', {}, title));
  }

  paintSetup(error = '') {
    const s = this.state;
    const pick = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: (e) => { s.files = [...s.files, ...e.target.files].slice(0, MAX); this.paintSetup(); } });
    const urls = s.files.map((f) => (f._url ||= URL.createObjectURL(f)));
    const name = h('input.lt-input', { value: s.name, placeholder: 'e.g. Keeper (my character)', 'aria-label': 'Name', oninput: (e) => { s.name = e.target.value; } });
    const seg = (key, opts) => h('div.lt-seg', {}, ...opts.map(([v, label]) => h(`button${s[key] === v ? '.on' : ''}`, { type: 'button', onclick: () => { s[key] = v; this.paintSetup(); } }, label)));
    this.root.replaceChildren(this.head('Train a LoRA'),
      h('div.lt-label', {}, h('span', {}, 'Pictures'), h('span', {}, `${s.files.length} of ${MIN}-${MAX}`)),
      h('div.lt-grid', {}, ...urls.map((u) => h('img', { src: u, alt: '' })), s.files.length < MAX ? h('button.lt-add', { type: 'button', 'aria-label': 'Add pictures', onclick: () => pick.click() }, '+') : null), pick,
      h('div.lt-label', {}, 'Name'), name,
      h('div.lt-label', {}, 'What it is'), seg('kind', [['character', 'Character / object'], ['style', 'Style']]),
      h('div.lt-label', {}, 'Base model'), seg('family', Object.entries(TRAINABLE).map(([k, m]) => [k, m.label])),
      h('p.lt-note', {}, 'FLUX.2 is too big to train on a 16 GB card, so Z-Image Turbo is the base. Gemma writes the captions on the PC; you can check and edit them before training.'),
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
    try {
      for (let i = 0; i < s.files.length; i++) {
        prog.textContent = `Uploading picture ${i + 1} of ${s.files.length}…`;
        const up = await upload(await shrink(s.files[i]), `img${String(i + 1).padStart(2, '0')}.png`, s.folder);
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

  paintCaptions() {
    const s = this.state;
    const boxes = s.items.map((it) => { const ta = h('textarea', { rows: 2, 'aria-label': `Caption for ${it.name}` }); ta.value = it.caption; ta.oninput = () => { it.caption = ta.value; }; return h('div.lt-cap', {}, h('img', { src: it.url, alt: '' }), ta); });
    this.root.replaceChildren(this.head(`Captions: ${s.name}`),
      h('p.lt-note', {}, `Trigger word: "${s.trigger}". Use it in a prompt to bring in what the LoRA learned.`),
      h('div.lt-caps', {}, ...boxes),
      h('p.lt-note', {}, `About ${trainSteps(s.items.length)} training steps, roughly ${trainHours(trainSteps(s.items.length))} hours on the PC: start it in the evening. You can close the app; training goes on on the PC, and nothing else runs in ComfyUI meanwhile.`),
      h('button.btn.primary.lt-go', { type: 'button', dataset: { act: 'lt-train' }, onclick: () => this.train() }, 'Train on the PC'));
  }

  async train() {
    const s = this.state;
    try {
      for (const it of s.items) await upload(new Blob([it.caption.trim() || `photo of ${s.trigger}`], { type: 'text/plain' }), it.name.replace(/\.png$/i, '.txt'), s.folder);
      s.steps = trainSteps(s.items.length);
      const r = await fetch('/comfy/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: trainingGraph({ family: s.family, folder: s.folder, slug: s.slug, steps: s.steps }) }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.prompt_id) throw new Error(d.error?.message || d.node_errors ? 'ComfyUI refused the training job (its training nodes may be missing)' : `ComfyUI answered ${r.status}`);
      s.promptId = d.prompt_id; s.started = Date.now();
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
        h('div.lt-row', {}, h('span', {}, p.max ? `Step ${p.value} of ${p.max}` : 'Getting ready…'), h('span', {}, left !== null ? `about ${left} min left` : ''))),
      h('p.lt-note', {}, `${s.items.length} pictures with captions. When it is done, "${s.name}" is in the LoRA list for ${FAMILIES[s.family]}.`),
      h('button.btn.lt-go', { type: 'button', dataset: { act: 'lt-stop' }, onclick: () => this.stop() }, 'Stop training'));
  }

  async poll() {
    const s = this.state;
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
    try { await fetch('/comfy/interrupt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt_id: this.state.promptId }) }); } catch {}
    this.toast?.('Training stopped');
    this.close();
  }
}
