// main.js - wires the pieces together.
//
//  presets (server /api/workflows) --> PromptPanel shows matching controls
//  Generate: for i in 1..N: injectParams(preset, controls, values+seed_i)
//            --> JobQueue.submit --> ComfyClient POST /comfy/prompt
//  websocket events --> JobQueue updates items --> thumbs + viewer re-render
import { $, h, toast } from './ui/dom.js';
import * as api from './api.js';
import { ComfyClient } from './comfy-client.js';
import { JobQueue } from './job-queue.js';
import { injectParams } from './lib/workflow-inject.js';
import { viewUrl, inputViewUrl } from './comfy-client.js';
import { sizeFor } from './lib/aspect.js';
import { batchSeeds } from './lib/seed.js';
import { PromptPanel } from './ui/prompt-panel.js';
import { ReferenceSlots } from './ui/reference.js';
import { renderThumbs } from './ui/thumbs.js';
import { ModelThumbs } from './ui/model-thumbs.js';
import { Viewer } from './ui/viewer.js';
import { HistoryView, confirmDialog } from './ui/history-view.js';
import { setKeepAwake, setRunStatus, bridge as nativeBridge, has as hasNative, absoluteUrl } from './native.js';
import { clampPresetValues, applyPresetParams, formatPrompt, dropEmptyOptional } from './lib/presets.js';
import { detectControls } from './lib/workflow-detect.js';
import { WorkflowPicker } from './ui/workflow-picker.js';
import { resolvePresetId, remapReference, isLegacyPreset } from './lib/legacy-presets.js';
import { choosePreset, isUsable, isAiWorkflow } from './lib/preset-choice.js';
import { FileInputs } from './ui/file-inputs.js';
import { MaskSlot } from './ui/mask-editor.js';
import { fileKind } from './lib/outputs.js';
import { ModelViewer } from './ui/model-viewer.js';
import { AudioPlayer } from './ui/audio-player.js';
import { FileSheet } from './ui/file-sheet.js';
import { VideoPlayer } from './ui/video-player.js';
import { OutputPicker } from './ui/output-picker.js';
import { PresetChooser } from './ui/preset-chooser.js';
import { ImportSheet, presetsFor } from './ui/import-sheet.js';
import { afterBack, Overlay, overlayTop } from './ui/overlay.js';
import { DriveFolderSheet, rememberFolder, PHONE } from './ui/drive-folder.js';
import { RunLock, runProgress } from './lib/run-lock.js';
import { lockControls } from './ui/form-lock.js';
import { ConnectionBanner } from './lib/conn-banner.js';
import { infoFor } from './lib/setting-info.js';
import { NodeView } from './ui/node-view.js';
import { SavePresetSheet } from './ui/save-preset.js';
import { textEncoderOnCpu, tiledVaeDecode, hasVaeDecode, wantTiledDecode, isOom } from './lib/memory-options.js';
import { withUpscale, pickUpscaleModel, RESOLUTIONS } from './lib/resolution.js';
import { ProjectChip, ProjectSheet, loadProjects, projectLabel, getCurrentProject, getCurrentFolder } from './ui/projects.js';
import { PcCard } from './ui/pc-card.js';
import { BatchSheet, rowsOf } from './ui/batch-sheet.js';
import { ClaudeSheet, ChatSheet, VariationsSheet, downscale, downscaleBlob, claudeLogo } from './ui/claude.js';
import { VariationsSheet as GemmaVariationsSheet, ChangeSheet, gemmaIcon } from './ui/gemma.js';
import { LaunchOverlay } from './ui/comfy-launch.js';
import { ActionMenu } from './ui/action-menu.js';
import { speechSupport } from './lib/speech.js';
import { SettingsSheet, resetOnClose } from './ui/settings-sheet.js';
import { aspectLabel } from './lib/aspect.js';
import { LoraRow } from './ui/lora-picker.js';
import { injectLoras } from './lib/loras.js';
import { LoraManager } from './ui/lora-manager.js';

// Batch 22: shown in ComfyUI's left sidebar (the "Concept" tab of the ComfyUI add-on,
// comfyui/ComfyUI-AIWorkflowMenu/web/concept_sidebar.js, opens /?in=comfy). The URL is
// cleaned after start, so the frame remembers it for its own reloads. There the real
// node graph is right beside the app, so the node-view button is hidden.
if (new URLSearchParams(location.search).get('in') === 'comfy') sessionStorage.setItem('inComfy', '1');
const inComfy = sessionStorage.getItem('inComfy') === '1';
document.documentElement.classList.toggle('in-comfy', inComfy);

const comfy = new ComfyClient();
const queue = new JobQueue(comfy);
// Batch 17: "Reset to defaults when the app closes" (Settings). sessionStorage lives
// through reloads and switching apps but not through closing the app, so a fresh
// open (and only that) starts the form over on the default preset (Z-Image Turbo).
if (resetOnClose() && !sessionStorage.getItem('conceptAlive')) {
  localStorage.removeItem('conceptPanel.v1');
  localStorage.removeItem('preset');
}
try { sessionStorage.setItem('conceptAlive', '1'); } catch { /* private mode */ }
const panel = new PromptPanel();
// Batch 29: LoRAs (picker under the prompt). Batch 31: "Train new" opens the LoRA Manager's Train tab.
const loraRow = new LoraRow({ root: $('#lora-row'), onTrain: () => openLoras({ tab: 'train', family: loraRow.family }) });
const refs = new ReferenceSlots($('#refs'), comfy);
const fileInputs = new FileInputs($('#file-inputs'), comfy);
// Inpaint presets (manifest.mask): the painted mask for the picture in mask.image.
const maskSlot = new MaskSlot($('#mask-slot'), comfy);
const paintMask = () => { const m = current?.ok ? current.ai?.mask || null : null; maskSlot.render(m, m ? refs.values[m.image] : null); };
refs.onChange = paintMask;
{ const set = refs.set.bind(refs); refs.set = (node, ref) => { set(node, ref); paintMask(); }; }
let workflows = [];
let config = {};
let current = null;
// One run at a time (lib/run-lock.js): Run stays disabled until the run's jobs
// are all finished or cancelled; Cancel stays active; no preset switching.
const lock = new RunLock();
const isLocked = () => lock.locked() || queue.active.length > 0;
const busy = () => { toast('Running'); };
// Batch 11: the project chip (top of the form) and "Move to project".
const projectChip = new ProjectChip($('#project-row'));
const projectSheet = new ProjectSheet();
/** Move History entries (and what was made from them) to a project picked in the sheet. */
/** Batch 33: presets that render at a fraction of the size and upscale in the graph (LTX-2.5: half, then 2x). */
function graphSize(ai, size) {
  const k = ai?.size?.latentScale;
  if (!k || !size.width) return size;
  const m = Math.max(8, Math.round((ai.size.multiple || 64) * k));
  return { width: Math.round((size.width * k) / m) * m, height: Math.round((size.height * k) / m) * m };
}
async function moveToProject(ids, target) {
  if (!ids.length) return false;
  // batch 33: a drag-and-drop in Files already knows where to (target); otherwise ask
  const to = target || await projectSheet.pick({ title: `Move ${ids.length} ${ids.length === 1 ? 'item' : 'items'} to…`, move: true });
  if (to === undefined) return false;
  try {
    const r = await api.moveToProject(ids, to.project, to.folder); // batch 32: any folder inside the project
    await loadProjects().catch(() => {});
    const extra = r.ids.length - ids.length;
    toast(`Moved to ${projectLabel(to.project, to.folder)}${extra > 0 ? ` (+${extra} made from them)` : ''}`);
    projectChip.paint();
    return true;
  } catch (e) { toast(e.message, 6000); return false; }
}
// "Use as reference": which History entry a reference picture came from, so what
// is made from it lands in the same project (sent as meta.source).
const refSources = new Map(); // ref value ("subfolder/name.png") -> history id
// Node view (canvas button): ComfyUI's graph in an iframe under the top bar,
// kept alive between toggles. Batch 5: the workflow dropdown is hidden while it
// is shown, it opens the selected preset's graph, and it switches straight
// over to / from History (one or the other, never both).
const nodeView = new NodeView({
  button: $('#btn-canvas'), host: $('#node-view'),
  graph: () => (current?.ok && current.workflow ? { id: current.id, label: current.label, workflow: current.workflow } : null),
  beforeShow: async () => { if (historyView.on) await leaveHistory(); if (loraManager.on) loraManager.close(true); },
  onChange: () => { picker.close(); paintThumbs(); },
});
// Save as preset (node view): the canvas graph into a picker section.
const savePreset = new SavePresetSheet({
  getGraph: () => nodeView.currentGraph(),
  target: () => current,
  save: async ({ mode, id, name, group, subgroup, workflow }) => {
    const g = mode === 'update'
      ? await api.updateGraphPreset(id, { name, group, subgroup, workflow })
      : await api.saveGraphPreset({ name, group, subgroup, workflow, from: current?.id });
    // The canvas already shows this graph: no reload there; the form switches to the saved preset.
    nodeView.loadedId = g.id;
    await loadWorkflows(g.id, { remember: true });
    return g;
  },
});
$('#btn-save-graph').addEventListener('click', () => { if (isLocked()) return busy(); savePreset.open(); });

// ---- Batch 19: keep a workflow Claude built, after trying it ----------------------
// Every result made by a Claude workflow carries it (history: claudeGraph { key, name,
// graph }), so it can be saved as a preset later from the result's ⋮ (Make more), in
// the viewer and in Files. Right after its first run finishes, a bar above the results
// offers Save as preset / Discard. "Saved" = a preset saved from it (graph.from = key).
const claudeSaved = (key) => workflows.some((w) => w.graph?.from === key);
const claudeBarOff = new Set(); // keys whose bar was discarded (this app load)
const claudeRan = new Set();    // keys that finished a run
const saveClaudeGraph = new SavePresetSheet({
  getGraph: async () => saveClaudeGraph.cg.graph,
  target: () => ({ label: saveClaudeGraph.cg.name }),
  save: async ({ name, group, subgroup, workflow }) => {
    const cg = saveClaudeGraph.cg;
    const g = await api.saveGraphPreset({ name, group, subgroup, workflow, from: cg.key });
    // On the form it becomes the saved preset (same graph, now kept).
    await loadWorkflows(current?.id === cg.key ? g.id : current?.id, { remember: current?.id === cg.key });
    paintClaudeBar();
    return g;
  },
});
function saveClaudeWorkflow(cg) {
  if (!cg?.graph) return;
  if (claudeSaved(cg.key)) return toast('Already saved as a preset');
  saveClaudeGraph.cg = cg;
  saveClaudeGraph.open();
}
const claudeBar = h('div.cl-savebar', { hidden: true, dataset: { act: 'claude-savebar' } });
$('#results').prepend(claudeBar);
function paintClaudeBar() {
  const key = current?.oneOff ? current.id : null;
  const show = !!key && claudeRan.has(key) && !claudeBarOff.has(key) && !claudeSaved(key);
  claudeBar.hidden = !show;
  if (!show) return;
  claudeBar.replaceChildren(claudeLogo(20),
    h('span.cl-savebar-t', {}, "Claude's workflow", h('small', {}, 'Worked? Keep it as a preset.')),
    h('button.btn.cl-savebar-no', { type: 'button', dataset: { act: 'discard-claude' }, onclick: () => { claudeBarOff.add(key); paintClaudeBar(); } }, 'Discard'),
    h('button.btn.cl-savebar-go', { type: 'button', dataset: { act: 'save-claude' }, onclick: () => saveClaudeWorkflow(current?.claudeGraph) }, 'Save as preset'));
}
queue.addEventListener('change', (e) => {
  const it = e.detail;
  const key = it?.meta?.claudeGraph?.key;
  if (key && it.status === 'done' && !claudeRan.has(key)) { claudeRan.add(key); paintClaudeBar(); }
});
/** Close History without leaving a stale Back entry, so the node view can take its place. */
async function leaveHistory() {
  if (historyView.selecting) { historyView.endSelect(); await afterBack(); }
  historyView.close(true);
}

const viewer = new Viewer({
  onFavorite: (it) => (it.historyId ? api.patchHistory(it.historyId, { favorite: it.favorite }) : Promise.reject(new Error('not saved yet'))),
  onReuse: (it) => {
    if (isLocked()) return busy(); // Reuse rewrites the form: wait for the run to end
    // Batch 12: a job made in desktop ComfyUI: open its own workflow (kept by the server).
    if (String(it.meta?.workflow || '').startsWith('desktop:') && it.meta?.promptId) return openPcJob(it.meta.promptId, { follow: false });
    // Switch back to the preset that made it (if it still exists). Results made
    // with the retired Fast concept / From reference image presets map to the
    // Klein 4B presets (lib/legacy-presets.js; history.json is not rewritten).
    const wid = resolvePresetId(it.meta?.legacyWorkflow || it.meta?.workflow, workflows);
    if (wid && wid !== current?.id && workflows.some((w) => w.id === wid)) { if (isLocked()) return busy(); selectPreset(wid); }
    if (it.meta?.reference && typeof it.meta.reference === 'object') {
      const slots = current?.ok ? current.controls?.images || [] : [];
      // Old reference node ids (e.g. "10") point at the new preset's image slot.
      const refMap = slots.length ? remapReference(it.meta.reference, slots) : {};
      for (const [node, ref] of Object.entries(refMap)) refs.set(node, ref);
    }
    if (typeof it.meta?.mask === 'string' && current?.ai?.mask) { maskSlot.value = it.meta.mask; paintMask(); }
    panel.reuse(it.meta || {});
    if (Array.isArray(it.meta?.loras)) loraRow.picks = it.meta.loras; // batch 29
    toast(`Prompt + seed ${it.meta?.seed ?? ''} loaded`);
  },
  onUseAsReference: (it) => useAsReference(it.image, it.historyId),
  onMove: async (it) => { const ok = await moveToProject([it.historyId]); if (ok) historyDirty = true; return ok; },
  // Batch 10: one Save - the Drive folder sheet, with "Save to this phone instead".
  onSave: (it) => saveToDrive(it.image, 'image', { phone: () => viewer.save() }),
  labelOf: (id) => labelOf(id),
  // Batch 9: a tag under the picture -> History searched for it.
  // Batch 16: ⋮ Ask Claude about this (only while Use Claude is on). Batch 31: opens the one chat with this picture.
  onAskClaude: (it) => openChat({ screen: viewerScreen(it) }),
  claudeOn: () => claudeOn(),
  // Batch 23: Gemma rewrites this result's prompt from your notes (Make more → Change it…).
  onChangeIt: (it) => openChangeIt(it),
  gemmaOn: () => gemmaOn(),
  // Batch 19: a result of a Claude workflow that is not saved yet -> Save workflow as preset.
  claudeUnsaved: (it) => !!it?.meta?.claudeGraph?.graph && !claudeSaved(it.meta.claudeGraph.key),
  onSaveWorkflow: (it) => saveClaudeWorkflow(it.meta.claudeGraph),
  onTag: (tag) => { if (!historyView.on) $('#btn-history').click(); historyView.searchTag(tag); },
  // Trash in the viewer: this one picture, from the PC (History entries hold one picture each).
  onDelete: async (it) => {
    const r = await api.deleteHistory([it.historyId]);
    if (r.refused.length) { toast(`Not deleted: ${r.refused[0].reason}`, 8000); return false; }
    for (const q of queue.items) if (q.historyId === it.historyId) q.deleted = true;
    toast('Deleted');
    historyDirty = true;
    return true;
  },
});
let historyDirty = false;
viewer.onClose = () => { paintThumbs(); if (historyDirty && historyView.on) historyView.load(); historyDirty = false; };
// 3D tiles: preview stills rendered once (one shared offscreen renderer, lazy) and cached on this device.
const modelThumbs = new ModelThumbs();
// History (batch 5): a top bar toggle like the node view; the top bar stays put.
const historyView = new HistoryView((getItems, i) => viewer.open(getItems, i), (f, meta) => openFile(f, meta), {
  modelThumbs, host: $('#history-host'), button: $('#btn-history'),
  onChange: () => { picker.close(); paintThumbs(); },
  // Batch 9: model names for History search / filters / stats (old ids map to today's presets).
  labelOf: (id) => labelOf(id),
  // Batch 11: selection bar "Move to project".
  onMove: (ids, target) => moveToProject(ids, target),
  // Batch 31: no Claude button in the selection bar: the Claude button (bottom right) reads the selection.
});
$('#btn-history').addEventListener('click', () => {
  if (historyView.on) { historyView.close(); if (launchOverlay.state === 'hidden' && config && !config.comfyReachable) checkComfy(); return; }
  // Switching over from the node view (or the LoRA Manager): take over its Back entry instead of stacking a new one.
  const replace = nodeView.on || loraManager.on;
  if (nodeView.on) nodeView.hide(true);
  if (loraManager.on) loraManager.close(true);
  historyView.open({ replace });
});

// ---- Batch 31: the LoRA Manager (top bar toggle like Files) ---------------------------
const loraManager = new LoraManager({
  host: $('#lora-host'), button: $('#btn-lora'), toast: (m, ms) => toast(m, ms),
  onChange: () => { picker.close(); paintThumbs(); pollTraining(); },
  onLorasChanged: () => loraRow.setWorkflow(current),
  claudeOn: () => claudeOn(),
  // batch 32: training pictures from ComfyUI's results (several at once)
  fromComfy: (max, onPickMany) => outputPicker.open({ session: sessionImages, multi: true, max, onPickMany }),
});
/** Open the LoRA Manager (switching over from Files or the node view takes over their Back entry). */
async function openLoras(o = {}) {
  let replace = false;
  if (historyView.on) { await leaveHistory(); replace = true; }
  if (nodeView.on) { nodeView.hide(true); replace = true; }
  await loraManager.open({ ...o, replace });
}
$('#btn-lora').addEventListener('click', () => (loraManager.on ? loraManager.close() : openLoras()));

// The graphics card is shared: while a LoRA trains, a banner says so and Run explains
// why it waits instead of failing (ComfyUI would run out of memory next to AI Toolkit).
let training = null;
const trainBanner = $('#train-banner');
async function pollTraining() {
  try { training = await (await fetch('/api/train/status')).json(); } catch { training = null; }
  const t = training?.running ? training : null;
  trainBanner.hidden = !t;
  if (t) {
    const left = t.value > 5 && t.startedAt ? Math.round((Date.now() - t.startedAt) / t.value * (t.max - t.value) / 60000) : null;
    trainBanner.replaceChildren(h('i.i.i-lora-stack', { 'aria-hidden': 'true' }),
      h('span.tb-text', {}, h('b', {}, `Training "${t.name}" on the PC`), h('small', {}, `${t.value ? `Step ${t.value} of ${t.max}` : 'Loading the model'}${left !== null ? ` · about ${Math.max(1, left)} min left` : ''}. ComfyUI can't make pictures until it is done.`)),
      loraManager.on ? null : h('button.btn', { type: 'button', dataset: { act: 'open-queue' }, onclick: () => openLoras({ tab: 'queue' }) }, 'Queue'));
  }
  return training;
}
setInterval(() => { if (!document.hidden) pollTraining(); }, 20000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) pollTraining(); });
pollTraining();
/** Run while a LoRA trains: say why it cannot run now (true = blocked). */
// Uses the last poll (every 20 s, and on every return to the app) so Run starts at once;
// only when that poll said "training" is it checked again before saying no.
async function trainingBlocksRun() {
  if (!training?.running) return false;
  const t = await pollTraining();
  if (!t?.running) return false;
  if (await confirmDialog(`"${t.name}" is training on the PC (${t.value ? `step ${t.value} of ${t.max}` : 'loading'}), and it has the graphics card. Pictures can be made when it is done, or stop it in the LoRA queue.`, 'Open queue')) openLoras({ tab: 'queue' });
  return true;
}

// ---- non-image results: 3D viewer, audio player, file sheet ------------------
/** Model name for a preset id (old ids map to today's presets). */
function labelOf(id) { const w = workflows.find((x) => x.id === resolvePresetId(id, workflows)) || workflows.find((x) => x.id === id); if (w) return w.short || w.label; const s = String(id || ''); return s.startsWith('desktop:') ? `PC · ${s.slice(8)}` : s.replace(/^(ai|user|graph):/, ''); }
// Batch 10: the 3D / video / audio / file viewers' ⋮ menu: Save… (Drive or this phone) and Share.
const fileHooks = { onSave: (f) => saveToDrive(f, fileKind(f), { phone: () => downloadFile(f) }), onShare: (f) => shareFile(f) };
const modelViewer = new ModelViewer(fileHooks);
const audioPlayer = new AudioPlayer(fileHooks);
const videoPlayer = new VideoPlayer(fileHooks);
const fileSheet = new FileSheet(fileHooks);
/** Tap on a 3D / audio / video result (session strip or History). */
function openFile(f, meta = {}) {
  const k = fileKind(f);
  if (k === '3d' && /\.(glb|gltf)$/i.test(f.filename || '')) return modelViewer.open(f, meta);
  if (k === 'audio') return audioPlayer.open(f, meta);
  if (k === 'video' && /\.(mp4|webm|mov|mkv)$/i.test(f.filename || '')) return videoPlayer.open(f, meta);
  return fileSheet.open(f, meta);
}

// ---- batch 12: desktop ComfyUI on the phone, and batches ---------------------
/**
 * Open a PC job here: its workflow becomes a temporary preset ("From PC · model")
 * with the controls the app finds in it, filled in with what the PC used, so it
 * can be changed and run again from the phone (the canvas button shows the whole
 * workflow). follow: also show the running job in This session until it is done.
 */
async function openPcJob(promptId, { follow = true } = {}) {
  if (isLocked()) return busy();
  let j;
  try { j = await api.getPcJob(promptId); } catch (e) { toast(e.message, 6000); return; }
  const controls = detectControls(j.graph);
  if (!controls.ok) { toast(`Cannot open that workflow: ${controls.error}`, 8000); return; }
  const id = `desktop:${j.label}`;
  const preset = { id, ok: true, file: null, label: `From PC · ${j.label}`, short: `PC · ${j.label}`, group: 'From PC', workflow: j.graph, controls, output: 'image', pc: true };
  workflows = [...workflows.filter((w) => !w.pc), preset];
  picker.setItems(workflows);
  selectPreset(id, { remember: false });
  panel.reuse({ prompt: j.meta.prompt, negative: j.meta.negative, seed: j.meta.seed, steps: j.meta.steps });
  if (follow) { queue.follow(promptId, { prompt: j.meta.prompt, seed: j.meta.seed, workflow: id }); paintThumbs(); }
  toast(follow ? 'The PC job is here: change it and Run, or wait for its result below' : 'Workflow loaded: change it and Run');
}
const pcCard = new PcCard($('#pc-card'), { onOpen: (promptId) => openPcJob(promptId), onProgress: (promptId, f) => queue.progressOf(promptId, f) });
// A followed PC job sends its progress only to the desktop page: look in /history every few seconds.
setInterval(() => { if (queue.following && !document.hidden) queue.resync().then(paintThumbs); }, 5000);
const batchSheet = new BatchSheet({ button: $('#btn-batch'), badge: $('#batch-count'), onEdit: (row) => startEdit(row) });

// ---- Save to Drive (server copies the file into a folder of Q:\My Drive) ----
// Batch 8: asks where every time (ui/drive-folder.js), starting in the folder
// last used for that kind of file.
const driveSheet = new DriveFolderSheet();
/** phone(): batch 10 - "Save to this phone instead" at the bottom of the sheet. */
async function saveToDrive(f, kind, { phone } = {}) {
  const k = kind || fileKind(f);
  const driveKind = ['3d', 'audio', 'video'].includes(k) ? k : 'image';
  const folder = await driveSheet.choose(driveKind, { phone: !!phone });
  if (folder === PHONE) { phone(); return null; }
  if (folder === null) return null;
  try {
    const r = await api.saveToDrive(f, kind, folder);
    rememberFolder(driveKind, r.drivePath ?? folder);
    toast(`Saved to Drive: ${r.drivePath ? `${r.drivePath}/` : ''}${r.name}`, 5000);
    return r;
  } catch (e) { toast(e.message, 8000); return null; }
}

// ---- reference pictures from ComfyUI results ---------------------------------
// "From Comfy UI" (reference slot button): this session's pictures + earlier ones.
const outputPicker = new OutputPicker();
const sessionImages = () => queue.items.filter((i) => i.image).flatMap((i) => [i.image, ...(i.extraImages || [])]).reverse();
refs.onPickFromComfy = (node) => outputPicker.open({ session: sessionImages, onPick: (img) => refs.useImage(node, img) });
// "Use as reference" (image viewer): into the current preset's slot, or pick
// one of the presets that take a picture (3D and Image Edit) first.
const presetChooser = new PresetChooser();
const takesPicture = (w) => isUsable(w) && !!w.controls?.images?.length;
const referencePresets = () => workflows.filter((w) => takesPicture(w) && isAiWorkflow(w) && (w.group === '3D' || (w.group === 'Image' && /edit/i.test(w.label))));
async function useAsReference(img, historyId) {
  if (!img) return;
  if (isLocked()) { busy(); return null; } // the reference slots are locked during a run
  if (!viewer.root.hidden) { viewer.close(); await afterBack(); }
  const load = async () => { const ref = await refs.useImage(refs.targetNode(), img); if (ref) { if (historyId) refSources.set(ref, historyId); toast('Reference image ready'); } return ref; };
  if (current && takesPicture(current)) return load();
  const list = referencePresets();
  if (!list.length) { toast('No preset with a reference image slot'); return null; }
  presetChooser.open(list, async (w) => { if (isLocked()) return busy(); selectPreset(w.id); await afterBack(); await load(); });
  return null;
}

// ---- Import (batch 7): photo / video / recording -> "What next?" ------------
// The file is uploaded to ComfyUI's input folder first; the chooser then lists
// only the presets that take that kind of file (grouped like the picker), and
// the picked one gets it in its slot.
const importSheet = new ImportSheet({
  button: $('#btn-attach'),
  upload: async (file) => (await comfy.uploadImage(file)).ref,
  // "From Comfy UI": one of the app's pictures, at full size, like a picked file.
  fromComfy: () => outputPicker.open({ session: sessionImages, onPick: async (img) => {
    try {
      const r = await fetch(viewUrl(img));
      if (!r.ok) throw new Error(`Could not load ${img.filename} (${r.status})`);
      const blob = await r.blob();
      await importSheet.take(new File([blob], img.filename, { type: blob.type || 'image/png' }));
    } catch (e) { toast(e.message, 6000); }
  } }),
  onImported: async ({ kind, ref }) => {
    if (isLocked()) return busy();
    // Batch 8 (+ button): the current preset takes it -> straight into its slot.
    if (current?.ok && kind === 'image' && current.controls?.images?.length) { refs.set(refs.targetNode(), ref); return toast('Picture added'); }
    if (current?.ok && kind !== 'image') {
      const slot = fileInputs.slots.find((s) => s.kind === kind && !fileInputs.values[fileInputs.key(s)]) || fileInputs.slots.find((s) => s.kind === kind);
      if (slot) { fileInputs.set(slot, ref); return toast(`${kind === 'video' ? 'Video' : 'Recording'} added`); }
    }
    const list = presetsFor(kind, workflows, usable);
    if (!list.length) return toast(`No preset takes ${kind === 'image' ? 'a picture' : `a ${kind} file`}`, 6000);
    const preview = kind === 'image' ? h('img', { src: inputViewUrl(ref), alt: 'Imported photo' })
      : kind === 'video' ? h('video', { src: inputViewUrl(ref), muted: true, playsInline: true, controls: true })
        : h('audio', { src: inputViewUrl(ref), controls: true });
    presetChooser.open(list, async (w) => {
      if (isLocked()) return busy();
      selectPreset(w.id);
      await afterBack();
      if (kind === 'image') refs.set(refs.targetNode(), ref);
      else { const slot = fileInputs.slots.find((s) => s.kind === kind); if (slot) fileInputs.set(slot, ref); }
      toast(`${kind === 'image' ? 'Photo' : kind === 'video' ? 'Video' : 'Recording'} ready in ${w.short || w.label}`);
    }, { title: 'What next?', preview });
  },
});

// ---- presets ---------------------------------------------------------------
// The picker lists the AI Workflow presets (3D / Image / Video / Audio,
// availability computed live on the server) and My presets: presets saved from
// the node view plus any workflow imported or dropped into workflows/.
// The old built-in "App presets" are retired; their ids still resolve (see
// lib/legacy-presets.js). Default preset: FLUX.2 Klein 4B Text to Image.
const picker = new WorkflowPicker({
  onPick: (id) => (isLocked() ? busy() : selectPreset(id)),
  // Presets saved from the node view: rename and move to another section in one go.
  onEditGraph: async (w, patch) => { try { const g = await api.updateGraphPreset(w.graph.id, patch); toast(`Saved "${g.name}"`); await loadWorkflows(current?.id, { fresh: false }); } catch (e) { toast(e.message, 6000); } },
  onDelete: async (w) => { try { await api.deleteGraphPreset(w.graph.id); toast(`Deleted "${w.label}"`); await loadWorkflows(current?.id === w.id ? undefined : current?.id); } catch (e) { toast(e.message, 6000); } },
});
const usable = isUsable;
// remember: true only when keepId is a real user choice (just imported / saved).
// Otherwise nothing is written: the remembered pick stays what the user last
// picked, and a fresh client keeps getting the default (lib/preset-choice.js).
async function loadWorkflows(keepId, { fresh = false, remember = false } = {}) {
  // Batch 16: one-off presets Claude built stay until the app closes.
  try { workflows = [...(await api.getWorkflows({ fresh })), ...workflows.filter((w) => w.claude)]; } catch (e) { toast('Could not load presets: ' + e.message); return; }
  picker.setItems(workflows);
  // Last pick (old "fast-concept" etc. map to Klein) -> else Klein 4B T2I -> else first available AI Workflow entry.
  const pick = choosePreset(workflows, { keep: keepId, saved: localStorage.getItem('preset') });
  selectPreset(pick.id, { remember: remember && pick.source === 'keep' });
}

/**
 * Batch 8: switching presets keeps what was loaded. Pictures move into the new
 * preset's image slots in order, videos / recordings into its slots of the same
 * kind; they are dropped only when the new preset has no slot for them (a
 * text-only preset). The picture slots are keyed by node id, which differs
 * between presets, so the values are re-keyed here.
 */
function carryInputs(prev, next) {
  if (!prev || !next || prev.id === next.id) return;
  const imgs = refs.slots.map((s) => refs.values[s.node]).filter(Boolean);
  const files = {};
  for (const s of fileInputs.slots) { const v = fileInputs.values[fileInputs.key(s)]; if (v) (files[s.kind] ||= []).push(v); }
  const nextImgs = next.ok ? next.controls?.images || [] : [];
  refs.values = {};
  nextImgs.forEach((s, i) => { if (imgs[i]) refs.values[s.node] = imgs[i]; });
  fileInputs.values = {};
  const used = {};
  for (const s of (next.ok ? next.ai?.inputs || [] : [])) {
    const i = used[s.kind] = (used[s.kind] ?? -1) + 1;
    const v = files[s.kind]?.[i];
    if (v) fileInputs.values[fileInputs.key(s)] = v;
  }
  // A painted mask belongs to the old picture and the old preset.
  maskSlot.value = null; maskSlot.preview = null;
}

function selectPreset(id, { remember = true } = {}) {
  const prev = current;
  current = workflows.find((w) => w.id === id) || null;
  carryInputs(prev, current);
  picker.setCurrent(current);
  if (id && current && remember) localStorage.setItem('preset', id);
  panel.setWorkflow(current);
  loraRow.setWorkflow(current); // batch 29
  // Optional slots (Wan start frame, Chatterbox voice sample) can stay empty.
  const optional = new Set((current?.ok ? current.ai?.optional || [] : []).map((o) => o.node));
  const m = current?.ok ? current.ai : null; // (i) texts: lib/setting-info.js
  refs.render(current?.ok && current.controls ? current.controls.images.map((s) => ({ ...s, ...(optional.has(s.node) ? { optional: true } : {}), info: infoFor('image', { manifest: m, node: s.node }) })) : []);
  fileInputs.render((m?.inputs || []).map((f) => ({ ...f, info: infoFor(f.kind, { manifest: m }) })));
  paintMask();
  $('#btn-generate').classList.toggle('is-unavailable', current?.availability?.status === 'unavailable');
  // Batch 13: the + in the prompt box only when this preset takes a picture, video or audio.
  const kinds = new Set([...(current?.ok && current.controls?.images?.length ? ['image'] : []), ...(m?.inputs || []).map((f) => f.kind)].filter((k) => ['image', 'video', 'audio'].includes(k)));
  importSheet.setKinds(kinds);
  $('#btn-attach').hidden = !kinds.size;
  paintClaudeBar(); // batch 19: the Save bar belongs to a Claude workflow on the form
}

// ---- GPU sharing with Ollama ---------------------------------------------------
// Before ANY ComfyUI queue (batches and workflow actions) the server applies the
// memory profile picked from the detected GPU (config/memory-profiles.json):
//   small (< 12 GB, 2080 Ti): always unload the chat model (keep_alive 0, checked
//         with /api/ps) - measured ~6.8 GB ComfyUI + ~2.9 GB gemma3:4b leaves < 0.7 GB.
//   large (16 GB+, 5080): keep it loaded unless free VRAM is below what this
//         workflow needs (workflowVramNeedMB).
async function beforeComfyQueue(workflowId) {
  const r = await api.prepareComfyQueue(workflowId);
  if (r?.result?.stillLoaded?.length) console.warn('Ollama models still loaded:', r.result.stillLoaded);
  if (r) console.info('memory:', r.profile, r.unload ? 'unloaded Ollama model' : 'kept Ollama model', '-', r.reason);
}

// ---- generate --------------------------------------------------------------
async function generate({ prompts = null } = {}) {
  if (isLocked()) return busy();
  if (await trainingBlocksRun()) return; // batch 31: a LoRA has the graphics card
  const r = await buildRun({ prompts });
  if (r?.jobs) await startRun(r.workflowId, r.jobs);
}

/**
 * Batch 12: "Save to batch" - the same jobs Run would queue, kept by the PC's
 * scheduler (server/scheduler.js) and run later, one after another.
 */
async function saveToBatch() {
  const jobs = await batchJobs();
  if (jobs) await batchSheet.add(jobs);
}

/** The form as batch jobs (one row in the batch sheet), or null after saying what is missing. */
async function batchJobs() {
  const r = await buildRun();
  if (!r?.jobs) return null;
  const label = current.short || current.label;
  const seeds = (current.controls?.seed || []).map((t) => ({ node: String(t.node), input: String(t.input) }));
  const group = 'g' + Math.random().toString(36).slice(2, 10); // one row in the batch sheet for this Save
  return withMemoryOptions(r.workflowId, r.jobs).map((j) => ({ graph: j.workflow, meta: j.meta, seeds, randomSeed: r.seedMode !== 'locked', label, group }));
}

// ---- Batch 13: Edit a job that is in the batch ----------------------------------
// ⋮ Edit in the batch sheet loads the row into the form (like Reuse); an orange
// bar on top says what is being edited, and the bottom bar swaps Run + the batch
// group for Cancel and "Update job N". Update replaces the row in place;
// Cancel puts the form back the way it was. Running / finished jobs can't be edited.
let editing = null; // { ids, index, label, prev: { preset, panel, refs, mask } }
function startEdit(row) {
  if (isLocked()) return busy();
  if (editing) endEdit(true);
  const j = row.jobs[0], meta = j.meta || {};
  editing = { ids: row.ids, index: row.index, label: row.label, prev: { preset: current?.id, panel: panel.snapshot(), refs: { ...refs.values }, mask: maskSlot.value } };
  const wid = resolvePresetId(meta.workflow, workflows);
  if (wid && wid !== current?.id && workflows.some((w) => w.id === wid)) selectPreset(wid, { remember: false });
  if (meta.reference && typeof meta.reference === 'object') {
    const slots = current?.ok ? current.controls?.images || [] : [];
    const refMap = slots.length ? remapReference(meta.reference, slots) : {};
    for (const [node, ref] of Object.entries(refMap)) refs.set(node, ref);
  }
  if (typeof meta.mask === 'string' && current?.ai?.mask) { maskSlot.value = meta.mask; paintMask(); }
  panel.reuse(meta);
  if (Array.isArray(meta.loras)) loraRow.picks = meta.loras; // batch 29
  panel.setSeed(j.randomSeed ? undefined : meta.seed);
  panel.setBatch(row.jobs.length);
  paintEdit();
  window.scrollTo?.({ top: 0 });
  $('#panel')?.scrollTo?.({ top: 0 });
}
function paintEdit() {
  const bar = $('#edit-bar');
  $('.actionbar').classList.toggle('editing', !!editing);
  $('#btn-edit-cancel').hidden = $('#btn-edit-update').hidden = !editing;
  bar.hidden = !editing;
  if (!editing) { bar.replaceChildren(); return; }
  $('#edit-update-label').textContent = `Update job ${editing.index + 1}`;
  bar.replaceChildren(h('i.i.i-pencil'), h('span', {}, 'Editing ', h('b', {}, `batch job ${editing.index + 1}`), ` · ${editing.label}`), h('span.spacer'),
    h('button.link', { type: 'button', onclick: () => endEdit(true) }, 'Cancel'));
}
/** restore = true: put the form back the way it was before Edit. */
function endEdit(restore) {
  const e = editing; editing = null;
  if (e && restore) {
    if (e.prev.preset && e.prev.preset !== current?.id && workflows.some((w) => w.id === e.prev.preset)) selectPreset(e.prev.preset, { remember: false });
    panel.restore(e.prev.panel);
    for (const [node, ref] of Object.entries(e.prev.refs)) if (ref) refs.set(node, ref);
    maskSlot.value = e.prev.mask ?? null; paintMask();
  }
  paintEdit();
}
async function updateEdited() {
  if (!editing) return;
  const jobs = await batchJobs();
  if (!jobs) return;
  const n = editing.index + 1;
  try {
    await batchSheet.replace(editing.ids, jobs);
    toast(`Job ${n} updated`);
  } catch (e) {
    if (!/already started|not found/i.test(e.message)) return toast(e.message, 6000);
    // it started (or finished) while being edited: keep the change as a new job instead
    if (!(await batchSheet.add(jobs))) return;
    toast(`Job ${n} had already started, so this was saved as a new job`, 6000);
  }
  endEdit(true);
  batchSheet.open();
}

/** The jobs for the form as it is now ({ workflowId, jobs, seedMode }), or null after saying what is missing. */
/** @param o.prompts  batch 23: one prompt per picture (Gemma's variations); the batch is their count. */
async function buildRun({ prompts = null } = {}) {
  if (!current?.ok || !current.workflow) return toast(current?.availability?.reason || 'Pick a usable preset first', 6000);
  if (current.availability?.status === 'unavailable') return toast(`Unavailable: ${current.availability.reason}`, 8000);
  const c = current.controls;
  const v = panel.values();
  const missing = refs.missing();
  if (missing.length) return toast(c.images.length > 1 || current.ai ? `Add a picture first (${missing[0].title.replace(/#\w+/g, '').trim() || 'image'})` : 'Add a reference image first');
  const missingFile = fileInputs.missing();
  if (missingFile.length) return toast(`Pick a ${missingFile[0].kind} first`);
  if (maskSlot.missing()) return toast('Paint a mask first');
  const ai = current.ai;
  // Workflows with a built-in instruction (e.g. Remove Lighting) run with an empty prompt.
  if (c.prompt.length && !v.prompt.trim() && !ai?.promptDefault) return toast('Type a prompt');
  // Text-to-image presets: the 1K / 2K / 4K picker sets the size (lib/resolution.js);
  // others keep the preset's pixel count.
  let size = c.width.length && c.height.length ? (v.res ? panel.renderSize() : sizeFor(v.aspect, ...(ai?.size ? ai.size.base : [c.defaults.width || 1024, c.defaults.height || 1024]), ai?.size?.multiple || 16)) : {};
  // 4K = 2K render + 2x upscale in the same graph; needs an installed upscale model.
  const upscale = v.res ? RESOLUTIONS[v.res].upscale : 1;
  let upscaleModel = null;
  if (upscale > 1) {
    upscaleModel = pickUpscaleModel(await installedUpscaleModels());
    if (!upscaleModel) return toast('4K needs an upscale model (e.g. 4x-UltraSharp) in ComfyUI/models/upscale_models', 8000);
  }
  // AI Workflow presets: every value is clamped to the preset's range (notes say what changed).
  let params = {}, batch = prompts?.length || v.batch;
  if (ai) {
    const r = clampPresetValues(ai, { params: v.params, width: size.width, height: size.height, batch });
    params = r.params; batch = r.batch ?? v.batch;
    if (r.size) size = r.size;
    if (r.notes.length) toast(r.notes.join('; '), 6000);
  }
  const prompt = ai ? formatPrompt(ai, v.prompt) : v.prompt;
  const seeds = c.seed.length ? batchSeeds(batch, v.seedMode, v.seed) : Array.from({ length: batch }, () => undefined);
  const promptOf = (i) => (prompts?.[i] ? (ai ? formatPrompt(ai, prompts[i]) : prompts[i]) : prompt);
  const outputPrefix = config.outputSubfolder || '';
  const jobs = seeds.map((seed, i) => {
    const values = { ...v, prompt: promptOf(i), seed, ...graphSize(ai, size), images: refs.values, outputPrefix, batchSize: 1 };
    let workflow = injectParams(current.workflow, c, values);
    if (ai) {
      workflow = applyPresetParams(ai, workflow, params); fileInputs.apply(workflow); maskSlot.apply(workflow);
      if (ai.lora && loraRow.picks.length) workflow = injectLoras(workflow, ai.lora, loraRow.picks); // batch 29
      dropEmptyOptional(ai, workflow, new Set([...Object.keys(refs.values).filter((n) => refs.values[n]), ...fileInputs.filled()]));
    }
    if (upscaleModel) workflow = withUpscale(workflow, upscaleModel, upscale);
    return {
      workflow,
      meta: {
        workflow: current.id, prompt: prompts?.[i] || v.prompt, negative: v.negative || undefined, seed, aspect: v.aspect, res: v.res,
        width: size.width * upscale, height: size.height * upscale, renderWidth: upscale > 1 ? size.width : undefined, renderHeight: upscale > 1 ? size.height : undefined, steps: v.steps, strength: v.strength, params: ai ? params : undefined, output: ai?.output,
        reference: c.images.length ? Object.fromEntries(c.images.map((s) => [s.node, refs.values[s.node]])) : undefined,
        mask: maskSlot.value || undefined,
        // Batch 11: made from a History picture -> the server files it in that picture's project.
        source: Object.values(refs.values).map((r) => refSources.get(r)).find(Boolean),
        project: getCurrentProject() || undefined, // batch 12: this device's pick (No project by default)
        folder: getCurrentFolder() || undefined, // batch 32: and the folder inside it
        claudeGraph: current.claudeGraph, // batch 19: a Claude workflow travels with its results (save it later)
        loras: ai?.lora && loraRow.picks.length ? loraRow.picks : undefined, // batch 29
      },
    };
  });
  return { workflowId: current.id, jobs, seedMode: v.seedMode };
}

// ---- memory options (lib/memory-options.js) ------------------------------------
let memSettings = { textEncoderCpu: false };
const OOM_STORE = 'conceptOom.v1'; // { workflowId: time } presets that ran out of memory (12 h)
const oomMap = () => { try { return JSON.parse(localStorage.getItem(OOM_STORE)) || {}; } catch { return {}; } };
const oomBefore = (id) => Date.now() - (oomMap()[id] || 0) < 12 * 3600e3;
/** CPU text encoder (menu switch) and the tiled VAE decode fallback (> ~2 MP or after an OOM). */
function withMemoryOptions(workflowId, jobs) {
  return jobs.map((j) => {
    let workflow = j.workflow;
    if (memSettings.textEncoderCpu) workflow = textEncoderOnCpu(workflow);
    const t = wantTiledDecode({ width: j.meta?.width, height: j.meta?.height, oomBefore: oomBefore(workflowId) });
    if (t.tiled && hasVaeDecode(workflow)) { workflow = tiledVaeDecode(workflow); j = { ...j, meta: { ...j.meta, tiledVae: t.reason } }; }
    return { ...j, workflow };
  });
}
queue.addEventListener('change', (e) => {
  const it = e.detail;
  if (it?.status === 'error' && isOom(it.error) && it.meta?.workflow && !it.oomNoted) {
    it.oomNoted = true;
    const m = oomMap(); m[it.meta.workflow] = Date.now(); localStorage.setItem(OOM_STORE, JSON.stringify(m));
    toast('Out of memory: the next run decodes in tiles', 6000);
  }
});
// Batch 5: the menu switches are gone; a value saved earlier on the server
// (data/memory.json) is still honoured.
async function loadMemorySettings() {
  try { memSettings = await api.getMemorySettings(); } catch {}
}

/** Upscale models ComfyUI has installed (for 4K), from /object_info. */
async function installedUpscaleModels() {
  try {
    const j = await (await fetch('/comfy/object_info/UpscaleModelLoader')).json();
    const spec = j?.UpscaleModelLoader?.input?.required?.model_name;
    // Old format: [[names...]]; new format: ['COMBO', { options: [names...] }].
    const list = Array.isArray(spec?.[0]) ? spec[0] : spec?.[1]?.options;
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

/** Lock, free memory, queue the run's jobs; the lock lifts when they all end. */
async function startRun(workflowId, jobs) {
  if (!lock.begin()) { busy(); return []; }
  paintThumbs();
  let run = [];
  try {
    await beforeComfyQueue(workflowId);
    if (lock.abort) { lock.started([]); return []; }
    const p = queue.submit(withMemoryOptions(workflowId, jobs));
    run = queue.lastRun; // submit() adds the run's items before its first await
    lock.started(run);
    await p;
  } catch (e) { toast(e.message, 8000); } finally { if (lock.starting) lock.started([]); paintThumbs(); }
  return run;
}

$('#btn-generate').addEventListener('click', generate);
$('#btn-batch-add').addEventListener('click', saveToBatch);
$('#btn-edit-cancel').addEventListener('click', () => endEdit(true));
$('#btn-edit-update').addEventListener('click', updateEdited);
$('#prompt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) generate(); });
$('#btn-cancel').addEventListener('click', async () => { lock.cancel(); await queue.cancelAll(); paintThumbs(); toast('Queue cleared'); });
$('#btn-clear').addEventListener('click', () => queue.clearFinished());

// ---- thumbnails ------------------------------------------------------------
let wasLocked = false;
function paintThumbs() {
  const live = () => queue.items.filter((x) => !x.deleted); // deleted from the viewer's trash
  renderThumbs($('#thumbs'), live(), (it) => {
    if (!it.image && it.files?.length) { openFile(it.files[0], it.meta); return; }
    if (!it.image) { if (it.error) toast(it.error, 8000); return; }
    const done = live().filter((x) => x.image);
    viewer.open(live, done.indexOf(it));
  }, modelThumbs);
  const locked = isLocked();
  // Batch 17: Claude's orange marks stay until the run finishes.
  if (wasLocked && !locked) markChanged([]);
  wasLocked = locked;
  setKeepAwake(locked); // Android app: screen stays on while a run is going
  $('#btn-cancel').hidden = !locked;
  const run = $('#btn-generate');
  run.disabled = locked;
  run.classList.toggle('is-running', locked);
  $('#preset-btn').disabled = locked;
  // The whole form is read-only during a run (ui/form-lock.js).
  lockControls([$('#panel')], locked);
  const pr = runProgress(lock.run.length ? lock.run : queue.active);
  $('#run-label').textContent = locked && pr.total ? `${pr.current} of ${pr.total}` : 'Run'; // batch 17: short, one line
  // Android: foreground service with "Running N of M"; vibrates when the run ends.
  setRunStatus({ current: pr.current, total: pr.total, running: locked && pr.total > 0, done: pr.done });
  $('#results-count').textContent = queue.items.length ? `${queue.items.filter((i) => i.image).length} / ${queue.items.length}` : '';
  $('#results').classList.toggle('empty', !queue.items.length);
  // Batch 23: Gemma's Pick best, once there are two finished pictures.
  $('#btn-pick-best').hidden = !gemmaOn() || locked || live().filter((x) => x.status === 'done' && x.image).length < 2;
}
let raf = 0;
queue.addEventListener('change', () => {
  // Progress events arrive many times a second; repaint once per frame.
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => { paintThumbs(); viewer.refresh(); });
});

// Download a non-image result (the Download button in the 3D viewer, audio
// player and file sheet; the Android app's download handler puts it in
// Download/Comfy UI).
function downloadFile(f) {
  const a = document.createElement('a');
  a.href = viewUrl(f); a.download = f.filename; document.body.append(a); a.click(); a.remove();
}

/** Share a 3D / video / audio result: the Android share sheet in the app, else the Web Share API. */
async function shareFile(f) {
  if (hasNative('shareImage')) {
    try { nativeBridge().shareImage(absoluteUrl(viewUrl(f)), f.filename); } catch (e) { toast('Share failed: ' + e.message); }
    return;
  }
  try {
    const blob = await (await fetch(viewUrl(f))).blob();
    const file = new File([blob], f.filename, { type: blob.type || 'application/octet-stream' });
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
    else if (navigator.share) await navigator.share({ url: new URL(viewUrl(f), location.href).href });
    else toast('Sharing is not supported in this browser');
  } catch (e) { if (e.name !== 'AbortError') toast('Share failed: ' + e.message); }
}

// ---- connection banner -------------------------------------------------------
function banner(text) { const b = $('#banner'); b.textContent = text || ''; b.hidden = !text; }
// Shown only when the socket has been down for 4 s (lib/conn-banner.js), so a
// normal reconnect after switching apps never flashes it.
// Batch 24: when ComfyUI itself is not running (not just a dropped socket), the whole app
// gets the "ComfyUI isn't running" card with Launch ComfyUI (ui/comfy-launch.js).
const launchOverlay = new LaunchOverlay({
  onReady: async () => { await loadWorkflows(current?.id, { fresh: true }); comfy.reconnectNow({ force: true }); },
  onFiles: () => { if (!historyView.on) $('#btn-history').click(); },
});
/** Is ComfyUI answering? If not, the Launch card instead of the "retrying" banner. */
async function checkComfy() {
  let up = true;
  try { up = !!(await api.getConfig()).comfyReachable; } catch { return; } // the app server itself is away: keep the banner
  if (up) return;
  banner('');
  if (!historyView.on) launchOverlay.show();
}
const connBanner = new ConnectionBanner({ show: () => { banner('Not connected to ComfyUI - retrying…'); checkComfy(); }, hide: () => banner('') });
comfy.addEventListener('connection', (e) => {
  if (e.detail.connected) { banner(''); connBanner.connected(); if (launchOverlay.state !== 'starting') launchOverlay.hide(); } else connBanner.disconnected();
});

// ---- arriving from the Android share sheet (/share redirects here) --------
async function handleLaunchParams() {
  const q = new URLSearchParams(location.search);
  if (![...q.keys()].length) return;
  if (q.get('shareError')) toast('Share failed: ' + q.get('shareError'), 8000);
  if (q.get('text') && !q.get('ref')) panel.setPrompt(q.get('text'));
  const ref = q.get('ref');
  if (ref) {
    // Auto-switch to a preset with a reference slot: Qwen Image Edit 2511 (batch 29;
    // was FLUX.2 Klein 4B Image Edit), else any usable preset with one.
    const editId = resolvePresetId('from-reference-image');
    const hasSlot = (w) => usable(w) && w.controls?.images?.length;
    const target = workflows.find((w) => w.id === editId && hasSlot(w)) || workflows.find(hasSlot);
    if (target) {
      if (current?.id !== target.id) selectPreset(target.id);
      refs.set(target.controls.images[0].node, ref);
      toast('Reference image ready');
    } else toast('No preset with a reference image slot');
  }
  history.replaceState(null, '', '/'); // clean URL so a reload doesn't re-apply
}

// ---- back from the background: reconnect at once, then catch up -------------
// Called on visibilitychange (visible), focus, pageshow, online and by the
// Android app's onResume. Several of these fire together, so one resume per
// second. After more than 10 s hidden the socket is replaced even if it still
// says "open": Android often leaves a dead socket that only notices later.
let hiddenAt = 0, lastResume = 0, started = false;
document.addEventListener('visibilitychange', () => { if (document.hidden) hiddenAt = Date.now(); });
function resume() {
  if (!started || document.hidden) return; // start() opens the first socket itself
  const now = Date.now();
  if (now >= lastResume && now - lastResume < 1000) return; // (clock going back: never stuck)
  lastResume = now;
  const longAway = hiddenAt && now - hiddenAt > 10000;
  hiddenAt = 0;
  connBanner.resume();
  comfy.reconnectNow({ force: longAway });
  queue.resync().then(() => paintThumbs());
}

// ---- Batch 16/17/31: Claude ---------------------------------------------------------
// Off by default (Settings). Batch 31: ONE place for Claude, the button bottom right
// on every screen: a chat that knows the screen it was opened on (Create, Node view,
// Files + selection, Viewer, LoRA Library / Train / Queue, Settings) and sends that
// screen's pictures. Claude fills in the form (or the LoRA job's preview prompts) and
// stops; the user presses Run. What it changed gets an orange dot / outline until the
// run finishes. The prompt's ⋮ Write / Talk prompt is Gemma only now.
let claudeStatus = null;
const claudeOn = () => !!claudeStatus?.enabled;
const settingsSheet = new SettingsSheet({ button: $('#btn-settings'), onChange: (st) => { claudeStatus = st; paintClaude(); } });
const variationsSheet = new VariationsSheet();
// Batch 23: Gemma (local, in Ollama) - free prompt help next to Claude.
let gemmaStatus = null;
const gemmaOn = () => !!gemmaStatus?.available;
async function loadGemma() { try { gemmaStatus = await api.getGemma(); } catch { gemmaStatus = null; } paintThumbs(); }
// The prompt maker (the prompt's ⋮): Gemma, when Ollama has it. Batch 31: no Claude here.
const claudeSheet = new ClaudeSheet({ defaultModel: () => 'gemma', engines: () => (gemmaOn() ? ['gemma'] : []), icon: () => gemmaIcon() });
const chatSheet = new ChatSheet({ defaultModel: () => claudeStatus?.defaultModel || 'opus' });
// The floating Ask Claude button: bottom right on every screen while Use Claude is on.
const claudeFab = h('button.claude-fab', { type: 'button', 'aria-label': 'Chat with Claude', title: 'Claude', dataset: { act: 'ask-claude-fab' }, hidden: true, onclick: () => openChat() }, claudeLogo(24));
document.body.append(claudeFab);
// Batch 18: on a phone the Ask button sits just above the raised bottom panel
// (the Run bar, plus "This session" once it has pictures), so it never covers a
// thumbnail. --dock-h = the panel's height from the bottom of the screen.
function paintDock() {
  const res = $('#results'), bar = $('.actionbar');
  const top = Math.min(...[res, bar].filter((el) => el.offsetParent !== null).map((el) => el.getBoundingClientRect().top));
  if (Number.isFinite(top)) document.documentElement.style.setProperty('--dock-h', `${Math.max(0, Math.round(window.innerHeight - top))}px`);
}
if ('ResizeObserver' in window) { const ro = new ResizeObserver(paintDock); ro.observe($('#results')); ro.observe($('.actionbar')); }
window.addEventListener('resize', paintDock);
paintDock();
function paintClaude() { claudeFab.hidden = !claudeOn(); }
async function loadClaude() { try { claudeStatus = await api.getClaude(); } catch { claudeStatus = null; } paintClaude(); }

/** The form as Claude sees it (get_form). */
function formForClaude() {
  const v = panel.values();
  return {
    preset: current?.id, presetName: current?.label, prompt: v.prompt, negative: v.negative, aspect: v.aspect, resolution: v.res, batch: v.batch,
    seed: v.seedMode === 'locked' ? v.seed : 'random', settings: current?.ai ? v.params : undefined,
    pictureSlots: refs.slots.map((sl) => (refs.values[sl.node] ? 'filled' : 'empty')),
  };
}

/** /api/claude/ask, with the next step for the known refusals (no key -> Settings). */
async function claudeAsk(body) {
  try { return await api.askClaude(body); } catch (e) {
    if (e.code === 'no-key') settingsSheet.open({ askKey: true });
    if (e.code === 'off') loadClaude();
    throw e;
  }
}

/**
 * Prompt help (the ⋮ of Prompt / Negative prompt): Write prompt… or Talk prompt
 * (listening at once). Batch 19: Claude writes only that text, no settings.
 */
function openPromptHelp({ listen = false, field = 'prompt' } = {}) {
  if (!gemmaOn()) return;
  if (isLocked()) return busy();
  claudeSheet.open({
    mode: field === 'negative' ? 'negative' : 'prompt', listen,
    onAsk: (text) => {
      if (isLocked()) throw new Error('Wait for the run to finish first');
      // Batch 23: Gemma writes only that prompt (local, free).
      return api.askGemma('write', { field, text, form: formForClaude() });
    },
    onApplied: (r) => applyClaude(r),
  });
}

// ---- Batch 31: what the chat is told about the screen it was opened on --------------
/** How a Files / viewer item was made, as Claude reads it. */
const madeWith = (e = {}) => ({ prompt: e.prompt, seed: e.seed, workflow: e.workflow, width: e.width, height: e.height, steps: e.steps });
/** The viewer's picture (fix a result). */
function viewerScreen(it) {
  const m = it?.meta || {};
  const pic = it?.image ? [{ image: it.image, thumb: viewUrl(it.image, { thumb: true }), meta: { ...madeWith(m), historyId: it.historyId } }] : [];
  return {
    id: 'viewer', label: 'Viewer', pictures: pic,
    context: `The user is looking at one result in the viewer (picture 1)${it?.image ? '' : ', a file Claude cannot see'}. Made with preset ${labelOf(m.workflow) || '?'}, seed ${m.seed ?? '?'}${m.width ? `, ${m.width}x${m.height}` : ''}${m.steps ? `, ${m.steps} steps` : ''}. Prompt: ${String(m.prompt || '').slice(0, 1500)}${m.negative ? `\nNegative: ${String(m.negative).slice(0, 600)}` : ''}`,
  };
}
/** Files: the selection (any kind of file), in tap order. */
function filesScreen() {
  const sel = historyView.selection();
  if (!sel.length) return { id: 'files', label: 'Files', context: 'The user is in Files (their earlier results) with nothing selected. search_history finds results.' };
  const pictures = [], files = [];
  const lines = sel.map((e) => {
    const m = madeWith(e);
    const how = `preset ${labelOf(e.workflow) || '?'}, seed ${e.seed ?? '?'}${e.width ? `, ${e.width}x${e.height}` : ''}${e.steps ? `, ${e.steps} steps` : ''}; prompt: ${String(e.prompt || '').slice(0, 400)}`;
    if (e.images?.length) { pictures.push({ image: e.images[0], thumb: viewUrl(e.images[0], { thumb: true }), meta: { ...m, historyId: e.id } }); return `- picture ${pictures.length} (history id ${e.id}): ${how}`; }
    const f = e.files?.[0];
    files.push(f?.filename || e.id);
    return `- ${f ? `${fileKind(f)} file "${f.filename}"` : 'file'} (history id ${e.id}, not attached; you cannot see or hear it): ${how}`;
  });
  return { id: 'files', label: `Files, ${sel.length} selected`, pictures, files, context: `The user selected ${sel.length} item(s) in Files, in the order they tapped them:\n${lines.join('\n')}` };
}
/** The node view: the graph on the canvas (or the preset's, when the canvas is slow). */
async function nodeScreen() {
  let g = null;
  try { g = await Promise.race([nodeView.currentGraph(), new Promise((r) => setTimeout(() => r(null), 3000))]); } catch {}
  g ||= current?.workflow || {};
  const nodes = Object.entries(g).slice(0, 120).map(([id, n]) => `${id} ${n.class_type}: ${Object.entries(n.inputs || {}).filter(([, v]) => !Array.isArray(v)).map(([k, v]) => `${k}=${String(v).slice(0, 80)}`).join(', ')}`);
  return { id: 'node', label: 'Node view', context: `The node view (ComfyUI canvas) shows the graph of preset ${current?.label || '?'} (${Object.keys(g).length} nodes; links left out):\n${nodes.join('\n')}` };
}
/** LoRA Manager: its own description; training pictures go along small (384 px). */
function loraScreen() {
  const sc = loraManager.screen();
  const pictures = (sc.files || []).filter((f) => f instanceof Blob && /^image\//.test(f.type)).map((f, i) => ({ blob: f, meta: { caption: sc.context?.captions?.[i] } }));
  return { id: sc.id, label: sc.label, context: `${sc.label}:\n${JSON.stringify(sc.context)}`, pictures, small: true };
}
function settingsScreen() {
  const st = claudeStatus || {};
  return { id: 'settings', label: 'Settings', context: `Settings is open. General: "Reset to defaults when the app closes" (this device). Claude card: Use Claude ${st.enabled ? 'on' : 'off'}, model ${st.defaultModel === 'sonnet' ? 'Sonnet 5.5' : 'Opus 5.5'}, pictures per message ${st.maxPictures ?? 12}, this month about $${(st.spentUsd || 0).toFixed(2)} of a $${st.limitUsd ?? 50} limit, API key ${st.hasKey ? 'saved on the PC' : 'not saved'}. Explain settings when asked; you cannot change them.` };
}
function createScreen() { return { id: 'create', label: 'Create', context: '' }; }
/** The screen showing now (the top one wins). */
async function currentScreen() {
  if (settingsSheet.isOpen) return settingsScreen();
  if (!viewer.root.hidden) return viewerScreen(viewer.current());
  if (loraManager.on) return loraScreen();
  if (historyView.on) return filesScreen();
  if (nodeView.on) return nodeScreen();
  return createScreen();
}

/**
 * Batch 19: the floating button is a chat about Comfy. Batch 31: the one place for
 * Claude; it knows the screen and sends its pictures (up to the Settings limit).
 */
async function openChat({ screen } = {}) {
  if (!claudeOn()) return;
  screen ||= await currentScreen();
  const max = claudeStatus?.maxPictures || 12;
  const ready = new Map(); // picture -> { media, data }, made once per open
  const prepare = async () => Promise.all((screen.pictures || []).slice(0, max).map(async (p, i) => {
    if (!ready.has(i)) ready.set(i, p.blob ? await downscaleBlob(p.blob, 384) : await downscale(p.image));
    return { ...ready.get(i), image: p.image, meta: p.meta || {} };
  }));
  chatSheet.open({
    screen, maxPictures: max,
    onAsk: async (text, model, chat) => {
      const pictures = await prepare();
      const sc = chatSheet.screen || screen;
      return claudeAsk({ mode: 'chat', model, text, chat, form: formForClaude(), pictures, pictureTotal: (screen.pictures || []).length, screen: { id: sc.id, label: sc.label, context: sc.context } });
    },
    onApplied: async (r) => {
      // The LoRA job's preview prompts: filled in where they are (never starts anything).
      const sample = r.actions.find((a) => a.type === 'samplePrompts');
      const rest = { ...r, actions: r.actions.filter((a) => a.type !== 'samplePrompts') };
      const changed = [];
      if (sample && loraManager.setSamplePrompts(sample.prompts)) changed.push(`${sample.prompts.length} preview prompts written`);
      if (!rest.actions.length) return { changed };
      let showForm = null;
      // The form changes. Files and the LoRA Manager stay (the selection stays while the
      // chat is open; "Show the form" goes there); other screens close to show the form.
      if (settingsSheet.isOpen) settingsSheet.close();
      if (!viewer.root.hidden) { viewer.close(); await afterBack(); }
      if (nodeView.on) nodeView.hide();
      if (historyView.on) showForm = async () => { if (historyView.on) { historyView.close(); await afterBack(); } };
      else if (loraManager.on) showForm = async () => { if (loraManager.on) { loraManager.close(); await afterBack(); } };
      const res = await applyClaude(rest);
      return { changed: [...changed, ...res.changed], showForm, screen: showForm ? null : createScreen() };
    },
  });
}

// ---- Batch 23: Gemma (local) features --------------------------------------------
/** Takes down a long "working…" toast. */
const hideToast = () => document.getElementById('toast')?.classList.remove('show');
const promptMakerSub = (what) => `Gemma writes ${what} (free, on your PC)`;
/** Gemma's answers: a busy ComfyUI (409) says to wait; everything else as it comes. */
async function gemmaAsk(task, body) {
  if (isLocked()) throw new Error('Wait for the run to finish first');
  return api.askGemma(task, body);
}
/** The first picture loaded in a slot, as a ComfyUI /view ref (input folder). */
function firstRefImage() {
  const ref = Object.values(refs.values || {}).find((x) => typeof x === 'string' && x);
  if (!ref) return null;
  const i = ref.lastIndexOf('/');
  return { filename: i >= 0 ? ref.slice(i + 1) : ref, subfolder: i >= 0 ? ref.slice(0, i) : '', type: 'input' };
}
/** "Prompt from reference": Gemma looks at the loaded picture and writes a prompt. */
async function promptFromReference() {
  const image = firstRefImage();
  if (!image) return toast('Load a picture first');
  if (isLocked()) return busy();
  toast('Gemma is looking at your picture…', 60000);
  let r;
  try { r = await gemmaAsk('describe', { image, form: formForClaude() }); } catch (e) { toast(e.message, 8000); return; }
  await applyClaude(r);
  toast('Prompt written from your reference');
}
/** "Vary per picture…": Gemma writes one prompt per picture of the batch; Run runs them. */
const gemmaVariations = new GemmaVariationsSheet();
async function varyPerPicture() {
  if (isLocked()) return busy();
  const v = panel.values();
  if (!v.prompt.trim()) return toast('Write the idea in the prompt first');
  const n = Math.max(2, Math.min(8, v.batch > 1 ? v.batch : 4));
  toast(`Gemma is writing ${n} prompts…`, 60000);
  let r;
  try { r = await gemmaAsk('variations', { prompt: v.prompt, n, form: formForClaude() }); } catch (e) { toast(e.message, 8000); return; }
  hideToast();
  gemmaVariations.open({ prompts: r.prompts, onRun: (prompts) => generate({ prompts }) });
}
/** "Pick best": Gemma scores this session's finished pictures against their prompts. */
async function pickBest() {
  const items = queue.items.filter((x) => !x.deleted && x.status === 'done' && x.image);
  if (items.length < 2) return toast('Make at least two pictures first');
  if (isLocked()) return busy();
  const btn = $('#btn-pick-best');
  btn.disabled = true; btn.textContent = 'Picking…';
  try {
    const r = await gemmaAsk('rank', { items: items.map((it) => ({ image: it.image, prompt: it.meta?.prompt || '' })) });
    const best = Math.max(...r.ranks.map((x) => x.score));
    items.forEach((it, i) => { const x = r.ranks[i]; if (x) it.rank = { ...x, best: x.score === best && best >= 6, flag: x.score <= 4 }; });
    const flagged = items.filter((it) => it.rank?.flag);
    toast(`Best: ${items.filter((it) => it.rank?.best).length} marked (${best}/10)${flagged.length ? `. ${flagged.length} with problems: ${flagged[0].rank.note || 'low score'}` : ''}`, 8000);
  } catch (e) { toast(e.message, 8000); } finally { btn.disabled = false; btn.textContent = 'Pick best'; paintThumbs(); }
}
$('#btn-pick-best').addEventListener('click', () => pickBest());
/** Viewer ⋮ "Change it…": Gemma rewrites the result's prompt from your notes. */
const changeSheet = new ChangeSheet();
function openChangeIt(it) {
  if (!gemmaOn()) return;
  changeSheet.open({
    item: it,
    onAsk: (feedback) => gemmaAsk('revise', { image: it.image, prompt: it.meta?.prompt || '', feedback, form: formForClaude() }),
    onDone: async (r) => {
      if (!viewer.root.hidden) { viewer.close(); await afterBack(); }
      if (historyView.on) { historyView.close(); await afterBack(); }
      if (nodeView.on) nodeView.hide();
      viewer.hooks.onReuse(it); // that result's preset, seed and settings
      await applyClaude(r);   // + the new prompt (marked)
      toast('New prompt from your notes: press Run');
    },
  });
}

// ---- Batch 17: the ⋮ menus of the prompt and the negative prompt -----------------
const fieldMenu = new ActionMenu();
/** A short "Prompt cleared · Undo" message at the bottom. */
function undoToast(text, undo) {
  document.querySelector('.undo-toast')?.remove();
  const el = h('div.undo-toast', { role: 'status' }, h('span', {}, text),
    h('button', { type: 'button', dataset: { act: 'undo-clear' }, onclick: () => { el.remove(); undo(); } }, 'Undo'));
  document.body.append(el);
  setTimeout(() => el.remove(), 6000);
}
function clearField(which) {
  if (isLocked()) return busy();
  if (which === 'prompt') { const old = panel.clearPrompt(); undoToast('Prompt cleared', () => panel.setPrompt(old)); }
  else { const old = panel.clearNegative(); undoToast('Negative prompt cleared', () => panel.setNegative(old)); }
}
// Expand: the prompt (batch 19: or the negative prompt) full screen for comfortable editing (Back or Done returns).
const promptEditor = new Overlay('prompt-editor', 'Prompt');
const editorText = h('textarea.pe-text', { 'aria-label': 'Prompt', placeholder: 'Describe the concept…', enterkeyhint: 'done' });
let editorField = 'prompt';
editorText.addEventListener('input', () => (editorField === 'negative' ? panel.setNegative(editorText.value) : panel.setPrompt(editorText.value)));
const editorTitle = overlayTop('Prompt', () => promptEditor.close(),
  h('button.btn.cl-strong.pe-done', { type: 'button', dataset: { act: 'done' }, onclick: () => promptEditor.close() }, 'Done'));
promptEditor.root.append(editorTitle, editorText);
function openEditor(field = 'prompt') {
  if (isLocked()) return busy();
  editorField = field;
  const neg = field === 'negative';
  editorTitle.setTitle(neg ? 'Negative prompt' : 'Prompt');
  editorText.placeholder = neg ? 'What to avoid…' : 'Describe the concept…';
  editorText.setAttribute('aria-label', neg ? 'Negative prompt' : 'Prompt');
  editorText.value = neg ? panel.state.negative : panel.state.prompt;
  promptEditor.show();
  setTimeout(() => editorText.focus(), 50);
}
$('#prompt-more').addEventListener('click', (e) => fieldMenu.open(e.currentTarget, [
  { items: [
    { act: 'write-prompt', icon: gemmaIcon(), label: 'Write prompt…', sub: promptMakerSub('the prompt'), hidden: !gemmaOn(), fn: () => openPromptHelp() },
    { act: 'talk-prompt', icon: 'i-mic', label: 'Talk prompt', sub: 'Say it; it gets written for you', hidden: !gemmaOn() || !speechSupport(), fn: () => openPromptHelp({ listen: true }) },
    // Batch 23: Gemma only (local, free).
    { act: 'prompt-from-ref', icon: 'i-image', label: 'Prompt from reference', sub: 'Gemma describes your picture', hidden: !gemmaOn() || !firstRefImage(), fn: () => promptFromReference() },
    { act: 'vary-per-picture', icon: 'i-shuffle', label: 'Vary per picture…', sub: 'Gemma writes one prompt per picture of the batch', hidden: !gemmaOn(), fn: () => varyPerPicture() },
  ] },
  { items: [
    { act: 'expand', icon: 'i-maximize-2', label: 'Expand', fn: () => openEditor() },
    { act: 'clear-prompt', icon: 'i-trash-2', label: 'Clear prompt', hidden: !panel.state.prompt, fn: () => clearField('prompt') },
  ] },
]));
// Batch 19: the same options as Prompt (Claude writes only the negative prompt), plus Remove.
$('#neg-more').addEventListener('click', (e) => fieldMenu.open(e.currentTarget, [
  { items: [
    { act: 'write-prompt', icon: gemmaIcon(), label: 'Write prompt…', sub: promptMakerSub('the negative prompt'), hidden: !gemmaOn(), fn: () => openPromptHelp({ field: 'negative' }) },
    { act: 'talk-prompt', icon: 'i-mic', label: 'Talk prompt', sub: 'Say it; it gets written for you', hidden: !gemmaOn() || !speechSupport(), fn: () => openPromptHelp({ listen: true, field: 'negative' }) },
  ] },
  { items: [
    { act: 'expand', icon: 'i-maximize-2', label: 'Expand', fn: () => openEditor('negative') },
    { act: 'clear-negative', icon: 'i-trash-2', label: 'Clear negative prompt', hidden: !panel.state.negative, fn: () => clearField('negative') },
    { act: 'remove-negative', icon: 'i-x', label: 'Remove', sub: 'Turns the negative prompt off', fn: () => (isLocked() ? busy() : panel.setNegOn(false)) },
  ] },
]));

/** Orange dot / outline on what the last reply changed (cleared when the run finishes or by the next reply). */
function markChanged(keys) {
  for (const el of document.querySelectorAll('.claude-changed')) el.classList.remove('claude-changed');
  const sel = { preset: '#preset-btn', prompt: '.prompt-field', negative: '#neg-row', aspect: '#aspect-field', res: '#aspect-field', batch: '#batch-field', seed: '#seed-field', refs: '#refs' };
  for (const k of keys) {
    const q = k.startsWith('param:') ? `#params [data-key="${k.slice(6)}"], #params-open [data-key="${k.slice(6)}"]` : sel[k];
    for (const el of q ? document.querySelectorAll(q) : []) el.classList.add('claude-changed');
    if (k === 'negative') $('#negative').classList.add('claude-changed');
    if (k.startsWith('param:')) $('#settings').open = true;
  }
}

/** A graph Claude built -> a one-off preset ("Claude › name") in the picker. */
function claudePreset(a) {
  const g = structuredClone(a.graph);
  const pictureNodes = [];
  for (const [id, n] of Object.entries(g)) {
    const m = n.class_type === 'LoadImage' && typeof n.inputs?.image === 'string' && /^picture:(\d+)$/.exec(n.inputs.image);
    if (m) { pictureNodes.push({ node: id, n: Number(m[1]) }); n.inputs.image = 'example.png'; }
  }
  const controls = detectControls(g);
  if (!controls.ok) { toast(`Claude's workflow could not be loaded: ${controls.error}`, 8000); return null; }
  const slug = String(a.name || 'one-off').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'one-off';
  const preset = { id: `claude:${slug}-${Date.now().toString(36)}`, ok: true, file: null, label: a.name, short: a.name, group: 'Claude', workflow: g, controls, output: 'image', claude: true, oneOff: true };
  preset.claudeGraph = { key: preset.id, name: a.name, graph: g };
  workflows = [...workflows, preset];
  picker.setItems(workflows);
  return { preset, pictureNodes };
}
/** Labels for what panel.applyChanges changed. */
function changeLabels(keys, ch = {}, values = {}) {
  const s = panel.state;
  return keys.map((k) => {
    if (k === 'prompt') return 'prompt rewritten';
    if (k === 'negative') return s.negative ? `negative: “${s.negative.length > 40 ? s.negative.slice(0, 40) + '…' : s.negative}”` : 'negative off';
    if (k === 'aspect') return `aspect ${aspectLabel(s.aspect)}`;
    if (k === 'res') return String(s.res).toUpperCase();
    if (k === 'batch') return `batch ${s.batch}`;
    if (k === 'seed') return s.seedMode === 'locked' ? `seed ${s.seed}` : 'random seed';
    if (k.startsWith('param:')) { const key = k.slice(6); return `${current?.ai?.params?.[key]?.label || key} ${values[key]}`; }
    return k;
  });
}

/** Apply a reply's actions to the form (and batch); marks what changed. -> { changed } */
async function applyClaude(r) {
  const acts = r.actions || [];
  if (!acts.length) return { changed: [] };
  if (isLocked()) { toast('A run is going: Claude\'s changes were not applied', 6000); return { changed: [] }; }
  if (editing) endEdit(true);
  const changed = [], marks = new Set();
  for (const a of acts) {
    if (a.type === 'graph') {
      const built = claudePreset(a);
      if (!built) continue;
      selectPreset(built.preset.id, { remember: false });
      marks.add('preset');
      changed.push(`built “${a.name}”`);
      for (const { node, n } of built.pictureNodes) { const pic = a.pictures?.find((p) => p.n === n); if (pic) await refs.useImage(node, pic.image); }
      if (built.pictureNodes.length) marks.add('refs');
      if (a.prompt) { const k = panel.applyChanges({ prompt: a.prompt }); k.forEach((x) => marks.add(x)); }
    }
    if (a.type === 'form') {
      const ch = a.changes || {};
      if (ch.preset && ch.preset !== current?.id && workflows.some((w) => w.id === ch.preset)) {
        selectPreset(ch.preset, { remember: false });
        changed.push(`Preset → ${current.short || current.label}`); marks.add('preset');
      }
      const keys = panel.applyChanges(ch);
      keys.forEach((k) => marks.add(k));
      changed.push(...changeLabels(keys, ch));
    }
    if (a.type === 'settings' && a.preset === current?.id) {
      const keys = panel.applyChanges({}, a.values);
      keys.forEach((k) => marks.add(k));
      changed.push(...changeLabels(keys, {}, a.values));
    }
    if (a.type === 'pictures') {
      let n = 0;
      for (const [i, pic] of (a.pictures || []).entries()) {
        const slot = refs.slots[i]; if (!slot) break;
        const ref = await refs.useImage(slot.node, pic.image);
        if (ref) { n++; if (pic.historyId) refSources.set(ref, pic.historyId); }
      }
      if (n) { changed.push(`${n} ${n === 1 ? 'picture' : 'pictures'} loaded`); marks.add('refs'); }
    }
    if (a.type === 'variations') {
      const added = await addVariations(a, r);
      if (added.length) changed.push(`${added.length} jobs added to the batch (not started)`);
    }
  }
  markChanged(marks);
  return { changed };
}

/** N variations -> N batch jobs (built like + Batch), added NOT started; the Variations sheet. */
async function addVariations(a, r) {
  const keep = { preset: current?.id, panel: panel.snapshot() };
  if (a.preset && a.preset !== current?.id && workflows.some((w) => w.id === a.preset)) selectPreset(a.preset, { remember: false });
  const base = panel.snapshot();
  const all = [];
  try {
    for (const j of a.jobs) {
      panel.restore(base);
      panel.applyChanges({ ...j.changes, batch: 1 }, j.settings);
      const jobs = await batchJobs();
      if (!jobs) return [];
      all.push(...jobs.map((x) => ({ ...x, label: `${x.label} · ${j.label}`, meta: { ...x.meta, claudeLabel: j.label } })));
    }
  } finally {
    if (keep.preset && keep.preset !== current?.id && workflows.some((w) => w.id === keep.preset)) selectPreset(keep.preset, { remember: false });
    panel.restore(keep.panel);
  }
  let before, data;
  try { before = new Set((await api.getSchedule()).jobs.map((j) => j.id)); data = await api.addToSchedule(all); } catch (e) { toast(e.message, 6000); return []; }
  await batchSheet.refresh();
  const added = data.jobs.filter((j) => !before.has(j.id));
  const rows = added.map((j) => ({ ids: [j.id], jobs: [j], label: j.meta?.claudeLabel || j.label, sub: String(j.meta?.prompt || '').slice(0, 80) }));
  variationsSheet.open({
    rows, cost: r.costUsd,
    onEdit: async (row) => {
      const d = await api.getSchedule();
      const waiting = rowsOf(d.jobs).filter((x) => x.status === 'waiting');
      const index = waiting.findIndex((x) => x.jobs[0].id === row.ids[0]);
      if (index < 0) return toast('That job already started');
      startEdit({ ids: row.ids, jobs: waiting[index].jobs, index, label: waiting[index].jobs[0].label });
    },
    onRemoveAll: async () => { for (const j of added) { try { await api.removeScheduled(j.id); } catch {} } await batchSheet.refresh(); toast(`Removed ${added.length} jobs`); },
    onOpenBatch: () => batchSheet.open(),
  });
  return added;
}

// ---- start ---------------------------------------------------------------
async function start() {
  // Batch 24: ComfyUI not running -> the Launch ComfyUI card over the app.
  // (one slow answer is not enough: it shows only if ComfyUI still does not answer, and the socket is not up, 4 s later)
  try { config = await api.getConfig(); if (!config.comfyReachable) setTimeout(() => { if (!comfy.connected) checkComfy(); }, 4000); } catch { banner('App server not reachable'); }
  await loadWorkflows();
  loadMemorySettings();
  await loadClaude();
  loadGemma(); // batch 23: not awaited, so a dropped run is restored at once
  await handleLaunchParams();
  // Jobs still active when the page was dropped (Android background): back in
  // the strip and locked, results caught up from /history.
  const back = queue.restore();
  if (back.length) lock.started(back);
  comfy.connect();
  started = true;
  paintThumbs();
  if (back.length) queue.resync();
  // The server watches workflows/ and pushes an event when it changes.
  try { new EventSource('/api/events').addEventListener('workflows', () => loadWorkflows(current?.id)); } catch {}
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { resume(); loadWorkflows(current?.id); } });
  window.addEventListener('pageshow', (e) => { if (e.persisted) resume(); });
  window.addEventListener('focus', resume);
  window.addEventListener('online', resume);
  // Restored jobs belong to the old page's websocket client: poll /history for them.
  setInterval(() => { if (!document.hidden && queue.active.some((i) => i.restored)) queue.resync(); }, 4000);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
start();
// For tests and poking around from DevTools.
window.conceptApp = { loraManager, savePreset, maskSlot, modelThumbs, historyView, isLegacyPreset, choosePreset, comfy, queue, panel, refs, fileInputs, viewer, picker, selectPreset, loadWorkflows,
  lock, resume, connBanner, launchOverlay, gemma: { get status() { return gemmaStatus; }, variations: gemmaVariations, change: changeSheet, pickBest, loadGemma }, claude: { get status() { return claudeStatus; }, sheet: claudeSheet, chat: chatSheet, bar: claudeBar, saveSheet: saveClaudeGraph, fab: claudeFab, settingsSheet, variationsSheet, applyClaude, loadClaude }, promptEditor, nodeView, modelViewer, audioPlayer, videoPlayer, fileSheet, outputPicker, presetChooser, importSheet, openFile, useAsReference, saveToDrive, referencePresets, get workflows() { return workflows; }, get current() { return current; } };
