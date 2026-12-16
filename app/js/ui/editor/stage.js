// stage.js - plays an edit in the preview. The sound card's clock is the master.
// Three video players take turns (clip i uses player i % 3): the next clip is
// loaded 2.5 s early and started, hidden and silent, 0.4 s before its cut, then
// run a little faster or slower so it reaches its first picture exactly on it.
// Scrubbing shows the filmstrip picture while the timeline moves and the real
// frame when it stops.
import { h } from '../dom.js';
import { layout, clipAt, transAfter, frameSize, PAD } from '../../lib/edit-model.js';
import { drawTitles } from './title-draw.js';

const PRE = 0.4, PRELOAD = 2.5;

export class Stage {
  /** media: MediaStore. onState(): playing / paused changed. */
  constructor(media, onState = () => {}) {
    this.media = media; this.onState = onState;
    this.doc = null; this.T = 0; this.playing = false; this.started = false; this.run = 0; this.lead = -1; this.seekToken = 0; this.c0 = 0;
    this.players = [0, 1, 2].map(() => {
      const v = h('video.ed-layer', { preload: 'auto' });
      v.playsInline = true; v.setAttribute('playsinline', ''); v.disablePictureInPicture = true;
      return { v, clip: null, swap: false, gain: null };
    });
    this.images = [0, 1, 2].map(() => h('img.ed-layer', { alt: '', draggable: false }));
    this.still = h('div.ed-still', { hidden: true });
    this.titles = h('canvas.ed-titles');
    this.msg = h('div.ed-stage-msg', { hidden: true });
    this.frame = h('div.ed-frame', {}, ...this.players.map((p) => p.v), ...this.images, this.still, this.titles, this.msg);
    this.root = h('div.ed-stage', { onclick: () => this.toggle() }, this.frame);
    this.musicNodes = []; this.musicBuf = new Map();
    this.ro = new ResizeObserver(() => this.#fit());
    this.ro.observe(this.root);
  }

  /** The frame keeps the edit's shape inside the space there is. */
  #fit() {
    if (!this.doc) return;
    const [W, H] = frameSize(this.doc), r = this.root.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const s = Math.min(r.width / W, r.height / H);
    this.frame.style.width = `${Math.floor(W * s)}px`;
    this.frame.style.height = `${Math.floor(H * s)}px`;
  }

  get total() { return this.doc ? layout(this.doc).total : 0; }

  setDoc(doc) {
    this.doc = doc;
    this.L = layout(doc);
    this.#fit();
    this.titleKey = null;
    if (this.playing) this.pause();
    for (const p of this.players) p.clip = null;
    this.T = Math.max(0, Math.min(this.T, Math.max(0, this.L.total - 0.05)));
  }

  destroy() { this.pause(); this.seekToken++; this.ro.disconnect(); for (const p of this.players) { p.v.removeAttribute('src'); p.v.load(); } this.ctx?.close().catch(() => {}); this.ctx = null; }

  // ---------- sound ----------
  #audio() {
    if (this.ctx) return;
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    for (const p of this.players) { p.gain = this.ctx.createGain(); this.ctx.createMediaElementSource(p.v).connect(p.gain).connect(this.ctx.destination); p.gain.gain.value = 0; }
  }

  async #buffer(src) {
    const m = this.media.get(src);
    if (m?.state !== 'ready') return null;
    if (!this.musicBuf.has(m.url)) this.musicBuf.set(m.url, fetch(m.url).then((r) => r.arrayBuffer()).then((b) => this.ctx.decodeAudioData(b)).catch(() => null));
    return this.musicBuf.get(m.url);
  }

  async #startMusic(run) {
    this.#stopMusic();
    const total = this.L.total;
    for (const c of this.doc.music) {
      if (c.start >= total) continue;
      const buf = await this.#buffer(c.src);
      if (!buf || run !== this.run || !this.started) continue;
      const T = this.ctx.currentTime - this.c0, end = Math.min(c.start + c.len, total);
      if (end - T < 0.05) continue;
      const node = this.ctx.createBufferSource(), gain = this.ctx.createGain();
      node.buffer = buf; node.connect(gain).connect(this.ctx.destination);
      const at = (t) => this.c0 + t; // edit time -> audio clock
      const g = gain.gain, fi = Math.min(c.fi, c.len), fo = Math.min(c.fo, end - c.start);
      const level = (t) => c.vol * Math.min(1, fi ? (t - c.start) / fi : 1, fo ? (end - t) / fo : 1);
      const from = Math.max(T, c.start);
      g.setValueAtTime(Math.max(0, level(from)), at(from));
      if (fi && from < c.start + fi) g.linearRampToValueAtTime(level(c.start + fi), at(c.start + fi));
      if (fo && end - fo > from) g.setValueAtTime(c.vol, at(Math.max(end - fo, c.start + fi)));
      if (fo) g.linearRampToValueAtTime(0, at(end));
      node.start(at(from), c.in + (from - c.start), end - from);
      this.musicNodes.push(node);
    }
  }
  #stopMusic() { for (const n of this.musicNodes) { try { n.stop(); } catch {} } this.musicNodes = []; }

  #clipGain(i, t) {
    const c = this.doc.video[i], into = t - this.L.starts[i];
    return c.vol * Math.max(0, Math.min(1, c.fi ? into / c.fi : 1, c.fo ? (c.len - into) / c.fo : 1));
  }

  // ---------- players ----------
  #ready(i) { return this.media.get(this.doc.video[i]?.src)?.state === 'ready'; }
  /** Clip i in its player / picture, a video standing at timeline time t. */
  #load(i, t) {
    const c = this.doc.video[i], m = this.media.get(c.src);
    if (c.kind === 'image') {
      const img = this.images[i % 3];
      if (m?.state === 'ready' && img.getAttribute('src') !== m.url) img.src = m.url;
      return { el: img, image: true };
    }
    const p = this.players[i % 3];
    if (m?.state !== 'ready') return { el: p.v, p, missing: true };
    const want = PAD + c.in + (t - this.L.starts[i]);
    if (p.clip !== c.id || p.v.getAttribute('src') !== m.url) {
      p.clip = c.id; p.v.pause(); p.swap = false; p.v.playbackRate = 1;
      if (p.v.getAttribute('src') !== m.url) p.v.src = m.url;
      p.v.currentTime = want;
    } else if (t != null && Math.abs(p.v.currentTime - want) > 0.01) p.v.currentTime = want;
    return { el: p.v, p };
  }

  /** Which pictures show, and how strongly. */
  #paint(layers) {
    for (const el of [...this.players.map((p) => p.v), ...this.images]) {
      const l = layers.find((x) => x.el === el);
      el.style.opacity = l ? l.o : 0;
      el.style.zIndex = l ? l.z : 0;
    }
  }
  /** The layers at time t for lead clip i (two during a transition). */
  #layers(i, t, cur, old) {
    const tr = i > 0 ? transAfter(this.doc.video, i - 1) : null;
    const k = tr ? (t - this.L.starts[i]) / tr.d : 1;
    if (!tr || k >= 1 || !old) return [{ el: cur.el, o: 1, z: 2 }];
    if (tr.type === 'black') return [{ el: old.el, o: Math.max(0, 1 - 2 * k), z: 2 }, { el: cur.el, o: Math.max(0, 2 * k - 1), z: 3 }];
    return [{ el: old.el, o: 1, z: 2 }, { el: cur.el, o: Math.max(0, k), z: 3 }];
  }

  #title(t) {
    const on = this.doc.text.filter((x) => t >= x.start && t < x.start + x.len);
    const size = frameSize(this.doc);
    const key = JSON.stringify([on, size]);
    if (key !== this.titleKey) { this.titleKey = key; drawTitles(this.titles, on, size); }
  }

  #say(text) { this.msg.hidden = !text; this.msg.textContent = text || ''; }
  #problem(i) {
    const m = this.media.get(this.doc.video[i]?.src);
    return !m || m.state === 'preparing' ? 'Getting this clip ready…' : m.state === 'downloading' ? 'Downloading to this device…' : m.state === 'missing' ? 'This file is gone from the PC' : m.state === 'error' ? `Could not load this clip: ${m.error || ''}` : '';
  }

  // ---------- paused: show the frame at t ----------
  async show(t) {
    if (!this.doc) return;
    const token = ++this.seekToken;
    this.T = Math.max(0, Math.min(this.L.total - 0.01, t || 0));
    this.#title(this.T);
    const i = clipAt(this.doc, this.T, this.L);
    if (i < 0) { this.#paint([]); this.still.hidden = true; this.#say(''); return; }
    this.#say(this.#problem(i));
    const tr = i > 0 ? transAfter(this.doc.video, i - 1) : null;
    const old = tr && this.T - this.L.starts[i] < tr.d ? this.#load(i - 1, this.T) : null;
    const cur = this.#load(i, this.T);
    this.lead = i;
    const wait = (x) => new Promise((done) => {
      if (x.image) return x.el.complete ? done() : x.el.addEventListener('load', done, { once: true });
      if (x.missing || (!x.el.seeking && x.el.readyState >= 2)) return done();
      const end = () => { clearTimeout(timer); x.el.removeEventListener('seeked', end); x.el.removeEventListener('loadeddata', again); done(); };
      const again = () => { if (!x.el.seeking) end(); };
      const timer = setTimeout(end, 4000);
      x.el.addEventListener('seeked', end); x.el.addEventListener('loadeddata', again);
    });
    this.#paint(this.#layers(i, this.T, cur, old));
    await Promise.all([wait(cur), old ? wait(old) : null]);
    if (token !== this.seekToken) return;
    this.still.hidden = true;
  }

  /** While the timeline moves: the filmstrip picture at t, no seeking. */
  scrub(t) {
    this.seekToken++;
    this.T = Math.max(0, Math.min(this.L.total - 0.01, t));
    this.#title(this.T);
    const i = clipAt(this.doc, this.T, this.L);
    if (i < 0) return;
    const c = this.doc.video[i], m = this.media.get(c.src);
    this.#say(this.#problem(i));
    if (m?.state !== 'ready') { this.still.hidden = true; return; }
    this.still.hidden = false;
    const w = this.frame.clientWidth, ht = this.frame.clientHeight;
    if (c.kind === 'image') { Object.assign(this.still.style, { backgroundImage: `url(${m.url})`, backgroundSize: 'contain', backgroundPosition: 'center', width: `${w}px`, height: `${ht}px`, left: '0', top: '0' }); return; }
    // one filmstrip cell is a 16:9 centre crop of the picture: drawn where that crop sits
    const aspect = m.width / m.height || 16 / 9, fit = Math.min(w / aspect, ht), pw = fit * aspect, ph = fit;
    const cell = 16 / 9, sw = aspect > cell ? ph * cell : pw, sh = aspect > cell ? ph : pw / cell;
    const frames = m.strip?.frames || 1;
    const n = Math.max(0, Math.min(frames - 1, Math.floor((c.in + this.T - this.L.starts[i]) * (m.strip?.rate || 2))));
    Object.assign(this.still.style, { backgroundImage: `url(${m.stripUrl})`, width: `${sw}px`, height: `${sh}px`, left: `${(w - sw) / 2}px`, top: `${(ht - sh) / 2}px`, backgroundSize: `${frames * sw}px ${sh}px`, backgroundPosition: `${-n * sw}px 0` });
  }

  // ---------- play ----------
  toggle() { if (this.playing) this.pause(); else this.play(); }

  async play() {
    if (!this.doc?.video.length || this.playing) return;
    this.#audio();
    await this.ctx.resume();
    if (this.T >= this.L.total - 0.1) this.T = 0;
    const run = ++this.run;
    this.seekToken++;
    this.playing = true; this.started = false; this.still.hidden = true; this.onState();
    const i = (this.lead = clipAt(this.doc, this.T, this.L));
    const t = this.T;
    const tr = i > 0 ? transAfter(this.doc.video, i - 1) : null;
    const old = tr && t - this.L.starts[i] < tr.d ? this.#load(i - 1, t) : null;
    const cur = this.#load(i, t);
    this.#paint(this.#layers(i, t, cur, old));
    this.#say(this.#problem(i));
    try { await Promise.all([cur, old].filter((x) => x?.p && !x.missing).map((x) => x.p.v.play())); } catch { if (run === this.run) this.pause(); return; }
    if (!this.playing || run !== this.run) return;
    for (const p of this.players) { p.gain.gain.value = 0; p.swap = false; }
    if (old?.p) old.p.swap = true;
    if (cur.p) cur.p.swap = true;
    this.c0 = this.ctx.currentTime - t;
    this.started = true; // only now does the clock mean anything
    this.#startMusic(run);
  }

  pause() {
    const was = this.playing;
    this.playing = false; this.started = false; this.run++;
    this.#stopMusic();
    for (const p of this.players) { p.v.pause(); p.v.playbackRate = 1; p.swap = false; }
    if (was) this.onState();
  }

  /** Called every screen frame: -> the time to show on the timeline. */
  tick() {
    if (!this.playing || !this.started) return this.T;
    const video = this.doc.video, starts = this.L.starts;
    this.T = this.ctx.currentTime - this.c0;
    if (this.T >= this.L.total) { this.pause(); this.show(this.L.total - 0.01); this.T = this.L.total; return this.T; }
    const T = this.T;
    const next = this.lead + 1;
    if (next < video.length) {
      const c = video[next], at = starts[next];
      if (c.kind === 'video' && this.#ready(next)) {
        const np = this.players[next % 3];
        if (T >= at - PRELOAD && np.clip !== c.id) this.#load(next, at - PRE);
        if (T >= at - PRE && np.clip === c.id && !np.swap) { np.swap = true; np.gain.gain.value = 0; np.v.play().catch(() => {}); }
        // still hidden and silent: faster or slower, to reach its first picture on the cut
        if (np.swap && T < at && !np.v.paused && np.v.readyState >= 3) np.v.playbackRate = Math.max(0.5, Math.min(2, 1 - (np.v.currentTime - (PAD + c.in - (at - T))) * 5));
      } else if (T >= at - PRELOAD && c.kind === 'image') this.#load(next, at);
      if (T >= at) { this.lead = next; const p = this.players[next % 3]; p.v.playbackRate = 1; }
    }
    const i = this.lead, c = video[i];
    const tr = i > 0 ? transAfter(video, i - 1) : null;
    const k = tr ? Math.min(1, (T - starts[i]) / tr.d) : 1;
    const cur = this.#element(i);
    const old = tr && k < 1 ? this.#element(i - 1) : null;
    if (cur.p) {
      const v = cur.p.v;
      if (cur.p.clip !== c.id && this.#ready(i)) this.#load(i, T);
      if (v.paused && this.#ready(i) && !v.ended) v.play().catch(() => {});
      cur.p.swap = true;
      cur.p.gain.gain.value = this.#clipGain(i, T) * k;
      // keep the picture on the sound clock
      if (!v.paused && v.readyState >= 3 && !v.seeking) {
        const off = v.currentTime - (PAD + c.in + (T - starts[i]));
        if (Math.abs(off) > 0.3) { v.currentTime = PAD + c.in + (T - starts[i]); v.playbackRate = 1; }
        else v.playbackRate = Math.abs(off) > 0.025 ? 1 - Math.max(-0.06, Math.min(0.06, off * 0.6)) : 1;
      }
    }
    if (old?.p) old.p.gain.gain.value = this.#clipGain(i - 1, T) * (1 - k);
    // players no longer on screen stop
    for (const p of this.players) {
      if (p === cur.p || p === old?.p || !p.swap || (next < video.length && p === this.players[next % 3] && p.clip === video[next].id)) continue;
      p.v.pause(); p.gain.gain.value = 0; p.swap = false;
    }
    // the new picture only takes over once it has one (never a black flash at a cut)
    const notYet = cur.p && !old && i > 0 && cur.p.v.readyState < 2;
    if (!notYet) this.#paint(this.#layers(i, T, cur, old));
    this.#title(T);
    this.#say(this.#problem(i));
    return T;
  }

  #element(i) { return this.doc.video[i].kind === 'image' ? { el: this.images[i % 3], image: true } : { el: this.players[i % 3].v, p: this.players[i % 3] }; }
}
