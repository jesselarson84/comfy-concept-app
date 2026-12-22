// preset-about.js - batch 32: the ⓘ card on each preset in the picker.
// -----------------------------------------------------------------------------
// The card shows: what it does (the preset's own description), the steps it
// runs in order, when to use it instead of the presets that do a similar job,
// what you need to give it (worked out from the preset's controls), and a rough
// time for one result on the RTX 5080 (16 GB). Times are rough: first runs load
// the models and take longer. No DOM here (tests import it).
// -----------------------------------------------------------------------------

export const ABOUT = {
  // ---- Models: Image ----
  'z-image-turbo': { steps: ['Reads your prompt', 'Draws the picture in 8 steps (Z-Image Turbo)', 'With Refine + upscale on: redraws it lightly at 1.5x, then upscales 2x in tiles'], when: 'The everyday text to image. Use Qwen 2512 for text and layouts, FLUX 3 Klein for the most detail.', time: '5 to 10 s; about 1.5 to 2.5 min with Refine + upscale' },
  'qwen-2512-t2i': { steps: ['Reads your prompt', 'Draws the picture in 4 steps (Qwen-Image 2512, fast mode; 8 steps for a little more detail)'], when: 'When the picture needs text or a set layout. Z-Image Turbo is faster for plain looks.', time: '15 to 25 s' },
  'flux3-klein-t2i': { steps: ['Reads your prompt', 'Draws the picture in 15 steps (FLUX 3 Klein)'], when: 'The most detail and the best at long prompts. Z-Image Turbo is quicker for everyday pictures.', time: '10 to 20 s' },
  'qwen-edit-2511': { steps: ['Reads your picture and instruction', 'Edits it in 4 steps (Qwen Image Edit 2511, fast mode; 8 steps for a little more detail)'], when: 'The everyday editor: "make it night", "remove the car". Use FLUX 3 Klein Image Edit to keep a face or character exactly the same.', time: '10 to 40 s' },
  'flux3-klein-edit': { steps: ['Reads your picture (and the optional second one) and your instruction', 'Edits it in 16 steps (FLUX 3 Klein)'], when: 'Edits that must keep a face, character or style the same, or that combine two pictures. Qwen Image Edit 2511 is the everyday editor.', time: '15 to 35 s' },
  'flux1-fill-inpaint': { steps: ['Takes your picture and the area you painted', 'Repaints only that area to match the scene (FLUX.1 Fill, 24 steps)'], when: 'Fix or replace one part of a picture. It fills the whole painted area, so a wide area can get several of a thing: write "a single horse" or paint closer to its shape. To change the whole picture use Qwen Image Edit 2511.', time: '15 to 20 s' },
  'flux1-fill-outpaint': { steps: ['Adds empty space around your picture', 'Paints the new area to match (FLUX.1 Fill)', 'Repaints a soft band across each join so no seam shows'], when: 'Make a shot wider or taller. Non-commercial license.', time: '25 to 60 s' },
  'seedvr2-7b-image': { steps: ['Reads your picture', 'Upscales it and restores detail (SeedVR2 7B)'], when: 'Soft, small or compressed pictures that need real detail added. Use Model Upscale for a quick, exact enlargement.', time: 'about 5 s at 2x for a small picture' },
  'upscale-4x-model': { steps: ['Enlarges your picture 4x with an upscale model', 'Keeps it at 4x, halves it to 2x, or fits the long side to 1K / 2K / 4K'], when: 'A quick, exact enlargement: 2x or 4x for pictures, 1K / 2K / 4K for textures. Nothing is repainted, so logos and text stay the same. SeedVR2 7B Image Upscale adds real detail to soft pictures, but is slower.', time: 'a few seconds' },
  // ---- Models: Video ----
  'ltx25-t2v': { steps: ['Reads your prompt (Gemma 4 encoder, int8)', 'Makes the clip and its sound at half size (LTX-2.5 int8, 8 steps)', 'Upscales it 2x to 1280 x 704 and refines it (3 steps)', 'Brightens the top end of the sound and saves the video'], when: 'Text to video with synced sound (footsteps, ambience, voices) at 720p. Wan 2.2 14B makes silent clips.', time: '25 to 40 s for 5 s at 720p' },
  'ltx25-i2v': { steps: ['Animates your picture with sound at half size', 'Upscales 2x, keeping your picture as the first frame', 'Brightens the sound, evens out its level and saves'], when: 'Animate a still with sound. Pick 16:9 for 1280 x 704 (a new form starts square). The sound is basic, like a phone recording. To set the last frame too, use First + Last Frame.', time: '30 to 45 s for 5 s' },
  'ltx25-flf2v': { steps: ['Makes the clip with sound at half size, held to both pictures', 'Upscales 2x', 'Brightens the sound, evens out its level and saves'], when: 'You know how the shot starts and ends. Pick 16:9 for 1280 x 704 (a new form starts square). Two pictures of one scene give a smooth move; very different ones give a cut. The sound is basic.', time: '30 to 45 s for 5 s' },
  'ltx25-control': { steps: ['Turns your video into a pose, depth or edge video', 'Makes the new clip and sound at half size, following it', 'Upscales 2x, brightens and evens out the sound, and saves'], when: 'Put a dance, walk or camera move onto a new subject and place. Pick 16:9 for 1408 x 768 (a new form starts square). The sound is basic.', time: '35 to 60 s for 5 s' },
  'ltx25-extend': { steps: ['Reads your clip and takes its last 17 frames', 'Makes the next part with sound, starting from those frames (LTX-2.5 int8)', 'Upscales it 2x', 'Brightens the new sound and joins your clip and the new part into one video'], when: 'Make a clip longer. Run it again on the result to keep going.', time: '40 to 60 s for 5 s more at 720p' },
  'wan22-14b-t2v': { steps: ['Reads your prompt', 'Makes the clip in two passes, 4 steps in fast mode (Wan 2.2 14B)'], when: 'Silent text to video. LTX-2.5 Text to Video adds sound at 720p; HunyuanVideo 1.5 can upscale to 720p or 1080p.', time: 'about 1 min per clip' },
  'wan22-14b-i2v': { steps: ['Reads your picture and prompt', 'Animates it in two passes, 4 steps in fast mode (Wan 2.2 14B)'], when: 'Animate a still without sound. LTX-2.5 Image to Video adds sound at 720p; HunyuanVideo 1.5 Image to Video can upscale to 720p or 1080p.', time: 'about 1 min per clip' },
  'hunyuanvideo15-t2v': { steps: ['Reads your prompt', 'Makes the clip at 480p (HunyuanVideo 1.5)', 'Optionally upscales it to 720p or 1080p'], when: 'Text to video with a built-in upscale. Wan 2.2 14B is usually quicker at 480p.', time: 'about 7 min for 5 s at 480p; 720p adds about 10 min; 1080p 80 to 90 min', caution: { level: 'red', text: 'Over 10 minutes per render. A 5 s clip at 480p takes about 7 minutes; the 720p upscale adds about 10 minutes; 1080p takes 80 to 90 minutes for a 5 s clip (measured on the RTX 5080). For 1080p, keep the clip short or upscale a finished 480p clip with SeedVR2 7B Video Upscale.' } },
  'hunyuanvideo15-i2v': { steps: ['Reads your picture and prompt', 'Animates it at 480p (HunyuanVideo 1.5)', 'Optionally upscales it to 720p or 1080p'], when: 'Image to video with a built-in upscale. Wan 2.2 14B Image to Video is usually quicker.', time: 'about 7 min for 5 s at 480p; 720p adds about 10 min; 1080p 80 to 90 min', caution: { level: 'red', text: 'Over 10 minutes per render. A 5 s clip at 480p takes about 7 minutes; the 720p upscale adds about 10 minutes; 1080p takes 80 to 90 minutes for a 5 s clip (measured on the RTX 5080). For 1080p, keep the clip short or upscale a finished 480p clip with SeedVR2 7B Video Upscale.' } },
  'seedvr2-7b-video': { steps: ['Reads your clip', 'Upscales every frame and restores detail (SeedVR2 7B)'], when: 'Upscale a short clip. It is heavy: keep clips short or use Trim.', time: 'about 25 s for 2 s of clip at 2x; a 5 s 720p clip at 4x about 8.5 min', caution: { level: 'yellow', text: '5 to 10 minutes per render at the biggest settings: a 5 s 720p clip at 4x (5K out) took about 8.5 minutes on the RTX 5080 with Split in chunks on (the default). 2x on a short clip takes under a minute. Use Trim to upscale only the part you need.' } },
  // ---- Models: 3D ----
  'hunyuan3d-21': { steps: ['Removes the background (BiRefNet v2)', 'Builds an untextured mesh (Hunyuan3D 2.1)', 'Saves a GLB'], when: 'Quick shape from one object picture. Pixal3D / TRELLIS.2 gives a textured model but is slow. Photo to 3D Model cleans up a phone photo first.', time: '30 to 60 s' },
  'pixal3d-trellis2': { steps: ['Removes the background (BiRefNet v2)', 'Builds the shape', 'Remeshes it', 'Bakes the texture', 'Saves a GLB'], when: 'When you need the texture too. Pixal3D builds the shape by default; set Model to TRELLIS.2 if a result looks wrong. Hunyuan3D 2.1 Image to Model is much faster for shape only.', time: 'about 1 min (Pixal3D), about 2 min (TRELLIS.2)' },
  'unlimited-svg': { steps: ['Reads your picture', 'Writes the drawing as SVG code (Unlimited SVG, up to the Detail limit)', 'Saves an .svg file'], when: 'Icons, logos and simple graphics you want as scalable shapes. Photos and busy scenes come out as rough simplifications; for a bigger or sharper picture use Model Upscale.', time: 'about 30 s for an icon' },
  // ---- Models: Audio ----
  'ace-step-15': { steps: ['Reads your style tags and lyrics; makes the song longer if the lyrics need it', 'Makes the song (ACE-Step 1.5 XL, 60 steps at CFG 3 for clear vocals)', 'Sets the level without clipping and fades out the end'], when: 'Songs with vocals. For instrumental beds use Stable Audio 3 Music; for sound effects use Stable Audio 3 SFX.', time: '25 to 35 s' },
  'ace-music-flash': { steps: ['Reads your style caption and lyrics', 'Writes the score and a plan: tempo, key, structure (ACE Music V1 Flash)', 'Makes the song in 15 steps, 48 kHz stereo', 'Sets the level without clipping and fades out the end'], when: 'A full song with or without vocals in many languages, fast. ACE-Step 1.5 XL gives more control over tempo, key and language; Stable Audio 3 Music is for instrumental beds.', time: 'about 15 s for 30 s of music', notice: 'ACE Music V1 Flash Community License: where other people use this app, show the text "ACE Music" linked to acemusic.ai on the screen where music is made or played (not needed while only you use it). Free for commercial use under US$500K yearly revenue (tell support@acemusic.ai within 30 days if over). A service whose main job is generating music needs a separate licence. The songs may not be used to train other AI models, and no real singer may be imitated without consent.' },
  'sa3-small-music': { steps: ['Reads your description', 'Makes the music (Stable Audio 3 Small Music, 8 steps)'], when: 'Quick instrumental beds and loops up to 2 minutes. Stable Audio 3 Music (Medium) sounds fuller; ACE-Step 1.5 makes songs with vocals.', time: '5 to 10 s' },
  'sa3-medium-music': { steps: ['Reads your description', 'Makes the music (Stable Audio 3 Medium, 8 steps)'], when: 'Fuller instrumental music up to about 6 minutes. Small is lighter; ACE-Step 1.5 makes songs with vocals.', time: '5 to 15 s once loaded' },
  'sa3-small-sfx': { steps: ['Reads your description', 'Makes the sound (Stable Audio 3 Small SFX), one take or several', 'Sets the level without clipping and fades the end'], when: 'One sound effect or ambience; raise Takes for versions to pick from.', time: '2 to 5 s' },
  'tts-voxcpm2': { steps: ['Reads your text', 'Copies the voice of your sample, or makes one from Voice description', 'Speaks it (VoxCPM2, 48 kHz) and sets an even level'], when: 'All text to speech, one line or long reads, 30 languages. Write Voice description as one full sentence: who, voice texture, pace and mood. A short list of words is followed only roughly. For an exact voice, give a sample.', time: 'about 10 s a line; long reads about 1.25 s per second of speech' },
  'chatterbox-voice-swap': { steps: ['Reads your recording', 'Swaps the voice to the target sample (Chatterbox voice conversion)', 'Sets the level and saves at 48 kHz mono (the model works at 24 kHz)'], when: 'You have a sample of the voice you want: 10 to 20 s of clean speech gets closest. It keeps your accent and delivery, so it moves toward the voice rather than copying it. With no sample, use Change My Voice.', time: '5 to 15 s' },
  // ---- Workflows: Textures ----
  'wf-remove-lighting': { steps: ['Reads the photo texture', 'Removes shadows, highlights and reflections and keeps the surface detail (Qwen Image Edit 2511 + PBR LoRA)'], when: 'Make a photo usable as albedo. Photo to Texture also does this, plus crop, straighten and tiling.', time: '20 to 40 s' },
  'wf-make-seamless': { steps: ['Evens out large light and shadow', 'Pattern: straightens it and crops to whole repeats', 'No pattern: joins the edges along the line where they match best'], when: 'Any texture that should tile. Shoot it straight on: perspective cannot be undone. AI redraw is only for tiles, bricks or planks.', time: 'Auto, Pattern, Join: a few seconds. AI redraw: 15 to 30 s' },
  'wf-photo-texture': { steps: ['Takes a square crop of the photo and flattens it: straight on, no shadows (Qwen Image Edit 2511)', 'Makes it tile: bricks, tiles and planks are cut to whole repeats, anything else is joined where the edges match best', 'Upscales it to a square 1K, 2K or 4K'], when: 'Start from a phone photo. If the texture is already flat and clean, use Make Seamless.', time: '20 to 40 s' },
  'wf-grunge-map': { steps: ['Draws a tiling pattern from your prompt, spread evenly so nothing stands out when it repeats (Z-Image Turbo)', 'Turns it grayscale and pushes the contrast'], when: 'Masks for roughness or dirt blends. For maps from an existing texture use PBR Maps.', time: '5 to 10 s' },
  'wf-pbr-maps': { steps: ['Reads the texture', 'Works out normal, height, roughness and AO from the picture itself', 'Packs an RMA map for Unreal'], when: 'Instant maps, fine for client work. PBR Maps (CHORD) is better quality but research-only.', time: 'a few seconds' },
  'wf-pbr-chord': { steps: ['Estimates the material (Ubisoft CHORD)', 'Makes base colour, normal, height, roughness and metallic', 'Adds AO and an RMA map for Unreal'], when: 'Best quality maps. The license is research-only: use PBR Maps for client work.', time: '10 to 30 s' },
  'wf-depth-normal': { steps: ['Reads the photo or concept art', 'Estimates depth and surface normals of the scene (MoGe-2)'], when: 'Sculpting reference, parallax cards, a quick relief, or a depth pass for Concept Looks. For the fine detail of a flat texture use PBR Maps.', time: '5 to 15 s' },
  // ---- Workflows: Concept ----
  'wf-concept-looks': { steps: ['Reads your render or photo', 'Takes what Guide by says: edges, depth or a pose (or uses your depth pass as it is)', 'Draws the new look with the model you pick'], when: 'Restyle while keeping the camera. Z-Image Turbo is fastest, FLUX.1 Dev has the most detail (non-commercial). To edit by instruction use Qwen Image Edit 2511.', time: 'Z-Image: 10 to 20 s. FLUX.1 Dev: 20 to 30 s' },
  'wf-camera-angles': { steps: ['Reads your picture', 'Builds the camera instruction from your three choices', 'Redraws the subject from that position (Qwen Image Edit 2511 + Multiple-Angles LoRA)'], when: 'See a character, product or vehicle from another side, height or distance. For other edits use Qwen Image Edit 2511.', time: '10 to 20 s' },
  'wf-render-to-photo': { steps: ['Reads your render', 'Redraws it as a realistic photograph with the same layout (Qwen Image Edit 2511 + Anything2Real LoRA)'], when: 'Make a Cinema 4D, Unreal or game render, or an illustration, look like a photo. To restyle while keeping only the layout, use Concept Looks.', time: '10 to 20 s' },
  // ---- Workflows: VFX ----
  'wf-flipbook': { steps: ['Makes a short clip on black from your prompt and an optional start frame (Wan 2.2)', 'Picks evenly spaced frames and pulls the background to pure black', 'Tiles them into a 4x4, 6x6 or 8x8 sheet'], when: 'Any effect you would play as a sprite sheet.', time: '1 to 3 min' },
  // ---- Workflows: 3D Assets ----
  'wf-texture-model': { steps: ['Gives the model a clean UV layout if it has none (or a bad one)', 'Qwen Image Edit paints a reference from your prompt (or your picture)', 'UltraTex paints the surface from 6 views: base colour, metal and roughness, bake to the mesh', 'Normal map and occlusion baked from the geometry', 'Saves a GLB with all maps (and the maps as pictures)'], when: 'You have a 3D model without textures, or with bad ones. A model that already has good UVs keeps them.', time: '1 to 3 min' },
  'wf-photo-to-3d': { steps: ['Cleans up the photo: lighting removed, object alone on a plain background (Qwen Image Edit 2511)', 'Builds the mesh (Hunyuan3D 2.1)', 'Saves a GLB'], when: 'Start from a phone photo. If you already have a clean object picture, Hunyuan3D 2.1 is quicker.', time: '30 to 60 s' },
  'hunyuan3d-refine': { steps: ['Removes the background (BiRefNet v2)', 'Builds a coarse mesh (Hunyuan3D 2.1)', 'Refines the surface from the picture and its mask (Direct3D-V3 1.1)', 'Saves a GLB'], when: 'You want finer surface detail than Hunyuan3D 2.1 alone gives and do not need textures. Slower; Pixal3D / TRELLIS.2 gives a textured model.', time: 'about 35 to 45 s (512 or 1024)' },
  // ---- Workflows: Sound ----
  'wf-change-my-voice': { steps: ['Designs a voice from your description and speaks a sample (Qwen3-TTS VoiceDesign)', 'Converts your recording to that voice (Chatterbox voice conversion)', 'Sets the level and saves at 48 kHz mono'], when: 'You perform the line and describe the voice. It keeps your accent and delivery, so the result moves toward the voice rather than copying it. If you have a sample of the voice, Chatterbox Voice Swap uses it directly.', time: '20 to 60 s' },
  'wf-fix-pops': { steps: ['Finds short pops and clicks (or looks only near the times you give)', 'Rebuilds those few milliseconds from the music either side'], when: 'A finished track with a pop or click in it. Rough edit joins are Smooth Edit Seams.', time: 'a few seconds' },
  'wf-smooth-seams': { steps: ['Marks a short window round each edit point', 'Redraws only those windows so the music flows on (Stable Audio 3 Medium)', 'Sets each redraw to the level of the music around it and crossfades it in'], when: 'A track with rough cuts or length edits. Type the times of your cuts in Edit points (for example 0:12, 0:24); left empty it only finds hard clicks and jumps, not smooth cuts. For a single pop use Fix Pops and Clicks.', time: '5 to 15 s' },
  'wf-key-tempo': { steps: ['Moves the key by the semitones you set', 'Speeds it up or slows it down by the percent you set'], when: 'Fit a track to another key or tempo. No AI; left and right are changed together, so the stereo stays as it was.', time: 'a few seconds' },
  'wf-split-stems': { steps: ['Splits off the vocals and the instrumental (MelBand RoFormer: very little singer left in the instrumental)', 'Splits the track into drums, bass and other (Hybrid Demucs, two passes averaged)', 'All five turned down together only if one would clip'], when: 'Fix, mute or remix one part of a finished track. Saved in the stems folder. For a clean backing track use Instrumental: a little singer can stay in Other on dense mixes.', time: '10 to 40 s' },
  'wf-music-variation': { steps: ['Reads your track and description', 'Redraws it at the Change you set (Stable Audio 3 Medium)', 'Lines it up with your track: same sample rate, start, length and loudness'], when: 'A new take on a track. To change only the key or speed use Change Key and Tempo.', time: '5 to 15 s' },
};

/** Presets that load no AI model: their time has no "first run loads the models" note. */
const NO_MODEL = new Set(['wf-key-tempo', 'wf-fix-pops', 'wf-pbr-maps']);

/** What the preset needs from you, worked out from its controls and manifest. */
export function presetNeeds(w) {
  const c = w?.controls || {}, ai = w?.ai || {};
  const out = [];
  for (const s of c.images || []) out.push(s.title || 'A picture');
  for (const s of ai.inputs || []) out.push(s.label || s.kind);
  if (ai.mask) out.push('The area to change, painted on the picture');
  if (c.prompt?.length) out.push(ai.promptDefault ? 'A prompt (optional: it has a built-in one)' : ai.promptOptional ? 'A prompt (optional)' : 'A prompt');
  return [...new Set(out)];
}

/**
 * Dec 2026: the caution triangle next to the ⓘ in the picker, by the longest
 * render measured on the RTX 5080 at the preset's biggest settings
 * (ABOUT[id].caution = { level, text }): under 5 min no icon, 5 to 10 min
 * yellow, over 10 min red. null = no icon.
 */
export function presetCaution(w) {
  const id = String(w?.id || '').replace(/^ai:/, '');
  return ABOUT[id]?.caution || null;
}

/** The card for one preset: { title, sections: [{ head, text | list }] }. */
export function presetAbout(w) {
  const id = String(w?.id || '').replace(/^ai:/, '');
  const a = ABOUT[id] || {};
  const sections = [];
  const desc = w?.description || w?.ai?.description;
  if (desc) sections.push({ head: 'What it does', text: desc });
  if (a.steps?.length) sections.push({ head: 'Steps', list: a.steps, ordered: true });
  if (a.when) sections.push({ head: 'When to use it', text: a.when });
  const needs = presetNeeds(w);
  if (needs.length) sections.push({ head: 'You give it', list: needs });
  if (a.notice) sections.push({ head: 'Licence', text: a.notice });
  if (a.time) sections.push({ head: 'Time on the RTX 5080', text: NO_MODEL.has(id) ? `${a.time} (rough)` : `${a.time} (rough; the first run also loads the models)` });
  return { title: w?.label || id, sections };
}
