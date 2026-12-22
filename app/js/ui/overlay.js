// overlay.js - a full-screen layer (3D viewer, audio player, "From Comfy UI"
// grid, preset list) that the Android back button / gesture closes, like the
// image viewer and History do. Each open overlay owns one history entry
// ({ overlay: key }); Back pops it and the overlay closes itself.
import { h } from './dom.js';
import { openView } from './layers.js';

export class Overlay {
  constructor(key, label) {
    this.key = key;
    this.root = h(`div.overlay.${key}`, { role: 'dialog', 'aria-modal': 'true', 'aria-label': label, hidden: true });
    document.body.append(this.root);
    window.addEventListener('popstate', () => { if (!this.root.hidden && history.state?.overlay !== this.key) this.close(true); });
  }

  get isOpen() { return !this.root.hidden; }

  /** replace: takes over the Back entry of the viewer / player it replaces (swiping to a neighbour). */
  show({ replace = false } = {}) {
    if (this.root.hidden) {
      const { viewer, overlay, ...base } = history.state || {};
      // Batch 43: the pushed entry keeps the state underneath too (Files' { history: true }), like the
      // viewer does: a later Back to it must not look like "Files was left" and close Files behind.
      if (replace) history.replaceState({ ...base, overlay: this.key }, ''); else history.pushState({ ...base, overlay: this.key }, '');
    }
    this.root.hidden = false;
    this.view ||= openView(() => this.close(), this.root);
    document.body.classList.add('viewer-open');
  }

  /** quiet: another viewer takes this one's place (and its Back entry), so history is left alone. */
  close(fromPop, { quiet = false } = {}) {
    if (this.root.hidden) return;
    this.root.hidden = true;
    this.view.release(); this.view = null;
    if (!quiet && !document.querySelector('.overlay:not([hidden]), .viewer:not([hidden])')) document.body.classList.remove('viewer-open');
    if (!fromPop && !quiet && history.state?.overlay === this.key) history.back();
    this.onClose?.();
  }
}

/** Resolves after the history entry popped by a close() has been handled
 *  (so the next overlay's pushState is not undone by that pending Back). */
export function afterBack(ms = 400) {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(t); window.removeEventListener('popstate', done); resolve(); };
    const t = setTimeout(done, ms);
    window.addEventListener('popstate', done, { once: true });
  });
}

/** Top bar shared by the overlays: close button, title, optional extras. */
export function overlayTop(title, onClose, ...extras) {
  const t = h('span.ov-title', {}, title);
  const bar = h('div.ov-top', {}, h('button.icon-btn', { type: 'button', 'aria-label': 'Close', title: 'Close', dataset: { act: 'close' }, onclick: onClose }, h('i.i.i-x')), t, h('span.spacer'), ...extras);
  bar.setTitle = (s) => { t.textContent = s; };
  return bar;
}
