// music.js - what the Music pages need to know about a song beyond its History entry:
// how long it is and how often it was played. Kept on the PC in data/music.json, so every
// device shows the same "Most played" and "Jump back in".
// -----------------------------------------------------------------------------
//   plays  { "<subfolder>/<filename>": { n, at } }   counted when a device starts a song
//   dur    { "<subfolder>/<filename>": { sec, mtime, t, tags?, lyrics? } }  read once with ffprobe, in the
//          background: the length, and the style tags and lyrics ComfyUI saved inside the file (a song made
//          straight in ComfyUI has no prompt in Files, so this is what names it)
// A song whose length is not known yet is simply sent without one: the app shows the
// length the preset was asked for until the real one is there.
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { JsonStore } from './json-store.js';
import { safeFileName, safeSubfolder } from './outputs.js';
import { fileKind } from '../app/js/lib/outputs.js';
import { textsFromPrompt } from './covers.js';

const execP = (cmd, args, timeout = 20000) => new Promise((resolve, reject) => execFile(cmd, args, { timeout, windowsHide: true }, (e, out) => (e ? reject(e) : resolve(String(out)))));
const MAX_SONG = 6 * 3600; // seconds: anything longer is not a length a device may report

export const songKey = (ref) => `${ref?.subfolder || ''}/${ref?.filename || ''}`;
const WORDS_MAX = 5000; // the lyrics inside a file, as the player shows them

export function createMusic({ dataDir, ffmpeg = 'ffmpeg', outputDirOf = async () => null, copyOf = () => null, log = () => {}, run = execP, parallel = 3 } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const ffprobe = /ffmpeg(\.exe)?$/i.test(ffmpeg) ? ffmpeg.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace('ffmpeg', 'ffprobe')) : 'ffprobe';
  const store = new JsonStore(path.join(dataDir, 'music.json'), { empty: () => ({ version: 1, plays: {}, dur: {} }), valid: (d) => !!d && typeof d.plays === 'object' && typeof d.dur === 'object' });
  store.load();
  const ok = (ref) => !!ref && (ref.type || 'output') === 'output' && fileKind(ref) === 'audio' && safeFileName(ref.filename) && safeSubfolder(ref.subfolder ?? '');
  const waiting = new Map(); // key -> ref, songs whose length is still to be read
  const failed = new Set();  // could not be read: not tried again until the app restarts
  let running = 0, dirty = false, idle = null, wake = null;

  async function source(ref) {
    const out = await outputDirOf();
    const first = out ? path.join(out, ...(ref.subfolder ? ref.subfolder.split('/') : []), ref.filename) : null;
    for (const get of [() => first, () => copyOf(ref)]) {
      const p = get(); if (!p) continue;
      try { const st = await fs.promises.stat(p); if (st.isFile()) return { src: p, mtime: Math.round(st.mtimeMs) }; } catch {}
    }
    return null;
  }

  async function save() { try { await store.save(); } catch (e) { log(`music: not saved (${e.message})`); } }

  async function work() {
    while (waiting.size) {
      const [key, ref] = waiting.entries().next().value;
      waiting.delete(key);
      try {
        const s = await source(ref);
        if (!s) { failed.add(key); continue; }
        const o = JSON.parse(await run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:format_tags', '-of', 'json', s.src], 20000));
        const sec = Number(o.format?.duration);
        const low = Object.fromEntries(Object.entries(o.format?.tags || {}).map(([k, v]) => [k.toLowerCase(), v]));
        const x = low.prompt ? textsFromPrompt(low.prompt) : {};
        const cut = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined);
        const tags = cut(x.tags || x.prompt || x.caption || x.style || x.description, 400), lyrics = cut(x.lyrics || x.text, WORDS_MAX);
        if (Number.isFinite(sec) && sec > 0 && sec < MAX_SONG) { store.data.dur[key] = { sec: Math.round(sec * 100) / 100, mtime: s.mtime, t: 2, ...(tags ? { tags } : {}), ...(lyrics ? { lyrics } : {}) }; dirty = true; } else failed.add(key);
      } catch { failed.add(key); }
    }
  }
  /** Was this file read? Lyrics read before the player showed them (t: 1) were cut at 400 characters: those are read once more. */
  const read = (d) => !!d?.t && !(d.t < 2 && d.lyrics?.length >= 400);
  /** Read the lengths of these songs in the background (the ones not known yet). */
  function kick(refs = []) {
    if (store.locked) return;
    for (const ref of refs) { if (!ok(ref)) continue; const k = songKey(ref); if (!read(store.data.dur[k]) && !failed.has(k)) waiting.set(k, ref); }
    if (!waiting.size || idle) return;
    idle = (async () => {
      const jobs = [];
      for (let i = 0; i < parallel; i++) { running++; jobs.push(work().finally(() => { running--; })); }
      await Promise.all(jobs);
      if (dirty) { dirty = false; await save(); }
      idle = null;
      if (waiting.size) kick();
      wake?.();
    })();
  }

  /** { dur, plays, playedAt, saved: { tags, lyrics } }: only what is known. saved = the text inside the file. */
  function info(ref) {
    if (!ok(ref)) return {};
    const k = songKey(ref), d = store.data.dur[k], p = store.data.plays[k];
    return { ...(d ? { dur: d.sec } : {}), ...(d && (d.tags || d.lyrics) ? { saved: { ...(d.tags ? { tags: d.tags } : {}), ...(d.lyrics ? { lyrics: d.lyrics } : {}) } } : {}), ...(p ? { plays: p.n, playedAt: p.at } : {}) };
  }

  /** A device started this song. dur: the length its player read, kept when the PC has none yet. */
  async function play(ref, { dur = null, now = Date.now() } = {}) {
    if (!ok(ref)) return null;
    store.ensureWritable();
    const k = songKey(ref), p = store.data.plays[k] || { n: 0, at: 0 };
    store.data.plays[k] = { n: p.n + 1, at: now };
    const sec = Number(dur);
    if (!store.data.dur[k] && Number.isFinite(sec) && sec > 0 && sec < MAX_SONG) store.data.dur[k] = { sec: Math.round(sec * 100) / 100, mtime: 0 };
    await save();
    return info(ref);
  }

  /** The song is gone: forget it. */
  async function forget(refs = []) {
    let hit = false;
    for (const ref of refs) { const k = songKey(ref); if (store.data.plays[k] || store.data.dur[k]) { delete store.data.plays[k]; delete store.data.dur[k]; hit = true; } }
    if (hit && !store.locked) await save();
  }

  /** Tests: resolves when the background reading is done. */
  const settled = () => (idle ? new Promise((r) => { wake = r; }).then(() => { wake = null; }) : Promise.resolve());

  return { info, play, kick, forget, settled, get busy() { return !!idle; } };
}
