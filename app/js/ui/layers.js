// layers.js - one shared "layer stack" for Android Back (batch 40, items 186/187/188/176).
// Every popup, sheet, menu and confirm that is not a section of its own calls
//   const layer = openLayer(() => hide());   // hide(): hide yourself, never touch history
//   ...later, when YOU close it (button, scrim, Escape, a pick):  layer.release();
// openLayer pushes ONE history entry; Back closes only the topmost layer (its
// callback runs) and the page underneath stays. The entry copies the current
// state, so Files / Edit / viewer / LoRA underneath keep their flags.
// Programmatic closes pop their entry with history.back(); pushState/replaceState
// that other code does meanwhile wait until that Back has landed (no race).
// On load, a state left by a reload (a section or layer that is no longer open) is dropped (item 188).

const stack = [];
let seq = 0;
let waiting = null; // timer while one of our own history.back() calls is in flight
const queue = [];

const HAS = typeof history !== 'undefined' && typeof window !== 'undefined'; // false in the node unit tests
const origPush = HAS ? history.pushState.bind(history) : () => {};
const origReplace = HAS ? history.replaceState.bind(history) : () => {};

function drain() {
  while (!waiting && queue.length) queue.shift()();
}
function busy() { return !!waiting || queue.length > 0; }
function later(fn) { if (busy()) queue.push(fn); else fn(); }
function finishBack() { clearTimeout(waiting); waiting = null; drain(); }
function backOnce() {
  waiting = setTimeout(finishBack, 350);
  history.back();
}

if (HAS) {
history.pushState = (...a) => { later(() => origPush(...a)); };
history.replaceState = (...a) => { later(() => origReplace(...a)); };
}

HAS && window.addEventListener('popstate', () => {
  if (waiting) { finishBack(); return; } // our own Back
  // the user's Back: close every layer whose entry is gone, topmost first
  const cur = history.state?.layer;
  while (stack.length && stack[stack.length - 1].id !== cur) {
    const l = stack.pop();
    l.done = true;
    try { l.onBack?.(); } catch (e) { console.error(e); }
  }
}, true);

/** Open a layer. onBack() runs when Back closes it (hide the UI, leave history alone). */
export function openLayer(onBack) {
  const layer = { id: ++seq, onBack, done: false };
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
  for (const l of above.reverse()) { l.done = true; try { l.onBack?.(); } catch (e) { console.error(e); } }
  const n = above.length + 1;
  for (let k = 0; k < n; k++) later(() => { if (history.state?.layer != null) backOnce(); });
}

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
