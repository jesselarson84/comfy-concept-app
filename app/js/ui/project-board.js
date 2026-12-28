// project-board.js - the project board: everything in the project being worked in, on one page.
// A row per kind (pictures, clips and edits, 3D models, songs), each with a button that
// starts a new one in its section. A tap on an item opens the "use it" panel: open it, hand
// it to another section (a video or a 3D model from a picture, music for a clip...), and
// see what it was made from and what was already made from it. The data is the History
// entries of Files (lib/board.js); nothing is stored twice.
import { h } from './dom.js';
import * as api from '../api.js';
import { api as editorApi } from './editor/editor-api.js';
import { editLength } from './editor/edits-view.js';
import { openLayer, whenIdle } from './layers.js';
import { posterUrl } from '../comfy-client.js';
import { mainFile } from '../lib/outputs.js';
import { boardOf, kindOf, madeKinds, HANDOFFS, KIND_ICON, SECTION_OF, countOf } from '../lib/board.js';
import { titleOf, lengthOf, coverUrl } from '../lib/songs.js';
import { fmtTime } from './audio-player.js';

const ROWS = [
  { kind: 'image', title: 'Pictures', add: 'New picture', none: 'No pictures in this project yet.' },
  { kind: 'video', title: 'Clips and edits', add: 'New clip', none: 'No clips in this project yet.' },
  { kind: '3d', title: '3D models', add: 'New model', none: 'No 3D models in this project yet.' },
  { kind: 'audio', title: 'Songs', add: 'New song', none: 'No songs in this project yet.' },
];
const STRIP = 16; // tiles per row before "more"
const ic = (name) => h(`i.i.${name}`, { 'aria-hidden': 'true' });

export class ProjectBoard {
  /**
   * @param o.host
   * @param o.project() -> { id, name } | null (no project)     o.labelOf(workflowId)
   * @param o.onChange(on)                 the page opened or closed
   * @param o.hooks { onOpen(entry, list)  open it in its viewer or player (list: its row, for swiping)
   *                  onNew(section)       start a new one in that section
   *                  onHandOff(entry, handoff) -> Promise   (lib/board.js HANDOFFS)
   *                  onOpenEdit(id), onFiles(), onSwitch(anchor) }
   */
  constructor(o = {}) {
    Object.assign(this, o);
    this.entries = []; this.edits = []; this.loaded = false; this.sel = null;
    this.body = h('div.pb-body');
    this.use = h('aside.pb-use', { hidden: true, 'aria-label': 'Use this' });
    this.scrim = h('div.pb-scrim', { hidden: true, onclick: () => this.select(null) });
    this.root = h('div.project-board', { hidden: true }, this.body, this.scrim, this.use);
    this.host.append(this.root);
    window.addEventListener('popstate', () => { if (this.on && !history.state?.board) this.close(true); });
    document.addEventListener('visibilitychange', () => { if (this.on && !document.hidden) this.load(); });
  }
  get on() { return !this.root.hidden; }

  async open({ replace = false } = {}) {
    if (!this.on) {
      const st = { history: true, board: true };
      if (replace) history.replaceState(st, ''); else history.pushState(st, '');
      this.#paintOn(true);
    }
    this.sel = null;
    this.render();
    this.body.scrollTop = 0;
    await this.load();
  }
  close(fromPop) {
    if (!this.on) return;
    this.#closeSheet();
    this.#paintOn(false);
    if (!fromPop) whenIdle(() => { if (history.state?.board) history.back(); });
  }
  #paintOn(on) {
    this.root.hidden = !on; this.host.hidden = !on;
    document.body.classList.toggle('lora-on', on); // the same page layout as the LoRA section
    document.body.classList.toggle('board-on', on);
    this.onChange?.(on);
  }

  /** Read the results again (also called when something was made, moved or deleted elsewhere). */
  async load() {
    const token = (this.token = {});
    try {
      const [sessions, edits] = await Promise.all([api.getHistory(), editorApi.list().catch(() => ({ edits: [] }))]);
      if (token !== this.token) return;
      this.entries = sessions.flatMap((s) => s.entries); this.edits = edits.edits || [];
      this.loaded = true; this.error = '';
    } catch (e) { if (token !== this.token) return; this.error = e.message; }
    if (this.on) this.render();
  }

  get board() { return boardOf(this.entries, this.edits, this.project?.()?.id || null); }

  // ---- drawing ------------------------------------------------------------------------
  render() {
    if (!this.on) return;
    const top = this.body.scrollTop, p = this.project?.() || null, b = this.board;
    if (this.sel && !this.entries.some((e) => e.id === this.sel)) this.sel = null;
    const head = this.#head(p, b);
    if (!this.loaded) this.body.replaceChildren(head, h('p.muted.pb-msg', {}, this.error ? `The project could not be read: ${this.error}` : 'Loading…'));
    else this.body.replaceChildren(head, ...ROWS.map((r) => this.#row(r, b)));
    this.body.scrollTop = top;
    this.#paintUse(b);
  }

  #head(p, b) {
    const pics = b.image.slice(0, 4);
    const art = h(`div.pb-art${pics.length >= 4 ? '.four' : ''}`, {}, ...(pics.length >= 4 ? pics : pics.slice(0, 1)).map((e) => h('img', { src: posterUrl(e.images[0], { v: e.images[0].v ?? e.promptId ?? e.id }), alt: '', loading: 'lazy' })), pics.length ? null : ic(p ? 'i-folder' : 'i-circle'));
    const chip = (kind, n, icon) => (n ? h('span.pb-count', { dataset: { kind } }, ic(icon), countOf(n, kind)) : null);
    const sw = h('button.pb-switch', { type: 'button', dataset: { act: 'board-switch' }, onclick: () => this.hooks?.onSwitch?.(sw) }, 'Switch project', ic('i-chevron-down'));
    return h('header.pb-head', {}, art,
      h('div.pb-head-t', {},
        h('small.pb-kind', {}, p ? 'Project' : 'Not in a project'),
        h('h2', {}, p ? p.name : 'No project'),
        h('p.pb-counts', {}, ...(b.total || b.edits.length
          ? [chip('image', b.image.length, KIND_ICON.image), chip('video', b.video.length, KIND_ICON.video), chip('3d', b['3d'].length, KIND_ICON['3d']), chip('audio', b.audio.length, KIND_ICON.audio), chip('edit', b.edits.length, 'i-film-edit')]
          : [h('span.muted', {}, p ? 'Nothing in this project yet. Start with one of the buttons below.' : 'What you make without a project shows up here.')])),
        h('div.pb-head-acts', {}, sw, h('button.pb-switch', { type: 'button', dataset: { act: 'board-files' }, onclick: () => this.hooks?.onFiles?.() }, ic('i-folder'), 'Open in Files'))));
  }

  #row({ kind, title, add, none }, b) {
    const list = b[kind], sec = SECTION_OF[kind], edits = kind === 'video' ? b.edits : [];
    const count = kind === 'video' ? [list.length ? countOf(list.length, 'video') : null, edits.length ? countOf(edits.length, 'edit') : null].filter(Boolean).join(' · ') : String(list.length || '');
    const head = h('div.pb-rowhead', {},
      h('span.pb-rowicon', {}, ic(KIND_ICON[kind])), h('h3', {}, title), h('small', {}, count),
      h('button.pb-new', { type: 'button', dataset: { act: `new-${sec}` }, onclick: () => this.hooks?.onNew?.(sec) }, ic('i-plus'), h('span', {}, add)));
    let body;
    if (!list.length && !edits.length) body = h('p.pb-none', {}, none);
    else if (kind === 'audio') body = h('div.pb-songs', {}, ...list.slice(0, 6).map((e) => this.#song(e, b)), list.length > 6 ? this.#more(list.length - 6, 'songs') : null);
    else body = h(`div.pb-strip.k-${kind === '3d' ? 'd3' : kind}`, {}, ...edits.map((x) => this.#edit(x)), ...list.slice(0, STRIP).map((e) => this.#tile(e, b)), list.length > STRIP ? this.#more(list.length - STRIP, '') : null);
    return h('section.pb-row', { dataset: { kind, sec } }, head, body);
  }

  #more(n, word) {
    return h('button.pb-more', { type: 'button', dataset: { act: 'board-more' }, onclick: () => this.hooks?.onFiles?.() }, `+${n} more${word ? ` ${word}` : ''}`);
  }

  /** The picture that stands for a result: its own, a clip's frame, a model's still. */
  #thumb(e, size) {
    const f = mainFile(e) || e.images[0];
    return posterUrl(f, { size, v: f.v ?? e.promptId ?? e.id });
  }

  #marks(e, b) {
    const made = madeKinds(b, e);
    return made.length ? h('span.pb-marks', { title: 'Already used' }, ...made.map((k) => h('span', { dataset: { kind: k } }, ic(KIND_ICON[k])))) : null;
  }

  #tile(e, b) {
    const from = b.from(e), kind = kindOf(e);
    const img = h('img', { src: this.#thumb(e), alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => { img.replaceWith(ic(KIND_ICON[kind])); }, { once: true });
    const src = from ? h('img.pb-from', { src: this.#thumb(from), alt: '', title: 'Made from this', loading: 'lazy' }) : null;
    src?.addEventListener('error', () => src.remove(), { once: true });
    return h(`button.pb-tile${this.sel === e.id ? '.on' : ''}`, { type: 'button', dataset: { id: e.id }, 'aria-label': this.#name(e), 'aria-pressed': String(this.sel === e.id), onclick: () => this.select(e.id) },
      img, this.#marks(e, b), src);
  }

  #edit(x) {
    return h('button.pb-tile.pb-edit', { type: 'button', dataset: { edit: x.id }, 'aria-label': `Edit: ${x.name}`, onclick: () => this.hooks?.onOpenEdit?.(x.id) },
      ic('i-film-edit'), h('span.pb-edit-name', {}, `Edit · ${x.name}`), h('span.pb-len', {}, editLength(x.duration)));
  }

  #song(e, b) {
    const f = mainFile(e), dur = lengthOf(e, f), from = b.from(e);
    const cover = h('span.pb-song-cover', {}, ic('i-music'));
    if (f.cover) cover.append(h('img', { src: coverUrl(f), alt: '', loading: 'lazy' }));
    return h(`button.pb-song${this.sel === e.id ? '.on' : ''}`, { type: 'button', dataset: { id: e.id }, 'aria-pressed': String(this.sel === e.id), onclick: () => this.select(e.id) },
      cover,
      h('span.pb-song-t', {}, h('b', {}, titleOf(e, f)), h('small', {}, from ? `For ${this.#name(from)}` : String(e.prompt || '').replace(/\s+/g, ' ').trim())),
      h('span.pb-song-len', {}, dur ? fmtTime(dur) : ''));
  }

  #name(e) {
    const kind = kindOf(e), f = mainFile(e);
    if (kind === 'audio') return titleOf(e, f);
    const text = String(e.prompt || '').replace(/\s+/g, ' ').trim();
    const word = { image: 'Picture', video: 'Clip', '3d': '3D model' }[kind];
    return text ? `${word}: ${text.length > 48 ? `${text.slice(0, 48)}…` : text}` : word;
  }

  // ---- the "use it" panel -------------------------------------------------------------
  select(id) {
    this.sel = this.sel === id ? null : id;
    for (const el of this.body.querySelectorAll('[data-id]')) { const on = el.dataset.id === this.sel; el.classList.toggle('on', on); el.setAttribute('aria-pressed', String(on)); }
    this.#paintUse(this.board);
  }

  #closeSheet() { const l = this.layer; this.layer = null; l?.release(); }

  #paintUse(b) {
    const e = this.sel ? this.entries.find((x) => x.id === this.sel) : null;
    const wide = document.body.classList.contains('shell-wide');
    this.use.hidden = !e; this.scrim.hidden = !e || wide;
    this.root.classList.toggle('using', !!e);
    if (!e) { this.#closeSheet(); this.use.replaceChildren(); return; }
    // On a narrow screen the panel is a sheet: Back closes it.
    if (!wide && !this.layer) this.layer = openLayer(() => { this.layer = null; this.sel = null; this.render(); }, { panel: this.use });
    if (wide) this.#closeSheet();
    const kind = kindOf(e), from = b.from(e), made = b.made(e);
    const list = b[kind].includes(e) ? b[kind] : [e];
    const open = () => this.hooks?.onOpen?.(e, list);
    const img = h('img', { src: this.#thumb(e, 'lg'), alt: '' });
    img.addEventListener('error', () => img.replaceWith(ic(KIND_ICON[kind])), { once: true });
    const hand = (x) => h('button.pb-act', { type: 'button', dataset: { act: x.act, kind: x.kind }, onclick: (ev) => this.hooks?.onHandOff?.(e, x, ev.currentTarget) },
      h('span.pb-act-icon', {}, ic(x.target === 'editor' ? 'i-film-edit' : KIND_ICON[x.kind])), h('span.pb-act-t', {}, h('b', {}, x.label), h('small', {}, x.sub)), ic('i-chevron-right'));
    const mini = (x) => { const t = h('button.pb-mini', { type: 'button', dataset: { id: x.id, kind: kindOf(x) }, 'aria-label': this.#name(x), onclick: () => { this.sel = null; this.select(x.id); } }, h('img', { src: this.#thumb(x), alt: '', loading: 'lazy' }), h('span', {}, ic(KIND_ICON[kindOf(x)]))); t.querySelector('img').addEventListener('error', (ev) => ev.target.remove(), { once: true }); return t; };
    const what = { image: 'picture', video: 'clip', '3d': 'model', audio: 'song' }[kind];
    this.use.dataset.kind = kind;
    this.use.replaceChildren(...[
      h('button.pb-use-x', { type: 'button', 'aria-label': 'Close', dataset: { act: 'use-close' }, onclick: () => this.select(null) }, ic('i-x')),
      h(`button.pb-use-pic.k-${kind === '3d' ? 'd3' : kind}`, { type: 'button', 'aria-label': `Open: ${this.#name(e)}`, dataset: { act: 'use-open' }, onclick: open }, img),
      h('p.pb-use-name', {}, this.#name(e).replace(/^[^:]+: /, '')),
      h('small.pb-use-h', {}, `Use this ${what}`),
      h('button.pb-act', { type: 'button', dataset: { act: 'open', kind }, onclick: open },
        h('span.pb-act-icon', {}, ic(kind === 'image' ? 'i-image' : 'i-play')), h('span.pb-act-t', {}, h('b', {}, kind === 'image' ? 'Open it' : kind === '3d' ? 'Open the model' : 'Play it'), h('small', {}, 'Save, share, favorite and more are in there')), ic('i-chevron-right')),
      ...HANDOFFS[kind].map(hand),
      from ? h('small.pb-use-h', {}, 'Made from') : null, from ? h('div.pb-minis', {}, mini(from)) : null,
      made.length ? h('small.pb-use-h', {}, 'Already made from it') : null, made.length ? h('div.pb-minis', {}, ...made.slice(0, 8).map(mini)) : null].filter(Boolean));
    this.use.scrollTop = 0;
  }
}
