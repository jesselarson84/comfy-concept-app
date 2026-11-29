// gemma.js - batch 23: the phone side of Gemma (local, free; server/gemma.js).
//   - VariationsSheet: "Vary per picture…" - Gemma's N prompts, one per picture
//     of the batch; edit any of them, then Run N (or Cancel).
//   - ChangeSheet: "Change it…" from a result's ⋮ - say what to change; Gemma
//     rewrites the prompt and the form gets that result's settings + the new prompt.
// Write prompt / Talk prompt on Gemma use the prompt maker (ui/claude.js ClaudeSheet).
import { h } from './dom.js';
import { viewUrl } from '../comfy-client.js';
import { TalkInput } from './claude.js';

/** Gemma's mark: a small four-point sparkle (the app's own icon set). */
export const gemmaIcon = () => h('i.i.i-sparkles.gm-icon', { 'aria-hidden': 'true' });

class Sheet {
  show(el) {
    this.close();
    this.scrim = h('div.sheet-scrim', { onclick: () => this.close() });
    this.el = el;
    this.el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') this.close(); });
    document.body.append(this.scrim, this.el);
  }
  get isOpen() { return !!this.el?.isConnected; }
  close() { this.talk?.session?.cancel?.(); this.scrim?.remove(); this.el?.remove(); this.scrim = this.el = null; }
}

/** open({ prompts, onRun(prompts) }) - one editable box per picture. */
export class VariationsSheet extends Sheet {
  open({ prompts, onRun }) {
    const boxes = prompts.map((p, i) => h('textarea.gm-var', { rows: 3, 'aria-label': `Prompt ${i + 1}`, dataset: { n: String(i + 1) } }, p));
    for (const b of boxes) b.value = b.textContent;
    const run = h('button.btn.primary', { type: 'button', dataset: { act: 'run-variations' }, onclick: () => {
      const list = boxes.map((b) => b.value.trim()).filter(Boolean);
      if (list.length) { this.close(); onRun(list); }
    } }, `Run ${prompts.length}`);
    this.show(h('div.sheet.gm-sheet', { role: 'dialog', 'aria-label': 'Prompt variations' },
      h('div.sheet-title', {}, gemmaIcon(), `${prompts.length} prompts, one per picture`),
      h('p.muted.gm-hint', {}, 'Gemma wrote a different take for each picture of the batch. Change any of them, then Run.'),
      h('div.gm-vars', {}, ...boxes.map((b, i) => h('label.gm-var-row', {}, h('span.gm-n', {}, String(i + 1)), b))),
      h('div.sp-actions', {}, h('button.btn', { type: 'button', dataset: { act: 'cancel' }, onclick: () => this.close() }, 'Cancel'), run)));
  }
}

/** open({ item, onAsk(text) -> reply, onDone(reply) }) - "Change it…" for one result. */
export class ChangeSheet extends Sheet {
  open({ item, onAsk, onDone }) {
    const out = h('div.cl-out', { hidden: true });
    const talk = new TalkInput({ placeholder: 'What should change? e.g. "more moody, less clutter"', onSend: async (text) => {
      talk.busy = true;
      out.hidden = false;
      out.replaceChildren(h('div.cl-wait', {}, gemmaIcon(), h('span', {}, 'Gemma is rewriting the prompt…')));
      try {
        const r = await onAsk(text);
        this.close();
        await onDone(r);
        return;
      } catch (e) { out.replaceChildren(h('div.cl-error', { role: 'alert' }, e.message)); }
      talk.busy = false;
    } });
    this.show(h('div.sheet.claude-sheet.gm-change', { role: 'dialog', 'aria-label': 'Change it' },
      h('div.cl-grab', { 'aria-hidden': 'true' }),
      h('div.cl-sheet-head', {}, h('span.cl-title', {}, gemmaIcon(), 'Change it'), h('span.cl-badge', {}, 'Gemma · free')),
      h('div.cl-attach', {}, h('img', { src: viewUrl(item.image, { thumb: true }), alt: '' }),
        h('span.cl-attach-t', {}, h('b', {}, 'This picture and its prompt'), h('small.muted', {}, String(item.meta?.prompt || '').slice(0, 90)))),
      out, talk.root,
      h('span.cl-hint', {}, 'Gemma looks at the picture and rewrites its prompt. The form gets this picture\'s settings with the new prompt. You press Run.')));
    this.talk = talk;
    setTimeout(() => talk.ta.focus(), 50);
  }
}
