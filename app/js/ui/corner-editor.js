// corner-editor.js - batch 39: mark the four corners of a surface on a photo (Photo to
// Texture), so the graph can straighten it before the edit (ConceptPerspective).
// CornerSlot is the small block under the picture slot (preview, Mark corners, clear);
// CornerEditor is the full-screen view: the picture fitted to the screen with four dots
// joined by lines. Drag a dot (finger, pen or mouse) to move it; a dot under the finger
// is drawn bigger and a loupe is not needed because the dot sits beside the touch point.
// The value is "x,y;x,y;x,y;x,y" in 0..1 of the picture's width and height.
import { h, toast } from './dom.js';
import { infoButton } from './info-tip.js';
import { infoFor } from '../lib/setting-info.js';
import { Overlay, overlayTop } from './overlay.js';
import { inputViewUrl } from '../comfy-client.js';
import { fitView } from '../lib/mask-paint.js';

const START = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]];
const HIT = 36; // screen px around a dot that picks it up

/** "x,y;..." -> [[x, y] x4] or null. */
export function parseCorners(text) {
  const pts = String(text || '').split(';').filter(Boolean).map((p) => p.split(',').map(Number));
  return pts.length === 4 && pts.every((p) => p.length === 2 && p.every(Number.isFinite)) ? pts : null;
}
export const formatCorners = (pts) => pts.map(([x, y]) => `${Math.min(1, Math.max(0, x)).toFixed(4)},${Math.min(1, Math.max(0, y)).toFixed(4)}`).join(';');

export class CornerEditor {
  constructor() {
    this.ov = new Overlay('corner-editor', 'Corners');
    this.pts = START.map((p) => [...p]);
    this.drag = null;
    const r = this.ov.root;
    this.img = h('img.ce-img', { alt: '', draggable: false });
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('class', 'ce-svg');
    this.poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    this.poly.setAttribute('class', 'ce-poly');
    this.svg.append(this.poly);
    this.dots = [0, 1, 2, 3].map(() => { const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); c.setAttribute('class', 'ce-dot'); this.svg.append(c); return c; });
    this.stage = h('div.ce-stage', {}, this.img, this.svg);
    this.doneBtn = h('button.btn', { type: 'button', dataset: { act: 'done' }, onclick: () => this.done() }, 'Done');
    const reset = h('button.btn', { type: 'button', dataset: { act: 'reset' }, onclick: () => { this.pts = START.map((p) => [...p]); this.draw(); } }, 'Reset');
    r.append(overlayTop('Corners', () => this.ov.close(), reset, this.doneBtn),
      h('div.ce-body', {}, this.stage, h('p.ce-hint', {}, 'Drag the four dots onto the corners of the surface, or of any rectangle on it (a group of whole bricks or tiles).')));
    const s = this.stage;
    s.addEventListener('pointerdown', (e) => this.down(e));
    s.addEventListener('pointermove', (e) => this.move(e));
    s.addEventListener('pointerup', () => this.up());
    s.addEventListener('pointercancel', () => this.up());
    s.addEventListener('contextmenu', (e) => e.preventDefault());
    new ResizeObserver(() => { if (!this.ov.root.hidden) this.fit(); }).observe(s);
  }

  /** Opens for a picture (LoadImage ref) with the current value (or the start square). */
  async open(sourceRef, value, onDone) {
    this.onDone = onDone;
    this.ov.show();
    this.pts = parseCorners(value) || START.map((p) => [...p]);
    if (this.source !== sourceRef) {
      await new Promise((res, rej) => { this.img.onload = res; this.img.onerror = () => rej(new Error('Could not load the picture')); this.img.src = inputViewUrl(sourceRef); })
        .catch((e) => { toast(e.message); this.ov.close(); throw e; });
      this.source = sourceRef; // Batch 42: only after the picture loaded, so a failed load can be retried
    }
    this.w = this.img.naturalWidth; this.h = this.img.naturalHeight;
    this.fit();
  }

  fit() {
    const r = this.stage.getBoundingClientRect();
    if (!this.w || !r.width) return;
    this.view = fitView(this.w, this.h, r.width, r.height, 24);
    const { x, y, scale } = this.view;
    Object.assign(this.img.style, { left: `${x}px`, top: `${y}px`, width: `${this.w * scale}px`, height: `${this.h * scale}px` });
    this.svg.setAttribute('viewBox', `0 0 ${r.width} ${r.height}`);
    this.draw();
  }

  /** Corner i on screen (stage px). */
  screen([u, v]) { const { x, y, scale } = this.view; return [x + u * this.w * scale, y + v * this.h * scale]; }

  draw() {
    if (!this.view) return;
    const s = this.pts.map((p) => this.screen(p));
    this.poly.setAttribute('points', s.map((p) => p.join(',')).join(' '));
    this.dots.forEach((c, i) => { c.setAttribute('cx', s[i][0]); c.setAttribute('cy', s[i][1]); c.setAttribute('r', this.drag?.i === i ? 14 : 10); });
  }

  local(e) { const r = this.stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

  down(e) {
    if (!this.view) return;
    const p = this.local(e);
    let best = -1, bd = HIT;
    this.pts.forEach((q, i) => { const s = this.screen(q); const d = Math.hypot(s[0] - p[0], s[1] - p[1]); if (d < bd) { bd = d; best = i; } });
    if (best < 0) return;
    e.preventDefault();
    this.stage.setPointerCapture?.(e.pointerId);
    const s = this.screen(this.pts[best]);
    this.drag = { i: best, dx: s[0] - p[0], dy: s[1] - p[1] };
    this.draw();
  }

  move(e) {
    if (!this.drag) return;
    const [px, py] = this.local(e);
    const { x, y, scale } = this.view;
    const u = (px + this.drag.dx - x) / (this.w * scale), v = (py + this.drag.dy - y) / (this.h * scale);
    this.pts[this.drag.i] = [Math.min(1, Math.max(0, u)), Math.min(1, Math.max(0, v))];
    this.draw();
  }

  up() { if (this.drag) { this.drag = null; this.draw(); } }

  /** A small picture with the marked shape, for the slot. */
  preview() {
    const pw = 160, ph = Math.max(1, Math.round(160 * this.h / this.w));
    const c = h('canvas'); c.width = pw; c.height = ph;
    const g = c.getContext('2d');
    g.drawImage(this.img, 0, 0, pw, ph);
    g.strokeStyle = '#fd9903'; g.lineWidth = 2; g.beginPath();
    this.pts.forEach(([u, v], i) => (i ? g.lineTo(u * pw, v * ph) : g.moveTo(u * pw, v * ph)));
    g.closePath(); g.stroke();
    return c.toDataURL('image/png');
  }

  done() {
    const [a, b, c, d] = this.pts;
    const area = Math.abs((a[0] * b[1] - b[0] * a[1]) + (b[0] * c[1] - c[0] * b[1]) + (c[0] * d[1] - d[0] * c[1]) + (d[0] * a[1] - a[0] * d[1])) / 2;
    if (area < 0.01) { toast('Spread the dots over the surface'); return; }
    this.onDone?.({ value: formatCorners(this.pts), preview: this.preview() });
    this.ov.close();
  }
}

/** The block under the picture: preview with the marked shape, Mark corners, clear. */
export class CornerSlot {
  constructor(container, onChange) {
    this.container = container; this.onChange = onChange;
    this.editor = null;
    this.spec = null; this.source = undefined; this.value = null; this.preview = null;
  }

  /** spec = preset manifest.corners (or null), source = the picture's LoadImage ref. */
  render(spec, source, info) {
    this.info = info;
    if (source !== this.source && this.source !== undefined) { this.value = null; this.preview = null; } // corners belong to one picture
    this.spec = spec; this.source = source || null;
    this.container.replaceChildren();
    this.container.hidden = !spec;
    if (!spec) return;
    const pv = h('img.ref-preview', { alt: 'corners', hidden: !this.preview });
    if (this.preview) pv.src = this.preview;
    const empty = h('span.ref-empty.ce-empty', { hidden: !!this.preview }, this.value ? 'Corners marked' : 'Optional: for photos taken at an angle');
    this.container.append(h('div.ref-slot.corner-slot', { dataset: { corners: spec.node } },
      h('div.ref-head', {}, h('span.ref-title', {}, h('span', {}, 'Corners'), infoButton('Corners', info || infoFor('corners'))), this.value ? h('button.link', { type: 'button', onclick: () => { this.value = null; this.preview = null; this.render(this.spec, this.source, info); this.onChange?.(); } }, 'clear') : null),
      h('div.ref-body', {}, pv, empty),
      h('div.ref-buttons.one', {}, h('button.btn', { type: 'button', dataset: { act: 'corners' }, disabled: !this.source, onclick: () => this.mark(info) }, 'Mark corners'))));
  }

  /** Corners marked before (a result's, or the form's own put back): call after render() knows its picture. */
  restore(value, preview = null) { this.value = value || null; this.preview = preview; this.render(this.spec, this.source, this.info); this.onChange?.(); }

  async mark(info) {
    if (!this.source) return;
    this.editor = this.editor || new CornerEditor();
    const source = this.source;
    await this.editor.open(source, this.value, (r) => {
      if (this.source !== source) return;
      this.value = r.value; this.preview = r.preview;
      this.render(this.spec, this.source, info);
      this.onChange?.();
    }).catch(() => {});
  }

  apply(workflow) {
    if (!this.spec || !workflow[this.spec.node]) return;
    workflow[this.spec.node].inputs[this.spec.input] = this.value || '';
  }
}
