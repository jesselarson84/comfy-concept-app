// stage.js - plays an edit in the preview. The sound card's clock is the master.
// Every clip on screen or sounding has a video player of its own (players are
// reused); the next one is loaded 2.5 s early and started, hidden and silent,
// 0.4 s before it begins, then run a little faster or slower so it reaches its
// first picture exactly on time. Upper tracks are drawn over lower ones.
// Scrubbing shows the filmstrip picture while the timeline moves and the real
// frame when it stops.
import { h } from '../dom.js';
import { layout, heard, activeAt, opacityAt, gainAt, frameSize, PAD } from '../../lib/edit-model.js';
import { drawTitles } from './title-draw.js';

const PRE = 0.4, PRELOAD = 2.5, KEEP = 8; // KEEP: players kept before an idle one is reused
const MUSIC_WAIT = 4000; // ms Play waits at most for music that is still being decoded

export class Stage {
  /** media: MediaStore. onState(): playing / paused changed. */
  constructor(media, onState = () => {}, onEmpty = () => {}) {
    this.media = media; this.onState = onState; this.onEmpty = onEmpty;
    this.doc = null; this.T = 0; this.playing = false; this.started = false; this.run = 0; this.seekToken = 0; this.c0 = 0;
    this.players = []; // { v, id (clip), swap, gain }
    this.images = new Map(); // clip id -> <img>
    this.still = h('div.ed-still', { hidden: true });
    this.stills = []; // one picture per clip while scrubbing
    this.titles = h('canvas.ed-titles');
    this.msg = h('div.ed-stage-msg', { hidden: true });
    this.layers = h('div.ed-layers');
    this.frame = h('div.ed-frame', {}, this.layers, this.still, this.titles, this.msg);
    this.root = h('div.ed-stage', { onclick: () => this.toggle() }, this.frame);
    this.musicNodes = []; this.musicOn = new Set(); // clip ids started in this Play
    this.musicBuf = new Map(); // url -> { p: Promise<AudioBuffer|null>, done }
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
    for (const p of this.players) p.id = null;
    for (const [id, img] of this.images) if (!doc.video.some((c) => c.id === id)) { img.remove(); this.images.delete(id); }
    this.T = Math.max(0, Math.min(this.T, Math.max(0, this.L.total - 0.05)));
    this.#warmMusic();
  }

  /** A file arrived on this device (or failed): decode music ahead of Play, and join in when already playing. */
  mediaChanged() {
    this.#warmMusic();
    if (this.started) this.#startMusic(this.run);
  }

  destroy() { this.pause(); this.seekToken++; this.ro.disconnect(); for (const p of this.players) { p.v.removeAttribute('src'); p.v.load(); p.v.remove(); } this.players = []; this.ctx?.close().catch(() => {}); this.ctx = null; }

  // ---------- sound ----------
  #audio() {
    if (this.ctx) return;
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    for (const p of this.players) this.#wire(p);
  }
  #wire(p) {
    p.gain = this.ctx.createGain();
    this.ctx.createMediaElementSource(p.v).connect(p.gain).connect(this.ctx.destination);
    p.gain.gain.value = 0;
  }

  /** The decoded sound of a music file that is on this device, or null. Works before the first tap. */
  #buffer(src) {
    const m = this.media.get(src);
    if (m?.state !== 'ready') return null;
    let b = this.musicBuf.get(m.url);
    if (!b) {
      this.decoder ||= new OfflineAudioContext(2, 1, 48000);
      b = { done: false };
      b.p = fetch(m.url).then((r) => r.arrayBuffer()).then((x) => this.decoder.decodeAudioData(x)).catch(() => null).finally(() => { b.done = true; });
      this.musicBuf.set(m.url, b);
    }
    return b;
  }
  #warmMusic() { for (const c of this.doc?.music || []) this.#buffer(c.src); }

  /** Start every music clip that is not playing yet in this Play (each as soon as it is decoded). */
  #startMusic(run) { for (const c of this.doc.music) this.#startClip(c, run); }
  async #startClip(c, run) {
    const { len, fi, fo } = heard(c, this.L.total);
    const buf = len > 0 && await this.#buffer(c.src)?.p;
    if (!buf || run !== this.run || !this.started || this.musicOn.has(c.id)) return;
    const T = this.ctx.currentTime - this.c0, end = c.start + len;
    if (end - T < 0.05) return;
    this.musicOn.add(c.id);
    const node = this.ctx.createBufferSource(), gain = this.ctx.createGain();
    node.buffer = buf; node.connect(gain).connect(this.ctx.destination);
    const at = (t) => this.c0 + t; // edit time -> audio clock
    const g = gain.gain;
    const level = (t) => c.vol * Math.min(1, fi ? (t - c.start) / fi : 1, fo ? (end - t) / fo : 1);
    const from = Math.max(T, c.start);
    g.setValueAtTime(Math.max(0, level(from)), at(from));
    if (fi && from < c.start + fi) g.linearRampToValueAtTime(c.vol, at(c.start + fi));
    if (fo && end - fo > from) g.setValueAtTime(c.vol, at(end - fo));
    if (fo) g.linearRampToValueAtTime(0, at(end));
    node.start(at(from), c.in + (from - c.start), end - from);
    this.musicNodes.push(node);
  }
  #stopMusic() { for (const n of this.musicNodes) { try { n.stop(); } catch {} } this.musicNodes = []; this.musicOn.clear(); }

  // ---------- players and pictures ----------
  #ready(c) { return this.media.get(c.src)?.state === 'ready'; }

  /** A player for clip c: its own, else an idle one (not in `busy`), else a new one. */
  #player(c, busy) {
    let p = this.players.find((x) => x.id === c.id);
    if (p) return p;
    const idle = this.players.filter((x) => !busy.has(x.id));
    const url = this.media.get(c.src)?.url;
    p = idle.find((x) => x.v.getAttribute('src') === url) || idle.find((x) => !x.id) || (this.players.length >= KEEP ? idle[0] : null);
    if (!p) {
      const v = h('video.ed-layer', { preload: 'auto' });
      v.playsInline = true; v.setAttribute('playsinline', ''); v.disablePictureInPicture = true;
      p = { v, id: null, swap: false, gain: null };
      this.players.push(p); this.layers.append(v);
      if (this.ctx) this.#wire(p);
    }
    p.v.pause(); p.v.playbackRate = 1; p.swap = false; p.id = null;
    if (p.gain) p.gain.gain.value = 0;
    return p;
  }

  /** Clip c's picture, a video standing at timeline time t. */
  #load(c, t, busy) {
    const m = this.media.get(c.src);
    if (c.kind === 'image') {
      let img = this.images.get(c.id);
      if (!img) { img = h('img.ed-layer', { alt: '', draggable: false }); this.images.set(c.id, img); this.layers.append(img); }
      if (m?.state === 'ready' && img.getAttribute('src') !== m.url) { img.src = m.url; img.classList.toggle('see-through', !!m.alpha); }
      return { el: img, image: true, c };
    }
    const p = this.#player(c, busy);
    if (m?.state !== 'ready') { p.id = c.id; return { el: p.v, p, c, missing: true }; }
    const want = PAD + c.in + (t - c.start);
    if (p.id !== c.id || p.v.getAttribute('src') !== m.url) {
      p.id = c.id; p.v.pause(); p.swap = false; p.v.playbackRate = 1;
      if (p.v.getAttribute('src') !== m.url) p.v.src = m.url;
      p.v.currentTime = want;
    } else if (p.v.paused && Math.abs(p.v.currentTime - want) > 0.01) p.v.currentTime = want;
    return { el: p.v, p, c };
  }

  /** Which pictures show, how strongly, and in what order (later = on top). */
  #paint(layers) {
    const on = new Map(layers.map((l, z) => [l.el, { o: l.o, z: z + 1 }]));
    for (const el of this.layers.children) {
      const l = on.get(el);
      el.style.opacity = l ? l.o : 0;
      el.style.zIndex = l ? l.z : 0;
    }
  }

  #title(t) {
    const on = this.doc.text.filter((x) => t >= x.start && t < x.start + x.len);
    const size = frameSize(this.doc);
    const key = JSON.stringify([on, size]);
    if (key !== this.titleKey) { this.titleKey = key; drawTitles(this.titles, on, size); }
  }

  #noStills() { this.still.hidden = true; for (const el of this.stills) el.hidden = true; }
  #say(text) { this.msg.hidden = !text; this.msg.textContent = text || ''; }
  #problem(c) {
    const m = this.media.get(c?.src);
    return !m || m.state === 'preparing' ? 'Getting this clip ready…' : m.state === 'downloading' ? 'Downloading to this device…' : m.state === 'missing' ? 'This file is gone from the PC' : m.state === 'error' ? `Could not load this clip: ${m.error || ''}` : '';
  }

  // ---------- paused: show the frame at t ----------
  async show(t) {
    if (!this.doc) return;
    const token = ++this.seekToken;
    this.T = Math.max(0, Math.min(this.L.total - 0.01, t || 0));
    this.#title(this.T);
    const on = activeAt(this.doc, this.T);
    this.#say(on.length ? this.#problem(on.at(-1)) : '');
    if (!on.length) { this.#paint([]); this.#noStills(); return; }
    const busy = new Set(on.map((c) => c.id));
    const loaded = on.map((c) => this.#load(c, this.T, busy));
    const wait = (x) => new Promise((done) => {
      if (x.image) return x.el.complete ? done() : x.el.addEventListener('load', done, { once: true });
      if (x.missing || (!x.el.seeking && x.el.readyState >= 2)) return done();
      const end = () => { clearTimeout(timer); x.el.removeEventListener('seeked', end); x.el.removeEventListener('loadeddata', again); done(); };
      const again = () => { if (!x.el.seeking) end(); };
      const timer = setTimeout(end, 4000);
      x.el.addEventListener('seeked', end); x.el.addEventListener('loadeddata', again);
    });
    this.#paint(loaded.map((x) => ({ el: x.el, o: opacityAt(this.doc, x.c, this.T) })));
    await Promise.all(loaded.map(wait));
    if (token !== this.seekToken) return;
    this.#noStills();
  }

  /** While the timeline moves: the filmstrip pictures of every clip on screen at t, stacked and
   *  faded like playback (a fading top clip shows the lower track under it), no seeking. */
  scrub(t) {
    this.seekToken++;
    this.T = Math.max(0, Math.min(this.L.total - 0.01, t));
    this.#title(this.T);
    this.#paint([]);
    const on = activeAt(this.doc, this.T);
    const top = on.at(-1);
    this.#say(top ? this.#problem(top) : '');
    const ready = on.filter((c) => this.media.get(c.src)?.state === 'ready');
    // one still per clip, bottom first; the first is opaque so nothing but black is under it
    while (this.stills.length < ready.length) { const el = h('div.ed-still', { hidden: true }); this.stills.push(el); this.frame.insertBefore(el, this.titles); }
    this.stills.forEach((el, i) => {
      const c = ready[i];
      el.hidden = !c;
      if (c) this.#drawStill(el, c, this.T);
    });
  }

  #drawStill(el, c, t) {
    const m = this.media.get(c.src);
    const w = this.frame.clientWidth, ht = this.frame.clientHeight;
    const base = { opacity: opacityAt(this.doc, c, t) };
    el.classList.toggle('see-through', !!m.alpha);
    if (c.kind === 'image') { Object.assign(el.style, base, { backgroundImage: `url(${m.url})`, backgroundSize: 'contain', backgroundPosition: 'center', width: `${w}px`, height: `${ht}px`, left: '0', top: '0' }); return; }
    // one filmstrip cell is a 16:9 centre crop of the picture: drawn where that crop sits
    const aspect = m.width / m.height || 16 / 9, fit = Math.min(w / aspect, ht), pw = fit * aspect, ph = fit;
    const cell = 16 / 9, sw = aspect > cell ? ph * cell : pw, sh = aspect > cell ? ph : pw / cell;
    const frames = m.strip?.frames || 1;
    const n = Math.max(0, Math.min(frames - 1, Math.floor((c.in + t - c.start) * (m.strip?.rate || 2))));
    Object.assign(el.style, base, { backgroundImage: `url(${m.stripUrl})`, width: `${sw}px`, height: `${sh}px`, left: `${(w - sw) / 2}px`, top: `${(ht - sh) / 2}px`, backgroundSize: `${frames * sw}px ${sh}px`, backgroundPosition: `${-n * sw}px 0` });
  }

  // ---------- play ----------
  toggle() { if (this.playing) this.pause(); else this.play(); }

  async play() {
    if (this.playing) return;
    if (!this.doc || !this.L.total) { this.onEmpty(); return; } // nothing to play: say so
    this.#audio();
    await this.ctx.resume();
    if (this.T >= this.L.total - 0.1) this.T = 0;
    const run = ++this.run;
    this.seekToken++;
    this.playing = true; this.started = false; this.#noStills(); this.onState();
    const t = this.T;
    // music about to be heard that is still being decoded: a moment's wait, not a silent start
    const late = this.doc.music.filter((c) => c.start < t + 5 && c.start + c.len > t).map((c) => this.#buffer(c.src)).filter((b) => b && !b.done);
    if (late.length) {
      this.#say('Getting the music ready…');
      await Promise.race([Promise.all(late.map((b) => b.p)), new Promise((r) => setTimeout(r, MUSIC_WAIT))]);
      if (!this.playing || run !== this.run) return;
    }
    const on = activeAt(this.doc, t), busy = new Set(on.map((c) => c.id));
    const loaded = on.map((c) => this.#load(c, t, busy));
    this.#paint(loaded.map((x) => ({ el: x.el, o: opacityAt(this.doc, x.c, t) })));
    this.#say(on.length ? this.#problem(on.at(-1)) : '');
    const sounding = loaded.filter((x) => x.p && !x.missing);
    try { await Promise.all(sounding.map((x) => x.p.v.play())); } catch { if (run === this.run) this.pause(); return; }
    if (!this.playing || run !== this.run) return;
    for (const p of this.players) { p.gain.gain.value = 0; p.swap = false; }
    for (const x of sounding) x.p.swap = true;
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
    this.T = this.ctx.currentTime - this.c0;
    if (this.T >= this.L.total) { this.pause(); this.show(this.L.total - 0.01); this.T = this.L.total; return this.T; }
    const T = this.T, doc = this.doc;
    const on = activeAt(doc, T);
    const soon = doc.video.filter((c) => c.start > T && c.start - T <= PRELOAD);
    const busy = new Set([...on, ...soon].map((c) => c.id));
    const layers = [], used = new Set();
    for (const c of soon) {
      if (!this.#ready(c)) continue;
      if (c.kind === 'image') { this.#load(c, c.start, busy); continue; }
      let p = this.players.find((x) => x.id === c.id);
      if (!p) p = this.#load(c, c.start - Math.min(PRE, c.start - T), busy).p;
      used.add(p);
      if (T >= c.start - PRE && !p.swap) { p.swap = true; if (p.gain) p.gain.gain.value = 0; p.v.play().catch(() => {}); }
      // still hidden and silent: faster or slower, to reach its first picture on time
      if (p.swap && !p.v.paused && p.v.readyState >= 3) p.v.playbackRate = Math.max(0.5, Math.min(2, 1 - (p.v.currentTime - (PAD + c.in - (c.start - T))) * 5));
    }
    for (const c of on) {
      const x = this.#load(c, T, busy);
      const o = opacityAt(doc, c, T);
      if (x.p) {
        const v = x.p.v;
        used.add(x.p);
        if (v.paused && this.#ready(c) && !v.ended) v.play().catch(() => {});
        x.p.swap = true;
        x.p.gain.gain.value = gainAt(doc, c, T);
        // keep the picture on the sound clock
        if (!v.paused && v.readyState >= 3 && !v.seeking) {
          const off = v.currentTime - (PAD + c.in + (T - c.start));
          if (Math.abs(off) > 0.3) { v.currentTime = PAD + c.in + (T - c.start); v.playbackRate = 1; }
          else v.playbackRate = Math.abs(off) > 0.025 ? 1 - Math.max(-0.06, Math.min(0.06, off * 0.6)) : 1;
        }
        // the new picture only takes over once it has one (never a black flash at a cut)
        if (v.readyState < 2) {
          const before = doc.video.find((b) => b.track === c.track && Math.abs(b.start + b.len - c.start) < 0.02);
          const held = before && (before.kind === 'image' ? this.images.get(before.id) : this.players.find((q) => q.id === before.id)?.v);
          if (held) layers.push({ el: held, o: 1 });
        }
      }
      layers.push({ el: x.el, o });
    }
    // players no longer on screen stop
    for (const p of this.players) {
      if (used.has(p) || !p.swap) continue;
      p.v.pause(); p.gain.gain.value = 0; p.swap = false;
    }
    this.#paint(layers);
    this.#title(T);
    this.#say(on.length ? this.#problem(on.at(-1)) : '');
    return T;
  }
}
