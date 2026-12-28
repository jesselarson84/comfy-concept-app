// history-view.js - browse everything ever generated (from data/history.json
// on the PC, so it is the same on phone and tablet), grouped by session.
// Batch 3:
//   - Multi-select like Google Photos: long-press a tile to start, then tap to
//     add/remove; round check circles top-left on every tile; each date header
//     has a select-all circle on its right. The top bar turns into
//     X · count · ★ · move to project · share · trash · ⋮ (Select all,
//     Remove from Favorites). Batch 13: Folders (labels) are gone - projects
//     do that job; the old data/folders.json is left on the PC, unused.
//   - Tiles are grouped by day (Today, Yesterday, Sat, Jun 20).
//   - Trash deletes the files from the PC after a confirm (server checks every
//     file is inside ComfyUI's output/concept-app folder).
//   - 3D tiles get real preview stills (ui/model-thumbs.js), rendered lazily.
// Batch 19: always grouped by project (projects collapsible, closed at first); a filter
// button in the search box with removable chips for active filters; Favorites is a
// filter (no ★ Favorites button); the stats' today / this month toggle.
import { h, toast, sheetHead } from './dom.js';
import { warmThree } from '../lib/glb.js';
import { getHistory, deleteHistory, patchHistory, getTagger, setTagger, uploadPreview, newProject, newProjectFolder, deleteProjectScope, kidHides, kidDevice } from '../api.js';
import { TYPES, DATES, entryType, entryTypes, entryTags, matches, isFiltering, filterCount, inPeriod, statsOf, TYPE_COLORS, TYPE_KEY, highlight, queryWords, sameSearch } from '../lib/history-filter.js';
import { clipSheet } from './qwen.js';
import { viewUrl, posterUrl } from '../comfy-client.js';
import { deleteThumb, thumbKey } from '../lib/thumb-cache.js';
import { fileLabel, fileKind, mainFile, partCount, resultParts, resultName } from '../lib/outputs.js';
import { bridge, has, absoluteUrl } from '../native.js';
import { loadProjects, projectsCache, scopeDeleted } from './projects.js';
import { ActionMenu } from './action-menu.js';
import { openLayer } from './layers.js';
import { scrollIntoViewSoon } from './viewport.js';

const LONG_PRESS_MS = 450;
const SEARCH_DEBOUNCE_MS = 150; // batch 42
const TILES = 200; // tiles made at a time in an open group
const SHARE_MAX = 50; // the Android app takes this many files in one share
/** No filters on: no search text, no Favorites, empty sets. */
const emptyFilter = () => ({ q: '', fav: false, types: new Set(), models: new Set(), date: null, tags: new Set() });

export class HistoryView {
  /**
   * openViewer(getItems, index) for pictures; openFile(file, meta) for 3D / audio / video.
   * Batch 5: History is a top bar toggle like the node view. It lives in `host`
   * (under the top bar, which stays put); `button` shows the pressed state;
   * onChange(on) lets main hide the node view / picker.
   */
  constructor(openViewer, openFile, { modelThumbs, host, button, onChange, labelOf, onMove, browse, onOpenEdit, onScopeDeleted } = {}) {
    this.openViewer = openViewer; this.openFile = openFile; this.modelThumbs = modelThumbs;
    // Swipe through everything in a folder: browse(list, index) opens list[index] (a picture item
    // or { file, meta }) and lets the viewer / players move to its neighbours.
    this.browse = browse;
    // Batch 11: History is grouped by project by default ("By date" = the day groups).
    this.onMove = onMove;
    // Batch 43: a project / folder was deleted (main repaints the project chip, which may name it).
    this.onScopeDeleted = onScopeDeleted;
    // Batch 42: video edit projects only show on the Edit page, never in Files (onOpenEdit is still accepted, unused).
    void onOpenEdit;
    // Batch 31: no Claude button here any more: select, then tap the Claude button
    // (bottom right); it reads selection() and the selection stays while the chat is open.
    // Batch 19: always grouped by project (the By project / By date toggle is gone).
    // Projects are collapsible and start collapsed (this app load); folder groups stay open.
    this.openProjects = new Set();
    this.filterClosed = new Set(); // batch 40: groups the user closed while a search/filter is on (they open by themselves)
    this.filterClosedFor = null;   // batch 43: the search those were closed in (a new search opens them again)
    // Batch 9: model names for search / filters / stats (main.js knows the presets).
    this.labelOf = labelOf || ((id) => id);
    this.filter = emptyFilter();
    // Batch 19: the stats' period toggle (By type, Top models, Tags); This month by default.
    this.statsPeriod = 'month';
    this.tagsOpen = false;
    this.sessions = [];
    this.previewing = new Set(); // entries whose still is being made / sent
    this.host = host || document.body; this.button = button; this.onChange = onChange;
    this.selected = new Set();   // history entry ids
    this.built = new Map();      // group key -> how many of its tiles are made (a redraw makes as many again)
    this.loaded = false;         // the list has come once
    this.selecting = false;
    this.entries = new Map();    // id -> entry (current list)
    this.list = h('div.history-list');
    this.title = h('h2', {}, 'Files'); // batch 13: History is called Files
    // No close button: the Files toggle in the top bar (or Back) closes it.
    // Batch 19: no ★ Favorites button: Favorites is an option in the Filters box.
    // Batch 34: New folder (a new top-level folder in ACTIVE, ready for outputs). Each
    // project / folder / group row has New folder too: right-click on PC, long-press on touch.
    this.newFolderBtn = h('button.btn.head-btn.hnew-folder', { type: 'button', title: 'New folder', 'aria-label': 'New folder', dataset: { act: 'new-folder' }, onclick: () => this.startNaming({ kind: 'top' }) },
      h('i.i.i-folder-plus', { 'aria-hidden': 'true' }), h('span', {}, 'New folder'));
    this.normalBar = h('div.history-top', {}, this.title, h('span.spacer'), this.newFolderBtn);
    this.naming = null; // batch 34: { kind: 'top' | 'group' | 'folder', group, pid, path, key, label, value }
    this.rowMenu = new ActionMenu();
    this.count = h('span.sel-count', {}, '0');
    // Favorite: favorites the whole selection, or unfavorites it when it is all favorites already.
    this.selFavBtn = h('button.icon-btn.sel-fav', { type: 'button', 'aria-label': 'Favorite', dataset: { act: 'favorite' }, onclick: () => this.favoriteSelected() }, '☆');
    this.selBar = h('div.history-top.sel-bar', { hidden: true },
      h('button.icon-btn', { type: 'button', 'aria-label': 'Cancel selection', dataset: { act: 'cancel-sel' }, onclick: () => this.endSelect() }, '✕'),
      this.count, h('span.spacer'),
      this.selFavBtn,
      h('button.icon-btn', { type: 'button', 'aria-label': 'Move to project', title: 'Move to project', dataset: { act: 'move' }, onclick: () => this.moveSelected() }, h('i.i.i-folder-input')),
      h('button.icon-btn', { type: 'button', 'aria-label': 'Share', dataset: { act: 'share' }, onclick: () => this.share() }, h('i.i.i-share-2')),
      h('button.icon-btn', { type: 'button', 'aria-label': 'Delete', dataset: { act: 'delete' }, onclick: () => this.confirmDelete() }, h('i.i.i-trash-2')));
    // Batch 17: no ⋮ here (it only held Select all; each group's circle selects the group,
    // and in Favorites the star removes the selection from Favorites).
    // Batch 9: search and the stats strip (tap to open). Batch 19: the Type/Model/Date/Tags
    // chips are gone: a filter button sits inside the search box (with a count when filters
    // are on) and opens the Filters box; the active filters show as removable chips below.
    this.search = h('input.hsearch', { type: 'search', placeholder: 'Search prompts and tags', 'aria-label': 'Search Files', autocomplete: 'off', enterkeyhint: 'search',
      oninput: () => { this.filter.q = this.search.value; this.#renderSoon(); } }); // batch 42: debounced
    this.filterN = h('span.hfilter-n', { hidden: true });
    this.filterBtn = h('button.hfilter-btn', { type: 'button', 'aria-label': 'Filters', title: 'Filters', dataset: { act: 'filters' }, onclick: (e) => { e.preventDefault(); this.openFilters(); } },
      h('i.i.i-funnel', { 'aria-hidden': 'true' }), this.filterN);
    this.chips = h('div.hfilters', { hidden: true });
    this.tools = h('div.history-tools', {}, h('div.hsearch-row', {}, h('i.i.i-search', { 'aria-hidden': 'true' }), this.search, this.filterBtn));
    this.statsOpen = localStorage.getItem('historyStatsOpen') === '1';
    this.stats = h('div.hstats', { role: 'button', tabindex: 0, dataset: { act: 'stats' } });
    this.stats.addEventListener('click', (e) => { if (e.target.closest('button, .hswitch')) return; this.statsOpen = !this.statsOpen; localStorage.setItem('historyStatsOpen', this.statsOpen ? '1' : '0'); this.paintStats(); });
    // Batch 34: the active filter chips sit below the stats card (above "N results / Clear"),
    // so tapping a model / type / tag in the card never moves the card.
    this.root = h('div.history', { hidden: true }, this.normalBar, this.selBar, this.tools, this.stats, this.chips, this.list);
    this.host.append(this.root);
    // Android back button / gesture: leaves selection first, then closes History.
    window.addEventListener('popstate', () => {
      if (this.root.hidden) return;
      if (this.selecting && !history.state?.historySel) { this.endSelect(true); return; }
      if (!history.state?.history) { this.close(true); return; }
    });
  }

  get on() { return !this.root.hidden; }

  toggle() { return this.on ? this.close() : this.open(); }

  /** @param o.replace  take over the current history entry (switching over from the node view) */
  async open({ replace = false } = {}) {
    if (this.root.hidden) {
      if (replace) history.replaceState({ history: true }, ''); else history.pushState({ history: true }, '');
      this.#paintOn(true);
    }
    await this.load();
  }

  /** @param fromPop  Back already popped the entry (or another view took it over) */
  close(fromPop) {
    if (this.root.hidden) return;
    this.endSelect(true);
    this.#paintOn(false);
    // Pops this view's entries in one go (a selection adds one).
    if (!fromPop && history.state?.history) history.go(-(1 + (history.state.historySel ? 1 : 0)));
  }

  #paintOn(on) {
    // Batch 9: the tagging line in the stats strip stays current while History is open.
    clearInterval(this.tagTimer);
    if (on) this.tagTimer = setInterval(() => { if (!document.hidden) this.refreshTagger(); }, 10000);
    this.root.hidden = !on;
    if (this.host !== document.body) this.host.hidden = !on;
    document.body.classList.toggle('history-on', on);
    this.button?.setAttribute('aria-pressed', String(on));
    this.button?.classList.toggle('on', on);
    this.onChange?.(on);
  }

  /** Favourite every selected picture, or unfavourite them all when they all are already. */
  async favoriteSelected() {
    const ids = [...this.selected].filter((id) => this.entries.has(id));
    if (!ids.length) return;
    const fav = !ids.every((id) => this.entries.get(id).favorite);
    // Batch 42: only the ones the server accepted get the flag; a failure is counted, not hidden.
    const results = await Promise.allSettled(ids.map((id) => patchHistory(id, { favorite: fav })));
    const { ok, failed, firstError } = settleFavorites(ids, results);
    for (const id of ok) { const e = this.entries.get(id); if (e) e.favorite = fav; }
    if (failed.length) toast(`${failed.length} of ${ids.length} could not be ${fav ? 'added to' : 'removed from'} Favorites: ${firstError}`, 6000);
    else toast(`${fav ? 'Added' : 'Removed'} ${ok.length} ${fav ? 'to' : 'from'} Favorites`);
    // Stay in selection mode; repaint the stars on the tiles (and drop them while the Favorites filter is on).
    if (this.filter.fav && !fav) { this.endSelect(); this.render(); return; }
    for (const t of this.list.querySelectorAll('.thumb[data-id]')) {
      const e = this.entries.get(t.dataset.id);
      if (e) paintFav(t, e);
    }
    this.paintSelection();
  }

  // ---- selection ------------------------------------------------------------
  startSelect(id) {
    if (!this.selecting) { this.selecting = true; history.pushState({ history: true, historySel: true }, ''); }
    if (id) this.selected.add(id);
    this.paintSelection();
  }

  endSelect(fromPop) {
    if (!this.selecting) return;
    this.selecting = false; this.selected.clear();
    if (!fromPop && history.state?.historySel) history.back();
    this.paintSelection();
  }

  /** Batch 42: was a second `toggle` that silently replaced the open / close one above. */
  toggleSelect(id) {
    if (this.selected.has(id)) this.selected.delete(id); else this.selected.add(id);
    if (!this.selected.size) { this.endSelect(); return; }
    this.paintSelection();
  }

  toggleGroup(ids) {
    const all = ids.every((id) => this.selected.has(id));
    if (!this.selecting) this.startSelect();
    for (const id of ids) if (all) this.selected.delete(id); else this.selected.add(id);
    if (!this.selected.size) { this.endSelect(); return; }
    this.paintSelection();
  }

  paintSelection() {
    this.root.classList.toggle('selecting', this.selecting);
    this.selBar.hidden = !this.selecting; this.normalBar.hidden = this.selecting;
    this.count.textContent = String(this.selected.size);
    const sel = [...this.selected].map((id) => this.entries.get(id)).filter(Boolean);
    const allFav = sel.length > 0 && sel.every((e) => e.favorite);
    this.selFavBtn.textContent = allFav ? '★' : '☆';
    this.selFavBtn.classList.toggle('on', allFav);
    this.selFavBtn.setAttribute('aria-label', allFav ? 'Remove from Favorites' : 'Add to Favorites');
    for (const t of this.list.querySelectorAll('.thumb[data-id]')) this.#paintSelected(t);
    for (const g of this.list.querySelectorAll('.history-session')) {
      const ids = JSON.parse(g.dataset.ids || '[]');
      g.querySelector('.sel-all')?.classList.toggle('on', ids.length > 0 && ids.every((id) => this.selected.has(id)));
    }
  }

  #paintSelected(t) {
    const on = this.selected.has(t.dataset.id);
    t.classList.toggle('selected', on); t.setAttribute('aria-pressed', String(on));
  }

  /**
   * Long-press starts selection; a tap opens (or toggles while selecting).
   * Batch 33: keep holding after the long-press and drag to move the selection onto a
   * project / folder / Unsorted row (a mouse can also drag a tile that is already selected).
   */
  #press(el, id, open) {
    let timer = null, start = null, long = false, armed = false;
    el.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      long = false; start = { x: e.clientX, y: e.clientY };
      // a mouse can drag a selected tile straight away; touch needs the long-press first (else it scrolls)
      armed = e.pointerType === 'mouse' && this.selecting && this.selected.has(id);
      clearTimeout(timer);
      timer = setTimeout(() => {
        long = true; armed = true;
        if (!this.selecting) this.startSelect(id); else if (!this.selected.has(id)) this.toggleSelect(id);
        navigator.vibrate?.(15);
      }, LONG_PRESS_MS);
      const move = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        const far = Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 10;
        if (this.drag) { this.#dragMove(ev); return; }
        if (far && armed && this.selecting && this.selected.size) { clearTimeout(timer); long = true; this.#dragStart(ev); return; }
        if (far) clearTimeout(timer);
      };
      const up = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        clearTimeout(timer); armed = false;
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
        if (this.drag) this.#dragEnd(ev.type === 'pointerup');
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    });
    // while a drag is armed or running, the finger moves the tiles, not the page
    el.addEventListener('touchmove', (e) => { if (armed || this.drag) e.preventDefault(); }, { passive: false });
    el.addEventListener('dragstart', (e) => e.preventDefault()); // no native image drag
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('click', (e) => {
      e.preventDefault();
      if (long) { long = false; return; }
      if (this.selecting) this.toggleSelect(id); else open();
    });
  }

  // ---- batch 33: drag and drop onto a project / folder / Unsorted ----------------
  #dragStart(ev) {
    const n = this.selected.size;
    const ghost = h('div.drag-ghost', { 'aria-hidden': 'true' }, h('i.i.i-folder-input'), h('span', {}, `Move ${n} ${n === 1 ? 'item' : 'items'}`));
    document.body.append(ghost);
    this.root.classList.add('dragging');
    this.drag = { ghost, over: null, hoverAt: 0, raf: 0, y: ev.clientY };
    this.#dragMove(ev);
    const tick = () => { if (!this.drag) return; this.#autoScroll(); this.#autoOpen(); this.drag.raf = requestAnimationFrame(tick); };
    this.drag.raf = requestAnimationFrame(tick);
  }

  #dragMove(ev) {
    const d = this.drag;
    d.x = ev.clientX; d.y = ev.clientY;
    d.ghost.style.transform = `translate(${ev.clientX + 14}px, ${ev.clientY - 40}px)`;
    const hit = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.history-session[data-drop]');
    const over = hit && this.list.contains(hit) ? hit : null;
    if (over !== d.over) {
      d.over?.classList.remove('drop-on');
      over?.classList.add('drop-on');
      d.over = over; d.hoverAt = performance.now();
    }
  }

  /** Near the top / bottom edge, scroll the list. */
  #autoScroll() {
    const sc = scroller(this.list), d = this.drag;
    if (!sc) return;
    const r = sc === document.scrollingElement ? { top: 0, bottom: innerHeight } : sc.getBoundingClientRect();
    const edge = 70;
    const dy = d.y < r.top + edge ? -Math.ceil((r.top + edge - d.y) / 6) : d.y > r.bottom - edge ? Math.ceil((d.y - (r.bottom - edge)) / 6) : 0;
    if (dy) { sc.scrollTop += dy; this.#dragMove({ clientX: d.x, clientY: d.y }); }
  }

  /** Hovering a closed project / folder for a moment opens it. */
  #autoOpen() {
    const d = this.drag;
    if (!d.over || !d.over.classList.contains('closed') || performance.now() - d.hoverAt < 700) return;
    const key = d.over.dataset.project;
    if (!key || this.#isOpen(key)) return;
    // Batch 43: while a search / filter is on, a group is open unless the user closed it (filterClosed).
    if (isFiltering(this.filter)) this.filterClosed.delete(key); else this.openProjects.add(key);
    this.render();
    d.over = null; this.#dragMove({ clientX: d.x, clientY: d.y });
  }

  async #dragEnd(drop) {
    const d = this.drag;
    this.drag = null;
    cancelAnimationFrame(d.raf);
    d.ghost.remove(); d.over?.classList.remove('drop-on');
    this.root.classList.remove('dragging');
    if (!drop || !d.over || !this.onMove) return;
    const to = JSON.parse(d.over.dataset.drop);
    const ids = [...this.selected];
    const here = ids.every((id) => { const e = this.entries.get(id); return (e?.project ?? null) === to.project && (e?.folder || '') === to.folder; });
    if (here) return; // dropped where they already are
    if (await this.onMove(ids, to)) { this.endSelect(); await this.load(); }
  }

  // ---- actions on the selection ----------------------------------------------
  /** Batch 31: the selected entries (any kind of file), in the order they were tapped (a Set keeps insertion order). */
  selection() {
    return this.on && this.selecting ? [...this.selected].map((id) => this.entries.get(id)).filter(Boolean) : [];
  }

  selectedFiles() {
    return [...this.selected].map((id) => this.entries.get(id)).filter(Boolean).flatMap((e) => [...(e.images || []), ...(e.files || [])]);
  }

  async share() {
    const files = this.selectedFiles();
    if (!files.length) return;
    if (has('shareImages') && files.length > SHARE_MAX) { toast(`Only ${SHARE_MAX} files can be shared at once. Select fewer.`, 5000); return; }
    // Batch 43: a Kid mode device never shares what the PC hides from it (the native share may not carry its cookie).
    if (await kidHides(files.map((f) => viewUrl(f)))) { toast("Some of these are hidden by Kid mode, so they can't be shared"); return; }
    if (has('shareImages')) {
      try { bridge().shareImages(JSON.stringify(files.map((f) => ({ url: absoluteUrl(viewUrl(f)), name: f.filename })))); } catch (e) { toast('Share failed: ' + e.message); }
      return;
    }
    if (files.length === 1 && has('shareImage')) { bridge().shareImage(absoluteUrl(viewUrl(files[0])), files[0].filename); return; }
    try {
      const blobs = await Promise.all(files.map(async (f) => { const r = await fetch(viewUrl(f)); if (!r.ok) throw new Error(`${f.filename} (${r.status})`); const b = await r.blob(); return new File([b], f.filename, { type: b.type || 'application/octet-stream' }); }));
      if (navigator.canShare?.({ files: blobs })) await navigator.share({ files: blobs });
      else toast('Sharing is not supported in this browser');
    } catch (e) { if (e.name !== 'AbortError') toast('Share failed: ' + e.message); }
  }

  /** Batch 11: the selection (and what was made from it) to another project; its Drive files move too. */
  async moveSelected() {
    const ids = [...this.selected];
    if (!ids.length || !this.onMove) return;
    if (await this.onMove(ids)) { this.endSelect(); await this.load(); }
  }

  async confirmDelete() {
    const ids = [...this.selected];
    if (!ids.length) return;
    const n = ids.length;
    // a result can hold several files (all takes, stems, a model with its maps): they all go, so say how many
    const total = ids.reduce((a, id) => a + partCount(this.entries.get(id)), 0);
    const ok = await confirmDialog(`Delete ${n} ${n === 1 ? 'item' : 'items'}${total > n ? ` (${total} files)` : ''} from the PC? ${n === 1 ? 'Its' : 'Their'} Drive ${n === 1 ? 'copy goes' : 'copies go'} to the Drive trash.`, 'Delete');
    if (!ok) return;
    const filesOf = new Map(ids.map((id) => [id, this.entries.get(id)?.files || []]));
    try {
      const r = await deleteHistory(ids);
      if (r.refused.length) toast(`Deleted ${r.deleted.length}; ${r.refused.length} not deleted: ${r.refused[0].reason}`, 8000);
      else toast(`Deleted ${r.deleted.length}`);
      for (const id of r.deleted) for (const f of filesOf.get(id) || []) deleteThumb(thumbKey(f));
    } catch (e) {
      toast(e.message, 8000);
    } finally {
      // Even after an error the server may have deleted part of the selection:
      // leave selection mode and show what is really there now.
      this.endSelect();
      await this.load();
    }
  }

  // ---- list ----------------------------------------------------------------
  async load() {
    // Batch 42: an older, slower load must not overwrite a newer one.
    const my = ++this.#loadSeq;
    // Batch 42: "Loading…" only when nothing is drawn yet. Replacing a drawn list with it collapsed the
    // scroll container, and Files jumped to the top after every delete / move.
    if (showLoading(this.sessions)) this.list.replaceChildren(h('p.muted', {}, 'Loading…'));
    let sessions;
    // Batch 11: the projects (names, grouping folders) come along for the project groups.
    try { [sessions] = await Promise.all([getHistory(false), loadProjects().catch(() => null)]); } catch (e) {
      if (my !== this.#loadSeq) return;
      const why = e instanceof TypeError ? 'The PC did not answer.' : e.message; // TypeError: the network ("Failed to fetch")
      if (this.loaded) { toast(`${why} This list may be out of date.`, 6000); return; } // what is on screen stays
      this.list.replaceChildren(h('p.muted', {}, why), h('button.btn', { type: 'button', dataset: { act: 'try-again' }, onclick: () => this.load() }, 'Try again')); return;
    }
    if (my !== this.#loadSeq) return;
    this.sessions = sessions; this.loaded = true;
    this.entries = new Map(sessions.flatMap((s) => s.entries.map((e) => [e.id, e])));
    for (const id of [...this.selected]) if (!this.entries.has(id)) this.selected.delete(id);
    this.refreshTagger();
    // Batch 42: keep the scroll position across the redraw (.history is the scrolling element).
    const top = this.root.scrollTop;
    this.render();
    this.root.scrollTop = top;
    this.sendPreviews();
  }
  #loadSeq = 0;
  #renderTimer = 0;
  /** Batch 42: the search box redraws once typing pauses, not on every key. */
  #renderSoon() {
    // Keyboard sweep: if a finger is down when the timer fires (a tile tapped right after typing, the tap's blur starting the keyboard
    // hiding), the list must not be rebuilt under it: the tile would be replaced between pointerdown and click and the tap lost.
    if (!this.#trackDown) { this.#trackDown = true; const set = (v) => () => { this.#down = v; }; document.addEventListener('pointerdown', set(true), true); document.addEventListener('pointerup', set(false), true); document.addEventListener('pointercancel', set(false), true); }
    const fire = () => { if (this.#down) { this.#renderTimer = setTimeout(fire, 120); return; } this.render(); };
    clearTimeout(this.#renderTimer); this.#renderTimer = setTimeout(fire, SEARCH_DEBOUNCE_MS);
  }
  #down = false;
  #trackDown = false;

  // ---- batch 9: search, filters, stats ----------------------------------------
  /** Everything in Files, newest first. */
  allEntries() {
    const all = this.sessions.flatMap((s) => s.entries).filter((e) => e.images?.length || e.files?.length).sort((a, b) => b.createdAt - a.createdAt);
    return this.kind ? all.filter((e) => entryTypes(e).includes(this.kind)) : all;
  }

  /**
   * What this page is showing (the frame's sections, ui/shell.js): kind = only that type of
   * result ('image', 'video', 'audio', '3d'; null = everything), title = its heading,
   * openKey = a project id (or 'unsorted') to show opened.
   */
  setScope({ kind = null, title = 'Files', openKey = null, flat = false } = {}) {
    if (kind !== (this.kind ?? null) || flat !== !!this.flat) { this.built.clear(); if (this.selecting) this.endSelect(); this.flatList = 'all'; this.naming = null; }
    this.kind = kind;
    // flat: a section's Library. One grid of that kind, newest first, with chips (All, Favorites, each project); no folders.
    this.flat = !!flat;
    this.root.classList.toggle('flat', this.flat);
    this.title.textContent = title;
    if (openKey) this.openProjects.add(openKey);
  }

  /** History searched for one tag (a tag tapped in the viewer or the stats). */
  async searchTag(tag) {
    this.filter = { ...emptyFilter(), tags: new Set([tag]) };
    this.search.value = '';
    if (!this.on) await this.open(); else this.render();
  }

  clearFilters() { this.filter = emptyFilter(); this.search.value = ''; this.filterClosed.clear(); this.render(); }

  /** Batch 40: while a search or filter is on, every group with matches is open (unless the user closed it). */
  #isOpen(key) { return isFiltering(this.filter) ? !this.filterClosed.has(key) : this.openProjects.has(key); }

  /** Batch 40: the viewer changed a favourite: keep the entry and the Favorites filter in step. */
  syncFavorite(id, fav) {
    const e = this.entries.get(id); if (!e) return;
    e.favorite = !!fav;
    if (this.filter.fav && !fav) { this.render(); return; }
    for (const t of this.list.querySelectorAll(`.thumb[data-id="${CSS.escape(String(id))}"]`)) paintFav(t, e);
  }

  /**
   * Batch 19: the filter button's count, and one small removable chip per active filter
   * (✕ removes it; tapping the chip opens the Filters box at its section). The row is
   * hidden when no filter is on.
   */
  paintChips() {
    const f = this.filter;
    const n = filterCount(f);
    this.filterN.hidden = !n; this.filterN.textContent = String(n);
    this.filterBtn.classList.toggle('on', n > 0);
    this.filterBtn.setAttribute('aria-label', n ? `Filters (${n} on)` : 'Filters');
    const chip = (label, sec, onX, data = {}) => h('button.hchip.on', { type: 'button', dataset: { act: sec, ...data }, onclick: (e) => { if (e.target.closest('.x')) { onX(); this.render(); } else this.openFilters(sec); } },
      h('span.hchip-t', {}, label), h('span.x', { 'aria-label': `Remove ${label}` }, '✕'));
    const dateLabel = f.date ? (DATES.find((d) => d.key === f.date.key)?.label || `${f.date.from || '…'} – ${f.date.to || '…'}`) : '';
    const chips = [
      f.fav ? chip('★ Favorites', 'fav', () => { f.fav = false; }) : null,
      ...[...f.types].map((t) => chip(TYPES.find((x) => x.key === t)?.label || t, 'type', () => f.types.delete(t), { type: t })),
      ...[...f.models].map((m) => chip(this.labelOf(m), 'model', () => f.models.delete(m), { model: m })),
      f.date ? chip(dateLabel, 'date', () => { f.date = null; }) : null,
      ...[...f.tags].map((t) => chip(t, 'tags', () => f.tags.delete(t), { tag: t })),
    ].filter(Boolean);
    this.chips.replaceChildren(...chips);
    this.chips.hidden = !chips.length;
  }

  paintStats() {
    const all = this.allEntries();
    const s = statsOf(all, { labelOf: this.labelOf });
    this.stats.classList.toggle('open', this.statsOpen);
    this.stats.setAttribute('aria-expanded', String(this.statsOpen));
    this.stats.hidden = !all.length;
    const ch = h('i.i.i-chevron-down.hstats-ch', { 'aria-hidden': 'true' });
    // Batch 19 (mockup v2): one color per type (key order Images, 3D, Video, Audio);
    // the bar only shows the types that were used.
    const typeBar = (cls, st) => h(`span.htbar${cls}`, { 'aria-hidden': 'true' }, ...TYPE_KEY.filter((k) => st.byType[k]).map((k) => h('i', { style: `flex:${st.byType[k]};background:${TYPE_COLORS[k]}` })));
    if (!this.statsOpen) {
      this.stats.replaceChildren(h('span', {}, h('b', {}, String(s.total)), s.total === 1 ? 'output' : 'outputs'), h('span', {}, h('b', {}, String(s.today)), 'today'), h('span', {}, h('b', {}, String(s.month)), 'this month'), typeBar('.mini', s), ch);
      return;
    }
    // Batch 19: today / this month is a two-way toggle for By type, Top models and Tags.
    // "outputs" stays the all-time count; the file list is not affected.
    const sp = statsOf(all.filter((e) => inPeriod(e, this.statsPeriod)), { labelOf: this.labelOf });
    const period = (key, n, label) => h(`button.hperiod${this.statsPeriod === key ? '.on' : ''}`, { type: 'button', role: 'radio', 'aria-checked': String(this.statsPeriod === key), dataset: { period: key },
      onclick: () => { if (this.statsPeriod !== key) { this.statsPeriod = key; this.paintStats(); } } }, h('b', {}, String(n)), h('span', {}, label));
    const max = Math.max(1, ...sp.models.map((m) => m.n));
    const tg = this.taggerState;
    const tagLine = tg ? h('div.htagger', {},
      h('span.hdot', { dataset: { status: tg.status } }),
      h('span', {}, `${{ off: 'Tagging is off', done: 'All tagged', tagging: 'Tagging…', paused: `Tagging paused: ${tg.reason}`, waiting: 'Tagging waits for a quiet GPU' }[tg.status] || 'Tagging'} · ${tg.tagged} of ${tg.total} tagged`),
      h('label.hswitch', { title: 'Background tagging' }, h('input', { type: 'checkbox', checked: tg.enabled, 'aria-label': 'Background tagging', onchange: async (e) => { try { this.taggerState = await setTagger(e.target.checked); this.paintStats(); } catch (err) { toast(err.message, 6000); } } }), h('span'))) : null;
    const tags = sp.tags.filter((t) => t.group); // batch 13: no Colors section
    // Batch 19: Tags starts collapsed ("TAGS · N ›"); tap the heading to open it. No colored dots.
    const tagsHead = h('button.hsec.hsec-btn', { type: 'button', 'aria-expanded': String(this.tagsOpen), dataset: { act: 'tags-toggle' }, onclick: () => { this.tagsOpen = !this.tagsOpen; this.paintStats(); } },
      `Tags · ${tags.length}`, h(`i.i.${this.tagsOpen ? 'i-chevron-down' : 'i-chevron-right'}`, { 'aria-hidden': 'true' }));
    this.stats.replaceChildren(...[
      h('div.hnums', {}, h('div', {}, h('b', {}, String(s.total)), h('span', {}, s.total === 1 ? 'output' : 'outputs')),
        h('div.hperiods', { role: 'radiogroup', 'aria-label': 'Stats period' }, period('today', s.today, 'today'), period('month', s.month, 'this month'))),
      h('div.hsec', {}, 'By type'), typeBar('', sp),
      // The key always shows all four types at full strength, with no numbers.
      h('div.hlegend', {}, ...TYPE_KEY.map((k) => h('span', { dataset: { type: k } }, h('i.hsw', { style: `background:${TYPE_COLORS[k]}` }), TYPES.find((t) => t.key === k)?.label || k))),
      sp.models.length ? h('div.hsec', {}, 'Top models') : null,
      // Each model's bar takes the color of the type it makes.
      ...sp.models.map((m) => h('button.hbar', { type: 'button', dataset: { model: m.id, type: m.type }, onclick: () => { this.filter.models = new Set([m.id]); this.render(); } }, h('span', {}, m.label), h('i', {}, h('b', { style: `width:${Math.round((m.n / max) * 100)}%;background:${TYPE_COLORS[m.type] || TYPE_COLORS.image}` })), h('span.n', {}, String(m.n)))),
      tags.length ? tagsHead : null,
      tags.length && this.tagsOpen ? h('div.htags', {}, ...tags.slice(0, 60).map((t) => h('button.htag', { type: 'button', dataset: { tag: t.tag }, onclick: () => this.searchTag(t.tag) }, t.tag, h('em', {}, String(t.n))))) : null,
      tagLine, ch].filter(Boolean));
  }

  async refreshTagger() {
    try { this.taggerState = await getTagger(); } catch { this.taggerState = null; }
    if (this.on) this.paintStats();
  }

  /** Filter sheet: Favorites (batch 19), Type, Model, Date, Tags; opens scrolled to the chip that was tapped. */
  openFilters(section = 'fav') {
    const f = this.filter, s = statsOf(this.allEntries(), { labelOf: this.labelOf });
    const sheet = new Sheet();
    // Batch 43: the filters change live, so closing the sheet any way (Show, outside, Back) shows them.
    sheet.afterClose = () => this.render();
    const pill = (label, on, click, data = {}) => h(`button.htag${on ? '.on' : ''}`, { type: 'button', dataset: data, onclick: (e) => { click(); e.currentTarget.classList.toggle('on'); count(); } }, label);
    const toggle = (set, v) => (set.has(v) ? set.delete(v) : set.add(v));
    const showBtn = h('button.btn.primary', { type: 'button', dataset: { act: 'show' }, onclick: () => sheet.close() });
    const count = () => { showBtn.textContent = `Show ${this.allEntries().filter((e) => matches(e, f, { labelOf: this.labelOf })).length}`; };
    // Batch 43: one handler for both boxes (h() adds listeners, so to's old from.onchange() was null and To did nothing).
    const setRange = () => { f.date = from.value || to.value ? { from: from.value, to: to.value } : null; dateRow.querySelectorAll('.htag').forEach((b) => b.classList.remove('on')); count(); };
    const from = h('input.sheet-input', { type: 'date', value: f.date?.from || '', 'aria-label': 'From', onchange: () => setRange() });
    const to = h('input.sheet-input', { type: 'date', value: f.date?.to || '', 'aria-label': 'To', onchange: () => setRange() });
    const dateRow = h('div.htags', {}, ...DATES.map((d) => h(`button.htag${f.date?.key === d.key ? '.on' : ''}`, { type: 'button', dataset: { date: d.key }, onclick: (e) => {
      const on = f.date?.key === d.key; f.date = on ? null : { key: d.key };
      dateRow.querySelectorAll('.htag').forEach((b) => b.classList.remove('on')); if (!on) e.currentTarget.classList.add('on'); from.value = ''; to.value = ''; count();
    } }, d.label)));
    const sec = (key, title, ...body) => h('div.hf-sec', { dataset: { sec: key } }, h('div.hsec', {}, title), ...body);
    const favN = this.allEntries().filter((e) => e.favorite).length;
    sheet.open('Filters', [
      sec('fav', 'Favorites', h('div.htags', {}, pill(`★ Favorites ${favN}`, f.fav, () => { f.fav = !f.fav; }, { fav: '1' }))),
      sec('type', 'Type', h('div.htags', {}, ...TYPES.filter((t) => s.byType[t.key]).map((t) => pill(`${t.label} ${s.byType[t.key]}`, f.types.has(t.key), () => toggle(f.types, t.key), { type: t.key })))),
      sec('model', 'Model', h('div.htags', {}, ...s.allModels.map((m) => pill(`${m.label} ${m.n}`, f.models.has(m.id), () => toggle(f.models, m.id), { model: m.id })))),
      sec('date', 'Date', dateRow, h('div.hdates', {}, from, h('span.muted', {}, 'to'), to)),
      sec('tags', 'Tags', s.tags.length ? h('div.htags', {}, ...s.tags.slice(0, 60).map((t) => pill(`${t.tag} ${t.n}`, f.tags.has(t.tag), () => toggle(f.tags, t.tag), { tag: t.tag }))) : h('p.muted', {}, 'No tags yet: they are added in the background while the GPU is quiet.')),
      h('div.sp-actions.hf-actions', {}, h('button.btn', { type: 'button', dataset: { act: 'clear' }, onclick: () => { this.clearFilters(); sheet.close(); } }, 'Clear'), showBtn),
    ]);
    sheet.el.classList.add('filter-sheet');
    count();
    sheet.el.querySelector(`[data-sec="${section}"]`)?.scrollIntoView({ block: 'start' });
  }

  /**
   * Send the tagger a still for 3D models and videos, once: a 3D tile's still when
   * the tile renders it (ModelThumbs.onStill, lazy as before). Batch 36: a video sends
   * a grid of frames from the whole clip (Qwen tags motion and camera from it), also
   * for videos tagged before from their first frame only.
   */
  async sendPreviews() {
    const need = (e) => e && !e.tags && !e.preview && !this.previewing.has(e.id);
    const needClip = (e) => !e.clip && !e.tags?.clip && !this.previewing.has(e.id);
    const send = async (e, blob, opt) => { this.previewing.add(e.id); try { if (blob) { await uploadPreview(e.id, blob, opt); e.preview = true; if (opt?.clip) e.clip = true; } } catch { /* the tagger skips it */ } };
    // Batch 43: nothing is sent from a Kid mode device (api.js refuses it): no frames are read for it either.
    if (kidDevice()) return;
    if (this.modelThumbs) {
      const byFile = new Map(this.allEntries().filter((e) => need(e) && entryType(e) === '3d').map((e) => [`${e.files[0].subfolder || ''}/${e.files[0].filename}`, e]));
      this.modelThumbs.onStill = (file, blob) => { const e = byFile.get(`${file.subfolder || ''}/${file.filename}`); if (need(e)) send(e, blob); };
    }
    for (const e of this.allEntries()) {
      if (entryType(e) !== 'video' || !needClip(e)) continue;
      // Batch 43: marked before the slow clip sheet, so an overlapping load does not send it twice, and a
      // clip that fails (and is tagged already) is not downloaded again on every Files refresh this visit.
      const tagged = !!e.tags || !!e.preview;
      this.previewing.add(e.id);
      const grid = await clipSheet(viewUrl(e.files[0])).catch(() => null);
      if (grid) await send(e, grid, { clip: true });
      else if (!tagged) await send(e, await firstFrame(viewUrl(e.files[0])));
    }
  }

  render() {
    this.paintChips();
    this.paintStats();
    const all = this.allEntries();
    const filtering = isFiltering(this.filter);
    // Batch 43: groups closed in one search do not stay closed in the next (refining the same words keeps them).
    if (!filtering || !sameSearch(this.filterClosedFor, this.filter)) this.filterClosed.clear();
    if (filtering ? !sameSearch(this.filterClosedFor, this.filter) : this.filterClosedFor) this.built.clear(); // another list: from its first tiles
    this.moreTiles?.disconnect(); this.moreTiles = null;
    this.filterClosedFor = filtering ? snapshotFilter(this.filter) : null;
    if (this.flat) return this.#renderFlat(all, filtering);
    const top = this.naming?.kind === 'top' ? [this.#nameRow()] : [];
    if (!all.length && !projectsCache()?.projects?.length) { this.list.replaceChildren(...top, h('p.muted', {}, 'Nothing generated yet.')); this.paintSelection(); return; }
    const shown = filtering ? all.filter((e) => matches(e, this.filter, { labelOf: this.labelOf })) : all;
    // Batch 42: a search / filter change must not leave Delete / Move acting on items that are no longer shown.
    pruneSelection(this.selected, shown);
    if (this.selecting && !this.selected.size) this.endSelect();
    const head = filtering ? [h('div.hresults', {}, `${shown.length} ${shown.length === 1 ? 'result' : 'results'}`, h('button.link', { type: 'button', dataset: { act: 'clear-filters' }, onclick: () => this.clearFilters() }, 'Clear'))] : [];
    // Batch 36: a search that matched what Qwen saw in a clip says so.
    if (filtering && shown.some((e) => e.tags?.clip && this.#capHits(e))) head.push(h('p.hq-hint.muted', {}, h('i.i.i-sparkles.gm-icon', { 'aria-hidden': 'true' }), h('span', {}, 'Qwen matched what happens in the clip, not just the prompt.')));
    if (filtering && !shown.length) { this.list.replaceChildren(...top, ...head, h('p.muted', {}, 'Nothing matches.')); this.paintSelection(); return; }
    // Batch 19: always by project. Folder groups (most recently used first) stay open;
    // the projects in them (also most recent first) are collapsible and start collapsed.
    // Batch 34: empty projects show too (a folder just made), unless filtering.
    const body = byProject(shown, projectsCache(), new Date(), { empty: !filtering }).flatMap((b) => {
      // batch 32: a project holds its folders (as deep as they go), each collapsible like the project
      const secs = b.projects.map((p) => (p.id ? this.#folderSection(p.label, folderTree(p.entries, filtering ? [] : p.folders), { sub: p.sub, key: p.id, depth: 0 })
        : this.#section(p.label, p.entries, { sub: p.sub, cls: '.unsorted', key: 'unsorted', drop: { project: null, folder: '' } })));
      if (!b.head) return secs;
      const n = b.projects.reduce((a, p) => a + p.entries.length, 0);
      const hd = h('div.hgroup', { dataset: { group: b.head } }, h('i.i.i-folder'), h('span.hg-name', {}, b.head), h('span.hg-n', {}, `${b.projects.length} ${b.projects.length === 1 ? 'project' : 'projects'} · ${n}`));
      const rel = b.group.join('/');
      this.#rowMenu(hd, () => this.startNaming({ kind: 'group', group: rel, label: b.head }), () => this.deleteScope({ group: rel }));
      const naming = this.naming?.kind === 'group' && this.naming.group === rel ? [this.#nameRow()] : [];
      // Batch 19: each folder is one card holding its projects (option B).
      return [h('div.hgroup-card', { dataset: { group: b.head } }, hd, ...naming, ...secs)];
    });
    // Keyboard sweep: the folder-name box is focused once when naming starts (or when it was the box being typed in); every other redraw
    // (search typing, a finished job) used to pull focus into it and bring the keyboard back.
    const hadNameFocus = document.activeElement?.classList?.contains('hname-input');
    this.list.replaceChildren(...top, ...head, ...body);
    this.paintSelection();
    if (this.naming && (!this.naming.focused || hadNameFocus)) { const ni = this.list.querySelector('.hname-input'); if (ni) { this.naming.focused = true; ni.focus({ preventScroll: true }); } }
  }

  /** A section's Library: chips for the lists the results fall into, then one grid. */
  #renderFlat(all, filtering) {
    const what = { image: 'pictures', video: 'clips', audio: 'songs', '3d': 'models' }[this.kind] || 'results';
    if (!all.length) { this.list.replaceChildren(h('p.muted', {}, `No ${what} yet. What you make here shows up in this Library.`)); this.paintSelection(); return; }
    const shown = filtering ? all.filter((e) => matches(e, this.filter, { labelOf: this.labelOf })) : all;
    const lists = flatLists(shown, projectsCache()?.projects || []);
    const cur = lists.find((l) => l.key === this.flatList) || lists[0];
    this.flatList = cur.key;
    pruneSelection(this.selected, cur.entries);
    if (this.selecting && !this.selected.size) this.endSelect();
    const chips = h('div.lib-chips', { role: 'toolbar', 'aria-label': 'Lists' }, ...lists.map((l) => h(`button.lib-chip${l.key === cur.key ? '.on' : ''}`, { type: 'button', 'aria-pressed': String(l.key === cur.key), dataset: { list: l.key },
      onclick: () => { if (this.flatList === l.key) return; this.flatList = l.key; this.built.clear(); if (this.selecting) this.endSelect(); this.render(); this.list.scrollTop = 0; } }, l.name, h('em', {}, String(l.entries.length)))));
    const head = filtering ? [h('div.hresults', {}, `${shown.length} ${shown.length === 1 ? 'result' : 'results'}`, h('button.link', { type: 'button', dataset: { act: 'clear-filters' }, onclick: () => this.clearFilters() }, 'Clear'))] : [];
    this.openProjects.add('flat'); this.filterClosed.delete('flat');
    const body = cur.entries.length ? this.#section(cur.name, cur.entries, { cls: '.flat-all', key: 'flat' }) : h('p.muted', {}, filtering ? 'Nothing matches.' : 'Nothing here yet.');
    this.list.replaceChildren(chips, ...head, body);
    this.paintSelection();
  }

  // ---- batch 34: New folder ---------------------------------------------------
  /** Show the inline name box: at the top (kind top), in a group card, or under a project / folder. */
  startNaming(n) {
    if (this.selecting) this.endSelect();
    this.naming = { value: '', ...n };
    if (n.kind === 'folder') this.openProjects.add(n.key);
    this.render();
    // the keyboard is not up yet: scroll the row into view once the window has resized for it
    scrollIntoViewSoon(this.list.querySelector('.hname-row'), 'nearest');
  }

  /** The inline "Folder name" box. Enter saves (the folder is made on Drive), Escape cancels. */
  #nameRow() {
    const n = this.naming;
    const input = h('input.hname-input', { type: 'text', value: n.value || '', placeholder: n.kind === 'folder' ? `New folder in ${n.label}` : n.kind === 'group' ? `New folder in ${n.label}` : 'New folder name', 'aria-label': 'New folder name', enterkeyhint: 'done', autocomplete: 'off', autocapitalize: 'words', maxlength: 120, dataset: { ownEscape: '' } });
    let busy = false;
    const cancel = () => { if (busy || this.naming !== n) return; this.naming = null; this.render(); };
    const save = async () => {
      const name = input.value.trim().replace(/\s+/g, ' ');
      if (!name) { cancel(); return; }
      if (busy) return;
      busy = true; input.disabled = true;
      try {
        if (n.kind === 'folder') await newProjectFolder(n.pid, n.path ? `${n.path}/${name}` : name);
        else await newProject(name, n.kind === 'group' ? n.group : '');
        this.naming = null;
        await loadProjects().catch(() => null);
        if (n.kind === 'folder') this.openProjects.add(n.key);
        toast(`Folder "${name}" made`);
        this.render();
      } catch (e) { busy = false; input.disabled = false; toast(e.message, 6000); input.focus(); }
    };
    input.addEventListener('input', () => { n.value = input.value; });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); save(); } else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    });
    // keep the focus in the box while its buttons are pressed
    const keep = (e) => e.preventDefault();
    return h(`div.hname-row${n.kind === 'folder' ? '.hfolder' : ''}`, { style: n.depth ? `--depth:${n.depth}` : undefined },
      h('i.i.i-folder-plus', { 'aria-hidden': 'true' }), input,
      h('button.icon-btn.hname-ok', { type: 'button', 'aria-label': 'Create folder', title: 'Create', dataset: { act: 'name-ok' }, onpointerdown: keep, onclick: save }, h('i.i.i-check')),
      h('button.icon-btn.hname-no', { type: 'button', 'aria-label': 'Cancel', title: 'Cancel', dataset: { act: 'name-cancel' }, onpointerdown: keep, onclick: cancel }, '✕'));
  }

  /**
   * Batch 36: delete a project, a folder in one, or a grouping folder, with every output in it
   * (from the PC; Drive copies to the Drive trash), after a confirm that says how many.
   */
  async deleteScope(scope) {
    let info;
    try { info = await deleteProjectScope(scope, true); } catch (e) { toast(e.message, 6000); return; }
    const what = info.kind === 'project' ? 'project' : 'folder';
    if (!(await confirmDialog(deleteScopeText(info), 'Delete'))) return;
    const filesOf = new Map([...this.entries.values()].map((e) => [e.id, e.files || []]));
    try {
      const r = await deleteProjectScope(scope);
      for (const id of r.deleted) for (const f of filesOf.get(id) || []) deleteThumb(thumbKey(f));
      if (r.removed) scopeDeleted(scope); // batch 43: new outputs no longer go there
      if (!r.removed) toast(`Deleted ${r.deleted.length}; ${r.refused.length} not deleted (${r.refused[0]?.reason || "it could not be removed"}), so the ${what} stays`, 8000);
      else toast(`Deleted "${info.label}"${r.kept ? ' (its folder stays on Drive: it has other files)' : ''}`, r.kept ? 6000 : 3000);
    } catch (e) { toast(e.message, 8000); }
    await this.load();
    try { this.onScopeDeleted?.(scope); } catch { /* the list is right either way */ }
  }

  /** A row's menu (New folder, batch 36: Delete): right-click with a mouse, long-press on touch. */
  #rowMenu(el, onNew, onDelete) {
    // the menu opens where the row was right-clicked / pressed
    const open = (x, y) => {
      if (this.selecting || this.rowMenu.isOpen) return;
      navigator.vibrate?.(15);
      const right = Math.min(innerWidth - 8, Math.max(x + 200, 268));
      const at = { getBoundingClientRect: () => ({ top: y, bottom: y, left: x, right }), setAttribute: () => {} };
      this.rowMenu.open(at, [{ items: [{ act: 'new-folder', icon: 'i-folder-plus', label: 'New folder', fn: onNew }, ...(onDelete ? [{ act: 'delete-folder', icon: 'i-trash-2', label: 'Delete', danger: true, fn: onDelete }] : [])] }]);
    };
    let timer = null, start = null, fired = false;
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!fired) open(e.clientX, e.clientY); });
    el.addEventListener('pointerdown', (e) => {
      fired = false;
      if (e.pointerType === 'mouse') return;
      start = { x: e.clientX, y: e.clientY };
      clearTimeout(timer);
      timer = setTimeout(() => { fired = true; open(start.x, start.y); }, LONG_PRESS_MS);
    });
    el.addEventListener('pointermove', (e) => { if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) clearTimeout(timer); });
    for (const t of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(t, () => clearTimeout(timer));
    // the tap that ends a long-press does not also open / close the row
    el.addEventListener('click', (e) => { if (fired) { fired = false; e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  }

  /** Batch 32: a project or a folder in it: its own pictures, then its folders (open ones only). */
  #folderSection(label, node, { sub = '', key, pid = key, depth = 0, path = '' }) {
    const open = this.#isOpen(key);
    const kids = open ? node.kids.map((k) => this.#folderSection(k.name, k, { key: `${pid}/${k.path}`, pid, depth: depth + 1, path: k.path })) : [];
    const all = node.all.filter((e) => e.images.length || e.files?.length).map((e) => e.id);
    return this.#section(label, node.entries, { sub, key, depth, children: kids, count: node.count, allIds: all, folder: depth > 0, empty: !node.count && !node.kids.length, drop: { project: pid, folder: path } });
  }

  /**
   * One project's tiles with its header and select-all circle. Batch 19: tapping the
   * header opens / closes it (closed at first); a closed project builds no tiles.
   * Batch 32: children = its folders' sections; count and allIds include everything below.
   */
  /** Batch 36: does the search hit a word of this entry's caption? */
  #capHits(e) {
    const q = queryWords(this.filter?.q);
    return !!(q.length && e.tags?.caption && highlight(e.tags.caption, this.filter.q).some((p) => p.hit));
  }
  #capCard(e) {
    const type = entryType(e);
    const meta = [this.labelOf?.(e.workflow) || e.workflow, type === 'video' ? 'video' : null, e.tags?.clip ? 'Qwen watched the whole clip' : null].filter(Boolean).join(' · ');
    return h('div.hcap', { dataset: { cap: e.id } }, h('p', {}, ...highlight(e.tags.caption, this.filter.q).map((p) => (p.hit ? h('mark', {}, p.t) : p.t))), h('small.muted', {}, meta));
  }

  /**
   * An open group's tiles, the first ones only: thousands at once take a phone seconds. The rest
   * follows in blocks as the end comes near. make(entry) -> its tile, and its caption when searching.
   */
  #tiles(key, entries, make) {
    const grid = h('div.thumbs.grid'), end = h('div.thumbs-more', { 'aria-hidden': 'true' });
    let n = 0;
    const add = (to) => {
      const els = entries.slice(n, to).flatMap(make);
      n = Math.min(to, entries.length);
      this.built.set(key, n);
      grid.append(...els);
      return els;
    };
    add(Math.max(TILES, this.built.get(key) || 0));
    if (n >= entries.length) return [grid];
    // the list is not on the page yet while it is being drawn, but its scroller (root) is
    const io = (this.moreTiles ||= new IntersectionObserver((seen) => { for (const x of seen) if (x.isIntersecting) x.target.more(); }, { root: this.root, rootMargin: '1500px 0px' }));
    end.more = () => {
      for (const t of add(n + TILES)) if (t.dataset.id) this.#paintSelected(t);
      io.unobserve(end);
      if (n < entries.length) io.observe(end); else end.remove(); // observed anew: it may still be near
    };
    io.observe(end);
    return [grid, end];
  }

  #section(label, entries, { sub = '', cls = '', key = '', depth = 0, children = [], count, allIds, folder = false, empty = false, drop = null } = {}) {
    {
      const open = this.#isOpen(key);
      const s = { label, entries };
      // Turn history entries into the same item shape the viewer uses.
      const items = s.entries.filter((e) => e.images.length).map((e) => ({
        key: e.id, historyId: e.id, image: e.images[0], lqip: e.lqip, favorite: e.favorite, count: e.images.length, status: 'done', tags: [...new Set(entryTags(e))], at: e.createdAt,
        meta: { prompt: e.prompt, negative: e.negative, seed: e.seed, workflow: e.workflow, legacyWorkflow: e.legacyWorkflow, width: e.width, height: e.height, steps: e.steps, strength: e.strength, reference: e.reference, action: e.action, parent: e.parent, promptId: e.promptId, claudeGraph: e.claudeGraph,
          params: e.action ? undefined : e.params, aspect: e.aspect, res: e.res, loras: e.loras, mask: e.mask, corners: e.corners, inputs: e.inputs },
        project: e.project ?? null, folder: e.folder || '', drive: driveInfo(e, projectsCache()), tagsBy: e.tags || null,
      }));
      // Non-image results (3D .glb, audio, video) open the 3D viewer / audio player / file sheet. A 3D model
      // counts as one even when pictures (its texture maps) came with it.
      const files = s.entries.filter((e) => mainFile(e));
      const pictures = s.entries.filter((e) => e.images.length && !mainFile(e));
      const fileMeta = (e) => ({ prompt: e.prompt, seed: e.seed, workflow: e.workflow, legacyWorkflow: e.legacyWorkflow, params: e.params, steps: e.steps, retake: e.retake, tags: e.tags || null, historyId: e.id });
      const byId = new Map(items.map((it) => [it.historyId, it]));
      // Everything in the order of the tiles: pictures, then videos / audio / 3D / other files. Batch 40: a result
      // with several files opens with EVERY one of them (swipe / strip), not just the first. Made on the first tap.
      const first = new Map(); // entry id -> index of its first part in the list
      let list = null;
      const open1 = (id) => {
        list ||= [...pictures, ...files].flatMap((e) => {
          const it = byId.get(e.id), meta = live(fileMeta(e), e), many = e.images.length > 1;
          return resultParts(e).map((p) => (p.file ? { file: p.file, meta } : live({ ...it, key: many ? `${e.id}:${e.images.indexOf(p.image)}` : it.key, image: p.image, imgNo: e.images.indexOf(p.image) + 1, others: e.files?.length || 0 }, e)))
            .map((x) => { x.of = e.id; return x; });
        });
        if (!first.size) list.forEach((x, n) => { if (!first.has(x.of)) first.set(x.of, n); });
        const n = first.get(id);
        if (this.browse) this.browse(list, n);
        else if (list[n].image) { const pics = list.filter((x) => x.image); this.openViewer(() => pics, pics.indexOf(list[n])); } else this.openFile?.(list[n].file, list[n].meta);
      };
      const ids = allIds || [...pictures, ...files].map((e) => e.id);
      const check = () => h('span.sel-check', { 'aria-hidden': 'true' }, h('i.i.i-check'));
      const badge = (e) => (partCount(e) > 1 ? h('span.thumb-count', {}, String(partCount(e))) : null);
      const pictureTile = (e) => {
        const it = byId.get(e.id);
        // The PC's premade poster (v = the job, so the phone keeps it), over a blur of it sent with the list.
        return h('button.thumb.s-done', { type: 'button', dataset: { id: it.historyId }, style: lqStyle(it.lqip) }, // batch 33: no title tooltip (fought long-press / drag)
          h('img', { src: posterUrl(it.image, { v: it.image.v ?? it.meta.promptId ?? it.historyId }), loading: 'lazy', decoding: 'async', alt: '' }), h('span.thumb-label'), badge(e), check());
      };
      const fileTile = (e) => {
        const f = mainFile(e), img = h('img', { alt: '', loading: 'lazy', decoding: 'async' });
        const b = h('button.thumb.s-done.is-file', { type: 'button', dataset: { id: e.id, file: f.filename || '' }, style: e.images.length ? undefined : lqStyle(e.lqip) }, img, h('span.thumb-label', {}, fileLabel(f)), badge(e), check());
        const kind = fileKind(f), glb = /\.(glb|gltf)$/i.test(f.filename || ''), still = this.modelThumbs && (glb || kind === 'video');
        if (kind === '3d') warmThree(); // three.js ready before a 3D result is opened
        const old = () => (still ? this.modelThumbs.attach(b, img, f, e.parent?.image || sourceImage(e)) : (img.hidden = true));
        // Videos, audio and 3D: the PC's premade frame / waveform / model still; the old way only when it has none
        // (a 3D still rendered here then goes to the PC, so no device renders it again).
        if ((kind === 'video' || kind === 'audio' || (kind === '3d' && glb)) && (f.type || 'output') === 'output') {
          b.classList.add(kind === 'video' ? 'is-video' : kind === 'audio' ? 'is-audio' : 'is-3d');
          const url = posterUrl(f, { v: f.v ?? e.promptId ?? e.id });
          if (NO_POSTER.has(url)) old(); // the PC had none a moment ago (file gone from it): not asked again on every redraw
          else {
            img.addEventListener('error', () => { NO_POSTER.add(url); img.removeAttribute('src'); old(); }, { once: true });
            img.src = url;
          }
        }
        // Batch 36: videos get a real frame too (model-thumbs.js), never a black tile.
        else if (still) old();
        else if (e.parent?.image) img.src = viewUrl(e.parent.image, { thumb: true });
        else img.hidden = true;
        return b;
      };
      const searching = !!String(this.filter?.q || '').trim();
      const tile = (e) => {
        const b = mainFile(e) ? fileTile(e) : pictureTile(e);
        paintFav(b, e);
        this.#press(b, e.id, () => open1(e.id));
        // Batch 36: while searching, a match's caption shows under it, the matched words marked.
        return searching && this.#capHits(e) ? [b, this.#capCard(e)] : [b];
      };
      const tiles = open && ids.length && (pictures.length || files.length) ? this.#tiles(key, [...pictures, ...files], tile) : [];
      // Batch 42: no edit-project tiles here (they only show on the Edit page).
      const flip = () => {
        const set = isFiltering(this.filter) ? this.filterClosed : null;
        this.built.delete(key); // opened again: from its first tiles
        if (set) { if (set.has(key)) set.delete(key); else set.add(key); }
        else if (this.openProjects.has(key)) this.openProjects.delete(key); else this.openProjects.add(key);
        this.render();
      };
      const n = count ?? s.entries.length;
      // Batch 34: projects and their folders get New folder (Unsorted cannot hold folders).
      const naming = open && drop?.project && this.naming?.kind === 'folder' && this.naming.key === key ? this.#nameRow() : null;
      const sec = h(`section.history-session${cls}${folder ? '.hfolder' : ''}${open ? '' : '.closed'}`, { style: depth ? `--depth:${depth}` : undefined, dataset: { ids: JSON.stringify(ids), ...(key ? { project: key } : {}), ...(folder ? { folder: key } : {}), ...(drop ? { drop: JSON.stringify(drop) } : {}) } },
        h('h3', { role: 'button', tabindex: 0, 'aria-expanded': String(open), onclick: flip, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } } },
          h(`i.i.hp-ch.${open ? 'i-chevron-down' : 'i-chevron-right'}`, { 'aria-hidden': 'true' }),
          folder ? h('i.i.i-folder.hf-icon', { 'aria-hidden': 'true' }) : null,
          h('span.day', {}, s.label, sub ? h('small.proj-sub', {}, sub) : null), h('small.day-n', {}, String(n)),
          ids.length ? h('button.sel-all', { type: 'button', 'aria-label': `Select all from ${s.label}`, onclick: (e) => { e.stopPropagation(); this.toggleGroup(ids); } }, h('i.i.i-check')) : null),
        naming,
        ...tiles,
        open && empty && !naming ? h('p.muted.hf-empty', {}, 'Empty. Move pictures here, or pick this folder for new outputs.') : null,
        ...(open ? children : []));
      if (drop?.project) this.#rowMenu(sec.querySelector('h3'), () => this.startNaming({ kind: 'folder', pid: drop.project, path: drop.folder || '', key, label, depth: depth + 1 }), () => this.deleteScope(drop.folder ? { project: drop.project, folder: drop.folder } : { project: drop.project }));
      return sec;
    }
  }
}

/**
 * Batch 11: entries (newest first) grouped by project for History:
 * [{ head: 'Apps' | null, projects: [{ id, label, sub, entries }] }]
 * A grouping folder (Apps, GTA 6 Mods) gathers its projects under one header; a
 * project right in ACTIVE stands alone. Most recently used first; Unsorted (no
 * project, or a project no longer known) always last.
 */
export function byProject(entries, data, now = new Date(), { empty = false } = {}) {
  const known = new Map((data?.projects || []).map((p) => [p.id, p]));
  const per = new Map();
  for (const e of [...entries].sort((a, b) => b.createdAt - a.createdAt)) {
    const id = e.project && known.has(e.project) ? e.project : null;
    if (!per.has(id)) per.set(id, []);
    per.get(id).push(e);
  }
  // Batch 34: with empty, projects with nothing in them yet show too (newest made first among them).
  if (empty) for (const p of data?.projects || []) if (!per.has(p.id) && !p.missing) per.set(p.id, []);
  const blocks = new Map();
  for (const [id, list] of per) {
    if (!id) continue;
    const p = known.get(id);
    const head = p.group.length ? p.group.join(' › ') : null;
    const key = head ? `g:${head}` : `p:${id}`;
    if (!blocks.has(key)) blocks.set(key, { head, group: p.group, latest: 0, projects: [] });
    const b = blocks.get(key);
    const latest = list.length ? list[0].createdAt : p.createdAt || 0;
    const when = list.length ? dayLabel(new Date(latest), now) : 'Empty';
    b.projects.push({ id, label: p.name, sub: `${when}${p.missing ? ' · folder not found on Drive' : ''}`, entries: list, latest, folders: p.folders || [] });
    b.latest = Math.max(b.latest, latest);
  }
  const out = [...blocks.values()].sort((a, b) => b.latest - a.latest);
  for (const b of out) b.projects.sort((x, y) => y.latest - x.latest);
  if (per.has(null)) out.push({ head: null, projects: [{ id: null, label: 'Unsorted', sub: `In ${data?.root || 'ACTIVE'}/__Comfy UI · select some to move them into a project`, entries: per.get(null) }] });
  return out;
}

/**
 * Batch 32: a project's entries as a folder tree (entry.folder "Yachts/Night").
 * Node = { name, path, entries (its own, newest first), kids (sub folders, most
 * recent first), count (everything below it too), all (every entry below it) }.
 * folders: the project's known folders, so an empty one still shows.
 */
export function folderTree(entries, folders = []) {
  const make = (name, path) => ({ name, path, entries: [], children: new Map() });
  const root = make('', '');
  const node = (f) => {
    let n = root; const acc = [];
    for (const part of String(f || '').split('/').filter(Boolean)) {
      acc.push(part);
      const k = part.toLowerCase();
      if (!n.children.has(k)) n.children.set(k, make(part, acc.join('/')));
      n = n.children.get(k);
    }
    return n;
  };
  for (const f of folders) node(f);
  for (const e of entries) node(e.folder).entries.push(e);
  const fin = (n) => {
    n.entries.sort((a, b) => b.createdAt - a.createdAt);
    n.kids = [...n.children.values()].map(fin).sort((a, b) => b.latest - a.latest || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    n.count = n.entries.length + n.kids.reduce((a, k) => a + k.count, 0);
    n.latest = Math.max(n.entries[0]?.createdAt || 0, ...n.kids.map((k) => k.latest));
    n.all = [...n.entries, ...n.kids.flatMap((k) => k.all)];
    delete n.children;
    return n;
  };
  return fin(root);
}

/** Batch 11: where an entry's (first) output is filed on Drive, for the viewer's Details. */
export function driveInfo(e, data) {
  const f = e.images?.[0] || e.files?.[0];
  if (!f) return null;
  const rec = e.filed?.[`${f.subfolder || ''}/${f.filename}`];
  const root = data?.root || 'ACTIVE';
  const p = (id) => data?.projects.find((x) => x.id === id);
  const base = (id, d) => (id && p(id) ? `${root}/${[...p(id).group, p(id).name].join('/')}/__comfy outputs${d ? '/' + d : ''}` : `${root}/__Comfy UI`);
  if (!rec) return { state: 'waiting', path: '' };
  const at = `${base(rec.p, rec.d)}/${rec.f}`;
  if (rec.s === 'missing') return { state: 'missing', path: at };
  if (rec.s === 'gone') return { state: 'gone', path: '' };
  if ((rec.p ?? null) !== (e.project ?? null) || (rec.d || '') !== (e.project ? e.folder || '' : '')) return { state: 'moving', path: at }; // batch 32: or another folder
  return { state: 'ok', path: at };
}

/** Today / Yesterday / Sat, Jun 20 (with the year when it is not this year). */
export function dayLabel(d, now = new Date()) {
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(now) - start(d)) / 864e5);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  const o = { weekday: 'short', month: 'short', day: 'numeric' };
  if (d.getFullYear() !== now.getFullYear()) o.year = 'numeric';
  return d.toLocaleDateString('en-US', o);
}

/**
 * Batch 36: the confirm for deleting a project / folder / grouping folder (the server's dry answer).
 * Batch 43: names the video edits that go with it (info.edits, counted by the server).
 */
export function deleteScopeText(info) {
  const n = info.entries || 0, what = info.kind === 'project' ? 'project' : 'folder';
  const ids = info.ids || [];
  const inside = info.kind === 'group' && ids.length ? ` and its ${ids.length} ${ids.length === 1 ? 'project' : 'projects'}` : '';
  const ed = Number(info.edits) || 0;
  const edits = ed > 0 ? ` and its ${ed} video ${ed === 1 ? 'edit' : 'edits'}` : '';
  const outs = n ? ` ${n} ${n === 1 ? 'output' : 'outputs'} in it ${n === 1 ? 'is' : 'are'} deleted from the PC too (Drive copies go to the Drive trash).` : ed ? '' : ' It is empty.';
  const own = info.kind === 'folder' ? '' : ' Your own files in it stay on Drive.';
  return `Delete the ${what} "${info.label}"${inside}${edits}?${outs}${own}`;
}

/** Batch 43: a copy of the filter (its Sets too), to compare the next search with. */
function snapshotFilter(f) { return { ...f, types: new Set(f.types), models: new Set(f.models), tags: new Set(f.tags), date: f.date ? { ...f.date } : null }; }

/** Batch 42: "Loading…" replaces the list only when nothing has been drawn yet. */
export function showLoading(sessions) { return !sessions?.length; }

/** Batch 42: drop selected ids that are not among the entries now shown (mutates the Set; true when any went). */
export function pruneSelection(selected, shown) {
  const keep = new Set(shown.map((e) => e.id));
  let dropped = false;
  for (const id of [...selected]) if (!keep.has(id)) { selected.delete(id); dropped = true; }
  return dropped;
}

/** Batch 42: Promise.allSettled results for patchHistory calls -> the ids that worked and the ones that did not. */
export function settleFavorites(ids, results) {
  const ok = [], failed = [];
  let firstError = '';
  results.forEach((r, i) => { if (r.status === 'fulfilled') ok.push(ids[i]); else { failed.push(ids[i]); firstError ||= r.reason?.message || 'failed'; } });
  return { ok, failed, firstError };
}

/** Poster URLs the PC had none for in this visit (their tiles use the old way straight away). */
const NO_POSTER = new Set();
/** A tile's blur placeholder (a 24 px data URI from the History list), under its poster. */
const lqStyle = (lq) => (lq && /^data:image\/jpeg;base64,[\w+/=]+$/.test(lq) ? `background-image:url(${lq});background-size:cover;background-position:center` : undefined);

/** A viewer item's star is its History entry's: one flag, wherever it is changed. */
const live = (item, e) => Object.defineProperty(item, 'favorite', { configurable: true, enumerable: true, get: () => !!e.favorite, set: (v) => { e.favorite = v; } });

/** The star on a tile (a video / sound / 3D tile has its kind in the usual place), and the tile's name. */
function paintFav(t, e) {
  if (mainFile(e)) {
    const star = t.querySelector('.thumb-fav');
    if (!e.favorite) star?.remove(); else if (!star) t.append(h('span.thumb-fav', { 'aria-hidden': 'true' }, '★'));
  } else t.querySelector('.thumb-label').textContent = e.favorite ? '★' : '';
  t.setAttribute('aria-label', resultName(e));
}

/** The picture a 3D job started from (the reference in LoadImage), if known. */
function sourceImage(e) {
  const ref = e.reference && typeof e.reference === 'object' ? Object.values(e.reference).find((x) => typeof x === 'string' && x) : null;
  if (!ref) return null;
  const i = ref.lastIndexOf('/');
  return { filename: i >= 0 ? ref.slice(i + 1) : ref, subfolder: i >= 0 ? ref.slice(0, i) : '', type: 'input' };
}

/** Bottom sheet. */
export class Sheet {
  open(title, rows) {
    this.scrim = h('div.sheet-scrim', { onclick: () => this.close() });
    this.el = h('div.sheet', { role: 'dialog', 'aria-label': title }, sheetHead(title, () => this.close()), ...rows);
    document.body.append(this.scrim, this.el);
    this.el.querySelector('input')?.addEventListener('keydown', (e) => e.stopPropagation());
    this.layer?.release();
    this.layer = openLayer(() => this.close(), { panel: this.el }); // batch 40: Back closes the sheet
  }
  close() {
    const was = !!this.el?.parentElement; // still on the page
    this.scrim?.remove(); this.el?.remove(); const l = this.layer; this.layer = null; l?.release();
    if (was) this.afterClose?.(); // batch 43: however it was closed (a button, outside, Back), once (editor.js has its own onClose)
  }
}

/** Confirm dialog; resolves true for the action, false for Cancel. */
export function confirmDialog(text, action) {
  return new Promise((resolve) => {
    const end = (v, fromBack) => {
      scrim.remove(); box.remove(); if (!fromBack) layer.release(); resolve(v);
      // Batch 40: a quick second tap on Confirm must not land on the picture underneath.
      const shield = h('div', { style: 'position:fixed;inset:0;z-index:2147483647;background:transparent' });
      const eat = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
      for (const t of ['click', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'mousedown', 'mouseup']) shield.addEventListener(t, eat);
      document.body.append(shield);
      setTimeout(() => shield.remove(), 450);
    };
    const scrim = h('div.sheet-scrim', { onclick: () => end(false) });
    const box = h('div.confirm', { role: 'alertdialog', 'aria-label': text },
      h('p', {}, text),
      h('div.confirm-actions', {}, h('button.btn', { type: 'button', dataset: { act: 'cancel' }, onclick: () => end(false) }, 'Cancel'), h('button.btn.danger', { type: 'button', dataset: { act: 'confirm' }, onclick: () => end(true) }, action)));
    // Keyboard sweep: a text box still focused would hide the keyboard under the dialog (the page then jumps
    // and a quick tap misses). Drop the focus first and let the page settle before the buttons take taps.
    const typing = document.activeElement?.matches?.('input:not([type=range]):not([type=checkbox]):not([type=file]), textarea');
    if (typing) { document.activeElement.blur(); box.classList.add('settling'); setTimeout(() => box.classList.remove('settling'), 280); }
    document.body.append(scrim, box);
    const layer = openLayer(() => end(false, true), { panel: box, first: box.querySelector('[data-act="cancel"]') });
  });
}

/** Batch 9: a video's first frame as a JPEG (for the History tagger). */
export function firstFrame(url, maxSide = 768) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    let done = false;
    const end = (b) => { if (done) return; done = true; clearTimeout(t); v.removeAttribute('src'); v.load(); resolve(b); };
    const t = setTimeout(() => end(null), 15000);
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
    v.addEventListener('loadeddata', () => { v.currentTime = Math.min(0.1, (v.duration || 1) / 2); }, { once: true });
    v.addEventListener('seeked', () => {
      const k = Math.min(1, maxSide / Math.max(v.videoWidth || 1, v.videoHeight || 1));
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(v.videoWidth * k)); c.height = Math.max(1, Math.round(v.videoHeight * k));
      try { c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); c.toBlob((b) => end(b), 'image/jpeg', 0.85); } catch { end(null); }
    }, { once: true });
    v.addEventListener('error', () => end(null), { once: true });
    v.src = url;
  });
}

/** Batch 33: the element that scrolls the Files list (for auto-scroll while dragging). */
function scroller(el) {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    const o = getComputedStyle(n).overflowY;
    if ((o === 'auto' || o === 'scroll') && n.scrollHeight > n.clientHeight) return n;
  }
  return document.scrollingElement;
}

/**
 * The lists a section's Library offers: All, Favorites, one per project that has results,
 * and Not in a project. entries: History entries (newest first); projects: [{ id, name }].
 * Empty lists are left out, except All.
 */
export function flatLists(entries, projects = []) {
  const out = [{ key: 'all', name: 'All', entries }];
  const fav = entries.filter((e) => e.favorite);
  if (fav.length) out.push({ key: 'fav', name: 'Favorites', entries: fav });
  for (const p of projects) { const list = entries.filter((e) => e.project === p.id); if (list.length) out.push({ key: `p:${p.id}`, name: p.name, entries: list }); }
  const known = new Set(projects.map((p) => p.id));
  const loose = entries.filter((e) => !e.project || !known.has(e.project));
  if (loose.length && loose.length < entries.length) out.push({ key: 'none', name: 'Not in a project', entries: loose });
  return out;
}
