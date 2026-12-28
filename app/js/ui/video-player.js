// video-player.js - in-app player for video results (Wan, video upscales):
// play/pause, scrub bar, duration, loop toggle; ⋮ = Save… (Drive or phone), Share.
// Streams from ComfyUI's /view with a plain <video> element (inline on
// Android, no browser controls, so it matches the audio player).
import { h } from './dom.js';
import { viewUrl, posterUrl } from '../comfy-client.js';
import { pc } from '../lib/pc.js';
import { Overlay, overlayTop } from './overlay.js';
import { fileMoreButton } from './action-menu.js';
import { swipeNav, slideIn } from './swipe-nav.js';
import { fmtTime } from './audio-player.js';

const LOOP_KEY = 'conceptVideo.loop';

export class VideoPlayer {
  /** hooks: { onSave(file) (Drive or this phone), onShare(file) } - the ⋮ menu (batch 10) */
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.ov = new Overlay('video-player', 'Video player');
    this.ov.onClose = () => this.#stop();
    this.state = 'closed';
    const v = (this.video = h('video.vp-video', { playsInline: true, preload: 'metadata' }));
    v.setAttribute('playsinline', '');
    v.loop = this.loop = localStorage.getItem(LOOP_KEY) !== '0';
    this.status = h('div.mv-status');
    this.playBtn = h('button.btn.ap-play', { type: 'button', 'aria-label': 'Play', onclick: () => this.toggle() }, h('i.i.i-play'));
    this.loopBtn = h('button.btn.vp-loop', { type: 'button', 'aria-label': 'Loop', title: 'Loop', onclick: () => this.setLoop(!this.loop) }, h('i.i.i-repeat'));
    this.scrub = h('input.ap-scrub', { type: 'range', min: 0, max: 0, step: 0.01, value: 0, 'aria-label': 'Position' });
    this.time = h('span.ap-time', {}, '0:00 / 0:00');
    this.top = overlayTop('', () => this.close(), fileMoreButton(() => this.file, this.hooks, { getMeta: () => this.meta, close: () => this.close() }));
    // Batch 36: Qwen's caption and tags under the player (purple = motion and camera).
    this.info = h('div.vp-info', { hidden: true });
    this.ov.root.append(this.top,
      (this.stage = h('div.vp-stage', { onclick: () => this.toggle() }, v, this.status)),
      h('div.ov-bottom', {},
        this.scrub,
        h('div.ap-row', {}, this.playBtn, this.time, h('span.spacer'), this.loopBtn)),
      this.info);
    for (const ev of ['loadedmetadata', 'durationchange', 'timeupdate', 'play', 'pause', 'ended', 'seeked']) v.addEventListener(ev, () => this.#paint());
    v.addEventListener('loadeddata', () => { if (this.state === 'loading') { this.state = 'ready'; this.status.hidden = true; v.style.visibility = ''; } });
    v.addEventListener('error', () => {
      if (this.state === 'closed' || !v.getAttribute('src')) return;
      this.state = 'error'; this.status.hidden = false;
      if (pc.away) { this.status.textContent = 'The full video is on the PC'; v.style.visibility = ''; return; } // COMFY-630: over its still
      v.style.visibility = 'hidden'; // not the browser's grey play icon behind the message
      this.status.textContent = 'This video cannot be played here. Download it instead.';
      // Gone from the PC and from Drive (/view answers 404): say so, not "download it".
      const src = v.getAttribute('src');
      fetch(src, { method: 'HEAD' }).then((r) => { if (r.headers.get('X-Kid-Mode') && v.getAttribute('src') === src) { this.status.textContent = 'Hidden by Kid mode'; return; } if (r.status === 404 && v.getAttribute('src') === src) { this.status.textContent = 'This video was removed from the PC. Close Files and open it again to clear it from the list.'; } }).catch(() => {});
    });
    // Swipe sideways to the folder's next / previous result (Files).
    this.swipe = swipeNav({ root: this.ov.root, surface: this.stage, visual: v });
    this.scrub.addEventListener('input', () => { v.currentTime = Number(this.scrub.value); this.#paint(); });
    this.#paintLoop();
  }

  get root() { return this.ov.root; }
  get duration() { const d = this.video.duration; return Number.isFinite(d) && d > 0 ? d : 0; }

  /** quiet: a neighbour opens in its place (swiping), so its Back entry is kept. */
  close({ quiet = false } = {}) { this.ov.close(false, { quiet }); }

  open(file, meta = {}, { nav = null, replace = false, dir = 0 } = {}) {
    this.#stop();
    this.file = file; this.meta = meta;
    this.#paintInfo(meta?.tags);
    this.top.setTitle(file.filename);
    this.state = 'loading';
    // Swiping video to video: the browser keeps drawing the last video's poster until the new one
    // has loaded, so the old video flashed back mid-swipe. Stay black until the new poster or
    // first frame is ready (loadeddata below also shows it).
    this.video.style.visibility = 'hidden';
    const shown = () => { if (this.file === file && this.state !== 'error') this.video.style.visibility = ''; };
    this.status.textContent = 'Loading…'; this.status.hidden = false;
    // The video's own frame (the PC's premade 1280 px poster) until it plays, not the browser's grey play icon.
    if ((file.type || 'output') === 'output') {
      const url = posterUrl(file, { size: 'lg', v: file.v ?? meta?.historyId });
      const pre = new Image();
      pre.onload = shown;
      pre.onerror = () => { if (pc.away && this.file === file) this.video.poster = posterUrl(file, { v: file.v ?? meta?.historyId }); shown(); };
      pre.src = url;
      this.video.poster = url;
    } else { this.video.removeAttribute('poster'); }
    this.video.src = viewUrl(file);
    this.video.load();
    this.ov.show({ replace });
    this.swipe.set(nav);
    slideIn(this.stage, dir); // only the content moves: the player stays solid, so Files never shows through
    this.#paint();
  }

  #paintInfo(t) {
    const MOTION = ['motion', 'camera'], BASE = ['setting', 'mood', 'lighting', 'genre', 'medium'];
    const tag = (x, cls = '') => h(`span.vp-tag${cls}`, {}, x);
    const motion = t ? MOTION.flatMap((g) => t[g] || []) : [];
    const base = t ? [...new Set(BASE.flatMap((g) => t[g] || []))].slice(0, 4) : [];
    this.info.hidden = !(t?.caption || motion.length || base.length);
    if (this.info.hidden) { this.info.replaceChildren(); return; }
    this.info.replaceChildren(
      t.caption ? h('p', {}, h('i.i.i-sparkles.gm-icon', { 'aria-hidden': 'true' }), h('span', {}, t.caption)) : '',
      h('div.vp-tags', {}, ...motion.map((x) => tag(x, '.motion')), ...base.map((x) => tag(x))),
      motion.length ? h('small.muted', {}, 'Purple = motion and camera tags, new with Qwen') : '');
  }

  toggle() { const v = this.video; if (v.paused || v.ended) v.play().catch(() => {}); else v.pause(); }

  setLoop(on) {
    this.loop = this.video.loop = !!on;
    localStorage.setItem(LOOP_KEY, on ? '1' : '0');
    this.#paintLoop();
  }

  #paintLoop() {
    this.loopBtn.classList.toggle('on', this.loop);
    this.loopBtn.setAttribute('aria-pressed', String(this.loop));
  }

  #paint() {
    const v = this.video, d = this.duration;
    this.scrub.max = String(d);
    this.scrub.value = String(v.currentTime || 0);
    this.time.textContent = `${fmtTime(v.currentTime)} / ${fmtTime(d)}`;
    const playing = !v.paused && !v.ended;
    this.playBtn.replaceChildren(h(`i.i.${playing ? 'i-pause' : 'i-play'}`));
    this.playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  #stop() {
    this.state = 'closed';
    try { this.video.pause(); } catch {}
    this.video.removeAttribute('src');
    try { this.video.load(); } catch {}
  }
}
