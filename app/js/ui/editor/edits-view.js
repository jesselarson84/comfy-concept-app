// edits-view.js - the Edit tab: every edit project, grouped by project, with New
// edit; tapping one opens the editor in the same place. Also "Send to editor"
// (from a result's ⋮). Opens and closes like Files (a top bar toggle; Back works).
import { h, toast } from '../dom.js';
import { getHistory } from '../../api.js';
import { posterUrl } from '../../comfy-client.js';
import { loadProjects, projectsCache, projectLabel, getCurrentProject, getCurrentFolder } from '../projects.js';
import { dropdown } from '../dropdown.js';
import { Sheet, confirmDialog, dayLabel } from '../history-view.js';
import { ActionMenu } from '../action-menu.js';
import { videoClip, musicClip, layout } from '../../lib/edit-model.js';
import { api } from './editor-api.js';
import { MediaStore } from './media-store.js';
import { Editor, editableFiles } from './editor.js';

const icon = (n) => h(`i.i.i-${n}`, { 'aria-hidden': 'true' });
export const editLength = (s) => { const t = Math.max(0, Math.round(Number(s) || 0)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; }; // Batch 42: round first: 59.6 s is 1:00, not 0:60

/** The strip of pictures on an edit's card. refOf(src) -> the file ref, or null. */
export function editStrip(edit, refOf) {
  const cells = (edit.strip || []).map((s) => {
    const ref = refOf(s);
    const img = h('img', { alt: '', loading: 'lazy', decoding: 'async', src: ref ? posterUrl(ref, { v: ref.v ?? s.h }) : undefined });
    img.addEventListener('error', () => { img.style.visibility = 'hidden'; }, { once: true });
    return img;
  });
  return h('span.ed-card-strip', {}, ...(cells.length ? cells : [icon('film-edit')]));
}
export const refIndex = (entries) => {
  const map = new Map();
  for (const e of entries) for (const f of [...(e.files || []), ...(e.images || [])]) map.set(`${e.id}/${f.filename}`, f);
  return (s) => map.get(`${s.h}/${s.name}`) || null;
};

export class EditsView {
  /** hooks: { host, button, onChange(on), openResult(file, meta), onExported() } */
  constructor({ host, button, onChange, openResult, onExported } = {}) {
    this.host = host; this.button = button; this.onChange = onChange;
    this.list = h('div.ed-list');
    this.query = '';
    this.search = h('input.hsearch', { type: 'search', placeholder: 'Search edits', 'aria-label': 'Search edits', autocomplete: 'off', oninput: () => { this.query = this.search.value; this.render(); } });
    this.home = h('div.ed-home', {},
      h('div.history-top', {}, h('h2', {}, 'Edits'), h('span.spacer'), h('button.btn.head-btn', { type: 'button', dataset: { act: 'new-edit' }, onclick: () => this.newEdit() }, icon('plus'), h('span', {}, 'New edit'))),
      h('div.history-tools', {}, h('div.hsearch-row', {}, icon('search'), this.search)),
      this.list);
    this.host.append(this.home);
    this.editor = new Editor(this.host, { onClose: () => this.backToList(), onPlayResult: openResult, onExported });
    this.menu = new ActionMenu();
    this.edits = [];
    window.addEventListener('popstate', () => {
      if (!this.on) return;
      if (!history.state?.edit && !history.state?.overlay && !history.state?.viewer) { this.close(true); return; }
      if (this.editor.isOpen && history.state?.edit && !history.state.editor) this.#showList();
    });
  }

  get on() { return !this.host.hidden; }

  async open({ replace = false } = {}) {
    if (!this.on) {
      if (replace) history.replaceState({ edit: true }, ''); else history.pushState({ edit: true }, '');
      this.#paintOn(true);
    }
    if (!this.editor.isOpen) await this.load();
  }

  close(fromPop) {
    if (!this.on) return;
    const depth = this.editor.isOpen && history.state?.editor ? 2 : 1;
    this.editor.close();
    this.home.hidden = false; // next time: the list, never a blank page
    this.#paintOn(false);
    if (!fromPop && history.state?.edit) history.go(-depth);
  }

  #paintOn(on) {
    this.host.hidden = !on;
    document.body.classList.toggle('edit-on', on);
    if (!on) document.body.classList.remove('editor-open');
    this.button?.setAttribute('aria-pressed', String(on));
    this.button?.classList.toggle('on', on);
    this.onChange?.(on);
  }

  async openEdit(id) {
    if (!this.on) await this.open();
    if (this.editor.isOpen) this.backToList();
    this.home.hidden = true;
    document.body.classList.add('editor-open');
    history.pushState({ edit: true, editor: id }, '');
    if (!(await this.editor.open(id))) this.backToList();
  }

  backToList() {
    if (history.state?.editor) history.back(); // popstate shows the list
    else this.#showList();
  }
  #showList() {
    this.editor.close();
    document.body.classList.remove('editor-open');
    this.home.hidden = false;
    setTimeout(() => this.load(), 300); // after the last save landed
  }

  async load() {
    if (!this.edits.length) this.list.replaceChildren(h('p.muted', {}, 'Loading…'));
    try {
      const [r, sessions] = await Promise.all([api.list(), getHistory(false), loadProjects().catch(() => null)]);
      this.edits = r.edits; this.available = r.available;
      this.refOf = refIndex(sessions.flatMap((s) => s.entries));
    } catch (e) { this.list.replaceChildren(h('p.muted', {}, e.message)); return; }
    this.render();
  }

  render() {
    const q = this.query.trim().toLowerCase();
    const shown = this.edits.filter((e) => !q || `${e.name} ${projectLabel(e.project, e.folder)}`.toLowerCase().includes(q));
    if (!shown.length) {
      this.list.replaceChildren(h('p.muted', {}, this.available === false ? 'Google Drive is not available on the PC.' : q ? 'Nothing matches.' : 'No edits yet. New edit starts one.'));
      return;
    }
    const groups = new Map();
    for (const e of shown) { const k = e.project || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
    this.list.replaceChildren(...[...groups].map(([pid, list]) => h('section.ed-group', {},
      h('h3', {}, projectLabel(pid || null), h('small.muted', {}, ` ${list.length}`)),
      h('div.ed-cards', {}, ...list.map((e) => this.#card(e))))));
  }

  #card(e) {
    const when = e.exportedAt && e.exportedAt >= e.updatedAt ? `exported ${dayLabel(new Date(e.exportedAt))}` : `edited ${dayLabel(new Date(e.updatedAt))}`;
    const more = h('button.icon-btn', { type: 'button', 'aria-label': `More for ${e.name}`, dataset: { act: 'edit-more' }, onclick: () => this.menu.open(more, [{ items: [
      { act: 'edit-copy', icon: 'i-copy', label: 'Make a copy', fn: () => this.copy(e) },
      { act: 'edit-delete', icon: 'i-trash-2', label: 'Delete', danger: true, fn: () => this.remove(e) },
    ] }]) }, icon('more-vertical'));
    return h('div.ed-card', { dataset: { id: e.id } },
      h('button.ed-card-open', { type: 'button', 'aria-label': `Open ${e.name}`, onclick: () => this.openEdit(e.id) },
        editStrip(e, this.refOf || (() => null)), h('span.ed-card-len', {}, editLength(e.duration))),
      h('div.ed-card-text', {}, h('div', {}, h('b', {}, e.name), h('small.muted', {}, [e.folder ? e.folder.split('/').join(' › ') : null, `${e.clips} ${e.clips === 1 ? 'clip' : 'clips'}`, e.hasMusic ? 'music' : null, when].filter(Boolean).join(' · '))), more));
  }

  async copy(e) {
    try { const d = await api.get(e.id); await api.create({ ...d, name: `${d.name} (copy)`.slice(0, 80) }); } catch (err) { toast(err.message, 6000); }
    await this.load();
  }

  async remove(e) {
    if (!(await confirmDialog(`Delete the edit "${e.name}"? The videos and music in it stay.`, 'Delete'))) return;
    try { await api.remove(e.id); localStorage.removeItem(`editBackup:${e.id}`); } catch (err) { toast(err.message, 6000); }
    await this.load();
  }

  /** Name and project for a new one, then it opens. */
  async newEdit() {
    await loadProjects().catch(() => null);
    const sheet = new Sheet();
    const name = h('input.sheet-input', { type: 'text', placeholder: 'Name', maxlength: 80, 'aria-label': 'Edit name' });
    const known = (projectsCache()?.projects || []).filter((p) => !p.missing);
    const options = [['', 'No project'], ...known.map((p) => [p.id, [...p.group, p.name].join(' › ')])], cur = getCurrentProject();
    const project = dropdown({ label: 'Project', className: 'field-dd', options, value: options.some(([v]) => v === cur) ? cur : '' });
    const go = async () => {
      sheet.close();
      try {
        const folder = project.value && project.value === getCurrentProject() ? getCurrentFolder() : '';
        const d = await api.create({ name: name.value.trim() || 'New edit', project: project.value || null, folder });
        await this.openEdit(d.id);
      } catch (e) { toast(e.message, 6000); }
    };
    name.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') go(); });
    sheet.open('New edit', [name, project, h('div.sp-actions', {}, h('button.btn.primary', { type: 'button', dataset: { act: 'create-edit' }, onclick: go }, 'Create'))]);
    name.focus();
  }

  /** A result's ⋮ "Send to editor": into a new edit or an existing one, at its end. */
  async send(file, meta = {}) {
    let entries, edits;
    try { [edits, entries] = await Promise.all([api.list(), getHistory(false), loadProjects().catch(() => null)]); } catch (e) { toast(e.message, 6000); return; }
    const all = entries.flatMap((s) => s.entries);
    const entry = all.find((e) => e.id === meta.historyId) || all.find((e) => editableFiles(e).some((f) => f.name === file.filename && (f.ref.subfolder || '') === (file.subfolder || '')));
    const item = entry && editableFiles(entry).find((f) => f.name === file.filename);
    if (!item) { toast('Only saved results can go into an edit'); return; }
    const sheet = new Sheet();
    const put = async (id) => {
      sheet.close();
      toast('Sending to the editor…', 2500);
      const media = new MediaStore();
      try {
        const m = await media.wait({ h: item.h, name: item.name });
        if (m?.state !== 'ready') throw new Error(m?.error || 'This file is gone from the PC.');
        const doc = id ? await api.get(id) : await api.create({ name: (item.prompt || 'New edit').slice(0, 40), project: item.project, folder: item.folder });
        const it = { h: item.h, name: item.name, kind: m.kind, dur: m.dur };
        if (m.kind === 'audio') doc.music.push(musicClip(it, doc.music.reduce((a, c) => Math.max(a, c.start + c.len), 0)));
        else {
          doc.video.push(videoClip(it));
          if (!id && m.height > m.width) doc.aspect = '9:16';
        }
        // Batch 43: the length comes from the saved (cleaned) edit: the new clip's start is only set there
        const saved = await api.save(doc.id, doc, doc.rev);
        toast(`Added to "${saved.name}" (${editLength(layout(saved).total)})`);
      } catch (e) { toast(e.message, 6000); } finally { media.close(); }
    };
    sheet.open('Send to editor', [
      h('button.sheet-row', { type: 'button', dataset: { act: 'send-new' }, onclick: () => put(null) }, icon('plus'), h('span', {}, 'New edit')),
      ...edits.edits.slice(0, 30).map((e) => h('button.sheet-row', { type: 'button', dataset: { send: e.id }, onclick: () => put(e.id) }, icon('film-edit'), h('span', {}, e.name), h('small.muted', {}, projectLabel(e.project)))),
    ]);
  }
}
