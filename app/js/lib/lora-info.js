// lora-info.js - batch 45: what each LoRA does (the ⓘ card on the Library, a LoRA's page and the + LoRA sheet).
// -----------------------------------------------------------------------------
// INFO is keyed by the LoRA's file name (lower case, no folders, no .safetensors, no _high_noise / _low_noise).
// A LoRA trained in the app gets its card from its own record (trigger, kind, pictures, steps). Anything else
// says "No info yet" and where to write your own note. Add an entry here whenever a LoRA goes into
// config/models.json or SETUP.md (see README, batch 45). No DOM here (tests import it).
// -----------------------------------------------------------------------------
import { FAMILIES, useLine } from './loras.js';

export const INFO = {
  'zimage_flow_dpo_lighting': {
    what: 'Makes Z-Image Turbo pictures look less flat and plastic: deeper shadows, more contrast and warmer, more realistic light. It keeps Turbo fast (8 steps).',
    use: 'Any Z-Image Turbo picture that comes out washed out or flat, people and rooms especially.',
    how: 'Pick it under + LoRA. Start at strength 0.7; lower it if the light gets too dramatic.',
    works: 'Z-Image Turbo (text to image). No preset adds it for you.',
    licence: 'Apache 2.0',
    source: ['Turbo Flow DPO on Hugging Face', 'https://huggingface.co/F16/z-image-turbo-flow-dpo'],
  },
  'zimage_lenovo_ultrareal': {
    what: 'Gives Z-Image Turbo pictures a candid phone-photo look instead of a polished render: natural skin, small flaws, everyday light.',
    use: 'Pictures that should look like a real snapshot (people, rooms, street scenes).',
    how: 'Pick it under + LoRA, strength 0.7 to 1.0. Put its trigger word l3n0v0 in the prompt.',
    works: 'Z-Image Turbo (text to image). No preset adds it for you.',
    licence: 'Commercial use of the pictures is allowed (Civitai terms)',
    source: ['Lenovo UltraReal on Civitai', 'https://civitai.com/models/1662740'],
  },
  'qwen-image-edit-2511-pbr-v2': {
    what: 'Takes a photo of a surface and gives it back with the lighting and shadows taken out, so you get a flat, even texture.',
    use: 'Making a texture from a photo that has shadows or a lit side.',
    how: 'You do not pick it: the Remove Lighting preset adds it by itself.',
    works: 'Qwen Image Edit 2511, in the Remove Lighting preset.',
    licence: 'Apache 2.0',
    source: ['PBR LoRA v2 on Hugging Face', 'https://huggingface.co/Mike0021/qwen-image-edit-2511-pbr-lora'],
  },
  'qwen-image-edit-2511-multiple-angles-lora': {
    what: 'Shows the same picture from a new camera position: turned left or right, from above or below, closer or wider.',
    use: 'Seeing a character, product or room from another side while it stays the same thing.',
    how: 'You do not pick it: the Camera Angles preset adds it by itself.',
    works: 'Qwen Image Edit 2511, in the Camera Angles preset.',
    licence: 'Apache 2.0',
    source: ['Multiple Angles LoRA by fal', 'https://huggingface.co/fal/Qwen-Image-Edit-2511-Multiple-Angles-LoRA'],
  },
  'anything2real_2601_a_final_patched': {
    what: 'Turns an illustration, 3D render or concept picture into a realistic photograph while keeping its layout.',
    use: 'Making a render or drawing look like a real photo.',
    how: 'You do not pick it: the Render to Photo preset adds it by itself.',
    works: 'Qwen Image Edit 2511, in the Render to Photo preset.',
    licence: 'Apache 2.0',
    source: ['Anything2Real on Hugging Face', 'https://huggingface.co/lrzjason/Anything2Real'],
  },
  'ultratex_flux2_klein_9b_albedo_lora_bf16': {
    what: 'Paints the colour (albedo) texture for a 3D model.',
    use: 'Texturing a model with Texture a Model.',
    how: 'You do not pick it: the Texture a Model preset adds it by itself.',
    works: 'FLUX.2 Klein 9B, in the Texture a Model preset.',
    licence: 'FLUX Non-Commercial: personal use only, not for client work',
    source: ['UltraTex on Hugging Face', 'https://huggingface.co/Comfy-Org/UltraTex'],
  },
  'ultratex_flux2_klein_9b_metallic_roughness_lora_bf16': {
    what: 'Paints the metal and roughness maps for a 3D model, the second pass after the colour texture.',
    use: 'Texturing a model with Texture a Model.',
    how: 'You do not pick it: the Texture a Model preset adds it by itself.',
    works: 'FLUX.2 Klein 9B, in the Texture a Model preset.',
    licence: 'FLUX Non-Commercial: personal use only, not for client work',
    source: ['UltraTex on Hugging Face', 'https://huggingface.co/Comfy-Org/UltraTex'],
  },
  'ltx-2-19b-lora-camera-control-dolly-in': {
    what: 'Makes the camera push slowly forward into the scene (a dolly-in) in an LTX video.',
    use: 'A slow, cinematic move toward the subject.',
    how: 'Pick it under + LoRA on an LTX-2.5 preset. It moves the camera for the whole clip.',
    works: 'LTX-2.5 text and image to video. No preset adds it for you.',
    licence: 'LTX-2 Community License',
    source: ['Camera Control Dolly In by Lightricks', 'https://huggingface.co/Lightricks/LTX-2-19b-LoRA-Camera-Control-Dolly-In'],
  },
};

/** The catalog key of a LoRA file ("loras/x/My_File_high_noise.safetensors" -> "my_file"). */
export const infoKey = (file) => String(file || '').replace(/\\/g, '/').split('/').pop().replace(/\.(safetensors|pt|ckpt|bin)$/i, '').replace(/_(high|low)_noise$/i, '').toLowerCase();

const day = (t) => (t ? new Date(t).toLocaleDateString('en', { month: 'short', day: 'numeric', year: 'numeric' }) : null);

/**
 * The card for one LoRA. e: a Library entry ({ files, family, mine, trigger, meta, prefs, date }) or just { file, family, mine }.
 * -> { known: boolean, sections: [{ head, text?, link?: [label, url] }] }
 */
export function loraInfo(e) {
  const file = e?.files?.[0] || e?.file || e?.name || '';
  const model = FAMILIES[e?.family] || 'a model the app does not know';
  const hit = Object.hasOwn(INFO, infoKey(file)) ? INFO[infoKey(file)] : null;
  const note = e?.prefs?.note ? { head: 'Your note', text: e.prefs.note } : null;
  if (hit) {
    return { known: true, sections: [
      { head: 'What it does', text: hit.what }, { head: 'Use it for', text: hit.use }, { head: 'How to use it', text: hit.how },
      { head: 'Works with', text: hit.works }, { head: 'Licence', text: hit.licence }, { head: 'Source', link: hit.source }, note,
    ].filter(Boolean) };
  }
  if (e?.mine) {
    const m = e.meta || {}, s = m.settings || {};
    const kind = m.kind === 'style' ? 'a style' : m.kind === 'character' ? 'a character or object' : 'a subject';
    const trained = [m.captions ? `${m.captions} pictures` : null, (s.steps || m.steps) ? `${s.steps || m.steps} steps` : null, day(e.date)].filter(Boolean).join(', ');
    return { known: true, sections: [
      { head: 'What it does', text: `A LoRA you trained in the app. It teaches ${model} ${kind}.` },
      e.trigger ? { head: 'How to use it', text: `Put the trigger word "${e.trigger}" in the prompt. ${m.kind ? useLine(e.trigger, m.classWord, m.kind) : ''}`.trim() } : { head: 'How to use it', text: 'Its trigger word is not recorded.' },
      { head: 'Works with', text: `${model} presets that take LoRAs (the + LoRA button).` },
      trained ? { head: 'Trained with', text: trained } : null, note,
    ].filter(Boolean) };
  }
  return { known: false, sections: [
    { head: 'What it does', text: 'No info yet. This LoRA was not added by the app, so it does not know what it is for.' },
    { head: 'Works with', text: e?.family && e.family !== 'other' ? `${model} (guessed from its name).` : 'Model unknown.' },
    note || { head: 'Your note', text: 'Open the LoRA and write what it does in the Note field.' },
  ] };
}
