// keep-files.js - COMFY-630: results kept on this device, so they open while the PC is away.
// -----------------------------------------------------------------------------
// Favorites first, then the projects picked in Settings, then the newest results, up to the
// limit set there. One file at a time, only while the app is in front, nothing is running and
// the device is not on mobile data. Every small picture is kept whatever the limit is.
// The files are in the Cache "kept-v1" under the address they have on the PC; the service
// worker hands them out (sw.js). A kid device asks the PC again about each kept file, and
// drops what Kid mode hides; switching to Kid mode empties everything (thumb-cache.js KID_CACHES).
// -----------------------------------------------------------------------------
import { posterUrl, fileUrlOnPc } from '../comfy-client.js';
import { modelUrl } from './glb.js';
import { coverUrl } from './songs.js';
import { fileKind } from './outputs.js';
import { pc } from './pc.js';

export const KEPT = 'kept-v1', POSTERS = 'posters-v1';
const LIMIT = 'keepLimitMB', PROJECTS = 'keepProjects', SIZES = 'keepSizes';
export const LIMITS = [[0, 'Only thumbnails'], [500, '500 MB'], [1000, '1 GB'], [2000, '2 GB'], [5000, '5 GB'], [10000, '10 GB'], [20000, '20 GB']];
export const DEFAULT_MB = 2000;
const MB = 1e6;
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
export const keepLimit = () => { const n = read(LIMIT, DEFAULT_MB); return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MB; };
export const keepProjects = () => new Set([read(PROJECTS, [])].flat().filter((x) => typeof x === 'string'));
export function setKeep({ limit, project, on }) {
  if (limit !== undefined) localStorage.setItem(LIMIT, String(Number(limit)));
  if (project) { const s = keepProjects(); if (on) s.add(project); else s.delete(project); localStorage.setItem(PROJECTS, JSON.stringify([...s])); }
}

/** History entries -> { full: [urls, the most wanted first], small: [urls] } */
export function planOf(entries, projects = new Set()) {
  const rank = (e) => (e.favorite ? 0 : projects.has(e.project) ? 1 : 2);
  const list = [...entries].sort((a, b) => rank(a) - rank(b) || String(b.createdAt).localeCompare(String(a.createdAt)));
  const full = new Set(), small = new Set();
  for (const e of list) {
    const v = (f) => f.v ?? e.promptId ?? e.id;
    for (const f of [...(e.files || []), ...(e.images || [])]) {
      if (!f?.filename || (f.type || 'output') !== 'output') continue;
      const kind = fileKind(f);
      small.add(posterUrl(f, { v: v(f) }));
      if (f.cover) small.add(coverUrl(f, 'sm'));
      // a 3D model: its light copy, the one the 3D view opens
      full.add(kind === '3d' && /\.glb$/i.test(f.filename) ? modelUrl(f, { v: v(f) }) : fileUrlOnPc(f));
      if (kind === 'video') full.add(posterUrl(f, { size: 'lg', v: v(f) }));
      if (f.cover) full.add(coverUrl(f, 'lg'));
    }
  }
  return { full: [...full], small: [...small] };
}

export class FileKeeper {
  /** entries() -> history entries; busy() -> a run is going; kid() -> a kid device */
  constructor({ entries, busy = () => false, kid = () => false, fetchImpl = (...a) => fetch(...a), store = globalThis.caches, onChange = () => {} }) {
    Object.assign(this, { entries, busy, kid, fetchImpl, store, onChange });
    this.timer = null; this.running = null; this.again = false; this.checked = new Set(); this.gen = 0;
    this.state = { files: 0, bytes: 0, waiting: 0, full: false };
  }
  /** Look again in a moment (after a run, a new limit, the PC came back). */
  soon(ms = 8000) { clearTimeout(this.timer); this.timer = setTimeout(() => this.sync(), ms); }
  /** Not now: hidden, the PC away, a run going, mobile data or data saver. */
  blocked() {
    const c = globalThis.navigator?.connection;
    return pc.away || !!globalThis.document?.hidden || this.busy() || !!c?.saveData || c?.type === 'cellular';
  }
  /** Drop what is being fetched now and put nothing more away (Kid mode is being switched on). */
  async stop() { clearTimeout(this.timer); this.again = false; this.gen++; this.abort?.abort(); await this.running; clearTimeout(this.timer); }
  sync() {
    if (this.running) { this.again = true; return this.running; }
    this.running = this.#sync().catch((e) => { if (e?.name !== 'QuotaExceededError') console.warn('keep files:', e?.message || e); })
      .finally(() => { this.running = null; if (this.again) { this.again = false; this.soon(1000); } });
    return this.running;
  }

  async #sync() {
    if (!this.store) return;
    const gen = this.gen;
    if (this.blocked()) { this.soon(60000); return; }
    globalThis.navigator?.storage?.persist?.().catch(() => {});
    const list = await this.entries(); // null: the PC did not answer
    if (!list || pc.away || gen !== this.gen) return;
    const kid = this.kid(), { full, small } = planOf(list, keepProjects());
    const cache = await this.store.open(KEPT), posters = await this.store.open(POSTERS);
    const path = (r) => { const u = new URL(r.url); return u.pathname + u.search; };
    const have = new Set((await cache.keys()).map(path));
    const wanted = new Set([...full, ...small]);
    for (const u of have) if (!wanted.has(u) || (kid && !(await this.#allowed(u)))) { await cache.delete(u); have.delete(u); }
    const old = read(SIZES, {}), sizes = {};
    for (const u of full) if (old[u]) sizes[u] = old[u];
    const save = () => { try { localStorage.setItem(SIZES, JSON.stringify(sizes)); } catch { /* full: sizes are asked again */ } };

    // 1. the small pictures. The service worker keeps the posters the PC marks for it (never on a kid device); the others go here.
    const known = new Set((await posters.keys()).map(path));
    for (const u of small) {
      if (have.has(u) || known.has(u)) continue;
      if (gen !== this.gen) return;
      if (this.blocked()) return this.soon(60000);
      await this.#get(cache, u, Infinity, { poster: !kid && u.startsWith('/api/poster') });
    }
    // 2. the files, the most wanted first, until the limit
    let limit = keepLimit() * MB, total = 0;
    const est = await globalThis.navigator?.storage?.estimate?.().catch(() => null);
    if (est?.quota) limit = Math.min(limit, [...have].reduce((n, u) => n + (sizes[u] || 0), 0) + Math.max(0, est.quota * 0.8 - est.usage));
    const keep = new Set(); let waiting = 0;
    for (const u of full) {
      if (gen !== this.gen) return;
      if (sizes[u] && total + sizes[u] > limit) { waiting++; continue; }
      if (!have.has(u)) {
        if (total >= limit) { waiting++; continue; }
        if (this.blocked()) { save(); this.#say(keep.size, total, waiting); return this.soon(60000); }
        const got = await this.#get(cache, u, limit - total);
        if (got.bytes) sizes[u] = got.bytes;
        if (!got.kept) { if (got.bytes) waiting++; continue; }
        have.add(u);
      }
      if (!sizes[u]) sizes[u] = (await (await cache.match(u))?.blob())?.size || 1;
      keep.add(u); total += sizes[u];
      if (keep.size % 10 === 0) this.#say(keep.size, total, waiting);
    }
    if (gen !== this.gen) return;
    for (const u of have) if (full.includes(u) && !keep.has(u)) await cache.delete(u);
    save();
    this.#say(keep.size, total, waiting);
  }
  #say(files, bytes, waiting) { this.state = { files, bytes, waiting }; localStorage.setItem('keepState', JSON.stringify(this.state)); this.onChange(this.state); }
  static state() { return read('keepState', { files: 0, bytes: 0, waiting: 0 }); }

  /** One file into the cache when it fits -> { kept, bytes } */
  async #get(cache, url, room, { poster = false } = {}) {
    const stop = this.abort = new AbortController(), gen = this.gen; let t = setTimeout(() => stop.abort(), 20000);
    try {
      const r = await this.fetchImpl(url, { cache: poster ? 'default' : 'no-store', signal: stop.signal });
      if (poster && r.headers.get('X-Poster-Cache') === '1' && globalThis.navigator?.serviceWorker?.controller) { await r.blob(); return { kept: true, bytes: 0 }; }
      clearTimeout(t); t = setTimeout(() => stop.abort(), 10 * 60000);
      const bytes = Number(r.headers.get('content-length')) || 0;
      if (r.status !== 200 || r.headers.get('X-Kid-Mode') || r.headers.get('X-Kept')) { stop.abort(); return { kept: false, bytes: 0 }; }
      if (bytes > room) { stop.abort(); return { kept: false, bytes }; }
      const blob = await r.blob();
      if (gen !== this.gen) return { kept: false, bytes: 0 };
      if (blob.size > room) return { kept: false, bytes: blob.size };
      await cache.put(url, new Response(blob, { headers: { 'Content-Type': r.headers.get('content-type') || blob.type || 'application/octet-stream', 'Content-Length': String(blob.size) } }));
      this.checked.add(url);
      return { kept: true, bytes: blob.size };
    } catch (e) { if (e?.name === 'QuotaExceededError') throw e; return { kept: false, bytes: 0 }; } finally { clearTimeout(t); }
  }
  /** Kid device: is this file still allowed? Asked once each time the app is opened. No answer: it stays, the PC is away. */
  async #allowed(url) {
    if (this.checked.has(url)) return true;
    try {
      const r = await this.fetchImpl(url, { method: 'HEAD', cache: 'no-store' });
      if (r.headers.get('X-Kid-Mode')) return false;
      if (r.ok) this.checked.add(url);
    } catch { /* away */ }
    return true;
  }
}
