// timeline.js - the tracks under the preview. The playhead stays in the middle and
// the timeline moves under it: swipe to scrub (it keeps rolling and slows down,
// like a rolling ball), pinch to zoom, tap a clip to select it, drag its white
// ends to trim, hold a clip and drag to move it.
import { h } from '../dom.js';
import { layout, transAfter, trim, moveClip } from '../../lib/edit-model.js';
import { keyOf } from './media-store.js';

const ROLL = 650; // ms for the speed to fall to about a third
const HOLD = 320, SLOP = 8, SNAP_PX = 10, CELL = 96, ROW_H = 56;
export const clipName = (c) => String(c.src?.name || '').replace(/\.[a-z0-9]+$/i, '').replace(/_+$/, '');
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const icon = (n) => h(`i.i.i-${n}`, { 'aria-hidden': 'true' });

export class Timeline {
  /**
   * hooks: { time() -> T, onScrub(t), onStop(t), onSelect(id|null), onStart() (a finger is down),
   *          onChange(label) (the doc was changed by a drag), onTrans(index), onText(id) }
   */
  constructor(media, hooks) {
    this.media = media; this.hooks = hooks;
    this.doc = null; this.selected = null; this.pps = 60; this.snap = true;
    this.pointers = new Map(); this.drag = null; this.fling = null;
    this.track = h('div.ed-tracks');
    this.view = h('div.ed-tl-view', {}, this.track, h('div.ed-playhead'));
    this.snapBtn = h('button.ed-mini.on', { type: 'button', title: 'Snap', 'aria-label': 'Snap', 'aria-pressed': 'true', dataset: { act: 'snap' }, onclick: () => { this.snap = !this.snap; this.snapBtn.classList.toggle('on', this.snap); this.snapBtn.setAttribute('aria-pressed', String(this.snap)); } }, icon('magnet'));
    const zoom = (k, name, act, i) => h('button.ed-mini', { type: 'button', title: name, 'aria-label': name, dataset: { act }, onclick: () => this.setZoom(this.pps * k) }, icon(i));
    const label = (name, i) => h(`div.ed-label.${name.toLowerCase()}`, {}, icon(i), h('span', {}, name));
    this.root = h('div.ed-tl', {},
      h('div.ed-tl-side', {}, h('div.ed-tl-zoom', {}, this.snapBtn, zoom(1 / 1.5, 'Zoom out', 'zoom-out', 'zoom-out'), zoom(1.5, 'Zoom in', 'zoom-in', 'zoom-in')), label('Video', 'film'), label('Text', 'type'), label('Music', 'music')),
      this.view);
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
  position(t) { this.track.style.transform = `translate3d(${-t * this.pps}px,0,0)`; }

  // ---------- drawing ----------
  render(doc = this.doc) {
    this.doc = doc;
    if (!doc) return;
    const { starts, total } = layout(doc), pps = this.pps;
    const px = (s) => `${s * pps}px`;
    const step = [0.5, 1, 2, 5, 10, 15, 30, 60].find((s) => s * pps >= 70) || 120;
    const ruler = h('div.ed-ruler');
    for (let t = 0; t <= total + step * 4; t += step) ruler.append(h('span', { style: { left: px(t) } }, step < 1 && t % 1 ? '' : fmt(t)));

    const box = (c, start, len, cls, ...kids) => {
      const sel = c.id === this.selected;
      return h(`div.ed-clip.${cls}${sel ? '.sel' : ''}`, { style: { left: px(start), width: `${Math.max(6, len * pps - 2)}px` }, dataset: { id: c.id } }, ...kids,
        sel ? h('span.ed-handle.l', { dataset: { edge: 'l' } }) : null, sel ? h('span.ed-handle.r', { dataset: { edge: 'r' } }) : null);
    };

    const video = h('div.ed-row.video');
    doc.video.forEach((c, i) => {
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
      const state = m?.state === 'ready' ? '' : m?.state === 'missing' ? ' · missing' : m?.state === 'error' ? ' · failed' : ' · getting ready';
      video.append(box(c, starts[i], c.len, `video${state ? '.busy' : ''}`, strip, h('span.ed-clip-name', {}, `${clipName(c)} · ${c.len.toFixed(1)}s${state}`)));
    });
    doc.video.forEach((c, i) => {
      // no marker on the selected clip's own joins: its trim handles are there
      if (i === doc.video.length - 1 || c.id === this.selected || doc.video[i + 1].id === this.selected) return;
      const tr = transAfter(doc.video, i);
      video.append(h(`button.ed-join${tr ? '.on' : ''}`, { type: 'button', style: { left: px(starts[i + 1] + (tr ? tr.d / 2 : 0)) }, 'aria-label': tr ? 'Change transition' : 'Add transition', dataset: { join: String(i) } }, icon(tr ? 'blend' : 'plus')));
    });

    const text = h('div.ed-row.text', {}, ...doc.text.map((t) => box(t, t.start, t.len, 'text', h('span.ed-clip-name', {}, icon('type'), ' ', t.text))));

    const music = h('div.ed-row.music', {}, ...doc.music.map((c) => {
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
      return box(c, c.start, c.len, 'music', canvas, h('span.ed-clip-name', {}, icon('music'), ' ', clipName(c)));
    }));

    this.track.replaceChildren(ruler, video, text, music);
    this.track.style.width = px(total + 30);
  }

  // ---------- touch ----------
  stopFling() { if (this.fling) { cancelAnimationFrame(this.fling.raf); this.fling = null; return true; } return false; }

  #down(e) {
    if (e.button > 0) return;
    const rolling = this.stopFling(); // a finger on a rolling timeline stops it
    this.view.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, e.clientX);
    this.hooks.onStart();
    clearTimeout(this.settle);
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      clearTimeout(this.drag?.hold);
      this.drag = { mode: 'pinch', span: Math.abs(a - b) || 1, pps: this.pps };
      return;
    }
    const join = e.target.closest('[data-join]');
    const clip = e.target.closest('.ed-clip');
    const edge = e.target.closest('[data-edge]')?.dataset.edge;
    const id = clip?.dataset.id || null;
    this.drag = { mode: 'pan', x: e.clientX, t: this.hooks.time(), id, join: join ? Number(join.dataset.join) : null, moved: false, rolling, trail: [{ x: e.clientX, at: e.timeStamp }] };
    if (edge && id) {
      this.drag = { mode: 'trim', x: e.clientX, id, edge, from: { ...this.#find(id) }, fromStart: this.#startOf(id) };
    } else if (id) {
      this.drag.hold = setTimeout(() => this.#pickUp(id), HOLD);
    }
  }

  #find(id) { return this.doc.video.find((c) => c.id === id) || this.doc.music.find((c) => c.id === id) || this.doc.text.find((c) => c.id === id); }
  #startOf(id) { const i = this.doc.video.findIndex((c) => c.id === id); return i >= 0 ? layout(this.doc).starts[i] : this.#find(id).start; }

  /** Held still on a clip: it comes loose and follows the finger. */
  #pickUp(id) {
    const d = this.drag;
    if (!d || d.mode !== 'pan' || d.moved) return;
    const video = this.doc.video.some((c) => c.id === id);
    this.drag = { mode: 'move', video, id, x: d.x, from: { ...this.#find(id) }, to: null };
    this.selected = id; this.hooks.onSelect(id);
    navigator.vibrate?.(15);
    this.track.querySelector(`[data-id="${id}"]`)?.classList.add('moving');
  }

  /** The nearest edge to snap to (seconds), or t. */
  #snapped(t, skip) {
    if (!this.snap) return t;
    const { starts, total } = layout(this.doc);
    const marks = [0, total, this.hooks.time(), ...starts];
    for (const c of [...this.doc.music, ...this.doc.text]) if (c.id !== skip) marks.push(c.start, c.start + c.len);
    let best = t, gap = SNAP_PX / this.pps;
    for (const m of marks) if (Math.abs(m - t) < gap) { gap = Math.abs(m - t); best = m; }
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
    if (Math.abs(dx) > SLOP) { d.moved = true; clearTimeout(d.hold); }
    if (d.mode === 'pan') {
      if (!d.moved) return;
      d.trail.push({ x: e.clientX, at: e.timeStamp });
      while (d.trail.length > 2 && e.timeStamp - d.trail[0].at > 100) d.trail.shift(); // speed over the last 0.1 s
      const t = this.#clamp(d.t - dt);
      this.hooks.onScrub(t);
      clearTimeout(this.settle);
      this.settle = setTimeout(() => this.hooks.onStop(t), 150); // the finger rests: the real frame
    } else if (d.mode === 'trim') {
      if (!d.moved) return;
      const track = this.doc.video.some((c) => c.id === d.id) ? 'video' : 'other';
      // snap the edge being dragged (the end of a video clip moves; its start stays put)
      const at = d.edge === 'r' ? d.fromStart + d.from.len + dt : d.fromStart + dt;
      const snap = track === 'video' && d.edge === 'l' ? at : this.#snapped(at, d.id);
      trim(this.doc, d.id, d.edge, dt + (snap - at), d.from);
      d.changed = true;
      this.render();
    } else if (d.mode === 'move') {
      if (!d.moved) return;
      const el = this.track.querySelector(`[data-id="${d.id}"]`);
      if (d.video) {
        if (el) el.style.transform = `translateX(${dx}px)`;
        const { starts } = layout(this.doc);
        const i = this.doc.video.findIndex((c) => c.id === d.id);
        const mid = starts[i] + d.from.len / 2 + dt;
        d.to = this.doc.video.filter((c, j) => j !== i && starts[j] + c.len / 2 < mid).length;
      } else {
        const c = this.#find(d.id);
        const raw = Math.max(0, d.from.start + dt);
        const a = this.#snapped(raw, d.id), b = this.#snapped(raw + c.len, d.id) - c.len;
        c.start = Math.max(0, Math.round((a !== raw ? a : b) * 1000) / 1000);
        d.changed = true;
        if (el) el.style.left = `${c.start * this.pps}px`;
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
    const cancelled = e.type === 'pointercancel';
    if (d.mode === 'trim') { if (d.changed) this.hooks.onChange('trim'); return; }
    if (d.mode === 'move') {
      if (d.video && d.to !== null && !cancelled) {
        const i = this.doc.video.findIndex((c) => c.id === d.id);
        if (d.to !== i) { moveClip(this.doc, d.id, d.to); this.hooks.onChange('move'); return; }
      } else if (d.changed) { this.doc.music.sort((a, b) => a.start - b.start); this.doc.text.sort((a, b) => a.start - b.start); this.hooks.onChange('move'); return; }
      this.render(); return;
    }
    if (!d.moved) {
      if (cancelled || d.rolling) return this.hooks.onStop(this.hooks.time());
      if (d.join !== null) return this.hooks.onTrans(d.join);
      if (d.id && d.id === this.selected && this.doc.text.some((t) => t.id === d.id)) return this.hooks.onText(d.id);
      this.selected = d.id; this.render(); this.hooks.onSelect(d.id);
      return;
    }
    // px per ms when the finger left; a finger that rested first gives no roll
    const a = d.trail[0], z = d.trail[d.trail.length - 1];
    const speed = !cancelled && d.trail.length > 1 && e.timeStamp - z.at < 80 ? (z.x - a.x) / Math.max(16, z.at - a.at) : 0;
    if (Math.abs(speed) > 0.15) return this.#roll(-Math.max(-8, Math.min(8, speed)) / this.pps);
    this.hooks.onStop(this.hooks.time());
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
export { ROW_H };
