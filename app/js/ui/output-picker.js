// output-picker.js - "From Comfy UI": the pictures of Files to load into
// a reference slot, grouped by project like Files (newest project first; a heading folds its pictures).
// Batch 54: only what Files lists (server /api/outputs is built from the history, not from the disk), newest first, in
// pages as you scroll. Tiles are ComfyUI's small webp previews (lazy loaded);
// the picked picture itself is loaded at full resolution by reference.js.
import { h, toast } from './dom.js';
import { viewUrl, posterUrl } from '../comfy-client.js';
import { getOutputs } from '../api.js';
import { Overlay, overlayTop } from './overlay.js';
import { loadProjects, projectLabel } from './projects.js';

const PAGE = 60;
const keyOf = (f) => `${f.type || 'output'}/${f.subfolder || ''}/${f.filename}`;

export class OutputPicker {
  constructor() {
    this.ov = new Overlay('output-picker', 'From Comfy UI');
    this.ov.onClose = () => { this.io?.disconnect(); this.token = null; };
    this.grid = h('div.op-groups'); // batch 54: one section per project (and folder), each a grid of tiles
    this.groups = new Map();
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
    this.onPick = onPick; this.kind = kind; // batch 44: kind '3d' lists 3D models; 'video' and 'audio' too (tiles are their premade stills)
    Object.assign(this, { multi, max, onPickMany, picked: new Map() });
    this.bar.hidden = !multi;
    this.#count();
    this.seen = new Set();
    this.offset = 0; this.done = false; this.loading = false;
    this.grid.replaceChildren(); this.groups = new Map();
    this.more.textContent = '';
    this.token = {};
    this.ov.show();
    loadProjects().catch(() => {}).then(() => { for (const g of this.groups.values()) g.title.textContent = projectLabel(g.project, g.folder); }); // the headings say the project's real name
    this.io?.disconnect();
    this.io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) this.#page(); }, { root: this.ov.root.querySelector('.op-scroll'), rootMargin: '400px' });
    this.io.observe(this.more);
    this.#page();
  }

  /** The section (heading + grid) of a project / folder; made when its first picture arrives, so the newest project is first. */
  #group(project, folder) {
    const key = `${project}|${folder}`;
    let g = this.groups.get(key);
    if (g) return g;
    const grid = h('div.op-grid');
    const title = h('span.op-group-title', {}, projectLabel(project, folder)), count = h('span.op-group-count.muted');
    const head = h('button.op-group-head', { type: 'button', 'aria-expanded': 'true', dataset: { project: project || '', folder: folder || '' }, onclick: () => { const open = grid.hidden; grid.hidden = !open; head.setAttribute('aria-expanded', String(open)); head.classList.toggle('folded', !open); } }, h('i.i.i-chevron-down', { 'aria-hidden': 'true' }), title, count);
    const el = h('section.op-group', {}, head, grid);
    this.grid.append(el);
    g = { grid, title, count, project, folder, n: 0 };
    this.groups.set(key, g);
    return g;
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
        h('img', { src: this.kind !== 'image' ? posterUrl(img, { v: f.v }) : viewUrl(img, { thumb: true }), loading: 'lazy', decoding: 'async', alt: '' }), this.kind !== 'image' ? h('span.thumb-label', {}, f.filename.replace(/\.[^.]+$/, '').slice(-14)) : null);
      const g = this.#group(f.project || '', f.folder || '');
      g.grid.append(tile); g.n++; g.count.textContent = String(g.n);
    }
    this.more.textContent = this.groups.size || this.loading ? '' : 'Nothing in Files yet.';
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
