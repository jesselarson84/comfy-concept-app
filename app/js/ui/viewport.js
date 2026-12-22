// viewport.js - one shared way for a floating popup to follow the screen when the
// on-screen keyboard shows or hides (Dec 2026, keyboard sweep).
// Why: the Android shell pads the window by the keyboard, so when the keyboard
// hides (for example because the tap that opens a popup took focus off a text box)
// the page gets a 'resize' a moment AFTER the popup opened and the layout moves.
// A popup must follow that (place itself again), never close or stay where it was.
//   const off = onViewport(() => place());   // runs now-ish after every resize, and once more when the keyboard animation has settled
//   off();                                   // when the popup closes
// -----------------------------------------------------------------------------
export function onViewport(fn) {
  let timer = null;
  const run = () => { fn(); clearTimeout(timer); timer = setTimeout(fn, 220); };
  window.addEventListener('resize', run);
  window.visualViewport?.addEventListener('resize', run);
  return () => {
    clearTimeout(timer);
    window.removeEventListener('resize', run);
    window.visualViewport?.removeEventListener('resize', run);
  };
}

/** After the next viewport change (the keyboard coming up), scroll a box into view. */
export function scrollIntoViewSoon(el, block = 'center') {
  if (!el?.isConnected) return;
  const go = () => {
    if (!el.isConnected) return;
    // already comfortably in view (room under it for the next field): leave the page where it is
    const r = el.getBoundingClientRect(), vh = window.visualViewport?.height || innerHeight;
    if (block === 'center' && r.top > 60 && r.bottom + 110 < vh) return;
    el.scrollIntoView({ block, inline: 'nearest' });
  };
  let done = false;
  const once = () => { if (done) return; done = true; window.visualViewport?.removeEventListener('resize', once); window.removeEventListener('resize', once); setTimeout(go, 60); };
  window.visualViewport?.addEventListener('resize', once);
  window.addEventListener('resize', once);
  setTimeout(() => { if (!done) { done = true; window.visualViewport?.removeEventListener('resize', once); window.removeEventListener('resize', once); go(); } }, 350);
}

/**
 * Keyboard sweep: when a text box in a form or sheet gets the cursor, scroll it to the middle once the keyboard has come up, so the box
 * and the one after it (and the Next button) are not left hidden under the keyboard. Chat boxes and search bars are left alone.
 */
export function installFocusScroll() {
  if (installFocusScroll.done) return;
  installFocusScroll.done = true;
  // body.kb-open while a text box has the cursor (phone layout hides the results strip meanwhile)
  const isText = (el) => !!el?.matches?.('input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=button]):not([type=submit]), textarea');
  document.addEventListener('focusin', (e) => { if (isText(e.target)) document.body.classList.add('kb-open'); else settle(); });
  // Not between a press and its release: the strip coming back moved the page, and the button being pressed lost its click.
  let pressed = false;
  const settle = () => setTimeout(() => { if (!pressed && !isText(document.activeElement)) document.body.classList.remove('kb-open'); }, 0);
  document.addEventListener('focusout', settle);
  document.addEventListener('pointerdown', () => { pressed = true; }, true);
  for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, () => { pressed = false; settle(); }, true);
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (!el?.matches?.('input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=search]), textarea:not(.cl-input)')) return;
    if (!el.closest('.lora-manager, #settings, #params, #params-open, .field, .settings-sheet, .sheet')) return;
    scrollIntoViewSoon(el, 'center');
  });
}
