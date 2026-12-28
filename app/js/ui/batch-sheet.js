// batch-sheet.js - the batch the PC runs later (server/scheduler.js).
// Batch 12 made it; batch 13 redesigned it (mockups/batch13/item2 + item4):
//   - a status card on top: Ready / Starts at … / Waiting for the PC / Running
//     job 2 of 3 (with a bar);
//   - the jobs as steps on a line (✓ done, running, numbered waiting ones);
//     long-press a waiting one and drag it up or down to reorder;
//     ⋮ on a waiting one: Edit (loads it into the form) and Remove;
//   - the footer: a toggle [▶ Now | 🕐 11:30 PM] beside one blue button whose
//     words follow it ("Start now" / "Start at 11:30 PM"); tapping the time
//     again opens a scroll-wheel clock (hour : minute, AM/PM).
// Jobs run one after another on the PC, each after the previous finished and
// only while the PC is free; a failed job is skipped. The phone can sleep.
import { h, toast, sheetHead, calm } from './dom.js';
import { ActionMenu } from './action-menu.js';
import { openLayer } from './layers.js';
import * as api from '../api.js';
import { viewUrl } from '../comfy-client.js';
import { isOom } from '../lib/memory-options.js';

/** COMFY-631: the steps of a Notion row, in a sentence. */
const STEP_WORDS = { t2i: 'picture', edit: 'picture', d3: '3D model', seamless: 'seamless', maps: 'maps', sound: 'sound effect', song: 'song', more: 'next step' };

const timeOf = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** "23:30" -> the next time it is 23:30 (today, else tomorrow), in ms. */
export function nextClockTime(hhmm, now = new Date()) {
  const [hh, mm] = String(hhmm || '').split(':').map(Number);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  const t = new Date(now); t.setHours(hh, mm, 0, 0);
  if (t.getTime() <= now.getTime()) t.setDate(t.getDate() + 1);
  return t.getTime();
}

/** "23:30" -> "11:30 PM". */
export function clockLabel(hhmm) {
  const [hh, mm] = String(hhmm || '').split(':').map(Number);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return '';
  return `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`;
}

const statusOf = (jobs) => ['running', 'waiting', 'failed'].find((s) => jobs.some((j) => j.status === s)) || 'done';
/** Jobs -> rows: one row per "Save to batch" (its Batch count of jobs share a group), in order. */
export function rowsOf(jobs) {
  const rows = [];
  for (const j of jobs) {
    const last = rows.at(-1);
    // COMFY-631: a row of a Notion list is one line, whatever its steps are doing
    if (j.notion) {
      const mine = rows.find((r) => r.notion && r.group === j.group);
      if (mine) { mine.jobs.push(j); mine.status = statusOf(mine.jobs); } else rows.push({ group: j.group, status: j.status, jobs: [j], notion: j.notion });
      continue;
    }
    if (last && j.group && last.group === j.group && last.status === j.status) last.jobs.push(j);
    else rows.push({ group: j.group, status: j.status, jobs: [j] });
  }
  return rows;
}

/** New job order after moving waiting row `from` to waiting position `to`. */
export function reorderIds(waitingRows, from, to) {
  const order = [...waitingRows];
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);
  return order.flatMap((r) => r.jobs.filter((j) => !['running', 'done', 'failed'].includes(j.status)).map((j) => j.id));
}

const ITEM = 34; // wheel row height (px)

/** One scroll-wheel column. values: [{ v, label }]. */
function wheel(values, selected, onPick, cls = '') {
  const col = h(`div.bs-wheel${cls}`, { role: 'listbox' }, h('div.bs-wpad'), ...values.map((x) => h('div.bs-witem', { dataset: { v: x.v } }, x.label)), h('div.bs-wpad'));
  let t = null;
  const mark = () => {
    const i = Math.max(0, Math.min(values.length - 1, Math.round(col.scrollTop / ITEM)));
    col.querySelectorAll('.bs-witem').forEach((el, k) => el.classList.toggle('on', k === i));
    return i;
  };
  col.addEventListener('scroll', () => { mark(); clearTimeout(t); t = setTimeout(() => onPick(values[mark()].v), 140); }, { passive: true });
  // a tap on a row scrolls it to the middle
  col.addEventListener('click', (e) => { const it = e.target.closest('.bs-witem'); if (!it) return; const k = [...col.querySelectorAll('.bs-witem')].indexOf(it); col.scrollTo({ top: k * ITEM, behavior: calm() ? 'auto' : 'smooth' }); });
  requestAnimationFrame(() => { col.scrollTop = Math.max(0, values.findIndex((x) => x.v === selected)) * ITEM; mark(); });
  return col;
}

/** The scroll-wheel clock. time: "23:30"; onChange("22:15") while it turns. */
function clockWheels(time, onChange) {
  const [hh, mm] = time.split(':').map(Number);
  let cur = [hh, mm];
  const note = h('div.bs-clock-note');
  const paint = () => { const at = nextClockTime(cur.join(':')); note.textContent = at && new Date(at).toDateString() !== new Date().toDateString() ? 'Tomorrow' : 'Today'; };
  const set = (H, M) => { cur = [H, M]; paint(); onChange(`${String(H).padStart(2, '0')}:${String(M).padStart(2, '0')}`); };
  const hours = Array.from({ length: 12 }, (_, i) => ({ v: i + 1, label: String(i + 1) }));
  const mins = Array.from({ length: 60 }, (_, i) => ({ v: i, label: String(i).padStart(2, '0') }));
  const to24 = (h1, a) => (h1 % 12) + (a === 'PM' ? 12 : 0);
  paint();
  return [h('div.bs-clock-cols', {},
    wheel(hours, ((hh + 11) % 12) + 1, (v) => set(to24(v, cur[0] < 12 ? 'AM' : 'PM'), cur[1])),
    h('div.bs-colon', {}, ':'),
    wheel(mins, mm, (v) => set(cur[0], v)),
    wheel([{ v: 'AM', label: 'AM' }, { v: 'PM', label: 'PM' }], hh < 12 ? 'AM' : 'PM', (v) => set(to24(((cur[0] + 11) % 12) + 1, v), cur[1]), '.ap')), note];
}

const batchMode = () => (localStorage.getItem('batchMode') === 'later' ? 'later' : 'now');
const batchTime = () => localStorage.getItem('batchTime') || '23:30';
/**
 * [▶ Now | 🕐 11:30 PM], remembered on this device; tapping the time again opens the clock.
 * -> { el, clock } to put on the page. onChange(open) after every pick.
 */
export function timeToggle(onChange, { open = false } = {}) {
  let picking = open;
  const clock = h('div.bs-clock');
  const label = h('span');
  const b = (mode, icon, ...kids) => h('button', { type: 'button', dataset: { mode }, 'aria-label': mode === 'later' ? 'Start later' : undefined, onclick: () => {
    picking = mode === 'later' && (batchMode() === 'later' ? !picking : false); // tap the time again: the clock
    localStorage.setItem('batchMode', mode); paint(); onChange?.(picking);
  } }, h(`i.i.${icon}`), ...kids);
  const el = h('div.bs-tg', { role: 'group', 'aria-label': 'When' }, b('now', 'i-play', 'Now'), b('later', 'i-clock', label));
  const paint = () => {
    label.textContent = clockLabel(batchTime());
    for (const x of el.children) x.classList.toggle('on', x.dataset.mode === batchMode());
    clock.hidden = !picking;
    if (picking && !clock.firstChild) clock.append(...clockWheels(batchTime(), (t) => { localStorage.setItem('batchTime', t); label.textContent = clockLabel(t); onChange?.(true); }));
    if (!picking) clock.replaceChildren();
  };
  paint();
  return { el, clock };
}

export class BatchSheet {
  /** onEdit({ ids, jobs, index, label }) - ⋮ Edit on a waiting row. */
  constructor({ button, badge, onEdit, onNotion, onRetry }) {
    this.button = button; this.badge = badge; this.onEdit = onEdit;
    this.onNotion = onNotion; this.onRetry = onRetry; // COMFY-631: From Notion; Try again on a failed row (run, page)
    this.menu = new ActionMenu();
    button.addEventListener('click', () => this.open());
    this.refresh();
    // every 15 s; not while the clock is open (a repaint would rebuild the wheels under the finger)
    setInterval(() => { if (!document.hidden) this.refresh({ repaint: !this.picking }); }, 15000);
  }

  /** Repaint the button's count (waiting + running rows - one per Save; 0 when empty). */
  async refresh({ repaint = true } = {}) {
    try { this.data = await api.getSchedule(); } catch { return; }
    const n = rowsOf(this.data.jobs).filter((r) => r.status === 'waiting' || r.status === 'running').length;
    this.badge.textContent = String(n);
    // Batch 19: no batches = the button is greyed out and the "0" badge is gone.
    this.badge.hidden = n === 0;
    this.button.classList.toggle('has-jobs', n > 0);
    this.button.classList.toggle('no-jobs', n === 0);
    this.button.classList.toggle('is-running', this.data.state === 'running');
    if (this.el && !this.drag && repaint) this.paint();
  }

  async add(jobs) {
    try { this.data = await api.addToSchedule(jobs); } catch (e) { toast(e.message, 6000); return false; }
    await this.refresh();
    const n = this.data.jobs.filter((j) => j.status === 'waiting').length;
    toast(`Saved to batch (${n} waiting)`);
    return true;
  }

  /** Batch 13: Edit -> the row's jobs replaced in place. Throws when the job already started. */
  async replace(ids, jobs) {
    this.data = await api.replaceScheduled(ids, jobs);
    await this.refresh();
  }

  open() {
    this.close();
    this.scrim = h('div.sheet-scrim', { onclick: () => this.close() });
    this.body = h('div.bs-body');
    this.el = h('div.sheet.batch-sheet', { role: 'dialog', 'aria-label': 'Batch' },
      sheetHead('Batch', () => this.close()), this.body);
    document.body.append(this.scrim, this.el);
    this.layer = openLayer(() => this.close(), { panel: this.el });
    this.picking = false;
    this.paint();
    this.refresh();
  }

  close() { this.menu.close(); this.scrim?.remove(); this.el?.remove(); this.scrim = this.el = null; this.drag = null; const l = this.layer; this.layer = null; l?.release(); }

  async act(fn) { try { this.data = await fn(); } catch (e) { toast(e.message, 6000); } await this.refresh(); }

  #status(d, rows) {
    const jobs = d.jobs, waiting = jobs.filter((j) => j.status === 'waiting');
    const finished = jobs.filter((j) => j.status === 'done' || j.status === 'failed').length;
    const failed = jobs.filter((j) => j.status === 'failed').length;
    const count = h('span.muted.small', {}, `${rows.length} ${rows.length === 1 ? 'job' : 'jobs'}${jobs.length !== rows.length ? ` · ${jobs.length} runs` : ''}`);
    if (!jobs.length) return null;
    if (d.state === 'running') {
      const k = finished + 1;
      return h('div.bs-card', {}, h('div.bs-card-top', {}, h('span.bs-dot.run'), h('b', {}, `Running job ${k} of ${jobs.length}`), h('span.spacer'), finished ? h('span.muted.small', {}, failed ? `${finished - failed} done, ${failed} failed` : `${finished} done`) : null),
        h('span.bs-bar', {}, h('i', { style: { width: `${Math.round((finished / jobs.length) * 100)}%` } })));
    }
    if (d.state === 'scheduled') return h('div.bs-card', {}, h('div.bs-card-top', {}, h('span.bs-dot.wait'), h('b', {}, `Starts at ${timeOf(d.start.at)}`), h('span.spacer'), count));
    if (d.state === 'waiting') return h('div.bs-card', {}, h('div.bs-card-top', {}, h('span.bs-dot.wait'), h('b', {}, 'Waiting for the PC'), h('span.spacer'), count),
      h('div.muted.small', {}, d.waitReason ? `${d.waitReason[0].toUpperCase()}${d.waitReason.slice(1)}. It starts by itself when the PC is free.` : 'It starts by itself when the PC is free.'));
    if (waiting.length) return h('div.bs-card', {}, h('div.bs-card-top', {}, h('span.bs-dot'), h('b', {}, 'Ready'), h('span.spacer'), count));
    return h('div.bs-card', {}, h('div.bs-card-top', {}, h('span.bs-dot'), h('b', {}, failed ? 'Finished' : 'All done'), h('span.spacer'), failed ? h('span.muted.small', {}, `${finished - failed} done, ${failed} failed`) : count));
  }

  #step(row, waitingRows) {
    if (row.notion) return this.#notionStep(row, waitingRows);
    const j = row.jobs[0];
    const wi = waitingRows.indexOf(row);
    const label = `${j.label}${row.jobs.length > 1 ? ` × ${row.jobs.length}` : ''}`;
    const errors = [...new Set(row.jobs.map((x) => x.error).filter(Boolean))];
    const prompt = j.meta?.prompt ? String(j.meta.prompt).replace(/\s+/g, ' ').slice(0, 90) : '';
    const sub = row.status === 'running' ? 'Running…'
      : row.status === 'done' ? `Done · in Files`
        : row.status === 'failed' ? ['Skipped', ...errors].join(' · ') : prompt || 'Waiting';
    const node = row.status === 'done' ? h('span.bs-node.ok', {}, h('i.i.i-check'))
      : row.status === 'failed' ? h('span.bs-node.fail', {}, h('i.i.i-x'))
        : row.status === 'running' ? h('span.bs-node.run', {}, h('span.pc-spin'))
          : h('span.bs-node', {}, String(wi + 1));
    const ids = row.jobs.map((x) => x.id);
    // (a kid device cannot edit or remove another device's job: the PC refuses it)
    const more = row.status === 'waiting' && !row.jobs.some((x) => x.other) ? h('button.icon-btn.bs-more', { type: 'button', 'aria-label': 'More', title: 'More', dataset: { act: 'more' }, onclick: (e) => {
      e.stopPropagation();
      this.menu.open(e.currentTarget, [{ items: [
        { act: 'edit', icon: 'i-pencil', label: 'Edit', fn: () => { this.close(); this.onEdit?.({ ids, jobs: row.jobs, index: wi, label }); } },
        { act: 'remove', icon: 'i-trash-2', label: 'Remove', danger: true, fn: () => this.#remove(ids) },
      ] }]);
    } }, h('i.i.i-more-vertical')) : h('span');
    const el = h(`div.bs-step.${row.status}`, { dataset: { job: j.id, row: wi >= 0 ? String(wi) : '' } },
      node, h('span.bs-t', {}, h('span.bs-label', {}, label), h('span.bs-sub', {}, sub)), more);
    if (row.status === 'waiting') this.#draggable(el, wi, waitingRows);
    return el;
  }

  /** COMFY-631: one row of a Notion list: what it is making, what came out, or what went wrong. */
  #notionStep(row, waitingRows) {
    const jobs = row.jobs, n = row.notion, wi = waitingRows.indexOf(row), run = jobs.find((j) => j.status === 'running');
    const steps = [...new Map(jobs.map((j) => [j.notion.step, j.notion])).values()].sort((a, b) => a.step - b.step);
    const words = (list, last = ' and ') => list.map((x) => STEP_WORDS[x.role] || 'next step').join('|').replace(/\|([^|]*)$/, `${last}$1`).replaceAll('|', ', ');
    const bad = jobs.filter((j) => j.status === 'failed' && !j.skipped), cap = (t) => t[0].toUpperCase() + t.slice(1);
    const sub = run ? `Making ${run.notion.copies > 1 ? `${STEP_WORDS[run.notion.role] || 'step'} ${run.notion.copy} of ${run.notion.copies}` : `the ${STEP_WORDS[run.notion.role] || 'next step'}`}`
      : row.status === 'waiting' ? cap(steps.map((x) => STEP_WORDS[x.role] || 'next step').join(', then '))
        : row.status === 'done' ? `Done · ${words(steps)} in Files`
          : `${cap(STEP_WORDS[bad[0]?.notion.role] || 'one step')} failed: ${isOom(bad[0]?.error) ? 'the graphics card was full' : String(bad[0]?.error || 'it could not be made').replace(/\.$/, '')}`;
    const node = row.status === 'done' ? h('span.bs-node.ok', {}, h('i.i.i-check')) : row.status === 'failed' ? h('span.bs-node.fail', {}, h('i.i.i-x')) : run ? h('span.bs-node.run', {}, h('span.pc-spin')) : h('span.bs-node', {}, String(wi + 1));
    const last = jobs.filter((j) => j.status === 'done').filter((j) => j.notion.copy === jobs.findLast((x) => x.status === 'done').notion.copy);
    const kind = (j) => ({ d3: ['3', 'box'], sound: ['m', 'volume-2'], song: ['m', 'music'] }[j.notion.role] || (j.meta?.output === '3d' ? ['3', 'box'] : ['i', 'image']));
    const pics = last.length ? h('span.rs', {}, ...last.slice(-2).map((j) => { const [k, i] = kind(j); return j.out ? h('img', { src: viewUrl(j.out, { thumb: true }), alt: '', loading: 'lazy' }) : h(`span.g3.k-${k}`, {}, h(`i.i.i-${i}`)); })) : null;
    const more = row.status === 'waiting' ? h('button.icon-btn.bs-more', { type: 'button', 'aria-label': 'Remove', title: 'Remove', dataset: { act: 'remove' }, onclick: () => this.#remove(jobs.filter((j) => j.status === 'waiting' && !j.from).concat(jobs.filter((j) => j.status === 'waiting' && j.from && !jobs.some((x) => x.id === j.from.job && x.status === 'waiting'))).map((j) => j.id)) }, h('i.i.i-x')) : null;
    const again = row.status === 'failed' ? h('button.btn.re', { type: 'button', dataset: { act: 'try-again' }, onclick: () => this.act(() => this.onRetry(n.run, n.page)) }, h('i.i.i-rotate-cw'), 'Try again') : null;
    const el = h(`div.bs-step.nrun.${row.status}`, { dataset: { job: jobs[0].id, row: wi >= 0 ? String(wi) : '' } }, node,
      h('span.bs-t', {}, h('span.bs-label', {}, `${n.row}${n.copies > 1 ? ` × ${n.copies}` : ''}`), h('span.bs-sub', {}, sub)), h('span.rs', {}, pics, again || more));
    if (row.status === 'waiting') this.#draggable(el, wi, waitingRows);
    return el;
  }
  #notionHead(n) { return h('div.bs-src', {}, h('span.nmark.s', { 'aria-hidden': 'true' }, 'N'), h('b', {}, n.title), n.url ? h('a', { href: n.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open in Notion') : null); }

  /**
   * Batch 36: Qwen's variants saved for tonight sit under one header
   * ("✨ Qwen variants of "…" · 2 pictures each"); after 5 rows, "+ N more variants".
   */
  #withSets(rows, step) {
    const out = []; let i = 0;
    this.openSets ||= new Set();
    const lists = new Set(rows.map((r) => r.notion?.run));
    while (i < rows.length) {
      if (rows[i].notion && lists.size > 1 && rows[i].notion.run !== rows[i - 1]?.notion?.run) out.push(this.#notionHead(rows[i].notion));
      const set = rows[i].jobs[0].meta?.variantSet;
      if (!set?.id) { out.push(step(rows[i++])); continue; }
      const mine = [];
      while (i < rows.length && rows[i].jobs[0].meta?.variantSet?.id === set.id) mine.push(rows[i++]);
      const idea = String(set.idea || '').replace(/\s+/g, ' ').slice(0, 60);
      out.push(h('div.bs-vset', { dataset: { set: set.id } }, h('i.i.i-sparkles.gm-icon', { 'aria-hidden': 'true' }),
        h('span', {}, `Qwen variants of "${idea}"`, h('span.muted', {}, ` · ${set.each || 1} ${(set.each || 1) === 1 ? 'picture' : 'pictures'} each`))));
      const open = this.openSets.has(set.id) || mine.length <= 6;
      for (const r of open ? mine : mine.slice(0, 5)) out.push(step(r));
      if (!open) out.push(h('button.link.bs-vmore', { type: 'button', dataset: { act: 'more-variants' }, onclick: () => { this.openSets.add(set.id); this.paint(); } }, `+ ${mine.length - 5} more variants`));
    }
    return out;
  }

  async #remove(ids) {
    for (const id of ids) { try { this.data = await api.removeScheduled(id); } catch (e) { toast(e.message, 6000); break; } }
    await this.refresh();
  }

  /** Long-press a waiting step, then drag it up or down; the others slide out of the way. */
  #draggable(el, index, waitingRows) {
    let timer = null, startY = 0, startX = 0;
    const begin = (x, y) => {
      startX = x; startY = y;
      clearTimeout(timer);
      timer = setTimeout(() => this.#lift(el, index, waitingRows, startY), 350);
    };
    const move = (x, y, e) => {
      if (this.drag?.el === el) { e.preventDefault(); this.#dragTo(y); return; }
      if (Math.abs(y - startY) > 8 || Math.abs(x - startX) > 8) clearTimeout(timer);
    };
    const end = () => { clearTimeout(timer); if (this.drag?.el === el) this.#drop(); };
    el.addEventListener('touchstart', (e) => { if (e.target.closest('.bs-more')) return; begin(e.touches[0].clientX, e.touches[0].clientY); }, { passive: true });
    el.addEventListener('touchmove', (e) => move(e.touches[0].clientX, e.touches[0].clientY, e), { passive: false });
    el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
    el.addEventListener('mousedown', (e) => {
      if (e.button || e.target.closest('.bs-more')) return;
      begin(e.clientX, e.clientY);
      const mm = (ev) => move(ev.clientX, ev.clientY, ev);
      const mu = () => { document.removeEventListener('mousemove', mm); document.removeEventListener('mouseup', mu); end(); };
      document.addEventListener('mousemove', mm); document.addEventListener('mouseup', mu);
    });
    el.addEventListener('contextmenu', (e) => { if (this.drag) e.preventDefault(); });
  }

  #lift(el, index, waitingRows, y) {
    const els = [...this.body.querySelectorAll('.bs-step.waiting')];
    // Batch 43: a collapsed variant set hides rows, so the place on screen is not the place in the list.
    index = els.indexOf(el);
    if (index < 0) return;
    const rects = els.map((x) => x.getBoundingClientRect());
    this.drag = { el, index, to: index, startY: y, els, rects, waitingRows, h: rects[index].height + 2 };
    el.classList.add('lifted');
    this.body.classList.add('dragging');
    navigator.vibrate?.(12);
  }

  #dragTo(y) {
    const d = this.drag; const dy = y - d.startY;
    d.el.style.transform = `translateY(${dy}px) scale(1.02)`;
    const mid = d.rects[d.index].top + d.rects[d.index].height / 2 + dy;
    let to = d.index;
    while (to > 0 && mid < d.rects[to - 1].top + d.rects[to - 1].height / 2) to--;
    while (to < d.rects.length - 1 && mid > d.rects[to + 1].top + d.rects[to + 1].height / 2) to++;
    d.to = to;
    d.els.forEach((x, k) => {
      if (x === d.el) return;
      const shift = d.index < to && k > d.index && k <= to ? -d.h : d.index > to && k >= to && k < d.index ? d.h : 0;
      x.style.transform = shift ? `translateY(${shift}px)` : '';
    });
  }

  async #drop() {
    const d = this.drag; this.drag = null;
    this.body.classList.remove('dragging');
    d.el.classList.remove('lifted');
    if (d.to === d.index) { d.els.forEach((x) => { x.style.transform = ''; }); return; }
    // Batch 43: the rows' real places in the waiting list (data-row), not their places on screen.
    const from = Number(d.els[d.index].dataset.row), to = Number(d.els[d.to].dataset.row);
    if (!Number.isInteger(from) || !Number.isInteger(to) || d.els[d.index].dataset.row === '' || d.els[d.to].dataset.row === '') { d.els.forEach((x) => { x.style.transform = ''; }); return; }
    await this.act(() => api.orderSchedule(reorderIds(d.waitingRows, from, to)));
  }

  paint() {
    const d = this.data;
    if (!d) { this.body.replaceChildren(h('p.muted', {}, 'Loading…')); return; }
    const rows = rowsOf(d.jobs);
    const waitingRows = rows.filter((r) => r.status === 'waiting');
    const started = d.state !== 'idle';
    const list = rows.length ? h('div.bs-tl', {}, ...this.#withSets(rows, (r) => this.#step(r, waitingRows)))
      : h('p.muted.bs-empty', {}, 'Nothing saved yet. Set up a job on the form and tap + next to Run.');
    let foot = null;
    if (waitingRows.length && !started) {
      const go = h('button.btn.primary.bs-go', { type: 'button', dataset: { act: 'start' }, onclick: () => {
        if (batchMode() === 'now') return this.act(() => api.startSchedule(null));
        const at = nextClockTime(batchTime());
        if (!at) return toast('Pick a time');
        this.picking = false;
        this.act(() => api.startSchedule(at)).then(() => toast(`Batch starts at ${timeOf(at)}`));
      } });
      const label = () => { go.textContent = batchMode() === 'now' ? 'Start now' : `Start at ${clockLabel(batchTime())}`; };
      const time = timeToggle((open) => { this.picking = open; label(); }, { open: this.picking });
      label();
      foot = h('div.bs-foot', {}, time.clock, h('div.bs-startrow', {}, time.el, go));
    } else if (started) {
      foot = h('div.bs-foot', {}, h('button.btn.bs-stop', { type: 'button', dataset: { act: 'stop' }, onclick: () => this.act(() => api.stopSchedule()) },
        h('i.i.i-square'), d.state === 'running' ? 'Stop after this job' : 'Cancel start'));
    }
    const one = rows.length && rows.every((r) => r.notion && r.notion.run === rows[0].notion.run) ? rows[0].notion : null;
    this.body.replaceChildren(...[
      one ? this.#notionHead(one) : null,
      this.#status(d, rows),
      list,
      d.jobs.some((j) => j.status === 'done' || j.status === 'failed') ? h('button.link.bs-clear', { type: 'button', onclick: () => this.act(() => api.clearSchedule()) }, 'Clear finished') : null,
      foot,
      rows.length ? h('p.muted.bs-hint', {}, 'Runs one job at a time, only while the PC is free. Long-press a job to move it.') : null,
      this.onNotion && !api.kidDevice() ? h('button.bs-notion', { type: 'button', dataset: { act: 'from-notion' }, onclick: () => { this.close(); this.onNotion(); } }, h('span.nmark', { 'aria-hidden': 'true' }, 'N'), h('span.t', {}, h('b', {}, 'From Notion'), h('small', {}, 'Fill the batch from a list in your Notion')), h('i.i.i-chevron-right')) : null,
    ].filter(Boolean));
  }
}
