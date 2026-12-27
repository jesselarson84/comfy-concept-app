// retake.js - "Retake a part" (COMFY-620): mark a part of a song, have the PC sing or
// play just that part again, compare the takes with the original and keep one.
// A full-screen view of its own (opened from the audio player's menu, but it needs only a
// file and the settings the song was made with, so it can be opened from anywhere).
// What the PC runs is built in lib/retake.js; ComfyUI and the app come in through hooks.
// -----------------------------------------------------------------------------
// Takes are preview files that live until ComfyUI restarts. The last retake is remembered on
// this device, so closing the screen (or Android dropping the page) does not lose them.
import { h, toast } from './dom.js';
import { viewUrl } from '../comfy-client.js';
import { Overlay, overlayTop } from './overlay.js';
import { fmtTime, peaks } from './audio-player.js';
import { splitOutputs, stampOutputs } from '../lib/outputs.js';
import { randomSeed } from '../lib/seed.js';
import { MIN_PART, MAX_TAKES, MAX_SHOWN, clampPart, typedPart, firstPart, readTime, takeTime, isInstrumental, buildRetake, buildKeep, keptMeta } from '../lib/retake.js';

const STORE = 'conceptRetake.v1';
const POLL_MS = 4000;
const LOST_MS = 10000;   // a job this old that ComfyUI does not know any more was lost (it restarted)
const songKey = (f, meta) => `${meta.historyId || ''}/${f.subfolder || ''}/${f.filename}`;
const active = (t) => t.status === 'queued' || t.status === 'running';
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

export class RetakeView {
  /**
   * hooks: {
   *   comfy             the ComfyClient (queuePrompt, history, queueState, deleteQueued, interrupt, events)
   *   preset()          the ACE-Step entry of /api/workflows
   *   before()          free memory, say what is in the way; false = do not start (it said why)
   *   tune(graph)       the app's memory options
   *   keep(build, meta) save the take as a result, build(output folder) -> its graph; -> { file, meta }
   *   onKept(result)    open the new song
   * }
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.ov = new Overlay('retake-view', 'Retake a part');
    this.ov.onClose = () => this.#leave();
    this.body = h('div.rt-body');
    this.ov.root.append(overlayTop('Retake a part', () => this.close()), this.body);
    this.takes = [];
    this.audio = new Map(); // 'song' | prompt id -> <audio>
    this.waves = new Map(); // same keys -> peaks
    const c = hooks.comfy;
    c.addEventListener('progress', (e) => this.#progress(e.detail));
    for (const ev of ['execution_success', 'execution_error', 'execution_interrupted']) c.addEventListener(ev, (e) => { const t = this.#take(e.detail?.prompt_id); if (t) this.#check(t); });
    c.addEventListener('connection', (e) => { if (e.detail.connected && this.ov.isOpen) this.#checkAll(); });
    this.ro = new ResizeObserver(() => this.#draw());
  }

  get root() { return this.ov.root; }
  close() { this.ov.close(); }

  async open(file, meta) {
    this.#leave();
    this.file = file; this.song = meta; this.key = songKey(file, meta);
    this.takes = []; this.sel = 'song'; this.picked = false; this.loop = false; this.busy = false;
    this.duration = 0; this.part = null; this.count = 2; this.lyrics = meta.params.lyrics;
    this.token = {};
    this.ov.show();
    const token = this.token;
    const s = this.#stored();
    this.body.replaceChildren(h('p.rt-lead', {}, 'Loading the song…'));
    const [ok] = await Promise.all([this.#load('song', file), s && Promise.all(s.takes.map((t) => this.#alive(t)))]);
    if (token !== this.token) return;
    if (!ok) { this.body.replaceChildren(h('p.ap-error', { role: 'alert' }, 'This song cannot be opened here')); return; }
    if (s) { this.part = s.part; this.lyrics = s.lyrics; this.count = s.count; this.takes = s.takes.filter((t) => t.status !== 'gone'); }
    this.part = clampPart(this.part || firstPart(this.duration), this.duration);
    if (this.takes.length) { this.#showPick(); this.#checkAll(); } else this.#showMark();
  }

  // ---- the takes, remembered on this device ----------------------------------
  #stored() {
    try { const s = JSON.parse(localStorage.getItem(STORE)); return s?.key === this.key && Array.isArray(s.takes) && s.part ? s : null; } catch { return null; }
  }
  #store() {
    try {
      if (!this.takes.length) { if (this.#stored()) localStorage.removeItem(STORE); return; }
      localStorage.setItem(STORE, JSON.stringify({ key: this.key, part: this.part, lyrics: this.lyrics, count: this.count, takes: this.takes.map(({ progress, ...t }) => t) }));
    } catch { /* storage full or blocked: the takes just do not survive a reload */ }
  }
  /** A finished take's file is gone once ComfyUI has restarted. */
  async #alive(t) {
    if (t.status !== 'done') return;
    try { const r = await fetch(viewUrl(t.file), { headers: { Range: 'bytes=0-0' } }); r.body?.cancel?.().catch?.(() => {}); if (r.status === 404) t.status = 'gone'; } catch { /* no answer now: keep it */ }
  }

  // ---- sound -------------------------------------------------------------------
  /** One <audio> per version, all kept loaded, so switching stays at the same moment. -> can it be played? */
  #load(id, file) {
    if (this.audio.has(id)) return Promise.resolve(true);
    const a = new Audio(); a.preload = 'auto';
    this.audio.set(id, a);
    const ready = new Promise((resolve) => {
      a.addEventListener('loadedmetadata', () => { if (id === 'song' && Number.isFinite(a.duration)) this.duration = a.duration; resolve(true); }, { once: true });
      a.addEventListener('error', () => { if (a.getAttribute('src')) resolve(false); }, { once: true });
    });
    for (const ev of ['play', 'pause', 'ended']) a.addEventListener(ev, () => { if (this.audio.get(this.sel) === a) this.#tick(); });
    a.src = viewUrl(file);
    this.#wave(id, file);
    return ready;
  }
  async #wave(id, file) {
    const token = this.token;
    try {
      const buf = await (await fetch(viewUrl(file))).arrayBuffer();
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      try {
        const d = await ctx.decodeAudioData(buf);
        if (token !== this.token) return;
        this.waves.set(id, peaks(Array.from({ length: d.numberOfChannels }, (_, i) => d.getChannelData(i)), 600));
      } finally { ctx.close?.(); }
      this.#draw();
    } catch { /* a flat wave; it still plays */ }
  }
  get now() { return this.audio.get(this.sel); }
  #inPart(t) { return t >= this.shown.from - 0.05 && t < this.shown.to; }
  /** The part on screen: the one being marked, or the one the shown take redid. */
  get shown() { const t = this.stage === 'pick' && (this.#take(this.sel) || this.takes.at(-1)); return t ? { from: t.from, to: t.to } : this.part; }

  #toggle() {
    const a = this.now; if (!a) return;
    if (!a.paused) return a.pause();
    if ((this.stage === 'mark' || this.loop) && !this.#inPart(a.currentTime)) a.currentTime = this.shown.from;
    a.play().catch(() => {});
    this.#follow();
  }
  /** While it plays: move the line, stop (or go round) at the end of the part. */
  #follow() {
    cancelAnimationFrame(this.raf);
    const step = () => {
      const a = this.now;
      if (!a || !this.ov.isOpen) return;
      const { from, to } = this.shown;
      if (!a.paused && (this.stage === 'mark' || this.loop) && a.currentTime >= to) {
        if (this.stage === 'mark') { a.pause(); a.currentTime = from; } else a.currentTime = from;
      }
      this.#tick();
      if (!a.paused && !a.ended) this.raf = requestAnimationFrame(step);
      else if (a.ended && this.loop) { a.currentTime = from; a.play().catch(() => {}); this.raf = requestAnimationFrame(step); }
    };
    this.raf = requestAnimationFrame(step);
  }
  #select(id) {
    const old = this.now, a = this.audio.get(id);
    if (!a || id === this.sel) return;
    const playing = old && !old.paused, at = old?.currentTime || 0;
    this.sel = id;
    old?.pause();
    try { a.currentTime = at; } catch { /* not loaded yet: from the start */ }
    if (playing) { a.play().catch(() => {}); this.#follow(); }
    this.#paintPick();
  }

  // ---- step 1: mark the part -----------------------------------------------------
  #showMark() {
    this.stage = 'mark'; this.#pause(); this.sel = 'song';
    const grip = (end, label) => h(`button.rt-grip.${end}`, { type: 'button', role: 'slider', 'aria-label': label, dataset: { grip: end },
      onpointerdown: (e) => this.#drag(e, end),
      onkeydown: (e) => { const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key]; if (d) { e.preventDefault(); this.#setPart({ ...this.part, [end]: this.part[end] + d * (e.shiftKey ? 5 : 0.5) }, end); } } });
    this.grips = { from: grip('from', 'Start of the part'), to: grip('to', 'End of the part') };
    const time = (end, label) => {
      const el = h('input.lt-input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': label, dataset: { act: `retake-${end}` },
        onchange: () => { const v = readTime(el.value); if (v === null) toast('Type a time like 0:19'); this.#setPart(v === null ? this.part : typedPart(this.part, end, v, this.duration), end); } });
      return el;
    };
    this.times = { from: time('from', 'From'), to: time('to', 'To') };
    this.num = h('span.num', { 'aria-live': 'polite', style: { width: '48px' } });
    const step = (d, icon, label) => h('button.btn', { type: 'button', 'aria-label': label, dataset: { act: d < 0 ? 'fewer' : 'more-takes' }, onclick: () => { this.count = Math.min(MAX_TAKES, Math.max(1, this.count + d)); this.#paintMark(); } }, h(`i.i.${icon}`));
    this.less = step(-1, 'i-minus', 'Fewer takes'); this.more = step(1, 'i-plus', 'More takes');
    const words = !isInstrumental(this.song.params.lyrics);
    this.words = words ? h('textarea.lt-input.rt-words', { rows: 9, maxlength: 4000, 'aria-label': 'Lyrics', dataset: { act: 'retake-lyrics' }, oninput: () => { this.lyrics = this.words.value; } }) : null;
    if (words) this.words.value = this.lyrics;
    this.makeBtn = h('button.btn.primary', { type: 'button', dataset: { act: 'make' }, onclick: () => this.#make(this.count, { fresh: true }) });
    this.body.replaceChildren(
      h('h2.rt-h', {}, 'Which part should change?'),
      h('p.rt-lead', {}, 'Drag the two handles. Everything outside them stays exactly as it is.'),
      this.#waveBox(this.grips.from, this.grips.to),
      h(`div.rt-two${words ? '' : '.one'}`, {},
        h('div.rt-col', {},
          h('div.rt-row', {}, this.playBtn = this.#playButton(), this.timeEl = h('span.ap-time.grow')),
          h('div.rt-times', {}, h('div', {}, h('div.lt-label', {}, h('span', {}, 'From')), this.times.from), h('div', {}, h('div.lt-label', {}, h('span', {}, 'To')), this.times.to)),
          h('div.rt-row', {}, h('span.grow', {}, 'How many takes'), h('div.stepper', {}, this.less, this.num, this.more))),
        words ? h('div.rt-col', {}, h('div.lt-label', {}, h('span', {}, 'Lyrics'), h('span', {}, 'Change them only if you want to')), this.words) : null),
      h('div.lb-cta', {}, this.makeBtn, this.takes.length ? h('button.btn', { type: 'button', dataset: { act: 'back-to-takes' }, onclick: () => this.#showPick() }, 'Back to my takes') : null),
      h('p.rt-note', {}, `${takeTime(this.duration)} each. The ${words ? 'voice, style' : 'style'} and speed stay the same.`));
    this.root.scrollTop = 0; this.body.scrollTop = 0;
    this.#paintMark();
  }
  #setPart(p, moved) { this.part = clampPart(p, this.duration, moved); this.#paintMark(); }
  #drag(e, end) {
    if (e.button) return;
    e.preventDefault();
    const grip = this.grips[end], box = this.box.getBoundingClientRect();
    grip.focus({ preventScroll: true });
    grip.setPointerCapture?.(e.pointerId);
    const off = e.clientX - (box.left + this.part[end] / this.duration * box.width); // where on the handle it was caught
    const move = (ev) => {
      const t = (ev.clientX - off - box.left) / box.width * this.duration;
      // a handle stops at the other one; it does not push it along
      this.#setPart({ ...this.part, [end]: end === 'from' ? Math.min(t, this.part.to - MIN_PART) : Math.max(t, this.part.from + MIN_PART) }, end);
    };
    const up = () => { grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up); };
    grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
  }
  #paintMark() {
    const { from, to } = this.part;
    this.times.from.value = fmtTime(from + 0.001); this.times.to.value = fmtTime(to + 0.001);
    this.tag.textContent = plural(Math.max(1, Math.round(to - from)), 'second');
    for (const end of ['from', 'to']) {
      const g = this.grips[end];
      g.setAttribute('aria-valuemin', '0'); g.setAttribute('aria-valuemax', String(Math.round(this.duration)));
      g.setAttribute('aria-valuenow', String(Math.round(this.part[end]))); g.setAttribute('aria-valuetext', fmtTime(this.part[end]));
    }
    this.num.textContent = String(this.count);
    this.less.disabled = this.count <= 1; this.more.disabled = this.count >= MAX_TAKES;
    this.makeBtn.textContent = this.busy ? 'Starting…' : `Make ${plural(this.count, 'take')}`;
    this.makeBtn.disabled = this.busy;
    this.#tick(); this.#draw();
  }

  // ---- step 2: make the takes ------------------------------------------------------
  async #make(n, { fresh = false } = {}) {
    if (this.busy) return;
    this.busy = true; this.#pause(); this.#paint();
    const token = this.token, last = this.takes.at(-1);
    // "Make 2 more" repeats what the takes on screen were made with, not what the first step shows now
    const how = fresh ? { ...this.part, lyrics: this.lyrics } : { from: last.from, to: last.to, lyrics: last.lyrics };
    let sent = 0;
    try {
      if (await this.hooks.before() === false || token !== this.token) return;
      const preset = this.hooks.preset();
      if (!preset) throw new Error('The ACE-Step 1.5 XL preset is missing');
      for (let i = 0; i < n; i++) {
        const seed = randomSeed();
        const graph = buildRetake(preset, { file: this.file, song: this.song, seed, ...how });
        const r = await this.hooks.comfy.queuePrompt(this.hooks.tune(graph));
        if (token !== this.token) { await this.#drop([r.prompt_id]); return; } // closed while it was being sent
        if (!sent++ && fresh) { this.#forget(this.takes); this.takes = []; this.picked = false; this.sel = 'song'; }
        this.takes.push({ id: r.prompt_id, seed, ...how, status: 'queued', at: Date.now() });
        this.#store();
      }
    } catch (e) {
      toast(e instanceof TypeError ? 'ComfyUI is not reachable, start it first' : e.message, 8000);
    } finally {
      if (token === this.token) {
        this.busy = false;
        if (sent) { this.#showPick(); this.#checkAll(); } else this.#paint();
      }
    }
  }
  #take(id) { return this.takes.find((t) => t.id === id); }
  #progress(d) {
    const t = this.#take(d?.prompt_id);
    if (!t || !active(t)) return;
    t.status = 'running';
    // the text step reports too (it writes the plan first): only a sampler's 20+ steps move the number
    if (d.max >= 20 && d.max <= 100) t.progress = d.value / d.max;
    if (this.stage === 'pick') this.#paintPick();
  }
  /** What became of a take, from ComfyUI's history (live messages can be missed while a phone sleeps). */
  async #check(t) {
    if (!active(t) || t.checking) return;
    t.checking = true;
    const token = this.token, c = this.hooks.comfy;
    try {
      let rec = await c.history(t.id).catch(() => null);
      if (!rec && Date.now() - t.at > LOST_MS) {
        const q = await c.queueState().catch(() => null);
        if (q && !q.has(t.id)) { rec = await c.history(t.id).catch(() => null); if (!rec) { t.status = 'error'; t.error = 'ComfyUI was restarted before it was done'; } }
      }
      if (rec && active(t)) {
        const file = stampOutputs(splitOutputs(rec.outputs), t.id).files.find((f) => f.kind === 'audio');
        const msg = (type) => (rec.status?.messages || []).find((m) => m?.[0] === type);
        if (file) { t.file = file; t.status = 'done'; } else if (msg('execution_interrupted')) t.status = 'stopped';
        else if (rec.status?.status_str === 'error' || rec.status?.completed) { t.status = 'error'; t.error = msg('execution_error')?.[1]?.exception_message || 'ComfyUI could not make it'; }
      }
    } finally { delete t.checking; }
    if (token !== this.token || active(t)) return;
    if (t.status !== 'done') { this.takes = this.takes.filter((x) => x !== t); if (t.status === 'error') toast(`That take did not work: ${String(t.error).trim()}`, 8000); }
    this.#store();
    if (this.stage !== 'pick') return;
    if (!this.takes.length) return this.#showMark();
    if (t.status === 'done') {
      await this.#load(t.id, t.file);
      if (token !== this.token || this.stage !== 'pick') return;
      if (!this.picked && this.now?.paused) { this.picked = true; this.#select(t.id); }
    }
    this.#paintPick();
  }
  #checkAll() {
    clearTimeout(this.poll);
    for (const t of this.takes) if (active(t)) this.#check(t);
    if (this.ov.isOpen && this.takes.some(active)) this.poll = setTimeout(() => this.#checkAll(), POLL_MS);
  }
  /** Only this screen's own jobs are stopped. */
  async #drop(ids) {
    const c = this.hooks.comfy;
    await c.deleteQueued(ids).catch(() => {});
    const q = await c.queueState().catch(() => null);
    for (const id of ids) if (q?.has(id)) await c.interrupt(id).catch(() => {});
  }
  async #stop() {
    const going = this.takes.filter(active);
    this.takes = this.takes.filter((t) => !active(t));
    this.#store();
    if (this.takes.length) this.#paintPick(); else this.#showMark();
    await this.#drop(going.map((t) => t.id));
  }

  // ---- step 3: pick one --------------------------------------------------------------
  #showPick() {
    this.stage = 'pick'; this.#pause();
    const token = this.token;
    for (const t of this.takes) if (t.status === 'done') this.#load(t.id, t.file).then(() => { if (token === this.token && this.stage === 'pick') this.#paintPick(); });
    const first = this.takes.find((t) => t.status === 'done');
    if (first) { this.sel = first.id; this.picked = true; }
    this.head2 = h('h2.rt-h'); this.lead = h('p.rt-lead');
    this.seg = h('div.lt-seg.rt-versions', { role: 'group', 'aria-label': 'Version' });
    this.loopBtn = h('button.btn.rt-loop', { type: 'button', dataset: { act: 'loop' }, onclick: () => { this.loop = !this.loop; if (this.loop && this.now && !this.#inPart(this.now.currentTime)) this.now.currentTime = this.shown.from; this.#paintPick(); } }, h('i.i.i-repeat'), 'Just the new part');
    this.keepBtn = h('button.btn.primary', { type: 'button', dataset: { act: 'keep' }, onclick: () => this.#keep() });
    this.againBtn = h('button.btn', { type: 'button', dataset: { act: 'again' }, onclick: () => (this.takes.some(active) ? this.#stop() : this.#make(this.count)) });
    this.changeBtn = h('button.btn', { type: 'button', dataset: { act: 'change-part' }, onclick: () => this.#showMark() }, 'Change the part');
    this.body.replaceChildren(this.head2, this.lead, this.seg, this.#waveBox(),
      h('div.rt-row', {}, this.playBtn = this.#playButton(), this.timeEl = h('span.ap-time.grow'), this.loopBtn),
      h('div.lb-cta', {}, this.keepBtn, this.againBtn, this.changeBtn),
      h('p.rt-note', {}, 'The take you keep is saved as a new song next to the original. The original is never changed.'));
    this.body.scrollTop = 0;
    this.#paintPick();
  }
  #paintPick() {
    if (this.stage !== 'pick') return;
    const done = this.takes.some((t) => t.status === 'done'), going = this.takes.some(active);
    this.head2.textContent = done ? 'Which one do you like?' : 'Making your takes';
    this.lead.textContent = done ? 'Tap to switch while it plays. It keeps its place, so you hear the same moment in each one.' : 'You can close this. The PC keeps going, and the takes are here when you open Retake on this song again.';
    const had = document.activeElement?.closest?.('.rt-versions') ? document.activeElement.dataset.v : null;
    const btn = (id, label, off) => h(`button${this.sel === id ? '.on' : ''}`, { type: 'button', disabled: off, 'aria-pressed': String(this.sel === id), dataset: { v: id }, onclick: () => { this.picked = true; this.#select(id); } }, label);
    this.seg.replaceChildren(btn('song', 'Original', false), ...this.takes.map((t, i) => btn(t.id, t.status === 'done' ? `Take ${i + 1}` : `Take ${i + 1} · ${t.progress ? `${Math.round(t.progress * 100)}%` : '…'}`, t.status !== 'done')));
    this.seg.style.setProperty('--rt-n', String(Math.min(this.takes.length + 1, 5)));
    if (had) [...this.seg.children].find((b) => b.dataset.v === had)?.focus({ preventScroll: true });
    const n = this.takes.findIndex((t) => t.id === this.sel);
    this.keepBtn.textContent = this.saving ? 'Saving…' : n >= 0 ? `Keep take ${n + 1}` : done ? 'Pick a take to keep' : 'Keep a take';
    this.keepBtn.disabled = n < 0 || !!this.saving || this.busy;
    this.againBtn.replaceChildren(...(going ? ['Stop'] : [h('i.i.i-rotate-ccw'), this.busy ? 'Starting…' : `Make ${plural(this.count, 'more take')}`]));
    this.againBtn.hidden = !going && this.takes.length + this.count > MAX_SHOWN;
    this.againBtn.disabled = this.busy || !!this.saving;
    this.changeBtn.hidden = going; this.changeBtn.disabled = this.busy || !!this.saving;
    this.loopBtn.classList.toggle('on', this.loop); this.loopBtn.setAttribute('aria-pressed', String(this.loop));
    this.tag.textContent = 'New part';
    this.#tick(); this.#draw();
  }
  async #keep() {
    const t = this.#take(this.sel); if (!t || this.saving) return;
    const token = this.token;
    this.saving = true; this.#pause(); this.#paintPick();
    try {
      const preset = this.hooks.preset();
      const r = await this.hooks.keep((prefix) => buildKeep(preset, t.file, prefix), keptMeta(this.song, t));
      toast('Saved as a new song');
      if (token !== this.token) return;
      this.takes = []; this.#store();
      this.hooks.onKept(r);
    } catch (e) { toast(e instanceof TypeError ? 'ComfyUI is not reachable, start it first' : e.message, 8000); } finally { this.saving = false; if (token === this.token && this.ov.isOpen) this.#paintPick(); }
  }

  // ---- shared pieces --------------------------------------------------------------------
  #paint() { if (this.stage === 'mark') this.#paintMark(); else this.#paintPick(); }
  #playButton() { return h('button.btn.ap-play', { type: 'button', 'aria-label': 'Play', dataset: { act: 'play' }, onclick: () => this.#toggle() }, h('i.i.i-play')); }
  #waveBox(...grips) {
    this.canvas = h('canvas', { 'aria-hidden': 'true' });
    this.tag = h('span.rt-tag'); this.line = h('i.rt-line');
    this.mark = h(`div.rt-part${grips.length ? '' : '.quiet'}`, {}, this.tag, ...grips);
    this.box = h('div.rt-wave', { onclick: (e) => { if (e.target.closest('.rt-grip')) return; const a = this.now, r = this.box.getBoundingClientRect(); if (a && this.stage === 'pick') { a.currentTime = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * this.duration; this.#tick(); } } },
      this.canvas, this.mark, this.line, h('div.rt-ends', {}, h('span', {}, '0:00'), h('span', {}, fmtTime(this.duration))));
    this.ro.disconnect(); this.ro.observe(this.canvas);
    return this.box;
  }
  /** The play button, the clock and the line. */
  #tick() {
    const a = this.now; if (!a || !this.playBtn || !this.part) return;
    const on = !a.paused && !a.ended, at = a.currentTime || 0;
    if (this.playBtn.classList.contains('on') !== on) {
      this.playBtn.classList.toggle('on', on);
      this.playBtn.replaceChildren(h(`i.i.${on ? 'i-pause' : 'i-play'}`));
      this.playBtn.setAttribute('aria-label', on ? 'Pause' : 'Play');
    }
    this.timeEl.textContent = this.stage === 'mark' && !on ? 'Play this part' : `${fmtTime(at)} / ${fmtTime(this.duration)}`;
    this.line.hidden = this.stage === 'mark' && !on;
    this.line.style.left = `${this.duration ? Math.min(100, at / this.duration * 100) : 0}%`;
    if (this.stage === 'pick') this.#draw();
  }
  #draw() {
    const c = this.canvas; if (!c?.isConnected || !this.part || !this.duration) return;
    const { from, to } = this.shown, d = this.duration;
    this.mark.style.left = `${from / d * 100}%`; this.mark.style.width = `${(to - from) / d * 100}%`;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(c.clientWidth * dpr)), hh = Math.max(1, Math.round(c.clientHeight * dpr));
    if (c.width !== w || c.height !== hh) { c.width = w; c.height = hh; }
    const g = c.getContext('2d'), p = this.waves.get(this.sel) || this.waves.get('song');
    g.clearRect(0, 0, w, hh);
    const bars = Math.max(1, Math.floor(w / (3 * dpr))), at = (this.now?.currentTime || 0) / d;
    for (let i = 0; i < bars; i++) {
      const x = i / bars, v = p ? p[Math.min(p.length - 1, Math.floor(x * p.length))] : 0, bh = Math.max(2 * dpr, v * hh * 0.95);
      g.fillStyle = (this.stage === 'mark' ? x * d >= from && x * d < to : x < at) ? '#ffffff' : '#55565e';
      g.fillRect(i * 3 * dpr, (hh - bh) / 2, 2 * dpr, bh);
    }
  }
  #pause() { for (const a of this.audio.values()) a.pause(); }
  #forget(takes) { for (const t of takes) { const a = this.audio.get(t.id); if (a) { a.pause(); a.removeAttribute('src'); a.load(); } this.audio.delete(t.id); this.waves.delete(t.id); } }
  #leave() {
    this.token = null; this.stage = null; this.saving = false;
    clearTimeout(this.poll); cancelAnimationFrame(this.raf); this.ro.disconnect();
    for (const a of this.audio.values()) { a.pause(); a.removeAttribute('src'); a.load(); }
    this.audio.clear(); this.waves.clear();
    this.body.replaceChildren();
  }
}
