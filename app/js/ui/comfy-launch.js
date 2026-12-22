// comfy-launch.js - batch 24: "ComfyUI isn't running" over the whole app, with
// Launch ComfyUI (the app's server starts Comfy Desktop on the PC: server/comfy-launch.js).
//   1. not running   - Launch ComfyUI, or "Browse Files instead"
//   2. starting      - asked the PC ✓ · waiting for ComfyUI · loading your presets;
//                      /api/config is asked every 2 s until ComfyUI answers (4 min max)
//   3. ready         - the overlay goes away by itself (also whenever the socket connects)
import { h } from './dom.js';
import * as api from '../api.js';
import { holdFocus } from './focus.js';

const SVG = 'http://www.w3.org/2000/svg';
/** A monitor with a power symbol well inside it (clear of the edges). */
function pcIcon() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<g fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'
    + '<rect x="2.5" y="3" width="19" height="13.5" rx="2" stroke="#c9c9cd"/><path d="M8 20.5h8M12 16.5v4" stroke="#c9c9cd"/>'
    + '<path d="M12 7v2.9" stroke="#e6a33a"/><path d="M10.05 8.15a2.6 2.6 0 1 0 3.9 0" stroke="#e6a33a"/></g>';
  return svg;
}
const playIcon = () => h('i.i.i-play', { 'aria-hidden': 'true' });

export const POLL_MS = 2000;
/** Batch 25: after this long, say so when Comfy Desktop is open but has not started ComfyUI. */
export const STALL_MS = 60000;
export const GIVE_UP_MS = 240000; // batch 25: Comfy Desktop took ~150 s to start on the PC

export class LaunchOverlay {
  /**
   * @param o.onReady()  async: ComfyUI answers - reload the presets etc.
   * @param o.onFiles()  "Browse Files instead"
   * @param o.pollMs / giveUpMs  (tests)
   */
  constructor({ onReady, onFiles, pollMs = POLL_MS, giveUpMs = GIVE_UP_MS, stallMs = STALL_MS } = {}) {
    Object.assign(this, { onReady, onFiles, pollMs, giveUpMs, stallMs });
    this.card = h('div.lc-card', { role: 'alertdialog', 'aria-label': "ComfyUI isn't running" });
    this.root = h('div.lc-scrim', { hidden: true, dataset: { act: 'comfy-launch' } }, this.card);
    document.body.append(this.root);
    this.state = 'hidden';
  }

  get isOpen() { return !this.root.hidden; }

  /** ComfyUI is not answering: show the Launch card (unless it is already starting). */
  show() {
    if (this.state !== 'starting') { this.state = 'down'; this.paintDown(); }
    this.root.hidden = false;
    this.focus ||= holdFocus(this.root);
  }

  /** ComfyUI answers (or the user went to Files): gone. */
  hide() { this.root.hidden = true; this.focus?.release(); this.focus = null; if (this.state !== 'starting') this.state = 'hidden'; }

  paintDown(error = '') {
    this.card.replaceChildren(...[
      h('div.lc-ic', {}, pcIcon()),
      h('p.lc-t', {}, "ComfyUI isn't running"),
      h('p.lc-p', {}, 'ComfyUI is closed on your PC, so nothing can be made right now. Start it from here; it opens on the PC.'),
      error ? h('p.lc-err', { role: 'alert' }, error) : null,
      h('button.lc-btn', { type: 'button', dataset: { act: 'launch-comfy' }, onclick: () => this.launch() }, playIcon(), 'Launch ComfyUI'),
      h('button.lc-link', { type: 'button', dataset: { act: 'browse-files' }, onclick: () => { this.hide(); this.onFiles?.(); } }, 'Browse Files instead')].filter(Boolean));
  }

  paintStarting(step, note = '') {
    const row = (n, text) => h('div.lc-step', {}, h(`span.lc-dot.${step > n ? 'done' : step === n ? 'now' : 'todo'}`, {}, step > n ? '✓' : ''), text);
    this.card.replaceChildren(
      h('div.lc-ic', {}, pcIcon()),
      h('p.lc-t', {}, 'Starting ComfyUI…'),
      h('p.lc-p', {}, "This usually takes 20 to 40 seconds. The app picks it up by itself when it's ready."),
      h('div.lc-steps', {}, row(1, 'Asked the PC to start ComfyUI'), row(2, 'Waiting for ComfyUI to answer'), row(3, 'Loading your presets')),
      note ? h('p.lc-err.lc-stall', { role: 'status' }, note) : h('span', { hidden: true }),
      h('button.lc-btn.busy', { type: 'button', disabled: true }, h('span.lc-spin', { 'aria-hidden': 'true' }), 'Starting…'));
  }

  async launch() {
    this.state = 'starting';
    this.paintStarting(1);
    try { await api.launchComfy(); } catch (e) { this.state = 'down'; this.paintDown(e.message); return; }
    this.paintStarting(2);
    const t0 = Date.now(), until = t0 + this.giveUpMs;
    let stallChecked = false;
    while (Date.now() < until) {
      let up = false;
      try { up = !!(await api.getConfig()).comfyReachable; } catch { /* the app server itself is busy: keep waiting */ }
      if (up) {
        this.paintStarting(3);
        try { await this.onReady?.(); } catch { /* the presets load again on the next visit */ }
        this.state = 'hidden';
        this.hide();
        return;
      }
      // Batch 25: Comfy Desktop open but still on its home screen -> say so (once)
      if (!stallChecked && Date.now() - t0 >= this.stallMs) {
        stallChecked = true;
        try {
          const st = await api.launchStatus();
          if (st.desktopRunning && !st.comfyRunning) this.paintStarting(2, "Comfy Desktop is open but hasn't started ComfyUI. If it's on its home screen, press Start there.");
        } catch { /* keep waiting */ }
      }
      await new Promise((r) => setTimeout(r, this.pollMs));
    }
    this.state = 'down';
    this.paintDown("ComfyUI hasn't answered after 4 minutes. Check Comfy Desktop on the PC, then try again.");
  }
}
