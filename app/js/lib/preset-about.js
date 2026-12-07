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
  'z-image-turbo': { steps: ['Reads your prompt', 'Draws the picture in 8 steps (Z-Image Turbo)', 'With Refine + upscale on: redraws it lightly at 1.5x, then upscales it 2x in tiles (Ultimate SD Upscale)'], when: 'The everyday text to image: fast and photographic. Turn on Refine + upscale for a sharper 3x bigger final. Use Qwen 2512 for text and layouts, FLUX 3 Klein for the most detail.', time: '5 to 10 s; about 50 s with Refine + upscale' },
  'qwen-2512-t2i': { steps: ['Reads your prompt', 'Draws the picture in 4 steps (Qwen-Image 2512 + Lightning; 8 steps with 8-step Lightning)'], when: 'Best when the picture needs readable text, signs or a planned layout. Z-Image Turbo is faster for plain looks.', time: '15 to 25 s; about 30 s with 8-step Lightning' },
  'flux3-klein-t2i': { steps: ['Reads your prompt (Qwen3-VL encoder)', 'Draws the picture in 15 steps (FLUX 3 Image Klein, Q8 GGUF)'], when: 'The most detail and the best at long, specific prompts. Z-Image Turbo is quicker for everyday pictures. Outputs are fine for commercial work under US$5M yearly revenue.', time: '10 to 20 s' },
  'qwen-edit-2511': { steps: ['Reads your picture and the instruction', 'Edits it in 4 steps (Qwen Image Edit 2511 + Lightning; 8 steps with 8-step Lightning)'], when: 'The general picture editor: "make it night", "remove the car". Use FLUX 3 Klein Image Edit to keep a face or character exactly the same.', time: '10 to 40 s' },
  'flux3-klein-edit': { steps: ['Reads your picture (and the optional second one) and the instruction', 'Edits it in 16 steps (FLUX 3 Image Klein)'], when: 'Edits that must keep faces, characters and style the same, or combine two pictures. Qwen Image Edit 2511 is the everyday editor.', time: '15 to 30 s' },
  'flux1-fill-inpaint': { steps: ['Takes your picture and the area you painted', 'Repaints only that area to match the scene (FLUX.1 Fill)'], when: 'Fix or replace one part of a picture. To change the whole picture use Qwen Image Edit 2511. Non-commercial license.', time: '30 to 60 s' },
  'flux1-fill-outpaint': { steps: ['Adds empty space around your picture', 'Paints the new area to match (FLUX.1 Fill)'], when: 'Make a shot wider or taller. Non-commercial license.', time: '30 to 60 s' },
  'seedvr2-7b-image': { steps: ['Reads your picture', 'Upscales it and restores detail (SeedVR2 7B)'], when: 'Upscale that adds real detail to soft or small pictures. Use 4x Model Upscale for a quick, exact enlargement.', time: '20 to 60 s' },
  'upscale-4x-model': { steps: ['Enlarges your picture 4x with an upscale model'], when: 'Fast and exact (no AI repainting), so logos and text stay the same. SeedVR2 adds more detail.', time: 'a few seconds' },
  // ---- Models: Video ----
  'ltx25-t2v': { steps: ['Reads your prompt (Gemma 4 encoder, int8)', 'Makes the clip and its sound at half size (LTX-2.5 int8, 8 steps)', 'Upscales it 2x to 1280 x 704 and refines it (3 steps)', 'Saves the video with sound'], when: 'Text to video with synced sound (footsteps, ambience, voices) at 720p. Wan 2.2 14B makes silent clips.', time: '25 to 40 s for 5 s at 720p' },
  'ltx25-i2v': { steps: ['Reads your picture and prompt', 'Animates it with sound at half size (LTX-2.5 int8)', 'Upscales it 2x to 1280 x 704, keeping your picture as the first frame', 'Saves the video with sound'], when: 'Animate a still and get sound with it. To also set the last frame, use LTX-2.5 First + Last Frame. Wan 2.2 14B Image to Video makes silent clips.', time: '30 to 45 s for 5 s at 720p' },
  'ltx25-flf2v': { steps: ['Reads your two pictures and prompt', 'Makes the clip with sound at half size, pinned to your first and last frame (LTX-2.5 int8)', 'Upscales it 2x to 1280 x 704, pinned again', 'Saves the video with sound'], when: 'You know how the shot starts and ends. Use two pictures of the same scene for a smooth move; very different pictures give a cut. With only a start picture, use LTX-2.5 Image to Video.', time: '30 to 45 s for 5 s at 720p' },
  'ltx25-control': { steps: ['Reads your video and turns it into a pose, depth or edge video', 'Makes the new clip and its sound at half size, following that video (LTX-2.5 int8 + Union Control IC-LoRA)', 'Upscales it 2x and refines it', 'Saves the video with sound'], when: 'Copy how something moves (a dance, a walk, a camera move) onto a new subject and place. To animate a still picture, use LTX-2.5 Image to Video.', time: '35 to 60 s for 5 s at 720p' },
  'ltx25-extend': { steps: ['Reads your clip and takes its last 17 frames', 'Makes the next part with sound, starting from those frames (LTX-2.5 int8)', 'Upscales it 2x', 'Joins your clip and the new part (sound too) into one video'], when: 'Make a clip longer. Run it again on the result to keep going.', time: '40 to 60 s for 5 s more at 720p' },
  'wan22-14b-t2v': { steps: ['Reads your prompt', 'Makes the clip in two passes (Wan 2.2 14B high + low noise, 4 steps with Lightning)'], when: 'The main text to video. HunyuanVideo 1.5 can upscale to 720p or 1080p.', time: '1 to 2 min per clip' },
  'wan22-14b-i2v': { steps: ['Reads your picture and prompt', 'Animates it in two passes (Wan 2.2 14B, 4 steps with Lightning)'], when: 'Animate a still. HunyuanVideo 1.5 Image to Video can upscale to 720p or 1080p.', time: '1 to 2 min per clip' },
  'hunyuanvideo15-t2v': { steps: ['Reads your prompt', 'Makes the clip at 480p (HunyuanVideo 1.5)', 'Optionally upscales it to 720p or 1080p'], when: 'Text to video with a built-in upscale. Wan 2.2 14B is usually quicker at 480p.', time: '2 to 5 min' },
  'hunyuanvideo15-i2v': { steps: ['Reads your picture and prompt', 'Animates it at 480p (HunyuanVideo 1.5)', 'Optionally upscales it to 720p or 1080p'], when: 'Image to video with a built-in upscale. Wan 2.2 14B Image to Video is usually quicker.', time: '2 to 5 min' },
  'seedvr2-7b-video': { steps: ['Reads your clip', 'Upscales every frame and restores detail (SeedVR2 7B)'], when: 'Upscale a short video. Keep clips short: it is heavy.', time: 'several minutes per clip' },
  // ---- Models: 3D ----
  'hunyuan3d-21': { steps: ['Removes the background (BiRefNet)', 'Builds an untextured mesh (Hunyuan3D 2.1)', 'Saves a GLB'], when: 'Quick shape from one object picture. Pixal3D / TRELLIS.2 gives a textured model but is slow. Photo to 3D Model cleans up a phone photo first.', time: '30 to 60 s' },
  'pixal3d-trellis2': { steps: ['Builds the shape (Pixal3D + TRELLIS.2)', 'Remeshes it', 'Bakes the texture', 'Saves a GLB'], when: 'A textured model from one picture. Hunyuan3D 2.1 is much faster when you only need the shape.', time: '3 to 6 min' },
  // ---- Models: Audio ----
  'ace-step-15': { steps: ['Reads your style tags and lyrics', 'Makes the song (ACE-Step 1.5 XL, 50 steps)'], when: 'Songs and music with vocals. For sound effects use Stable Audio 3 SFX.', time: '30 to 90 s' },
  'sa3-small-music': { steps: ['Reads your description', 'Makes the music (Stable Audio 3 Small Music, 8 steps)'], when: 'Quick instrumental beds and loops up to 2 minutes. Stable Audio 3 Music (Medium) sounds fuller; ACE-Step 1.5 makes songs with vocals.', time: '5 to 10 s' },
  'sa3-medium-music': { steps: ['Reads your description', 'Makes the music (Stable Audio 3 Medium, 8 steps)'], when: 'Fuller instrumental music up to about 6 minutes. Small is lighter; ACE-Step 1.5 makes songs with vocals.', time: '5 to 15 s once loaded' },
  'sa3-small-sfx': { steps: ['Reads your description', 'Makes the sound (Stable Audio 3 Small SFX)'], when: 'One sound effect or ambience. Sound FX from Prompt makes several takes at once to pick from.', time: '5 to 15 s' },
  'tts-voxcpm2': { steps: ['Reads your text', 'Clones the voice of your sample, or makes one from your description', 'Speaks it at 48 kHz (VoxCPM2)'], when: 'All text to speech: one line or long reads, 30 languages. Apache license, fine for client work.', time: '5 to 15 s' },
  'chatterbox-voice-swap': { steps: ['Reads your recording', 'Swaps the voice to the target sample (Chatterbox voice conversion)'], when: 'You have a sample of the voice you want. With no sample, use Change My Voice and describe the voice instead.', time: '5 to 15 s' },
  // ---- Workflows: Textures ----
  'wf-texture-upscale': { steps: ['Enlarges the texture with an upscale model', 'Fits it to 1K / 2K / 4K on the long side'], when: 'Bigger texture with no repainting, so logos and text stay exact.', time: 'a few seconds' },
  'wf-remove-lighting': { steps: ['Reads the photo texture', 'Removes shadows, highlights and reflections and keeps the surface detail (Qwen Image Edit 2511 + PBR LoRA)'], when: 'Make a photo usable as albedo. Photo to Texture also does this, plus crop, straighten and tiling.', time: '20 to 40 s' },
  'wf-make-seamless': { steps: ['Auto (default): looks for a repeating pattern', 'Pattern: straightens it and crops to whole repeats so the edges line up', 'Blend (no pattern): fades across the seams. AI redraw: Z-Image redraws the whole texture without edges'], when: 'Make an existing texture tile. Pattern lines up geometric repeats (carpet, tiles, wallpaper); Blend keeps fine grain; AI redraw suits structured surfaces only.', time: 'Auto, Pattern, Blend: a few seconds. AI redraw: 15 to 30 s' },
  'wf-photo-texture': { steps: ['Crops out the surface you name, straightens it and evens the lighting (Qwen Image Edit 2511)', 'Makes it seamless (Blend by default)', 'Sizes it to 1K / 2K / 4K'], when: 'Start from a phone photo of a surface. If the texture is already flat and clean, use Make Seamless.', time: '30 to 60 s' },
  'wf-grunge-map': { steps: ['Draws a tiling grayscale pattern from your prompt (Z-Image Turbo)', 'Turns it grayscale and pushes the contrast'], when: 'Masks for roughness or dirt blends. For maps from an existing texture use PBR Maps.', time: '10 to 20 s' },
  'wf-pbr-maps': { steps: ['Reads the texture', 'Works out normal, height, roughness and AO from the picture itself', 'Packs an RMA map for Unreal'], when: 'Instant maps, fine for client work. PBR Maps (CHORD) is better quality but research-only.', time: 'a few seconds' },
  'wf-pbr-chord': { steps: ['Estimates the material (Ubisoft CHORD)', 'Makes base colour, normal, height, roughness and metallic', 'Adds AO and an RMA map for Unreal'], when: 'Best quality maps. The license is research-only: use PBR Maps for client work.', time: '10 to 30 s' },
  'wf-depth-normal': { steps: ['Reads the photo or concept art', 'Estimates depth and surface normals of the scene (MoGe-2)'], when: 'Depth and normals of a whole scene. For a flat texture use PBR Maps.', time: '5 to 15 s' },
  // ---- Workflows: Concept ----
  'wf-concept-looks': { steps: ['Reads your render or photo', 'Takes its edges, depth, depth pass or pose (Guide by)', 'Draws the new look from your prompt with the picked model, keeping that layout'], when: 'Restyle a greybox, render or pose while keeping the camera. Z-Image Turbo is fastest; Qwen-Image follows the prompt closely; FLUX.1 Dev has the most detail (non-commercial). To edit a picture by instruction use Qwen Image Edit 2511.', time: 'Z-Image: 10 to 20 s. Qwen-Image: 20 to 40 s. FLUX.1 Dev: 1 to 2 min' },
  'wf-camera-angles': { steps: ['Reads your picture', 'Builds the camera instruction from your three choices', 'Redraws the subject from that position (Qwen Image Edit 2511 + Multiple-Angles LoRA)'], when: 'See a character, product or vehicle from another side, height or distance. For other edits use Qwen Image Edit 2511.', time: '10 to 20 s' },
  'wf-render-to-photo': { steps: ['Reads your render', 'Redraws it as a realistic photograph with the same layout (Qwen Image Edit 2511 + Anything2Real LoRA)'], when: 'Make a Cinema 4D, Unreal or game render, or an illustration, look like a photo. To restyle while keeping only the layout, use Concept Looks.', time: '10 to 20 s' },
  // ---- Workflows: VFX ----
  'wf-flipbook': { steps: ['Makes a short clip on black (Wan 2.2)', 'Picks evenly spaced frames', 'Tiles them into a square grid'], when: 'Smoke, fire, dust or sparks for Unreal particles.', time: '1 to 3 min' },
  // ---- Workflows: 3D Assets ----
  'wf-photo-to-3d': { steps: ['Cleans up the photo: lighting removed, object alone on a plain background (Qwen Image Edit 2511)', 'Builds the mesh (Hunyuan3D 2.1)', 'Saves a GLB'], when: 'Start from a phone photo. If you already have a clean object picture, Hunyuan3D 2.1 is quicker.', time: '1 to 2 min' },
  // ---- Workflows: Sound ----
  'wf-voice-line-swap': { steps: ['Speaks the line you type in the voice of your target sample (VoxCPM2 voice cloning)'], when: 'Type a line and hear it in a voice you have a sample of. To perform the line yourself use Change My Voice or Chatterbox Voice Swap.', time: '10 to 30 s' },
  'wf-change-my-voice': { steps: ['Designs a voice from your description and speaks a sample (Qwen3-TTS VoiceDesign)', 'Converts your recording to that voice (Chatterbox voice conversion)'], when: 'You perform the line and describe the voice. If you have a sample of the voice, Chatterbox Voice Swap uses it directly.', time: '20 to 60 s' },
  'wf-sfx-set': { steps: ['Reads your description', 'Makes several different takes at once (Stable Audio 3 Small SFX)'], when: 'Pick the best of several takes. Stable Audio 3 SFX makes one at a time.', time: '10 to 30 s' },
  'wf-fix-pops': { steps: ['Finds short pops and clicks (or looks only near the times you give)', 'Rebuilds those few milliseconds from the music either side'], when: 'A finished track with a pop or click in it. Rough edit joins are Smooth Edit Seams.', time: 'a few seconds' },
  'wf-smooth-seams': { steps: ['Marks a short window round each edit point', 'Redraws only those windows to flow on (Stable Audio 3 Medium)', 'Puts them back into the track with crossfades, same length'], when: 'A track with rough cuts or length edits. A single pop or click is Fix Pops and Clicks.', time: '5 to 15 s' },
  'wf-key-tempo': { steps: ['Moves the key by the semitones you set', 'Speeds it up or slows it down by the percent you set'], when: 'Fit a track to another key or tempo. No AI: small changes sound cleanest.', time: 'a few seconds' },
  'wf-split-stems': { steps: ['Splits the track into drums, bass, other and vocals (Hybrid Demucs)', 'Adds drums, bass and other back together as the instrumental'], when: 'Fix, mute or remix one part of a finished track.', time: '5 to 20 s' },
  'wf-music-variation': { steps: ['Reads your track and description', 'Redraws it at the strength you set, same length and timing (Stable Audio 3 Medium)'], when: 'A new take on a track. To change only the key or speed use Change Key and Tempo.', time: '5 to 15 s' },
};

/** What the preset needs from you, worked out from its controls and manifest. */
export function presetNeeds(w) {
  const c = w?.controls || {}, ai = w?.ai || {};
  const out = [];
  for (const s of c.images || []) out.push(s.title || 'A picture');
  for (const s of ai.inputs || []) out.push(s.label || s.kind);
  if (ai.mask) out.push('The area to change, painted on the picture');
  if (c.prompt?.length) out.push(ai.promptDefault ? 'A prompt (optional: it has a built-in one)' : 'A prompt');
  return [...new Set(out)];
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
  if (a.time) sections.push({ head: 'Time on the RTX 5080', text: `${a.time} (rough; the first run also loads the models)` });
  return { title: w?.label || id, sections };
}
