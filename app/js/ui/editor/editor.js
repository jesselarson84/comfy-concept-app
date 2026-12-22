// editor.js - the video editor screen: header (name, saved, undo, shape,
// Export), the media panel (beside the preview on a wide screen, a sheet behind
// "Add media" otherwise: tap files to pick them, then Import), the preview with
// its buttons (play, undo / redo, full screen), the timeline and the tool bar. Changes are
// saved on their own 1.5 s after the last one, and kept on this device while the
// PC cannot be reached. The files put into an edit are never changed.
import { h, toast } from '../dom.js';
import { getHistory } from '../../api.js';
import { posterUrl } from '../../comfy-client.js';
import { fileKind } from '../../lib/outputs.js';
import { loadProjects, projectsCache, projectLabel } from '../projects.js';
import { Sheet } from '../history-view.js';
import { dropdown } from '../dropdown.js';
import * as M from '../../lib/edit-model.js';
import { api } from './editor-api.js';
import { MediaStore, keyOf } from './media-store.js';
import { Stage } from './stage.js';
import { Timeline, clipName } from './timeline.js';
import { titlePng } from './title-draw.js';
import { aspectPicker } from './aspect-picker.js';

const WIDE = '(min-width: 900px) and (orientation: landscape)';
const icon = (n) => h(`i.i.i-${n}`, { 'aria-hidden': 'true' });
// Batch 42: round to tenths first, then split: 59.96 s is 1:00.0, not 0:60.0
const fmt = (s) => { const t = Math.max(0, Math.round((Number(s) || 0) * 10)); return `${Math.floor(t / 600)}:${((t % 600) / 10).toFixed(1).padStart(4, '0')}`; };
const backupKey = (id) => `editBackup:${id}`;
const readBackup = (id) => { try { return JSON.parse(localStorage.getItem(backupKey(id))); } catch { return null; } };
/** The id of an export followed on this device whose end was not shown in its window yet ('' = none). */
const unseenExport = {
  get id() { try { return localStorage.getItem('editExport') || ''; } catch { return ''; } },
  set id(v) { try { if (v) localStorage.setItem('editExport', v); else localStorage.removeItem('editExport'); } catch { /* then only the note tells */ } },
};
const LABELS = { trim: 'trim clip', move: 'move clip' };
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
  /** hooks: { onClose(), onPlayResult(file, meta), onExported() } */
  constructor(host, hooks = {}) {
    this.host = host; this.hooks = hooks;
    this.doc = null; this.rev = 0; this.picked = [];
    // Android Back: leaves the full screen preview, not the editor (a sheet's own layer handles Back for sheets, batch 43)
    window.addEventListener('popstate', () => {
      if (this.full && !history.state?.full) this.#setFull(false);
    });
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
    this.picked = [];
    this.doc = M.sanitize(doc); this.rev = rev; this.dirty = dirty; this.saving = false; this.undoStack = []; this.redoStack = []; this.undoNames = []; this.redoNames = [];
    this.snapshot = JSON.stringify(this.doc);
    await loadProjects().catch(() => null);
    this.#build();
    this.#apply();
    if (dirty) this.#saveSoon();
    api.exportStatus().then((s) => {
      if (!this.doc || s.edit !== this.doc.id) return;
      if (s.state === 'running') this.openExport();
      else if (unseenExport.id === s.id && this.told !== s.id) this.#exportEnded(s); // it ended while the app was closed
    }).catch(() => {});
    return true;
  }

  close() {
    if (!this.doc) return;
    this.stage.pause();
    this.#save();
    this.orphan = { id: this.doc.id, doc: this.doc, snapshot: this.snapshot }; // a save still running must finish this edit's last change (batch 40)
    cancelAnimationFrame(this.raf);
    this.stage.destroy(); this.timeline.stopFling(); this.media.close();
    this.mq.removeEventListener('change', this.onLayout);
    document.removeEventListener('keydown', this.onKey);
    document.removeEventListener('visibilitychange', this.onHide);
    window.removeEventListener('online', this.onOnline);
    this.closeSheet();
    this.full = false;
    this.root.remove();
    this.doc = null;
  }

  // ---------- building ----------
  #build() {
    this.media = new MediaStore(() => this.#mediaChanged());
    this.stage = new Stage(this.media, () => this.#paintPlay(), () => toast('Add a clip first, then press play', 2500));
    this.timeline = new Timeline(this.media, {
      time: () => this.stage.T,
      onStart: () => { if (this.stage.playing) this.stage.pause(); },
      onScrub: (t) => this.stage.scrub(t),
      onStop: (t) => this.stage.show(t),
      onSelect: () => this.#paintTools(),
      onChange: (label) => this.commit(LABELS[label] || label),
      onRetry: () => { toast('Trying that clip again…', 2000); this.media.retry(); },
      onTrans: (id) => this.openTransition(id),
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
      h('span.spacer'), this.shapeBtn,
      h('button.btn.ed-export', { type: 'button', dataset: { act: 'export' }, onclick: () => this.openExport() }, icon('download'), h('span', {}, 'Export')));

    this.timeEl = h('span.ed-time');
    this.playBtn = h('button.btn.ed-play', { type: 'button', 'aria-label': 'Play', dataset: { act: 'play' }, onclick: () => { this.timeline.stopFling(); this.stage.toggle(); } }, icon('ed-play'));
    this.fullBtn = btn('fullscreen', 'Full screen', 'maximize', () => this.fullscreen());
    const controls = h('div.ed-controls', {}, this.timeEl,
      h('div.ed-transport', {}, btn('prev', 'Previous clip', 'ed-skip-back', () => this.jump(-1), '.ed-skip'), this.playBtn, btn('next', 'Next clip', 'ed-skip-forward', () => this.jump(1), '.ed-skip')),
      h('div.ed-right', {}, h('div.ed-history', {}, this.undoBtn, this.redoBtn), this.fullBtn));
    this.preview = h('div.ed-preview', {}, this.stage.root, controls);
    this.panel = h('div.ed-media');
    this.tools = h('div.ed-tools');
    this.root = h('div.ed', {}, head, h('div.ed-main', {}, this.panel, this.preview), this.timeline.root, this.tools);
    this.host.append(this.root);

    this.mq = window.matchMedia(WIDE);
    // a turn of the screen keeps the open sheet (and what was picked or typed in it); only the
    // "Add media" sheet goes when the media panel takes over, and the shape menu moves
    this.onLayout = () => { if (this.mq.matches && this.sheet?.el.classList.contains('ed-media-sheet')) this.closeSheet(); this.sheet?.relayout?.(); this.panel.hidden = !this.mq.matches; if (this.mq.matches) this.#buildPicker(this.panel); this.timeline.position(this.stage.T); };
    this.mq.addEventListener('change', this.onLayout);
    this.onLayout();
    this.onOnline = () => this.media.retry();
    window.addEventListener('online', this.onOnline);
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
    this.playBtn.replaceChildren(icon(this.stage.playing ? 'ed-pause' : 'ed-play'));
    this.playBtn.classList.toggle('playing', this.stage.playing);
    this.playBtn.setAttribute('aria-label', this.stage.playing ? 'Pause' : 'Play');
  }

  #mediaChanged() {
    if (!this.doc) return;
    this.timeline.render();
    this.stage.mediaChanged();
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
    this.#paintPicks();
  }

  // ---------- changes, undo, saving ----------
  /** The doc was changed in place: remember the step before it and save. */
  commit(label = 'edit') {
    const before = this.#unseen(JSON.parse(this.snapshot));
    this.doc = M.sanitize(this.doc);
    if (this.#unseen(this.doc) > before) toast('That is past the end of the video, so it will not show or play', 5000);
    const now = JSON.stringify(this.doc);
    if (now === this.snapshot) return this.#apply();
    this.undoStack.push(this.snapshot); this.undoNames.push(label);
    if (this.undoStack.length > 100) { this.undoStack.shift(); this.undoNames.shift(); }
    this.redoStack = []; this.redoNames = [];
    this.snapshot = now;
    this.#changed();
  }
  #unseen(d) { if (!d.video.length) return 0; const { total } = M.layout(d); return [...d.music, ...d.text].filter((c) => c.start >= total - 0.01).length; }
  #changed() { this.dirty = true; this.#keep(); this.#apply(); this.#saveSoon(); }
  #restore(from, fromNames, to, toNames, verb, btn) {
    if (!from.length) return;
    to.push(this.snapshot);
    this.snapshot = from.pop();
    const name = fromNames.pop() || 'edit';
    toNames.push(name);
    this.doc = M.sanitize(JSON.parse(this.snapshot));
    this.#changed();
    // the button shows it was pressed, and a small note says what happened
    btn.classList.remove('pressed'); void btn.offsetWidth; btn.classList.add('pressed');
    toast(`${verb}: ${name}`, 1400);
  }
  undo() { this.#restore(this.undoStack, this.undoNames, this.redoStack, this.redoNames, 'Undid', this.undoBtn); }
  redo() { this.#restore(this.redoStack, this.redoNames, this.undoStack, this.undoNames, 'Redid', this.redoBtn); }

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
        if (this.doc?.id !== doc.id) return this.#finishClosed(doc, sent, r.rev); // closed while this was on its way
        this.rev = r.rev; this.offline = false; this.permanentError = '';
        if (this.snapshot === sent) localStorage.removeItem(backupKey(doc.id)); else if (this.doc?.id === doc.id) this.#keep();
      } catch (e) {
        this.dirty = true;
        if (e.status === 409 && e.current) {
          this.saving = false;
          const load = await this.#conflict(doc, e.current);
          if (this.doc?.id !== doc.id) return;
          // Batch 43: no pick (Back) or the copy could not be saved: keep my changes and their backup
          if (load === null) { this.#keep(); this.permanentError = 'changed on another device, copy not saved'; return; }
          if (load) { this.doc = M.sanitize(e.current); this.rev = e.current.rev; this.snapshot = JSON.stringify(this.doc); this.dirty = false; this.undoStack = []; this.redoStack = []; this.undoNames = []; this.redoNames = []; localStorage.removeItem(backupKey(doc.id)); this.#apply(); } else { localStorage.removeItem(backupKey(doc.id)); this.dirty = false; this.hooks.onClose?.(); }
          return;
        }
        if (e.status === 403) { this.dirty = false; toast(e.message, 8000); return; }
        // Batch 42: any other 4xx (404 gone, 400 refused, 413 too big) will never work on a retry: stop and say why
        if (e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) { this.offline = false; this.#keep(); this.permanentError = e.message; toast(`Not saved: ${e.message}`, 10000); return; }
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
  /** The edit was closed while a save was running: send what changed after it, with the new revision. */
  async #finishClosed(doc, sent, rev) {
    const o = this.orphan;
    if (!o || o.id !== doc.id) return;
    this.orphan = null;
    if (o.snapshot === sent) { localStorage.removeItem(backupKey(doc.id)); return; }
    try { await api.save(doc.id, o.doc, rev); localStorage.removeItem(backupKey(doc.id)); } catch {
      try { localStorage.setItem(backupKey(doc.id), JSON.stringify({ rev, doc: o.doc })); } catch { /* the PC copy has the first change */ }
    }
  }
  #paintSaved() {
    const where = projectLabel(this.doc.project, this.doc.folder);
    this.savedEl.textContent = this.permanentError ? `Not saved: ${this.permanentError}` : `${this.offline ? 'Kept on this device (PC not reachable)' : this.dirty || this.saving ? 'Saving…' : 'Saved'} · ${where}`;
  }

  /** Changed elsewhere. true = load the PC's; false = mine was saved as a copy;
   *  null = nothing done (closed with Back, or the copy could not be saved): keep mine. */
  async #conflict(mine, theirs) {
    const load = await new Promise((resolve) => {
      const s = new Sheet();
      let done = false;
      const close = s.close.bind(s);
      // Back closes the sheet through its layer: that is "no pick" (batch 43; it used to hang on "Saving…")
      s.close = () => { close(); if (!done) { done = true; resolve(null); } };
      const pick = (v) => { done = true; close(); resolve(v); };
      s.open('This edit was changed on another device', [h('div.sp-actions', {},
        h('button.btn', { type: 'button', dataset: { act: 'load-theirs' }, onclick: () => pick(true) }, 'Load theirs'),
        h('button.btn.primary', { type: 'button', dataset: { act: 'save-copy' }, onclick: () => pick(false) }, 'Save mine as a copy'))]);
      s.scrim.onclick = null;
    });
    if (load === null) return null;
    if (!load) {
      // batch 43: a failed copy keeps mine (it used to load theirs and drop my backup)
      try { const c = await api.create({ ...mine, name: `${theirs.name} (copy)`.slice(0, 80) }); toast(`Saved as "${c.name}"`); localStorage.removeItem(backupKey(theirs.id)); } catch (e) { toast(`Copy not saved: ${e.message}`, 8000); return null; }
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
        tool('transitions', 'Transitions', 'blend', () => this.openTransition(), !this.#joins().length),
        tool('split', 'Split', 'scissors', () => this.split(), !this.doc.video.length));
      return;
    }
    const c = sel.clip;
    const isSound = sel.track === 'music' || (sel.track === 'video' && c.kind === 'video');
    // a video without sound: nothing for Volume to change
    const silent = sel.track === 'video' && this.media.get(c.src)?.audio === false;
    this.tools.replaceChildren(...[
      sel.track === 'text' ? tool('edit-text', 'Edit', 'pencil', () => this.openText(sel.id)) : null,
      tool('split', 'Split', 'scissors', () => this.split()),
      isSound ? tool('volume', silent ? 'No sound' : 'Volume', 'volume-2', () => this.openSound(sel.id, 'volume'), silent) : null,
      sel.track !== 'text' ? tool('fade', 'Fade in/out', 'fade', () => this.openSound(sel.id, 'fade')) : null,
      tool('duplicate', 'Duplicate', 'copy', () => { this.timeline.selected = M.duplicate(this.doc, sel.id); this.commit('duplicate clip'); }),
      tool('delete', 'Delete', 'trash-2', () => { M.remove(this.doc, sel.id); this.timeline.selected = null; this.commit('delete clip'); })].filter(Boolean));
    if (sel.track === 'video' && this.media.get(c.src)?.state === 'error') this.tools.prepend(tool('retry', 'Try again', 'ed-retry', () => { toast('Trying that clip again…', 2000); this.media.retry(); }));
  }

  /** The places where two clips of a video track touch: [{ id (the first), at }]. */
  #joins() {
    return this.doc.video.flatMap((c) => {
      const n = M.nextOnTrack(this.doc.video, c);
      return n && n.start - (c.start + c.len) <= 0.02 ? [{ id: c.id, at: n.start }] : [];
    });
  }

  split() {
    const t = this.stage.T;
    let id = this.timeline.selected;
    if (!id) id = this.doc.video[M.clipAt(this.doc, t)]?.id;
    if (!id || !M.split(this.doc, id, t)) {
      const c = id && this.doc.video.find((x) => x.id === id);
      const inside = c && t - c.start >= M.MIN_LEN && c.start + c.len - t >= M.MIN_LEN; // only a crossfade refuses there
      return toast(inside ? 'Move the line further from the crossfade to split here' : 'Move the playhead inside the clip first');
    }
    this.commit('split clip');
  }

  jump(dir) {
    const { total } = M.layout(this.doc);
    const marks = [...new Set([0, total, ...this.doc.video.flatMap((c) => [c.start, c.start + c.len])])].sort((a, b) => a - b);
    const t = this.stage.T;
    const to = dir > 0 ? marks.find((m) => m > t + 0.05) ?? total : [...marks].reverse().find((m) => m < t - 0.3) ?? 0;
    this.stage.pause(); this.timeline.stopFling();
    this.stage.show(to);
  }

  /** The preview over the whole screen (drawn by the app: the Android app has no
   *  full screen of its own). The same button, or Back, leaves it. */
  fullscreen() {
    if (this.full) { if (history.state?.full) history.back(); else this.#setFull(false); return; }
    history.pushState({ ...history.state, full: true }, '');
    this.#setFull(true);
  }
  #setFull(on) {
    this.full = on;
    this.preview.classList.toggle('ed-full', on);
    this.fullBtn.replaceChildren(icon(on ? 'x' : 'maximize'));
    this.fullBtn.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen');
  }

  #key(e) {
    if (!this.doc || document.body.classList.contains('viewer-open')) return;
    if (this.sheet) return;
    if (e.target.closest?.('input, textarea, select')) return;
    const k = e.key.toLowerCase();
    if (k === ' ') { e.preventDefault(); this.stage.toggle(); }
    else if (k === 'escape' && this.full) this.fullscreen();
    else if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); }
    else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); this.redo(); }
    else if (k === 's' && !e.ctrlKey) this.split();
    else if ((k === 'delete' || k === 'backspace') && this.timeline.selected) { M.remove(this.doc, this.timeline.selected); this.timeline.selected = null; this.commit('delete clip'); }
  }

  // ---------- sheets ----------
  openSheet(title, rows, cls = '') {
    this.closeSheet(); // a sheet that replaces another: the old one's layer goes first
    this.stage.pause();
    const s = new Sheet();
    const close = s.close.bind(s);
    // Batch 43: the Sheet's own layer owns the Back entry (a second {sheet} entry left a dead Back press on a swap)
    s.close = () => {
      close();
      if (this.sheet !== s) return;
      this.sheet = null; s.onClose?.();
    };
    s.open(title, rows);
    s.el.classList.add('ed-sheet');
    if (cls) s.el.classList.add(cls);
    return (this.sheet = s);
  }
  closeSheet() { this.sheet?.close(); }

  rename() {
    const input = h('input.sheet-input', { type: 'text', value: this.doc.name, maxlength: 80, 'aria-label': 'Edit name' });
    const save = () => { const n = input.value.trim(); this.closeSheet(); if (n) { this.doc.name = n; this.commit('rename'); } };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    this.openSheet('Name this edit', [input, h('div.sp-actions', {}, h('button.btn.primary', { type: 'button', dataset: { act: 'save-name' }, onclick: save }, 'Save'))]);
    input.focus(); input.select();
  }

  #choice(list, current, pick) {
    return h('div.htags', {}, ...list.map(([v, label]) => h(`button.htag${v === current ? '.on' : ''}`, { type: 'button', dataset: { v: String(v) }, onclick: (e) => { for (const b of e.currentTarget.parentNode.children) b.classList.toggle('on', b === e.currentTarget); pick(v); } }, label)));
  }

  /** A drop down right under its button: the shape picker (like Create's) and the quality. */
  openShape() {
    const pick = (c) => { if (c.aspect) this.doc.aspect = c.aspect; if (c.res) this.doc.res = c.res; this.commit(c.aspect ? 'frame shape' : 'quality'); };
    const s = this.openSheet('Frame shape', aspectPicker(() => this.doc, pick), 'ed-drop');
    const place = () => {
      const r = this.shapeBtn.getBoundingClientRect(), w = s.el.offsetWidth;
      const top = Math.round(r.bottom + 4);
      s.el.style.top = `${top}px`;
      s.el.style.maxHeight = `${Math.max(160, window.innerHeight - top - 8)}px`;
      // right edge under the button's, but all of it on screen: on a phone the button sits at the left (batch 43)
      s.el.style.right = 'auto';
      s.el.style.left = `${Math.round(Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)))}px`;
    };
    s.scrim.classList.add('clear');
    s.relayout = place;
    window.addEventListener('resize', place); // turning the phone moves the button
    s.onClose = () => window.removeEventListener('resize', place);
    place();
  }

  /** The join after clip id (none: the one nearest the playhead). */
  openTransition(id) {
    if (id === undefined) id = this.#joins().sort((a, b) => Math.abs(a.at - this.stage.T) - Math.abs(b.at - this.stage.T))[0]?.id;
    const clip = () => this.doc.video.find((c) => c.id === id);
    const next = id && clip() && M.nextOnTrack(this.doc.video, clip());
    if (!next) return toast('Put two clips side by side first');
    let type = clip().trans?.type || 'none', d = clip().trans?.d || M.TRANS_D;
    const set = () => { M.setTransition(this.doc, id, type === 'none' ? null : type, d); this.commit('transition'); };
    const out = h('output', {}, `${d.toFixed(1)} s`);
    const range = h('input', { type: 'range', min: 0.2, max: 2, step: 0.1, value: d, disabled: type === 'none', 'aria-label': 'Transition length', oninput: (e) => { d = Number(e.target.value); out.textContent = `${d.toFixed(1)} s`; }, onchange: set });
    const length = h(`div.ed-field${type === 'none' ? '.off' : ''}`, {}, h('span', {}, 'Length'), range, out);
    this.openSheet(`Between ${clipName(clip())} and ${clipName(next)}`, [
      this.#choice([['none', 'Cut'], ['fade', 'Crossfade'], ['black', 'Fade to black']], type, (v) => { type = v; range.disabled = v === 'none'; length.classList.toggle('off', v === 'none'); set(); }),
      length,
    ]);
  }

  openSound(id, what) {
    const clip = () => { const t = M.trackOf(this.doc, id); return t && this.doc[t].find((c) => c.id === id); };
    const c = clip();
    if (!c) return;
    const fade = what === 'fade';
    // a fade can not be longer than its clip, and fade in plus fade out together not either
    const room = (key) => { const other = key === 'fi' ? 'fo' : 'fi', x = clip(); return x ? Math.max(0, Math.min(5, Math.floor((x.len - (x[other] || 0)) * 10 + 1e-6) / 10)) : 0; };
    const inputs = {};
    const slider = (label, key, min, max, step, show) => {
      const out = h('output', {}, show(c[key]));
      const input = h('input', { type: 'range', min, max: fade ? room(key) : max, step, value: c[key], 'aria-label': label, dataset: { key }, oninput: (e) => { out.textContent = show(Number(e.target.value)); }, onchange: (e) => {
        const x = clip();
        if (!x) return;
        x[key] = Number(e.target.value);
        this.commit(fade ? 'fade' : 'volume');
        if (fade) for (const k of ['fi', 'fo']) inputs[k].max = room(k);
      } });
      inputs[key] = input;
      return h('div.ed-field', {}, h('span', {}, label), input, out);
    };
    const secs = (v) => `${v.toFixed(1)} s`;
    this.openSheet(fade ? 'Fade in / out' : 'Volume', fade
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
        // at the very end of the video it would never be seen: put it just before
        const { total } = M.layout(this.doc);
        const at = total && this.stage.T > total - 0.5 ? Math.max(0, total - 3) : this.stage.T;
        const t = { id: M.uid('t'), start: Math.round(at * 1000) / 1000, len: 3, text, pos };
        this.doc.text.push(t);
        this.timeline.selected = t.id;
      }
      this.commit(old ? 'edit title' : 'add title');
    };
    this.openSheet(old ? 'Edit title' : 'Add a title', [input,
      this.#choice([['top', 'Top'], ['center', 'Middle'], ['bottom', 'Bottom']], pos, (v) => { pos = v; }),
      h('div.sp-actions', {}, h('button.btn.primary', { type: 'button', dataset: { act: 'save-text' }, onclick: save }, old ? 'Save' : 'Add'))]);
    input.focus();
  }

  // ---------- media ----------
  openPicker(kind) {
    if (this.mq.matches) { this.pickKind = kind; this.#buildPicker(this.panel); this.panel.classList.add('flash'); setTimeout(() => this.panel.classList.remove('flash'), 600); return; }
    this.pickKind = kind; this.picked = [];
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
    const folders = [['all', 'All files'], ...known.map((p) => [p.id, [...p.group, p.name].join(' › ')]), ['none', 'Unsorted']];
    if (!folders.some(([v]) => v === this.pickWhere)) this.pickWhere = 'all'; // the edit's project is gone from Drive
    // it closes on a pick: the files under it change with it
    const where = dropdown({ label: 'Folder', className: 'field-dd ed-where', options: folders, value: this.pickWhere, onChange: (v) => { where.close(); this.pickWhere = v; this.#buildPicker(box); } });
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
          h('button.ed-thumb', { type: 'button', 'aria-label': `Select ${clipName({ src: f })}`, 'aria-pressed': 'false', dataset: { act: 'pick' }, onclick: () => this.#pick(f) }, img, f.kind === 'audio' ? h('span.ed-item-name', {}, clipName({ src: f })) : null),
          h('span.ed-num'),
          h('button.ed-look', { type: 'button', 'aria-label': `Preview ${clipName({ src: f })}`, dataset: { act: 'look' }, onclick: () => this.openAdd(f) }, icon('maximize'))));
      }
      moreBtn.hidden = shown >= list.length;
      this.#paintPicks();
    };
    const moreBtn = h('button.btn.ed-more', { type: 'button', onclick: more }, 'More');
    const bar = h('div.ed-import', {}, h('button.btn.primary', { type: 'button', dataset: { act: 'import' }, onclick: () => this.importPicked() }, 'Import'));
    grid.replaceChildren();
    if (!list.length) grid.append(h('p.muted', {}, 'Nothing here yet.'));
    box.append(moreBtn, bar);
    more();
  }

  /** Tap a file: picked (numbered, in the order tapped); tap again: not. */
  #pick(f) {
    const i = this.picked.findIndex((x) => keyOf(x) === keyOf(f));
    if (i < 0) this.picked.push(f); else this.picked.splice(i, 1);
    this.#paintPicks();
  }

  /** The numbers on picked files, the Import button and the marks on files already in the edit. */
  #paintPicks() {
    if (!this.doc) return;
    const used = new Set([...this.doc.video, ...this.doc.music].map((c) => keyOf(c.src)));
    const keys = this.picked.map(keyOf);
    for (const el of document.querySelectorAll('.ed-item')) {
      const n = keys.indexOf(el.dataset.src) + 1;
      el.classList.toggle('in-edit', used.has(el.dataset.src));
      el.classList.toggle('picked', !!n);
      el.querySelector('.ed-num').textContent = n || '';
      el.querySelector('.ed-thumb').setAttribute('aria-pressed', String(!!n));
    }
    for (const b of document.querySelectorAll('.ed-import .btn')) {
      b.disabled = !keys.length;
      b.textContent = keys.length ? `Import ${keys.length}` : 'Tap files to import them';
    }
  }

  /** Every picked file into the edit, in the order picked, as one step. */
  async importPicked() {
    const files = this.picked;
    if (!files.length) return;
    this.picked = [];
    if (this.sheet) this.closeSheet(); else this.#paintPicks();
    await this.add(files, 'end');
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

  /** One file or several. where: 'playhead' | 'end'. Waits for the PC's copy (its length), then puts them in. */
  async add(files, where = 'end') {
    const list = [files].flat();
    let at = this.stage.T;
    const id = this.doc.id;
    if (list.some((f) => this.media.get({ h: f.h, name: f.name })?.state !== 'ready')) toast('Getting it ready…', 2500);
    const got = await Promise.all(list.map((f) => this.media.wait({ h: f.h, name: f.name })));
    if (this.doc?.id !== id) return;
    let added = 0, bad = null;
    for (const [i, m] of got.entries()) {
      if (!m || m.state !== 'ready') { bad = m?.error || 'This file is gone from the PC.'; continue; }
      const item = { h: list[i].h, name: list[i].name, kind: m.kind, dur: m.dur };
      const d = this.doc;
      if (m.kind === 'audio') {
        const clip = M.musicClip(item);
        const total = d.video.length ? M.layout(d).total : Infinity;
        const want = at < total - 0.1 ? at : 0; // never past the end of the video
        const track = M.freeTrack(d.music, want, clip.len);
        clip.track = Math.max(0, track);
        clip.start = track < 0 ? M.trackEnd(d.music, 0) : want;
        d.music.push(clip);
      } else {
        const clip = M.videoClip(item);
        const track = where === 'playhead' ? M.freeTrack(d.video, at, clip.len) : -1;
        clip.track = Math.max(0, track);
        clip.start = track < 0 ? M.trackEnd(d.video, 0) : at;
        if (!d.video.length && !this.undoStack.length && m.height > m.width) d.aspect = '9:16'; // a first upright clip sets an upright frame
        d.video.push(clip);
        if (track >= 0) at = clip.start + clip.len;
      }
      added++;
    }
    if (bad) toast(bad, 6000);
    if (!added) return;
    this.commit(added > 1 ? 'add clips' : 'add clip');
    if (!bad) toast(added > 1 ? `Added ${added}` : 'Added');
  }

  // ---------- export ----------
  /** Ask the PC how the export is doing until it ends: also with its window, or the whole edit, closed.
   *  paint(s): the open window; without one a note says how it ended. */
  #followExport(id, paint) {
    const f = (this.following = { paint });
    unseenExport.id = id;
    const next = () => setTimeout(async () => {
      const s = await api.exportStatus().catch(() => null); // null: PC away for a moment
      if (this.following !== f) return;
      if (!s || (s.id === id && s.state === 'running')) { if (s) f.paint?.(s); next(); return; }
      this.following = null;
      if (s.id !== id) { unseenExport.id = ''; f.paint?.({ state: 'idle' }); return; } // another export took its place
      if (f.paint) { unseenExport.id = ''; f.paint(s); } else this.#exportEnded(s);
    }, f.paint ? 700 : 2500);
    next();
  }
  #exportEnded(s) {
    this.told = s.id;
    if (s.state === 'done') { toast(`Video finished: ${s.name}`, 5000); this.hooks.onExported?.(); } else if (s.state === 'error') toast(s.error, 8000);
    else unseenExport.id = '';
  }

  openExport() {
    const bar = h('i'), step = h('p.muted');
    const body = h('div.ed-export-body');
    const sheet = this.openSheet('Export video', [body], 'ed-export-sheet');
    sheet.onClose = () => { if (this.following) this.following.paint = null; };
    const setup = (error) => body.replaceChildren(...[
      error ? h('p.ed-error', {}, error) : null,
      h('div.hsec', {}, 'Shape'), this.#choice(Object.keys(M.ASPECTS).map((a) => [a, a]), this.doc.aspect, (v) => { this.doc.aspect = v; this.commit('frame shape'); }),
      h('div.hsec', {}, 'Quality'), this.#choice(M.RESOLUTIONS.map((r) => [r, `${r}p`]), this.doc.res, (v) => { this.doc.res = v; this.commit('quality'); }),
      h('p.muted', {}, `${fmt(M.layout(this.doc).total)} · saved in Files, in ${projectLabel(this.doc.project, this.doc.folder)}`),
      h('div.sp-actions', {}, h('button.btn.primary', { type: 'button', disabled: !this.doc.video.length, dataset: { act: 'start-export' }, onclick: go }, 'Export'))].filter(Boolean));
    const running = () => body.replaceChildren(step, h('div.ed-progress', {}, bar), h('p.muted', {}, 'You can close this: the PC carries on.'),
      h('div.sp-actions', {}, h('button.btn.danger', { type: 'button', dataset: { act: 'cancel-export' }, onclick: async (e) => {
        const b = e.currentTarget;
        b.disabled = true; // the PC answers when it has stopped
        try { const s = await api.exportCancel(); this.following = null; unseenExport.id = ''; if (this.sheet === sheet) paint(s); } catch (x) { b.disabled = false; toast(x.message, 6000); }
      } }, 'Cancel')));
    const done = (s) => body.replaceChildren(h('p', {}, `Done: ${s.result.file.filename}`), h('div.sp-actions', {},
      h('button.btn', { type: 'button', onclick: () => this.closeSheet() }, 'Close'),
      h('button.btn.primary', { type: 'button', dataset: { act: 'play-export' }, onclick: () => {
        const name = this.doc.name;
        const go = () => this.hooks.onPlayResult?.(s.result.file, { historyId: s.result.historyId, prompt: name });
        // the sheet's layer pops its Back entry first: history changes the player makes wait for it (layers.js)
        this.closeSheet(); go();
      } }, 'Play')));
    const paint = (s) => {
      if (s.state === 'running') { step.textContent = `${s.step} · ${Math.round(s.progress * 100)}%`; bar.style.width = `${s.progress * 100}%`; return; }
      if (s.state === 'done') done(s); else setup(s.state === 'error' ? s.error : '');
    };
    const go = async () => {
      try {
        const size = M.frameSize(this.doc);
        const titles = this.doc.text.map((t) => ({ id: t.id, png: titlePng(t, size) }));
        const s = await api.exportStart(this.doc, titles);
        running(); paint(s); this.#followExport(s.id, this.sheet === sheet ? paint : null);
      } catch (e) { if (this.sheet === sheet) setup(e.message); else toast(e.message, 8000); }
    };
    setup();
    api.exportStatus().then((s) => {
      if (this.sheet !== sheet || s.edit !== this.doc.id) return;
      if (s.state === 'running') { running(); paint(s); this.#followExport(s.id, paint); } else if (unseenExport.id === s.id) { unseenExport.id = ''; paint(s); } // ended after the window was closed: shown once
    }).catch(() => {});
  }
}
