// editor.js - the video editor screen: header (name, saved, undo, shape,
// Export), the media panel (beside the preview on a wide screen, a sheet behind
// "Add media" otherwise), the preview, the timeline and the tool bar. Changes are
// saved on their own 1.5 s after the last one, and kept on this device while the
// PC cannot be reached. The files put into an edit are never changed.
import { h, toast } from '../dom.js';
import { getHistory } from '../../api.js';
import { posterUrl } from '../../comfy-client.js';
import { fileKind } from '../../lib/outputs.js';
import { loadProjects, projectsCache, projectLabel } from '../projects.js';
import { Sheet } from '../history-view.js';
import * as M from '../../lib/edit-model.js';
import { api } from './editor-api.js';
import { MediaStore, keyOf } from './media-store.js';
import { Stage } from './stage.js';
import { Timeline, clipName } from './timeline.js';
import { titlePng } from './title-draw.js';

const WIDE = '(min-width: 900px) and (orientation: landscape)';
const icon = (n) => h(`i.i.i-${n}`, { 'aria-hidden': 'true' });
const fmt = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const backupKey = (id) => `editBackup:${id}`;
const readBackup = (id) => { try { return JSON.parse(localStorage.getItem(backupKey(id))); } catch { return null; } };
const PICK_KINDS = [['video', 'Video', 'film'], ['audio', 'Audio', 'music'], ['image', 'Images', 'images']];

/** The files of a History entry the editor can use: [{ h, name, kind, ref }]. */
export function editableFiles(e) {
  return [...(e.files || []), ...(e.images || [])].flatMap((f) => {
    if (!f?.filename || (f.type || 'output') !== 'output') return [];
    const k = fileKind(f);
    const kind = k === 'video' && !/\.gif$/i.test(f.filename) ? 'video' : k === 'audio' ? 'audio' : /\.(png|jpe?g|webp|bmp)$/i.test(f.filename) ? 'image' : null;
    return kind ? [{ h: e.id, name: f.filename, kind, ref: f, project: e.project ?? null, folder: e.folder || '', prompt: e.prompt || '', at: e.createdAt }] : [];
  });
}

export class Editor {
  /** hooks: { onClose(), onPlayResult(file, meta) } */
  constructor(host, hooks = {}) {
    this.host = host; this.hooks = hooks;
    this.doc = null; this.rev = 0;
  }

  get isOpen() { return !!this.doc; }

  /** Loads the edit and builds the screen. false = it could not be opened. */
  async open(id) {
    let server = null, error = null;
    try { server = await api.get(id); } catch (e) { error = e; }
    const backup = readBackup(id);
    if (!server && !(backup && error && error.status !== 404)) { toast(error.message, 6000); return false; }
    let doc = server, rev = server?.rev, dirty = false;
    if (backup?.doc) {
      if (!server || backup.rev === server.rev) { doc = backup.doc; rev = backup.rev; dirty = true; } else if (await this.#conflict(backup.doc, server)) { doc = server; } else return false;
    }
    this.doc = M.sanitize(doc); this.rev = rev; this.dirty = dirty; this.saving = false; this.undoStack = []; this.redoStack = [];
    this.snapshot = JSON.stringify(this.doc);
    await loadProjects().catch(() => null);
    this.#build();
    this.#apply();
    if (dirty) this.#saveSoon();
    api.exportStatus().then((s) => { if (this.doc && s.state === 'running' && s.edit === this.doc.id) this.openExport(); }).catch(() => {});
    return true;
  }

  close() {
    if (!this.doc) return;
    this.stage.pause();
    this.#save();
    cancelAnimationFrame(this.raf);
    clearInterval(this.exportTimer);
    this.stage.destroy(); this.timeline.stopFling(); this.media.close();
    this.mq.removeEventListener('change', this.onLayout);
    document.removeEventListener('keydown', this.onKey);
    document.removeEventListener('visibilitychange', this.onHide);
    this.closeSheet();
    this.root.remove();
    this.doc = null;
  }

  // ---------- building ----------
  #build() {
    this.media = new MediaStore(() => this.#mediaChanged());
    this.stage = new Stage(this.media, () => this.#paintPlay());
    this.timeline = new Timeline(this.media, {
      time: () => this.stage.T,
      onStart: () => { if (this.stage.playing) this.stage.pause(); },
      onScrub: (t) => this.stage.scrub(t),
      onStop: (t) => this.stage.show(t),
      onSelect: () => this.#paintTools(),
      onChange: () => this.commit(),
      onTrans: (i) => this.openTransition(i),
      onText: (id) => this.openText(id),
    });
    const btn = (act, label, i, fn, cls = '') => h(`button.btn.icon${cls}`, { type: 'button', title: label, 'aria-label': label, dataset: { act }, onclick: fn }, icon(i));
    this.nameEl = h('button.ed-name', { type: 'button', dataset: { act: 'rename' }, onclick: () => this.rename() });
    this.savedEl = h('span.ed-saved');
    this.undoBtn = btn('undo', 'Undo', 'undo-2', () => this.undo());
    this.redoBtn = btn('redo', 'Redo', 'redo-2', () => this.redo());
    this.shapeBtn = h('button.btn.ed-shape', { type: 'button', title: 'Frame shape', dataset: { act: 'shape' }, onclick: () => this.openShape() });
    const head = h('div.ed-head', {},
      btn('back', 'Back to Edits', 'chevron-left', () => this.hooks.onClose?.()),
      h('div.ed-title', {}, this.nameEl, this.savedEl),
      h('span.spacer'), this.undoBtn, this.redoBtn, this.shapeBtn,
      h('button.btn.ed-export', { type: 'button', dataset: { act: 'export' }, onclick: () => this.openExport() }, icon('download'), h('span', {}, 'Export')));

    this.timeEl = h('span.ed-time');
    this.playBtn = h('button.btn.ed-play', { type: 'button', 'aria-label': 'Play', dataset: { act: 'play' }, onclick: () => { this.timeline.stopFling(); this.stage.toggle(); } }, icon('play'));
    const controls = h('div.ed-controls', {}, this.timeEl,
      h('div.ed-transport', {}, btn('prev', 'Previous clip', 'skip-back', () => this.jump(-1)), this.playBtn, btn('next', 'Next clip', 'skip-forward', () => this.jump(1))),
      btn('fullscreen', 'Full screen', 'maximize', () => this.fullscreen()));
    this.preview = h('div.ed-preview', {}, this.stage.root, controls);
    this.panel = h('div.ed-media');
    this.tools = h('div.ed-tools');
    this.root = h('div.ed', {}, head, h('div.ed-main', {}, this.panel, this.preview), this.timeline.root, this.tools);
    this.host.append(this.root);

    this.mq = window.matchMedia(WIDE);
    this.onLayout = () => { this.closeSheet(); this.panel.hidden = !this.mq.matches; if (this.mq.matches) this.#buildPicker(this.panel); this.timeline.position(this.stage.T); };
    this.mq.addEventListener('change', this.onLayout);
    this.onLayout();
    this.onKey = (e) => this.#key(e);
    document.addEventListener('keydown', this.onKey);
    this.onHide = () => { if (document.hidden) { this.stage.pause(); this.#save(); } };
    document.addEventListener('visibilitychange', this.onHide);
    const frame = () => {
      if (!this.doc) return;
      const t = this.stage.tick();
      this.timeline.position(t);
      const text = `${fmt(t)} / ${fmt(M.layout(this.doc).total)}`;
      if (text !== this.timeText) { this.timeText = text; this.timeEl.replaceChildren(h('b', {}, fmt(t)), ` / ${fmt(M.layout(this.doc).total)}`); }
      this.raf = requestAnimationFrame(frame);
    };
    this.timeText = '';
    this.raf = requestAnimationFrame(frame);
  }

  #paintPlay() {
    this.playBtn.replaceChildren(icon(this.stage.playing ? 'pause' : 'play'));
    this.playBtn.setAttribute('aria-label', this.stage.playing ? 'Pause' : 'Play');
  }

  #mediaChanged() {
    if (!this.doc) return;
    this.timeline.render();
    if (!this.stage.playing) this.stage.show(this.stage.T);
    this.#paintTools();
  }

  /** The doc on screen: preview, timeline, header, tools. */
  #apply() {
    const d = this.doc;
    if (this.timeline.selected && !M.trackOf(d, this.timeline.selected)) this.timeline.selected = null;
    this.media.want([...d.video, ...d.music].map((c) => c.src));
    this.stage.setDoc(d);
    this.stage.show(this.stage.T);
    this.timeline.render(d);
    this.timeline.position(this.stage.T);
    this.nameEl.textContent = d.name;
    this.shapeBtn.replaceChildren(h('span', {}, `${d.aspect} · ${d.res}p`), icon('chevron-down'));
    this.undoBtn.disabled = !this.undoStack.length;
    this.redoBtn.disabled = !this.redoStack.length;
    this.#paintSaved();
    this.#paintTools();
    this.#paintInEdit();
  }

  // ---------- changes, undo, saving ----------
  /** The doc was changed in place: remember the step before it and save. */
  commit() {
    this.doc = M.sanitize(this.doc);
    const now = JSON.stringify(this.doc);
    if (now === this.snapshot) return this.#apply();
    this.undoStack.push(this.snapshot);
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.snapshot = now;
    this.#changed();
  }
  #changed() { this.dirty = true; this.#keep(); this.#apply(); this.#saveSoon(); }
  #restore(from, to) {
    if (!from.length) return;
    to.push(this.snapshot);
    this.snapshot = from.pop();
    this.doc = JSON.parse(this.snapshot);
    this.#changed();
  }
  undo() { this.#restore(this.undoStack, this.redoStack); }
  redo() { this.#restore(this.redoStack, this.undoStack); }

  #keep() { try { localStorage.setItem(backupKey(this.doc.id), JSON.stringify({ rev: this.rev, doc: this.doc })); } catch { /* full: the PC copy still gets it */ } }
  #saveSoon(ms = 1500) { clearTimeout(this.saveTimer); this.saveTimer = setTimeout(() => this.#save(), ms); this.#paintSaved(); }
  async #save() {
    clearTimeout(this.saveTimer);
    if (!this.doc || !this.dirty || this.saving) return this.saving;
    const doc = this.doc, sent = this.snapshot;
    this.dirty = false;
    this.saving = (async () => {
      try {
        const r = await api.save(doc.id, doc, this.rev);
        this.rev = r.rev; this.offline = false;
        if (this.snapshot === sent) localStorage.removeItem(backupKey(doc.id)); else if (this.doc?.id === doc.id) this.#keep();
      } catch (e) {
        this.dirty = true;
        if (e.status === 409 && e.current) {
          this.saving = false;
          const load = await this.#conflict(doc, e.current);
          if (this.doc?.id !== doc.id) return;
          if (load) { this.doc = M.sanitize(e.current); this.rev = e.current.rev; this.snapshot = JSON.stringify(this.doc); this.dirty = false; this.undoStack = []; this.redoStack = []; localStorage.removeItem(backupKey(doc.id)); this.#apply(); } else { localStorage.removeItem(backupKey(doc.id)); this.dirty = false; this.hooks.onClose?.(); }
          return;
        }
        if (e.status === 403) { this.dirty = false; toast(e.message, 8000); return; }
        this.offline = true;
        if (this.doc?.id === doc.id) { this.#keep(); this.saveTimer = setTimeout(() => this.#save(), 5000); }
      } finally {
        this.saving = false;
        if (this.doc?.id === doc.id) { this.#paintSaved(); if (this.dirty && !this.offline && this.snapshot !== sent) this.#saveSoon(); }
      }
    })();
    this.#paintSaved();
    return this.saving;
  }
  #paintSaved() {
    const where = projectLabel(this.doc.project, this.doc.folder);
    this.savedEl.textContent = `${this.offline ? 'Kept on this device (PC not reachable)' : this.dirty || this.saving ? 'Saving…' : 'Saved'} · ${where}`;
  }

  /** Changed elsewhere. true = load the PC's; false = mine was saved as a copy. */
  async #conflict(mine, theirs) {
    const load = await new Promise((resolve) => {
      const s = new Sheet();
      const pick = (v) => { s.close(); resolve(v); };
      s.open('This edit was changed on another device', [h('div.sp-actions', {},
        h('button.btn', { type: 'button', dataset: { act: 'load-theirs' }, onclick: () => pick(true) }, 'Load theirs'),
        h('button.btn.primary', { type: 'button', dataset: { act: 'save-copy' }, onclick: () => pick(false) }, 'Save mine as a copy'))]);
      s.scrim.onclick = null;
    });
    if (!load) {
      try { const c = await api.create({ ...mine, name: `${theirs.name} (copy)`.slice(0, 80) }); toast(`Saved as "${c.name}"`); localStorage.removeItem(backupKey(theirs.id)); } catch (e) { toast(e.message, 8000); return true; }
    } else localStorage.removeItem(backupKey(theirs.id));
    return load;
  }

  // ---------- tools ----------
  #selected() {
    const id = this.timeline.selected, track = id && M.trackOf(this.doc, id);
    return track ? { id, track, clip: this.doc[track].find((c) => c.id === id) } : null;
  }

  #paintTools() {
    const sel = this.#selected();
    const tool = (act, label, i, fn, disabled = false) => h('button.ed-tool', { type: 'button', disabled, dataset: { act }, onclick: fn }, icon(i), h('span', {}, label));
    if (!sel) {
      this.tools.replaceChildren(
        tool('add-media', 'Add media', 'plus', () => this.openPicker('video')),
        tool('audio', 'Audio', 'music', () => this.openPicker('audio')),
        tool('text', 'Text', 'type', () => this.openText()),
        tool('transitions', 'Transitions', 'blend', () => this.openTransition(), this.doc.video.length < 2),
        tool('split', 'Split', 'scissors', () => this.split(), !this.doc.video.length));
      return;
    }
    const c = sel.clip, name = sel.track === 'text' ? c.text : clipName(c);
    const info = h('div.ed-sel', {}, h('b', {}, name), h('small', {}, `${c.len.toFixed(1)} s${sel.track !== 'text' && c.kind !== 'image' ? ` of ${c.max.toFixed(1)} s` : ''}`));
    const sound = sel.track === 'music' || (sel.track === 'video' && c.kind === 'video');
    this.tools.replaceChildren(...[info,
      sel.track === 'text' ? tool('edit-text', 'Edit', 'pencil', () => this.openText(sel.id)) : null,
      tool('split', 'Split', 'scissors', () => this.split()),
      sound ? tool('volume', 'Volume', 'volume-2', () => this.openSound(sel.id, 'volume')) : null,
      sel.track !== 'text' ? tool('fade', 'Fade in/out', 'fade', () => this.openSound(sel.id, 'fade'), !sound) : null,
      tool('duplicate', 'Duplicate', 'copy', () => { this.timeline.selected = M.duplicate(this.doc, sel.id); this.commit(); }),
      tool('delete', 'Delete', 'trash-2', () => { M.remove(this.doc, sel.id); this.timeline.selected = null; this.commit(); })].filter(Boolean));
  }

  split() {
    const t = this.stage.T;
    let id = this.timeline.selected;
    if (!id) id = this.doc.video[M.clipAt(this.doc, t)]?.id;
    if (!id || !M.split(this.doc, id, t)) return toast('Move the playhead inside the clip first');
    this.commit();
  }

  jump(dir) {
    const marks = [...M.layout(this.doc).starts, M.layout(this.doc).total];
    const t = this.stage.T;
    const to = dir > 0 ? marks.find((m) => m > t + 0.05) ?? marks.at(-1) : [...marks].reverse().find((m) => m < t - 0.3) ?? 0;
    this.stage.pause(); this.timeline.stopFling();
    this.stage.show(to);
  }

  fullscreen() {
    const el = this.stage.root;
    if (document.fullscreenElement) document.exitFullscreen(); else el.requestFullscreen?.().catch(() => {});
  }

  #key(e) {
    if (!this.doc || this.sheet || e.target.closest?.('input, textarea, select') || document.body.classList.contains('viewer-open')) return;
    const k = e.key.toLowerCase();
    if (k === ' ') { e.preventDefault(); this.stage.toggle(); }
    else if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); }
    else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); this.redo(); }
    else if (k === 's' && !e.ctrlKey) this.split();
    else if ((k === 'delete' || k === 'backspace') && this.timeline.selected) { M.remove(this.doc, this.timeline.selected); this.timeline.selected = null; this.commit(); }
  }

  // ---------- sheets ----------
  openSheet(title, rows, cls = '') {
    this.closeSheet();
    this.stage.pause();
    const s = new Sheet();
    const close = s.close.bind(s);
    s.close = () => { close(); if (this.sheet === s) { this.sheet = null; s.onClose?.(); } };
    s.open(title, rows);
    s.el.classList.add('ed-sheet');
    if (cls) s.el.classList.add(cls);
    return (this.sheet = s);
  }
  closeSheet() { this.sheet?.close(); }

  rename() {
    const input = h('input.sheet-input', { type: 'text', value: this.doc.name, maxlength: 80, 'aria-label': 'Edit name' });
    const save = () => { const n = input.value.trim(); this.closeSheet(); if (n) { this.doc.name = n; this.commit(); } };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    this.openSheet('Name this edit', [input, h('div.sp-actions', {}, h('button.btn.primary', { type: 'button', dataset: { act: 'save-name' }, onclick: save }, 'Save'))]);
    input.focus(); input.select();
  }

  #choice(list, current, pick) {
    return h('div.htags', {}, ...list.map(([v, label]) => h(`button.htag${v === current ? '.on' : ''}`, { type: 'button', dataset: { v: String(v) }, onclick: (e) => { for (const b of e.currentTarget.parentNode.children) b.classList.toggle('on', b === e.currentTarget); pick(v); } }, label)));
  }

  openShape() {
    this.openSheet('Frame shape', [
      this.#choice(Object.keys(M.ASPECTS).map((a) => [a, a]), this.doc.aspect, (v) => { this.doc.aspect = v; this.commit(); }),
      h('div.hsec', {}, 'Quality'),
      this.#choice(M.RESOLUTIONS.map((r) => [r, `${r}p`]), this.doc.res, (v) => { this.doc.res = v; this.commit(); }),
    ]);
  }

  /** The join after clip i (no i: the one nearest the playhead). */
  openTransition(i) {
    if (this.doc.video.length < 2) return toast('Add a second clip first');
    if (i === undefined) {
      const { starts } = M.layout(this.doc);
      i = 0;
      for (let j = 1; j < this.doc.video.length - 1; j++) if (Math.abs(starts[j + 1] - this.stage.T) < Math.abs(starts[i + 1] - this.stage.T)) i = j;
    }
    const clip = () => this.doc.video[i];
    let type = clip().trans?.type || 'none', d = clip().trans?.d || M.TRANS_D;
    const set = () => { clip().trans = type === 'none' ? null : { type, d }; this.commit(); };
    const out = h('output', {}, `${d.toFixed(1)} s`);
    const range = h('input', { type: 'range', min: 0.2, max: 2, step: 0.1, value: d, 'aria-label': 'Transition length', oninput: (e) => { d = Number(e.target.value); out.textContent = `${d.toFixed(1)} s`; }, onchange: set });
    this.openSheet(`Between ${clipName(clip())} and ${clipName(this.doc.video[i + 1])}`, [
      this.#choice([['none', 'Cut'], ['fade', 'Crossfade'], ['black', 'Fade to black']], type, (v) => { type = v; set(); }),
      h('div.ed-field', {}, h('span', {}, 'Length'), range, out),
    ]);
  }

  openSound(id, what) {
    const clip = () => { const t = M.trackOf(this.doc, id); return t && this.doc[t].find((c) => c.id === id); };
    const c = clip();
    if (!c) return;
    const slider = (label, key, min, max, step, show) => {
      const out = h('output', {}, show(c[key]));
      return h('div.ed-field', {}, h('span', {}, label), h('input', { type: 'range', min, max, step, value: c[key], 'aria-label': label, dataset: { key }, oninput: (e) => { out.textContent = show(Number(e.target.value)); }, onchange: (e) => { const x = clip(); if (x) { x[key] = Number(e.target.value); this.commit(); } } }), out);
    };
    const secs = (v) => `${v.toFixed(1)} s`;
    this.openSheet(what === 'fade' ? 'Fade in / out' : 'Volume', what === 'fade'
      ? [slider('Fade in', 'fi', 0, 5, 0.1, secs), slider('Fade out', 'fo', 0, 5, 0.1, secs)]
      : [slider('Volume', 'vol', 0, 2, 0.05, (v) => `${Math.round(v * 100)}%`)]);
  }

  openText(id) {
    const old = id && this.doc.text.find((t) => t.id === id);
    let pos = old?.pos || 'bottom';
    const input = h('textarea.sheet-input', { rows: 2, maxlength: 200, placeholder: 'Title', 'aria-label': 'Title text' });
    input.value = old?.text || '';
    input.addEventListener('keydown', (e) => e.stopPropagation());
    const save = () => {
      const text = input.value.trim();
      this.closeSheet();
      if (old) { const t = this.doc.text.find((x) => x.id === id); if (!t) return; if (text) Object.assign(t, { text, pos }); else M.remove(this.doc, id); } else {
        if (!text) return;
        const t = { id: M.uid('t'), start: Math.round(this.stage.T * 1000) / 1000, len: 3, text, pos };
        this.doc.text.push(t);
        this.timeline.selected = t.id;
      }
      this.commit();
    };
    this.openSheet(old ? 'Edit title' : 'Add a title', [input,
      this.#choice([['top', 'Top'], ['center', 'Middle'], ['bottom', 'Bottom']], pos, (v) => { pos = v; }),
      h('div.sp-actions', {}, h('button.btn.primary', { type: 'button', dataset: { act: 'save-text' }, onclick: save }, old ? 'Save' : 'Add'))]);
    input.focus();
  }

  // ---------- media ----------
  openPicker(kind) {
    if (this.mq.matches) { this.pickKind = kind; this.#buildPicker(this.panel); this.panel.classList.add('flash'); setTimeout(() => this.panel.classList.remove('flash'), 600); return; }
    this.pickKind = kind;
    const box = h('div.ed-media');
    this.openSheet('Add media', [box], 'ed-media-sheet');
    this.#buildPicker(box);
  }

  async #entries(force = false) {
    if (!this.entriesP || force) this.entriesP = getHistory(false).then((s) => s.flatMap((x) => x.entries).flatMap(editableFiles).sort((a, b) => b.at - a.at)).catch((e) => { toast(e.message, 6000); this.entriesP = null; return []; });
    return this.entriesP;
  }

  async #buildPicker(box) {
    this.pickKind ||= 'video';
    const known = (projectsCache()?.projects || []).filter((p) => !p.missing);
    if (this.pickWhere === undefined) this.pickWhere = this.doc.project || 'all';
    const grid = h('div.ed-grid', {}, h('p.muted', {}, 'Loading…'));
    const where = h('select.ed-where', { 'aria-label': 'Folder', onchange: (e) => { this.pickWhere = e.target.value; this.#buildPicker(box); } },
      h('option', { value: 'all' }, 'All files'), ...known.map((p) => h('option', { value: p.id }, [...p.group, p.name].join(' › '))), h('option', { value: 'none' }, 'Unsorted'));
    where.value = this.pickWhere;
    const tabs = h('div.ed-tabs', { role: 'tablist' }, ...PICK_KINDS.map(([k, label, i]) => h(`button.btn${this.pickKind === k ? '.on' : ''}`, { type: 'button', role: 'tab', dataset: { kind: k }, onclick: () => { this.pickKind = k; this.#buildPicker(box); } }, icon(i), label)));
    box.replaceChildren(tabs, where, grid);
    const all = await this.#entries();
    if (!grid.isConnected) return;
    const list = all.filter((f) => f.kind === this.pickKind && (this.pickWhere === 'all' || (this.pickWhere === 'none' ? !f.project : f.project === this.pickWhere)));
    let shown = 0;
    const more = () => {
      for (const f of list.slice(shown, (shown += 60))) {
        const img = h('img', { alt: '', loading: 'lazy', decoding: 'async', src: posterUrl(f.ref, { v: f.ref.v ?? f.h }) });
        img.addEventListener('error', () => { img.hidden = true; }, { once: true });
        grid.append(h(`div.ed-item.${f.kind}`, { dataset: { src: keyOf(f) } },
          h('button.ed-thumb', { type: 'button', 'aria-label': `Preview ${clipName({ src: f })}`, onclick: () => this.openAdd(f) }, img, f.kind === 'audio' ? h('span.ed-item-name', {}, clipName({ src: f })) : null),
          h('button.ed-add', { type: 'button', 'aria-label': `Add ${clipName({ src: f })}`, dataset: { act: 'quick-add' }, onclick: () => this.add(f, 'end') }, icon('plus'))));
      }
      moreBtn.hidden = shown >= list.length;
    };
    const moreBtn = h('button.btn.ed-more', { type: 'button', onclick: more }, 'More');
    grid.replaceChildren();
    if (!list.length) grid.append(h('p.muted', {}, 'Nothing here yet.'));
    box.append(moreBtn);
    more();
    this.#paintInEdit();
  }

  #paintInEdit() {
    if (!this.doc) return;
    const used = new Set([...this.doc.video, ...this.doc.music].map((c) => keyOf(c.src)));
    for (const el of document.querySelectorAll('.ed-item')) el.classList.toggle('in-edit', used.has(el.dataset.src));
  }

  /** Look at it first, then add at the playhead or at the end. */
  openAdd(f) {
    const view = h('div.ed-add-view', {}, h('p.muted', {}, 'Getting it ready…'));
    const at = h('button.btn', { type: 'button', dataset: { act: 'add-here' }, onclick: () => { this.closeSheet(); this.add(f, 'playhead'); } }, 'Add at playhead');
    const end = h('button.btn.primary', { type: 'button', dataset: { act: 'add-end' }, onclick: () => { this.closeSheet(); this.add(f, 'end'); } }, f.kind === 'audio' ? 'Add to music' : 'Add to end');
    this.openSheet(clipName({ src: f }), [view, h('div.sp-actions', {}, f.kind === 'audio' ? null : at, end)]);
    this.media.wait({ h: f.h, name: f.name }).then((m) => {
      if (!view.isConnected) return;
      if (m?.state !== 'ready') return view.replaceChildren(h('p.muted', {}, m?.error || 'This file is gone from the PC.'));
      if (m.kind === 'image') return view.replaceChildren(h('img', { src: m.url, alt: '' }));
      const player = h(m.kind === 'audio' ? 'audio' : 'video', { src: m.url, controls: true, playsInline: true });
      if (m.kind === 'video') player.addEventListener('loadedmetadata', () => { player.currentTime = M.PAD; }, { once: true });
      view.replaceChildren(player);
    });
  }

  /** where: 'playhead' | 'end'. Waits for the PC's copy (its length), then puts it in. */
  async add(f, where = 'end') {
    const src = { h: f.h, name: f.name };
    const at = this.stage.T, id = this.doc.id;
    if (this.media.get(src)?.state !== 'ready') toast('Getting it ready…', 2500);
    const m = await this.media.wait(src);
    if (this.doc?.id !== id) return;
    if (!m || m.state !== 'ready') return toast(m?.error || 'This file is gone from the PC.', 6000);
    const item = { ...src, kind: m.kind, dur: m.dur };
    if (m.kind === 'audio') {
      let start = at;
      for (const c of this.doc.music) if (start < c.start + c.len && start + 0.1 > c.start) start = c.start + c.len;
      const clip = M.musicClip(item, start);
      this.doc.music.push(clip);
    } else {
      const clip = M.videoClip(item);
      const i = where === 'playhead' ? M.insertIndex(this.doc, at) : this.doc.video.length;
      this.doc.video.splice(i, 0, clip);
      if (this.doc.video.length === 1 && !this.undoStack.length && m.height > m.width) this.doc.aspect = '9:16'; // a first upright clip sets an upright frame
    }
    this.commit();
    toast('Added');
  }

  // ---------- export ----------
  openExport() {
    clearInterval(this.exportTimer);
    const bar = h('i'), step = h('p.muted');
    const body = h('div.ed-export-body');
    const sheet = this.openSheet('Export video', [body], 'ed-export-sheet');
    sheet.onClose = () => clearInterval(this.exportTimer);
    const setup = (error) => body.replaceChildren(...[
      error ? h('p.ed-error', {}, error) : null,
      h('div.hsec', {}, 'Shape'), this.#choice(Object.keys(M.ASPECTS).map((a) => [a, a]), this.doc.aspect, (v) => { this.doc.aspect = v; this.commit(); }),
      h('div.hsec', {}, 'Quality'), this.#choice(M.RESOLUTIONS.map((r) => [r, `${r}p`]), this.doc.res, (v) => { this.doc.res = v; this.commit(); }),
      h('p.muted', {}, `${fmt(M.layout(this.doc).total)} · saved in Files, in ${projectLabel(this.doc.project, this.doc.folder)}`),
      h('div.sp-actions', {}, h('button.btn.primary', { type: 'button', disabled: !this.doc.video.length, dataset: { act: 'start-export' }, onclick: go }, 'Export'))].filter(Boolean));
    const running = () => body.replaceChildren(step, h('div.ed-progress', {}, bar), h('p.muted', {}, 'You can close this: the PC carries on.'),
      h('div.sp-actions', {}, h('button.btn.danger', { type: 'button', dataset: { act: 'cancel-export' }, onclick: async () => { await api.exportCancel().catch((e) => toast(e.message, 6000)); clearInterval(this.exportTimer); setup(); } }, 'Cancel')));
    const done = (s) => body.replaceChildren(h('p', {}, `Done: ${s.result.file.filename}`), h('div.sp-actions', {},
      h('button.btn', { type: 'button', onclick: () => this.closeSheet() }, 'Close'),
      h('button.btn.primary', { type: 'button', dataset: { act: 'play-export' }, onclick: () => { this.closeSheet(); this.hooks.onPlayResult?.(s.result.file, { historyId: s.result.historyId, prompt: this.doc.name }); } }, 'Play')));
    const paint = (s) => {
      if (s.state === 'running') { step.textContent = `${s.step} · ${Math.round(s.progress * 100)}%`; bar.style.width = `${s.progress * 100}%`; return; }
      clearInterval(this.exportTimer);
      if (s.state === 'done') done(s); else setup(s.state === 'error' ? s.error : '');
    };
    const poll = () => { clearInterval(this.exportTimer); this.exportTimer = setInterval(async () => { try { paint(await api.exportStatus()); } catch { /* PC away for a moment */ } }, 700); };
    const go = async () => {
      try {
        const size = M.frameSize(this.doc);
        const titles = this.doc.text.map((t) => ({ id: t.id, png: titlePng(t, size) }));
        const s = await api.exportStart(this.doc, titles);
        running(); paint(s); poll();
      } catch (e) { setup(e.message); }
    };
    setup();
    api.exportStatus().then((s) => { if (this.sheet === sheet && s.state === 'running' && s.edit === this.doc.id) { running(); paint(s); poll(); } }).catch(() => {});
  }
}
