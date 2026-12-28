// action-menu.js - the ⋮ menu of the full-screen viewers (batch 10).
// -----------------------------------------------------------------------------
// A small dropdown under the ⋮ button: groups of rows (icon, label, optional
// grey line under it), split by thin lines, with an optional group title
// ("Keep & send", "Make more"). A danger row (Delete) is red. Tapping outside,
// Escape or Back closes it; tapping a row closes it, then runs the row.
//   menu.open(anchorButton, [{ title, items: [{ act, icon, label, sub, danger, fn }] }])
// icon: an icon class ('i-share-2') or an element (driveLogo()).
// -----------------------------------------------------------------------------
import { h } from './dom.js';
import { openLayer } from './layers.js';
import { arrowKeys } from './focus.js';
import { onViewport } from './viewport.js';
import { fileKind } from '../lib/outputs.js';

const SVG = 'http://www.w3.org/2000/svg';

/** The Google Drive mark (three-colour triangle) as an inline <svg>. */
export function driveLogo(size = 20) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 87.3 78');
  svg.setAttribute('width', size); svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('drive-logo');
  for (const [d, fill] of [
    ['m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8h-27.5c0 1.55.4 3.1 1.2 4.5z', '#0066da'],
    ['m43.65 25-13.75-23.8c-1.35.8-2.5 1.9-3.3 3.3l-25.4 44a9.06 9.06 0 0 0 -1.2 4.5h27.5z', '#00ac47'],
    ['m73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5h-27.502l5.852 11.5z', '#ea4335'],
    ['m43.65 25 13.75-23.8c-1.35-.8-2.9-1.2-4.5-1.2h-18.5c-1.6 0-3.15.45-4.5 1.2z', '#00832d'],
    ['m59.8 53h-32.3l-13.75 23.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2z', '#2684fc'],
    ['m73.4 26.5-12.7-22c-.8-1.4-1.95-2.5-3.3-3.3l-13.75 23.8 16.15 28h27.45c0-1.55-.4-3.1-1.2-4.5z', '#ffba00'],
  ]) {
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', d); p.setAttribute('fill', fill);
    svg.append(p);
  }
  return svg;
}

/** The ⋮ button that opens a menu. */
export function moreButton(onclick) {
  return h('button.icon-btn.more-btn', { type: 'button', title: 'More', 'aria-label': 'More', 'aria-haspopup': 'menu', dataset: { act: 'more' }, onclick }, h('i.i.i-more-vertical'));
}

/** ⋮ for the 3D / video / audio / file viewers: Favorite, Save… (Drive or this phone), Share and
 *  Delete (results saved in Files only, like the picture viewer's).
 *  getFile() -> the open result; hooks: { onFavorite(meta), onRename(file, meta) (audio), onSave(file), onShare(file), onDelete(file, meta) -> Promise<boolean> };
 *  getMeta() -> what it was opened with (meta.historyId: its Files entry); close() after a delete. */
export function fileMoreButton(getFile, hooks = {}, { getMeta = () => null, close = () => {} } = {}) {
  const menu = new ActionMenu();
  const btn = moreButton(() => {
    const f = getFile(); if (!f) return;
    const meta = getMeta() || {};
    menu.open(btn, [{ items: [
      { act: 'favorite', icon: meta.favorite ? 'i-star-fill' : 'i-star', label: meta.favorite ? 'Remove from Favorites' : 'Favorite', on: !!meta.favorite, hidden: !(meta.historyId && hooks.onFavorite), fn: () => hooks.onFavorite(meta) },
      // COMFY-625: a song, voice or sound clip (not another device's on a kid device: its name is hidden there)
      { act: 'rename', icon: 'i-pencil', label: 'Rename', hidden: !(meta.historyId && hooks.onRename && !meta.other && fileKind(f) === 'audio'), fn: () => hooks.onRename(f, meta) },
    ] }, { items: [
      // COMFY-620: songs the app knows how it made (lib/retake.js canRetake)
      { act: 'retake', icon: 'i-repeat', label: 'Retake a part', sub: 'Sing or play one part again, keep the rest', hidden: !(hooks.onRetake && hooks.canRetake?.(f, meta)), fn: () => hooks.onRetake(f, meta) },
    ] }, { title: 'Keep & send', items: [
      { act: 'save', icon: driveLogo(), label: 'Save…', sub: 'Google Drive or this phone', hidden: !hooks.onSave, fn: () => hooks.onSave(f) },
      { act: 'share', icon: 'i-share-2', label: 'Share', hidden: !hooks.onShare, fn: () => hooks.onShare(f) },
      { act: 'editor', icon: 'i-film-edit', label: 'Send to editor', hidden: !(hooks.onEdit && /\.(mp4|webm|mov|mkv|wav|mp3|flac|ogg|m4a)$/i.test(f.filename || '')), fn: () => hooks.onEdit(f, meta) },
    ] }, { items: [
      { act: 'delete', icon: 'i-trash-2', label: 'Delete', danger: true, hidden: !(meta.historyId && hooks.onDelete), fn: async () => { if (await hooks.onDelete(f, meta)) close(); } },
    ] }]);
  });
  btn.menu = menu;
  return btn;
}

const HOLD_MS = 450, HOLD_MOVE = 10; // px a resting finger may move; more is a scroll

/** COMFY-628: a long-press (finger, pen) or a right-click on el runs fn(anchor); anchor: the pressed spot, for ActionMenu.open.
 *  Lifting the finger that held presses nothing: not el, not a button in it, not the menu that is now under the finger. */
export function onHold(el, fn) {
  let timer = null, start = null, held = false;
  const stop = () => { clearTimeout(timer); timer = null; };
  const hold = () => {
    held = true;
    const swallow = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
    const lift = () => { for (const t of ['pointerup', 'pointercancel']) window.removeEventListener(t, lift, true); setTimeout(() => { held = false; window.removeEventListener('click', swallow, true); }, 100); };
    window.addEventListener('click', swallow, true);
    for (const t of ['pointerup', 'pointercancel']) window.addEventListener(t, lift, true);
  };
  const open = (x, y) => {
    const right = Math.min(innerWidth - 8, Math.max(x + 200, 268));
    fn({ getBoundingClientRect: () => ({ top: y, bottom: y, left: x, right }), setAttribute: () => {} });
  };
  el.addEventListener('pointerdown', (e) => {
    stop(); held = false;
    if (e.pointerType === 'mouse') return;
    start = { x: e.clientX, y: e.clientY };
    // the list may be drawn again under the finger: a row that is gone never hears the finger lift
    timer = setTimeout(() => { timer = null; if (!el.isConnected) return; hold(); navigator.vibrate?.(15); open(start.x, start.y); }, HOLD_MS);
  });
  el.addEventListener('pointermove', (e) => { if (timer && Math.hypot(e.clientX - start.x, e.clientY - start.y) > HOLD_MOVE) stop(); });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(t, stop);
  // the mouse's right button, the keyboard's menu key, and Android's own long-press when it comes first
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (held) return;
    if (timer) { stop(); hold(); }
    const r = el.getBoundingClientRect(), key = !e.clientX && !e.clientY;
    open(key ? r.left + 20 : e.clientX, key ? r.bottom : e.clientY);
  });
}

export class ActionMenu {
  get isOpen() { return !!this.el; }

  open(anchor, groups) {
    this.close();
    const rows = [];
    groups.filter((g) => g.items.some((i) => !i.hidden)).forEach((g, gi) => {
      if (gi) rows.push(h('div.amenu-sep', { role: 'separator' }));
      if (g.title) rows.push(h('div.amenu-title', {}, g.title));
      for (const it of g.items) {
        if (it.hidden) continue;
        const icon = typeof it.icon === 'string' ? h(`i.i.${it.icon}`) : it.icon || h('span');
        rows.push(h(`button.amenu-row${it.danger ? '.danger' : ''}${it.on ? '.on' : ''}`, { type: 'button', role: 'menuitem', dataset: { act: it.act }, onclick: () => { this.close(); it.fn?.(); } },
          h('span.amenu-ic', {}, icon), h('span.amenu-txt', {}, it.label, it.sub ? h('small', {}, it.sub) : null)));
      }
    });
    this.scrim = h('div.amenu-scrim', { onclick: () => this.close() });
    this.el = h('div.amenu', { role: 'menu' }, ...rows);
    document.body.append(this.scrim, this.el);
    this.anchor = anchor;
    this.#place();
    // Keyboard sweep: the keyboard hiding moves the page after the menu opened; follow the button.
    this.offVp = onViewport(() => this.#place());
    anchor.setAttribute('aria-expanded', 'true');
    arrowKeys(this.el, '.amenu-row');
    this.layer = openLayer(() => this.close(), { panel: this.el, first: this.el.querySelector('.amenu-row') }); // batch 40: Back closes the menu first
  }

  /** Under the button, right edges lined up (kept on screen); above it when there is no room below. */
  #place() {
    const anchor = this.anchor, el = this.el;
    // a plain { getBoundingClientRect } anchor (the Files row menu, opened where the finger is) has no isConnected
    if (!el || !anchor || anchor.isConnected === false) return;
    const r = anchor.getBoundingClientRect();
    el.style.top = `${Math.round(r.bottom + 4)}px`;
    el.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right))}px`;
    el.style.left = '';
    // Batch 13: no room under the button (a row low in a sheet) -> open above it.
    // batch 40: a button near the left edge (the first edit card): keep the menu fully on screen
    const mw = el.offsetWidth;
    if (r.right - mw < 8) { el.style.right = 'auto'; el.style.left = `${Math.max(8, Math.min(Math.round(r.left), window.innerWidth - mw - 8))}px`; }
    const mh = el.offsetHeight;
    if (r.bottom + 4 + mh > window.innerHeight - 8) el.style.top = `${Math.round(r.top - 4 - mh > 8 ? r.top - 4 - mh : Math.max(8, window.innerHeight - 8 - mh))}px`; // COMFY-628: room on neither side: as low as it fits
  }

  close() {
    if (!this.el) return;
    this.offVp?.(); this.offVp = null;
    this.scrim.remove(); this.el.remove(); this.scrim = this.el = null;
    this.anchor?.setAttribute('aria-expanded', 'false');
    const l = this.layer; this.layer = null; l?.release();
  }
}
