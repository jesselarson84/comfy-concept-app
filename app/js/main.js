// main.js - wires the pieces together.
//
//  presets (server /api/workflows) --> PromptPanel shows matching controls
//  Generate: for i in 1..N: injectParams(preset, controls, values+seed_i)
//            --> JobQueue.submit --> ComfyClient POST /comfy/prompt
//  websocket events --> JobQueue updates items --> thumbs + viewer re-render
import { $, h, toast, calm } from './ui/dom.js';
import { layout } from './lib/edit-model.js';
import * as api from './api.js';
import { ComfyClient } from './comfy-client.js';
import { JobQueue } from './job-queue.js';
import { injectParams } from './lib/workflow-inject.js';
import { viewUrl, inputViewUrl, posterUrl } from './comfy-client.js';
import { batchSeeds, randomSeed } from './lib/seed.js';
import { PromptPanel } from './ui/prompt-panel.js';
import { ReferenceSlots, slotName } from './ui/reference.js';
import { renderThumbs, asEntry } from './ui/thumbs.js';
import { ModelThumbs } from './ui/model-thumbs.js';
import { Viewer } from './ui/viewer.js';
import { HistoryView, confirmDialog, firstFrame, forgetNoPoster } from './ui/history-view.js';
import { setKeepAwake, setRunStatus, bridge as nativeBridge, has as hasNative, absoluteUrl } from './native.js';
import { clampPresetValues, applyPresetParams, formatPrompt, dropEmptyOptional, outputFactor, isLightRun } from './lib/presets.js';
import { detectControls } from './lib/workflow-detect.js';
import { pickerLayout, WorkflowPicker } from './ui/workflow-picker.js';
import { songNote } from './lib/song-words.js';
import { resolvePresetId, remapReference, isLegacyPreset } from './lib/legacy-presets.js';
import { choosePreset, isUsable, isAiWorkflow } from './lib/preset-choice.js';
import { FileInputs, FILE_NAME } from './ui/file-inputs.js';
import { MaskSlot } from './ui/mask-editor.js';
import { CornerSlot } from './ui/corner-editor.js';
import { fileKind, resultParts, mainFile } from './lib/outputs.js';
import { deleteThumb, thumbKey, clearKidCaches } from './lib/thumb-cache.js';
import { ModelViewer } from './ui/model-viewer.js';
import { AudioPlayer } from './ui/audio-player.js';
import { RetakeView } from './ui/retake.js';
import { RETAKE_PRESET, RETAKE_NODES, canRetake } from './lib/retake.js';
import { MusicView, nameDialog } from './ui/music-view.js';
import { MusicBar } from './ui/music-bar.js';
import { songMeta, songsOf, isSongEntry, titleOf as songTitle, titlesFor } from './lib/songs.js';
import { ProjectBoard } from './ui/project-board.js';
import { SectionRecent } from './ui/section-recent.js';
import { kindOf, matchLength } from './lib/board.js';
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
import { pc, onPc, check as pcAnswers, guardPc } from './lib/pc.js';
import { FileKeeper } from './lib/keep-files.js';
import { infoFor } from './lib/setting-info.js';
import { NodeView } from './ui/node-view.js';
import { SavePresetSheet } from './ui/save-preset.js';
import { textEncoderOnCpu, tiledVaeDecode, hasVaeDecode, wantTiledDecode, isOom } from './lib/memory-options.js';
import { withUpscale, pickUpscaleModel, RESOLUTIONS } from './lib/resolution.js';
import { ProjectChip, ProjectSheet, loadProjects, projectsCache, projectLabel, getCurrentProject, getCurrentFolder } from './ui/projects.js';
import { PcCard, AwayCard } from './ui/pc-card.js';
import { BatchSheet, rowsOf, nextClockTime, clockLabel } from './ui/batch-sheet.js';
import { ClaudeSheet, ChatSheet, VariationsSheet, downscale, downscaleBlob, claudeLogo } from './ui/claude.js';
import { VariationsSheet as QwenVariationsSheet, ChangeSheet, BestTakeSheet, qwenIcon, clipSheet, blobBase64 } from './ui/qwen.js';
import { LaunchOverlay } from './ui/comfy-launch.js';
import { ActionMenu } from './ui/action-menu.js';
import { speechSupport } from './lib/speech.js';
import { SettingsSheet, resetOnClose } from './ui/settings-sheet.js';
import { aspectLabel } from './lib/aspect.js';
import { LoraRow, installedLoras } from './ui/lora-picker.js';
import { injectLoras } from './lib/loras.js';
import { LoraManager } from './ui/lora-manager.js';
import { Builds3D } from './ui/builds3d.js';
import { NotionLists, retryRow } from './ui/notion-lists.js';
import { Shell } from './ui/shell.js';
import { SECTIONS, sectionByKey, sectionOfPreset, sectionPreset, runningSections } from './lib/sections.js';
import { EditsView } from './ui/editor/edits-view.js';
import { installFocusScroll } from './ui/viewport.js';
installFocusScroll();

/** Batch 36: the session pictures Qwen is checking right now (auto-check). */
const checking = new Set();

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
  localStorage.removeItem('loraPicks.v1');
  localStorage.removeItem('conceptSlots.v1'); // SLOTS_STORE
}
try { sessionStorage.setItem('conceptAlive', '1'); } catch { /* private mode */ }
const panel = new PromptPanel();
// Batch 29: LoRAs (picker under the prompt). Batch 31: "Train new" opens the LoRA Manager's Train tab.
const loraRow = new LoraRow({ root: $('#lora-row'), onTrain: () => openLoras({ tab: 'train', family: loraRow.family }) });
const refs = new ReferenceSlots($('#refs'), comfy);
const fileInputs = new FileInputs($('#file-inputs'), comfy, {
  onChange: () => saveSlots(),
  // Batch 44: a slot's "From Comfy UI": a 3D model, video or sound from Files is copied into ComfyUI's input folder
  fromComfy: (slot, upload) => outputPicker.open({ kind: slot.kind, onPick: async (m) => {
    try {
      const r = await fetch(viewUrl(m)); if (!r.ok) throw new Error(`Could not load ${m.filename} (${r.status})`);
      await upload(new File([await r.blob()], m.filename, { type: slot.kind === '3d' ? 'model/gltf-binary' : r.headers.get('content-type') || '' }));
    } catch (e) { toast(e.message, 6000); }
  } }),
});
// Inpaint presets (manifest.mask): the painted mask for the picture in mask.image.
const maskSlot = new MaskSlot($('#mask-slot'), comfy, () => saveSlots());
// Batch 39: Photo to Texture (manifest.corners): four corners marked on the picture.
const cornerSlot = new CornerSlot($('#corner-slot'), () => saveSlots());
const paintCorners = () => { const k = current?.ok ? current.ai?.corners || null : null; cornerSlot.render(k, k ? refs.values[k.image] : null, current?.ai?.info?.corners); };
const paintMask = () => { const m = current?.ok ? current.ai?.mask || null : null; maskSlot.render(m, m ? refs.values[m.image] : null); paintCorners(); saveSlots(); };
refs.onChange = paintMask;
let workflows = [];
let config = {};
let current = null;
// One run at a time (lib/run-lock.js): Run stays disabled until the run's jobs
// are all finished or cancelled; Cancel stays active; no preset switching.
const lock = new RunLock();
const isLocked = () => lock.locked() || queue.active.length > 0;
const busy = () => { toast('Running'); };
// Batch 11: the project chip (top of the form) and "Move to project".
const projectChip = new ProjectChip($('#project-row'), { onPaint: () => paintShell() });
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
// The frame (ui/shell.js) is made further down; until then nothing paints it.
let shell = null;
// Nodes is one line inside Settings (ui/settings-sheet.js shows this button there).
const nodesBtn = h('button.btn.st-nodes', { type: 'button', id: 'btn-canvas', 'aria-pressed': 'false', 'aria-controls': 'node-view', title: 'Node view (ComfyUI canvas)' },
  h('i.i.i-nodes', { 'aria-hidden': 'true' }), h('span', {}, h('b', {}, 'Open the node view'), h('small', {}, "ComfyUI's own graph for the preset on the form.")), h('i.i.i-chevron-right', { 'aria-hidden': 'true' }));
const nodeView = new NodeView({
  button: nodesBtn, host: $('#node-view'),
  graph: () => (current?.ok && current.workflow ? { id: current.id, label: current.label, workflow: current.workflow } : null),
  beforeShow: async () => { await leaveSettings(); if (historyView.on) await leaveHistory(); if (loraManager.on) loraManager.close(true); if (builds3d.on) builds3d.close(true); if (musicView.on) musicView.close(true); if (projectBoard.on) projectBoard.close(true); if (editsView.on) await leaveEdits(); },
  onChange: () => { picker.close(); paintThumbs(); paintShell(); },
});
// Batch 40: warm up the hidden ComfyUI frame after the app has loaded, so Nodes opens fast.
// Tablet: always. Phone: only on Wi-Fi without Data Saver (the download is several MB).
// Never on a Kid mode device (the page is closed there) and never before the PC said so.
setTimeout(function warmNodes() {
  const c = navigator.connection || {};
  const tablet = matchMedia('(min-width: 700px)').matches;
  if (!tablet && !(c.type === 'wifi' && !c.saveData)) return;
  if (c.saveData) return;
  if (document.body.classList.contains('kid-pending')) { setTimeout(warmNodes, 2000); return; }
  if (document.body.classList.contains('kid-mode')) return;
  try { nodeView.warm(); } catch { /* the first tap loads it */ }
}, 4000);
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

/** After Reuse on a phone: Files covers the form, so close it and show what was loaded. On a tablet Files stays. */
async function formAfterReuse() {
  if (!historyView.on || matchMedia('(min-width: 700px)').matches) return;
  await afterBack(); // the picture's own Back entry goes first
  if (historyView.on) { historyView.close(); await afterBack(); }
  $('#prompt').scrollIntoView({ block: 'center' });
}

/** Made in desktop ComfyUI (the PC still has its workflow). */
const isPcJob = (meta) => String(meta?.workflow || '').startsWith('desktop:') && !!meta?.promptId;
/** The preset that made a result, by today's id. */
const presetOf = (meta) => resolvePresetId(meta?.legacyWorkflow || meta?.workflow, workflows);
const presetGone = (meta) => { const id = presetOf(meta); return !!id && !workflows.some((w) => w.id === id); };

const viewer = new Viewer({
  onFavorite: (it) => (it.historyId ? api.patchHistory(it.historyId, { favorite: it.favorite }).then((r) => { historyView.syncFavorite?.(it.historyId, it.favorite); return r; }) : Promise.reject(new Error('not saved yet'))),
  // Batch 43: async, so Change it / Re-roll wait for a PC job's workflow to load before they change the form.
  onReuse: async (it, opts = {}) => {
    if (isLocked()) return busy(); // Reuse rewrites the form: wait for the run to end
    // Batch 12: a job made in desktop ComfyUI: open its own workflow (kept by the server).
    if (isPcJob(it.meta)) return await openPcJob(it.meta.promptId, { follow: false });
    // Switch back to the preset that made it (if it still exists). Results made
    // with the retired Fast concept / From reference image presets map to the
    // Klein 4B presets (lib/legacy-presets.js; history.json is not rewritten).
    if (presetGone(it.meta)) {
      panel.reuse({ prompt: it.meta.prompt, negative: it.meta.negative, seed: it.meta.seed }, opts);
      toast('The preset that made this is gone; only its prompt and seed were loaded', 6000);
      if (!opts.keepRandom) await formAfterReuse();
      return false;
    }
    const wid = presetOf(it.meta);
    if (wid && wid !== current?.id) selectPreset(wid);
    loadInputs(it.meta || {});
    panel.reuse(it.meta || {}, opts); // Batch 42: a re-roll keeps the seed mode (opts.keepRandom)
    // batch 29; batch 40 (item 201): missing LoRA files are dropped. [] = made without one; not recorded (older results) = the picks stay
    if (Array.isArray(it.meta?.loras)) loraRow.restore(it.meta.loras);
      // Batch 43: a re-roll does not keep the old seed, so it does not name it.
    if (!opts.keepRandom) await formAfterReuse();
    if (!opts.keepRandom) toast(it.meta?.seed !== undefined && it.meta?.seed !== null ? `Prompt + seed ${it.meta.seed} loaded` : 'Prompt loaded');
    return true;
  },
  onUseAsReference: (it) => useAsReference(it.image, it.historyId),
  onBuild3d: (it) => openBuilds3d({ picture: it.image }), // COMFY-617
  onMove: async (it) => { const ok = await moveToProject([it.historyId]); if (ok) historyDirty = true; return ok; },
  // Batch 10: one Save - the Drive folder sheet, with "Save to this phone instead".
  onSave: (it) => saveToDrive(it.image, 'image', { phone: () => viewer.save() }),
  labelOf: (id) => labelOf(id),
  // Batch 9: a tag under the picture -> History searched for it.
  // Batch 16: ⋮ Ask Claude about this (only while Use Claude is on). Batch 31: opens the one chat with this picture.
  onAskClaude: (it) => openChat({ screen: viewerScreen(it) }),
  claudeOn: () => claudeOn(),
  // Batch 23: rewrites this result's prompt from your notes (Make more → Change it…). Batch 36: Qwen.
  onChangeIt: (it) => openChangeIt(it),
  qwenOn: () => qwenOn(),
  // Batch 36: auto-check found a problem -> Keep (hides it) or Re-roll (a new seed, one picture).
  onKeep: (it) => { if (it.rank) it.rank.kept = true; paintThumbs(); },
  onReroll: (it) => reroll(it),
  // Batch 19: a result of a Claude workflow that is not saved yet -> Save workflow as preset.
  claudeUnsaved: (it) => !!it?.meta?.claudeGraph?.graph && !claudeSaved(it.meta.claudeGraph.key),
  onSaveWorkflow: (it) => saveClaudeWorkflow(it.meta.claudeGraph),
  onTag: (tag) => { (historyView.on ? Promise.resolve() : openFiles()).then(() => historyView.searchTag(tag)); },
  // Trash in the viewer: this one picture, from the PC (History entries hold one picture each).
  onSendToEditor: (it) => editsView.send(it.image, { historyId: it.historyId }),
  onDelete: async (it) => {
    const r = await api.deleteHistory([it.historyId]);
    if (r.refused.length) { toast(`Not deleted: ${r.refused[0].reason}`, 8000); return false; }
    for (const q of queue.items) if (q.historyId === it.historyId) q.deleted = true;
    goneIds.add(it.historyId);
    toast('Deleted');
    historyDirty = true;
    return true;
  },
});
let historyDirty = false;
viewer.onClose = () => { paintThumbs(); if (historyDirty && historyView.on) historyView.load(); historyDirty = false; };
// 3D tiles: preview stills rendered once (one shared offscreen renderer, lazy) and cached on this device.
const modelThumbs = new ModelThumbs();
// A 3D still rendered here (the PC had no poster yet) goes to the PC once, so Files is fast on every device after.
const postersSent = new Set();
modelThumbs.onPoster = (f, blob) => { const k = `${f.subfolder || ''}/${f.filename}`; if (postersSent.has(k) || (f.type || 'output') !== 'output') return; postersSent.add(k); api.uploadPoster(f, blob).catch(() => {}); };
// History (batch 5): a top bar toggle like the node view; the top bar stays put.
const historyView = new HistoryView((getItems, i) => viewer.open(getItems, i), (f, meta) => openFile(f, meta), {
  modelThumbs, browse: (list, i) => browse(list, i), host: $('#history-host'),
  onBoard: () => openBoard(),
  onOpenEdit: async (id) => { await leaveHistory(); await editsView.open({ replace: true }); await editsView.openEdit(id); },
  onChange: () => { picker.close(); paintThumbs(); paintShell(); },
  // Batch 9: model names for History search / filters / stats (old ids map to today's presets).
  labelOf: (id) => labelOf(id),
  // Batch 11: selection bar "Move to project".
  onMove: (ids, target) => moveToProject(ids, target),
  // Batch 43: a deleted project / folder: the chip must not keep saying "Saves to <deleted>"
  onScopeDeleted: () => loadProjects().catch(() => {}).then(() => projectChip.paint()),
  // Batch 31: no Claude button in the selection bar: the Claude button (bottom right) reads the selection.
});
/**
 * Open Files under the top bar (the fifth tile): everything that was made, of every kind,
 * in its projects and folders, with the project being worked in opened.
 */
async function openFiles() {
  historyView.setScope({ title: 'Files', openKey: getCurrentProject() });
  if (historyView.on) { historyView.render(); paintShell(); return; }
  // Switching over from another page: take over its Back entry instead of stacking a new one.
  const replace = nodeView.on || loraManager.on || builds3d.on || editsView.on || musicView.on || projectBoard.on;
  if (editsView.on) await leaveEdits();
  await leaveSettings();
  if (nodeView.on) nodeView.hide(true);
  if (loraManager.on) loraManager.close(true);
  if (builds3d.on) builds3d.close(true);
  if (musicView.on) musicView.close(true); if (projectBoard.on) projectBoard.close(true);
  await historyView.open({ replace });
}

// ---- Batch 31: the LoRA Manager (top bar toggle like Files) ---------------------------
const loraManager = new LoraManager({
  host: $('#lora-host'), toast: (m, ms) => toast(m, ms),
  onChange: () => { picker.close(); paintThumbs(); pollTraining(); paintShell(); },
  onLorasChanged: () => loraRow.setWorkflow(current),
  claudeOn: () => claudeOn(),
  // batch 32: training pictures from ComfyUI's results (several at once)
  fromComfy: (max, onPickMany) => outputPicker.open({ session: sessionImages, multi: true, max, onPickMany }),
  // batch 41: the guided builder makes its pictures with the presets and the queue (see builderGenerate)
  generate: (job) => builderGenerate(job), queue, comfy,
  // batch 50: "Move to project" in a build's menu uses the same project sheet as Files
  pickProject: () => projectSheet.pick({ title: 'Move build to…', move: true }), projectName: (id) => projectLabel(id),
  // batch 54: tap a build picture: the Files viewer (swipe through the set, pinch, close), bare: no Reuse / Favorite / Delete
  openPictures: (getItems, index) => viewer.open(getItems, index, { bare: true }),
});
/** Open the LoRA Manager (switching over from Files or the node view takes over their Back entry). */
async function openLoras(o = {}) {
  let replace = false;
  await leaveSettings();
  if (historyView.on) { await leaveHistory(); replace = true; }
  if (nodeView.on) { nodeView.hide(true); replace = true; }
  if (builds3d.on) { builds3d.close(true); replace = true; }
  if (musicView.on) { musicView.close(true); replace = true; }
  if (projectBoard.on) { projectBoard.close(true); replace = true; }
  if (editsView.on) { await leaveEdits(); replace = true; }
  await loraManager.open({ ...o, replace });
}

// ---- COMFY-617: 3D builds: one item of a picture becomes a Blender model --------------
const builds3d = new Builds3D({
  host: $('#build3d-host'),
  onChange: () => { picker.close(); paintThumbs(); paintShell(); },
  fromComfy: (onPick) => outputPicker.open({ session: sessionImages, onPick }),
  chooseFolder: () => driveSheet.choose('3d'), rememberFolder: (folder) => rememberFolder('3d', folder),
  claude: () => claudeStatus,
  // The other two ways to a model are 3D presets: the section's last one, and Texture a Model.
  onQuick: async () => { if (isLocked() && formElsewhere()) return busy(); section = 'd3'; if (pickSectionPreset('d3')) await goCreate(); },
  canTexture: () => !!texturePreset(),
  onTexture: async () => { const w = texturePreset(); if (!w) return; if (isLocked()) return busy(); selectPreset(w.id); await goCreate(); },
});
const texturePreset = () => workflows.find((w) => usable(w) && /texture a model/i.test(w.label || ''));
/** Open the 3D builds; picture: start a new one with it (a picture's menu > Build in Blender). */
async function openBuilds3d({ picture = null } = {}) {
  let replace = false;
  if (!viewer.root.hidden) { viewer.close(); await afterBack(); }
  await leaveSettings();
  if (historyView.on) { await leaveHistory(); replace = true; }
  if (nodeView.on) { nodeView.hide(true); replace = true; }
  if (loraManager.on) { loraManager.close(true); replace = true; }
  if (editsView.on) { await leaveEdits(); replace = true; }
  if (musicView.on) { musicView.close(true); replace = true; }
  if (projectBoard.on) { projectBoard.close(true); replace = true; }
  await builds3d.open({ picture, replace });
}

// ---- the video editor: the Edit tab (a top bar toggle like Files) ---------------------
const editsView = new EditsView({
  host: $('#edit-host'),
  onChange: () => { picker.close(); paintThumbs(); paintShell(); },
  openResult: (f, meta) => openFile(f, meta),
  onExported: () => { if (historyView.on) historyView.load(); },
});
/** Leaving the Edit tab for another section: its Back entries go first. */
async function leaveEdits() {
  if (editsView.editor.isOpen) { editsView.backToList(); await afterBack(); }
  editsView.close(true);
}
/** Open the video editor's list of edits (switching over from another page takes over its Back entry). */
async function openEdits() {
  if (editsView.on) return;
  let replace = false;
  await leaveSettings();
  if (historyView.on) { await leaveHistory(); replace = true; }
  if (nodeView.on) { nodeView.hide(true); replace = true; }
  if (loraManager.on) { loraManager.close(true); replace = true; }
  if (builds3d.on) { builds3d.close(true); replace = true; }
  if (musicView.on) { musicView.close(true); replace = true; }
  if (projectBoard.on) { projectBoard.close(true); replace = true; }
  await editsView.open({ replace });
}

// ---- The Music section's own pages and the player that stays (ui/music-view.js, ui/music-bar.js) ----
const musicBar = new MusicBar({
  host: $('#mbar-host'),
  onOpen: () => audioPlayer.openSong(),
  onFavorite: (song) => musicView.favorite(song),
  onPlayed: () => { if (musicView.on) musicView.render(); },
  onChange: () => musicView.paintPlaying(),
});
const musicView = new MusicView({
  host: $('#music-host'), bar: musicBar, search: $('#music-q'),
  projects: () => (projectsCache()?.projects || []).map((p) => ({ id: p.id, name: p.name })),
  currentProject: () => getCurrentProject(),
  labelOf: (id) => labelOf(id),
  onChange: () => { picker.close(); paintShell(); },
  onCreate: () => goPage('create'),
  hooks: {
    canRetake, onRetake: (f, meta) => retakeView.open(f, meta),
    onOpen: (song, list, from) => openSong(song, { list: () => list, from, play: true }),
    onFavorite: (meta) => favoriteFile(meta), onRename: (f, meta) => renameSong(f, meta),
    onDelete: (f, meta) => deleteFileResult(f, meta),
    onMove: (ids) => moveToProject(ids),
    onSave: (f) => fileHooks.onSave(f), onShare: (f) => fileHooks.onShare(f), onEdit: (f, meta) => fileHooks.onEdit(f, meta),
  },
});
$('#music-create').addEventListener('click', () => goPage('create'));
// The video editor and the retake screen play sound of their own: the song steps aside.
new MutationObserver(() => { if (document.body.classList.contains('editor-open')) musicBar.pause(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
/** Open Music's Listen page (switching over from another page takes over its Back entry). */
async function openMusic(o = {}) {
  let replace = false;
  if (!musicView.on) {
    await leaveSettings();
    if (historyView.on) { await leaveHistory(); replace = true; }
    if (nodeView.on) { nodeView.hide(true); replace = true; }
    if (loraManager.on) { loraManager.close(true); replace = true; }
    if (builds3d.on) { builds3d.close(true); replace = true; }
    if (editsView.on) { await leaveEdits(); replace = true; }
    if (projectBoard.on) { projectBoard.close(true); replace = true; }
  }
  await musicView.open({ ...o, replace });
}

// ---- The project board and its hand-offs (ui/project-board.js, lib/board.js) -----------------
// The board shows the project being worked in. A hand-off takes one of its items to another
// section: the picture goes into that section's picture slot, a clip sets the length of the
// music made for it. What is made then keeps `source` = the item it came from, so the board
// can show "made from" and "already made from it".
let handoff = null; // { preset, source, text, thumb }: what the form is making something from
const handoffBar = $('#handoff');
function paintHandoff() {
  const on = !!handoff && handoff.preset === current?.id;
  handoffBar.hidden = !on;
  if (!on) { handoffBar.replaceChildren(); return; }
  const img = h('img', { src: handoff.thumb, alt: '' });
  img.addEventListener('error', () => img.remove(), { once: true });
  handoffBar.replaceChildren(img, h('span.handoff-t', {}, h('small', {}, handoff.kicker), h('b', {}, handoff.text), handoff.note ? h('small', {}, handoff.note) : null),
    h('button.icon-btn', { type: 'button', 'aria-label': 'Not from this any more', dataset: { act: 'handoff-clear' }, onclick: () => { handoff = null; paintHandoff(); } }, h('i.i.i-x', { 'aria-hidden': 'true' })));
}
/** A clip's length in seconds (0: it could not be read). */
const clipLength = (f) => new Promise((done) => {
  const v = document.createElement('video'); let over = false;
  const end = (n) => { if (over) return; over = true; v.removeAttribute('src'); v.load?.(); done(Number.isFinite(n) && n > 0 ? n : 0); };
  v.preload = 'metadata'; v.muted = true;
  v.addEventListener('loadedmetadata', () => end(v.duration)); v.addEventListener('error', () => end(0));
  setTimeout(() => end(0), 8000);
  v.src = viewUrl(f);
});
const boardThumb = (e) => { const f = mainFile(e) || e.images[0]; return posterUrl(f, { v: f.v ?? e.promptId ?? e.id }); };
async function handOff(e, x, anchor) {
  const kind = kindOf(e), f = mainFile(e);
  if (x.target === 'editor') return editsView.send(f, { historyId: e.id });
  if (x.target === 'cover') return coverFromBoard(e, anchor);
  if (isLocked()) return busy();
  if (x.target === 'music') {
    // The Music preset last used, when it has a length to set; else the first one that has.
    const last = workflows.find((w) => w.id === localStorage.getItem(sectionKey('music')));
    const takes = (w) => usable(w) && sectionOfPreset(w) === 'music' && w.subgroup === 'Music' && !!w.ai?.params?.seconds;
    const w = takes(last) ? last : pickerLayout(workflows).flatMap((l) => [...l.subs.flatMap((s) => s.rows), ...l.rows]).find(takes);
    if (!w) return toast('No music preset with a length is installed yet', 5000);
    const sec = await clipLength(f);
    selectPreset(w.id);
    await goCreate();
    const lim = w.ai.params.seconds, len = matchLength(sec, lim);
    if (len) panel.setParam('seconds', len);
    handoff = { preset: w.id, source: e.id, thumb: boardThumb(e), kicker: 'Music for the clip', text: `${String(e.prompt || 'Clip').replace(/\s+/g, ' ').trim().slice(0, 60)}${sec ? ` · ${fmtClock(sec)}` : ''}`,
      note: !len ? 'The length of the clip could not be read: set it yourself' : Math.round(sec) !== len ? `Length is set to ${fmtClock(len)}, the ${len < sec ? 'longest' : 'shortest'} this preset makes` : 'Length is set to match' };
    paintHandoff();
    return;
  }
  // A picture into a section: the presets of that section that take one.
  const img = e.images?.[0];
  if (!img) return;
  const list = workflows.filter((w) => takesPicture(w) && sectionOfPreset(w) === x.target);
  if (!list.length) return toast(`No ${sectionByKey(x.target).label} preset takes a picture yet`, 5000);
  const go = async (w) => {
    if (isLocked()) return busy();
    selectPreset(w.id);
    await goCreate();
    const ref = await refs.useImage(refs.targetNode(), img);
    if (!ref) return;
    refSources.set(ref, e.id);
    handoff = { preset: w.id, source: e.id, thumb: boardThumb(e), kicker: { video: 'Video from this picture', d3: '3D model from this picture', image: 'Made from this picture' }[x.target], text: w.short || w.label, note: 'The picture is loaded below' };
    paintHandoff();
  };
  if (list.length === 1) return go(list[0]);
  presetChooser.open(list, async (w) => { await afterBack(); await go(w); }, { title: x.label, preview: h('img', { src: boardThumb(e), alt: '' }) });
}
const fmtClock = (s) => { const t = Math.max(0, Math.round(s)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
/** "Use as cover art": pick one of the project's songs from a menu on the button. */
const coverMenu = new ActionMenu();
function coverFromBoard(e, anchor) {
  const songs = projectBoard.board.audio.slice(0, 12);
  if (!songs.length) return toast('There are no songs in this project yet', 4000);
  coverMenu.open(anchor, [{ title: 'Cover art for', items: songs.map((s) => ({ act: 'cover-for', icon: 'i-music', label: songTitle(s, mainFile(s)), fn: async () => {
    try { await api.coverAction(mainFile(s), 'use', e.images[0]); toast('Cover art set'); paintThumbs(); if (musicView.on || musicBar.on) musicView.load(); projectBoard.load(); } catch (err) { toast(err.message, 6000); }
  } })) }]);
}
const projectBoard = new ProjectBoard({
  host: $('#board-host'),
  project: () => boardProject(),
  labelOf: (id) => labelOf(id),
  onChange: () => { picker.close(); paintShell(); },
  hooks: {
    onOpen: (e, list) => openBoardItem(e, list),
    onNew: async (key) => { if (formElsewhereOf(key) && isLocked()) return busy(); await goSection(key); },
    onHandOff: (e, x, anchor) => handOff(e, x, anchor),
    onOpenEdit: async (id) => { projectBoard.close(true); await editsView.open({ replace: true }); await editsView.openEdit(id); },
    onFiles: () => openFiles(),
    onSwitch: async (anchor) => { await projectChip.open(anchor); paintShell(); if (projectBoard.on) projectBoard.open(); },
  },
});
const boardProject = () => { const id = getCurrentProject(); return id ? { id, name: projectLabel(id).split(' › ').at(-1) } : null; };
const sectionRecent = new SectionRecent({
  host: $('#sec-recent'), project: boardProject,
  hooks: { onOpen: (e, list) => openBoardItem(e, list), onBoard: () => openBoard(), onOpenEdit: async (id) => { await editsView.open(); await editsView.openEdit(id); }, onEditor: () => goPage('editor'), onBuild: () => goPage('build') },
});
sectionRecent.load();
const formElsewhereOf = (key) => !!current && sectionOfPreset(current) !== key;
/** Open a board item in its viewer or player; list: its row, to swipe through. */
function openBoardItem(e, list) {
  const part = (x) => {
    const f = mainFile(x);
    if (f) return { file: f, meta: { prompt: x.prompt, seed: x.seed, workflow: x.workflow, legacyWorkflow: x.legacyWorkflow, params: x.params, steps: x.steps, retake: x.retake, tags: x.tags || null, historyId: x.id, favorite: x.favorite, title: x.title, autoTitle: x.autoTitle, other: x.other } };
    return { key: x.id, historyId: x.id, image: x.images[0], lqip: x.lqip, favorite: x.favorite, count: x.images.length, status: 'done', at: x.createdAt, project: x.project ?? null, folder: x.folder || '',
      meta: { prompt: x.prompt, negative: x.negative, seed: x.seed, workflow: x.workflow, legacyWorkflow: x.legacyWorkflow, width: x.width, height: x.height, steps: x.steps, strength: x.strength, reference: x.reference, action: x.action, parent: x.parent, promptId: x.promptId, claudeGraph: x.claudeGraph,
        params: x.action ? undefined : x.params, aspect: x.aspect, res: x.res, loras: x.loras, mask: x.mask, corners: x.corners, inputs: x.inputs } };
  };
  const items = list.map(part);
  browse(items, Math.max(0, list.indexOf(e)));
}
/** Open the project board (the project card; switching over from another page takes over its Back entry). */
async function openBoard() {
  let replace = false;
  if (!projectBoard.on) {
    await leaveSettings();
    if (historyView.on) { await leaveHistory(); replace = true; }
    if (nodeView.on) { nodeView.hide(true); replace = true; }
    if (loraManager.on) { loraManager.close(true); replace = true; }
    if (builds3d.on) { builds3d.close(true); replace = true; }
    if (editsView.on) { await leaveEdits(); replace = true; }
    if (musicView.on) { musicView.close(true); replace = true; }
  }
  await projectBoard.open({ replace });
}

// ---- The frame: four sections, their pages, the project card (ui/shell.js) ------------
// A section is what you are making (Image, Video, Music, 3D). It follows the preset on the
// form, and picking a section puts that section's last-used preset on the form.
let section = 'image';
const sectionKey = (key) => `preset:${key}`;
/** The page on screen: 'create' (the form) or the full page that covers it. */
function activePage() {
  if (document.body.classList.contains('settings-on')) return 'settings';
  if (nodeView.on) return 'nodes';
  if (historyView.on) return 'files';
  if (loraManager.on) return 'loras';
  if (musicView.on) return 'listen';
  if (projectBoard.on) return 'board';
  if (editsView.on) return 'editor';
  if (builds3d.on) return 'build';
  return 'create';
}
let devicesJobs = [];
/** The other devices' jobs that are still going, as far as this page knows. */
const jobsElsewhere = () => devicesJobs.filter((j) => { const it = queue.byPrompt.get(j.promptId); return it ? it.other && ['queued', 'running'].includes(it.status) : !j.mine; });
function shellStatus() {
  const n = queue.active.length + jobsElsewhere().length;
  if (n) return { text: n === 1 ? 'Making 1 result' : `Making ${n} results`, tone: 'busy' };
  if (training?.running) return { text: 'Training a LoRA', tone: 'busy' };
  if (pc.away) return { text: '', tone: '' }; // COMFY-630
  if (config && config.comfyReachable === false && !comfy.connected) return { text: 'The PC is not answering', tone: 'off' };
  return { text: 'PC ready', tone: '' };
}
let followChat = null; // set once the Claude panel exists
function paintShell() {
  if (!shell) return;
  const p = getCurrentProject();
  shell.paint({ section, page: activePage(), project: p ? { name: projectLabel(p, getCurrentFolder()).split(' › ').at(-1) } : null,
    running: runningSections([...queue.active, ...jobsElsewhere()].map((i) => ({ workflow: i.meta?.workflow })), workflows), status: shellStatus() });
  sectionRecent.show(section);
  // An open Claude panel on a Create page follows a move to another section's Create page.
  followChat?.();
}
/** Back to the form: close whichever full page is open. */
async function goCreate() {
  if (settingsSheet.isOpen) settingsSheet.close();
  else if (nodeView.on) nodeView.hide();
  else if (historyView.on) historyView.close();
  else if (loraManager.on) loraManager.close();
  else if (builds3d.on) builds3d.close();
  else if (musicView.on) musicView.close();
  else if (projectBoard.on) projectBoard.close();
  else if (editsView.on) editsView.close();
  else return;
  await afterBack();
}
/** The form shows a preset of another section and a run holds it there (no preset switching while it runs). */
const formElsewhere = () => !!current && sectionOfPreset(current) !== section;
async function goPage(page) {
  if (page === 'create') {
    if (formElsewhere()) { if (isLocked()) return busy(); if (!pickSectionPreset(section)) return; }
    return goCreate();
  }
  if (page === 'listen') return openMusic({ page: 'home' });
  if (page === 'loras') return loraManager.on ? null : openLoras();
  if (page === 'editor') return openEdits();
  if (page === 'build') return builds3d.on ? null : openBuilds3d();
}
/** Put the section's preset on the form (the one last used there). false: it has none that can run. */
function pickSectionPreset(key) {
  // first choice: the one last used there; else the first in the order the list shows them
  const listed = pickerLayout(workflows).flatMap((l) => [...l.subs.flatMap((x) => x.rows), ...l.rows]);
  const w = sectionPreset(listed, key, localStorage.getItem(sectionKey(key)), usable);
  if (!w) { toast(`No ${sectionByKey(key).label} preset is installed yet`, 5000); return false; }
  selectPreset(w.id);
  return true;
}
/** A tap on a section: its Create page, with the preset last used there. */
async function goSection(key) {
  if (key === section && activePage() === 'create') return;
  const had = current && sectionOfPreset(current) === key;
  section = key;
  picker.close();
  // While a run holds the form on another section's preset, the section opens on its other page (LoRAs, Editor, Listen, Build).
  if (!had && (isLocked() || !pickSectionPreset(key))) { paintShell(); return goPage(sectionByKey(key).pages[1][0]); }
  paintShell();
  await goCreate();
}
shell = new Shell({
  rail: $('#rail'), bnav: $('#bnav'), topbar: $('.topbar'), settings: $('#btn-settings'),
  onSection: (key) => goSection(key), onPage: (page) => goPage(page),
  onFiles: () => openFiles(), onBoard: () => openBoard(),
  onSwitchProject: async (anchor) => { await projectChip.open(anchor); paintShell(); if (historyView.on) openFiles(); if (projectBoard.on) projectBoard.open(); },
});
queue.addEventListener('change', (() => { let n = -1; return () => { const now = queue.active.length + jobsElsewhere().length; if (now !== n) { n = now; paintDevices(); } }; })());
// A song that just finished shows up on the Music pages without a reload.
queue.addEventListener('change', (() => { let n = -1; return () => { const done = queue.items.filter((i) => i.status === 'done' && i.historyId).length; if (done !== n) { const first = n < 0; n = done; if (!first && musicView.on) musicView.load(); if (!first && projectBoard.on) projectBoard.load(); if (!first) sectionRecent.load(); } }; })());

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
      ...(loraManager.on ? [] : [h('button.btn', { type: 'button', dataset: { act: 'open-queue' }, onclick: () => openLoras({ tab: 'queue' }) }, 'Queue')])); // Batch 43: no "null" text when the LoRA screen is open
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
// Delete: audio, video, 3D and other results can be deleted from where they open, like pictures
// (before, only Files' long-press selection could, which was hard to find on a phone).
const fileHooks = { onEdit: (f, meta) => editsView.send(f, meta || {}), onSave: (f) => saveToDrive(f, fileKind(f), { phone: () => downloadFile(f) }), onShare: (f) => shareFile(f), onDelete: (f, meta) => deleteFileResult(f, meta), onFavorite: (meta) => favoriteFile(meta), onRename: (f, meta) => renameSong(f, meta),
  // Batch 44: audio cover art: pick one of the app's pictures as the cover; Files / tiles refresh after a change
  onPickCover: (f, done) => outputPicker.open({ session: sessionImages, onPick: (pic) => done(pic) }), onCoverChange: () => { paintThumbs(); if (historyView.on) historyView.load(); if (musicView.on || musicBar.on) musicView.load(); if (projectBoard.on) projectBoard.load(); sectionRecent.load(); } };
/** Favorite from a player's ⋮: the star is the result's (all its files), like the picture viewer's. */
async function favoriteFile(meta) {
  const fav = !meta.favorite;
  try { await api.patchHistory(meta.historyId, { favorite: fav }); } catch (e) { toast('Could not save favorite: ' + e.message); return; }
  meta.favorite = fav;
  for (const q of queue.items) if (q.historyId === meta.historyId) q.favorite = fav;
  historyView.syncFavorite(meta.historyId, fav);
  if (musicView.on || musicBar.on) musicView.load(); if (projectBoard.on) projectBoard.load(); sectionRecent.load();
  paintThumbs();
  toast(fav ? 'Added to Favorites' : 'Removed from Favorites');
}
/** COMFY-625: Rename, from the player's ⋮ and from Listen's. An empty name goes back to the one Qwen wrote (or the first line). */
async function renameSong(f, meta) {
  const name = await nameDialog('Name this song', songTitle(meta, f).replace(/ · \d+$/, ''));
  if (name === null) return;
  let e;
  try { e = await api.patchHistory(meta.historyId, { title: name }); } catch (err) { return toast(`Not renamed: ${err.message}`, 6000); }
  songNamed(meta.historyId, { title: e.title, autoTitle: e.autoTitle });
}
/** A song has a new name: every place that shows it. */
function songNamed(historyId, fields) {
  for (const q of queue.items) if (q.historyId === historyId) Object.assign(q.meta, fields);
  audioPlayer.renamed(historyId, fields);
  paintThumbs();
  reloadLists();
}
function reloadLists() {
  if (historyView.on) historyView.load();
  if (musicView.on || musicBar.on) musicView.load();
  if (projectBoard.on) projectBoard.load();
  sectionRecent.load();
}
/** Qwen named a song (the PC says so in /api/events): read the names again. */
async function songsNamed() {
  reloadLists();
  let sessions; try { sessions = await api.getHistory(); } catch { return; }
  const by = new Map(sessions.flatMap((s) => s.entries).filter((e) => e.autoTitle).map((e) => [e.id, e]));
  const show = (id) => { const e = by.get(id); if (e) audioPlayer.renamed(id, { title: e.title, autoTitle: e.autoTitle }); };
  for (const q of queue.items) { const e = by.get(q.historyId); if (e) q.meta.autoTitle = e.autoTitle; }
  show(audioPlayer.meta?.historyId);
  paintThumbs();
}
const goneIds = new Set(); // results deleted from a viewer: browse() skips what is left of them in its list
async function deleteFileResult(f, meta) {
  const what = { audio: 'audio', video: 'video', '3d': '3D model' }[fileKind(f)] || 'file';
  const parts = resultParts(historyView.entries.get(meta.historyId) || asEntry(queue.items.find((q) => q.historyId === meta.historyId) || {}));
  const text = parts.length > 1 ? `Delete all ${parts.length} files of this result from the PC? Their Drive copies go to the Drive trash.` : `Delete this ${what} from the PC? Its Drive copy goes to the Drive trash.`;
  if (!(await confirmDialog(text, 'Delete'))) return false;
  let r;
  try { r = await api.deleteHistory([meta.historyId]); } catch (e) { toast(e.message, 8000); return false; }
  if (r.refused.length) { toast(`Not deleted: ${r.refused[0].reason}`, 8000); return false; }
  deleteThumb(thumbKey(f));
  for (const p of parts) if (p.file) deleteThumb(thumbKey(p.file));
  goneIds.add(meta.historyId);
  if (musicBar.current?.id === meta.historyId) musicBar.stop();
  for (const q of queue.items) if (q.historyId === meta.historyId) q.deleted = true;
  toast('Deleted');
  paintThumbs();
  if (historyView.on) historyView.load();
  if (musicView.on || musicBar.on) musicView.load(); if (projectBoard.on) projectBoard.load(); sectionRecent.load();
  return true;
}
const modelViewer = new ModelViewer(fileHooks);
const audioPlayer = new AudioPlayer({ ...fileHooks, bar: musicBar, isSong, canRetake,
  onRetake: (f, meta) => { audioPlayer.audio.pause(); retakeView.open(f, meta); }, onEdit: (f, meta) => { audioPlayer.audio.pause(); fileHooks.onEdit(f, meta); } });
// COMFY-620: redo one part of a song (ui/retake.js). Its takes run beside the form's own jobs and do not lock Run.
const retakeView = new RetakeView({
  comfy,
  preset: () => workflows.find((w) => w.id === RETAKE_PRESET && w.ok),
  async before() {
    if (await trainingBlocksRun()) return false;
    const w = workflows.find((x) => x.id === RETAKE_PRESET);
    if (w?.availability?.status === 'unavailable') throw new Error(`ACE-Step 1.5 XL cannot run: ${w.availability.reason}`);
    for (const n of RETAKE_NODES) if (!(await comfyHasNode(n))) throw new Error('Retake needs ComfyUI running with the app\'s newest add-on: update the add-on, then restart ComfyUI');
    await beforeComfyQueue(RETAKE_PRESET);
  },
  tune: (workflow) => withMemoryOptions(RETAKE_PRESET, [{ workflow, meta: {} }])[0].workflow,
  async keep(build, meta) {
    const [it] = await queue.submit([{ workflow: build(config.outputSubfolder || ''), meta }]);
    const over = () => ['done', 'error', 'cancelled'].includes(it.status);
    if (!over()) await new Promise((resolve) => { const look = () => { if (over()) { queue.removeEventListener('change', look); resolve(); } }; queue.addEventListener('change', look); });
    if (it.status !== 'done' || !it.files.length) throw new Error(`The take was not saved: ${it.error || 'stopped'}`);
    await it.historyReady;
    return { file: it.files[0], meta: { ...it.meta, historyId: it.historyId } };
  },
  async onKept({ file, meta }) {
    if (historyView.on) historyView.load();
    if (musicView.on || musicBar.on) musicView.load(); if (projectBoard.on) projectBoard.load(); sectionRecent.load();
    retakeView.close();
    await afterBack(); // the player underneath stays open: the new song takes its place
    openFile(file, meta, { play: false });
  },
});
const videoPlayer = new VideoPlayer(fileHooks);
const fileSheet = new FileSheet(fileHooks);
/** Was this made as a song (not a voice, or a sound effect)? */
function isSong(meta) { return isSongEntry(meta, (id) => workflows.find((w) => w.id === resolvePresetId(id, workflows))); }
/** A result as one of Listen's songs (the same key, so the bar knows it is the one it plays). */
function asSong(f, meta) { return songsOf([{ ...meta, id: meta.historyId, files: [f] }], { labelOf })[0]; }
/**
 * COMFY-633: a song plays in one place, the bar; the big player shows it. The bar's own song just goes on
 * (or stays paused) where it is. Another one takes its place: play: start it (default: when music was playing).
 * list() -> the songs around it, what comes next; from: that list's name.
 */
function openSong(song, { list, from = '', play = musicBar.playing, ...opts } = {}) {
  if (!musicBar.isCurrent(song)) musicBar.play(list?.() || [song], song.key, { from, play });
  audioPlayer.openSong(opts);
}
/** Tap on a 3D / audio / video result (session strip or History). opts: { nav, replace, dir } (swipe-nav.js). */
function openFile(f, meta = {}, opts = {}) {
  const k = fileKind(f);
  if (k === '3d' && /\.(glb|gltf)$/i.test(f.filename || '')) return modelViewer.open(f, meta, opts);
  if (k === 'audio') {
    const song = asSong(f, meta);
    if (song && (isSong(meta) || musicBar.isCurrent(song))) { openSong(song, opts); musicView.load(); return; } // load: its cover, star and name as Files has them
    musicBar.pause(); return audioPlayer.open(f, meta, opts);
  }
  if (k === 'video' && /\.(mp4|webm|mov|mkv)$/i.test(f.filename || '')) { musicBar.pause(); return videoPlayer.open(f, meta, opts); }
  return fileSheet.open(f, meta, opts);
}

/**
 * Files: swipe through everything in a folder, not only its pictures. list = the folder's
 * tiles in order (picture items, then { file, meta }); opens list[i]. Pictures open in the
 * picture viewer (it swipes through the run of pictures itself and hands over at its ends);
 * a video / audio / 3D / other file opens its player with a nav to its neighbours. Moving to a
 * neighbour closes the one showing quietly and the next takes over its Back entry, so Back
 * still goes straight back to Files.
 */
function browse(list, i, { replace = false, dir = 0 } = {}) {
  const it = list[i];
  if (!it) return;
  if (replace) {
    if (!viewer.root.hidden) viewer.close(false, { quiet: true });
    for (const p of [modelViewer, audioPlayer, videoPlayer, fileSheet]) if (p.ov.isOpen) p.close({ quiet: true });
  }
  const to = (j, d) => browse(list, j, { replace: true, dir: d });
  const gone = (x) => x.deleted || goneIds.has(x.historyId ?? x.meta?.historyId);
  if (it.image) {
    let a = i, b = i;
    while (a > 0 && list[a - 1].image) a--;
    while (b < list.length - 1 && list[b + 1].image) b++;
    const run = list.slice(a, b + 1);
    // Batch 42: entries deleted since the list was made are skipped.
    const alive = (x) => x && !gone(x);
    const next = (d) => { let j = d < 0 ? a - 1 : b + 1; while (list[j] && !alive(list[j])) j += d < 0 ? -1 : 1; return alive(list[j]) ? j : -1; };
    const edge = { can: (d) => next(d) >= 0, go: (d) => to(next(d), d) };
    viewer.open(() => run, i - a, { edge, replace, dir });
    return;
  }
  const step = (d) => { let j = i + d; while (list[j] && gone(list[j])) j += d; return list[j] ? j : -1; }; // Batch 42: skip deleted
  // the song changed in the player itself (it ended, or Next): the neighbours are that one's
  const at = (f) => { const j = list.findIndex((x) => x.file && x.file.filename === f.filename && (x.file.subfolder || '') === (f.subfolder || '')); if (j >= 0) i = j; };
  const songs = () => list.filter((x) => x.file && !gone(x) && fileKind(x.file) === 'audio' && isSong(x.meta)).map((x) => asSong(x.file, x.meta)).filter(Boolean);
  openFile(it.file, it.meta, { nav: { can: (d) => step(d) >= 0, go: (d) => to(step(d), d), at }, replace, dir, list: songs, from: historyView.on ? 'Files' : projectBoard.on ? 'Project' : 'Recent' });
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
  try { j = await api.getPcJob(promptId); } catch (e) { toast(e.message, 6000); return false; }
  const controls = detectControls(j.graph);
  if (!controls.ok) { toast(`Cannot open that workflow: ${controls.error}`, 8000); return false; }
  const id = `desktop:${j.label}`;
  const preset = { id, ok: true, file: null, label: `From PC · ${j.label}`, short: `PC · ${j.label}`, group: 'From PC', workflow: j.graph, controls, output: 'image', pc: true };
  workflows = [...workflows.filter((w) => !w.pc), preset];
  picker.setItems(workflows);
  selectPreset(id, { remember: false });
  panel.reuse({ prompt: j.meta.prompt, negative: j.meta.negative, seed: j.meta.seed, steps: j.meta.steps });
  if (follow) { queue.follow(promptId, { prompt: j.meta.prompt, seed: j.meta.seed, workflow: id }); paintThumbs(); }
  toast(follow ? 'The PC job is here: change it and Run, or wait for its result below' : 'Workflow loaded: change it and Run');
  return true;
}
const pcCard = new PcCard($('#pc-card'), { onOpen: (promptId) => openPcJob(promptId), onProgress: (promptId, f, finishing) => queue.progressOf(promptId, f, finishing), onJobs: (jobs) => syncDevices(jobs) });
// ---- COMFY-624: runs started on another device ----------------------------------
// They show here like this device's own: a tile with its progress, the section's dot, "Making N results", and a card
// with Cancel. They never lock this device's Run (its own run waits in line behind them). A kid device gets the
// card and the dot only: the PC tells it neither the prompt nor whose run it is, and refuses its Cancel.
const awayCard = new AwayCard($('#away-card'), {
  labelOf: (id) => labelOf(id),
  onCancel: async (jobs) => {
    if (!(await confirmDialog(jobs.length === 1 ? 'Stop the run that was started on another device?' : `Stop the ${jobs.length} runs that were started on another device?`, jobs.length === 1 ? 'Stop it' : 'Stop them'))) return;
    try { await queue.cancelElsewhere(jobs); toast(jobs.length === 1 ? 'Run cancelled' : 'Runs cancelled'); } catch (e) { toast(`Could not cancel: ${friendlyError(e)}`, 8000); }
    await pcCard.poll();
  },
});
function syncDevices(jobs) {
  if (!started) return; // the page's own runs are brought back first (queue.restore)
  devicesJobs = jobs;
  for (const j of jobs) {
    // A run of this device that the page does not hold (its storage was cleared) is followed too, but not one it is just sending.
    if (!queue.byPrompt.has(j.promptId) && j.historyId && (!j.mine || j.age > 10000)) queue.follow(j.promptId, j.meta, { historyId: j.historyId, status: j.state, other: true });
    if (j.state === 'running') queue.progressOf(j.promptId, j.progress, j.finishing);
  }
  paintDevices();
}
function paintDevices() {
  awayCard.paint(jobsElsewhere(), { canCancel: !document.body.classList.contains('kid-mode') });
  paintShell();
}
// A followed PC job sends its progress only to the desktop page: look in /history every few seconds.
setInterval(() => { if (queue.following && !document.hidden) queue.resync().then(paintThumbs); }, 5000);
const batchSheet = new BatchSheet({ button: $('#btn-batch'), badge: $('#batch-count'), onEdit: (row) => startEdit(row), onNotion: () => notionLists.open(), onRetry: retryRow });
// COMFY-631: Batch > From Notion (ui/notion-lists.js)
const notionLists = new NotionLists({
  workflows: () => workflows, upload: async (file) => (await comfy.uploadImage(file)).ref,
  fromFiles: (onPick) => outputPicker.open({ session: sessionImages, onPick }),
  takeFile: async (img) => {
    const r = await fetch(viewUrl(img)); if (!r.ok) throw new Error(`Could not load ${img.filename} (${r.status})`);
    const blob = await r.blob(); return (await comfy.uploadImage(new File([blob], img.filename, { type: blob.type || 'image/png' }))).ref;
  },
  pickProject: () => projectSheet.pick({ title: 'Results go into', move: true }),
  onSettings: () => settingsSheet.open({ show: 'notion' }), onStarted: () => { batchSheet.refresh(); batchSheet.open(); },
});

// ---- Save to Drive (server copies the file into a folder of Q:\My Drive) ----
// Batch 8: asks where every time (ui/drive-folder.js), starting in the folder
// last used for that kind of file.
const driveSheet = new DriveFolderSheet();
/** phone(): batch 10 - "Save to this phone instead" at the bottom of the sheet. */
async function saveToDrive(f, kind, { phone } = {}) {
  const k = kind || fileKind(f);
  const driveKind = ['3d', 'audio', 'video'].includes(k) ? k : 'image';
  // Batch 43: Kid mode: a hidden file is refused before the Save sheet opens (the PC refuses it too).
  if (await api.kidHides([viewUrl(f)])) { toast('Hidden by Kid mode, so it can\'t be saved'); return null; }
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
// The list shows the open section's presets; a search still finds every preset, and picking one goes to its section.
picker.scope = (w) => sectionOfPreset(w) === section;
const usable = isUsable;
// remember: true only when keepId is a real user choice (just imported / saved).
// Otherwise nothing is written: the remembered pick stays what the user last
// picked, and a fresh client keeps getting the default (lib/preset-choice.js).
const PRESETS_BANNER = 'App server not reachable - tap to retry';
let presetsRetry = 0;
async function loadWorkflows(keepId, { fresh = false, remember = false } = {}) {
  const stay = keepId === current?.id; // "stay where I am": where that is may change while the list is on its way
  // Batch 16: one-off presets Claude built stay until the app closes.
  try { workflows = [...(await api.getWorkflows({ fresh })), ...workflows.filter((w) => w.claude || w.pc)]; } catch (e) {
    // Batch 40: the app opened while the server was unreachable -> say so, and keep retrying until it answers.
    if (!presetsRetry) toast('Could not load presets: ' + e.message);
    banner(PRESETS_BANNER);
    clearTimeout(presetsRetry);
    presetsRetry = setTimeout(() => { presetsRetry = 0; loadWorkflows(stay ? current?.id : keepId, { fresh, remember }); }, 5000);
    return;
  }
  clearTimeout(presetsRetry); presetsRetry = 0;
  if ($('#banner')?.textContent === PRESETS_BANNER) banner('');
  picker.setItems(workflows);
  // Last pick (old "fast-concept" etc. map to Klein) -> else Klein 4B T2I -> else first available AI Workflow entry.
  const pick = choosePreset(workflows, { keep: stay ? current?.id : keepId, saved: localStorage.getItem('preset') });
  selectPreset(pick.id, { remember: remember && pick.source === 'keep' });
  if (!slotsReady) restoreSaved();
  recover();
}

/** What start() asks the PC once: a question that got no answer (the app opened offline) is asked again when the presets load. */
const unanswered = new Map(); // name -> ask()
async function ask(name, fn) { try { await fn(); unanswered.delete(name); } catch (e) { unanswered.set(name, fn); throw e; } }
function recover() { for (const [name, fn] of [...unanswered]) ask(name, fn).catch(() => {}); }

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
  cornerSlot.value = null; cornerSlot.preview = null;
}

function selectPreset(id, { remember = true } = {}) {
  const prev = current;
  current = workflows.find((w) => w.id === id) || null;
  carryInputs(prev, current);
  if (handoff && handoff.preset !== id) handoff = null; // made from a board item: only on the preset it was handed to
  paintHandoff();
  picker.setCurrent(current);
  if (id && current && remember && !panel.held?.()) localStorage.setItem('preset', id);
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
  // The section follows the preset on the form, and remembers it as its own last pick.
  if (current) {
    const was = section;
    section = sectionOfPreset(current);
    if (remember && !current.oneOff && !panel.held?.()) localStorage.setItem(sectionKey(section), current.id);
  }
  paintShell();
}

// ---- GPU sharing with Ollama ---------------------------------------------------
// Before ANY ComfyUI queue (batches and workflow actions) the server applies the
// memory profile picked from the detected GPU (config/memory-profiles.json):
//   small (< 12 GB, 2080 Ti): always unload the chat model (keep_alive 0, checked
//         with /api/ps) - measured ~6.8 GB ComfyUI + ~2.9 GB gemma3:4b leaves < 0.7 GB.
//   large (16 GB+, 5080): keep it loaded unless free VRAM is below what this
//         workflow needs (workflowVramNeedMB).
async function beforeComfyQueue(workflowId, jobs = []) {
  const ai = workflows.find((w) => w.id === workflowId)?.ai;
  const r = await api.prepareComfyQueue(workflowId, { light: !!ai && jobs.length > 0 && jobs.every((j) => isLightRun(ai, j.meta?.params)) });
  // Dec 2026: the PC is short on RAM even after ComfyUI dropped its cache: say who holds it, do not queue a job that would fail.
  if (r?.ramShort) throw new Error(r.ramShort.message);
  if (r?.result?.stillLoaded?.length) console.warn('Ollama models still loaded:', r.result.stillLoaded);
  if (r) console.info('memory:', r.profile, r.unload ? 'unloaded Ollama model' : 'kept Ollama model', '-', r.reason);
}

// ---- generate --------------------------------------------------------------
async function generate({ prompts = null, reroll = false } = {}) {
  if (pc.away) return; // COMFY-630: Run is grey
  if (isLocked()) return busy();
  if (await trainingBlocksRun()) return; // batch 31: a LoRA has the graphics card
  let r;
  try { r = await buildRun({ prompts, reroll }); } catch (e) { console.error(e); return toast(`Could not build the run: ${e?.message || e}`, 8000); } // Batch 42: not silent
  if (!r?.jobs) return;
  const run = await startRun(r.workflowId, r.jobs);
  if (!reroll && run.some((i) => i.promptId)) panel.setSongName(''); // COMFY-625: the name was for this song, not the next one
}

/**
 * Batch 12: "Save to batch" - the same jobs Run would queue, kept by the PC's
 * scheduler (server/scheduler.js) and run later, one after another.
 */
let savingToBatch = false; // batch 40: a second tap while one is saving is ignored
async function saveToBatch() {
  if (savingToBatch) return;
  savingToBatch = true;
  const btn = $('#btn-batch-add');
  if (btn) btn.disabled = true;
  try {
    const jobs = await batchJobs();
    if (jobs && await batchSheet.add(jobs)) panel.setSongName('');
  } catch (e) { console.error(e); toast(`Could not save to the batch: ${e?.message || e}`, 8000); // Batch 42: not silent
  } finally { savingToBatch = false; if (btn) btn.disabled = false; }
}

/** Batch 40: a fetch that could not reach the server says so, not "Failed to fetch". */
const friendlyError = (e) => (e instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(String(e?.message))
  ? 'ComfyUI is not reachable, start it first' : (e?.message || String(e)));

/** The form as batch jobs (one row in the batch sheet), or null after saying what is missing. */
async function batchJobs() {
  const r = await buildRun();
  if (!r?.jobs) return null;
  const label = current.short || current.label;
  const seeds = (current.controls?.seed || []).map((t) => ({ node: String(t.node), input: String(t.input) }));
  const group = 'g' + Math.random().toString(36).slice(2, 10); // one row in the batch sheet for this Save
  return withMemoryOptions(r.workflowId, r.jobs).map((j) => ({ graph: j.workflow, meta: j.meta, seeds, randomSeed: r.seedMode !== 'locked', label, group, seedGroup: j.seedGroup && `${group}-${j.seedGroup}` }));
}

// ---- Batch 13: Edit a job that is in the batch ----------------------------------
// ⋮ Edit in the batch sheet loads the row into the form (like Reuse); an orange
// bar on top says what is being edited, and the bottom bar swaps Run + the batch
// group for Cancel and "Update job N". Update replaces the row in place;
// Cancel puts the form back the way it was. Running / finished jobs can't be edited.
let editing = null; // { ids, index, label, prev: { preset, panel, loras, ...keepSlots() } }
function startEdit(row) {
  if (isLocked()) return busy();
  if (editing) endEdit(true);
  const j = row.jobs[0], meta = j.meta || {};
  editing = { ids: row.ids, index: row.index, label: row.label, prev: { preset: current?.id, panel: panel.snapshot(), ...keepSlots(), loras: loraRow.family ? [...loraRow.picks] : null } }; // Batch 42: + the LoRA picks
  const wid = resolvePresetId(meta.workflow, workflows);
  if (wid && wid !== current?.id && workflows.some((w) => w.id === wid)) selectPreset(wid, { remember: false });
  loadInputs(meta); // Batch 43: empty slots stay empty
  // A Turntable row holds one job per view (and per seed): back to one Turntable with its Batch.
  const views = new Set(row.jobs.map((x) => x.meta?.params?.azimuth)).size;
  panel.reuse(views > 1 ? { ...meta, params: { ...meta.params, azimuth: 'turntable' } } : meta);
  loraRow.restore(meta.loras || []); // batch 29; batch 40: checks the files exist; Batch 42: none saved = none now
  panel.setSeed(j.randomSeed ? undefined : meta.seed);
  panel.setBatch(Math.ceil(row.jobs.length / views));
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
    restoreSlots(e.prev); // Batch 43: slots that were empty are emptied again
    if (e.prev.loras && loraRow.family) loraRow.picks = e.prev.loras; // Batch 42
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
/**
 * @param o.prompts  batch 23: one prompt per picture (Qwen's variations); the batch is their count.
 * @param o.reroll   batch 36: Re-roll, one picture with a new seed.
 */
/** Batch 40: scroll the empty slot into view and flash it, so a phone user sees which one is missing. */
function flagMissingSlot(sel) {
  const el = document.querySelector(sel); if (!el) return;
  el.scrollIntoView?.({ block: 'center', behavior: calm() ? 'auto' : 'smooth' });
  el.classList.remove('slot-missing'); void el.offsetWidth; el.classList.add('slot-missing');
  setTimeout(() => el.classList.remove('slot-missing'), 2500);
}

async function buildRun({ prompts = null, reroll = false } = {}) {
  if (!current?.ok || !current.workflow) return toast(current?.availability?.reason || 'Pick a usable preset first', 6000);
  if (current.availability?.status === 'unavailable') return toast(`Unavailable: ${current.availability.reason}`, 8000);
  const c = current.controls;
  const v = panel.values();
  const missing = refs.missing();
  if (missing.length) flagMissingSlot(`.ref-slot[data-node="${missing[0].node}"]`);
  if (missing.length) return toast(c.images.length > 1 || current.ai ? `Add a picture first (${slotName(missing[0].title, 'image')})` : 'Add a reference image first');
  const missingFile = fileInputs.missing();
  if (missingFile.length) {
    flagMissingSlot(`.ref-slot[data-input="${fileInputs.key(missingFile[0])}"]`);
    return toast(`Add a ${FILE_NAME[missingFile[0].kind] || missingFile[0].kind} first`);
  }
  if (maskSlot.missing()) { flagMissingSlot('#mask-slot, .mask-slot'); return toast('Paint a mask first'); }
  const ai = current.ai;
  // Workflows with a built-in instruction (e.g. Remove Lighting) run with an empty prompt.
  if (c.prompt.length && !v.prompt.trim() && !ai?.promptDefault && !ai?.promptOptional) return toast('Type a prompt');
  // Text-to-image presets: the 1K / 2K / 4K picker sets the size (lib/resolution.js);
  // others keep the preset's pixel count.
  // Batch 43: the size the form shows (clamped to the preset's range), so a run does not toast a size change every time.
  let size = c.width.length && c.height.length ? panel.renderSize() : {};
  // 4K = 2K render + 2x upscale in the same graph; needs an installed upscale model.
  // A preset that enlarges by itself (Z-Image's Refine: 3x) is not enlarged again on top.
  const own = ai ? outputFactor(ai, v.params) : 1;
  const upscale = v.res && own === 1 ? RESOLUTIONS[v.res].upscale : 1;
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
    // every prompt is its own job (batch size 1), so many variants are not capped by the batch limit
    if (prompts?.length) { batch = prompts.length; r.notes = r.notes.filter((x) => !/batch/i.test(x)); }
    const note = songNote(ai, params); // MiniMax Music 3: short lyrics
    if (note) r.notes.push(note);
    if (r.notes.length) toast(r.notes.join('; '), 6000);
  }
  // A tiling picture (Grunge Map) is upscaled with wrapped edges; an add-on from before that gets the plain upscale.
  let tiling = upscaleModel && ['both', 'x', 'y'].includes(params.tiling) ? params.tiling : null;
  if (tiling && !(await comfyHasNode('ConceptWrapPad'))) { tiling = null; toast('4K edges may not tile cleanly: update the app\'s ComfyUI add-on, then restart ComfyUI', 8000); }
  if (reroll) batch = 1;
  // Batch 42: no seed node = every job would be the same graph: one run (variants by prompt still make one each).
  if (!c.seed.length && !prompts?.length) batch = 1;
  const prompt = ai ? formatPrompt(ai, v.prompt) : v.prompt;
  const seeds = c.seed.length ? (reroll ? [randomSeed()] : batchSeeds(batch, v.seedMode, v.seed, prompts?.length ? prompts.length : 20)) : Array.from({ length: batch }, () => undefined);
  const promptOf = (i) => (prompts?.[i] ? (ai ? formatPrompt(ai, prompts[i]) : prompts[i]) : prompt);
  const outputPrefix = config.outputSubfolder || '';
  // Camera Angles "Turntable": one job per other view (the same seed for every view, so it is the same look), for each seed.
  const turnViews = ai?.params?.azimuth && params.azimuth === 'turntable' ? ai.params.azimuth.options.filter((o) => o !== 'turntable' && !/\bfront view$/.test(o)) : null;
  const plan = seeds.flatMap((seed, n) => (turnViews || [undefined]).map((az) => ({ seed, az, n })));
  const bigger = own * upscale;
  const titles = titlesFor(v.songName, plan.length); // COMFY-625: "Name", "Name 2"...
  const jobs = plan.map(({ seed, az, n }, i) => {
    const jp = az ? { ...params, azimuth: az } : params;
    const values = { ...v, prompt: promptOf(n), seed, ...graphSize(ai, size), images: refs.values, outputPrefix, batchSize: 1 };
    let workflow = injectParams(current.workflow, c, values);
    if (ai) {
      const filled = new Set([...Object.keys(refs.values).filter((n) => refs.values[n]), ...fileInputs.filled()]);
      workflow = applyPresetParams(ai, workflow, jp, filled); fileInputs.apply(workflow); maskSlot.apply(workflow); cornerSlot.apply(workflow);
      if (ai.lora && loraRow.picks.length) workflow = injectLoras(workflow, ai.lora, loraRow.picks); // batch 29
      dropEmptyOptional(ai, workflow, filled);
    }
    if (upscaleModel) workflow = withUpscale(workflow, upscaleModel, upscale, tiling);
    return {
      workflow, n,
      seedGroup: az ? `t${n}` : undefined, // the batch draws random seeds itself: one for all views
      meta: {
        title: titles[i] || undefined,
        workflow: current.id, prompt: prompts?.[n] || v.prompt, negative: v.negative || undefined, seed, aspect: v.aspect, res: v.res,
        width: size.width && size.width * bigger, height: size.height && size.height * bigger, renderWidth: bigger > 1 ? size.width : undefined, renderHeight: bigger > 1 ? size.height : undefined, steps: v.steps, strength: v.strength, params: ai ? jp : undefined, output: ai?.output,
        reference: c.images.length ? Object.fromEntries(c.images.map((s) => [s.node, refs.values[s.node]])) : undefined,
        inputs: ai?.inputs?.length ? { ...fileInputs.values } : undefined, // the video / sound / 3D files
        mask: maskSlot.value || undefined,
        corners: ai?.corners ? cornerSlot.value || '' : undefined, // batch 39; '' = none marked
        // Batch 11: made from a History picture -> the server files it in that picture's project.
        source: Object.values(refs.values).map((r) => refSources.get(r)).find(Boolean) || (handoff && handoff.preset === current.id ? handoff.source : undefined),
        project: getCurrentProject() || undefined, // batch 12: this device's pick (No project by default)
        folder: getCurrentFolder() || undefined, // batch 32: and the folder inside it
        claudeGraph: current.claudeGraph, // batch 19: a Claude workflow travels with its results (save it later)
        loras: ai?.lora ? loraRow.picks : undefined, // batch 29; [] = none used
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
    const t = wantTiledDecode({ width: j.meta?.renderWidth || j.meta?.width, height: j.meta?.renderHeight || j.meta?.height, oomBefore: oomBefore(workflowId) });
    if (t.tiled && hasVaeDecode(workflow)) { workflow = tiledVaeDecode(workflow); j = { ...j, meta: { ...j.meta, tiledVae: t.reason } }; }
    return { ...j, workflow };
  });
}
queue.addEventListener('change', (e) => {
  const it = e.detail;
  if (it?.status === 'error' && isOom(it.error) && it.meta?.workflow && !it.oomNoted) {
    it.oomNoted = true;
    // Tiles only help a preset with a normal VAE decode, and only when they were not used already.
    if (it.meta.tiledVae || !hasVaeDecode(workflows.find((w) => w.id === it.meta.workflow)?.workflow)) return toast('Out of memory: try a smaller size or a shorter length', 6000);
    const m = oomMap(); m[it.meta.workflow] = Date.now(); localStorage.setItem(OOM_STORE, JSON.stringify(m));
    toast('Out of memory: the next run decodes in tiles', 6000);
  }
});
// Batch 5: the menu switches are gone; a value saved earlier on the server
// (data/memory.json) is still honoured.
async function loadMemorySettings() {
  try { memSettings = await api.getMemorySettings(); } catch {}
}

/** Does the PC's ComfyUI have this node? */
async function comfyHasNode(name) {
  try { return !!(await (await fetch(`/comfy/object_info/${name}`)).json())?.[name]; } catch { return false; }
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
    await beforeComfyQueue(workflowId, jobs);
    if (lock.abort) { lock.started([]); return []; }
    const p = queue.submit(withMemoryOptions(workflowId, jobs));
    run = queue.lastRun; // submit() adds the run's items before its first await
    lock.started(run);
    await p;
  } catch (e) { toast(friendlyError(e), 8000); } finally { if (lock.starting) lock.started([]); paintThumbs(); }
  return run;
}

$('#btn-generate').addEventListener('click', generate);
$('#btn-batch-add').addEventListener('click', saveToBatch);
$('#btn-edit-cancel').addEventListener('click', () => endEdit(true));
$('#btn-edit-update').addEventListener('click', updateEdited);
$('#prompt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) generate(); });
$('#btn-cancel').addEventListener('click', async () => {
  lock.cancel();
  try { await queue.cancelAll(); paintThumbs(); toast('Queue cleared'); }
  catch (e) { paintThumbs(); toast(`Could not cancel: ${friendlyError(e)}`, 8000); }
});
$('#btn-clear').addEventListener('click', () => queue.clearFinished());

// ---- thumbnails ------------------------------------------------------------
let wasLocked = false;
/** A session item and its other pictures. Those are views of the same item with another picture, so favorite, Keep and delete act on the result itself. */
const otherPictures = new WeakMap();
function picturesOf(x) {
  if (!x.extraImages?.length) return [x];
  let views = otherPictures.get(x);
  if (!views) otherPictures.set(x, (views = new Map()));
  return [x, ...x.extraImages.map((image, i) => {
    const key = `${x.key}:${image.subfolder || ''}/${image.filename}`;
    if (!views.has(key)) { const own = { key, image, imgNo: i + 2 }; views.set(key, new Proxy(x, { get: (t, k) => (Object.hasOwn(own, k) ? own[k] : t[k]) })); }
    return views.get(key);
  })];
}
function paintThumbs() {
  const live = () => queue.items.filter((x) => !x.deleted); // deleted from the viewer's trash
  renderThumbs($('#thumbs'), live(), (it) => {
    if (it.files?.length) {
      // every file of every finished result, so a swipe goes on like in Files; opens at this one's main thing
      const list = live().filter((x) => x.status === 'done').flatMap((x) => {
        const meta = { ...x.meta, historyId: x.historyId, favorite: x.favorite };
        return resultParts(asEntry(x)).map((p) => (p.file ? { file: p.file, meta, of: x } : p.image === x.image ? x : { ...x, key: `${x.key}:${p.image.filename}`, image: p.image, of: x }));
      });
      browse(list, list.findIndex((x) => x === it || x.of === it));
      return;
    }
    if (!it.image) { if (it.error) toast(it.error, 8000); return; }
    // every picture of a result, like Files (a result with several showed only its first one)
    const pics = () => live().filter((x) => x.image).flatMap(picturesOf);
    viewer.open(pics, pics().indexOf(it));
  }, modelThumbs);
  const locked = isLocked();
  // Batch 17: Claude's orange marks stay until the run finishes.
  if (wasLocked && !locked) { keeper.soon(); markChanged([]); setTimeout(() => autoCheck(), 0); }
  wasLocked = locked;
  setKeepAwake(locked); // Android app: screen stays on while a run is going
  $('#btn-cancel').hidden = !locked;
  const run = $('#btn-generate');
  run.disabled = locked || pc.away;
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
  // Batch 36: Qwen checks every finished picture by itself (auto-check); videos get Pick best take.
  const finished = live().filter((x) => x.status === 'done');
  const checked = finished.filter((x) => x.rank).length, busyCheck = checking.size > 0;
  const qc = $('#qwen-checked');
  qc.hidden = !qwenOn() || (!checked && !busyCheck);
  qc.querySelector('span').textContent = busyCheck ? 'Qwen is checking…' : `Qwen checked ${checked}`;
  $('#btn-pick-best').hidden = !qwenOn() || locked || finished.filter(isVideoItem).length < 2;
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
// Batch 44: an audio file with a cover comes with the cover inside (the PC adds it; GET /api/cover/audio).
const fileUrl = (f) => (f.cover && fileKind(f) === 'audio' ? `/api/cover/audio?${new URLSearchParams({ filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output' })}` : viewUrl(f));
async function downloadFile(f) {
  // Batch 43: a kid device never saves a file kid mode hides (backstop; the PC checks too).
  if (await api.kidHides([viewUrl(f)])) { toast('Hidden by Kid mode, so it can\'t be saved'); return; }
  const a = document.createElement('a');
  a.href = fileUrl(f); a.download = f.filename; document.body.append(a); a.click(); a.remove();
}

/** Share a 3D / video / audio result: the Android share sheet in the app, else the Web Share API. */
async function shareFile(f) {
  if (await api.kidHides([viewUrl(f)])) { toast('Hidden by Kid mode, so it can\'t be shared'); return; }
  if (hasNative('shareImage')) {
    try { nativeBridge().shareImage(absoluteUrl(fileUrl(f)), f.filename); } catch (e) { toast('Share failed: ' + e.message); }
    return;
  }
  try {
    const blob = await (await fetch(fileUrl(f))).blob();
    const file = new File([blob], f.filename, { type: blob.type || 'application/octet-stream' });
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
    else if (navigator.share) await navigator.share({ url: new URL(fileUrl(f), location.href).href });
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
  onFiles: () => { if (!historyView.on) openFiles(); },
});
/** Is ComfyUI answering? If not, the Launch card instead of the "retrying" banner. */
async function checkComfy() {
  let up = true;
  try { up = !!(await api.getConfig()).comfyReachable; } catch { return; } // the app server itself is away: keep the banner
  if (up || pc.away) return;
  banner('');
  if (!historyView.on) launchOverlay.show();
}
const connBanner = new ConnectionBanner({ show: async () => {
  if (!(await pcAnswers()) || comfy.connected) return; // COMFY-630: the PC itself is away: nothing is said, Run is grey
  banner('Not connected to ComfyUI - retrying…'); checkComfy();
}, hide: () => banner('') });
comfy.addEventListener('connection', (e) => {
  if (e.detail.connected) { if (pc.away) pcAnswers(); banner(''); connBanner.connected(); if (launchOverlay.state !== 'starting') launchOverlay.hide(); } else connBanner.disconnected();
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
// run finishes. The prompt's ⋮ Write / Talk prompt is Qwen only now (batch 36; was Gemma).
let claudeStatus = null;
const claudeOn = () => !!claudeStatus?.enabled;
// Kid mode (server/kidsafe.js): body.kid-mode hides the node view button; the PC does the blocking.
// A Kid mode device keeps no premade posters (sw.js): ones kept before it became a kid device go.
// Batch 43: turning Kid mode on forgets every picture this device kept from before (posters, 3D, editor clips, stills).
// COMFY-630: once per switch, not at every start: what a kid device keeps after that has passed the kid check.
const setKidMode = async (on) => {
  document.body.classList.toggle('kid-mode', !!on);
  if (!on) { localStorage.removeItem('kidCleared'); return; }
  if (localStorage.getItem('kidCleared')) return;
  const k = window.conceptApp?.keeper;
  try { await k?.stop(); await clearKidCaches(); localStorage.setItem('kidCleared', '1'); k?.soon(3000); } catch { /* tried again at the next start */ }
};
// Until the PC answers, the Nodes button stays hidden (body.kid-pending); if the answer never
// comes it stays hidden (the PC closes the page for kid devices anyway).
document.body.classList.add('kid-pending');
ask('kid', async () => { const s = await api.getKidSafe(); setKidMode(s?.device?.kid); document.body.classList.remove('kid-pending'); }).catch(() => {});
const settingsSheet = new SettingsSheet({
  button: $('#btn-settings'), host: $('#settings-host'), nodes: nodesBtn, onChange: (st) => { claudeStatus = st; paintClaude(); }, onKid: setKidMode, onKeep: () => keeper.soon(500), keeper: () => keeper,
  onShow: () => { picker.close(); paintThumbs(); paintShell(); },
  // true: a section was open, and Settings takes over its Back entry
  leave: async () => {
    let had = false;
    if (historyView.on) { await leaveHistory(); had = true; }
    if (editsView.on) { await leaveEdits(); had = true; }
    if (nodeView.on) { nodeView.hide(true); had = true; }
    if (loraManager.on) { loraManager.close(true); had = true; }
    if (builds3d.on) { builds3d.close(true); had = true; }
    if (musicView.on) { musicView.close(true); had = true; }
    if (projectBoard.on) { projectBoard.close(true); had = true; }
    return had;
  },
});
/** Leaving Settings for another section: its Back entry goes first. */
async function leaveSettings() { if (settingsSheet.isOpen) { settingsSheet.close(); await afterBack(); } }
const variationsSheet = new VariationsSheet();
// Batch 36: Qwen 4 (local, in Ollama; it replaced Gemma) - free prompt help and checks next to Claude.
let qwenStatus = null;
const qwenOn = () => !!qwenStatus?.available;
async function loadQwen() { try { await ask('qwen', async () => { qwenStatus = await api.getQwen(); paintThumbs(); }); } catch { qwenStatus = null; paintThumbs(); } }
// The prompt maker (the prompt's ⋮): Qwen, when Ollama has it. Batch 31: no Claude here.
const claudeSheet = new ClaudeSheet({ defaultModel: () => 'qwen', engines: () => (qwenOn() ? ['qwen'] : []), icon: () => qwenIcon() });
const chatSheet = new ChatSheet();
followChat = () => { if (chatSheet.isOpen && !chatSheet.pending && chatSheet.screen?.id === 'create' && activePage() === 'create') { chatSheet.screen = { ...chatSheet.screen, ...createScreen() }; chatSheet.view?.paintScreen(); } };
// The Ask Claude button, while Use Claude is on. It no longer floats over the
// screen: it sits in the top bar of whatever is in front (the app's top bar,
// the picture viewer's, a player's or editor's), so it never covers
// a picture, text or a control. claudeHost() picks that bar; a watcher moves
// the one button there whenever a screen opens or closes.
const claudeFab = h('button.btn.icon.claude-fab', { type: 'button', 'aria-label': 'Chat with Claude', title: 'Claude', dataset: { act: 'ask-claude-fab' }, hidden: true, onclick: () => openChat() }, claudeLogo(20));
$('#btn-settings').before(claudeFab);
const visible = (el) => !!el && !el.hidden && el.getClientRects().length > 0;
/** Where the button goes now: { bar, before } (insert before that child), or null = nowhere (hidden). */
function claudeHost() {
  if (document.querySelector('.cl-chat-sheet, .prompt-editor:not([hidden])')) return null; // its own chat; the full-screen prompt
  // the front-most full-screen layer: the picture viewer or an overlay (players, editors, pickers)
  const layers = [...document.querySelectorAll('.viewer, .overlay')].filter(visible);
  const z = (el) => Number(getComputedStyle(el).zIndex) || 0;
  const front = layers.reduce((a, b) => (a && z(a) > z(b) ? a : b), null);
  if (front) {
    const bar = front.querySelector('.viewer-top, .ov-top');
    if (!bar) return null;
    const spacer = bar.querySelector(':scope > .spacer');
    return { bar, before: spacer ? spacer.nextElementSibling : null };
  }
  const bar = $('.topbar'); // before Settings (narrow) or the page tabs; at the end on a wide screen
  return { bar, before: bar.querySelector(':scope > #btn-settings, :scope > #pages') };
}
function placeClaude() {
  const host = claudeOn() ? claudeHost() : null;
  claudeFab.hidden = !host;
  if (!host) return;
  const before = host.before === claudeFab ? claudeFab.nextElementSibling : host.before;
  if (claudeFab.parentNode !== host.bar || claudeFab.nextElementSibling !== before) host.bar.insertBefore(claudeFab, before);
}
let claudeQueued = false;
new MutationObserver(() => {
  if (claudeQueued) return;
  claudeQueued = true;
  requestAnimationFrame(() => { claudeQueued = false; placeClaude(); });
}).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
function paintClaude() { placeClaude(); }
async function loadClaude() { try { await ask('claude', async () => { claudeStatus = await api.getClaude(); paintClaude(); }); } catch { claudeStatus = null; paintClaude(); } }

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
  if (!qwenOn()) return;
  if (isLocked()) return busy();
  claudeSheet.open({
    mode: field === 'negative' ? 'negative' : 'prompt', listen,
    onAsk: (text) => {
      if (isLocked()) throw new Error('Wait for the run to finish first');
      // Qwen writes only that prompt (local, free). Batch 36: for the prompt it may also pick
      // the preset that fits the request (smarter routing; thinking on).
      return api.askQwen('write', { field, text, form: formForClaude(), presets: field === 'prompt' ? presetsForQwen() : undefined });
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
  const pictures = sc.pictures || (sc.files || []).filter((f) => f instanceof Blob && /^image\//.test(f.type)).map((f, i) => ({ blob: f, meta: { caption: sc.context?.captions?.[i] } }));
  return { id: sc.id, label: sc.label, context: `${sc.label}:\n${JSON.stringify(sc.context)}`, pictures, small: true };
}
function settingsScreen() {
  const st = claudeStatus || {};
  return { id: 'settings', label: 'Settings', context: `Settings is open. General: "Reset to defaults when the app closes" (this device). Claude card: Use Claude ${st.enabled ? 'on' : 'off'}, always Opus 5.6, pictures per message ${st.maxPictures ?? 12}, this month about $${(st.spentUsd || 0).toFixed(2)} of a $${st.limitUsd ?? 50} limit, API key ${st.hasKey ? 'saved on the PC' : 'not saved'}. Explain settings when asked; you cannot change them.` };
}
/** The video editor: the open edit (or the list of edits). */
function editScreen() {
  const ed = editsView.editor;
  if (!ed.isOpen) return { id: 'edit', label: 'Video edits', context: `The list of video edits: ${(editsView.edits || []).map((e) => `"${e.name}"`).join(', ') || 'none yet'}.` };
  const d = ed.doc, s = (x) => `${x.toFixed(1)}s`;
  const row = (c, name) => `- ${name}: ${s(c.start)} to ${s(c.start + c.len)}${c.id === ed.timeline.selected ? ' (selected)' : ''}${c.fi || c.fo ? `, fade in ${c.fi}s / out ${c.fo}s` : ''}${c.trans ? `, ${c.trans.type === 'black' ? 'fade to black' : 'crossfade'} into the next` : ''}`;
  return {
    id: 'edit', label: 'Video editor',
    context: [`Edit "${d.name}", ${d.aspect} ${d.res}p, ${s(layout(d).total)}, playhead at ${s(ed.stage.T)}. A higher video track covers a lower one.`,
      ...d.video.map((c) => row(c, `video ${c.track + 1} "${c.src.name}"`)),
      ...d.music.map((c) => row(c, `audio ${c.track + 1} "${c.src.name}" volume ${Math.round(c.vol * 100)}%`)),
      ...d.text.map((c) => row(c, `title "${c.text}"`)),
      'You can explain and advise; you cannot change the edit.'].join('\n'),
  };
}
/** Which section a screen belongs to: the Claude panel names it ("3D Create") and wears its colour. */
const secNow = () => document.body.dataset.sec || 'image';
const inSection = (sc, key, name = sc.label) => ({ ...sc, sec: key, label: name });
function createScreen() { const key = secNow(); return { id: 'create', sec: key, label: `${sectionByKey(key).label} Create`, context: '' }; }
function listenScreen() { return { id: 'listen', sec: 'music', label: 'Music Listen', context: 'Music > Listen is open: the songs made in the app, by project, with the player at the bottom. You can explain and advise; you cannot change what is on this page.' }; }
function boardScreen() { return { id: 'board', label: 'Project board', context: 'The project board is open: the pictures, clips, 3D models and songs of the project the user works in, and what was made from what. You can explain and advise; you cannot change what is on this page.' }; }
/** The screen showing now (the top one wins). */
async function currentScreen() {
  if (settingsSheet.isOpen) return settingsScreen();
  if (!viewer.root.hidden) return viewerScreen(viewer.current());
  if (loraManager.on) { const sc = loraScreen(); return inSection(sc, 'image', `Image ${sc.label}`); }
  if (builds3d.on) return inSection(builds3d.screen(), 'd3');
  if (editsView.on) return inSection(editScreen(), 'video');
  if (musicView.on) return listenScreen();
  if (projectBoard.on) return boardScreen();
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
    onAsk: async (text, chat) => {
      const pictures = await prepare();
      const sc = chatSheet.screen || screen;
      return claudeAsk({ mode: 'chat', text, chat, form: formForClaude(), pictures, pictureTotal: (screen.pictures || []).length, screen: { id: sc.id, label: sc.label, context: sc.context } });
    },
    onApplied: async (r) => {
      // The LoRA job's preview prompts: filled in where they are (never starts anything).
      const sample = r.actions.find((a) => a.type === 'samplePrompts');
      const buildEdit = r.actions.find((a) => a.type === 'buildEdit');
      const rest = { ...r, actions: r.actions.filter((a) => a.type !== 'samplePrompts' && a.type !== 'buildEdit') };
      const changed = [];
      let result = null;
      // batch 51: Claude edits the picture on screen in a LoRA build: one Klein edit, back as a new picture
      if (buildEdit) {
        try { const v = await loraManager.builder.claudeEdit(buildEdit.instruction); result = { beforeImage: v.root || v.src, live: v, undo: () => loraManager.builder.undoEdit(v) }; changed.push('picture edit queued (about 40 s), it comes back as a new picture'); } catch (e) { changed.push(`edit not queued: ${e.message}`); }
      }
      if (sample && loraManager.setSamplePrompts(sample.prompts)) changed.push(`${sample.prompts.length} preview prompts written`);
      if (!rest.actions.length) return { changed, result };
      let showForm = null;
      // The form changes. Files and the LoRA Manager stay (the selection stays while the
      // chat is open; "Show the form" goes there); other screens close to show the form.
      if (settingsSheet.isOpen) settingsSheet.close();
      if (!viewer.root.hidden) { viewer.close(); await afterBack(); }
      if (nodeView.on) nodeView.hide();
      if (historyView.on) showForm = async () => { if (historyView.on) { historyView.close(); await afterBack(); } };
      else if (builds3d.on) showForm = async () => { if (builds3d.on) { builds3d.close(); await afterBack(); } };
      else if (loraManager.on) showForm = async () => { if (loraManager.on) { loraManager.close(); await afterBack(); } };
      else if (musicView.on) showForm = async () => { if (musicView.on) { musicView.close(); await afterBack(); } };
      else if (projectBoard.on) showForm = async () => { if (projectBoard.on) { projectBoard.close(); await afterBack(); } };
      const res = await applyClaude(rest);
      return { changed: [...changed, ...res.changed], showForm, result, screen: showForm ? null : createScreen() };
    },
  });
}

// ---- Batch 36: Qwen 4 (local, behind the scenes; it replaced Gemma, batch 23) ----------
/** Takes down a long "working…" toast. */
const hideToast = () => document.getElementById('toast')?.classList.remove('show');
const promptMakerSub = (what) => `Qwen writes ${what} (free, on your PC)`;
/** Qwen's answers: a busy ComfyUI (409) says to wait; everything else as it comes. */
async function qwenAsk(task, body) {
  if (isLocked()) throw new Error('Wait for the run to finish first');
  return api.askQwen(task, body);
}
/** A slot / upload ref ("sub/name.png") as a ComfyUI /view ref in the input folder. */
function inputImage(ref) {
  const i = ref.lastIndexOf('/');
  return { filename: i >= 0 ? ref.slice(i + 1) : ref, subfolder: i >= 0 ? ref.slice(0, i) : '', type: 'input' };
}
/** Smarter routing (batch 36): the presets Qwen may switch to when it writes the prompt. */
function presetsForQwen() {
  return workflows.filter((w) => isUsable(w) && !w.claudeGraph && !String(w.id).startsWith('desktop:'))
    .map((w) => ({ id: w.id, label: w.short || w.label, output: w.ai?.output || 'image', note: String(w.ai?.description || '').slice(0, 80) })).slice(0, 80);
}

// "Prompt from a photo…" (any preset): Qwen looks at a photo or moodboard from the phone
// and writes a matching prompt for the current preset. The photo is not used as a
// reference: a chip under the prompt shows it, with Again and Remove.
const photoPick = h('input', { type: 'file', accept: 'image/*', hidden: true });
document.body.append(photoPick);
let fromPhoto = null; // { ref, image, preset, busy }
const photoChip = h('div.qw-chip', { hidden: true });
$('.prompt-field').append(photoChip);
function paintPhotoChip() {
  photoChip.hidden = !fromPhoto;
  if (!fromPhoto) return photoChip.replaceChildren();
  photoChip.replaceChildren(
    h('img', { src: inputViewUrl(fromPhoto.ref), alt: '' }),
    h('span.qw-chip-t', {}, h('b', {}, qwenIcon(), fromPhoto.busy ? 'Qwen is looking at your photo…' : 'Written by Qwen from your photo'),
      h('small.muted', {}, `Matched to ${fromPhoto.preset || 'this preset'} · not used as a reference`)),
    h('button.icon-btn', { type: 'button', 'aria-label': 'Write it again', title: 'Again', dataset: { act: 'photo-again' }, disabled: !!fromPhoto.busy, onclick: () => writeFromPhoto() }, h('i.i.i-rotate-cw')),
    h('button.icon-btn', { type: 'button', 'aria-label': 'Remove', title: 'Remove', dataset: { act: 'photo-remove' }, onclick: () => { fromPhoto = null; paintPhotoChip(); } }, h('i.i.i-x')));
}
function promptFromPhoto() {
  if (isLocked()) return busy();
  photoPick.value = '';
  photoPick.click();
}
photoPick.addEventListener('change', async () => {
  const file = photoPick.files?.[0];
  if (!file) return;
  let ref;
  try { ref = (await comfy.uploadImage(file)).ref; } catch (e) { return toast(e.message, 6000); }
  fromPhoto = { ref, image: inputImage(ref) };
  await writeFromPhoto();
});
async function writeFromPhoto() {
  if (!fromPhoto || fromPhoto.busy) return;
  if (isLocked()) return busy();
  fromPhoto.busy = true; paintPhotoChip();
  let r;
  try { r = await qwenAsk('describe', { image: fromPhoto.image, form: formForClaude() }); } catch (e) { toast(e.message, 8000); }
  if (!fromPhoto) return;
  fromPhoto.busy = false;
  if (r) { await applyClaude(r); fromPhoto.preset = current?.short || current?.label; }
  paintPhotoChip();
}

// How long one job of a preset takes here (measured on this device), for "about 15 min".
const SPEED_STORE = 'conceptJobSecs.v1';
const runningSince = new Map();
queue.addEventListener('change', (e) => {
  const it = e.detail;
  if (!it?.key) return;
  if (it.status === 'running' && !runningSince.has(it.key)) runningSince.set(it.key, Date.now());
  if (it.status === 'done' && runningSince.has(it.key) && it.meta?.workflow) {
    const sec = (Date.now() - runningSince.get(it.key)) / 1000;
    runningSince.delete(it.key);
    try { const m = JSON.parse(localStorage.getItem(SPEED_STORE) || '{}'); const old = m[it.meta.workflow]; m[it.meta.workflow] = old ? old * 0.7 + sec * 0.3 : sec; localStorage.setItem(SPEED_STORE, JSON.stringify(m)); } catch {}
  }
});
const jobSeconds = (id) => { try { return JSON.parse(localStorage.getItem(SPEED_STORE) || '{}')[id] || null; } catch { return null; } };

/** "Vary per picture…": Qwen writes N prompt variants (2-48); Run now or Tonight (the Batch at 11:30 PM). */
const qwenVariations = new QwenVariationsSheet();
const TONIGHT = '23:30';
async function varyPerPicture() {
  if (isLocked()) return busy();
  const v = panel.values();
  if (!v.prompt.trim()) return toast('Write the idea in the prompt first');
  const idea = v.prompt;
  const n = Math.max(2, Math.min(48, v.batch > 1 ? v.batch : 8));
  toast(`Qwen is writing ${n} prompts…`, 120000);
  let r;
  try { r = await qwenAsk('variations', { prompt: idea, n, form: formForClaude() }); } catch (e) { toast(e.message, 8000); return; }
  hideToast();
  const sec = jobSeconds(current?.id);
  qwenVariations.open({
    prompts: r.prompts, each: 1, tonight: clockLabel(TONIGHT),
    more: async (k, have) => (await qwenAsk('variations', { prompt: idea, n: Math.max(2, k), form: formForClaude(), avoid: have })).prompts.slice(0, k),
    onRun: (prompts, each) => generate({ prompts: prompts.flatMap((p) => Array(each).fill(p)) }),
    onTonight: (prompts, each) => variantsTonight(idea, prompts, each),
    estimate: (pics) => (sec ? sec * pics : null),
  });
}
/** Tonight: the variants go into the Batch as one set (a row per variant), starting at 11:30 PM. */
async function variantsTonight(idea, prompts, each) {
  const r = await buildRun({ prompts: prompts.flatMap((p) => Array(each).fill(p)) });
  if (!r?.jobs) return;
  const seeds = (current.controls?.seed || []).map((t) => ({ node: String(t.node), input: String(t.input) }));
  const set = { id: 'v' + Math.random().toString(36).slice(2, 9), idea: String(idea).replace(/\s+/g, ' ').slice(0, 80), each, of: prompts.length };
  const jobs = withMemoryOptions(r.workflowId, r.jobs).map((j) => {
    const k = Math.floor(j.n / each);
    return { graph: j.workflow, meta: { ...j.meta, variantSet: { ...set, n: k + 1 } }, seeds, randomSeed: r.seedMode !== 'locked', label: `Variant ${k + 1} of ${prompts.length}`, group: `${set.id}-${k}`, seedGroup: j.seedGroup && `${set.id}-${j.seedGroup}` };
  });
  if (!(await batchSheet.add(jobs))) return;
  try {
    const d = await api.getSchedule();
    if (d.state === 'idle') { const at = nextClockTime(TONIGHT); await api.startSchedule(at); toast(`${prompts.length} variants start at ${clockLabel(TONIGHT)}`); }
    else toast(`${prompts.length} variants added to the batch (it already has a start)`, 6000);
  } catch (e) { toast(e.message, 6000); }
  batchSheet.open();
}

// Auto-check (batch 36): after every run Qwen checks each new picture against its prompt.
// The best one gets a blue "best", a picture with a problem an amber "⚠ eyes"; the
// viewer shows the problem with Keep / Re-roll. (It replaced Gemma's Pick best button.)
async function autoCheck() {
  if (!qwenOn() || isLocked()) return;
  const items = queue.items.filter((x) => !x.deleted && x.status === 'done' && x.image && !x.other && !x.rank && !checking.has(x.key));
  if (!items.length) return;
  for (const it of items) checking.add(it.key);
  paintThumbs();
  try {
    const r = await api.askQwen('rank', { items: items.map(checkItem) });
    items.forEach((it, i) => { const x = r.ranks[i]; if (x) it.rank = { ...x, flag: !!x.tag }; });
    markBest();
  } catch (e) { if (e.code !== 'busy') toast(`Qwen check: ${e.message}`, 6000); } // busy: a new run started; checked after it
  finally { for (const it of items) checking.delete(it.key); paintThumbs(); viewer.refresh(); }
}
/** Batch 37: what Qwen checks a picture against: its prompt, the tool that made it and the
 *  picture it started from (Make Seamless, Upscale ... often have no prompt at all). */
function checkItem(it) {
  const ref = Object.values(it.meta?.reference || {}).find((v) => typeof v === 'string' && v);
  const i = ref ? ref.lastIndexOf('/') : -1;
  const input = ref ? { filename: i >= 0 ? ref.slice(i + 1) : ref, subfolder: i >= 0 ? ref.slice(0, i) : '', type: 'input' } : undefined;
  const w = workflows.find((x) => x.id === it.meta?.workflow);
  const task = w ? `${w.label}${w.ai?.description ? `: ${w.ai.description}` : ''}`.slice(0, 600) : '';
  return { image: it.image, prompt: it.meta?.prompt || '', task, input };
}
/** The best checked picture of the session (7/10 or more, no problem) gets "best". */
function markBest() {
  const ranked = queue.items.filter((x) => !x.deleted && x.rank);
  const top = Math.max(...ranked.filter((x) => !x.rank.flag).map((x) => x.rank.score), 0);
  for (const x of ranked) x.rank.best = ranked.length > 1 && !x.rank.flag && x.rank.score === top && top >= 7;
}
/** Re-roll: the same preset, prompt and settings with a new seed, one picture. */
async function reroll(it) {
  if (isLocked()) return busy();
  if (!isPcJob(it.meta) && presetGone(it.meta)) return toast('The preset that made this is gone', 6000);
  if (it.rank) it.rank.kept = true;
  if (!viewer.root.hidden) { viewer.close(); await afterBack(); }
  // Batch 42: do not lock the form to the old seed. Not loaded (a run is going, the PC job cannot be opened): it said why.
  if (!(await viewer.hooks.onReuse(it, { keepRandom: true }))) return;
  await generate({ reroll: true });
}

// Video: "Pick best take" - Qwen watches each take (a grid of frames across the clip)
// and scores Motion / Prompt / Quality, with a note; Re-roll the worst, Keep best only.
const bestTake = new BestTakeSheet();
function isVideoItem(x) { return !x.image && !!x.files?.[0] && fileKind(x.files[0]) === 'video'; }
async function pickBestTake() {
  const takes = queue.items.filter((x) => !x.deleted && x.status === 'done' && isVideoItem(x));
  if (takes.length < 2) return toast('Make at least two takes first');
  if (isLocked()) return busy();
  const btn = $('#btn-pick-best');
  btn.disabled = true; btn.textContent = 'Qwen is watching…';
  try {
    const grids = [];
    for (const t of takes) {
      const g = await clipSheet(viewUrl(t.files[0]));
      if (!g) throw new Error('A take could not be read on this device');
      grids.push(g);
      t.still ??= await firstFrame(viewUrl(t.files[0]), 480).then((b) => (b ? URL.createObjectURL(b) : null));
    }
    const r = await qwenAsk('review', { takes: await Promise.all(takes.map(async (t, i) => ({ frames: await blobBase64(grids[i]), prompt: t.meta?.prompt || '' }))) });
    takes.forEach((t, i) => { t.review = r.takes[i]; });
    const top = Math.max(...takes.map((t) => t.review?.score || 0));
    for (const t of takes) if (t.review) t.review.best = t.review.score === top;
    paintThumbs();
    bestTake.open({
      takes: takes.map((t, i) => ({ n: i + 1, still: t.still, review: t.review, item: t })),
      onReroll: (w) => reroll(w.item),
      onKeepBest: async (best, others) => {
        const ids = others.map((o) => o.item.historyId).filter(Boolean);
        if (!(await confirmDialog(`Delete the other ${others.length} ${others.length === 1 ? 'take' : 'takes'} from the PC and Files? Take ${best.n} stays.`, 'Delete'))) return;
        if (ids.length) {
          const d = await api.deleteHistory(ids).catch((e) => { toast(e.message, 6000); return null; });
          if (d?.refused?.length) toast(`Not deleted: ${d.refused[0].reason}`, 8000);
        }
        for (const o of others) o.item.deleted = true;
        historyDirty = true;
        paintThumbs();
        toast(`Kept take ${best.n}`);
      },
    });
  } catch (e) { toast(e.message, 8000); } finally { btn.disabled = false; btn.textContent = 'Pick best take'; }
}
$('#btn-pick-best').addEventListener('click', () => pickBestTake());

/** Viewer ⋮ "Change it…": Qwen rewrites the result's prompt from your notes. */
const changeSheet = new ChangeSheet();
function openChangeIt(it) {
  if (!qwenOn()) return;
  changeSheet.open({
    item: it,
    onAsk: (feedback) => qwenAsk('revise', { image: it.image, prompt: it.meta?.prompt || '', feedback, form: formForClaude() }),
    onDone: async (r) => {
      if (!viewer.root.hidden) { viewer.close(); await afterBack(); }
      if (historyView.on) { historyView.close(); await afterBack(); }
      if (nodeView.on) nodeView.hide();
      await viewer.hooks.onReuse(it); // that result's preset, seed and settings (Batch 43: a PC job loads first)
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
const editorText = h('textarea.pe-text', { 'aria-label': 'Prompt', enterkeyhint: 'done' });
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
  editorText.placeholder = neg ? 'What to avoid…' : panel.promptHint();
  editorText.setAttribute('aria-label', neg ? 'Negative prompt' : 'Prompt');
  editorText.value = neg ? panel.state.negative : panel.state.prompt;
  promptEditor.show();
  setTimeout(() => editorText.focus(), 50);
}
$('#prompt-more').addEventListener('click', (e) => fieldMenu.open(e.currentTarget, [
  { items: [
    { act: 'write-prompt', icon: qwenIcon(), label: 'Write prompt…', sub: promptMakerSub('the prompt'), hidden: !qwenOn(), fn: () => openPromptHelp() },
    { act: 'talk-prompt', icon: 'i-mic', label: 'Talk prompt', sub: 'Say it; it gets written for you', hidden: !qwenOn() || !speechSupport(), fn: () => openPromptHelp({ listen: true }) },
    // Batch 36: Qwen (local, free). Prompt from a photo works on any preset (it replaced Prompt from reference).
    { act: 'prompt-from-photo', icon: 'i-image-plus', label: 'Prompt from a photo…', sub: 'Qwen looks at a photo or moodboard and writes a matching prompt', hidden: !qwenOn(), fn: () => promptFromPhoto() },
    { act: 'vary-per-picture', icon: 'i-shuffle', label: 'Vary per picture…', sub: 'Qwen writes prompt variants: run them now or overnight', hidden: !qwenOn(), fn: () => varyPerPicture() },
  ] },
  { items: [
    { act: 'expand', icon: 'i-maximize-2', label: 'Expand', fn: () => openEditor() },
    { act: 'clear-prompt', icon: 'i-trash-2', label: 'Clear prompt', hidden: !panel.state.prompt, fn: () => clearField('prompt') },
  ] },
]));
// Batch 19: the same options as Prompt (Claude writes only the negative prompt), plus Remove.
$('#neg-more').addEventListener('click', (e) => fieldMenu.open(e.currentTarget, [
  { items: [
    { act: 'write-prompt', icon: qwenIcon(), label: 'Write prompt…', sub: promptMakerSub('the negative prompt'), hidden: !qwenOn(), fn: () => openPromptHelp({ field: 'negative' }) },
    { act: 'talk-prompt', icon: 'i-mic', label: 'Talk prompt', sub: 'Say it; it gets written for you', hidden: !qwenOn() || !speechSupport(), fn: () => openPromptHelp({ listen: true, field: 'negative' }) },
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

/** The form's pictures, files, mask and corners as they are now (restoreSlots puts them back). */
const keepSlots = () => ({ refs: { ...refs.values }, inputs: { ...fileInputs.values }, mask: maskSlot.value, maskPreview: maskSlot.preview, corners: cornerSlot.value, cornersPreview: cornerSlot.preview });
// They are also kept on this device like the prompt, so a reload (Android drops the page in the background) brings them back.
const SLOTS_STORE = 'conceptSlots.v1';
let slotsReady = false; // nothing is written before the saved ones were read
let borrowed = 0;       // the builder / variations are using the form
// While the form shows something else (borrowed, or a batch job being edited) nothing of it is written down: the app
// closed right then would open with that text and those LoRAs instead of the own ones.
panel.held = loraRow.held = () => borrowed > 0 || !!editing;
function saveSlots() {
  if (!slotsReady || borrowed || editing || !current) return;
  const { maskPreview, cornersPreview, ...keep } = keepSlots();
  const sources = Object.fromEntries(Object.values(keep.refs).filter((r) => refSources.has(r)).map((r) => [r, refSources.get(r)]));
  try { localStorage.setItem(SLOTS_STORE, JSON.stringify({ preset: current.id, ...keep, sources })); } catch { /* storage full or blocked */ }
}
/** Once, after the first preset list: the slots of the last visit, when the form is on the same preset. */
function restoreSaved() {
  slotsReady = true;
  let s = null;
  try { s = JSON.parse(localStorage.getItem(SLOTS_STORE)); } catch {}
  if (!s || s.preset !== current?.id) return;
  for (const [ref, id] of Object.entries(s.sources || {})) refSources.set(ref, id);
  restoreSlots(s);
  // A file that was removed from ComfyUI's input folder leaves an empty slot (ComfyUI not answering: kept).
  const gone = (ref) => fetch(inputViewUrl(ref), { method: 'HEAD', cache: 'no-store' }).then((r) => r.status === 404, () => false);
  for (const [node, ref] of Object.entries(refs.values)) gone(ref).then((x) => { if (x && refs.values[node] === ref) { delete refs.values[node]; refs.render(refs.slots); paintMask(); } });
  for (const [key, ref] of Object.entries(fileInputs.values)) gone(ref).then((x) => { if (x && fileInputs.values[key] === ref) { delete fileInputs.values[key]; fileInputs.render(fileInputs.slots); saveSlots(); } });
  const mask = maskSlot.value;
  if (mask) gone(mask).then((x) => { if (x && maskSlot.value === mask) maskSlot.restore(null); });
}
/** Batch 42: put the picture slots, mask and corners back after the form was borrowed (builder / variations). */
// Batch 43: exactly as they were: a slot that was empty is emptied again (it used to keep the borrowed picture).
function restoreSlots(keep) {
  const want = keep.refs || {};
  for (const node of Object.keys(refs.values)) if (!want[node]) delete refs.values[node];
  for (const [node, ref] of Object.entries(want)) if (ref && refs.slots.some((s) => s.node === node)) refs.values[node] = ref;
  refs.render(refs.slots);
  fileInputs.load(keep.inputs);
  paintMask(); // the mask and corner slots learn the picture first: a new picture empties them
  if (current?.ai?.mask) maskSlot.restore(keep.mask, keep.maskPreview);
  if (current?.ai?.corners) cornerSlot.restore(keep.corners, keep.cornersPreview);
}
/** A result's or batch job's pictures, files, mask and corners -> the form (what an older one did not record stays as it is). */
function loadInputs(meta) {
  if (meta.reference && typeof meta.reference === 'object') loadReference(meta.reference);
  if (meta.inputs && typeof meta.inputs === 'object') fileInputs.load(meta.inputs);
  if (typeof meta.mask === 'string' && current?.ai?.mask && meta.mask !== maskSlot.value) maskSlot.restore(meta.mask);
  if (typeof meta.corners === 'string' && current?.ai?.corners && meta.corners !== cornerSlot.value) cornerSlot.restore(meta.corners);
  saveSlots();
}
/** Batch 43: a result's pictures -> the form's slots; slots the result left empty are emptied (Reuse, Re-roll, Edit). */
function loadReference(reference) {
  const slots = current?.ok ? current.controls?.images || [] : [];
  const refMap = slots.length ? remapReference(reference, slots) : {};
  refs.values = {};
  for (const [node, ref] of Object.entries(refMap)) if (ref) refs.values[node] = ref;
  refs.render(refs.slots);
  paintMask(); // as in restoreSlots: before a mask is set
}

/** N variations -> N batch jobs (built like + Batch), added NOT started; the Variations sheet. */
async function addVariations(a, r) {
  const keep = { preset: current?.id, panel: panel.snapshot(), ...keepSlots() }; // Batch 42: + pictures, mask, corners
  borrowed++;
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
    borrowed--;
    restoreSlots(keep);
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
      const index = waiting.findIndex((x) => x.jobs.some((y) => y.id === row.ids[0]));
      if (index < 0) return toast('That job already started');
      startEdit({ ids: waiting[index].jobs.map((x) => x.id), jobs: waiting[index].jobs, index, label: waiting[index].jobs[0].label });
    },
    onRemoveAll: async () => { for (const j of added) { try { await api.removeScheduled(j.id); } catch {} } await batchSheet.refresh(); toast(`Removed ${added.length} jobs`); },
    onOpenBatch: () => batchSheet.open(),
  });
  return added;
}

/**
 * Batch 41: one picture request for the LoRA builder (Build tab), made exactly like Run: the preset, the picture in
 * its first slot, the prompt and settings, and optionally a LoRA. The form is put back afterwards, as for Claude's
 * variations. One at a time (they share the form). -> the queue item { key, promptId, historyId }.
 */
let builderChain = Promise.resolve();
function builderGenerate(job) {
  const run = builderChain.then(() => builderGenerateNow(job));
  builderChain = run.catch(() => {});
  return run;
}
async function builderGenerateNow({ preset, prompt, settings, image, lora }) {
  if (lock.locked() || queue.active.some((i) => !i.meta?.build)) throw Object.assign(new Error('A run is going on the Run screen. Wait until it is done.'), { code: 'busy' });
  const wf = workflows.find((w) => w.id === preset);
  if (!wf) throw new Error('The preset for this picture is not available.');
  if (wf.availability?.status === 'unavailable') throw new Error(`${wf.short || wf.label} is unavailable: ${wf.availability.reason}`);
  if (lora) { // lora-01: ComfyUI takes a LoRA only by the exact name it lists (backslashes on Windows)
    const files = await installedLoras(), norm = (f) => String(f).replace(/\\/g, '/');
    const listed = files.find((f) => norm(f) === norm(lora.file));
    if (!listed && !files.offline) throw new Error('Your rough LoRA is not in ComfyUI (was it deleted or renamed?)');
    if (listed) lora = { ...lora, file: listed };
  }
  const keep = { preset: current?.id, panel: panel.snapshot(), family: loraRow.family, picks: loraRow.family ? loraRow.picks : null, ...keepSlots() }; // Batch 42: + pictures, mask, corners
  borrowed++;
  let fam = null, prevPicks = null;
  try {
    selectPreset(preset, { remember: false });
    // Batch 43: the LoRA picks of the builder's family (e.g. FLUX 3 Klein) are put back below even when the
    // form was on another family, and the form's own pictures (a second slot) never go into a builder picture.
    fam = loraRow.family; prevPicks = fam ? [...loraRow.picks] : null;
    refs.values = {}; refs.render(refs.slots);
    if (image) {
      const slot = refs.slots[0];
      if (!slot) throw new Error('This preset takes no picture.');
      if (!(await refs.useImage(slot.node, image))) throw new Error('The starting picture could not be loaded.');
    }
    // Batch 43: a builder picture is square at 1K with no negative, whatever the form was set to (4K could fail).
    panel.applyChanges({ prompt: prompt ?? '', negative: '', aspect: '1:1', res: '1k', batch: 1, seed: 'random' }, settings || null);
    if (lora && loraRow.family) loraRow.picks = [{ file: lora.file, strength: lora.strength ?? 1 }];
    const r = await buildRun();
    if (!r?.jobs?.length) throw new Error('The picture request could not be built.');
    await beforeComfyQueue(r.workflowId, r.jobs);
    r.jobs[0].meta.build = true; // made for the builder: it does not count as "a run is going", also after a reload
    return (await queue.submit(withMemoryOptions(r.workflowId, r.jobs)))[0];
  } finally {
    if (lora && fam && loraRow.family === fam) loraRow.picks = prevPicks; // Batch 43: before switching back
    if (keep.preset && keep.preset !== current?.id && workflows.some((w) => w.id === keep.preset)) selectPreset(keep.preset, { remember: false });
    panel.restore(keep.panel);
    borrowed--;
    restoreSlots(keep);
    if (lora && keep.picks && loraRow.family === keep.family) loraRow.picks = keep.picks;
  }
}

// ---- COMFY-630: the PC away, and back ----------------------------------------
guardPc(hasNative('shareImage') ? '[data-act="share"]' : ''); // the Android app shares by fetching from the PC
const keeper = new FileKeeper({ kid: api.kidDevice, busy: () => isLocked(),
  entries: async () => { const s = await api.getHistory(); return pc.away ? null : s.flatMap((x) => x.entries); } });
let events = null;
/** The server watches workflows/ and pushes an event when it changes. */
function listen() {
  events?.close();
  try {
    events = new EventSource('/api/events');
    events.addEventListener('workflows', () => loadWorkflows(current?.id));
    events.addEventListener('songs', () => songsNamed());
  } catch {}
}
onPc(async (away) => {
  if (away) { banner(''); if (launchOverlay.state !== 'starting') launchOverlay.hide(); paintThumbs(); paintShell(); return; }
  paintThumbs();
  comfy.reconnectNow({ force: true });
  listen();
  forgetNoPoster();
  try { config = await api.getConfig(); } catch { return; }
  ask('kid', async () => { const s = await api.getKidSafe(); setKidMode(s?.device?.kid); document.body.classList.remove('kid-pending'); }).catch(() => {});
  await loadWorkflows(current?.id);
  loadClaude(); loadQwen(); loadMemorySettings();
  batchSheet.refresh(); projectChip.refresh(); reloadLists();
  queue.resync();
  paintShell();
  keeper.soon(5000);
});

// ---- start ---------------------------------------------------------------
async function start() {
  // Batch 24: ComfyUI not running -> the Launch ComfyUI card over the app.
  // (one slow answer is not enough: it shows only if ComfyUI still does not answer, and the socket is not up, 4 s later)
  try { await ask('config', async () => { config = await api.getConfig(); }); if (!config.comfyReachable) setTimeout(() => { if (!comfy.connected) checkComfy(); }, 4000); } catch { banner(PRESETS_BANNER); }
  await loadWorkflows();
  loadMemorySettings();
  await loadClaude();
  loadQwen(); // not awaited, so a dropped run is restored at once
  await handleLaunchParams();
  // Jobs still active when the page was dropped (Android background): back in
  // the strip and locked, results caught up from /history.
  const back = queue.restore();
  const run = back.filter((i) => !i.meta?.build); // a LoRA build's pictures do not lock the form
  if (run.length) lock.started(run);
  comfy.connect();
  started = true;
  paintThumbs();
  pcCard.poll(); // now that this page's own runs are back: the other devices' ones
  if (back.length) queue.resync();
  // The server watches workflows/ and pushes an event when it changes.
  listen();
  keeper.soon(15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { resume(); loadWorkflows(current?.id); } });
  window.addEventListener('pageshow', (e) => { if (e.persisted) resume(); });
  window.addEventListener('focus', resume);
  window.addEventListener('online', () => { resume(); if (presetsRetry) loadWorkflows(current?.id); });
  $('#banner')?.addEventListener('click', () => { if ($('#banner').textContent === PRESETS_BANNER) loadWorkflows(current?.id); });
  // Restored jobs belong to the old page's websocket client: poll /history for them.
  setInterval(() => { if (!document.hidden && queue.active.length) queue.resync(); }, 4000); // Batch 42: any active job, not only restored ones (a fast job can finish before its POST reply)
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
start();
// For tests and poking around from DevTools.
window.conceptApp = { keeper, setKidMode, notionLists, currentScreen, nodesBtn, openFiles, openBoard, projectBoard, handOff, get handoff() { return handoff; }, goSection, goPage, musicView, musicBar, openMusic, get section() { return section; }, sectionOf: (id) => sectionOfPreset(workflows.find((w) => w.id === id)), loraManager, builds3d, savePreset, maskSlot, cornerSlot, modelThumbs, historyView, isLegacyPreset, choosePreset, comfy, queue, panel, refs, fileInputs, viewer, picker, selectPreset, loadWorkflows,
  lock, resume, connBanner, launchOverlay, qwen: { get status() { return qwenStatus; }, variations: qwenVariations, change: changeSheet, autoCheck, pickBestTake, bestTake, reroll, promptFromPhoto, get fromPhoto() { return fromPhoto; }, loadQwen }, claude: { get status() { return claudeStatus; }, sheet: claudeSheet, chat: chatSheet, bar: claudeBar, saveSheet: saveClaudeGraph, fab: claudeFab, settingsSheet, variationsSheet, applyClaude, loadClaude }, promptEditor, nodeView, modelViewer, audioPlayer, videoPlayer, fileSheet, outputPicker, presetChooser, importSheet, openFile, useAsReference, saveToDrive, referencePresets, get workflows() { return workflows; }, get current() { return current; } };
