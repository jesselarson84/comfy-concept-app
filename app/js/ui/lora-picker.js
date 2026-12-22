// lora-picker.js - batch 29: LoRAs under the prompt (lib/loras.js does the graph part).
//   LoraRow    "+ LoRA" and one chip per picked LoRA (name, strength, ✕), shown only
//              for presets that take LoRAs (manifest.lora).
//   LoraSheet  the list of LoRAs made for this preset's model: tick any number, a
//              strength slider each; "+ Train new" opens the training screen.
// The picks are kept per model family on this device (localStorage), so switching
// between two Z-Image presets keeps them.
import { h, toast, sheetHead } from './dom.js';
import { openLayer } from './layers.js';
import { loraInfoButton } from './lora-info-card.js';
import { lorasFor, otherCount, ownLoras, isOwn, pickerName, FAMILIES, fmtStrength } from '../lib/loras.js';

const STORE = 'loraPicks.v1';
const load = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } };
const save = (all) => localStorage.setItem(STORE, JSON.stringify(all));

/** LoRA files ComfyUI has (models/loras), [] when it does not answer. */
export async function installedLoras() {
  try {
    const r = await fetch('/comfy/models/loras');
    const j = await r.json();
    if (!r.ok) throw new Error(String(r.status));
    return Array.isArray(j) ? j : [];
  } catch { const none = []; none.offline = true; return none; } // item 201 (2): the picker can say ComfyUI is unreachable
}

/** The names typed in the Library, by its keys ({} until the PC answered once). */
let libPrefs = {};
async function loadPrefs() {
  try { const r = await fetch('/api/loras'); if (r.ok) libPrefs = Object.fromEntries(((await r.json()).loras || []).filter((e) => e.prefs).map((e) => [e.key, e.prefs])); } catch { /* the file names do */ }
}

class Sheet {
  show(el) {
    this.close();
    this.scrim = h('div.sheet-scrim', { onclick: () => this.close() });
    this.el = el;
    this.el.addEventListener('keydown', (e) => e.stopPropagation());
    document.body.append(this.scrim, this.el);
    this.layer = openLayer(() => this.close(), { panel: this.el });
  }
  get isOpen() { return !!this.el?.isConnected; }
  close() { this.scrim?.remove(); this.el?.remove(); this.scrim = this.el = null; const l = this.layer; this.layer = null; l?.release(); this.onClose?.(); }
}

export class LoraSheet extends Sheet {
  /** open({ family, files, own (the preset's own LoRA files), picks, onDone(picks), onTrain() }) */
  open({ family, files, own = [], picks, onDone, onTrain }) {
    // the preset's own LoRA (Camera Angles, Render to Photo) is already in: not offered a second time
    const list = lorasFor(files, family).filter((l) => !isOwn(l.file, own)).map((l) => ({ ...l, name: pickerName(l.file, libPrefs) }));
    const chosen = new Map((picks || []).map((p) => [p.file, p.strength]));
    const items = h('div.lr-list');
    const paint = () => items.replaceChildren(...(list.length ? list.map((l) => {
      const on = chosen.has(l.file);
      const val = on ? chosen.get(l.file) : 1;
      const out = h('span.lr-val', {}, fmtStrength(val));
      const slider = h('input.lr-range', { type: 'range', min: '0.1', max: '1.5', step: '0.05', value: String(val), 'aria-label': `${l.name} strength`,
        oninput: (e) => { chosen.set(l.file, Number(e.target.value)); out.textContent = fmtStrength(e.target.value); } });
      return h(`div.lr-item${on ? '.on' : ''}`, { dataset: { file: l.file } },
        h('button.lr-top', { type: 'button', 'aria-pressed': String(on), onclick: () => { if (on) chosen.delete(l.file); else chosen.set(l.file, 0.8); paint(); } },
          h('span.lr-text', {}, h('span.lr-name', {}, l.name), h('span.lr-meta', {}, l.mine ? `Trained by you · ${FAMILIES[family]}` : FAMILIES[family])),
          h('span.lr-check', { 'aria-hidden': 'true' }, on ? h('i.i.i-check') : null)),
        loraInfoButton({ file: l.file, family: l.family, mine: l.mine }, l.name),
        on ? h('label.lr-slider', {}, h('span', {}, 'Strength'), slider, out) : null);
    }) : [h('p.muted.lr-empty', {}, files?.offline ? 'ComfyUI is not reachable (is it running?), so the LoRAs cannot be listed.' : `No LoRAs for ${FAMILIES[family]} yet. Put .safetensors files in ComfyUI's models/loras folder, or train one.`)]));
    paint();
    const others = otherCount(files, family);
    this.show(h('div.sheet.lr-sheet', { role: 'dialog', 'aria-label': 'LoRAs' },
      sheetHead('LoRAs', () => this.close(), onTrain ? h('button.link.lr-train', { type: 'button', dataset: { act: 'lora-train' }, onclick: () => { this.close(); onTrain(); } }, h('i.i.i-plus'), 'Train new') : null),
      h('p.muted.lr-sub', {}, `For ${FAMILIES[family]} · pick any number`),
      items,
      others ? h('p.muted.lr-sub', {}, `Only LoRAs made for this model are listed (${others} for other models hidden).`) : null,
      h('button.btn.primary.lr-done', { type: 'button', dataset: { act: 'lora-done' }, onclick: () => {
        const out = list.filter((l) => chosen.has(l.file)).map((l) => ({ file: l.file, strength: chosen.get(l.file) }));
        this.close(); onDone(files?.offline ? picks || [] : out); // ComfyUI off: nothing was listed, so nothing was unpicked
      } }, 'Done')));
  }
}

export class LoraRow {
  /** @param o.root  the row element; o.onTrain() opens the training screen */
  constructor({ root, onTrain }) {
    this.root = root; this.onTrain = onTrain;
    this.sheet = new LoraSheet();
    this.family = null;
    this.files = [];
  }

  /** The picks of every model. While the form is lent out (held(), set by main.js) they live in memory only. */
  #load() { if (!this.held?.()) { this.lent = null; return load(); } return (this.lent ||= load()); }
  #save(all) { if (this.held?.()) this.lent = all; else save(all); }

  /** Show the row for a preset (hidden when it takes no LoRAs). */
  async setWorkflow(w) {
    const spec = w?.ok ? w.ai?.lora : null;
    this.family = spec?.family || null;
    this.own = ownLoras(w?.workflow);
    this.root.hidden = !this.family;
    if (!this.family) return;
    this.paint();
    this.files = await installedLoras();
    if (this.files.offline) { this.paint(); return; } // ComfyUI off: keep the picks as they are
    // a picked LoRA that is no longer installed is dropped
    const all = this.#load();
    if (all[this.family]?.length && this.files.length) { all[this.family] = all[this.family].filter((p) => this.files.includes(p.file)); this.#save(all); }
    this.paint();
    if (this.picks.length) loadPrefs().then(() => this.paint());
  }

  /** Item 201 (9): picks from a History item / a restored job: only LoRAs that still exist are set (ComfyUI off: kept as they are). */
  async restore(list) {
    this.picks = list;
    const files = await installedLoras();
    if (files.offline || !files.length) return;
    const keep = (list || []).filter((p) => files.includes(p.file));
    if (keep.length !== (list || []).length) { this.files = files; this.picks = keep; toast(`${(list || []).length - keep.length} LoRA(s) from that picture are not installed any more`, 5000); }
  }

  /** The picks for the current preset: [{ file, strength }]. */
  get picks() { return this.family ? (this.#load()[this.family] || []) : []; }
  set picks(list) { if (!this.family) return; const all = this.#load(); all[this.family] = list || []; this.#save(all); this.paint(); }

  paint() {
    const chips = this.picks.map((p) => h('span.lr-chip', { dataset: { file: p.file } }, h('span.lr-chip-name', {}, pickerName(p.file, libPrefs)), h('b', {}, fmtStrength(p.strength)),
      h('button.lr-x', { type: 'button', 'aria-label': `Remove ${pickerName(p.file, libPrefs)}`, onclick: () => { this.picks = this.picks.filter((x) => x.file !== p.file); } }, h('i.i.i-x'))));
    // the button stays the same one: the focus comes back to it when the sheet closes
    if (!this.btn) this.root.replaceChildren(this.btn = h('button.lr-btn', { type: 'button', dataset: { act: 'lora' }, onclick: () => this.open() }, h('i.i.i-plus'), 'LoRA'));
    while (this.btn.nextSibling) this.btn.nextSibling.remove();
    this.root.append(...chips);
  }

  async open() {
    if (!this.family) return;
    // the typed names are nice to have: a slow answer does not hold up the list
    [this.files] = await Promise.all([installedLoras(), Promise.race([loadPrefs(), new Promise((res) => setTimeout(res, 1500))])]);
    this.paint();
    this.sheet.open({ family: this.family, files: this.files, own: this.own, picks: this.picks, onDone: (list) => { this.picks = list; }, onTrain: this.onTrain });
  }
}
