// aspect-picker.js - the editor's frame shape menu, like the Create page's aspect
// picker: a preview box of the shape with its size on top, then a grid of ratio
// buttons; the quality (720p / 1080p) sits under it. Only a real tap changes a choice.
import { h } from '../dom.js';
import { ASPECTS, RESOLUTIONS, frameSize } from '../../lib/edit-model.js';
import { realTap } from '../../lib/real-tap.js';

/** onPick({ aspect?, res? }) is called for each change; get() -> { aspect, res }. */
export function aspectPicker(get, onPick) {
  const shape = h('i.ar-preview'), name = h('b'), size = h('span.muted');
  const show = () => {
    const { aspect, res } = get();
    const [rw, rh] = ASPECTS[aspect] || ASPECTS['16:9'], k = 64 / Math.max(rw, rh);
    shape.style.width = `${Math.round(rw * k)}px`; shape.style.height = `${Math.round(rh * k)}px`;
    name.textContent = aspect;
    const [w, ht] = frameSize({ aspect, res });
    size.textContent = `${w} × ${ht}`;
  };
  const grid = h('div.ar-grid.ed-ar-grid', { role: 'radiogroup', 'aria-label': 'Aspect ratio' }, ...Object.keys(ASPECTS).map((a) => h('button.ar-opt', { type: 'button', role: 'radio', 'aria-checked': String(a === get().aspect), dataset: { aspect: a }, ...realTap(() => { onPick({ aspect: a }); sync(); }) }, a)));
  const quality = h('div.ar-grid.ed-ar-grid.ed-ar-res', { role: 'radiogroup', 'aria-label': 'Quality' }, ...RESOLUTIONS.map((r) => h('button.ar-opt', { type: 'button', role: 'radio', 'aria-checked': String(r === get().res), dataset: { res: String(r) }, ...realTap(() => { onPick({ res: r }); sync(); }) }, `${r}p`)));
  function sync() {
    const { aspect, res } = get();
    for (const b of grid.children) b.setAttribute('aria-checked', String(b.dataset.aspect === aspect));
    for (const b of quality.children) b.setAttribute('aria-checked', String(Number(b.dataset.res) === res));
    show();
  }
  show();
  return [h('div.ar-head', {}, h('div.ar-box', {}, shape), h('div.ar-info', {}, name, size)), grid, h('div.hsec', {}, 'Quality'), quality];
}
