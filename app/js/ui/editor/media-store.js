// media-store.js - the files an edit plays. The PC makes light copies
// (server/editor/media.js); each one is downloaded to this device whole, before
// it plays, and kept for next time: playing and scrubbing then never wait on the
// network, at home or away.
import { api } from './editor-api.js';

const CACHE = 'editor-media-v1';
const KEEP = 400; // files; past that the cache starts again
export const keyOf = (s) => `${s.h}/${s.name}`;
export const fileUrl = (key, name) => `/api/editor/file/${key}/${name}`;

export class MediaStore {
  /** onChange(): something became ready (or failed). */
  constructor(onChange = () => {}) {
    this.onChange = onChange;
    this.items = new Map(); // "h/name" -> { h, name, state, info fields, url, strip }
    this.timer = null;
    this.loading = new Set();
    this.closed = false;
  }

  get(src) { return src ? this.items.get(keyOf(src)) || null : null; }

  /** Ask for these sources (ignored when already asked). */
  want(sources) {
    let added = false;
    for (const s of sources) {
      if (!s?.h || this.items.has(keyOf(s))) continue;
      this.items.set(keyOf(s), { h: s.h, name: s.name, state: 'preparing' });
      added = true;
    }
    if (added) this.#poll(0);
  }

  retry() {
    for (const [k, m] of this.items) if (m.state === 'error') { this.items.set(k, { h: m.h, name: m.name, state: 'preparing' }); this.retrying = true; }
    this.#poll(0);
    this.onChange(); // the clips say "getting ready" again
  }

  close() { this.closed = true; clearTimeout(this.timer); for (const m of this.items.values()) { if (m.url) URL.revokeObjectURL(m.url); if (m.stripUrl) URL.revokeObjectURL(m.stripUrl); } this.items.clear(); }

  #poll(ms) {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.#ask(), ms);
  }

  async #ask() {
    const ask = [...this.items.values()].filter((m) => m.state === 'preparing').map((m) => ({ h: m.h, name: m.name }));
    if (!ask.length) return;
    let r;
    try { r = await api.media(ask, this.retrying); this.retrying = false; } catch { return this.#poll(3000); }
    if (this.closed) return;
    for (const it of r.items) {
      const k = keyOf(it);
      if (this.items.get(k)?.state !== 'preparing') continue;
      if (it.status === 'missing' || it.status === 'error') this.items.set(k, { h: it.h, name: it.name, state: it.status, error: it.error });
      else if (it.status === 'ready') { this.items.set(k, { ...it, state: 'downloading' }); this.#download(k); }
    }
    this.onChange();
    if ([...this.items.values()].some((m) => m.state === 'preparing')) this.#poll(1000);
  }

  async #blobUrl(url) {
    const store = await globalThis.caches?.open(CACHE).catch(() => null);
    let res = await store?.match(url);
    if (!res) {
      res = await fetch(url);
      if (!res.ok) throw new Error(`download failed (${res.status})`);
      if (store) {
        if ((await store.keys()).length > KEEP) await globalThis.caches.delete(CACHE);
        await store.put(url, res.clone()).catch(() => {});
      }
    }
    return URL.createObjectURL(await res.blob());
  }

  async #download(k) {
    const m = this.items.get(k);
    try {
      m.url = await this.#blobUrl(fileUrl(m.key, m.kind === 'video' ? 'proxy.mp4' : m.kind === 'audio' ? 'audio.m4a' : m.alpha ? 'image.png' : 'image.jpg'));
      if (m.kind === 'video') m.stripUrl = await this.#blobUrl(fileUrl(m.key, 'strip.jpg'));
      m.state = 'ready';
    } catch (e) { m.state = 'error'; m.error = e.message; }
    if (!this.closed) this.onChange();
  }

  /** One source, waited for (the media sheet's "add"). Resolves to the item (ready, missing or error). */
  async wait(src) {
    this.want([src]);
    for (;;) {
      const m = this.get(src);
      if (!m || this.closed || ['ready', 'missing', 'error'].includes(m.state)) return m;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}
