// scheduler.js - batch 12: a batch of jobs that runs later, one after another.
// -----------------------------------------------------------------------------
// The app's "Save to batch" adds jobs exactly as Run would queue them (the app
// builds the graph), and the batch is started now or at a clock time. The PC
// runs it, so the phone can sleep or be off:
//   - one job at a time: the next starts only after the previous one finished;
//   - it waits until the PC is free: nothing in ComfyUI's queue (desktop or app
//     jobs) and the GPU not busy (a game) - checked before every job;
//   - a job that fails is skipped and the rest carry on;
//   - "random seed" jobs get a new seed when they run (jobs with one seedGroup share it); locked seeds stay;
//   - each job lands in History (its project from when it was saved) and is
//     filed on Drive like any other run.
// data/schedule.json: { start: null | { at }, jobs: [{ id, label, graph, meta,
//   seeds: [{node, input}], randomSeed, seedGroup, status, promptId, historyId, error }] }
//   status: waiting | running | done | failed
// -----------------------------------------------------------------------------
import path from 'node:path';
import crypto from 'node:crypto';
import { isMemorySlip } from '../app/js/lib/memory-slip.js';
import { splitOutputs } from '../app/js/lib/outputs.js';
import { JsonStore } from './json-store.js';

const MAX_SEED = 2 ** 50;
export const MARK = 'concept_job'; // in a job's extra_data: our own id, so a job is recognised in ComfyUI's queue and history
const ADOPT_MS = 60000;
/** Batch 43: a job as another device's kid device sees it in the batch list (no prompt text, no label). */
export function redactJob(j) {
  const meta = j.meta && typeof j.meta === 'object' ? j.meta : {};
  const keep = {};
  for (const k of ['workflow', 'seed', 'width', 'height', 'steps', 'aspect', 'resolution']) if (meta[k] !== undefined && typeof meta[k] !== 'object') keep[k] = typeof meta[k] === 'string' ? meta[k].slice(0, 80) : meta[k];
  return { ...j, label: 'Another device\u2019s job', meta: keep, other: true, notion: undefined, out: undefined };
}
const err = (status, message) => Object.assign(new Error(message), { status });

export function createScheduler({ dataDir, history, getComfyUrl, blocked = () => null, gpuUtil = async () => null, busyPercent = 30, beforeQueue = async () => {}, fetchImpl = fetch, now = Date.now, log = () => {}, onFinished = () => {}, onQueued = () => {}, onRemoved = () => {}, clientId = 'concept-scheduler', promptTimeoutMs = 60000 } = {}) {
  let data;
  const store = new JsonStore(path.join(dataDir, 'schedule.json'), { empty: () => ({ start: null, jobs: [] }), valid: (d) => Array.isArray(d?.jobs), space: 0, onLoad: () => take() });
  /** The loaded file. A backup can be a day old, so its jobs may have run already: it never starts by itself. */
  function take() { data = store.data = { start: (!store.restored && store.data.start) || null, jobs: store.data.jobs }; }
  store.load(); take();
  let timer = null, busy = false, waitReason = '';
  const save = () => { try { store.saveSync(); } catch (e) { log(`scheduler: could not save: ${e.message}`); } };
  const comfy = async (p, opts = {}) => { const r = await fetchImpl(`${getComfyUrl()}/api${p}`, { signal: AbortSignal.timeout(10000), ...opts }); const j = await r.json().catch(() => ({})); if (!r.ok) throw err(r.status, j?.error?.message || j?.error || `ComfyUI ${p} answered ${r.status}`); return j; };
  const running = () => data.jobs.find((j) => j.status === 'running');
  const waiting = () => data.jobs.filter((j) => j.status === 'waiting');

  function view() {
    const state = !data.start ? 'idle' : running() ? 'running' : !waiting().length ? 'idle' : data.start.at > now() ? 'scheduled' : 'waiting';
    return {
      start: data.start, state, waitReason: state === 'waiting' ? waitReason : '',
      // Batch 43: the adding device's id never leaves the PC (kidView uses it).
      jobs: data.jobs.map(({ graph, seeds, kid, device, sentAt, ...j }) => j),
    };
  }
  /** Batch 43: the batch as a kid device sees it: other devices' jobs keep no prompt text or label. */
  function kidView(devId, v = view()) {
    const owner = new Map(data.jobs.map((j) => [j.id, j.device]));
    return { ...v, jobs: v.jobs.map((j) => (owner.get(j.id) && owner.get(j.id) === devId ? j : redactJob(j))) };
  }

  /** jobs: [{ graph, meta, seeds, randomSeed, label }] built by the app exactly like Run. */
  function add(jobs) {
    store.ensureWritable();
    if (!Array.isArray(jobs) || !jobs.length) throw err(400, 'Nothing to add');
    // Batch 42: validate ALL jobs first, then push: no half-applied batch.
    for (const j of jobs) if (!j?.graph || typeof j.graph !== 'object' || Array.isArray(j.graph)) throw err(400, 'Bad job');
    const ids = jobs.map(() => 'b_' + crypto.randomUUID().slice(0, 8));
    const byKey = new Map(jobs.map((j, i) => [j.key, ids[i]]).filter(([k]) => k));
    for (const [i, j] of jobs.entries()) {
      data.jobs.push({
        id: ids[i], label: String(j.label || j.meta?.workflow || 'Job').slice(0, 120), graph: j.graph,
        meta: j.meta && typeof j.meta === 'object' ? j.meta : {}, seeds: Array.isArray(j.seeds) ? j.seeds.filter((s) => s && typeof s.node === 'string' && typeof s.input === 'string') : [],
        randomSeed: !!j.randomSeed, status: 'waiting', addedAt: now(),
        group: typeof j.group === 'string' && j.group ? j.group.slice(0, 40) : undefined, // the jobs of one "Save to batch" (Batch 4 = 4 jobs)
        seedGroup: typeof j.seedGroup === 'string' && j.seedGroup ? j.seedGroup.slice(0, 60) : undefined, // random seed, but one for all of these (Turntable's views)
        kid: typeof j.kid === 'string' && j.kid ? j.kid : undefined, // Kid mode: added on a kid device (its output is checked)
        // COMFY-631: a step that uses the picture of the step before it, and the Notion row it belongs to (server/notion-lists.js only)
        from: j.from && byKey.has(j.from.key) ? { job: byKey.get(j.from.key), node: String(j.from.node), input: String(j.from.input) } : undefined,
        notion: j.notion && typeof j.notion === 'object' ? j.notion : undefined,
        device: typeof j.device === 'string' && j.device ? j.device : undefined, // Batch 43: the device that added it (set by the server, never the client)
      });
    }
    save();
    return view();
  }

  /**
   * Batch 13: Edit - the waiting jobs `ids` (one row of the sheet) are replaced
   * by `jobs` (built from the form), in the same place in the line.
   */
  function replace(ids, jobs) {
    const want = new Set(Array.isArray(ids) ? ids : []);
    const old = data.jobs.filter((j) => want.has(j.id));
    if (!old.length) throw err(404, 'Not found');
    if (old.some((j) => j.status !== 'waiting')) throw err(409, 'That job already started');
    if (!Array.isArray(jobs) || !jobs.length) throw err(400, 'Nothing to add');
    for (const j of jobs) if (!j?.graph || typeof j.graph !== 'object' || Array.isArray(j.graph)) throw err(400, 'Bad job'); // Batch 42: nothing removed if a job is bad
    const at = data.jobs.indexOf(old[0]);
    const before = data.jobs.length;
    add(jobs); // validates and appends
    const fresh = data.jobs.splice(before);
    data.jobs = data.jobs.filter((j) => !want.has(j.id));
    data.jobs.splice(Math.min(at, data.jobs.length), 0, ...fresh);
    save(); return view();
  }

  function remove(id) {
    const j = data.jobs.find((x) => x.id === id);
    if (!j) throw err(404, 'Not found');
    if (j.status === 'running') throw err(409, 'That job is running; it finishes first');
    const gone = new Set([id]); // the steps that need its picture go with it
    for (const x of data.jobs) if (x.status === 'waiting' && gone.has(x.from?.job)) gone.add(x.id);
    data.jobs = data.jobs.filter((x) => !gone.has(x.id));
    if (!waiting().length && !running()) data.start = null;
    save(); onRemoved(j); return view();
  }

  /** COMFY-624: are all of these waiting or running jobs (no ids: every one of them) from this device? */
  const ownedBy = (devId, ids = null) => data.jobs.filter((j) => (ids ? ids.includes(j.id) : ['waiting', 'running'].includes(j.status))).every((j) => j.device === devId);

  /** New order for the waiting jobs (ids in order); finished / running ones stay where they are. */
  function order(ids) {
    const want = new Map((Array.isArray(ids) ? ids : []).map((id, i) => [id, i]));
    const w = waiting().sort((a, b) => (want.get(a.id) ?? 1e9) - (want.get(b.id) ?? 1e9));
    data.jobs = [...data.jobs.filter((j) => j.status !== 'waiting'), ...w];
    save(); return view();
  }

  /** at: ms (a clock time) or null = now. */
  function start(at) {
    if (!waiting().length) throw err(400, 'The batch is empty');
    const t = at == null ? now() : Number(at);
    if (!Number.isFinite(t)) throw err(400, 'Bad time');
    data.start = { at: t };
    save(); kick();
    return view();
  }

  /** Stop: nothing new starts (a running job finishes). */
  function stop() { data.start = null; save(); return view(); }

  function clearFinished() {
    const open = (j) => j.status === 'waiting' || j.status === 'running';
    const used = new Set(data.jobs.filter(open).map((j) => j.from?.job)); // a waiting step still needs the picture before it
    data.jobs = data.jobs.filter((j) => open(j) || used.has(j.id)); save(); return view();
  }

  /** COMFY-631: Try again: these failed jobs, and the steps that were waiting for them, once more in their old place. */
  function retry(ids) {
    const again = new Set((Array.isArray(ids) ? ids : []).filter((id) => data.jobs.some((j) => j.id === id && j.status === 'failed')));
    if (!again.size) throw err(409, 'Nothing to try again');
    for (const j of data.jobs) if (j.status === 'failed' && j.from && again.has(j.from.job)) again.add(j.id);
    for (const j of data.jobs) {
      if (!again.has(j.id)) continue;
      j.status = 'waiting';
      for (const k of ['error', 'skipped', 'promptId', 'historyId', 'startedAt', 'endedAt', 'sentAt', 'out', 'again']) delete j[k];
    }
    if (!data.start) data.start = { at: now() };
    save(); kick();
    return view();
  }

  async function pcFree() {
    // Batch 31: a LoRA training has the graphics card (server/trainer.js).
    const b = blocked();
    if (b) { waitReason = b; return false; }
    try {
      const q = await comfy('/queue');
      if ((q.queue_running || []).length || (q.queue_pending || []).length) { waitReason = 'ComfyUI is busy'; return false; }
    } catch { waitReason = 'ComfyUI is not reachable'; return false; }
    const util = await gpuUtil().catch(() => null);
    if (util !== null && util > busyPercent) { waitReason = `another program is using the GPU (${util} %)`; return false; }
    waitReason = '';
    return true;
  }

  async function checkRunning(j) {
    let h = null;
    try { h = (await comfy(`/history/${encodeURIComponent(j.promptId)}`))[j.promptId]; } catch { return; }
    if (!h) {
      // not finished: still queued / running? If ComfyUI lost it (restart), it failed.
      try { const q = await comfy('/queue'); if ([...(q.queue_running || []), ...(q.queue_pending || [])].some((x) => x[1] === j.promptId)) return; } catch { return; }
      // It may have finished between the two questions: look once more before calling it lost.
      try { h = (await comfy(`/history/${encodeURIComponent(j.promptId)}`))[j.promptId]; } catch { return; }
      if (!h) return finish(j, 'failed', 'ComfyUI lost the job (restarted?)');
    }
    if (h.status?.status_str === 'error') {
      const m = (h.status.messages || []).find((x) => x?.[0] === 'execution_error')?.[1];
      if (isMemorySlip(m) && !j.again && await sendAgain(j, h.prompt?.[2])) return;
      return finish(j, 'failed', m ? `${m.node_type || 'node'}: ${m.exception_message || 'error'}` : 'Failed in ComfyUI');
    }
    if (!h.status?.completed) return;
    const { images, files } = splitOutputs(h.outputs);
    if (!images.length && !files.length) return finish(j, 'failed', 'Finished but saved nothing');
    if (j.historyId) await history.update(j.historyId, { images, files, status: 'done' });
    if (images[0]) j.out = { filename: images[0].filename, subfolder: images[0].subfolder || '', type: images[0].type || 'output' };
    return finish(j, 'done');
  }

  /** COMFY-640: ComfyUI's memory slip: the same graph (same seed) once more. -> true when ComfyUI has it */
  async function sendAgain(j, graph) {
    if (!graph) return false;
    let r;
    try { r = await comfy('/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: graph, client_id: clientId, extra_data: { [MARK]: j.id } }), signal: AbortSignal.timeout(promptTimeoutMs) }); } catch { return false; }
    if (!r.prompt_id) return false;
    log(`scheduler: "${j.label}" stopped on ComfyUI's memory error, sent once more`);
    j.again = j.promptId; j.promptId = r.prompt_id;
    try { onQueued(j); } catch (e) { log(`scheduler: ${e.message}`); }
    if (j.historyId) await history.update(j.historyId, { promptId: j.promptId, status: 'queued' }).catch(() => {});
    save();
    return true;
  }

  async function finish(j, status, error) {
    j.status = status; if (error) j.error = error; j.endedAt = now();
    if (status === 'failed' && j.historyId) await history.update(j.historyId, { status: 'error' }).catch(() => {});
    if (status === 'failed') log(`scheduler: skipped "${j.label}": ${error}`);
    // the steps after a failed one cannot run
    const lost = [];
    if (status === 'failed') for (let from = [j]; from.length;) { from = data.jobs.filter((x) => x.status === 'waiting' && from.some((y) => y.id === x.from?.job)); for (const x of from) { x.status = 'failed'; x.skipped = true; x.endedAt = now(); lost.push(x); } }
    if (!waiting().length && !running()) data.start = null; // the batch is done
    save();
    for (const x of [j, ...lost]) onFinished(x);
  }

  /** Batch 43: still the job to run now? (it may have been removed, replaced or the batch stopped during a wait) */
  const stillDue = (j) => data.jobs.includes(j) && j.status === 'waiting' && !!data.start && data.start.at <= now() && !running();

  /**
   * A job sent to ComfyUI whose answer never came (ComfyUI was busy loading, or this server stopped): it is
   * found again by the marker it was sent with. Failed only when ComfyUI has it nowhere for a minute.
   */
  async function adopt(j) {
    let q, h;
    try { q = await comfy('/queue'); h = await comfy('/history?max_items=100'); } catch { return; } // no answer yet: asked again at the next tick
    const mine = (x) => Array.isArray(x) && x[3]?.[MARK] === j.id;
    const hit = [...(q.queue_running || []), ...(q.queue_pending || []), ...Object.values(h || {}).map((x) => x?.prompt)].find(mine);
    if (hit) return taken(j, hit[1]);
    if (now() - (j.sentAt || 0) >= ADOPT_MS) await finish(j, 'failed', j.sentAt ? 'ComfyUI did not take the job' : 'Did not start');
  }

  /** ComfyUI has the job: watch it and put it in History. */
  async function taken(j, promptId) {
    j.promptId = promptId; delete j.sentAt;
    try { onQueued(j); } catch (e) { log(`scheduler: ${e.message}`); }
    // found again after a restart: History may have it already
    const e = history.data.entries.find((x) => x.promptId === promptId) || await history.add({ ...j.meta, promptId: j.promptId, status: 'queued', origin: 'schedule', device: j.device }, { trusted: true }); // Batch 42: origin is server-only
    j.historyId = e.id;
    save();
  }

  /** The picture of the step before goes into ComfyUI's input folder and into this job's graph. */
  async function useResult(j, graph) {
    const src = data.jobs.find((x) => x.id === j.from.job);
    if (!src?.out || src.status !== 'done') throw err(409, 'The picture it needs is gone');
    const r = await fetchImpl(`${getComfyUrl()}/api/view?${new URLSearchParams(src.out)}`, { signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw err(404, 'The picture it needs is gone');
    const form = new FormData();
    form.append('image', new Blob([await r.arrayBuffer()], { type: r.headers.get('content-type') || 'image/png' }), src.out.filename);
    form.append('subfolder', 'concept-app'); form.append('type', 'input');
    const up = await fetchImpl(`${getComfyUrl()}/api/upload/image`, { method: 'POST', body: form, signal: AbortSignal.timeout(60000) });
    const f = await up.json().catch(() => ({}));
    if (!up.ok || !f.name) throw err(502, 'ComfyUI did not take the picture');
    const name = f.subfolder ? `${f.subfolder}/${f.name}` : f.name;
    if (graph[j.from.node]?.inputs) graph[j.from.node].inputs[j.from.input] = name;
    j.meta = { ...j.meta, source: src.historyId, reference: { [j.from.node]: name } };
  }

  async function launch(j) {
    const graph = JSON.parse(JSON.stringify(j.graph));
    if (j.from) { try { await useResult(j, graph); } catch (e) { return finish(j, 'failed', e.status ? e.message : 'ComfyUI could not hand over the picture'); } if (!stillDue(j)) return; }
    let seed;
    if (j.randomSeed && j.seeds.length) {
      seed = Number.isFinite(j.groupSeed) ? j.groupSeed : Math.floor(Math.random() * MAX_SEED);
      // Batch 43: only a number is replaced (a seed); a crafted target can never overwrite a text such as the safety negative.
      for (const t of j.seeds) if (graph[t.node]?.inputs && typeof graph[t.node].inputs[t.input] === 'number') graph[t.node].inputs[t.input] = seed;
    }
    let mem = null;
    try { mem = await beforeQueue(j.meta?.workflow || 'default', j.meta?.params); } catch { /* memory step is best-effort */ }
    if (!stillDue(j)) return; // Batch 43: removed / replaced / stopped while the memory step ran
    if (seed !== undefined) j.meta = { ...j.meta, seed };
    // The other views of a Turntable get the same seed (kept on the jobs, so clearing or deleting this one changes nothing).
    if (seed !== undefined && j.seedGroup) for (const x of data.jobs) if (x.seedGroup === j.seedGroup) x.groupSeed = seed;
    if (mem?.ramShort) return finish(j, 'failed', mem.ramShort.message);
    j.status = 'running'; j.startedAt = j.sentAt = now(); save();
    let r;
    // 60 s: ComfyUI answers late while it loads a big model, and a late answer is not a refusal.
    try { r = await comfy('/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: graph, client_id: clientId, extra_data: { [MARK]: j.id } }), signal: AbortSignal.timeout(promptTimeoutMs) }); } catch (e) {
      if (!e.status && !/ECONNREFUSED/.test(e.cause?.code || '')) { j.sentAt = now(); save(); return adopt(j); } // no answer (timeout, dropped): it may have taken the job
      return finish(j, 'failed', `ComfyUI refused it: ${e.message}`);
    }
    if (!r.prompt_id) return finish(j, 'failed', 'ComfyUI did not take the job');
    await taken(j, r.prompt_id);
  }

  async function tick() {
    if (busy || history.locked) return view(); // locked: a result would be recorded nowhere
    busy = true;
    try {
      const r = running();
      if (r) { if (r.promptId) await checkRunning(r); else await adopt(r); }
      if (!data.start || data.start.at > now() || running()) return view();
      const next = waiting().find((x) => !x.from || !data.jobs.some((y) => y.id === x.from.job && y.status === 'waiting'));
      if (!next) { data.start = null; save(); return view(); }
      if (!(await pcFree())) return view();
      if (!stillDue(next)) return view(); // Batch 43: removed / replaced / stopped while ComfyUI was asked
      await launch(next);
    } catch (e) { log(`scheduler: ${e.message}`); } finally { busy = false; }
    return view();
  }

  function kick() { if (timer) setTimeout(() => tick().catch(() => {}), 50); }

  return {
    view, kidView, ownedBy, add, replace, remove, order, start, stop, clearFinished, retry, tick, kick,
    /** The jobs of Notion rows, as they are (server/notion-lists.js). */
    notionJobs: () => data.jobs.filter((j) => j.notion),
    /** Did the scheduler queue this prompt (not a "desktop" job)? mark: its MARK, for a job whose prompt id is not known yet (adopt). */
    has: (promptId, mark) => data.jobs.some((j) => j.promptId === promptId || j.again === promptId || (mark && j.id === mark && j.status === 'running' && !j.promptId)),
    start_() { if (!timer) { timer = setInterval(() => tick().catch(() => {}), 10000); kick(); } },
    stopTimer() { clearInterval(timer); timer = null; },
  };
}
