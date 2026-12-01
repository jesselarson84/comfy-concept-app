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
import { TRAINABLE } from '../app/js/lib/loras.js';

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
 */
export function toolkitJob({ family, datasetDir, trainingDir, slug, steps, rank = 16, learningRate = 1e-4 }) {
  const m = TRAINABLE[family];
  if (!m?.toolkit) throw Object.assign(new Error(`LoRAs cannot be trained for ${family} here`), { status: 400 });
  const model = family === 'wan22'
    ? { name_or_path: 'Wan-AI/Wan2.2-T2V-A14B-Diffusers', arch: 'wan22_14b', quantize: true, qtype: 'uint4|ostris/accuracy_recovery_adapters/wan22_14b_t2i_torchao_uint4.safetensors', quantize_te: false, low_vram: true, model_kwargs: { train_high_noise: true, train_low_noise: true } }
    : { name_or_path: 'Tongyi-MAI/Z-Image-Turbo', arch: 'zimage', assistant_lora_path: 'ostris/zimage_turbo_training_adapter/zimage_turbo_training_adapter_v2.safetensors', quantize: true, qtype: 'qfloat8', quantize_te: false, low_vram: true };
  const dataset = { folder_path: datasetDir, caption_ext: 'txt', caption_dropout_rate: 0.05, cache_latents_to_disk: true, resolution: [m.px] };
  if (family === 'wan22') dataset.num_frames = 1;
  return {
    job: 'extension',
    config: {
      name: slug,
      process: [{
        type: 'sd_trainer',
        training_folder: trainingDir,
        device: 'cuda:0',
        network: { type: 'lora', linear: rank, linear_alpha: rank },
        save: { dtype: 'float16', save_every: 100000, max_step_saves_to_keep: 1 },
        datasets: [dataset],
        train: {
          batch_size: 1, steps, gradient_accumulation: 1, train_unet: true, train_text_encoder: false,
          gradient_checkpointing: true, cache_text_embeddings: true, noise_scheduler: 'flowmatch',
          timestep_type: family === 'wan22' ? 'linear' : 'weighted', optimizer: 'adamw8bit', lr: learningRate, dtype: 'bf16', disable_sampling: true,
        },
        model,
        sample: { sampler: 'flowmatch', sample_every: 1000000, width: m.px, height: m.px, prompts: ['photo'], guidance_scale: 1, sample_steps: 8 },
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

const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function createTrainer({ cfg, getComfyUrl, ollama, log = () => {}, env = process.env, fetchImpl = fetch, spawnImpl = spawn, exists = (p) => fs.existsSync(p) }) {
  let job = null; // { family, name, slug, steps, state, value, startedAt, endedAt, error, child, tail, files }

  const toolkitDir = () => cfg.aiToolkitDir || env.AI_TOOLKIT_DIR || null;
  function python() {
    const dir = toolkitDir();
    if (!dir) return null;
    const p = process.platform === 'win32' ? path.join(dir, 'venv', 'Scripts', 'python.exe') : path.join(dir, 'venv', 'bin', 'python');
    return exists(p) && exists(path.join(dir, 'run.py')) ? p : null;
  }

  function status() {
    const base = { available: !!python(), families: Object.keys(TRAINABLE).filter((k) => TRAINABLE[k].toolkit) };
    if (!job) return { ...base, state: 'idle' };
    const { family, name, slug, steps, state, value, startedAt, endedAt, error, files } = job;
    return { ...base, family, name, slug, steps, state, value, max: steps, startedAt, endedAt, error: error || null, files: files || [], running: state === 'starting' || state === 'training' };
  }

  async function comfyArgv() {
    const r = await fetchImpl(getComfyUrl() + '/system_stats', { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`ComfyUI answered ${r.status}`);
    return (await r.json())?.system?.argv || [];
  }

  async function start({ family, folder, slug, name, steps } = {}) {
    if (job && (job.state === 'starting' || job.state === 'training')) throw Object.assign(new Error(`"${job.name}" is still training. Stop it first or wait for it to finish.`), { status: 409 });
    const py = python();
    if (!py) throw Object.assign(new Error('AI Toolkit is not set up on the PC (see SETUP.md, "LoRA training").'), { status: 503 });
    if (!TRAINABLE[family]?.toolkit) throw Object.assign(new Error('That model cannot be trained here.'), { status: 400 });
    if (!SLUG.test(String(slug || ''))) throw Object.assign(new Error('Bad name'), { status: 400 });
    if (folder !== `concept-train/${slug}`) throw Object.assign(new Error('Bad folder'), { status: 400 });
    steps = Math.max(10, Math.min(5000, Math.round(Number(steps) || 0)));
    let dirs;
    try { dirs = comfyDirs(await comfyArgv(), cfg); } catch (e) { throw Object.assign(new Error(`ComfyUI is needed to find its folders: ${e.message}`), { status: 503 }); }
    if (!dirs.input || !dirs.output || !dirs.models) throw Object.assign(new Error('ComfyUI\'s folders are unknown. Set "comfyInputDir", "comfyOutputDir" and "comfyModelsDir" in config.local.json.'), { status: 503 });
    const datasetDir = path.join(dirs.input, 'concept-train', slug);
    if (!exists(datasetDir)) throw Object.assign(new Error('The pictures were not found on the PC.'), { status: 400 });
    const work = path.join(cfg.dataDir, 'training');
    fs.mkdirSync(work, { recursive: true });
    // a name used before trains afresh
    fs.rmSync(path.join(work, slug), { recursive: true, force: true });
    const jobFile = path.join(work, `${slug}.yaml`);
    fs.writeFileSync(jobFile, JSON.stringify(toolkitJob({ family, datasetDir, trainingDir: work, slug, steps }), null, 2));

    job = { family, name: String(name || slug).slice(0, 80), slug, steps, state: 'starting', value: 0, startedAt: Date.now(), endedAt: null, error: null, tail: '', files: [], outputDir: dirs.output, work };
    // the GPU to itself: ComfyUI drops its models, Ollama its model
    try { await fetchImpl(getComfyUrl() + '/free', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(8000) }); } catch { /* not fatal */ }
    try { await ollama?.unloadAll?.(); } catch { /* not fatal */ }

    const me = job;
    const child = spawnImpl(py, ['run.py', jobFile], {
      cwd: toolkitDir(), windowsHide: true,
      env: { ...env, MODELS_PATH: dirs.models, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' },
    });
    me.child = child;
    log(`train: ${family} "${slug}", ${steps} steps`);
    const onData = (buf) => {
      const s = String(buf);
      me.tail = (me.tail + s).slice(-6000);
      const p = parseProgress(s, steps);
      if (p) { me.value = p.value; me.state = 'training'; }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (e) => { me.state = 'error'; me.error = `AI Toolkit did not start: ${e.message}`; me.endedAt = Date.now(); });
    child.on('exit', (code) => {
      me.child = null;
      me.endedAt = Date.now();
      if (me.state === 'stopped') return;
      if (code !== 0) {
        const lines = me.tail.split(/\r?\n|\r/).map((l) => l.trim()).filter(Boolean);
        const err = lines.reverse().find((l) => /Error|error:|Exception/.test(l));
        me.state = 'error'; me.error = `Training stopped with an error${err ? `: ${err.slice(0, 300)}` : ` (exit ${code})`}`;
        log('train: failed', me.error);
        return;
      }
      try {
        const outDir = path.join(me.work, slug);
        const made = fs.existsSync(outDir) ? fs.readdirSync(outDir).map((f) => path.join(outDir, f)) : [];
        const targets = loraTargets(family, slug, made);
        if (!targets.length) throw new Error('AI Toolkit finished but wrote no LoRA');
        for (const t of targets) {
          const to = path.join(me.outputDir, ...t.rel.split('/'));
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.copyFileSync(t.from, to);
        }
        me.files = targets.map((t) => t.rel.replace(/^loras\//, ''));
        me.value = steps; me.state = 'done';
        log(`train: done, ${me.files.join(', ')}`);
      } catch (e) { me.state = 'error'; me.error = e.message; }
    });
    return status();
  }

  function stop() {
    if (!job?.child) return status();
    job.state = 'stopped'; job.endedAt = Date.now();
    const pid = job.child.pid;
    if (process.platform === 'win32' && pid) execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    else job.child.kill('SIGTERM');
    log('train: stopped');
    return status();
  }

  return { status, start, stop, available: () => !!python() };
}
