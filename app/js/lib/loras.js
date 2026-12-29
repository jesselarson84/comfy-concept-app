// loras.js - batch 29: LoRAs on top of a preset (shared by the browser and the tests).
// -----------------------------------------------------------------------------
// A preset that takes LoRAs says so in its manifest:
//   lora: { family: 'zimage', nodes: ['57:28'] }
// family  which LoRAs fit (a LoRA made for one model does nothing, or harm, on another)
// nodes   the model loaders whose output the LoRAs go on (Wan 2.2 14B: both the high-
//         and the low-noise model get each LoRA)
// The picked LoRAs become a chain of LoraLoaderModelOnly nodes right after each loader;
// everything that used the loader's model now uses the end of the chain (also the
// preset's own Lightning / Turbo LoRA, which then sits on top).
// -----------------------------------------------------------------------------

export const FAMILIES = {
  zimage: 'Z-Image', flux1: 'FLUX.1', flux2: 'FLUX.2', flux3: 'FLUX 3 Klein', qwen: 'Qwen-Image', 'qwen-edit': 'Qwen Image Edit',
  wan22: 'Wan 2.2', hunyuan15: 'HunyuanVideo 1.5', ltx: 'LTX-2.5', other: 'Other', // batch 35: LTX-2.5 (camera LoRAs)
};

/** The presets' own speed-up LoRAs, and IC-LoRAs (they only work with a guide video, as in LTX-2.5 Control): never offered in the picker. */
const HELPERS = /lightning|lightx2v|turbo|hyper[-_ ]?sd|lcm|ic[-_]lora|distill|comfy_tatami/i; // comfy_tatami: the parts of PBR Maps (Tatami); batch 45: distill LoRAs are speed-ups too
/** Item 195: LoRAs trained or added in the app (concept/ folder) are never helpers, whatever their name says. */
export const isHelper = (f) => HELPERS.test(f) && !/(^|[\\/])concept[\\/]/i.test(f);

/**
 * Which model a LoRA is for, from its path. LoRAs trained in the app are saved as
 * concept/<family>/<name>.safetensors, so their folder says it; others go by name.
 */
export function loraFamily(file) {
  const f = String(file || '').replace(/\\/g, '/').toLowerCase();
  const m = /(?:^|\/)concept\/([a-z0-9-]+)\//.exec(f);
  if (m && FAMILIES[m[1]]) return m[1];
  if (/z[-_ ]?image|zimage/.test(f)) return 'zimage';
  if (/ltx/.test(f)) return 'ltx'; // batch 35: LTX-2 / 2.5 LoRAs (Lightricks camera LoRAs work on LTX-2.5)
  if (/qwen[-_ ]?image[-_ ]?edit|qwen[-_ ]?edit|anything2real/.test(f)) return 'qwen-edit'; // batch 45: Anything2Real is a Qwen Image Edit LoRA (Render to Photo)
  if (/qwen/.test(f)) return 'qwen';
  if (/wan[-_ ]?2|wan22|\bwan\b/.test(f)) return 'wan22';
  if (/hunyuan[-_ ]?video|hyvideo|hunyuan/.test(f)) return 'hunyuan15';
  if (/flux[-_ .]?2|flux2/.test(f)) return 'flux2'; // 'flux2_klein_style' stays FLUX.2 (batch 29)
  if (/flux[-_ .]?3|flux3|klein/.test(f)) return 'flux3'; // item 17: Klein is FLUX 3 (its own family)
  if (/flux/.test(f)) return 'flux1';
  return 'other';
}

/** A readable name: the file name without folders and extension, separators as spaces. */
export function loraName(file) {
  const base = String(file || '').replace(/\\/g, '/').split('/').pop().replace(/\.(safetensors|pt|ckpt|bin)$/i, '').replace(/_high_noise$/i, ''); // a Wan 2.2 pair by its name
  return base.replace(/[_]+/g, ' ').trim() || String(file);
}

/** LoRAs that fit a family, helpers left out: [{ file, name, family, mine }] (mine = trained in the app). */
export function lorasFor(list, family) {
  const all = (Array.isArray(list) ? list : []).filter((f) => typeof f === 'string');
  const set = new Set(all);
  return all
    .filter((f) => !isHelper(f))
    // a Wan 2.2 pair (name_high_noise + name_low_noise, as the app trains them) is one entry:
    // the high-noise file stands for both (injectLoras gives each model its half)
    .filter((f) => !(LOW.test(f) && set.has(f.replace(LOW, '_high_noise'))))
    .map((file) => ({ file, name: loraName(file), family: loraFamily(file), mine: /(^|[\\/])concept[\\/]/i.test(file) }))
    .filter((l) => l.family === family)
    .sort((a, b) => Number(b.mine) - Number(a.mine) || a.name.localeCompare(b.name));
}

/** The LoRA files a preset's own workflow loads (Camera Angles, Render to Photo ...): not offered again on top. */
export const ownLoras = (graph) => Object.values(graph || {}).map((n) => n?.inputs?.lora_name).filter((f) => typeof f === 'string');
const baseName = (f) => String(f).replace(/\\/g, '/').split('/').pop().toLowerCase();
export const isOwn = (file, own) => (own || []).some((f) => baseName(f) === baseName(file));

/** How many installed LoRAs are for other models (the picker says so). */
export function otherCount(list, family) {
  return (Array.isArray(list) ? list : []).filter((f) => typeof f === 'string' && !isHelper(f) && loraFamily(f) !== family).length;
}

const HIGH = /_high_noise(?=\.safetensors$)/i, LOW = /_low_noise(?=\.safetensors$)/i;

/** The half of a Wan 2.2 LoRA pair for this loader: the low-noise model gets name_low_noise. */
export function pairFor(file, unetName) {
  const lowModel = /low[_-]?noise/i.test(String(unetName || ''));
  if (lowModel && HIGH.test(file)) return file.replace(HIGH, '_low_noise');
  if (!lowModel && /high[_-]?noise/i.test(String(unetName || '')) && LOW.test(file)) return file.replace(LOW, '_high_noise');
  return file;
}

const isLink = (v, id, slot = 0) => Array.isArray(v) && String(v[0]) === String(id) && v[1] === slot;

/**
 * Put the picked LoRAs on the preset's model loaders. Returns a new graph; the
 * input is not changed. picks: [{ file, strength }] (strength 0 = left out).
 */
export function injectLoras(workflow, spec, picks) {
  const list = (Array.isArray(picks) ? picks : []).filter((p) => p?.file && Number(p.strength) !== 0);
  if (!spec?.nodes?.length || !list.length) return workflow;
  const wf = structuredClone(workflow);
  let next = 9000;
  const freeId = () => { while (wf[String(next)]) next++; return String(next++); };
  for (const loader of spec.nodes) {
    if (!wf[loader]) continue;
    // who uses the loader's model output now (before the chain is added)
    const users = [];
    for (const [id, n] of Object.entries(wf)) for (const [k, v] of Object.entries(n.inputs || {})) if (isLink(v, loader)) users.push([id, k]);
    let prev = [String(loader), 0];
    for (const p of list) {
      const id = freeId();
      wf[id] = { class_type: 'LoraLoaderModelOnly', inputs: { model: prev, lora_name: pairFor(p.file, wf[loader].inputs?.unet_name), strength_model: Math.round(Number(p.strength) * 100) / 100 }, _meta: { title: `LoRA: ${loraName(p.file)}` } };
      prev = [id, 0];
    }
    for (const [id, k] of users) wf[id].inputs[k] = prev;
  }
  return wf;
}

// ---- training (batch 29; AI Toolkit since batch 30, server/trainer.js) -------------
/**
 * Models a LoRA can be trained for on a 16 GB card. px: picture size it trains at;
 * secPerStep: measured on the RTX 5080 with AI Toolkit (batch 30); toolkit: AI Toolkit
 * can train it. unet/clip/vae: what ComfyUI's own training node loads (the fallback
 * when AI Toolkit is not set up; Z-Image only, about 25 s a step at 512 px).
 */
export const TRAINABLE = {
  zimage: { label: 'Z-Image Turbo', px: 1024, secPerStep: 2.7, loadSec: 120, toolkit: true, unet: 'z_image_turbo_bf16.safetensors', clip: 'qwen_3_4b.safetensors', clipType: 'lumina2', vae: 'ae.safetensors' },
  wan22: { label: 'Wan 2.2 (video)', px: 512, secPerStep: 2.9, loadSec: 360, toolkit: true }, // measured 2026-12-22 with switch_boundary_every 10 (4.45 s without)
  // item 17: FLUX 3 Klein (~6B, AI Toolkit arch 'flux3'). Previews are very slow for Klein (SAMPLE_SECONDS, PREVIEW_ROUND_SECONDS, PREVIEW_SLOWDOWN), off by default.
  flux3: { label: 'FLUX 3 Klein', px: 1024, secPerStep: 3.0, loadSec: 25, toolkit: true, license: true }, // measured 2026-12-17 on the 5080 with nothing else on the GPU: 3.0 s/step at 1024, ~25 s load, peak ~10.5 GB (nvidia-smi)
};

/** Item 17: the FLUX Kommunity License note shown when FLUX 3 Klein is picked (not legal advice). */
export const KLEIN_LICENSE = 'FLUX 3 Klein license (FLUX Kommunity License v1.0): free for you while your yearly revenue is under US$5M, and pictures made with the LoRA may be used commercially. The LoRA itself is a derivative: do not sell or share it without a commercial license from Black Forest Labs. Do not use its pictures to train another AI model, and do not put it inside a service for others.';
/** Item 17: shown when the first-time download from Hugging Face is refused (the base model is gated). */
export const HF_ACCESS_HELP = 'Hugging Face refused the FLUX 3 Klein download. On the PC: open huggingface.co/black-forest-labs/flux-3-image-klein-base, accept the license, then run "huggingface-cli login" (or set an HF_TOKEN). Then try again.';

/** "Keeper (my character)" -> "keeper-my-character" (file and folder names). */
export const slugify = (s) => {
  const raw = String(s || '').trim();
  const full = raw.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  // item 198: a name with no Latin letters ('日本語') or one cut at 40 characters gets a short hash, so two different names never share a file
  const hash = () => { let x = 5381; for (const c of raw) x = ((x * 33) ^ c.codePointAt(0)) >>> 0; return x.toString(36).slice(0, 6); };
  if (!full) return raw ? `lora-${hash()}` : 'lora';
  return full.length > 40 ? `${full.slice(0, 33).replace(/-+$/, '')}-${hash()}` : full;
};
/**
 * Item 198, batch 41 (item 229): the default trigger word for a slug (editable in the Train tab).
 * A RARE made-up token: up to 6 letters of the name + a digit + "x" ("pimbo" -> "pimbo7x"). The Klein test
 * (2026-12-17) showed a plain word like "pimbo" is read as a person's name and the LoRA does not bind to it.
 */
export const defaultTrigger = (slug) => {
  const letters = String(slug || '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 6);
  if (!letters) return 'ztok7x';
  let x = 5381; for (const c of String(slug)) x = ((x * 33) ^ c.codePointAt(0)) >>> 0;
  return `${letters}${2 + (x % 8)}x`;
};
/** Batch 41: the class word ("robot", "woman", "dog"): letters and spaces, up to 24 characters. */
export const cleanClassWord = (w) => String(w || '').trim().toLowerCase().replace(/[^a-z\s-]/g, '').replace(/\s+/g, ' ').slice(0, 24).trim();
const COMMON_NAMES = new Set(('james john robert michael william david richard joseph thomas charles chris daniel matthew anthony mark paul steven andrew kevin brian george edward ryan jacob nick jack tom ben sam max leo alex adam luke noah liam ethan mason logan oliver henry harry jake mary patricia jennifer linda elizabeth barbara susan jessica sarah karen lisa nancy betty emma olivia ava mia sophia amy anna emily lily lucy ella grace chloe zoe nora ruby rose alice julia kate katie jane jess maria laura sara eva ivy luna nina mila ada ana bob tim tony dan don jim joe ken ron ted tyler jason eric kyle sean paul kim pam sue amy jen meg beth rick pete peter luis juan carlos jose omar ali ahmed ivan igor sven hans karl otto')
  .split(/\s+/));
/**
 * Batch 41 (item 229): is the trigger word a poor pick? The base model reads a name or a real word as
 * that thing (a plain man for "pimbo"), so the LoRA does not bind to it.
 * -> { level: 'ok' | 'note' | 'warn', text, suggestion }
 */
export function triggerAdvice(trigger, slug = '') {
  const t = cleanTrigger(trigger);
  if (!t) return { level: 'ok', text: '', suggestion: '' };
  const low = t.toLowerCase();
  const suggestion = defaultTrigger(slug || low.replace(/[^a-z]/g, ''));
  if (COMMON_NAMES.has(low.replace(/[^a-z]/g, '')) && !/\d/.test(low)) return { level: 'warn', text: `"${t}" looks like a common first name. The model will draw a person with that name instead of your subject. Use a made-up word with a number, like "${suggestion}".`, suggestion };
  if (!/\d/.test(low)) return { level: 'note', text: `"${t}" is an ordinary-looking word, so the model may read it as something it already knows. A made-up word with a number binds better, like "${suggestion}".`, suggestion };
  return { level: 'ok', text: '', suggestion };
}
/**
 * What a style-kind LoRA really learns, by the build it comes from: a place (Environment) or a pose / action / effect
 * (Concept). Those captions name the trigger word instead of describing the thing itself. '' = a look.
 */
export const ABOUT = { environment: 'place', concept: 'concept' };
export const aboutOf = (v) => (v === 'place' || v === 'concept' ? v : '');
/** Batch 41: how to use a trained LoRA in a prompt (shown on the Train tab, the captions step and the LoRA's page). */
export function useLine(trigger, classWord = '', kind = 'character', about = '') {
  const t = cleanTrigger(trigger) || 'trigger', c = cleanClassWord(classWord);
  if (about === 'place') return `Use it like: the ${t} place, <seen from where>, <time of day or weather>`;
  if (about === 'concept') return `Use it like: <who or what>, <where>, doing the ${t} pose or effect`;
  if (kind === 'style') return `Use it like: <what you want>, in ${t} style`;
  return `Use it like: ${t} ${c || '<class word, e.g. robot or woman>'}, <what it is doing and where>`;
}
/** Item 198: a trigger word typed by hand: letters, digits, - and _ only, 1-24 characters. */
export const cleanTrigger = (t) => String(t || '').trim().replace(/\s+/g, '').replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 24);
/** Item 201 (1): a strength as shown (0.85 stays 0.85, 1 shows 1.0). */
export const fmtStrength = (n) => { const v = Math.round(Number(n) * 100) / 100; return Number.isInteger(v * 10) ? v.toFixed(1) : v.toFixed(2); };

/** Training steps for a set of pictures: 100 per picture, 1500-3000 (AI Toolkit). */
export const trainSteps = (n) => Math.max(1500, Math.min(3000, Math.round((Number(n) || 0) * 100 / 50) * 50));
/** The ComfyUI training node's steps (fallback): 40 per picture, 600-1200; about 25 s each. */
export const comfySteps = (n) => Math.max(600, Math.min(1200, Math.round((Number(n) || 0) * 40 / 50) * 50));
export const COMFY_SECONDS_PER_STEP = 25;
/** Minutes a run takes (plus loading the model: 2 min Z-Image, 6 min Wan), rounded to 5. */
export const trainMinutes = (family, steps, { toolkit = true } = {}) => {
  const sec = toolkit ? (TRAINABLE[family]?.secPerStep || 4) * steps + (TRAINABLE[family]?.loadSec || 180) : COMFY_SECONDS_PER_STEP * steps;
  return Math.max(5, Math.round(sec / 300) * 5);
};
/** "about 1 h 30 min" */
export const durationText = (min) => (min < 60 ? `about ${min} min` : `about ${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`);

/**
 * The ComfyUI graph that trains a LoRA from input/<folder> (pictures + .txt captions)
 * with ComfyUI's own training nodes, and saves it as output/loras/concept/<family>/<slug>
 * (ComfyUI lists output/loras among its LoRAs, so it shows up in the picker by itself).
 */
export function trainingGraph({ family, folder, slug, steps, rank = 16, learningRate = 0.0002, seed = 1 }) {
  const m = TRAINABLE[family];
  if (!m?.unet) throw new Error(`LoRAs cannot be trained for ${FAMILIES[family] || family} here`);
  return {
    1: { class_type: 'UNETLoader', inputs: { unet_name: m.unet, weight_dtype: 'default' }, _meta: { title: 'Model to train on' } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: m.clip, type: m.clipType, device: 'default' }, _meta: { title: 'Text encoder' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: m.vae }, _meta: { title: 'VAE' } },
    4: { class_type: 'LoadImageTextDataSetFromFolder', inputs: { folder }, _meta: { title: 'Pictures + captions' } },
    5: { class_type: 'MakeTrainingDataset', inputs: { images: ['4', 0], texts: ['4', 1], vae: ['3', 0], clip: ['2', 0] }, _meta: { title: 'Encode the set' } },
    6: { class_type: 'TrainLoraNode', inputs: { model: ['1', 0], latents: ['5', 0], positive: ['5', 1], batch_size: 1, grad_accumulation_steps: 1, steps, learning_rate: learningRate, rank, optimizer: 'AdamW', loss_function: 'MSE', seed, training_dtype: 'bf16', lora_dtype: 'bf16', quantized_backward: false, algorithm: 'LoRA', gradient_checkpointing: true, checkpoint_depth: 1, offloading: false, existing_lora: '[None]', bucket_mode: true, bypass_mode: false }, _meta: { title: 'Train LoRA' } },
    7: { class_type: 'SaveLoRA', inputs: { lora: ['6', 0], prefix: `loras/concept/${family}/${slug}`, steps: ['6', 2] }, _meta: { title: 'Save LoRA' } },
  };
}

// ---- batch 31: the LoRA Manager (shared by the browser, the server and the tests) ------
/**
 * Training settings per kind. Character / object = the values every LoRA was trained
 * with up to batch 30 (rank 16, alpha = rank, learning rate 1e-4, caption dropout 0.05).
 * Style = rank 32 and caption dropout 0.1: UNTESTED GUESSES (README "LoRA Manager").
 * Steps default to trainSteps(pictures); resolution to the model's own size.
 * saveEvery / sampleEvery: a checkpoint / a round of preview pictures every N steps
 * (0 = only the final LoRA / no previews).
 */
export const KIND_PRESETS = {
  character: { rank: 16, learningRate: 1e-4, captionDropout: 0.05 },
  style: { rank: 32, learningRate: 1e-4, captionDropout: 0.1 },
};
export const SETTING_LIMITS = {
  steps: [100, 6000], rank: [4, 64], learningRate: [1e-5, 1e-3], captionDropout: [0, 0.5],
  saveEvery: [0, 3000], sampleEvery: [0, 3000],
};
export const RESOLUTIONS = [512, 768, 1024];
/** Checkpoints AI Toolkit keeps (and the app copies) per LoRA. */
export const KEEP_CHECKPOINTS = 12;

/** The defaults of a new job: { steps, rank, learningRate, resolution, captionDropout, saveEvery, sampleEvery }. */
export function defaultSettings(kind, family, pictures) {
  const p = KIND_PRESETS[kind] || KIND_PRESETS.character;
  // Batch 41: Klein previews reload the model and slow every step ~3x, so they start off for it (checkpoints every 250 stay)
  return { steps: trainSteps(pictures), ...p, resolution: TRAINABLE[family]?.px || 1024, saveEvery: 250, sampleEvery: family === 'flux3' ? 0 : 250 };
}

const clampN = (v, [lo, hi], fallback) => { if (v === '' || v === null || v === undefined || (typeof v === 'string' && !v.trim())) return fallback; /* item 196: empty = the default */ const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback; };

/** Settings from the phone, checked and clamped (unknown keys dropped). */
export function cleanSettings(s = {}, { kind = 'character', family = 'zimage', pictures = 15 } = {}) {
  const d = defaultSettings(kind, family, pictures);
  const o = s && typeof s === 'object' ? s : {};
  const out = {
    steps: Math.round(clampN(o.steps, SETTING_LIMITS.steps, d.steps)),
    rank: Math.round(clampN(o.rank, SETTING_LIMITS.rank, d.rank)),
    learningRate: clampN(o.learningRate, SETTING_LIMITS.learningRate, d.learningRate),
    resolution: RESOLUTIONS.includes(Number(o.resolution)) ? Number(o.resolution) : d.resolution,
    captionDropout: Math.round(clampN(o.captionDropout, SETTING_LIMITS.captionDropout, d.captionDropout) * 100) / 100,
    saveEvery: Math.round(clampN(o.saveEvery, SETTING_LIMITS.saveEvery, d.saveEvery)),
    sampleEvery: Math.round(clampN(o.sampleEvery, SETTING_LIMITS.sampleEvery, d.sampleEvery)),
  };
  if (out.saveEvery >= out.steps) out.saveEvery = 0;
  if (out.sampleEvery >= out.steps) out.sampleEvery = 0;
  return out;
}

// ---- batch 35: what a good run needs, per kind and base model (Train tab) -------------
/** Pictures a good run wants: { min, good: [lo, hi] }. */
export const PICTURE_TARGETS = { character: { min: 15, good: [15, 30] }, style: { min: 15, good: [20, 30] } }; // the Train tab takes 15-30

/** Hamming distance of two 64-bit average hashes written as 16 hex digits. */
export function hashDistance(a, b) {
  let d = 0;
  for (let i = 0; i < 16; i++) { let x = parseInt(a[i], 16) ^ parseInt(b[i], 16); while (x) { d += x & 1; x >>= 1; } }
  return d;
}

/** Pictures that are near copies of an earlier one (average hash within 5 bits). */
export function nearDuplicates(hashes = []) {
  const dup = new Set();
  for (let i = 0; i < hashes.length; i++) for (let j = 0; j < i; j++) if (hashes[i] && hashes[j] && !dup.has(j) && hashDistance(hashes[i], hashes[j]) <= 5) { dup.add(i); break; }
  return [...dup];
}

/**
 * The checklist for a run: { sections: [{ head, list }], warnings: [] }. kind character | style;
 * family zimage | wan22; pictures = how many are picked; hashes = their average hashes
 * (from the browser, optional) to warn about near copies.
 */
export function trainingChecklist({ kind = 'character', family = 'zimage', pictures = 0, hashes = [], toolkit = true } = {}) {
  const style = kind === 'style';
  const t = PICTURE_TARGETS[style ? 'style' : 'character'];
  const m = TRAINABLE[family] || TRAINABLE.zimage;
  const wan = family === 'wan22';
  const n = Math.max(pictures, t.good[0]);
  const minutes = toolkit ? trainMinutes(family, trainSteps(n)) : trainMinutes(family, comfySteps(n), { toolkit: false });
  const sections = [
    { head: 'Pictures', list: style ? [
      `${t.good[0]}-${t.good[1]} pictures in the style (at least ${t.min}).`,
      'Many different subjects and scenes: people, places, objects, close and far, so it learns the look and not one thing.',
      'Only the style you want: leave out pictures where it is weak or mixed with another look.',
    ] : [
      `${t.good[0]}-${t.good[1]} pictures of the same ${'character or object'} (at least ${t.min}).`,
      'Different angles (front, side, three-quarter, back), distances (close-up, half, full body) and lighting.',
      'Different backgrounds and, for a character, different poses and expressions, so only the subject is learned.',
      'Sharp, well lit pictures where the subject is clear; crop out other people.',
    ] },
    { head: 'Captions', list: style ? [
      'Qwen writes them; check them on the next screen.',
      'Describe what is in each picture (the subject, the place), not the style itself: the trigger word stands for the style.',
    ] : [
      'Qwen writes them, starting with the trigger word; check them on the next screen.',
      'Describe only what changes from picture to picture: pose, clothes if they vary, background, lighting, camera angle.',
      'Leave out what never changes (face, hair colour, the object\'s shape and colours) so it binds to the trigger word.',
    ] },
    { head: 'Base model', list: [family === 'flux3'
      ? 'FLUX 3 Klein (about 6B): sharp pictures that follow long prompts. The LoRA shows on the FLUX 3 Klein presets. Needs Hugging Face access once (see the license note below). About 3 s a step at 1024 px (500 steps = 26 min, 1500 = 82 min). Preview pictures slow it a lot, so they are off by default.'
      : wan
      ? 'Wan 2.2 (video): the LoRA is for the Wan 2.2 video presets. It learns from still pictures at 512 px.'
      : `Z-Image Turbo: the everyday text to image here, and the fastest to train (at ${toolkit ? 1024 : 512} px). The LoRA shows on the Z-Image presets.`] },
    { head: 'Time and the PC', list: [
      toolkit ? `Training takes ${durationText(minutes)} for ${n} pictures, including loading the model (${m.loadSec < 60 ? 'under a minute' : Math.round(m.loadSec / 60) + ' min'}).` : `Training takes ${durationText(minutes)} for ${n} pictures with ComfyUI's own training node (AI Toolkit is not set up).`,
      'ComfyUI cannot make pictures or video while it trains (one GPU): queue it for a time you are not generating, e.g. overnight.',
    ] },
  ];
  const warnings = [];
  if (pictures > 0 && pictures < t.min) warnings.push(`Only ${pictures} picture${pictures === 1 ? '' : 's'}: ${t.min} is the least for a ${style ? 'style' : 'character / object'} LoRA, ${t.good[0]}-${t.good[1]} is better.`);
  else if (pictures > 0 && pictures < t.good[0]) warnings.push(`${pictures} pictures will work, but ${t.good[0]}-${t.good[1]} usually gives a more flexible LoRA.`);
  const dup = nearDuplicates(hashes);
  if (dup.length) warnings.push(`${dup.length} picture${dup.length === 1 ? ' looks' : 's look'} almost the same as another one (picture ${dup.map((i) => i + 1).join(', ')}). Near copies teach it to repeat that one shot: swap them for different angles or scenes.`);
  return { sections, warnings };
}

/** Simple sample prompts from the trigger word (used when Claude is off; editable). */
export function samplePromptTemplates(trigger, kind = 'character', classWord = '', about = '') {
  const base = String(trigger || 'subject').trim() || 'subject';
  if (about === 'place') return [`the ${base} place, a wide view at midday`, `the ${base} place, seen from ground level, at night`, `the ${base} place in heavy rain`];
  if (about === 'concept') return [`an old man in a street, doing the ${base} pose or effect`, `a dog in a park, doing the ${base} pose or effect`, `a robot in a workshop, doing the ${base} pose or effect`];
  const t = kind === 'style' ? base : `${base} ${cleanClassWord(classWord)}`.trim();
  return kind === 'style'
    ? [`a city street at dusk, in ${t} style`, `a portrait of an old fisherman, in ${t} style`, `a bowl of fruit on a table, in ${t} style`]
    : [`${t}, portrait`, `${t}, full body`, `${t} in a forest, side view`];
}

/** Sample prompts from the phone: 1-6 non-empty lines, 300 characters each. */
export const cleanPrompts = (list) => (Array.isArray(list) ? list : []).map((p) => String(p ?? '').trim().slice(0, 300)).filter(Boolean).slice(0, 6);

/**
 * Seconds a run spends making preview pictures. Estimates, not measured yet (README):
 * Z-Image Turbo 8 steps at 1024 about 4 s a picture; Wan 2.2 14B one frame, 20 steps
 * on both models at 512, about 45 s. -> { seconds, rounds }
 */
export const SAMPLE_SECONDS = { zimage: 4, wan22: 45, flux3: 180 }; // flux3: ~3 min a picture, measured 2026-12-17 on the 5080
/** Klein only (measured 2026-12-17): each round of previews first reloads the model + text encoder (the first two took ~20 min; 5 min a round is a low estimate). */
export const PREVIEW_ROUND_SECONDS = { flux3: 300 };
/** Klein only: with previews on, VRAM sat at ~15 GB and steps ran ~3.3x slower (about 10 s instead of 3 s). */
export const PREVIEW_SLOWDOWN = { flux3: 3.3 };

export function sampleCost(family, settings, prompts = 3) {
  const every = Number(settings?.sampleEvery) || 0, steps = Number(settings?.steps) || 0;
  // Batch 43: no preview prompts = no previews (server/trainer.js turns sampling off), so nothing to count
  const n = Math.max(0, Math.floor(Number(prompts) || 0));
  if (!every || !steps || !n) return { seconds: 0, rounds: 0 };
  const rounds = Math.floor(steps / every) + 1; // AI Toolkit also samples at the start and the end
  return { seconds: rounds * (n * (SAMPLE_SECONDS[family] || 30) + (PREVIEW_ROUND_SECONDS[family] || 0)), rounds };
}

/** Minutes for a whole job: training (by resolution) + previews. */
export function jobMinutes(family, settings, prompts = 3) {
  const m = TRAINABLE[family];
  if (!m) return 0;
  const px = Number(settings?.resolution) || m.px;
  const perStep = (m.secPerStep || 4) * (px / m.px) ** 2; // the step time grows with the picture area
  const slow = Number(settings?.sampleEvery) > 0 && Number(prompts) > 0 && PREVIEW_SLOWDOWN[family] ? PREVIEW_SLOWDOWN[family] : 1; // Batch 43: no prompts, no previews
  const sec = perStep * slow * (Number(settings?.steps) || 0) + (m.loadSec || 180) + sampleCost(family, settings, prompts).seconds;
  return Math.max(5, Math.round(sec / 300) * 5);
}

const STEP_FILE = /^(.*)_step(\d+)$/;

/**
 * A LoRA file in ComfyUI's list -> its parts. Checkpoints the app copies are named
 * <slug>_step<N>[_high_noise|_low_noise].safetensors.
 * -> { file, dir, base (no step, no half), step|null, half: 'high'|'low'|null }
 */
export function parseLoraFile(file) {
  const f = String(file || '').replace(/\\/g, '/');
  const parts = f.split('/');
  const nameExt = parts.pop();
  let name = nameExt.replace(/\.(safetensors|pt|ckpt|bin)$/i, '');
  let half = null;
  const hm = /_(high|low)_noise$/i.exec(name);
  if (hm) { half = hm[1].toLowerCase(); name = name.slice(0, -hm[0].length); }
  const sm = STEP_FILE.exec(name);
  return { file: f, dir: parts.join('/'), base: sm ? sm[1] : name, step: sm ? Number(sm[2]) : null, half };
}

/** Where a checkpoint goes: loras/concept/<family>/<slug>_step<N>[_high_noise].safetensors */
export const checkpointRel = (family, slug, step, half = null) => `loras/concept/${family}/${slug}_step${step}${half ? `_${half}_noise` : ''}.safetensors`;

/**
 * ComfyUI's LoRA list -> the Library: one entry per LoRA (a Wan pair once, its
 * checkpoints under it), helpers (Lightning etc.) left out.
 * -> [{ key, name, slug, family, mine, files, pair, checkpoints: [{ step, files }] }]
 */
export function groupLoras(list) {
  const byKey = new Map();
  for (const file of (Array.isArray(list) ? list : []).filter((f) => typeof f === 'string')) {
    if (isHelper(file)) continue;
    const p = parseLoraFile(file);
    const key = `${p.dir ? `${p.dir}/` : ''}${p.base}`;
    let e = byKey.get(key);
    if (!e) {
      e = { key, name: p.base.replace(/_+/g, ' ').trim() || p.base, slug: p.base, family: loraFamily(file), mine: /(^|\/)concept\//i.test(p.file), files: [], pair: false, checkpoints: [] };
      byKey.set(key, e);
    }
    if (p.step === null) { e.files.push(p.file); if (p.half) e.pair = true; }
    else {
      let c = e.checkpoints.find((x) => x.step === p.step);
      if (!c) { c = { step: p.step, files: [] }; e.checkpoints.push(c); }
      c.files.push(p.file);
    }
  }
  const out = [...byKey.values()];
  for (const e of out) { e.files.sort(); e.checkpoints.sort((a, b) => a.step - b.step); for (const c of e.checkpoints) c.files.sort(); }
  return out.sort((a, b) => Number(b.mine) - Number(a.mine) || a.name.localeCompare(b.name));
}

/** "18 MB", "1.2 GB" */
export const fmtSize = (bytes) => { const n = Number(bytes) || 0; return n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`; };

// ---- Library tidy-up (batch 45): groups, search, favorites, display names, folded older versions ----
/** The catalog key of a LoRA file ("loras/x/My_File_high_noise.safetensors" -> "my_file"). */
export const infoKey = (file) => String(file || '').replace(/\\/g, '/').split('/').pop().replace(/\.(safetensors|pt|ckpt|bin)$/i, '').replace(/_(high|low)_noise$/i, '').toLowerCase();

/** Short plain names for the LoRAs the app knows (what each one does), by infoKey. Batch 45. */
export const LORA_NAMES = {
  'zimage_flow_dpo_lighting': 'Lighting Fix',
  'zimage_lenovo_ultrareal': 'Phone Snapshot Look',
  'qwen-image-edit-2511-pbr-v2': 'Remove Lighting',
  'qwen-image-edit-2511-multiple-angles-lora': 'Camera Angles',
  'anything2real_2601_a_final_patched': 'Render to Photo',
  'ultratex_flux2_klein_9b_albedo_lora_bf16': 'Albedo (UltraTex)',
  'ultratex_flux2_klein_9b_metallic_roughness_lora_bf16': 'Metal/Rough (UltraTex)',
  'ltx-2-19b-lora-camera-control-dolly-in': 'Dolly In',
};

/** Display name: the one the user typed, else the short name above, else the file name without the noise words (lora, bf16...). */
export function displayName(e) {
  const own = String(e?.prefs?.label || '').trim();
  if (own) return own;
  const k = infoKey(e?.files?.[0] || e?.file || '');
  if (Object.hasOwn(LORA_NAMES, k)) return LORA_NAMES[k];
  const clean = String(e?.name || '').replace(/(^|\s)(lora|bf16|fp16|fp8|safetensors)(?=\s|$)/gi, ' ').replace(/\s+/g, ' ').trim();
  return clean || String(e?.name || '');
}

/**
 * lora-24: the name of a LoRA file in the picker and on its chip: the same one the Library shows. prefs: Library key -> { label }.
 * A step checkpoint shares its LoRA's typed name, so it says which step it is.
 */
export function pickerName(file, prefs = {}) {
  const p = parseLoraFile(file), key = `${p.dir ? `${p.dir}/` : ''}${p.base}`, own = Object.hasOwn(prefs, key) ? prefs[key] : null;
  const name = displayName({ files: [file], name: loraName(file), prefs: own });
  return own?.label && p.step !== null ? `${name} (step ${p.step})` : name;
}

/** A small type label: what the LoRA is for. From what the app knows, else from the name. '' when unsure. */
export function loraType(e) {
  const k = e?.meta?.kind;
  if (k === 'style') return 'Style';
  if (k === 'character') return 'Character';
  const n = String(e?.name || '').toLowerCase();
  if (/pbr|albedo|metallic|roughness|material|texture|normal map|seamless/.test(n)) return 'Material';
  if (/angle|camera|dolly|pan\b|zoom|orbit/.test(n)) return 'Camera';
  if (/light/.test(n)) return 'Lighting';
  if (/real|photo|snapshot|style|logo|anime|ultra/.test(n)) return 'Style';
  return '';
}

/**
 * Fold older versions: LoRAs trained in the app with the same model and trigger word are tries at the same
 * thing; the newest one stays and the others hang under it. Nothing in the queue is folded.
 * -> [{ ...newest, older: [entries, newest first] }, ...others with older: []]
 */
export function foldOlder(list) {
  const groups = new Map();
  const out = [];
  for (const e of list) {
    const t = e.mine && e.trigger && !e.training ? `${e.family}|${String(e.trigger).toLowerCase()}` : null;
    if (!t) { out.push({ ...e, older: [] }); continue; }
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(e);
  }
  for (const g of groups.values()) {
    g.sort((a, b) => (b.date || 0) - (a.date || 0));
    out.push({ ...g[0], older: g.slice(1) });
  }
  return out;
}

/** Search + chip. chip: 'all' | 'fav' | 'mine' | 'other' (model unknown) | a family key. Search: name, trigger, model, type, note. */
export function filterLibrary(list, { q = '', chip = 'all' } = {}) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  return (Array.isArray(list) ? list : []).filter((e) => {
    if (chip === 'fav' && !e.prefs?.fav) return false;
    if (chip === 'mine' && !e.mine) return false;
        if (chip !== 'all' && chip !== 'fav' && chip !== 'mine' && e.family !== chip) return false;
    if (!words.length) return true;
    const hay = [displayName(e), e.name, e.trigger, e.familyName || FAMILIES[e.family], loraType(e), e.prefs?.note].filter(Boolean).join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/**
 * The Library's sections, in order: Favorites (only when nothing narrows the list), one per model
 * (the order of FAMILIES), then "Other" (model unknown). Each: { id, title, items }.
 */
export function sections(list, { showFavs = true } = {}) {
  const out = [];
  let rest = list;
  if (showFavs) {
    const fav = list.filter((e) => e.prefs?.fav);
    if (fav.length) { out.push({ id: 'fav', title: 'Favorites', items: fav }); rest = list.filter((e) => !e.prefs?.fav); }
  }
  for (const [fam, title] of Object.entries(FAMILIES)) {
    if (fam === 'other') continue;
    const items = rest.filter((e) => e.family === fam);
    if (items.length) out.push({ id: fam, title, items });
  }
  const look = rest.filter((e) => e.family === 'other' || !FAMILIES[e.family]);
  if (look.length) out.push({ id: 'other', title: 'Other', items: look });
  return out;
}
