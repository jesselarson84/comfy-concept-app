// settings-sheet.js - batch 16: the app's Settings (in the three lines menu), a
// page like the other sections (it was a pop-up before). Batch 17: General · Reset to defaults when the app closes (this
// device, off by default). Then Claude:
//   Use Claude (off by default; off = every Claude button hidden and nothing sent;
//   turning it on with no key asks for the key first) · this month's spend bar ·
//   Monthly limit ($) · API key (entered once, kept on the PC; the phone only ever
//   sees "Saved on your PC").
// Batch 31: Claude is its own card: Use Claude (always Opus 5.6) ·
//   Pictures per message (default 12, with what it costs) · this
//   month's spend · Monthly limit (default $50) · API key.
import { h, toast, slideSwitch } from './dom.js';
import * as api from '../api.js';
import { claudeLogo, MODEL_NAMES } from './claude.js';
import { kidCard } from './kid-mode.js';
import { dropdown } from './dropdown.js';
import { projectsCache } from './projects.js';
import { FileKeeper, LIMITS, keepLimit, keepProjects, setKeep } from '../lib/keep-files.js';
import { notionMark, getNotion, setNotionKey, removeNotionKey } from './notion-lists.js';

/** Batch 17: "Reset to defaults when the app closes" (this device only). */
export const RESET_KEY = 'conceptResetOnClose';
export const resetOnClose = () => localStorage.getItem(RESET_KEY) === '1';

const money = (n) => `$${(Number(n) || 0).toFixed(2)}`;
/**
 * Batch 31: what one picture adds to a message. A 1024 px picture is about 1,370
 * input tokens (28 px tiles); Opus 5.6 costs $4 per million input tokens.
 */
export const PICTURE_USD = 1370 * 4 / 1e6;
export const MAX_PICTURES = 200;
/** "12 pictures add up to about $0.07 to each message with Opus 5.6" (+ a warning when high). */
export function picturesCost(n) {
  const usd = n * PICTURE_USD;
  const line = `${n} ${n === 1 ? 'picture adds' : 'pictures add'} up to about ${usd < 0.01 ? '$0.01' : money(usd)} to each message with ${MODEL_NAMES.opus} (they are sent again with every message).`;
  return n > 24 ? `${line} That is high: lower it again after the job.` : line;
}
/** "2026-12-01" -> "Dec 1" */
export const shortDate = (iso) => { const d = new Date(`${iso}T12:00:00`); return Number.isNaN(d.getTime()) ? String(iso || '') : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };

export class SettingsSheet {
  /** onChange(status) after anything changed (main shows / hides the Claude buttons). */
  constructor({ button, host, onChange, onKid, onShow, leave, nodes = null, onKeep = null, keeper = () => null }) {
    this.onKeep = onKeep; this.keeper = keeper; // COMFY-630: what this device keeps (lib/keep-files.js)
    this.nodes = nodes; // the "Open the node view" line (main.js owns the button)
    this.onChange = onChange;
    this.onKid = onKid;
    this.host = host; this.onShow = onShow; this.leave = leave; // leave(): close the other sections
    button.addEventListener('click', () => this.open());
    window.addEventListener('popstate', () => { if (this.el && !history.state?.settings && !history.state?.overlay) this.close(true); });
  }

  async open({ askKey = false, show = '' } = {}) {
    if (this.opening) return;
    this.opening = true;
    try {
      let kid;
      try { [this.st, kid, this.covers, this.notion] = await Promise.all([api.getClaude(), api.getKidSafe().catch(() => null), api.getCoverStatus().catch(() => null), getNotion().catch(() => null)]); } catch (e) { toast(e.message, 6000); return; }
      const replace = !this.el && await this.leave?.();
      this.kid = kid; this.kidUi = {};
      this.pendingEnable = askKey && !this.st.hasKey;
      this.replacing = askKey && !this.st.hasKey;
      if (!this.el) {
        history[replace ? 'replaceState' : 'pushState']({ settings: true }, '');
        this.body = h('div.st-body');
        this.el = h('div.settings-sheet', { role: 'region', 'aria-label': 'Settings' },
          h('div.st-head', {}, h('span', {}, 'Settings')), // batch 40: no X: the top bar buttons leave Settings
          this.body);
        this.el.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.close(); });
        // A typing slip in config.local.json on the PC: say so here, or its settings are silently gone.
        const { el, body } = this;
        api.getConfig().then((c) => { if (c.configError && this.el === el) body.before(h('div.st-warn', { role: 'alert' }, `The settings file on the PC has a problem: ${c.configError} Fix it, then restart the app on the PC.`)); }).catch(() => {});
        this.host.append(this.el);
        this.host.hidden = false;
        document.body.classList.add('settings-on');
        this.onShow?.();
      }
      this.replacingNotion = false;
      this.paint();
      if (show) { this.body.querySelector(`[data-group="${show}"]`)?.scrollIntoView({ block: 'start' }); this.body.querySelector('#st-notion-key')?.focus({ preventScroll: true }); }
    } finally { this.opening = false; }
  }

  get isOpen() { return !!this.el; }
  close(fromPop) {
    if (!this.el) return;
    this.el.remove(); this.el = this.body = null; this.kidUi = {};
    this.host.hidden = true;
    document.body.classList.remove('settings-on');
    this.onShow?.();
    if (fromPop !== true && history.state?.settings) history.back();
  }
  /** Kid mode changed on this device: main hides / shows what Kid mode closes. */
  onKidChange() { this.onKid?.(!!this.kid?.device?.kid); }

  async save(patch, inPlace = false) {
    const wasReached = !!this.st?.limitReached;
    try { this.st = await api.setClaude(patch); this.onChange?.(this.st); } catch (e) { toast(e.message, 6000); }
    // Keyboard sweep: a number box saves on blur, and the tap that caused the blur (Replace..., a model button, the
    // API key box) must not have its button replaced under it. Number boxes update the few texts they change in place.
    if (inPlace && !!this.st.limitReached === wasReached && this.body) { this.refreshNumbers(); return; }
    this.paint();
  }

  /** The texts a limit / pictures change touches, updated without rebuilding the page. */
  refreshNumbers() {
    const st = this.st, q = (id) => this.body.querySelector(id);
    const spent = q('#st-spent'); if (spent) spent.textContent = `About ${money(st.spentUsd)} of ${money(st.limitUsd)} used this month`;
    const bar = this.body.querySelector('.st-bar > i'); if (bar) bar.style.width = `${st.limitUsd > 0 ? Math.min(100, (st.spentUsd / st.limitUsd) * 100) : 100}%`;
    const cost = q('#st-pics-cost'); if (cost) cost.textContent = `${picturesCost(st.maxPictures ?? 12)} Up to ${MAX_PICTURES}, all in one request. More picked than this: Claude gets the first ones in the order you tapped them.`;
  }

  /** COMFY-630: results kept on this device. Works while the PC is away too. */
  #keepCard() {
    const line = h('small.muted', { role: 'status', dataset: { part: 'kept' } });
    const paint = (s = FileKeeper.state()) => { line.textContent = s.files ? `${s.files} ${s.files === 1 ? 'file' : 'files'} kept, ${s.bytes > 1e9 ? `${(s.bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(s.bytes / 1e6))} MB`}${s.waiting ? `. ${s.waiting} more did not fit` : ''}` : 'No full files kept yet'; };
    paint();
    const k = this.keeper?.(); if (k) k.onChange = (s) => { if (line.isConnected) paint(s); };
    const on = keepProjects(), all = projectsCache()?.projects || [];
    const card = h('div.st-group', { dataset: { group: 'keep', local: '' } }, h('span.st-section', {}, h('i.i.i-download'), 'Keep on this device'),
      h('div.st-row', {}, h('span.st-lbl', {}, 'Space for full results'),
        dropdown({ options: LIMITS, value: keepLimit(), label: 'Space for full results', onChange: (v) => { setKeep({ limit: v }); this.onKeep?.(); } }), line,
        h('small.muted', {}, 'So you can open them when the PC is off. Favorites come first, then the projects below, then the newest. Thumbnails and lists are always kept. Not downloaded over mobile data.')),
      all.length ? h('div.st-row', {}, h('span.st-lbl', {}, 'Projects to keep'), ...all.map((p) => {
        const c = h('input', { type: 'checkbox', role: 'switch', checked: on.has(p.id), 'aria-label': `Keep ${p.name}`, onchange: () => { setKeep({ project: p.id, on: c.checked }); this.onKeep?.(); } });
        return h('label.st-line', {}, h('span', {}, p.name), slideSwitch(c));
      })) : null);
    return card;
  }

  /** COMFY-631: the Notion key. It goes to the PC once and is never shown again. */
  #notionCard() {
    const n = this.notion;
    const rows = [];
    if (n.hasKey && !this.replacingNotion) {
      rows.push(h('div.st-keyrow', {}, h('span.st-saved', { dataset: { key: 'notion-saved' } }, h('i.i.i-check'), 'Saved on your PC'),
        h('button.btn', { type: 'button', dataset: { act: 'replace-notion' }, onclick: () => { this.replacingNotion = true; this.paint(); this.body.querySelector('#st-notion-key')?.focus(); } }, 'Replace…'),
        h('button.btn', { type: 'button', dataset: { act: 'remove-notion' }, onclick: async () => { try { this.notion = await removeNotionKey(); toast('The Notion key is removed from your PC'); } catch (e) { toast(e.message, 6000); } this.paint(); } }, 'Remove')));
    } else {
      const input = h('input.st-key', { id: 'st-notion-key', type: 'password', autocomplete: 'off', spellcheck: false, placeholder: 'ntn_…', 'aria-label': 'Notion key' });
      const save = h('button.btn.cl-strong', { type: 'button', dataset: { act: 'save-notion' }, onclick: async () => {
        const key = input.value.trim();
        if (!key) { toast('Paste your Notion key first'); return; }
        save.disabled = true;
        try { this.notion = await setNotionKey(key); } catch (e) { toast(e.message, 6000); save.disabled = false; return; }
        input.value = ''; this.replacingNotion = false; this.paint(); toast('Notion is connected');
      } }, 'Save');
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save.click(); });
      rows.push(h('ol.st-steps', {}, h('li', {}, 'Open ', h('a', { href: 'https://www.notion.so/developers/tokens', target: '_blank', rel: 'noopener noreferrer' }, 'your Notion tokens page'), ' and press ', h('b', {}, 'New token'), '.'),
        h('li', {}, 'Name it Comfy, leave ', h('b', {}, 'Notion API'), ' on, choose how long it lasts, and press ', h('b', {}, 'Create token'), '.'), h('li', {}, 'Copy it and paste it here. Notion shows it only once.')),
      h('div.st-keyrow', {}, input, save, n.hasKey ? h('button.btn', { type: 'button', onclick: () => { this.replacingNotion = false; this.paint(); } }, 'Cancel') : null));
    }
    const card = h('div.st-group', { dataset: { group: 'notion' } }, h('span.st-section', {}, notionMark(true), 'Notion'),
      h('div.st-row', {}, h('span.st-lbl', {}, 'Notion key'), ...rows, h('small.muted', {}, 'For Batch > From Notion. The key stays on your PC. It can read what you can read; the app writes only its Comfy column, and what you choose to save back.')));
    return card;
  }

  paint() {
    const st = this.st;
    if (!this.body) return;
    const on = st.enabled || this.pendingEnable;
    const sw = h('input', { type: 'checkbox', role: 'switch', id: 'st-claude-on', checked: on, 'aria-label': 'Use Claude',
      onchange: () => {
        if (sw.checked && !st.hasKey) { this.pendingEnable = true; this.replacing = true; this.paint(); this.body.querySelector('#st-key')?.focus(); return; }
        this.pendingEnable = false;
        this.save({ enabled: sw.checked });
      } });
    const pct = st.limitUsd > 0 ? Math.min(100, (st.spentUsd / st.limitUsd) * 100) : 100;
    const limit = h('input.st-num', { id: 'st-limit', inputmode: 'decimal', value: String(st.limitUsd), 'aria-label': 'Monthly limit in dollars',
      // Batch 43: an emptied box is not $0 (that paused Claude): it goes back to the saved limit.
      onchange: () => { const raw = String(limit.value).replace(/[$,\s]/g, ''); const n = Number(raw); if (raw === '' || !Number.isFinite(n) || n < 0) { toast('Type an amount in dollars'); limit.value = String(st.limitUsd); return; } this.save({ limitUsd: n }, true); } });
    const pics = h('input.st-num', { id: 'st-pics', inputmode: 'numeric', value: String(st.maxPictures ?? 12), 'aria-label': 'Pictures per message',
      onchange: () => { const n = Number(pics.value); if (!Number.isInteger(n) || n < 1 || n > MAX_PICTURES) { toast(`Type a whole number from 1 to ${MAX_PICTURES}`); pics.value = String(st.maxPictures ?? 12); return; } this.save({ maxPictures: n }, true); } });
    let keyRow;
    if (st.hasKey && !this.replacing) {
      keyRow = h('div.st-keyrow', {},
        h('span.st-saved', { dataset: { key: 'saved' } }, h('i.i.i-check'), st.source === 'env' ? 'From ANTHROPIC_API_KEY on your PC' : 'Saved on your PC'),
        h('button.btn', { type: 'button', dataset: { act: 'replace-key' }, onclick: () => { this.replacing = true; this.paint(); this.body.querySelector('#st-key')?.focus(); } }, 'Replace…'));
    } else {
      const input = h('input.st-key', { id: 'st-key', type: 'password', autocomplete: 'off', spellcheck: false, placeholder: 'sk-ant-…', 'aria-label': 'API key' });
      const go = async () => {
        const key = input.value.trim();
        if (!key) { toast('Paste your API key first'); return; }
        try { this.st = await api.setClaudeKey(key); } catch (e) { toast(e.message, 6000); return; }
        input.value = '';
        this.replacing = false;
        if (this.pendingEnable) { this.pendingEnable = false; await this.save({ enabled: true }); toast('Claude is on'); return; }
        this.onChange?.(this.st); this.paint(); toast('Key saved on your PC');
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      keyRow = h('div.st-keyrow', {}, input, h('button.btn.cl-strong', { type: 'button', dataset: { act: 'save-key' }, onclick: go }, 'Save'),
        st.hasKey ? h('button.btn', { type: 'button', onclick: () => { this.replacing = false; this.paint(); } }, 'Cancel') : null);
    }
    const reset = h('input', { type: 'checkbox', role: 'switch', id: 'st-reset', checked: resetOnClose(), 'aria-label': 'Reset to defaults when the app closes',
      onchange: () => { localStorage.setItem(RESET_KEY, reset.checked ? '1' : '0'); toast(reset.checked ? 'The form resets when you close the app' : 'The form is kept when you close the app'); } });
    // Batch 19: each section is one grouped card holding its heading and all of its rows.
    const group = (...kids) => h('div.st-group', {}, ...kids.filter(Boolean));
    const kidOn = !!this.kid?.device?.kid; // Kid mode: Claude's card is hidden (the PC refuses changes too)
    this.body.replaceChildren(
      group(h('span.st-section', {}, h('i.i.i-settings'), 'General'),
        h('label.st-switch', {}, h('span.st-sw-t', {}, h('b', {}, 'Reset to defaults when the app closes'), h('small', {}, 'Opening the app fresh starts on Z-Image Turbo with an empty prompt and default settings. Switching apps and coming back keeps everything.')), slideSwitch(reset)),
        this.nodes),
      // Batch 44: cover art for audio (server/covers.js)
      this.covers && !kidOn ? group(h('span.st-section', {}, h('i.i.i-music'), 'Audio'),
        h('label.st-switch', {}, h('span.st-sw-t', {}, h('b', {}, 'Cover new audio automatically'), h('small', {}, 'After a song or voice clip is made, Qwen writes a picture prompt from what it was made from and Z-Image Turbo paints a square cover. It shows on the tile and in the player, and goes inside the file when you Download or Share. Turn it off to make covers only with the Cover button in the player.')),
          slideSwitch(h('input', { type: 'checkbox', role: 'switch', id: 'st-covers', checked: !!this.covers.auto, 'aria-label': 'Cover new audio automatically',
            onchange: async (e) => { try { this.covers = { ...this.covers, ...(await api.setCoverAuto(e.target.checked)) }; toast(e.target.checked ? 'New audio gets a cover' : 'New audio gets no cover'); } catch (x) { toast(x.message, 6000); } this.paint(); } }))),
        this.covers.auto ? h('label.st-switch', {}, h('span.st-sw-t', {}, h('b', {}, 'Cover older audio too'), h('small', {}, this.covers.queued ? `Songs and clips that have no cover yet get one in the background, newest first, while the PC is free. ${this.covers.queued} still to do.` : 'Songs and clips that have no cover yet get one in the background, newest first, while the PC is free.')),
          slideSwitch(h('input', { type: 'checkbox', role: 'switch', id: 'st-covers-older', checked: !!this.covers.older, 'aria-label': 'Cover older audio too',
            onchange: async (e) => { try { this.covers = { ...this.covers, ...(await api.setCoverOlder(e.target.checked)) }; toast(e.target.checked ? 'Older audio gets a cover' : 'Older audio is left as it is'); } catch (x) { toast(x.message, 6000); } this.paint(); } }))) : null) : '',
      kidCard(this),
      kidOn ? '' : group(h('span.st-section', {}, claudeLogo(18), 'Claude'),
      h('label.st-switch', {}, h('span.st-sw-t', {}, h('b', {}, 'Use Claude'), h('small', {}, 'Off: every Claude button is hidden, and nothing is sent.')), slideSwitch(sw)),
      this.pendingEnable ? h('p.st-ask', { role: 'alert' }, 'Add your API key below to turn Claude on.') : null,
      h('div.st-row', {}, h('span.st-lbl', {}, 'This month'),
        h('div.st-bar', {}, h('i', { style: { width: `${pct}%` } })),
        h('span.st-spend', {}, h('span', { id: 'st-spent' }, `About ${money(st.spentUsd)} of ${money(st.limitUsd)} used this month`), h('span.muted', {}, `resets ${shortDate(st.resetsOn)}`)),
        st.limitReached ? h('p.st-ask', {}, 'The limit is reached: Claude is paused until then.') : null),
      h('div.st-row', {}, h('label.st-lbl', { for: 'st-limit' }, 'Monthly limit'),
        h('div.st-limit', {}, h('span.muted', {}, '$'), limit, h('small.muted', {}, 'Claude stops answering until next month once this is reached.'))),
      h('div.st-row', {}, h('label.st-lbl', { for: 'st-pics' }, 'Pictures per message'),
        h('div.st-limit', {}, pics, h('small.muted', { id: 'st-pics-cost' }, `${picturesCost(st.maxPictures ?? 12)} Up to ${MAX_PICTURES}, all in one request. More picked than this: Claude gets the first ones in the order you tapped them.`))),
      h('div.st-row', {}, h('span.st-lbl', {}, 'API key'), keyRow,
        h('small.muted', {}, 'Make it in its own Workspace at platform.claude.com and give that Workspace a limit too, as a backstop.'))),
      this.notion && !kidOn ? this.#notionCard() : '',
      kidOn ? '' : this.#keepCard());
  }
}
