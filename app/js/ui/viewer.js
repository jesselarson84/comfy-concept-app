// viewer.js - full-screen image viewer.
// -----------------------------------------------------------------------------
// Batch 5: a gallery-style strip. Three slides (previous / current / next) sit
// side by side in a track; a horizontal drag moves the whole track 1:1 under
// the finger, so the next picture slides in as you drag (no swap, no fade).
//   swipe left/right  -> next / previous. A quick flick is enough; a slow drag
//                        must pass ~1/3 of the screen, else it springs back.
//                        The settle animation continues the finger's speed.
//   at either end     -> rubber band (the track stretches and springs back)
//   swipe down        -> close; the picture shrinks and the black fades as you drag
//   pinch             -> zoom around the fingers' midpoint (swiping is off while zoomed)
//   drag when zoomed  -> pan
//   double-tap        -> toggle 1x / 2.5x at the tapped point
//   single tap        -> show/hide the controls (waits 250ms to rule out a double-tap)
// A thumbnail strip at the bottom jumps to any picture and follows the swipes.
// Batch 10 layout: top bar = ✕, the count (★ when a favourite) and ⋮. The
// picture sits between the top bar and the info area (prompt on 2 lines, date
// · model, tags), with the thumbnail strip at the very bottom. ⋮ opens the
// menu: Favorite / Keep & send (Save… = Drive or this phone, Share) / Make
// more (Use as reference, Reuse settings) / Delete. Tapping the prompt or
// "Details" opens the details sheet (full prompt + Copy, date, model, size,
// seed, steps, file, all tags). Delete (pictures saved in History only)
// removes that one picture from the PC after a confirm and moves on.
// The list of images is read through getItems() every time, so images that
// finish while the viewer is open simply become swipeable.
// Files: open(..., { edge }) - past the first / last picture the swipe carries on to
// the folder's videos, audio and 3D (edge.can(dir), edge.go(dir) opens that player).
// -----------------------------------------------------------------------------
import { h, toast, sheetHead, calm } from './dom.js';
import { viewUrl } from '../comfy-client.js';
import { kidHides } from '../api.js';
import { pc } from '../lib/pc.js';
import { openView, isTopView } from './layers.js';
import { bridge, has, absoluteUrl } from '../native.js';
import { confirmDialog } from './history-view.js';
import { projectLabel, projectById } from './projects.js';

/** [muted 'Apps ›', 'Cache'] for a project id, ['Unsorted'] for none. */
function projectCrumb(id, folder = '') {
  const p = projectById(id);
  if (!p) return [h('b', {}, id ? projectLabel(id) : 'Unsorted')];
  // batch 32: a folder inside the project is the bold name, the project goes in the crumb
  const fp = String(folder || '').split('/').filter(Boolean);
  const above = [...p.group, ...(fp.length ? [p.name, ...fp.slice(0, -1)] : [])];
  return [above.length ? h('span.muted', {}, `${above.join(' › ')} ›`) : null, h('b', {}, fp.at(-1) || p.name)].filter(Boolean);
}
import { ActionMenu, driveLogo, moreButton } from './action-menu.js';
import { claudeLogo } from './claude.js';
import { slideIn } from './swipe-nav.js';

const dayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const yearFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
/** "Sat, Nov 21 · 7:42 PM" (full: with the year). */
export function whenLabel(ms, { full = false } = {}) {
  if (!ms) return '';
  const d = new Date(ms);
  return `${(full ? yearFmt : dayFmt).format(d)} · ${timeFmt.format(d)}`;
}

const STRIP_SIDE = 40, STRIP_ITEM = 52, STRIP_GAP = 6; // thumbnails kept on each side; their size and gap in styles.css (.viewer-strip)
const EASE_OUT = 'cubic-bezier(.22,.8,.3,1)';
const SPRING = 'cubic-bezier(.3,1.35,.5,1)';

/**
 * Batch 42: show a picture in a slide. The old bitmap is cleared first (an <img> keeps showing the previous
 * file until the new one has decoded), and the cached thumbnail stands in until the full picture is there.
 */
export function paintSlide(slide, it) {
  const img = slide.firstChild;
  const src = viewUrl(it.image);
  if (img.getAttribute('src') === src) return;
  img.removeAttribute('src');
  slide.style.backgroundImage = `url("${viewUrl(it.image, { thumb: true }).replace(/"/g, '%22')}")`;
  slide.style.backgroundSize = 'contain'; slide.style.backgroundPosition = 'center'; slide.style.backgroundRepeat = 'no-repeat';
  const done = () => { if (img.getAttribute('src') === src) slide.style.backgroundImage = ''; };
  for (const n of slide.querySelectorAll('.away-note')) n.remove();
  img.onload = done; // on an error the thumbnail stays
  // COMFY-630: the PC is away and this one is not kept on this device
  img.onerror = () => { if (pc.away && img.getAttribute('src') === src) { img.removeAttribute('src'); slide.append(h('span.away-note', {}, 'The full picture is on the PC')); } };
  img.src = src;
}

/** Batch 42: copy the item's favourite flag to every item of the same history entry. */
export function syncSiblings(items, it) {
  if (!it.historyId) return;
  for (const o of items) if (o.historyId === it.historyId) o.favorite = it.favorite;
}

/** What Delete asks. Batch 40: a result goes as a whole, so every other picture and file in it is named. */
export function deleteText(it) {
  const count = it.count || 1 + (it.extraImages?.length || 0), others = it.others ?? it.files?.length ?? 0;
  const more = others ? ` and the ${others === 1 ? 'other file' : `${others} other files`} made with ${count > 1 ? 'them' : 'it'}` : '';
  if (count > 1) return `This is picture ${it.imgNo || 1} of ${count} made together. Delete all ${count} pictures${more} from the PC? Their Drive copies go to the Drive trash.`;
  return more ? `Delete this image${more} from the PC? Their Drive copies go to the Drive trash.` : 'Delete this image from the PC? Its Drive copy goes to the Drive trash.';
}

export class Viewer {
  /**
   * getItems(): array of { image, meta, favorite, historyId, at, tags }
   * hooks: { onFavorite(item), onReuse(item), onUseAsReference(item), onSave(item) (Drive or phone),
   *          onTag(tag), labelOf(workflowId), onDelete(item) -> Promise<boolean> }
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.getItems = () => [];
    this.index = 0;
    this.z = { scale: 1, x: 0, y: 0 };
    this.build();
  }

  build() {
    // prev / current / next. Only the current one has the .viewer-img class.
    this.slides = [-1, 0, 1].map(() => {
      const img = h('img', { alt: '', draggable: false });
      img.draggable = false; // a native image drag would steal the pointer mid-swipe
      return h('div.viewer-slide', {}, img);
    });
    this.track = h('div.viewer-track', {}, ...this.slides);
    this.stage = h('div.viewer-stage', {}, this.track);
    this.stage.addEventListener('dragstart', (e) => e.preventDefault());
    this.counter = h('span.viewer-counter');
    this.favMark = h('i.i.i-star-fill.viewer-fav', { hidden: true, 'aria-label': 'Favorite' });
    this.menu = new ActionMenu();
    this.moreBtn = moreButton(() => this.openMenu());
    this.top = h('div.viewer-top', {},
      h('button.icon-btn.viewer-close', { type: 'button', title: 'Close', 'aria-label': 'Close', dataset: { act: 'close' }, onclick: () => this.close() }, h('i.i.i-x')),
      this.counter, this.favMark, h('span.spacer'), this.moreBtn);
    // Under the picture: prompt (2 lines; a tap opens Details), date · model, tags.
    this.caption = h('button.viewer-caption', { type: 'button', onclick: () => this.openDetails() });
    this.when = h('span.viewer-when');
    this.meta = h('div.viewer-meta', {}, this.when, h('button.link.viewer-details-link', { type: 'button', dataset: { act: 'details' }, onclick: () => this.openDetails() }, 'Details'));
    this.tags = h('div.viewer-tags', { hidden: true });
    // Batch 36: auto-check found a problem: what it is, Keep (hides it) or Re-roll (a new seed).
    this.problem = h('div.viewer-problem', { hidden: true, role: 'status' });
    this.strip = h('div.viewer-strip', { role: 'listbox', 'aria-label': 'All pictures' });
    this.strip.addEventListener('scroll', () => this.#stripScrolled(), { passive: true });
    this.bottom = h('div.viewer-bottom', {}, h('div.viewer-info', {}, this.problem, this.caption, this.meta, this.tags), this.strip);
    this.root = h('div.viewer', { role: 'dialog', 'aria-modal': 'true', hidden: true }, this.top, this.stage, this.bottom);
    document.body.append(this.root);
    this.#layoutSlides();
    this.#gestures();
    document.addEventListener('keydown', (e) => {
      if (!isTopView(this.root) && !(this.details && isTopView(this.details))) return;
      if (e.key === 'ArrowRight') this.go(1);
      else if (e.key === 'ArrowLeft') this.go(-1);
    });
    // Android back button / gesture closes the viewer instead of leaving the app
    // (the details sheet first, when it is open: it has its own history entry).
    window.addEventListener('popstate', () => {
      if (this.ignorePop) { this.ignorePop = false; return; }
      if (this.root.hidden) return;
      if (this.details) { this.detailsPushed = false; this.closeDetails(); return; }
      this.close(true);
    });
  }

  /** The current picture's <img> (zoom and pan apply to it). */
  get img() { return this.slides[1].firstChild; }

  items() { return this.getItems().filter((i) => i.image && !i.deleted); }
  current() { return this.items()[this.index]; }

  /**
   * edge: { can(dir), go(dir) } - a neighbour past either end (Files: videos, audio, 3D).
   * replace: takes over the Back entry of the player it replaces; dir: slides in from that side.
   */
  open(getItems, index, { edge = null, replace = false, dir = 0, bare = false } = {}) {
    this.getItems = getItems;
    // Batch 54: bare = just the pictures (swipe, pinch, thumbnails): no ⋮ menu (no Reuse / Favorite / Delete) and no Details, for the LoRA Build's pictures
    this.bare = !!bare; this.moreBtn.hidden = this.bare; this.meta.classList.toggle('bare', this.bare);
    this.edge = edge;
    this.index = Math.max(0, index);
    const wasHidden = this.root.hidden;
    this.root.hidden = false;
    this.view ||= openView(() => this.close(), this.root);
    this.ignorePop = false;
    this.root.classList.remove('chrome-hidden');
    this.#resetDismiss(false);
    document.body.classList.add('viewer-open');
    // Keep the state underneath (History, its folder ...): a Back that only
    // closes the details sheet lands here, and History must not see it as "left".
    if (replace) { const { overlay, ...base } = history.state || {}; if (wasHidden) history.replaceState({ ...base, viewer: true }, ''); }
    else history.pushState({ ...(history.state || {}), viewer: true }, '');
    this.stripKey = '';
    this.show();
    slideIn(this.stage, dir); // only the pictures move: the black stays put
  }

  /** quiet: a player opens in its place (swiping past the last picture), keeping the Back entry. */
  close(fromPop, { quiet = false } = {}) {
    if (this.root.hidden) return;
    this.menu.close();
    // Our history entries to drop: the viewer's, plus the details sheet's if open.
    const steps = fromPop ? 0 : quiet ? 0 : this.detailsPushed ? 2 : 1;
    this.detailsPushed = false;
    this.closeDetails();
    this.root.hidden = true;
    this.view.release(); this.view = null;
    if (!quiet) document.body.classList.remove('viewer-open');
    if (steps && history.state?.viewer) history.go(-steps);
    this.onClose?.();
  }

  /** Called by main when items change while open (new image finished). */
  refresh() {
    if (this.root.hidden) return;
    if (!this.items().length) { this.close(); return; } // batch 42: everything was deleted: nothing stale, no "1 / 0"
    this.#fillSlides(); this.#updateChrome();
  }

  show() {
    const n = this.items().length;
    if (!n) { this.close(); return; } // batch 42: an empty list closes the viewer instead of showing "1 / 0"
    this.index = Math.min(this.index, n - 1);
    this.#setTrack(0, false);
    this.#fillSlides();
    this.#resetZoom();
    this.#updateChrome();
  }

  // ---- slides -------------------------------------------------------------
  #layoutSlides() {
    this.slides.forEach((s, i) => {
      s.style.transform = `translateX(${(i - 1) * 100}%)`;
      s.firstChild.classList.toggle('viewer-img', i === 1);
    });
  }

  #fillSlides() {
    const list = this.items();
    this.slides.forEach((s, i) => {
      const it = list[this.index + i - 1];
      s.hidden = !it;
      if (!it) return;
      paintSlide(s, it);
    });
  }

  #setTrack(px, animate, { ms = 260, ease = EASE_OUT } = {}) {
    this.track.style.transition = animate ? `transform ${ms}ms ${ease}` : 'none';
    this.track.style.transform = `translate3d(${px}px,0,0)`;
  }

  /** Move to the neighbour (dir = +1 next, -1 previous), animating from the current drag offset. */
  go(dir, { from = 0, velocity = 0 } = {}) {
    // Batch 42: settle a running swipe FIRST: it moves this.index, and next must be worked out from the new one.
    this.#settling?.();
    const n = this.items().length, next = this.index + dir;
    if ((next < 0 || next >= n) && this.edge?.can(dir) && !this.details) {
      // Past the last / first picture: the folder's next result (a video, audio, 3D) takes over.
      const w = this.stage.clientWidth || window.innerWidth, edge = this.edge;
      this.#setTrack(-dir * w * 0.6, true, { ms: 140 });
      setTimeout(() => { this.#setTrack(0, false); edge.go(dir); }, 140);
      return;
    }
    if (next < 0 || next >= n) { this.#bounce(dir, from); return; }
    const w = this.stage.clientWidth || window.innerWidth;
    const remaining = Math.max(0, w - Math.abs(from));
    // Keep the finger's speed: fast flick lands fast, slow drag eases in.
    const ms = Math.round(Math.max(150, Math.min(340, remaining / Math.max(Math.abs(velocity), 1.1))));
    this.#setTrack(-dir * w, true, { ms });
    const done = () => {
      clearTimeout(t); this.track.removeEventListener('transitionend', done); this.#settling = null;
      this.index = next;
      // Rotate: the slide that scrolled off becomes the new far neighbour.
      if (dir > 0) this.slides.push(this.slides.shift()); else this.slides.unshift(this.slides.pop());
      this.#layoutSlides();
      this.#setTrack(0, false);
      this.#fillSlides();
      this.#resetZoom();
      this.#updateChrome();
    };
    const t = setTimeout(done, ms + 80);
    this.track.addEventListener('transitionend', done);
    this.#settling = done;
  }
  #settling = null;

  #bounce(dir, from = 0) {
    if (!from) { this.#setTrack(-dir * 36, true, { ms: 120 }); setTimeout(() => this.#setTrack(0, true, { ms: 320, ease: SPRING }), 120); return; }
    this.#setTrack(0, true, { ms: 340, ease: SPRING });
  }

  /** Jump straight to a picture (thumbnail strip, after a delete). */
  jump(i, { dir = 0 } = {}) {
    this.#settling?.();
    this.index = i;
    this.#fillSlides();
    this.#resetZoom();
    this.#updateChrome();
    const w = this.stage.clientWidth || window.innerWidth;
    if (dir) { this.#setTrack(dir * w * 0.35, false); requestAnimationFrame(() => requestAnimationFrame(() => this.#setTrack(0, true, { ms: 240 }))); }
  }

  // ---- chrome ---------------------------------------------------------------
  #updateChrome() {
    const list = this.items(), it = list[this.index];
    const pending = this.getItems().filter((i) => !i.image && ['queued', 'running', 'submitting'].includes(i.status)).length;
    this.counter.textContent = `${this.index + 1} / ${list.length}${pending ? `  (+${pending} rendering)` : ''}`;
    if (!it) return;
    this.favMark.hidden = !it.favorite;
    const m = it.meta || {};
    this.caption.textContent = m.prompt || '';
    this.caption.hidden = !m.prompt;
    this.when.textContent = [whenLabel(this.#at(it)), this.#model(it)].filter(Boolean).join(' · ');
    // Batch 9: the picture's tags (History pictures); a tap searches History for it.
    const tags = (it.tags || []).slice(0, 12);
    this.tags.replaceChildren(...tags.map((t) => this.#tagBtn(t)));
    this.tags.hidden = !tags.length;
    this.#paintProblem(it);
    this.#paintStrip(list);
    if (this.details) this.#fillDetails();
  }

  #paintProblem(it) {
    const r = it.rank;
    const show = !!(r?.flag && !r.kept && this.hooks.onReroll);
    this.problem.hidden = !show;
    if (!show) return this.problem.replaceChildren();
    this.problem.replaceChildren(
      h('div.vp-head', {}, h('i.i.i-info', { 'aria-hidden': 'true' }), h('span', {}, h('b', {}, 'Qwen found a problem'), h('span.vp-note', {}, r.note || `Check the ${r.tag}.`))),
      h('div.vp-acts', {},
        h('button.btn', { type: 'button', dataset: { act: 'keep' }, onclick: () => { this.hooks.onKeep?.(it); this.#paintProblem(it); } }, 'Keep'),
        h('button.btn.primary', { type: 'button', dataset: { act: 'reroll' }, onclick: () => this.hooks.onReroll(it) }, h('i.i.i-rotate-cw'), 'Re-roll')));
  }

  #at(it) { return it.at || it.meta?.createdAt || null; }
  #model(it) { const id = it.meta?.legacyWorkflow || it.meta?.workflow; return id ? (this.hooks.labelOf?.(id) || '') : ''; }
  #tagBtn(t) { return h('button.vtag', { type: 'button', dataset: { tag: t }, onclick: () => { this.close(); this.hooks.onTag?.(t); } }, t); }

  // ---- ⋮ menu ----------------------------------------------------------------
  openMenu() {
    const it = this.current(); if (!it || this.bare) return;
    const run = (fn) => () => { const cur = this.current(); if (cur) fn(cur); };
    this.menu.open(this.moreBtn, [
      { items: [{ act: 'favorite', icon: it.favorite ? 'i-star-fill' : 'i-star', label: it.favorite ? 'Remove from Favorites' : 'Favorite', on: !!it.favorite, fn: () => this.favorite() }] },
      { title: 'Keep & send', items: [
        { act: 'save', icon: driveLogo(), label: 'Save…', sub: 'Google Drive or this phone', fn: run((cur) => (this.hooks.onSave ? this.hooks.onSave(cur) : this.save())) },
        { act: 'share', icon: 'i-share-2', label: 'Share', fn: () => this.share() },
        { act: 'editor', icon: 'i-film-edit', label: 'Send to editor', hidden: !(it.historyId && it.image && this.hooks.onSendToEditor), fn: run((cur) => this.hooks.onSendToEditor(cur)) },
        // Batch 11: to another project (its Drive file moves too).
        { act: 'move', icon: 'i-folder-input', label: 'Move to project…', sub: 'Its Drive file moves too', hidden: !(it.historyId && this.hooks.onMove), fn: run(async (cur) => { if (await this.hooks.onMove(cur)) { cur.project = undefined; cur.drive = { state: 'moving', path: '' }; if (this.details) this.#fillDetails(); } }) },
      ] },
      { title: 'Make more', items: [
        // Use as reference: this picture, full resolution, into an image slot.
        { act: 'reference', icon: 'i-image-plus', label: 'Use as reference', sub: 'This picture into an image slot', hidden: !this.hooks.onUseAsReference, fn: run((cur) => this.hooks.onUseAsReference(cur)) },
        // COMFY-617: one item of it as a Blender model (3D builds).
        { act: 'build3d', icon: 'i-box', label: 'Build in Blender', sub: 'Turn one item in it into a 3D model', hidden: !it.image || !this.hooks.onBuild3d, fn: run((cur) => this.hooks.onBuild3d(cur)) },
        // Reuse: its prompt, seed and settings back into the form.
        { act: 'reuse', icon: 'i-rotate-ccw', label: 'Reuse settings', sub: 'Its prompt, seed and model', hidden: !this.hooks.onReuse, fn: run((cur) => { this.close(); this.hooks.onReuse(cur); }) },
        // Batch 16: only while Use Claude is on (Settings).
        { act: 'ask-claude', icon: claudeLogo(18), label: 'Ask Claude about this', sub: 'Opens the Claude chat with this picture', hidden: !this.hooks.onAskClaude || !this.hooks.claudeOn?.(), fn: run((cur) => this.hooks.onAskClaude(cur)) },
        // Batch 23: rewrites this picture's prompt from your notes (local, free). Batch 36: Qwen.
        { act: 'change-it', icon: 'i-sparkles', label: 'Change it…', sub: 'Say what to change; Qwen rewrites the prompt', hidden: !this.hooks.onChangeIt || !this.hooks.qwenOn?.() || !it.image, fn: run((cur) => this.hooks.onChangeIt(cur)) },
        // Batch 19: made by a workflow Claude built that is not saved yet -> keep it as a preset.
        { act: 'save-workflow', icon: 'i-save', label: 'Save workflow as preset', sub: `${it.meta?.claudeGraph?.name || "Claude's workflow"} · not saved yet`, hidden: !this.hooks.onSaveWorkflow || !this.hooks.claudeUnsaved?.(it), fn: run((cur) => this.hooks.onSaveWorkflow(cur)) },
      ] },
      { items: [{ act: 'delete', icon: 'i-trash-2', label: 'Delete', danger: true, hidden: !(it.historyId && this.hooks.onDelete), fn: () => this.remove() }] },
    ]);
  }

  // ---- details sheet ----------------------------------------------------------
  openDetails() {
    if (!this.current() || this.details || this.bare) return;
    this.detailsBody = h('div.vd-body');
    this.detailsScrim = h('div.sheet-scrim.vd-scrim', { onclick: () => this.closeDetails() });
    this.details = h('div.sheet.viewer-details', { role: 'dialog', 'aria-label': 'Details' },
      sheetHead('Details', () => this.closeDetails()), this.detailsBody);
    document.body.append(this.detailsScrim, this.details);
    history.pushState({ ...(history.state || {}), viewer: true, details: true }, '');
    this.detailsPushed = true;
    this.detailsView = openView(() => this.closeDetails(), this.details);
    // Swipe the sheet down to close it.
    let y0 = null;
    this.details.addEventListener('pointerdown', (e) => { y0 = this.details.scrollTop <= 0 ? e.clientY : null; });
    this.details.addEventListener('pointerup', (e) => { if (y0 !== null && e.clientY - y0 > 70) this.closeDetails(); y0 = null; });
    this.#fillDetails();
  }

  closeDetails() {
    if (!this.details) return;
    this.details.remove(); this.detailsScrim.remove();
    this.details = this.detailsScrim = null;
    this.detailsView.release(); this.detailsView = null;
    // Closed by a tap / Escape / swipe: drop its history entry (that Back is ours, ignore it).
    if (this.detailsPushed) { this.detailsPushed = false; this.ignorePop = true; history.back(); }
  }

  #fillDetails() {
    const it = this.current(); if (!it) return this.closeDetails();
    const m = it.meta || {};
    // Batch 12 (option A): prompt card with Copy + Reuse, small fact tiles, a
    // "Saved to" card (project + Drive path), tags with a dot per kind
    // (batch 13: no plain color tags).
    const facts = [
      ['Model', this.#model(it)],
      ['Size', m.width && m.height ? `${m.width} × ${m.height}` : ''],
      ['Made', whenLabel(this.#at(it), { full: true })],
      ['Seed', m.seed ?? ''],
      ['Steps', m.steps ?? ''],
      ['Strength', m.strength ?? ''],
      ['File', it.image?.filename || '', true],
    ].filter(([, v]) => v !== '' && v !== null && v !== undefined);
    const copy = h('button.vd-btn', { type: 'button', dataset: { act: 'copy' }, onclick: async () => {
      try { await navigator.clipboard.writeText(m.prompt || ''); toast('Prompt copied'); } catch { toast('Could not copy'); }
    } }, h('i.i.i-copy'), 'Copy prompt');
    const reuse = this.hooks.onReuse ? h('button.vd-btn', { type: 'button', dataset: { act: 'reuse' }, onclick: () => { const cur = this.current(); this.close(); this.hooks.onReuse(cur); } }, h('i.i.i-rotate-ccw'), 'Reuse settings') : null;
    const d = it.drive;
    const saved = d && it.project !== undefined ? h('div.vd-card.vd-saved', {},
      h('div.vd-crumb', {}, h('i.i.i-folder'), ...projectCrumb(it.project, it.folder), h('span.spacer'),
        h(`span.vd-state.${d.state}`, {}, { ok: '✓ filed', waiting: '⏳ waiting', moving: '⏳ moving', missing: '⚠ not found', gone: 'not filed' }[d.state] || '')),
      h('div.vd-path', {}, d.path || ({ waiting: 'Filed on Drive once Drive and ComfyUI are reachable', moving: 'Moving to its new project', gone: "No longer in ComfyUI's output folder" }[d.state] || ''))) : null;
    const tags = [...new Set(it.tags || [])];
    // (replaceChildren would print a null as the text "null": drop the empty parts)
    this.detailsBody.replaceChildren(...[
      h('div.vd-card', {},
        m.prompt ? h('div.vd-prompt', {}, m.prompt) : h('div.vd-prompt.muted', {}, 'No prompt'),
        m.negative ? h('div.vd-neg', {}, h('span.muted', {}, 'Negative: '), m.negative) : null,
        m.prompt || reuse ? h('div.vd-actions', {}, m.prompt ? copy : null, reuse) : null),
      facts.length ? h('div.vd-sec', {}, 'Info') : null,
      facts.length ? h('div.vd-facts', {}, ...facts.map(([k, v, wide]) => h(`div.vd-fact${wide ? '.wide' : ''}`, {}, h('span.vd-k', {}, k), h('span.vd-v', {}, String(v))))) : null,
      saved ? h('div.vd-sec', {}, 'Saved to') : null, saved,
      // batch 23: the tagger's one-line caption (batch 36: Qwen)
      it.tagsBy?.caption ? h('div.vd-sec', {}, 'Caption') : null,
      it.tagsBy?.caption ? h('div.vd-card.vd-caption', {}, it.tagsBy.caption) : null,
      tags.length ? h('div.vd-sec', {}, 'Tags') : null,
      tags.length ? h('div.viewer-tags.vd-tags', {}, ...tags.map((t) => this.#tagBtn(t)) /* batch 19: no colored dots */) : null,
    ].filter(Boolean));
  }

  #paintStrip(list) {
    const key = list.map((i) => i.key ?? viewUrl(i.image)).join('|');
    if (key !== this.stripKey) { this.stripKey = key; this.stripList = list; this.stripAt = null; }
    this.strip.hidden = list.length < 2;
    if (this.strip.hidden) { this.strip.replaceChildren(); return; }
    const at = this.stripAt, i = this.index;
    if (!at || (i < at.from + 10 && at.from > 0) || (i >= at.to - 10 && at.to < list.length)) this.#drawStrip(i);
    for (const b of this.strip.querySelectorAll('.on')) this.#markStrip(b, false);
    const cur = this.#stripItem(i);
    if (cur) this.#markStrip(cur, true);
    this.strip.scrollTo({ left: i * this.#stripStep() - (this.strip.clientWidth - STRIP_ITEM) / 2 + this.#stripPad(), behavior: this.stripPainted && !calm() ? 'smooth' : 'auto' });
    this.stripPainted = true;
  }

  /** Only the thumbnails around picture `mid` exist; empty space before and after keeps every place right. */
  #drawStrip(mid) {
    const list = this.stripList, from = Math.max(0, mid - STRIP_SIDE), to = Math.min(list.length, mid + STRIP_SIDE + 1);
    this.stripAt = { from, to };
    const gap = (n) => (n ? h('span.viewer-strip-gap', { 'aria-hidden': 'true', style: { width: `${n * this.#stripStep() - STRIP_GAP}px` } }) : null);
    this.strip.replaceChildren(...[gap(from), ...list.slice(from, to).map((it, k) => {
      const i = from + k;
      const b = h('button.viewer-strip-item', {
        type: 'button', role: 'option', 'aria-label': `Picture ${i + 1}`, dataset: { i },
        onclick: () => { if (i !== this.index) this.jump(i, { dir: Math.sign(i - this.index) }); },
      }, h('img', { src: viewUrl(it.image, { thumb: true }), alt: '', loading: 'lazy', draggable: false }));
      this.#markStrip(b, i === this.index);
      return b;
    }), gap(list.length - to)].filter(Boolean));
  }
  #markStrip(b, on) { b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); }
  #stripItem(i) { return this.strip.querySelector(`[data-i="${i}"]`); }
  #stripStep() { return STRIP_ITEM + STRIP_GAP; }
  #stripPad() { return parseFloat(getComputedStyle(this.strip).paddingLeft) || 0; }

  /** Scrolled by hand (or on the way to a far picture): draw the part that is on screen. */
  #stripScrolled() {
    if (this.stripRaf || !this.stripAt) return;
    this.stripRaf = requestAnimationFrame(() => {
      this.stripRaf = 0;
      if (this.strip.hidden || !this.stripAt) return;
      const first = Math.floor((this.strip.scrollLeft - this.#stripPad()) / this.#stripStep()), last = first + Math.ceil(this.strip.clientWidth / this.#stripStep());
      const { from, to } = this.stripAt;
      if ((first < from + 5 && from > 0) || (last > to - 5 && to < this.stripList.length)) this.#drawStrip(Math.max(0, Math.min(this.stripList.length - 1, Math.round((first + last) / 2))));
    });
  }

  async favorite() {
    const it = this.current(); if (!it) return;
    it.favorite = !it.favorite;
    this.#updateChrome();
    try {
      await this.hooks.onFavorite?.(it);
      // Batch 42: each picture of a multi-picture entry is its own item object; the flag belongs to the entry.
      syncSiblings(this.getItems(), it);
      toast(it.favorite ? 'Added to Favorites' : 'Removed from Favorites');
    } catch (e) { it.favorite = !it.favorite; this.#updateChrome(); toast('Could not save favorite: ' + e.message); }
  }

  /** Delete this one picture from the PC (after a confirm), then show the next one. */
  async remove() {
    const it = this.current(); if (!it?.historyId || !this.hooks.onDelete) return;
    if (!(await confirmDialog(deleteText(it), 'Delete'))) return;
    let ok = false;
    try { ok = await this.hooks.onDelete(it); } catch (e) { toast(e.message, 8000); }
    if (!ok) return;
    it.deleted = true;
    for (const o of this.getItems()) if (o.historyId === it.historyId) o.deleted = true; // the entry's other pictures went with it
    const n = this.items().length;
    if (!n) { this.close(); return; }
    const wasLast = this.index >= n;
    this.stripKey = '';
    this.jump(Math.min(this.index, n - 1), { dir: wasLast ? -1 : 1 });
  }

  async #blob() {
    const it = this.current();
    const r = await fetch(viewUrl(it.image));
    return { blob: await r.blob(), name: it.image.filename };
  }

  /** Batch 43: on a Kid mode device, a picture the PC hides is never saved or shared (toast instead). */
  async #kidRefuses(it, what) {
    if (!it || !(await kidHides([viewUrl(it.image)]))) return false;
    toast(`Hidden by Kid mode, so it can't be ${what}`);
    return true;
  }

  async save() {
    if (await this.#kidRefuses(this.current(), 'saved')) return;
    // Inside the Android app: the native side downloads it into the gallery.
    if (has('saveImage')) {
      const it = this.current(); if (!it) return;
      try { bridge().saveImage(absoluteUrl(viewUrl(it.image)), it.image.filename); } catch (e) { toast('Save failed: ' + e.message); }
      return;
    }
    try {
      const { blob, name } = await this.#blob();
      const a = h('a', { href: URL.createObjectURL(blob), download: name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    } catch (e) { toast('Save failed: ' + e.message); }
  }

  async share() {
    if (await this.#kidRefuses(this.current(), 'shared')) return;
    // Inside the Android app: native share sheet with the real image file.
    if (has('shareImage')) {
      const it = this.current(); if (!it) return;
      try { bridge().shareImage(absoluteUrl(viewUrl(it.image)), it.image.filename); } catch (e) { toast('Share failed: ' + e.message); }
      return;
    }
    try {
      const { blob, name } = await this.#blob();
      const file = new File([blob], name, { type: blob.type || 'image/png' });
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], text: this.current().meta?.prompt || '' });
      else if (navigator.share) await navigator.share({ url: new URL(viewUrl(this.current().image), location.href).href });
      else toast('Sharing is not supported in this browser');
    } catch (e) { if (e.name !== 'AbortError') toast('Share failed: ' + e.message); }
  }

  // ---- swipe-down to close ---------------------------------------------------
  #dismissAt(dy, animate) {
    const hgt = this.stage.clientHeight || window.innerHeight;
    const p = Math.max(0, Math.min(1, dy / hgt));
    const s = this.slides[1];
    s.style.transition = this.root.style.transition = animate ? `transform 220ms ${EASE_OUT}, opacity 220ms` : 'none';
    s.style.transform = `translateX(0) translateY(${Math.max(0, dy)}px) scale(${1 - p * 0.4})`;
    this.root.style.backgroundColor = `rgba(0,0,0,${1 - Math.min(1, p * 1.6)})`;
    this.top.style.opacity = this.bottom.style.opacity = dy > 0 ? String(Math.max(0, 1 - p * 4)) : '';
    for (const o of [this.slides[0], this.slides[2]]) o.style.opacity = dy > 0 ? '0' : '';
  }
  #resetDismiss(animate) {
    this.#dismissAt(0, animate);
    const s = this.slides[1];
    setTimeout(() => { s.style.transition = ''; this.#layoutSlides(); this.root.style.backgroundColor = ''; this.top.style.opacity = this.bottom.style.opacity = ''; }, animate ? 230 : 0);
  }

  /**
   * Batch 12: a single tap hides the top bar and the info area completely, so the
   * picture area becomes the whole screen (before, they only faded out and kept
   * their space, which clipped a zoomed picture). The picture grows with the
   * area, so the pan offset is scaled by the same amount (the same spot stays in
   * the middle) and clamped to the new size.
   */
  #toggleChrome() {
    const w0 = this.img?.clientWidth || 0;
    this.root.classList.toggle('chrome-hidden');
    requestAnimationFrame(() => {
      this.#layoutSlides();
      const w1 = this.img?.clientWidth || 0;
      if (w0 && w1 && this.z?.scale > 1.01) { const k = w1 / w0; this.z.x *= k; this.z.y *= k; this.#clampPan(); }
      this.#apply(false);
    });
  }

  // ---- zoom / pan state ----------------------------------------------------
  #resetZoom() { this.z = { scale: 1, x: 0, y: 0 }; this.#apply(false); for (const s of this.slides) if (s.firstChild !== this.img) s.firstChild.style.transform = ''; }
  #apply(animate) {
    this.img.style.transition = animate ? 'transform .2s ease-out' : 'none';
    this.img.style.transform = `translate(${this.z.x}px, ${this.z.y}px) scale(${this.z.scale})`;
  }
  #clampPan() {
    // Keep the zoomed image covering the screen (no panning into the void).
    const r = this.stage.getBoundingClientRect();
    const maxX = Math.max(0, (this.img.clientWidth * this.z.scale - r.width) / 2);
    const maxY = Math.max(0, (this.img.clientHeight * this.z.scale - r.height) / 2);
    this.z.x = Math.max(-maxX, Math.min(maxX, this.z.x));
    this.z.y = Math.max(-maxY, Math.min(maxY, this.z.y));
  }
  #zoomAt(newScale, cx, cy) {
    // Zoom so that the point under (cx, cy) stays under the finger.
    const r = this.stage.getBoundingClientRect();
    const px = cx - (r.left + r.width / 2), py = cy - (r.top + r.height / 2);
    const k = newScale / this.z.scale;
    this.z.x = px - (px - this.z.x) * k;
    this.z.y = py - (py - this.z.y) * k;
    this.z.scale = newScale;
  }

  #gestures() {
    const pts = new Map();
    let start = null, pinch = null, lastTap = 0, tapTimer = null, moved = false, axis = null, samples = [];
    const st = this.stage;
    const hasNeighbour = (dir) => { const n = this.items().length, i = this.index + dir; return (i >= 0 && i < n) || !!this.edge?.can(dir); };
    /** px per ms over the last ~100 ms of the drag. */
    const velocity = () => {
      const now = Date.now(), recent = samples.filter((s) => now - s.t < 100);
      if (recent.length < 2) return { vx: 0, vy: 0 };
      const a = recent[0], b = recent[recent.length - 1], dt = Math.max(1, b.t - a.t);
      return { vx: (b.x - a.x) / dt, vy: (b.y - a.y) / dt };
    };
    st.addEventListener('pointerdown', (e) => {
      st.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      moved = false;
      if (pts.size === 1) {
        this.#settling?.(); // a new touch during the settle finishes it at once
        start = { x: e.clientX, y: e.clientY, t: Date.now(), zx: this.z.x, zy: this.z.y };
        axis = null; samples = [{ x: e.clientX, y: e.clientY, t: Date.now() }];
      }
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), scale: this.z.scale, x: this.z.x, y: this.z.y, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
        // A pinch cancels a swipe in progress.
        if (axis) { axis = null; this.#setTrack(0, true); this.#resetDismiss(true); }
      }
    });
    st.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2 && pinch) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const s = Math.max(1, Math.min(6, pinch.scale * (d / pinch.d)));
        Object.assign(this.z, { scale: pinch.scale, x: pinch.x, y: pinch.y });
        this.#zoomAt(s, pinch.mx, pinch.my);
        // Moving the midpoint pans.
        this.z.x += (a.x + b.x) / 2 - pinch.mx; this.z.y += (a.y + b.y) / 2 - pinch.my;
        this.#clampPan(); this.#apply(false); moved = true;
        return;
      }
      if (pts.size !== 1 || !start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      samples.push({ x: e.clientX, y: e.clientY, t: Date.now() });
      if (samples.length > 12) samples.shift();
      if (Math.hypot(dx, dy) > 8) moved = true;
      if (this.z.scale > 1.01) {
        this.z.x = start.zx + dx; this.z.y = start.zy + dy; this.#clampPan(); this.#apply(false);
        return;
      }
      if (!moved) return;
      // Lock to one direction on the first real movement.
      if (!axis) axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : dy > 0 ? 'y' : 'none';
      if (axis === 'x') {
        // Past either end the track stretches (rubber band) instead of moving 1:1.
        const off = hasNeighbour(dx < 0 ? 1 : -1) ? dx : dx * 0.35;
        this.#setTrack(off, false);
      } else if (axis === 'y') this.#dismissAt(dy, false);
    });
    const up = (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (pinch && pts.size < 2) {
        pinch = null;
        if (this.z.scale < 1.05) this.#resetZoom();
        // Remaining finger restarts a pan from here.
        const rest = [...pts.values()][0];
        start = rest ? { x: rest.x, y: rest.y, t: Date.now(), zx: this.z.x, zy: this.z.y } : null;
        axis = null; samples = rest ? [{ ...rest, t: Date.now() }] : [];
        return;
      }
      if (pts.size || !start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y, dt = Date.now() - start.t;
      const { vx, vy } = velocity();
      start = null;
      if (!moved && dt < 300) {
        const now = Date.now();
        if (now - lastTap < 300) {
          // Double-tap: zoom in at that point, or back out.
          clearTimeout(tapTimer); lastTap = 0;
          if (this.z.scale > 1.01) this.#resetZoom(); else { this.#zoomAt(2.5, e.clientX, e.clientY); this.#clampPan(); }
          this.#apply(true);
        } else {
          lastTap = now;
          tapTimer = setTimeout(() => this.#toggleChrome(), 260);
        }
        return;
      }
      if (this.z.scale > 1.01 || !moved) return;
      if (axis === 'x') {
        const w = st.clientWidth;
        const dir = dx < 0 ? 1 : -1;
        // A flick (fast, same direction) or a drag past a third of the screen.
        const flick = Math.abs(vx) > 0.45 && Math.sign(vx) === Math.sign(dx);
        if ((flick || Math.abs(dx) > w / 3) && hasNeighbour(dir)) this.go(dir, { from: dx, velocity: vx });
        else this.#bounce(dir, dx || 1);
      } else if (axis === 'y') {
        if (dy > 120 || (vy > 0.6 && dy > 20)) {
          // Fly out the rest of the way, then close.
          this.#dismissAt((st.clientHeight || window.innerHeight) * 0.6, true);
          setTimeout(() => { this.close(); this.#resetDismiss(false); }, 180);
        } else this.#resetDismiss(true);
      }
      axis = null;
    };
    st.addEventListener('pointerup', up);
    st.addEventListener('pointercancel', up);
    // Mouse wheel zoom for desktop/tablet with trackpad.
    st.addEventListener('wheel', (e) => {
      e.preventDefault();
      const s = Math.max(1, Math.min(6, this.z.scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      this.#zoomAt(s, e.clientX, e.clientY); this.#clampPan();
      if (s <= 1.01) this.#resetZoom(); else this.#apply(false);
    }, { passive: false });
  }
}
