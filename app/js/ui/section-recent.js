// section-recent.js - under "This session" on every section's Create page (wide screens):
// the newest things of that section's kind in the project being worked in, so what you
// made before is one tap away while you make more. Image: pictures. Video: clips, and the
// edits. Music: songs. 3D: models. The same data as the project board (lib/board.js).
import { h } from './dom.js';
import * as api from '../api.js';
import { api as editorApi } from './editor/editor-api.js';
import { editLength } from './editor/edits-view.js';
import { posterUrl } from '../comfy-client.js';
import { mainFile } from '../lib/outputs.js';
import { boardOf, kindOf, KIND_ICON } from '../lib/board.js';
import { titleOf, lengthOf, coverUrl } from '../lib/songs.js';
import { fmtTime } from './audio-player.js';

const SEC = {
  image: { kind: 'image', title: 'Recent pictures', n: 8 },
  video: { kind: 'video', title: 'Recent clips', n: 4 },
  music: { kind: 'audio', title: 'Recent songs', n: 5 },
  d3: { kind: '3d', title: 'Recent models', n: 4 },
};
const ic = (name) => h(`i.i.${name}`, { 'aria-hidden': 'true' });

export class SectionRecent {
  /**
   * @param o.host
   * @param o.project() -> { id, name } | null
   * @param o.hooks { onOpen(entry, list), onBoard(), onOpenEdit(id), onEditor(), onBuild() }
   */
  constructor(o = {}) {
    Object.assign(this, o);
    this.entries = []; this.edits = []; this.section = 'image';
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.load(); });
  }

  /** The section on screen changed (or the project): draw from what is known. */
  show(section) { if (section !== this.section) { this.section = section; } this.render(); }

  async load() {
    const token = (this.token = {});
    try {
      const [sessions, edits] = await Promise.all([api.getHistory(), editorApi.list().catch(() => ({ edits: [] }))]);
      if (token !== this.token) return;
      this.entries = sessions.flatMap((s) => s.entries); this.edits = edits.edits || [];
    } catch { return; } // the form works without this block
    this.render();
  }

  render() {
    const cfg = SEC[this.section], p = this.project?.() || null;
    const b = boardOf(this.entries, this.edits, p?.id || null), list = b[cfg.kind];
    const sig = JSON.stringify([this.section, p?.id || '', list.slice(0, cfg.n).map((e) => [e.id, e.favorite, e.title, e.autoTitle, mainFile(e)?.cover]), this.section === 'video' ? b.edits.slice(0, 3).map((x) => [x.id, x.name, x.duration]) : 0]);
    if (sig === this.sig) return;
    this.sig = sig;
    const where = p ? `in ${p.name}` : 'not in a project';
    const head = (title, sub, label, act, fn) => h('div.sr-head', {}, h('b', {}, title), h('small', {}, sub), h('button.link', { type: 'button', dataset: { act }, onclick: fn }, label));
    const out = [];
    if (list.length) {
      out.push(head(cfg.title, where, 'Project board', 'recent-board', () => this.hooks?.onBoard?.()));
      out.push(cfg.kind === 'audio'
        ? h('div.sr-songs', {}, ...list.slice(0, cfg.n).map((e) => this.#song(e, list)))
        : h(`div.sr-tiles.k-${this.section}`, {}, ...list.slice(0, cfg.n).map((e) => this.#tile(e, list, b))));
    }
    if (this.section === 'video' && b.edits.length) {
      out.push(head('Edits', where, 'Open the editor', 'recent-editor', () => this.hooks?.onEditor?.()));
      out.push(h('div.sr-edits', {}, ...b.edits.slice(0, 3).map((x) => h('button.sr-edit', { type: 'button', dataset: { edit: x.id }, onclick: () => this.hooks?.onOpenEdit?.(x.id) },
        h('span.sr-edit-ic', {}, ic('i-film-edit')), h('span.sr-edit-t', {}, h('b', {}, x.name), h('small', {}, [`${x.clips} ${x.clips === 1 ? 'clip' : 'clips'}`, x.hasMusic ? 'music' : null].filter(Boolean).join(' · '))), h('span.sr-len', {}, editLength(x.duration))))));
    }
    if (this.section === 'd3' && list.length) out.push(h('div.sr-head', {}, h('small', {}, 'A model built part by part in Blender starts on the Build page.'), h('button.link', { type: 'button', dataset: { act: 'recent-build' }, onclick: () => this.hooks?.onBuild?.() }, 'Open Build')));
    this.host.hidden = !out.length;
    this.host.replaceChildren(...out);
  }

  #thumb(e) { const f = mainFile(e) || e.images[0]; return posterUrl(f, { v: f.v ?? e.promptId ?? e.id }); }

  #tile(e, list, b) {
    const kind = kindOf(e), from = b.from(e);
    const img = h('img', { src: this.#thumb(e), alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => img.replaceWith(ic(KIND_ICON[kind])), { once: true });
    const src = from && kind !== 'image' ? h('img.sr-from', { src: this.#thumb(from), alt: '', title: 'Made from this', loading: 'lazy' }) : null;
    src?.addEventListener('error', () => src.remove(), { once: true });
    return h('button.sr-tile', { type: 'button', dataset: { id: e.id }, 'aria-label': String(e.prompt || '').slice(0, 60) || 'Open', onclick: () => this.hooks?.onOpen?.(e, list) }, img, src);
  }

  #song(e, list) {
    const f = mainFile(e), dur = lengthOf(e, f);
    const cover = h('span.sr-cover', {}, ic('i-music'));
    if (f.cover) cover.append(h('img', { src: coverUrl(f), alt: '', loading: 'lazy' }));
    return h('button.sr-song', { type: 'button', dataset: { id: e.id }, onclick: () => this.hooks?.onOpen?.(e, list) },
      cover, h('span.sr-song-t', {}, h('b', {}, titleOf(e, f)), h('small', {}, String(e.prompt || '').replace(/\s+/g, ' ').trim())), h('span.sr-len', {}, dur ? fmtTime(dur) : ''));
  }
}
