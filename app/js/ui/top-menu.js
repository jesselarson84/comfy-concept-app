// top-menu.js - the three lines button: Nodes, LoRAs and Settings live in it.
// Picking Nodes or LoRAs shows that section and the button takes its icon
// (pressed); tapping it again goes back to Create; holding it opens the menu.
import { h } from './dom.js';
import { ActionMenu } from './action-menu.js';

const HOLD_MS = 450;

export class TopMenu {
  /** items: [{ id, icon, label, on() -> bool, open(), close?() }] (close = it is a section). */
  constructor(button, items) {
    this.button = button; this.items = items;
    this.menu = new ActionMenu();
    let timer = null, held = false;
    button.addEventListener('pointerdown', () => { held = false; clearTimeout(timer); timer = setTimeout(() => { held = true; navigator.vibrate?.(15); this.show(); }, HOLD_MS); });
    for (const t of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(t, () => clearTimeout(timer));
    button.addEventListener('contextmenu', (e) => { e.preventDefault(); clearTimeout(timer); held = true; this.show(); });
    button.addEventListener('click', () => {
      if (held) { held = false; return; }
      const on = this.#current();
      if (this.menu.isOpen) this.menu.close(); else if (on) on.close(); else this.show();
    });
    this.paint();
  }

  #current() { return this.items.find((i) => i.close && i.on()); }

  show() {
    const on = this.#current();
    this.menu.open(this.button, [
      { items: this.items.filter((i) => !i.hidden?.()).map((i) => ({ act: i.id, icon: i.icon, label: i.label, on: i === on, fn: () => { if (i !== on) i.open(); } })) },
      { items: [{ act: 'create', icon: 'i-chevron-left', label: 'Back to Create', hidden: !on, fn: () => on.close() }] },
    ]);
  }

  /** After any section opens or closes. */
  paint() {
    const on = this.#current();
    const name = on ? on.icon : 'i-menu';
    if (this.shown !== name) { this.shown = name; this.button.replaceChildren(h(`i.i.${name}`, { 'aria-hidden': 'true' })); }
    const label = on ? on.label : 'Menu';
    this.button.setAttribute('aria-label', label);
    this.button.title = label;
    this.button.classList.toggle('on', !!on);
    this.button.setAttribute('aria-pressed', String(!!on));
  }
}
