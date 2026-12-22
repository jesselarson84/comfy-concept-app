// claude.js - batch 16: the Claude pieces of the phone UI (mockups: Main,
// Listening, Applied, Variations, Viewer, FilesSelect, FilesResult).
//   - claudeLogo(): the Claude burst in Claude's clay colour (#D97757);
//   - TalkInput: the rounded input bar (text, small mic, orange send arrow) and
//     the "Listening…" panel; speech sends by itself when you stop talking;
//   - ClaudeSheet (batch 17): Write prompt (the prompt's ⋮). Batch 31: the local model only (batch 36: Qwen)
//     (local, free); Claude left the prompt box;
//   - ChatSheet (batch 19, batch 31): THE one place for Claude: the button bottom
//     right on every screen. It shows which screen it is talking about (label)
//     and the pictures it sends; fix a result, Files pictures, LoRA training...
//   - VariationsSheet: "Added N jobs to the batch — not started".
// Batch 31: the separate "Ask Claude about this / N pictures" sheet (AskSheet) is gone.
// Nothing here talks to the API key: requests go to this app's server (/api/claude/ask).
import { h, toast } from './dom.js';
import { speechSupport, listen } from '../lib/speech.js';
import { viewUrl } from '../comfy-client.js';
import { openLayer } from './layers.js';
import { parseMarkdown } from '../lib/markdown.js';

const SVG = 'http://www.w3.org/2000/svg';
export const CLAY = '#D97757';
/** Batch 31: Opus 5.5 (default) or Sonnet 5.5; Haiku is gone. */
export const MODEL_NAMES = { opus: 'Opus 5.5', sonnet: 'Sonnet 5.5' };

/** The official Claude mark (path from claude.ai/favicon.svg), in Claude's clay colour. */
const CLAUDE_MARK = 'M52.4285 162.873L98.7844 136.879L99.5485 134.602L98.7844 133.334H96.4921L88.7237 132.862L62.2346 132.153L39.3113 131.207L17.0249 130.026L11.4214 128.844L6.2 121.873L6.7094 118.447L11.4214 115.257L18.171 115.847L33.0711 116.911L55.485 118.447L71.6586 119.392L95.728 121.873H99.5485L100.058 120.337L98.7844 119.392L97.7656 118.447L74.5877 102.732L49.4995 86.1905L36.3823 76.62L29.3779 71.7757L25.8121 67.2858L24.2839 57.3608L30.6515 50.2716L39.3113 50.8623L41.4763 51.4531L50.2636 58.1879L68.9842 72.7209L93.4357 90.6804L97.0015 93.6343L98.4374 92.6652L98.6571 91.9801L97.0015 89.2625L83.757 65.2772L69.621 40.8192L63.2534 30.6579L61.5978 24.632C60.9565 22.1032 60.579 20.0111 60.579 17.4246L67.8381 7.49965L71.9133 6.19995L81.7193 7.49965L85.7946 11.0443L91.9074 24.9865L101.714 46.8451L116.996 76.62L121.453 85.4816L123.873 93.6343L124.764 96.1155H126.292V94.6976L127.566 77.9197L129.858 57.3608L132.15 30.8942L132.915 23.4505L136.608 14.4708L143.994 9.62643L149.725 12.344L154.437 19.0788L153.8 23.4505L150.998 41.6463L145.522 70.1215L141.957 89.2625H143.994L146.414 86.7813L156.093 74.0206L172.266 53.698L179.398 45.6635L187.803 36.802L193.152 32.5484H203.34L210.726 43.6549L207.415 55.1159L196.972 68.3492L188.312 79.5739L175.896 96.2095L168.191 109.585L168.882 110.689L170.738 110.53L198.755 104.504L213.91 101.787L231.994 98.7149L240.144 102.496L241.036 106.395L237.852 114.311L218.495 119.037L195.826 123.645L162.07 131.592L161.696 131.893L162.137 132.547L177.36 133.925L183.855 134.279H199.774L229.447 136.524L237.215 141.605L241.8 147.867L241.036 152.711L229.065 158.737L213.019 154.956L175.45 145.977L162.587 142.787H160.805V143.85L171.502 154.366L191.242 172.089L215.82 195.011L217.094 200.682L213.91 205.172L210.599 204.699L188.949 188.394L180.544 181.069L161.696 165.118H160.422V166.772L164.752 173.152L187.803 207.771L188.949 218.405L187.294 221.832L181.308 223.959L174.813 222.777L161.187 203.754L147.305 182.486L136.098 163.345L134.745 164.2L128.075 235.42L125.019 239.082L117.887 241.8L111.902 237.31L108.718 229.984L111.902 215.452L115.722 196.547L118.779 181.541L121.58 162.873L123.291 156.636L123.14 156.219L121.773 156.449L107.699 175.752L86.304 204.699L69.3663 222.777L65.291 224.431L58.2867 220.768L58.9235 214.27L62.8713 208.48L86.304 178.705L100.44 160.155L109.551 149.507L109.462 147.967L108.959 147.924L46.6977 188.512L35.6182 189.93L30.7788 185.44L31.4156 178.115L33.7079 175.752L52.4285 162.873Z';
export function claudeLogo(size = 16) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 248 248'); svg.setAttribute('width', size); svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('claude-logo');
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', CLAUDE_MARK); p.setAttribute('fill', CLAY);
  svg.append(p);
  return svg;
}

/** "about $0.001", "about $0.04", "under $0.001". */
export function fmtCost(usd) {
  const n = Number(usd) || 0;
  if (n < 0.001) return 'under $0.001';
  if (n < 0.01) return `about $${n.toFixed(3)}`;
  if (n < 1) return `about $${n.toFixed(2)}`;
  return `about $${n.toFixed(2)}`;
}

/** "6 takes", "4 variations", "a few versions" in the prompt box -> variations (Opus). */
export const wantsVariations = (text) => /\b(\d+|two|three|four|five|six|seven|eight|nine|ten|twelve|several|a few)\s+(takes|variations|versions|variants|options)\b/i.test(String(text || ''));

/** A picture for Claude: long side about 1024 px, JPEG. -> { media, data (base64) } */
export async function downscale(img, longSide = 1024) {
  const r = await fetch(viewUrl(img));
  if (!r.ok) throw new Error(`Could not load ${img.filename} (${r.status})`);
  return downscaleBlob(await r.blob(), longSide);
}

/** Batch 31: the same for a picture file on the phone (LoRA training pictures). */
export async function downscaleBlob(blob, longSide = 1024) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, longSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const url = c.toDataURL('image/jpeg', 0.85);
  return { media: 'image/jpeg', data: url.slice(url.indexOf(',') + 1) };
}

/**
 * The rounded input bar (batch 17): text, a small mic inside the bar and the
 * orange send arrow (lit when there is text). The mic listens and sends by
 * itself when you stop talking; while listening the bar becomes the
 * "Listening…" panel (live words, stop-and-send, Cancel). onSend(text).
 */
export class TalkInput {
  constructor({ placeholder, onSend }) {
    this.onSend = onSend;
    this.speech = speechSupport();
    this.ta = h('textarea.cl-input', { rows: 1, placeholder, 'aria-label': placeholder, enterkeyhint: 'send' });
    this.mic = h('button.cl-mic', { type: 'button', 'aria-label': 'Talk to Claude', title: 'Talk', dataset: { act: 'talk' }, hidden: !this.speech, onclick: () => this.startListening() }, h('i.i.i-mic'));
    this.sendBtn = h('button.cl-send', { type: 'button', 'aria-label': 'Send to Claude', title: 'Send', dataset: { act: 'send' }, onclick: () => this.send() }, h('i.i.i-arrow-up'));
    // Tapping send keeps the cursor in the box (and the keyboard up) instead of moving focus to the button.
    this.sendBtn.addEventListener('pointerdown', (e) => { if (document.activeElement === this.ta) e.preventDefault(); });
    this.row = h('div.cl-pill', {}, h('label.cl-field', {}, this.ta), this.mic, this.sendBtn);
    this.listenEl = h('div.cl-listen', { hidden: true });
    this.root = h('div.cl-talk', {}, this.row, this.listenEl);
    this.ta.addEventListener('input', () => this.paint());
    this.ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.send(); } });
    this.paint();
  }

  paint() {
    const typed = !!this.ta.value.trim();
    this.sendBtn.disabled = !typed || !!this.isBusy;
    this.sendBtn.classList.toggle('on', typed);
    // grows with the text up to about 5 lines, then scrolls
    this.ta.style.height = 'auto';
    if (this.ta.scrollHeight) this.ta.style.height = `${Math.min(this.ta.scrollHeight, 120)}px`;
  }

  // Keyboard sweep: read-only, not disabled, while Claude answers: a disabled box loses focus, so the keyboard dropped on
  // every send and popped back on the reply (and the sheet jumped each time).
  set busy(on) { this.isBusy = !!on; this.ta.readOnly = !!on; this.mic.disabled = !!on; this.root.classList.toggle('busy', !!on); this.paint(); }

  send() {
    const t = this.ta.value.trim();
    if (!t || this.isBusy) return;
    this.ta.value = ''; this.paint();
    this.onSend(t);
  }

  startListening() {
    if (!this.speech) return null;
    const words = h('p.cl-words', {}, h('span.muted', {}, 'Listening…'));
    const bars = h('div.cl-bars', { 'aria-hidden': 'true' }, ...Array.from({ length: 11 }, (_, i) => h('i', { style: { animationDelay: `${(i % 5) * 0.12}s` } })));
    const session = listen({
      onPartial: (t) => { words.replaceChildren(`“${t}`, h('span.muted', {}, '…”')); },
      onFinal: (t) => { this.ta.value = t; this.send(); },
      onError: (m) => toast(m, 5000),
      onEnd: () => { this.listenEl.hidden = true; this.row.hidden = false; this.root.classList.remove('listening'); this.session = null; },
    });
    this.session = session;
    this.listenEl.replaceChildren(
      h('div.cl-listen-head', {}, claudeLogo(16), h('b', {}, 'Listening…')),
      bars, words,
      h('div.cl-listen-btns', {},
        h('button.btn.cl-cancel', { type: 'button', dataset: { act: 'cancel-listen' }, onclick: () => session.cancel() }, 'Cancel'),
        h('button.cl-stop', { type: 'button', 'aria-label': 'Stop and send', dataset: { act: 'stop-listen' }, onclick: () => session.stop() }, h('i.cl-square')),
        h('span.cl-flex')),
      h('span.cl-hint', {}, 'Sends by itself when you stop talking. The square sends now; Cancel throws it away.'));
    this.row.hidden = true; this.listenEl.hidden = false;
    this.root.classList.add('listening');
    return session;
  }
}

/** A reply as DOM nodes (batch 40): basic markdown, built with createElement only (no innerHTML). */
export function renderMarkdown(text) {
  const inl = (list) => list.map((n) => (n.t === 'text' ? n.s : n.t === 'code' ? h('code', {}, n.s)
    : n.t === 'a' ? h('a', { href: n.href, target: '_blank', rel: 'noopener noreferrer' }, n.s)
      : h(n.t === 'b' ? 'strong' : 'em', {}, inl(n.c))));
  return parseMarkdown(text).map((b) => (b.t === 'code' ? h('pre.cl-code', {}, h('code', {}, b.text))
    : b.t === 'ul' || b.t === 'ol' ? h(b.t + '.cl-list', {}, b.items.map((it) => h('li', {}, inl(it))))
      : h('p.cl-p', {}, inl(b.c))));
}

/** A bottom sheet with a scrim; Escape and a tap on the scrim close it. */
/** The Claude panel's full-screen picture: pinch to zoom, drag when zoomed, tap anywhere to go back to the chat.
 *  Batch 54: a tap is a finger that moved under ~24 px for under ~500 ms and was never two fingers (the old 8 px was smaller than a
 *  tablet fingertip, so a tap that wobbled a little did nothing). A pinch or a drag while zoomed never closes. */
export function openFullPicture(src, label = '') {
  const img = h('img', { src, alt: label, draggable: 'false' });
  const ov = h('div.cl-full', { role: 'dialog', 'aria-label': label || 'Picture', dataset: { act: 'full-picture' } }, h('span.cl-full-tag', {}, label), img, h('span.cl-full-hint', {}, 'Pinch to zoom · tap anywhere to go back'));
  let sc = 1, tx = 0, ty = 0, d0 = 0, sc0 = 1, layer = null;
  let maxPtrs = 0, wobble = 0, dragged = false, t0 = 0;
  const pts = new Map();
  const apply = () => { img.style.transform = `translate(${tx}px, ${ty}px) scale(${sc})`; };
  const close = () => { const l = layer; layer = null; ov.remove(); l?.release(); };
  const reset = () => { pts.clear(); maxPtrs = 0; wobble = 0; dragged = false; };
  ov.addEventListener('pointerdown', (e) => {
    if (e.isPrimary) reset(); // a pointer that never came up must not block the next tap
    if (!pts.size) t0 = Date.now();
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY });
    maxPtrs = Math.max(maxPtrs, pts.size);
    if (pts.size === 2) { const [a, b] = [...pts.values()]; d0 = Math.hypot(a.x - b.x, a.y - b.y) || 1; sc0 = sc; }
  });
  ov.addEventListener('pointermove', (e) => {
    const q = pts.get(e.pointerId); if (!q) return;
    wobble = Math.max(wobble, Math.hypot(e.clientX - q.x0, e.clientY - q.y0));
    if (pts.size === 2) { q.x = e.clientX; q.y = e.clientY; const [a, b] = [...pts.values()]; sc = Math.max(1, Math.min(6, sc0 * Math.hypot(a.x - b.x, a.y - b.y) / d0)); if (sc === 1) { tx = 0; ty = 0; } dragged = true; apply(); }
    else if (sc > 1) { tx += e.clientX - q.x; ty += e.clientY - q.y; q.x = e.clientX; q.y = e.clientY; if (wobble >= 24) dragged = true; apply(); }
  });
  ov.addEventListener('pointerup', (e) => {
    pts.delete(e.pointerId);
    if (pts.size) return;
    const tap = maxPtrs === 1 && !dragged && wobble < 24 && Date.now() - t0 < 500;
    reset();
    if (tap) close();
  });
  ov.addEventListener('pointercancel', (e) => { pts.delete(e.pointerId); if (!pts.size) reset(); });
  ov.addEventListener('dblclick', () => { sc = 1; tx = 0; ty = 0; apply(); });
  document.body.append(ov);
  layer = openLayer(() => { layer = null; ov.remove(); });
}

class Sheet {
  show(el) {
    this.close();
    this.scrim = h('div.sheet-scrim', { onclick: () => this.close() });
    this.el = el;
    this.el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') this.close(); });
    document.body.append(this.scrim, this.el);
    // batch 40: Escape on the document (the input loses focus while Claude answers) and Android Back (layer)
    this.onDocKey = (e) => { if (e.key === 'Escape' && this.isOpen) this.close(); };
    document.addEventListener('keydown', this.onDocKey);
    this.layer = openLayer(() => this.close());
    if (this.el.classList.contains('cl-chat-sheet')) document.body.classList.add('chat-open'); // the toast moves out of the way
  }
  get isOpen() { return !!this.el?.isConnected; }
  close() {
    this.talk?.session?.cancel?.(); this.onClose?.(); this.onClose = null; this.scrim?.remove(); this.el?.remove(); this.scrim = this.el = null;
    document.body.classList.remove('chat-open');
    if (this.onDocKey) { document.removeEventListener('keydown', this.onDocKey); this.onDocKey = null; }
    const l = this.layer; this.layer = null; l?.release();
  }
}

/** Batch 23: the prompt maker's engines: the local model (batch 36: Qwen, free) and Claude's models. */
export const ENGINE_NAMES = { qwen: 'Qwen', ...MODEL_NAMES };

function modelSwitch(get, set, keys = Object.keys(MODEL_NAMES)) {
  const seg = h('div.cl-seg', { role: 'radiogroup', 'aria-label': 'Model' });
  const paint = () => { for (const b of seg.children) { const on = b.dataset.model === get(); b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); } };
  seg.append(...keys.map((k) => h('button', { type: 'button', role: 'radio', dataset: { model: k }, onclick: () => { set(k); paint(); } }, ENGINE_NAMES[k] || k)));
  paint();
  return seg;
}

/**
 * Batch 17: one sheet for the two quick Claude jobs, one-shot (no chat memory):
 *   prompt   - from the prompt's ⋮ (Write prompt… / Talk prompt): Claude fills in
 *              the form and the sheet closes; the changes are marked orange.
 *   question - from the floating Claude button: answers only, never changes the form.
 * open({ mode, listen, onAsk(text, model) -> reply, onApplied(reply) })
 */
export class ClaudeSheet extends Sheet {
  /**
   * engines() -> the choices of the prompt maker, batch 31: ['qwen'] (Claude moved to the one chat button)
   * (batch 36: Qwen when Ollama has it).
   */
  constructor({ defaultModel = () => 'qwen', engines = () => ['qwen'], icon = null } = {}) { super(); this.defaultModel = defaultModel; this.engines = engines; this.icon = icon; this.model = null; }

  open({ mode = 'prompt', listen: talkNow = false, onAsk, onApplied }) {
    const question = mode === 'question';
    const keys = question ? Object.keys(MODEL_NAMES) : this.engines();
    this.model ||= this.defaultModel();
    if (!keys.includes(this.model)) this.model = keys.includes(this.defaultModel()) ? this.defaultModel() : keys[0];
    const who = () => (this.model === 'qwen' ? 'Qwen' : 'Claude');
    // Batch 19: the Negative prompt's ⋮ has the same Write / Talk prompt; Claude writes only that text.
    const negative = mode === 'negative';
    const title = question ? 'Ask Claude' : negative ? 'Write negative prompt' : 'Write prompt';
    const out = h('div.cl-out', { hidden: true });
    const talk = new TalkInput({ placeholder: question ? 'Ask about Comfy…' : negative ? 'What should stay out of the picture?' : 'Say what you want…', onSend: async (text) => {
      talk.busy = true;
      out.hidden = false;
      out.replaceChildren(h('div.cl-you', {}, text), h('div.cl-wait', {}, claudeLogo(14), h('span', {}, question ? 'Claude is thinking…' : `${who()} is writing the ${negative ? 'negative prompt' : 'prompt'}…`)));
      try {
        const r = await onAsk(text, this.model);
        if (!question && r.actions?.length) { this.close(); await onApplied(r); return; }
        out.replaceChildren(h('div.cl-you', {}, text), h('div.cl-text', {}, r.reply),
          h('span.cl-cost', {}, `${r.modelName || ENGINE_NAMES[r.model] || ''} · ${r.model === 'qwen' ? 'free, on your PC' : fmtCost(r.costUsd)}${question ? ' · answers only, never changes the form' : ''}`));
      } catch (e) { out.replaceChildren(h('div.cl-you', {}, text), h('div.cl-error', { role: 'alert' }, e.message)); }
      talk.busy = false;
    } });
    const el = h('div.sheet.claude-sheet', { role: 'dialog', 'aria-label': title, dataset: { mode } },
      h('div.cl-grab', { 'aria-hidden': 'true' }),
      h('div.cl-sheet-head', {}, h('span.cl-title', {}, this.model === 'qwen' ? this.icon?.(18) || null : claudeLogo(18), title), keys.length > 1 ? modelSwitch(() => this.model, (k) => { this.model = k; }, keys) : null),
      out, talk.root,
      question ? null : h('span.cl-hint', {}, negative ? 'Only the negative prompt is written; nothing else changes. You press Run. Qwen is free and runs on your PC.' : 'Qwen writes the prompt. Ask for something this preset can’t make (a video, music, a 3D model) and it switches to the preset that can. You press Run. Qwen is free and runs on your PC.'));
    this.show(el);
    const vv = window.visualViewport;
    if (vv) { const onVv = () => el.classList.toggle('kb', vv.height < window.innerHeight * 0.78); vv.addEventListener('resize', onVv); this.onClose = () => vv.removeEventListener('resize', onVv); onVv(); }
    this.talk = talk;
    if (talkNow && talk.speech) talk.startListening(); else setTimeout(() => talk.ta.focus(), 50);
  }
}

/**
 * Batch 19: the floating Claude button is a chat about ComfyUI and this app,
 * kept in sessionStorage (switching apps keeps it; closing the app wipes it).
 * Batch 31: it is the one place for Claude. It knows the screen it was opened
 * on (a label shows it: "Create", "Files, 3 selected", "LoRA Train"...) and
 * sends that screen's pictures with each message, numbered in tap order, up to
 * the "pictures per message" setting. It never runs, queues or deletes.
 * open({ screen, maxPictures, onAsk(text, model, chat) -> reply,
 *        onApplied(reply) -> { changed, screen?, showForm? } })
 * screen: { id, label, pictures?: [{ thumb, ... }], files?: [names] }
 */
export const CHAT_KEY = 'claudeChat.v1';
export function loadChat() { try { const c = JSON.parse(sessionStorage.getItem(CHAT_KEY) || '[]'); return Array.isArray(c) ? c : []; } catch { return []; } }
function saveChat(c) { try { sessionStorage.setItem(CHAT_KEY, JSON.stringify(c.slice(-40).map((m) => (m.result ? { ...m, result: { beforeImage: m.result.beforeImage, afterImage: m.result.live?.image || m.result.afterImage || null, screenId: m.result.screenId, dismissed: !!m.result.dismissed } } : m)))); } catch { /* full: the chat just isn't kept */ } }

export class ChatSheet extends Sheet {
  constructor({ defaultModel = () => 'opus' } = {}) { super(); this.defaultModel = defaultModel; this.model = null; }

  open({ screen = { id: 'create', label: 'Create' }, maxPictures = 12, onAsk, onApplied }) {
    this.model ||= this.defaultModel();
    if (!MODEL_NAMES[this.model]) this.model = 'opus';
    this.screen = screen;
    // batch 40 (item 211): the chat array lives on the instance, so a reply that arrives after the
    // sheet was closed is kept, and a reopened sheet shows the thinking indicator while it waits.
    if (!this.pending || !this.chat) this.chat = loadChat();
    const chat = this.chat;
    const log = h('div.cl-chat', { 'aria-live': 'polite' });
    const label = h('span.cl-screen', { dataset: { act: 'chat-screen' }, title: 'What Claude is looking at' });
    const attach = h('div.cl-attach-strip', { dataset: { act: 'chat-attach' } });
    let sel = 0;
    // batch 54: the newest picture edit of this screen (kept in the chat); it takes the big slot at the top
    const slotMsg = () => { for (let i = chat.length - 1; i >= 0; i--) { const r = chat[i].result; if (r && !r.dismissed && r.screenId === this.screen.id) return chat[i]; } return null; };
    // a result on the PC, a ready address, or a file still on this device (LoRA training pictures: only a blob)
    const urls = new Map();
    const srcOf = (p) => {
      if (p.image) return viewUrl(p.image);
      if (!p.blob) return p.thumb || '';
      if (!urls.has(p.blob)) urls.set(p.blob, URL.createObjectURL(p.blob));
      return urls.get(p.blob);
    };
    const full = (p, label) => openFullPicture(srcOf(p), label);
    const paintScreen = () => {
      const sc = this.screen;
      label.textContent = sc.label;
      const pics = sc.pictures || [];
      const sent = pics.slice(0, maxPictures);
      if (sel >= pics.length) sel = 0;
      const sm = slotMsg();
      attach.hidden = !pics.length && !sc.files?.length && !sm;
      const cur = pics[sel];
      attach.replaceChildren(...[
        sm ? resultSlot(sm.result) : null,
        !sm && cur ? h('div.cl-bigpic', { dataset: { act: 'chat-bigpic' }, onclick: () => full(cur, `Picture ${sel + 1}`) },
          h('img', { src: srcOf(cur), alt: `Picture ${sel + 1}` }), h('span.cl-bigtag', {}, pics.length > 1 ? `Picture ${sel + 1} of ${pics.length}` : 'Picture'), h('span.cl-bigfull', {}, h('i.i.i-maximize-2'), 'Full screen')) : null,
        !sm && pics.length > 1 ? h('div.cl-thumbs', {}, ...sent.slice(0, 24).map((p, i) => h(`button.cl-pick${i === sel ? '.on' : ''}`, { type: 'button', 'aria-label': `Show picture ${i + 1}`, onclick: () => { sel = i; paintScreen(); } }, h('img', { src: p.thumb || srcOf(p), alt: `Picture ${i + 1}` }), h('b', {}, String(i + 1))))) : null,
        h('small.cl-attach-note.muted', {}, [
          pics.length ? `${sent.length} ${sent.length === 1 ? 'picture' : 'pictures'} sent with each message` : null,
          pics.length > maxPictures ? `${pics.length - maxPictures} more not sent (limit ${maxPictures} in Settings)` : null,
          sc.files?.length ? `${sc.files.length} other ${sc.files.length === 1 ? 'file' : 'files'} described by name and settings` : null,
        ].filter(Boolean).join(' · '))].filter(Boolean));
    };
    // the edit's result, big in the chat: Before / After (tap a picture for full screen)
    const beforeAfter = (r, onReady = null) => {
      const wrap = h('div.cl-ba', {}), pic = h('div.cl-bigpic'), seg = h('div.cl-seg', { role: 'radiogroup' });
      let which = 'after', timer = null;
      const live = () => r.live || null;
      const afterImg = () => live()?.image || r.afterImage || null;
      const paintBA = () => {
        const img = which === 'after' ? afterImg() : r.beforeImage;
        for (const b of seg.children) b.classList.toggle('on', b.dataset.w === which);
        if (!img) {
          pic.replaceChildren(h('div.cl-ba-wait', {}, claudeLogo(16), live()?.status === 'failed' ? 'The edit failed. Try again.' : 'Making the new picture… about 40 seconds'));
          pic.onclick = null; return;
        }
        pic.replaceChildren(h('img', { src: viewUrl(img), alt: which === 'after' ? 'After' : 'Before' }), h('span.cl-bigtag', {}, which === 'after' ? 'After' : 'Before'), h('span.cl-bigfull', {}, h('i.i.i-maximize-2'), 'Full screen'));
        pic.onclick = () => openFullPicture(viewUrl(img), which === 'after' ? 'After' : 'Before');
      };
      seg.append(...[['before', 'Before'], ['after', 'After']].map(([w, t]) => h('button', { type: 'button', role: 'radio', dataset: { w }, onclick: () => { which = w; paintBA(); } }, t)));
      // swipe left or right on the picture to compare
      let x0 = null;
      pic.addEventListener('pointerdown', (e) => { x0 = e.clientX; });
      pic.addEventListener('pointerup', (e) => { if (x0 != null && Math.abs(e.clientX - x0) > 40) { which = which === 'after' ? 'before' : 'after'; paintBA(); pic.dataset.swiped = '1'; setTimeout(() => delete pic.dataset.swiped, 50); } x0 = null; });
      pic.addEventListener('click', (e) => { if (pic.dataset.swiped) e.stopImmediatePropagation(); }, true);
      wrap.append(seg, pic); paintBA();
      if (!afterImg() && live() && live().status !== 'failed') timer = setInterval(() => { if (!wrap.isConnected) { clearInterval(timer); return; } if (afterImg() || live()?.status === 'failed') { clearInterval(timer); paintBA(); onReady?.(); } }, 1500);
      return wrap;
    };
    // the edit's result in the big slot: Before (the original) / After (the newest), swipe to compare, tap = full screen
    const resultSlot = (r) => {
      const wrap = beforeAfter(r, () => paintScreen());
      const undoable = r.undo && r.live && r.live.status === 'done' && (r.live.instructions?.length || 0) >= 1;
      const bar = h('div.cl-slotbar', {}, h('button.link', { type: 'button', dataset: { act: 'chat-slot-back' }, onclick: () => { r.dismissed = true; saveChat(chat); paintScreen(); } }, 'Show the picture on screen'),
        undoable ? h('button.link', { type: 'button', dataset: { act: 'chat-undo' }, onclick: async () => { if (this.pending) return; try { const n = await r.undo(); r.live = n || null; r.afterImage = null; if (!n) r.dismissed = true; } catch (e) { toast(e.message, 5000); } saveChat(chat); paintScreen(); paint(); } }, 'Undo the last change') : null);
      return h('div.cl-slot', { dataset: { act: 'chat-result-slot' } }, wrap, bar);
    };
    const miniResult = (r) => {
      const box = h('div.cl-minires', { dataset: { act: 'chat-minires' } });
      const fill = () => {
        const img = r.live?.image || r.afterImage;
        box.replaceChildren(img ? h('img', { src: viewUrl(img, { thumb: true }), alt: 'The new picture' }) : claudeLogo(16), h('span', {}, img ? 'Made a new picture. It is in the big spot at the top.' : r.live?.status === 'failed' ? 'The edit failed. Try again.' : 'Making the new picture… about 40 seconds'));
      };
      fill();
      if (!(r.live?.image || r.afterImage) && r.live && r.live.status !== 'failed') { const t = setInterval(() => { if (!box.isConnected) { clearInterval(t); return; } if (r.live?.image || r.live?.status === 'failed') { clearInterval(t); fill(); } }, 1500); }
      return box;
    };
    const bubble = (m) => (m.role === 'user' ? h('div.cl-you', {}, m.text)
      : m.role === 'error' ? h('div.cl-error', { role: 'alert' }, h('div', {}, `Not sent: ${m.retry}`), h('div', {}, m.text),
        h('div.cl-err-btns', {},
          h('button.link', { type: 'button', dataset: { act: 'chat-retry' }, onclick: () => { const i = chat.indexOf(m); if (i >= 0) chat.splice(i, 1); saveChat(chat); paint(); if (!this.pending) { talk.ta.value = m.retry; talk.paint(); talk.send(); } } }, 'Try again'),
          h('button.link', { type: 'button', dataset: { act: 'chat-drop' }, onclick: () => { const i = chat.indexOf(m); if (i >= 0) chat.splice(i, 1); saveChat(chat); paint(); } }, 'Remove')))
      : h('div.cl-said', {}, h('div.cl-text.cl-md', {}, renderMarkdown(m.text)),
        m.changed?.length ? h('div.cl-changed', {}, h('i.i.i-check'), `Changed: ${m.changed.join(', ')}`,
          m.showForm ? h('button.link.cl-goform', { type: 'button', dataset: { act: 'show-form' }, onclick: () => { this.close(); m.showForm(); } }, 'Show the form') : null) : null,
        m.result ? miniResult(m.result) : null,
        m.cost ? h('span.cl-cost', {}, m.cost) : null));
    const waitEl = () => h('div.cl-wait', {}, claudeLogo(14), h('span', {}, this.screen.pictures?.length ? 'Claude is looking…' : 'Claude is thinking…'));
    // atReply: scroll to the start of the newest reply (a long answer is read from its top)
    const paint = (extra = [], atReply = false) => {
      log.replaceChildren(...(chat.length || extra.length ? [...chat.map(bubble), ...extra]
        : [h('p.cl-empty.muted', {}, 'Tell Claude what you are trying to do. It sees this screen, can change the prompt, settings and preset, fix a picture, merge looks, make variations and build a workflow. You press Run.')]));
      const last = log.lastElementChild;
      if (atReply && last?.classList.contains('cl-said')) log.scrollTop += last.getBoundingClientRect().top - log.getBoundingClientRect().top - 4; // the START of the new reply
      else log.scrollTop = log.scrollHeight;
    };
    const friendly = (e) => (/failed to fetch|networkerror|load failed/i.test(e?.message || '') ? 'Could not reach the PC. Check the connection and try again.' : e?.message || 'Claude could not answer.');
    const talk = new TalkInput({ placeholder: 'Ask or tell Claude what to do…', onSend: async (text) => {
      if (this.pending) return; // one request at a time, also across a close and reopen
      this.pending = { text };
      talk.busy = true;
      const before = chat.filter((m) => m.role === 'user' || m.role === 'assistant').map(({ role, text: t, changed }) => ({ role, text: changed?.length ? `${t}\n(Changed: ${changed.join(', ')})` : t }));
      chat.push({ role: 'user', text });
      saveChat(chat);
      paint([waitEl()]);
      // the sheet that is open NOW (the one that sent may have been closed and a new one opened)
      const live = () => (this.isOpen ? this.view : null);
      try {
        const r = await onAsk(text, this.model, before);
        const applied = r.actions?.length ? await onApplied(r) : {};
        const { changed = [], screen: next, showForm } = applied;
        if (next) { this.screen = { ...next, pictures: this.screen.pictures, files: this.screen.files }; live()?.paintScreen(); }
        chat.push({ role: 'assistant', text: r.reply, changed, showForm, result: applied.result ? { ...applied.result, screenId: (next || this.screen).id } : null, cost: `${r.modelName || MODEL_NAMES[r.model] || ''} · ${fmtCost(r.costUsd)}` });
        saveChat(chat);
        this.pending = null;
        live()?.paintScreen();
        live()?.paint([], true);
      } catch (e) {
        // no orphan question: the failed message leaves the chat and comes back as an error with Try again
        const i = chat.findIndex((m, k) => m.role === 'user' && m.text === text && k === chat.length - 1);
        if (i >= 0) chat.splice(i, 1);
        chat.push({ role: 'error', text: friendly(e), retry: text });
        saveChat(chat);
        this.pending = null;
        live()?.paint();
      }
      const v = live();
      if (v) { v.talk.busy = false; } // no refocus: the keyboard only comes back if it never left
      else talk.busy = false;
    } });
    this.view = { paint, paintScreen, talk };
    const el = h('div.sheet.claude-sheet.cl-chat-sheet', { role: 'dialog', 'aria-label': 'Claude', dataset: { mode: 'chat', screen: screen.id } },
      h('div.cl-grab', { 'aria-hidden': 'true' }),
      h('div.cl-sheet-head', {}, h('span.cl-title', {}, claudeLogo(18), 'Claude', label), modelSwitch(() => this.model, (k) => { this.model = k; }),
        h('button.link.cl-newchat', { type: 'button', title: 'Start a new chat', 'aria-label': 'New chat', dataset: { act: 'chat-new' }, onclick: () => {
          if (this.pending) { toast('Wait for Claude to answer first'); return; }
          chat.length = 0; saveChat(chat); paint(); talk.ta.focus();
        } }, 'New chat'),
        h('button.icon-btn.cl-close', { type: 'button', title: 'Close', 'aria-label': 'Close', dataset: { act: 'chat-close' }, onclick: () => this.close() }, h('i.i.i-x'))),
      attach, log, talk.root,
      h('span.cl-hint', {}, 'ComfyUI and this app only. Never runs, queues or deletes anything. Closing the app or tapping New chat clears this chat.'));
    this.show(el);
    this.onClose = () => { for (const u of urls.values()) URL.revokeObjectURL(u); };
    this.talk = talk;
    paintScreen();
    if (this.pending) { talk.busy = true; paint([waitEl()]); } else paint();
    setTimeout(() => talk.ta.focus(), 50);
  }
}

/** "Added N jobs to the batch — not started" with Edit per job, Remove all, Open batch. */
export class VariationsSheet {
  open({ rows, cost, onEdit, onRemoveAll, onOpenBatch }) {
    this.close();
    this.scrim = h('div.sheet-scrim', { onclick: () => this.close() });
    this.el = h('div.sheet.claude-sheet.cl-variations', { role: 'dialog', 'aria-label': 'Variations' },
      h('div.cl-sheet-head', {}, h('span.cl-title', {}, claudeLogo(14), `Added ${rows.length} ${rows.length === 1 ? 'job' : 'jobs'} to the batch — not started`)),
      h('span.cl-hint', {}, 'Only what\'s listed changes between jobs. Edit or delete any of them, then start the batch yourself.'),
      h('div.cl-jobs', {}, ...rows.map((r, i) => h('div.cl-job', { dataset: { job: r.ids[0] } },
        h('span.cl-n', {}, String(i + 1)),
        h('span.cl-job-t', {}, h('b', {}, r.label), r.sub ? h('small.muted', {}, r.sub) : null),
        h('button.icon-btn', { type: 'button', 'aria-label': 'Edit job', dataset: { act: 'edit-job' }, onclick: () => { this.close(); onEdit(r, i); } }, h('i.i.i-pencil'))))),
      h('div.cl-sheet-btns', {},
        h('button.btn', { type: 'button', dataset: { act: 'remove-all' }, onclick: async () => { await onRemoveAll(); this.close(); } }, `Remove all ${rows.length}`),
        h('button.btn.cl-strong', { type: 'button', dataset: { act: 'open-batch' }, onclick: () => { this.close(); onOpenBatch(); } }, 'Open batch')),
      h('span.cl-cost.right', {}, `Opus · ${fmtCost(cost)}`));
    document.body.append(this.scrim, this.el);
    this.layer = openLayer(() => { this.layer = null; this.close(); }); // Batch 43: Android Back closes it
  }
  close() { const l = this.layer; this.layer = null; l?.release(); this.scrim?.remove(); this.el?.remove(); this.scrim = this.el = null; }
}
