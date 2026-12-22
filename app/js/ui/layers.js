// layers.js - one shared "layer stack" for Android Back (batch 40, items 186/187/188/176).
// Every popup, sheet, menu and confirm that is not a section of its own calls
//   const layer = openLayer(() => hide());   // hide(): hide yourself, never touch history
//   ...later, when YOU close it (button, scrim, a pick):  layer.release();
// Escape is handled here, once, for all of them: it closes the topmost one, like Back. Views with
// a history entry of their own (viewer, players, overlays) join in with openView().
// openLayer pushes ONE history entry; Back closes only the topmost layer (its
// callback runs) and the page underneath stays. The entry copies the current
// state, so Files / Edit / viewer / LoRA underneath keep their flags.
// Programmatic closes pop their entry with history.back(); pushState/replaceState
// that other code does meanwhile wait until that Back has landed (no race).
// On load, a state left by a reload (a section or layer that is no longer open) is dropped (item 188).

import { holdFocus } from './focus.js';

const stack = [];
const views = []; // openView(): full-screen views that keep their own history entry
let seq = 0;
let waiting = null; // timer while one of our own history.back() calls is in flight
const queue = [];

const HAS = typeof history !== 'undefined' && typeof window !== 'undefined'; // false in the node unit tests
const origPush = HAS ? history.pushState.bind(history) : () => {};
const origReplace = HAS ? history.replaceState.bind(history) : () => {};
const origGo = HAS ? history.go.bind(history) : () => {};

function drain() {
  while (!waiting && queue.length) queue.shift()();
}
function busy() { return !!waiting || queue.length > 0; }
function later(fn) { if (busy()) queue.push(fn); else fn(); }
let external = false; // the Back in flight was somebody else's (the views underneath still get its popstate)
let afterWait = null;
function finishBack() { clearTimeout(waiting); waiting = null; const t = afterWait; afterWait = null; external = false; if (t) t(); drain(); }
function goBack(m, then, ext) {
  waiting = setTimeout(finishBack, 350);
  external = ext; afterWait = then;
  origGo(-m);
}
function backOnce() { goBack(1, null, false); }
// Code that closes a section itself (history.back() / history.go(-n)) while layers are open must not
// eat a layer's entry: step below the layers, then put the layers' entries back on top.
function externalBack(m) {
  later(() => {
    if (!stack.length) return origGo(-m);
    goBack(m + stack.length, () => { for (const l of stack) origPush({ ...(history.state || {}), layer: l.id }, ''); }, true);
  });
}

if (HAS) {
history.pushState = (...a) => { later(() => origPush(...a)); };
history.replaceState = (...a) => { later(() => origReplace(...a)); };
history.back = () => externalBack(1);
history.go = (n = 0) => (n < 0 ? externalBack(-n) : origGo(n));
}

HAS && window.addEventListener('popstate', (e) => {
  // Layer Backs are ours alone: the views underneath (viewer, Files, Edit...) must not see them as 'leave'.
  if (waiting) { if (!external) e?.stopImmediatePropagation?.(); finishBack(); return; } // our own Back
  // the user's Back: close every layer whose entry is gone, topmost first
  const cur = history.state?.layer;
  if (stack.length && stack[stack.length - 1].id !== cur) e?.stopImmediatePropagation?.();
  while (stack.length && stack[stack.length - 1].id !== cur) {
    const l = stack.pop();
    l.done = true;
    try { l.onBack?.(); } catch (e) { console.error(e); }
    l.focus.release();
  }
}, true);

// Escape: only the topmost thing closes. Window + capture: before any key handler of the page under it.
HAS && window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return;
  if (e.target?.closest?.('[data-own-escape]')) return; // a name box that cancels on Escape itself
  const view = views.at(-1), top = stack.at(-1);
  const close = view && view.under >= stack.length ? view.onEscape : top?.escape ? closeTopLayer : null;
  if (!close) return;
  e.preventDefault(); e.stopImmediatePropagation();
  close();
}, true);

/**
 * Open a layer. onBack() runs when Back or Escape closes it (hide the UI, leave history alone).
 * @param o.panel   its element: gets the keyboard focus while it is open (ui/focus.js; o.first, o.trap)
 * @param o.escape  false: a step or page of a section, not a pop-up: Escape leaves it alone
 */
export function openLayer(onBack, { panel = null, first, trap, escape = true } = {}) {
  const layer = { id: ++seq, onBack, done: false, escape, focus: holdFocus(panel, { first, trap }) };
  stack.push(layer);
  later(() => origPush({ ...(history.state || {}), layer: layer.id }, ''));
  layer.release = () => releaseLayer(layer);
  return layer;
}

function releaseLayer(layer) {
  if (layer.done) return;
  layer.done = true;
  const i = stack.indexOf(layer);
  if (i < 0) return;
  // layers above it go too (their UI is stacked on this one)
  const above = stack.splice(i + 1);
  stack.splice(i, 1);
  for (const l of above.reverse()) { l.done = true; try { l.onBack?.(); } catch (e) { console.error(e); } l.focus.release(); }
  layer.focus.release();
  const n = above.length + 1;
  for (let k = 0; k < n; k++) later(() => { if (history.state?.layer != null) backOnce(); });
}

/**
 * A full-screen view with its own history entry (it is not in the stack). Escape runs onEscape() while nothing is open above it.
 * -> { release() }.
 */
export function openView(onEscape, panel) {
  const view = { onEscape, panel, under: stack.length, focus: holdFocus(panel) };
  views.push(view);
  return { release() { const i = views.indexOf(view); if (i >= 0) { views.splice(i, 1); view.focus.release(); } } };
}
/** Is this view open with nothing above it? (Its arrow keys ask: a sheet or menu over it has its own.) */
export const isTopView = (panel) => views.at(-1)?.panel === panel && views.at(-1).under >= stack.length;

/** Run fn once no history change of ours is pending (right away when idle). */
export const whenIdle = (fn) => later(fn);

/** True while at least one layer is open. */
export const layersOpen = () => stack.length > 0;

/** Close the topmost layer from code (like pressing Back). Returns whether one was open. */
export function closeTopLayer() {
  const top = stack[stack.length - 1];
  if (!top) return false;
  const cb = top.onBack;
  top.release();
  try { cb?.(); } catch (e) { console.error(e); }
  return true;
}

/** Item 188: a reload keeps history.state, but nothing is open any more. */
export function dropStaleHistory() {
  const s = HAS ? history.state : null;
  if (s && typeof s === 'object' && Object.keys(s).length && !stack.length) origReplace(null, '');
}
dropStaleHistory();

// for tests
export const _layerStackSize = () => stack.length;
