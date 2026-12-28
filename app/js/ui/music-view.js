// music-view.js - Listen, the Music section's page for playing what was made (Create is the form).
// It has two views:
//   the first view   cards for the projects with songs and for Favorites, "Jump back in"
//                    (played last), and three short lists: Newest, Favorites, Most played.
//   one list         (All songs, Favorites, a project): a header with Play and Shuffle, then a
//                    row per song with its cover, name, model, prompt and length.
// A tap on a song plays it in the bar at the bottom (music-bar.js) with the list it is in
// as the queue. Holding a song (right-click on a PC) opens its menu, with Rename. The songs are the audio results of Files; nothing is stored twice.
import { h } from './dom.js';
import * as api from '../api.js';
import { openLayer, whenIdle } from './layers.js';
import { ActionMenu, moreButton, driveLogo, onHold } from './action-menu.js';
import { fmtTime } from './audio-player.js';
import { coverEl } from './music-bar.js';
import { songsOf, songMeta, playlistsOf, homeOf, searchSongs, fmtTotal, countSongs } from '../lib/songs.js';

/** Ask for a song's name. Resolves the text, or null when cancelled. */
export function nameDialog(title, value = '') {
  return new Promise((resolve) => {
    const end = (v, fromBack) => { scrim.remove(); box.remove(); if (!fromBack) layer.release(); resolve(v); };
    const input = h('input.name-input', { type: 'text', value, maxlength: 80, 'aria-label': title, autocomplete: 'off', enterkeyhint: 'done' });
    const save = () => end(input.value.replace(/\s+/g, ' ').trim());
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    const scrim = h('div.sheet-scrim', { onclick: () => end(null) });
    const box = h('div.confirm.name-dialog', { role: 'dialog', 'aria-label': title },
      h('p', {}, title), input,
      h('div.confirm-actions', {}, h('button.btn', { type: 'button', dataset: { act: 'cancel' }, onclick: () => end(null) }, 'Cancel'), h('button.btn.primary', { type: 'button', dataset: { act: 'save-name' }, onclick: save }, 'Save')));
    document.body.append(scrim, box);
    const layer = openLayer(() => end(null, true), { panel: box, first: input });
    input.select();
  });
}

export class MusicView {
  /**
   * @param o.host, o.bar (MusicBar), o.search (the top bar's search box)
   * @param o.projects() -> [{ id, name }]   o.currentProject() -> id | null   o.labelOf(workflowId)
   * @param o.onChange(on)        the page opened or closed
   * @param o.onCreate()          "Create a song"
   * @param o.hooks { canRetake(file, meta), onRetake, onOpen(song, list, from), onFavorite(meta) -> Promise, onRename(file, meta) -> Promise, onDelete(file, meta) -> Promise<boolean>,
   *                  onMove(ids) -> Promise<boolean>, onSave(file), onShare(file), onEdit(file, meta) }
   */
  constructor(o = {}) {
    Object.assign(this, o);
    this.page = 'home'; this.list = 'all'; this.sort = 'new'; this.q = '';
    this.songs = []; this.loaded = false;
    this.menu = new ActionMenu();
    this.body = h('div.mv-body');
    this.root = h('div.music-view', { hidden: true }, this.body);
    this.host.append(this.root);
    this.search?.addEventListener('input', () => { this.q = this.search.value; this.render(); });
    window.addEventListener('popstate', () => { if (this.on && !history.state?.music) this.close(true); });
    document.addEventListener('visibilitychange', () => { if (this.on && !document.hidden) this.load(); });
  }
  get on() { return !this.root.hidden; }

  /** Both views are the Listen page. page: 'home' (cards and short lists) | 'library' (one list of songs); list: its playlist key; replace: take over the current Back entry. */
  async open({ page = 'home', list = null, sort = null, replace = false } = {}) {
    this.page = page;
    if (list) this.list = list;
    if (sort) this.sort = sort; else if (list) this.sort = 'new';
    if (!this.on) {
      const st = { history: true, music: true };
      if (replace) history.replaceState(st, ''); else history.pushState(st, '');
      this.q = ''; if (this.search) this.search.value = '';
      this.#paintOn(true);
    } else this.onChange?.(true);
    this.render();
    this.body.scrollTop = 0;
    await this.load();
  }
  close(fromPop) {
    if (!this.on) return;
    this.menu.close();
    this.#paintOn(false);
    if (!fromPop) whenIdle(() => { if (history.state?.music) history.back(); });
  }
  #paintOn(on) {
    this.root.hidden = !on; this.host.hidden = !on;
    document.body.classList.toggle('lora-on', on); // the same page layout as the LoRA section
    document.body.classList.toggle('music-on', on);
    this.onChange?.(on);
  }

  /** Read the songs again (also called when a song was made, renamed, starred, moved or deleted elsewhere). */
  async load() {
    const token = (this.token = {});
    try {
      const sessions = await api.getHistory();
      if (token !== this.token) return;
      this.songs = songsOf(sessions.flatMap((s) => s.entries), { labelOf: this.labelOf });
      this.loaded = true; this.error = '';
      this.bar?.sync(this.songs);
    } catch (e) { if (token !== this.token) return; this.error = e.message; }
    if (this.on) this.render();
  }

  get playlists() { return playlistsOf(this.songs, this.projects?.() || []); }
  /** The list of songs that is open (falls back to All songs when it is gone). */
  get playlist() { const all = this.playlists; return all.find((l) => l.key === this.list) || all[0]; }
  /** Its songs as shown: sorted, then searched. */
  shown(pl = this.playlist) {
    const list = this.sort === 'plays' ? [...pl.songs].sort((a, b) => b.plays - a.plays || b.at - a.at) : pl.songs;
    return searchSongs(list, this.q);
  }

  play(list, key, opts) { if (list.length) this.bar?.play(list, key, opts); }

  // ---- drawing ------------------------------------------------------------------------
  render() {
    if (!this.on) return;
    const top = this.body.scrollTop;
    if (!this.loaded) this.body.replaceChildren(h('p.muted.mv-msg', {}, this.error ? `The songs could not be read: ${this.error}` : 'Loading…'));
    else if (!this.songs.length) this.body.replaceChildren(this.#empty());
    else if (this.page === 'home') this.body.replaceChildren(...(this.q.trim() ? this.#results() : this.#home()));
    else this.body.replaceChildren(...this.#library());
    this.body.scrollTop = top;
    this.paintPlaying();
  }
  /** Mark the row of the song in the bar (called when the bar changes too). */
  paintPlaying() {
    const cur = this.bar?.current?.key, playing = !!this.bar?.playing;
    for (const el of this.body.querySelectorAll('[data-song]')) {
      const on = el.dataset.song === cur;
      el.classList.toggle('current', on); el.classList.toggle('sounding', on && playing);
    }
  }

  #empty() {
    return h('div.mv-empty', {}, h('i.i.i-music', { 'aria-hidden': 'true' }), h('b', {}, 'No songs yet'),
      h('p.muted', {}, 'Songs, voices and sound effects you make show up here, ready to play.'),
      h('button.btn.primary.mv-create', { type: 'button', dataset: { act: 'create-song' }, onclick: () => this.onCreate?.() }, h('i.i.i-sparkles', { 'aria-hidden': 'true' }), h('span', {}, 'Create a song')));
  }

  #home() {
    const home = homeOf(this.songs, this.projects?.() || [], { current: this.currentProject?.() || null });
    const out = [];
    if (home.cards.length) out.push(h('div.mv-cards', { dataset: { n: String(home.cards.length) } }, ...home.cards.map((pl) => this.#card(pl))));
    if (home.jump.length) out.push(h('h3.mv-h', {}, 'Jump back in'), h('div.mv-jump', {}, ...home.jump.map(({ song, note }) => this.#tile(song, note, home.jump.map((j) => j.song), 'Jump back in'))));
    const col = (title, list, see) => h('section.mv-col', { dataset: { list: see.list + (see.sort ? `:${see.sort}` : '') } },
      h('div.mv-colhead', {}, h('h3.mv-h', {}, title), h('button.mv-see', { type: 'button', onclick: () => this.open({ page: 'library', ...see }) }, 'See all')),
      list.length ? h('div.mv-short', {}, ...list.map((s) => this.#row(s, list, { short: true, from: title }))) : h('p.muted.mv-none', {}, see.none));
    out.push(h('div.mv-cols', {},
      col('Newest', home.newest, { list: 'all', sort: 'new', none: '' }),
      col('Favorites', home.favorites, { list: 'fav', none: 'Tap the star on a song to keep it here.' }),
      col('Most played', home.most, { list: 'all', sort: 'plays', none: 'The songs you play most show up here.' })));
    return out;
  }

  #results() {
    const list = searchSongs(this.songs, this.q);
    return [h('h3.mv-h', {}, `${countSongs(list.length)} found`), list.length ? h('div.mv-rows', {}, ...list.map((s, i) => this.#row(s, list, { n: i + 1, from: 'Search' }))) : h('p.muted.mv-none', {}, 'Nothing matches. Try the name, a style or the model.')];
  }

  /** A big card on the first view: tap = its playlist; the round button plays it. */
  #card(pl) {
    const open = () => this.open({ page: 'library', list: pl.key });
    const card = h('div.mv-card', { dataset: { list: pl.key }, role: 'button', tabindex: 0, onclick: open, onkeydown: (e) => { if (e.key === 'Enter') open(); } },
      pl.cover ? coverEl(pl.cover, 'lg', 'mv-card-art') : h('span.mv-card-art', {}, h('i.i.i-music', { 'aria-hidden': 'true' })),
      h('small.mv-card-n', {}, `${countSongs(pl.n)} · ${fmtTotal(pl.sec)}`),
      h('span.mv-card-t', {}, h('b', {}, pl.name), h('small', {}, pl.kind === 'Project' ? 'Project' : pl.note)),
      h('button.mv-card-play', { type: 'button', 'aria-label': `Play ${pl.name}`, title: `Play ${pl.name}`, dataset: { act: 'play-list' }, onclick: (e) => { e.stopPropagation(); this.play(pl.songs, pl.songs[0]?.key, { shuffle: false, from: pl.name }); } }, h('i.i.i-play', { 'aria-hidden': 'true' })));
    return card;
  }

  /** A "Jump back in" tile. */
  #tile(s, note, list, from) {
    const tile = h('button.mv-tile', { type: 'button', dataset: { song: s.key }, onclick: () => this.play(list, s.key, { from }) }, coverEl(s), h('span.mv-tile-t', {}, h('b', {}, s.title), h('small', {}, note)));
    onHold(tile, (at) => this.#menu(at, s, list, from));
    return tile;
  }

  /** One song. short: the narrow rows of the first view (cover, name, prompt, length). n: its number in the list. */
  #row(s, list, { short = false, n = 0, from = '' } = {}) {
    const meta = songMeta(s);
    const star = h(`button.mv-star${s.favorite ? '.on' : ''}`, { type: 'button', 'aria-label': s.favorite ? 'Remove from Favorites' : 'Favorite', 'aria-pressed': String(s.favorite), dataset: { act: 'star' },
      onclick: async (e) => { e.stopPropagation(); await this.favorite(s); } }, h(`i.i.${s.favorite ? 'i-star-fill' : 'i-star'}`, { 'aria-hidden': 'true' }));
    const more = moreButton((e) => { e?.stopPropagation?.(); this.#menu(more, s, list, from); });
    more.addEventListener('click', (e) => e.stopPropagation());
    const canRetake = !short && !!this.hooks?.canRetake?.(s.file, meta);
    const row = h(`div.mv-row${short ? '.short' : ''}`, { dataset: { song: s.key, id: s.id }, role: 'button', tabindex: 0, 'aria-label': `Play ${s.title}`,
      onclick: () => this.play(list, s.key, { from }), onkeydown: (e) => { if (e.key === 'Enter' && e.target === row) this.play(list, s.key, { from }); } },
      short ? null : h('span.mv-n', {}, h('span', {}, String(n)), h('i.i.i-audio-lines', { 'aria-hidden': 'true' })),
      coverEl(s),
      h('span.mv-row-t', {},
        h('span.mv-row-name', {}, h('b', {}, s.title), !short && s.model ? h('em.mv-badge', {}, s.model) : null, !short && s.retake ? h('em.mv-badge', {}, 'Retake') : null),
        h('small', {}, s.tags || s.model)),
      canRetake ? h('button.btn.mv-act', { type: 'button', dataset: { act: 'retake' }, title: 'Sing or play one part again, keep the rest', onclick: (e) => { e.stopPropagation(); this.bar?.pause(); this.hooks.onRetake(s.file, meta); } }, h('i.i.i-scissors', { 'aria-hidden': 'true' }), h('span', {}, 'Retake')) : null,
      short ? null : star,
      h('span.mv-len', {}, s.dur ? fmtTime(s.dur) : ''),
      short ? null : more);
    onHold(row, (at) => this.#menu(at, s, list, from));
    return row;
  }

  #library() {
    const all = this.playlists, pl = this.playlist, list = this.shown(pl);
    // back to the first view of Listen (the cards and short lists)
    const back = h('button.mv-chip.mv-back', { type: 'button', dataset: { act: 'listen-home' }, 'aria-label': 'Back to Listen', onclick: () => this.open({ page: 'home' }) }, h('i.i.i-chevron-left', { 'aria-hidden': 'true' }), 'Listen');
    const chip = (l) => h(`button.mv-chip${l.key === pl.key ? '.on' : ''}`, { type: 'button', 'aria-pressed': String(l.key === pl.key), dataset: { list: l.key }, onclick: () => this.open({ page: 'library', list: l.key }) }, l.name, h('em', {}, String(l.n)));
    const head = h('div.mv-head', {},
      pl.cover ? coverEl(pl.cover, 'lg', 'mv-head-art') : h('span.mv-head-art', {}, h('i.i.i-music', { 'aria-hidden': 'true' })),
      h('div.mv-head-t', {},
        h('small.mv-kind', {}, pl.kind),
        h('h2', {}, pl.name),
        h('p', {}, `${countSongs(pl.n)} · ${fmtTotal(pl.sec)} · ${this.sort === 'plays' ? 'Most played first' : pl.note}`),
        h('div.mv-head-acts', {},
          h('button.btn.primary.mv-play', { type: 'button', dataset: { act: 'play-all' }, disabled: !list.length, onclick: () => this.play(list, list[0]?.key, { shuffle: false, from: pl.name }) }, h('i.i.i-play', { 'aria-hidden': 'true' }), h('span', {}, 'Play')),
          h('button.mv-round', { type: 'button', 'aria-label': 'Shuffle play', title: 'Shuffle play', dataset: { act: 'shuffle-all' }, disabled: list.length < 2, onclick: () => this.play(list, list[Math.floor(Math.random() * list.length)]?.key, { shuffle: true, from: pl.name }) }, h('i.i.i-shuffle', { 'aria-hidden': 'true' })),
          h('button.mv-round', { type: 'button', 'aria-label': 'Create a song', title: 'Create a song', dataset: { act: 'create-song' }, onclick: () => this.onCreate?.() }, h('i.i.i-plus', { 'aria-hidden': 'true' })))));
    const rows = list.length
      ? h('div.mv-rows', {}, h('div.mv-rowhead', {}, h('span', {}, '#'), h('span', {}, 'Song'), h('span', {}, 'Length')), ...list.map((s, i) => this.#row(s, list, { n: i + 1, from: pl.name })))
      : h('p.muted.mv-none', {}, this.q.trim() ? 'Nothing matches. Try the name, a style or the model.' : 'No songs here yet.');
    return [h('div.mv-chips', { role: 'toolbar', 'aria-label': 'Playlists' }, back, ...all.map(chip)), head, rows];
  }

  // ---- what a song can do -------------------------------------------------------------
  #menu(anchor, s, list, from) {
    const k = this.hooks || {}, meta = songMeta(s), f = s.file;
    this.menu.open(anchor, [{ items: [
      { act: 'open-player', icon: 'i-maximize-2', label: 'Open the player', sub: 'The cover, the lyrics and more', fn: () => k.onOpen?.(s, list, from) },
      { act: 'favorite', icon: s.favorite ? 'i-star-fill' : 'i-star', label: s.favorite ? 'Remove from Favorites' : 'Favorite', on: s.favorite, fn: () => this.favorite(s) },
      { act: 'rename', icon: 'i-pencil', label: 'Rename', hidden: !!s.entry.other, fn: () => this.rename(s) },
    ] }, { items: [
      { act: 'retake', icon: 'i-scissors', label: 'Retake a part', sub: 'Sing or play one part again, keep the rest', hidden: !(k.onRetake && k.canRetake?.(f, meta)), fn: () => { this.bar?.pause(); k.onRetake(f, meta); } },
    ] }, { title: 'Keep & send', items: [
      { act: 'move', icon: 'i-folder-input', label: 'Move to project', hidden: !k.onMove, fn: async () => { if (await k.onMove([s.id])) this.load(); } },
      { act: 'save', icon: driveLogo(), label: 'Save…', sub: 'Google Drive or this phone', hidden: !k.onSave, fn: () => k.onSave(f) },
      { act: 'share', icon: 'i-share-2', label: 'Share', hidden: !k.onShare, fn: () => k.onShare(f) },
      { act: 'editor', icon: 'i-film-edit', label: 'Send to editor', hidden: !k.onEdit, fn: () => { this.bar?.pause(); k.onEdit(f, meta); } },
    ] }, { items: [
      { act: 'delete', icon: 'i-trash-2', label: 'Delete', danger: true, hidden: !k.onDelete, fn: async () => { if (await k.onDelete(f, meta)) this.load(); } },
    ] }]);
  }

  /** Toggle a song's star (the whole result's, like everywhere else in the app). */
  async favorite(s) {
    const meta = songMeta(s);
    await this.hooks?.onFavorite?.(meta);
    const fav = !!meta.favorite;
    for (const x of this.songs) if (x.id === s.id) { x.favorite = fav; x.entry.favorite = fav; }
    s.favorite = fav;
    this.bar?.paint();
    this.render();
  }

  async rename(s) {
    await this.hooks?.onRename?.(s.file, { ...songMeta(s), title: s.entry.title || s.title.replace(/ · \d+$/, '') }); // reads the songs again itself
  }
}
