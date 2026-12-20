// output-picker.js - "From Comfy UI": a grid of generated pictures to load into
// a reference slot. This session's results first, then earlier ones from the
// PC (server /api/outputs: output/concept-app/ + history), newest first, in
// pages as you scroll. Tiles are ComfyUI's small webp previews (lazy loaded);
// the picked picture itself is loaded at full resolution by reference.js.
import { h, toast } from './dom.js';
import { viewUrl, posterUrl } from '../comfy-client.js';
import { getOutputs } from '../api.js';
import { Overlay, overlayTop } from './overlay.js';

const PAGE = 60;
const keyOf = (f) => `${f.type || 'output'}/${f.subfolder || ''}/${f.filename}`;

export class OutputPicker {
  constructor() {
    this.ov = new Overlay('output-picker', 'From Comfy UI');
    this.ov.onClose = () => { this.io?.disconnect(); this.token = null; };
    this.grid = h('div.op-grid');
    this.more = h('div.op-more');
    // batch 32: pick several (LoRA training pictures): tap to select, then Add
    this.addBtn = h('button.btn.primary.op-add', { type: 'button', dataset: { act: 'op-add' }, onclick: () => this.#addPicked() }, 'Add');
    this.bar = h('div.op-bar', { hidden: true }, h('span.op-count.muted'), this.addBtn);
    this.ov.root.append(overlayTop('From Comfy UI', () => this.close()), h('div.op-scroll', {}, this.grid, this.more), this.bar);
  }

  get root() { return this.ov.root; }
  close() { this.ov.close(); }

  /** session: () => [{ filename, subfolder, type }] newest first; onPick(img).
   *  Batch 32: multi: true -> tap to select up to max, then Add calls onPickMany([img, ...]). */
  open({ session = () => [], onPick, multi = false, max = 100, onPickMany, kind = 'image' }) {
    this.onPick = onPick; this.kind = kind; // batch 44: kind '3d' lists 3D models (tiles are their premade stills)
    Object.assign(this, { multi, max, onPickMany, picked: new Map() });
    this.bar.hidden = !multi;
    this.#count();
    this.seen = new Set();
    this.offset = 0; this.done = false; this.loading = false;
    this.grid.replaceChildren();
    this.more.textContent = '';
    this.token = {};
    this.ov.show();
    this.#add(session());
    this.io?.disconnect();
    this.io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) this.#page(); }, { root: this.ov.root.querySelector('.op-scroll'), rootMargin: '400px' });
    this.io.observe(this.more);
    this.#page();
  }

  #add(list) {
    for (const f of list) {
      if (!f?.filename) continue;
      const k = keyOf(f);
      if (this.seen.has(k)) continue;
      this.seen.add(k);
      const img = { filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output' };
      const tile = h('button.thumb.s-done.op-tile', { type: 'button', dataset: { file: k }, 'aria-pressed': this.multi ? 'false' : undefined, onclick: () => {
        if (!this.multi) { this.close(); this.onPick?.(img); return; }
        if (this.picked.has(k)) this.picked.delete(k);
        else if (this.picked.size >= this.max) return toast(`Up to ${this.max} pictures`);
        else this.picked.set(k, img);
        tile.classList.toggle('picked', this.picked.has(k)); tile.setAttribute('aria-pressed', String(this.picked.has(k)));
        this.#count();
      } },
        h('img', { src: this.kind === '3d' ? posterUrl(img, { v: f.v }) : viewUrl(img, { thumb: true }), loading: 'lazy', decoding: 'async', alt: '' }), this.kind === '3d' ? h('span.thumb-label', {}, f.filename.replace(/\.[^.]+$/, '').slice(-14)) : null);
      this.grid.append(tile);
    }
    this.more.textContent = this.grid.children.length || this.loading ? '' : 'Nothing generated yet.';
  }

  #count() {
    const n = this.picked?.size || 0;
    this.bar.querySelector('.op-count').textContent = n ? `${n} selected` : 'Tap pictures to select them';
    this.addBtn.disabled = !n;
    this.addBtn.textContent = n ? `Add ${n}` : 'Add';
  }

  #addPicked() { const list = [...this.picked.values()]; if (!list.length) return; this.close(); this.onPickMany?.(list); }

  async #page() {
    if (this.loading || this.done || !this.token) return;
    this.loading = true;
    const token = this.token;
    try {
      const r = await getOutputs({ kind: this.kind || 'image', offset: this.offset, limit: PAGE });
      if (token !== this.token) return;
      this.offset += r.items.length;
      this.done = !r.items.length || this.offset >= r.total;
      this.loading = false;
      this.#add(r.items);
    } catch (e) {
      if (token !== this.token) return;
      this.done = true; this.loading = false;
      toast(e.message, 6000);
      this.#add([]);
    }
  }
}
