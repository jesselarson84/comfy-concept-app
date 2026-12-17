// real-tap.js - batch 40: a choice that only a real tap or click can change. The S Pen
// hovering over a button must never pick it, so a click counts only when the same
// button saw a pointer press first (a keyboard click, detail 0, counts too).
export function realTap(fn) {
  let pressed = false;
  return {
    onpointerdown: () => { pressed = true; },
    onpointercancel: () => { pressed = false; },
    onpointerleave: () => { pressed = false; },
    onclick: (e) => {
      const ok = pressed || e.detail === 0;
      pressed = false;
      if (ok) fn(e);
    },
  };
}
/** Hover previews are for a mouse only: a pen or finger passing over changes nothing. */
export const mouseOnly = (fn) => (e) => { if (e.pointerType === 'mouse') fn(e); };
