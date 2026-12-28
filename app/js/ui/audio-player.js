// audio-player.js - in-app player for audio results (Chatterbox, VibeVoice,
// ACE-Step): play/pause, scrub bar, waveform, duration, Download and Save to
// Drive. Playback streams from ComfyUI's /view with a plain <audio> element;
// the waveform is drawn from the decoded file (Web Audio decodeAudioData).
import { h, toast } from './dom.js';
import { viewUrl, posterUrl } from '../comfy-client.js';
import { pc } from '../lib/pc.js';
import * as api from '../api.js';
import { Overlay, overlayTop } from './overlay.js';
import { fileMoreButton, ActionMenu } from './action-menu.js';
import { swipeNav, slideIn } from './swipe-nav.js';
import { titleOf } from '../lib/songs.js';

/** "m:ss" (or "h:mm:ss"). */
export function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const s = Math.floor(sec % 60), m = Math.floor(sec / 60) % 60, hh = Math.floor(sec / 3600);
  return hh ? `${hh}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/** Peak (max |sample|) per bucket over all channels, 0..1. */
export function peaks(channels, buckets) {
  const n = channels[0]?.length || 0, out = new Float32Array(buckets);
  if (!n) return out;
  const step = n / buckets;
  for (let b = 0; b < buckets; b++) {
    const a = Math.floor(b * step), z = Math.max(a + 1, Math.floor((b + 1) * step));
    let m = 0;
    for (const ch of channels) for (let i = a; i < z && i < n; i++) { const v = Math.abs(ch[i]); if (v > m) m = v; }
    out[b] = Math.min(1, m);
  }
  return out;
}

const WAVE_MAX_BYTES = 60 * 1024 * 1024;

export class AudioPlayer {
  /** hooks: { onSave(file) (Drive or this phone), onShare(file) } - the ⋮ menu (batch 10) */
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.ov = new Overlay('audio-player', 'Audio player');
    this.ov.onClose = () => this.#stop();
    this.audio = new Audio();
    this.audio.preload = 'metadata';
    this.canvas = h('canvas.ap-wave', { 'aria-hidden': 'true' });
    this.playBtn = h('button.btn.ap-play', { type: 'button', 'aria-label': 'Play', onclick: () => this.toggle() }, h('i.i.i-play'));
    this.scrub = h('input.ap-scrub', { type: 'range', min: 0, max: 0, step: 0.01, value: 0, 'aria-label': 'Position' });
    this.time = h('span.ap-time', {}, '0:00 / 0:00');
    this.err = h('p.ap-error', { role: 'alert', hidden: true }, 'This audio cannot be played here');
    this.caption = h('div.ap-caption');
    this.fileName = h('small.ap-file');
    this.top = overlayTop('', () => this.close(), this.coverBtn = this.#coverButton(), fileMoreButton(() => this.file, this.hooks, { getMeta: () => this.meta, close: () => this.close() }));
    this.ov.root.append(this.top,
      (this.body = h('div.ap-body', {},
        (this.coverImg = h('img.ap-cover', { alt: '', hidden: true })),
        h('div.ap-icon', {}, h('i.i.i-volume-2')),
        this.caption, this.fileName,
        this.err,
        h('div.ap-wave-wrap', { onpointerdown: (e) => this.#seekFromWave(e) }, this.canvas),
        this.scrub,
        h('div.ap-row', {}, this.playBtn, this.time))));
    // Batch 40: the whole player takes the swipe (not just the centred 640 px column); only the content moves.
    this.swipe = swipeNav({ root: this.ov.root, surface: this.ov.root, visual: this.body, ignore: (t) => !!t.closest?.('.ap-wave-wrap, input, button, .ov-top, .nav-arrow') });
    const a = this.audio;
    // Batch 40: an unplayable file says so (like the video player) instead of sitting at 0:00.
    a.addEventListener('error', () => { if (a.getAttribute('src')) { this.err.textContent = pc.away ? 'The full recording is on the PC' : 'This audio cannot be played here'; this.err.hidden = false; this.playBtn.disabled = true; } });
    a.addEventListener('loadedmetadata', () => { this.err.hidden = true; this.playBtn.disabled = false; this.#paint(); });
    a.addEventListener('durationchange', () => this.#paint());
    a.addEventListener('timeupdate', () => this.#paint());
    a.addEventListener('play', () => this.#paint());
    a.addEventListener('pause', () => this.#paint());
    a.addEventListener('ended', () => this.#paint());
    this.scrub.addEventListener('input', () => { a.currentTime = Number(this.scrub.value); this.#paint(); });
    this.ro = new ResizeObserver(() => this.#draw());
    this.ro.observe(this.canvas);
  }

  get root() { return this.ov.root; }
  get duration() { const d = this.audio.duration; return Number.isFinite(d) && d > 0 ? d : (this.decodedDuration || 0); }

  /** quiet: a neighbour opens in its place (swiping), so its Back entry is kept. */
  close({ quiet = false } = {}) { this.ov.close(false, { quiet }); }

  open(file, meta = {}, { nav = null, replace = false, dir = 0 } = {}) {
    this.#stop();
    this.file = file; this.meta = meta;
    this.#paintName();
    this.caption.textContent = meta.prompt || '';
    this.err.hidden = true; this.playBtn.disabled = false;
    this.#showCover();
    this.peaks = null; this.decodedDuration = 0; this.waveState = 'loading';
    this.audio.src = viewUrl(file);
    this.audio.load();
    this.ov.show({ replace });
    this.swipe.set(nav);
    slideIn(this.body, dir); // only the content moves: the player stays solid, so Files never shows through
    this.#paint();
    this.#loadWave(file);
  }

  /** COMFY-625: the song's name on top (as in Listen and Recent); the file's own name is the small line under the prompt. */
  #paintName() {
    this.top.setTitle(titleOf(this.meta, this.file));
    this.fileName.textContent = this.file.filename;
  }
  /** The song that is open got another name. fields: { title, autoTitle } */
  renamed(historyId, fields) {
    if (!this.ov.isOpen || !historyId || this.meta?.historyId !== historyId) return;
    Object.assign(this.meta, fields);
    this.#paintName();
  }

  /** Batch 44: the cover (file.cover is set by the PC when it has one) above the wave. */
  #showCover() {
    const f = this.file, on = !!f?.cover && (f.type || 'output') === 'output';
    this.coverImg.hidden = !on;
    this.body.classList.toggle('has-cover', on);
    if (on) { this.coverImg.onerror = () => { this.coverImg.hidden = true; this.body.classList.remove('has-cover'); }; this.coverImg.src = `/api/cover?${new URLSearchParams({ filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output', size: 'lg', v: f.v ?? '' })}`; }
    else this.coverImg.removeAttribute('src');
  }

  /** The "Cover" button: a new cover, one of the app's pictures, or none. */
  #coverButton() {
    const menu = new ActionMenu();
    const btn = h('button.icon-btn.more-btn.cover-btn', { type: 'button', title: 'Cover', 'aria-label': 'Cover', 'aria-haspopup': 'menu', dataset: { act: 'cover' },
      onclick: () => {
        const f = this.file; if (!f || (f.type || 'output') !== 'output') return;
        menu.open(btn, [{ title: 'Cover art', items: [
          { act: 'cover-make', icon: 'i-image', label: f.cover ? 'New cover' : 'Make a cover', sub: 'Qwen writes a prompt, Z-Image Turbo paints it', fn: () => this.#coverDo('make') },
          { act: 'cover-pick', icon: 'i-images', label: 'Use a picture from Files', fn: () => this.hooks.onPickCover?.(f, async (pic) => { await this.#coverDo('use', pic); }) , hidden: !this.hooks.onPickCover },
          { act: 'cover-remove', icon: 'i-trash-2', label: 'Remove the cover', danger: true, hidden: !f.cover, fn: () => this.#coverDo('remove') },
        ] }]);
      } }, h('i.i.i-image'));
    return btn;
  }

  async #coverDo(action, pic) {
    const f = this.file; if (!f) return;
    if (action === 'make') toast('Painting the cover… this can take a minute or two', 120000);
    this.coverBtn.disabled = true;
    try {
      await api.coverAction(f, action, pic);
      f.cover = action !== 'remove';
      f.v = `${String(f.v ?? '').replace(/c\d+$/, '')}c${Date.now()}`;
      this.#showCover();
      this.hooks.onCoverChange?.(f);
      toast(action === 'remove' ? 'Cover removed' : 'Cover ready');
    } catch (e) { toast(e.message, 6000); } finally { this.coverBtn.disabled = false; }
  }

  toggle() { if (this.audio.paused) this.audio.play().catch(() => {}); else this.audio.pause(); }

  async #loadWave(file) {
    const token = (this.token = {});
    try {
      // Batch 40: one download at a time, stopped when the player closes or moves on; a very long file
      // is not downloaded a second time just for the wave (it keeps a flat wave).
      this.abort = new AbortController();
      const res = await fetch(viewUrl(file), { signal: this.abort.signal });
      if (Number(res.headers.get('content-length')) > WAVE_MAX_BYTES) { this.abort.abort(); throw new Error('too big for a wave'); }
      const buf = await res.arrayBuffer();
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx();
      try {
        const audio = await ctx.decodeAudioData(buf);
        if (token !== this.token) return;
        const chans = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
        this.peaks = peaks(chans, 400);
        this.decodedDuration = audio.duration;
        this.waveState = 'ready';
      } finally { ctx.close?.(); }
    } catch {
      if (token === this.token) this.waveState = 'error';
    }
    if (token === this.token) this.#paint();
  }

  #seekFromWave(e) {
    const r = this.canvas.getBoundingClientRect(), d = this.duration;
    if (!d || !r.width) return;
    this.audio.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * d;
    this.#paint();
  }

  #paint() {
    const a = this.audio, d = this.duration;
    this.scrub.max = String(d || 0);
    this.scrub.value = String(a.currentTime || 0);
    this.time.textContent = `${fmtTime(a.currentTime)} / ${fmtTime(d)}`;
    const playing = !a.paused && !a.ended;
    this.playBtn.replaceChildren(h(`i.i.${playing ? 'i-pause' : 'i-play'}`));
    this.playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    this.playBtn.classList.toggle('on', playing);
    this.#draw();
  }

  #draw() {
    const c = this.canvas, dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(c.clientWidth * dpr)), hh = Math.max(1, Math.round(c.clientHeight * dpr));
    if (c.width !== w || c.height !== hh) { c.width = w; c.height = hh; }
    const g = c.getContext('2d');
    g.clearRect(0, 0, w, hh);
    const p = this.peaks, d = this.duration, at = d ? (this.audio.currentTime || 0) / d : 0;
    const bars = Math.max(1, Math.floor(w / (3 * dpr)));
    for (let i = 0; i < bars; i++) {
      const v = p ? p[Math.min(p.length - 1, Math.floor((i / bars) * p.length))] : 0;
      const bh = Math.max(2 * dpr, v * hh * 0.92);
      g.fillStyle = i / bars < at ? '#ffffff' : '#55565e';
      g.fillRect(i * 3 * dpr, (hh - bh) / 2, 2 * dpr, bh);
    }
  }

  #stop() {
    this.token = null;
    try { this.abort?.abort(); } catch {}
    this.abort = null;
    try { this.audio.pause(); } catch {}
    this.audio.removeAttribute('src');
    try { this.audio.load(); } catch {}
  }
}
