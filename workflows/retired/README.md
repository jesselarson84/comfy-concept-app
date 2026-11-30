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
