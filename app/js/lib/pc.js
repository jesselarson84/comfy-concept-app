// pc.js - COMFY-630: is the PC there? The app looks the same while it is away.
// -----------------------------------------------------------------------------
// While the PC is off, asleep or out of reach, the service worker (sw.js) answers the lists
// from the last copy it kept (header X-Kept), and every button that needs the PC is grey
// (NEEDS_PC below). Nothing else changes on screen: no page, no label.
//   pc.away            true once the PC did not answer
//   onPc(fn)           fn(away) after it went away or came back
//   heard(response)    every answer of the app's server passes here (api.js)
//   check()            asks the PC itself, never a kept copy -> true when it answered
// While away it asks every few seconds, so the app comes back by itself.
// -----------------------------------------------------------------------------
export const pc = { away: false };
const EVERY_MS = 5000, WAIT_MS = 5000;
const listeners = new Set();
let timer = null, asking = null;

export function onPc(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function setAway(away) {
  if (pc.away === away) return;
  pc.away = away;
  globalThis.document?.body?.classList.toggle('pc-away', away);
  clearTimeout(timer);
  if (away) timer = later(again, EVERY_MS);
  for (const fn of listeners) try { fn(away); } catch (e) { console.error(e); }
}
/** In Node (tests) it does not keep the process running. */
const later = (fn, ms) => { const t = setTimeout(fn, ms); t?.unref?.(); return t; };
async function again() {
  if (!pc.away) return;
  if (!globalThis.document?.hidden) await check();
  if (pc.away) { clearTimeout(timer); timer = later(again, EVERY_MS); }
}

/** An answer with X-Kept came from this device: the PC is away. (Only check() says it is back.) */
export function heard(r) { if (r?.headers?.get?.('X-Kept')) setAway(true); return r; }

export function check({ fetchImpl = globalThis.fetch, wait = WAIT_MS } = {}) {
  asking ||= (async () => {
    let ok = false;
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), wait);
    try {
      const r = await fetchImpl('/api/config?live=1', { cache: 'no-store', signal: stop.signal });
      // Tailscale answers 502 by itself when the app on the PC is not running
      ok = r.ok && /json/.test(r.headers.get('content-type') || '') && !!(await r.json());
    } catch { /* no answer */ } finally { clearTimeout(t); }
    setAway(!ok);
    return ok;
  })().finally(() => { asking = null; });
  return asking;
}

/** What needs the PC: grey while it is away, and a tap or a key does nothing. */
const ACTS = `delete rename move favorite retake retake-lyrics reroll reroll-worst run-variations vary-per-picture tonight build3d keep-best make edit-more
  save save-text save-workflow save-claude save-key save-notion remove-key replace-key replace-notion remove-notion
  editor to-editor create-edit new-edit edit-copy edit-delete export start-export import record record-video reference handoff to-image to-video to-3d to-music to-cover create-song
  write-prompt prompt-from-photo talk talk-prompt send ask-claude ask-claude-fab chat-retry change-it write-one change-part from-comfy star photo-again corners
  from-notion start stop edit remove clear-batch try-again cancel-away open-pc launch-comfy
  new-project new-folder create-folder delete-folder create use add-here use-here use-folder browse
  cover-make cover-pick cover-remove cover-for load-theirs
  lora-train lt-train lt-start lt-stop lt-queue lt-captions lt-caption-all lt-redo lt-from-comfy lm-upload lm-add lm-start lm-stop lm-schedule lm-unschedule lm-remove lm-delete lm-delete-one lm-delete-older lm-clear lm-keep lm-prefs-save lm-fav lm-fav-one
  lb-new lb-make lb-round2 lb-r2-make lb-redo-base lb-base-again lb-retry lb-more lb-finish lb-more-gaps lb-to-library
  b3-create b3-build b3-remake b3-ask b3-plan b3-accept b3-switch b3-export kid-parent kid-rename kid-words-save kid-words-reset kid-clear`.split(/\s+/);
export const NEEDS_PC = ['#btn-generate', '#btn-batch-add', '#btn-edit-update', '#btn-pick-best', '#btn-save-graph', '#btn-attach', '[data-needs-pc]', '.ed-card-open', '.settings-sheet :is(input, button)', ...ACTS.map((a) => `[data-act="${a}"]`)].join(',');

/** Once, from main.js: the grey look and the guard. more: selectors to add. Anything in a [data-local] box works without the PC. */
export function guardPc(more = '') {
  const sel = more ? `${NEEDS_PC},${more}` : NEEDS_PC, here = '[data-local], [data-local] *';
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`body.pc-away :is(${sel}):not(${here}) { opacity: .38; cursor: default; filter: grayscale(1); }`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  const stop = (e) => {
    const el = pc.away && e.target.closest?.(sel);
    if (!el || el.matches(here)) return;
    e.preventDefault(); e.stopImmediatePropagation();
  };
  window.addEventListener('click', stop, true);
}
