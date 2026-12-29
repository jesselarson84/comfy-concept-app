// legacy-presets.js - the retired "App presets" and where they went.
// -----------------------------------------------------------------------------
// Before batch 1 the picker had two built-in folder presets: "Fast concept"
// (workflows/fast-concept.json, FLUX.2 klein txt2img) and "From reference
// image" (workflows/from-reference-image.json, klein img2img). They are gone;
// the same model now runs as the AI Workflow presets "FLUX.2 Klein 4B Text to
// Image" and "FLUX.2 Klein 4B Image Edit".
//
// Saved state still says "fast-concept" / "from-reference-image": the
// localStorage preset choice, history entries (workflow + reference
// {node: image}), chat images (preset). Nothing on disk is rewritten: every
// reader maps the old id when it reads it (migration on read), so old history,
// chats and settings keep working and the files stay exactly as they were.
// Shared by the browser and the server (no DOM, no Node APIs).
// -----------------------------------------------------------------------------

// Batch 17: a fresh client (and Reset on close) opens on Z-Image Turbo.
export const DEFAULT_PRESET = 'ai:z-image-turbo';

export const LEGACY_PRESETS = Object.freeze({
  // batch 29: Klein 4B is retired too, so they go to its successors
  'fast-concept': { to: 'ai:z-image-turbo', label: 'Fast concept', toLabel: 'Z-Image Turbo Text to Image' },
  'from-reference-image': { to: 'ai:qwen-edit-2511', label: 'From reference image', toLabel: 'Qwen Image Edit 2511' },
  // batch 29: presets taken out because a better one does the same job (workflows/retired)
  'ai:klein-4b-t2i': { to: 'ai:z-image-turbo', label: 'FLUX.2 Klein 4B Text to Image', toLabel: 'Z-Image Turbo Text to Image', retired: true },
  'ai:flux1-schnell-gguf': { to: 'ai:z-image-turbo', label: 'FLUX.1 Schnell', toLabel: 'Z-Image Turbo Text to Image', retired: true },
  'ai:flux1-dev-gguf': { to: 'ai:flux3-klein-t2i', label: 'FLUX.1 Dev', toLabel: 'FLUX 3 Klein Text to Image', retired: true }, // batch 33: FLUX.2 Dev is retired too
  'ai:klein-4b-edit': { to: 'ai:qwen-edit-2511', label: 'FLUX.2 Klein 4B Image Edit', toLabel: 'Qwen Image Edit 2511', retired: true },
  'ai:qwen-edit-2509': { to: 'ai:qwen-edit-2511', label: 'Qwen Image Edit 2509', toLabel: 'Qwen Image Edit 2511', retired: true },
  'ai:klein-4b-inpaint': { to: 'ai:flux1-fill-inpaint', label: 'FLUX.2 Klein 4B Inpaint', toLabel: 'FLUX.1 Fill Inpaint', retired: true },
  'ai:wan22-5b-ti2v': { to: 'ai:wan22-14b-t2v', label: 'Wan 2.2 5B', toLabel: 'Wan 2.2 14B Text to Video', retired: true },
  'ai:seedvr2-3b-video': { to: 'ai:seedvr2-7b-video', label: 'SeedVR2 3B Video Upscale', toLabel: 'SeedVR2 7B Video Upscale', retired: true },
  'ai:realesrgan-video': { to: 'ai:seedvr2-7b-video', label: 'Real-ESRGAN Video Upscale', toLabel: 'SeedVR2 7B Video Upscale', retired: true },
  // batch 32: the five Concept Looks presets are one now (guide + model pickers); voice + sound bed is gone
  'ai:wf-concept-edges': { to: 'ai:wf-concept-looks', label: 'Concept Looks (Edges)', toLabel: 'Concept Looks', retired: true },
  'ai:wf-concept-depth': { to: 'ai:wf-concept-looks', label: 'Concept Looks (Depth)', toLabel: 'Concept Looks', retired: true },
  'ai:wf-concept-pose': { to: 'ai:wf-concept-looks', label: 'Concept Looks (Pose)', toLabel: 'Concept Looks', retired: true },
  'ai:wf-concept-flux': { to: 'ai:wf-concept-looks', label: 'Concept Looks (FLUX.1 Dev)', toLabel: 'Concept Looks', retired: true },
  'ai:wf-concept-qwen': { to: 'ai:wf-concept-looks', label: 'Concept Looks (Qwen-Image)', toLabel: 'Concept Looks', retired: true },
  'ai:wf-voice-line-sfx': { to: 'ai:tts-voxcpm2', label: 'Voice Line with Sound', toLabel: 'VoxCPM2 Text to Speech', retired: true },
  // batch 33: FLUX 3 Klein replaces FLUX.2 Dev and FLUX.1 Kontext (non-commercial model licenses);
  // VoxCPM2 replaces VibeVoice (research use only) and Chatterbox TTS (no longer updated)
  'ai:flux2-dev-t2i': { to: 'ai:flux3-klein-t2i', label: 'FLUX.2 Dev Text to Image', toLabel: 'FLUX 3 Klein Text to Image', retired: true },
  'ai:flux1-kontext': { to: 'ai:flux3-klein-edit', label: 'FLUX.1 Kontext', toLabel: 'FLUX 3 Klein Image Edit', retired: true },
  'ai:tts-vibevoice': { to: 'ai:tts-voxcpm2', label: 'VibeVoice TTS', toLabel: 'VoxCPM2 Text to Speech', retired: true },
  'ai:tts-chatterbox': { to: 'ai:tts-voxcpm2', label: 'Chatterbox TTS', toLabel: 'VoxCPM2 Text to Speech', retired: true },
  // 2026-12-07 (Workflow verification): duplicates taken out
  'ai:wf-texture-upscale': { to: 'ai:upscale-4x-model', label: 'Upscale Texture', toLabel: 'Model Upscale', retired: true },
  'ai:wf-voice-line-swap': { to: 'ai:tts-voxcpm2', label: 'Voice from Prompt', toLabel: 'VoxCPM2 Text to Speech', retired: true },
  'ai:wf-sfx-set': { to: 'ai:sa3-small-sfx', label: 'Sound FX from Prompt', toLabel: 'Stable Audio 3 SFX', retired: true },
  // 2026-12-29 (COMFY-635, 636, 637): replaced after a side-by-side test. The model files stay on the PC.
  'ai:wf-pbr-chord': { to: 'ai:wf-pbr-tatami', label: 'PBR Maps (CHORD)', toLabel: 'PBR Maps (Tatami)', retired: true },
  'ai:seedvr2-7b-image': { to: 'ai:kandinsky-sr-image', label: 'SeedVR2 7B Image Upscale', toLabel: 'Kandinsky Image Upscale', retired: true },
  'ai:ace-music-flash': { to: 'ai:minimax-music-3', label: 'ACE Music V1 Flash', toLabel: 'MiniMax Music 3', retired: true },
});

export const isLegacyPreset = (id) => typeof id === 'string' && Object.hasOwn(LEGACY_PRESETS, id);

/**
 * Old preset id -> current id; anything else is returned unchanged.
 * Batch 29: a retired preset that is still in the given list (an old live folder, the
 * tests) stays itself.
 */
export function resolvePresetId(id, workflows = null) {
  if (!isLegacyPreset(id)) return id;
  if (LEGACY_PRESETS[id].retired && Array.isArray(workflows) && workflows.some((w) => w?.id === id)) return id;
  return LEGACY_PRESETS[id].to;
}

/**
 * A label for a preset id as stored in old state ("fast-concept" or a current
 * id), using the loaded preset list when it can.
 * @param workflows  [{ id, label }] (optional)
 */
export function presetLabel(id, workflows = []) {
  if (!id || typeof id !== 'string') return '';
  const now = resolvePresetId(id, workflows);
  const w = Array.isArray(workflows) ? workflows.find((x) => x?.id === now) : null;
  if (isLegacyPreset(id)) return `${w?.label || LEGACY_PRESETS[id].toLabel} (was ${LEGACY_PRESETS[id].label})`;
  return w?.label || id;
}

/**
 * History "reference" ({ nodeId: imageName }) recorded for an old preset's
 * image slots, re-targeted to the image slots of the preset it now maps to.
 * Slots that still exist keep their node; the rest fill the free slots in
 * order. Extra references (more than the preset has slots) are dropped.
 * @param reference  { [node]: name } or anything else (ignored)
 * @param slots      [{ node }] the target preset's controls.images
 */
export function remapReference(reference, slots = []) {
  if (!reference || typeof reference !== 'object' || Array.isArray(reference)) return {};
  const nodes = (Array.isArray(slots) ? slots : []).map((s) => String(s?.node ?? '')).filter(Boolean);
  const out = {};
  const rest = [];
  for (const [node, ref] of Object.entries(reference)) {
    if (typeof ref !== 'string' || !ref) continue;
    if (nodes.includes(node) && !(node in out)) out[node] = ref; else rest.push(ref);
  }
  for (const node of nodes) { if (!rest.length) break; if (!(node in out)) out[node] = rest.shift(); }
  return out;
}

/**
 * A history entry as the client should see it: workflow mapped to the current
 * preset, the original kept in legacyWorkflow. Returns a COPY (the stored
 * entry, and so data/history.json, is never changed).
 */
export function migrateHistoryEntry(e) {
  // batch 29: retired presets are resolved by the client against its list (resolvePresetId)
  if (!e || typeof e !== 'object' || !isLegacyPreset(e.workflow) || LEGACY_PRESETS[e.workflow].retired) return e;
  return { ...e, workflow: resolvePresetId(e.workflow), legacyWorkflow: e.workflow };
}
