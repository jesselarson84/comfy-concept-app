// projects.js - batch 11: the project chip on the form and the project sheet.
// Projects are folders under Creative/PROJECTS/ACTIVE on Google Drive (server
// projects.js); every output is filed into <project>/__comfy outputs/... and,
// with no project, into ACTIVE/__Comfy UI/... (Unsorted).
//
// One picker, three views (batch 19: a dropdown under the form's project button;
// the Files "Move N items to…" picker is still a bottom sheet):
//   list   - Recent projects (most recently used first), No project, New project…, Browse ACTIVE…
//   browse - ACTIVE's folders: grouping folders open (›), projects show "✓ project",
//            other folders get "Use". Projects never open (no projects inside projects).
//   new    - name + "Put it in" (ACTIVE or a grouping folder), then Create project.
//   folders - batch 32: the folders inside a project, as deep as they go (› on a
//            project row): open one, "Use" it, or make a "New folder" there.
// pick() resolves with { project: id | null, folder: '' | 'Yachts/Night' } or undefined (closed).
import { h, toast } from './dom.js';
import { openLayer } from './layers.js';
import * as api from '../api.js';
import { tapOutScrim } from './dropdown.js';

let cache = null; // last /api/projects answer
// Batch 12: the project new outputs go to, picked on THIS device. Every load of the
// app starts on No project (null); moving things never changes it.
let current = null, currentFolder = '';
export const getCurrentProject = () => (current && projectById(current) ? current : null);
/**
 * Batch 32: the folder inside the current project new outputs go to ('' = the project itself).
 * Batch 43: a folder that is gone (deleted in Files) is not sent again, or the next Run made it again.
 * A folder picked from Drive that the app does not know yet is kept (the PC learns it on the first Run);
 * one the app knew (it was in the project's folders) and that has left them was deleted: back to ''.
 */
export const getCurrentFolder = () => {
  const id = getCurrentProject();
  if (!id || !currentFolder) return '';
  if (knownFolder(projectById(id), currentFolder)) folderSeen = true;
  else if (folderSeen) { currentFolder = ''; folderSeen = false; }
  return currentFolder;
};
let folderSeen = false; // batch 43: the current folder was among its project's folders at some point
/** Batch 43: is folder (or a folder inside it) one of the project's folders? Case does not matter. */
export function knownFolder(p, folder) {
  const low = String(folder || '').toLowerCase();
  return !!low && (p?.folders || []).some((f) => { const x = String(f).toLowerCase(); return x === low || x.startsWith(low + '/'); });
}
/**
 * Batch 43: Files deleted a project / folder ({ project, folder } or { group }): when new outputs went
 * there, they go to the project itself (a folder) or to No project (the project) from now on.
 */
export function scopeDeleted(scope = {}) {
  if (!current || !scope.project || scope.project !== current) return;
  const low = String(scope.folder || '').toLowerCase();
  if (!low) { current = null; currentFolder = ''; folderSeen = false; return; }
  const cur = currentFolder.toLowerCase();
  if (cur === low || cur.startsWith(low + '/')) { currentFolder = ''; folderSeen = false; }
}
export async function loadProjects() { cache = await api.getProjects(); return cache; }
export const projectsCache = () => cache;
export function projectById(id) { return id ? cache?.projects.find((p) => p.id === id) || null : null; }
/** "Apps › Cache" (grouping folders + name), "Unsorted" for null. */
export function projectLabel(id, folder = '') { const p = projectById(id); return p ? [...p.group, p.name, ...String(folder || '').split('/').filter(Boolean)].join(' › ') : id ? 'Unknown project' : 'Unsorted'; }
const fparts = (f) => String(f || '').split('/').filter(Boolean);

const ago = (t) => {
  if (!t) return '';
  const d = Math.round((Date.now() - t) / 864e5);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

export class ProjectSheet {
  /**
   * @param o.title  sheet title ("Project", "Move 3 items to…")
   * @param o.move   true: picking moves things (No project = "Unsorted"), no ✓ on the current one
   */
  /**
   * @param o.anchor  batch 19: open as a dropdown under this button (the form's project
   *                  button) instead of a bottom sheet (the Files "Move N items to…" picker).
   */
  pick({ title = 'Project', move = false, anchor = null } = {}) {
    this.close();
    return new Promise((resolve) => {
      this.resolve = resolve; this.move = move; this.title = title; this.anchor = anchor;
      this.head = h(`div.sheet-title.pj-title${anchor ? '' : '.sheet-head'}`);
      this.body = h('div.df-list.pj-list');
      if (anchor) {
        // Same look as the app's other dropdowns (ui/dropdown.js): fixed under its button,
        // a see-through scrim to tap out, a max height with its own scroll.
        this.scrim = tapOutScrim(() => this.finish(undefined));
        this.el = h('div.dd-pop.pj-pop', { role: 'dialog', 'aria-label': title }, this.head, this.body);
        anchor.setAttribute('aria-expanded', 'true'); anchor.classList.add('open');
        // The keyboard (New project's name box) shrinks the window: keep the list fitted under the button.
        this.down = undefined;
        this.onResize = () => this.place();
        window.addEventListener('resize', this.onResize);
        window.visualViewport?.addEventListener('resize', this.onResize);
      } else {
        this.scrim = h('div.sheet-scrim', { onclick: () => this.finish(undefined) });
        this.el = h('div.sheet.pj-sheet', { role: 'dialog', 'aria-label': title }, this.head, this.body);
      }
      document.body.append(this.scrim, this.el);
      this.layer = openLayer(() => this.close(), { panel: this.el });
      this.showList();
    });
  }

  /** Dropdown mode: under the button, as tall as the room below it (above when there is more room there). */
  place() {
    if (!this.anchor || !this.el?.isConnected) return;
    const r = this.anchor.getBoundingClientRect();
    const vh = window.visualViewport?.height || innerHeight;
    const w = Math.min(innerWidth - 16, Math.max(r.width, 340));
    this.el.style.width = `${Math.round(w)}px`;
    this.el.style.left = `${Math.round(Math.max(8, Math.min(r.left, innerWidth - w - 8)))}px`;
    const below = vh - r.bottom - 14, above = r.top - 14;
    // Keyboard sweep: pick above/below once when it opens; the keyboard coming and going must not flip the list under the finger.
    if (this.down === undefined) this.down = below >= 260 || below >= above;
    const down = this.down;
    const max = Math.max(160, Math.min(down ? below : above, 560));
    this.el.style.maxHeight = `${Math.round(max)}px`;
    if (down) { this.el.style.top = `${Math.round(r.bottom + 6)}px`; this.el.style.bottom = ''; }
    else { this.el.style.top = ''; this.el.style.bottom = `${Math.round(innerHeight - r.top + 6)}px`; }
  }

  #title(text, back) {
    // Dropdown mode: no title bar on the first list (it sits right under its button);
    // New project / Browse get one with a back arrow.
    this.head.hidden = !!this.anchor && !back;
    this.head.replaceChildren(...[
      back ? h('button.btn.icon.pj-back', { type: 'button', 'aria-label': 'Back', dataset: { act: 'back' }, onclick: back }, h('i.i.i-chevron-left')) : null,
      h('span', {}, text), h('span.spacer'),
      this.anchor ? null : h('button.btn.icon.sheet-x', { type: 'button', 'aria-label': 'Close', dataset: { act: 'close' }, onclick: () => this.finish(undefined) }, h('i.i.i-x')),
    ].filter(Boolean));
    this.body.scrollTop = 0;
    requestAnimationFrame(() => this.place());
  }

  #row({ icon = 'i-folder', name, sub, end, on, act, data = {}, click }) {
    return h(`button.sheet-row.pj-row${on ? '.on' : ''}`, { type: 'button', dataset: { act, ...data }, onclick: click },
      h(`i.i.${icon}`), h('span.pj-t', {}, h('span.nm', {}, name), sub ? h('span.pj-sub', {}, sub) : null), end || h('span'));
  }

  async showList() {
    this.#title(this.title);
    this.body.replaceChildren(h('div.muted.df-msg', {}, 'Loading…'));
    let d;
    try { d = await loadProjects(); } catch (e) { this.body.replaceChildren(h('div.muted.df-msg', {}, e.message)); return; }
    const rows = [];
    if (!d.available) rows.push(h('div.muted.df-msg.pj-warn', {}, 'Google Drive is not available on the PC right now. Outputs are filed once it is back.'));
    const live = d.projects.filter((p) => !p.missing);
    if (live.length) rows.push(h('div.pj-sec', {}, 'Recent'));
    for (const p of live) {
      const on = !this.move && current === p.id;
      // batch 32: › opens the folders inside the project (pick one at any depth, or make one)
      const into = h('span.btn.icon.pj-into', { role: 'button', tabindex: 0, 'aria-label': `Folders in ${p.name}`, dataset: { act: 'folders' }, onclick: (e) => { e.stopPropagation(); this.showFolders(p, on ? currentFolder : ''); } },
        h('i.i.i-chevron-right'));
      const inFolder = on && currentFolder ? `in ${fparts(currentFolder).join(' › ')}` : '';
      rows.push(this.#row({ icon: 'i-clipboard-list', name: p.name, sub: [inFolder || p.group.join(' › ') || d.root, `${p.count} ${p.count === 1 ? 'output' : 'outputs'}`, ago(p.lastAt || p.lastUsedAt)].filter(Boolean).join(' · '),
        on, act: 'project', data: { project: p.id }, end: h('span.pj-ends', {}, on ? h('i.i.i-check') : null, into), click: () => this.finish({ project: p.id, folder: '' }) }));
    }
    const noOn = !this.move && !current;
    rows.push(this.#row({ icon: 'i-circle', name: this.move ? 'Unsorted' : 'No project', sub: `Files go to ${d.root}/__Comfy UI`, on: noOn, act: 'no-project', end: noOn ? h('i.i.i-check') : null, click: () => this.finish({ project: null, folder: '' }) }));
    rows.push(h('div.pj-sec', {}, 'Find another'));
    rows.push(this.#row({ icon: 'i-plus', name: 'New project…', sub: 'Makes a new folder on Drive', act: 'new-project', end: h('i.i.i-chevron-right'), click: () => this.showNew() }));
    rows.push(this.#row({ icon: 'i-folder-open', name: `Browse ${d.root}…`, sub: 'Pick any folder, however deep it is', act: 'browse', end: h('i.i.i-chevron-right'), click: () => this.showBrowse('') }));
    const missing = d.projects.filter((p) => p.missing);
    if (missing.length) rows.push(h('div.muted.pj-note', {}, `Not found on Drive: ${missing.map((p) => p.name).join(', ')} (moved out of ${d.root}?)`));
    this.body.replaceChildren(...rows);
  }

  async showBrowse(path) {
    this.body.replaceChildren(h('div.muted.df-msg', {}, 'Loading…'));
    let r;
    try { r = await api.browseProjects(path); } catch (e) { toast(e.message, 6000); this.body.replaceChildren(h('div.muted.df-msg', {}, e.message)); return; }
    const parts = r.path ? r.path.split('/') : [];
    this.#title(parts.at(-1) || r.root, () => (parts.length ? this.showBrowse(parts.slice(0, -1).join('/')) : this.showList()));
    const crumb = (label, to, last) => h(`button.df-crumb${last ? '.on' : ''}`, { type: 'button', onclick: () => !last && this.showBrowse(to) }, label);
    const crumbs = h('div.df-crumbs', {}, crumb(r.root, '', !parts.length), ...parts.flatMap((p, i) => [h('span.df-sep', {}, '›'), crumb(p, parts.slice(0, i + 1).join('/'), i === parts.length - 1)]));
    const rows = r.folders.map((f) => {
      if (f.project) return this.#row({ icon: 'i-clipboard-list', name: f.name, sub: 'Project', act: 'project', data: { project: f.project, folder: f.name }, end: h('span.pj-tag', {}, '✓ project'), click: () => this.finish({ project: f.project, folder: '' }) });
      const use = h('span.btn.primary.pj-use', { role: 'button', dataset: { act: 'use' }, onclick: async (e) => {
        e.stopPropagation();
        try { const p = await api.markProject(f.path); toast(`"${p.name}" is a project now`); this.finish({ project: p.id, folder: '' }); } catch (err) { toast(err.message, 6000); }
      } }, 'Use');
      return this.#row({ name: f.name, sub: f.projects ? `${f.projects} ${f.projects === 1 ? 'project' : 'projects'} inside` : '', act: 'open', data: { folder: f.name },
        end: h('span.pj-ends', {}, f.projects ? null : use, h('i.i.i-chevron-right')), click: () => this.showBrowse(f.path) });
    });
    // The open folder itself as the project (e.g. inside Apps/Cache: "Use Cache as the project").
    const useHere = parts.length && !r.here?.projects ? h('button.btn.primary.pj-here', { type: 'button', dataset: { act: 'use-here' }, onclick: async () => {
      try { const p = await api.markProject(r.path); toast(`"${p.name}" is a project now`); this.finish({ project: p.id, folder: '' }); } catch (err) { toast(err.message, 6000); }
    } }, h('i.i.i-check'), `Use "${parts.at(-1)}" as the project`) : null;
    this.body.replaceChildren(...[crumbs, useHere, ...(rows.length ? rows : [h('div.muted.df-msg', {}, 'No sub folders here.')]),
      h('div.muted.pj-note', {}, 'Tap a folder to open it, or "Use" to make it a project. The app makes the "__comfy outputs" folder itself (folders starting with "__" are hidden).')].filter(Boolean));
  }

  async showNew() {
    this.#title('New project', () => this.showList());
    this.body.replaceChildren(h('div.muted.df-msg', {}, 'Loading…'));
    let r;
    try { r = await api.browseProjects(''); } catch (e) { this.body.replaceChildren(h('div.muted.df-msg', {}, e.message)); return; }
    let parent = '';
    const name = h('input.sheet-input.pj-name', { type: 'text', placeholder: 'Project name', maxlength: 120, 'aria-label': 'Project name', autocomplete: 'off' });
    const preview = h('div.muted.pj-note');
    const paint = () => { const n = name.value.trim() || '<name>'; preview.replaceChildren('Will create ', h('code', {}, `${[r.root, parent, n].filter(Boolean).join('/')}/__comfy outputs/`)); };
    // Grouping folders only (folders that are not projects); ACTIVE itself first.
    const groups = [{ name: r.root, path: '', sub: 'Top level' }, ...r.folders.filter((f) => !f.project).map((f) => ({ name: f.name, path: f.path, sub: f.projects ? `${f.projects} ${f.projects === 1 ? 'project' : 'projects'}` : '' }))];
    const list = h('div.pj-groups');
    const paintGroups = () => list.replaceChildren(...groups.map((g) => this.#row({ name: g.name, sub: g.sub, on: g.path === parent, act: 'parent', data: { parent: g.path || '.' }, end: g.path === parent ? h('i.i.i-check') : null, click: () => { parent = g.path; paintGroups(); paint(); } })));
    const create = h('button.btn.primary.pj-create', { type: 'button', dataset: { act: 'create' }, onclick: async () => {
      const n = name.value.trim();
      if (!n) { name.focus(); return toast('Type a name'); }
      create.disabled = true;
      try { const p = await api.newProject(n, parent); toast(`Created ${[parent, p.name].filter(Boolean).join('/')}`); this.finish({ project: p.id, folder: '' }); } catch (e) { toast(e.message, 6000); create.disabled = false; }
    } }, 'Create project');
    name.addEventListener('input', paint);
    name.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') create.click(); });
    paintGroups(); paint();
    this.body.replaceChildren(h('div.pj-sec', {}, 'Name'), name, h('div.pj-sec', {}, 'Put it in'), list, preview, create);
    setTimeout(() => name.focus(), 0);
  }

  /**
   * Batch 32: the folders inside a project at `path` ('' = the project itself):
   * open a folder (any depth), "Use" the open one, or make a new folder here.
   */
  async showFolders(p, path = '') {
    const parts = fparts(path);
    this.#title(parts.at(-1) || p.name, () => (parts.length ? this.showFolders(p, parts.slice(0, -1).join('/')) : this.showList()));
    this.body.replaceChildren(h('div.muted.df-msg', {}, 'Loading…'));
    let all;
    try { all = (await api.getProjectFolders(p.id)).folders; } catch (e) { all = p.folders || []; if (!all.length) toast(e.message, 6000); }
    const crumb = (label, to, last) => h(`button.df-crumb${last ? '.on' : ''}`, { type: 'button', onclick: () => !last && this.showFolders(p, to) }, label);
    const crumbs = h('div.df-crumbs.pj-crumbs', {}, crumb(p.name, '', !parts.length), ...parts.flatMap((x, i) => [h('span.df-sep', {}, '›'), crumb(x, parts.slice(0, i + 1).join('/'), i === parts.length - 1)]));
    const low = (s) => s.toLowerCase();
    const prefix = parts.length ? low(parts.join('/')) + '/' : '';
    const kids = all.filter((f) => low(f).startsWith(prefix) && !f.slice(prefix.length).includes('/'));
    const inside = (f) => all.filter((x) => low(x).startsWith(low(f) + '/')).length;
    const here = this.move ? false : current === p.id && low(currentFolder) === low(parts.join('/'));
    const use = h('button.btn.primary.pj-here', { type: 'button', dataset: { act: 'use-folder' }, onclick: () => this.finish({ project: p.id, folder: parts.join('/') }) },
      h('i.i.i-check'), parts.length ? `${this.move ? 'Move to' : 'Use'} "${parts.at(-1)}"` : `${this.move ? 'Move to' : 'Use'} "${p.name}" (no folder)`);
    const rows = kids.map((f) => {
      const n = inside(f), name = f.split('/').pop();
      return this.#row({ name, sub: n ? `${n} ${n === 1 ? 'folder' : 'folders'} inside` : '', act: 'open-folder', data: { folder: f }, end: h('i.i.i-chevron-right'), click: () => this.showFolders(p, f) });
    });
    // New folder here: a name box, then Create (made on Drive right away) and open it.
    const name = h('input.sheet-input.pj-name', { type: 'text', placeholder: 'New folder name', maxlength: 120, 'aria-label': 'New folder name', autocomplete: 'off' });
    const create = h('button.btn.pj-create', { type: 'button', dataset: { act: 'create-folder' }, onclick: async () => {
      const n = name.value.trim();
      if (!n) { name.focus(); return toast('Type a name'); }
      if (n.includes('/') || n.includes('\\')) return toast('One folder at a time (no / in the name)');
      if (kids.some((f) => low(f.split('/').pop()) === low(n))) return this.showFolders(p, [...parts, n].join('/'));
      create.disabled = true;
      try { await api.newProjectFolder(p.id, [...parts, n].join('/')); await loadProjects().catch(() => {}); this.showFolders(projectById(p.id) || p, [...parts, n].join('/')); } catch (e) { toast(e.message, 6000); create.disabled = false; }
    } }, h('i.i.i-plus'), 'New folder');
    name.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') create.click(); });
    this.body.replaceChildren(crumbs, use, ...(rows.length ? rows : [h('div.muted.df-msg', {}, here ? 'New outputs go here. No folders inside yet.' : 'No folders inside yet.')]),
      h('div.pj-sec', {}, 'New folder here'), h('div.pj-newfolder', {}, name, create),
      h('div.muted.pj-note', {}, `Folders are made on Drive inside ${p.name}/__comfy outputs, so Drive shows the same folders.`));
  }

  finish(v) { const r = this.resolve; this.resolve = null; this.close(); r?.(v); }

  close() {
    this.scrim?.remove(); this.el?.remove(); this.scrim = this.el = null;
    const l = this.layer; this.layer = null; l?.release();
    if (this.onResize) { window.removeEventListener('resize', this.onResize); window.visualViewport?.removeEventListener('resize', this.onResize); this.onResize = null; }
    if (this.anchor) { this.anchor.setAttribute('aria-expanded', 'false'); this.anchor.classList.remove('open'); this.anchor = null; }
    if (this.resolve) { const r = this.resolve; this.resolve = null; r(undefined); }
  }
}

/** The chip at the top of the form: which project new outputs go to. */
export class ProjectChip {
  constructor(host, { isLocked = () => false, onPaint = null } = {}) {
    this.sheet = new ProjectSheet();
    this.onPaint = onPaint; // the rail's project card shows the same project (ui/shell.js)
    this.isLocked = isLocked;
    this.crumb = h('span.crumb'); this.name = h('span.name', {}, 'No project');
    // batch 13: clipboard for a project (not mixed up with Files' folder); batch 17:
    // the empty circle for No project, the same icon as in the list.
    this.icon = h('i.i.i-circle');
    this.btn = h('button.btn.picker.project-chip', { type: 'button', 'aria-label': 'Project', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', dataset: { act: 'project' }, onclick: () => this.open() },
      this.icon, this.crumb, this.name, h('i.i.i-chevron-down'));
    this.where = h('div.project-where.muted');
    host.replaceChildren(this.btn, this.where);
    host.hidden = false;
    this.refresh();
  }

  async refresh() {
    try { await loadProjects(); } catch { /* server not there yet: keep the last state */ }
    this.paint();
  }

  paint() {
    const d = projectsCache();
    const p = projectById(getCurrentProject());
    // batch 32: in a folder the name is the folder, the crumb the project (and folders) above it
    const fp = p ? fparts(getCurrentFolder()) : []; // batch 43: a deleted folder is not shown
    const above = p ? [...p.group, ...(fp.length ? [p.name, ...fp.slice(0, -1)] : [])] : [];
    this.crumb.textContent = above.length ? `${above.join(' › ')} ›` : '';
    this.name.textContent = p ? fp.at(-1) || p.name : 'No project';
    this.icon.className = `i ${p ? 'i-clipboard-list' : 'i-circle'}`;
    this.btn.classList.toggle('none', !p);
    const root = d?.root || 'ACTIVE';
    this.where.textContent = d && !d.available ? 'Google Drive is offline: outputs are filed once it is back'
      : p ? `Saves to ${[...p.group, p.name].join('/')}/__comfy outputs${fp.length ? '/' + fp.join('/') : ''}` : `Saves to ${root}/__Comfy UI (Unsorted)`;
    this.onPaint?.();
  }

  /** anchor: what the list drops down from (the chip itself, or the rail's project card). */
  async open(anchor = this.btn) {
    const to = await this.sheet.pick({ title: 'Project', anchor }); // batch 19: a dropdown under the button
    if (to === undefined) return;
    current = to.project || null; currentFolder = current ? to.folder || '' : ''; folderSeen = false;
    await this.refresh();
    toast(current ? `Project: ${projectLabel(current, currentFolder)}` : 'No project: outputs go to Unsorted');
  }
}
