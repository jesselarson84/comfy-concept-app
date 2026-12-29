// trainer.js - batch 30: "Train a LoRA" runs AI Toolkit (ostris/ai-toolkit) on this PC.
// -----------------------------------------------------------------------------
// ComfyUI's own training node needs about 140 s a step on a 16 GB card; AI Toolkit
// (8-bit / 4-bit model, cached latents, Z-Image training adapter) about 2.7 s, so a
// LoRA takes an hour or two instead of a night. The app keeps the same screen:
//   1. the phone uploads the pictures + captions to ComfyUI's input/concept-train/<name>/
//   2. POST /api/train starts AI Toolkit on them (one job at a time); ComfyUI and
//      Ollama are asked to let go of the GPU first
//   3. GET /api/train/status: step / steps from AI Toolkit's progress line
//   4. when it is done the LoRA is copied to ComfyUI's output/loras/concept/<family>/
//      (ComfyUI lists output/loras with its LoRAs), so it is in the picker at once
// Where AI Toolkit is: config.local.json "aiToolkitDir" or AI_TOOLKIT_DIR (the folder
// with run.py and its venv; see SETUP.md). Without it the app falls back to ComfyUI's
// training node (Z-Image only, slow).
// AI Toolkit reads the model files ComfyUI already has: MODELS_PATH is ComfyUI's
// models folder (config "comfyModelsDir", else <input folder>/../models, which is
// Comfy Desktop's ComfyUI-Shared layout). Files it lacks it downloads there.
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { JsonStore } from './json-store.js';
import { aboutOf, TRAINABLE, HF_ACCESS_HELP, KEEP_CHECKPOINTS, checkpointRel, cleanSettings, cleanPrompts, cleanClassWord } from '../app/js/lib/loras.js';

/** "--flag X" or "--flag=X" from ComfyUI's command line (system_stats argv). */
export function argvFlag(argv, name) {
  if (!Array.isArray(argv)) return null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === name && typeof argv[i + 1] === 'string' && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
    if (typeof a === 'string' && a.startsWith(name + '=')) return a.slice(name.length + 1) || null;
  }
  return null;
}

/** ComfyUI's input, output and models folders from its command line (null when unknown). */
export function comfyDirs(argv, cfg = {}) {
  const base = argvFlag(argv, '--base-directory');
  const input = cfg.comfyInputDir || argvFlag(argv, '--input-directory') || (base ? path.join(base, 'input') : null);
  const output = cfg.comfyOutputDir || argvFlag(argv, '--output-directory') || (base ? path.join(base, 'output') : null);
  const models = cfg.comfyModelsDir || (base ? path.join(base, 'models') : input ? path.join(path.dirname(input), 'models') : null);
  return { input, output, models };
}

/**
 * The AI Toolkit job for one LoRA (written as JSON, which is also YAML). The settings
 * are the ones measured on the RTX 5080 (batch 30): Z-Image Turbo 8-bit with the
 * training adapter at 1024 px; Wan 2.2 14B 4-bit (with its accuracy-recovery adapter)
 * on still pictures at 512 px, both the high- and the low-noise model.
 * Batch 31: `settings` (the LoRA Manager's Advanced section, lib/loras.js cleanSettings)
 * sets resolution, caption dropout, checkpoints every N steps and preview pictures
 * every N steps with `samplePrompts`. Without it the job is exactly batch 30's.
 */
export function toolkitJob({ family, datasetDir, trainingDir, slug, steps, rank = 16, learningRate = 1e-4, settings = null, samplePrompts = [] }) {
  const m = TRAINABLE[family];
  if (!m?.toolkit) throw Object.assign(new Error(`LoRAs cannot be trained for ${family} here`), { status: 400 });
  const s = settings || {};
  if (s.steps) steps = s.steps;
  if (s.rank) rank = s.rank;
  if (s.learningRate) learningRate = s.learningRate;
  const px = Number(s.resolution) || m.px;
  // item 17: FLUX 3 Klein base (not distilled: guidance 4, 25 sample steps). The DiT file already in
  // ComfyUI's diffusion_models/flux3_image_klein_bf16 is used in place (MODELS_PATH); 8-bit weights + low_vram, as Z-Image.
  const model = family === 'flux3'
    ? { name_or_path: 'black-forest-labs/flux-3-image-klein-base', arch: 'flux3', quantize: true, qtype: 'qfloat8', quantize_te: true, low_vram: true }
    : family === 'wan22'
    ? { name_or_path: 'Wan-AI/Wan2.2-T2V-A14B-Diffusers', arch: 'wan22_14b', quantize: true, qtype: 'uint4|ostris/accuracy_recovery_adapters/wan22_14b_t2i_torchao_uint4.safetensors', quantize_te: false, low_vram: true, model_kwargs: { train_high_noise: true, train_low_noise: true } }
    : { name_or_path: 'Tongyi-MAI/Z-Image-Turbo', arch: 'zimage', assistant_lora_path: 'ostris/zimage_turbo_training_adapter/zimage_turbo_training_adapter_v2.safetensors', quantize: true, qtype: 'qfloat8', quantize_te: false, low_vram: true };
  const dataset = { folder_path: datasetDir, caption_ext: 'txt', caption_dropout_rate: s.captionDropout ?? 0.05, cache_latents_to_disk: true, resolution: [px] };
  if (family === 'wan22') dataset.num_frames = 1;
  const saveEvery = Number(s.saveEvery) || 0;
  const prompts = Array.isArray(samplePrompts) ? samplePrompts.filter(Boolean) : [];
  const sampleEvery = prompts.length ? Number(s.sampleEvery) || 0 : 0;
  const sample = { sampler: 'flowmatch', sample_every: sampleEvery || 1000000, width: px, height: px, prompts: prompts.length ? prompts : ['photo'], neg: '', seed: 42, walk_seed: true, guidance_scale: family === 'wan22' || family === 'flux3' ? 4 : 1, sample_steps: family === 'wan22' ? 20 : family === 'flux3' ? 25 : 8 };
  if (family === 'wan22') Object.assign(sample, { num_frames: 1, fps: 1 });
  return {
    job: 'extension',
    config: {
      name: slug,
      process: [{
        type: 'sd_trainer',
        training_folder: trainingDir,
        device: 'cuda:0',
        network: { type: 'lora', linear: rank, linear_alpha: rank },
        save: { dtype: 'float16', save_every: saveEvery || 100000, max_step_saves_to_keep: saveEvery ? KEEP_CHECKPOINTS : 1 },
        datasets: [dataset],
        train: {
          batch_size: 1, steps, gradient_accumulation: 1, train_unet: true, train_text_encoder: false,
          gradient_checkpointing: true, cache_text_embeddings: true, noise_scheduler: 'flowmatch',
          timestep_type: family === 'wan22' ? 'linear' : 'weighted', optimizer: 'adamw8bit', lr: learningRate, dtype: 'bf16', disable_sampling: !sampleEvery,
          // Wan trains two models in turn and only one fits on the card: 10 steps each instead of 1 saves most of the swapping
          // (100 steps on the 5080, 2026-12-22: 4 min 47 s instead of 7 min 25 s, both models trained)
          ...(family === 'wan22' ? { switch_boundary_every: 10 } : {}),
        },
        model,
        sample,
      }],
    },
    meta: { name: '[name]', version: '1.0' },
  };
}

/** Step and steps from AI Toolkit's progress bar ("<name>:  50%|#####| 20/40 [00:24<...]"), or null. */
export function parseProgress(text, steps) {
  let last = null;
  for (const m of String(text).matchAll(/(\d+)\/(\d+) \[/g)) {
    const value = Number(m[1]), max = Number(m[2]);
    if (!steps || max === steps) last = { value, max };
  }
  return last;
}

/** The files AI Toolkit wrote for a job -> where they go in ComfyUI's output/loras. */
export function loraTargets(family, slug, files) {
  const out = [];
  for (const f of files) {
    if (!/\.safetensors$/i.test(f)) continue;
    const base = path.basename(f, '.safetensors');
    if (base === slug) out.push([f, `${slug}.safetensors`]);
    else if (base === `${slug}_high_noise` || base === `${slug}_low_noise`) out.push([f, `${base}.safetensors`]);
  }
  return out.map(([from, name]) => ({ from, rel: `loras/concept/${family}/${name}` }));
}


/**
 * Batch 31: the step checkpoints AI Toolkit kept (<slug>_000000250.safetensors; a Wan
 * pair also with _high_noise / _low_noise, before or after the step) -> where they go:
 * loras/concept/<family>/<slug>_step250[_high_noise].safetensors (in the picker too).
 */
export function checkpointTargets(family, slug, files) {
  const re = new RegExp(`^${slug.replace(/[-]/g, '\\-')}(?:_(high|low)_noise)?_(\\d{6,})(?:_(high|low)_noise)?$`);
  const out = [];
  for (const f of files) {
    if (!/\.safetensors$/i.test(f)) continue;
    const m = re.exec(path.basename(f, '.safetensors'));
    if (!m) continue;
    const step = Number(m[2]), half = m[1] || m[3] || null;
    out.push({ from: f, step, half, rel: checkpointRel(family, slug, step, half) });
  }
  return out.sort((a, b) => a.step - b.step || String(a.half).localeCompare(String(b.half)));
}

/** A preview picture AI Toolkit wrote (samples/<time>__<step>_<n>.jpg) -> { file, step, n } or null. */
export function parseSample(name) {
  const m = /__(\d+)_(\d+)\.(jpe?g|png|webp)$/i.exec(String(name));
  return m ? { file: name, step: Number(m[1]), n: Number(m[2]) } : null;
}

/** The preview pictures of a training, in step order. */
export function listSamples(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.map(parseSample).filter(Boolean).sort((a, b) => a.step - b.step || a.n - b.n);
}

/** ComfyUI's folders (input / output / models), from its command line or config.local.json. */
export async function comfyFolders({ cfg, getComfyUrl, fetchImpl = fetch }) {
  if (cfg.comfyInputDir && cfg.comfyOutputDir && cfg.comfyModelsDir) return comfyDirs([], cfg);
  return comfyFoldersAsk({ cfg, getComfyUrl, fetchImpl });
}
async function comfyFoldersAsk({ cfg, getComfyUrl, fetchImpl = fetch }) {
  if (cfg.comfyInputDir && cfg.comfyOutputDir && cfg.comfyModelsDir) return comfyDirs([], cfg);
  const r = await fetchImpl(getComfyUrl() + '/api/system_stats', { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`ComfyUI answered ${r.status}`);
  return comfyDirs((await r.json())?.system?.argv || [], cfg);
}

export const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const err = (status, message) => Object.assign(new Error(message), { status });
/** Nothing listens at ComfyUI's address (it is closed), as opposed to: it is there but does not answer. */
const comfyClosed = (e) => /ECONNREFUSED/.test(`${e?.cause?.code || ''} ${e?.code || ''} ${e?.message || ''}`);
const lastLines = (text, n = 12) => String(text || '').split(/\r?\n|\r/).map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-n);

/**
 * Batch 31: the trainer is a queue, kept in data/training/queue.json so it lives through
 * a restart of the app server. Jobs run one after another while the queue is active:
 * "Start now", or a start time (e.g. tonight 11 PM) that the queue waits for. A job
 * that was training when the server stopped is marked "interrupted" (its checkpoints
 * so far are still copied). Each job has its own dataset folder
 * (input/concept-train/<slug>/), so queued jobs never overwrite each other.
 *   job states: waiting, starting, training, done, error, stopped, interrupted
 * meta: the LoRA records (server/lora-library.js LoraMeta), updated when a job ends.
 */
export function createTrainer({ cfg, getComfyUrl, ollama, meta = null, log = () => {}, env = process.env, fetchImpl = fetch, spawnImpl = spawn, exists = (p) => fs.existsSync(p), now = Date.now, tickMs = 15000, queueTimeoutMs = 5000 }) {
  const work = () => path.join(cfg.dataDir, 'training');
  const file = () => path.join(work(), 'queue.json');
  const store = new JsonStore(file(), { empty: () => ({ jobs: [] }), valid: (d) => Array.isArray(d?.jobs), onLoad: () => take() });
  let data = { jobs: [], active: false, startAt: null, only: null }; // only: a job started on its own (Batch 43)
  let child = null, waitReason = '', pumping = false;
  const dirty = { t: 0 };
  /** The LoRA's record. A record that cannot be saved must never stop the queue. */
  const note = (j, patch) => { try { meta?.update(j.family, j.slug, patch); } catch (e) { log(`train: could not save the record of ${j.slug}: ${e.message}`); } };

  function take() {
    const d = store.data, live = !store.restored; // a backup can be a day old: its jobs may have run already, so it never starts by itself
    data = { jobs: d.jobs, active: live && !!d.active, startAt: live && Number.isFinite(d.startAt) ? d.startAt : null, only: live && typeof d.only === 'string' ? d.only : null };
    for (const j of data.jobs) {
      if (j.state === 'starting' || j.state === 'training') {
        j.state = 'interrupted'; j.endedAt = now(); j.error = 'The app server stopped while this was training.';
        try { harvest(j, false); } catch { /* folders gone */ }
        // Batch 43: the LoRA record too, or its name stayed "training" and blocked that name for good
        metaFailed(j, { state: 'interrupted', endedAt: j.endedAt, checkpoints: j.checkpoints });
      }
    }
    save();
  }
  function save() {
    try { store.data = data; store.saveSync(); } catch (e) { log(`train: could not save the queue: ${e.message}`); }
    dirty.t = now();
  }

  const toolkitDir = () => cfg.aiToolkitDir || env.AI_TOOLKIT_DIR || null;
  function python() {
    const dir = toolkitDir();
    if (!dir) return null;
    const p = process.platform === 'win32' ? path.join(dir, 'venv', 'Scripts', 'python.exe') : path.join(dir, 'venv', 'bin', 'python');
    return exists(p) && exists(path.join(dir, 'run.py')) ? p : null;
  }

  const running = () => data.jobs.find((j) => j.state === 'starting' || j.state === 'training') || null;
  const waiting = () => data.jobs.filter((j) => j.state === 'waiting');
  const pub = (j) => {
    const { family, name, slug, kind, trigger, classWord, steps, state, value, startedAt, endedAt, error, files, checkpoints, settings, samplePrompts, pictures, createdAt, id, log: l } = j;
    return { id, family, name, slug, kind, trigger, classWord: classWord || '', steps, state, value, max: steps, createdAt, startedAt, endedAt, error: error || null, files: files || [], checkpoints: checkpoints || [], settings, samplePrompts, pictures, log: l || [], running: state === 'starting' || state === 'training' };
  };

  /** Batch 30's status (the running job, else the last one) plus the queue in short. */
  function status() {
    const base = { available: !!python(), families: Object.keys(TRAINABLE).filter((k) => TRAINABLE[k].toolkit), active: data.active, startAt: data.startAt, waiting: waiting().length, waitReason: running() ? '' : waitReason };
    const j = running() || [...data.jobs].reverse().find((x) => x.state !== 'waiting');
    if (!j) return { ...base, state: 'idle' };
    return { ...base, ...pub(j) };
  }

  function view() { return { ...status(), jobs: data.jobs.map(pub), now: now() }; }

  /** Slugs that are waiting or training (their LoRA and pictures may not be deleted or reused). */
  const busySlugs = () => new Set(data.jobs.filter((j) => ['waiting', 'starting', 'training'].includes(j.state)).map((j) => j.slug));

  // item 199: the folders are remembered (in memory and in data/training/dirs.json), so a start time
  // or Start now still works while ComfyUI is closed (e.g. 11 PM, ComfyUI quit)
  let lastDirs = null;
  const dirsFile = () => path.join(work(), 'dirs.json');
  async function dirs() {
    try {
      const d = await comfyFolders({ cfg, getComfyUrl, fetchImpl });
      if (d.input && d.output && d.models && JSON.stringify(d) !== JSON.stringify(lastDirs)) {
        lastDirs = d;
        try { fs.mkdirSync(work(), { recursive: true }); fs.writeFileSync(dirsFile(), JSON.stringify(d)); } catch { /* not important */ }
      }
      return d;
    } catch (e) {
      if (!lastDirs) { try { const d = JSON.parse(fs.readFileSync(dirsFile(), 'utf8')); if (d?.input && d?.output && d?.models) lastDirs = d; } catch { /* none saved yet */ } }
      if (lastDirs) return lastDirs;
      throw err(503, `ComfyUI is needed to find its folders: ${e.message}`);
    }
  }

  /**
   * Put a LoRA in the queue. body: { family, folder, slug, name, kind, trigger, steps?,
   * settings?, samplePrompts?, pictures?, replace?, startNow? }; device: the tag of the
   * device that adds it (set by the server, never from the body; Kid mode hides other devices' prompts). The pictures and
   * captions must already be in ComfyUI's input/concept-train/<slug>/.
   */
  const adding = new Set(); // item 177: names being queued right now (a double tap would pass the check twice)
  async function add(body = {}, device) {
    body = body && typeof body === 'object' ? body : {}; // item 200: a null body is a 400, not a crash
    const { family, folder, slug } = body;
    store.ensureWritable();
    if (!python()) throw err(503, 'AI Toolkit is not set up on the PC (see SETUP.md, "LoRA training").');
    if (!TRAINABLE[family]?.toolkit) throw err(400, 'That model cannot be trained here.');
    if (!SLUG.test(String(slug || ''))) throw err(400, 'Bad name');
    if (folder !== `concept-train/${slug}`) throw err(400, 'Bad folder');
    if (busySlugs().has(slug) || adding.has(slug)) throw err(409, `"${slug}" is already in the queue. Pick another name.`);
    // item 201 (6): the pictures and training folders are per name, so a name used by another model is refused
    const other = Object.entries(meta?.all?.() || {}).find(([k, r]) => k.endsWith(`/${slug}`) && !k.startsWith(`${family}/`) && !['error', 'stopped', 'interrupted'].includes(r?.state));
    if (other) throw err(409, `"${slug}" is already a LoRA for ${other[0].split('/')[0]}. Pick another name.`);
    adding.add(slug);
    try { return await addChecked(body, device); } finally { adding.delete(slug); }
  }
  async function addChecked(body, device) {
    const { family, folder, slug } = body;
    const d = await dirs();
    if (!d.input || !d.output || !d.models) throw err(503, 'ComfyUI\'s folders are unknown. Set "comfyInputDir", "comfyOutputDir" and "comfyModelsDir" in config.local.json.');
    if (!exists(path.join(d.input, 'concept-train', slug))) throw err(400, 'The pictures were not found on the PC.');
    // item 173: pictures removed after they were uploaded must not be trained: keep only the files of the ones sent
    if (Array.isArray(body.images) && body.images.length) pruneDataset(path.join(d.input, 'concept-train', slug), body.images);
    const kind = body.kind === 'style' ? 'style' : 'character';
    const about = kind === 'style' ? aboutOf(body.about) : '';
    const pictures = Math.max(0, Math.min(200, Math.round(Number(body.pictures) || 0)));
    const settings = body.settings
      ? cleanSettings(body.settings, { kind, family, pictures: pictures || 15 })
      : { steps: Math.max(10, Math.min(5000, Math.round(Number(body.steps) || 0))) };
    const job = {
      id: `t${now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      family, slug, folder, name: String(body.name || slug).slice(0, 80), kind, about,
      trigger: String(body.trigger || '').slice(0, 40), classWord: kind === 'style' ? '' : cleanClassWord(body.classWord), pictures, settings, steps: settings.steps,
      samplePrompts: cleanPrompts(body.samplePrompts), state: 'waiting', value: 0, createdAt: now(),
      startedAt: null, endedAt: null, error: null, files: [], checkpoints: [], log: [], device,
    };
    // lora-10: training a name again: the finished LoRA's record comes back if this one is removed or ends without a new LoRA
    const before = meta?.get?.(family, slug);
    if (before?.state === 'done') job.prevMeta = before;
    meta?.put({ family, slug, name: job.name, kind, about: about || null, trigger: job.trigger || null, classWord: job.classWord || null, steps: job.steps, settings: body.settings ? settings : null, samplePrompts: job.samplePrompts, captions: pictures || null, queuedAt: job.createdAt, source: 'trained', state: 'waiting', device });
    if (body.startNow) {
      const first = data.jobs.findIndex((j) => j.state === 'waiting');
      data.jobs.splice(first < 0 ? data.jobs.length : first, 0, job);
      // Batch 43: Start now starts this one only: the rest of the queue and its start time stay as they were
      if (!data.active) data.only = job.id;
    } else data.jobs.push(job);
    log(`train: queued ${family} "${slug}" (${job.steps} steps)${body.startNow ? ', starting now' : ''}`);
    save();
    await pump();
    return pub(job);
  }

  /** The record of a job that ended without a new LoRA (failed, stopped, interrupted): the old LoRA of that name keeps its own. */
  function metaFailed(job, patch) {
    if (!job.prevMeta) return note(job, patch);
    try { meta?.put(job.prevMeta); } catch (e) { log(`train: could not save the record of ${job.slug}: ${e.message}`); }
  }

  /** Item 173: delete files in a dataset folder that belong to no listed picture (names without extension are compared). */
  function pruneDataset(dir, images) {
    const keep = new Set(images.map((n) => path.basename(String(n)).replace(/\.[^.]+$/, '')));
    let names = []; try { names = fs.readdirSync(dir); } catch { return; }
    for (const n of names) {
      if (keep.has(n.replace(/\.[^.]+$/, ''))) continue;
      try { fs.rmSync(path.join(dir, n), { force: true }); } catch { /* in use: left */ }
    }
  }

  /** Batch 30's POST /api/train: start this one now (refused while another one trains). */
  async function start(body = {}, device) {
    const r = running();
    if (r) throw err(409, `"${r.name}" is still training. Stop it first or wait for it to finish.`);
    await add({ ...body, slug: body.slug, startNow: true }, device);
    return status();
  }

  /**
   * Is ComfyUI generating? Then the queue waits (two jobs on one card run out of memory): the reason, or null.
   * ComfyUI answers slowly exactly while it loads a big model, so no answer counts as busy; closed is free.
   */
  async function comfyBusy() {
    const silent = 'ComfyUI is not answering (busy?); training starts when it does';
    try {
      const r = await fetchImpl(getComfyUrl() + '/api/queue', { signal: AbortSignal.timeout(queueTimeoutMs) });
      if (!r.ok) return silent;
      const q = await r.json();
      return (q?.queue_running || []).length > 0 ? 'ComfyUI is still making something; training starts when it is done' : null;
    } catch (e) { return comfyClosed(e) ? null : silent; }
  }

  async function pump() {
    if (pumping || running()) return;
    pumping = true;
    try {
      if (!data.active && data.startAt && now() >= data.startAt) { data.active = true; data.startAt = null; save(); log('train: the scheduled start time is here'); }
      // Batch 43: a job started on its own (Start now in the Train tab) runs even while the queue waits
      const only = data.only ? data.jobs.find((j) => j.id === data.only && j.state === 'waiting') || null : null;
      if (data.only && !only) { data.only = null; save(); }
      if (!data.active && !only) return;
      const next = only || waiting()[0];
      if (!next) { data.active = false; waitReason = ''; save(); return; }
      if (child) { waitReason = 'The last training is still closing'; return; } // stopped, but still on the graphics card
      const busy = await comfyBusy();
      if (busy) { waitReason = busy; return; }
      waitReason = '';
      try { await launch(next); if (next === only && next.state !== 'waiting') { data.only = null; save(); } } catch (e) {
        // Batch 42: a launch that throws must not leave the job 'starting' / waiting and block the queue.
        log(`train: could not start ${next.slug}: ${e.message}`);
        next.state = 'error'; next.error = `Could not start: ${e.message}`; next.endedAt = now(); save();
        metaFailed(next, { state: 'error' });
        setTimeout(() => pumpSafe(), 500);
      }
    } finally { pumping = false; }
  }
  // Batch 42: pump from a timer / fire-and-forget: a rejection must be logged, never unhandled.
  function pumpSafe() { return pump().catch((e) => log(`train: ${e.message}`)); }

  async function launch(job) {
    const fail = (message) => { job.state = 'error'; job.error = message; job.endedAt = now(); save(); metaFailed(job, { state: 'error' }); setTimeout(() => pumpSafe(), 500); };
    const py = python();
    if (!py) return fail('AI Toolkit is not set up on the PC.');
    let d;
    try { d = await dirs(); } catch (e) { waitReason = e.message; return; } // ComfyUI off: try again on the next tick
    const datasetDir = path.join(d.input, 'concept-train', job.slug);
    if (!exists(datasetDir)) return fail('The pictures were not found on the PC.');
    fs.mkdirSync(work(), { recursive: true });
    // a name used before trains afresh (the phone warned about it before queueing)
    fs.rmSync(path.join(work(), job.slug), { recursive: true, force: true });
    const jobFile = path.join(work(), `${job.slug}.yaml`);
    const full = !!job.settings?.resolution; // set in the LoRA Manager (batch 31), else batch 30's job
    fs.writeFileSync(jobFile, JSON.stringify(toolkitJob({ family: job.family, datasetDir, trainingDir: work(), slug: job.slug, steps: job.steps, settings: full ? job.settings : null, samplePrompts: full ? job.samplePrompts : [] }), null, 2));
    Object.assign(job, { state: 'starting', value: 0, startedAt: now(), endedAt: null, error: null, files: [], checkpoints: [], log: [], outputDir: d.output });
    save();
    note(job, { state: 'training' });
    // the GPU to itself: ComfyUI drops its models, Ollama its model
    try { await fetchImpl(getComfyUrl() + '/api/free', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(8000) }); } catch { /* not fatal */ }
    try { await Promise.race([ollama?.unloadAll?.(), new Promise((res) => { const t = setTimeout(res, 10000); t.unref?.(); })]); } catch { /* not fatal */ } // Batch 42: a hung Ollama must not leave the job 'starting' forever
    if (job.state !== 'starting') return; // item 197: Stop was pressed while waiting for /free and Ollama: do not spawn

    let tail = '';
    const c = spawnImpl(py, ['run.py', jobFile], {
      cwd: toolkitDir(), windowsHide: true,
      env: { ...env, MODELS_PATH: d.models, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' },
    });
    child = c;
    job.pid = c.pid || null;
    log(`train: ${job.family} "${job.slug}", ${job.steps} steps`);
    const onData = (buf) => {
      const s = String(buf);
      tail = (tail + s).slice(-8000);
      const p = parseProgress(s, job.steps);
      if (p) {
        job.value = p.value;
        if (job.state === 'stopped') return; // item 197: a progress line after Stop must not bring the state back
        if (job.state !== 'training') { job.state = 'training'; save(); }
        else if (now() - dirty.t > 30000) save();
      }
    };
    c.stdout?.on('data', onData);
    c.stderr?.on('data', onData);
    c.on('error', (e) => { if (child === c) child = null; fail(`AI Toolkit did not start: ${e.message}`); });
    c.on('exit', (code) => {
      if (child === c) child = null;
      job.endedAt = now();
      if (job.state === 'stopped') { try { harvest(job, false); } catch { /* keep going */ } save(); setTimeout(() => pumpSafe(), 1000); return; }
      if (job.state === 'error') { setTimeout(() => pumpSafe(), 1000); return; }
      if (code !== 0) {
        const lines = tail.split(/\r?\n|\r/).map((l) => l.trim()).filter(Boolean);
        const e = [...lines].reverse().find((l) => /Error|error:|Exception/.test(l));
        job.state = 'error'; job.error = `Training stopped with an error${e ? `: ${e.slice(0, 300)}` : ` (exit ${code})`}`;
        if (/401|403|gated|restricted|Access to model|Cannot access gated|huggingface/i.test(tail) && /gated|401|403|Access to model|Repository Not Found/i.test(tail)) job.error = HF_ACCESS_HELP; // item 17
        job.log = lastLines(tail, 15);
        try { harvest(job, false); } catch { /* keep going */ }
        log('train: failed', job.error);
      } else {
        try {
          harvest(job, true);
          job.value = job.steps; job.state = 'done';
          log(`train: done, ${job.files.join(', ')}`);
        } catch (e2) { job.state = 'error'; job.error = e2.message; job.log = lastLines(tail, 15); }
      }
      save();
      const ended = { state: job.state, files: job.files, checkpoints: job.checkpoints, endedAt: job.endedAt, startedAt: job.startedAt };
      if (job.state === 'done') note(job, ended); else metaFailed(job, ended);
      setTimeout(() => pumpSafe(), 1000);
    });
  }

  /** Copies the LoRA (final: required) and its step checkpoints into ComfyUI's output/loras. */
  function harvest(job, final) {
    const outDir = path.join(work(), job.slug);
    const made = fs.existsSync(outDir) ? fs.readdirSync(outDir).map((f) => path.join(outDir, f)) : [];
    const copy = (from, rel) => {
      const to = path.join(job.outputDir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    };
    if (!job.outputDir) return;
    const cps = checkpointTargets(job.family, job.slug, made);
    for (const t of cps) copy(t.from, t.rel);
    job.checkpoints = cps.map((t) => t.rel.replace(/^loras\//, ''));
    if (final) {
      const targets = loraTargets(job.family, job.slug, made);
      if (!targets.length) throw new Error('AI Toolkit finished but wrote no LoRA');
      for (const t of targets) copy(t.from, t.rel);
      job.files = targets.map((t) => t.rel.replace(/^loras\//, ''));
    }
  }

  /** Stop the running job; the queue pauses (nothing else starts until Start now / a start time). */
  function stop() {
    const j = running();
    data.active = false; data.only = null;
    if (!j) { save(); return view(); }
    j.state = 'stopped'; j.endedAt = now();
    const pid = child?.pid || j.pid;
    if (child) {
      if (process.platform === 'win32' && pid) execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
      else child.kill('SIGTERM');
    }
    metaFailed(j, { state: 'stopped' });
    save();
    log('train: stopped');
    return view();
  }

  /** Remove a job that is not running. A waiting job's pictures are deleted too (never trained). */
  async function remove(id) {
    const j = data.jobs.find((x) => x.id === id);
    if (!j) throw err(404, 'Not found');
    if (j.state === 'starting' || j.state === 'training') throw err(409, 'That one is training. Stop it first.');
    data.jobs = data.jobs.filter((x) => x !== j);
    if (j.state === 'waiting') {
      try { const d = await dirs(); if (d.input && SLUG.test(j.slug)) fs.rmSync(path.join(d.input, 'concept-train', j.slug), { recursive: true, force: true }); } catch { /* ComfyUI off: the pictures stay */ }
      if (j.prevMeta) meta?.put(j.prevMeta); else meta?.remove(j.family, j.slug, { onlyIf: 'waiting' });
    }
    if (!waiting().length && !running()) { data.active = false; data.startAt = null; }
    save();
    return view();
  }

  /** New order for the waiting jobs (ids in order). */
  function order(ids) {
    const want = new Map((Array.isArray(ids) ? ids : []).map((id, i) => [id, i]));
    const w = waiting().sort((a, b) => (want.get(a.id) ?? 1e9) - (want.get(b.id) ?? 1e9));
    data.jobs = [...data.jobs.filter((j) => j.state !== 'waiting'), ...w];
    save();
    return view();
  }

  /** at: a clock time (ms) the queue waits for, or null to cancel the start time. */
  function schedule(at) {
    if (at == null) { data.startAt = null; save(); return view(); }
    const t = Number(at);
    if (!Number.isFinite(t)) throw err(400, 'Bad time');
    if (!waiting().length) throw err(400, 'The queue is empty');
    data.startAt = t; data.active = false;
    save();
    pumpSafe();
    return view();
  }

  async function startNow() {
    if (!waiting().length && !running()) throw err(400, 'The queue is empty');
    data.active = true; data.startAt = null;
    save();
    await pump();
    return view();
  }

  function clearFinished() { data.jobs = data.jobs.filter((j) => ['waiting', 'starting', 'training'].includes(j.state)); save(); return view(); }

  store.load(); take();
  const timer = setInterval(() => { pump().catch((e) => log(`train: ${e.message}`)); }, tickMs);
  timer.unref?.();

  return { status, view, add, start, stop, remove, order, schedule, startNow, clearFinished, busySlugs, deviceOf: (id) => data.jobs.find((j) => j.id === id)?.device, available: () => !!python(), pump, close: () => clearInterval(timer) };
}

