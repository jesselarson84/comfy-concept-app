# Retired presets

Batch 29 (2026-11-30): taken out of the app because a better preset does the same job on the RTX 5080.
The app does not read this folder. The files stay because:

- `wan22-5b-ti2v.json` is the base of the Flipbook Sheet workflow (`scripts/make-ai-workflows.mjs`).
- The tests still use some of these graphs (`test/unit/helpers.js` copies them in).

| Retired | Use instead |
|---|---|
| FLUX.1 Dev, FLUX.2 Klein 4B Text to Image | FLUX.2 Dev |
| FLUX.1 Schnell | Z-Image Turbo |
| FLUX.2 Klein 4B Image Edit, Qwen Image Edit 2509 | Qwen Image Edit 2511 |
| FLUX.2 Klein 4B Inpaint | FLUX.1 Fill |
| Wan 2.2 5B | Wan 2.2 14B |
| SeedVR2 3B Video Upscale, Real-ESRGAN Video Upscale | SeedVR2 7B Video Upscale |

Batch 32 (2026-12-02): the five Concept Looks presets became one, **Concept Looks**, with a Guide by picker
(Edges / Depth / Depth pass / Pose) and a Model picker (Z-Image Turbo / Qwen-Image / FLUX.1 Dev).
`wf-concept-pose.json`, `wf-concept-flux.json` and `wf-concept-qwen.json` stay here because
`scripts/make-ai-workflows.mjs` builds the merged preset from them. Voice Line with Sound was removed (no replacement).

| Retired | Use instead |
|---|---|
| Concept Looks (Edges / Depth / Pose / FLUX.1 Dev / Qwen-Image) | Concept Looks |
| Voice Line with Sound | Voice from Prompt + Sound FX from Prompt |

Batch 33 (2026-12-02): license clean-up for client work. FLUX.2 Dev and FLUX.1 Kontext have
non-commercial model licenses; VibeVoice is research use only; Chatterbox was retired by Resemble.
Chatterbox Voice Swap and Change My Voice keep using Chatterbox voice conversion (no replacement yet).

| Retired | Use instead |
|---|---|
| FLUX.2 Dev Text to Image | FLUX 3 Klein Text to Image |
| FLUX.1 Kontext | FLUX 3 Klein Image Edit |
| VibeVoice TTS, Chatterbox TTS | VoxCPM2 Text to Speech |

Batch 38 (2026-12-07): workflow verification. These were removed outright (no file kept here):

| Removed | Use instead |
|---|---|
| Voice from Prompt | VoxCPM2 Text to Speech with a voice sample |
| Sound FX from Prompt | Stable Audio 3 SFX (it has Takes now) |
| Upscale Texture | the image upscaler (Output size 1K / 2K / 4K) |
| Qwen-Image in Concept Looks | Z-Image Turbo or FLUX.1 Dev |

December 2026 (COMFY-635, 636, 637): better or freer models, picked on the PC. The model files stay installed.

| Retired | Use instead |
|---|---|
| PBR Maps (CHORD), research use only | PBR Maps (Tatami) |
| SeedVR2 7B Image Upscale | Kandinsky Image Upscale (SeedVR2 7B stays for video) |
| ACE Music V1 Flash | MiniMax Music 3 |
