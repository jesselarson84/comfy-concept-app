# Comfy UI (the Comfy Concept app)

> **Setting it up?** Start with **[SETUP.md](SETUP.md)**: ComfyUI and its custom nodes, every model file the presets use (with download links and folders), Tailscale, installing it on your phone, and the optional Claude features.

The app shows up as **Comfy UI** on the phone (launcher label, PWA name, page title and share sheet). The repo, folders, package `app.jesse.comfyconcept` and internal names are still "Comfy Concept".

A phone and tablet front-end (an installable PWA) for the ComfyUI on your home PC. It is built for **concepting**: you type a prompt and get a batch of images, with an optional reference image.

```
Android phone/tablet --HTTPS (Tailscale)--> this app (127.0.0.1:3100 on the PC) --localhost--> ComfyUI (127.0.0.1:8188)
```

## Run it

1. Start Comfy Desktop.
2. Double-click `start.bat`, or run `npm start`. You need Node 22 or newer. Run `npm install` once: it adds the Claude SDK and the 3D packages. Without them the app runs, without Claude and fast 3D loading.
3. On the PC, open http://127.0.0.1:3100/.

Settings live in `config.json`. Put your own overrides in `config.local.json`, which git ignores. Environment variables take priority over both:

| key | default | env |
|---|---|---|
| comfyUrl | `http://127.0.0.1:8188` | `COMFY_URL` |
| comfyUrlFallbacks | 8188, then 8000 (tried at startup only if `COMFY_URL` is not set) | |
| port / host | `3100` / `127.0.0.1` | `PORT` / `HOST` |
| workflowsDir / dataDir | `workflows` / `data` | `WORKFLOWS_DIR` / `DATA_DIR` |
| allowedHosts | `[]`. Extra domain names the app may be opened under; localhost, IP addresses, the PC's name and `*.ts.net` always work, any other name gets a 403 (batch 55) | |
| sessionGapMinutes | 90 | |
| outputSubfolder | `concept-app` (images go to `ComfyUI/output/concept-app/`; set `""` to leave prefixes alone) | |
| comfyOutputDir | `""` = ask ComfyUI (see below) | `COMFY_OUTPUT_DIR` |
| comfyLaunchPath | Comfy Desktop's default install. Batch 24: when ComfyUI is not running the app shows *ComfyUI isn't running* with **Launch ComfyUI**, which starts this program on the PC (`POST /api/comfy/launch`, `server/comfy-launch.js`) | `COMFY_LAUNCH_PATH` |
| blenderPath | the newest Blender under *Program Files\Blender Foundation*. 3D builds run it in the background (`server/builds3d/run.js`) | |
| claudePath | Claude Code where its installer or npm put it. *PC Build* starts it in the background (`server/builds3d/plan.js`) | |
| aiToolkitDir | none. Batch 30: AI Toolkit's folder; Train a LoRA runs it (`server/trainer.js`, SETUP.md section 11). `comfyInputDir` / `comfyModelsDir` override the folders it reads from ComfyUI's command line | `AI_TOOLKIT_DIR` |

**ComfyUI's output folder** (needed to delete results from History and for the "From Comfy UI" grid). ComfyUI has no API for deleting output files, so the app deletes them from disk and has to know where that folder is. It looks in this order:

1. `comfyOutputDir` in `config.local.json` (or `COMFY_OUTPUT_DIR`). Setting it is the most reliable. On the owner's PC (Comfy Desktop) it is `C:\Users\<you>\AppData\Local\Comfy-Desktop\ComfyUI-Shared\output`, so `config.local.json` would contain `{ "comfyOutputDir": "C:\\Users\\<you>\\AppData\\Local\\Comfy-Desktop\\ComfyUI-Shared\\output" }` (backslashes doubled in JSON). The path is not in the code.
2. ComfyUI's own command line, from `GET /system_stats` (8 s timeout): `--output-directory X`, `--output-directory=X`, or `--base-directory X` plus `\output` (what Comfy Desktop passes).
3. The last folder found by step 2, kept in `data/comfy-output-dir.json`, used while that folder still exists.

If none of these works, a delete answers *"ComfyUI output folder is unknown, nothing was deleted"*, and the reason is written to `data\server.log`.

**Previews (batch 36):** a ComfyUI preview (type `temp`, e.g. *PreviewAudio* next to *SaveAudio*) is no longer recorded when the run also saved a real file, and an entry left with only a preview (blank *Audio* tiles in Unsorted) now deletes: it just leaves History, since ComfyUI empties its temp folder on start.

**Deleting a file that is open** (a .glb still loading in the 3D viewer, a file open in another program) fails on Windows with `EBUSY`. The app retries for about a second, then reports *"File is in use (open in a viewer or another app), try again"* for that file and carries on with the rest of the selection. History keeps only the files that are still on disk.

### Bundled Node runtime (not in git)

`start.bat` and `start-background.vbs` use `runtime\node.exe` when it exists, and otherwise fall back to a system Node 22+. The binary is not committed. To restore it, download the official Node.js v24.22.3 Windows x64 `node.exe` from https://nodejs.org/dist/v24.22.3/win-x64/node.exe and put it in `runtime\`. Before using it, check it against https://nodejs.org/dist/v24.22.3/SHASUMS256.txt: the `win-x64/node.exe` line is `86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6`. In PowerShell, run `Get-FileHash runtime\node.exe`.
## ComfyUI settings: none needed

ComfyUI stays bound to **localhost only**. **You do not need `--listen`**. The app server runs on the same PC and reverse-proxies `/comfy/*` (HTTP and the websocket) to `127.0.0.1:8188`. Your phone never talks to ComfyUI directly. Leave Comfy Desktop's network settings at their defaults.

The proxy adds one small snippet to ComfyUI's own page at `/comfy/` (and only to that page): `app/comfy-tweaks.css` and `app/js/comfy-tweaks.js`. It hides ComfyUI's **Agent** button and removes the red *Comfy Agent error / Comfy Agent hit a server error* toasts. They are found by their text ("Agent", "Comfy Agent"), because ComfyUI's class names change between versions. If injecting fails for any reason, the page is served unmodified. The proxy also relaxes `X-Frame-Options` / CSP `frame-ancestors` from ComfyUI to same-origin so the app can show ComfyUI as its node view.

The proxy also rewrites the `Origin`/`Host` headers to ComfyUI's own address. Recent ComfyUI refuses requests whose Origin doesn't match its host. That is its protection against random web pages talking to a localhost ComfyUI.

## Remote access with Tailscale

1. Install Tailscale on the PC (https://tailscale.com/download/windows) and on the Android devices (Play Store). Sign in to the same account on every device.
2. In the Tailscale admin console, under **DNS**, turn on **MagicDNS** and **HTTPS Certificates**.
3. On the PC, in a terminal:
   ```
   tailscale serve --bg 3100
   ```
   This publishes `https://<pc-name>.<tailnet>.ts.net/` **only inside your tailnet**. It forwards to `http://127.0.0.1:3100` and handles HTTPS and websockets. `tailscale serve status` shows it, and `tailscale serve reset` turns it off. (Don't use `tailscale funnel`, which would make the app public.)
4. On the phone, open `https://<pc-name>.<tailnet>.ts.net/`.

The app has no login of its own. Anyone in your tailnet can use it.

## Install the PWA on Android

Open the HTTPS URL in **Chrome**, then go to the menu and choose **Install app** (or *Add to Home screen*). Once it is installed:
- It opens full screen like a native app.
- **Share -> Comfy UI** appears in the Android share sheet for images. A shared screenshot or photo is uploaded to ComfyUI. The app opens on the *Qwen Image Edit 2511* preset with that picture already in the slot. Shared text becomes the prompt.

Chrome only offers the share target for an installed PWA served over HTTPS, which is why Tailscale is needed.

## Using it

- **Preset picker** (top): **Models | Workflows** tabs, the same as ComfyUI's right-click *AI Models* / *AI Workflows* menus. **Workflows** holds the task pipelines: Textures / Concept / VFX / 3D Assets / Sound (see *Models and Workflows*). **Models** has the sections Image / Video / 3D / Audio (in that order since batch 32), with Image split into **Text to Image, Image Edit, Inpainting, Upscale** (batch 27: Video into **Text to Video, Image to Video, Upscale** and Audio into **Music, Sound Effects, Text to Speech, Voice Swap**) (from each preset's `menuPath`, e.g. `Image/Text to Image/Z-Image Turbo`; the last part is the short name the row shows, `menuOrder` sorts the rows; the button reads *Image › Text to Image › Z-Image Turbo* and drops *Image ›* on a narrow phone), and **My presets** at the bottom: presets saved from the node view, plus any workflow you import or drop into `workflows/`. The default preset is **Z-Image Turbo**. A fresh client opens on it whenever it is available; if it is not, on the first available AI Workflow entry, never on My presets. After you pick a preset, the app reopens on your pick (`app/js/lib/preset-choice.js`; `/api/workflows` also returns this `default`).
  - The old built-in presets *Fast concept* and *From reference image* (the "App presets" section) are retired. Anything saved with them still works: the chosen preset in the browser, history entries (Reuse) map *Fast concept* to **Z-Image Turbo** and *From reference image* to **Qwen Image Edit 2511**, and an old reference image lands in the Image Edit slot. The mapping happens when the app reads the data (`app/js/lib/legacy-presets.js`); `data/history.json`, `data/chats.json` and settings are not rewritten. Each row shows its live availability. **needs download** and **missing node** rows are greyed out; tap one to see why. **slow · RAM offload** and **tight on 11 GB** are hints. See *AI Workflow presets*.
- **Prompt, Aspect** (one button that opens a grid of shapes: 1:1, 3:2, 4:3, 5:4, 16:9 and 21:9, tall and wide; the size that will be made is shown and kept inside the preset's range), **Batch (1-20, default 1 since batch 32; video presets and ACE-Step music up to 4, each take with its own seed, run one after another; tools that process a file stay at 1), Seed** (Lock = fixed; the dice button picks a new one). The negative prompt toggle appears only if the workflow has a real negative text node. Presets whose guidance is fixed at 1 (FLUX 3 Klein, for example) do not show it, because it would do nothing.
- **Run** (the blue button; blue is used only here) queues *N separate jobs*. Thumbnails in the bottom strip (phone) or the right-hand grid (tablet) show progress, and each fills in as its job finishes.
- **While a run is going the form is locked** (prompt, aspect, batch, seed, Settings and reference slots): nothing can change until every job of the run has finished, failed or been cancelled. Cancel queue, the thumbnails and viewer, History, the canvas toggle and scrolling keep working (`app/js/ui/form-lock.js`).
- **Reconnecting**: coming back from another app reconnects the ComfyUI websocket at once (on visibility, focus, pageshow, online and the Android app's onResume; after more than 10 s away the socket is replaced even if it still looks open) and catches results up from `/history`. *Not connected to ComfyUI - retrying…* only appears when the connection has been down for 4 s (`app/js/lib/conn-banner.js`).
- **ⓘ on every preset in the picker** (batch 32) opens a card: what it does, its steps in order, when to use it instead of a similar preset, what you give it (worked out from its controls) and a rough time on the RTX 5080. The texts are in `app/js/lib/preset-about.js`; a unit test fails if a shipped preset has none. Batch 33: the rows no longer show the grey hint text, and the ⓘ sits right after the name.
- **(i) next to every setting** opens a short plain-language explanation (tap outside or Escape closes it). The texts live in `app/js/lib/setting-info.js` (a glossary by setting name) and can be changed or added per preset in its JSON: `preset.params.<key>.info`, or `preset.info.<key>` for the other controls (`prompt`, `negative`, `aspect`, `batch`, `seed`, `image`, `image.<node>`, `mask`, `video`, `audio`). A unit test fails if any control of a bundled workflow has no text.
- **Cancel queue** removes your pending jobs from ComfyUI's queue and interrupts the one that is running.
- **Tap a thumbnail** to open the full-screen viewer:
  - Swipe left and right between images.
  - Pinch or double-tap to zoom.
  - Tap to hide or show the controls.
  - The star marks a favourite.
  - Save downloads the image to the device.
  - Share opens the Android share sheet.
  - Reuse loads that image's prompt and seed (locked).
- **Files** (folder button, top bar; called History in older notes): everything you have generated, from any device, grouped by day. Like the node view it is a toggle: the area under the top bar switches to your files and the top bar stays put; the workflow dropdown and Run hide meanwhile. Long-press to select; the selection bar (under the top bar) has a star that favourites the whole selection, or unfavourites it when it is all favourites already.
- **Viewer**: a gallery strip. Drag and the next picture slides in under your finger; a quick flick or a drag past a third of the screen moves on, otherwise it springs back; the ends rubber-band. Swipe down to close. The thumbnail strip at the bottom jumps to any picture. The trash button deletes that one picture from the PC (after a confirm) and shows the next. Audio, video, 3D and other results have **Delete** in their player's ⋮ menu too (after a confirm; the player closes and the tile leaves Files).
- **Nodes, LoRAs and Settings** are in the **three-lines menu** at the right of the top bar. While Nodes or LoRAs is open the button shows its icon: tap it to go back to Create, hold it for the menu. (`app/js/ui/top-menu.js`)
- **Nodes** (three-lines menu) opens the **node view**: ComfyUI's own UI (`/comfy/`) fills the screen under the app's top bar. Tap the button again (or press Back) for the normal view. It opens the **selected preset's graph** (loaded when you enter after picking a different preset; going in and out with the same preset keeps your canvas edits). The ComfyUI page is loaded once and then only hidden and shown, so your graph, its undo history and its websocket survive switching back and forth, and ComfyUI's *Changes you made may not be saved* prompt does not appear. The workflow dropdown is hidden while the node view is shown, and Files and the node view switch straight across. (`app/js/ui/node-view.js`)
- **Save preset** (top bar, node view only): saves the graph on the canvas as a preset. The sheet asks for a name, a section (3D / Image / Video / Audio / My presets) and, for Image, a sub section, and lists the controls the form will show (prompt, negative, pictures, aspect, seed, steps, strength: detected like a dropped-in workflow; anything else runs as built). Saving from a built-in preset always makes a new one; from one of your saved presets you get **Update** or **Save as new**. The ⚙ on a saved preset's row in the picker renames it, moves it to another section, or deletes it. Stored in `data/graph-presets.json` (git-ignored). (`app/js/ui/save-preset.js`, `server/graph-presets.js`)
- **Aspect / resolution**: the Aspect grid (tall and wide shapes are separate choices) and, on text-to-image presets, **1K / 2K / 4K** (long side 1024 / 2048; 4K renders at 2K and upscales 2× with an installed 4x model in the same graph). A resolution that would give the same size is not offered. Batch and Seed share the next row. (`app/js/lib/resolution.js`)
- **Dropdowns** (batch 15): the ratio grid, 1K / 2K / 4K, every dropdown under Settings and the Section pickers use the app's own pop-up instead of the phone's menu. It **stays open after a pick**, so you can try a few values; a tap outside (which does nothing else) or Escape closes it. The preset picker at the top still closes when you pick. (`app/js/ui/dropdown.js`)
- There is no ⋮ menu any more (batch 5): workflows arrive by exporting into `workflows/`, and a saved CPU text-encoder switch in `data/memory-settings.json` is still honoured.
## Projects and folders (batches 11, 12, 32)

Projects are folders under Drive's `Creative/PROJECTS/ACTIVE` (`server/projects.js`). Every output is filed into `<project>/__comfy outputs/Images|3D|Video|Audio/` (no project: `ACTIVE/__Comfy UI/`), by `server/filer.js`.

**Folders inside a project (batch 32)**, as deep as you like (T-Minus Tequila › Rockets, Yachts › Night): real folders inside `__comfy outputs`, each with its own Images / 3D / Video / Audio, so Drive shows the same thing as the app.

- The project picker (the chip on the form, and *Move to…* in Files) has a **›** on each project: it opens the folders inside, with a breadcrumb; open one at any depth, **Use** it, or make a **New folder** there (made on Drive right away). Folders made in Drive are found too.
- The chip shows the folder (`T-Minus Tequila › Rockets`); new outputs go there. Pictures made from another picture (upscale, 3D, Use as reference) go where that one is.
- **Files**: each project opens into its own pictures and then its folders, each a collapsible row with a count that includes everything below it, indented a step per level; newest first inside each folder. Select-all on a folder takes the folders inside it too.
- Moving pictures to another folder moves their Drive files (`entry.folder`; the filing record gets `d`). Folder names can't start with `.` or `__`, or be Images / 3D / Video / Audio.
- **Drag and drop (batch 33):** in Files, long-press a picture (touch or mouse) and drag it onto any project or folder row, at any depth, or onto *Unsorted*. The row under your finger is outlined; a closed row opens after you hover on it for a moment, and the list scrolls near the edges. With several selected, dragging one moves them all. *Move to…* still works. Folder rows have no separator lines, and hovering a picture no longer shows its prompt in a white tooltip.
- **New folder (batch 34):** a **New folder** button in the Files header makes a new top-level folder in ACTIVE (a project, ready for outputs). Right-click a row on PC, or long-press it on a phone or tablet, for **New folder** inside it: on a grouping folder (Apps, GTA 6 Mods) it makes a new project there; on a project or a folder in it, a folder inside. The name is typed in place (Enter saves, Escape cancels) and the folder is made on Drive right away. Empty projects now show in Files ("Empty"), so a new one is there at once.
- **Delete a folder or project (batch 36):** the same row menu (right-click on PC, long-press on a phone or tablet) has **Delete** for a project, a folder inside one, or a grouping folder (Apps, GTA 6 Mods). A confirm says how many outputs are in it; they are deleted from the PC too (Drive copies go to the Drive trash), and so is the folder on Drive. A project or grouping folder that also holds your own files stays on Drive with those files and stops being a project. If an output can't be deleted (in use), the folder stays. `POST /api/projects/delete {project, folder} | {group}`, `dry: true` only counts.
- **Filter chips (batch 34):** the active filter chips sit below the stats card, just above *N results / Clear*, so tapping a model, type or tag in the card never moves the card.
- API: `GET /api/projects/folders?project=`, `POST /api/projects/folder {project, path}`, `POST /api/projects/move {ids, project, folder}`; `POST /api/history` takes `folder`. New folder uses `POST /api/projects/new {name, parent}` and `POST /api/projects/folder`.

## Prompt assistant, workflow actions and setup builder: removed (batch 15)

The Ollama chat under the prompt box (with its Undo / Versions), the chat's workflow actions (upscale, image to 3D) and the chat's setup builder are gone, to make room for a Claude integration. Ollama stays for the local helper (Qwen 4 since batch 36, Gemma before): tagging Files and the jobs listed under *Qwen, the local helper*. An old `data/chats.json`, `data/user-presets.json` or `data/builder.json` is left on disk and no longer read.

## Claude (batches 16-17, one button since batch 31)

Claude (Anthropic's API) can fill in the form for you. It is **off by default**. The app uses **Opus 5.6** for everything Claude does: there is no model to choose, and no other model steps in when it declines a request (the chat says it declined).

- **Settings › Claude card** (three-lines menu › Settings): *Use Claude* on/off, **pictures per message** (default 12, 1-200, with what that adds to each message), this month's spend ("About $X of $Y used this month · resets Jan 1"), the **monthly limit** (default **$50**) and the **API key**. Off = no Claude button anywhere, nothing is sent.
- **The key stays on the PC**: typed once on the phone, stored in `data/claude-key.json` (git-ignored) and never sent back (the phone only sees "Saved on your PC"). `ANTHROPIC_API_KEY` in the environment works too. Make the key at platform.claude.com in its **own Workspace** and give that Workspace a spend limit as a backstop.
- **Monthly limit**: the server adds up every reply's real cost from its `usage` (input, output, cache write / read at the Opus 5.6 price) in `data/claude-spend.json` and refuses Claude requests once the limit is reached, until the 1st of next month.
- **One Claude button** (batch 31): the button in the top bar of every screen is the only place for Claude. It opens one chat with memory (kept until the app closes) and a label that says which screen Claude sees. Claude **fills things in and stops**; you press Run. What it changed on the form gets an orange dot / outline until the run finishes.
  - **Create**: from a plain request it changes the prompt, negative, aspect, resolution, batch, seed, preset settings, or switches the preset.
  - **Node view**: it gets the graph on the canvas (node types and values).
  - **Files**: select any items (pictures, video, audio, 3D, any file), then tap the button. The label reads e.g. *Files, 3 selected* and the selection stays while the chat is open. Pictures are sent (about 1024 px, numbered in the order you tapped them); other files go as name, type and the settings they were made with. Merge looks, variations, questions. A change to the form keeps Files open and offers *Show the form*.
  - **Viewer**: ⋮ *Ask Claude about this* (or the button) opens the chat with that picture and its settings attached: fix a result.
  - **LoRAs › Library**: your LoRAs (model, trigger, size, date, settings) to answer questions about. **LoRA Train**: the job being set up (pictures at 384 px with their captions, name, kind, model, trigger, settings, preview prompts); Claude can write the preview prompts into the job's fields (`set_sample_prompts`), never starts training. **LoRA Queue**: the queue.
  - **Settings**: it explains the settings; it cannot change them.
- **Pictures per message**: more pictures selected than the setting: Claude gets the first ones in tap order and says so. The API takes up to 600 pictures in one request (over 20 must be at most 2000 px; the app sends 1024 px), so up to 200 always go in one request, no batches. A 1024 px picture is about 1,370 input tokens: about $0.0055 on Opus 5.6, **for every message** while those pictures are attached (12 pictures ≈ $0.07 a message; 100 ≈ $0.55). Settings shows this and warns above 24.
- **Voice**: the chat's mic uses the phone's own speech recognition and sends by itself when you stop talking.
- **Variations**: "6 takes, vary the light" adds jobs to the **batch, not started**, each one different in a real way.
- **Building a workflow**: when no preset fits (e.g. 4 reference pictures), Claude builds a one-off graph. The server checks it against ComfyUI's live `/object_info` and installed models (`app/js/lib/graph-validate.js`); Claude gets the errors and may try 3 times, else it says it can't. It loads as a one-off preset (grey line "Claude"); the node view's *Save preset* keeps it. Never queued.
- **What Claude can do** is exactly the tools in `server/claude.js`: look (form, presets, a preset's settings, Files search, view a picture, and a preset's graph / node info) and change (form fields, preset settings, load pictures, add jobs unstarted, propose a graph, and on LoRA Train the preview prompts). Every call is checked and clamped on the PC. No deleting, no Drive, no queueing, no starting training, no other ComfyUI calls.
- **Cost**: Opus 5.6 only; the system prompt and tools are cached; at most 8 tool steps (14 when building) and 8k / 16k output tokens per request; each reply shows its model and cost. Tagging Files stays with Qwen on Ollama (free, on the PC).
- The prompt box has no Claude any more (batch 31): its ⋮ *Write prompt… / Talk prompt* are Qwen's (below; Gemma's until batch 36). The separate "Ask Claude about N pictures" sheet and the Claude button in the Files selection bar are gone.
- Tests never call the real API: `test/mock-claude.js` is a fake Claude server the SDK is pointed at (`baseURL`). When the SDK is not installed, the tests use a small stand-in client from that file instead; the app itself always uses the SDK.
- Batch 17 form changes: the preset button reads the model name in full with "Text to Image" under it (beside it on a tablet); the prompt box sizes itself (3 lines empty, up to 6 on a phone or 15 on a tablet, then it scrolls) with ⋮ *Expand* (full screen) and *Clear prompt* (with Undo); the + has its own strip; the negative prompt is a "+ Negative prompt" line until you turn it on; Z-Image Turbo is the default preset; Settings › *Reset to defaults when the app closes* (this device, off by default).
- Node view (also batch 16): the graph is fitted into view every time it is loaded or shown (ComfyUI's fit-view command, else by hand).
- Batch 18: the preset button has a GPU chip icon. The bottom area (Run bar, plus *This session* once it has pictures) is one slightly lighter panel with rounded top corners and a soft shadow, no divider lines; *This session* is hidden while empty. (2026-12-15: the Ask Claude button no longer floats. It sits in the top bar of whatever is in front: the app's top bar, the picture viewer's, a player's or editor's, or Settings' header; `placeClaude()` in `app/js/main.js` moves it, so it never covers content.)

## Qwen, the local helper (batch 36; was Gemma, batch 23)

Qwen 4 35B (a mixture-of-experts model, 3B active) runs in **Ollama on the PC** (`qwen4:35b-a3b`, config `qwenModel`): free, nothing leaves the PC. It replaced Gemma and is the only Ollama model the app uses. Claude stays for the chat; Qwen works behind the scenes. The app uses it when Ollama has the model (`GET /api/qwen`); everything else works without it. `server/qwen.js`, `app/js/ui/qwen.js`.

- **Loading:** unloaded after every answer (`keep_alive: 0`), so the GPU is free for renders. A job with several answers (checking a run, captioning a LoRA set) keeps it loaded until its last answer. Loading takes about 13 s on the 5080.
- **Thinking:** off for writing jobs (prompts, captions, variations); `high` for routing; `low` for checks, video reviews and tags (it roughly halves the mistakes on judging jobs). With thinking on, Ollama's JSON `format` makes this model loop, so those answers are asked for as JSON in the prompt and parsed from the text (`parseJson` drops the `<think>` block).
- **Prompt maker:** the ⋮ of Prompt and Negative prompt → *Write prompt…* / *Talk prompt*. **Smarter routing:** Qwen also reads the request and may switch the preset and the shape ("a wide video of waves" on an image preset switches to a video preset and 16:9). You press Run.
- **Auto-check:** after every run Qwen checks each new picture against its prompt by itself. The *This session* head shows "✨ Qwen checked N"; the best picture gets a blue "best" badge, one with a problem an amber "⚠ eyes" (the problem in a word). Batch 37: a picture with no prompt (Make Seamless, Upscale ...) is compared with the picture it started from and what the tool does, so Qwen no longer flags "empty prompt". The viewer shows "Qwen found a problem" with the note, **Keep** and **Re-roll** (same settings, a new seed).
- **Pick best take** (video): with two or more takes, Qwen watches each one (a 3 x 2 grid of frames from the whole clip, made on the device) and scores Motion / Prompt / Quality with a note. Each take's thumbnail shows its score (blue "★ 8.9", amber "⚠ 3.8"); the sheet has **Re-roll the worst** and **Keep best only** (deletes the other takes after a confirm).
- **Prompt from a photo…** (prompt ⋮, any preset): pick a photo or moodboard; Qwen writes a matching prompt for the current preset. A chip under the prompt shows the photo ("not used as a reference") with Again and Remove.
- **Vary per picture…** (prompt ⋮): Qwen writes 2-48 variants (Variants count, Pictures each); **Run now**, or **Tonight**: the variants go into the Batch as one set starting at 11:30 PM ("✨ Qwen variants of "…"", "Variant N of 24", "+ 19 more variants").
- **Change it…** (a result's ⋮): say what to change; Qwen looks at the picture and rewrites its prompt.
- **Tags and captions:** the History tagger runs on Qwen. A video is tagged from a grid of frames across the whole clip (`?clip=1` on the preview upload), with **motion** and **camera** tags and a caption of what happens; videos tagged before from one frame are tagged again. Files search matches by word root ("walking" finds "walks", small words skipped) and shows the matched caption under the result. The video player shows the caption and tags (purple = motion and camera).
- **LoRA captions:** *Caption all with Qwen* writes every caption in one style ("photo of <trigger>, <pose>, <angle>, <light>, <background>": only what changes, never the subject itself); each caption has a redo button.
- **GPU sharing:** it never runs while ComfyUI is generating unless 10 GB or more is free (the server answers 409 "ComfyUI is generating"), and the memory profile unloads it before every ComfyUI job.

## 3D builds (COMFY-617): one item of a picture becomes a Blender model

**Build in Blender** in a picture's menu, or **3D builds** in the top menu. Five steps, each checked before the next; the PC does the work, so the app can be closed. One step runs at a time over all builds, and none while a LoRA trains.

1. **Item:** drag a box around it, say what it is, its real height (cm or m) and what to get right.
2. **Whole item** (about 5 minutes): the item cut out, its hidden parts filled in from photos of real ones. *Something wrong?* goes to Claude, which looks for itself and offers **Remake with this change** (a few cents of API credit).
3. **Views** (4 to 25 minutes, longest when parts have to be added): six level, flat views at one size. A **?** marks a side the picture does not show. Making one view again paints it sharper (about a minute).
4. **Blender:** **API Build** lets Claude Opus 5.6 model it with separate parts, at most 5 rounds (5 to 12 minutes, $1.50 to $4 of API credit; one build stops at $6). **PC Build** starts Claude Code on the PC in the background for the same build: no API credit, but it counts toward your Claude plan's limits. A change to a finished model can use either.
5. **Model:** turn it, look at it Shaded, in plain gray **Clay**, as **Wireframe** or as **Clay + wire**, also full screen, with its vertices, faces and share of quads; ask for a change, export it as Blender, GLB or FBX into a Google Drive folder. A file that is there is never overwritten.

How it is made:

- `server/builds3d.js` keeps the builds (`data/builds3d/<id>/`) and the queue; the screens are `app/js/ui/builds3d.js` and `model-stage.js`.
- `server/builds3d/pipeline.js` runs the picture steps: the scripts in `builds3d/picture/` (its README lists them), with the app's own Klein, Camera Angles and Pixal3D presets, Qwen and Blender. `refs.js` looks for photos in Openverse and Wikimedia Commons; only the kind of object goes out ("wooden armchair back view"), never the picture.
- `server/builds3d/blender.js` is Claude's work loop. Claude writes one Python script; `modeling/round.py` runs it in Blender in the background and gives back the model beside the views, the difference of the outlines, and the parts that float or cut into each other. The script can only model: files, other programs and the web are refused before it runs. If Claude stops halfway (the monthly limit), the last round that worked is kept.
- The bar of the Blender step moves with the clock between what is really known (the script is written, a round is done), with the time left beside it. The usual times come from the builds this PC finished (`data/builds3d/times.json`, the last ten). How many rounds Claude needs is a guess, so the time left can be minutes off; the bar never goes back and the time left never goes up (it stands still when Claude needs a round more than usual).
- `server/builds3d/plan.js` is *PC Build*. Claude Code gets the same instructions, pictures and two tools (build, look) as the API, and nothing else: no files, no commands, none of your settings or connectors. API keys are kept out of it, and it refuses to run when Claude Code is signed in with one.
- Models are quads: `modeling/quads.py` turns flat many-sided ends, triangles and lettering into quads after every round, and Claude hears which parts still have others (some lettering keeps a few triangles). The Blender and FBX files hold the quads. A GLB can only hold triangles, so the app's wireframe draws the real edges from `model.edges`.
- The models have plain colours, no textures and no UVs: meant to be remeshed and unwrapped. Characters are for later.
- Kid mode: the texts go through the word list, the pictures and models through the picture check.

## Batch 55 (full check)

A full check of every preset, setting and screen, with the fixes. (The LoRA Build notes for batches 56 and 57 are older than this one.)

**Do this on the PC after merging**

1. Install the add-on again, then **restart ComfyUI**: `node scripts/sync-comfy-menu.mjs --install "<custom_nodes>"`. Until then *LTX-2.5 Extend*, *LTX-2.5 Control* and *Photo to Texture* are greyed out ("update the app's ComfyUI add-on, then restart ComfyUI").
2. **Restart the app server** (`stop-app.bat`, then `start-background.vbs`), and open the app once online so it updates.
3. If ComfyUI runs as the *ComfyUI Background* task, restart the task itself (log off and on, or `scripts\comfy-background\Comfy-Control.ps1 -Action Restart`), so its changed start script is used too.

No new APK is needed.

**Create**

- *Reuse settings* in Files brings back the preset's settings, shape, resolution, LoRAs, painted mask and corners. Older results did not record all of that: what is missing stays as it is on the form.
- Loaded pictures, clips, mask and corners are still there after the app was closed.
- The size next to Aspect is the size you get. With *Refine + upscale* on, Z-Image is not enlarged a second time at 4K (long side 6144).
- A Turntable in the batch keeps one seed for all its views, and editing it keeps it a Turntable.
- Plain messages when ComfyUI is closed, a run fails, an upload has no connection or a file is missing.
- After opening the app while the PC was away, Nodes, Claude and Qwen come back by themselves.
- Video and sound slots have **From Comfy UI** too. On a phone, *Reuse settings* closes Files and shows the form.
- *This session* opens every picture of a result with several, with the count on its tile.
- The LoRA picker no longer offers the LoRA a preset already loads itself (Camera Angles, Render to Photo).

**Presets**

- **Change Key and Tempo**: a loud track can come out a little quieter instead of distorted.
- **Edit points** and **Only near** also read `42.5s`, `1m23` and `2m`; a time that cannot be read is an error, not ignored.
- **Flipbook**: at least 33 / 37 / 65 frames for a 4×4 / 6×6 / 8×8 sheet, so no rows are missing.
- **LTX-2.5 Control** keeps the real speed of a 30 or 60 fps video. **Extend** starts the new sound where the new part starts, also after a silent clip.
- **Guidance** and **Steps** reach every pass, and Lightning *Off* has its own Guidance. Settings that did nothing are hidden or greyed out (negative prompt at fixed guidance, Batch and Seed where every run is the same).
- **Textures**: PBR Maps, Photo to Texture and a 4K Grunge Map keep edges that tile, and Photo to Texture no longer stretches bricks.
- **LTX-2.5 Text to Video** sets its sound to the same level as the other presets, and **Stable Audio 3 Music** (Small and Medium) no longer clips. Both now need the app's ComfyUI add-on.
- **Image to SVG** puts a see-through logo on white. *+ Negative prompt* starts with the preset's own list. The ⓘ cards have a **License** section where a model has limits.

**Files and the video editor**

- A result with several files (stems, takes, a 3D model with its maps) opens all of them and shows how many. Videos, sound and 3D models show their star. Thousands of results stay fast.
- Editor: a picture with see-through parts (a cut-out PNG or WebP) on an upper track lies over the video below, in the preview and the export. Small videos without a color tag look the same as in Files.
- When the PC does not answer, Files keeps its list, or offers *Try again*.
- Editor: trimming near a crossfade no longer moves other clips, still pictures export much faster and keep their colors, music is ready at the first Play, and the app tells you when an export is finished even if you closed it.

**LoRAs**

- A build keeps everything you set. Round 2 works on Windows. *Make N more for the gaps* makes exactly the missing views. Pictures you kept stay kept.
- Place (*Environment*) and pose / effect (*Concept*) builds get captions, preview prompts and a *Use it like* line of their own: "the <trigger> place, ..." and "..., doing the <trigger> pose or effect".
- Animals, robots and objects are described as what they are, not as a person (set the **Class word**).
- Removing, stopping or failing a new training puts the old LoRA's record back. Wan 2.2 halves you add stay a pair (halves added before: add them again).

**PC and Kid mode**

- History, folders, projects, presets, LoRA records, the batch and the training queue each have a daily `.bak`; a locked or damaged file no longer empties them. A changed ComfyUI output folder no longer removes results from History (what the tidy-up does remove is copied to `data/history-removed.jsonl`; deleting `data/prune-state.json` makes it forget the old folder). Edit `data/loras.json` or `data/lora-prefs.json` by hand only while the app is stopped.
- Starting the app twice: the second one says *Already running* and stops. A typing mistake in `config.local.json` is shown in Settings. `data/server.log` starts again at 5 MB.
- Batch jobs ComfyUI answered late are found again instead of marked failed. Training waits until ComfyUI and the last training are really done.
- Claude is **Opus 5.6**, at the same price as before (Sonnet was taken out on Dec 24). Anthropic keeps Opus 5.6 requests for 30 days.
- Long Claude answers are no longer cut off after two minutes.
- The app answers only under its own addresses (`allowedHosts` in SETUP.md section 6 for a domain of your own).
- Kid devices do not see other devices' prompts in builds, training and running jobs; replaced covers are checked again, and a restart no longer forgets kid jobs.

**Look and controls**: Escape closes the sheet in front and focus goes with it, Settings has blue switches, and sheets have an X.

**Worth checking on the PC**: extend a silent clip and a 29.97 fps clip; Control with a 60 fps phone clip; Lightning *Off* in Photo to Texture, Camera Angles, Render to Photo and Photo to 3D Model; PBR Maps, CHORD, Photo to Texture and a 4K Grunge Map tiled 2×2; Z-Image 4K with Refine (memory); ACE-Step 1.5 with empty lyrics; round 2 of a real LoRA; a build of a dog or an object; an export with a still picture, a video and music; one Claude question; start, stop and restart from the tray.

**Tests**: `test/unit/check-*.test.js` and `test/browser/check-*.test.js`.

## Batch 45 (LoRA Library tidy-up)

- **The Library is no longer one flat list.** Sections by model (Z-Image, FLUX 3 Klein, FLUX.2, Qwen Edit, LTX...; fold shut with the header), a **Favorites** section on top, and **Other** at the end for LoRAs whose model the app cannot tell (they are not offered on any preset; delete the ones you do not use). Two columns on a tablet.
- **Search** (name, trigger word, model, type, note) and **chips**: All, Favorites, Yours, one per model, Other. Sections and the Favorites block show only when nothing narrows the list.
- **Star** on every row (also on the LoRA's page). **Name shown** and a **Note** per LoRA (the Note shows as a tag, e.g. "Personal use only, not for client work"; nothing is hidden or blocked, also for kids). All of it is kept in `data/lora-prefs.json` (key = the Library key) and never changes the LoRA file or its name. `POST /api/loras/prefs {key, fav?, label?, note?}`.
- **Older versions fold:** LoRAs trained in the app with the same model and trigger word show as the newest plus "N older versions", with *Keep the newest, delete the N older* (asks first, uses the normal delete: the training goes too). Anything in the training queue is never folded.
- **Short plain names** for the LoRAs the app knows (`LORA_NAMES` in `app/js/lib/loras.js`, e.g. *Lighting Fix*, *Phone Snapshot Look*, *Albedo (UltraTex)*, *Dolly In*); a name you type wins; others show their file name without lora/bf16. Names wrap instead of being cut off, and the row has no arrow any more (tap the row for details). Add a name there with each new LoRA. The yellow first-letter box is gone (a real training preview picture still shows).
- **Type tag** (Style, Character, Material, Camera, Lighting) from what the app knows, else from the name. File names are shown without "lora"/"bf16".
- **Speed-up helpers** (Lightning, Turbo, LCM, IC-LoRA and now *distill*) are hidden in the Library and the preset picker.
- **ⓘ info card on every LoRA** (Library row, the LoRA's page, the + LoRA sheet): what it does, what to use it for, how to use it, which presets use it, license, source link. The texts are in `app/js/lib/lora-info.js` (`INFO`, keyed by file name); **add an entry there whenever a LoRA goes into SETUP.md / config/models.json** (a test checks the SETUP.md ones). LoRAs trained in the app get a card from their record; others say "No info yet" plus your Note.
- Not done on purpose: changing a LoRA's model from the Library (the app only knows the model from its folder or name); renaming files.

## Batch 44 (seed on phones, Klein edit LoRAs, cover art, Texture a Model)

- **Seed on a phone:** at 480 px wide and under, Batch and Seed each get their own row, so a 16-digit seed is never cut off.
- **FLUX 3 Klein Image Edit takes LoRAs:** its LoRA button works like the other presets' (the Klein LoRAs you trained in the LoRA builder, family *flux3*). The trigger word goes in the prompt.
- **Cover art for audio** (`server/covers.js`, `server/cover_listen.py`): when a song or clip is recorded, the PC makes a square cover (1024 px; a 360 px tile next to the posters in `data/covers/`). What it paints from: the History entry (style tags + lyrics or the spoken text), else the prompt ComfyUI saved inside the file, else the PC listens to it (Whisper large-v3-turbo for words, kept only when it really hears speech: 0.4 words a second and a confident average, so an instrumental gets none; CLAP for genre, mood and instruments). Qwen 4 turns that into a picture prompt (no text in the picture) and Z-Image Turbo paints it with a preview-only job. The tile and the player show the cover; the player's **Cover** button makes a new one, uses one of your pictures from Files, or removes it (a removed cover is never remade by itself). **Download**, **Share** and the Android share sheet get the audio with the cover inside (`GET /api/cover/audio`: ffmpeg copies the audio untouched and adds the picture as the file's cover; wav, ogg and opus cannot hold one, so they are sent as they are). Settings > Audio > *Cover new audio automatically* (default on, only clips made after it was first on). Kid mode: a kid device is shown a cover only after the same picture check as any picture (`kidsafe.scanLocal`), otherwise the "Hidden by Kid mode" card; covers cannot be changed from a kid device. Save to Drive still saves the original file (no cover inside).
- **Texture a Model** (3D Assets): pick a 3D model (.glb, .gltf, .obj or .stl, or *From Comfy UI* for one the app made), say what it should look like (or add a reference picture, optional), choose 1K or 2K, and get a GLB with base colour, metal/roughness, normal and occlusion, plus the maps as pictures (turn *Also save maps as pictures* off to skip them). A model with good UVs keeps them; one with none, overlapping or off-square UVs is unwrapped first (the add-on node *Mesh Has Usable UVs* decides; it checks the 0 to 1 square and the covered area). Qwen Image Edit paints a reference from your prompt, then UltraTex paints from 6 views and bakes to the mesh; unseen areas are filled by *Fill Unseen Texture*. FLUX Non-Commercial license (UltraTex): personal use. New in the generic preset code: a `set` entry can `remove` a node, and an optional slot can set a switch (`optional[].flag`), so a missing reference picture takes the other branch.
  - Build-time checks (PC, 2026-12-20): an axe with no UVs (72 s), a Blender sphere/cylinder/cube with three materials, each with its own 0-1 UV square (36 s; detected as unusable, unwrapped again). Known flaw: on an unwrapped model the painted face can repeat on the sides of a sphere.
- New add-on nodes need a ComfyUI restart after `node scripts/sync-comfy-menu.mjs --install "<custom_nodes>"` (SETUP section 3).

## Batch 43 (second audit)

A second multi-agent bug pass (Work board "Next build", 83 rows) and the fixes:

- **Kid mode:** every route a kid device can reach now goes through the picture/prompt check and fails closed: Android native Save/Share (cookies), animated GIF/WebP (all frames sampled), long videos and posters, Drive copies of results deleted from ComfyUI, 3D models (embedded textures) and their stills, pictures used as job inputs, LoRA preview pictures and preview prompts, Qwen and Claude (pictures checked, answers word-checked, Claude told a child is using it), SAM select and editor files, raw ComfyUI routes (allowlist; /history and /queue filtered to the device's own jobs), the first websocket bytes. Kid devices see prompts/captions only for their own results (the owner's rule) and other devices' batch jobs as "Another device's job". Switching a device to Kid mode clears its poster, 3D, editor-media and still caches.
- **LoRA:** no more "null" on Queue or the training banner; Build: Back works after a project, stuck "Making" resumes, round 2 waits for the final LoRA, Klein LoRA picks kept, builder pictures are square 1K with only the starting picture; Start now runs just that job; an interrupted training no longer blocks its name; network blips don't switch the model; Replace is refused during a ComfyUI-node training; Keep step copies both Wan halves before replacing.
- **Create:** seeds up to 2^50 (a locked big seed reproduces), Vary per picture no longer stops at 200, Cancel/Reuse/Edit clear stale reference pictures, Cancel unlocks a job ComfyUI lost, Qwen portrait shapes stay portrait, stepper/slider limits (Hunyuan3D Refine Full faces), decimals kept on imported presets, Back closes the aspect popup, info tips and Claude's batch sheet.
- **Files:** closing Details no longer closes Files, deleted folders/projects don't come back, the project delete confirm counts video edits, To date filter works, filters closed without Show apply visibly, folder delete ignores capitals, failing video previews aren't retried every load, Browse crumbs visible.
- **Editor:** "Save mine as a copy" failing keeps your edit, Back on the conflict sheet, one Back per sheet, frame shape menu on screen on phones, text-clip drag with a second finger, "Added to" length.
- **Server:** removed batch jobs never start, too-large uploads answer cleanly on Windows, a quick delete after saving leaves no Drive orphan, history PATCH can't retarget desktop files.
- **Nodes/tests:** Match to Input only limits real peaks, Pattern Tile keeps good tiles, Fix Pops handles very short clips, Seamless Model is repeatable per seed, the preset generator matches workflows/ai, Windows line endings, and the 31 stale browser tests fixed.

## Batch 42 (audit fixes)

26 fixes from a full bug hunt (code review plus a tablet run):

- **Form**: Batch, Seed, lock, dice, prompt, negative and resolution always change the real form (they used to change a stale copy after Edit-cancel, Claude try or the LoRA Build tab, so Run sent another batch/seed than shown). The dice no longer scrolls the page; the keyboard opening no longer jumps it; Android pull-to-refresh is off. Switching presets keeps your Batch. Reuse / Re-roll / Edit job restore the LoRAs and negative of that picture. The Strength slider drives only the main sampler. "Vary per picture" is no longer cut at 20. Presets without a seed (4x upscale, depth normal, PBR chord, PBR maps) allow only 1 per run.
- **Run**: a job that finishes before its confirmation arrives no longer leaves Run locked; Cancel also stops a job that just started on the PC.
- **Files and viewer**: edit projects show only on the Edit page; Files keeps its scroll position after delete/move; selection only acts on what is visible; Favorite reports failures; the viewer shows a thumbnail instead of the previous picture; the app opens from cache after 3 s when the PC is asleep.
- **Server**: a dropped websocket no longer crashes the app server; a client can no longer lift the output-folder delete limit; requests from other websites or foreign origins are refused (same-origin, curl and the APK are fine); history/folder/preset saving recovers after one failed write; oversize uploads say so; kid mode fails closed on odd picture names, long prompts and short prompt strings, and PIN guessing with new cookies is capped.
- **LoRA Build / Edit tab**: deleting a build leaves it; round 2 shows the final LoRA's state; more pictures in round 2 appear; leaving mid-run or retrying an upload no longer duplicates pictures; the Edit tab stops retrying on permanent errors and keeps a trim when a second finger lands; export picks the graph-file option from the ffmpeg version (`-/filter_complex` on 7+, the old option on 6).
- **Presets**: Hunyuan3D Direct3D Refine lists its models; Image to SVG is seen as saving; menu order has no ties.

## Batch 40 (big review batch)

- **Android Back:** every popup, sheet, menu and confirm goes through one layer stack (`app/js/ui/layers.js`: `openLayer(onBack)` pushes one history entry, `.release()` when you close it yourself). Back closes only the top layer; stale history after a reload is dropped; the Android shell asks the page first (`window.__appBack`) and needs a second Back to exit.
- **Kid mode:** /comfy paths with `%`, `//`, `\` or dot segments are refused for kid devices; kids keep Claude chat, LoRA training, Files deletes and the video editor (only the node view stays closed); the PIN lockout is per device with a growing delay; devices can be renamed.
- **Nodes opens faster:** the proxy compresses (brotli/gzip, cached by ETag) and sends cache headers for hashed assets; the hidden Nodes frame is warmed up on tablets (phones only on Wi-Fi without Data Saver).
- **LoRA training:** FLUX 3 Klein is a training choice (AI Toolkit `flux3`, needs Hugging Face access for the gated base repo unless the DiT is already in ComfyUI-Shared; the FLUX Kommunity license note shows in the Train tab); many Train-tab bugs fixed (double taps, redraws, deleted pictures, names like Turbo Fox now show in the library).
- **Video editor:** aspect picker like Create, pen hover no longer changes aspect, solid transport icons, undo/redo feedback, ruler ticks and faint grid, timeline starts at the left edge, scrub blends faded overlaps, export of 90+ clips (filter graph in a file; ffmpeg 6 also works since batch 42).
- **New presets:** ACE Music V1 Flash, Image to SVG (Unlimited SVG), Hunyuan3D 2.1 + Direct3D Refine; BiRefNet v2 for the 3D cut-out. Model files are listed in SETUP.md.

## Kid mode (content blocks for the kids' devices)

Kid mode is switched on **per device** (Settings > Kid mode), so the kids' tablet or phone is protected and your own devices stay unrestricted. The rules live on the PC (`server/kidsafe.js`), so they are the same on the phone, the tablet and the PC, and nothing on the device can skip them.

- **Parent PIN** (4 to 8 numbers, stored hashed in `data/kid-safe.json`). Set it once in Settings. Turning Kid mode **on** needs no PIN; turning it **off** does. 5 wrong PINs lock it for a minute. Forgot it: stop the app and delete both `data/kid-safe.json` and `data/kid-safe.json.bak` (deleting only the first brings the PIN back; the device list goes too).
- **Prompt check before rendering.** Every job a kid device queues (Run, batches, the node view) is checked: a word list first (instant), then Qwen 4 reads the prompt texts and blocks anything risqué: nudity, revealing clothes or underwear as the focus, sexy or suggestive poses, anything sexual. Violence, monsters and horror are allowed (the owner's choice). A blocked prompt shows a friendly message and nothing is queued. The same prompt is not asked twice in a day. If Qwen can't run (Ollama off), kid renders are blocked rather than unchecked. Qwen is unloaded after each answer; the first check after a while takes Qwen's load time (about 15 s, longer while ComfyUI holds a big model). The word list is editable in **Parent controls > Blocked words** (one word or phrase per line, `*` at the end = any ending; saved to `data/kid-safe-words.txt`, **Reset to default** brings the built-in list back).
- **Safety negative prompt.** `nsfw, nude, naked, ... lingerie, underwear, bikini, cleavage, revealing clothes` is added to the negative prompt of every preset that has one (presets without a negative, like Flux / Z-Image at CFG 1, rely on the other checks).
- **Picture check after rendering.** A small classifier (Falconsai/nsfw_image_detection, on the CPU in ComfyUI's own Python, `server/nsfw_check.py`, about 0.15 s a picture; videos: 8 frames via ffmpeg) checks every picture and video a kid device opens, including older ones in Files. Anything that scores 0.3 or more shows a "Hidden by Kid mode" card instead (a video is hidden only when at least 2 of its 8 frames score 0.5 or more). Kid jobs are also checked the moment they finish: flagged files are deleted from ComfyUI's output folder and are never filed to Drive. If the check can't run, kid devices see the card rather than an unchecked picture.
- **Closed on kid devices:** the node view (ComfyUI's own page, Manager and downloads) and Claude's settings and key.
- **Parent controls** (Settings > Kid mode > Parent controls, PIN): every device with its own switch, **New devices start in Kid mode** (turn it on once your own devices are listed, so clearing the app's data on a kid device doesn't get around it), the **Blocked** log (`data/kid-safe-log.jsonl`: what was blocked, on which device, why), **Blocked words**, and Change PIN.
- How a device is known: a long-lived cookie (`cdev`) the server gives each browser / app the first time it opens the app. The proxy strips it before ComfyUI.

## Fast thumbnails (posters)

Every tile in Files and *This session* is a small **poster the PC makes once**, so Files is fast the first time too, not only after the phone has cached something (`server/posters.js`). As soon as a result is recorded in History, ffmpeg makes:

- a tile poster, WebP, shorter side 360 px: the picture; a video's frame from a quarter of the way in (ffmpeg's `thumbnail` filter picks the most typical of 30 frames there, so fade-ins never give a black tile); an audio **waveform**; a 3D model's still (rendered once on a phone, or the tagger's still of it);
- for videos, a 1280 px frame: the **video player shows it** until the video plays, instead of the browser's grey play icon;
- a 24 px blur that comes with the History list and fills the tile at once while its poster loads.

The first start after updating makes posters for everything already in History (about 20 s for 60 files on the 5080 PC); after that only new results. Posters live in `data/posters/` (never in ComfyUI's folders); a file that left ComfyUI's output folder gets its poster from its Drive copy, and posters of results no longer in History are removed. They are served by `GET /api/poster` with the job's id in the URL, so the phone keeps them for good (the service worker's own `posters-v1` cache; never on a Kid mode device, which gets the same picture check as `/view`). Tiles load as they come near the screen.

Measured on a phone-sized screen over a throttled link (20 Mbit/s, 60 ms; `node scripts/measure-thumbs.js`), empty cache, 55 tiles: before, the first screen of pictures took 0.6 s but video and 3D tiles filled one at a time (the phone downloaded each whole video or model: 35 MB, 133 s until the last one); now every tile shows its picture as it scrolls into view, the first screen in 0.45 s, 0.9 MB in all.

Without ffmpeg (or before a poster exists) a picture falls back to ComfyUI's own preview and a video or 3D tile to the old way below.

## Fast 3D (light copies)

3D results (Pixal3D, TRELLIS.2, Hunyuan3D) are 15 to 50 MB, about half raw vertex data and half PNG textures, so the 3D viewer used to wait seconds for the download every time. Now the PC makes a **light copy of every GLB once**, as soon as it is recorded (`server/model-lite.js`, with glTF-Transform and meshoptimizer):

- the same mesh with **every vertex and triangle kept** (no simplifying), stored with meshopt compression and quantized positions (`EXT_meshopt_compression` + `KHR_mesh_quantization`, invisible on screen);
- its textures as WebP, longest side at most 2048 px (ffmpeg);
- kept gzipped in `data/model-lite/` (never in ComfyUI's folders); copies of results no longer in History are removed.

Usually 5 to 7 times smaller: the Pixal3D rocket 15.3 MB → 3.4 MB sent, a TRELLIS.2 axe 47 MB → 5.2 MB. It takes 1 to 2 s per model on the 5080 PC. The phone loads it from `GET /api/model` (three.js reads it with the vendored meshopt decoder, `app/vendor/meshopt/`) and keeps it for good (service worker cache `models-v1`, the newest 40); if a copy can't be made it gets the original from `/view` as before. three.js itself is now sent gzipped (2 MB → 0.4 MB), kept by the phone after the first time, and loaded in the background as soon as Files shows a 3D tile.

Measured on a phone-sized screen over a 40 Mbit/s link with an empty cache: opening the rocket took 3.9 s before and 0.9 s now; opening it again takes about 0.2 s.

## Swipe through everything in Files

In Files you can swipe left and right through **every** result in a folder, not only its pictures: pictures, then its videos, audio, 3D models and other files, in the order of the tiles. Swiping past the last picture opens the first video (or audio, 3D ...) in its own player, and swiping back from it returns to the pictures. Every player also has **‹ ›** buttons at its sides and takes the ← → keys. In the 3D viewer a drag on the model still turns it, so there you swipe below the model (on the Shaded / Wireframe bar) or use ‹ ›. Back always goes straight back to Files (`app/js/ui/swipe-nav.js`, `browse()` in `main.js`).

## Video thumbnails (batch 36)

Video tiles (Files and *This session*) show a real frame from inside the clip, not the first frame (often black on a fade-in): `videoStill` in `app/js/ui/model-thumbs.js` tries 25 / 50 / 10 / 75 / 90 % of the clip and keeps the first frame that is not dark, else the brightest. Stills go through the same lazy one-at-a-time queue and IndexedDB cache as the 3D stills, so older videos get theirs the first time they are seen. Until then an image-to-video tile shows its source picture, else a play-icon placeholder, never a black tile.

## GPU & memory profiles (RTX 5080, 16 GB)

The PC has an **RTX 5080 (16 GB)**, so the app picks the *large* profile. The *small* column is kept for cards under 12 GB (the presets were first tuned on an RTX 2080 Ti, 11 GB). Time estimates in the app (LoRA training) are for the 5080.


The app reads the GPU's name, total and free VRAM (`nvidia-smi`, falling back to ComfyUI `/system_stats`) and system RAM at startup and on refresh, and picks a profile from **total VRAM**. All numbers are in `config/memory-profiles.json` (edits apply without a restart).

| | small (< 12 GB, RTX 2080 Ti 11 GB) | large (16 GB+, RTX 5080 16 GB) |
|---|---|---|
| Before every ComfyUI queue | unload Ollama's model (Qwen; `keep_alive: 0`, checked with `/api/ps`) | keep it, unless free VRAM - headroom < the workflow's `workflowVramNeedMB` (batch 36: Qwen already unloads after every answer, so it is rarely loaded) |
| Out-of-memory fallback | ComfyUI `/free` {unload_models, free_memory}, retry once | ComfyUI `/free` {free_memory}, retry once |

- **RAM (96 GB) is spill and cache room.** `/api/memory` reports a badge "slower, runs partly in RAM (N% on GPU)" when a loaded Ollama model's `/api/ps size_vram < size`.
- There is no override any more: the profile always follows the detected VRAM (an old `data/memory-profile.json`, `"profile"` in the config file and `MEMORY_PROFILE` are ignored).
- The app never closes or restarts ComfyUI; `/free` is an API call.
- **RTX 5080**: installed; auto-detect needs no change. ComfyUI's bundled PyTorch supports it: torch 2.10.0+cu130, arch list sm_75 … sm_120 (checked 2026-11-21).

## Adding workflows

1. Build the graph in ComfyUI. You can do this on the PC, or on the phone in the **node view** (three-lines menu › Nodes).
2. Use **Workflow > Export (API)**. Only API format can be queued. The normal "Save" writes UI format, and the app rejects that with a message.
3. Save the file into `comfy-concept-app/workflows/`. The server watches the folder, so open apps refresh their dropdown on their own.
   (ComfyUI's own "Save" stores files in its user folder, not here. That is why Export is the route.)

The dropdown label comes from the filename: `my-cool-graph.json` becomes "My cool graph".

### How controls are detected (and the `#tags`)

The app reads the graph and finds these controls itself:
- **Prompt and negative**: it traces backwards from every sampler or guider's `positive` and `negative` inputs to the text-encoder nodes. The trace passes through ReferenceLatent, FluxGuidance and so on. A negative that goes through `ConditioningZeroOut` counts as "no negative".
- **Seed**: any `seed` or `noise_seed` input (KSampler, RandomNoise, ...).
- **Steps**: any `steps` input.
- **Size and batch**: literal `width`/`height`/`batch_size` on latent or scheduler nodes (EmptyLatentImage, EmptyFlux2LatentImage, Flux2Scheduler...). If width or height is *wired* from another node (for example GetImageSize), the aspect control is hidden.
- **Reference slots**: every `LoadImage` node.
- **Strength**: a `denoise` input, but only in graphs that have an image slot.

If an input is wired to a primitive node (PrimitiveInt, PrimitiveString...), the value is edited at that source node.

To override or extend detection, put a tag in a node's **title** in ComfyUI. A tag replaces auto-detection for its kind.

| tag | effect |
|---|---|
| `#prompt` | this node's text is the prompt |
| `#negative` | this node's text is the negative prompt |
| `#seed` | this node's seed/noise_seed/value is the seed |
| `#image` | this node's `image` is a reference slot |
| `#strength` | this node's denoise/strength/value is the strength slider |
| `#width` `#height` | size targets (the aspect buttons drive them) |
| `#steps` | steps field (under "More settings") |
| `#expose` | every literal input on the node becomes a generic field under "More settings" |

For a tagged node, the app tries the usual input names first, then the node's first input of the right type. A graph with nothing detectable is still listed, with a message, and runs exactly as saved.

## How it works (the ComfyUI API flow)

The full step-by-step explanation is in the comments at the top of `app/js/comfy-client.js`. In short:
1. The browser opens `wss://.../comfy/ws?clientId=<id>`.
2. It sends `POST /comfy/prompt {prompt: <API graph with your values injected>, client_id}` and gets back a `prompt_id`.
3. Websocket messages report progress for that `prompt_id`: `execution_start`, `executing {node}`, `progress {value,max}`, `executed {output.images}`, and `executing {node:null}` (meaning done).
4. Each image is shown with `GET /comfy/view?filename&subfolder&type=output`. Thumbnails are the PC's premade posters (`GET /api/poster`, see Fast thumbnails), or `&preview=webp;70` when there is none.
5. If websocket messages were missed (for example the phone slept), `GET /comfy/history/<prompt_id>` returns the outputs. The server also fills in history entries this way.

| file | what it is |
|---|---|
| `server/index.js` | routes; `/api/*`, `/share`, static files, proxy |
| `server/proxy.js` | HTTP and websocket reverse proxy, Origin rewrite |
| `server/workflows.js` | the `workflows/` folder: list, watch, import |
| `server/history.js` | `data/history.json` (metadata only, sessions) |
| `server/json-store.js` | safe reading and writing of the lists in `data/`, with a daily `.bak` (batch 55) |
| `server/share.js` | Android share target -> `/upload/image` -> redirect |
| `app/js/lib/workflow-detect.js` | control detection (shared by server and browser) |
| `app/js/lib/workflow-inject.js` | writes your values into a copy of the graph |
| `app/js/comfy-client.js` | ComfyUI API: websocket, prompt, upload, cancel |
| `app/js/job-queue.js` | a batch of N jobs and their live state |
| `app/js/ui/*.js` | prompt panel, reference slots, thumbnails, viewer, history |
| `app/sw.js` | service worker (caches the app shell only) |
| `workflows/*.json` | presets |
| `scripts/write-presets.py` | generator for the two original presets (test fixtures now) |

History stores only metadata: prompt, seed, preset, size, favourite, and the image's filename/subfolder/type. **Image files stay in ComfyUI's output folder.** Deleting `data/history.json` deletes no images, and since batch 55 the app then loads the copy in `data/history.json.bak`: to start with an empty History, stop the app and delete both files (the same goes for the other lists in `data/`).

## AI Workflow presets (3D / Image / Video / Audio)

`workflows/ai/<id>.json` holds one preset for each entry of ComfyUI's *AI Workflow* menu and the app's own additions (49 presets, incl. **VoxCPM2** text-to-speech; batch 33: Chatterbox and VibeVoice are retired). Each file is `{ "preset": manifest, "workflow": API graph }`, and the picker lists it as `ai:<id>`. The manifest sets the group, label, output (image / video / audio / 3d), the size range, the clamped params (`min`/`max`/`default`; enums are filtered to the files that are installed), video input slots, a VRAM estimate and the model files.

- **Availability is computed live, never hard-coded.** The server reads ComfyUI's `/object_info` (node classes and combo lists) and `/models/<folder>`, and caches them for 60 s (`/api/workflows?fresh=1` re-reads them). VibeVoice's files are not listed by `/models/tts`, so they are checked on disk through `/internal/folder_paths`, and only when ComfyUI runs on this PC. A missing node or model file makes the preset **unavailable**, with the reason. Wan 2.2 5B and ACE-Step 1.5 show **needs download** until their models are installed. The app never downloads anything.
- **VRAM fit.** usable = GPU total - 1.2 GB for the desktop. A preset estimated at up to 85% of usable is ok; up to 100% is **tight**; up to usable + (free RAM - 8 GB) is **slow · RAM offload**; anything more is unavailable.
- **Memory profiles.** On the small profile (11 GB), Qwen (Ollama) is unloaded before every job. ComfyUI is also asked to `/free` its cached models when you switch to a different workflow and the free VRAM is below what that workflow needs (`freeComfyBeforeQueue: "on-switch"` in `config/memory-profiles.json`). The large profile never does this.
- Every value is clamped before queueing, and a message lists what changed. All outputs go under `output/concept-app/`. Video, audio and 3D results are download tiles ("Video ↓", "Audio ↓", "3D ↓").
- **Batch 26, for 16 GB cards (RTX 5080):** Video › *Wan 2.2 14B Text to Video* and *Image to Video* (high + low noise fp8 models; one **Lightning** switch, on by default: 4 steps, about a minute for 5 s), Image Edit › *FLUX.1 Kontext*, Text to Image › *FLUX.2 Dev* (32B fp8, most of it runs from system RAM; **Turbo** on by default: 8 steps), Video › *SeedVR2 7B Video Upscale* (the int8 file: the 7B fp8 file gave black video with ComfyUI `--fast`), and Video › *HunyuanVideo 1.5 Text to Video* and *Image to Video* (480p, with an **Upscale** setting: Off / 720p / 1080p through its own super-resolution models). Times measured on the 5080 are in each preset's `vram.measuredTime`.
- **Batch 29, only the best preset per job:** FLUX.1 Dev, FLUX.1 Schnell, FLUX.2 Klein 4B (text to image, edit, inpaint), Qwen Image Edit 2509, Wan 2.2 5B, SeedVR2 3B and Real-ESRGAN video were taken out (their model files deleted, except Wan 2.2 5B, which VFX Flipbook Sheet uses). The preset files are kept in `workflows/retired` (see its README); old picks, history and Share map to the successor (`app/js/lib/legacy-presets.js`). Upgrades: TRELLIS.2 runs its full bf16 model (int8 stays the fallback on small GPUs, `manifest.gguf.classType`), ACE-Step 1.5 XL SFT replaces the turbo model, VibeVoice 7B is the default voice model. HunyuanVideo 1.5 at native 720p was tested and left out: about 17 minutes per 5-second clip, against about 8 for 480p plus its own 720p upscale.
- **Batch 33:** Video › **LTX-2.5** *Text to Video* and *Image to Video* (distilled GGUF, two stages: half size then a 2x latent upscale; makes the sound with the video; **Frames** 25-241, **FPS** 24/25). Image › **FLUX 3 Klein** *Text to Image* and *Image Edit* (Q8 GGUF; edit takes one or two pictures). Audio › **VoxCPM2** text to speech (48 kHz; describe a voice, or give a short sample to clone). Retired to `workflows/retired`: FLUX.2 Dev, FLUX.1 Kontext, VibeVoice and Chatterbox TTS (old picks map to FLUX 3 Klein and VoxCPM2). Chatterbox Voice Swap stays. *Voice from Prompt* now uses VoxCPM2 cloning. **Licenses:** FLUX 3 Klein is free for commercial use only under $5M yearly revenue; LTX-2.5 is free under $10M; VoxCPM2 is Apache 2.0. LTX vs Wan 2.2 / HunyuanVideo 1.5 is still to be compared before one is kept per job.
- **Batch 34:** **LTX-2.5** now runs the official int8 setup (from *LTX 2.5 Main.json*): the int8 22B distilled model (`UNETLoader`) and the int8 Gemma 4 text encoder, at **1280 x 704 (720p), 121 frames (5 s)** by default, still two stages (half size, then the 2x latent upscale). ComfyUI keeps most of the 37 GB of weights in system RAM and streams them to the GPU. Speed test on the 5080 (same prompt and seed, 5 s at 720p with sound): int8 **24 s** (36 s on a first run) vs the old Q4 GGUF **51 s** (72-78 s), and sharper, so the Q4 GGUF and the bf16 Gemma encoder are retired. The built-in Gemma 4 prompt enhancer of that workflow is left out (Ollama gemma3:12b stayed the only helper; Qwen 4 since batch 36). Two new LTX-2.5 modes, built on the LTX-2.5 keyframe nodes (not the old 2.3 workflow): **First + Last Frame** (Video › Image to Video; `LTXVAddGuide` on frame 0 and the last frame at both stages, `LTXVCropGuides` after each; about 30 s) and **Extend Video** (new Video › **Extend** section; the last 17 frames of your clip guide the start of the new part, which is then added after the clip, sound included; **New part** 49-241 frames; FPS follows the clip; about 40 s). Image › **Z-Image Turbo** gets **Refine + upscale** (off by default; from *Z-Image_wRefine_Upscale.json*): a second pass at 1.5x (denoise 0.3, *Refine strength*) and a 2x tiled upscale with Ultimate SD Upscale (denoise 0.2, *Upscale strength*, RealESRGAN x4plus, 1024 px tiles), so 1024 x 1024 comes out 3072 x 3072 in about 50 s. The option is a fixed switch (`pruneSwitches`), so with it off the graph is exactly as before.
- **Batch 38 (workflow verification fixes):** Make Seamless, Photo to Texture, Grunge Map, PBR Maps, Depth + Normal, Flipbook and Concept Looks reworked (see the table below). **FLUX.1 Fill** outpaint repaints a soft band across each join (no seam). **PBR Maps (CHORD)** normal flipped the right way for Unreal; **Pixal3D / TRELLIS.2** results get their own file names. One image upscaler (**Output size** 2x / 4x / 1K / 2K / 4K) replaces 4x Model and Upscale Texture. Sound: **ACE-Step 1.5 XL** makes the song longer when the lyrics need it (sung letters / 8 + 20 s, up to 240 s) and fades out; **Stable Audio 3 SFX** peaks at -1 dB with a fade out and has **Takes**; **Chatterbox Voice Swap** and **Change My Voice** no longer return a stale result (the Chatterbox node cached by recording length only; *Unique Length* changes that key), with likeness 1.0 and 48 kHz output; **VoxCPM2** defaults to "warm female voice" (an empty description gave a random, sometimes childlike or whispered voice) at an even level. **LTX-2.5** Image to Video, First + Last Frame and Video Control: the sound is levelled (it is basic, little above 9 kHz, from the model's audio decoder), and Video Control can pick 16:9 (1408 x 768). Removed: Voice from Prompt, Sound FX from Prompt, the MoGe and ACE-Step turbo menu entries, Qwen-Image in Concept Looks. New add-on nodes: *Finish Audio*, *Match to Input*, *Unique Length*; changed: *Pattern Tile*, *Split Stems*, *Smooth Edit Seams* paste. **Restart ComfyUI after updating the add-on.**
- **Batch 39 (tested fixes, picked by ear):** **ACE-Step 1.5 XL** runs at CFG 3 (was 7) and 60 steps (was 50): clear vocals instead of tinny ones (a whole-mix EQ and a vocal-only EQ both lost by ear). **Split into Stems** takes vocals and instrumental from **MelBand RoFormer** (TTS Audio Suite *Noise or Vocal Removal*, fp16): about 20 dB less singer left in the instrumental than Demucs; Demucs still makes drums, bass and other. **LTX-2.5** sound (all five presets) gets a treble shelf, +8 dB from 10 kHz (*Treble Shelf*, the same filter as ffmpeg `treble=g=8:f=10000:t=s:w=0.7`): the model rolls speech off above 9 kHz; an exciter and a Stable Audio redraw lost. Extend brightens only the new part, so it matches an earlier LTX clip. **VoxCPM2**: the Voice description tip asks for one full sentence (who, voice texture, pace, mood); a terse word list was followed weakly and could come out whispered. **Photo to Texture**: optional **Corners** under the photo (drag four dots onto a rectangle on the surface) straighten an angled shot before the edit (*Perspective Correct*), and *Deskew* always levels the lines after it; tested on an angled brick shot: rows level within about 0.5 degrees (the edit alone left up to 9 degrees and a fan). New add-on file `straighten.py` and node *Treble Shelf*; *Split Stems* takes optional vocals and instrumental. **Restart ComfyUI after updating the add-on.**
- **Retired presets out of ComfyUI's menu too:** the right-click *AI Models* menu still listed the batch 29 presets (their UI files in `comfyui/ComfyUI-AIWorkflowMenu`), so opening one showed a missing-model warning. Those 8 files are deleted; `scripts/sync-comfy-menu.mjs` drops a pack entry whose file is gone, and `--install` deletes workflow files the repo no longer has from the installed copy.
- **LoRAs (batch 29):** presets with `manifest.lora` ({ family, nodes }) show **+ LoRA** under the prompt. The sheet lists the LoRAs in ComfyUI's models/loras made for that model (by folder for your own, by name otherwise), any number, a strength each; they are chained right after the model loader (`app/js/lib/loras.js` injectLoras; Wan 2.2 14B gets them on both models). Picks are kept per model on the device and saved with each result (Reuse brings them back).
- **Train a LoRA (batch 29):** *+ LoRA › Train new*: 15-30 pictures, a name, Character / object or Style. The pictures (scaled to 512) go to ComfyUI's input/concept-train/<name>/, Qwen writes a caption for each (`/api/qwen/caption`, editable; Gemma until batch 36), and ComfyUI's own training nodes train it on Z-Image Turbo at 512 px (`trainingGraph`). It is slow on a 16 GB card: about 25 s per step (measured; Z-Image does not fit whole while it trains), 600-1200 steps, so 4-8 hours: an overnight job. The LoRA is saved to output/loras/concept/zimage/, which ComfyUI lists with its LoRAs, so it appears in the picker. FLUX.2 Dev is too big to train on a 16 GB card.
- **Train a LoRA with AI Toolkit (batch 30):** when `aiToolkitDir` points at an AI Toolkit install (SETUP.md section 11), the app server runs it instead (`server/trainer.js`; `POST /api/train`, `GET /api/train/status`, `POST /api/train/stop`). It frees ComfyUI and Qwen (Ollama) first, sets `MODELS_PATH` to ComfyUI's models folder so the model files are shared, and copies the result to output/loras/concept/<model>/. Measured on the RTX 5080: Z-Image Turbo 8-bit with the training adapter at 1024 px about 2.7 s per step (ComfyUI's node: 140 s); Wan 2.2 14B 4-bit on stills at 512 px about 3 s per step, its two models taking turns every 10 steps (every step: 4.5 s; 8-bit: 60 s); Qwen Image Edit 2511 about 195 s per step, so it is not offered. 1500-3000 steps (100 per picture). A Wan 2.2 LoRA is a pair (`<name>_high_noise` / `_low_noise`): the picker shows it once and each Wan model gets its half (`pairFor`). One training at a time; the Train screen picks up a running one. Tested on the PC: a Z-Image LoRA and a Wan 2.2 LoRA pair, each used in a ComfyUI run.
- **LoRA Manager (batch 31):** **LoRAs** in the three-lines menu (`app/js/ui/lora-manager.js`). *+ LoRA › Train new* opens its Train tab. Four tabs (Library / Build / Train / Queue):
  - **Library**: every LoRA ComfyUI lists (`GET /api/loras`): name, model (from the folder or name), trigger word, size, date; a Wan 2.2 pair once. What the app knows about a LoRA is saved when it is queued (`data/loras.json`: trigger, kind, settings, preview prompts, captions count); LoRAs from elsewhere show "unknown". Tap one for its details: settings, preview pictures in step order, checkpoints. Select several to **delete**: a Wan pair goes whole, with its checkpoints, its pictures in input/concept-train/<name>/ and data/training/<name>/ (the confirm says so; files in use are reported like Files does; `POST /api/loras/delete`). **Add** imports a .safetensors into output/loras/concept/<model>/ (`POST /api/loras/import`, checked to be a safetensors file).
  - **Train**: pictures (from the device with **+**, or several of the app's own results at once with **Comfy UI**, batch 32), name, kind, model, then Qwen's captions (batch 36: one style, *Caption all with Qwen*, a redo per caption); **Add to queue** or **Start now**. Train shows the batch 35 checklist for the kind and model picked. Each job has its own picture folder, so queued jobs never overwrite each other; a name used before is allowed only after a clear warning (`GET /api/loras/check`). **Advanced** (collapsed): steps, rank (alpha = rank), learning rate, resolution, caption dropout, checkpoint every N steps, preview every N steps. Defaults are what every LoRA was trained with so far; *Character* and *Style* fill in their own values. **Preview prompts** (editable; templates from the trigger word, e.g. "<trigger>, portrait", or written by Claude): AI Toolkit makes those pictures every N steps, copied to data/training/<name>/samples. The Train tab warns when previews add more than a tenth to the run.
  - **Queue** (`server/trainer.js`, `data/training/queue.json`): jobs run one after another and the queue survives a restart of the app server (a job that was training then is marked *interrupted*; its checkpoints so far are kept). Each job shows waiting / training (step and time left) / done / failed (the last lines of the log) / stopped / interrupted, with start, end and duration; reorder, remove, stop. **Start at** a time (e.g. tonight 11 PM; kept through restarts) or **Start now**. It waits while ComfyUI is making something. You can close the app: it trains on the PC.
  - **Checkpoints**: every N steps (default 250), up to 12 kept, copied as `<name>_step<N>` to output/loras/concept/<model>/, so they are in the LoRA picker to try. *Keep this one* makes a checkpoint the LoRA (its main name) and deletes the others (`POST /api/loras/keep`).
  - While a LoRA trains, a banner shows it on every screen, and **Run** says why it can't run now (training has the graphics card) with a button to the queue; scheduled batch jobs wait too.
  - **Build (batch 41)**: a fourth tab, *Library / Build / Train / Queue* (`app/js/ui/lora-builder.js`, pure logic in `app/js/lib/lora-build.js`, saved projects in `data/lora-builds/<id>.json` via `/api/lora-builds`, `server/lora-builds.js`). A guided way from one good picture to a training set: pick a type (Character, Style, Theme, Environment, Architecture, Mood / lighting, Hard-surface assets, Concept), add start pictures with **+** (Camera, Files on this device incl. Google Drive, Comfy UI), name it, then the app plans 15-30 new pictures (Character: angles with Camera Angles, poses / light / places with FLUX 3 Klein Edit) and the PC makes them one after the other through the normal queue. You keep or reject each (swipe or buttons, reject reasons), see what is missing, then **Hand off** fills the Train tab (nothing starts until you tap Train). A rough round is 500 steps; round 2 makes more pictures with the rough LoRA. Several builds can be in progress, one trains at a time; each shows a thin progress bar (blue = waiting for you, amber = the PC is working). Pictures are not made while a LoRA trains.
  - **Build, batch 54 (picture quality, tap to view, Files picker)**: *Type* is one dropdown (default Character; each option has its one-line hint, the chosen one's hint sits under it). **Clean start** background is always one neutral mid-grey (`GREY_BG` in `lib/lora-build.js`, also used in Claude edits of the clean start and the variety pictures); every clean start is checked before *Use this*: the four corners must be neutral grey (`lib/pic-check.js`), and Qwen answers whether the eyes are level, the same size and sharp and whether it is the same person (`POST /api/qwen/check`). A bad one is made again by itself (up to 2 more tries, stronger wording). *Zoom in on the face* shows the eyes big. **Claude edits** always start from the ORIGINAL once with all requests together (`planClaudeEdit({ root, instructions })`; clean start: `p.baseEdits`), so the skin no longer gets blotchier with every edit; *Undo the last change* drops the newest request. In the Claude panel the edited picture takes the **big top slot** with Before (the original) / After, swipe to compare, tap for full screen; the chat shows only a small line. In the **full-screen picture** a tap anywhere closes it (a finger may move up to about 24 px; a pinch or a drag while zoomed never closes). **Tap a picture** in Make (and the clean start, plan and Pick's big picture) to open the Files viewer (swipe through the set, pinch, thumbnails; no Reuse / Favorite / Delete); in Pick a swipe is still Keep / Reject and a plain tap opens it big. Keep / Reject no longer blinks: the next pictures are loaded ahead and the big picture shows its thumbnail first. **Turnaround**: always made from the clean start (a character build with none says *Use this clean start first*; *Use my original instead* is the only way to use the photo), every picture says *from: clean start / your picture*, has a "same person" line built from what Qwen sees on the clean start, and uses Camera Angles with 8-step Lightning, strength 0.8 and the new **Sharpen** option (RealESRGAN x4plus then back to about 1.5 MP). Each made picture is checked after the batch (eyes, the same person for the turnaround, crispness): a flagged one is rejected and made again once, a soft one is marked and sorted last in Pick; *Eyes look wrong* is a reject reason and three of them offer *Make a new clean start*. The **Expression** chip (on by default for characters) mixes an expression into the variety pictures and adds 4 head-and-shoulders face close-ups. **From Comfy UI** (starting pictures, reference slots) lists only what Files lists, grouped under project headings like Files (a heading folds its pictures); a file that is only on the disk is no longer offered, and a kid device sees only its own, picture-checked results. Camera Angles also got an optional keep-note box (the build fills it). Tests: `test/unit/batch54.test.js`, `test/browser/batch54-build.test.js`.
  - **Build, batch 57 (Turnaround + Turntable)**: a Character build now always makes a **Turnaround**: the 7 other views round the clean start (front right, right side, back right, back, back left, left side, front left) with Camera Angles, on the plain background, once, before the plan's other pictures. The Plan screen shows it as its own card and the number below counts only the other pictures; *New angle* now only gives those a different camera view. The turnaround pictures always go to training (they are the last ones cut). The clean start is a true front-on view, so every view (left ones too) is asked for natively and one-sided details such as a sleeve pocket stay on the right side. Camera Angles also has a *Mirror result* switch that flips a finished picture. In **Camera Angles**, *View from: Turntable* makes all 7 other views of any picture (a thing, a vehicle, a person) as a batch of 7 with the same height and distance. For an animal or an object the left side is made from the finished back view, because Camera Angles drew the right side again from the clean start (COMFY-615); it waits for the back view, and falls back to the clean start when there is none.
  - **Build, batch 56 (one-screen plan, face fix, big picture in the Claude panel)**: the Character **Plan** step is now one screen: the clean start shown big, one number (how many new pictures, 14 to start), chips for what can change (New angle, New pose, New place, New outfit, New light; each picture mixes the ticked ones, a quarter are Camera Angles shots when New angle is on) and a box for your own ideas that are worked into the prompts. **Keep clothing** and **New outfit** are linked (turning Keep clothing off turns New outfit on). Keep markings is now off by default and only keeps markings already on the person (it used to invent scars and tattoos); the heading uses the class word. The prompts no longer freeze the face of the clean start: the head, eyes and expression follow the action (running looks where they run) and every picture gets its own camera view. Tapping **Pictures** in the step bar goes back to the clean start screen. In the **Claude panel** the picture on screen is shown big at the top (pinch to zoom, shrinks to about half while the keyboard is up, tap it for full screen and tap again to return, small numbered thumbnails pick between several); after an edit the new picture shows big in the chat with Before / After and swipe; on a tablet held sideways the panel sits beside the page instead of covering it.
  - **Build, batch 51 (Claude edits the picture on screen)**: the top-bar Claude button now sees the picture on screen in a build (the clean start candidate, the picture being picked in Pick / Gaps / Round 2) and has one tool there, `edit_build_picture { target, instruction }` (only on the `lora-build` screen; it queues nothing itself). The app queues one FLUX 3 Klein edit from that picture (`planClaudeEdit` in `lib/lora-build.js`: keep everything, change only the instruction; the variation stores its source picture in `src`) and the result comes back as a NEW picture: on the clean start step as the new candidate (the old one is rejected, *Use this* / *Make another* / *use my original* as before), in Pick as an extra picture labelled *Claude: ...* beside the original. No new buttons. Kid mode checks the instruction like any prompt.
  - **Build, batch 52 (progress + numbered steps)**: while the PC makes a picture its slot shows a spinner, the percent (from the queue's live progress; a sliding bar and no percent when it is not known, e.g. after a reload), the elapsed time and a bar along the bottom: the clean-start slot (*Making the clean version*) and every *Make* tile (small; a waiting one just says so). The clock ticks once a second without redrawing the screen (`liveTile` / `fillLive` in `ui/lora-builder.js`). The six steps are numbered circles joined by a line: done = blue check, now = blue with a ring, later = gray; finished steps stay tappable; on a phone the labels fold into *Step N of 6 · Name*. A job still waiting behind another PC job says *Waiting for the PC* (no spinner, no clock) and turns into *Making* when the queue item runs. A picture followed by the queue's events is also checked against ComfyUI's history by the 5 s poll once it has been going over 20 s, so a missed finish message no longer leaves it on *making* for ever (`syncHistory`). Tests: `test/browser/batch52-progress.test.js`.
  - **Build, batch 53 (small fixes)**: no first-letter boxes anywhere in LoRAs (the Build list shows the build's real picture or no box; the LoRA picker under the prompt has none). A starting picture is uploaded and saved the moment it is added (`uploadFiles` in `ui/lora-builder.js`; *Next* only waits for it), so the card's *N starting pictures*, its thumbnail and a later reopen are right; the Next button is freed even while the Name box has focus. The long-press menu's *Delete* is the same size as *Move to project*, red text and icon, no fill. Claude's `edit_build_picture` takes the user's whole request in one instruction (several changes in one Klein edit).
  - **Build, batch 50 (one look, tappable steps, build menu)**: the LoRA Build section has one button set (52 px, one radius and font; blue = main, grey = secondary, red = throw away, Keep is blue since batch 55); the main button of a step sits at the end of the step instead of floating over the pictures, and a disabled button is flat grey (no faded blue). The *Library / Build / Train / Queue* strip is hidden inside a build (the back arrow returns to the builds). The six step segments are tappable: tap a finished one to go back to it (nothing is thrown away); *Start over* on Plan/Make and Pick asks first and says what goes (it is refused while the PC is making pictures). Each build card has a **long-press menu** (right-click on a PC; the three-dots button it first had is gone): *Move to project* (the Files project sheet; the build is saved with `fproject` and the list groups builds under their project) and *Delete* (the old *Delete this build* links are gone). Android (APK 11): opening the app from the launcher icon after another app no longer shows a blank screen (a saved WebView state with no page is no longer treated as restored, and a blank page is reloaded on resume).
  - **Build, batch 49 (varied pictures + walkthrough)**: a Character build first makes a **clean start** (one FLUX 3 Klein edit of your first picture: the same person on a plain grey background, no props; you tap *Use this*, *Make another* or *Use my original instead*), and every other picture is made from it, so the room, props and clothes of the one starting picture no longer reach the whole set. The edit prompts keep only the face, hair and body (clothing is an opt-in *Keep clothing* chip; the old *Keep colours* chip is gone for characters) and each picture changes several things at once: pose + place + outfit (*Poses in new places*), a new **Outfits** group, and *Light in new places* (default 4 + 6 + 4 + 4 = 18). The clean start is a round-0 variation (`cat: 'base'`), outside the plan's counts; the project keeps `baseImg`. Every step has a *What happens here* card (open the first time, folded after, remembered in `localStorage` `lb-guide-seen`) and a *Next:* line, and every box has an ⓘ (`app/js/lib/lora-build-help.js`: what it is, an example, what happens if it is wrong; a browser test fails on a field without one). Tile labels on the Make grid wrap to two lines and the grid is 3 columns on phones.
  - **Klein training findings (batch 41)**: FLUX 3 Klein trains at about 3 s a step (loads in about 25 s, 10.5 GB), so 500 steps is about 26 min and 1500 about 82 min. Previews slow it about 3x, so they are off by default for Klein (the Train tab warns when switched on). A bare trigger like "pimbo" is read as a person's name: the default trigger is now a rare token (name + digit + x, e.g. `pimbo7x`) and the Train tab has a **Class word** ("robot") for characters; captions and the "Use it like" line read `<trigger> <class>, ...`. The tagger and Qwen stop while a LoRA trains (Ollama must not take the GPU); kid-mode checks wait for it.
  - **Claude chat is on-topic only (batch 41)**: for every user and device Claude answers only about making things in this app and politely declines anything else.
  - Without AI Toolkit the Train tab falls back to ComfyUI's own training node (one at a time, no queue), as in batch 29.
  - **Untested guesses (check on the PC):** the *Style* preset (rank 32, caption dropout 0.1; *Character* is the tested batch 30 setup: rank 16, learning rate 1e-4, dropout 0.05); checkpoints and previews every 250 steps; the preview time estimates (Z-Image Turbo about 4 s a picture at 8 steps, Wan 2.2 14B one frame at 20 steps about 45 s; not measured, and their VRAM use on top of training was not measured either); the step time at other resolutions (scaled by picture area from the measured 1024 / 512 times).
- **Qwen 2512 fix:** Text to Image › *Qwen 2512* runs the Q4_K_S GGUF (`qwen-image-2512-Q4_K_S.gguf`, 12.3 GB) on every GPU. On the RTX 5080 with ComfyUI 0.46.4 `--fast`, its fp8 file (`qwen_image_2512_fp8_e4m3fn.safetensors`) gave noise with the same prompt and seed, even with Lightning off. lightx2v's scaled fp8 file gave noise too. The Q5_K_M GGUF was clean but did not fit on the GPU: with the Lightning LoRA it ran about 110 s per step. The Q4_K_S loads fully: 4 steps in about 7 s, 15 s per picture with the model load. The ComfyUI menu's own Qwen 2512 graph runs the same GGUF, so the fp8 file is no longer used.

### Models and Workflows

Presets come in two kinds (manifest `kind`, default `model`):

- **Models** run one model as it comes. They are grouped by output: 3D / Image / Video / Audio.
- **Workflows** (`kind: "workflow"`, files `workflows/ai/wf-*.json`) are multi-step pipelines for a task, grouped by task: **Textures**, **Concept**, **VFX**. They come from the *Comfy UI Ideas* doc.

The picker has a **Models | Workflows** tab for each kind. It opens on the tab of the current preset. ComfyUI's canvas right-click menu has two matching entries, **AI Models** and **AI Workflows**.

| Workflow | What it does | Needs |
| --- | --- | --- |
| Textures › Remove Lighting | Removes baked-in shadows and highlights so a photo texture works as albedo. Uses the Qwen Image Edit 2511 graph with the PBR LoRA (on by default) and its albedo instruction. | as Qwen Edit 2511 |
| Textures › Make Seamless | Batch 38: **Method** is **Auto** (default) / Join / Pattern / AI redraw, all on *Pattern Tile* (`comfyui/ComfyUI-AIWorkflowMenu/pattern_tile.py`, no AI, about a second) except AI redraw. **Pattern** is for geometric repeats such as carpet, tiles or wallpaper: it finds the repeat across and down from the picture's colour channels (gray alone let wallpaper lock onto half a repeat), straightens rotation and lean (not perspective: shoot the surface straight on), and crops to whole repeats so the edges line up. **Join** (was Blend, the offset blend that doubled features such as mortar lines) crops a 12% band and joins the edges along the line where they match best (a minimum-error cut), so nothing shows twice; for concrete, gravel or plain fabric. **Auto** uses Pattern when there is a clear repeat and Join otherwise. **AI redraw** (batch 28): Z-Image redraws the whole texture through *Seamless Model (wrap-around)* and *VAE Decode (Seamless)* (`seamless.py`); only for clear structure such as tiles or planks. **Even out lighting** (on) and **Tiling** Both / Horizontal / Vertical. | Z-Image Turbo (AI redraw only), the app's ComfyUI add-on |
| Textures › Grunge Map | Z-Image Turbo draws the pattern tiling from the start (the wrap-around model and seamless decode, **Tiling** Both / Horizontal / Vertical), then grayscale (luma) and a contrast push. Batch 38: the prompt asks for evenly spread detail, and a wrap-around shader (*GLSL Shader*, core) flattens big light and dark patches, so no single shape stands out when it tiles. | Z-Image Turbo, the app's ComfyUI add-on |
| Textures › Photo to Texture | A phone photo of a surface in, a square tiling texture out. Batch 38: the edit works on a square centre crop (1 MP); Qwen Image Edit 2511 crops to the surface your notes name, straightens it and removes the lighting; **Even out lighting** (on) takes out what shadow is left; then it tiles the way Make Seamless does (*Pattern Tile*: whole repeats, or the cut join), is upscaled with a model and fitted to a square 1K / 2K / 4K. **Tiling** Off / Both / Horizontal / Vertical. The AI redraw is gone here. Batch 39: for a photo taken at an angle, mark **Corners** (four dots on a rectangle of the surface, `manifest.corners`, `ui/corner-editor.js`) and the photo is straightened first (*Perspective Correct (4 corners)*); after the edit *Deskew (level lines)* always levels the strongest lines (projection profiles, up to 12 degrees, empty corners cropped). | Qwen Edit 2511, an upscale model, the app's ComfyUI add-on |
| Textures › PBR Maps | Normal, height, roughness, AO and an Unreal RMA map (batch 32: R roughness, G metallic = 0, B AO; was ORM) from one texture. Classic image math with core nodes only, like Materialize or CrazyBump: height from the picture's own detail, normals from wrap-around slopes (so tiling stays tiling). Batch 38: **Raised parts are** Auto (default) / Lighter / Darker: Auto finds the gaps (mortar, grout, cracks: the thin minority tone, from a shader that measures the tone's skew) and sinks them; the normal map is normalised (unit length) by a shader. DirectX or OpenGL green. Instant, local, fine for client work. | nothing |
| Textures › PBR Maps (CHORD) | Ubisoft's CHORD: base colour, normal, height, roughness, metalness, plus AO and RMA (R roughness, G metallic, B AO). Batch 32: CHORD's grey maps go through *Grey Map to Image* (`texture_maps.py`) before AO and RMA. **Research-only license.** Install ComfyUI-Chord through ComfyUI Manager and put `chord_v1.safetensors` (Hugging Face, Ubisoft/ubisoft-laforge-chord, accept the terms) in `models/checkpoints`; until then the preset shows *missing node*. | ComfyUI-Chord |
| Textures › Depth + Normal | Depth and scene normals from a photo or concept art (MoGe-2, core nodes). Batch 38: the sky and other invalid areas are masked out (black), so they no longer come out blotchy or halo the edges against them. It shows the shape of a scene, not the fine detail of a flat texture (use PBR Maps for that). | MoGe-2 (installed) |
| Concept › Concept Looks | Batch 32: one preset (was five). Keeps the camera and layout of a Cinema 4D greybox, Redshift frame, depth pass or a photo of a person, and takes the look from the prompt. **Guide by**: Edges / Depth / Depth pass / Pose. **Model**: Z-Image Turbo (fast, default, Fun ControlNet) or FLUX.1 Dev (ControlNet Union Pro 2.0, non-commercial). Batch 38: Qwen-Image is gone (it ignored the guide in every mode); Follow layout is 1.0 for Z-Image Depth and Pose. Only the picked model's graph is queued (`manifest.pruneSwitches`: fixed switches are resolved and unused nodes dropped), and the Model picker lists only the models that are installed (`manifest.branches`, each checked on its own graph). | Z-Image Turbo + ControlNet; FLUX.1 Dev optional |
| Concept › Camera Angles | Batch 35: the same subject from another camera position. **View from** (8 sides), **Camera height** (Low / Eye level / Raised / High) and **Distance** (Close-up / Medium / Wide) build the LoRA's prompt (`<sks> [view] [height] [distance]`, two *String Concatenate* nodes); the prompt box is optional and says what must stay the same. Qwen Image Edit 2511 + fal's Multiple-Angles LoRA at 0.9 (**Effect strength**). | as Qwen Edit 2511 + the Multiple-Angles LoRA |
| Concept › Render to Photo | Batch 35: a Cinema 4D, Unreal or game render, or an illustration, redrawn as a realistic photograph with the same layout. Qwen Image Edit 2511 + lrzjason's Anything2Real 2601 A LoRA at 0.9; the prompt is wrapped as "change the picture 1 to realistic photograph, ..." (its model card's template) and can stay empty. | as Qwen Edit 2511 + the Anything2Real LoRA |
| VFX › VFX Flipbook Sheet | Wan 2.2 5B clip on black. Evenly spaced frames are tiled into a 4×4 / 6×6 / 8×8 sheet for particle materials. Batch 38: the background (often dark navy) is pulled to pure black by a shader that reads it from the frame edges. | Wan 2.2 5B |

Concept Looks with Guide by *Depth* estimates the depth from a normal render; *Depth pass* takes a depth pass as it is.

**Sound (batch 32):** *Voice from Prompt* (was Voice Line in Any Voice), *Sound FX from Prompt* (was Sound Effect Set; **Takes** 1 / 2 / 4 / 8, default 4) and the new **Change My Voice**: record a line, describe the voice you want; Qwen3-TTS 1.7B VoiceDesign (TTS Audio Suite *Voice Designer*) speaks a sample in that voice, then Chatterbox voice conversion turns your recording into it, so your timing, pacing and inflection stay. The VoiceDesign model downloads itself on first use. *Voice Line with Sound* is gone. Batch 33: *Voice from Prompt* speaks the line with VoxCPM2 straight in the target sample's voice (was Chatterbox TTS then voice conversion). Batch 38: *Voice from Prompt* is removed (VoxCPM2 with a voice sample does the same) and *Sound FX from Prompt* too (its **Takes** moved into Stable Audio 3 SFX).

**Music edits (batch 35)**, under Workflows › Sound, for fixing and changing a finished track. They run on nodes in the app's ComfyUI add-on (`comfyui/ComfyUI-AIWorkflowMenu/audio_tools.py`; restart ComfyUI after installing or updating it). Batch 38 adds *Finish Audio* (level without clipping, fades, sample rate), *Match to Input* and *Unique Length*:

| Workflow | What it does | Needs |
| --- | --- | --- |
| Fix Pops and Clicks | Finds short bursts that stand out from the music around them (second difference against the local level; a burst after which the bright sound carries on is a drum hit and is left alone) and rebuilds those milliseconds from both sides (LPC interpolation). Everything else stays bit for bit and the length is the same. **Only near** takes times (`1:23.4, 2:05`) to touch only those spots; **Sensitivity** 4 by default (no false hits on a test groove); **Longest pop** 20 ms. | nothing |
| Smooth Edit Seams | Rough cuts and length edits: a short **Window** (1.5 s) round each **Edit point** is redrawn by Stable Audio 3 Medium (audio-to-audio with a latent noise mask, **Redraw strength** 0.7), then only those windows go back into the original with **Crossfade**s, so the rest is untouched and the length is the same. With no times typed it looks for hard jumps in the wave, which misses soft edits: type the times of your cuts. Batch 38: each redrawn window is set to the level of the music around it (it came out up to 12 dB quieter), and a redraw that failed (near silence) keeps the original. A finder for smooth cuts by sound change was tried and found nothing on test splices, so it was not kept. | Stable Audio 3 Medium |
| Change Key and Tempo | **Key change** in semitones and **Tempo** in percent, each without the other (phase vocoder with phase locking, then resampling). Batch 38: left and right share one phase track (the stereo image is kept; it had collapsed), a shorter window and a phase reset at each attack keep drums sharp. | nothing |
| Split into Stems | Vocals, instrumental, drums, bass and other. Batch 39: vocals and instrumental come from MelBand RoFormer fp16 (TTS Audio Suite *Noise or Vocal Removal*; about 20 dB less singer in the instrumental), resampled back to the track's rate; drums, bass and other from torchaudio Hybrid Demucs (10 s chunks with crossfades, two passes half a second apart averaged). All five share one gain so none clips; saved in a stems folder. A little singer can stay in Other on dense mixes: use Instrumental for a clean backing track. | MelBand RoFormer fp16 (`models/tts/MELBAND`), Hybrid Demucs weights (download once) |
| Music Variation | Stable Audio 3 Medium redraws the track at the **Change** you set (0.5 by default), same length and timing, following your description. Chosen over ACE-Step 1.5 audio-to-audio because it keeps the timing. Batch 38: *Match to Input* lines the result up with the track (same sample rate, start, length and loudness). | Stable Audio 3 Medium |

**Retake a part of a song (COMFY-620)**: open a song made with ACE-Step 1.5 XL, then the player's menu › *Retake a part*. Mark the part (drag the two handles, or type From and To), change the lyrics if you want, choose 1 to 4 takes, and *Make*. Then switch between the original and the takes while they play (same moment in each) and *Keep* one: it is saved as a new song in the original's project, and the original is never changed. A kept song can be retaken again.
- Only for songs whose settings History has (style, lyrics, seed): other presets' songs and uploads do not show the row.
- How (`app/js/lib/retake.js`, screen `app/js/ui/retake.js`): the preset's own graph, but the sampler starts from the song with a mask over the part (*Retake Part: mask*), and *Retake Part: paste back* puts only the new part into the original (120 ms blend, one level taken from the music around it; a part that reaches the end keeps its new ending). The text step keeps the song's seed and length, and each take gets a new sampler seed: a new text seed sang the wrong lines. With changed lyrics the text step writes no plan of the song (`generate_audio_codes` off): the plan for other words puts the lines at other moments than the kept music, and the new line was not sung. Mark a few seconds around a changed line, so it has room.
- Takes are previews in ComfyUI's temp folder, so Files and Drive stay clean. The last retake is remembered on the device; the takes are gone once ComfyUI restarts. The kept song is an MP3 (V0) like every ACE-Step song, so keeping saves it as MP3 once more.

**Stable Audio 3 Music (batch 35):** two more model presets under Models › Audio › Music, the same graph as Stable Audio 3 SFX (8 steps, cfg 1, lcm): **Small** (`stable_audio_3_small_music.safetensors`, up to 2 minutes) and **Medium** (`stable_audio_3_medium.safetensors`, up to about 6 minutes). Instrumental only; ACE-Step 1.5 is for songs with vocals.

**More from batch 35:**

- **LoRA training checklist:** the Train tab shows what a good run needs for the kind and base model picked (how many pictures and what variety, how to caption, why that base model, the time it takes and that ComfyUI cannot generate while it trains), from `trainingChecklist()` in `app/js/lib/loras.js`. It warns when there are too few pictures, or when pictures are near copies of each other (an 8x8 average hash made in the browser, within 5 bits).
- **LTX-2.5 takes LoRAs:** all five LTX-2.5 presets have the LoRA button (family `ltx`, any file with *ltx* in its name). Lightricks' official *Dolly-In* camera LoRA (`ltx-2-19b-lora-camera-control-dolly-in.safetensors`, LTX-2 Community License) works on LTX-2.5: at strength 1 the camera pushes in until the face fills the frame, where the prompt alone stopped halfway. Describe where the move ends. The ReelBids Dolly-In LoRA was not used: no source page or license could be found.
- **LoRA update (after batch 37):**
  - **Remove Lighting + PBR LoRA** (Mike0021 *qwen-image-edit-2511-pbr-lora* v2, Apache 2.0), always on (batch 38: the off setting was removed, it wiped the picture flat), with its own instruction ("Turn this photo into its albedo map..."). Same-seed test on photos of brick, leather and rusty metal with hard light: the old prompt-only edit flattened leather and metal into smooth plain colour and redrew the bricks as a cartoon; with the LoRA the shadows, glare and hot spots go and the grain, cracks, stitching and rust stay. On a whole room it simplifies too much (it is made for surfaces). The file is saved by DiffSynth with key names ComfyUI ignores (it would load nothing, silently): `check-models --download` renames them (models.json `rekey`). Remove Lighting and Photo to Texture / Photo to 3D Model were regenerated, so they now have the 4-step / 8-step / Off Lightning choice of the Qwen Edit preset (batch 35 had not re-run the generator). Photo to Texture keeps its own edit (crop and straighten) without the LoRA.
  - **Video › Video to Video › LTX-2.5 Control** (new section): a new clip that moves like your video, with **Follow** Pose / Depth / Edges, on Lightricks' *LTX-2.3 IC-LoRA Union Control* (LTX-2 Community License, free under $10M). Made for 2.3; checked on LTX-2.5 with the same seed at strength 1 and 0: at 1 a dancer became a robot dancing the same moves in a new place, depth and edges kept the shapes and the camera move with a new look; at 0 it only copied the control picture. The control video guides stage 1 (half size); stage 2 refines on the base model. Sizes are multiples of 128 (the IC-LoRA reads the guide at half size). The **Cameraman** camera-copy IC-LoRA did not work on 2.5 (v1 copied the whole reference scene instead of only the camera move; v2 is research only), so it is not included: Depth copies a camera move, with the shapes.
  - **Turbo Flow DPO** for Z-Image (F16/z-image-turbo-flow-dpo, Apache 2.0) is installed as `zimage_flow_dpo_lighting.safetensors`, so the Z-Image LoRA picker lists it; use about 0.7. Same-seed test on 6 prompts x 2 seeds at 0, 0.7 and 1: deeper shadows, more contrast and warmer, more cinematic light, a little more detail; better on products, interiors and concept art, but faces and some scenes go too warm and dark, so it is not on by default.
- **Z-Image LoRA Lenovo UltraReal** (Civitai, commercial image use allowed) is installed as `zimage_lenovo_ultrareal.safetensors`, so the Z-Image LoRA picker lists it. It gives a candid, phone-photo look (trigger word `l3n0v0`; 0.7-1.0). *Realistic Snapshot* needs a Civitai login to download, so it was not compared. Save it with *zimage* in the name and without *turbo* (the picker hides names with *turbo* as speed-up helpers).
- **PBR Maps (CHORD)** checked on the PC: the model and node are installed and it saves all 7 maps in about 15 s.

**Qwen Lightning 4 / 8 step (batch 35):** Qwen Image Edit 2511 and Qwen 2512 have **Lightning: Off / 4-step / 8-step** (4-step stays the default). One setting picks the LoRA file and the switch together (manifest `set`); steps follow it (2-8, 4-12, or 20-50 with it off). On the RTX 5080 the 8-step LoRA gives a little more fine detail in about twice the time. The 2509 Lightning LoRA on 2511 was compared at the same seed and was not better, so it is not offered.

Batch 7 also adds two **model** presets under Models › Audio:

- **Stable Audio 3 SFX:** sound effects and ambiences up to 2 minutes. It needs `stable_audio_3_small_sfx.safetensors` in `models/checkpoints` and `t5gemma_b_b_ul2.safetensors` in `models/text_encoders` (Comfy-Org/stable-audio-3; Stability AI Community License).
- **Chatterbox Voice Swap:** record a line with the performance you want, then swap only the voice to match a short target clip. It uses ChatterboxVC, zero-shot, already installed. Only use voices you have permission to use.

### Import (batch 7)

The **+** in the prompt box (*Attach*; it was an Import button in the top bar) can:
- take a photo or record a video (through the system camera app);
- record audio in the app (the microphone; recorded dry, with no echo cancellation, noise suppression or auto gain);
- pick a photo, video or audio file from the device, paste a picture, or take one of your results from Files.

The file is uploaded to ComfyUI's input folder. **What next?** then lists only the presets that take that kind of file, and the one you pick gets the file in its slot. Audio slots also have their own **Record** button.

The Android app needs **versionCode 3** for live video and the microphone: video uses `ACTION_VIDEO_CAPTURE` (still no CAMERA permission), and `RECORD_AUDIO` is granted to the server's page only. The APK can be installed from `/download/comfy-ui.apk` on the server: copy the build to `app/download/` (git-ignored). The service worker leaves `/download/` alone. **versionCode 7** (batch 32): the reference image's **Gallery** button (was Pick) opens the phone's photo picker straight away, no camera and no file browser (`AndroidBridge.galleryNext()`, then `MediaStore.ACTION_PICK_IMAGES`); on a desktop browser it opens a file dialog that starts in Pictures. **versionCode 8** (batch 37): pickers "from this device" (Attach, Files on a reference image, Pick video, Prompt from a photo, LoRA training +) open the file picker with Google Drive, Downloads and the gallery and no Camera choice; audio pickers list audio files only; the reference image gets a **Files** button next to Gallery. **versionCode 9** (batch 40): Back closes popups first, press Back again to exit. **versionCode 11** (batch 50): no blank screen after opening from the launcher icon. **versionCode 10** (batch 43): native save/share/upload send the WebView's cookies (so Kid mode applies to them), video fullscreen, playback across editor cuts, LoRA sample links open over the app, Back after a share-in no longer reloads, same-named shared files are kept apart. **versionCode 6** builds the server address in from `android/local.properties` (`comfy.serverUrl`, git-ignored), so clearing the app's data no longer loses it.

ControlNet files go in `models/model_patches`, from alibaba-pai/Z-Image-Turbo-Fun-Controlnet-Union-2.1:
- `…-2.1-2602-8steps.safetensors`: full, 6.7 GB.
- `…-2.1-lite-2602-8steps.safetensors`: lite, 2 GB.

The full file plus Z-Image does not fit on an 11 GB card, so ComfyUI keeps the rest in system RAM.

Manifest extras used by workflows:
- `promptDefault`: a built-in instruction. It is shown as the prompt placeholder, and an empty prompt uses it.
- `promptFormat.template`: wraps what you type.
- `ComfyMathExpression` nodes: work out crop and mask sizes from the input picture, so any size works.

**ComfyUI menus and the Concept tab:** the add-on lives in the repo at `comfyui/ComfyUI-AIWorkflowMenu`. Besides the menus, it adds a **Concept** tab to ComfyUI's left sidebar (batch 22, `web/concept_sidebar.js`): the app's own page from `http://127.0.0.1:3100/?in=comfy` in a frame, without the node-view button since the real graph is beside it. Batch 34: there the app is always one column, however wide the panel is dragged: the controls and the Run bar fill the whole width and the results sit under them, as on the phone (no tablet two-column layout). After adding or changing a preset, rebuild its menus and install it:

```
node scripts/sync-comfy-menu.mjs --install "<ComfyUI>/custom_nodes"
```

Then reload the ComfyUI page; no restart is needed. Batch 33: the sync only writes files whose content changed and keeps each file's line endings (CRLF on Windows), so it no longer shows every menu file as changed in git. Model presets that came from one of the add-on's hand-laid-out UI files keep that file. Everything else opens from an API-format copy and is laid out automatically. A unit test fails if the committed menu manifest is out of date.

## Tests

```
npm install            # dev only: playwright-core + a bundled Chromium for Linux
npm test               # detection, injection, history, server, proxy HTTP+WS, share, memory profiles (node:test)
npm run test:browser   # drives the real UI in headless Chromium against the mocks (app, presets, memory)
npm run dev:mock       # app + fake ComfyUI, http://127.0.0.1:3100 (no GPU needed)
```
`test/mock-ollama.js` is a fake Ollama (tags, ps, generate for the tagger, keep_alive 0 unload; batch 36: Qwen's thinking jobs, told apart by their system text, and `exclude` for tests without Qwen). `test/mock-comfy.js` is a fake ComfyUI. It has the same endpoints and websocket messages as the real one, returns placeholder PNGs, and has the same Origin check. On Windows, the browser tests use your installed Chrome through playwright-core's `channel: 'chrome'`, or `CHROME_PATH`.

## Decisions

- **Default port 8188**, matching Comfy Desktop v0.46.1. If `COMFY_URL` is not set, the app also tries 8000 at startup. The app itself listens on **127.0.0.1:3100**.
- **No `--listen`**: ComfyUI stays on localhost and the app proxies to it.
- **Few runtime dependencies**: `@anthropic-ai/sdk` (Claude), `@gltf-transform/core`, `/extensions` and `/functions`, and `meshoptimizer` (light 3D copies). There is no Express and no `ws`: the websocket proxy splices raw sockets after the 101 upgrade, and multipart is parsed by a 60-line parser. The mock's websocket server is also hand-written. The dev dependencies are only for browser tests.
- **One detection module** (`workflow-detect.js`) is used by both the server and the browser, so the controls listed and the values injected always agree.
- **Batch = N separate ComfyUI jobs**, each with batch_size 1, so images arrive one at a time. **Random seeds**: each job gets a new one. **Locked seed**: job *i* uses seed+i, so job 1 reproduces the locked seed exactly.
- **Aspect**: portrait 2:3, square 1:1, landscape 3:2. The preset's pixel count is kept and sizes are rounded to multiples of 16 (1024² becomes 832x1248 / 1248x832). Width and height are written into *every* target. In Flux.2 that means EmptyFlux2LatentImage *and* Flux2Scheduler.
- **"From reference image" preset (retired in batch 1, now the test fixture `test/fixtures/workflows/basic-reference.json`)**: built from your klein_ref workflows. The pipeline is LoadImage -> ImageScaleToTotalPixels (1MP) -> VAEEncode -> ReferenceLatent on the positive and on the zeroed negative.
  - **Strength**: klein's sampler has no `denoise`, so strength is a `SplitSigmasDenoise` node. Its `low_sigmas` (output 1) feed SamplerCustomAdvanced, and the reference latent is the starting latent.
  - Strength 1.0 is a full re-generation that is still guided by ReferenceLatent; lower values stay closer to the reference. At 4 steps the effective steps are 1-4, so the slider moves in quarter steps.
  - Output size follows the reference image, so the aspect control is hidden for this preset.
- **Output subfolder**: SaveImage prefixes are rewritten to `concept-app/<name>`. You can change or disable this with `outputSubfolder`.
- **Sessions** are time-based (a new one after a 90-minute gap), so they don't depend on the device or the tab.
- **History is written by the browser**: an entry is created when a job is queued and its images are attached when it finishes. If the browser lost track of a job, the server fills it in from ComfyUI's `/history/<prompt_id>` on the next History load.
- **Extra endpoints beyond the spec**: `PATCH /api/history/:id` (favourite, images, status) and `GET /api/events` (Server-Sent Events; tells open apps when `workflows/` changed).
- **Imports never overwrite**: a name clash becomes `name-2.json`. UI-format files are rejected with an explanation.
- **Several LoadImage nodes** (as in klein_ref, which has three): each gets its own slot with Gallery, Files, Camera, Paste and From Comfy UI.
- **Node view** (was the *ComfyUI canvas* menu item, which left the app): `/comfy/` in a same-origin iframe under the top bar, created on the first toggle and never unloaded. Back returns to the normal view (one history entry, like the overlays). ComfyUI's own top bar inside it is not hidden: its selectors could not be checked from the dev VM and it holds the Workflow menu (Export (API)) and Queue; `app/comfy-tweaks.css` is where to hide it later.
- **Tablet layout** starts at a width of 820px.
- **Service worker**: network-first for the app shell, with the cache as the offline fallback. API calls, images and `/comfy` are never cached. Bump `VERSION` in `app/sw.js` after changing app files.
- **Live preview frames** (binary websocket messages) are ignored.

## History: first checks, November 2026 (RTX 2080 Ti)

The first version was checked on the PC on 2026-11-21 (Comfy Desktop 0.46.1, RTX 2080 Ti) with presets that have since been retired. All of this worked: the connection to ComfyUI, single runs and a batch of 20 (80 s), progress and swiping during a batch, Cancel queue, uploads, a repeated locked seed, webp thumbnails, the node view, dropping a file into `workflows/`, and the Tailscale address from the PC.

The node view needed one fix, which is still there: a custom-node extension (tts_audio_suite) loads `/scripts/*`, `/assets/*` and `/api/tts-audio-suite/*` from the server root, so the app forwards those to ComfyUI.

No result was written down for these, so they are still worth a try:

1. **Share**: with the web app installed on the phone, share a screenshot to "Comfy UI". It opens on *Qwen Image Edit 2511* with the screenshot in the slot.
2. **Two devices**: Files on the tablet shows what the phone made, and a favorite set on one shows on the other.
3. **Queueing from inside ComfyUI's own page** in the node view.
4. **Delete a locked file**: open a .glb from Files in the 3D viewer, go back and delete it. It is deleted, or the app says *File is in use (open in a viewer or another app), try again*, and the rest of the selection is deleted either way.
5. **Agent**: no Agent button and no red *Comfy Agent error* message in the node view (they are found by their text).

What to check after batch 55 is in its own section above.
