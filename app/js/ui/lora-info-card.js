// lora-info-card.js - batch 45: the ⓘ on a LoRA (Library row, its page, the + LoRA sheet). Same card as the presets' ⓘ.
import { h } from './dom.js';
import { openInfo } from './info-tip.js';
import { loraInfo } from '../lib/lora-info.js';

/** The card as elements (reuses the preset card's styles). */
export function loraCard(e) {
  const a = loraInfo(e);
  return h('div.about', {}, ...a.sections.map((s) => h('div.about-sec', {}, h('div.about-head', {}, s.head),
    s.link ? h('p', {}, h('a', { href: s.link[1], target: '_blank', rel: 'noopener noreferrer' }, s.link[0])) : h('p', {}, s.text))));
}

/** The ⓘ button. e: a Library entry or { file, family, mine }; name: shown as the card's title. A span inside a row button. */
export function loraInfoButton(e, name) {
  const b = h('span.info-btn.preset-info.lora-info', {
    role: 'button', tabindex: '0', 'aria-label': `About ${name}`, 'aria-expanded': 'false', 'aria-controls': 'info-pop', 'aria-haspopup': 'dialog', dataset: { act: 'lora-info' },
    onclick: (ev) => { ev.preventDefault(); ev.stopPropagation(); openInfo(b, name, loraCard(e)); },
    onkeydown: (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); openInfo(b, name, loraCard(e)); } },
  }, h('i.i.i-info', { 'aria-hidden': 'true' }));
  return b;
}
