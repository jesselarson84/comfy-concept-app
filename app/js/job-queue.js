// job-queue.js - a batch of N concept jobs and their live state.
// -----------------------------------------------------------------------------
// "Batch 6" = SIX separate ComfyUI jobs (each with its own seed), not one job
// with batch_size 6. Why: ComfyUI sends `executed` per job, so image 1 can be
// viewed while 2-6 still render; and cancelling drops just the unfinished ones.
//
// Each item: { key, promptId, status, progress, finishing, image, meta, historyId, error }
//   finishing: the sampler is done, ComfyUI decodes and saves (no percentage for that; lib/run-phase.js)
//   status: 'submitting' -> 'queued' -> 'running' -> 'done' | 'error' | 'cancelled'
// The queue fires a 'change' event whenever any item changes; the UI just
// re-renders from `queue.items`.
// -----------------------------------------------------------------------------
import { addHistory, patchHistory } from './api.js';
import { splitOutputs, stampOutputs } from './lib/outputs.js';
import { isMemorySlip } from './lib/memory-slip.js';
import { finishingNodes, isFinishing, wholeRun } from './lib/run-phase.js';

// The active run is kept in localStorage (batch 3), so if Android drops the page
// while the app is in the background, the results are caught up from /history
// when it comes back.
const RUN_STORE = 'conceptRun.v1';
const ACTIVE = ['submitting', 'queued', 'running'];
/** What is saved per active job: enough to find its result again. */
export function persistable(items) {
  return items.filter((i) => !i.external && ACTIVE.includes(i.status) && i.promptId)
    .map((i) => ({ key: i.key, promptId: i.promptId, historyId: i.historyId || null, meta: i.meta, run: i.run || null, at: i.at || null, ...(i.again ? { again: true } : {}) }));
}

const errorText = (d) => `${d?.node_type || 'node'}: ${d?.exception_message || 'error'}`;

export class JobQueue extends EventTarget {
  constructor(comfy) {
    super();
    this.comfy = comfy;
    this.items = [];
    this.byPrompt = new Map();
    this.lastRun = [];
    this.#listen();
  }

  #changed(item) { this.#persist(); this.dispatchEvent(new CustomEvent('change', { detail: item })); }

  #persist() {
    try {
      const keep = persistable(this.items);
      if (keep.length) localStorage.setItem(RUN_STORE, JSON.stringify(keep)); else localStorage.removeItem(RUN_STORE);
    } catch { /* storage full or blocked: catch-up just won't survive a reload */ }
  }

  /** After a reload: bring back the jobs that were still active, then ask /history. */
  restore() {
    let saved = [];
    try { saved = JSON.parse(localStorage.getItem(RUN_STORE)) || []; } catch {}
    const have = new Set(this.items.map((i) => i.promptId));
    const back = saved.filter((x) => x?.promptId && !have.has(x.promptId)).map((x) => ({
      key: x.key || 'r' + Math.random().toString(36).slice(2, 10), promptId: x.promptId, status: 'queued', progress: 0,
      image: null, extraImages: [], files: [], meta: x.meta || {}, historyId: x.historyId, favorite: false, error: null, restored: true, at: x.at || null, again: !!x.again,
    }));
    for (const it of back) { this.items.push(it); this.byPrompt.set(it.promptId, it); }
    if (back.length) { this.lastRun = back; this.#changed(); }
    return back;
  }

  #listen() {
    const c = this.comfy;
    const job = (d) => this.byPrompt.get(d?.prompt_id);
    c.addEventListener('execution_start', (e) => { const it = job(e.detail); if (it && it.status === 'queued') { it.status = 'running'; this.#changed(it); } });
    c.addEventListener('progress', (e) => {
      const it = job(e.detail); if (!it || ['done', 'error', 'cancelled'].includes(it.status)) return; // never revive a finished job
      it.status = 'running';
      const step = e.detail.max ? e.detail.value / e.detail.max : 0;
      if (!it.polled) it.progress = (it.whole ? it.whole(e.detail.node, step) : step) ?? it.progress; // polled: the server already tells the whole run's
      it.finishing = step >= 1 && isFinishing(e.detail.node, it.last, step);
      this.#changed(it);
    });
    // The next node starts: one that comes after every sampler means the percentage is over.
    c.addEventListener('executing', (e) => {
      const it = e.detail?.node != null ? job(e.detail) : null;
      if (!it || !ACTIVE.includes(it.status)) return;
      const f = isFinishing(e.detail.node, it.last, it.progress);
      if (f === !!it.finishing) return;
      it.finishing = f;
      this.#changed(it);
    });
    c.addEventListener('executed', (e) => {
      const it = job(e.detail); if (!it) return;
      // A graph may have several Save nodes; the first image is "the" image,
      // the rest are kept in extraImages. Non-image outputs (SaveGLB "3d",
      // SaveAudio "audio", SaveVideo animated images) go to files.
      const { images: imgs, files } = stampOutputs(splitOutputs({ x: e.detail.output || {} }), it.promptId);
      for (const img of imgs) {
        if (img.type === 'temp' && it.image && it.image.type !== 'temp') continue;
        if (!it.image) it.image = img;
        else if (it.image.type === 'temp' && img.type !== 'temp') { it.extraImages.unshift(it.image); it.image = img; } else it.extraImages.push(img);
      }
      for (const f of files) it.files.push(f);
      // A graph that saved a 3D/audio/video file: pass-through previews are not the result.
      if (it.files.length && it.image?.type === 'temp') { it.image = null; it.extraImages = it.extraImages.filter((x) => x.type !== 'temp'); }
      this.#changed(it);
    });
    // `executing` with node === null is the classic "this prompt is finished"
    // signal; execution_success is the newer explicit one. Handle both.
    c.addEventListener('executing', (e) => { if (e.detail && e.detail.node === null) this.#finish(job(e.detail)); });
    c.addEventListener('execution_success', (e) => this.#finish(job(e.detail)));
    c.addEventListener('execution_error', (e) => {
      const it = job(e.detail); if (!it) return;
      this.#broke(it, e.detail);
    });
    c.addEventListener('execution_interrupted', (e) => {
      const it = job(e.detail); if (!it || it.status === 'done') return;
      it.status = 'cancelled'; this.#record(it); this.#changed(it);
    });
    // After a reconnect, messages may have been missed: ask /history.
    c.addEventListener('connection', (e) => { if (e.detail.reconnected) this.resync(); });
  }

  async #finish(it) {
    if (!it || it.status === 'done' || it.status === 'error' || it.status === 'cancelled') return;
    if (!it.image) {
      // Cached results or missed `executed`: outputs are in /history.
      const h = await this.comfy.history(it.promptId).catch(() => null);
      const { images: imgs, files } = stampOutputs(splitOutputs(h?.outputs), it.promptId);
      if (imgs.length) { it.image = imgs[0]; it.extraImages = imgs.slice(1); }
      if (!it.files.length) it.files = files;
    }
    const ok = it.image || it.files.length;
    it.status = ok ? 'done' : 'error';
    if (!ok) it.error = 'Finished but returned nothing (does the graph have a Save node?)';
    it.progress = 1; it.finishing = false;
    this.#record(it);
    this.#changed(it);
  }

  async #record(it) {
    // Server history: entry was created at queue time; now attach the result.
    // (another device's run: that device, or the server when it is away, writes it down)
    if (!it.historyId || it.external) return;
    try {
      await (it.historyReady || Promise.resolve());
      await patchHistory(it.historyId, { images: it.image ? [it.image, ...it.extraImages] : [], files: it.files, status: it.status });
    } catch { /* history is best-effort; the server also resolves via /history later */ }
  }

  /** /history says the job failed or was stopped: the same text the live message gives. */
  #failed(it, h) {
    const msg = (type) => (h.status.messages || []).find((m) => m?.[0] === type);
    if (msg('execution_interrupted')) it.status = 'cancelled';
    else return this.#broke(it, msg('execution_error')?.[1]);
    this.#record(it); this.#changed(it);
  }

  /** A run stopped with an error. ComfyUI's memory slip (lib/memory-slip.js): the same run once more, seed and all. */
  async #broke(it, d) {
    if (it.sending || !ACTIVE.includes(it.status)) return;
    if (isMemorySlip(d) && !it.again && !it.external) {
      it.again = it.sending = true;
      Object.assign(it, { status: 'queued', progress: 0, finishing: false, polled: false, image: null, extraImages: [], files: [] });
      this.#changed(it);
      const sent = await this.#sendAgain(it).catch(() => false);
      it.sending = false;
      if (it.status === 'cancelled') this.#record(it);
      if (sent || it.status === 'cancelled') return this.#changed(it);
    }
    it.status = 'error'; it.error = d ? errorText(d) : 'Failed (see ComfyUI)';
    this.#record(it); this.#changed(it);
  }

  /** The graph comes back from ComfyUI's history (written just after the error message). -> true when it is queued again */
  async #sendAgain(it) {
    let graph = null;
    for (let i = 0; i < 6 && !graph && it.status === 'queued'; i++) {
      if (i) await new Promise((r) => setTimeout(r, 500));
      graph = (await this.comfy.history(it.promptId).catch(() => null))?.prompt?.[2];
    }
    if (!graph || it.status !== 'queued') return false;
    const { prompt_id: id } = await this.comfy.queuePrompt(graph);
    if (!id) return false;
    if (it.status !== 'queued') { // Cancel was tapped meanwhile
      await this.comfy.deleteQueued([id]).catch(() => {});
      await this.comfy.interrupt(id).catch(() => {});
      return false;
    }
    this.byPrompt.delete(it.promptId);
    it.promptId = id; it.at = Date.now();
    this.byPrompt.set(id, it);
    await it.historyReady;
    if (it.historyId) await patchHistory(it.historyId, { promptId: id, status: it.status }).catch(() => {});
    if (!ACTIVE.includes(it.status)) this.#record(it); // it was that quick
    else this.#checkNow(it);
    return true;
  }

  /** Batch 42: one look in /history for a job whose websocket messages may have been missed. */
  async #checkNow(it) {
    try {
      const h = await this.comfy.history(it.promptId).catch(() => null);
      if (it.sending || !['queued', 'running'].includes(it.status)) return;
      if (h?.status?.completed || Object.keys(h?.outputs || {}).length) await this.#finish(it);
      else if (h?.status?.status_str === 'error') this.#failed(it, h);
    } catch { /* the periodic resync tries again */ }
  }

  /** Catch up on missed websocket messages: finished jobs are read from /history.
   *  A restored job that is neither in /history nor in ComfyUI's queue any more
   *  was lost (ComfyUI restarted): it is marked cancelled so Run unlocks. */
  async resync() {
    if (this.syncing) return this.syncing;
    this.syncing = (async () => {
      let queue = null;
      for (const it of this.items) {
        if (it.sending || !['queued', 'running'].includes(it.status) || !it.promptId) continue;
        const h = await this.comfy.history(it.promptId).catch(() => null);
        if (h?.status?.completed || Object.keys(h?.outputs || {}).length) await this.#finish(it);
        else if (h?.status?.status_str === 'error') this.#failed(it, h);
        else if (!h && (it.restored || Date.now() - (it.at || 0) > 10000)) { // Batch 43: any job that vanished (ComfyUI restarted)
          queue ||= await this.comfy.queueState?.().catch(() => null);
          if (queue && !queue.has(it.promptId)) {
            // not queued: look once more (it may have finished in between)
            const h2 = await this.comfy.history(it.promptId).catch(() => null);
            if (h2?.status?.completed || Object.keys(h2?.outputs || {}).length) await this.#finish(it);
            else { it.status = 'cancelled'; this.#record(it); this.#changed(it); }
          }
        }
      }
    })();
    try { await this.syncing; } finally { this.syncing = null; }
  }

  /**
   * jobs: [{ workflow, meta }] - meta is what goes to history (prompt, seed..).
   * POSTs them one after another so ComfyUI's queue keeps our order.
   */
  async submit(jobs) {
    const created = jobs.map(({ workflow, meta }) => ({
      key: 'j' + Math.random().toString(36).slice(2, 10), promptId: null, status: 'submitting', progress: 0,
      image: null, extraImages: [], files: [], meta, historyId: null, favorite: false, error: null, workflow, last: finishingNodes(workflow), whole: wholeRun(workflow), at: Date.now(),
    }));
    this.items.push(...created);
    this.lastRun = created; // set before the first await: main.js locks Run on these
    this.#changed();
    for (const it of created) {
      if (it.status === 'cancelled') continue;
      try {
        const r = await this.comfy.queuePrompt(it.workflow);
        it.promptId = r.prompt_id;
        if (it.status === 'cancelled') {
          // Cancel was tapped while this POST was on its way: ComfyUI has the job
          // now, so take it back out (or stop it) instead of letting it run.
          await this.comfy.deleteQueued([it.promptId]).catch(() => {});
          await this.comfy.interrupt(it.promptId).catch(() => {});
          delete it.workflow; this.#changed(it);
          continue;
        }
        it.status = 'queued';
        this.byPrompt.set(it.promptId, it);
        it.historyReady = addHistory({ ...it.meta, promptId: it.promptId, status: 'queued' })
          .then((e) => { it.historyId = e.id; if (['done', 'error', 'cancelled'].includes(it.status)) this.#record(it); })
          .catch(() => {});
        // Batch 42: a fast / cached job can finish before this POST reply came back, and its websocket
        // messages were dropped (no byPrompt entry yet): look in /history once, now.
        this.#checkNow(it);
      } catch (err) {
        if (err instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(String(err?.message))) err.message = 'ComfyUI is not reachable, start it first';
        it.status = 'error'; it.error = err.message;
        // Same graph will fail the same way - don't spam the rest of the batch.
        for (const rest of created) if (rest.status === 'submitting') { rest.status = 'error'; rest.error = err.message; }
        this.#changed(it);
        throw err;
      }
      delete it.workflow; // no need to keep big graphs around
      this.#changed(it);
    }
    return created;
  }

  // Batch 12: a job the PC runs (desktop ComfyUI), followed here: it never locks Run and Cancel leaves it alone.
  get active() { return this.items.filter((i) => !i.external && ['submitting', 'queued', 'running'].includes(i.status)); }

  /**
   * Batch 12: follow a job someone else queued (desktop ComfyUI) in "This session".
   * ComfyUI sends its progress only to that page, so it shows as running until
   * /history has it (main.js polls resync() while one is followed). The server
   * records it in History itself (pc-sync), so nothing is recorded from here.
   * COMFY-624: also a run started on another device (other: true); that one has its History id from the start.
   */
  follow(promptId, meta = {}, { historyId = null, status = 'running', other = false } = {}) {
    if (!promptId || this.byPrompt.has(promptId)) return this.byPrompt.get(promptId) || null;
    const it = { key: 'p' + Math.random().toString(36).slice(2, 10), promptId, status, progress: 0, image: null, extraImages: [], files: [], meta, historyId, favorite: false, error: null, restored: true, external: true, other, at: Date.now() };
    this.items.push(it); this.byPrompt.set(promptId, it);
    this.#changed(it);
    return it;
  }
  /** Batch 12: live progress of a followed PC job (read by the server from the ComfyUI add-on). A run this page
   *  queued before a reload gets it too: ComfyUI's own messages may go to the old page's connection. */
  progressOf(promptId, fraction, finishing = false) {
    const it = this.byPrompt.get(promptId);
    if (!it?.restored || !['queued', 'running'].includes(it.status)) return;
    it.status = 'running'; it.progress = Math.max(0, Math.min(1, fraction)); it.finishing = finishing; it.polled = true;
    this.#changed(it);
  }
  /** COMFY-624: stop runs of another device: jobs = [{ promptId, state: 'running' | 'queued' }]. The queued ones go first,
   *  so none of them starts when the running one stops. That device sees them as cancelled by itself (resync). */
  async cancelElsewhere(jobs) {
    const ids = (state) => jobs.filter((j) => j.state === state).map((j) => j.promptId);
    const queued = ids('queued');
    await this.comfy.deleteQueued(queued);
    for (const id of ids('running')) await this.comfy.interrupt(id);
    // one that started between the look at the queue and the delete
    const left = queued.length ? await this.comfy.queueState().catch(() => null) : null;
    if (left) for (const id of queued) if (left.has(id)) await this.comfy.interrupt(id);
    await this.resync();
  }
  get following() { return this.items.some((i) => i.external && ['queued', 'running'].includes(i.status)); }

  /** Cancel everything unfinished: delete pending from ComfyUI's queue, interrupt the running one. */
  async cancelAll() {
    const active = this.active;
    for (const it of active) if (it.status === 'submitting' || it.sending) it.status = 'cancelled'; // the one that sends it takes it back out
    const queued = active.filter((i) => i.status === 'queued').map((i) => i.promptId);
    const running = active.filter((i) => i.status === 'running');
    // Batch 43: ComfyUI not answering must not stop Cancel (the run would stay locked).
    await this.comfy.deleteQueued(queued).catch(() => {});
    for (const r of running) await this.comfy.interrupt(r.promptId).catch(() => {});
    // Batch 42: a job that started between our read of the queue and the delete is still running on the PC:
    // read the queue again and interrupt any of ours that is still in it, so Run does not unlock while it renders.
    const ours = active.filter((i) => i.promptId && i.status !== 'running').map((i) => i.promptId);
    if (ours.length && this.comfy.queueState) {
      const left = await this.comfy.queueState().catch(() => null);
      if (left) for (const id of ours) if (left.has(id)) await this.comfy.interrupt(id).catch(() => {});
    }
    for (const it of active) if (it.status === 'queued') { it.status = 'cancelled'; this.#record(it); }
    // Batch 43: a "running" job ComfyUI no longer has (it crashed or restarted) sends no interrupted message:
    // finish it from /history if it got there, else mark it cancelled, so Run unlocks.
    const still = active.filter((i) => i.status === 'running' && i.promptId);
    if (still.length) {
      const q = this.comfy.queueState ? await this.comfy.queueState().catch(() => null) : null;
      for (const it of still) {
        if (q?.has(it.promptId)) continue; // really still running: its interrupted message unlocks it
        const h = await this.comfy.history(it.promptId).catch(() => null);
        if (h?.status?.completed || Object.keys(h?.outputs || {}).length) await this.#finish(it);
        else if (it.status === 'running') { it.status = 'cancelled'; this.#record(it); }
      }
    }
    this.#changed();
  }

  /** Remove finished/failed items from the strip (images stay in history). */
  clearFinished() {
    this.items = this.items.filter((i) => ['submitting', 'queued', 'running'].includes(i.status));
    this.#changed();
  }
}
