// api.js - calls to THIS app's server (/api/*): presets, history, config.
// (Calls to ComfyUI itself are in comfy-client.js.)
import { heard, check } from './lib/pc.js';

async function req(method, url, body, { timeoutMs = 0 } = {}) {
  const opts = { method, headers: {} };
  // Batch 42: a call that must not hang forever (Files' list) gives up after timeoutMs.
  if (timeoutMs && typeof AbortSignal !== 'undefined' && AbortSignal.timeout) opts.signal = AbortSignal.timeout(timeoutMs);
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
  let r;
  try { r = heard(await fetch(url, opts)); } catch (e) {
    check(); // COMFY-630: is the PC away?
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw new Error('The PC did not answer in time. Check that it is awake, then open Files again.');
    throw e;
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `${method} ${url} failed (${r.status})`);
  return data;
}
export const HISTORY_TIMEOUT_MS = 20000; // batch 42
export const getConfig = () => req('GET', '/api/config');
// Kid mode (server/kidsafe.js): this device's state; PIN; this device on/off; parent controls (PIN each time).
export const getKidSafe = () => req('GET', '/api/kidsafe');
export const kidSetPin = (body) => req('POST', '/api/kidsafe/pin', body);
export const kidThisDevice = (body) => req('POST', '/api/kidsafe/device', body);
export const kidParent = (body) => req('POST', '/api/kidsafe/parent', body);
/** Batch 43: this is a Kid mode device, or may be one (the PC has not answered yet): fail closed. */
export const kidDevice = () => {
  const c = globalThis.document?.body?.classList;
  return !!c && (c.contains('kid-mode') || c.contains('kid-pending'));
};
/**
 * Batch 43: on a Kid mode device, does the PC hide any of these /view URLs (it answers them with its
 * "Hidden by Kid mode" picture and an X-Kid-Mode header)? Save / Share ask first, so a native download
 * (which may not carry this device's cookie) never gets the real file. Fails closed: no answer = hidden.
 * Not a Kid mode device -> false at once (nothing is asked).
 */
export async function kidHides(urls, { fetchImpl = globalThis.fetch } = {}) {
  if (!kidDevice()) return false;
  for (const u of urls) {
    try {
      let r = await fetchImpl(u, { method: 'HEAD', cache: 'no-store', credentials: 'same-origin' });
      if (r.status === 405) { r = await fetchImpl(u, { cache: 'no-store', credentials: 'same-origin' }); r.body?.cancel?.().catch?.(() => {}); } // no HEAD: the headers of a GET
      if (!r.ok || r.headers.get('X-Kid-Mode')) return true;
    } catch { return true; }
  }
  return false;
}
/** Before any ComfyUI queue: the server applies the memory profile (unload
 *  Ollama always on small GPUs, only when free VRAM is short on big ones).
 *  light: this run loads no AI model, nothing is unloaded or freed for it. */
export async function prepareComfyQueue(workflow, { light = false } = {}) {
  try { return await req('POST', '/api/memory/before-queue', { workflow, ...(light ? { light } : {}) }); } catch { return null; }
}
export const getWorkflows = ({ fresh = false } = {}) => req('GET', '/api/workflows' + (fresh ? '?fresh=1' : '')).then((d) => d.workflows);
// Save as preset (node view): graphs saved into a picker section.
export const saveGraphPreset = (body) => req('POST', '/api/graph-presets', body);
export const updateGraphPreset = (id, patch) => req('PATCH', `/api/graph-presets/${encodeURIComponent(id)}`, patch);
export const deleteGraphPreset = (id) => req('DELETE', `/api/graph-presets/${encodeURIComponent(id)}`);
export function importWorkflow(file) {
  const fd = new FormData();
  fd.append('file', file, file.name);
  return req('POST', '/api/workflows', fd);
}
export const getHistory = (favoritesOnly, folder) => req('GET', '/api/history' + (folder ? `?folder=${encodeURIComponent(folder)}` : favoritesOnly ? '?favorites=1' : ''), undefined, { timeoutMs: HISTORY_TIMEOUT_MS }).then((d) => d.sessions);
// History multi-select (batch 3): delete from the PC, folders (labels only).
export const deleteHistory = (ids) => req('POST', '/api/history/delete', { ids });
export const getFolders = () => req('GET', '/api/folders');
export const createFolder = (name) => req('POST', '/api/folders', { name });
export const addToFolder = (id, ids) => req('POST', `/api/folders/${encodeURIComponent(id)}/items`, { add: ids });
export const removeFromFolder = (id, ids) => req('POST', `/api/folders/${encodeURIComponent(id)}/items`, { remove: ids });
export const renameFolder = (id, name) => req('PATCH', `/api/folders/${encodeURIComponent(id)}`, { name });
export const deleteFolder = (id) => req('DELETE', `/api/folders/${encodeURIComponent(id)}`);
export const addHistory = (entry) => req('POST', '/api/history', entry);
export const patchHistory = (id, patch) => req('PATCH', `/api/history/${encodeURIComponent(id)}`, patch);
// The app's results on the PC ("From Comfy UI") and Save to Drive.
export const getOutputs = ({ kind, offset = 0, limit = 60 } = {}) => req('GET', `/api/outputs?${new URLSearchParams({ ...(kind ? { kind } : {}), offset, limit })}`);
// Memory switches (batch 3): CPU text encoder, Ollama CPU mode.
export const getMemorySettings = () => req('GET', '/api/memory/settings');
export const setMemorySettings = (patch) => req('POST', '/api/memory/settings', patch);
export const saveToDrive = (f, kind, folder) => req('POST', '/api/drive/save', { filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output', ...(kind ? { kind } : {}), ...(typeof folder === 'string' ? { folder } : {}) });
// Batch 8: Save to… folder chooser (folders of My Drive).
export const getDriveFolders = (path = '', project = null) => req('GET', `/api/drive/folders?${new URLSearchParams({ path, ...(project ? { project } : {}) })}`);
export const makeDriveFolder = (path, name) => req('POST', '/api/drive/folders', { path, name });
// Batch 11: projects (folders under Creative/PROJECTS/ACTIVE on Drive).
export const getProjects = () => req('GET', '/api/projects');
export const browseProjects = (path = '') => req('GET', `/api/projects/browse?${new URLSearchParams({ path })}`);
export const markProject = (path) => req('POST', '/api/projects', { path });
export const newProject = (name, parent = '') => req('POST', '/api/projects/new', { name, parent });
export const moveToProject = (ids, project, folder = '') => req('POST', '/api/projects/move', { ids, project: project || null, folder: project ? folder || '' : '' });
// batch 32: folders inside a project
export const getProjectFolders = (project) => req('GET', `/api/projects/folders?${new URLSearchParams({ project })}`);
export const newProjectFolder = (project, path) => req('POST', '/api/projects/folder', { project, path });
// Batch 36: delete a project ({project}), a folder in it ({project, folder}) or a grouping folder ({group}), outputs included; dry counts.
export const deleteProjectScope = (scope, dry = false) => req('POST', '/api/projects/delete', { ...scope, dry });
// Batch 12: desktop ComfyUI in the app, and batches the PC runs later.
export const getPcNow = () => req('GET', '/api/pc/now');
export const getPcJob = (promptId) => req('GET', `/api/pc/job/${encodeURIComponent(promptId)}`);
export const getSchedule = () => req('GET', '/api/schedule');
export const addToSchedule = (jobs) => req('POST', '/api/schedule/jobs', { jobs });
export const removeScheduled = (id) => req('DELETE', `/api/schedule/jobs/${encodeURIComponent(id)}`);
export const orderSchedule = (ids) => req('POST', '/api/schedule/order', { ids });
/** Batch 14: SAM 2 "Select" in the mask editor -> the mask as a PNG Blob (white = the object). */
export async function samSelect(image, points) {
  const r = await fetch('/api/sam/select', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image, points }) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Select failed (${r.status})`);
  return r.blob();
}
export const replaceScheduled = (ids, jobs) => req('POST', '/api/schedule/replace', { ids, jobs }); // batch 13: Edit
export const startSchedule = (at = null) => req('POST', '/api/schedule/start', { at });
export const stopSchedule = () => req('POST', '/api/schedule/stop', {});
export const clearSchedule = () => req('POST', '/api/schedule/clear', {});
// Batch 9: History tags (background tagger) and the stills it reads for 3D / video.
export const getTagger = () => req('GET', '/api/tagger');
export const setTagger = (enabled) => req('POST', '/api/tagger', { enabled });
/** clip: batch 36, the still is a grid of frames from the whole video (motion and camera tags). */
export async function uploadPreview(id, blob, { clip = false } = {}) {
  // Batch 43: a Kid mode device sends no stills (they are made on the device, unchecked).
  if (kidDevice()) throw new Error('Not sent from a Kid mode device');
  const r = await fetch(`/api/history/${encodeURIComponent(id)}/preview${clip ? '?clip=1' : ''}`, { method: 'POST', headers: { 'Content-Type': blob.type || 'image/jpeg' }, body: blob });
  if (!r.ok) throw new Error(`Preview upload failed (${r.status})`);
  return r.json();
}
/** A 3D model's still (rendered on this device) becomes its poster on the PC (server/posters.js). */
export async function uploadPoster(file, blob) {
  if (kidDevice()) throw new Error('Not sent from a Kid mode device'); // batch 43, as uploadPreview
  const q = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder || '', type: file.type || 'output' });
  const r = await fetch(`/api/poster?${q}`, { method: 'POST', headers: { 'Content-Type': blob.type || 'image/png' }, body: blob });
  if (!r.ok) throw new Error(`Poster upload failed (${r.status})`);
  return r.json();
}
// Batch 16: Claude. The key goes to the PC once and never comes back (only hasKey / source).
export const getClaude = () => req('GET', '/api/claude');
export const setClaude = (patch) => req('POST', '/api/claude', patch);
export const setClaudeKey = (key) => req('POST', '/api/claude/key', { key });
/** -> { reply, actions, model, modelName, costUsd, spentUsd, limitUsd } ; errors carry .code ('off' | 'no-key' | 'limit'). */
export async function askClaude(body) {
  const r = await fetch('/api/claude/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `Claude failed (${r.status})`), { code: data.code, status: r.status });
  return data;
}

// Batch 36: Qwen 4 (local, in Ollama on the PC; it replaced Gemma).
// task: write | describe | variations | rank | review | revise | caption.
export const getQwen = () => req('GET', '/api/qwen');
export async function askQwen(task, body) {
  const r = await fetch(`/api/qwen/${task}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `Qwen failed (${r.status})`), { code: data.code, status: r.status });
  return data;
}

// Batch 24: start Comfy Desktop on the PC (when ComfyUI is not running).
export const launchComfy = () => req('POST', '/api/comfy/launch', {});
/** Batch 25: { comfyRunning, desktopRunning } - is Comfy Desktop open but not starting ComfyUI? */
export const launchStatus = () => req('GET', '/api/comfy/launch');
// Batch 44: cover art for audio (server/covers.js)
export const getCoverStatus = () => req('GET', '/api/cover/status');
export const setCoverAuto = (auto) => req('POST', '/api/cover/settings', { auto });
export const setCoverOlder = (older) => req('POST', '/api/cover/settings', { older });
export const coverAction = (file, action, from) => req('POST', '/api/cover', { filename: file.filename, subfolder: file.subfolder || '', type: file.type || 'output', action, ...(from ? { from: { filename: from.filename, subfolder: from.subfolder || '', type: from.type || 'output' } } : {}) });

// The Music pages: a song was started (its play count; dur: the length the player read)
export const songPlayed = (f, dur) => req('POST', '/api/music/play', { filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output', ...(dur > 0 ? { dur } : {}) });
