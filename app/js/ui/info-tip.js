// info-tip.js - the small (i) button next to a setting's label, and the one
// shared popover it opens (batch 4). The texts come from lib/setting-info.js.
// -----------------------------------------------------------------------------
// Tap (i) = open the popover under it; tap it again, tap anywhere else or press
// Escape = close. Works with touch, mouse and keyboard (it is a real <button>
// with an accessible name "About <setting>" and aria-expanded). The popover is
// role="dialog" (non-modal) and named after the setting. The buttons carry
// data-keep-live so they stay usable while a run locks the form.
// -----------------------------------------------------------------------------
import { h } from './dom.js';
import { openLayer } from './layers.js';
import { onViewport } from './viewport.js';

let pop = null, owner = null;
let layer = null; // Batch 43: Android Back closes the popover (one layer while it is open)

function ensurePop() {
  if (pop) return pop;
  const title = h('div.info-pop-title', { id: 'info-pop-title' });
  const body = h('div.info-pop-body');
  pop = h('div.info-pop', { id: 'info-pop', role: 'dialog', 'aria-labelledby': 'info-pop-title', hidden: true }, title, body);
  pop.parts = { title, body };
  document.body.append(pop);
  // Outside tap closes (pointerdown, so it also works before a scroll starts).
  document.addEventListener('pointerdown', (e) => { if (!pop.hidden && !pop.contains(e.target) && !e.target.closest?.('.info-btn')) closeInfo(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) { const b = owner; closeInfo(); b?.focus(); } });
  // Keyboard sweep (Dec 2026): the keyboard hiding (the tap on this very button took focus off a text box)
  // resizes the page right AFTER the popup opened. It used to close here, so the first tap seemed swallowed.
  // Now it follows its button; it closes only when the button is gone from the page.
  onViewport(() => { if (!owner) return; if (!owner.isConnected) closeInfo(); else place(owner); });
  document.addEventListener('scroll', () => { if (owner?.isConnected) place(owner); }, true);
  return pop;
}

function place(btn) {
  const r = btn.getBoundingClientRect();
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  const w = Math.min(pop.classList.contains('card') ? 380 : 320, vw - 16);
  pop.style.width = `${w}px`;
  pop.style.left = `${Math.max(8, Math.min(vw - w - 8, r.left + r.width / 2 - w / 2))}px`;
  // Never cover the (i) button: open on the side with more room and cap the
  // height to that room (the card scrolls inside).
  pop.style.maxHeight = '';
  const roomBelow = vh - r.bottom - 6 - 8, roomAbove = r.top - 6 - 8;
  const natural = pop.offsetHeight || 120;
  const goBelow = natural <= roomBelow || roomBelow >= roomAbove;
  const room = Math.max(80, goBelow ? roomBelow : roomAbove);
  const cssMax = parseFloat(getComputedStyle(pop).maxHeight) || Infinity;
  if (natural > room || cssMax > room) pop.style.maxHeight = `${Math.floor(Math.min(room, cssMax))}px`;
  const hgt = Math.min(natural, room);
  pop.style.top = `${goBelow ? r.bottom + 6 : Math.max(8, r.top - 6 - hgt)}px`;
}

export function closeInfo(keepLayer = false) {
  if (!keepLayer) { const l = layer; layer = null; l?.release(); }
  if (!pop || pop.hidden) return;
  pop.hidden = true;
  owner?.setAttribute('aria-expanded', 'false');
  owner?.classList.remove('on');
  owner = null;
}

export function openInfo(btn, label, text) {
  ensurePop();
  if (owner === btn) { closeInfo(); return; }
  closeInfo(true); // another (i): the open popover's Back layer carries over
  pop.parts.title.textContent = label;
  if (text instanceof Node) pop.parts.body.replaceChildren(text); else pop.parts.body.textContent = text; // batch 32: a card (preset ⓘ)
  pop.classList.toggle('card', text instanceof Node);
  pop.hidden = false;
  owner = btn;
  btn.setAttribute('aria-expanded', 'true');
  btn.classList.add('on');
  place(btn);
  layer ||= openLayer(() => { layer = null; closeInfo(); });
}

/** Batch 32: the ⓘ on a preset row in the picker; the card is built when it opens. */
export function presetInfoButton(name, build) {
  const b = h('button.info-btn.preset-info', {
    type: 'button', 'aria-label': `About ${name}`, 'aria-expanded': 'false', 'aria-controls': 'info-pop', 'aria-haspopup': 'dialog',
    onclick: (e) => { e.preventDefault(); e.stopPropagation(); openInfo(b, name, build()); },
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }, // not the row's Enter (Escape still closes)
  }, h('i.i.i-info', { 'aria-hidden': 'true' }));
  return b;
}

/** Dec 2026: the caution triangle next to a preset's ⓘ (long renders): yellow 5-10 min, red 10+ min; same popover. */
export function presetCautionButton(name, caution) {
  if (!caution?.text) return null;
  const { text, level = 'yellow' } = caution;
  const b = h(`button.info-btn.preset-info.preset-caution.${level === 'red' ? 'red' : 'yellow'}`, {
    type: 'button', 'aria-label': `Caution: ${name} can take a long time`, 'aria-expanded': 'false', 'aria-controls': 'info-pop', 'aria-haspopup': 'dialog',
    onclick: (e) => { e.preventDefault(); e.stopPropagation(); openInfo(b, `${name}: ${level === 'red' ? 'over 10 min' : '5 to 10 min'} per render`, text); },
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); },
  }, h('i.i.i-alert-triangle', { 'aria-hidden': 'true' }));
  return b;
}

/** The (i) button for a setting; null when there is no text (nothing to show). */
export function infoButton(label, text) {
  if (!text) return null;
  const name = String(label || 'this setting').replace(/\s+/g, ' ').trim();
  const b = h('button.info-btn', {
    type: 'button', 'aria-label': `About ${name}`, 'aria-expanded': 'false', 'aria-controls': 'info-pop', 'aria-haspopup': 'dialog',
    dataset: { keepLive: '', info: name },
    // Inside a <label> a tap would also focus/toggle its control: stop that.
    onclick: (e) => { e.preventDefault(); e.stopPropagation(); openInfo(b, name, text); },
  }, h('i.i.i-info', { 'aria-hidden': 'true' }));
  return b;
}
