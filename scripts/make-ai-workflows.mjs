// make-ai-workflows.mjs - writes the AI Workflows presets (workflows/ai/wf-*.json,
// kind "workflow", from the Comfy UI Ideas doc). The JSON files are what the app
// and the tests read; this script is how they are made, so change the graphs here
// and re-run it (hand edits to wf-*.json are overwritten), then
// node scripts/sync-comfy-menu.mjs for ComfyUI's menus.
//   node scripts/make-ai-workflows.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const REPO = process.argv[2] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(REPO, 'workflows/ai');
// batch 29: presets taken out of the app live on in workflows/retired (e.g. Wan 2.2 5B, the base of Flipbook Sheet)
const read = (f) => { const p = path.join(OUT, f); return JSON.parse(fs.readFileSync(fs.existsSync(p) ? p : path.join(REPO, 'workflows/retired', f), 'utf8')); };

/** Tiny graph builder: n(class, inputs, title) -> id; L(id, slot) -> link. */
function graph() {
  const g = {}; let i = 0;
  const n = (class_type, inputs, title) => { const id = String(++i); g[id] = { inputs, class_type, _meta: { title: title || class_type } }; return id; };
  return { g, n };
}
const L = (id, slot = 0) => [String(id), slot];

// Even out large-scale brightness (Grunge Map): a wrap-around blur over a quarter of the frame finds the big
// light and dark patches, and their difference from the overall average is taken away. Fine detail stays.
const FLATTEN_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_image0;
in vec2 v_texCoord;
layout(location = 0) out vec4 fragColor0;
void main() {
  vec3 lo = vec3(0.0), mean = vec3(0.0);
  for (int y = -8; y <= 8; y++) for (int x = -8; x <= 8; x++)
    lo += texture(u_image0, fract(v_texCoord + vec2(float(x), float(y)) * 0.0156)).rgb;
  lo /= 289.0;
  for (int y = 0; y < 12; y++) for (int x = 0; x < 12; x++)
    mean += texture(u_image0, (vec2(float(x), float(y)) + 0.5) / 12.0).rgb;
  mean /= 144.0;
  vec3 c = texture(u_image0, v_texCoord).rgb;
  fragColor0 = vec4(clamp(c - (lo - mean), 0.0, 1.0), 1.0);
}
`;

// PBR Maps: is the minority tone of the height detail light (light mortar, grout) or dark (crevices)?
// Skewness over a 64 x 64 grid of samples: 1 = light gaps (flip the height), 0 = dark gaps.
const GAP_TONE_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_image0;
in vec2 v_texCoord;
layout(location = 0) out vec4 fragColor0;
void main() {
  float m2 = 0.0, m3 = 0.0;
  for (int y = 0; y < 64; y++) for (int x = 0; x < 64; x++) {
    float d = texture(u_image0, (vec2(float(x), float(y)) + 0.5) / 64.0).r - 0.5;
    m2 += d * d; m3 += d * d * d;
  }
  m2 /= 4096.0; m3 /= 4096.0;
  float skew = m3 / max(pow(m2, 1.5), 1e-6);
  fragColor0 = vec4(vec3(skew > 0.0 ? 1.0 : 0.0), 1.0);
}
`;
// PBR Maps: height up the right way. u_int0: 0 auto (from the 1 x 1 gap tone), 1 lighter is up, 2 darker is up.
const RAISED_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_image0;
uniform sampler2D u_image1;
uniform int u_int0;
in vec2 v_texCoord;
layout(location = 0) out vec4 fragColor0;
void main() {
  vec3 c = texture(u_image0, v_texCoord).rgb;
  bool flip = u_int0 == 2 || (u_int0 == 0 && texture(u_image1, vec2(0.5)).r > 0.5);
  fragColor0 = vec4(flip ? 1.0 - c : c, 1.0);
}
`;
// PBR Maps: unit-length normal from the x slope (u_image0) and y slope (u_image1), both 0.5 = flat.
const NORMALIZE_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_image0;
uniform sampler2D u_image1;
in vec2 v_texCoord;
layout(location = 0) out vec4 fragColor0;
void main() {
  vec3 nrm = normalize(vec3(texture(u_image0, v_texCoord).r * 2.0 - 1.0, texture(u_image1, v_texCoord).r * 2.0 - 1.0, 1.0));
  fragColor0 = vec4(nrm * 0.5 + 0.5, 1.0);
}
`;

// Blur that carries on at the other side of the picture (ComfyUI's Blur mirrors at the edges, which left a
// seam in every map of a tiling texture). One direction per pass (u_int1: 0 across, 1 down), the same
// weights as Blur: distance as a share of the radius (u_int0), sigma u_float0.
const WRAP_BLUR_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_image0;
uniform int u_int0;
uniform int u_int1;
uniform float u_float0;
layout(location = 0) out vec4 fragColor0;
void main() {
  ivec2 size = textureSize(u_image0, 0), at = ivec2(gl_FragCoord.xy);
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int i = -u_int0; i <= u_int0; i++) {
    float d = float(i) / float(u_int0) / u_float0, w = exp(-0.5 * d * d);
    ivec2 p = at + (u_int1 == 0 ? ivec2(i, 0) : ivec2(0, i));
    sum += w * texelFetch(u_image0, ((p % size) + size) % size, 0).rgb;
    total += w;
  }
  fragColor0 = vec4(sum / total, 1.0);
}
`;
function wrapBlur(n, image, radius, sigma, title) {
  const pass = (img, axis, t) => n('GLSLShader', { fragment_shader: WRAP_BLUR_SHADER, size_mode: 'from_input', 'images.image0': img, 'floats.u_float0': sigma, 'ints.u_int0': radius, 'ints.u_int1': axis }, `${title}: ${t}`);
  return n('SplitImageWithAlpha', { image: L(pass(L(pass(image, 0, 'blur across')), 1, 'blur down')) }, title);
}

// Core GLSL Shader node; it always returns RGBA, so the alpha channel is split off (outputs stay RGB)
function glsl(n, shader, image, title) {
  const sh = n('GLSLShader', { fragment_shader: shader, size_mode: 'from_input', 'images.image0': image }, title);
  return n('SplitImageWithAlpha', { image: L(sh) }, title + ': RGB');
}

// Black background clamp (Flipbook): the background colour is the darkest of eight samples near the
// frame edges (the effect sits in the middle); it is subtracted and the rest stretched back to full range.
const BLACK_BG_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_image0;
in vec2 v_texCoord;
layout(location = 0) out vec4 fragColor0;
const vec2 EDGE[8] = vec2[8](vec2(0.03, 0.03), vec2(0.5, 0.03), vec2(0.97, 0.03), vec2(0.97, 0.5),
                             vec2(0.97, 0.97), vec2(0.5, 0.97), vec2(0.03, 0.97), vec2(0.03, 0.5));
void main() {
  vec3 bg = vec3(1.0);
  for (int i = 0; i < 8; i++) bg = min(bg, texture(u_image0, EDGE[i]).rgb);
  bg = min(bg + 0.02, vec3(0.4));
  vec3 c = texture(u_image0, v_texCoord).rgb;
  fragColor0 = vec4(clamp((c - bg) / (1.0 - bg), 0.0, 1.0), 1.0);
}
`;
const math = (n, expr, vals, title) => n('ComfyMathExpression', { expression: expr, ...Object.fromEntries(Object.entries(vals).map(([k, v]) => [`values.${k}`, v])) }, title || `= ${expr}`);
const INT = 1; // ComfyMathExpression outputs: FLOAT, INT, BOOL

/**
 * Batch 27: the Tiling setting (Both / Horizontal only / Vertical only, and Off where
 * the preset has one). The value itself goes into an unconnected text node; each
 * choice sets the seam step's two on/off values (and the preset's own tile switch).
 */
function tilingParam(n, { dirs = [], wraps = [], off = null } = {}) {
  const choice = n('PrimitiveString', { value: 'both' }, 'Tiling choice');
  const set = (dir, x, y, tile) => [
    ...dirs.map((d) => ({ node: d, input: 'direction', value: dir })),
    ...wraps.map((d) => ({ node: d, input: 'direction', value: tile ? dir : 'off' })),
    ...(off ? [{ node: off, input: 'switch', value: tile }] : []),
  ];
  const options = [...(off ? ['off'] : []), 'both', 'x', 'y'];
  return {
    node: choice, input: 'value', type: 'enum', options, default: 'both', label: 'Tiling', control: 'seg',
    labels: { off: 'Off', both: 'Both', x: 'Horizontal', y: 'Vertical' }, span2: true,
    set: { ...(off ? { off: set('both', false, false, false) } : {}), both: set('both', true, true, true), x: set('x', true, false, true), y: set('y', false, true, true) },
    info: `Which way the result repeats without a visible seam. Both: left-right and top-bottom (a normal tiling texture). Horizontal: left-right only, e.g. a trim or border strip. Vertical: top-bottom only.${off ? ' Off: the cleaned-up picture as it is.' : ''}`,
  };
}

/**
 * Batch 28: make it tile by redrawing the whole picture with a model that cannot see edges.
 * Patching the joins (batch 27) always left something: a band that was a little darker,
 * grimier or more cracked than the rest. Here Z-Image redraws the whole texture from the
 * picture (img2img, Redraw strength 0.7) through "Seamless Model (wrap-around)" (our node in
 * ComfyUI-AIWorkflowMenu/seamless.py): on every step the picture is rolled by a random amount,
 * so no spot is ever at an edge and the result continues across all of them, with the same
 * colour and detail everywhere. "VAE Decode (Seamless)" decodes it with wrapped-around edges.
 * Tested on the tile photo: no lines, no darker bands, tiles in a clean running bond.
 */
function seamlessRedraw(n, img, o) {
  const enc = n('VAEEncode', { pixels: img, vae: o.vae }, 'Seamless: encode');
  const sm = n('ConceptSeamlessModel', { model: o.model, direction: 'both', seed: 0 }, 'Seamless: wrap-around model');
  const ks = n('KSampler', { seed: 0, steps: 8, cfg: 1, sampler_name: 'res_multistep', scheduler: 'simple', denoise: o.denoise ?? 0.6, model: L(sm), positive: o.positive, negative: o.negative, latent_image: L(enc) }, 'Seamless: redraw');
  const dec = n('ConceptVAEDecodeSeamless', { samples: L(ks), vae: o.vae, direction: 'both', wrap: 8 }, 'Seamless: decode (wrapped edges)');
  return { out: dec, ks, sm, dec };
}
// Batch 32: Blend is the default seam fix. Tested on a grey patchwork carpet photo: the AI redraw
// turned it into coloured gravel at every strength (0.7 to 0.2), with or without a description;
// Blend kept the carpet and tiled.
const SEAMLESS_WORDS = 'seamless tiling texture, detailed photographic surface with natural variation, the same material and pattern everywhere, soft even light, no borders, no objects, no text';
const strengthParam = (ks, extra = {}) => ({ node: ks, input: 'denoise', type: 'number', min: 0.4, max: 0.85, step: 0.05, default: 0.7, label: 'Redraw strength', control: 'slider', info: 'How much of the texture is redrawn so it tiles. 0.7 (tested on a tile photo) tiles cleanly and keeps the look of the original; lower stays closer to the original (the edges may tile less cleanly); higher redraws more freely.', ...extra });

/**
 * Batch 27: "Even out lighting" before the seam step. A photo that is lighter at one
 * side than the other cannot tile: after the shift the light and dark sides meet,
 * and a narrow repainted band cannot bridge that (tested: the tile photo kept a
 * hard light/dark step). Removes the large-scale light only: L = the picture
 * shrunk to 6 x 6 and stretched back; out = picture - L + 0.5 (ImageBlend with the
 * inverted L, then NormalizeImages), then Transfer Color gives it the original's
 * colours and contrast back. Small detail (grain, grout, chips) is untouched.
 * A lazy switch: off = the picture as it was.
 */
function evenLight(n, img, tag = 'Even out lighting') {
  const sz = n('GetImageSize', { image: img }, `${tag}: size`);
  const w = math(n, 'a', { a: L(sz, 0) }, `${tag}: width`);
  const h = math(n, 'a', { a: L(sz, 1) }, `${tag}: height`);
  const tiny = n('ImageScale', { image: img, upscale_method: 'area', width: 6, height: 6, crop: 'disabled' }, `${tag}: shrink to 6 x 6 (the large-scale light)`);
  const low = n('ImageScale', { image: L(tiny), upscale_method: 'bilinear', width: L(w, INT), height: L(h, INT), crop: 'disabled' }, `${tag}: stretch back`);
  const half = n('ImageBlend', { image1: img, image2: L(n('ImageInvert', { image: L(low) }, `${tag}: invert`)), blend_factor: 0.5, blend_mode: 'normal' }, `${tag}: (picture + 1 - light) / 2`);
  const flat = n('NormalizeImages', { images: L(half), mean: 0.25, std: 0.5 }, `${tag}: picture - light + 0.5`);
  const back = n('ColorTransfer', { image_target: L(flat), image_ref: img, method: 'reinhard_lab', source_stats: 'per_frame', strength: 1 }, `${tag}: original colours back`);
  const sw = n('ComfySwitchNode', { switch: true, on_false: img, on_true: L(back) }, `${tag} (on / off)`);
  return sw;
}

/** Z-Image Turbo model / text encoder / vae nodes. */
function zimage(n, promptTitle = 'Prompt #prompt', promptText = '') {
  const unet = n('UNETLoader', { unet_name: 'z_image_turbo_bf16.safetensors', weight_dtype: 'default' }, 'Load Diffusion Model');
  const clip = n('CLIPLoader', { clip_name: 'qwen_3_4b.safetensors', type: 'lumina2', device: 'default' }, 'Load CLIP');
  const vae = n('VAELoader', { vae_name: 'ae.safetensors' }, 'Load VAE');
  const ms = n('ModelSamplingAuraFlow', { shift: 3, sampling: 'flow', model: L(unet) }, 'ModelSamplingAuraFlow');
  const pos = n('CLIPTextEncode', { text: promptText, clip: L(clip) }, promptTitle);
  const neg = n('ConditioningZeroOut', { conditioning: L(pos) }, 'Conditioning Zero Out');
  return { unet, clip, vae, ms, pos, neg };
}

const LITE = 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-lite-2602-8steps.safetensors';
const FULL = 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors';
const UPSCALERS = { options: ['4x-UltraSharp.safetensors', '4x-ClearRealityV1.safetensors', '4x_NMKD-Siax_200k.pth', '4x_foolhardy_Remacri.pth', 'RealESRGAN_x4plus.safetensors'], labels: { '4x-UltraSharp.safetensors': 'UltraSharp', '4x-ClearRealityV1.safetensors': 'ClearReality', '4x_NMKD-Siax_200k.pth': 'NMKD-Siax', '4x_foolhardy_Remacri.pth': 'Remacri', 'RealESRGAN_x4plus.safetensors': 'RealESRGAN x4plus' } };
const files = {};

// ---- Image / Model Upscale (2026-12-07: 4x Model Upscale and Upscale Texture merged) ----
// One upscale with one Output size: 2x / 4x of the input, or 1K / 2K / 4K on the long
// side. The model always enlarges 4x; 2x halves that, 1K-4K fit the long side. The
// size setting flips one switch (scale or fit); "pruneSwitches" drops the unused branch.
{
  const { g, n } = graph();
  const img = n('LoadImage', { image: 'example.png' }, 'Picture to upscale #image');
  const um = n('UpscaleModelLoader', { model_name: '4x-UltraSharp.safetensors' }, 'Load Upscale Model');
  const up = n('ImageUpscaleWithModel', { upscale_model: L(um), image: L(img) }, 'Upscale 4x (model)');
  const by = n('ImageScaleBy', { upscale_method: 'lanczos', scale_by: 1, image: L(up) }, '2x / 4x');
  const fit = n('ResizeImagesByLongerEdge', { images: L(up), longer_edge: 2048 }, 'Fit to 1K / 2K / 4K');
  const pick = n('ComfySwitchNode', { switch: false, on_false: L(by), on_true: L(fit) }, 'Scale or fit');
  const sizeSet = n('PrimitiveString', { value: '4x' }, 'Output size (setting)');
  n('SaveImage', { filename_prefix: 'concept-app/upscale', images: L(pick) }, 'Save Image');
  const scale = (v) => [{ node: pick, input: 'switch', value: false }, { node: by, input: 'scale_by', value: v }];
  const fitTo = (v) => [{ node: pick, input: 'switch', value: true }, { node: fit, input: 'longer_edge', value: v }];
  files['upscale-4x-model'] = { preset: {
    kind: 'model', group: 'Image', label: 'Model Upscale', menuPath: 'Image/Upscale/Model Upscale', menuOrder: 2,
    source: '2026-12-07: 4x Model Upscale and Upscale Texture in one preset (upscale model, then scale 2x / 4x or fit 1K / 2K / 4K).', output: 'image',
    description: 'A fast, exact enlargement with an upscale model: 2x or 4x, or fitted to 1K / 2K / 4K. Nothing is repainted, so logos and text stay the same.',
    params: {
      size: {
        node: sizeSet, input: 'value', type: 'enum', options: ['2x', '4x', '1024', '2048', '4096'], default: '4x', label: 'Output size', control: 'seg', span2: true,
        labels: { '2x': '2x', '4x': '4x', 1024: '1K', 2048: '2K', 4096: '4K' },
        set: { '2x': scale(0.5), '4x': scale(1), 1024: fitTo(1024), 2048: fitTo(2048), 4096: fitTo(4096) },
        info: '2x or 4x: that many times the size of your picture. 1K / 2K / 4K: the long side is fitted to that size (the shape is kept), for textures.',
      },
      model: { node: um, input: 'model_name', type: 'enum', ...UPSCALERS, default: '4x-UltraSharp.safetensors', label: 'Model', control: 'select', info: 'Which upscale model. UltraSharp (the default) is clean and crisp; ClearReality and NMKD-Siax suit photos and scans; RealESRGAN is an all-rounder; Remacri can invent scratch strokes and wipe fine grain.' },
    },
    maxBatch: 1, pruneSwitches: true, vram: { estMB: 1800, basis: '67 MB upscale model; tiled 4x activations on a 1K input' },
    info: { image: 'The picture, texture or logo to enlarge. Nothing is repainted, so it stays faithful to the original.' },
  }, workflow: g };
}

// ---- Textures / Remove Lighting (delight) -----------------------------------
{
  const q = read('qwen-edit-2511.json');
  const wf = structuredClone(q.workflow);
  wf['6']._meta.title = 'Photo texture #image';
  wf['7']._meta.title = 'Instruction #prompt';
  wf['12'].inputs.filename_prefix = 'concept-app/texture_delight';
  // 2026-12-07: the result comes back at the input's exact size (the preset's own resize
  // keeps only the shape), so it drops straight in for the original texture.
  delete wf['18']; delete wf['19'];
  wf['21'].inputs.width = L('17', 0); wf['21'].inputs.height = L('17', 1);
  wf['21']._meta.title = 'Result at the input size';
  // PBR LoRA (Mike0021 qwen-image-edit-2511-pbr-lora v2, trained on Blender renders with exact
  // albedo): after the Lightning switch, on by default. Same-seed test on brick, leather and
  // rusty metal photos: the prompt alone flattened the surface into plain colour (or redrew
  // the bricks as a cartoon); with the LoRA the grain, cracks and rust stay and only the light
  // goes. The file is the original with its keys renamed for ComfyUI (models.json "rekey").
  wf['22'] = { inputs: { lora_name: 'qwen-image-edit-2511-pbr-v2.safetensors', strength_model: 1, model: L('20') }, class_type: 'LoraLoaderModelOnly', _meta: { title: 'PBR LoRA (albedo)' } };
  // 2026-12-07: always on (the Off option wiped the picture to a flat colour)
  wf['3'].inputs.model = L('22');
  const params = structuredClone(q.preset.params);
  files['wf-remove-lighting'] = { preset: {
    kind: 'workflow', group: 'Textures', label: 'Remove Lighting', menuPath: 'Textures/Remove Lighting', menuOrder: 2,
    source: 'Comfy UI Ideas doc, Texture Cleanup and Prep: delighting. Graph from the Qwen Image Edit 2511 preset, plus the PBR LoRA (huggingface.co/Mike0021/qwen-image-edit-2511-pbr-lora, v2, Apache 2.0).', output: 'image',
    description: 'Removes baked-in shadows and highlights from a photo texture so it works as albedo under Unreal lighting (Qwen Image Edit 2511 + PBR LoRA). Keeps the surface detail; compare with the original.',
    promptDefault: 'Turn this photo into its albedo map: the base colour of every surface, with all lighting, shadows and reflections removed.',
    params, maxBatch: 4, vram: q.preset.vram, optional: q.preset.optional, files: [...(q.preset.files || []), { folder: 'loras', file: 'qwen-image-edit-2511-pbr-v2.safetensors' }], gguf: q.preset.gguf,
    info: { negative: 'Only used with Lightning off.', image: 'A photo texture with lighting baked in (shadows, hot spots, reflections).', prompt: 'Leave empty to use the built-in instruction (shown in the box). Type your own to change what is removed, e.g. "remove the shadow in the top left only".' },
  }, workflow: wf };
}

// ---- Textures / Make Seamless ----------------------------------------------
{
  const { g, n } = graph();
  const z = zimage(n, 'Describe the material #prompt');
  const img = n('LoadImage', { image: 'example.png' }, 'Texture #image');
  const fit = n('ResizeImagesByLongerEdge', { images: L(img), longer_edge: 1024 }, 'Working size');
  const sz = n('GetImageSize', { image: L(fit) }, 'Size');
  const w16 = math(n, 'a // 16 * 16', { a: L(sz, 0) }, 'Width, multiple of 16');
  const h16 = math(n, 'a // 16 * 16', { a: L(sz, 1) }, 'Height, multiple of 16');
  const snap = n('ImageScale', { image: L(fit), upscale_method: 'lanczos', width: L(w16, INT), height: L(h16, INT), crop: 'center' }, 'Snap to multiple of 16');
  const even = evenLight(n, L(snap));
  const red = seamlessRedraw(n, L(even), { model: L(z.ms), positive: L(z.pos), negative: L(z.neg), vae: L(z.vae) });
  const useAI = n('PrimitiveBoolean', { value: false }, 'Method: AI redraw (true) / the rest (false)');
  // Batch 37: Pattern (ComfyUI-AIWorkflowMenu/pattern_tile.py): find the repeat, straighten, crop to
  // whole repeats. Batch 38: with no clear repeat it now crops a little and joins along the best cut
  // (the old Blend faded the picture over a half-shifted copy of itself, so features showed twice).
  const pat = n('ConceptPatternTile', { image: L(even), direction: 'both', mode: 'auto' }, 'Pattern: whole repeats (or a cut join when there is no clear repeat)');
  const pickM = n('ComfySwitchNode', { switch: L(useAI), on_false: L(pat), on_true: L(red.out) }, 'AI redraw or pattern / cut join');
  const methodChoice = n('PrimitiveString', { value: 'auto' }, 'Method choice');
  const s = { out: pickM };
  n('SaveImage', { filename_prefix: 'concept-app/texture_seamless', images: L(s.out) }, 'Save Image');
  const mset = (mode, ai) => [{ node: pat, input: 'mode', value: mode }, { node: useAI, input: 'value', value: ai }];
  files['wf-make-seamless'] = { preset: {
    kind: 'workflow', group: 'Textures', label: 'Make Seamless', menuPath: 'Textures/Make Seamless', menuOrder: 3,
    source: 'Comfy UI Ideas doc, Texture Cleanup and Prep: seamless tiling. Batch 28: whole-picture redraw through a wrap-around model (ComfyUI-AIWorkflowMenu seamless.py), or the offset blend', output: 'image',
    description: 'Makes a texture tile left-right, top-bottom or both. Auto picks the method for you. Shoot the surface straight on: perspective cannot be undone.',
    promptDefault: 'the same material as the picture',
    promptFormat: { template: `{text}, ${SEAMLESS_WORDS}` },
    params: {
      size: { node: fit, input: 'longer_edge', type: 'enum', options: [1024, 2048], default: 1024, label: 'Working size', control: 'seg', labels: { 1024: '1K', 2048: '2K' }, info: 'Size of the long side while the seam is repainted, and of the result. 2K keeps more detail but takes about four times as long.' },
      tiling: tilingParam(n, { dirs: [red.sm, red.dec, pat] }),
      method: {
        node: methodChoice, input: 'value', type: 'enum', options: ['auto', 'blend', 'pattern', 'redraw'], default: 'auto', label: 'Method', control: 'seg',
        labels: { auto: 'Auto', blend: 'Join', pattern: 'Pattern', redraw: 'AI redraw' }, span2: true,
        set: { auto: mset('auto', false), blend: mset('cut', false), pattern: mset('pattern', false), redraw: mset('auto', true) },
        info: 'Auto (default, no AI, instant): Pattern if the picture has a clear repeat (tiles, wallpaper, carpet, fabric prints), otherwise Join. Pattern: finds the repeat, straightens rotation and lean, and crops to whole repeats so the edges line up. It cannot undo perspective: shoot the surface straight on. Join: crops a little and joins the edges along the line where they match best, so nothing shows twice; for concrete, gravel, plain fabric. AI redraw: Z-Image redraws the whole texture; only for clear structure (tiles, bricks, planks).',
      },
      strength: strengthParam(red.ks, { when: { param: 'method', is: 'redraw' } }),
      even: { node: even, input: 'switch', type: 'enum', options: [false, true], default: true, label: 'Even out lighting', control: 'seg', labels: { false: 'Off', true: 'On' }, info: 'Removes large-scale light and shadow (one side lighter than the other) first, so the colour is the same across the whole texture. Small detail is kept.' },
      steps: { node: red.ks, input: 'steps', type: 'int', min: 4, max: 12, default: 8, label: 'Steps', control: 'stepper', when: { param: 'method', is: 'redraw' }, info: 'Refinement passes for the redraw. Z-Image Turbo is made for about 8.' },
    },
    maxBatch: 4, seedWhen: { param: 'method', is: 'redraw' }, // the other methods use no AI: every run would be the same picture
    vram: { estMB: 13800, lightWhen: { param: 'method', notIn: ['redraw'] }, basis: 'batch 28: Z-Image Turbo bf16 img2img at the working size (no ControlNet any more)' },
    info: { image: 'The texture to make tileable. Square power-of-two textures work best; other shapes are kept.', prompt: 'Optional: what the material is ("mossy cobblestones", "grey wall tiles with white grout"). Helps the redraw stay true to it. Leave empty to keep it as the picture shows.' },
  }, workflow: g };
}

// ---- Textures / Grunge Map ---------------------------------------------------
{
  const { g, n } = graph();
  const z = zimage(n, 'Grunge prompt #prompt');
  const lat = n('EmptySD3LatentImage', { width: 1024, height: 1024, batch_size: 1 }, 'EmptySD3LatentImage');
  // batch 28: drawn tiling from the start (no seam step any more)
  const sm = n('ConceptSeamlessModel', { model: L(z.ms), direction: 'both', seed: 0 }, 'Seamless: wrap-around model');
  const ks = n('KSampler', { seed: 0, steps: 8, cfg: 1, sampler_name: 'res_multistep', scheduler: 'simple', denoise: 1, model: L(sm), positive: L(z.pos), negative: L(z.neg), latent_image: L(lat) }, 'KSampler');
  const dec = n('ConceptVAEDecodeSeamless', { samples: L(ks), vae: L(z.vae), direction: 'both', wrap: 8 }, 'VAE Decode (Seamless)');
  const yuv = n('ImageRGBToYUV', { image: L(dec) }, 'Grayscale (luma)');
  // batch 38: big light and dark patches are what make the repeat show when it tiles; flatten them (wrapping, so it still tiles)
  const flat = glsl(n, FLATTEN_SHADER, L(yuv, 0), 'Even out big light and dark patches');
  const con = n('AdjustContrast', { images: L(flat), factor: 1.4 }, 'Push contrast');
  n('SaveImage', { filename_prefix: 'concept-app/grunge_map', images: L(con) }, 'Save Image');
  files['wf-grunge-map'] = { preset: {
    kind: 'workflow', group: 'Textures', label: 'Grunge Map', menuPath: 'Textures/Grunge Map', menuOrder: 4,
    source: 'Comfy UI Ideas doc, VFX Sprites and Grunge Maps: grunge, scratch and stain maps (authored)', output: 'image',
    description: 'Seamless grayscale mask (grunge, scratches, stains, noise) to drive roughness or dirt blends in Unreal. Z-Image Turbo draws it tiling from the start, spread evenly so no one shape stands out when it repeats, then grayscale and a contrast push.',
    promptFormat: { template: '{text}, dense high-contrast grunge pattern filling the entire frame edge to edge, evenly spread small and medium details of the same density everywhere, no single large shape or focal point, black and white, seamless tileable texture, top-down flat scan, even lighting, no objects' },
    size: { base: [1024, 1024], min: 512, max: 2048, multiple: 16 },
    params: {
      tiling: tilingParam(n, { dirs: [sm, dec] }),
      contrast: { node: con, input: 'factor', type: 'number', min: 1, max: 2, step: 0.1, default: 1.4, label: 'Contrast', control: 'slider', format: 'x', info: 'How hard the grays are pushed toward black and white. Higher gives a cleaner mask for blends; lower keeps soft in-between values.' },
      steps: { node: ks, input: 'steps', type: 'int', min: 4, max: 12, default: 8, label: 'Steps', control: 'stepper', info: 'Refinement passes. Z-Image Turbo is made for about 8.' },
    },
    maxBatch: 8, vram: { estMB: 13800, basis: 'Z-Image Turbo bf16 at 1 MP' },
    info: { prompt: 'What kind of grunge: "concrete stains", "fine scratches", "rust patches", "dust and dirt". The words for a flat, tileable black-and-white mask are added for you.' },
  }, workflow: g };
}

// ---- VFX / Flipbook Sheet ------------------------------------------------------
{
  const w = read('wan22-5b-ti2v.json');
  const wf = structuredClone(w.workflow);
  wf['6']._meta.title = 'Effect #prompt';
  delete wf['58'];
  wf['55'].inputs.width = 704; wf['55'].inputs.height = 704; wf['55'].inputs.length = 81;
  // frames out of the clip, evenly spaced, into a grid
  const add = (id, class_type, inputs, title) => { wf[id] = { inputs, class_type, _meta: { title } }; return id; };
  add('70', 'VideoFrameSample', { video: ['57', 0], num_frames: 16, strategy: 'uniform', seed: 0 }, 'Pick evenly spaced frames');
  add('71', 'GetVideoComponents', { video: ['70', 0] }, 'Frames');
  add('72', 'ComfyMathExpression', { expression: 'int(round(a ** 0.5))', 'values.a': 16 }, 'Columns = square root of frames');
  // batch 38: the clip's 'black' is often dark navy; take the background from the frame edges and pull it to pure black
  add('75', 'GLSLShader', { fragment_shader: BLACK_BG_SHADER, size_mode: 'from_input', 'images.image0': ['71', 0] }, 'Background to pure black');
  add('76', 'SplitImageWithAlpha', { image: ['75', 0] }, 'Drop the alpha channel');
  add('73', 'ImageGrid', { images: ['76', 0], columns: ['72', 1], cell_width: 256, cell_height: 256, padding: 0 }, 'Tile into a sheet');
  add('74', 'SaveImage', { filename_prefix: 'concept-app/flipbook', images: ['73', 0] }, 'Save Image');
  const p = w.preset.params;
  files['wf-flipbook'] = { preset: {
    kind: 'workflow', group: 'VFX', label: 'VFX Flipbook Sheet', menuPath: 'VFX/VFX Flipbook Sheet', menuOrder: 1, // batch 32: was Flipbook Sheet
    source: 'Comfy UI Ideas doc, VFX Sprites and Grunge Maps: flipbook sprite sheets, route 1 (Wan video, frames tiled). Graph from the Wan 2.2 5B preset.', output: 'image',
    description: 'Smoke, fire, dust or sparks as a flipbook sheet for Unreal particles. Black background and a still camera are added for you. A start frame is optional. Use it additive, or remove the black.',
    promptFormat: { template: 'Close-up VFX element: {text}. Large, filling most of the frame, it grows and changes shape over time, full life cycle from start to end. Isolated on a pure black background, centered, static locked-off camera, no camera movement.' },
    size: { base: [704, 704], min: 480, max: 1024, multiple: 32 },
    params: {
      grid: { node: '70', input: 'num_frames', also: [{ node: '72', input: 'values.a' }], type: 'enum', options: [16, 36, 64], default: 16, label: 'Sheet', control: 'seg', labels: { 16: '4×4', 36: '6×6', 64: '8×8' }, info: 'How many frames go into the sheet (a square grid). More frames play smoother but each one is smaller in the texture.' },
      cell: { node: '73', input: 'cell_width', also: [{ node: '73', input: 'cell_height' }], type: 'enum', options: [128, 256, 512], default: 256, label: 'Frame size', control: 'seg', labels: { 128: '128', 256: '256', 512: '512' }, format: 'px', info: 'Size of each frame in the sheet. 4×4 at 256 gives a 1024 sheet; 8×8 at 256 a 2048 sheet.' },
      frames: { ...p.frames, min: 33, default: 81,
        // a clip shorter than the sheet left rows out (Pick evenly spaced frames never repeats one)
        modes: { param: 'grid', values: { 16: { min: 33 }, 36: { min: 37 }, 64: { min: 65 } } },
        info: 'Length of the clip the frames are picked from. Longer clips show more of the motion (a whole puff of smoke) but take longer to make. The 6×6 sheet needs at least 37 frames, the 8×8 sheet at least 65.' },
      steps: p.steps, cfg: p.cfg, shift: p.shift,
    },
    maxBatch: 1, vram: { ...w.preset.vram, ramMB: 20000, measuredMB: 15050, measuredOn: 'RTX 5080 16 GB + 96 GB RAM, ComfyUI 0.48.2 --fast (Dec 2026): peak at the largest settings', measuredMax: '285 s for 121 frames at 1024x1024, 64-cell 512 px sheet (4096x4096)' }, optional: w.preset.optional,
    info: { prompt: 'The effect: "thick white smoke puff rising and dissipating", "campfire flames", "dust burst". Black background and a still camera are added for you.', image: 'Optional first frame, e.g. a still of the effect to animate.' },
  }, workflow: wf };
}

// ---- Concept / Concept Looks (edges + depth) ---------------------------------
// Batch 32: these two Z-Image graphs (and the Pose / FLUX.1 Dev / Qwen-Image ones, now in
// workflows/retired) are put together into one Concept Looks preset further down.
const concept = {};
for (const mode of ['edges', 'depth']) {
  const { g, n } = graph();
  const z = zimage(n, 'Look #prompt');
  const img = n('LoadImage', { image: 'example.png' }, mode === 'edges' ? 'Greybox render #image' : 'Depth pass or render #image');
  const fit = n('ImageScaleToTotalPixels', { image: L(img), upscale_method: 'lanczos', megapixels: 1, resolution_steps: 16 }, 'Fit to 1 MP');
  let ctrl = fit, canny = null, source = null;
  if (mode === 'edges') { canny = n('Canny', { image: L(fit), low_threshold: 0.2, high_threshold: 0.5 }, 'Edges (canny)'); ctrl = canny; }
  else {
    // batch 7: depth from a beauty render with MoGe (installed), or the pass as it is
    const moge = n('MoGeRender', { moge_geometry: L(n('MoGeInference', { moge_model: L(n('LoadMoGeModel', { model_name: 'moge_2_vitl_normal_fp16.safetensors' }, 'Load MoGe')), image: L(fit), resolution_level: 9, fov_x_degrees: 0, batch_size: 1, force_projection: true, apply_mask: false, refine_steps: 0 }, 'MoGe: estimate geometry')), output: 'depth' }, 'MoGe: depth (white near)');
    source = n('ComfySwitchNode', { switch: false, on_false: L(fit), on_true: L(moge) }, 'Depth source (pass / estimated)');
    ctrl = source;
  }
  const sz = n('GetImageSize', { image: L(fit) }, 'Size');
  const lat = n('EmptySD3LatentImage', { width: L(sz, 0), height: L(sz, 1), batch_size: 1 }, 'Latent (same shape as the render)');
  const patch = n('ModelPatchLoader', { name: 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors' }, 'Load ControlNet (model patch)');
  const cn = n('ZImageFunControlnet', { model: L(z.ms), model_patch: L(patch), vae: L(z.vae), strength: 0.75, image: L(ctrl), start_percent: 0, end_percent: 1 }, 'Z-Image Fun ControlNet');
  const ks = n('KSampler', { seed: 0, steps: 8, cfg: 1, sampler_name: 'res_multistep', scheduler: 'simple', denoise: 1, model: L(cn), positive: L(z.pos), negative: L(z.neg), latent_image: L(lat) }, 'KSampler');
  const dec = n('VAEDecode', { samples: L(ks), vae: L(z.vae) }, 'VAE Decode');
  n('SaveImage', { filename_prefix: `concept-app/concept_${mode}`, images: L(dec) }, 'Save Image');
  const params = {
    strength: { node: cn, input: 'strength', type: 'number', min: 0.3, max: 1.2, step: 0.05, default: mode === 'edges' ? 0.75 : 0.8, label: 'Follow layout', control: 'slider', info: 'How strictly the picture follows the render. Too high copies the greybox too literally (flat grey surfaces); too low and the layout drifts. 0.65-0.9 is the usual range.' },
    release: { node: cn, input: 'end_percent', type: 'number', min: 0.4, max: 1, step: 0.05, default: 1, label: 'Release at', control: 'slider', info: 'When the layout guide lets go, as a share of the steps. 1 = guided to the end. Lower (0.6-0.8) lets the last steps add free detail and texture on top of the fixed layout.' },
    patch: { node: patch, input: 'name', type: 'enum', options: ['Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors', 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-lite-2602-8steps.safetensors'], default: 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors', label: 'ControlNet', control: 'seg', labels: { 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors': 'Full', 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-lite-2602-8steps.safetensors': 'Lite' }, info: 'Full (6.7 GB) follows the layout more closely. Lite (2 GB) is lighter on memory and a bit looser, so it suits higher "Follow layout" values.' },
    steps: { node: ks, input: 'steps', type: 'int', min: 6, max: 12, default: 8, label: 'Steps', control: 'stepper', info: 'Refinement passes. The model and the ControlNet are made for 8.' },
  };
  if (source) {
    params.source = { node: source, input: 'switch', type: 'enum', options: [false, true], default: false, label: 'Depth from', control: 'seg', labels: { false: 'Depth pass', true: 'Estimate (MoGe)' }, span2: true, info: 'Depth pass: the picture already is a depth pass (white near, black far) rendered out of Cinema 4D or Redshift; most exact. Estimate: the picture is a normal render (greybox or rough lighting) and MoGe works out the depth from it; no extra render needed.' };
  }
  if (canny) {
    params.detail = { node: canny, input: 'low_threshold', type: 'number', min: 0.05, max: 0.5, step: 0.05, default: 0.2, label: 'Edge detail', control: 'slider', info: 'Which edges count. Lower picks up fine panel lines and texture edges; higher keeps only the strong silhouettes.' };
  }
  concept[mode] = { preset: {
    kind: 'workflow', group: 'Concept', label: mode === 'edges' ? 'Concept Looks (Edges)' : 'Concept Looks (Depth)', menuPath: `Concept/Concept Looks (${mode === 'edges' ? 'Edges' : 'Depth'})`, menuOrder: mode === 'edges' ? 1 : 2,
    source: 'Comfy UI Ideas doc, ControlNet Concept Iteration (authored). Z-Image Turbo + Z-Image-Turbo-Fun-Controlnet-Union 2.1 (alibaba-pai).', output: 'image',
    description: mode === 'edges'
      ? 'Keeps the camera and layout of a Cinema 4D greybox or rough Redshift frame and changes the look from the prompt. Edges are found from the render (canny), so silhouettes and panel lines stay put.'
      : 'Same as Concept Looks (Edges), but guided by depth: a depth pass rendered out of Cinema 4D or Redshift, or depth estimated from a normal render with MoGe. Keeps the spatial layout without copying the greybox surfaces.',
    params, maxBatch: 8,
    vram: { estMB: 20500, basis: 'Z-Image Turbo bf16 12.3 GB + ControlNet patch 6.7 GB (2 GB lite); ComfyUI keeps what does not fit on the GPU in system RAM' },
    info: { image: mode === 'edges' ? 'A frame from Cinema 4D: greybox or rough Redshift lighting. Its shape (the picture is fitted to about 1 MP) is the shape of the result.' : 'A depth pass (white near, black far) from Cinema 4D or Redshift, or a normal render with "Depth from" set to Estimate. A dedicated pass gives the tightest control.', prompt: 'The look: materials, lighting and mood, e.g. "broadcast studio set, brushed steel, warm LED strips, glossy black floor, haze". Ten variations of one camera angle: raise Batch.' },
  }, workflow: g };
}

// =============================================================================
// Batch 7: PBR maps, depth + normal, Photo to Texture, SFX, voice swap
// =============================================================================

/** Image size as two INT math nodes (links to widget inputs need INT outputs). */
function sizeOf(n, img, tag = 'Size') {
  const sz = n('GetImageSize', { image: img }, tag);
  return { w: math(n, 'a', { a: L(sz, 0) }, `${tag}: width`), h: math(n, 'a', { a: L(sz, 1) }, `${tag}: height`) };
}
/** Wrap-around shift: out[x] = img[(x + sx) mod w] (sx, sy plain numbers; negative = the other way). */
function wrapShift(n, img, s, sx, sy, tag) {
  const ax = math(n, `(${sx}) % a`, { a: L(s.w, INT) }, `${tag}: x shift`);
  const ay = math(n, `(${sy}) % a`, { a: L(s.h, INT) }, `${tag}: y shift`);
  const rx = math(n, 'a - b', { a: L(s.w, INT), b: L(ax, INT) }, `${tag}: rest x`);
  const ry = math(n, 'a - b', { a: L(s.h, INT), b: L(ay, INT) }, `${tag}: rest y`);
  // a shift of 0 would make empty crops: the expressions keep it at 1..w-1 by using (sx % w) with sx never a multiple of w
  const crop = (cw, ch, x, y, t) => n('ImageCrop', { image: img, width: cw, height: ch, x, y }, `${tag}: ${t}`);
  const st = (a, dir, b, t) => n('ImageStitch', { image1: L(a), direction: dir, match_image_size: false, spacing_width: 0, spacing_color: 'black', image2: L(b) }, `${tag}: ${t}`);
  const A = crop(L(ax, INT), L(ay, INT), 0, 0, 'A'), B = crop(L(rx, INT), L(ay, INT), L(ax, INT), 0, 'B');
  const C = crop(L(ax, INT), L(ry, INT), 0, L(ay, INT), 'C'), D = crop(L(rx, INT), L(ry, INT), L(ax, INT), L(ay, INT), 'D');
  return st(st(D, 'right', C, 'top'), 'down', st(B, 'right', A, 'bottom'), 'shifted');
}
/** 0.5 + (a - b) / 2: a signed difference around mid grey (ImageBlend of a and 1 - b). */
const signedDiff = (n, a, b, t) => n('ImageBlend', { image1: a, image2: L(n('ImageInvert', { image: b }, `${t}: invert`)), blend_factor: 0.5, blend_mode: 'normal' }, t);
const contrast = (n, img, factor, t) => n('AdjustContrast', { images: img, factor }, t);
const solid = (n, s, color, t) => n('EmptyImage', { width: L(s.w, INT), height: L(s.h, INT), batch_size: 1, color }, t);
const tint = (n, img, s, color, t) => n('ImageBlend', { image1: img, image2: L(solid(n, s, color, `${t}: colour`)), blend_factor: 1, blend_mode: 'multiply' }, t);
const screen = (n, a, b, t) => n('ImageBlend', { image1: a, image2: b, blend_factor: 1, blend_mode: 'screen' }, t);
/** Three grey maps into the R, G, B channels of one image (g or b may be null = black). */
function packRGB(n, s, r, g, b, t) {
  let out = tint(n, r, s, 0xFF0000, `${t}: red`);
  if (g) out = screen(n, L(out), L(tint(n, g, s, 0x00FF00, `${t}: green`)), `${t}: R+G`);
  if (b) out = screen(n, L(out), L(tint(n, b, s, 0x0000FF, `${t}: blue`)), `${t}: R+${g ? 'G+' : ''}B`);
  return out;
}
/** Cavity AO from a height map: crevices (below their surroundings) darken, flat stays white. */
function cavityAO(n, height, s, t = 'AO') {
  const cav = signedDiff(n, height, L(wrapBlur(n, height, 8, 4, `${t}: local average`)), `${t}: cavity`);
  const ao = n('AdjustBrightness', { images: L(contrast(n, L(cav), 2, `${t}: deepen`)), factor: 2 }, `${t}: flat = white`);
  const white = solid(n, s, 0xFFFFFF, `${t}: white`);
  return n('ImageBlend', { image1: L(white), image2: L(ao), blend_factor: 0.8, blend_mode: 'normal' }, `${t}: strength`);
}
const save = (n, img, prefix, title) => n('SaveImage', { filename_prefix: `concept-app/${prefix}`, images: img }, title);

// ---- Textures / PBR Maps (fast: image math, no AI) ---------------------------
{
  const { g, n } = graph();
  const img = n('LoadImage', { image: 'example.png' }, 'Texture / albedo #image');
  const fit = n('ConceptTileResize', { image: L(img), longer_edge: 2048 }, 'Working size (a tile stays a tile)');
  const s = sizeOf(n, L(fit));
  const lum = n('ImageRGBToYUV', { image: L(fit) }, 'Brightness (luma)');
  // height = the picture's own detail: brightness minus its wide average (drops lighting gradients)
  const wide = wrapBlur(n, L(lum, 0), 31, 10, 'Height: wide average');
  const hp0 = signedDiff(n, L(lum, 0), L(wide), 'Height: detail');
  // batch 38: which way is up. Gaps (mortar, grout, cracks) are thin, so they are the minority tone: a few light
  // outliers mean light gaps (sink them), a few dark ones mean dark crevices. Auto reads that from the picture.
  const raised = n('PrimitiveInt', { value: 0 }, 'Raised parts (0 auto, 1 lighter, 2 darker)');
  const skew = n('GLSLShader', { fragment_shader: GAP_TONE_SHADER, size_mode: 'custom', 'size_mode.width': 1, 'size_mode.height': 1, 'images.image0': L(hp0) }, 'Height: are the gaps light?');
  const hpS = n('GLSLShader', { fragment_shader: RAISED_SHADER, size_mode: 'from_input', 'images.image0': L(hp0), 'images.image1': L(skew), 'ints.u_int0': L(raised) }, 'Height: raised parts up');
  const hp = n('SplitImageWithAlpha', { image: L(hpS) }, 'Height: RGB');
  const heightC = contrast(n, L(hp), 2, 'Height: depth');
  const height = wrapBlur(n, L(heightC), 1, 0.6, 'Height');
  // normal: slopes of the height (wrap-around, so a tiling texture stays tiling)
  const dx = signedDiff(n, L(wrapShift(n, L(height), s, -2, 0, 'Normal x-2')), L(wrapShift(n, L(height), s, 2, 0, 'Normal x+2')), 'Normal: slope x');
  const dy = signedDiff(n, L(wrapShift(n, L(height), s, 0, -2, 'Normal y-2')), L(wrapShift(n, L(height), s, 0, 2, 'Normal y+2')), 'Normal: slope y');
  const gx = contrast(n, L(contrast(n, L(dx), 2, 'Normal x: x2')), 2, 'Normal x: strength');
  const gy = contrast(n, L(contrast(n, L(dy), 2, 'Normal y: x2')), 2, 'Normal y: strength');
  // DirectX (Unreal): green = 0.5 + (h(y-1) - h(y+1)) / 2, which is what dy is; OpenGL flips it
  const gyFlip = n('ImageInvert', { image: L(gy) }, 'Normal y: OpenGL flip');
  const green = n('ComfySwitchNode', { switch: true, on_false: L(gyFlip), on_true: L(gy) }, 'Normal convention (DirectX / OpenGL)');
  // batch 38: a real (unit-length) normal from the two slopes
  const normalS = n('GLSLShader', { fragment_shader: NORMALIZE_SHADER, size_mode: 'from_input', 'images.image0': L(gx), 'images.image1': L(green) }, 'Normal map (normalised)');
  const normal = n('SplitImageWithAlpha', { image: L(normalS) }, 'Normal map');
  const rough = n('AdjustBrightness', { images: L(contrast(n, L(n('ImageInvert', { image: L(hp) }, 'Roughness: dark = rough')), 1.4, 'Roughness: spread')), factor: 1 }, 'Roughness level');
  const ao = cavityAO(n, L(height), s);
  // batch 32: RMA instead of ORM (R = roughness, G = metallic, B = AO); no metal from a photo, so G is black
  const rma = packRGB(n, s, L(rough), null, L(ao), 'RMA (roughness, metallic, AO)');
  save(n, L(fit), 'pbr_basecolor', 'Save base colour'); save(n, L(normal), 'pbr_normal', 'Save normal');
  save(n, L(height), 'pbr_height', 'Save height'); save(n, L(rough), 'pbr_roughness', 'Save roughness');
  save(n, L(ao), 'pbr_ao', 'Save AO'); save(n, L(rma), 'pbr_rma', 'Save RMA');
  const strength = [gx, gy].map((id) => ({ node: String(id), input: 'factor' }));
  files['wf-pbr-maps'] = { preset: {
    kind: 'workflow', group: 'Textures', label: 'PBR Maps', menuPath: 'Textures/PBR Maps', menuOrder: 5,
    source: 'Comfy UI Ideas doc, PBR textures: single-image material extraction. Classic image-based method (like Materialize / CrazyBump), core nodes only (shader blurs that wrap round, so a tiling texture gives tiling maps).', output: 'image',
    description: 'Normal, height, roughness and AO maps from one texture or albedo, plus an RMA map packed for Unreal (R = roughness, G = metallic, B = AO). Worked out from the picture itself, no AI: instant, local, fine for client work. Gaps such as mortar and grout are found and sunk. Normal and height follow the detail in the picture; roughness and AO are a starting point to refine.',
    params: {
      size: { node: fit, input: 'longer_edge', type: 'enum', options: [1024, 2048, 4096], default: 2048, label: 'Map size', control: 'seg', labels: { 1024: '1K', 2048: '2K', 4096: '4K' }, info: 'Size of the long side of every map (the base colour is resized to match).' },
      normal: { node: strength[0].node, input: 'factor', also: [strength[1]], type: 'number', min: 1, max: 2, step: 0.1, default: 2, label: 'Normal strength', control: 'slider', info: 'How deep the surface detail looks in the normal map. Lower for subtle surfaces (painted plaster), higher for strong relief (brick, bark).' },
      depth: { node: heightC, input: 'factor', type: 'number', min: 1, max: 2, step: 0.1, default: 2, label: 'Height contrast', control: 'slider', info: 'How far apart the high and low points of the height map are. Also drives the normal map and AO.' },
      raised: { node: raised, input: 'value', type: 'enum', options: [0, 1, 2], default: 0, label: 'Raised parts are', control: 'seg', labels: { 0: 'Auto', 1: 'Lighter', 2: 'Darker' }, info: 'Which parts of the picture stick out. Auto finds the gaps (mortar, grout, cracks: the thin lines) and sinks them. Pick Lighter or Darker if Auto gets it wrong.' },
      roughness: { node: rough, input: 'factor', type: 'number', min: 0.4, max: 1.6, step: 0.05, default: 1, label: 'Roughness', control: 'slider', info: 'Overall roughness: lower is shinier, higher is duller. The pattern comes from the picture (darker crevices rougher).' },
      green: { node: green, input: 'switch', type: 'enum', options: [false, true], default: true, label: 'Normal for', control: 'seg', labels: { false: 'OpenGL', true: 'Unreal (DirectX)' }, info: 'Which way the normal map\'s green channel points. Unreal uses DirectX; Blender, Substance, Unity and glTF use OpenGL.' },
    },
    maxBatch: 1, vram: { estMB: 600, basis: 'image math only, no model' },
    info: { image: 'A flat, evenly lit texture or albedo (front-on). Run Remove Lighting or Photo to Texture first if it has shadows: baked lighting would turn into fake bumps.' },
  }, workflow: g };
}

// ---- Textures / PBR Maps (Tatami) ----------------------------------------------
// COMFY-635: Comfy Tatami (Apache 2.0) in place of CHORD (research only). Graph as ComfyUI's template
// image_tatami_i2mat: Qwen Image Edit 2509 with one LoRA per map, one euler step each. The texture is worked
// on at 1024 on the long side and the maps go back to the picture's own size.
{
  const { g, n } = graph();
  const img = n('LoadImage', { image: 'example.png' }, 'Texture / photo #image');
  const s = sizeOf(n, L(img));
  const at = (x, t) => math(n, `max(16, (${x} * 1024 / max(a, b) + 8) // 16 * 16)`, { a: L(s.w, INT), b: L(s.h, INT) }, t); // the model works in blocks of 16
  const w = at('a', 'Working width'), h = at('b', 'Working height');
  const src = n('ConceptTileResize', { image: L(img), longer_edge: 1024, width: L(w, INT), height: L(h, INT) }, 'Texture at the working size');
  const sides = n('ConceptTileSides', { image: L(img), direction: 'auto' }, 'Which sides tile');
  const tile = { tile_x: L(sides, 0), tile_y: L(sides, 1) };
  const unet = n('UNETLoader', { unet_name: 'qwen_image_edit_2509_int8_convrot.safetensors', weight_dtype: 'default' }, 'Load Qwen Image Edit 2509 (int8)');
  const seam = n('SeamlessTiling', { model: L(unet), ...tile }, 'Seamless Tiling');
  const model = n('ModelSamplingAuraFlow', { model: L(seam), shift: 1.73, sampling: 'img_to_img_velocity' }, 'ModelSamplingAuraFlow');
  const noise = n('DisableNoise', {}, 'Disable Noise'), sampler = n('KSamplerSelect', { sampler_name: 'euler' }, 'KSamplerSelect'), sigmas = n('ManualSigmas', { sigmas: '0.5, 0' }, 'One step');
  const kinds = Object.fromEntries([['albedo', 'marigold_v2_albedo_vae'], ['depth', 'marigold_v2_depth_log_stage2_vae'], ['normals', 'marigold_v2_normals_vae']].map(([k, vae]) => {
    const v = n('SeamlessTilingVAE', { vae: L(n('VAELoader', { vae_name: `${vae}.safetensors` }, `VAE: ${k}`)), ...tile }, `Seamless Tiling (VAE): ${k}`);
    return [k, { cond: n('ConditioningLoader', { conditioning_name: `marigold_v2_${k}_conditioning.safetensors` }, `Conditioning: ${k}`), vae: v, latent: n('VAEEncode', { pixels: L(src), vae: L(v) }, `Encode: ${k}`) }];
  }));
  const map = (name, kind, post) => {
    const k = kinds[kind], lora = n('LoraLoaderModelOnly', { model: L(model), lora_name: `comfy_tatami_${name}.safetensors`, strength_model: 1 }, `Tatami LoRA: ${name}`);
    const guide = n('BasicGuider', { model: L(lora), conditioning: L(k.cond) }, `Guider: ${name}`);
    const out = n('SamplerCustomAdvanced', { noise: L(noise), guider: L(guide), sampler: L(sampler), sigmas: L(sigmas), latent_image: L(k.latent) }, `Sample: ${name}`);
    const px = n('VAEDecode', { samples: L(out), vae: L(k.vae) }, `Decode: ${name}`);
    return post ? n('MarigoldV2PostProcess', { image: L(px), prediction: kind }, `${name}: as a map`) : px;
  };
  const back = (link, t) => n('ConceptTileResize', { image: link, longer_edge: 1024, width: L(s.w, INT), height: L(s.h, INT) }, `${t}: at the picture's size`);
  // the model answers in colour, a touch tinted: the saved greys are the channel the RMA map takes
  const grey = (img, channel, t) => n('MaskToImage', { mask: L(n('ImageToMask', { image: L(img), channel }, `${t}: one channel`)) }, `${t}: grey`);
  const base = back(L(map('basecolor', 'albedo', true)), 'Base colour'), rough = grey(back(L(map('roughness', 'albedo')), 'Roughness'), 'red', 'Roughness');
  const height = back(L(map('height', 'depth', true)), 'Height'), ao = grey(back(L(map('ao', 'depth')), 'AO'), 'blue', 'AO');
  // Tatami's normal is OpenGL (green up; checked on a lit sphere), so Unreal gets the green channel flipped
  const ch = n('SplitImageChannels', { image: L(back(L(map('normal', 'normals', true)), 'Normal')) }, 'Normal: channels');
  const green = n('ComfySwitchNode', { switch: true, on_false: L(ch, 1), on_true: L(n('ImageInvert', { image: L(ch, 1) }, 'Normal: green flipped')) }, 'Normal convention (DirectX / OpenGL)');
  const normal = packRGB(n, s, L(ch, 0), L(green), L(ch, 2), 'Normal map');
  const metal = solid(n, s, 0x000000, 'Metallic (even)'); // Tatami makes no metalness map
  const rma = packRGB(n, s, L(rough), L(metal), L(ao), 'RMA (roughness, metallic, AO)');
  save(n, L(base), 'tatami_basecolor', 'Save base colour'); save(n, L(normal), 'tatami_normal', 'Save normal');
  n('SaveImageAdvanced', { images: L(height), filename_prefix: 'concept-app/tatami_height', format: 'png', 'format.bit_depth': '16-bit', 'format.input_color_space': 'sRGB', 'format.channels': 'grayscale (1 channel)' }, 'Save height (16-bit)');
  save(n, L(rough), 'tatami_roughness', 'Save roughness'); save(n, L(ao), 'tatami_ao', 'Save AO'); save(n, L(rma), 'tatami_rma', 'Save RMA');
  files['wf-pbr-tatami'] = { preset: {
    kind: 'workflow', group: 'Textures', label: 'PBR Maps (Tatami)', menuPath: 'Textures/PBR Maps (Tatami)', menuOrder: 5.5,
    source: 'COMFY-635: Comfy Tatami (Comfy-Org/Comfy-Tatami, Apache 2.0), graph as ComfyUI\'s template image_tatami_i2mat. In place of PBR Maps (CHORD), whose license is research-only.', output: 'image',
    description: 'AI material estimation with Comfy Tatami: base colour (lighting removed), normal, height (16-bit), roughness and AO from one texture, plus an Unreal RMA map (R = roughness, G = metallic, B = AO). Best quality, and fine for client work.',
    params: {
      green: { node: green, input: 'switch', type: 'enum', options: [false, true], default: true, label: 'Normal for', control: 'seg', labels: { false: 'OpenGL', true: 'Unreal (DirectX)' }, info: 'Which way the normal map\'s green channel points. Unreal uses DirectX; Blender, Substance, Unity and glTF use OpenGL.' },
      metal: { node: metal, input: 'color', type: 'enum', options: [0x000000, 0xFFFFFF], default: 0x000000, label: 'Metal', control: 'seg', labels: { 0: 'Off', 16777215: 'On' }, info: 'The metallic channel (green) of the RMA map, the same everywhere. Turn it on when the whole surface is bare metal. Tatami cannot tell metal from paint or rust in one picture, so paint a mask yourself for a mixed surface.' },
      tiling: { node: sides, input: 'direction', type: 'enum', options: ['auto', 'off', 'both', 'x', 'y'], default: 'auto', label: 'Tiling', control: 'seg', labels: { auto: 'Auto', off: 'Off', both: 'Both', x: 'Horizontal', y: 'Vertical' }, span2: true, info: 'Whether the maps repeat without a seam. Auto looks at the picture: if its edges already match, the maps match too; a normal photo is left alone. Use Make Seamless first to make a photo tile.' },
    },
    maxBatch: 1, vram: { estMB: 14500, basis: 'COMFY-635: 20.5 GB Qwen Image Edit 2509 int8, partly in system RAM, + 5 LoRAs one at a time', measuredMB: 15300, measuredOn: 'RTX 5080 16 GB, ComfyUI 0.50.0 (Dec 2026), whole card', measuredTime: '17 to 23 s for all maps' },
    info: { image: 'A texture or photo of a surface, front-on. Tatami works at 1024 on the long side; the maps are saved at the picture\'s own size.' },
  }, workflow: g };
}

// ---- Textures / Depth + Normal (MoGe) ----------------------------------------
{
  const { g, n } = graph();
  const img = n('LoadImage', { image: 'example.png' }, 'Photo or concept art #image');
    // batch 38: sky / invalid areas masked out (they came out blotchy and haloed the edges against them)
const geo = n('MoGeInference', { moge_model: L(n('LoadMoGeModel', { model_name: 'moge_2_vitl_normal_fp16.safetensors' }, 'Load MoGe')), image: L(img), resolution_level: 9, fov_x_degrees: 0, batch_size: 1, force_projection: true, apply_mask: true, refine_steps: 0 }, 'MoGe: estimate geometry');
  const depth = n('MoGeRender', { moge_geometry: L(geo), output: 'depth' }, 'Depth (white near)');
  const normal = n('MoGeRender', { moge_geometry: L(geo), output: 'normal_directx' }, 'Normal');
  save(n, L(depth), 'depth_map', 'Save depth'); save(n, L(normal), 'normal_map', 'Save normal');
  files['wf-depth-normal'] = { preset: {
    kind: 'workflow', group: 'Textures', label: 'Depth + Normal', menuPath: 'Textures/Depth + Normal', menuOrder: 7,
    source: 'Comfy UI Ideas doc, depth and normal estimation from images. MoGe-2 (installed, ComfyUI core nodes).', output: 'image',
    description: 'Depth and surface normals of a whole scene from one photo or piece of concept art (MoGe-2). The sky is left out, so it is black in the depth map and edges against it stay sharp.',
    params: {
      detail: { node: geo, input: 'resolution_level', also: [], type: 'int', min: 0, max: 9, default: 9, label: 'Detail', control: 'stepper', info: 'How much detail MoGe resolves: 9 is the most (and slowest), 0 the fastest.' },
      convention: { node: normal, input: 'output', type: 'enum', options: ['normal_directx', 'normal_opengl'], default: 'normal_directx', label: 'Normal for', control: 'seg', labels: { normal_directx: 'Unreal (DirectX)', normal_opengl: 'OpenGL' }, info: 'Which way the normal map\'s green channel points. Unreal uses DirectX; Blender, Substance, Unity and glTF use OpenGL.' },
    },
    maxBatch: 1, vram: { estMB: 2500, basis: 'MoGe-2 ViT-L fp16 (0.6 GB) at full detail' },
    info: { image: 'A photo or concept art of a scene or object. MoGe estimates its 3D shape: depth is white near, black far.' },
  }, workflow: g };
}

// ---- Textures / Photo to Texture ------------------------------------------------
{
  const q = read('qwen-edit-2511.json');
  const wf = structuredClone(q.workflow);
  wf['6']._meta.title = 'Photo #image';
  delete wf['12']; // its own Save: the edit goes on into the tiling + sizing below
  for (const k of ['17', '18', '19', '21']) delete wf[k]; // and its resize back to the input's shape
  // batch 38: a texture is square, so the edit works on a square centre crop of the photo (1 MP)
  wf['14'] = { inputs: { image: ['6', 0], upscale_method: 'lanczos', width: 1024, height: 1024, crop: 'center' }, class_type: 'ImageScale', _meta: { title: 'Square centre crop, 1 MP' } };
  const ids = Object.keys(wf).map(Number).filter(Number.isFinite);
  let next = Math.max(...ids) + 1;
  const n = (class_type, inputs, title) => { const id = String(next++); wf[id] = { inputs, class_type, _meta: { title } }; return id; };
  // Batch 39: the edit model often keeps an angled shot's perspective (rows tilted up to 9 degrees
  // and fanning). Four corners marked in the app straighten the photo first (no corners: it passes
  // through), and a deskew after the edit levels the lines that are left (straighten.py).
  const persp = n('ConceptPerspective', { image: L('6'), corners: '' }, 'Straighten: the 4 marked corners to a rectangle');
  wf['14'].inputs.image = L(persp);
  const edited = n('ConceptDeskew', { image: L('11'), max_degrees: 12 }, 'Level the lines (deskew)');
  wf['7']._meta.title = 'Edit (your notes + the texture instruction) #prompt';
  // Batch 38: tiled the way Make Seamless does it (pattern_tile.py): a clear repeat (bricks, tiles,
  // planks) is straightened and cropped to whole repeats; anything else is joined along the best
  // cut. The fade (Blend) doubled the mortar and bent the rows; the AI redraw smeared: both gone.
  const even = evenLight(n, L(edited));
  const pat = n('ConceptPatternTile', { image: L(even), direction: 'both', mode: 'auto', square: true }, 'Tile: whole repeats (or a cut join when there is no clear repeat)');
  const tile = n('ComfySwitchNode', { switch: true, on_false: L(edited), on_true: L(pat) }, 'Make it tile (on / off)');
  const um = n('UpscaleModelLoader', { model_name: '4x-UltraSharp.safetensors' }, 'Load Upscale Model');
  // The upscale model sees nothing past the border, so the sides that must meet came out different: give it
  // a border from the other side of the tile and cut that off again (Tiling Off: no border).
  const pad = n('ConceptWrapPad', { image: L(tile), direction: 'both', pixels: 32 }, 'Border from the other side');
  const up = n('ImageUpscaleWithModel', { upscale_model: L(um), image: L(pad) }, 'Upscale 4x (model)');
  const crop = n('ConceptWrapCrop', { image: L(up), original: L(tile), direction: 'both', pixels: 32 }, 'Border off again');
  const fit = n('ImageScale', { image: L(crop), upscale_method: 'lanczos', width: 2048, height: 2048, crop: 'disabled' }, 'Texture size (square)');
  n('SaveImage', { filename_prefix: 'concept-app/photo_texture', images: L(fit) }, 'Save Image');
  const p = q.preset.params;
  files['wf-photo-texture'] = { preset: {
    kind: 'workflow', group: 'Textures', label: 'Photo to Texture', menuPath: 'Textures/Photo to Texture', menuOrder: 0,
    source: 'Comfy UI Ideas doc, Camera to texture workflow. Qwen Image Edit 2511 (your notes + lighting removal) on a square crop, then the Make Seamless pattern / cut join and a model upscale. Batch 39: optional four marked corners straighten the photo before the edit, and a deskew levels the lines after it (straighten.py).', output: 'image',
    description: 'A phone photo of a surface in, a flat tiling texture out. Say which surface, what to keep and what to lose, e.g. "flatten the dented panel, keep every paint chip".',
    promptDefault: 'Use the main surface in the photo and keep all of its own detail, colours and pattern',
    assistant: 'This preset turns a photo of a surface into a flat tiling texture with an image-EDIT model. The prompt box does NOT describe a picture: it holds short edit notes saying what to keep and what to remove or change about the surface, as one or two imperative sentences. Example: "Flatten the dented metal panel underneath so the surface is perfectly flat and straight; keep the chipped paint and every chip exactly as it is." Separate the surface the user wants (paint, rust, wood grain, chips, stains) from the shape or object it sits on (dents, curves, bolts, edges, perspective). Name the surface to keep (e.g. "the grey wall tiles"): the app crops to it, straightens it and removes shadows, highlights and reflections, so do not repeat that. No style words, no camera words.',
    // Batch 27: the photo does not have to be straight-on or only the surface (about 80% of it is
    // enough): the edit crops to the surface the notes name and straightens it. Tested on an
    // angled photo of wall tiles with a ceiling vent and a wall edge in it: straight, level grout,
    // nothing else left (Lightning on; with Lightning off it stayed slanted more often).
    // "Show only" alone made the model zoom OUT into a whole room: "crop", "close-up" and
    // "filling the whole image edge to edge" keep it in.
    promptFormat: { template: '{text}. Show only that surface as a flat texture swatch: a straight-on, orthographic close-up of it alone, filling the whole image edge to edge, with nothing else visible (crop out anything that is not that surface). Pattern lines such as grout, joints, planks or bricks run perfectly horizontal and vertical, with no perspective. Same size, colours, pattern and detail as in the photo. Even, diffuse lighting: no shadows, highlights or reflections.' },
    params: {
      tiling: tilingParam(n, { dirs: [pat], wraps: [pad, crop], off: tile }),
      even: { node: even, input: 'switch', type: 'enum', options: [false, true], default: true, label: 'Even out lighting', control: 'seg', labels: { false: 'Off', true: 'On' }, when: { param: 'tiling', notIn: ['off'] }, info: 'Removes large-scale light and shadow left in the photo (one side lighter than the other), so the colour is the same across the whole texture. Small detail is kept.' },
      size: { node: fit, input: 'width', also: [{ node: fit, input: 'height' }], type: 'enum', options: [1024, 2048, 4096], default: 2048, label: 'Texture size', control: 'seg', labels: { 1024: '1K', 2048: '2K', 4096: '4K' }, info: 'Size of the finished square texture. It is enlarged with an upscale model (4x-UltraSharp), then fitted to this size.' },
      lightning: p.lightning, steps: p.steps, cfg: p.cfg,
    },
    corners: { node: persp, input: 'corners', image: '6' },
    maxBatch: 2, vram: { estMB: 15000, basis: 'qwen_image_edit_2511_fp8mixed (fp8) for the edit; the old 22 GB figure was a guess from before the 5080 tests', measuredMB: 15070, measuredOn: 'RTX 5080 16 GB + 96 GB RAM, ComfyUI 0.48.2 --fast (Dec 2026): peak at the largest settings', measuredMax: '35 s for a 4096 px tile with Lightning 4' }, files: q.preset.files, gguf: q.preset.gguf,
    info: { negative: 'Only used with Lightning off.', corners: 'Optional, for photos taken at an angle: drag the four dots onto the corners of the surface (any rectangle on it, such as a group of whole bricks). The photo is straightened to look straight-on before the texture is made, so the rows come out level instead of tilted or fanning. Skip it for straight-on photos: the lines are levelled after the edit anyway.', image: 'A photo of the surface. It does not have to be straight-on: the surface should fill most of the picture (about 80%), and the rest (ceiling, edges, other things) is cropped away. Take it with the Import button or the Camera button.', prompt: 'Name the surface and say what to keep and what to lose, in plain words: "the grey wall tiles", "flatten the dented panel underneath, keep the chipped paint and every chip", "remove the screws", "make the planks run horizontally". Lighting is removed anyway. Leave empty to keep everything. The prompt assistant can help word it.' },
  }, workflow: wf };
}

// ---- Models / Audio: Stable Audio 3 Small SFX ------------------------------------
{
  const { g, n } = graph();
  const ck = n('CheckpointLoaderSimple', { ckpt_name: 'stable_audio_3_small_sfx.safetensors' }, 'Load Checkpoint');
  const clip = n('CLIPLoader', { clip_name: 't5gemma_b_b_ul2.safetensors', type: 'stable_audio', device: 'default' }, 'Load text encoder (T5Gemma)');
  const pos = n('CLIPTextEncode', { text: '', clip: L(clip) }, 'Sound #prompt');
  const neg = n('CLIPTextEncode', { text: '', clip: L(clip) }, 'Negative');
  const lat = n('EmptyLatentAudio', { seconds: 6, batch_size: 1 }, 'Length');
  const ks = n('KSampler', { seed: 0, steps: 8, cfg: 1, sampler_name: 'lcm', scheduler: 'simple', denoise: 1, model: L(ck, 0), positive: L(pos), negative: L(neg), latent_image: L(lat) }, 'KSampler');
  const dec = n('VAEDecodeAudio', { samples: L(ks), vae: L(ck, 2) }, 'VAE Decode Audio');
  // batch 38: the decoder's own level left loud takes over full scale (clipped), and the sound
  // stopped dead at the end of the length: peak at -1 dB, a short fade in and a fade out
  const fin = n('ConceptAudioFinish', { audio: L(dec), level: 'peak', peak_db: -1, fade_in_ms: 5, fade_out_ms: 250, sample_rate: 0 }, 'Finish: level and fades');
  n('SaveAudioAdvanced', { filename_prefix: 'concept-app/sfx', format: 'mp3', 'format.quality': 'V0', audio: L(fin) }, 'Save Audio');
  files['sa3-small-sfx'] = { preset: {
    kind: 'model', group: 'Audio', label: 'Stable Audio 3 SFX', menuPath: 'Audio/Sound Effects/Stable Audio 3', menuOrder: 1, // batch 27: Audio sub sections
    source: 'Stability AI Stable Audio 3 Small SFX (Comfy-Org/stable-audio-3 repackage), graph as ComfyUI\'s Stable Audio 3 template; settings from the upstream small-sfx example (8 steps, cfg 1). Stability AI Community License.', output: 'audio',
    description: 'Sound effects and short ambiences from a description (Stable Audio 3 Small SFX): impacts, whooshes, doors, machines, room tone. Up to 2 minutes. Weaker on music and very specific sounds.',
    promptHint: 'Describe the sound…',
    params: {
      seconds: { node: lat, input: 'seconds', type: 'number', min: 1, max: 120, step: 0.5, default: 6, label: 'Length', control: 'slider', format: 's', info: 'Length of the sound in seconds (up to 2 minutes). Short one-shots: 1-5 s; ambiences: 20 s or more. The last quarter second fades out.' },
      // batch 38: moved here from Sound FX from Prompt (retired)
      takes: { node: lat, input: 'batch_size', type: 'enum', options: [1, 2, 4, 8], default: 1, label: 'Takes', control: 'seg', info: 'How many different versions of the sound to make in one run, to pick the best from.' },
      steps: { node: ks, input: 'steps', type: 'int', min: 4, max: 16, default: 8, label: 'Steps', control: 'stepper', info: 'Refinement passes. The model is made for about 8.' },
    },
    maxBatch: 1, vram: { estMB: 6000, basis: '0.6B model (2.3 GB fp32) + T5Gemma encoder (1.2 GB)' },
    files: [{ folder: 'checkpoints', file: 'stable_audio_3_small_sfx.safetensors' }, { folder: 'text_encoders', file: 't5gemma_b_b_ul2.safetensors' }],
    info: { prompt: 'Describe the sound and where it happens: "heavy metal door slam in a concrete hallway", "distant thunder rumble, light rain", "sci-fi UI beep, short". Raise Takes for versions to pick from.' },
  }, workflow: g };
}

// ---- Models / Audio: Chatterbox Voice Swap ------------------------------------------
{
  const { g, n } = graph();
  const src = n('LoadAudio', { audio: 'recording.wav' }, 'Your recording');
  const target = n('LoadAudio', { audio: 'voice_sample.wav' }, 'Target voice');
  // batch 38: Chatterbox keeps results by recording length only, so a new target voice or a new
  // recording of the same length gave the last result back; Unique Length changes that key
  const uniq = n('ConceptAudioUnique', { audio: L(src), other: L(target) }, 'New clip for the cache');
  const vc = n('ChatterboxVC', { model_pack_name: 'chatterbox', source_audio: L(uniq), target_voice_audio: L(target), n_timesteps: 10, temperature: 1, flow_cfg_scale: 1.0, use_watermark: false, device: 'default', dtype: 'auto', attention_mode: 'sdpa', refinement_passes: 1, max_chunk_duration: 30, chunk_method: 'smart' }, 'Chatterbox voice conversion');
  const fin = n('ConceptAudioFinish', { audio: L(vc), level: 'peak', peak_db: -1, fade_in_ms: 0, fade_out_ms: 0, sample_rate: 48000 }, 'Level, 48 kHz');
  n('SaveAudio', { filename_prefix: 'concept-app/voice_swap', audio: L(fin) }, 'Save Audio');
  files['chatterbox-voice-swap'] = { preset: {
    kind: 'model', group: 'Audio', label: 'Chatterbox Voice Swap', menuPath: 'Audio/Voice Swap/Chatterbox Voice Swap', menuOrder: 1, // batch 27: Audio sub sections
    source: 'Comfy UI Ideas doc, Audio: dialogue, option B (voice conversion). ChatterboxVC from ComfyUI-ChatterboxTTS (installed), zero-shot.', output: 'audio',
    description: 'Record a line yourself with the exact performance you want, then swap only the voice (Chatterbox voice conversion, no training): timing, pitch, slurring and emphasis carry over. Only use voices you have permission to use.',
    inputs: [
      { kind: 'audio', node: src, input: 'audio', label: 'Your recording' },
      { kind: 'audio', node: target, input: 'audio', label: 'Target voice' },
    ],
    params: {
      likeness: { node: vc, input: 'flow_cfg_scale', type: 'number', min: 0.3, max: 1.5, step: 0.05, default: 1.0, label: 'Voice likeness', control: 'slider', info: 'How closely it copies the target voice. Higher sounds more like the target but can lose naturalness.' },
      passes: { node: vc, input: 'refinement_passes', type: 'int', min: 1, max: 5, default: 1, label: 'Passes', control: 'stepper', info: 'Runs the conversion again on its own result to move further toward the target voice. More than 3 or so starts to distort.' },
      steps: { node: vc, input: 'n_timesteps', type: 'int', min: 4, max: 30, default: 10, label: 'Steps', control: 'stepper', info: 'Refinement passes inside each conversion. 10 is the default; more is slower and only slightly cleaner.' },
    },
    maxBatch: 1, vram: { estMB: 3500, basis: 'Chatterbox S3Gen + voice encoder (as the Chatterbox TTS preset)' },
    info: { audio: 'Your recording: the line performed the way you want it (record it with the Record button, dry, in a quiet room). Target voice: 10-20 s of clean speech in the voice to end up with, no music or room echo; a longer sample gets closer to the voice.' },
  }, workflow: g };
}

// ---- batch 8 helpers: graft one preset's graph into another -----------------------
/** Copies graph `add` into `into` with every id prefixed (links inside it follow);
 *  `swap` maps an old id of `add` to a link that replaces every use of it. */
function graft(into, add, prefix, swap = {}) {
  const id = (x) => `${prefix}${x}`;
  for (const [k, node] of Object.entries(add)) {
    if (k in swap) continue;
    const inputs = Object.fromEntries(Object.entries(node.inputs).map(([n, v]) => [n, Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'number' ? (v[0] in swap ? swap[v[0]] : [id(v[0]), v[1]]) : v]));
    into[id(k)] = { ...structuredClone(node), inputs };
  }
  return id;
}
/** A preset's params with their node ids moved by graft(). */
const moveParams = (params, id) => Object.fromEntries(Object.entries(structuredClone(params)).map(([k, p]) => [k, { ...p, node: id(p.node) }]));

// ---- 3D Assets / Photo to 3D Model (batch 8) ----------------------------------------
// A phone photo of an object -> Qwen Image Edit 2511 cleans it up (lighting off,
// the object alone on a plain background, nothing else changed) -> Hunyuan3D 2.1
// (its background removal + mesh). The clean-up is a lazy switch: Off feeds the
// photo straight into Hunyuan3D.
{
  const q = read('qwen-edit-2511.json'), hy = read('hunyuan3d-21.json');
  const wf = structuredClone(q.workflow);
  delete wf['12']; // the cleaned picture is not saved: the model is the result
  for (const k of ['17', '18', '19', '21']) delete wf[k];
  wf['6']._meta.title = 'Object photo #image';
  wf['7']._meta.title = 'Clean-up notes #prompt';
  wf['30'] = { inputs: { switch: true, on_false: ['6', 0], on_true: ['11', 0] }, class_type: 'ComfySwitchNode', _meta: { title: 'Clean up the photo (on/off)' } };
  const id = graft(wf, hy.workflow, 'm', { 2: ['30', 0] });
  wf[id('10')].inputs.filename_prefix = 'concept-app/photo_to_3d';
  // COMFY-169: optional Direct3D-V3 refine of the coarse mesh (Refine shape with Direct3D, off by default): the cleaned photo
  // and its BiRefNet mask are the front view; a switch picks the refined mesh for Max faces and the save.
  const add = (key, class_type, inputs, title) => { wf[key] = { inputs, class_type, _meta: { title } }; return key; };
  add('d1', 'CLIPVisionLoader', { clip_name: 'dino_v3_vit_h_bf16.safetensors' }, 'Direct3D refine: load DINOv3 ViT-H');
  add('d2', 'UNETLoader', { unet_name: 'direct3d_v3_1.1_512_bf16.safetensors', weight_dtype: 'default' }, 'Direct3D refine: load Direct3D-V3 1.1 (stage)');
  add('d3', 'Direct3DV3Conditioning', { clip_vision: L('d1'), resolution: '512', mesh: [id('19:9'), 0], front_image: ['30', 0], front_mask: [id('21'), 0] }, 'Direct3D refine: conditioning (coarse mesh + cleaned photo + mask)');
  add('d4', 'KSampler', { seed: 0, steps: 20, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 0.6, model: L('d2'), positive: L('d3', 0), negative: L('d3', 1), latent_image: L('d3', 2) }, 'Direct3D refine: KSampler');
  add('d5', 'Direct3DV3Decode', { samples: L('d4') }, 'Direct3D refine: decode');
  add('d6', 'ComfySwitchNode', { switch: false, on_false: [id('19:9'), 0], on_true: L('d5') }, 'Refine shape with Direct3D (on / off)');
  wf[id('26')].inputs.mesh = L('d6');
  const DM = (r) => `direct3d_v3_1.1_${r}_bf16.safetensors`;
  const stageSet = (r) => [{ node: 'd3', input: 'resolution', value: String(r) }, { node: 'd2', input: 'unet_name', value: DM(r) }];
  const refineParams = {
    d3dRefine: { node: 'd6', input: 'switch', type: 'enum', options: [false, true], default: false, label: 'Refine shape with Direct3D', control: 'seg', labels: { false: 'Off', true: 'On' }, span2: true, info: 'On: the mesh is refined by Direct3D-V3 1.1 from the cleaned photo before it is saved, for finer surface detail. Slower; needs the Direct3D files (about 5 GB). Off: the mesh as Hunyuan3D 2.1 builds it.' },
    d3dStage: { node: 'd3', input: 'resolution', type: 'enum', options: ['512', '1024', '1536'], default: '512', label: 'Refine detail', control: 'seg', labels: { 512: '512', 1024: '1024', 1536: '1536' }, set: { 512: stageSet(512), 1024: stageSet(1024), 1536: stageSet(1536) }, when: { param: 'd3dRefine', is: true }, info: 'The grid the shape is refined on. 512 is fast; 1024 and 1536 keep finer detail and take longer.' },
    d3dStrength: { node: 'd4', input: 'denoise', type: 'number', min: 0.2, max: 1, step: 0.05, default: 0.6, label: 'Refine strength', control: 'slider', when: { param: 'd3dRefine', is: true }, info: 'How far the refine may move away from the Hunyuan3D shape. Low keeps it and only sharpens; 1 redraws it from the picture alone.' },
  };
  const hp = moveParams(hy.preset.params, id);
  // Steps and Guidance on this form are Hunyuan3D's, so Lightning also sets the clean-up's own
  const ql = q.preset.params.lightning, STEPS = { 4: [4, 1], 8: [8, 1], off: [40, 4] };
  const cleanLightning = {
    ...ql, when: { param: 'cleanup', is: true },
    set: Object.fromEntries(Object.entries(ql.set).map(([o, list]) => [o, [...list, { node: '10', input: 'steps', value: STEPS[o][0] }, { node: '10', input: 'cfg', value: STEPS[o][1] }]])),
    info: 'Speed of the photo clean-up. 4-step (the default): a few seconds. 8-step: about twice as long, with a little more fine detail. Off: the full model at 40 steps, much slower; the negative prompt only takes effect then.',
  };
  files['wf-photo-to-3d'] = { preset: {
    kind: 'workflow', group: '3D Assets', label: 'Photo to 3D Model', menuPath: '3D Assets/Photo to 3D Model', menuOrder: 1,
    source: 'Batch 8 (1123 Change List): Qwen Image Edit 2511 clean-up (as Remove Lighting) feeding the Hunyuan3D 2.1 preset.', output: '3d',
    description: 'A phone photo of an object in, an untextured 3D model (GLB) out. The photo is cleaned up first (Qwen Image Edit 2511: lighting and shadows removed, the object alone on a plain background), then Hunyuan3D 2.1 builds the mesh.',
    promptDefault: 'keep the object exactly as it is',
    promptFormat: { template: '{text}. Show only this one object, whole and centered, on a plain white background. Remove the background, other objects, shadows, highlights and reflections: even, diffuse lighting from every side. Keep exactly the same shape, proportions, colours and details.' },
    params: {
      cleanup: { node: '30', input: 'switch', type: 'enum', options: [false, true], default: true, label: 'Clean up photo', control: 'seg', labels: { false: 'Off', true: 'On' }, span2: true, info: 'On: the photo is cleaned up first (lighting removed, the object alone on a plain background) with Qwen Image Edit 2511, which gives Hunyuan3D a clearer shape. Off: the photo goes straight in (faster; fine for renders or studio shots).' },
      lightning: cleanLightning,
      ...hp,
      ...refineParams,
    },
    pruneSwitches: true,
    maxBatch: 1, vram: { estMB: 16000, basis: 'Qwen Image Edit 2511 (as its preset), offloaded before Hunyuan3D 2.1 (~9 GB)', ramMB: 18000, measuredMB: 14900, measuredOn: 'RTX 5080 16 GB + 96 GB RAM, ComfyUI 0.48.2 --fast (Dec 2026): peak at the largest settings', measuredMax: '70 s at detail 384, 520k faces' }, gguf: q.preset.gguf,
    info: { negative: 'Only used with Lightning off.', image: 'A photo of one object, as much of it in view as possible (a three-quarter view shows the most shape). Take it with the + button or the Camera button.', prompt: 'Optional notes for the clean-up: what to keep or fix, e.g. "remove the hand holding it", "keep the sticker on the side". Leave empty to keep the object as it is.' },
  }, workflow: wf };
}

// 2026-12-07: Voice from Prompt (wf-voice-line-swap) removed: it gave the same output as
// VoxCPM2 Text to Speech with a voice sample.

// Batch 32: "Voice Line with Sound" (wf-voice-line-sfx, a line mixed over a sound bed) is gone:
// The owner wants voice and sound effects kept separate.

// 2026-12-07: Sound FX from Prompt (wf-sfx-set) removed; its Takes setting is on Stable Audio 3 SFX.

// ---- Concept / Concept Looks (batch 32: five presets in one) -------------------------
// One entry with two settings: Guide (Edges / Depth / Depth pass / Pose) and Model
// (Z-Image Turbo / FLUX.1 Dev; Qwen-Image was taken out 2026-12-07: it ignored every
// guide). The old graphs are grafted in whole
// (Z-Image edges, depth and pose, FLUX.1 Dev, Qwen-Image) around one picture and one
// prompt, and switches pick the branch. The manifest's "pruneSwitches" makes the app
// resolve those switches before queueing and drop every branch that is not used, so
// ComfyUI only sees (and checks the files of) the model you picked; "branches" makes the
// server keep only the models that are installed (lib/presets.js).
{
  const g = {};
  let next = 1;
  const n = (class_type, inputs, title) => { const id = `c${next++}`; g[id] = { inputs, class_type, _meta: { title } }; return id; };
  const img = n('LoadImage', { image: 'example.png' }, 'Render or photo #image');
  const prompt = n('PrimitiveString', { value: '' }, 'Look #prompt');
  const guideSet = n('PrimitiveString', { value: 'edges' }, 'Guide by (setting)');
  const modelSet = n('PrimitiveString', { value: 'zimage' }, 'Model (setting)');
  const src = {
    ze: concept.edges, zd: concept.depth, zp: read('wf-concept-pose.json'),
    fx: read('wf-concept-flux.json'),
  };
  const out = {}, ids = {}, P = {};
  for (const [pre, f] of Object.entries(src)) {
    const wf = f.workflow;
    const load = Object.keys(wf).find((k) => wf[k].class_type === 'LoadImage');
    const saveK = Object.keys(wf).find((k) => wf[k].class_type === 'SaveImage');
    const id = graft(g, wf, `${pre}_`, { [load]: [img, 0], [saveK]: null });
    const pk = Object.keys(wf).find((k) => /#prompt/.test(wf[k]._meta.title));
    g[id(pk)].inputs.text = [prompt, 0];
    g[id(pk)]._meta.title = wf[pk]._meta.title.replace(/\s*#prompt/, '');
    out[pre] = [id(wf[saveK].inputs.images[0]), 0];
    ids[pre] = id; P[pre] = f.preset.params;
  }
  // which branch: Z-Image edges / depth / pose by the guide, then FLUX or Qwen by the model
  const zDepth = n('ComfySwitchNode', { switch: false, on_false: out.ze, on_true: out.zd }, 'Z-Image: edges or depth');
  const zPose = n('ComfySwitchNode', { switch: false, on_false: [zDepth, 0], on_true: out.zp }, 'Z-Image: or pose');
  const isFlux = n('ComfySwitchNode', { switch: false, on_false: [zPose, 0], on_true: out.fx }, 'Model: or FLUX.1 Dev');
  n('SaveImage', { filename_prefix: 'concept-app/concept_looks', images: [isFlux, 0] }, 'Save Image');
  const mv = (pre, t) => ({ ...t, node: ids[pre](t.node) });
  const zdSource = ids.zd(P.zd.source.node);
  const guideFor = (v) => [
    { node: zDepth, input: 'switch', value: v === 'depth' || v === 'pass' },
    { node: zPose, input: 'switch', value: v === 'pose' },
    { node: zdSource, input: 'switch', value: v === 'depth' },
    ...P.fx.guide.set[v].map((t) => mv('fx', t)), { node: ids.fx(P.fx.guide.node), input: 'value', value: v },
  ];
  const GUIDES = ['edges', 'depth', 'pass', 'pose'];
  // 2026-12-07: FLUX.1 Dev Pose at 0.7 / release 0.8 lost a crossed back leg in 4 of 4 tries;
  // 0.9 / 0.9 kept it on both test seeds (the skeleton itself had both legs).
  const FLUX_POSE = { 'flux/pose': { default: 0.9 } }, FLUX_POSE_RELEASE = { 'flux/pose': { default: 0.9 } };
  const zOnly = { param: 'model', is: 'zimage' };
  const params = {
    model: {
      node: modelSet, input: 'value', type: 'enum', options: ['zimage', 'flux'], default: 'zimage', label: 'Model', control: 'seg', span2: true,
      labels: { zimage: 'Z-Image Turbo', flux: 'FLUX.1 Dev' },
      set: {
        zimage: [{ node: isFlux, input: 'switch', value: false }],
        flux: [{ node: isFlux, input: 'switch', value: true }],
      },
      info: 'Z-Image Turbo (default): fast, 8 steps, made for quick rounds of looks. FLUX.1 Dev: slower (24 steps) with more fine detail and better hands; its license is non-commercial, so not for client or broadcast work.',
    },
    guide: {
      node: guideSet, input: 'value', type: 'enum', options: GUIDES, default: 'edges', label: 'Guide by', control: 'seg', span2: true,
      labels: { edges: 'Edges', depth: 'Depth', pass: 'Depth pass', pose: 'Pose' },
      set: Object.fromEntries(GUIDES.map((v) => [v, guideFor(v)])),
      info: 'What the picture keeps from your render or photo. Edges: outlines and panel lines (canny). Depth: the shapes and distances, worked out from a normal render. Depth pass: the picture already is a depth pass (white near) from Cinema 4D or Redshift. Pose: a person\'s pose, so a figure keeps its stance in a new look.',
    },
    strength: {
      node: ids.ze(P.ze.strength.node), input: 'strength', also: [mv('zd', { node: P.zd.strength.node, input: 'strength' }), mv('zp', { node: P.zp.strength.node, input: 'strength' }), mv('fx', { node: P.fx.strength.node, input: 'strength' })],
      type: 'number', min: 0.3, max: 1.2, step: 0.05, default: 0.75, label: 'Follow layout', control: 'slider',
      // 2026-12-07 check: Z-Image at 0.75 lost the layout with Depth and kept only half a pose; 1.0 held both
      modes: { param: 'model', and: 'guide', values: { zimage: { default: 0.75 }, 'zimage/depth': { default: 1 }, 'zimage/pose': { default: 1 }, flux: { default: P.fx.strength.default }, ...FLUX_POSE } },
      info: 'How strictly the picture follows the guide. Too high copies the render too literally (flat grey surfaces); too low and the layout drifts. Each model and guide starts at the value that held the layout in testing.',
    },
    release: {
      node: ids.ze(P.ze.release.node), input: 'end_percent', also: [mv('zd', { node: P.zd.release.node, input: 'end_percent' }), mv('zp', { node: P.zp.release.node, input: 'end_percent' }), mv('fx', { node: P.fx.release.node, input: 'end_percent' })],
      type: 'number', min: 0.4, max: 1, step: 0.05, default: 1, label: 'Release at', control: 'slider',
      modes: { param: 'model', and: 'guide', values: { zimage: { default: 1 }, flux: { default: P.fx.release.default }, ...FLUX_POSE_RELEASE } },
      info: 'When the guide lets go, as a share of the steps. 1 = guided to the end. Lower (0.6-0.8) lets the last steps add free detail on top of the fixed layout.',
    },
    detail: {
      node: ids.ze(P.ze.detail.node), input: 'low_threshold', also: [mv('fx', { node: P.fx.detail.node, input: 'low_threshold' })],
      type: 'number', min: 0.05, max: 0.5, step: 0.05, default: 0.2, label: 'Edge detail', control: 'slider', when: { param: 'guide', is: 'edges' },
      info: 'Edges only: which edges count. Lower picks up fine panel lines and texture edges; higher keeps only the strong silhouettes.',
    },
    pose: { ...mv('zp', P.zp.source), label: 'Pose from', when: { all: [zOnly, { param: 'guide', is: 'pose' }] } },
    patch: { ...mv('ze', P.ze.patch), also: [mv('zd', { node: P.zd.patch.node, input: 'name' }), mv('zp', { node: P.zp.patch.node, input: 'name' })], when: zOnly },
    steps: {
      node: ids.ze(P.ze.steps.node), input: 'steps', also: [mv('zd', { node: P.zd.steps.node, input: 'steps' }), mv('zp', { node: P.zp.steps.node, input: 'steps' }), mv('fx', { node: P.fx.steps.node, input: 'steps' })],
      type: 'int', min: 6, max: 40, default: 8, label: 'Steps', control: 'stepper', when: { param: 'model', in: ['zimage', 'flux'] },
      modes: { param: 'model', values: { zimage: { min: 6, max: 12, default: 8 }, flux: { min: 12, max: 40, default: 24 } } },
      info: 'Refinement passes. Z-Image Turbo and its ControlNet are made for 8; FLUX.1 Dev is usually run at 20-30.',
    },
    guidance: { ...mv('fx', P.fx.guidance), when: { param: 'model', is: 'flux' } },
  };
  // the old branch-level "Pose from" default stays: a photo (DWPose finds the pose)
  files['wf-concept-looks'] = { preset: {
    kind: 'workflow', group: 'Concept', label: 'Concept Looks', menuPath: 'Concept/Concept Looks', menuOrder: 1,
    source: 'Batch 32: the Concept Looks presets in one. Z-Image Turbo + Z-Image-Turbo-Fun-Controlnet-Union 2.1 (edges, MoGe depth, DWPose); FLUX.1 Dev + Shakker Labs ControlNet Union Pro 2.0 (Depth Anything 3, DWPose). Qwen-Image taken out 2026-12-07 (it ignored the guide).', output: 'image',
    description: 'Keeps the camera and layout of a greybox, render, depth pass or photo of a person and changes the look from your prompt.',
    params, maxBatch: 8, pruneSwitches: true, branches: { param: 'model' },
    vram: { estMB: 20500, basis: 'the bigger of the two: Z-Image Turbo bf16 12.3 GB + ControlNet patch 6.7 GB; ComfyUI keeps what does not fit on the GPU in system RAM', ramMB: 10000, measuredMB: 15030, measuredOn: 'RTX 5080 16 GB + 96 GB RAM, ComfyUI 0.48.2 --fast (Dec 2026): peak at the largest settings', measuredMax: '23 s with Z-Image or Flux' },
    gguf: src.fx.preset.gguf ? { ...src.fx.preset.gguf, node: ids.fx(src.fx.preset.gguf.node) } : undefined,
    info: { image: 'A frame from Cinema 4D (greybox or rough Redshift lighting), a depth pass (white near, black far), or a photo of a person for Pose. Its shape (fitted to about 1 MP) is the shape of the result.', prompt: 'The look: materials, lighting and mood, e.g. "broadcast studio set, brushed steel, warm LED strips, glossy black floor, haze". Ten variations of one camera angle: raise Batch.' },
  }, workflow: g };
  if (!files['wf-concept-looks'].preset.gguf) delete files['wf-concept-looks'].preset.gguf;
}

// ---- Sound / Change My Voice (batch 32) -----------------------------------------------
// Record a line, describe the voice you want. Qwen3-TTS VoiceDesign (TTS Audio Suite's
// Voice Designer) makes a short sample in the described voice; Chatterbox voice conversion
// then turns your recording into that voice, keeping your timing, pacing and inflection.
{
  const { g, n } = graph();
  const rec = n('LoadAudio', { audio: 'recording.wav' }, 'Your recording');
  const desc = n('PrimitiveString', { value: '' }, 'Voice to sound like #prompt');
  const eng = n('Qwen3TTSEngineNode', { model_variant: 'Voice Design - 1.7B VoiceDesign', device: 'auto', voice_preset: 'None (Zero-shot / Custom)', language: 'English', instruct: '', top_k: 50, top_p: 1, temperature: 0.9, repetition_penalty: 1.05, max_new_tokens: 2048, runtime_mode: '⚠️ Shared Runtime' }, 'Qwen3-TTS engine (VoiceDesign)');
  const design = n('UnifiedVoiceDesignerNode', { TTS_engine: L(eng), reference_text: 'The quick brown fox jumps over the lazy dog. I have been waiting here all day, and honestly, I am not sure anyone is coming. Still, it is a lovely evening.', seed: 0, voice_instruction: L(desc) }, 'Design the voice (sample)');
  const uniq = n('ConceptAudioUnique', { audio: L(rec), other: L(design, 1) }, 'New clip for the cache'); // batch 38: as Voice Swap
  const vc = n('ChatterboxVC', { model_pack_name: 'chatterbox', source_audio: L(uniq), target_voice_audio: L(design, 1), n_timesteps: 10, temperature: 1, flow_cfg_scale: 1.0, use_watermark: false, device: 'default', dtype: 'auto', attention_mode: 'sdpa', refinement_passes: 1, max_chunk_duration: 30, chunk_method: 'smart' }, 'Swap to the designed voice');
  const fin = n('ConceptAudioFinish', { audio: L(vc), level: 'peak', peak_db: -1, fade_in_ms: 0, fade_out_ms: 0, sample_rate: 48000 }, 'Level, 48 kHz');
  n('SaveAudio', { filename_prefix: 'concept-app/change_my_voice', audio: L(fin) }, 'Save Audio');
  files['wf-change-my-voice'] = { preset: {
    kind: 'workflow', group: 'Sound', label: 'Change My Voice', menuPath: 'Sound/Change My Voice', menuOrder: 3,
    source: 'Batch 32: Qwen3-TTS 1.7B VoiceDesign (TTS Audio Suite Voice Designer) makes a sample of the described voice, then Chatterbox voice conversion (as Chatterbox Voice Swap).', output: 'audio',
    description: 'Record yourself saying a line, then describe the voice you want ("gravelly old pirate", "bright young woman, British"). Your timing, pacing and inflection stay exactly as you performed them; only the voice changes.',
    inputs: [{ kind: 'audio', node: rec, input: 'audio', label: 'Your recording' }],
    params: {
      likeness: { node: vc, input: 'flow_cfg_scale', type: 'number', min: 0.3, max: 1.5, step: 0.05, default: 1.0, label: 'Voice likeness', control: 'slider', info: 'How closely it copies the described voice. Higher sounds more like it but can lose naturalness.' },
      passes: { node: vc, input: 'refinement_passes', type: 'int', min: 1, max: 5, default: 1, label: 'Passes', control: 'stepper', info: 'Runs the conversion again on its own result to move further toward the voice. More than 3 or so starts to distort.' },
      language: { node: eng, input: 'language', type: 'enum', options: ['English', 'Spanish', 'French', 'German', 'Italian', 'Portuguese', 'Japanese', 'Korean', 'Chinese', 'Russian'], default: 'English', label: 'Voice language', control: 'select', info: 'The language the designed voice speaks in its sample. Pick the language of your recording, so the accent fits.' },
    },
    promptDefault: 'A warm, clear adult voice with natural pacing',
    maxBatch: 4, vram: { estMB: 9000, basis: 'Qwen3-TTS 1.7B VoiceDesign (~4.5 GB in bf16), then Chatterbox S3Gen + voice encoder (~3.5 GB)' },
    info: { audio: 'Your recording: the line performed exactly the way you want it (record it with the Record button, dry, in a quiet room).', prompt: 'Describe the voice to end up with: age, gender, accent, tone, texture. E.g. "a gravelly old pirate, deep and rough", "a bright, friendly young woman with a light British accent". Raise Batch to hear a few different takes on the voice.' },
  }, workflow: g };
}

// ---- Models / Audio: MiniMax Music 3 (COMFY-637) ------------------------------------------
// Graph as ComfyUI's template audio_minimax_music_3. The text encoder writes the song (and decides where it ends:
// Length is a ceiling), KSampler draws it. preset.song: the app turns a short style text into the description
// layout the model was made for and fills lyrics that are too short for the length (app/js/lib/song-words.js).
{
  const { g, n } = graph();
  const unet = n('UNETLoader', { unet_name: 'minimax_music3_dit_int8_convrot.safetensors', weight_dtype: 'default' }, 'Load MiniMax Music 3');
  const clip = n('CLIPLoader', { clip_name: 'minimax_music3_text_encoder_pruned_int8_convrot.safetensors', type: 'minimax', device: 'default' }, 'Load text encoder');
  const vae = n('VAELoader', { vae_name: 'minimax_music3_dav.safetensors' }, 'Load VAE');
  const cap = n('PrimitiveStringMultiline', { value: '' }, 'Style #prompt');
  const lyr = n('PrimitiveStringMultiline', { value: '[instrumental]' }, 'Lyrics');
  const dur = n('PrimitiveFloat', { value: 60 }, 'Maximum length (s)');
  const seed = n('SeedNode', { seed: 0 }, 'Seed');
  const enc = n('MiniMaxMusic3TextEncode', { clip: L(clip), caption: L(cap), lyrics: L(lyr), seed: L(seed), max_duration: L(dur), cfg_scale: 1.7, top_k: 50 }, 'MiniMax Music3 Text Encode (writes the song)');
  const neg = n('ConditioningZeroOut', { conditioning: L(enc, 0) }, 'Conditioning Zero Out');
  const lat = n('EmptyMiniMaxMusic3LatentAudio', { seconds: L(enc, 1), batch_size: 1 }, 'Empty latent (real length)');
  const ks = n('KSampler', { seed: L(seed), steps: 30, cfg: 1.7, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: L(unet), positive: L(enc, 0), negative: L(neg), latent_image: L(lat) }, 'KSampler');
  const dec = n('VAEDecodeAudio', { samples: L(ks), vae: L(vae) }, 'VAE Decode Audio');
  const fin = n('ConceptAudioFinish', { audio: L(dec), level: 'peak', peak_db: -1, fade_in_ms: 0, fade_out_ms: 1500, sample_rate: 0 }, 'Finish: level and fade out');
  n('SaveAudioAdvanced', { filename_prefix: 'concept-app/minimax_music3', format: 'mp3', 'format.quality': 'V0', audio: L(fin) }, 'Save Audio');
  files['minimax-music-3'] = { preset: {
    kind: 'model', group: 'Audio', label: 'MiniMax Music 3', menuPath: 'Audio/Music/MiniMax Music 3', menuOrder: 2,
    source: 'COMFY-637: MiniMax-Music3 (int8 convrot files), graph as ComfyUI\'s template audio_minimax_music_3. In place of ACE Music V1 Flash. License: a commercial product that uses it must show the name MiniMax-Music3 on screen.', output: 'audio',
    description: 'A full song with a richer, more complex arrangement, from a style and lyrics (MiniMax-Music3). Type the words in Lyrics; leave [instrumental] there for no vocals.',
    promptHint: 'Describe the music…',
    params: {
      lyrics: { node: lyr, input: 'value', type: 'text', default: '[instrumental]', whenEmpty: '[instrumental]', label: 'Lyrics', open: true, control: 'text', info: 'The words to sing, with [Verse] and [Chorus] on their own lines ([Intro], [Pre-Chorus], [Bridge], [Instrumental], [Solo] and [Outro] work too). Leave it empty or put [instrumental] for no vocals. If the words are too short for the length, instrumental sections are added and then the chorus is sung again, because this model ends a song when its words run out; the app tells you when it repeats the chorus.' },
      seconds: { node: dur, input: 'value', type: 'number', min: 10, max: 300, step: 5, default: 60, label: 'Maximum length', control: 'slider', format: 's', info: 'A ceiling, not an exact length: the model decides where the song ends, at or under this. For an exact length use ACE-Step 1.5 XL. The last 1.5 s fade out.' },
      steps: { node: ks, input: 'steps', type: 'int', min: 15, max: 50, default: 30, label: 'Steps', control: 'stepper', info: 'Refinement passes. The model is made for 30.' },
    },
    song: { caption: cap, lyrics: lyr, seconds: dur },
    maxBatch: 4, vram: { estMB: 14500, basis: 'COMFY-637: 9.2 GB int8 text encoder, then 2.5 GB int8 model + VAE', measuredMB: 15800, measuredOn: 'RTX 5080 16 GB, ComfyUI 0.50.0 (Dec 2026), whole card', measuredTime: '53 to 55 s for a 60 s song at 30 steps' },
    info: { prompt: 'Describe the sound, not the words: genre, tempo, key, mood, the voice and the instruments ("pop ballad, 76 BPM, G major, intimate female vocals, piano and warm strings"). The more specific, the closer it gets. You can also write the model\'s own layout: "Global Metadata: ...", "Vocal Details: ...", "Arrangement: ...". Raise Batch for different songs from the same words.' },
  }, workflow: g };
}

// ---- Models / Image: Kandinsky ImageSR 2.0 (COMFY-636) --------------------------------------
// Graph as ComfyUI's template utility_kandinsky_imagesr_2_0_upscale_image: bicubic enlargement, then one euler
// step over 1024 px tiles that overlap by 256. In place of SeedVR2 7B for pictures (that one stays for video).
{
  const { g, n } = graph();
  const img = n('LoadImage', { image: 'example.png' }, 'Image to upscale #image');
  const scale = n('PrimitiveInt', { value: 2 }, 'Scale');
  const sz = n('GetImageSize', { image: L(img) }, 'Size');
  // a side under one tile must be a multiple of 16, or the VAE cuts off the rest; the result is put back to the exact size
  const side = (slot, t) => { const v = { a: L(sz, slot), b: L(scale) }; return { exact: math(n, 'a * b', v, `${t}: result`), work: math(n, 'a * b if a * b >= 1024 else ceil(a * b / 16) * 16', v, `${t}: working size`), even: math(n, 'ceil(a * b / 16) * 16', v, `${t}: Tiles off`) }; };
  const w = side(0, 'Width'), h = side(1, 'Height');
  const big = n('ImageScale', { image: L(img), upscale_method: 'bicubic', width: L(w.work, INT), height: L(h.work, INT), crop: 'disabled' }, 'Enlarge (bicubic)');
  const vae = n('VAELoader', { vae_name: 'ae.safetensors' }, 'Load VAE');
  const unet = n('UNETLoader', { unet_name: 'Kandinsky-ImageSR-2.0-INT8-ConvRot.safetensors', weight_dtype: 'default' }, 'Load Kandinsky ImageSR 2.0');
  const guide = n('BasicGuider', { model: L(unet), conditioning: L(n('ConditioningEmpty', {}, 'Empty Conditioning')) }, 'Guider');
  const sig = n('KandinskyImageSRScheduler', { scale: 2, creativity: 4 }, 'Kandinsky ImageSR Scheduler');
  const split = n('SplitImageToTileList', { image: L(big), tile_width: 1024, tile_height: 1024, overlap: 256 }, 'Split into tiles');
  // in one piece every size must be a multiple of 16, also a side over 1024 (cut off, the picture's right and bottom edges came out rough)
  const one = n('ImageScale', { image: L(img), upscale_method: 'bicubic', width: L(w.even, INT), height: L(h.even, INT), crop: 'disabled' }, 'Enlarge (bicubic), Tiles off');
  const px = n('ComfySwitchNode', { switch: true, on_false: L(one), on_true: L(split) }, 'Tiles (in)');
  const enc = n('VAEEncode', { pixels: L(px), vae: L(vae) }, 'VAE Encode');
  const smp = n('SamplerCustomAdvanced', { noise: L(n('DisableNoise', {}, 'Disable Noise')), guider: L(guide), sampler: L(n('KSamplerSelect', { sampler_name: 'euler' }, 'KSamplerSelect')), sigmas: L(sig), latent_image: L(enc) }, 'Restore detail (one step)');
  const dec = n('VAEDecode', { samples: L(smp), vae: L(vae) }, 'VAE Decode');
  const merge = n('ImageMergeTileList', { image_list: L(dec), final_width: L(w.work, INT), final_height: L(h.work, INT), overlap: 256 }, 'Join the tiles');
  const whole = n('ComfySwitchNode', { switch: true, on_false: L(dec), on_true: L(merge) }, 'Tiles (out)');
  const col = n('ColorTransfer', { image_target: L(whole), image_ref: L(img), method: 'wavelet', source_stats: 'per_frame', strength: 1 }, 'Colour match');
  const out = n('ImageScale', { image: L(col), upscale_method: 'bicubic', width: L(w.exact, INT), height: L(h.exact, INT), crop: 'disabled' }, 'Exact size');
  save(n, L(out), 'kandinsky_sr', 'Save Image');
  files['kandinsky-sr-image'] = { preset: {
    kind: 'model', group: 'Image', label: 'Kandinsky Image Upscale', menuPath: 'Image/Upscale/Kandinsky ImageSR 2.0', menuOrder: 1,
    source: 'COMFY-636: Kandinsky ImageSR 2.0 (kandinskylab, MIT, int8 convrot), graph as ComfyUI\'s template utility_kandinsky_imagesr_2_0_upscale_image. In place of SeedVR2 7B Image Upscale.', output: 'image',
    description: 'Makes a picture bigger and restores lost detail, close to the original\'s colours: 2x or 4x, or 1x to clean it up at the same size.',
    params: {
      scale: { node: scale, input: 'value', type: 'enum', options: [1, 2, 4], default: 2, label: 'Scale', control: 'seg', labels: { 1: '1x', 2: '2x', 4: '4x' }, also: [{ node: sig, input: 'scale' }], info: 'How much bigger the result is (2x = twice the width and height). 1x keeps the size and only cleans the picture up. 4x takes about four times as long as 2x.' },
      creativity: { node: sig, input: 'creativity', type: 'number', min: 0, max: 8, step: 0.5, default: 4, label: 'Creativity', control: 'slider', info: 'How much new detail it may invent. Turn it down to 1 or 2 for faces, text and logos; higher adds more texture to soft pictures and art.' },
      colorMatch: { node: col, input: 'strength', type: 'enum', options: [0, 1], default: 1, label: 'Colour match', control: 'seg', labels: { 0: 'Off', 1: 'On' }, info: 'Keeps the colours and light of your picture. Off leaves them as the model made them.' },
      tiles: { node: px, input: 'switch', type: 'enum', options: [false, true], default: true, label: 'Tiles', control: 'seg', labels: { false: 'Off', true: 'On' }, also: [{ node: whole, input: 'switch' }], group: 'Memory', info: 'Works in overlapping 1024 px tiles, so big pictures fit on the graphics card. Leave it on: off is slower (20 s instead of 6.5 s at 4x) and needs much more memory.' },
    },
    pruneSwitches: true,
    maxBatch: 1, vram: { estMB: 7600, basis: 'COMFY-636: 3.7 GB int8 model + VAE, 1024 px tiles', measuredMB: 8200, measuredOn: 'RTX 5080 16 GB, ComfyUI 0.50.0 (Dec 2026), whole card', measuredTime: '0.8 to 1.6 s at 2x, 6.5 s at 4x, from 512 to 640 px' },
    info: { image: 'The picture to upscale. Soft, small or compressed pictures gain the most.' },
  }, workflow: g };
}

// ---- Models / Image: Image to SVG with Unlimited SVG (COMFY-169) -------------------------
// baidu Unlimited-SVG (MIT) through the ComfyUI-UnlimitedSVG node pack (jtydhr88): a picture in,
// SVG code out (up to 30000 tokens), saved with ComfyUI's core Save SVG. Tested on an icon: 28 s, valid SVG.
{
  const { g, n } = graph();
  const img = n('LoadImage', { image: 'example.png' }, 'Picture to vectorize #image');
  const ld = n('UnlimitedSVGLoader', { model_name: 'unlimited_svg.safetensors' }, 'Load Unlimited SVG');
  const sv = n('UnlimitedSVGImageToSVG', { image: L(img), mask: L(img, 1), clip: L(ld), max_length: 30000, temperature: 0, seed: 0, on_max_length: 'close' }, 'Image to SVG');
  n('SaveSVGNode', { svg: L(sv), filename_prefix: 'concept-app/svg' }, 'Save SVG');
  files['unlimited-svg'] = { preset: {
    kind: 'model', group: 'Image', label: 'Image to SVG', menuPath: 'Image/Image Edit/Image to SVG', menuOrder: 20,
    source: 'COMFY-169: baidu Unlimited-SVG (MIT, converted copy jtydhr88/Unlimited-SVG-ComfyUI) with the ComfyUI-UnlimitedSVG nodes (jtydhr88, MIT) and core Save SVG.', output: 'image',
    description: 'Turns a picture of an icon, logo or simple graphic into a clean SVG (Unlimited SVG): shapes and paths you can scale and edit, not pixels. Photos and busy scenes come out as rough simplifications.',
    params: {
      length: { node: sv, input: 'max_length', type: 'int', min: 2000, max: 32768, step: 1000, default: 30000, label: 'Detail limit', control: 'stepper', info: 'The most SVG code it may write. Simple icons need far less; complex pictures use more and take longer. If the limit is hit, the drawing is closed off where it stands.' },
      variation: { node: sv, input: 'temperature', type: 'number', min: 0, max: 1, step: 0.1, default: 0, label: 'Variation', control: 'slider', info: '0 gives the same drawing every time for the same picture. Higher lets the model take different choices on each run.' },
    },
    files: [{ folder: 'text_encoders', file: 'unlimited_svg.safetensors' }],
    maxBatch: 4, seedWhen: { param: 'variation', notIn: [0] }, vram: { estMB: 9000, basis: 'COMFY-169: unlimited_svg.safetensors 6.7 GB bf16 language model, autoregressive (tested: icon in 28 s on the RTX 5080)' },
    info: { image: 'A simple picture on a plain background: an icon, logo, symbol or sketch. The result is an .svg file; it opens in a browser, Illustrator, Inkscape or Figma.' },
  }, workflow: g };
}

// ---- Models / 3D: Hunyuan3D 2.1 + Direct3D Refine: Hunyuan3D 2.1 coarse mesh + Direct3D-V3 1.1 refine (COMFY-169) ----
// The coarse mesh (Hunyuan3D 2.1 VoxelToMesh) is voxelized into Direct3D-V3's sparse SDF, the front picture and its
// BiRefNet mask give the surface detail, one KSampler stage refines it (denoise below 1 starts from the mesh's own SDF),
// then Surface Nets decodes the mesh. Geometry only (no textures). The stage (512 / 1024 / 1536) picks the model and the grid.
{
  const hy = read('hunyuan3d-21.json');
  const wf = {};
  const id = graft(wf, hy.workflow, 'm');
  wf[id('25')].inputs.switch = true; // the cut-out always goes to Hunyuan3D; the mask also goes to Direct3D
  delete wf[id('10')]; // the coarse mesh is not saved: the refined one is the result
  const add = (key, class_type, inputs, title) => { wf[key] = { inputs, class_type, _meta: { title } }; return key; };
  add('r1', 'CLIPVisionLoader', { clip_name: 'dino_v3_vit_h_bf16.safetensors' }, 'Load DINOv3 ViT-H (Direct3D-V3)');
  add('r2', 'UNETLoader', { unet_name: 'direct3d_v3_1.1_512_bf16.safetensors', weight_dtype: 'default' }, 'Load Direct3D-V3 1.1 (stage)');
  add('r3', 'Direct3DV3Conditioning', { clip_vision: L('r1'), resolution: '512', mesh: [id('19:9'), 0], front_image: [id('2'), 0], front_mask: [id('21'), 0] }, 'Direct3D-V3 Conditioning (coarse mesh + front picture + mask)');
  add('r4', 'KSampler', { seed: 0, steps: 20, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 0.6, model: L('r2'), positive: L('r3', 0), negative: L('r3', 1), latent_image: L('r3', 2) }, 'Refine KSampler');
  add('r5', 'Direct3DV3Decode', { samples: L('r4') }, 'Direct3D-V3 Decode');
  wf[id('26')].inputs.mesh = L('r5'); // Max faces now decimates the refined mesh
  add('r6', 'SaveGLB', { filename_prefix: 'concept-app/hunyuan3d_refined', mesh: [id('26'), 0] }, 'Save 3D Model');
  const hp = moveParams(hy.preset.params, id);
  delete hp.removeBg;
  // the refined mesh is dense (512: ~0.9 M triangles, 1024: ~3.5 M on a teapot), so Max faces starts at 500k and goes up to 1 M
  hp.faces = { ...hp.faces, max: 1000000, step: 20000, default: 500000, info: 'Upper limit on the number of triangles; the refined mesh is simplified down to this (a 1024 refine makes about 3.5 million). At the top of the slider (Full) nothing is removed, which gives very large files.' };
  const DM = (r) => `direct3d_v3_1.1_${r}_bf16.safetensors`;
  const stageSet = (r) => [{ node: 'r3', input: 'resolution', value: String(r) }, { node: 'r2', input: 'unet_name', value: DM(r) }];
  files['hunyuan3d-refine'] = { preset: {
    kind: 'model', group: '3D', label: 'Hunyuan3D 2.1 + Direct3D Refine', menuPath: '3D/Hunyuan3D 2.1 + Direct3D Refine', menuOrder: 2,
    source: 'COMFY-169: Hunyuan3D 2.1 coarse mesh (the Hunyuan3D 2.1 preset) refined by Direct3D-V3 1.1 (MIT, Comfy-Org/Direct3D-v3) with the front picture and its BiRefNet v2 mask. Geometry only.', output: '3d',
    description: 'An untextured 3D model (GLB) with sharper surface detail: Hunyuan3D 2.1 builds a coarse mesh, then Direct3D-V3 1.1 refines it from the same picture. Slower than Hunyuan3D 2.1 alone; no textures.',
    params: {
      stage: { node: 'r3', input: 'resolution', type: 'enum', options: ['512', '1024', '1536'], default: '512', label: 'Refine detail', control: 'seg', span2: true, labels: { 512: '512', 1024: '1024', 1536: '1536' }, set: { 512: stageSet(512), 1024: stageSet(1024), 1536: stageSet(1536) }, info: 'The grid the surface is refined on. 512 is the fast default; 1024 and 1536 keep finer detail, take longer and need more memory.' },
      strength: { node: 'r4', input: 'denoise', type: 'number', min: 0.2, max: 1, step: 0.05, default: 0.6, label: 'Refine strength', control: 'slider', info: 'How far the refine may move away from the coarse mesh. Low keeps the Hunyuan3D shape and only sharpens it; 1 redraws the shape from the picture alone.' },
      refineSteps: { node: 'r4', input: 'steps', type: 'int', min: 8, max: 50, default: 20, label: 'Refine steps', control: 'stepper', info: 'Refinement passes of the Direct3D-V3 stage.' },
      ...hp,
    },
    files: [{ folder: 'checkpoints', file: 'hunyuan_3d_v2.1.safetensors' }, { folder: 'background_removal', file: 'birefnet_v2_dis5k_bf16.safetensors' }, { folder: 'clip_vision', file: 'dino_v3_vit_h_bf16.safetensors' }, { folder: 'diffusion_models', file: DM(512) }, { folder: 'diffusion_models', file: DM(1024) }, { folder: 'diffusion_models', file: DM(1536) }],
    maxBatch: 1, vram: { estMB: 11000, basis: 'COMFY-169: Hunyuan3D 2.1 (~9 GB, offloaded first) then Direct3D-V3 1.1 bf16 (3 GB) + DINOv3 ViT-H (1.7 GB)', measuredMB: 11700, measuredOn: 'RTX 5080 16 GB, ComfyUI 0.49.1 (Dec 2026, second server, Desktop ComfyUI also loaded)', measuredTime: '44 s at 512 (first run, models loading), 32 s at 1024 (warm), 20 steps' },
    info: { image: 'A photo or render of one object, seen from the front. The background is cut out first (BiRefNet v2). Clay renders or normal-map style pictures give the most surface detail; detail only painted in a colour photo is mostly lost.' },
  }, workflow: wf };
}


// ---- 3D Assets / Texture a Model (batch 44, COMFY-18) ---------------------------------
// A 3D model in (a GLB from the app, a 3D app or an earlier result), a textured GLB out:
// base colour, roughness / metallic, ambient occlusion and a normal map, all inside one file
// (glTF: occlusion + roughness + metallic packed as ORM). One ComfyUI graph:
//   1. Load the model. When its own UVs cannot carry a texture (none, outside 0..1, or several
//      materials stacked on one square) it is simplified to 40,000 faces and unwrapped, and the
//      original stays as the high-detail copy for the normal map and occlusion. (Has Usable UVs,
//      our add-on node, picks the branch; ComfyUI only runs the one that is used.)
//   2. A reference picture: yours, else Qwen Image Edit 2511 paints the front view from the description.
//   3. UltraTex (FLUX.2 Klein base 9B + the UltraTex LoRAs, ComfyUI's official template) paints six
//      views twice: colour, then metal / roughness. Both are baked onto the UVs.
//   4. Fill Unseen Texture (our add-on node) fills the spots no camera saw head-on (the streaks).
//   5. Normal map + occlusion baked from the high-detail model, one GLB saved.
// Tested 2026-12-20 on the RTX 5080: about 80 s per model with a reference picture; 2.5 to 4 min when
// Qwen paints it. License: FLUX.2 Klein base 9B and the UltraTex LoRAs are FLUX Non-Commercial.
{
  const q = read('qwen-edit-2511.json').workflow;
  const wf = {};
  const add = (id, class_type, inputs, title) => { wf[id] = { inputs, class_type, _meta: { title: title || class_type } }; return id; };
  const RES = 2048, V = 1024;
  add('ld', 'Load3DAdvanced', { model_file: '3d/example.glb', viewport_state: {}, width: 1024, height: 1024 }, '3D model #3d');
  add('hi', 'Get3DComponents', { model_3d: L('ld', 0) }, 'High-detail mesh (the model as it came)');
  add('uvok', 'ConceptMeshHasUsableUVs', { mesh: L('hi') }, 'Does it have UVs the paint can go on?');
  add('dec', 'DecimateMesh', { mesh: L('hi'), target_face_count: 40000, placement_mode: 'midpoint' }, 'Simplify (only when it needs new UVs)');
  add('uvm', 'UnwrapMesh', { mesh: L('dec'), segmenter: 'pec', resolution: RES, padding: 4, weld_distance: 0 }, 'Unwrap (only when it needs new UVs)');
  add('lo', 'ComfySwitchNode', { switch: L('uvok'), on_false: L('uvm'), on_true: L('hi') }, 'Mesh to paint: its own UVs, or the unwrapped copy');
  add('cam', 'CreateCameraOrbit', { camera_info: L('lo'), count: 4, yaw: 360, pitch: 0, poles: 'top and bottom' }, 'Six cameras');
  add('rn', 'RenderMesh', { mesh: L('lo'), mode: 'world normal', width: V, height: V, background: '#ffffff', camera_info: L('cam') }, 'Render the six shape views');
  add('seed', 'PrimitiveInt', { value: 5 }, 'Seed #seed');
  // the reference: my picture, or Qwen paints the front view from the description
  for (const id of ['1', '2', '4', '5']) wf['q' + id] = structuredClone(q[id]);
  wf.q2.inputs.model = ['q1', 0];
  add('q3', 'ModelSamplingAuraFlow', { shift: 3.1, sampling: 'flow', model: L('q2') }, 'ModelSamplingAuraFlow');
  add('q13', 'CFGNorm', { strength: 1, model: L('q3') }, 'CFGNorm');
  add('rs', 'RenderMesh', { mesh: L('lo'), mode: 'solid', width: V, height: V, background: '#ffffff', camera_info: L('cam') }, 'Render the grey model');
  add('front', 'ImageFromBatch', { image: L('rs'), batch_index: 0, length: 1 }, 'Front view');
  add('p', 'TextEncodeQwenImageEditPlus', { prompt: 'a finished object', clip: L('q4'), image1: L('front') }, 'Describe the object #prompt');
  add('n', 'TextEncodeQwenImageEditPlus', { prompt: '', clip: L('q4'), image1: L('front') }, 'Negative');
  add('lat', 'VAEEncode', { pixels: L('front'), vae: L('q5') }, 'Front view latent');
  add('pr', 'ReferenceLatent', { conditioning: L('p'), latent: L('lat') }, 'Reference latent (positive)');
  add('nr', 'ReferenceLatent', { conditioning: L('n'), latent: L('lat') }, 'Reference latent (negative)');
  add('pm', 'FluxKontextMultiReferenceLatentMethod', { conditioning: L('pr'), reference_latents_method: 'index_timestep_zero' }, 'Reference method (positive)');
  add('nm', 'FluxKontextMultiReferenceLatentMethod', { conditioning: L('nr'), reference_latents_method: 'index_timestep_zero' }, 'Reference method (negative)');
  add('qk', 'KSampler', { seed: L('seed'), steps: 4, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: L('q13'), positive: L('pm'), negative: L('nm'), latent_image: L('lat') }, 'Paint the front view');
  add('qd', 'VAEDecode', { samples: L('qk'), vae: L('q5') }, 'Painted front view');
  add('refimg', 'LoadImage', { image: 'example.png' }, 'My reference picture #image');
  add('refsw', 'ComfySwitchNode', { switch: false, on_false: L('qd'), on_true: L('refimg') }, 'Reference: painted by Qwen, or my picture');
  add('refsz', 'ResizeAndPadImage', { image: L('refsw'), target_width: V, target_height: V, padding_color: 'white', interpolation: 'area' }, 'Reference, square');
  add('bgm', 'LoadBackgroundRemovalModel', { bg_removal_name: 'birefnet_v2_dis5k_bf16.safetensors' }, 'Load BiRefNet');
  add('refm', 'RemoveBackground', { bg_removal_model: L('bgm'), image: L('refsz') }, 'Cut the reference out');
  // UltraTex
  add('u', 'UNETLoader', { unet_name: 'flux-2-klein-base-9b_int8_convrot.safetensors', weight_dtype: 'default' }, 'Load FLUX.2 Klein base 9B (int8)');
  add('bsa', 'BlockSparseAttention', { model: L('u'), selection: 'sla', 'selection.keep_percent': 20, start_percent: 0, end_percent: 1, dense_blocks: '', min_tokens: 12288, extra_tokens: 256, sink_conditioning: 'exact_kv_and_rows', verbose: false }, 'Sparse attention');
  add('dl', 'LoraLoaderModelOnly', { model: L('bsa'), lora_name: 'flux-2-klein-9b_distill_lora_avg_rank_345_bf16.safetensors', strength_model: 0.5 }, 'Distill LoRA');
  add('ma', 'LoraLoaderModelOnly', { model: L('dl'), lora_name: 'ultratex_flux2_klein_9b_albedo_lora_bf16.safetensors', strength_model: 1 }, 'UltraTex colour LoRA');
  add('mm', 'LoraLoaderModelOnly', { model: L('bsa'), lora_name: 'ultratex_flux2_klein_9b_metallic_roughness_lora_bf16.safetensors', strength_model: 1 }, 'UltraTex metal / roughness LoRA');
  add('ce', 'ConditioningLoader', { conditioning_name: 'flux-2-klein-9b_empty_prompt.safetensors' }, 'Empty prompt');
  add('vae', 'VAELoader', { vae_name: 'ultratex_flux2_vae_fp32.safetensors' }, 'UltraTex VAE');
  add('uc', 'UltraTexConditioning', { conditioning: L('ce'), vae: L('vae'), normals: L('rn'), masks: L('rn', 1), reference: L('refsz'), reference_mask: L('refm'), extra_views: 'off' }, 'UltraTex conditioning');
  add('el', 'EmptyFlux2LatentImage', { width: V, height: V, batch_size: 6 }, 'Six empty views');
  add('ka', 'KSampler', { seed: L('seed'), steps: 4, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: L('ma'), positive: L('uc'), negative: L('uc'), latent_image: L('el') }, 'Paint the colour of six views');
  add('km', 'KSampler', { seed: L('seed'), steps: 8, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: L('mm'), positive: L('uc'), negative: L('uc'), latent_image: L('el') }, 'Paint metal / roughness of six views');
  add('da', 'VAEDecode', { samples: L('ka'), vae: L('vae') }, 'Colour views');
  add('dm', 'VAEDecode', { samples: L('km'), vae: L('vae') }, 'Metal / roughness views');
  add('ba', 'BakeTextureFromViews', { mesh: L('lo'), images: L('da'), camera_info: L('cam'), resolution: RES, blend_exponent: 4, fill_unseen: true }, 'Bake the colour onto the UVs');
  add('bm', 'BakeTextureFromViews', { mesh: L('lo'), images: L('dm'), camera_info: L('cam'), resolution: RES, blend_exponent: 4, fill_unseen: true }, 'Bake metal / roughness onto the UVs');
  add('fa', 'ConceptFillUnseenTexture', { mesh: L('lo'), image: L('ba'), confidence: L('ba', 1), camera_info: L('cam'), low: 0.1, high: 0.25 }, 'Fill the spots no camera saw (colour)');
  add('fm', 'ConceptFillUnseenTexture', { mesh: L('lo'), image: L('bm'), confidence: L('ba', 1), camera_info: L('cam'), low: 0.1, high: 0.25 }, 'Fill the spots no camera saw (metal / roughness)');
  add('split', 'SplitImageChannels', { image: L('fm') }, 'Roughness (green) and metallic (blue)');
  add('nm2', 'BakeNormalMapFromMesh', { low_poly: L('lo'), high_poly: L('hi'), resolution: RES, cage_distance: 0.02, ignore_backfaces: true }, 'Bake the normal map');
  add('ao', 'BakeAmbientOcclusion', { low_poly: L('lo'), high_poly: L('hi'), resolution: RES, samples: 64, max_distance: 0.25, strength: 1, bias: 0.002 }, 'Bake the occlusion');
  add('apply', 'ApplyTextureToMesh', { mesh: L('lo'), base_color: L('fa'), metallic: L('split', 2), roughness: L('split', 1), occlusion: L('ao'), normal_map: L('nm2') }, 'Put all maps on the model');
  add('glb', 'SaveGLB', { mesh: L('apply'), filename_prefix: 'concept-app/texture_model' }, 'Save 3D Model');
  add('s1', 'SaveImage', { images: L('fa'), filename_prefix: 'concept-app/texture_model_basecolor' }, 'Save base colour map');
  add('s2', 'SaveImage', { images: L('nm2'), filename_prefix: 'concept-app/texture_model_normal' }, 'Save normal map');
  add('s3', 'SaveImage', { images: L('ao'), filename_prefix: 'concept-app/texture_model_occlusion' }, 'Save occlusion map');
  add('s4', 'SaveImage', { images: L('split', 1), filename_prefix: 'concept-app/texture_model_roughness' }, 'Save roughness map');
  add('s5', 'SaveImage', { images: L('split', 2), filename_prefix: 'concept-app/texture_model_metallic' }, 'Save metallic map');
  add('mapset', 'PrimitiveString', { value: 'off' }, 'Also save maps (setting)');
  const SAVES = ['s1', 's2', 's3', 's4', 's5'];
  files['wf-texture-model'] = { preset: {
    kind: 'workflow', group: '3D Assets', label: 'Texture a Model', menuPath: '3D Assets/Texture a Model', menuOrder: 2,
    source: 'Batch 44 (COMFY-18, Proposal v2): ComfyUI UltraTex (FLUX.2 Klein base 9B + UltraTex colour and metal/roughness LoRAs), baked onto the UVs, our Fill Unseen Texture node for spots no camera saw, normal + occlusion baked from the high-detail mesh, one GLB. Qwen Image Edit 2511 paints the reference when none is given.',
    output: '3d',
    description: 'Paints a 3D model: base colour, roughness, metallic, ambient occlusion and a normal map, saved inside one GLB. Give a reference picture, or describe the object and Qwen paints one first. A model without usable UVs is simplified to 40,000 faces and unwrapped (your original stays as the high-detail copy). FLUX.2 Klein base 9B and the UltraTex LoRAs are free for personal use (non-commercial license).',
    promptDefault: 'natural, realistic materials in believable colours',
    promptFormat: { template: 'Picture 1 is an untextured grey 3D model on a white background. Paint it as a finished, fully textured object: {text}. Keep its exact silhouette, size and position. Soft even studio lighting, no cast shadows. Keep the background pure white.' },
    pruneSwitches: true,
    inputs: [{ kind: '3d', node: 'ld', input: 'model_file', label: '3D model' }],
    optional: [{ node: 'refimg', flag: { node: 'refsw', input: 'switch' } }],
    params: {
      texture: { node: 'ba', input: 'resolution', also: [{ node: 'bm', input: 'resolution' }, { node: 'nm2', input: 'resolution' }, { node: 'ao', input: 'resolution' }, { node: 'uvm', input: 'resolution' }], type: 'enum', options: [1024, 2048], default: 2048, label: 'Texture size', control: 'seg', labels: { 1024: '1K', 2048: '2K' }, span2: true, info: 'Size of every map (base colour, roughness, metallic, occlusion, normal) in pixels. 2K (2048) is the tested default; 1K is quicker and uses less memory.' },
      faces: { node: 'dec', input: 'target_face_count', type: 'int', min: 10000, max: 100000, step: 5000, default: 40000, label: 'Faces when unwrapping', control: 'stepper', info: 'Only used when the model has no UVs the paint can go on: it is simplified to about this many faces and unwrapped. The original stays as the high-detail copy for the normal map and occlusion. A model with its own good UVs keeps its mesh as it is.' },
      maps: { node: 'mapset', input: 'value', type: 'enum', options: ['off', 'on'], default: 'off', label: 'Also save maps as pictures', control: 'seg', labels: { off: 'Off', on: 'On' }, span2: true, set: { off: SAVES.map((n) => ({ node: n, remove: true })) }, info: 'On: base colour, normal, occlusion, roughness and metallic are also saved as separate pictures, next to the GLB. Off: they stay inside the GLB only.' },
    },
    files: [
      { folder: 'diffusion_models', file: 'flux-2-klein-base-9b_int8_convrot.safetensors' }, { folder: 'loras', file: 'flux-2-klein-9b_distill_lora_avg_rank_345_bf16.safetensors' },
      { folder: 'loras', file: 'ultratex_flux2_klein_9b_albedo_lora_bf16.safetensors' }, { folder: 'loras', file: 'ultratex_flux2_klein_9b_metallic_roughness_lora_bf16.safetensors' },
      { folder: 'embeddings', file: 'flux-2-klein-9b_empty_prompt.safetensors' }, { folder: 'vae', file: 'ultratex_flux2_vae_fp32.safetensors' }, { folder: 'background_removal', file: 'birefnet_v2_dis5k_bf16.safetensors' },
    ],
    maxBatch: 1,
    vram: { estMB: 15500, basis: 'UltraTex: FLUX.2 Klein base 9B int8 + 2 LoRAs with sparse attention; Qwen Image Edit 2511 (fp8) runs first when no reference picture is given and is offloaded before it', measuredMB: 15500, measuredOn: 'RTX 5080 16 GB, 2026-12-20 (includes the desktop)', measuredTime: 'about 80 s per model with a reference picture; 2.5 to 4 minutes when Qwen paints it' },
    info: {
      '3d': 'The model to paint: a GLB, GLTF, OBJ or FBX from a 3D app, or one of your earlier results ("From Comfy UI"). Several materials are merged into one texture. A model with usable UVs keeps them; otherwise it is unwrapped again.',
      image: 'Optional: a picture of how the finished object should look (colours, materials), seen from the front. Leave it empty and Qwen paints one from your description.',
      prompt: 'What the object is made of and looks like ("a weathered brass robot with a red lens"). Used only when you give no reference picture. Leave it empty for natural, realistic materials.',
    },
  }, workflow: wf };
}

for (const [id, f] of Object.entries(files)) fs.writeFileSync(path.join(OUT, `${id}.json`), JSON.stringify(f, null, 1) + '\n');
console.log(Object.keys(files).join('\n'));
