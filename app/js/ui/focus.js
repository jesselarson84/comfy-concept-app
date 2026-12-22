// focus.js - where the keyboard (and a screen reader) is while a sheet, menu or viewer is open.
// -----------------------------------------------------------------------------
//   const focus = holdFocus(panel);  // on open: focus goes into the panel, Tab stays in it
//   focus.release();                 // on close: back to the button that opened it
// ui/layers.js calls it for every layer and full-screen view; nothing else has to.
// It must stay invisible on a phone:
//   - a text box that has the cursor keeps it (moving it would drop the on-screen keyboard), and a
//     text box is never given the cursor back (that would raise it), except by a real keyboard;
//   - nothing scrolls (preventScroll), and the page behind is not made inert (that would take the
//     cursor from a text box, and taps from the see-through scrims).
// -----------------------------------------------------------------------------
const holds = [];
const HAS = typeof document !== 'undefined';
const STOPS = 'a[href], button, input:not([type=hidden]), select, textarea, summary, video[controls], audio[controls], [tabindex]';
const TEXT = 'textarea, [contenteditable=""], [contenteditable=true], input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=button]):not([type=submit])';

/** The last press was on a real keyboard: a phone's on-screen one never sends these keys. */
let realKeys = false;
const isText = (el) => !!el?.matches?.(TEXT);
const shown = (el) => !!el?.isConnected && el.getClientRects().length > 0;
const active = () => (document.activeElement === document.body ? null : document.activeElement);
const go = (el) => el?.focus?.({ preventScroll: true });
const stopsIn = (panel) => [...panel.querySelectorAll(STOPS)].filter((el) => !el.disabled && el.tabIndex >= 0 && shown(el));

if (HAS) {
  document.addEventListener('pointerdown', () => { realKeys = false; }, true);
  window.addEventListener('keydown', (e) => {
    if (/^(Tab|Escape|Arrow\w+)$/.test(e.key)) realKeys = true;
    const top = holds.at(-1);
    if (e.key !== 'Tab' || !top || !top.trap() || !shown(top.panel)) return;
    const { panel } = top, stops = stopsIn(panel), at = active(), end = e.shiftKey ? stops[0] : stops.at(-1);
    const inside = at && panel.contains(at);
    if (!stops.length) { e.preventDefault(); go(panel); return; }
    if (!inside || at === end || (e.shiftKey && at === panel)) { e.preventDefault(); go(e.shiftKey ? stops.at(-1) : stops[0]); return; }
    // the browser knows stops of its own (scrolling lists): if one of those led out of the panel, back in
    setTimeout(() => { if (holds.at(-1) === top && active() && !panel.contains(active())) go(e.shiftKey ? stops.at(-1) : stops[0]); }, 0);
  }, true);
}

/**
 * @param panel    the sheet / menu / viewer (null: nothing to do)
 * @param o.first  what gets the focus instead of the panel itself (a menu's first row, a list's chosen one)
 * @param o.trap   false: Tab may leave it (the page beside it stays in use); or a function that says so
 */
export function holdFocus(panel, { first = null, trap = true } = {}) {
  if (!HAS || !panel?.hasAttribute) return { release() {} };
  const opener = active();
  const hold = { panel, trap: typeof trap === 'function' ? trap : () => trap };
  holds.push(hold);
  if (!panel.hasAttribute('tabindex')) panel.setAttribute('tabindex', '-1');
  if (hold.trap() && /dialog/.test(panel.getAttribute('role') || '')) panel.setAttribute('aria-modal', 'true');
  if (!panel.contains(opener) && (realKeys || !isText(opener))) go(first || panel);
  return {
    release() {
      const i = holds.indexOf(hold);
      if (i < 0) return;
      holds.splice(i, 1);
      const at = active();
      if (at && !panel.contains(at) && shown(at)) return; // the cursor is somewhere on purpose already
      if (shown(opener) && (realKeys || !isText(opener))) go(opener);
    },
  };
}

/** Up / Down / Home / End move through the rows of a menu or list. */
export function arrowKeys(panel, selector) {
  panel.addEventListener('keydown', (e) => {
    if (isText(e.target) && !(e.target.type === 'search' && e.key === 'ArrowDown')) return; // the arrows move its cursor
    const rows = [...panel.querySelectorAll(selector)], i = rows.indexOf(document.activeElement);
    const to = { ArrowDown: Math.min(i + 1, rows.length - 1), ArrowUp: Math.max(i - 1, 0), Home: 0, End: rows.length - 1 }[e.key];
    if (to === undefined || !rows.length) return;
    e.preventDefault(); e.stopPropagation();
    rows[to].focus(); // scrolls the list, not the page: the panel is fixed
  });
}
