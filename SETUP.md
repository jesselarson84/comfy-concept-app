# Setting up Comfy UI (the Comfy Concept app)

From a fresh clone to using the app on your phone or tablet.

```
phone / tablet --HTTPS over Tailscale--> this app (Node, 127.0.0.1:3100 on the PC) --localhost--> ComfyUI (127.0.0.1:8188)
```

- The app and ComfyUI run on the same Windows PC.
- Your phone only talks to the app, through Tailscale. ComfyUI is never opened to the network.

**How to use this guide.** Work through the sections in order. Every section has the same parts:

- **Goal**: what the section gets you.
- **Steps**: tick them off as you go.
- **Done when**: one command or check. Don't move on until it passes.
- **If it fails**: where to look.

Sections marked **Required** are needed for the app to run. **Optional** ones add features.

## Placeholders

Replace these wherever they appear. They're always written exactly like this:

| Placeholder | Meaning | Example |
|---|---|---|
| `<you>` | Your Windows user name | `alex` |
| `<owner>` | The GitHub account the repo lives under | `someone` |
| `<app-folder>` | Where you cloned the repo | `C:\Code\comfy-concept-app` |
| `<models>` | ComfyUI's models folder | `C:\Users\<you>\AppData\Local\Comfy-Desktop\ComfyUI-Shared\models` |
| `<custom_nodes>` | ComfyUI's custom nodes folder | `C:\Users\<you>\AppData\Local\Comfy-Desktop\ComfyUI-Installs\ComfyUI\ComfyUI\custom_nodes` |
| `<output>` | ComfyUI's output folder | `C:\Users\<you>\AppData\Local\Comfy-Desktop\ComfyUI-Shared\output` |
| `<pc-name>.<tailnet>.ts.net` | The PC's Tailscale address (shown in step 8) | `studio-pc.example-tailnet.ts.net` |

Commands are for **PowerShell** on the PC unless a step says otherwise.

## Contents

| # | Section | Needed? |
|---|---|---|
| 1 | [What you need](#1-what-you-need) | Required |
| 2 | [Install ComfyUI](#2-install-comfyui) | Required |
| 3 | [Install the custom nodes](#3-install-the-custom-nodes) | Optional (some presets) |
| 4 | [Download the models](#4-download-the-models) | Required (3 files), the rest optional |
| 5 | [Get the app and start it](#5-get-the-app-and-start-it) | Required |
| 6 | [Your own settings (config.local.json)](#6-your-own-settings-configlocaljson) | Optional (recommended) |
| 7 | [Keep it running](#7-keep-it-running) | Optional (recommended) |
| 8 | [Reach it from your phone with Tailscale](#8-reach-it-from-your-phone-with-tailscale) | Required for phone use |
| 9 | [Install it on the phone or tablet](#9-install-it-on-the-phone-or-tablet) | Required for phone use |
| 10 | [Claude features](#10-claude-features) (and the free local Qwen) | Optional |
| 11 | [LoRA training (AI Toolkit)](#11-lora-training-ai-toolkit) | Optional |
| 12 | [Kid mode](#12-kid-mode) | Optional (for the kids' devices) |
| 13 | [Troubleshooting](#13-troubleshooting) | |

---

## 1. What you need

**Required.**

**Goal:** the PC has the tools the later steps use.

**Steps**

- [ ] A Windows PC with an **NVIDIA GPU**. This PC has an **RTX 5080 (16 GB)**; the presets also run on 11 GB cards (they were first tuned on an RTX 2080 Ti), and the app warns when a preset is tight on your card.
- [ ] **Node.js 22 or newer** from https://nodejs.org (the LTS installer).
- [ ] **git** from https://git-scm.com/download/win
- [ ] **Disk space:** about 20 GB for the minimum models; the full set is well over 150 GB.
- [ ] *(Optional)* An **Anthropic API account** with credits, for the Claude features (section 10).

**Done when**

```powershell
node --version   # v22 or higher
git --version    # any version
```

**If it fails:** close and reopen PowerShell after installing, so it finds the new programs.

## 2. Install ComfyUI

**Required.**

**Goal:** ComfyUI runs on the PC, reachable only from the PC itself.

**Steps**

- [ ] Install **Comfy Desktop** from https://www.comfy.org/download and finish its first-run setup.
- [ ] Leave its network settings at their defaults. **Don't add `--listen`**: the app runs on the same PC and talks to ComfyUI over localhost.
- [ ] Note the folders `<models>`, `<custom_nodes>` and `<output>` (see [Placeholders](#placeholders)). With a portable or manual ComfyUI install, use its own `models`, `custom_nodes` and `output` folders instead.

**Done when**

```powershell
(Invoke-WebRequest http://127.0.0.1:8188/system_stats -UseBasicParsing).StatusCode   # 200
```

**If it fails:** see [ComfyUI not reachable](#comfyui-not-reachable).

## 3. Install the custom nodes

**Optional.** Most presets use only ComfyUI's built-in nodes. A preset whose node pack is missing shows **missing node** in the app, and everything else still works.

**Goal:** the node packs for the presets you want are installed.

**Steps**

- [ ] Pick the packs you need from the table below.
- [ ] Install each one with **ComfyUI Manager**: *Manager* → *Custom Nodes Manager* → search the name → *Install*.
- [ ] Restart ComfyUI.

| Node pack | Needed for |
|---|---|
| **ComfyUI-GGUF** (city96) | FLUX 3 Klein (batch 33; LTX-2.5 runs int8 without it since batch 34), FLUX.1 Fill (and its GGUF fallbacks), Qwen 2512, Qwen Image Edit 2511, Concept Looks (with FLUX.1 Dev), Remove Lighting, Photo to Texture, Photo to 3D Model, Camera Angles, Render to Photo |
| **ComfyUI_UltimateSDUpscale** (ssitu) | Z-Image Turbo *Refine + upscale* (batch 34): the 2x tiled upscale. Without it the option is hidden and Z-Image runs as before. |
| **comfyui_controlnet_aux** (Fannovel16) | Concept Looks (Pose), LTX-2.5 Video Control (Pose, Depth, Edges). It downloads its own pose-detector files on first use. |
| **ComfyUI-Inpaint-CropAndStitch** (lquesada) | FLUX.1 Fill |
| **comfyui-inpaint-nodes** (Acly) | FLUX.1 Fill |
| **ComfyUI-Chatterbox** (wildminder) | Chatterbox Voice Swap, Change My Voice |
| **ComfyUI-VoxCPM** | VoxCPM2 text to speech (batch 33) |
| **TTS Audio Suite** (diodiogod, `tts_audio_suite`) | Change My Voice (batch 32): its Qwen3-TTS engine and Voice Designer. The *Voice Design - 1.7B VoiceDesign* model downloads itself on first use. Batch 39: its *Noise or Vocal Removal* node (MelBand RoFormer) gives Split into Stems its vocals and instrumental. |

- [ ] Install the app's own ComfyUI add-on. It adds **AI Models** / **AI Workflows** to ComfyUI's right-click menu and a **Concept** tab to ComfyUI's left sidebar that shows this app next to the node graph (drag the panel's edge to make it wider; the app must be running). Since batch 28 it also has two small nodes that **Make Seamless, Photo to Texture and Grunge Map need** (*Seamless Model (wrap-around)* and *VAE Decode (Seamless)*); without it those three show **missing node**. Batch 37 adds a third, *Pattern Tile (whole repeats)*, for Make Seamless's Auto and Pattern methods: install it again and restart ComfyUI. Batch 44 adds two more (*Fill Unseen Texture* and *Mesh Has Usable UVs*, they need scipy, which ComfyUI Desktop has) that **Texture a Model needs**: run the command below and restart ComfyUI (not just reload the page) so the new nodes load. Run this after section 5, then **restart** ComfyUI (a page reload is enough when only the menus changed):

  ```powershell
  cd <app-folder>
  node scripts/sync-comfy-menu.mjs --install "<custom_nodes>"
  ```

  Run it again after each update of the app: it also removes menu entries for presets that were taken out. Batch 55 adds nodes that **LTX-2.5 Extend**, **LTX-2.5 Control** and **Photo to Texture** need (and the 4K size of Grunge Map uses): run the command and restart ComfyUI, or those three stay greyed out. Since December 29, 2026 **PBR Maps (Tatami)** needs one too (*Which Sides Tile*): the same command and a ComfyUI restart.

**Done when:** after a ComfyUI restart, each pack you installed is listed as installed in *Manager* → *Custom Nodes Manager*. Once the app runs (section 5), the presets that use it are no longer greyed out with **missing node**.

**If it fails:** ComfyUI's log names the pack that failed to load. Reinstall it from the Manager, or use *Try fix*.

## 4. Download the models

**Required: 3 files** (Z-Image Turbo, the default preset). **The rest are optional**: get the ones for the presets you want.

**Goal:** the model files for your presets are in `<models>`.

**Steps**

- [ ] Check what's missing. This asks the running ComfyUI, so model folders you added to ComfyUI count too:

  ```powershell
  cd <app-folder>
  node scripts/check-models.mjs --required         # the minimum
  node scripts/check-models.mjs                    # everything
  node scripts/check-models.mjs --preset qwen-edit-2511,z-image-turbo   # some presets
  ```

- [ ] Get the missing files. Either let the script download them into `<models>`:

  ```powershell
  node scripts/check-models.mjs --required --download
  node scripts/check-models.mjs --preset qwen-edit-2511 --download
  ```

  or download them yourself from the tables below and save each file in the `<models>` subfolder shown.
- [ ] Restart ComfyUI, or press *Refresh* in it.

The full list is in [`config/models.json`](config/models.json) (file, folder, link, presets), which the script and the app's tests use. Add `--json` for output a script can read, and `--models-dir "<path>"` if your models folder is somewhere else.

**Done when**

```powershell
node scripts/check-models.mjs --required   # ends with "3 of 3 present", exit code 0
```

**If it fails:** see [A preset says "needs download" or "missing node"](#a-preset-says-needs-download-or-missing-node).

> **Licenses.** Some models have their own terms. Check the model's page before using results commercially. The ⓘ card of a preset with limits has a *License* section.

| Model | Presets | Limit |
|---|---|---|
| FLUX.1 Dev / Fill, FLUX.1 ControlNet Union Pro 2.0 | Concept Looks (with FLUX.1 Dev), FLUX.1 Fill (inpaint, outpaint) | non-commercial |
| FLUX.2 Klein base 9B + UltraTex | Texture a Model | non-commercial |
| 4x-UltraSharp, Remacri | Model Upscale, Photo to Texture, the 4K size | CC BY-NC-SA 4.0, non-commercial |
| Hunyuan3D 2.1, HunyuanVideo 1.5 | Hunyuan3D 2.1, Hunyuan3D 2.1 + Direct3D Refine, Photo to 3D Model, HunyuanVideo 1.5 | not licensed in the EU, the UK or South Korea, results included |
| Stable Audio 3 (its text encoder: Gemma terms) | Stable Audio 3 (SFX, Music), Smooth Edit Seams, Music Variation | commercial use under $1M yearly revenue, after registering |
| DINOv3 encoders, BiRefNet v2 | Pixal3D, Hunyuan3D 2.1, Hunyuan3D 2.1 + Direct3D Refine, Photo to 3D Model, Texture a Model | DINOv3 License: check the terms for commercial use |
| FLUX 3 Klein | FLUX 3 Klein (Text to Image, Image Edit) | commercial use under $5M yearly revenue |
| LTX-2.5 | every LTX-2.5 preset | commercial use under $10M yearly revenue |
| MiniMax-Music3 | MiniMax Music 3 | a commercial product that uses it must show the name MiniMax-Music3 on screen |

### Required: Z-Image Turbo

| Needed? | File | Folder | Download | Used by |
|---|---|---|---|---|
| Required | `z_image_turbo_bf16.safetensors` | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/diffusion_models/z_image_turbo_bf16.safetensors) | Z-Image Turbo (default), Concept Looks, Make Seamless (AI redraw), Grunge Map |
| Required | `qwen_3_4b.safetensors` | `text_encoders` | [link](https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/text_encoders/qwen_3_4b.safetensors) | Z-Image Turbo and the Z-Image workflows |
| Required | `ae.safetensors` | `vae` | [link](https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/vae/ae.safetensors) | Z-Image Turbo, FLUX.1 Fill, Concept Looks with FLUX.1 Dev, Kandinsky Image Upscale |

### Optional: Image

| Needed? | File | Folder | Download | Used by |
|---|---|---|---|---|
| Optional | `flux-3-image-klein-Q8_0.gguf` (6.1 GB) | `unet` | [link](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/main/flux-3-image-klein-Q8_0.gguf) | FLUX 3 Klein Text to Image and Image Edit (batch 33; free for commercial use only under $5M yearly revenue) |
| Optional | `qwen3vl_4b_bf16.safetensors` (8.9 GB) | `text_encoders` | [link](https://huggingface.co/Comfy-Org/Qwen3-VL/resolve/main/text_encoders/qwen3vl_4b_bf16.safetensors) | FLUX 3 Klein |
| Optional | `flux3-klein-vae.safetensors` | `vae` | [link](https://huggingface.co/Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/vae/flux2-vae.safetensors) | FLUX 3 Klein. Save it as `flux3-klein-vae.safetensors` (the link downloads `flux2-vae.safetensors`). |
| Optional | `flux1-dev-fp8-e4m3fn.safetensors` (11.9 GB) | `diffusion_models` | [link](https://huggingface.co/Kijai/flux-fp8/resolve/main/flux1-dev-fp8-e4m3fn.safetensors) | Concept Looks with FLUX.1 Dev on 16 GB+ cards (the GGUF below on smaller ones) |
| Optional | `flux1-dev-Q5_K_S.gguf` | `diffusion_models` | [link](https://huggingface.co/city96/FLUX.1-dev-gguf/resolve/main/flux1-dev-Q5_K_S.gguf) | Concept Looks with FLUX.1 Dev |
| Optional | `flux1-fill-dev-fp8.safetensors` (11.9 GB) | `diffusion_models` | [link](https://huggingface.co/1038lab/FLUX.1-Fill-dev_fp8/resolve/main/FLUX.1-Fill-dev_fp8.safetensors) (saves as `FLUX.1-Fill-dev_fp8.safetensors`: **rename it**; the script does this for you) | FLUX.1 Fill on 16 GB+ cards (the GGUF below on smaller ones) |
| Optional | `flux1-fill-dev-Q5_K_S.gguf` | `diffusion_models` | [link](https://huggingface.co/YarvixPA/FLUX.1-Fill-dev-GGUF/resolve/main/flux1-fill-dev-Q5_K_S.gguf) | FLUX.1 Fill (inpaint, outpaint) |
| Optional | `t5xxl_fp8_e4m3fn.safetensors` | `text_encoders` | [link](https://huggingface.co/comfyanonymous/flux_text_encoders/resolve/main/t5xxl_fp8_e4m3fn.safetensors) | FLUX.1 Fill, Concept Looks with FLUX.1 Dev |
| Optional | `clip_l.safetensors` | `text_encoders` | [link](https://huggingface.co/comfyanonymous/flux_text_encoders/resolve/main/clip_l.safetensors) | FLUX.1 Fill, Concept Looks with FLUX.1 Dev |
| Optional | `qwen-image-2512-Q4_K_S.gguf` | `diffusion_models` | [link](https://huggingface.co/unsloth/Qwen-Image-2512-GGUF/resolve/main/qwen-image-2512-Q4_K_S.gguf) | Qwen 2512 (the fp8 file gave noise on the RTX 5080) |
| Optional | `Qwen-Image-2512-Lightning-4steps-V1.0-fp32.safetensors` | `loras` | [link](https://huggingface.co/lightx2v/Qwen-Image-2512-Lightning/resolve/main/Qwen-Image-2512-Lightning-4steps-V1.0-fp32.safetensors) | Qwen 2512 |
| Optional | `Qwen-Image-2512-Lightning-8steps-V1.0-bf16.safetensors` | `loras` | [link](https://huggingface.co/lightx2v/Qwen-Image-2512-Lightning/resolve/main/Qwen-Image-2512-Lightning-8steps-V1.0-bf16.safetensors) | Qwen 2512 with *Lightning: 8-step* (batch 35; Apache 2.0) |
| Optional | `qwen_image_edit_2511_fp8mixed.safetensors` (20.5 GB) | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/Qwen-Image-Edit_ComfyUI/resolve/main/split_files/diffusion_models/qwen_image_edit_2511_fp8mixed.safetensors) | Qwen Image Edit 2511, Remove Lighting, Photo to Texture, Photo to 3D Model, Camera Angles, Render to Photo, Texture a Model on 16 GB+ cards (the GGUF below on smaller ones) |
| Optional | `qwen-image-edit-2511-Q5_K_M.gguf` | `diffusion_models` | [link](https://huggingface.co/unsloth/Qwen-Image-Edit-2511-GGUF/resolve/main/qwen-image-edit-2511-Q5_K_M.gguf) | Qwen Image Edit 2511, Remove Lighting, Photo to Texture, Photo to 3D Model, Camera Angles, Render to Photo |
| Optional | `Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors` | `loras` | [link](https://huggingface.co/lightx2v/Qwen-Image-Edit-2511-Lightning/resolve/main/Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors) | the same as Qwen Image Edit 2511 |
| Optional | `Qwen-Image-Edit-2511-Lightning-8steps-V1.0-bf16.safetensors` | `loras` | [link](https://huggingface.co/lightx2v/Qwen-Image-Edit-2511-Lightning/resolve/main/Qwen-Image-Edit-2511-Lightning-8steps-V1.0-bf16.safetensors) | Qwen Image Edit 2511, Camera Angles and Render to Photo with *Lightning: 8-step* (batch 35; Apache 2.0) |
| Optional | `qwen-image-edit-2511-multiple-angles-lora.safetensors` | `loras` | [link](https://huggingface.co/fal/Qwen-Image-Edit-2511-Multiple-Angles-LoRA/resolve/main/qwen-image-edit-2511-multiple-angles-lora.safetensors) | Camera Angles (batch 35; fal, Apache 2.0) |
| Optional | `qwen-image-edit-2511-pbr-v2.safetensors` | `loras` | [link](https://huggingface.co/Mike0021/qwen-image-edit-2511-pbr-lora/resolve/main/pbr2/step-4215.safetensors) | Remove Lighting (PBR LoRA v2, Apache 2.0). Downloaded by hand it needs its key names changed before ComfyUI reads it: let `node scripts/check-models.mjs --download --preset wf-remove-lighting` fetch it, which does that |
| Optional | `anything2real_2601_A_final_patched.safetensors` | `loras` | [link](https://huggingface.co/lrzjason/Anything2Real/resolve/main/anything2real_2601_A_final_patched.safetensors) | Render to Photo (batch 35; lrzjason Anything2Real 2601 A, Apache 2.0) |
| Optional | `qwen_2.5_vl_7b_fp8_scaled.safetensors` | `text_encoders` | [link](https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/main/split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors) | every Qwen preset, HunyuanVideo 1.5 |
| Optional | `qwen_image_vae.safetensors` | `vae` | [link](https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/main/split_files/vae/qwen_image_vae.safetensors) | every Qwen preset |
| Optional | `Kandinsky-ImageSR-2.0-INT8-ConvRot.safetensors` (4.0 GB) | `diffusion_models` | [link](https://huggingface.co/kandinskylab/Kandinsky-ImageSR-2.0-INT8-ConvRot/resolve/main/Kandinsky-ImageSR-2.0-INT8-ConvRot.safetensors) | Kandinsky Image Upscale (MIT; needs ComfyUI 0.50.0 or newer) |
| Optional | `seedvr2_7b_int8_convrot.safetensors` | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/SeedVR2/resolve/main/diffusion_models/seedvr2_7b_int8_convrot.safetensors) | SeedVR2 7B Video Upscale |
| Optional | `seedvr2_ema_vae_fp16.safetensors` | `vae` | [link](https://huggingface.co/Comfy-Org/SeedVR2/resolve/main/vae/seedvr2_ema_vae_fp16.safetensors) | SeedVR2 7B Video Upscale |
| Optional | `4x-UltraSharp.safetensors` | `upscale_models` | [link](https://huggingface.co/Kim2091/UltraSharp/resolve/main/4x-UltraSharp.safetensors) | Model Upscale, Photo to Texture, the 4K resolution option (CC BY-NC-SA 4.0, non-commercial) |
| Optional | `4x-ClearRealityV1.safetensors` | `upscale_models` | [link](https://huggingface.co/Kim2091/ClearRealityV1/resolve/main/4x-ClearRealityV1.safetensors) | Model Upscale (one of the model choices; Apache-2.0 on its model page, CC BY-NC-SA 4.0 on OpenModelDB: check the terms) |
| Optional | `4x_NMKD-Siax_200k.pth` | `upscale_models` | [link](https://huggingface.co/LS110824/upscale/resolve/main/4x_NMKD-Siax_200k.pth) | Model Upscale (one of the model choices; WTFPL) |
| Optional | `4x_foolhardy_Remacri.pth` | `upscale_models` | [link](https://huggingface.co/FacehugmanIII/4x_foolhardy_Remacri/resolve/main/4x_foolhardy_Remacri.pth) | Model Upscale (one of the model choices; CC BY-NC-SA 4.0, non-commercial) |

### Optional: Concept and texture workflows

| Needed? | File | Folder | Download | Used by |
|---|---|---|---|---|
| Optional | `Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors` (6.7 GB) | `model_patches` | [link](https://huggingface.co/alibaba-pai/Z-Image-Turbo-Fun-Controlnet-Union-2.1/resolve/main/Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors) | Concept Looks |
| Optional | `Z-Image-Turbo-Fun-Controlnet-Union-2.1-lite-2602-8steps.safetensors` (2 GB) | `model_patches` | [link](https://huggingface.co/alibaba-pai/Z-Image-Turbo-Fun-Controlnet-Union-2.1/resolve/main/Z-Image-Turbo-Fun-Controlnet-Union-2.1-lite-2602-8steps.safetensors) | A lighter choice in Concept Looks |
| Optional | `FLUX.1-dev-ControlNet-Union-Pro-2.0.safetensors` | `controlnet` | [link](https://huggingface.co/Shakker-Labs/FLUX.1-dev-ControlNet-Union-Pro-2.0/resolve/main/diffusion_pytorch_model.safetensors) (saves as `diffusion_pytorch_model.safetensors`: **rename it**; the script does this for you) | Concept Looks with FLUX.1 Dev |
| Optional | `depth_anything_3_base.safetensors` | `geometry_estimation` | [link](https://huggingface.co/Comfy-Org/Depth-Anything-3/resolve/main/geometry_estimation/depth_anything_3_base.safetensors) | Concept Looks (Depth) |
| Optional | `moge_2_vitl_normal_fp16.safetensors` | `geometry_estimation` | [link](https://huggingface.co/Comfy-Org/MoGe/resolve/main/geometry_estimation/moge_2_vitl_normal_fp16.safetensors) | Depth + Normal, Pixal3D, Concept Looks |
| Optional | `qwen_image_edit_2509_int8_convrot.safetensors` (20.5 GB) | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/Comfy-Tatami/resolve/main/diffusion_models/qwen_image_edit_2509_int8_convrot.safetensors) | PBR Maps (Tatami) (Apache 2.0; needs ComfyUI 0.49.0 or newer) |
| Optional | `comfy_tatami_basecolor.safetensors` (1.7 GB) | `loras` | [link](https://huggingface.co/Comfy-Org/Comfy-Tatami/resolve/main/loras/comfy_tatami_basecolor.safetensors) | PBR Maps (Tatami) |
| Optional | `comfy_tatami_normal.safetensors` (1.7 GB) | `loras` | [link](https://huggingface.co/Comfy-Org/Comfy-Tatami/resolve/main/loras/comfy_tatami_normal.safetensors) | PBR Maps (Tatami) |
| Optional | `comfy_tatami_height.safetensors` (1.7 GB) | `loras` | [link](https://huggingface.co/Comfy-Org/Comfy-Tatami/resolve/main/loras/comfy_tatami_height.safetensors) | PBR Maps (Tatami) |
| Optional | `comfy_tatami_roughness.safetensors` (1.7 GB) | `loras` | [link](https://huggingface.co/Comfy-Org/Comfy-Tatami/resolve/main/loras/comfy_tatami_roughness.safetensors) | PBR Maps (Tatami) |
| Optional | `comfy_tatami_ao.safetensors` (1.7 GB) | `loras` | [link](https://huggingface.co/Comfy-Org/Comfy-Tatami/resolve/main/loras/comfy_tatami_ao.safetensors) | PBR Maps (Tatami) |
| Optional | `marigold_v2_albedo_vae.safetensors` | `vae` | [link](https://huggingface.co/Comfy-Org/Comfy-Tatami/resolve/main/vae/marigold_v2_albedo_vae.safetensors) | PBR Maps (Tatami) |
| Optional | `marigold_v2_depth_log_stage2_vae.safetensors` | `vae` | [link](https://huggingface.co/Comfy-Org/Comfy-Tatami/resolve/main/vae/marigold_v2_depth_log_stage2_vae.safetensors) | PBR Maps (Tatami) |
| Optional | `marigold_v2_normals_vae.safetensors` | `vae` | [link](https://huggingface.co/Comfy-Org/Comfy-Tatami/resolve/main/vae/marigold_v2_normals_vae.safetensors) | PBR Maps (Tatami) |
| Optional | `marigold_v2_albedo_conditioning.safetensors` | `embeddings` | [link](https://huggingface.co/Comfy-Org/Comfy-Tatami/resolve/main/embeddings/marigold_v2_albedo_conditioning.safetensors) | PBR Maps (Tatami) |
| Optional | `marigold_v2_depth_conditioning.safetensors` | `embeddings` | [link](https://huggingface.co/Comfy-Org/Comfy-Tatami/resolve/main/embeddings/marigold_v2_depth_conditioning.safetensors) | PBR Maps (Tatami) |
| Optional | `marigold_v2_normals_conditioning.safetensors` | `embeddings` | [link](https://huggingface.co/Comfy-Org/Comfy-Tatami/resolve/main/embeddings/marigold_v2_normals_conditioning.safetensors) | PBR Maps (Tatami) |

PBR Maps (not Tatami) needs no model.

### Optional: music and SVG

| Needed? | File | Folder | Download | Used by |
|---|---|---|---|---|
| Optional | `minimax_music3_dit_int8_convrot.safetensors` (2.5 GB) | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/MiniMax-Music-3/resolve/main/diffusion_models/minimax_music3_dit_int8_convrot.safetensors) | MiniMax Music 3 (a commercial product that uses it must show the name MiniMax-Music3 on screen) |
| Optional | `minimax_music3_text_encoder_pruned_int8_convrot.safetensors` (9.2 GB) | `text_encoders` | [link](https://huggingface.co/Comfy-Org/MiniMax-Music-3/resolve/main/text_encoders/minimax_music3_text_encoder_pruned_int8_convrot.safetensors) | MiniMax Music 3 |
| Optional | `minimax_music3_dav.safetensors` | `vae` | [link](https://huggingface.co/Comfy-Org/MiniMax-Music-3/resolve/main/vae/minimax_music3_dav.safetensors) | MiniMax Music 3 |
| Optional | `unlimited_svg.safetensors` | `text_encoders` | [link](https://huggingface.co/jtydhr88/Unlimited-SVG-ComfyUI/resolve/main/unlimited_svg.safetensors) | Image to SVG (also needs the ComfyUI-UnlimitedSVG node pack in custom_nodes) |

### Optional: 3D

| Needed? | File | Folder | Download | Used by |
|---|---|---|---|---|
| Optional | `hunyuan_3d_v2.1.safetensors` | `checkpoints` | [link](https://huggingface.co/Comfy-Org/hunyuan3D_2.1_repackaged/resolve/main/hunyuan_3d_v2.1.safetensors) | Hunyuan3D 2.1, Hunyuan3D 2.1 + Direct3D Refine, Photo to 3D Model |
| Optional | `birefnet_v2_dis5k_bf16.safetensors` | `background_removal` | [link](https://huggingface.co/Comfy-Org/BiRefNet-v2/resolve/main/background_removal/birefnet_v2_dis5k_bf16.safetensors) | Hunyuan3D 2.1, Pixal3D, Photo to 3D Model, Hunyuan3D 2.1 + Direct3D Refine, Texture a Model (DINOv3 license: check the terms for commercial use) |
| Optional | `dino_v3_vit_h_bf16.safetensors` | `clip_vision` | [link](https://huggingface.co/Comfy-Org/Direct3D-v3/resolve/main/clip_vision/dino_v3_vit_h_bf16.safetensors) | Hunyuan3D 2.1 + Direct3D Refine, Pixal3D, Photo to 3D Model (DINOv3 License: check the terms for commercial use) |
| Optional | `direct3d_v3_1.1_512_bf16.safetensors` | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/Direct3D-v3/resolve/main/diffusion_models/direct3d_v3_1.1_512_bf16.safetensors) | Hunyuan3D 2.1 + Direct3D Refine, Pixal3D, Photo to 3D Model (MIT) |
| Optional | `direct3d_v3_1.1_1024_bf16.safetensors` | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/Direct3D-v3/resolve/main/diffusion_models/direct3d_v3_1.1_1024_bf16.safetensors) | Hunyuan3D 2.1 + Direct3D Refine, Pixal3D, Photo to 3D Model (MIT) |
| Optional | `direct3d_v3_1.1_1536_bf16.safetensors` | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/Direct3D-v3/resolve/main/diffusion_models/direct3d_v3_1.1_1536_bf16.safetensors) | Hunyuan3D 2.1 + Direct3D Refine, Pixal3D, Photo to 3D Model (MIT) |
| Optional | `pixal3d_int8_convrot.safetensors` | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/Pixal3D/resolve/main/diffusion_models/pixal3d_int8_convrot.safetensors) | Pixal3D |
| Optional | `trellis_2_bf16.safetensors` (10.3 GB) | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/TRELLIS.2/resolve/main/diffusion_models/trellis_2_bf16.safetensors) | Pixal3D Image to Model, full quality (16 GB cards) |
| Optional | `trellis_2_int8_convrot.safetensors` | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/TRELLIS.2/resolve/main/diffusion_models/trellis_2_int8_convrot.safetensors) | Pixal3D on GPUs under 12 GB (the bf16 file above on bigger ones) |
| Optional | `trellis_2_shape_vae_bf16.safetensors` | `vae` | [link](https://huggingface.co/Comfy-Org/Pixal3D/resolve/main/vae/trellis_2_shape_vae_bf16.safetensors) | Pixal3D |
| Optional | `trellis_2_texture_vae_bf16.safetensors` | `vae` | [link](https://huggingface.co/Comfy-Org/Pixal3D/resolve/main/vae/trellis_2_texture_vae_bf16.safetensors) | Pixal3D |
| Optional | `dino_v3_L_naf_fp32.safetensors` | `clip_vision` | [link](https://huggingface.co/Comfy-Org/Pixal3D/resolve/main/clip_vision/dino_v3_L_naf_fp32.safetensors) | Pixal3D (DINOv3 License: check the terms for commercial use) |
| Optional | `flux-2-klein-base-9b_int8_convrot.safetensors` | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/UltraTex/resolve/main/diffusion_models/flux-2-klein-base-9b_int8_convrot.safetensors) | Texture a Model (FLUX Non-Commercial license: personal use only) |
| Optional | `ultratex_flux2_klein_9b_albedo_lora_bf16.safetensors` | `loras` | [link](https://huggingface.co/Comfy-Org/UltraTex/resolve/main/loras/ultratex_flux2_klein_9b_albedo_lora_bf16.safetensors) | Texture a Model (FLUX Non-Commercial license: personal use only) |
| Optional | `ultratex_flux2_klein_9b_metallic_roughness_lora_bf16.safetensors` | `loras` | [link](https://huggingface.co/Comfy-Org/UltraTex/resolve/main/loras/ultratex_flux2_klein_9b_metallic_roughness_lora_bf16.safetensors) | Texture a Model (FLUX Non-Commercial license: personal use only) |
| Optional | `flux-2-klein-9b_distill_lora_avg_rank_345_bf16.safetensors` | `loras` | [link](https://huggingface.co/Comfy-Org/UltraTex/resolve/main/loras/flux-2-klein-9b_distill_lora_avg_rank_345_bf16.safetensors) | Texture a Model (FLUX Non-Commercial license: personal use only) |
| Optional | `flux-2-klein-9b_empty_prompt.safetensors` | `embeddings` | [link](https://huggingface.co/Comfy-Org/UltraTex/resolve/main/embeddings/flux-2-klein-9b_empty_prompt.safetensors) | Texture a Model (FLUX Non-Commercial license: personal use only) |
| Optional | `ultratex_flux2_vae_fp32.safetensors` | `vae` | [link](https://huggingface.co/Comfy-Org/UltraTex/resolve/main/vae/ultratex_flux2_vae_fp32.safetensors) | Texture a Model (FLUX Non-Commercial license: personal use only) |

### Optional: Video

| Needed? | File | Folder | Download | Used by |
|---|---|---|---|---|
| Optional | `ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors` (21.5 GB) | `diffusion_models` | [link](https://huggingface.co/Lightricks/LTX-2.5/resolve/main/diffusion_models/ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors) | LTX-2.5 Text to Video, Image to Video, First + Last Frame, Extend and Video Control (batch 34; free for commercial use under $10M yearly revenue). The Lightricks page asks you to accept the license while logged in to Hugging Face; the same file is also on huggingface.co/comfyicu/LTX-2.5 |
| Optional | `gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors` (15.4 GB) | `text_encoders` | [link](https://huggingface.co/Lightricks/LTX-2.5/resolve/main/text_encoders/gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors) | LTX-2.5 (the prompt encoder, int8) |
| Optional | `ltx-2.5-video-vae-conv-bf16.safetensors` | `vae` | [link](https://huggingface.co/unsloth/LTX-2.5-GGUF/resolve/main/vae/ltx-2.5-video-vae-conv-bf16.safetensors) | LTX-2.5 |
| Optional | `ltx-2.5-audio-vae-bf16.safetensors` | `vae` | [link](https://huggingface.co/unsloth/LTX-2.5-GGUF/resolve/main/vae/ltx-2.5-audio-vae-bf16.safetensors) | LTX-2.5 (the sound) |
| Optional | `ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors` | `latent_upscale_models` | [link](https://huggingface.co/unsloth/LTX-2.5-GGUF/resolve/main/latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors) | LTX-2.5 (the 2x second stage) |
| Optional | `ltx-2.3-22b-ic-lora-union-control-ref0.5.safetensors` | `loras` | [link](https://huggingface.co/Lightricks/LTX-2.3-22b-IC-LoRA-Union-Control/resolve/main/ltx-2.3-22b-ic-lora-union-control-ref0.5.safetensors) | LTX-2.5 Video Control (Pose / Depth / Edges; LTX-2 Community License). Also needs comfyui_controlnet_aux, which downloads its pose and depth models on first use |
| Optional | `wan2.2_ti2v_5B_fp16.safetensors` | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors) | VFX Flipbook Sheet |
| Optional | `wan2.2_vae.safetensors` | `vae` | [link](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/vae/wan2.2_vae.safetensors) | VFX Flipbook Sheet |
| Optional | `umt5_xxl_fp8_e4m3fn_scaled.safetensors` | `text_encoders` | [link](https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors) | VFX Flipbook Sheet, Wan 2.2 14B |
| Optional | `wan2.2_t2v_high_noise_14B_fp8_scaled.safetensors` (14.3 GB) | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_t2v_high_noise_14B_fp8_scaled.safetensors) | Wan 2.2 14B Text to Video (16 GB cards) |
| Optional | `wan2.2_t2v_low_noise_14B_fp8_scaled.safetensors` (14.3 GB) | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_t2v_low_noise_14B_fp8_scaled.safetensors) | Wan 2.2 14B Text to Video (16 GB cards) |
| Optional | `wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors` (14.3 GB) | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors) | Wan 2.2 14B Image to Video (16 GB cards) |
| Optional | `wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors` (14.3 GB) | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors) | Wan 2.2 14B Image to Video (16 GB cards) |
| Optional | `wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors` (1.2 GB) | `loras` | [link](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/loras/wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors) | Wan 2.2 14B Text to Video (the Lightning setting) |
| Optional | `wan2.2_t2v_lightx2v_4steps_lora_v1.1_low_noise.safetensors` (1.2 GB) | `loras` | [link](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/loras/wan2.2_t2v_lightx2v_4steps_lora_v1.1_low_noise.safetensors) | Wan 2.2 14B Text to Video (the Lightning setting) |
| Optional | `wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors` (1.2 GB) | `loras` | [link](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/loras/wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors) | Wan 2.2 14B Image to Video (the Lightning setting) |
| Optional | `wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors` (1.2 GB) | `loras` | [link](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/loras/wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors) | Wan 2.2 14B Image to Video (the Lightning setting) |
| Optional | `wan_2.1_vae.safetensors` | `vae` | [link](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/vae/wan_2.1_vae.safetensors) | Wan 2.2 14B (both) |
| Optional | `hunyuanvideo1.5_480p_t2v_cfg_distilled_fp8_scaled.safetensors` (8.3 GB) | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/HunyuanVideo_1.5_repackaged/resolve/main/split_files/diffusion_models/hunyuanvideo1.5_480p_t2v_cfg_distilled_fp8_scaled.safetensors) | HunyuanVideo 1.5 Text to Video |
| Optional | `hunyuanvideo1.5_480p_i2v_cfg_distilled_fp8_scaled.safetensors` (8.3 GB) | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/HunyuanVideo_1.5_repackaged/resolve/main/split_files/diffusion_models/hunyuanvideo1.5_480p_i2v_cfg_distilled_fp8_scaled.safetensors) | HunyuanVideo 1.5 Image to Video |
| Optional | `hunyuanvideo1.5_720p_sr_distilled_fp8_scaled.safetensors` (8.3 GB) | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/HunyuanVideo_1.5_repackaged/resolve/main/split_files/diffusion_models/hunyuanvideo1.5_720p_sr_distilled_fp8_scaled.safetensors) | HunyuanVideo 1.5, only for the 720p upscale option |
| Optional | `hunyuanvideo15_latent_upsampler_720p.safetensors` | `latent_upscale_models` | [link](https://huggingface.co/Comfy-Org/HunyuanVideo_1.5_repackaged/resolve/main/split_files/latent_upscale_models/hunyuanvideo15_latent_upsampler_720p.safetensors) | HunyuanVideo 1.5, only for the 720p upscale option |
| Optional | `hunyuanvideo1.5_1080p_sr_distilled_fp8_scaled.safetensors` (8.3 GB) | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/HunyuanVideo_1.5_repackaged/resolve/main/split_files/diffusion_models/hunyuanvideo1.5_1080p_sr_distilled_fp8_scaled.safetensors) | HunyuanVideo 1.5, only for the 1080p upscale option |
| Optional | `hunyuanvideo15_latent_upsampler_1080p.safetensors` | `latent_upscale_models` | [link](https://huggingface.co/Comfy-Org/HunyuanVideo_1.5_repackaged/resolve/main/split_files/latent_upscale_models/hunyuanvideo15_latent_upsampler_1080p.safetensors) | HunyuanVideo 1.5, only for the 1080p upscale option |
| Optional | `byt5_small_glyphxl_fp16.safetensors` | `text_encoders` | [link](https://huggingface.co/Comfy-Org/HunyuanVideo_1.5_repackaged/resolve/main/split_files/text_encoders/byt5_small_glyphxl_fp16.safetensors) | HunyuanVideo 1.5 (with `qwen_2.5_vl_7b_fp8_scaled.safetensors` above) |
| Optional | `hunyuanvideo15_vae_fp16.safetensors` (2.5 GB) | `vae` | [link](https://huggingface.co/Comfy-Org/HunyuanVideo_1.5_repackaged/resolve/main/split_files/vae/hunyuanvideo15_vae_fp16.safetensors) | HunyuanVideo 1.5 |
| Optional | `sigclip_vision_patch14_384.safetensors` | `clip_vision` | [link](https://huggingface.co/Comfy-Org/sigclip_vision_384/resolve/main/sigclip_vision_patch14_384.safetensors) | HunyuanVideo 1.5 Image to Video |
| Optional | `RealESRGAN_x4plus.safetensors` | `upscale_models` | [link](https://huggingface.co/Comfy-Org/Real-ESRGAN_repackaged/resolve/main/RealESRGAN_x4plus.safetensors) | Model Upscale (one of the model choices), Z-Image Turbo *Refine + upscale*, Camera Angles *Sharpen* (BSD 3-Clause) |

### Optional: Audio

| Needed? | File | Folder | Download | Used by |
|---|---|---|---|---|
| Optional | `audiovae.pth`, `config.json`, `model.safetensors`, `special_tokens_map.json`, `tokenization_voxcpm2.py`, `tokenizer.json`, `tokenizer_config.json`, `README.md` | `tts\VoxCPM\VoxCPM2` | [repo](https://huggingface.co/openbmb/VoxCPM2/tree/main) | VoxCPM2 text to speech (batch 33; Apache 2.0). The ComfyUI-VoxCPM pack can also fetch it on first use. |
| Optional | `MELBAND/MelBandRoformer_fp16.safetensors` (0.46 GB) | `tts` | [link](https://huggingface.co/Kijai/MelBandRoFormer_comfy/resolve/main/MelBandRoformer_fp16.safetensors) | Split into Stems: vocals and instrumental (batch 39). TTS Audio Suite can also fetch it on first use. |
| Optional | `acestep_v1.5_xl_sft_bf16.safetensors` (10 GB) | `diffusion_models` | [link](https://huggingface.co/Comfy-Org/ace_step_1.5_ComfyUI_files/resolve/main/split_files/diffusion_models/acestep_v1.5_xl_sft_bf16.safetensors) | ACE-Step 1.5 XL (batch 29: the full-quality XL model) |
| Optional | `qwen_0.6b_ace15.safetensors` | `text_encoders` | [link](https://huggingface.co/Comfy-Org/ace_step_1.5_ComfyUI_files/resolve/main/split_files/text_encoders/qwen_0.6b_ace15.safetensors) | ACE-Step 1.5 |
| Optional | `qwen_4b_ace15.safetensors` (8.4 GB) | `text_encoders` | [link](https://huggingface.co/Comfy-Org/ace_step_1.5_ComfyUI_files/resolve/main/split_files/text_encoders/qwen_4b_ace15.safetensors) | ACE-Step 1.5 XL |
| Optional | `ace_1.5_vae.safetensors` | `vae` | [link](https://huggingface.co/Comfy-Org/ace_step_1.5_ComfyUI_files/resolve/main/split_files/vae/ace_1.5_vae.safetensors) | ACE-Step 1.5 |
| Optional | `stable_audio_3_small_sfx.safetensors` | `checkpoints` | [link](https://huggingface.co/Comfy-Org/stable-audio-3/resolve/main/checkpoints/stable_audio_3_small_sfx.safetensors) | Stable Audio 3 SFX |
| Optional | `stable_audio_3_small_music.safetensors` (2.3 GB) | `checkpoints` | [link](https://huggingface.co/Comfy-Org/stable-audio-3/resolve/main/checkpoints/stable_audio_3_small_music.safetensors) | Stable Audio 3 Music (Small) (batch 35) |
| Optional | `stable_audio_3_medium.safetensors` (9.2 GB) | `checkpoints` | [link](https://huggingface.co/Comfy-Org/stable-audio-3/resolve/main/checkpoints/stable_audio_3_medium.safetensors) | Stable Audio 3 Music (Medium), Smooth Edit Seams, Music Variation (batch 35) |
| Optional | `t5gemma_b_b_ul2.safetensors` | `text_encoders` | [link](https://huggingface.co/Comfy-Org/stable-audio-3/resolve/main/text_encoders/t5gemma_b_b_ul2.safetensors) | every Stable Audio 3 preset (SFX, Music, Smooth Edit Seams, Music Variation) |
| Optional | `t3_cfg.safetensors`, `s3gen.safetensors`, `ve.safetensors` | `tts\chatterbox\chatterbox` | [repo](https://huggingface.co/ResembleAI/chatterbox/tree/main) | Chatterbox Voice Swap, Change My Voice. The node pack can also fetch them on first use. |

**Optional LoRAs (batch 35, not needed by any preset):** `ltx-2-19b-lora-camera-control-dolly-in.safetensors` in `loras` ([link](https://huggingface.co/Lightricks/LTX-2-19b-LoRA-Camera-Control-Dolly-In/resolve/main/ltx-2-19b-lora-camera-control-dolly-in.safetensors), LTX-2 Community License) for a dolly-in on the LTX-2.5 presets; Lenovo UltraReal for Z-Image ([Civitai](https://civitai.com/models/1662740), the Z-Image Turbo version) saved as `zimage_lenovo_ultrareal.safetensors` so the Z-Image LoRA picker lists it. Turbo Flow DPO for Z-Image ([link](https://huggingface.co/F16/z-image-turbo-flow-dpo/resolve/main/zit_fdpo_v1.safetensors), Apache 2.0), saved as `zimage_flow_dpo_lighting.safetensors`: a lighting and contrast boost at about 0.7.

The music edit workflows (batch 35) run on nodes in the app's own ComfyUI add-on (`ComfyUI-AIWorkflowMenu/audio_tools.py`), so restart ComfyUI once after installing or updating the add-on. Batch 38 changed or added nodes there (*Finish Audio*, *Match to Input*, *Unique Length*, *Pattern Tile*, *Split Stems*), used by Stable Audio 3 SFX, ACE-Step 1.5 XL, VoxCPM2, the voice swaps, the LTX-2.5 presets and the texture workflows: until ComfyUI is restarted they stop with a missing or old node. *Fix Pops and Clicks* and *Change Key and Tempo* need no model. *Split into Stems* uses torchaudio's Hybrid Demucs: its weights (a few hundred MB) download once into torch's cache the first time it runs. Batch 39 adds `straighten.py` (*Perspective Correct (4 corners)* and *Deskew (level lines)*, for Photo to Texture) and *Treble Shelf* (the LTX-2.5 presets), and *Split Stems* takes MelBand RoFormer's vocals and instrumental (TTS Audio Suite, model above): restart ComfyUI after updating the add-on, or those presets stop with a missing node. *Retake a part* (COMFY-620) adds two nodes there (*Retake Part: mask* and *paste back*): update the add-on and restart ComfyUI once; it uses the ACE-Step 1.5 XL models above and needs no download.

## 5. Get the app and start it

**Required.**

**Goal:** the app runs on the PC at http://127.0.0.1:3100/.

**Steps**

- [ ] Clone the repo and install its packages (`npm install` adds the Claude SDK and the 3D packages; without them the app runs, without Claude and fast 3D loading):

  ```powershell
  git clone https://github.com/<owner>/comfy-concept-app.git <app-folder>
  cd <app-folder>
  npm install
  ```

- [ ] Start ComfyUI first, then the app:

  ```powershell
  npm start
  ```

  You can also double-click `start.bat`. It uses `runtime\node.exe` if that file exists and your installed Node otherwise. README.md ("Bundled Node runtime") explains the optional pinned Node.

**Done when**

```powershell
(Invoke-WebRequest http://127.0.0.1:3100/api/config -UseBasicParsing).Content   # JSON with "comfyReachable": true
```

Opening http://127.0.0.1:3100/ on the PC shows the form with the preset picker at the top.

**If it fails:** `"comfyReachable": false` means the app can't see ComfyUI; see [ComfyUI not reachable](#comfyui-not-reachable). *Already running on port 3100* means the app is running already (the second start stops by itself), or another program uses that port: then set another `port` in section 6.

## 6. Your own settings (config.local.json)

**Optional, recommended.**

**Goal:** your PC's settings live in a file git never commits.

- `config.json` holds the shared defaults and is committed. **Don't edit it for your own PC.**
- `config.local.json` (git-ignored) overrides it. Environment variables override both.
- The app keeps its own data (history, settings, the Claude key) in `data\`, which is also git-ignored.

**Steps**

- [ ] Create `<app-folder>\config.local.json`. Every key is optional; replace the `<…>` parts and double the backslashes:

  ```json
  {
    "comfyUrl": "http://127.0.0.1:8188",
    "port": 3100,
    "comfyOutputDir": "C:\\Users\\<you>\\AppData\\Local\\Comfy-Desktop\\ComfyUI-Shared\\output"
  }
  ```

  | Key | What it does | Default |
  |---|---|---|
  | `comfyUrl` | Where ComfyUI listens | `http://127.0.0.1:8188` (8000 is tried too) |
  | `port` | The app's own port (use the same port in section 8) | `3100` |
  | `comfyOutputDir` | ComfyUI's `<output>` folder; needed to delete from **Files** and for *From Comfy UI* | found automatically when possible |
  | `comfyLaunchPath` | The program **Launch ComfyUI** starts when ComfyUI is not running | Comfy Desktop's default install (`%LOCALAPPDATA%\Programs\Comfy Desktop\Comfy Desktop.exe`) |
  | `aiToolkitDir` | AI Toolkit's folder, for LoRA training (section 11) | none: ComfyUI's slow training node |
  | `blenderPath` | The full path of `blender.exe`, for 3D builds | the newest Blender in `C:\Program Files\Blender Foundation` |
  | `claudePath` | The full path of `claude.exe`, for *PC Build* in 3D builds | `%USERPROFILE%\.local\bin`, then the PATH |
  | `allowedHosts` | Extra web addresses the app may be opened under. Not needed for localhost, the PC's name, an IP address or `*.ts.net`; only for a domain of your own, e.g. `["comfy.example.com"]` | none |

  The full list of settings is in README.md under **Run it**.
- [ ] Restart the app (`stop-app.bat`, then `npm start`).

**Done when**

```powershell
git status --short config.local.json   # prints nothing: git ignores the file
(Invoke-WebRequest http://127.0.0.1:3100/api/config -UseBasicParsing).StatusCode   # 200 after the restart
```

**If it fails:** with a typing mistake in the file the app still starts, but uses none of the settings in it. **Settings** in the app then shows what is wrong, and so does `data\server.log`. Single backslashes in paths are the usual cause.

## 7. Keep it running

**Optional, recommended.**

**Goal:** the app starts with Windows and runs in the background.

**Steps**

- [ ] Double-click **`install-autostart.bat`** once. It adds a launcher to your Windows Startup folder and starts the app hidden now. (`remove-autostart.bat` undoes it.)
- [ ] Run **ComfyUI in the background too** (replaces keeping Comfy Desktop open): in PowerShell, `scripts\comfy-background\Install-ComfyBackground.ps1`. It adds a hidden task, **ComfyUI Background**, that starts ComfyUI on port 8188 at logon with the same python, arguments and models as Comfy Desktop, and restarts it if it crashes. It also turns off Auto start in Comfy Desktop so they never fight over the port, and adds a Start menu shortcut **Use ComfyUI Desktop** (stops the background copy, opens Desktop, and the background copy comes back when Desktop closes).
- [ ] *(Optional, recommended if you use the app away from home)* **Start before anyone signs in**, so the app is back after a restart or crash while you are away: double-click **`start-with-windows.bat`** and say Yes when Windows asks. It adds two tasks that run as you, without a stored password: **Comfy UI before sign-in** (the app and ComfyUI from the moment Windows starts) and **Comfy UI at sign-in** (swaps to the normal copy when you sign in). Until you sign in there is no Google Drive, so new results are copied there afterwards. Tailscale already starts with Windows. Undo: `start-with-windows.bat remove`.
- [ ] *(Optional)* Add a tray icon with Start / Stop / Restart / Open log: double-click `tools\tray\Tray.vbs` (see `tools\tray\README.md`).

| To… | Use |
|---|---|
| Start hidden now | `start-background.vbs` (logs to `data\server.log`; over 5 MB it starts again at the next start and the old one becomes `server.log.1`) |
| Stop | `stop-app.bat` |
| Start / stop / restart ComfyUI | `scripts\comfy-background\Comfy-Control.ps1 -Action Start|Stop|Restart|Status|UseDesktop` (the app's **Launch ComfyUI** button runs the same task) |
| ComfyUI's log | `%LOCALAPPDATA%\ComfyBackground\comfy.log` and `supervisor.log` |
| See the log | `data\server.log` |

**Done when:** after signing out and back in (or a reboot):

```powershell
(Invoke-WebRequest http://127.0.0.1:3100/api/config -UseBasicParsing).StatusCode   # 200
```

**If it fails:** look at the end of `data\server.log`. Check the launcher exists: `Test-Path "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\ComfyConceptApp.vbs"`.

## 8. Reach it from your phone with Tailscale

**Required for phone use.**

**Goal:** a private HTTPS address for the app that only your own devices can open. Nothing is opened to the internet.

**Steps**

- [ ] Install **Tailscale** on the PC (https://tailscale.com/download/windows) and on the phone or tablet (Play Store or App Store).
- [ ] Sign in with the **same account** on every device.
- [ ] In the admin console (https://login.tailscale.com/admin/dns), turn on **MagicDNS** and **HTTPS Certificates**.
- [ ] Publish the app on the PC. Double-click `enable-remote.bat`, or run:

  ```powershell
  tailscale serve --bg 3100
  ```

  It prints `https://<pc-name>.<tailnet>.ts.net/`, which forwards to the app on `127.0.0.1:3100` (HTTPS and websockets). Tailscale remembers it after a restart.

> Don't use `tailscale funnel`: that would put the app on the public internet. The app has no login of its own; anyone in your tailnet can use it. `tailscale serve reset` turns it off.

**Done when**

```powershell
tailscale serve status   # shows https://<pc-name>.<tailnet>.ts.net -> http://127.0.0.1:3100
```

On the phone, with Tailscale connected, `https://<pc-name>.<tailnet>.ts.net/` shows the same form as on the PC.

**If it fails:** see [The phone can't open the address](#the-phone-cant-open-the-address).

## 9. Install it on the phone or tablet

**Required for phone use.**

**Goal:** the app is on the home screen and opens full screen.

**Steps (Android, recommended)**

- [ ] Open `https://<pc-name>.<tailnet>.ts.net/` in **Chrome**.
- [ ] Menu → **Install app** (or *Add to Home screen*).
- [ ] *(Optional)* Share a photo to **Comfy UI** from the Share sheet. It opens on an image-edit preset with that picture loaded.

**Steps (iPhone / iPad)**

- [ ] Open the address in **Safari** → Share → **Add to Home Screen**. The Android Share-sheet entry isn't available there.

**Optional:** a small native Android app wraps the same page and adds saving to the gallery, sharing and voice input. See [android/README-ANDROID.md](android/README-ANDROID.md). Put your address in `android/local.properties` as `comfy.serverUrl=https://...` before building, so *Clear data* on the phone keeps it. Batch 32 is **versionCode 7**: rebuild and reinstall it so the reference image's **Gallery** button opens the photo picker straight away (an older build still works; it shows the usual chooser). Batch 37 is **versionCode 8**: "from this device" pickers open your files and Google Drive with no Camera choice, and audio pickers show audio only. Batch 40 is **versionCode 9**: Back closes popups first, press Back again to exit. Batch 43 is **versionCode 10**: rebuild it so Kid mode also covers the app's own Save/Share, and for video fullscreen. Batch 50 is **versionCode 11**: no more blank screen when you open the app from its icon. PR 67 is **versionCode 12**; install **versionCode 13** instead, so the app opens from what the device kept while the PC is away.

**Done when:** a **Comfy UI** icon is on the home screen and opens the app full screen, without the browser bar.

**If it fails:** see [No "Install app" option](#no-install-app-option-or-comfy-ui-isnt-in-the-share-sheet).

## 10. Claude features

**Optional.** Claude is off by default, and everything else works without it.

**Goal:** the Claude button (in the top bar of every screen) can set up the form, fix results, work with selected Files and help with LoRA training, within a spend limit you set.

It uses **Opus 5.6** through the **Anthropic API**, which is billed separately from a Claude.ai subscription and is prepaid.

**Steps**

- [ ] Make an account at https://platform.claude.com and add a payment method.
- [ ] **Buy credits** on the console's Billing page. Requests stop when they run out.
- [ ] Make a **separate Workspace** for this app and give it a **monthly spend limit**. This is your backstop.
- [ ] Create an **API key in that Workspace** and copy it (it starts with `sk-ant-`).
- [ ] In the app: **Settings** (the gear: top right on a phone, bottom of the left rail on a tablet or PC) → the **Claude** card → paste the key → **Save** → turn on **Use Claude**.
  - The key is stored only on the PC, in `data\claude-key.json` (git-ignored). The phone never sees it.
  - Alternatively, set the `ANTHROPIC_API_KEY` environment variable on the PC before starting the app.
- [ ] Set the app's **Monthly limit** in the same card (default **$50**). The app adds up the real cost of each request and pauses Claude for the rest of the month once the limit is reached.
- [ ] *(Optional)* **Pictures per message** (default 12, up to 200): how many selected pictures go with each message. The card shows what they add to each message (about $0.0055 a picture on Opus 5.6); raise it for a one-off job, then lower it again.

**Done when:** the Claude button shows in the top bar, and asking it a question gets an answer.

**If it fails:** see [Claude errors](#claude-no-api-key-the-api-key-was-refused-or-monthly-limit-reached).

### Asset lists from Notion (optional)

Lets **Batch > From Notion** read your lists and mark finished rows.

- [ ] Open https://www.notion.so/developers/tokens and press **New token**.
- [ ] Give it a name, turn on **Notion API**, pick how long it may last, press **Create token**, and copy it. Notion shows it once.
- [ ] In the app: **Settings** → the **Notion** card → paste it → **Save**. It is stored only on the PC, in `data\notion-key.json` (git-ignored).

It can open what you can open in Notion. The app only reads lists you pick, and writes only its own **Comfy** column (and a description when you ask for that). When the token runs out, make a new one and paste it the same way.

### Qwen, the free local helper (optional)

Qwen 4 runs on your own PC through **Ollama** (it replaced Gemma in batch 36). It writes and varies prompts, picks the right preset for a request, checks every new picture after a run, reviews video takes, writes a prompt from a photo, captions LoRA pictures, and tags results (videos with motion and camera tags) so Files can be searched. It is unloaded after every answer, so the GPU stays free for renders; the app never runs it while ComfyUI is generating (unless 10 GB is free).

- [ ] Install Ollama from https://ollama.com/download and start it.
- [ ] Download the model (about 36 GB; most of it stays in RAM, so a 16 GB card is fine):

  ```powershell
  ollama pull qwen4:35b-a3b
  ```

- [ ] Optional: remove the old Gemma models the app used before (keep any another app still uses):

  ```powershell
  ollama rm gemma3:12b
  ```

**Done when**

```powershell
(Invoke-WebRequest http://127.0.0.1:3100/api/qwen -UseBasicParsing).Content   # "available": true
```

**If it fails:** `"reason"` in that answer says what is missing (Ollama not running, or the model not pulled). A different model name goes in `config.local.json` as `"qwenModel"`.

## 11. LoRA training (AI Toolkit)

The **LoRA Manager** (the **LoRAs** page of the **Image** section, or *+ LoRA › Train new*) trains LoRAs on the PC, in a queue that can start at a set time (for example tonight), and keeps your LoRAs, their checkpoints and preview pictures in one Library. The Library (batch 45) groups them by model, has search and chips, stars, a name and a note per LoRA (saved in `data/lora-prefs.json`, so it survives updates and never renames a file), and folds older tries with the same trigger word; every LoRA has an ⓘ card (`app/js/lib/lora-info.js`: add one when you install a new LoRA). Nothing to set up. With **AI Toolkit** (ostris/ai-toolkit) installed, Z-Image Turbo (1024 px) takes about 1.5 hours and Wan 2.2 (video) about 2 hours on a 16 GB card. Without it, the app falls back to ComfyUI's own training node: Z-Image only, about 25 s a step, so a whole night.

- [ ] Install [git](https://git-scm.com/download/win) and Python 3.12.
- [ ] Get AI Toolkit into a folder of its own, for example `D:\Tools\ai-toolkit`:

  ```powershell
  git clone https://github.com/ostris/ai-toolkit.git D:\Tools\ai-toolkit
  cd D:\Tools\ai-toolkit
  py -3.12 -m venv venv
  .\venv\Scripts\python.exe -m pip install torch==2.13.0 torchvision==0.28.0 torchaudio==2.11.0 --index-url https://download.pytorch.org/whl/cu130
  .\venv\Scripts\python.exe -m pip install -r requirements.txt
  ```

- [ ] Tell the app where it is, in `config.local.json`:

  ```json
  { "aiToolkitDir": "D:\\Tools\\ai-toolkit" }
  ```

- [ ] Restart the app.

Nothing else to set up for batch 31's queue, checkpoints and preview pictures: the queue lives in the app's `data/training/queue.json`, LoRA records in `data/loras.json` (both git-ignored), checkpoints go next to the LoRA in `output/loras/concept/<model>/`, and preview pictures in `data/training/<name>/samples/`. Preview pictures add time to a run (the Train tab shows how much). Captions are written by Qwen (*Caption all with Qwen*, see *Qwen, the free local helper* above); without Qwen you type them yourself.

**Build tab (batch 41):** nothing extra to install beyond the presets it uses: *FLUX 3 Klein Edit* (poses, light, places) and *Concept › Camera Angles* (angles; needs `qwen-image-edit-2511-multiple-angles-lora.safetensors`). Projects are saved in `data/lora-builds/` (git-ignored). While a LoRA trains the app server pauses the Qwen tagger and unloads Ollama so the graphics card is free; for FLUX 3 Klein expect about 3 s a step with previews off. Batch 49: a Character build also makes a clean-start picture with the same *FLUX 3 Klein Edit* preset first (no new models); the app shell is `shell-v87`, so open the app once online to update. Batch 53: no new models or APK; the app shell is `shell-v94`. Batch 52: no new models or APK; the app shell is `shell-v93`. Batch 51: no new models or APK; Claude (Settings > Claude on) can edit the picture on screen in a build with one FLUX 3 Klein edit (about 40 s of the graphics card); the app shell is `shell-v91`. Batch 50: no new models; the app shell is `shell-v88` and the Android app is APK 11 (versionCode 11), so install the new APK to get the launcher-icon blank screen fix. Batch 54: no new models or APK; the app shell is `shell-v102`; Camera Angles gets a *Sharpen* option that uses `4x-UltraSharp.safetensors` (already listed above, `upscale_models`) and the 8-step Edit 2511 Lightning LoRA (already listed), so run `node scripts/sync-comfy-menu.mjs --install` after pulling; the face check uses the same Qwen 4 as the other helpers (nothing new to install). Batch 57: no new models or APK; the app shell is `shell-v100`; the Turnaround and the Camera Angles *Turntable* choice use the existing Camera Angles preset (7 jobs of about 15 s each). Batch 56: no new models or APK; the app shell is `shell-v96`. the one-screen Plan step mixes angle, pose, place, outfit and light into each FLUX 3 Klein Edit prompt (and a quarter of the pictures use Camera Angles when *New angle* is ticked); the Claude panel's big picture and Before / After are in the app.

AI Toolkit uses the model files ComfyUI already has (it reads ComfyUI's models folder). The first Z-Image run downloads the Z-Image training adapter and text encoder files; the first Wan 2.2 run downloads Wan's 4-bit helper and text encoder (several GB). If ComfyUI's folders are not found, set `"comfyInputDir"`, `"comfyOutputDir"` and `"comfyModelsDir"` in `config.local.json`.

While a LoRA trains, ComfyUI cannot make pictures (one graphics card): the app shows a banner and Run says so; queued jobs wait for ComfyUI to finish before training starts. The finished LoRA is saved to ComfyUI's `output/loras/concept/<model>/` and shows up in the LoRA picker.

**Done when**

```powershell
(Invoke-WebRequest http://127.0.0.1:3100/api/train/status -UseBasicParsing).Content   # "available": true
```

**If it fails:** a failed job shows its error and the last lines of the log in the LoRA Manager's **Queue** tab. The full log is AI Toolkit's own output; the job file is in the app's `data/training/` folder.

## Fast thumbnails (ffmpeg)

The PC makes a small poster for every picture, video and audio result (Files and the video player use them). It needs ffmpeg, the same one Kid mode uses: `winget install Gyan.FFmpeg` if `ffmpeg -version` doesn't answer, then restart the app. Optional: `"ffmpeg"` (full path) in `config.local.json`.

**Done when** the server log has no "ffmpeg was not found" line, `data/posters/` fills with `.webp` files within a minute of starting, and Files on the phone shows every video tile's frame straight away.

### Fast 3D (light copies)

Nothing to install beyond `npm install` (it adds glTF-Transform and meshoptimizer, both plain JavaScript) and the same ffmpeg. After updating, run `npm install` in the app folder, then restart the app: it makes a light copy of every 3D result already in History (1 to 2 s each), then of each new one as it is recorded.

**Done when** the server log shows lines like `model-lite: pixal3d_00001.glb 16.1 MB -> 4.4 MB` and `data/model-lite/` holds one `.glb.gz` per 3D result. A model that cannot be converted still opens (the original, as before).

## Cover art for audio (batch 44)

After a song or voice clip is made, the PC makes a square cover for it. Nothing new to download for it if you already use Z-Image Turbo and Qwen:

- Qwen 4 (section 10) writes the picture prompt, Z-Image Turbo paints it (it is a ComfyUI job that only previews, so no extra picture lands in Files).
- A clip with no saved prompt (an upload) is listened to on the CPU in ComfyUI's own Python: **Whisper large-v3-turbo** (`openai/whisper-large-v3-turbo`) for any words, **CLAP** (`laion/larger_clap_music_and_speech`) for genre, mood and instruments. Both are Hugging Face models that download once into ComfyUI's Hugging Face cache (`%USERPROFILE%\.cache\huggingface`) the first time you run them there, then run offline. It needs `transformers`, `torch` and `librosa` in that Python (ComfyUI Desktop has them). Older clips are covered too, in the background (see below).
- ffmpeg (same as Fast thumbnails above) writes the cover into a copy of the file for **Download** and **Share**.

**Done when** a new song in Files shows a cover on its tile and in the player, and the downloaded .mp3 shows the cover in a music player. Settings > Audio > *Cover new audio automatically* turns it off. *Cover older audio too* (on by default) also makes covers for the audio made before, newest first, one at a time while the graphics card is free; turn it off if you do not want the PC to work through a large library.

**Song names:** nothing to install. A song made without a name gets one from Qwen, together with its cover (songs from before are named in the background). It needs Ollama running; when it is not, the PC tries again every 5 minutes. A percentage on your *other* devices needs the app's ComfyUI add-on (`comfyui/ComfyUI-AIWorkflowMenu`), like the *PC is running* card.

**Music pages:** nothing to install. Song lengths are read with `ffprobe` (it comes with the ffmpeg the app already uses); play counts and lengths are kept in `data/music.json` (git-ignored, made on first use). Without ffprobe a song shows the length its preset was asked for until it has been played once. **Project board and hand-offs:** nothing to install; they use the History entries the PC already keeps. "Make music for it" needs a song preset with a length (ACE-Step or Stable Audio 3 Music) to be installed. The app shell is `shell-v127`, so open the app once online to update.

## 3D builds (Blender)

Optional. Turns one item of a picture into a Blender model (README, *3D builds*). It needs a 16 GB graphics card and:

- [ ] **Blender 5.3 or newer**, installed in its usual folder: `winget install BlenderFoundation.Blender`. Installed somewhere else: put the full path of `blender.exe` in `config.local.json` as `"blenderPath"`.
- [ ] These presets, with their models (section 4): **FLUX 3 Klein Edit**, **Camera Angles**, **Pixal3D Image to Model** (with the 10.3 GB `trellis_2_bf16.safetensors`), and `birefnet_v2_dis5k_bf16.safetensors`.
- [ ] Qwen 4 in Ollama (section 10).
- [ ] For **API Build**: Claude switched on in Settings, with an API key (section 10).
- [ ] For **PC Build**: Claude Code on the PC, signed in with your Claude plan: `irm https://claude.ai/install.ps1 | iex`, then `claude auth login` in a terminal (being signed in to the Claude desktop app does not count). Installed somewhere unusual: put the full path of `claude.exe` in `config.local.json` as `"claudePath"`.

Nothing to install in Python: it uses ComfyUI's own.

**Done when** *Build in Blender* in a picture's menu goes past *Whole item*. **If it fails**, the build says why, and `data\server.log` has the last lines of the script that stopped.

## 12. Kid mode

Content blocks for the devices your kids use; your own devices are not affected. Nothing to install: the picture check runs in ComfyUI Desktop's own Python (it already has torch and transformers) and downloads its small model (about 340 MB, Hugging Face cache) the first time a device is put in Kid mode. Videos are checked from frames taken with ffmpeg (`winget install Gyan.FFmpeg` if `ffmpeg -version` doesn't answer).

1. On your own phone or PC: **Settings > Kid mode > Set a parent PIN**.
2. On each kid device: **Settings > Kid mode on this device** (or turn it on for any device from **Parent controls**).
3. Once all your own devices are listed in **Parent controls**, turn on **New devices start in Kid mode**.

Optional, in `config.local.json`: `"kidSafePython"` (another Python with torch + transformers), `"ffmpeg"` (full path), `"kidSafeThreshold"` (0.3 by default; lower hides more).

**Done when**

```powershell
(Invoke-WebRequest http://127.0.0.1:3100/api/kidsafe -UseBasicParsing).Content   # "pinSet": true, "check": {"state": "ready"} once a kid device exists
```

**If it fails:** Parent controls shows the picture check's state and error. "ComfyUI's Python was not found" means ComfyUI Desktop is not in its default place: set `"kidSafePython"`. Kid prompts are blocked with "The safety check could not run" when Ollama or Qwen 4 is not running.

## 13. Troubleshooting

### ComfyUI not reachable

- [ ] Comfy Desktop is running: `(Invoke-WebRequest http://127.0.0.1:8188/system_stats -UseBasicParsing).StatusCode` gives 200.
- [ ] If your ComfyUI uses another port, set `comfyUrl` in `config.local.json` (section 6) and restart the app.
- [ ] Don't add `--listen` to ComfyUI. It isn't needed, and it opens ComfyUI to your network.

### A preset says "needs download" or "missing node"

- [ ] Tap the greyed-out preset in the app: it names the missing file or node.
- [ ] Run `node scripts/check-models.mjs --preset <preset-id>` to see what that preset is missing. Add `--download` to fetch it.
- [ ] Missing node: install the pack (section 3) and restart ComfyUI.
- [ ] Reopen the picker. The app re-checks about once a minute.

### Out of memory, or very slow

- The picker marks presets that are tight on your card or will use system RAM.
- After an out-of-memory error, the next run of that preset decodes in tiles automatically, where the preset can. Otherwise the message says what to lower.
- Close other GPU programs (games, local LLMs, browsers with many tabs), or lower the resolution or batch.

### The phone can't open the address

- [ ] Tailscale is **connected** on both the PC and the phone, with the same account.
- [ ] `tailscale serve status` on the PC shows the address pointing at port 3100.
- [ ] The app runs: http://127.0.0.1:3100/ opens on the PC.
- [ ] MagicDNS and HTTPS Certificates are on in the Tailscale admin console.

### "This address is not one of the app's own"

- You opened the app under a domain name it does not know. Use the `https://<pc-name>.<tailnet>.ts.net/` address, or add your name to `allowedHosts` in `config.local.json` (section 6) and restart the app.

### No "Install app" option, or Comfy UI isn't in the Share sheet

- Both need the **HTTPS** `https://<pc-name>.<tailnet>.ts.net/` address in Chrome, not `http://` or an IP address.
- The Share entry appears only after the app is installed.

### Deleting from Files fails ("ComfyUI output folder is unknown")

- Set `comfyOutputDir` in `config.local.json` (section 6) and restart the app.
- If one file can't be deleted because it's open somewhere (for example a 3D model still loading), close it and try again.

### Claude: "No API key", "The API key was refused" or "Monthly limit reached"

| Message | Fix |
|---|---|
| No API key | Add it in Settings → Claude (section 10). |
| The API key was refused | The key was revoked or mistyped. Make a new one in your Workspace and use **Replace…** in Settings. |
| Monthly limit reached | The app's limit is used up. Raise it in Settings, or wait for the reset date shown there. |
| Requests fail, limit not reached | Check your credits and the Workspace limit at platform.claude.com. |
| The Claude SDK is not installed | Run `npm install` in `<app-folder>`, then restart the app. |

### Where to look

- **The app's log:** `data\server.log` when started hidden, or the `start.bat` window.
- **ComfyUI's log:** in Comfy Desktop (look for *Logs* in its menu). Errors also show on ComfyUI's page at http://127.0.0.1:8188/.
