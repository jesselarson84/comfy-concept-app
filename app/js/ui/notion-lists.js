// notion-lists.js - COMFY-631: fill the batch from a list in the person's Notion (Batch > From Notion).
// -----------------------------------------------------------------------------
//   picker   every list the PC's Notion key can see (or: how to connect Notion)
//   match    first time with a list: which column is what, and what each kind makes
//   check    the rows with their presets, ticked or not; Now / a clock time; Start
//   row      a side panel: fix one row (words, steps, reference, size, count)
// The PC does the talking to Notion, keeps the key and what was picked, and runs the rows
// (server/notion.js, server/notion-lists.js). The rules both sides share: lib/notion-rows.js.
// The page lies over the form beside the rail (wide) or above the section bar (narrow).
// -----------------------------------------------------------------------------
import { h, toast, slideSwitch, sheetHead } from './dom.js';
import { Overlay, afterBack } from './overlay.js';
import { openLayer } from './layers.js';
import { openInfo } from './info-tip.js';
import { dropdown, closeDropdownIn } from './dropdown.js';
import { ActionMenu } from './action-menu.js';
import { clockLabel, nextClockTime, timeToggle } from './batch-sheet.js';
import { projectLabel, loadProjects } from './projects.js';
import { inputViewUrl } from '../comfy-client.js';
import { ASPECT_GRID, aspectLabel } from '../lib/aspect.js';
import { FIELDS, KINDS, STEP_NAMES, AI_INSTRUCTIONS, MAX_COUNT, presetsFor, goesOn, runsOf, stepsFor, shapeOf, secondsOf, clockOf } from '../lib/notion-rows.js';

const icon = (n) => h(`i.i.i-${n}`, { 'aria-hidden': 'true' });
export const notionMark = (small) => h(`span.nmark${small ? '.s' : ''}`, { 'aria-hidden': 'true' }, 'N');
const NEXT = 12; // rows per request to the writer (server: WRITE_AT_ONCE)
const TO_NOTION = 'notionSaveBack';
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

async function req(method, path, body) {
  let r;
  try { r = await fetch(`/api/notion${path}`, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) }); } catch { throw new Error('The PC did not answer. Check that it is awake.'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || `The PC answered ${r.status}`), { status: r.status, code: d.code });
  return d;
}
export const getNotion = () => req('GET', '');
export const setNotionKey = (key) => req('POST', '/key', { key });
export const removeNotionKey = () => req('DELETE', '/key');
export const retryRow = (run, page) => req('POST', '/retry', { run, page });

/** The colour and icon of a preset, as in the picker: pictures blue, sound red, 3D green. */
const look = (w) => ({ '3d': ['3', 'box'], audio: ['m', w?.subgroup === 'Music' ? 'music' : 'volume-2'], video: ['i', 'film'] }[w?.ai?.output] || ['i', w?.id === 'ai:wf-pbr-tatami' ? 'layers' : 'image']);
const shortName = (w) => (w?.short || w?.label || 'Not installed').split(' / ')[0];

/** The card behind the i next to the title. */
function listCard() {
  const sec = (head, ...kids) => h('div.about-sec', {}, h('div.about-head', {}, head), ...kids);
  const dl = [['Type', 'Claude picks the best preset'], ['Size', 'The preset\u2019s normal size'], ['How many', 'One'], ['Reference', 'Made from the words only'], ['Project', 'The one you pick in the app'], ['Style line', 'No shared look']];
  const rows = [['Server rack', 'Open metal rack, status lights, fans', '3D model'], ['Rusty steel', 'Bolted plate, salt-air rust', 'Texture'], ['Launch horn', 'Loud alarm, two tones', 'Sound']];
  const label = h('span', {}, 'Copy instructions for AI'), note = h('small', { role: 'status' }, 'Paste it into an AI and it builds the list for you.');
  const ic = icon('copy');
  const copy = h('button.btn', { type: 'button', dataset: { act: 'copy-instructions' }, onclick: async () => {
    if (!await copyText(AI_INSTRUCTIONS)) { toast('Copying is not allowed here'); return; }
    ic.className = 'i i-check'; label.textContent = 'Copied'; note.textContent = 'Now paste it into Claude or another AI that can write to Notion.';
  } }, ic, label);
  return h('div.about.nl-about', {},
    sec('What it needs', h('p', {}, 'A table with one row per asset. Only two columns are a must: a ', h('b', {}, 'name'), ', and a ', h('b', {}, 'description'), ' of how it looks or sounds.')),
    sec('Optional, and what happens if blank', h('dl', {}, ...dl.flatMap(([a, b]) => [h('dt', {}, a), h('dd', {}, b)]))),
    sec('Example', h('table', {}, h('tr', {}, ...['Name', 'Description', 'Type'].map((t) => h('th', {}, t))), ...rows.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, c)))))),
    h('p', {}, 'Column names can differ. The app adds a ', h('b', {}, 'Comfy'), ' column for results and leaves your Status alone.'),
    h('div.ft', {}, copy, note));
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch {}
  const a = h('textarea', { style: { position: 'fixed', opacity: '0' } }); a.value = t; document.body.append(a); a.select();
  try { return document.execCommand('copy'); } catch { return false; } finally { a.remove(); }
}

function stepper(value, onChange, label = 'How many') {
  const n = h('span', { role: 'status' }, String(value)); let v = value;
  const by = (d) => (e) => { e.stopPropagation(); const x = Math.max(1, Math.min(MAX_COUNT, v + d)); if (x === v) return; v = x; n.textContent = String(v); onChange(v); };
  return h('span.st', { role: 'group', 'aria-label': label }, h('button', { type: 'button', 'aria-label': 'Fewer', onclick: by(-1) }, icon('minus')), n, h('button', { type: 'button', 'aria-label': 'More', onclick: by(1) }, icon('plus')));
}

export class NotionLists {
  /**
   * @param o.workflows()       the presets
   * @param o.pickProject()     -> { project, folder } or undefined (closed)
   * @param o.upload(file)      -> a file name in ComfyUI's input folder
   * @param o.fromFiles(onPick) the app's picture picker; onPick(img); o.takeFile(img) -> the same as upload()
   * @param o.onSettings()      Settings, where the key goes
   * @param o.onStarted()       the batch started
   */
  constructor(o) {
    Object.assign(this, o);
    this.ov = new Overlay('notion-lists', 'From Notion');
    this.title = h('h2.nl-title');
    this.info = h('button.info-btn.nl-i', { type: 'button', 'aria-label': 'About making a list in Notion', 'aria-expanded': 'false', 'aria-controls': 'info-pop', 'aria-haspopup': 'dialog', onclick: () => openInfo(this.info, 'Making a list in Notion', listCard()) }, icon('info'));
    this.tools = h('span.nl-tools');
    this.body = h('div.nl');
    this.ov.root.append(h('header.nl-bar', {}, h('button.btn.icon.nl-back', { type: 'button', 'aria-label': 'Back', dataset: { act: 'back' }, onclick: () => this.back() }, icon('chevron-left')), this.title, this.info, this.tools), this.body);
    this.ov.onClose = () => { this.step = null; this.token = {}; this.closeSide(true); this.layer = null; this.data = null; };
    this.menu = new ActionMenu();
    this.saving = Promise.resolve();
    // the rail and the section bar stay in view: a tap there leaves this page first
    document.addEventListener('click', (e) => {
      const b = this.on && e.target.closest?.('.rail button, .bnav button');
      if (b) { e.preventDefault(); e.stopPropagation(); this.leave(() => b.click()); }
    }, true);
  }
  get on() { return this.ov.isOpen; }

  async open() {
    this.ov.show();
    await this.toPicker();
  }
  close() { this.closeSide(); if (this.layer) { const l = this.layer; this.layer = null; l.release(); } this.ov.close(); }
  /** Closes the page, then goes on once Android's Back entry is gone. */
  async leave(then) { this.close(); await afterBack(); then?.(); }
  back() { if (this.step === 'match' && this.data?.known) return this.toCheck(); if (this.step === 'picker' || !this.layer) return this.close(); const l = this.layer; this.layer = null; l.release(); this.toPicker(); }

  #show(step, title, ...kids) {
    closeDropdownIn(this.body);
    const same = this.step === step, at = same ? this.body.querySelector('.nl-scroll')?.scrollTop : 0;
    this.step = step; this.title.textContent = title; this.info.hidden = step === 'match'; this.tools.replaceChildren();
    this.body.replaceChildren(...kids.filter(Boolean));
    if (at) this.body.querySelector('.nl-scroll').scrollTop = at;
  }
  /** A list is open: Back goes to the lists first. */
  #deeper() { this.layer ||= openLayer(() => { this.layer = null; if (this.on) this.toPicker(); }, { escape: false }); }

  // ---- the lists -----------------------------------------------------------------------
  async toPicker() {
    const token = this.token = {};
    this.closeSide(); this.data = null;
    this.#show('picker', 'From Notion', h('div.nl-scroll', {}, h('p.muted.nl-msg', {}, 'Reading your Notion lists…')));
    let st;
    try { st = await getNotion(); } catch (e) { return token === this.token && this.#problem(e); }
    if (token !== this.token) return;
    if (!st.hasKey) return this.#connect();
    const q = h('input', { type: 'search', placeholder: 'Search your Notion lists', 'aria-label': 'Search your Notion lists', autocomplete: 'off', enterkeyhint: 'search' });
    const out = h('div.nl-out', {}, h('p.muted.nl-msg', {}, 'Reading your Notion lists…'));
    let timer = null, n = 0;
    const load = async () => {
      const mine = ++n;
      try { const d = await req('GET', `/lists?q=${encodeURIComponent(q.value.trim())}`); if (mine === n && token === this.token) this.#paintLists(out, d, q.value.trim()); } catch (e) { if (mine === n && token === this.token) out.replaceChildren(this.#problemBox(e, load)); }
    };
    q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 350); });
    this.#show('picker', 'From Notion', h('div.nl-scroll', {}, h('div.nl-find', {}, h('label.hsearch-row', {}, icon('search'), q), h('button.btn', { type: 'button', dataset: { act: 'paste-link' }, onclick: () => this.#pasteLink(out) }, icon('copy'), 'Paste a link')), out));
    await load();
  }
  #connect() {
    this.#show('picker', 'From Notion', h('div.nl-scroll', {}, h('div.nl-box.nl-connect', {}, notionMark(), h('span.m', {}, h('b', {}, 'Connect your Notion once'), h('small', {}, 'Make a key in Notion and paste it in Settings. It stays on your PC.')),
      h('button.btn.primary', { type: 'button', dataset: { act: 'notion-settings' }, onclick: () => this.leave(this.onSettings) }, 'Open Settings'))));
  }
  #problemBox(e, again) {
    const key = ['no-key', 'bad-key', 'not-allowed'].includes(e.code);
    return h('div.nl-box.nl-problem', { role: 'alert' }, icon('alert-triangle'), h('span.m', {}, h('div', {}, e.message)),
      h('button.btn', { type: 'button', onclick: () => { if (key) this.leave(this.onSettings); else again(); } }, key ? 'Open Settings' : 'Try again'));
  }
  #problem(e, again = () => this.toPicker()) { this.#show(this.step || 'picker', this.title.textContent || 'From Notion', h('div.nl-scroll', {}, this.#problemBox(e, again))); }

  #listRow(l) {
    const n = h('span.nl-n', { hidden: true });
    this.counts ||= new Map();
    const paint = (c) => { n.textContent = c.more ? `${c.rows}+ rows` : plural(c.rows, 'row'); n.hidden = false; };
    if (this.counts.has(l.id)) paint(this.counts.get(l.id));
    else req('GET', `/count?id=${l.id}`).then((c) => { this.counts.set(l.id, c); paint(c); }).catch(() => {});
    return h('button.nl-list', { type: 'button', dataset: { list: l.id }, onclick: () => this.openList(l.id, l.title) }, h('span.ic', {}, icon('list')), h('span.m', {}, h('b', {}, l.title), h('small', {}, l.path.join(' › ') || 'Your workspace')), n, icon('chevron-right'));
  }
  #paintLists(out, d, q) {
    out.replaceChildren(...[
      d.recent.length ? h('div.nl-h', {}, 'Recent') : null, d.recent.length ? h('div.nl-card', { dataset: { part: 'recent' } }, ...d.recent.map((l) => this.#listRow(l))) : null,
      h('div.nl-h', {}, q ? 'Found' : 'All lists', h('span', {}, 'Live from Notion')),
      d.lists.length ? h('div.nl-card', { dataset: { part: 'all' } }, ...d.lists.map((l) => this.#listRow(l))) : h('p.muted.nl-msg', {}, q ? `No list is called "${q}". A brand new list can take a minute to be found; Paste a link works at once.` : 'Notion shows no lists to this key yet. The i at the top tells how to make one.'),
    ].filter(Boolean));
  }
  async #pasteLink(out) {
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch {}
    const go = async (link) => {
      try {
        const { lists } = await req('POST', '/find', { link });
        if (lists.length === 1) return this.openList(lists[0].id, lists[0].title);
        this.#paintLists(out, { recent: [], lists }, ' ');
      } catch (e) { toast(e.message, 6000); }
    };
    if (/^https:\/\/([\w-]+\.)*notion\.(so|com|site)\/\S+$/.test(text.trim())) return go(text.trim());
    const inp = h('input.nl-in', { type: 'url', placeholder: 'https://app.notion.com/p/…', 'aria-label': 'Link to a Notion list or page', autocomplete: 'off' });
    const done = () => { if (inp.value.trim()) go(inp.value.trim()); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(); });
    out.replaceChildren(h('div.nl-box', {}, inp, h('button.btn.primary', { type: 'button', onclick: done }, 'Open')));
    inp.focus();
  }

  async openList(id, title = '') {
    const token = this.token = {};
    this.#deeper();
    this.#show('open', title || 'From Notion', h('div.nl-scroll', {}, h('p.muted.nl-msg', {}, 'Reading the rows…')));
    let d;
    try { [d] = await Promise.all([req('GET', `/list?id=${id}&fresh=1`), loadProjects().catch(() => null)]); } catch (e) { if (token === this.token) this.#problem(e, () => this.openList(id, title)); return; }
    if (token !== this.token) return;
    this.data = d; this.writing = null; this.writeError = '';
    if (d.known) this.toCheck(); else this.toMatch();
  }

  // ---- which column is what --------------------------------------------------------------
  toMatch() {
    const d = this.data, m = { ...d.match }, kinds = { ...d.kinds };
    const sample = (name) => d.columns.find((c) => c.name === name)?.samples.join(', ') || (name ? 'Empty so far' : '');
    const kindCard = h('div.nl-col'), foot = h('span.sum'), unused = h('small.nl-unused'), writer = h('div');
    let wr = d.writer, touched = false;
    const next = h('button.btn.primary.bs-go', { type: 'button', dataset: { act: 'see-rows' }, onclick: () => save() }, `See the ${plural(d.rows.length, 'row')}`);
    const paint = () => {
      const got = FIELDS.filter(([k]) => m[k]).length;
      foot.replaceChildren(h('b', {}, !m.what ? 'Pick the column that says what to make' : `${got} of ${FIELDS.length} matched`), h('small', {}, 'The app remembers this for the list.'));
      next.disabled = !m.what;
      const used = new Set(Object.values(m)), left = d.columns.filter((c) => !used.has(c.name)).map((c) => c.name);
      unused.textContent = left.length ? `Not used: ${left.join(', ')}` : '';
      const vals = m.kind === d.match.kind ? Object.keys(kinds) : null;
      kindCard.replaceChildren(h('div.nl-h', {}, m.kind ? `What each ${m.kind} makes` : 'What the rows make'),
        !m.kind ? h('p.muted.nl-msg', {}, `No kind column: ${d.writerName} picks for each row whether it is a picture, a 3D model, a texture or a sound. You see it before anything starts.`)
          : !vals ? h('p.muted.nl-msg', {}, 'Shown after the next step.')
            : h('div.nl-card', {}, ...vals.map((v) => h('div.nl-map.k', {}, h('span.tagp', {}, v), dropdown({ options: KINDS.map(([k, l]) => [k, l]), value: kinds[v], label: `${v} makes`, onChange: (x) => { kinds[v] = x; } })))));
      const sw = h('input', { type: 'checkbox', role: 'switch', checked: wr, 'aria-label': 'Write the descriptions from this column', onchange: () => { wr = sw.checked; touched = true; } });
      writer.replaceChildren(m.what ? h('label.nl-sw', {}, h('span', {}, h('b', {}, `${d.writerName} writes the descriptions`), h('small', {}, `Turn on when "${m.what}" holds more than the look, like story or decisions. Your column stays as it is.`)), slideSwitch(sw)) : '');
    };
    const pick = (k) => dropdown({ options: [['', 'Not in this list'], ...d.choices[k].map((c) => [c, c])], value: m[k], label: FIELDS.find((f) => f[0] === k)[1], onChange: (v) => {
      for (const o of Object.keys(m)) if (o !== k && v && m[o] === v) { m[o] = ''; }
      m[k] = v; if (k === 'what' && !touched) wr = /note|detail|comment|brief|spec|remark|info/i.test(v); this.repaintMatch();
    } });
    const card = h('div.nl-card');
    this.repaintMatch = () => { card.replaceChildren(...FIELDS.map(([k, l]) => h('div.nl-map', {}, h('b', {}, l), pick(k), h('small', {}, sample(m[k]))))); paint(); };
    const save = async () => {
      next.disabled = true;
      try { this.data = await req('POST', '/list', { id: d.id, match: m, kinds, writer: wr }); this.toCheck(); } catch (e) { toast(e.message, 6000); next.disabled = false; }
    };
    this.#show('match', 'Match the columns', h('div.nl-scroll', {},
      h('div.nl-box', {}, notionMark(), h('span.m', {}, h('b', {}, d.title), h('small', {}, d.known ? 'Change what the app reads from this list.' : 'First time with this list. Check the match once and the app remembers it.'))),
      h('div.nl-two', {}, h('div.nl-col', {}, h('div.nl-h', {}, 'Your Notion columns'), card, unused, writer), kindCard)),
    h('div.nl-foot', {}, foot, next));
    this.repaintMatch();
  }

  // ---- the rows ---------------------------------------------------------------------------
  toCheck() { this.#show('check', this.data.title); this.paintCheck(); this.#writeMissing(); }
  flow(id) { return this.workflows().find((w) => w.id === id); }

  /** Claude (or Qwen) writes what the ticked rows are missing, a few at a time; the rows fill in as it goes. */
  async #writeMissing(only = null) {
    if (this.writing) return;
    const d0 = this.data, token = this.token;
    const todo = (only || d0.rows.filter((r) => r.on && r.needs && (r.needs === 'kind' || d0.writer))).map((r) => r.id);
    if (!todo.length && !d0.styleToRead) return;
    this.writing = { total: todo.length, done: 0 }; this.writeError = ''; this.paintCheck();
    try {
      let style = d0.styleToRead;
      do {
        const pages = todo.splice(0, NEXT);
        const d = await req('POST', '/write', { id: d0.id, pages, style });
        style = false;
        if (token !== this.token) return;
        this.#take(d); this.writing.done += pages.length; this.paintCheck();
      } while (todo.length);
    } catch (e) { if (token === this.token) this.writeError = e.message; }
    if (token === this.token) { this.writing = null; this.paintCheck(); }
  }
  /** Newer rows from the PC; ticks and counts tapped meanwhile stay as they are here. */
  #take(d) {
    const mine = this.touched || new Map();
    for (const r of d.rows) { const t = mine.get(r.id); if (t) Object.assign(r, t); }
    d.runs = runsOf(d.rows); this.data = d;
  }
  /** A tick or a count: shown at once, saved behind it, one after another. */
  #set(row, patch, body) {
    Object.assign(row, patch); this.touched ||= new Map(); this.touched.set(row.id, { ...this.touched.get(row.id), ...patch });
    const id = this.data.id; this.saving = this.saving.then(() => req('POST', '/row', { id, page: row.id, ...body })).catch((e) => toast(e.message, 5000));
    this.#paintFoot();
  }

  paintCheck() {
    if (this.step !== 'check') return;
    const d = this.data, sc = this.body.querySelector('.nl-scroll'), at = sc?.scrollTop || 0;
    const style = h('div.nl-box', { dataset: { part: 'style' } }, icon('sparkles'), h('span.m', {}, h('small', {}, 'Style for every picture'), h('div', {}, d.style || (this.writing && d.styleToRead ? `${d.writerName} is reading your Art style page…` : 'No shared look'))),
      h('button.btn.icon', { type: 'button', 'aria-label': 'Change the style', dataset: { act: 'edit-style' }, onclick: () => this.#editStyle(style) }, icon('pencil')));
    const project = h('button.nl-box', { type: 'button', dataset: { act: 'project' }, onclick: () => this.#pickProject() }, h('span.pi', {}, icon('folder')), h('span.m', {}, h('small', {}, 'Results go into'), h('div', {}, h('b', {}, d.project ? projectLabel(d.project, d.folder) : 'No project'))), icon('chevron-down'));
    this.foot = h('div.nl-foot');
    this.body.replaceChildren(h('div.nl-scroll', {}, h('div.nl-top', {}, style, project),
      d.rows.length ? h('div.nl-h', {}, plural(d.rows.length, 'row') + (d.more ? ' (the first ones; the list is longer)' : ''), h('span', {}, h('button.link', { type: 'button', dataset: { act: 'all' }, onclick: () => this.#tickAll(true) }, 'Tick all'), ' · ', h('button.link', { type: 'button', dataset: { act: 'none' }, onclick: () => this.#tickAll(false) }, 'None'))) : null,
      d.rows.length ? h('div.nl-card', {}, ...d.rows.map((r) => this.#row(r))) : h('p.muted.nl-msg', {}, 'This list has no rows yet.')), this.foot);
    this.body.querySelector('.nl-scroll').scrollTop = at;
    this.tools.replaceChildren(h('button.btn.icon', { type: 'button', 'aria-label': 'More', title: 'More', dataset: { act: 'more' }, onclick: (e) => this.menu.open(e.currentTarget, [{ items: [
      { act: 'match', icon: 'i-sliders-horizontal', label: 'Match the columns', fn: () => this.toMatch() },
      { act: 'again', icon: 'i-rotate-cw', label: 'Read the list again', fn: () => { this.touched = null; this.openList(d.id, d.title); } },
      ...(d.url ? [{ act: 'notion', icon: 'i-share-2', label: 'Open in Notion', fn: () => window.open(d.url, '_blank', 'noopener') }] : []),
    ] }]) }, icon('more-vertical')));
    this.#paintFoot();
  }

  #row(r) {
    const canTick = !r.busy && r.kind !== 'none';
    const ck = h(`button.ck${r.on ? '.on' : ''}`, { type: 'button', role: 'checkbox', 'aria-checked': String(r.on), 'aria-label': `Make ${r.name}`, disabled: !canTick, onclick: (e) => {
      e.stopPropagation(); this.#set(r, { on: !r.on }, { skip: r.on }); el.replaceWith(this.#row(r));
    } }, r.on ? icon('check') : null);
    const first = this.flow(r.plan[0]?.preset), sound = ['sound', 'song'].includes(r.kind);
    const [k, ic] = first ? look(first) : [sound ? 'm' : 'i', r.kind === 'none' ? 'x' : r.kind === 'song' ? 'music' : sound ? 'volume-2' : 'image'];
    const src = r.ref?.own ? inputViewUrl(r.ref.own) : r.ref ? `/api/notion/ref?id=${this.data.id}&page=${r.id}` : '';
    const flags = [r.cut ? ['c', 'Cut'] : null, r.flagged ? ['', 'Flagged'] : null, r.busy ? ['b', 'In the batch'] : r.done ? ['d', 'Done'] : r.result === 'Failed' ? ['c', 'Failed'] : null].filter(Boolean).map(([c, t]) => h(`span.flag${c ? `.${c}` : ''}`, {}, t));
    const busyWriting = !!this.writing && r.on && !!r.needs;
    const text = busyWriting && !r.what ? `${this.data.writerName} is writing this…` : !r.what ? 'No description in Notion' : r.what;
    const warn = r.on && !!r.problem && !busyWriting;
    const chips = r.kind === 'none' ? h('span.ch', {}, h('span.muted', {}, 'Left out')) : h('span.ch', {}, ...r.plan.flatMap((s, i) => { const w = this.flow(s.preset), [c, si] = w ? look(w) : [k, ic]; return [i ? icon('chevron-right') : null, h(`span.cp.k-${c}`, {}, icon(si), shortName(w))]; }));
    const el = h(`div.nr${r.on ? '' : '.off'}${warn ? '.warn' : ''}${this.sideRow === r.id ? '.sel' : ''}`, { dataset: { row: r.id }, onclick: () => this.openRow(r.id) }, ck,
      src ? h('img.pic', { src, alt: '', loading: 'lazy' }) : h(`span.pic.k-${k}`, {}, icon(ic)),
      h('button.m', { type: 'button', 'aria-label': `Change ${r.name}` }, h('b', {}, r.name, ...flags), h(`small${warn ? '.w' : ''}`, {}, warn && r.what ? r.problem : text)),
      h('span.xq', {}, `×${r.count}`),
      warn && !r.what ? h('button.btn.fixb', { type: 'button', dataset: { act: 'write-one' }, onclick: (e) => { e.stopPropagation(); this.#writeMissing([r]); } }, icon('sparkles'), 'Write one') : chips,
      h('span.sz', {}, r.size && (shapeOf(r.size) || secondsOf(r.size)) ? r.size : ''),
      stepper(r.count, (n) => { this.#set(r, { count: n }, { count: n }); el.querySelector('.xq').textContent = `×${n}`; }));
    return el;
  }
  #tickAll(on) {
    const { rows } = this.data;
    for (const r of rows) if (!r.busy && r.kind !== 'none' && r.on !== on) this.#set(r, { on }, { skip: !on });
    this.paintCheck(); if (on) this.#writeMissing();
  }
  #paintFoot() {
    const d = this.data;
    if (!this.foot || this.step !== 'check') return;
    const on = d.rows.filter((r) => r.on), bad = on.filter((r) => r.problem), wrote = new Set(on.map((r) => r.by).filter((b) => b && b !== 'you'));
    const nodesc = bad.filter((r) => !r.what).length;
    const sub = this.writing ? `${d.writerName} is writing descriptions${this.writing.total ? `, ${Math.min(this.writing.done, this.writing.total)} of ${this.writing.total} done` : ''}…`
      : this.writeError ? this.writeError : nodesc ? `${plural(nodesc, 'row')} ${nodesc === 1 ? 'needs' : 'need'} a description` : bad.length ? `${bad[0].name}: ${bad[0].problem}` : wrote.size ? `Descriptions written by ${[...wrote].join(' and ')}` : 'Nothing starts until you tap Start';
    const go = h('button.btn.primary.bs-go', { type: 'button', dataset: { act: 'start' }, disabled: !on.length || !!bad.length || !!this.writing, onclick: () => this.#start(go) });
    const label = () => { go.textContent = localStorage.getItem('batchMode') === 'later' ? `Start at ${clockLabel(localStorage.getItem('batchTime') || '23:30')}` : 'Start now'; };
    const time = timeToggle(label);
    label();
    this.foot.replaceChildren(time.clock, h('span.sum', { role: 'status' }, h('b', {}, `${on.length} of ${plural(d.rows.length, 'row')}, ${plural(runsOf(d.rows), 'run')}`),
      h('small', {}, sub, this.writeError ? h('button.link', { type: 'button', onclick: () => this.#writeMissing() }, ' Try again') : null)), time.el, go);
  }
  async #start(btn) {
    const d = this.data, pages = d.rows.filter((r) => r.on).map((r) => r.id);
    const at = localStorage.getItem('batchMode') === 'later' ? nextClockTime(localStorage.getItem('batchTime') || '23:30') : null;
    btn.disabled = true; btn.textContent = 'Starting…';
    try {
      await this.saving;
      const r = await req('POST', '/start', { id: d.id, pages, at });
      this.touched = null;
      toast(r.joined ? `${plural(r.runs, 'run')} added to the batch that is under way` : at ? `Starts at ${clockLabel(localStorage.getItem('batchTime') || '23:30')}` : 'Started', 5000);
      this.leave(this.onStarted);
    } catch (e) { toast(e.message, 8000); this.#paintFoot(); }
  }
  #editStyle(box) {
    const ta = h('textarea.nl-in', { rows: '3', 'aria-label': 'Style for every picture' }); ta.value = this.data.style;
    const save = async () => { try { this.#take(await req('POST', '/list', { id: this.data.id, style: ta.value })); } catch (e) { return toast(e.message, 6000); } this.paintCheck(); };
    box.replaceChildren(h('span.m', {}, h('small', {}, 'Style for every picture'), ta), h('button.btn.primary', { type: 'button', dataset: { act: 'save-style' }, onclick: save }, 'Save'));
    ta.focus();
  }
  async #pickProject() {
    const to = await this.pickProject?.();
    if (to === undefined) return;
    try { this.#take(await req('POST', '/list', { id: this.data.id, project: to.project || null, folder: to.folder || '' })); } catch (e) { return toast(e.message, 6000); }
    this.paintCheck();
  }

  // ---- one row ----------------------------------------------------------------------------
  openRow(id) {
    const row = this.data.rows.find((r) => r.id === id);
    if (!row || row.busy) return row?.busy && toast('This row is in the batch now');
    this.closeSide();
    this.sideRow = id;
    this.edit = { what: row.what, kind: row.kind, steps: row.plan.map((s) => ({ ...s })), size: row.size, count: row.count, ref: row.ref, was: { steps: JSON.stringify(row.plan), ref: row.ref } };
    this.side = h('aside.nl-side', { role: 'dialog', 'aria-label': row.name });
    this.ov.root.append(this.side); this.ov.root.classList.add('side-open');
    this.body.querySelector(`.nr[data-row="${id}"]`)?.classList.add('sel');
    this.sideLayer = openLayer(() => { this.sideLayer = null; this.closeSide(); }, { panel: this.side, trap: false });
    this.paintSide(row);
  }
  closeSide(quiet) {
    if (!this.side) return;
    closeDropdownIn(this.side); this.side.remove(); this.side = null; this.sideRow = null; this.ov.root.classList.remove('side-open');
    this.body.querySelector('.nr.sel')?.classList.remove('sel');
    const l = this.sideLayer; this.sideLayer = null; if (l && !quiet) l.release(); else l?.release();
  }
  paintSide(row) {
    const e = this.edit, d = this.data, flows = this.workflows();
    closeDropdownIn(this.side);
    const at = this.side.querySelector('.bd')?.scrollTop || 0;
    const again = () => this.paintSide(row);
    const f = (label, ...kids) => h('div.f', {}, h('span.lb', {}, label), ...kids);
    const ta = h('textarea.ta', { rows: '4', 'aria-label': 'What to make', placeholder: 'How it looks or sounds' }); ta.value = e.what; ta.addEventListener('input', () => { e.what = ta.value; });
    const replan = () => { e.steps = stepsFor({ kind: e.kind, ref: e.ref }, flows); };
    const kind = dropdown({ options: [...(e.kind ? [] : [['', 'Pick one']]), ...KINDS.map(([k, l]) => [k, l])], value: e.kind, label: 'Makes', onChange: (v) => { e.kind = v; replan(); again(); } });
    const steps = e.steps.map((s, i) => {
      const w = this.flow(s.preset), [c, ic] = look(w), opts = presetsFor(s.role, flows);
      return h(`div.stp.k-${c}`, {}, h('span.n', {}, String(i + 1)), h('div.b', {}, h('b', {}, icon(ic), s.role === 'more' ? (w?.ai?.output === '3d' ? '3D model from that picture' : 'Change that picture') : STEP_NAMES[s.role],
        s.role === 'more' ? h('button.btn.icon.stx', { type: 'button', 'aria-label': 'Remove this step', onclick: () => { e.steps.splice(i, 1); again(); } }, icon('x')) : null),
      opts.length ? dropdown({ options: opts.map((x) => [x.id, x.label || x.short]), value: s.preset, label: `Preset of step ${i + 1}`, onChange: (v) => { s.preset = v; again(); } }) : h('small', {}, 'No preset for this is installed')));
    });
    const more = e.steps.length && e.steps.length < 6 && goesOn(e.steps, flows) ? presetsFor('more', flows) : [];
    const add = more.length ? h('button.btn.addst', { type: 'button', dataset: { act: 'add-step' }, onclick: () => { e.steps.push({ role: 'more', preset: (more.find((w) => w.ai.output === '3d') || more[0]).id }); again(); } }, icon('plus'), 'Add a step') : null;
    const sound = ['sound', 'song'].includes(e.kind);
    const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => { const x = file.files[0]; if (x) await take(() => this.upload(x)); } });
    const take = async (fn) => { try { e.ref = { own: await fn() }; replan(); if (this.side && this.edit === e) again(); } catch (x) { toast(x.message, 6000); } };
    const refSrc = e.ref?.own ? inputViewUrl(e.ref.own) : e.ref ? `/api/notion/ref?id=${d.id}&page=${row.id}` : '';
    const ref = sound || e.kind === 'none' ? null : f('Reference picture', h('div.rf', {}, refSrc ? h('img', { src: refSrc, alt: 'Reference' }) : null,
      h('button.btn', { type: 'button', dataset: { act: 'ref-change' }, onclick: (ev) => this.menu.open(ev.currentTarget, [{ items: [
        { act: 'device', icon: 'i-image', label: 'From this device', fn: () => file.click() },
        { act: 'files', icon: 'i-folder', label: 'From Files', fn: () => this.fromFiles((img) => take(() => this.takeFile(img))) },
        ...(row.hadRef && !(e.ref && !e.ref.own) ? [{ act: 'list', icon: 'i-list', label: 'The one from Notion', fn: () => { e.ref = { name: 'list' }; replan(); again(); } }] : []),
      ] }]) }, refSrc ? 'Change' : 'Add a picture'),
      refSrc ? h('button.btn', { type: 'button', dataset: { act: 'ref-remove' }, onclick: () => { e.ref = null; replan(); again(); } }, 'Remove') : null, file));
    const size = sound ? f('Length', (() => { const i = h('input.nl-in', { inputmode: 'text', placeholder: 'Normal', 'aria-label': 'Length, like 0:10', value: e.size && secondsOf(e.size) ? clockOf(secondsOf(e.size)) : '' }); i.addEventListener('input', () => { e.size = i.value.trim(); }); return i; })())
      : f('Aspect', dropdown({ options: [['', 'Normal'], ...ASPECT_GRID.map((a) => [a, aspectLabel(a)])], value: shapeOf(e.size) || '', label: 'Aspect', onChange: (v) => { e.size = v ? aspectLabel(v) : ''; } }));
    const back = h('input', { type: 'checkbox', role: 'switch', checked: localStorage.getItem(TO_NOTION) === '1', 'aria-label': 'Save changes to Notion too', onchange: () => localStorage.setItem(TO_NOTION, back.checked ? '1' : '0') });
    this.side.replaceChildren(
      h('div.hd', {}, h('span', {}, row.name), h('button.btn.icon', { type: 'button', 'aria-label': 'Close', dataset: { act: 'close-row' }, onclick: () => this.closeSide() }, icon('x'))),
      h('div.bd', {},
        f('What to make', ta, d.writer && row.notes ? h('details.nl-notes', {}, h('summary', {}, 'Your notes in Notion'), h('p', {}, row.notes)) : null),
        f('Makes', kind), steps.length ? f('Steps', h('div.stps', {}, ...steps, add)) : null, ref,
        e.kind === 'none' ? null : h('div.half', {}, size, f('How many', stepper(e.count, (n) => { e.count = n; }))),
        h('label.nl-sw', {}, h('span', {}, 'Save changes to Notion too', d.writer ? h('small', {}, 'Your notes stay as they are.') : null), slideSwitch(back))),
      h('div.ft', {}, h('button.btn', { type: 'button', dataset: { act: 'skip-row' }, onclick: () => { this.#set(row, { on: !row.on }, { skip: row.on }); this.closeSide(); this.paintCheck(); } }, row.on ? 'Skip this row' : 'Make this row'),
        h('button.btn.primary.go', { type: 'button', dataset: { act: 'row-done' }, onclick: (ev) => this.#saveRow(row, ev.currentTarget, back.checked) }, 'Done')));
    this.side.querySelector('.bd').scrollTop = at;
  }
  async #saveRow(row, btn, toNotion) {
    const e = this.edit, body = { id: this.data.id, page: row.id, toNotion };
    if (e.what.trim() !== row.what) body.what = e.what;
    if (e.kind && e.kind !== row.kind) body.kind = e.kind;
    if (e.count !== row.count) body.count = e.count;
    if (e.size !== row.size) body.size = e.size;
    if (JSON.stringify(e.ref) !== JSON.stringify(e.was.ref)) body.ref = !e.ref ? null : e.ref.own ? { name: e.ref.own } : 'list';
    // only steps the person chose are kept: the others follow the kind and the reference
    if (JSON.stringify(e.steps) !== JSON.stringify(stepsFor({ kind: e.kind, ref: e.ref }, this.workflows())) && JSON.stringify(e.steps) !== e.was.steps) body.steps = e.steps;
    if (Object.keys(body).length === 3) return this.closeSide();
    btn.disabled = true;
    try {
      await this.saving;
      const { list, wrote } = await req('POST', '/row', body);
      this.touched?.delete(row.id); this.#take(list); this.closeSide(); this.paintCheck();
      if (wrote.length) toast(`Saved in Notion too: ${wrote.join(', ')}`);
    } catch (x) { toast(x.message, 6000); btn.disabled = false; }
  }
}
