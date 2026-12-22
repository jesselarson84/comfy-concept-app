// kid-mode.js - the Kid mode card in Settings (server/kidsafe.js does the blocking).
// -----------------------------------------------------------------------------
//   No PIN yet:   what Kid mode does + "Set a parent PIN".
//   PIN set:      "Kid mode on this device" switch (on: no PIN; off: the PIN) and
//                 "Parent controls…" (the PIN): every device's switch, "New devices
//                 start in Kid mode", the blocked attempts and Change PIN.
// The PIN is only held in this card while parent controls are open; the PC checks it
// on every parent action.
// -----------------------------------------------------------------------------
import { h, toast, slideSwitch } from './dom.js';
import * as api from '../api.js';

const when = (t) => { const d = new Date(t); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
const CHECK = { ready: 'Picture check is ready.', starting: 'Picture check is starting (about 30 s the first time).', off: 'Picture check starts when a device is in Kid mode.', missing: "Picture check can't run: ComfyUI's Python was not found on the PC.", error: 'Picture check is not working' };
export const checkLine = (c = {}) => (c.state === 'error' ? `${CHECK.error}${c.error ? `: ${c.error}` : ''}. Kid devices see a "Hidden" card instead of results until it works.` : CHECK[c.state] || '');

const EYE = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7a9.8 9.8 0 0 0 4.4-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';

/**
 * PIN box(es) + button. go(pin) runs on Enter / the button. The boxes are plain text
 * boxes drawn as dots (not password boxes), so the phone's password manager never fills
 * them in; the eye shows what was typed. confirm: a second box ("Type it again") for a new PIN.
 */
function pinRow({ id, label, button, go, cancel, confirm = false }) {
  const box = (bid, aria, ph) => h('input.st-key.pin-box.pin-hidden', { id: bid, type: 'text', inputmode: 'numeric', pattern: '[0-9]*', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, maxlength: 8, placeholder: ph, 'aria-label': aria, 'data-lpignore': 'true', 'data-1p-ignore': 'true' });
  const input = box(id, label, '4 to 8 numbers');
  const again = confirm ? box(`${id}-again`, `${label}, again`, 'Type it again') : null;
  const boxes = [input, again].filter(Boolean);
  const eye = h('button.btn.icon.pin-eye', { type: 'button', 'aria-label': 'Show PIN', 'aria-pressed': 'false', dataset: { act: `${id}-eye` } });
  eye.innerHTML = EYE;
  eye.addEventListener('click', () => {
    const show = eye.getAttribute('aria-pressed') !== 'true';
    eye.setAttribute('aria-pressed', String(show)); eye.setAttribute('aria-label', show ? 'Hide PIN' : 'Show PIN');
    eye.innerHTML = show ? EYE_OFF : EYE;
    for (const b of boxes) b.classList.toggle('pin-hidden', !show);
  });
  for (const b of boxes) b.addEventListener('input', () => { b.value = b.value.replace(/\D/g, '').slice(0, 8); });
  const run = () => {
    const v = input.value.trim();
    if (!/^\d{4,8}$/.test(v)) { toast('The PIN is 4 to 8 numbers'); input.focus(); return; }
    if (again && again.value.trim() !== v) { toast("The two PINs don't match"); again.focus(); return; }
    const clear = () => { for (const b of boxes) b.value = ''; };
    go(v, input, clear);
    setTimeout(clear, 0); // the PIN is never left sitting in the box (also after a wrong one)
  };
  for (const b of boxes) b.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
  return h('div.pin-row', {},
    h('div.st-keyrow', {}, input, eye),
    again ? h('div.st-keyrow', {}, again) : null,
    h('div.st-keyrow.pin-btns', {}, h('button.btn.cl-strong', { type: 'button', dataset: { act: id }, onclick: run }, button), cancel ? h('button.btn', { type: 'button', onclick: cancel }, 'Cancel') : null));
}

/**
 * The card. sheet: the SettingsSheet (sheet.kid = GET /api/kidsafe; sheet.kidUi = this
 * card's own state; sheet.paint() redraws; sheet.onKidChange() after this device changed).
 */
export function kidCard(sheet) {
  const st = sheet.kid;
  const ui = sheet.kidUi || (sheet.kidUi = {});
  const redraw = () => sheet.paint();
  // Keyboard sweep: a redraw rebuilds the card; what is half-typed in the blocked-words box or a device name box is kept in ui.drafts.
  const drafts = ui.drafts || (ui.drafts = {});
  const fail = (e) => toast(e.message, /Try again|Locked/.test(e.message) ? 12000 : 5000);
  const head = h('span.st-section', {}, h('i.i.i-lock'), 'Kid mode');
  if (!st) return h('div.st-group.kid-card', {}, head, h('small.muted', {}, 'Kid mode settings could not be loaded.'));
  const intro = h('small.muted', {}, 'For the devices your kids use: every prompt is checked before it renders, safety words go into the negative prompt, and any picture or video that is not OK for kids is hidden and deleted. Your own devices stay as they are.');

  if (!st.pinSet) {
    return h('div.st-group.kid-card', {}, head, intro,
      h('div.st-row', {}, h('label.st-lbl', { for: 'kid-newpin' }, 'Set a parent PIN'),
        pinRow({ id: 'kid-newpin', label: 'New parent PIN', button: 'Save PIN', confirm: true, go: async (pin) => { try { sheet.kid = await api.kidSetPin({ pin }); toast('Parent PIN saved on your PC'); redraw(); } catch (e) { fail(e); } } }),
        h('small.muted', {}, 'Needed to turn Kid mode off and for parent controls. Kept on the PC (hashed).')));
  }

  const isKid = !!st.device?.kid;
  const sw = h('input', { type: 'checkbox', role: 'switch', id: 'kid-on', checked: isKid || !!ui.askOff, 'aria-label': 'Kid mode on this device',
    onchange: async () => {
      if (sw.checked) {
        try { sheet.kid = await api.kidThisDevice({ on: true }); ui.askOff = false; toast('Kid mode is on for this device'); sheet.onKidChange?.(); } catch (e) { fail(e); }
        redraw(); return;
      }
      ui.askOff = true; redraw(); sheet.body?.querySelector('#kid-offpin')?.focus();
    } });
  const rows = [head, intro,
    h('label.st-switch', {}, h('span.st-sw-t', {}, h('b', {}, 'Kid mode on this device'), h('small', {}, isKid ? 'On: turning it off needs the parent PIN.' : `This is "${st.device?.name || 'this device'}". Turn it on here, or for any device in Parent controls.`)), slideSwitch(sw))];
  if (ui.askOff) {
    rows.push(h('div.st-row', {}, h('label.st-lbl', { for: 'kid-offpin' }, 'Parent PIN to turn Kid mode off'),
      pinRow({ id: 'kid-offpin', label: 'Parent PIN', button: 'Turn off', cancel: () => { ui.askOff = false; redraw(); },
        go: async (pin) => { try { sheet.kid = await api.kidThisDevice({ on: false, pin }); ui.askOff = false; toast('Kid mode is off for this device'); sheet.onKidChange?.(); redraw(); } catch (e) { fail(e); } } })));
  }

  if (!ui.parent) {
    if (ui.askParent) {
      rows.push(h('div.st-row', {}, h('label.st-lbl', { for: 'kid-ppin' }, 'Parent PIN'),
        pinRow({ id: 'kid-ppin', label: 'Parent PIN', button: 'Open', cancel: () => { ui.askParent = false; redraw(); },
          go: async (pin) => { try { ui.parent = await api.kidParent({ pin }); ui.pin = pin; ui.askParent = false; redraw(); } catch (e) { fail(e); } } })));
    } else {
      rows.push(h('button.btn.kid-parent-btn', { type: 'button', dataset: { act: 'kid-parent' }, onclick: () => { ui.askParent = true; redraw(); sheet.body?.querySelector('#kid-ppin')?.focus(); } }, h('i.i.i-lock'), 'Parent controls…'));
    }
    return h('div.st-group.kid-card', {}, ...rows);
  }

  // ---- Parent controls ----
  const pv = ui.parent;
  const act = async (action, msg) => {
    try { ui.parent = await api.kidParent({ pin: ui.pin, ...action }); sheet.kid = { ...sheet.kid, ...pickStatus(ui.parent) }; if (msg) toast(msg); if (action.device) sheet.onKidChange?.(); } catch (e) { fail(e); if (/PIN/.test(e.message)) { ui.parent = null; ui.pin = null; } }
    redraw();
  };
  const devRows = pv.devices.map((d) => {
    const mine = d.id === pv.thisId;
    const cb = h('input', { type: 'checkbox', role: 'switch', checked: d.kid, 'aria-label': `Kid mode on ${d.name}`, onchange: () => act({ device: { id: d.id, kid: cb.checked } }, `${d.name}: Kid mode ${cb.checked ? 'on' : 'off'}`) });
    const label = h('label.st-switch.kid-dev', { dataset: { dev: d.id } }, h('span.st-sw-t', {}, h('b', {}, d.name, mine ? ' (this device)' : ''), h('small', {}, d.lastSeen ? `Last used ${when(d.lastSeen)}` : '')), slideSwitch(cb));
    const nameBox = h('input.st-key', { type: 'text', maxlength: 40, value: drafts['n' + d.id] ?? d.name, 'aria-label': `Name for ${d.name}`, placeholder: 'Device name', dataset: { rename: d.id } });
    nameBox.addEventListener('input', () => { drafts['n' + d.id] = nameBox.value; });
    const save = () => { const v = nameBox.value.trim(); delete drafts['n' + d.id]; if (v && v !== d.name) act({ device: { id: d.id, name: v } }, 'Renamed'); };
    nameBox.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    return h('div.kid-dev-wrap', {}, label, h('div.kid-rename', {}, nameBox, h('button.btn', { type: 'button', dataset: { act: 'kid-rename' }, onclick: save }, 'Rename')));
  });
  const newSw = h('input', { type: 'checkbox', role: 'switch', id: 'kid-new', checked: pv.newDevicesKid, 'aria-label': 'New devices start in Kid mode', onchange: () => act({ newDevicesKid: newSw.checked }) });
  const logRows = pv.log.length ? pv.log.slice(0, 60).map((e) => h('div.kid-log-row', {},
    h('div.kid-log-top', {}, h('b', {}, e.kind === 'prompt' ? 'Prompt' : e.kind === 'video' ? 'Video' : 'Picture'), h('span.muted', {}, `${when(e.at)} · ${e.device || ''}`)),
    h('small', {}, [e.how, e.category, e.reason].filter(Boolean).join(' · ') + (e.deleted ? ' · deleted' : '')),
    e.prompt ? h('small.muted.kid-log-prompt', {}, e.prompt) : null)) : [h('small.muted', {}, 'Nothing blocked yet.')];
  rows.push(h('div.kid-parent', {},
    h('div.kid-parent-head', {}, h('b', {}, 'Parent controls'), h('button.btn', { type: 'button', dataset: { act: 'kid-close' }, onclick: () => { ui.parent = null; ui.pin = null; for (const k of Object.keys(drafts)) delete drafts[k]; redraw(); } }, 'Close')),
    h('small.muted', { id: 'kid-check' }, checkLine(st.check)),
    h('span.st-lbl', {}, 'Devices'), ...(devRows.length ? devRows : [h('small.muted', {}, 'No devices yet.')]),
    h('label.st-switch', {}, h('span.st-sw-t', {}, h('b', {}, 'New devices start in Kid mode'), h('small', {}, 'A phone, tablet or browser that has never opened the app (or had its data cleared) starts in Kid mode. Turn this on once your own devices are listed above.')), slideSwitch(newSw)),
    h('small.muted.kid-new-hint', {}, 'Off by default. While it is off, a private tab, another browser or cleared app data is a new device with no Kid mode, so a child could open the app that way. Turn it on after your own devices are listed above; then turn Kid mode off for your own new devices here when needed.'),
    h('div.kid-log-head', {}, h('span.st-lbl', {}, `Blocked (${pv.log.length})`), pv.log.length ? h('button.btn', { type: 'button', dataset: { act: 'kid-clear' }, onclick: () => act({ clearLog: true }, 'Log cleared') }, 'Clear') : null),
    h('div.kid-log', { id: 'kid-log' }, ...logRows),
    h('span.st-lbl', {}, 'Blocked words'),
    wordsBox(pv, act, drafts),
    h('span.st-lbl', {}, 'Change PIN'),
    pinRow({ id: 'kid-chpin', label: 'New parent PIN', button: 'Change', confirm: true, go: async (pin, input, clear) => { try { sheet.kid = await api.kidSetPin({ pin, oldPin: ui.pin }); ui.pin = pin; clear(); toast('PIN changed'); } catch (e) { fail(e); } } })));
  return h('div.st-group.kid-card', {}, ...rows);
}

/** Parent controls: the word list, one word or phrase per line, editable. */
function wordsBox(pv, act, drafts) {
  const ta = h('textarea.kid-words', { id: 'kid-words', rows: 8, spellcheck: false, 'aria-label': 'Blocked words, one per line' });
  ta.value = drafts.words ?? (pv.words || []).join('\n');
  ta.addEventListener('input', () => { drafts.words = ta.value; });
  return h('div.st-row', {},
    ta,
    h('small.muted', {}, `One word or phrase per line. A * at the end matches any ending (nud* = nude, nudes, nudity). Checked before Qwen, so a match is blocked at once. ${pv.wordsDefault ? 'This is the default list.' : 'Your own list.'}`),
    h('div.st-keyrow', {},
      h('button.btn.cl-strong', { type: 'button', dataset: { act: 'kid-words-save' }, onclick: () => { delete drafts.words; act({ words: ta.value.split(/\r?\n/) }, 'Word list saved'); } }, 'Save words'),
      pv.wordsDefault ? null : h('button.btn', { type: 'button', dataset: { act: 'kid-words-reset' }, onclick: () => { delete drafts.words; act({ resetWords: true }, 'Default word list back'); } }, 'Reset to default')));
}

const pickStatus = (p) => ({ pinSet: p.pinSet, device: p.device, kidDevices: p.kidDevices, check: p.check });
