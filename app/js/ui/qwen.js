// qwen.js - the phone side of Qwen 4 (local, free; server/qwen.js). Batch 36: it replaced
// Gemma (batch 23) as the app's behind-the-scenes AI; Claude stays for the chat.
//   - VariationsSheet: "Vary per picture…" - Qwen's prompt variants (2-48) with a
//     Variants count and Pictures each; edit any of them, then Run now or Tonight
//     (Tonight adds them to the Batch as one set that starts at 11:30 PM).
//   - ChangeSheet: "Change it…" from a result's ⋮ - say what to change; Qwen
//     rewrites the prompt and the form gets that result's settings + the new prompt.
//   - BestTakeSheet: "Pick best take" for video - Qwen's Motion / Prompt / Quality per
//     take, a note each, Re-roll the worst and Keep best only.
//   - clipSheet(): a grid of frames across a whole video (one JPEG) for Qwen to watch.
// Write prompt / Talk prompt use the prompt maker (ui/claude.js ClaudeSheet).
import { h } from './dom.js';
import { viewUrl } from '../comfy-client.js';
import { TalkInput } from './claude.js';
import { openLayer } from './layers.js';

/** Qwen's mark: a small four-point sparkle (the app's own icon set). */
export const qwenIcon = () => h('i.i.i-sparkles.gm-icon', { 'aria-hidden': 'true' });

class Sheet {
  show(el) {
    this.close();
    this.scrim = h('div.sheet-scrim', { onclick: () => this.close() });
    this.el = el;
    this.el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') this.close(); });
    document.body.append(this.scrim, this.el);
    this.layer = openLayer(() => this.close());
  }
  get isOpen() { return !!this.el?.isConnected; }
  close() { this.talk?.session?.cancel?.(); this.scrim?.remove(); this.el?.remove(); this.scrim = this.el = null; const l = this.layer; this.layer = null; l?.release(); }
}

/** A − n + stepper. */
function stepper(label, value, min, max, onChange, act) {
  const n = h('span.gm-step-n', {}, String(value));
  const set = (v) => { v = Math.max(min, Math.min(max, v)); if (v === value) return; value = v; n.textContent = String(v); onChange(v); };
  return h('div.gm-step', {},
    h('span.gm-step-l.muted', {}, label),
    h('div.gm-step-c', { dataset: { act } },
      h('button', { type: 'button', 'aria-label': `Fewer ${label.toLowerCase()}`, dataset: { act: `${act}-minus` }, onclick: () => set(value - 1) }, h('i.i.i-minus')),
      n,
      h('button', { type: 'button', 'aria-label': `More ${label.toLowerCase()}`, dataset: { act: `${act}-plus` }, onclick: () => set(value + 1) }, h('i.i.i-plus'))));
}

/**
 * open({ prompts, idea, each, more(n, have) -> prompts, onRun(prompts, each), onTonight(prompts, each),
 *        estimate(pictures) -> seconds | null, tonight: '11:30 PM' })
 * One editable box per variant; the Variants count asks Qwen for more (or drops the last ones).
 */
export class VariationsSheet extends Sheet {
  open({ prompts, each = 1, more = null, onRun, onTonight = null, estimate = () => null, tonight = '11:30 PM' }) {
    let count = prompts.length, pics = Math.max(1, Math.min(8, each)), writing = false;
    const boxes = [];
    const list = h('div.gm-vars');
    const box = (p) => { const b = h('textarea.gm-var', { rows: 3 }); b.value = p; return b; };
    const paintList = () => list.replaceChildren(...boxes.map((b, i) => { b.setAttribute('aria-label', `Prompt ${i + 1}`); b.dataset.n = String(i + 1); return h('label.gm-var-row', {}, h('span.gm-n', {}, String(i + 1)), b); }));
    prompts.forEach((p) => boxes.push(box(p)));
    const title = h('span');
    const hint = h('p.muted.gm-hint');
    const foot = h('p.muted.gm-foot');
    const paint = () => {
      const n = boxes.length, total = n * pics, sec = estimate(total);
      title.textContent = `${n} prompt variants`;
      hint.textContent = writing ? 'Qwen is writing more…' : `Qwen wrote ${n} different takes on your idea. Change any of them, then run them now or overnight.`;
      foot.textContent = [`${total} ${total === 1 ? 'picture' : 'pictures'}`, sec ? `about ${fmtMin(sec)}` : '', onTonight ? `Tonight adds ${n} ${n === 1 ? 'job' : 'jobs'} to the batch, starting ${tonight}` : ''].filter(Boolean).join(' · ');
      for (const b of this.el?.querySelectorAll('[data-act="run-variations"], [data-act="tonight"]') || []) b.disabled = writing;
    };
    const setCount = async (v) => {
      count = v;
      if (v < boxes.length) { boxes.length = v; paintList(); paint(); return; }
      if (!more || writing) return;
      writing = true; paint();
      try {
        while (boxes.length < count) {
          const got = await more(count - boxes.length, boxes.map((b) => b.value));
          if (!got?.length) break;
          for (const p of got) if (boxes.length < count) boxes.push(box(p));
          paintList();
        }
      } catch (e) { writing = false; paint(); hint.textContent = e.message; return; } // Batch 43: the buttons work again
      writing = false; paint();
    };
    const values = () => boxes.map((b) => b.value.trim()).filter(Boolean);
    const run = h('button.btn', { type: 'button', dataset: { act: 'run-variations' }, onclick: () => { const l = values(); if (l.length) { this.close(); onRun(l, pics); } } }, h('i.i.i-play'), 'Run now');
    const later = onTonight ? h('button.btn.primary', { type: 'button', dataset: { act: 'tonight' }, onclick: () => { const l = values(); if (l.length) { this.close(); onTonight(l, pics); } } }, h('i.i.i-clock'), 'Tonight') : null;
    if (!later) run.classList.add('primary');
    paintList();
    this.show(h('div.sheet.gm-sheet', { role: 'dialog', 'aria-label': 'Prompt variations' },
      h('div.sheet-title', {}, qwenIcon(), title),
      hint,
      h('div.gm-steps', {}, stepper('Variants', count, 2, 48, (v) => setCount(v), 'variants'), stepper('Pictures each', pics, 1, 8, (v) => { pics = v; paint(); }, 'each')),
      list,
      foot,
      h('div.sp-actions.gm-actions', {}, h('button.btn', { type: 'button', dataset: { act: 'cancel' }, onclick: () => this.close() }, 'Cancel'), run, later)));
    paint();
  }
}
const fmtMin = (sec) => (sec < 90 ? `${Math.max(1, Math.round(sec))} s` : sec < 5400 ? `${Math.round(sec / 60)} min` : `${Math.round((sec / 3600) * 10) / 10} h`);

/** open({ item, onAsk(text) -> reply, onDone(reply) }) - "Change it…" for one result. */
export class ChangeSheet extends Sheet {
  open({ item, onAsk, onDone }) {
    const out = h('div.cl-out', { hidden: true });
    let sheet = null; // Batch 43: this sheet; a reply after it was closed (Back, scrim) is dropped
    const talk = new TalkInput({ placeholder: 'What should change? e.g. "more moody, less clutter"', onSend: async (text) => {
      talk.busy = true;
      out.hidden = false;
      out.replaceChildren(h('div.cl-wait', {}, qwenIcon(), h('span', {}, 'Qwen is rewriting the prompt…')));
      try {
        const r = await onAsk(text);
        if (this.el !== sheet || !sheet?.isConnected) return; // backed out while Qwen was writing
        this.close();
        await onDone(r);
        return;
      } catch (e) { if (this.el !== sheet) return; out.replaceChildren(h('div.cl-error', { role: 'alert' }, e.message)); }
      talk.busy = false;
    } });
    this.show(sheet = h('div.sheet.claude-sheet.gm-change', { role: 'dialog', 'aria-label': 'Change it' },
      h('div.cl-grab', { 'aria-hidden': 'true' }),
      h('div.cl-sheet-head', {}, h('span.cl-title', {}, qwenIcon(), 'Change it'), h('span.cl-badge', {}, 'Qwen · free')),
      h('div.cl-attach', {}, h('img', { src: viewUrl(item.image, { thumb: true }), alt: '' }),
        h('span.cl-attach-t', {}, h('b', {}, 'This picture and its prompt'), h('small.muted', {}, String(item.meta?.prompt || '').slice(0, 90)))),
      out, talk.root,
      h('span.cl-hint', {}, 'Qwen looks at the picture and rewrites its prompt. The form gets this picture\'s settings with the new prompt. You press Run.')));
    this.talk = talk;
    setTimeout(() => talk.ta.focus(), 50);
  }
}

/** A thumbnail for a take: its frame grid when we have it, else nothing. */
const takeThumb = (t) => (t.still ? h('img', { src: t.still, alt: '' }) : h('span.bt-noimg'));
const bar = (label, v) => h('div.bt-bar', {}, h('span.bt-bl.muted', {}, label), h('span.bt-track', {}, h('i', { style: { width: `${Math.round(Math.max(0, Math.min(10, v)) * 10)}%` } })));

/**
 * open({ takes: [{ n, still, review: { motion, prompt, quality, score, note, problem } }],
 *        onReroll(take), onKeepBest(best, others) })
 */
export class BestTakeSheet extends Sheet {
  open({ takes, onReroll, onKeepBest }) {
    const scored = takes.filter((t) => t.review);
    const best = scored.reduce((a, t) => (!a || t.review.score > a.review.score ? t : a), null);
    const worst = scored.reduce((a, t) => (!a || t.review.score < a.review.score ? t : a), null);
    const card = (t) => h(`div.bt-take${t === best ? '.best' : ''}${t.review.problem && t !== best ? '.flag' : ''}`, { dataset: { take: String(t.n) } },
      takeThumb(t),
      h('div.bt-body', {},
        h('div.bt-head', {}, h('b', {}, `Take ${t.n}`), t === best ? h('span.bt-best', {}, 'Best') : null, h('span.spacer'), h('b.bt-score', {}, t.review.score.toFixed(1))),
        bar('Motion', t.review.motion), bar('Prompt', t.review.prompt), bar('Quality', t.review.quality),
        t.review.note ? h('p.bt-note', {}, t.review.problem && t !== best ? '⚠ ' : '', t.review.note) : null));
    this.show(h('div.sheet.gm-sheet.bt-sheet', { role: 'dialog', 'aria-label': 'Best take' },
      h('div.sheet-title', {}, qwenIcon(), 'Best take'),
      h('p.muted.gm-hint', {}, `Qwen watched all ${scored.length} takes and scored them against your prompt.`),
      h('div.bt-list', {}, ...scored.map(card)),
      h('div.sp-actions.gm-actions', {},
        worst && scored.length > 1 ? h('button.btn', { type: 'button', dataset: { act: 'reroll-worst' }, onclick: () => { this.close(); onReroll(worst); } }, 'Re-roll the worst') : null,
        best && scored.length > 1 ? h('button.btn.primary', { type: 'button', dataset: { act: 'keep-best' }, onclick: () => { this.close(); onKeepBest(best, scored.filter((t) => t !== best)); } }, 'Keep best only') : null)));
  }
}

/**
 * A grid of `cols` × `rows` frames spread over a whole video, in time order, as one JPEG
 * Blob (null when the video can't be read). Qwen reads it as the clip (motion, camera).
 */
export function clipSheet(url, { cols = 3, rows = 2, side = 1024 } = {}) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    let done = false;
    const end = (b) => { if (done) return; done = true; clearTimeout(t); v.removeAttribute('src'); v.load(); resolve(b); };
    const t = setTimeout(() => end(null), 30000);
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
    v.addEventListener('error', () => end(null), { once: true });
    v.addEventListener('loadeddata', async () => {
      const n = cols * rows, dur = v.duration && Number.isFinite(v.duration) ? v.duration : 1;
      const k = Math.min(1, side / cols / Math.max(v.videoWidth || 1, 1));
      const w = Math.max(1, Math.round((v.videoWidth || 1) * k)), hgt = Math.max(1, Math.round((v.videoHeight || 1) * k));
      const c = document.createElement('canvas'); c.width = w * cols; c.height = hgt * rows;
      const g = c.getContext('2d');
      try {
        for (let i = 0; i < n; i++) {
          const at = Math.min(dur - 0.05, Math.max(0.05, (dur * (i + 0.5)) / n));
          await new Promise((ok) => { v.addEventListener('seeked', ok, { once: true }); v.currentTime = at; });
          g.drawImage(v, (i % cols) * w, Math.floor(i / cols) * hgt, w, hgt);
        }
        c.toBlob((b) => end(b), 'image/jpeg', 0.82);
      } catch { end(null); }
    }, { once: true });
    v.src = url;
  });
}

/** Blob -> base64 (no data: prefix). */
export const blobBase64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});
