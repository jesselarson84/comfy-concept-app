// json-store.js - one JSON file in data/, read and written so that a bad moment never empties it.
// -----------------------------------------------------------------------------
// On Windows an antivirus or backup tool can lock a file for a moment. A failed read used to
// count as "no file yet", and the next save then replaced the good file with an empty one. Now:
//   read   no file            -> the .bak when there is one, else empty
//          locked             -> tried again for about a second; still locked: nothing is written
//                                (saves are refused) and the read is repeated until it works
//          not usable (bad JSON) -> kept aside as <file>.corrupt-<time>, and the .bak is loaded
//   write  <file>.tmp, flushed to disk, then renamed over the file (tried again while it is locked):
//          a crash leaves the old file or the new one, never half of one
//   .bak   a copy of the last good file, made at most once a day
// save(): one write runs and at most one waits; the waiting one takes the data as it is when it
// starts, so 20 changes at once are 2 writes, and every caller waits for a write with its change.
// The files themselves look exactly as before.
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';

const LOCKED = new Set(['EPERM', 'EBUSY', 'EACCES']);
const DAY = 864e5;
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const defaultLog = (...a) => console.error(new Date().toISOString(), ...a);

export class JsonStore {
  /**
   * @param file   path of the JSON file
   * @param o.empty()      what an app without this file starts with
   * @param o.valid(d)     is this parsed file usable?
   * @param o.space        JSON indent (kept per file, so the files look the same as before)
   * @param o.onLoad(d, info)  called when a file that was locked at the start could be read after all
   */
  constructor(file, { empty = () => ({}), valid = (d) => !!d && typeof d === 'object' && !Array.isArray(d), space = 1, onLoad = null, log = defaultLog, waits = [100, 150, 250, 500], healMs = 5000 } = {}) {
    Object.assign(this, { file, empty, valid, space, onLoad, log, waits, healMs });
    this.name = path.basename(file);
    this.locked = false;   // the file is there but could not be read: never write over it
    this.restored = false; // the last load came from the .bak
    this.data = null;
    this.running = null; this.next = null; this.bakAt = null;
  }

  /** Reads the file into this.data (see the top) and returns it. Never throws. */
  load() {
    this.restored = false;
    let text;
    try { text = this.#read(this.file); } catch (e) {
      if (e.code !== 'ENOENT') { this.#lock(e); return (this.data = this.empty()); }
      this.locked = false;
      const bak = this.#bak();
      if (bak) this.log(`${this.name} is missing; loaded its backup ${this.name}.bak`);
      this.restored = !!bak;
      return (this.data = bak || this.empty());
    }
    const d = this.#parse(text);
    if (d) { this.locked = false; return (this.data = d); }
    const aside = `${this.file}.corrupt-${Date.now()}`;
    try { fs.copyFileSync(this.file, aside); } catch (e) { this.#lock(e); return (this.data = this.empty()); } // no copy kept: do not write over it
    this.locked = false;
    const bak = this.#bak();
    this.log(`${this.name} is damaged (kept as ${path.basename(aside)}); ${bak ? 'loaded its backup' : 'there is no backup, starting empty'}`);
    this.restored = !!bak;
    this.data = bak || this.empty();
    try { this.saveSync(); } catch (e) { this.log(`${this.name}: ${e.message}`); } // or every start would find it damaged again
    return this.data;
  }

  /** Throws (503) while the file cannot be read: call it before changing data. */
  ensureWritable() {
    if (!this.locked) return;
    throw Object.assign(new Error(`${this.name} on the PC cannot be read right now (another program has it open). Nothing was changed; try again in a moment.`), { status: 503 });
  }

  /** Saves this.data; resolves when a write that includes the change is on disk. */
  save() {
    if (this.locked) { try { this.ensureWritable(); } catch (e) { return Promise.reject(e); } }
    if (!this.next) {
      const p = Promise.resolve(this.running).catch(() => {}).then(() => { this.next = null; this.running = p; return this.#write(this.#text()); }); // a failed write must not poison the next
      this.next = p;
    }
    return this.next;
  }
  /** The write under way or waiting (settled when nothing is). */
  get writing() { return this.next || this.running || Promise.resolve(); }

  /** The same as save(), at once (for small files whose users are not async). */
  saveSync() {
    this.ensureWritable();
    const tmp = this.file + '.tmp';
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeFileSync(fd, this.#text()); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, this.file); break; } catch (e) { if (!LOCKED.has(e.code) || i >= this.waits.length) throw e; sleepSync(this.waits[i]); }
    }
    if (this.#bakDue()) { try { fs.copyFileSync(this.file, this.file + '.bak.tmp'); fs.renameSync(this.file + '.bak.tmp', this.file + '.bak'); this.bakAt = Date.now(); } catch { /* tried again at the next save */ } }
  }

  async #write(text) {
    const tmp = this.file + '.tmp';
    await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
    const h = await fs.promises.open(tmp, 'w');
    try { await h.writeFile(text); await h.sync(); } finally { await h.close(); }
    for (let i = 0; ; i++) {
      try { await fs.promises.rename(tmp, this.file); break; } catch (e) { if (!LOCKED.has(e.code) || i >= this.waits.length) throw e; await sleep(this.waits[i]); }
    }
    if (this.#bakDue()) { try { await fs.promises.copyFile(this.file, this.file + '.bak.tmp'); await fs.promises.rename(this.file + '.bak.tmp', this.file + '.bak'); this.bakAt = Date.now(); } catch { /* tried again at the next save */ } }
  }

  #text() { return JSON.stringify(this.data, null, this.space); }
  #parse(text) { try { const d = JSON.parse(text.replace(/^\uFEFF/, '')); return this.valid(d) ? d : null; } catch { return null; } }
  #read(file) {
    for (let i = 0; ; i++) {
      try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT' || i >= this.waits.length) throw e; sleepSync(this.waits[i]); }
    }
  }
  #bak() { try { return this.#parse(this.#read(this.file + '.bak')); } catch { return null; } }
  #bakDue() {
    if (this.bakAt === null) { try { this.bakAt = fs.statSync(this.file + '.bak').mtimeMs; } catch { this.bakAt = 0; } }
    return Date.now() - this.bakAt > DAY;
  }

  /** Locked after all tries: no writes, and look again every few seconds. */
  #lock(e) {
    if (!this.locked) this.log(`${this.name} cannot be read (${e.code || e.message}): nothing is saved to it until it can be`);
    this.locked = true;
    const again = () => {
      try { fs.readFileSync(this.file); } catch (x) { if (x.code !== 'ENOENT') { setTimeout(again, this.healMs).unref?.(); return; } }
      this.load();
      if (!this.locked) { this.log(`${this.name} can be read again (loaded)`); try { this.onLoad?.(this.data, { restored: this.restored }); } catch (x) { this.log(`${this.name}: ${x.message}`); } }
    };
    if (!this.healing) { this.healing = true; setTimeout(() => { this.healing = false; again(); }, this.healMs).unref?.(); }
  }
}
