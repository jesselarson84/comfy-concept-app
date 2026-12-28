// audio-player.js - the big player for sound results. Two kinds of sound, one look:
//   a song       plays in the bar at the bottom (music-bar.js). This view shows and controls that
//                same bar, so a song goes on when the view opens or closes (openSong).
//   other sound  a voice or an effect opened from Files plays in this view's own <audio>, and
//                stops when it closes (open).
// The look (COMFY-634): a square cover, a background in the cover's colours, name and star, a
// thin scrub bar, the bar's buttons, and the song's lyrics.
import { h, toast } from './dom.js';
import { viewUrl } from '../comfy-client.js';
import { pc } from '../lib/pc.js';
import * as api from '../api.js';
import { Overlay } from './overlay.js';
import { fileMoreButton, ActionMenu } from './action-menu.js';
import { swipeNav, slideIn } from './swipe-nav.js';
import { titleOf, songMeta, coverUrl, lyricBlocks } from '../lib/songs.js';
import { colorsOf, GRAY } from '../lib/cover-colors.js';
import { fillRange } from './music-bar.js';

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

const sameFile = (a, b) => !!a && !!b && a.filename === b.filename && (a.subfolder || '') === (b.subfolder || '');
const css = (rgb) => `rgb(${rgb.join(' ')})`;

export class AudioPlayer {
  /** hooks: { bar (MusicBar), isSong(meta), onSave(file) (Drive or this phone), onShare(file) ... } - the ⋮ menu (batch 10) */
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.bar = hooks.bar || null;
    this.shared = false; // it shows the bar's song
    this.ov = new Overlay('audio-player', 'Player');
    this.ov.onClose = () => { this.shared = false; this.song = null; this.#stop(); };
    this.own = new Audio();
    this.own.preload = 'metadata';
    const icon = (name) => h(`i.i.${name}`, { 'aria-hidden': 'true' });
    const btn = (cls, label, name, onclick) => h(`button.ap-btn.${cls}`, { type: 'button', 'aria-label': label, title: label, onclick }, icon(name));
    const bar = this.bar;
    // top: back to where you were, the list that plays, (Claude), ⋮
    this.fromEl = h('span.ap-from');
    this.top = h('div.ov-top', {}, h('button.icon-btn', { type: 'button', 'aria-label': 'Close', title: 'Close', dataset: { act: 'close' }, onclick: () => this.close() }, icon('i-chevron-down')),
      this.fromEl, h('span.spacer'), fileMoreButton(() => this.file, this.hooks, { getMeta: () => this.meta, close: () => this.close() }));
    this.coverImg = h('img.ap-cover', { alt: '', hidden: true });
    this.art = h('div.ap-art', {}, icon('i-music'), this.coverImg, this.coverBtn = this.#coverButton());
    this.name = h('h2.ap-name');
    this.caption = h('p.ap-caption');
    this.starBtn = btn('ap-star', 'Favorite', 'i-star', () => this.#star());
    this.err = h('p.ap-error', { role: 'alert', hidden: true });
    this.scrub = h('input.ap-scrub', { type: 'range', min: 0, max: 0, step: 0.01, value: 0, 'aria-label': 'Position' });
    this.at = h('span.ap-time', {}, '0:00'); this.len = h('span.ap-time', {}, '0:00');
    this.shuffleBtn = btn('ap-shuffle', 'Shuffle', 'i-shuffle', () => bar.setShuffle(!bar.shuffle));
    this.prevBtn = btn('ap-skip.ap-back', 'Previous', 'i-skip-back-fill', () => bar.prev());
    this.playBtn = btn('ap-play', 'Play', 'i-play-fill', () => this.toggle());
    this.nextBtn = btn('ap-skip.ap-next', 'Next', 'i-skip-forward-fill', () => bar.next());
    this.repeatBtn = btn('ap-repeat', 'Repeat', 'i-repeat', () => bar.nextRepeat());
    this.vol = h('input.ap-vol', { type: 'range', min: 0, max: 1, step: 0.01, value: 1, 'aria-label': 'Volume' });
    this.words = h('div.ap-words');
    this.wordsTitle = h('h3');
    this.lyrics = h('section.ap-lyrics', { hidden: true }, this.wordsTitle, this.words);
    this.ov.root.append(this.top,
      (this.body = h('div.ap-body', {}, this.art,
        h('div.ap-side', {},
          h('div.ap-head', {}, h('div.ap-text', {}, this.name, this.caption), this.starBtn),
          this.err,
          h('div.ap-pos', {}, this.scrub, h('div.ap-times', {}, this.at, this.len)),
          h('div.ap-ctl', {}, this.shuffleBtn, this.prevBtn, this.playBtn, this.nextBtn, this.repeatBtn),
          h('div.ap-volume', {}, icon('i-volume-2'), this.vol),
          this.lyrics))));
    // Batch 40: the whole player takes the swipe; only the content moves.
    this.swipe = swipeNav({ root: this.ov.root, surface: this.ov.root, visual: this.body, ignore: (t) => !!t.closest?.('input, button, .ov-top, .nav-arrow') });
    this.queueNav = { can: (d) => !!bar?.hasStep(d), go: (d) => bar.step(d) };
    const a = this.own;
    // Batch 40: an unplayable file says so (like the video player) instead of sitting at 0:00.
    a.addEventListener('error', () => { if (a.getAttribute('src')) { this.failed = true; this.#paint(); } });
    a.addEventListener('loadedmetadata', () => { this.failed = false; this.#paint(); });
    a.addEventListener('play', () => bar?.pause());
    for (const ev of ['durationchange', 'timeupdate', 'play', 'pause', 'ended']) a.addEventListener(ev, () => this.#paint());
    this.scrub.addEventListener('input', () => { this.audio.currentTime = Number(this.scrub.value); this.#paint(); });
    this.vol.addEventListener('input', () => bar?.setVolume(Number(this.vol.value)));
    bar?.watch(() => this.#follow());
  }

  get root() { return this.ov.root; }
  /** What is heard: the bar's sound for a song, else this view's own. */
  get audio() { return this.shared ? this.bar.audio : this.own; }
  get duration() { if (this.shared) return this.bar.duration; const d = this.own.duration; return Number.isFinite(d) && d > 0 ? d : (Number(this.file?.dur) || 0); }

  /** quiet: a neighbour opens in its place (swiping), so its Back entry is kept. */
  close({ quiet = false } = {}) { this.ov.close(false, { quiet }); }

  /** A sound that is not a song: loaded here, and not started. */
  open(file, meta = {}, { nav = null, replace = false, dir = 0 } = {}) {
    this.shared = false; this.song = null;
    this.#stop();
    this.failed = false;
    this.own.src = viewUrl(file);
    this.own.load();
    this.ov.show({ replace });
    this.#show(file, meta, nav, dir);
  }

  /** The bar's song, as it is: playing or paused, at the same spot. nav: Files' neighbours (default: the bar's queue). */
  openSong({ nav = null, replace = false, dir = 0 } = {}) {
    const s = this.bar?.current; if (!s) return;
    this.#stop();
    this.shared = true; this.song = s; this.filesNav = nav;
    this.ov.show({ replace });
    this.#show(s.file, songMeta(s), nav || this.queueNav, dir);
  }

  #show(file, meta, nav, dir) {
    this.file = file; this.meta = meta;
    this.root.classList.toggle('is-song', this.shared);
    this.root.classList.toggle('from-files', !this.shared || !!this.filesNav);
    this.root.dataset.file = file.filename;
    this.fromEl.replaceChildren(...(this.shared && this.bar.from ? [h('small', {}, 'Playing from'), this.bar.from] : []));
    this.#paintName();
    this.#showCover();
    this.#showWords();
    this.body.scrollTop = 0; this.words.scrollTop = 0;
    this.swipe.set(nav);
    slideIn(this.body, dir); // only the content moves: the player stays solid, so Files never shows through
    this.#paint();
  }

  /** The bar was drawn: another song, a new name, star or cover, or just the time. */
  #follow() {
    if (!this.ov.isOpen) return;
    if (!this.shared) { if (this.bar.playing) this.own.pause(); return; }
    const s = this.bar.current, was = this.song;
    if (!s) return this.close(); // it was deleted, or the bar was stopped
    if (s !== was) {
      this.song = s;
      if (s.key !== was?.key) {
        this.filesNav?.at?.(s.file);
        return this.#show(s.file, songMeta(s), this.filesNav || this.queueNav, this.bar.lastDir || 1);
      }
      const cover = s.file.cover !== this.file.cover || s.file.v !== this.file.v;
      this.file = s.file; this.meta = songMeta(s);
      this.#paintName(); this.#showWords();
      if (cover) this.#showCover();
    }
    this.#paint();
  }

  #paintName() {
    this.name.textContent = titleOf(this.meta, this.file);
    const line = this.meta.other ? '' : String(this.meta.prompt || this.file.saved?.tags || '').replace(/\s+/g, ' ').trim();
    this.caption.textContent = line.toLowerCase() === this.name.textContent.toLowerCase() ? '' : line; // a voice is named by its text
  }
  /** The song that is open got another name. fields: { title, autoTitle } */
  renamed(historyId, fields) {
    if (!this.ov.isOpen || !historyId || this.meta?.historyId !== historyId) return;
    Object.assign(this.meta, fields);
    this.#paintName();
  }

  /** The lyrics saved with the song (for one made straight in ComfyUI: inside its file). */
  #showWords() {
    const text = this.meta.other ? '' : String(this.meta.params?.lyrics ?? this.file.saved?.lyrics ?? '');
    if (text === this.wordsText) return;
    this.wordsText = text;
    const blocks = lyricBlocks(text);
    this.lyrics.hidden = !blocks.length;
    this.root.classList.toggle('has-words', !!blocks.length);
    this.wordsTitle.textContent = this.hooks.isSong?.(this.meta) === false ? 'Words' : 'Lyrics';
    this.words.replaceChildren(...blocks.map((b) => h('div.ap-verse', {}, b.head ? h('small', {}, b.head) : null, ...b.lines.map((l) => h('p', {}, l)))));
  }

  /** The cover (file.cover is set by the PC when it has one) and the colours it gives the view. */
  #showCover() {
    const f = this.file, img = this.coverImg, own = (f.type || 'output') === 'output';
    const none = () => { img.hidden = true; img.removeAttribute('src'); this.root.classList.remove('has-cover'); this.#tint(GRAY); };
    this.coverBtn.hidden = !own;
    if (!f.cover || !own) { img.onload = img.onerror = null; return none(); }
    let small = false;
    img.onload = () => { if (img.naturalWidth < 2) return none(); img.hidden = false; this.root.classList.add('has-cover'); this.#tint(colorsOf(img)); };
    img.onerror = () => { if (small) return none(); small = true; img.src = coverUrl(f, 'sm'); }; // the PC is away: this device may have kept the small one
    img.src = coverUrl(f, 'lg');
  }
  #tint(p) { for (const k of ['top', 'mid', 'end', 'card']) this.root.style.setProperty(`--ap-${k}`, css(p[k])); }

  /** The "Cover" button: a new cover, one of the app's pictures, or none. */
  #coverButton() {
    const menu = new ActionMenu();
    const btn = h('button.ap-cover-btn', { type: 'button', title: 'Cover', 'aria-label': 'Cover', 'aria-haspopup': 'menu', dataset: { act: 'cover' },
      onclick: () => {
        const f = this.file; if (!f || (f.type || 'output') !== 'output') return;
        menu.open(btn, [{ title: 'Cover art', items: [
          { act: 'cover-make', icon: 'i-image', label: f.cover ? 'New cover' : 'Make a cover', sub: 'Qwen writes a prompt, Z-Image Turbo paints it', fn: () => this.#coverDo('make') },
          { act: 'cover-pick', icon: 'i-images', label: 'Use a picture from Files', fn: () => this.hooks.onPickCover?.(f, async (pic) => { await this.#coverDo('use', pic); }) , hidden: !this.hooks.onPickCover },
          { act: 'cover-remove', icon: 'i-trash-2', label: 'Remove the cover', danger: true, hidden: !f.cover, fn: () => this.#coverDo('remove') },
        ] }]);
      } }, h('i.i.i-image', { 'aria-hidden': 'true' }), h('span', {}, 'Add a cover'));
    return btn;
  }

  async #coverDo(action, pic) {
    const f = this.file; if (!f) return;
    if (action === 'make') toast('Painting the cover… this can take a minute or two', 120000);
    this.coverBtn.disabled = true;
    try {
      await api.coverAction(f, action, pic);
      const cover = action !== 'remove', v = `${String(f.v ?? '').replace(/c\d+$/, '')}c${Date.now()}`;
      // the song may have been read again, or another one may be on, since the cover was asked for
      for (const x of new Set([f, sameFile(this.file, f) ? this.file : f])) Object.assign(x, { cover, v });
      if (sameFile(this.file, f)) this.#showCover();
      this.hooks.onCoverChange?.(f);
      toast(action === 'remove' ? 'Cover removed' : 'Cover ready');
    } catch (e) { toast(e.message, 6000); } finally { this.coverBtn.disabled = false; }
  }

  async #star() {
    if (this.shared) return this.bar.star(this.starBtn);
    this.starBtn.disabled = true;
    try { await this.hooks.onFavorite?.(this.meta); } finally { this.starBtn.disabled = false; this.#paint(); }
  }

  toggle() { if (this.shared) this.bar.toggle(); else if (this.own.paused) this.own.play().catch(() => {}); else this.own.pause(); }

  #paint() {
    if (!this.file) return;
    const a = this.audio, d = this.duration, t = a.currentTime || 0, bar = this.bar;
    this.scrub.max = String(d || 0); this.scrub.value = String(t);
    fillRange(this.scrub, d ? t / d : 0);
    this.at.textContent = fmtTime(t); this.len.textContent = fmtTime(d);
    const set = (btn, icon, label) => { btn.firstChild.className = `i ${icon}`; btn.setAttribute('aria-label', label); btn.title = label; };
    const playing = !a.paused && !a.ended;
    set(this.playBtn, playing ? 'i-pause-fill' : 'i-play-fill', playing ? 'Pause' : 'Play');
    const failed = this.shared ? bar.failed : this.failed;
    this.err.hidden = !failed; this.playBtn.disabled = !!failed;
    if (failed) this.err.textContent = pc.away ? 'The full recording is on the PC' : 'This audio cannot be played here';
    const fav = !!(this.shared ? bar.current?.favorite : this.meta.favorite);
    this.starBtn.hidden = !this.meta.historyId;
    set(this.starBtn, fav ? 'i-star-fill' : 'i-star', fav ? 'Remove from Favorites' : 'Favorite');
    this.starBtn.classList.toggle('on', fav); this.starBtn.setAttribute('aria-pressed', String(fav));
    if (!this.shared) return;
    this.shuffleBtn.classList.toggle('on', bar.shuffle); this.shuffleBtn.setAttribute('aria-pressed', String(bar.shuffle));
    this.repeatBtn.classList.toggle('on', bar.repeat !== 'off'); this.repeatBtn.classList.toggle('one', bar.repeat === 'one');
    set(this.repeatBtn, 'i-repeat', bar.repeatBtn.title);
    this.nextBtn.disabled = bar.nextBtn.disabled;
    this.vol.value = String(a.volume); fillRange(this.vol, a.volume);
  }

  #stop() {
    const a = this.own;
    if (!a.getAttribute('src')) return;
    try { a.pause(); } catch {}
    a.removeAttribute('src');
    try { a.load(); } catch {}
  }
}
