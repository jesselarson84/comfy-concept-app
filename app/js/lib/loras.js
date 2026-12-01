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
  zimage: 'Z-Image', flux1: 'FLUX.1', flux2: 'FLUX.2', qwen: 'Qwen-Image', 'qwen-edit': 'Qwen Image Edit',
  wan22: 'Wan 2.2', hunyuan15: 'HunyuanVideo 1.5', other: 'Other',
};

/** The presets' own speed-up LoRAs: never offered in the picker. */
const HELPERS = /lightning|lightx2v|turbo|hyper[-_ ]?sd|lcm/i;

/**
 * Which model a LoRA is for, from its path. LoRAs trained in the app are saved as
 * concept/<family>/<name>.safetensors, so their folder says it; others go by name.
 */
export function loraFamily(file) {
  const f = String(file || '').replace(/\\/g, '/').toLowerCase();
  const m = /(?:^|\/)concept\/([a-z0-9-]+)\//.exec(f);
  if (m && FAMILIES[m[1]]) return m[1];
  if (/z[-_ ]?image|zimage/.test(f)) return 'zimage';
  if (/qwen[-_ ]?image[-_ ]?edit|qwen[-_ ]?edit/.test(f)) return 'qwen-edit';
  if (/qwen/.test(f)) return 'qwen';
  if (/wan[-_ ]?2|wan22|\bwan\b/.test(f)) return 'wan22';
  if (/hunyuan[-_ ]?video|hyvideo|hunyuan/.test(f)) return 'hunyuan15';
  if (/flux[-_ .]?2|flux2|klein/.test(f)) return 'flux2';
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
    .filter((f) => !HELPERS.test(f))
    // a Wan 2.2 pair (name_high_noise + name_low_noise, as the app trains them) is one entry:
    // the high-noise file stands for both (injectLoras gives each model its half)
    .filter((f) => !(LOW.test(f) && set.has(f.replace(LOW, '_high_noise'))))
    .map((file) => ({ file, name: loraName(file), family: loraFamily(file), mine: /(^|[\\/])concept[\\/]/i.test(file) }))
    .filter((l) => l.family === family)
    .sort((a, b) => Number(b.mine) - Number(a.mine) || a.name.localeCompare(b.name));
}

/** How many installed LoRAs are for other models (the picker says so). */
export function otherCount(list, family) {
  return (Array.isArray(list) ? list : []).filter((f) => typeof f === 'string' && !HELPERS.test(f) && loraFamily(f) !== family).length;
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
  wan22: { label: 'Wan 2.2 (video)', px: 512, secPerStep: 4, loadSec: 360, toolkit: true },
};

/** "Keeper (my character)" -> "keeper-my-character" (file and folder names). */
export const slugify = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'lora';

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
