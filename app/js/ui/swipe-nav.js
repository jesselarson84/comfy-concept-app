// swipe-nav.js - swipe left / right between results in the video, audio and 3D
// players and the file sheet, like the picture viewer. Files hands each player a
// nav ({ can(dir), go(dir) }, dir = +1 next / -1 previous) for the folder it was
// opened from; the picture viewer has its own swipe and hands over at its ends.
//   drag sideways   -> the player's content follows the finger; let go past a quarter
//                      of the screen (or flick) and the neighbour opens, else it springs back
//   ‹ ›  buttons    -> the same, at the sides (mouse, and the 3D viewer, where a drag orbits)
//   ← → keys        -> the same on a keyboard
// Drags that start on a control (scrub bar, buttons, the waveform, the 3D canvas)
// keep their own meaning.
import { h, calm } from './dom.js';
import { isTopView } from './layers.js';

const EASE = 'cubic-bezier(.2,.8,.2,1)';

/**
 * Slide a freshly opened viewer's CONTENT in from the side it came from (dir = +1: from the right).
 * Never the whole viewer: that would be see-through and off to the side for a moment, and the
 * Files page behind it would flash through (fixed after PR 38).
 */
export function slideIn(content, dir) {
  if (!dir || !content?.animate || calm()) return;
  content.animate([{ transform: `translateX(${dir * 18}%)`, opacity: 0.4 }, { transform: 'none', opacity: 1 }], { duration: 220, easing: EASE });
}

/**
 * Wire swiping into one player.
 *   root:    the overlay root (arrows go in it; keys listen while it is open)
 *   surface: the element that takes the drag
 *   visual:  what moves with the finger (default: surface)
 *   ignore(target): true for a drag start that belongs to a control
 * Returns { set(nav) } - call with the nav on every open (null: no swiping).
 */
export function swipeNav({ root, surface, visual = surface, ignore = () => false }) {
  let nav = null;
  const prev = h('button.nav-arrow.nav-prev', { type: 'button', 'aria-label': 'Previous', title: 'Previous', hidden: true, onclick: (e) => { e.stopPropagation(); go(-1); } }, h('i.i.i-chevron-left'));
  const next = h('button.nav-arrow.nav-next', { type: 'button', 'aria-label': 'Next', title: 'Next', hidden: true, onclick: (e) => { e.stopPropagation(); go(1); } }, h('i.i.i-chevron-right'));
  root.append(prev, next);
  const paint = () => { prev.hidden = !nav?.can(-1); next.hidden = !nav?.can(1); };
  const place = (px, ms = 0) => { visual.style.transition = ms ? `transform ${ms}ms ${EASE}, opacity ${ms}ms` : 'none'; visual.style.transform = px ? `translateX(${px}px)` : ''; visual.style.opacity = px ? String(Math.max(0.35, 1 - Math.abs(px) / (window.innerWidth || 1))) : ''; };
  let busy = false;
  function go(dir, from = 0) {
    if (busy || !nav?.can(dir)) { if (from) place(0, 260); return; }
    busy = true;
    const w = surface.clientWidth || window.innerWidth;
    place(-dir * w * 0.6, from ? 140 : 0);
    const n = nav;
    setTimeout(() => { place(0); busy = false; n.go(dir); }, from ? 140 : 0);
  }
  document.addEventListener('keydown', (e) => {
    if (!isTopView(root) || !nav || e.target.closest?.('input, textarea, [contenteditable]')) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); go(1); } else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
  });

  // ---- the drag ----
  let start = null, axis = null, samples = [], swiped = 0;
  surface.style.touchAction = 'pan-y';
  surface.addEventListener('pointerdown', (e) => {
    if (!nav || (e.pointerType === 'mouse' && e.button !== 0) || ignore(e.target) || start) return;
    start = { x: e.clientX, y: e.clientY, id: e.pointerId }; axis = null; samples = [{ x: e.clientX, t: Date.now() }];
  });
  surface.addEventListener('pointermove', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (!axis) { if (Math.hypot(dx, dy) < 10) return; axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'; if (axis === 'x') { try { surface.setPointerCapture(e.pointerId); } catch {} } }
    if (axis !== 'x') return;
    samples.push({ x: e.clientX, t: Date.now() }); if (samples.length > 10) samples.shift();
    place(nav.can(dx < 0 ? 1 : -1) ? dx : dx * 0.3);
  });
  const up = (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x, was = axis;
    start = null; axis = null;
    if (was !== 'x') return;
    swiped = Date.now(); // the click that follows this drag is not a tap (play / pause)
    const now = Date.now(), recent = samples.filter((s) => now - s.t < 100);
    const vx = recent.length > 1 ? (recent.at(-1).x - recent[0].x) / Math.max(1, recent.at(-1).t - recent[0].t) : 0;
    const dir = dx < 0 ? 1 : -1, w = surface.clientWidth || window.innerWidth;
    if ((Math.abs(dx) > w / 4 || (Math.abs(vx) > 0.45 && Math.sign(vx) === Math.sign(dx))) && e.type === 'pointerup') go(dir, dx);
    else place(0, 260);
  };
  surface.addEventListener('pointerup', up);
  surface.addEventListener('pointercancel', up);
  surface.addEventListener('click', (e) => { if (Date.now() - swiped < 350) { e.stopPropagation(); e.preventDefault(); } }, true);

  return { set(n) { nav = n || null; busy = false; place(0); paint(); } };
}
