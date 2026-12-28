// music-bar.js - the player that stays at the bottom of the app while a song plays: the
// song, play / pause, previous / next, shuffle, repeat, a scrub bar, favorite and volume.
// It keeps playing while you move between sections and pages. Its <audio> is the one songs play
// in: the big player (audio-player.js, opened from its title) shows and controls this same bar.
import { h } from './dom.js';
import { viewUrl } from '../comfy-client.js';
import { fmtTime } from './audio-player.js';
import { coverUrl, playOrder, stepIndex } from '../lib/songs.js';
import * as api from '../api.js';

const REPEATS = ['off', 'all', 'one'];
const store = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

/** Colour a slider up to its knob (part: 0..1). */
export const fillRange = (input, part) => input.style.setProperty('--fill', `${Math.round(Math.min(1, Math.max(0, part)) * 1000) / 10}%`);

/** A cover picture, or the music icon while there is none. */
export function coverEl(song, size = 'sm', cls = 'song-cover') {
  const box = h(`span.${cls}`, { 'aria-hidden': 'true' }, h('i.i.i-music'));
  if (song?.cover) {
    const img = h('img', { alt: '', loading: 'lazy', decoding: 'async', src: coverUrl(song.file, size) });
    img.addEventListener('load', () => { if (img.naturalWidth > 1) box.classList.add('has'); });
    box.append(img);
  }
  return box;
}

export class MusicBar {
  /**
   * @param o.host            where the bar lives
   * @param o.onOpen(song)    the title was tapped: open the big player
   * @param o.onFavorite(song) -> Promise  toggle its star
   * @param o.onPlayed(song, info)  the PC counted a play ({ plays, playedAt, dur })
   * @param o.onChange()      the song or its playing state changed (rows repaint)
   */
  constructor(o = {}) {
    Object.assign(this, o);
    this.queue = []; this.base = []; this.index = -1;
    this.from = '';      // where the queue came from ("Newest"): the big player says so
    this.failed = false; // the song cannot be played
    this.watchers = new Set();
    this.shuffle = store.get('music:shuffle', '0') === '1';
    this.repeat = REPEATS.includes(store.get('music:repeat', 'off')) ? store.get('music:repeat', 'off') : 'off';
    this.audio = new Audio();
    this.audio.preload = 'metadata';
    this.audio.volume = Math.min(1, Math.max(0, Number(store.get('music:volume', '1')) || 0));
    const btn = (cls, label, icon, onclick) => h(`button.mb-btn.${cls}`, { type: 'button', 'aria-label': label, title: label, onclick }, h(`i.i.${icon}`, { 'aria-hidden': 'true' }));
    this.cover = h('span.mb-cover');
    this.title = h('b.mb-title'); this.tags = h('small.mb-tags');
    this.now = h('button.mb-now', { type: 'button', title: 'Open the player', dataset: { act: 'mb-open' }, onclick: () => { if (this.current) this.onOpen?.(this.current); } }, this.cover, h('span.mb-text', {}, this.title, this.tags));
    this.shuffleBtn = btn('mb-shuffle', 'Shuffle', 'i-shuffle', () => this.setShuffle(!this.shuffle));
    this.prevBtn = btn('mb-prev', 'Previous', 'i-skip-back', () => this.prev());
    this.playBtn = btn('mb-play', 'Play', 'i-play', () => this.toggle());
    this.nextBtn = btn('mb-next', 'Next', 'i-skip-forward', () => this.next());
    this.repeatBtn = btn('mb-repeat', 'Repeat', 'i-repeat', () => this.nextRepeat());
    this.at = h('span.mb-time', {}, '0:00'); this.len = h('span.mb-time', {}, '0:00');
    this.scrub = h('input.mb-scrub', { type: 'range', min: 0, max: 0, step: 0.1, value: 0, 'aria-label': 'Position' });
    this.starBtn = btn('mb-star', 'Favorite', 'i-star', () => this.star(this.starBtn));
    this.vol = h('input.mb-vol', { type: 'range', min: 0, max: 1, step: 0.01, value: this.audio.volume, 'aria-label': 'Volume' });
    this.closeBtn = btn('mb-close', 'Close the player', 'i-x', () => this.stop());
    this.line = h('span.mb-line', { 'aria-hidden': 'true' }, h('b'));
    this.root = h('div.mbar', { id: 'mbar', hidden: true, role: 'region', 'aria-label': 'Player' },
      this.line, this.now,
      h('div.mb-mid', {}, h('div.mb-ctl', {}, this.shuffleBtn, this.prevBtn, this.playBtn, this.nextBtn, this.repeatBtn), h('div.mb-pos', {}, this.at, this.scrub, this.len)),
      h('div.mb-side', {}, this.starBtn, h('i.i.i-volume-2.mb-vol-i', { 'aria-hidden': 'true' }), this.vol, this.closeBtn));
    this.host.append(this.root);
    const a = this.audio;
    for (const ev of ['play', 'pause', 'timeupdate', 'durationchange', 'loadedmetadata']) a.addEventListener(ev, () => this.paint());
    for (const ev of ['play', 'pause']) a.addEventListener(ev, () => this.onChange?.());
    a.addEventListener('playing', () => this.#count());
    a.addEventListener('ended', () => this.next(true));
    a.addEventListener('error', () => { if (!a.getAttribute('src')) return;
      this.failed = true;
      if (this.want) this.next(true, true); else this.paint(); // one that was only opened, not started, stays where it is
    });
    a.addEventListener('loadedmetadata', () => { this.failed = false; this.paint(); });
    this.scrub.addEventListener('input', () => this.seek(Number(this.scrub.value)));
    this.vol.addEventListener('input', () => this.setVolume(Number(this.vol.value)));
    fillRange(this.vol, a.volume);
    if ('mediaSession' in navigator) {
      const on = (name, fn) => { try { navigator.mediaSession.setActionHandler(name, fn); } catch {} };
      on('play', () => this.resume()); on('pause', () => this.audio.pause());
      on('previoustrack', () => this.prev()); on('nexttrack', () => this.next());
    }
    this.paint();
  }

  get on() { return !this.root.hidden; }
  get current() { return this.queue[this.index] || null; }
  get playing() { return this.on && !this.audio.paused && !this.audio.ended; }
  get duration() { const d = this.audio.duration; return Number.isFinite(d) && d > 0 ? d : (this.current?.dur || 0); }
  isCurrent(song) { return !!song && this.current?.key === song.key; }

  /** fn() runs whenever the bar is drawn: the time moved, it plays or stops, another song, a new name or star. */
  watch(fn) { this.watchers.add(fn); }

  /** Play `key` out of this list; the rest of the list is what comes next. from: the list's name. play: false only loads it. */
  play(songs, key, { shuffle = this.shuffle, from = '', play = true } = {}) {
    if (!songs?.length) return;
    this.from = from;
    this.setShuffle(shuffle, true);
    this.base = [...songs];
    const { list, index } = playOrder(songs, key ?? songs[0].key, { shuffle: this.shuffle });
    this.queue = list;
    this.#load(index, play);
  }
  resume() { this.want = true; this.audio.play().catch(() => {}); }
  toggle() { if (!this.current) return; if (this.audio.paused) this.resume(); else this.audio.pause(); }
  pause() { try { this.audio.pause(); } catch {} }
  /** auto: the song ended by itself (repeat one plays it again; a tap on Next always moves on). failed: it could not be played. */
  next(auto = false, failed = false) {
    const n = stepIndex(this.index, this.queue.length, 1, auto ? (failed && this.repeat === 'one' ? 'off' : this.repeat) : (this.repeat === 'one' ? 'all' : this.repeat));
    if (n < 0 || (failed && n === this.index)) { this.want = false; this.audio.pause(); this.paint(); this.onChange?.(); return; }
    this.lastDir = 1;
    this.#load(n, true);
  }
  #beside(dir) { const n = stepIndex(this.index, this.queue.length, dir, this.repeat === 'one' ? 'all' : this.repeat); return n === this.index ? -1 : n; }
  /** Is there a song before (-1) / after (+1) this one? */
  hasStep(dir) { return this.#beside(dir) >= 0; }
  /** The song before / after, from its start. A paused bar stays paused. */
  step(dir) { const n = this.#beside(dir); if (n < 0) return; this.lastDir = dir; this.#load(n, this.playing); }
  /** Back to the start of the song; a second tap (in its first 3 seconds) goes to the song before. */
  prev() {
    if (this.audio.currentTime > 3) { this.audio.currentTime = 0; this.paint(); return; }
    const n = stepIndex(this.index, this.queue.length, -1, this.repeat === 'one' ? 'all' : this.repeat);
    if (n < 0) { this.audio.currentTime = 0; this.paint(); return; }
    this.lastDir = -1;
    this.#load(n, true);
  }
  setShuffle(on, quiet = false) {
    this.shuffle = !!on; store.set('music:shuffle', this.shuffle ? '1' : '0');
    if (!quiet && this.current) { const { list, index } = playOrder(this.base, this.current.key, { shuffle: this.shuffle }); this.queue = list; this.index = index; }
    this.paint();
  }
  setRepeat(mode) { this.repeat = mode; store.set('music:repeat', mode); this.paint(); }
  nextRepeat() { this.setRepeat(REPEATS[(REPEATS.indexOf(this.repeat) + 1) % REPEATS.length]); }
  setVolume(v) { this.audio.volume = v; store.set('music:volume', String(this.audio.volume)); this.vol.value = String(v); this.paint(); }
  seek(sec) { this.audio.currentTime = sec; this.paint(); }
  /** The song's star (btn: the one that was tapped rests meanwhile). */
  async star(btn) { const s = this.current; if (!s) return; btn.disabled = true; try { await this.onFavorite?.(s); } finally { btn.disabled = false; this.paint(); } }
  /** Stop and hide the bar. */
  stop() {
    this.pause(); this.audio.removeAttribute('src'); try { this.audio.load(); } catch {}
    this.queue = []; this.base = []; this.index = -1;
    this.#show(false); this.paint(); this.onChange?.();
  }
  /** The songs were loaded again: take their new names and stars; a deleted song leaves the queue. */
  sync(songs) {
    if (!this.queue.length) return;
    const by = new Map(songs.map((s) => [s.key, s])), cur = this.current;
    const now = (s) => by.get(s.key) || (s.id ? null : s); // one without a Files entry (yet) stays as it is
    this.base = this.base.map(now).filter(Boolean);
    this.queue = this.queue.map(now).filter(Boolean);
    if (cur && !now(cur)) { this.stop(); return; }
    this.index = this.queue.findIndex((s) => s.key === cur?.key);
    this.paint();
  }

  #load(index, play) {
    this.index = index;
    const s = this.current; if (!s) return;
    this.counted = false; this.failed = false; this.want = play;
    this.audio.src = viewUrl(s.file);
    this.audio.load();
    this.#show(true);
    this.cover.replaceChildren(coverEl(s, 'sm', 'song-cover'));
    if ('mediaSession' in navigator && window.MediaMetadata) {
      try { navigator.mediaSession.metadata = new MediaMetadata({ title: s.title, artist: s.model || 'Comfy UI', ...(s.cover ? { artwork: [{ src: coverUrl(s.file, 'lg') }] } : {}) }); } catch {}
    }
    if (play) this.audio.play().catch(() => {});
    this.paint(); this.onChange?.();
  }
  #show(on) { this.root.hidden = !on; document.body.classList.toggle('mbar-on', on); }
  /** One play per load, counted on the PC once the song really sounds. */
  #count() {
    const s = this.current; if (!s || this.counted) return;
    this.counted = true;
    const d = this.audio.duration;
    api.songPlayed(s.file, Number.isFinite(d) ? d : 0).then((info) => { Object.assign(s, { plays: info.plays ?? s.plays, playedAt: info.playedAt ?? s.playedAt, dur: info.dur ?? s.dur }); this.onPlayed?.(s, info); }).catch(() => {});
  }

  paint() {
    const s = this.current, a = this.audio, d = this.duration, t = s ? a.currentTime || 0 : 0;
    this.title.textContent = s?.title || ''; this.tags.textContent = s?.tags || s?.model || '';
    const playing = this.playing;
    this.playBtn.firstChild.className = `i ${playing ? 'i-pause' : 'i-play'}`;
    this.playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play'); this.playBtn.title = playing ? 'Pause' : 'Play';
    this.root.classList.toggle('playing', playing);
    this.scrub.max = String(d || 0); this.scrub.value = String(t);
    fillRange(this.scrub, d ? t / d : 0); fillRange(this.vol, a.volume);
    this.line.firstChild.style.width = `${d ? Math.min(100, (t / d) * 100) : 0}%`;
    this.at.textContent = fmtTime(t); this.len.textContent = fmtTime(d);
    this.shuffleBtn.classList.toggle('on', this.shuffle); this.shuffleBtn.setAttribute('aria-pressed', String(this.shuffle));
    this.repeatBtn.classList.toggle('on', this.repeat !== 'off'); this.repeatBtn.classList.toggle('one', this.repeat === 'one');
    this.repeatBtn.setAttribute('aria-label', { off: 'Repeat', all: 'Repeat: the whole list', one: 'Repeat: this song' }[this.repeat]); this.repeatBtn.title = this.repeatBtn.getAttribute('aria-label');
    const fav = !!s?.favorite;
    this.starBtn.firstChild.className = `i ${fav ? 'i-star-fill' : 'i-star'}`; this.starBtn.classList.toggle('on', fav);
    this.starBtn.setAttribute('aria-label', fav ? 'Remove from Favorites' : 'Favorite'); this.starBtn.setAttribute('aria-pressed', String(fav));
    const many = this.queue.length > 1;
    this.prevBtn.disabled = !s; this.nextBtn.disabled = !many;
    for (const fn of this.watchers) fn();
  }
}
