// dom.js - tiny helper so UI files can build elements without a framework.
// h('button.big', { onclick }, 'Text') -> <button class="big">Text</button>
export function h(tag, props = {}, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
export const $ = (sel, root = document) => root.querySelector(sel);

/** The top of every bottom sheet: handle, title, X. title: a text, or a list of parts (icon, text). */
export const sheetHead = (title, onClose, ...extras) => h('div.sheet-head', {}, h('div.sheet-title', {}, ...[title].flat()), ...extras,
  h('button.btn.icon.sheet-x', { type: 'button', 'aria-label': 'Close', dataset: { act: 'close' }, onclick: () => onClose() }, h('i.i.i-x', { 'aria-hidden': 'true' })));

/** A checkbox drawn as the app's sliding switch. */
export const slideSwitch = (input) => h('span.hswitch', {}, input, h('span'));

/** "Reduce motion" is on in the phone's settings (for moves made in code; styles.css covers its own). */
export const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

let toastTimer;
export function toast(msg, ms = 3500) {
  let t = $('#toast');
  if (!t) { t = h('div#toast'); t.id = 'toast'; document.body.append(t); } // a page from before it was in index.html
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
