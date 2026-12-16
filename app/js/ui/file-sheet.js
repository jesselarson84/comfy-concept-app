// file-sheet.js - a result with no in-app preview (files other than images,
// 3D, audio and video):
// its name; ⋮ has Save… (Google Drive or this phone) and Share (batch 10).
import { h } from './dom.js';
import { Overlay, overlayTop } from './overlay.js';
import { fileMoreButton } from './action-menu.js';
import { swipeNav, slideIn } from './swipe-nav.js';

export class FileSheet {
  /** hooks: { onSave(file), onShare(file) } */
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.ov = new Overlay('file-sheet', 'Result');
    this.top = overlayTop('', () => this.close(), fileMoreButton(() => this.file, this.hooks, { getMeta: () => this.meta, close: () => this.close() }));
    this.caption = h('div.ap-caption');
    this.body = h('div.ap-body', {}, h('div.ap-icon', {}, h('i.i.i-folder')), this.caption);
    this.ov.root.append(this.top, this.body);
    this.swipe = swipeNav({ root: this.ov.root, surface: this.body });
  }

  get root() { return this.ov.root; }
  /** quiet: a neighbour opens in its place (swiping), so its Back entry is kept. */
  close({ quiet = false } = {}) { this.ov.close(false, { quiet }); }

  open(file, meta = {}, { nav = null, replace = false, dir = 0 } = {}) {
    this.file = file; this.meta = meta;
    this.top.setTitle(file.filename);
    this.caption.textContent = meta.prompt || '';
    this.ov.show({ replace });
    this.swipe.set(nav);
    slideIn(this.body, dir); // only the content moves: the player stays solid, so Files never shows through
  }
}
