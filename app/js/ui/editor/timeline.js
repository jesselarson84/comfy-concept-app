// timeline.js - the tracks under the preview. The playhead stays in the middle and
// the timeline moves under it: swipe to scrub (it keeps rolling and slows down,
// like a rolling ball), pinch to zoom, tap a clip to select it, drag its white
// ends to trim, hold a clip and drag it anywhere, on its row or another one.
// Video rows: the upper one covers the lower. There is always an empty row ready.
import { h } from '../dom.js';
import { layout, transAfter, nextOnTrack, trim, moveClip, freeStart, MAX_TRACKS } from '../../lib/edit-model.js';
import { keyOf } from './media-store.js';

const ROLL = 650; // ms for the speed to fall to about a third
const HOLD = 320, SLOP = 8, SNAP_PX = 10, CELL = 96;
const NARROW = 70; // px: a selected clip narrower than this shows no trim handles
const MINOR = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60];
/** The label step of the ruler (seconds) and the minor tick step (0 = none) for a zoom level. */
export function rulerSteps(pps) {
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60].find((s) => s * pps >= 70) || 120;
  const minor = MINOR.find((m) => m < step && Math.abs(step / m - Math.round(step / m)) < 1e-6 && m * pps >= 10) || 0;
  return { step, minor };
}
export const clipName = (c) => String(c.src?.name || '').replace(/\.[a-z0-9]+$/i, '').replace(/_+$/, '');
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const icon = (n) => h(`i.i.i-${n}`, { 'aria-hidden': 'true' });
/** What a clip's name says while its file cannot be played yet (m: its MediaStore item). */
const stateText = (m) => (m?.state === 'ready' ? '' : m?.state === 'missing' ? ' · missing' : m?.state === 'error' ? ' · failed, tap to retry' : ' · getting ready');

export class Timeline {
  /**
   * hooks: { time() -> T, onScrub(t), onStop(t), onSelect(id|null), onStart() (a finger is down),
   *          onChange(label) (the doc was changed by a drag), onTrans(clip id), onText(id) }
   */
  constructor(media, hooks) {
    this.media = media; this.hooks = hooks;
    this.doc = null; this.selected = null; this.pps = 60; this.snap = true;
    this.pointers = new Map(); this.drag = null; this.fling = null;
    this.over = 0; this.width = 0; // over: px pulled past the start (rubber band)
    this.track = h('div.ed-tracks');
    this.view = h('div.ed-tl-view', {}, this.track, h('div.ed-playhead'));
    this.snapBtn = h('button.ed-mini.on', { type: 'button', title: 'Snap', 'aria-label': 'Snap', 'aria-pressed': 'true', dataset: { act: 'snap' }, onclick: () => { this.snap = !this.snap; this.snapBtn.classList.toggle('on', this.snap); this.snapBtn.setAttribute('aria-pressed', String(this.snap)); } }, icon('magnet'));
    const zoom = (k, name, act, i) => h('button.ed-mini', { type: 'button', title: name, 'aria-label': name, dataset: { act }, onclick: () => this.setZoom(this.pps * k) }, icon(i));
    this.labels = h('div.ed-labels');
    this.root = h('div.ed-tl', {},
      h('div.ed-tl-side', {}, h('div.ed-tl-zoom', {}, this.snapBtn, zoom(1 / 1.5, 'Zoom out', 'zoom-out', 'zoom-out'), zoom(1.5, 'Zoom in', 'zoom-in', 'zoom-in')), this.labels),
      this.view);
    this.playhead = this.view.querySelector('.ed-playhead');
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => { this.width = this.view.clientWidth; this.position(this.hooks.time()); }).observe(this.view);
    this.view.addEventListener('pointerdown', (e) => this.#down(e));
    this.view.addEventListener('pointermove', (e) => this.#move(e));
    this.view.addEventListener('pointerup', (e) => this.#up(e));
    this.view.addEventListener('pointercancel', (e) => this.#up(e));
    this.view.addEventListener('contextmenu', (e) => e.preventDefault());
    this.view.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.ctrlKey) return this.setZoom(this.pps * Math.exp(-e.deltaY / 300));
      this.stopFling();
      const t = this.#clamp(this.hooks.time() + (e.deltaX || e.deltaY) / this.pps);
      this.hooks.onScrub(t);
      clearTimeout(this.wheelT); this.wheelT = setTimeout(() => this.hooks.onStop(t), 150);
    }, { passive: false });
  }

  get total() { return this.doc ? layout(this.doc).total : 0; }
  #clamp(t) { return Math.max(0, Math.min(this.total, t)); }
  setZoom(pps) { this.pps = Math.max(8, Math.min(400, pps)); this.render(); this.position(this.hooks.time()); }
  /**
   * The playhead is in the middle, except near the start: 0:00 rests at the left edge of the
   * rows (so the whole width is used) and the playhead walks in from the edge until it reaches
   * the middle. `over` is the pull past the start; it springs back.
   */
  position(t) {
    const W = this.width || this.view.clientWidth || 0;
    const scroll = Math.max(0, t * this.pps - W / 2);
    this.track.style.transform = `translate3d(${-scroll + this.over}px,0,0)`;
    this.playhead.style.left = `${t * this.pps - scroll + this.over}px`;
  }
  #springBack() {
    cancelAnimationFrame(this.band);
    const from = this.over, at = performance.now();
    if (!from) return;
    const step = (now) => {
      const k = Math.min(1, (now - at) / 260);
      this.over = from * (1 - (1 - (1 - k) ** 3));
      this.position(this.hooks.time());
      if (k < 1 && this.over > 0.5) this.band = requestAnimationFrame(step); else { this.over = 0; this.position(this.hooks.time()); }
    };
    this.band = requestAnimationFrame(step);
  }

  // ---------- drawing ----------
  /** The rows, top to bottom: video (with an empty one above), text, sound (with an empty one below). */
  #rows(doc) {
    const top = (list) => Math.max(-1, ...list.map((c) => c.track));
    const v = doc.video.length ? Math.min(MAX_TRACKS - 1, top(doc.video) + 1) : 0; // an empty edit: one video row
    const m = Math.min(MAX_TRACKS - 1, top(doc.music) + 1);
    const rows = [];
    for (let t = v; t >= 0; t--) rows.push({ kind: 'video', track: t, empty: !doc.video.some((c) => c.track === t) });
    rows.push({ kind: 'text', track: 0, empty: false });
    for (let t = 0; t <= m; t++) rows.push({ kind: 'music', track: t, empty: !doc.music.some((c) => c.track === t) });
    return rows;
  }

  render(doc = this.doc) {
    this.doc = doc;
    if (!doc) return;
    const { total } = layout(doc), pps = this.pps;
    const px = (s) => `${s * pps}px`;
    const { step, minor } = rulerSteps(pps);
    const last = Math.max(total, ...[...doc.music, ...doc.text].map((c) => c.start + c.len));
    const ruler = h('div.ed-ruler');
    if (minor) ruler.style.backgroundSize = `${minor * pps}px 6px`;
    ruler.classList.toggle('ticks', !!minor);
    const count = Math.ceil((last + step * 4) / step);
    for (let i = 0; i <= count; i++) { const t = i * step; ruler.append(h('span', { style: { left: px(t) } }, step < 1 && t % 1 ? '' : fmt(t))); }
    // faint lines at each labelled time, down through the rows
    const grid = h('div.ed-tgrid', { style: { backgroundSize: `${step * pps}px 100%` } });

    const box = (c, cls, ...kids) => {
      const sel = c.id === this.selected;
      // a music or title clip that starts after the picture ends is never seen or heard
      const past = doc.video.length && c.start >= total - 0.01;
      return h(`div.ed-clip.${cls}${sel ? '.sel' : ''}${past ? '.past' : ''}`, { style: { left: px(c.start), width: `${Math.max(14, c.len * pps - 2)}px` }, dataset: { id: c.id } }, ...kids,
        sel && c.len * pps >= NARROW ? h('span.ed-handle.l', { dataset: { edge: 'l' } }) : null, sel && c.len * pps >= NARROW ? h('span.ed-handle.r', { dataset: { edge: 'r' } }) : null);
    };

    const videoBox = (c) => {
      const m = this.media.get(c.src);
      const strip = h('div.ed-strip');
      const width = Math.min(c.len * pps, 12000);
      for (let x = 0; x < width; x += CELL) {
        const cell = h('i', {});
        if (m?.state === 'ready') {
          if (c.kind === 'image') cell.style.cssText = `background-image:url(${m.url});background-size:cover;background-position:center`;
          else {
            const frames = m.strip?.frames || 1, n = Math.max(0, Math.min(frames - 1, Math.floor((c.in + x / pps) * (m.strip?.rate || 2))));
            cell.style.cssText = `background-image:url(${m.stripUrl});background-size:${frames * CELL}px 54px;background-position:${-n * CELL}px 0`;
          }
        }
        strip.append(cell);
      }
      const state = stateText(m);
      return box(c, `video${state ? '.busy' : ''}`, strip, h('span.ed-clip-name', {}, `${clipName(c)} · ${c.len.toFixed(1)}s${state}`));
    };

    const musicBox = (c) => {
      const m = this.media.get(c.src);
      const canvas = h('canvas.ed-wave');
      const w = Math.max(1, Math.min(4000, Math.round(c.len * pps)));
      canvas.width = w; canvas.height = 40;
      if (m?.peaks) {
        const g = canvas.getContext('2d');
        g.fillStyle = '#86e3d1';
        for (let x = 0; x < w; x += 4) {
          const p = m.peaks[Math.floor((c.in + (x / w) * c.len) * 20)] || 0;
          const ht = Math.max(2, (p / 100) * 36 * c.vol);
          g.fillRect(x, 40 - ht, 3, ht);
        }
      }
      const state = stateText(m);
      return box(c, `music${state ? '.busy' : ''}`, canvas, h('span.ed-clip-name', {}, icon('music'), ' ', `${clipName(c)}${state}`));
    };

    /** The + (or the transition) where two clips of a video row touch. */
    const joins = (track) => doc.video.filter((c) => c.track === track).flatMap((c) => {
      const n = nextOnTrack(doc.video, c);
      // no marker on the selected clip's own joins: its trim handles are there
      if (!n || n.start - (c.start + c.len) > 0.02 || c.id === this.selected || n.id === this.selected) return [];
      // beside a narrow clip the button would steal the tap meant for it (the Transitions tool still reaches it)
      if (Math.min(c.len, n.len) * pps < 60) return [];
      const tr = transAfter(doc.video, doc.video.indexOf(c));
      return [h(`button.ed-join${tr ? '.on' : ''}`, { type: 'button', style: { left: px(n.start + (tr ? tr.d / 2 : 0)) }, 'aria-label': tr ? 'Change transition' : 'Add transition', dataset: { join: c.id } }, icon(tr ? 'blend' : 'plus'))];
    });

    const rows = this.#rows(doc);
    const tall = rows.length > 5;
    this.root.classList.toggle('many', tall);
    const rowEl = (r) => {
      const cls = `ed-row.${r.kind}${r.empty ? '.empty' : ''}`;
      const data = { kind: r.kind, track: r.track };
      if (r.kind === 'video') return h(`div.${cls}`, { dataset: data }, ...doc.video.filter((c) => c.track === r.track).map(videoBox), ...joins(r.track));
      if (r.kind === 'music') return h(`div.${cls}`, { dataset: data }, ...doc.music.filter((c) => c.track === r.track).map(musicBox));
      return h(`div.${cls}`, { dataset: data }, ...doc.text.map((t) => box(t, 'text', h('span.ed-clip-name', {}, icon('type'), ' ', t.text))));
    };
    const several = (kind) => rows.filter((r) => r.kind === kind).length > 1;
    this.labels.replaceChildren(...rows.map((r) => {
      const [name, i] = r.kind === 'video' ? [several('video') ? `Video ${r.track + 1}` : 'Video', 'film'] : r.kind === 'music' ? [several('music') ? `Audio ${r.track + 1}` : 'Audio', 'music'] : ['Text', 'type'];
      return h(`div.ed-label.${r.kind}${r.empty ? '.empty' : ''}`, {}, icon(i), h('span', {}, name));
    }));

    const endMark = total ? h('div.ed-end', { style: { left: px(total) } }) : null;
    this.track.replaceChildren(...[ruler, grid, ...rows.map(rowEl), endMark].filter(Boolean));
    this.track.style.width = px(last + 30);
  }

  // ---------- touch ----------
  stopFling() { if (this.fling) { cancelAnimationFrame(this.fling.raf); this.fling = null; return true; } return false; }

  #down(e) {
    if (e.button > 0) return;
    cancelAnimationFrame(this.band); this.over = 0;
    const rolling = this.stopFling(); // a finger on a rolling timeline stops it
    this.view.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, e.clientX);
    this.hooks.onStart();
    clearTimeout(this.settle);
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      clearTimeout(this.drag?.hold);
      const was = this.drag;
      if (was?.mode === 'trim' && was.changed) this.hooks.onChange('trim'); // Batch 42: a second finger must not drop a trim in progress
      // Batch 43: nor a text clip's move (its start is changed as it goes): keep it; a video / audio move was only shown, so put it back
      else if (was?.mode === 'move' && was.kind === 'text' && was.changed) this.hooks.onChange('move');
      else if (was?.mode === 'move') this.render();
      this.drag = { mode: 'pinch', span: Math.abs(a - b) || 1, pps: this.pps };
      return;
    }
    const join = e.target.closest('[data-join]');
    const clip = e.target.closest('.ed-clip');
    const edge = e.target.closest('[data-edge]')?.dataset.edge;
    const id = clip?.dataset.id || null;
    this.drag = { mode: 'pan', x: e.clientX, y: e.clientY, t: this.hooks.time(), id, join: join ? join.dataset.join : null, moved: false, rolling, trail: [{ x: e.clientX, at: e.timeStamp }] };
    if (edge && id) {
      this.drag = { mode: 'trim', x: e.clientX, id, edge, from: { ...this.#find(id) } };
    } else if (id) {
      this.drag.hold = setTimeout(() => this.#pickUp(id), HOLD);
    }
  }

  #find(id) { return this.doc.video.find((c) => c.id === id) || this.doc.music.find((c) => c.id === id) || this.doc.text.find((c) => c.id === id); }
  #kind(id) { return this.doc.video.some((c) => c.id === id) ? 'video' : this.doc.music.some((c) => c.id === id) ? 'music' : 'text'; }

  /** Held still on a clip: it comes loose and follows the finger. */
  #pickUp(id) {
    const d = this.drag;
    if (!d || d.mode !== 'pan' || d.moved) return;
    this.drag = { mode: 'move', kind: this.#kind(id), id, x: d.x, y: d.y, from: { ...this.#find(id) }, to: null };
    this.selected = id; this.hooks.onSelect(id);
    navigator.vibrate?.(15);
    this.track.querySelector(`[data-id="${id}"]`)?.classList.add('moving');
  }

  /** The nearest edge to snap to (seconds), or t. */
  #snapped(t, skip) {
    if (!this.snap) return t;
    const marks = [0, this.hooks.time()];
    for (const c of [...this.doc.video, ...this.doc.music, ...this.doc.text]) if (c.id !== skip) marks.push(c.start, c.start + c.len);
    let best = t, gap = SNAP_PX / this.pps;
    for (const m of marks) if (Math.abs(m - t) < gap) { gap = Math.abs(m - t); best = m; }
    return best;
  }

  /** The row of `kind` under (or nearest to) y. */
  #rowAt(kind, y) {
    let best = null, gap = Infinity;
    for (const el of this.track.querySelectorAll(`.ed-row.${kind}`)) {
      const r = el.getBoundingClientRect(), d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      if (d < gap) { gap = d; best = el; }
    }
    return best;
  }

  #move(e) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.set(e.pointerId, e.clientX);
    const d = this.drag;
    if (!d) return;
    if (d.mode === 'pinch') {
      const [a, b] = [...this.pointers.values()];
      if (b !== undefined) this.setZoom((d.pps * Math.abs(a - b)) / d.span);
      return;
    }
    const dx = e.clientX - d.x, dt = dx / this.pps;
    if (Math.abs(dx) > SLOP || (d.mode === 'move' && Math.abs(e.clientY - d.y) > SLOP)) { d.moved = true; clearTimeout(d.hold); }
    if (d.mode === 'pan') {
      if (!d.moved) return;
      d.trail.push({ x: e.clientX, at: e.timeStamp });
      while (d.trail.length > 2 && e.timeStamp - d.trail[0].at > 100) d.trail.shift(); // speed over the last 0.1 s
      const raw = d.t - dt, t = this.#clamp(raw);
      this.over = raw < 0 ? Math.min(140, -raw * this.pps * 0.45) : 0; // pulling past the start stretches, then springs back
      this.hooks.onScrub(t);
      clearTimeout(this.settle);
      this.settle = setTimeout(() => this.hooks.onStop(t), 150); // the finger rests: the real frame
    } else if (d.mode === 'trim') {
      if (!d.moved) return;
      const at = (d.edge === 'r' ? d.from.start + d.from.len : d.from.start) + dt;
      trim(this.doc, d.id, d.edge, dt + (this.#snapped(at, d.id) - at), d.from);
      d.changed = true;
      this.render();
    } else if (d.mode === 'move') {
      if (!d.moved) return;
      const el = this.track.querySelector(`[data-id="${d.id}"]`);
      const raw = Math.max(0, d.from.start + dt);
      const a = this.#snapped(raw, d.id), b = this.#snapped(raw + d.from.len, d.id) - d.from.len;
      const start = Math.max(0, Math.round((a !== raw ? a : b) * 1000) / 1000);
      if (d.kind === 'text') {
        const c = this.#find(d.id);
        c.start = start;
        d.changed = true;
        if (el) el.style.left = `${start * this.pps}px`;
        return;
      }
      const row = this.#rowAt(d.kind, e.clientY), track = row ? Number(row.dataset.track) : d.from.track;
      // shown where it will land: never on top of another clip
      d.to = { track, start: freeStart(this.doc[d.kind], track, start, d.from.len, d.id) };
      if (el) {
        if (row && el.parentNode !== row) row.append(el);
        el.style.left = `${d.to.start * this.pps}px`;
      }
    }
  }

  #up(e) {
    if (!this.pointers.delete(e.pointerId)) return;
    const d = this.drag;
    if (d?.mode === 'pinch') { if (!this.pointers.size) this.drag = null; return; }
    if (this.pointers.size) return;
    this.drag = null;
    if (!d) return;
    clearTimeout(d.hold); clearTimeout(this.settle);
    if (this.over) this.#springBack();
    const cancelled = e.type === 'pointercancel';
    if (d.mode === 'trim') { if (d.changed) this.hooks.onChange('trim'); return; }
    if (d.mode === 'move') {
      if (d.to && !cancelled) {
        if (moveClip(this.doc, d.id, d.to.track, d.to.start)) return this.hooks.onChange('move');
      } else if (d.changed) return this.hooks.onChange('move');
      this.render(); return;
    }
    if (!d.moved) {
      if (cancelled || d.rolling) return this.hooks.onStop(this.hooks.time());
      if (d.join !== null) { this.#eatClick(); return this.hooks.onTrans(d.join); }
      if (d.id && d.id === this.selected && this.doc.text.some((t) => t.id === d.id)) { this.#eatClick(); return this.hooks.onText(d.id); }
      if (d.id && this.media.get(this.#find(d.id)?.src)?.state === 'error') this.hooks.onRetry?.();
      this.selected = d.id; this.render(); this.hooks.onSelect(d.id);
      this.hooks.onStop(this.hooks.time()); // Batch 42: the settle timer was cleared above: show the real frame after a tap
      return;
    }
    // px per ms when the finger left; a finger that rested first gives no roll
    const a = d.trail[0], z = d.trail[d.trail.length - 1];
    const speed = !cancelled && d.trail.length > 1 && e.timeStamp - z.at < 80 ? (z.x - a.x) / Math.max(16, z.at - a.at) : 0;
    if (Math.abs(speed) > 0.15) return this.#roll(-Math.max(-8, Math.min(8, speed)) / this.pps);
    this.hooks.onStop(this.hooks.time());
  }

  /** A tap that opens a sheet is followed by the browser's own click, which would land
   *  on the sheet that just appeared and shut it (or press something in it). */
  #eatClick() {
    const eat = (e) => { e.stopPropagation(); e.preventDefault(); done(); };
    const done = () => { clearTimeout(timer); window.removeEventListener('click', eat, true); };
    const timer = setTimeout(done, 400);
    window.addEventListener('click', eat, true);
  }

  /** v: seconds of the edit per ms. */
  #roll(v) {
    const f = (this.fling = { v, at: performance.now(), raf: 0 });
    const step = (now) => {
      if (this.fling !== f) return;
      const dt = Math.max(0, Math.min(50, now - f.at));
      f.at = now;
      const keep = Math.exp(-dt / ROLL), from = this.hooks.time();
      const next = from + f.v * ROLL * (1 - keep);
      f.v *= keep;
      const t = this.#clamp(next);
      if (t !== next || Math.abs(f.v) * this.pps < 0.03) { this.fling = null; this.hooks.onStop(t); return; }
      this.hooks.onScrub(t);
      f.raf = requestAnimationFrame(step);
    };
    f.raf = requestAnimationFrame(step);
  }

  /** Sources the timeline shows (so it redraws when they arrive). */
  sources() { return new Set([...this.doc.video, ...this.doc.music].map((c) => keyOf(c.src))); }
}
