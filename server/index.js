// index.js - the app server.
// -----------------------------------------------------------------------------
//   /            -> the PWA (static files from app/)
//   /comfy/*     -> reverse proxy to ComfyUI (HTTP + websocket), see proxy.js
//   /api/config     GET   app settings + whether ComfyUI answers
//   /api/workflows  GET   presets with detected controls + default (fresh-client preset); POST import (multipart or JSON)
//   /api/history    GET   sessions -> entries; POST add entry
//   /api/editor/*        the video editor: edits, preview copies, export (server/editor/routes.js)
//   /api/poster     GET   ?filename&subfolder&type[&size=lg][&v]  a result's premade thumbnail (server/posters.js);
//                   POST  same query + image bytes: a 3D model's still, rendered on a phone, as its poster
//   /api/model      GET   ?filename&subfolder&type[&v]  a 3D result's light copy (server/model-lite.js), gzipped
//   /api/history/:id PATCH favourite / images / status / title (a song's name)
//   /api/music/play POST {filename, subfolder, type, dur?}  a song was started: its play count (server/music.js)
//   /api/history/:id/preview POST image bytes: 3D still / video first frame for the tagger (batch 9);
//                   ?clip=1: a grid of frames from the whole video (batch 36: motion and camera tags)
//   /api/tagger     GET status, POST {enabled}  background History tags (server/tagger.js)
//   /api/events     GET   Server-Sent Events ("workflows" when the folder changes, "songs" when Qwen named a song)
//   /share          POST  Android share target
//   /api/ollama/unload POST  unload Ollama models (keep_alive 0) now
//   /api/comfy/launch POST  start Comfy Desktop on this PC when ComfyUI is not running (batch 24)
//   /api/train      POST {family, folder, slug, name, steps} start AI Toolkit; /api/train/status GET; /api/train/stop POST (batch 30, server/trainer.js)
//   Batch 31 - the LoRA Manager: /api/train/queue GET; POST /api/train/jobs (queue one), /remove {id},
//                   /order {ids}, /schedule {at|null}, /start (now), /clear; /api/loras GET, /check, /delete,
//                   /import (raw .safetensors), /keep {key, step}, /samples/<slug>/<file> (server/lora-library.js)
//   Batch 41 - the guided LoRA builder: /api/lora-builds GET (list), POST; /api/lora-builds/:id GET, PUT, DELETE (server/lora-builds.js)
//   COMFY-617 - 3D builds (one item of a picture becomes a Blender model): /api/builds3d..., see server/builds3d.js
//   /api/qwen       GET status; /api/qwen/{write,describe,variations,rank,review,revise,caption,check} POST (batch 36, server/qwen.js; was Gemma)
//   /api/memory     GET   detected GPU/RAM, memory profile (always auto, from VRAM) (?fresh=1)
//   /api/memory/before-queue POST {workflow}  unload Ollama if this profile/free VRAM says so
//   /api/memory/settings GET, POST {textEncoderCpu}  the memory switch (data/memory-settings.json)
//   /api/workflows?fresh=1 also lists the AI Workflow presets (workflows/ai/*.json,
//                   availability computed live from ComfyUI /object_info + model
//                   lists + GPU/RAM)
//   /api/outputs    GET   ?kind=image&offset&limit  the app's results on the PC ("From Comfy UI"), see outputs.js
//   /api/drive/save POST  {filename, subfolder, type, kind, folder?}  copy a result into Google Drive (drive.js)
//   /api/drive/folders GET ?path= / POST {path, name}  list / make folders in My Drive (Save to…)
//   Batch 11 - projects (folders under Creative/PROJECTS/ACTIVE, server/projects.js) and
//   filing every output there (server/filer.js):
//   /api/projects          GET   projects + counts, current, Unsorted count, filing status
//   /api/projects/browse   GET   ?path=Apps  sub folders of ACTIVE (project / grouping folder)
//   /api/projects          POST  {path}            an existing folder becomes a project
//   /api/projects/new      POST  {name, parent}    new folder (+ "__comfy outputs") as a project
//   /api/projects/move     POST  {ids, project}    entries (+ what was made from them) to a project
//   Batch 12 - desktop ComfyUI in the app (server/pc-sync.js) and batches (server/scheduler.js):
//   /api/pc/now            GET   what the PC is running (the "PC is running" card)
//   /api/pc/job/:promptId  GET   a job's workflow (API graph + UI workflow) to open on the phone
//   /api/schedule          GET   the batch; POST /api/schedule/jobs {jobs}, DELETE /api/schedule/jobs/:id,
//                          POST /api/schedule/order {ids}, /start {at|null}, /stop, /clear
//   Batch 16 - Claude (server/claude.js; the API key stays on the PC):
//   Kid mode (server/kidsafe.js): per device (cookie "cdev"), parent PIN, prompt check, safety
//   negatives, picture check. /api/kidsafe GET this device; POST /pin {pin, oldPin?},
//   /device {on, pin?} (this device), /parent {pin, device?, newDevicesKid?, clearLog?}
//   /api/claude            GET settings + key status (never the key) + this month's spend; POST {enabled, limitUsd, maxPictures}
//   /api/claude/key        POST {key} / DELETE     /api/claude/ask  POST {mode, model, text, chat, form, pictures, pictureTotal, screen}
//   /scripts/* /extensions/* /assets/* -> ComfyUI too (custom-node extensions
//                   that import from the ComfyUI root instead of /comfy/)
// Binds 127.0.0.1 only. Remote access = `tailscale serve` in front of it.
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { loadConfig, probeComfy, ROOT } from './config.js';
import crypto from 'node:crypto';
import { createComfyProxy, isViewPath } from './proxy.js';
import { kidOddRawPath, kidApiClosedFor } from './kidsafe.js';
import { createKidSafe, createClassifier, findPython, findFfmpeg, readCookie, graphTexts, graphFiles, COOKIE, HIDDEN_SVG, CLOSED_HTML } from './kidsafe.js';
import { serveStatic } from './static.js';
import { WorkflowStore } from './workflows.js';
import { HistoryStore } from './history.js';
import { createOllama } from './ollama.js';
import { createHardware, readGpuBusy } from './hardware.js';
import { createTagger } from './tagger.js';
import { createQwen } from './qwen.js';
import { createComfyLauncher } from './comfy-launch.js';
import { createTrainer } from './trainer.js';
import { createLoraBuilds, kidBuild, keepBuildText } from './lora-builds.js';
import { createBuilds3d, kidBuild3d } from './builds3d.js';
import { createPipeline } from './builds3d/pipeline.js';
import { createBlender } from './builds3d/blender.js';
import { createLoraLibrary, LoraMeta, LoraPrefs } from './lora-library.js';
import { createMemory } from './memory.js';
import { handleShare } from './share.js';
import { readBody, parseMultipart, parseJsonBody } from './multipart.js';
import { createComfyInfo } from './comfy-info.js';
import { PresetStore } from './presets.js';
import { GraphPresetStore, outputKind } from './graph-presets.js';
import { detectControls } from '../app/js/lib/workflow-detect.js';
import { isHeavy } from '../app/js/lib/memory-options.js';
import { isLightRun } from '../app/js/lib/presets.js';
import { splitOutputs } from '../app/js/lib/outputs.js';
import { isSongEntry } from '../app/js/lib/songs.js';
import { isLegacyPreset, migrateHistoryEntry, resolvePresetId } from '../app/js/lib/legacy-presets.js';
import { defaultPreset } from '../app/js/lib/preset-choice.js';
import { historyOutputs, createOutputDirMemo, createOutputDirCache, mergeOutputs, deleteAppFile } from './outputs.js';
import { FolderStore } from './folders.js';
import { saveToDrive, listDriveFolders, makeDriveFolder } from './drive.js';
import { ProjectStore, KIND_DIRS, cleanFolder } from './projects.js';
import { createFiler } from './filer.js';
import { localPath, driveCopyOf, vanishedEntries, createPruneGuard, serveCopy } from './vanished.js';
import { createPcSync } from './pc-sync.js';
import { createScheduler } from './scheduler.js';
import { createNotion } from './notion.js';
import { createNotionLists } from './notion-lists.js';
import { createSam } from './sam.js';
import { createClaude } from './claude.js';
import { createPosters } from './posters.js';
import { createCovers } from './covers.js';
import { createMusic } from './music.js';
import { createModelLite } from './model-lite.js';
import { createEditor } from './editor/routes.js';

const GROUP_OF = { image: 'Image', '3d': '3D', video: 'Video', audio: 'Audio' };
const COMFY_SNIPPET = '<link rel="stylesheet" href="/comfy-tweaks.css" data-concept-tweaks><script src="/js/comfy-tweaks.js" data-concept-tweaks></script>';

// Written to stdout/stderr, which start-background.vbs sends to data\server.log.
const log = (...a) => console.error(new Date().toISOString(), ...a);

const json = (res, status, body, { etag = false } = {}) => {
  if (status === 409 || status >= 500) log(`answered ${status}:`, body?.error || '', body?.detail || '');
  // Batch 43: Kid mode: any listed word in what a kid device is sent (another device's titles, names, prompts) is hidden.
  if (res.kidScrub) body = res.kidScrub(body);
  // Batch 43: a 413 keeps the connection (readBody drains the rest of the oversize body): "Connection: close" with
  // the body still coming reset the connection on Windows, so the client saw a network error, not the 413.
  const text = JSON.stringify(body), head = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const asked = res.req?.headers || {};
  // etag: true (the History list): the phone keeps its copy and is told "304, not changed" instead of getting it all again.
  if (etag) {
    head.ETag = `W/"${crypto.createHash('sha1').update(text).digest('base64url')}"`;
    head['Cache-Control'] = 'private, no-cache';
    if (String(asked['if-none-match'] || '').split(',').some((t) => t.trim() === head.ETag)) { res.writeHead(304, { ...head, Vary: 'Accept-Encoding' }); return void res.end(); }
  }
  if (text.length < 8192) { res.writeHead(status, head); return void res.end(text); }
  head.Vary = 'Accept-Encoding';
  if (!/\bgzip\b/.test(asked['accept-encoding'] || '')) { res.writeHead(status, head); return void res.end(text); }
  res.writeHead(status, { ...head, 'Content-Encoding': 'gzip' }); // sent now, so nothing else answers while it is being zipped
  zlib.gzip(text, { level: 4 }, (e, z) => (e ? res.destroy() : res.end(z)));
};

/** Batch 43: what History / the batch keep of the device that made something: a hash of its cookie id, so the id itself
 *  (which IS the device's key) is never stored next to the results or sent to another device. */
export const deviceTag = (id) => (id ? crypto.createHash('sha256').update(`cdev|${id}`).digest('base64url').slice(0, 16) : undefined);

/** A download's name in a header: headers hold Latin letters only (Node throws on the rest), so a plain copy plus the real name (RFC 5987). */
export const attachmentNamed = (name) => `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`;

/** Batch 43: Kid mode: text a kid device may see only for its own results (the owner's rule, 2026-12-20). An entry made by
 *  another device (or by none: older entries, desktop runs) keeps only what is not text written for or about it. */
const KID_KEEP = ['id', 'sessionId', 'createdAt', 'promptId', 'workflow', 'seed', 'width', 'height', 'steps', 'strength', 'action', 'images', 'files', 'favorite', 'status', 'project', 'folder', 'source', 'origin', 'preview', 'clip'];
export function kidEntry(e, tag) {
  const { device, filed, ...rest } = e;
  if (tag && device === tag) return rest;
  const out = Object.fromEntries(KID_KEEP.filter((k) => rest[k] !== undefined).map((k) => [k, rest[k]]));
  out.prompt = '';
  if (rest.parent && typeof rest.parent === 'object') out.parent = { historyId: rest.parent.historyId, image: rest.parent.image };
  if (rest.tags) out.tags = {}; // "tagged" (so the app sends no still for it), but no tags or caption
  out.other = true;
  return out;
}
/** COMFY-624: a job of ComfyUI's queue as one device sees it: mine = this device started it. A kid device learns of
 *  another device's job only that it runs, how far it is and with which preset; not its prompt, nor its History id. */
export function deviceJob(job, entry, tag, kid) {
  const mine = !!tag && entry.device === tag;
  if (kid && !mine) return { ...job, mine, meta: { workflow: entry.workflow } };
  const { id, device, sessionId, createdAt, project, folder, images, files, filed, claudeGraph, status, tags, promptId, ...meta } = entry;
  return { ...job, mine, age: Date.now() - createdAt, historyId: id, meta };
}
/** Batch 43: every string in body with a listed word (hit(s) -> the word or null) -> a placeholder; lists of names drop it.
 *  Graphs are left as they are (a preset's negative prompt often lists such words on purpose; renders are checked anyway). */
const HIDDEN_TEXT = 'Hidden by Kid mode';
const GRAPH_KEYS = new Set(['workflow', 'graph', 'claudeGraph', 'controls', 'defaults', 'inputs', 'prompt_graph']);
export function scrubText(body, hit, depth = 0) {
  if (typeof body === 'string') return body.length > 2 && hit(body) ? HIDDEN_TEXT : body;
  if (!body || typeof body !== 'object' || depth > 40) return body;
  if (Array.isArray(body)) {
    if (body.length && body.every((x) => typeof x === 'string')) return body.filter((x) => !(x.length > 2 && hit(x)));
    return body.map((x) => scrubText(x, hit, depth + 1));
  }
  return Object.fromEntries(Object.entries(body).map(([k, v]) => [k, GRAPH_KEYS.has(k) && v && typeof v === 'object' ? v : scrubText(v, hit, depth + 1)]));
}
/** Kid mode: ComfyUI's node list without the dropdown choices the word list hides (/models leaves them out too). Only the
 *  choices change: old style [["a", "b"], {...}], new style ["COMBO", { options: ["a", "b"] }], and choices with their own inputs. */
export function scrubObjectInfo(info, hit) {
  const bad = (x) => typeof x === 'string' && x.length > 2 && !!hit(x);
  const inputs = (groups) => Object.fromEntries(Object.entries(groups || {}).map(([g, set]) => [g, set && typeof set === 'object' && !Array.isArray(set) ? Object.fromEntries(Object.entries(set).map(([k, s]) => [k, spec(s)])) : set]));
  function spec(s) {
    if (!Array.isArray(s)) return s;
    const [type, o, ...rest] = s;
    if (s.length < 2) return Array.isArray(type) ? [type.filter((x) => !bad(x))] : s;
    const out = o && typeof o === 'object' && !Array.isArray(o) ? { ...o } : o;
    if (Array.isArray(out?.options)) out.options = out.options.filter((x) => !bad(x) && !bad(x?.key)).map((x) => (x?.inputs ? { ...x, inputs: inputs(x.inputs) } : x));
    if ((Array.isArray(type) || Array.isArray(out?.options)) && bad(out?.default)) delete out.default; // it names a choice that is gone
    return [Array.isArray(type) ? type.filter((x) => !bad(x)) : type, out, ...rest];
  }
  return Object.fromEntries(Object.entries(info || {}).map(([name, n]) => [name, n && typeof n === 'object' ? {
    ...n, ...(n.input ? { input: inputs(n.input) } : {}),
    ...(Array.isArray(n.output) ? { output: n.output.map((x) => (Array.isArray(x) ? x.filter((y) => !bad(y)) : x)) } : {}),
  } : n]));
}
/** Batch 43: every string in a value (Qwen's answer), for the Kid mode text check. */
export function stringsOf(v, out = [], depth = 0) {
  if (typeof v === 'string') out.push(v);
  else if (v && typeof v === 'object' && depth < 20) for (const x of Object.values(v)) stringsOf(x, out, depth + 1);
  return out;
}
/** Batch 43: the ComfyUI routes a kid device may use (the app's own; the node view is closed): sub path after /comfy. */
const KID_COMFY_GET = /^\/(?:api\/)?(?:view|history(?:\/[\w-]+)?|queue|prompt|object_info(?:\/[\w-]+)?|models(?:\/[\w-]+)?|system_stats|concept\/progress|ws|index\.html)?$/;
const KID_COMFY_POST = /^\/(?:api\/)?(?:prompt|queue|interrupt|upload\/(?:image|mask))$/;

export { parseJsonBody };

/**
 * Batch 42: is this request from another web page (CSRF / DNS-rebinding style)? True when the browser says
 * Sec-Fetch-Site: cross-site, or an Origin is present whose host:port differs from the Host header.
 * No Origin and no Sec-Fetch-Site (curl, native code) -> false. Only checked for non-GET/HEAD and websocket upgrades.
 */
export function crossOriginRequest(req) {
  if (String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') return true;
  const o = req.headers.origin;
  if (o === undefined || o === '') return false;
  try { return new URL(o).host.toLowerCase() !== String(req.headers.host || '').toLowerCase(); } catch { return true; }
}

/**
 * Is the app opened under one of its own names? A web page whose domain is re-pointed at this PC (DNS rebinding) sends
 * its own name as Host AND Origin, so crossOriginRequest lets it through. Such a page needs a public domain name, so
 * these are fine: localhost, any IP address (LAN, Tailscale 100.x), a bare PC name, *.ts.net, the endings no public
 * domain can have, and cfg.allowedHosts. No Host at all (not a browser) is fine too.
 */
export function hostAllowed(req, allowed = []) {
  const h = String(req.headers.host || '').trim();
  if (!h) return true;
  let name; try { name = new URL(`http://${h}`).hostname.toLowerCase().replace(/\.$/, ''); } catch { return false; }
  if (net.isIP(name.replace(/^\[|\]$/g, '')) || !name.includes('.') || /\.(ts\.net|localhost|local|lan|home|internal|home\.arpa)$/.test(name)) return true;
  return Array.isArray(allowed) && allowed.some((a) => String(a).trim().toLowerCase().replace(/\.$/, '') === name);
}

export function createApp(cfg, opts = {}) {
  const { runSmi, os, env } = opts;
  const appDir = path.join(ROOT, 'app');
  const workflows = new WorkflowStore(cfg.workflowsDir);
  const history = new HistoryStore(cfg.dataDir, { sessionGapMinutes: cfg.sessionGapMinutes });
  const folders = new FolderStore(cfg.dataDir);
  // Batch 11: projects on Drive, and every output filed into its project's folder.
  const projects = new ProjectStore(cfg.dataDir, { projectsDir: cfg.projectsDir });
  let kidsafe = null; // made below (it needs Qwen); the filer waits for kid jobs not checked yet
  const filer = createFiler({ history, projects, getComfyUrl: () => cfg.comfyUrl, outputSubfolder: cfg.outputSubfolder, log, holds: (e) => !!kidsafe?.holds(e.promptId), ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(opts.filer || {}) });
  // /comfy/ page: + app/comfy-tweaks.css and app/js/comfy-tweaks.js (hide the Agent
  // button / toasts, node-view mode); framing allowed for the app's node view.
  const proxy = createComfyProxy(() => cfg.comfyUrl, '/comfy', { injectHtml: COMFY_SNIPPET, frameable: true, optimize: true });
  // Some ComfyUI custom-node extensions import "/scripts/app.js" or call
  // "/api/<their-route>" from the ComfyUI root instead of relative to the page,
  // which under /comfy/ would hit this app. Forward those unchanged.
  const rootProxy = createComfyProxy(() => cfg.comfyUrl, '', { optimize: true });
  const ollama = createOllama(() => cfg.ollamaUrl);
  const hardware = createHardware({ getComfyUrl: () => cfg.comfyUrl, ...(runSmi ? { runSmi } : {}), ...(os ? { os } : {}) });
  const memory = createMemory({ cfg, hardware, ollama, getComfyUrl: () => cfg.comfyUrl, ...(env ? { env } : {}) });
  const comfyInfo = createComfyInfo({ getComfyUrl: () => cfg.comfyUrl });
  // Batch 41: set once the trainer exists (below); the tagger and Qwen ask it before touching the GPU
  let trainingReason = () => null;
  // Batch 9: History tags in the background, only while the GPU is quiet (no game, no ComfyUI job).
  // Batch 23: the tagger also writes a one-line caption. Batch 36: on Qwen 4, like every behind-the-scenes job.
  const tagger = createTagger({ history, dataDir: cfg.dataDir, getComfyUrl: () => cfg.comfyUrl, getOllamaUrl: () => cfg.ollamaUrl, gpuUtil: opts.gpuUtil || (() => readGpuBusy()), blocked: () => trainingReason(), log, model: cfg.qwenModel, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(opts.tagger || {}) });
  // Batch 24: Launch ComfyUI from the phone (starts Comfy Desktop on this PC).
  const launcher = createComfyLauncher({ cfg, probe: () => probeComfy({ ...cfg, comfyUrlExplicit: true }, 1500), log, ...(opts.launchComfy ? { start: opts.launchComfy, exists: () => true } : {}) });
  // Batch 36: Qwen 4 (local, Ollama) behind the scenes: prompt help, auto-check, video review, captions.
  const qwen = createQwen({ getOllamaUrl: () => cfg.ollamaUrl, getComfyUrl: () => cfg.comfyUrl, model: cfg.qwenModel, log, freeVramMB: async () => (await hardware.detect({ fresh: true })).gpu?.freeMB ?? null, trainingNow: () => trainingReason(), ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) });
  // Batch 30: Train a LoRA runs AI Toolkit on this PC (server/trainer.js).
  // Batch 31: a queue that lives through a restart (data/training/queue.json), and the
  // LoRA Manager's Library (server/lora-library.js; what the app knows: data/loras.json).
  const loraMeta = new LoraMeta(cfg.dataDir);
  const loraPrefs = new LoraPrefs(cfg.dataDir);
  const trainer = opts.trainer || createTrainer({ cfg, getComfyUrl: () => cfg.comfyUrl, ollama, meta: loraMeta, log, ...(env ? { env } : {}), ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(opts.trainerOptions || {}) });
  const loraBuilds = createLoraBuilds({ dataDir: cfg.dataDir, trainer, log });
  trainingReason = () => { const s = trainer.status(); return s.running ? `a LoRA ("${s.name}") is training` : null; };
  const loraLibrary = createLoraLibrary({ cfg, getComfyUrl: () => cfg.comfyUrl, meta: loraMeta, prefs: loraPrefs, trainer, log, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), unlink: opts.unlink, wait: opts.wait });
  const presets = new PresetStore(path.join(cfg.workflowsDir, 'ai'));
  const graphPresets = new GraphPresetStore(cfg.dataDir); // saved from the node view (Save as preset)
  const sseClients = new Set();
  // ComfyUI's output folder (delete, "From Comfy UI"): last good value cached in data/.
  const outDirCache = createOutputDirCache(cfg.dataDir);
  const outputDirOf = createOutputDirMemo(cfg, { cache: outDirCache, log, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(opts.outputDirMemo || {}) });
  // Kid mode: content blocks on the kids' devices (server/kidsafe.js).
  kidsafe = opts.kidsafe || createKidSafe({
    cfg, dataDir: cfg.dataDir, getComfyUrl: () => cfg.comfyUrl, qwen, log, outputDirOf,
    classifier: opts.classifier || createClassifier({ python: findPython(cfg, env || process.env), log }),
    deleteFile: (f, o) => deleteAppFile(f, { ...o, outputSubfolder: cfg.outputSubfolder, unlink: opts.unlink, wait: opts.wait }),
    ffmpeg: findFfmpeg(cfg, env || process.env), ...(Number.isFinite(cfg.kidSafeThreshold) ? { threshold: cfg.kidSafeThreshold } : {}), ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(opts.kidsafeOptions || {}),
  });

  // Batch 12: desktop ComfyUI jobs into History (+ their workflows), and batches run by the PC.
  const sam = createSam({ getComfyUrl: () => cfg.comfyUrl, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(opts.sam || {}) }); // batch 14: Select in the mask editor
  let notionLists = null; // made below (it needs Claude): the rows of a Notion list run as batch jobs
  const scheduler = createScheduler({ dataDir: cfg.dataDir, history, blocked: () => (trainer.status().running ? `a LoRA ("${trainer.status().name}") is training` : null), getComfyUrl: () => cfg.comfyUrl, gpuUtil: opts.gpuUtil || (() => readGpuBusy()), beforeQueue: async (id, params) => memory.beforeQueue(id, id.startsWith('ai:') && isLightRun(presets.get(id)?.manifest, params || {}) ? { light: true } : await memoryFor(id)), log, onFinished: (j) => { filer.kick(); notionLists?.jobEnded(j); }, onRemoved: (j) => notionLists?.jobRemoved(j), onQueued: (j) => { if (j.kid) kidsafe.track(j.promptId, j.kid, graphTexts(j.graph).join(' ')); }, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(opts.scheduler || {}) });
  // Premade thumbnails: made when a result is recorded, backfilled for everything else.
  const posters = opts.posters || createPosters({ dataDir: cfg.dataDir, ffmpeg: findFfmpeg(cfg, env || process.env), outputDirOf, history, log, copyOf: (f) => driveCopyOf(history, filer, f), ...(opts.postersOptions || {}) });
  // Light copies of 3D results (meshopt + WebP textures): the 3D viewer opens fast the first time too.
  const modelLite = opts.modelLite || createModelLite({ dataDir: cfg.dataDir, ffmpeg: findFfmpeg(cfg, env || process.env), outputDirOf, history, log, copyOf: (f) => driveCopyOf(history, filer, f), ...(opts.modelLiteOptions || {}) });
  // Batch 44: cover art for audio (server/covers.js): made when new audio is recorded, kept next to the posters.
  const covers = opts.covers || createCovers({ dataDir: cfg.dataDir, ffmpeg: findFfmpeg(cfg, env || process.env), python: findPython(cfg, env || process.env), outputDirOf, history, qwen, getComfyUrl: () => cfg.comfyUrl, copyOf: (f) => driveCopyOf(history, filer, f), kid: kidsafe, log, enabled: cfg.audioCovers !== false,
    // COMFY-625: the songs among them get a name too; the open pages hear of a new one (/api/events "songs").
    isSong: (e) => isSongEntry(e, (id) => presets.get(resolvePresetId(id))?.manifest), onTitled: () => { for (const r of sseClients) r.write('event: songs\ndata: {}\n\n'); }, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(opts.coversOptions || {}) });
  // The Music pages: song lengths (read in the background) and play counts (server/music.js).
  const music = opts.music || createMusic({ dataDir: cfg.dataDir, ffmpeg: findFfmpeg(cfg, env || process.env), outputDirOf, log, copyOf: (f) => driveCopyOf(history, filer, f), ...(opts.musicOptions || {}) });
  history.onChange = () => { posters.kick(); modelLite.kick(); covers.kick(); };
  // The video editor: edit projects, preview copies, export.
  const editor = createEditor({ cfg, ffmpeg: findFfmpeg(cfg, env || process.env), history, filer, projects, outputDirOf, kidsafe, log });
  const pcSync = createPcSync({ history, dataDir: cfg.dataDir, getComfyUrl: () => cfg.comfyUrl, outputDirOf, log, isScheduled: (id, mark) => scheduler.has(id, mark), onRecorded: () => filer.kick(), ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(opts.pcSync || {}) });

  // Everything the preset picker shows: AI Workflow presets (live
  // availability), presets saved from the node view and workflows
  // imported/dropped into workflows/ (under My presets). A leftover
  // fast-concept.json / from-reference-image.json is not listed: those ids
  // are retired and resolve to the Klein 4B presets (lib/legacy-presets.js).
  async function allWorkflows({ fresh = false } = {}) {
    const info = await comfyInfo.get({ fresh });
    const hw = await hardware.detect();
    let profileId; try { profileId = (await memory.status()).profile.id; } catch {}
    const hwOpts = { gpuTotalMB: hw.gpu?.totalMB, ramFreeMB: hw.ram?.freeMB, ramTotalMB: hw.ram?.totalMB };
    const ai = presets.list(info, hwOpts, { profileId });
    const folder = workflows.list().filter((w) => !isLegacyPreset(w.id)).map((w) => ({ ...w, group: 'My presets', folder: true }));
    // Saved from the node view: in the section / sub section the user picked;
    // controls detected like a dropped-in workflow.
    const graphs = graphPresets.list().map((g) => {
      const controls = detectControls(g.workflow);
      const base = { id: `graph:${g.id}`, file: null, label: g.name, short: g.name, group: g.group, subgroup: g.subgroup || undefined, menuOrder: 900, output: outputKind(g.workflow), graph: { id: g.id, name: g.name, group: g.group, subgroup: g.subgroup, from: g.from, updatedAt: g.updatedAt } };
      return controls.ok ? { ...base, ok: true, controls, workflow: g.workflow } : { ...base, ok: false, error: controls.error };
    });
    const list = [...ai, ...graphs, ...folder];
    // default: what a fresh client opens on (same rule as the browser, lib/preset-choice.js).
    return { workflows: list, default: defaultPreset(list), comfy: { reachable: !!info.objectInfo, error: info.error || null } };
  }
  /** { estMB, heavy } for the before-queue memory step (GGUF path per profile). */
  async function memoryFor(id) {
    if (id.startsWith('ai:')) {
      const info = await comfyInfo.get().catch(() => ({}));
      return presets.memoryFor(id, { objectInfo: info?.objectInfo, profileId: await memory.profileId() });
    }
    const estMB = await estMBFor(id);
    return { estMB, heavy: isHeavy(null, estMB ?? 0) };
  }
  async function estMBFor(id) {
    if (id.startsWith('ai:')) { const p = presets.get(id); return p ? (p.manifest.vram.measuredMB || p.manifest.vram.estMB) : undefined; }
    return undefined;
  }
  /**
   * Batch 11: Save… starts in the current project's "__comfy outputs/<kind>" (or
   * ACTIVE/__Comfy UI/<kind>), as paths relative to My Drive, so the old top-level
   * My Drive\Comfy UI folder is no longer made. null when ACTIVE is not inside My Drive.
   */
  function saveDefaults(projectId = null) {
    if (!projects.available()) return null;
    const root = path.dirname(path.resolve(cfg.driveDir));
    // Batch 12: the project is the device's own pick (sent by the app), not a shared one.
    const base = (projectId && projects.get(projectId) ? projects.outputsDir(projectId) : null) || projects.outputsDir(null);
    const rel = path.relative(root, base);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    const r = rel.split(path.sep).join('/');
    return Object.fromEntries(Object.entries(KIND_DIRS).map(([k, f]) => [k, `${r}/${f}`]));
  }
  // Batch 16: Claude fills in the form (server/claude.js). The key and the spend stay in data/.
  const claude = createClaude({
    dataDir: cfg.dataDir, history, env: env || process.env, log,
    presets: async () => (await allWorkflows()).workflows,
    objectInfo: async () => (await comfyInfo.get().catch(() => ({}))).objectInfo || null,
    // A Files picture for view_picture: ComfyUI's webp preview, so it stays small.
    fetchPicture: async (img) => {
      const q = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder || '', type: img.type || 'output', preview: 'webp;80' });
      const r = await (opts.fetchImpl || fetch)(`${cfg.comfyUrl}/api/view?${q}`, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(`could not load the picture (${r.status})`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 4.5 * 1024 * 1024) throw new Error('that picture is too large to look at');
      const ct = String(r.headers.get('content-type') || '');
      return { data: buf.toString('base64'), media: /webp/.test(ct) ? 'image/webp' : /jpe?g/.test(ct) ? 'image/jpeg' : 'image/png' };
    },
    ...(opts.claude || {}),
  });

  // COMFY-631: asset lists from the person's own Notion (server/notion.js talks to Notion, notion-lists.js runs the rows).
  notionLists = createNotionLists({
    dataDir: cfg.dataDir, scheduler, projects, claude, qwen, log, outputSubfolder: cfg.outputSubfolder,
    notion: createNotion({ dataDir: cfg.dataDir, log, ...(opts.notion || {}) }),
    workflows: async () => (await allWorkflows()).workflows, textEncoderCpu: () => memory.getSettings().textEncoderCpu,
    uploadPicture: async (buf, type, name) => {
      const form = new FormData();
      form.append('image', new Blob([buf], { type }), `${name}.${type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg'}`);
      form.append('subfolder', 'concept-app'); form.append('type', 'input');
      const r = await (opts.fetchImpl || fetch)(`${cfg.comfyUrl}/api/upload/image`, { method: 'POST', body: form, signal: AbortSignal.timeout(60000) }).catch(() => null);
      const f = await r?.json().catch(() => null);
      if (!r?.ok || !f?.name) throw Object.assign(new Error('ComfyUI is not reachable, so the reference picture could not be handed over'), { status: 502 });
      return f.subfolder ? `${f.subfolder}/${f.name}` : f.name;
    },
  });

  // COMFY-617: 3D builds. The steps run here, so they go on while the app is closed.
  const build3dParts = { cfg, claude, ollama, env: env || process.env, log, python: () => findPython(cfg, env || process.env), getComfyUrl: () => cfg.comfyUrl };
  const pipeline3d = opts.pipeline3d || createPipeline(build3dParts);
  const builds3d = createBuilds3d({
    dataDir: cfg.dataDir, driveDir: cfg.driveDir, log, blocked: () => trainingReason(),
    pipeline: pipeline3d, blender: opts.blender3d || createBlender(build3dParts), askClaude: (o) => pipeline3d.ask(o),
    fetchPicture: async (img) => {
      const f = { filename: String(img?.filename || ''), subfolder: String(img?.subfolder || ''), type: ['output', 'input', 'temp'].includes(img?.type) ? img.type : 'output' };
      const ext = /\.(png|jpe?g|webp)$/i.exec(f.filename)?.[1].toLowerCase().replace('jpeg', 'jpg');
      if (!ext || /[\\/]|\.\./.test(f.filename) || /\.\.|:|^[\\/]/.test(f.subfolder)) throw Object.assign(new Error('Choose a picture from Files'), { status: 400 });
      const r = await (opts.fetchImpl || fetch)(`${cfg.comfyUrl}/api/view?${new URLSearchParams(f)}`, { signal: AbortSignal.timeout(30000) }).catch((e) => { throw Object.assign(new Error(`ComfyUI did not send the picture: ${e.message}`), { status: 502 }); });
      if (!r.ok) throw Object.assign(new Error('ComfyUI does not have that picture any more'), { status: 404 });
      return { buf: Buffer.from(await r.arrayBuffer()), ext };
    },
  });

  workflows.on('change', () => { for (const r of sseClients) r.write('event: workflows\ndata: {}\n\n'); });

  // If a browser lost track of a job (phone slept, tab closed), the history
  // entry has a promptId but no images. Ask ComfyUI's GET /history/<id>,
  // which keeps finished jobs' outputs, and fill them in.
  async function resolvePending() {
    const pend = history.pending().filter((e) => Date.now() - e.createdAt < 7 * 864e5).slice(-20);
    await Promise.all(pend.map(async (e) => {
      try {
        const r = await fetch(`${cfg.comfyUrl}/api/history/${encodeURIComponent(e.promptId)}`, { signal: AbortSignal.timeout(1500) });
        if (!r.ok) return;
        const h = (await r.json())[e.promptId];
        if (!h) return;
        const { images, files } = splitOutputs(h.outputs);
        if (images.length || files.length) await history.update(e.id, { images, files, status: 'done' });
        else if (h.status?.status_str === 'error') await history.update(e.id, { status: 'error' });
      } catch { /* ComfyUI offline: leave as is */ }
    }));
  }

  async function api(req, res, url) {
    const p = url.pathname;
    if (await editor.handle(req, res, url, json)) return;
    if (p === '/api/config' && req.method === 'GET') {
      const probe = await probeComfy({ ...cfg, comfyUrlExplicit: true }, 1500);
      return json(res, 200, { comfyUrl: cfg.comfyUrl, comfyReachable: probe.ok, comfyStats: probe.stats || null, outputSubfolder: cfg.outputSubfolder, sessionGapMinutes: cfg.sessionGapMinutes, ...(cfg.configError && !req.kid ? { configError: cfg.configError } : {}) });
    }
    if (p === '/api/comfy/launch' && req.method === 'GET') return json(res, 200, await launcher.status());
    if (p === '/api/comfy/launch' && req.method === 'POST') { try { return json(res, 200, await launcher.launch()); } catch (e) { return json(res, e.status || 500, { error: e.message }); } }
    if (p === '/api/workflows' && req.method === 'GET') return json(res, 200, await allWorkflows({ fresh: url.searchParams.get('fresh') === '1' }));
    // ---- Save as preset (node view) ----
    //   POST /api/graph-presets {name, group, subgroup, workflow, from}   new preset
    //   PATCH /api/graph-presets/:id {name?, group?, subgroup?, workflow?} rename / move / update graph
    //   DELETE /api/graph-presets/:id
    if (p.startsWith('/api/graph-presets')) {
      let body = {};
      if (req.method === 'POST' || req.method === 'PATCH') {
        try { const t = (await readBody(req, 5 * 1024 * 1024)).toString('utf8'); body = t ? parseJsonBody(t) : {}; } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
      }
      const changed = () => { for (const c of sseClients) c.write('event: workflows\ndata: {}\n\n'); };
      const reply = (g, status = 200) => json(res, status, { ...g, id: `graph:${g.id}`, workflow: undefined });
      try {
        if (p === '/api/graph-presets' && req.method === 'POST') { const g = await graphPresets.add(body); changed(); return reply(g, 201); }
        let dp = p; try { dp = decodeURIComponent(p); } catch {}
        const gm = /^\/api\/graph-presets\/(?:graph:)?([\w-]+)$/.exec(dp);
        if (gm && req.method === 'PATCH') { const g = await graphPresets.update(gm[1], body); if (!g) return json(res, 404, { error: 'Not found' }); changed(); return reply(g); }
        if (gm && req.method === 'DELETE') { const ok = await graphPresets.remove(gm[1]); if (ok) changed(); return ok ? json(res, 200, { ok: true }) : json(res, 404, { error: 'Not found' }); }
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      return json(res, 404, { error: 'Unknown API route' });
    }
    if (p === '/api/workflows' && req.method === 'POST') {
      const body = await readBody(req, 10 * 1024 * 1024);
      const ct = req.headers['content-type'] || '';
      let name = url.searchParams.get('name') || 'imported.json', text;
      if (ct.startsWith('multipart/')) {
        const f = parseMultipart(body, ct).find((x) => x.filename);
        if (!f) return json(res, 400, { error: 'No file in upload' });
        name = f.filename; text = f.data.toString('utf8');
      } else text = body.toString('utf8');
      try { return json(res, 201, workflows.import(name, text)); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    if (p === '/api/history' && req.method === 'GET') {
      await resolvePending();
      const fid = url.searchParams.get('folder');
      const folder = fid ? folders.get(fid) : null;
      if (fid && !folder) return json(res, 404, { error: 'No such folder' });
      const sessions = history.list({ favoritesOnly: url.searchParams.get('favorites') === '1', only: folder ? new Set(folder.items) : null });
      // preview: the tagger already has a still for this 3D model / video (batch 9)
      for (const s of sessions) s.entries = s.entries.map((e) => (tagger.hasPreview(e.id) ? { ...e, preview: true, ...(tagger.hasClip(e.id) ? { clip: true } : {}) } : e)); // batch 36: clip = a frame grid
      // Batch 44: an audio file with a cover gets a new cache key (v), so its tile and player show the cover instead of the waveform
      const AUD = /\.(mp3|flac|wav|ogg|opus|m4a)$/i;
      for (const ss of sessions) {
        ss.entries = await Promise.all(ss.entries.map(async (e) => {
          if (!(e.files || []).some((f) => AUD.test(f.filename || ''))) return e;
          return { ...e, files: await Promise.all(e.files.map(async (f) => { const c = AUD.test(f.filename || '') ? await covers.find(f).catch(() => null) : null; return c ? { ...f, cover: true, v: `${f.v ?? e.promptId ?? e.id}c${Math.round(c.coverAt)}` } : f; })) };
        }));
      }
      // The Music pages: each song's length and play count (what is known; lengths not read yet are read in the background)
      const songs = [];
      for (const ss of sessions) ss.entries = ss.entries.map((e) => {
        if (!(e.files || []).some((f) => AUD.test(f.filename || ''))) return e;
        return { ...e, files: e.files.map((f) => { if (!AUD.test(f.filename || '')) return f; const i = music.info(f); songs.push(f); if (req.kid) delete i.saved; return Object.keys(i).length ? { ...f, ...i } : f; }) };
      });
      music.kick(songs);
      // lqip: a 24 px blur of its first result, shown while the tile's poster loads (not on kid devices)
      if (!req.kid) for (const s of sessions) s.entries = s.entries.map((e) => { const lq = posters.lqip(e.images?.[0] || e.files?.[0]); return lq ? { ...e, lqip: lq } : e; });
      // Batch 43: no device tags out; kid devices get the text of their own results only.
      const tag = deviceTag(req.deviceId);
      for (const s of sessions) s.entries = s.entries.map((e) => (req.kid ? kidEntry(e, tag) : (({ device, ...x }) => x)(e)));
      return json(res, 200, { sessions }, { etag: !req.kid });
    }
    // ---- The Music pages: a device started a song (its play count; the length its player read) ----
    if (p === '/api/music/play' && req.method === 'POST') {
      let body;
      try { body = parseJsonBody((await readBody(req, 16 * 1024)).toString('utf8')); } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
      let r;
      try { r = await music.play({ filename: String(body?.filename || ''), subfolder: String(body?.subfolder || ''), type: body?.type || 'output' }, { dur: body?.dur }); } catch (e) { return json(res, 503, { error: e.message }); }
      return r ? json(res, 200, r) : json(res, 400, { error: 'Not a song' });
    }
    // ---- Batch 44: cover art for audio ----
    if (p === '/api/cover' && (req.method === 'GET' || req.method === 'HEAD')) {
      const q = url.searchParams;
      const ok = await covers.serve(req, res, { filename: q.get('filename'), subfolder: q.get('subfolder'), type: q.get('type') }, { size: q.get('size') === 'lg' ? 'lg' : 'sm', kidDevice: !!req.kid, cacheable: !req.kid, hidden: (r) => { r.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'X-Kid-Mode': 'hidden' }); r.end(HIDDEN_SVG); } });
      if (ok) return;
      res.writeHead(204, { 'Cache-Control': 'no-store' }); return res.end();
    }
    if (p === '/api/cover/status' && req.method === 'GET') return json(res, 200, covers.status());
    if (p === '/api/cover/audio' && (req.method === 'GET' || req.method === 'HEAD')) {
      const q = url.searchParams, ref = { filename: q.get('filename') || '', subfolder: q.get('subfolder') || '', type: q.get('type') || 'output' };
      if (req.kid) { const v = await kidsafe.viewAllowed(q, req.deviceId); if (!v.ok) return json(res, 403, { error: 'Closed in Kid mode' }); }
      let t = null; try { t = await covers.tagged(ref, { kidDevice: !!req.kid }); } catch (e) { log(`covers: tagging ${ref.filename}: ${String(e.stderr || e.message).split('\n')[0]}`); }
      if (!t) { res.writeHead(302, { Location: `/comfy/view?${new URLSearchParams(ref)}`, 'Cache-Control': 'no-store' }); return res.end(); }
      const st = fs.statSync(t.path);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': st.size, 'Content-Disposition': attachmentNamed(t.name), 'Cache-Control': 'no-store' });
      return req.method === 'HEAD' ? res.end() : fs.createReadStream(t.path).pipe(res);
    }
    if (p === '/api/cover/settings' && req.method === 'POST') {
      if (req.kid) return json(res, 403, { error: 'Closed in Kid mode' });
      let body; try { body = parseJsonBody((await readBody(req, 4096)).toString('utf8')); } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
      if (typeof body.older === 'boolean') covers.setOlder(body.older);
      return json(res, 200, typeof body.auto === 'boolean' || body.older === undefined ? covers.setAuto(body.auto !== false) : covers.status());
    }
    if (p === '/api/cover' && req.method === 'POST') {
      if (req.kid) return json(res, 403, { error: 'Closed in Kid mode' });
      let body; try { body = parseJsonBody((await readBody(req, 8192)).toString('utf8')); } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
      try {
        if (body.action === 'remove') return json(res, 200, await covers.remove(body));
        if (body.action === 'use') return json(res, 200, await covers.use(body, body.from));
        return json(res, 200, await covers.make(body));
      } catch (e) { return json(res, e.status || 500, { error: e.message, code: e.code }); }
    }
    // Batch 44: an audio tile shows its cover when it has one (kid devices: after the picture check of the cover itself); else the waveform poster below
    if (p === '/api/poster' && (req.method === 'GET' || req.method === 'HEAD') && /\.(mp3|flac|wav|ogg|opus|m4a)$/i.test(url.searchParams.get('filename') || '')) {
      const q = url.searchParams;
      if (await covers.serve(req, res, { filename: q.get('filename'), subfolder: q.get('subfolder'), type: q.get('type') }, { size: 'sm', kidDevice: !!req.kid, cacheable: !req.kid, hidden: (r) => { r.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'X-Kid-Mode': 'hidden' }); r.end(HIDDEN_SVG); } })) return;
    }
    if (p === '/api/poster' && (req.method === 'GET' || req.method === 'HEAD')) {
      // Kid devices: the same picture check as /view; a poster they may see is not kept by the phone's app cache.
      if (req.kid) {
        const v = await kidsafe.viewAllowed(url.searchParams, req.deviceId);
        if (!v.ok) { res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'X-Kid-Mode': v.reason ? 'unchecked' : 'hidden' }); return res.end(req.method === 'HEAD' ? undefined : HIDDEN_SVG); }
        // Batch 43: the poster itself is checked when it is not simply a smaller copy of the checked picture: a video's frame,
        // a 3D model's still (any device may have sent it), a result ComfyUI no longer has (made from its Drive copy).
        const plainPicture = !v.missing && !v.skipped && /\.(png|jpe?g|webp|bmp)$/i.test(url.searchParams.get('filename') || '');
        return posters.serve(req, res, url, { cacheable: false, hidden: HIDDEN_SVG, check: plainPicture ? null : async (f) => (await kidsafe.scanPath(f)).ok });
      }
      return posters.serve(req, res, url, { cacheable: true });
    }
    if (p === '/api/model' && (req.method === 'GET' || req.method === 'HEAD')) {
      // Batch 43: sourceAllowed: a model ComfyUI no longer has (light copy from its Drive copy) could not be checked: closed.
      if (req.kid) { const v = await kidsafe.sourceAllowed(url.searchParams, req.deviceId); if (!v.ok) return json(res, 403, { error: 'Closed in Kid mode' }); }
      return modelLite.serve(req, res, url, { cacheable: !req.kid });
    }
    if (p === '/api/poster' && req.method === 'POST') {
      // A 3D model's still, rendered once on a phone, becomes its poster for every device (not from a kid device).
      if (req.kid) return json(res, 403, { error: 'Closed in Kid mode' });
      const q = url.searchParams;
      try { return json(res, 200, { ok: await posters.saveStill({ filename: q.get('filename') || '', subfolder: q.get('subfolder') || '', type: q.get('type') || 'output' }, await readBody(req, 4 * 1024 * 1024)) }); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    if (p === '/api/tagger' && req.method === 'GET') return json(res, 200, tagger.status());
    if (p === '/api/tagger' && req.method === 'POST') {
      let body;
      try { body = parseJsonBody((await readBody(req, 16 * 1024)).toString('utf8')); } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
      return json(res, 200, await tagger.setEnabled(body.enabled !== false));
    }
    const pv = /^\/api\/history\/([\w-]+)\/preview$/.exec(p);
    if (pv && req.method === 'POST') {
      const buf = await readBody(req, 4 * 1024 * 1024);
      if (!buf.length) return json(res, 400, { error: 'Empty image' });
      // Batch 43: a still from a kid device becomes a poster every device sees (3D): it is kept only when it passes the picture check.
      if (req.kid) {
        const ct = String(req.headers['content-type'] || '');
        const v = await kidsafe.scanBuffer(buf, /png/.test(ct) ? '.png' : /webp/.test(ct) ? '.webp' : '.jpg');
        if (!v.ok) return json(res, 200, { ok: false, kidMode: true });
      }
      try { return json(res, 200, await tagger.savePreview(pv[1], buf, { clip: url.searchParams.get('clip') === '1' })); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    // Delete results from the PC (History multi-select). Each file must resolve
    // inside ComfyUI's output/<outputSubfolder>/ (server/outputs.js deleteAppFile);
    // an entry leaves History only when all its files are gone.
    if (p === '/api/history/delete' && req.method === 'POST') {
      let body;
      try { body = parseJsonBody((await readBody(req, 256 * 1024)).toString('utf8')); } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
      const ids = Array.isArray(body?.ids) ? body.ids.filter((x) => typeof x === 'string').slice(0, 2000) : [];
      if (!ids.length) return json(res, 400, { error: 'Nothing to delete' });
      const outputDir = await outputDirOf({ fresh: true });
      if (!outputDir) return json(res, 409, { error: 'ComfyUI output folder is unknown, nothing was deleted. Set "comfyOutputDir" in config.local.json (see README).' });
      const { deleted, refused } = await deleteEntries(ids, outputDir);
      if (refused.length) log(`delete: ${refused.length} not deleted (${refused.slice(0, 3).map((x) => `${x.file || x.id}: ${x.reason}`).join('; ')})`);
      return json(res, 200, { deleted, refused });
    }
    // ---- History folders (labels only) ----
    if (p === '/api/folders' && req.method === 'GET') {
      const all = history.list({}).flatMap((s) => s.entries);
      const byId = new Map(all.map((e) => [e.id, e]));
      const cover = (entries) => { const e = entries.find((x) => x.images?.length || x.parent?.image || x.files?.length); return e ? (e.images?.[0] || e.parent?.image || e.files?.[0]) : null; };
      const favs = all.filter((e) => e.favorite);
      return json(res, 200, {
        favorites: { count: favs.length, cover: cover(favs) },
        folders: folders.list().map((f) => { const es = f.items.map((x) => byId.get(x)).filter(Boolean).sort((a, b) => b.createdAt - a.createdAt); return { id: f.id, name: f.name, count: es.length, cover: cover(es) }; }),
      });
    }
    {
      const fm = /^\/api\/folders(?:\/(f_[\w-]+))?(\/items)?$/.exec(p);
      if (fm && ['POST', 'PATCH', 'DELETE'].includes(req.method)) {
        let body = {};
        if (req.method !== 'DELETE') { try { const t = (await readBody(req, 256 * 1024)).toString('utf8'); body = t ? parseJsonBody(t) : {}; } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); } }
        try {
          if (!fm[1] && req.method === 'POST') return json(res, 201, await folders.create(body.name));
          if (fm[1] && fm[2] && req.method === 'POST') { const f = await folders.edit(fm[1], { add: Array.isArray(body.add) ? body.add.filter((x) => history.get(x)) : [], remove: Array.isArray(body.remove) ? body.remove : [] }); return f ? json(res, 200, f) : json(res, 404, { error: 'No such folder' }); }
          if (fm[1] && !fm[2] && req.method === 'PATCH') { const f = await folders.rename(fm[1], body.name); return f ? json(res, 200, f) : json(res, 404, { error: 'No such folder' }); }
          if (fm[1] && !fm[2] && req.method === 'DELETE') return (await folders.remove(fm[1])) ? json(res, 200, { ok: true }) : json(res, 404, { error: 'No such folder' });
        } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      }
    }
    if (p === '/api/history' && req.method === 'POST') {
      let body;
      try { body = parseJsonBody((await readBody(req, 1024 * 1024)).toString('utf8')); } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
      delete body.origin; // Batch 42: server-only (pc-sync / scheduler); a client must not mark its entry "desktop" (that lifts the delete folder limit)
      // A kid device sees the text of the jobs its History names, so it may only name jobs it queued itself.
      if (req.kid && !ownJob(body.promptId, req.deviceId)) delete body.promptId;
      // Batch 11: the project of the picture it was made from (upscale / 3D / Use as
      // reference), else the current project, else Unsorted. Never what the client says.
      const from = history.get(body?.parent?.historyId) || history.get(body?.source);
      // Batch 12: else the project picked on that device (the app starts every load on No project).
      const project = from ? (from.project ?? null) : (typeof body?.project === 'string' && projects.get(body.project) ? body.project : null);
      // Batch 32: and its folder inside that project (from the parent picture, else the device's pick).
      const folder = !project ? '' : from ? from.folder || '' : cleanFolder(body?.folder) || '';
      if (project) { projects.touch(project); if (folder) projects.noteFolder(project, folder); }
      // Batch 43: the device that made it (a hash of its id; kid devices see text only for their own results).
      const e = await history.add({ ...body, project, folder, source: from && history.get(body?.source) ? body.source : undefined, device: deviceTag(req.deviceId) });
      if (e.images.length || e.files.length) filer.kick();
      const { device, ...out } = e;
      return json(res, 201, out);
    }
    const m = /^\/api\/history\/([\w-]+)$/.exec(p);
    if (m && (req.method === 'PATCH' || req.method === 'POST')) {
      let body;
      try { body = parseJsonBody((await readBody(req, 1024 * 1024)).toString('utf8')); } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
      delete body.origin; // Batch 42: server-only
      // Batch 43: the files of a desktop / batch entry are the server's: a delete of such an entry may reach anywhere in
      // ComfyUI's output folder, so a client must not rewrite them (that was a way to delete any file there).
      const was = history.get(m[1]);
      if (was?.origin && ('images' in body || 'files' in body)) return json(res, 403, { error: 'The files of that result cannot be changed' });
      // COMFY-640: only a run still open moves to a new job, and a kid device only to one of its own.
      if ('promptId' in body && (!was || was.origin || was.images?.length || was.files?.length || (req.kid && !ownJob(body.promptId, req.deviceId)))) delete body.promptId;
      const e = await history.update(m[1], body);
      if (e && ('images' in body || 'files' in body)) filer.kick(); // finished: file it on Drive
      if (!e) return json(res, 404, { error: 'Not found' });
      const { device, ...out } = migrateHistoryEntry(e);
      return json(res, 200, req.kid ? kidEntry(migrateHistoryEntry(e), deviceTag(req.deviceId)) : out);
    }
    // ---- Batch 12: desktop ComfyUI + batches ----
    if (p === '/api/pc/now' && req.method === 'GET') {
      const st = await pcSync.now();
      const tag = deviceTag(req.deviceId);
      st.jobs = st.jobs.map(({ entry, ...j }) => deviceJob(j, entry, tag, req.kid));
      // Kid devices: the prompt of their own jobs only (here and in the job's workflow below).
      return json(res, 200, req.kid && st.running && !ownJob(st.running.promptId, req.deviceId) ? { ...st, running: { ...st.running, prompt: '' } } : st);
    }
    {
      const jm = /^\/api\/pc\/job\/([\w-]+)$/.exec(p);
      if (jm && req.method === 'GET') { const j = req.kid && !ownJob(jm[1], req.deviceId) ? null : await pcSync.job(jm[1]); return j ? json(res, 200, j) : json(res, 404, { error: 'That workflow is no longer available' }); }
    }
    // Batch 14: "Select" in the mask editor -> SAM 2 mask (PNG) for one or more taps.
    if (p === '/api/sam/select' && req.method === 'POST') {
      let body;
      try { body = parseJsonBody((await readBody(req, 64 * 1024)).toString('utf8')); } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
      // Batch 43: kid devices: the picture passes the picture check first (the mask is the outline of what is in it).
      if (req.kid) {
        for (const f of graphFiles({ 1: { inputs: { image: typeof body.image === 'string' ? body.image : '' } } })) {
          if (!(await kidsafe.scanFile(f, { loose: true })).ok) return json(res, 403, { error: 'Kid mode hides that picture' });
        }
      }
      try {
        const png = await sam.select(body);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        return res.end(png);
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    if (p.startsWith('/api/schedule')) {
      let body = {};
      if (req.method === 'POST') { try { const t = (await readBody(req, 20 * 1024 * 1024)).toString('utf8'); body = t ? parseJsonBody(t) : {}; } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); } }
      // Batch 43: kid devices see the prompt text and labels of their own jobs only.
      const sv = (v) => (req.kid ? scheduler.kidView(deviceTag(req.deviceId), v) : v);
      try {
        if (p === '/api/schedule' && req.method === 'GET') return json(res, 200, sv(scheduler.view()));
        // Batch 43: the adding device is recorded by the server (a client's own "device" is overwritten).
        if (Array.isArray(body.jobs)) body.jobs = body.jobs.map((j) => (j && typeof j === 'object' ? { ...j, kid: undefined, notion: undefined, from: undefined, key: undefined, device: deviceTag(req.deviceId) } : j));
        // Kid mode: every job of a batch passes the prompt check now, with the safety negative.
        // Batch 43: req.kid (a request without the device cookie on "new devices start in Kid mode" is a kid one too).
        if (Array.isArray(body.jobs) && req.kid) body.jobs = await kidJobs(body.jobs, req.deviceId);
        if (p === '/api/schedule/jobs' && req.method === 'POST') return json(res, 201, sv(scheduler.add(body.jobs)));
        const dm = /^\/api\/schedule\/jobs\/([\w-]+)$/.exec(p);
        // COMFY-624: a kid device takes out, replaces or holds back only batch jobs it added itself.
        if (req.kid) {
          const ids = dm && req.method === 'DELETE' ? [dm[1]] : p === '/api/schedule/replace' ? (Array.isArray(body.ids) ? body.ids : []) : null;
          if ((ids || p === '/api/schedule/stop') && !scheduler.ownedBy(deviceTag(req.deviceId), ids)) return json(res, 403, { error: 'Kid mode: only jobs saved on this device can be changed here' });
        }
        if (dm && req.method === 'DELETE') return json(res, 200, sv(scheduler.remove(dm[1])));
        if (p === '/api/schedule/replace' && req.method === 'POST') return json(res, 200, sv(scheduler.replace(body.ids, body.jobs))); // batch 13: Edit
        if (p === '/api/schedule/order' && req.method === 'POST') return json(res, 200, sv(scheduler.order(body.ids)));
        if (p === '/api/schedule/start' && req.method === 'POST') return json(res, 200, sv(scheduler.start(body.at ?? null)));
        if (p === '/api/schedule/stop' && req.method === 'POST') return json(res, 200, sv(scheduler.stop()));
        if (p === '/api/schedule/clear' && req.method === 'POST') return json(res, 200, sv(scheduler.clearFinished()));
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      return json(res, 404, { error: 'Unknown API route' });
    }
    // ---- COMFY-631: asset lists from Notion (closed on kid devices: kidApiClosedFor) ----
    //   GET    /api/notion                       { hasKey }           (the key itself never leaves the PC)
    //   POST   /api/notion/key {key}             checked with Notion, then kept in data/notion-key.json;  DELETE: forgotten
    //   GET    /api/notion/lists?q=              { recent, lists }    every list the key can see;  /count?id= its rows
    //   POST   /api/notion/find {link}           the list(s) behind a pasted link
    //   GET    /api/notion/list?id=&fresh=1      columns, match, kinds, style and every row (match + checklist screens)
    //   POST   /api/notion/list {id, match, kinds, writer, style, project, folder}
    //   POST   /api/notion/row {id, page, what, kind, steps, count, size, ref, skip, toNotion}
    //   POST   /api/notion/write {id, pages, style}   Claude (or Qwen) writes the missing descriptions
    //   POST   /api/notion/start {id, pages, at}      the ticked rows into the batch;  /retry {run, page}
    //   GET    /api/notion/ref?id=&page=         a row's reference picture
    if (p === '/api/notion' || p.startsWith('/api/notion/')) {
      let body = {};
      if (req.method === 'POST') { try { const t = (await readBody(req, 512 * 1024)).toString('utf8'); body = t ? parseJsonBody(t) : {}; } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); } }
      const uuid = (v) => { const m = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.exec(String(v || '')); if (!m) throw Object.assign(new Error('No such list'), { status: 404 }); return m[0].toLowerCase(); };
      const what = `${req.method} ${p.slice('/api/notion'.length)}`, q = url.searchParams;
      try {
        if (what === 'GET ') return json(res, 200, notionLists.status());
        if (what === 'POST /key') { await notionLists.connect(body.key); return json(res, 200, notionLists.status()); }
        if (what === 'DELETE /key') { notionLists.disconnect(); return json(res, 200, notionLists.status()); }
        if (what === 'GET /lists') return json(res, 200, await notionLists.lists((q.get('q') || '').slice(0, 100)));
        if (what === 'GET /count') return json(res, 200, await notionLists.count(uuid(q.get('id'))));
        if (what === 'POST /find') return json(res, 200, { lists: await notionLists.find(body.link) });
        if (what === 'GET /list') return json(res, 200, await notionLists.open(uuid(q.get('id')), { fresh: q.get('fresh') === '1' }));
        if (what === 'POST /list') return json(res, 200, await notionLists.setList(uuid(body.id), body));
        if (what === 'POST /row') return json(res, 200, await notionLists.setRow(uuid(body.id), uuid(body.page), body));
        if (what === 'POST /write') return json(res, 200, await notionLists.write(uuid(body.id), { pages: Array.isArray(body.pages) ? body.pages : [], style: !!body.style }));
        if (what === 'POST /start') return json(res, 200, await notionLists.start(uuid(body.id), { pages: body.pages, at: body.at ?? null, device: deviceTag(req.deviceId) }));
        if (what === 'POST /retry') return json(res, 200, notionLists.retry({ run: String(body.run || ''), page: String(body.page || '') }));
        if (what === 'GET /ref') { const f = await notionLists.picture(uuid(q.get('id')), uuid(q.get('page'))); res.writeHead(200, { 'Content-Type': f.type, 'Content-Length': f.buf.length, 'Cache-Control': 'private, max-age=1800' }); return res.end(f.buf); }
      } catch (e) { return json(res, e.status === 401 ? 409 : e.status || 500, { error: e.message, code: e.code }); }
      return json(res, 404, { error: 'Unknown API route' });
    }
    // ---- Batch 11: projects ----
    if (p.startsWith('/api/projects')) {
      let body = {};
      if (req.method === 'POST') { try { const t = (await readBody(req, 256 * 1024)).toString('utf8'); body = t ? parseJsonBody(t) : {}; } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); } }
      try {
        if (p === '/api/projects' && req.method === 'GET') {
          const list = projects.list();
          const counts = new Map(), lastAt = new Map();
          let unsorted = 0;
          for (const e of history.data.entries) {
            if (!e.images?.length && !e.files?.length) continue;
            const id = e.project ?? null;
            if (!id || !projects.get(id)) { unsorted++; continue; }
            counts.set(id, (counts.get(id) || 0) + 1);
            lastAt.set(id, Math.max(lastAt.get(id) || 0, e.createdAt || 0));
          }
          return json(res, 200, {
            available: projects.available(), root: path.basename(projects.root),
            projects: list.map((x) => ({ id: x.id, name: x.name, path: x.rel, group: x.group, missing: x.missing, lastUsedAt: x.lastUsedAt || 0, count: counts.get(x.id) || 0, lastAt: lastAt.get(x.id) || 0, folders: x.folders || [] })),
            unsorted: { count: unsorted }, filing: filer.status(),
          });
        }
        if (p === '/api/projects/browse' && req.method === 'GET') return json(res, 200, projects.browse(url.searchParams.get('path') || ''));
        if (p === '/api/projects' && req.method === 'POST') return json(res, 201, await projects.mark(body.path));
        if (p === '/api/projects/new' && req.method === 'POST') return json(res, 201, await projects.create(body.parent || '', body.name));
        // Batch 32: folders inside a project
        if (p === '/api/projects/folders' && req.method === 'GET') return json(res, 200, { folders: await projects.folders(url.searchParams.get('project') || '') });
        if (p === '/api/projects/folder' && req.method === 'POST') return json(res, 201, await projects.addFolder(body.project, body.path));
        // Batch 36: delete a project, a folder in one, or a grouping folder, with every output in it.
        // dry: true only counts. Files that can't be deleted (in use) stop the folder from going.
        if (p === '/api/projects/delete' && req.method === 'POST') {
          const sc = projects.scope(body);
          // Batch 43: folder names compare without capitals ("Cats" and "cats" are one folder, as in Files and projects.removeFolder).
          const lf = String(sc.folder || '').toLowerCase();
          const inFolder = (e) => { const ef = String(e.folder || '').toLowerCase(); return ef === lf || ef.startsWith(lf + '/'); };
          const ids = history.data.entries.filter((e) => sc.ids.includes(e.project) && (sc.kind !== 'folder' || inFolder(e))).map((e) => e.id);
          // Batch 43: + the video edits that go with a project (they live in its outputs folder).
          if (body.dry) return json(res, 200, { ...sc, entries: ids.length, edits: sc.kind === 'folder' ? 0 : editor.store.countIn(sc.ids) });
          let r = { deleted: [], refused: [] };
          if (ids.length) {
            const outputDir = await outputDirOf({ fresh: true });
            if (!outputDir) return json(res, 409, { error: 'ComfyUI output folder is unknown, nothing was deleted. Set "comfyOutputDir" in config.local.json (see README).' });
            r = await deleteEntries(ids, outputDir);
          }
          if (r.refused.length) {
            log(`delete ${sc.kind}: ${r.refused.length} not deleted (${r.refused.slice(0, 3).map((x) => `${x.file || x.id}: ${x.reason}`).join('; ')})`);
            return json(res, 200, { ...sc, deleted: r.deleted, refused: r.refused, removed: false });
          }
          let kept = false;
          if (sc.kind === 'folder') await projects.removeFolder(sc.ids[0], sc.folder);
          else {
            for (const id of sc.ids) kept = (await projects.removeProject(id)).kept || kept;
            if (sc.kind === 'group') kept = (await projects.removeGroup(sc.group)).kept;
          }
          return json(res, 200, { ...sc, deleted: r.deleted, refused: [], removed: true, kept });
        }
        if (p === '/api/projects/move' && req.method === 'POST') {
          const target = body.project || null;
          if (target && !projects.get(target)) return json(res, 404, { error: 'No such project' });
          let folder = target ? cleanFolder(body.folder) : '';
          if (folder === null) return json(res, 400, { error: 'Bad folder' });
          // Batch 43: a folder the project already has keeps its own capitals ("cats" -> the existing "Cats").
          if (folder) folder = (projects.get(target).folders || []).find((x) => x.toLowerCase() === folder.toLowerCase()) || folder;
          const ids = Array.isArray(body.ids) ? body.ids.filter((x) => typeof x === 'string' && history.get(x)).slice(0, 2000) : [];
          if (!ids.length) return json(res, 400, { error: 'Nothing to move' });
          // What was made from them (upscales, 3D, references) moves along.
          const all = history.descendants(ids);
          const moved = await history.setProject(all, target, folder);
          if (target) { await projects.touch(target); if (folder) await projects.noteFolder(target, folder); }
          filer.kick();
          return json(res, 200, { moved, ids: all });
        }
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      return json(res, 404, { error: 'Unknown API route' });
    }
    // ---- Batch 16: Claude (the key never leaves the PC) ----
    // Batch 31: 100 MB body: up to 200 pictures a message (1024 px JPEGs).
    // ---- Kid mode ----
    if (p === '/api/kidsafe' && req.method === 'GET') return json(res, 200, kidsafe.status(req.deviceId));
    if (p.startsWith('/api/kidsafe/') && req.method === 'POST') {
      let body = {};
      try { const t = (await readBody(req, 64 * 1024)).toString('utf8'); body = t ? parseJsonBody(t) : {}; } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
      try {
        if (p === '/api/kidsafe/pin') return json(res, 200, kidsafe.setPin(body, req.deviceId, req.kid)); // Batch 43: req.kid
        if (p === '/api/kidsafe/device') return json(res, 200, kidsafe.setThisDevice(req.deviceId, body, req.headers['user-agent']));
        if (p === '/api/kidsafe/parent') { const { pin, ...action } = body; return json(res, 200, kidsafe.parent(pin, action, req.deviceId, req.headers['user-agent'])); }
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      return json(res, 404, { error: 'Unknown API route' });
    }
    if (p === '/api/claude' || p.startsWith('/api/claude/')) {
      // Kid mode: Claude's settings and key stay as the parent left them.
      if (req.method !== 'GET' && p !== '/api/claude/ask' && req.kid) return json(res, 403, { error: 'Claude settings are locked in Kid mode' }); // Batch 43: req.kid, not the cookie's record
      let body = {};
      if (req.method === 'POST') { try { const t = (await readBody(req, 100 * 1024 * 1024)).toString('utf8'); body = t ? parseJsonBody(t) : {}; } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); } }
      try {
        if (p === '/api/claude' && req.method === 'GET') return json(res, 200, claude.status());
        if (p === '/api/claude' && req.method === 'POST') { claude.settings.set(body); return json(res, 200, claude.status()); }
        if (p === '/api/claude/key' && req.method === 'POST') { claude.keys.set(body.key); return json(res, 200, claude.status()); }
        if (p === '/api/claude/key' && req.method === 'DELETE') { claude.keys.remove(); return json(res, 200, claude.status()); }
        if (p === '/api/claude/ask' && req.method === 'POST') {
          // Kid devices: Claude may only look at pictures the kid picture check lets through.
          // Batch 43: req.kid; Drive-only copies are closed (sourceAllowed); Claude is told it is a child, sees only this
          // device's own results' text, and an answer with a listed word is not shown.
          const tag = deviceTag(req.deviceId);
          const ctx = req.kid ? {
            kid: true,
            viewOk: async (img) => (await kidsafe.sourceAllowed(new URLSearchParams({ filename: img.filename || '', subfolder: img.subfolder || '', type: img.type || 'output' }), req.deviceId)).ok,
            ownEntry: (e) => !!e && e.device === tag,
            textOk: (t) => !kidsafe.textHit(t),
          } : {};
          return json(res, 200, await claude.ask(body, ctx));
        }
      } catch (e) { return json(res, e.status || 500, { error: e.message, code: e.code }); }
      return json(res, 404, { error: 'Unknown API route' });
    }
    // ---- Batch 36: Qwen 4 (local, behind the scenes; was Gemma, batch 23) ----
    if (p === '/api/qwen' && req.method === 'GET') return json(res, 200, await qwen.status());
    {
      const gm = /^\/api\/qwen\/(write|describe|variations|rank|review|revise|caption|check)$/.exec(p);
      if (gm && req.method === 'POST') {
        let body = {};
        try { const t = (await readBody(req, 24 * 1024 * 1024)).toString('utf8'); body = t ? parseJsonBody(t) : {}; } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); } // review: video frames
        try {
          // Batch 43: kid devices: Qwen only looks at pictures the picture check lets through, and its text passes the text check.
          if (req.kid) {
            const imgs = [body.image, body.other, ...(Array.isArray(body.items) ? body.items.flatMap((it) => [it?.image, it?.input]) : [])].filter((x) => x && typeof x === 'object');
            for (const img of imgs) {
              const v = await kidsafe.sourceAllowed(new URLSearchParams({ filename: String(img.filename || ''), subfolder: String(img.subfolder || ''), type: String(img.type || 'output') }), req.deviceId);
              if (!v.ok) return json(res, 403, { error: 'Kid mode hides that picture', kidMode: true });
            }
          }
          const out = await qwen[gm[1]](body);
          if (req.kid) {
            const v = await kidsafe.checkText(stringsOf(out).join('\n'), req.deviceId, 'text');
            if (!v.ok) return json(res, 403, { error: v.message, kidMode: true });
          }
          return json(res, 200, out);
        } catch (e) { return json(res, e.status || 500, { error: e.message, code: e.code }); }
      }
    }
    // ---- Batch 41: the guided LoRA builder's saved projects (server/lora-builds.js)
    if (p === '/api/lora-builds' || p.startsWith('/api/lora-builds/')) {
      let body = {};
      if (req.method === 'POST' || req.method === 'PUT') { try { const t = (await readBody(req, 3 * 1024 * 1024)).toString('utf8'); body = t ? parseJsonBody(t) : {}; } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); } }
      const tag = deviceTag(req.deviceId);
      // Builds from before the tag was kept: whoever made their first picture (History knows).
      const madeBy = (b) => b.device || b.vars.map((v) => v.historyId && history.get(v.historyId)?.device).find(Boolean);
      const bv = ({ device, ...b }) => (req.kid && madeBy({ ...b, device }) !== tag ? kidBuild(b) : b); // the tag never leaves the server
      const bm = /^\/api\/lora-builds\/([\w-]+)$/.exec(p);
      try {
        if (p === '/api/lora-builds' && req.method === 'GET') return json(res, 200, loraBuilds.list());
        if (p === '/api/lora-builds' && req.method === 'POST') return json(res, 201, bv(loraBuilds.create(body, tag)));
        if (bm && req.method === 'GET') return json(res, 200, bv(loraBuilds.get(bm[1])));
        if (bm && req.method === 'PUT') {
          const was = loraBuilds.get(bm[1]), sent = body.project ?? body;
          if (req.kid && sent && typeof sent === 'object') body = { project: keepBuildText(sent, was, { own: madeBy(was) === tag, hidden: HIDDEN_TEXT }) };
          return json(res, 200, bv(loraBuilds.put(bm[1], body, madeBy(was))));
        }
        if (bm && req.method === 'DELETE') return json(res, 200, loraBuilds.remove(bm[1]));
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      return json(res, 404, { error: 'Unknown API route' });
    }
    // ---- COMFY-617: 3D builds (server/builds3d.js)
    if (p === '/api/builds3d' || p.startsWith('/api/builds3d/')) {
      const tag = deviceTag(req.deviceId), fm = /^\/api\/builds3d\/(\w+)\/f\/([\w.]+)$/.exec(p);
      try {
        if (fm && (req.method === 'GET' || req.method === 'HEAD')) return await build3dFile(req, res, url, builds3d.fileOf(fm[1], fm[2]));
        let body = {};
        if (req.method === 'POST' || req.method === 'PATCH') { const t = (await readBody(req, 64 * 1024)).toString('utf8'); try { body = t ? parseJsonBody(t) : {}; } catch { return json(res, 400, { error: 'Bad JSON' }); } }
        if (req.kid) {
          // Kid mode: the same word list and picture check as a prompt and its picture.
          const said = [body.what, body.name, body.note, body.change, body.text].filter((x) => typeof x === 'string' && x.trim()).join('\n');
          if (said) { const v = await kidsafe.checkText(said, req.deviceId); if (!v.ok) return json(res, 403, { error: v.message, kidMode: true }); }
          if (body.picture && !(await kidsafe.sourceAllowed(new URLSearchParams({ filename: String(body.picture.filename || ''), subfolder: String(body.picture.subfolder || ''), type: String(body.picture.type || 'output') }), req.deviceId)).ok) return json(res, 403, { error: 'Hidden by Kid mode', kidMode: true });
        }
        const out = await builds3d.handle(req.method, p.slice('/api/builds3d'.length).replace(/^\//, ''), body, { device: tag });
        if (!out) return json(res, 404, { error: 'Unknown API route' });
        // A kid device reads the texts of its own builds only.
        return json(res, 200, req.kid && out.id && builds3d.deviceOf(out.id) !== tag ? kidBuild3d(out) : out);
      } catch (e) { return json(res, e.status || 500, { error: e.message, code: e.code }); }
    }
    // ---- Batch 30: LoRA training (AI Toolkit); batch 31: a queue with a start time ----
    // Kid devices: the preview prompts of the LoRAs they queued themselves only.
    const ownText = (o, device) => (req.kid && o?.samplePrompts && device !== deviceTag(req.deviceId) ? { ...o, samplePrompts: [] } : o);
    const tv = (v) => { const one = (x) => ownText(x, trainer.deviceOf?.(x?.id)); return { ...one(v), ...(v?.jobs ? { jobs: v.jobs.map(one) } : {}) }; };
    if (p === '/api/train/status' && req.method === 'GET') return json(res, 200, tv(trainer.status()));
    if (p === '/api/train/queue' && req.method === 'GET') return json(res, 200, tv(trainer.view()));
    if (p.startsWith('/api/train') && req.method === 'POST') {
      let body = {};
      try { const t = (await readBody(req, 256 * 1024)).toString('utf8'); body = t ? parseJsonBody(t) : {}; } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) body = {}; // item 200: a null body is not a crash
      // Batch 43: kid devices: the preview prompts AI Toolkit renders into pictures pass the prompt check.
      if (req.kid && (p === '/api/train' || p === '/api/train/jobs') && Array.isArray(body.samplePrompts)) {
        const text = body.samplePrompts.filter((x) => typeof x === 'string').join('\n');
        if (text.trim()) { const v = await kidsafe.checkText(text, req.deviceId, 'prompt'); if (!v.ok) return json(res, 403, { error: v.message, kidMode: true }); }
      }
      try {
        if (p === '/api/train') return json(res, 202, tv(await trainer.start(body, deviceTag(req.deviceId)))); // batch 30: start one now
        if (p === '/api/train/jobs') return json(res, 201, await trainer.add(body, deviceTag(req.deviceId)));
        if (p === '/api/train/stop') return json(res, 200, tv(trainer.stop()));
        if (p === '/api/train/remove') return json(res, 200, tv(await trainer.remove(String(body.id || ''))));
        if (p === '/api/train/order') return json(res, 200, tv(trainer.order(body.ids)));
        if (p === '/api/train/schedule') return json(res, 200, tv(trainer.schedule(body.at ?? null)));
        if (p === '/api/train/start') return json(res, 200, tv(await trainer.startNow()));
        if (p === '/api/train/clear') return json(res, 200, tv(trainer.clearFinished()));
      } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      return json(res, 404, { error: 'Unknown API route' });
    }
    // ---- Batch 31: the LoRA Manager's Library ----
    if (p === '/api/loras' && req.method === 'GET') { try {
      const l = await loraLibrary.list();
      const meta = (m) => { if (!m) return m; const { device, ...x } = m; return ownText(x, device); };
      return json(res, 200, { ...l, loras: l.loras.map((e) => ({ ...e, meta: meta(e.meta) })) });
    } catch (e) { return json(res, e.status || 500, { error: e.message }); } }
    if (p === '/api/loras/check' && req.method === 'GET') { try { return json(res, 200, await loraLibrary.check(url.searchParams.get('slug'), url.searchParams.get('family'))); } catch (e) { return json(res, e.status || 500, { error: e.message }); } }
    if (p === '/api/loras/import' && req.method === 'POST') {
      try { return json(res, 201, await loraLibrary.importFile(req, { family: url.searchParams.get('family'), name: url.searchParams.get('name'), replace: url.searchParams.get('replace') === '1' })); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    if ((p === '/api/loras/delete' || p === '/api/loras/keep' || p === '/api/loras/prefs') && req.method === 'POST') {
      let body = {};
      try { const t = (await readBody(req, 64 * 1024)).toString('utf8'); body = t ? parseJsonBody(t) : {}; } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
      try { return json(res, 200, p === '/api/loras/delete' ? await loraLibrary.remove(body.keys) : p === '/api/loras/prefs' ? await loraLibrary.setPrefs(body.key, body) : await loraLibrary.keep(String(body.key || ''), body.step)); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    {
      const sm = /^\/api\/loras\/samples\/([a-z0-9-]+)\/([^/]+)$/.exec(p);
      if (sm && req.method === 'GET') {
        let name = null; try { name = decodeURIComponent(sm[2]); } catch { /* item 200: a bad %-escape is a 404, not a crash */ }
        const f = name === null ? null : loraLibrary.sampleFile(sm[1], name);
        if (!f) return json(res, 404, { error: 'Not found' });
        // Batch 43: kid devices: a training preview passes the picture check (unchecked = hidden), and is not kept.
        if (req.kid && !(await kidsafe.scanPath(f)).ok) { res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'X-Kid-Mode': 'hidden' }); return res.end(HIDDEN_SVG); }
        res.writeHead(200, { 'Content-Type': /\.png$/i.test(f) ? 'image/png' : /\.webp$/i.test(f) ? 'image/webp' : 'image/jpeg', 'Cache-Control': req.kid ? 'no-store' : 'max-age=86400' });
        return fs.createReadStream(f).on('error', () => res.destroy()).pipe(res); // Batch 42: headers are out already
      }
    }
    if (p === '/api/ollama/unload' && req.method === 'POST') return json(res, 200, await ollama.unloadAll());
    if (p === '/api/memory/settings' && req.method === 'GET') return json(res, 200, memory.getSettings());
    if (p === '/api/memory' && req.method === 'GET') return json(res, 200, await memory.status({ fresh: url.searchParams.has('fresh') }));
    // The memory profile is always picked automatically from the detected VRAM (no override route).
    if (req.method === 'POST' && p.startsWith('/api/memory/')) {
      let body = {};
      try { const t = (await readBody(req, 64 * 1024)).toString('utf8'); body = t ? parseJsonBody(t) : {}; } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
      if (p === '/api/memory/before-queue') { const id = String(body.workflow || 'default'); return json(res, 200, await memory.beforeQueue(id, body.light === true ? { light: true } : await memoryFor(id))); }
      if (p === '/api/memory/settings') return json(res, 200, memory.setSettings(body));
    }
    // ---- the app's results: "From Comfy UI" grid + Save to Drive ----
    if (p === '/api/outputs' && req.method === 'GET') {
      const kind = url.searchParams.get('kind') || undefined;
      const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 120));
      // Batch 54: only what Files lists (history entries), each with its project and folder. A file that is on the disk but not in
      // Files (removed, test or leftover outputs) is not offered. A kid device sees only its own results, each one picture-checked.
      const tag = deviceTag(req.deviceId);
      let list = historyOutputs(history);
      if (req.kid) list = list.filter((f) => tag && f.device === tag);
      const all = mergeOutputs([list], { kind, offset: 0, limit: 1e9 });
      let items, total = all.total;
      if (req.kid) {
        // offset counts the pictures that passed the check (the client adds up what it was sent)
        items = []; let passed = 0, more = false;
        for (const f of all.items) {
          if (items.length >= limit) { more = true; break; }
          const q = new URLSearchParams({ filename: f.filename, subfolder: f.subfolder, type: 'output' });
          if (!(await kidsafe.viewAllowed(q, req.deviceId)).ok) continue;
          if (passed++ >= offset) items.push(f);
        }
        total = offset + items.length + (more ? 1 : 0);
      } else items = all.items.slice(offset, offset + limit);
      return json(res, 200, { total, items: items.map(({ device, ...f }) => f) });
    }
    // Batch 8: the "Save to…" folder chooser (any folder in My Drive).
    if (p === '/api/drive/folders' && req.method === 'GET') {
      try { return json(res, 200, listDriveFolders(cfg.driveDir, url.searchParams.get('path') || '', saveDefaults(url.searchParams.get('project')))); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    if (p === '/api/drive/folders' && req.method === 'POST') {
      let body;
      try { body = parseJsonBody((await readBody(req, 16 * 1024)).toString('utf8')); } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
      try { return json(res, 200, makeDriveFolder(cfg.driveDir, body.path || '', body.name)); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    if (p === '/api/drive/save' && req.method === 'POST') {
      let body;
      try { body = parseJsonBody((await readBody(req, 64 * 1024)).toString('utf8')); } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
      // Batch 43: kid devices: the same picture check as /view (a file ComfyUI no longer has could not be checked: hidden).
      if (req.kid) {
        const q = new URLSearchParams({ filename: String(body.filename || ''), subfolder: String(body.subfolder || ''), type: 'output' });
        if (!(await kidsafe.sourceAllowed(q, req.deviceId)).ok) return json(res, 403, { error: 'Hidden by Kid mode, so it can\'t be saved', kidMode: true });
      }
      const historyFiles = new Set(historyOutputs(history).map((f) => `${f.subfolder}/${f.filename}`));
      try { return json(res, 200, await saveToDrive(body, { driveDir: cfg.driveDir, comfyUrl: cfg.comfyUrl, outputSubfolder: cfg.outputSubfolder, historyFiles, defaults: saveDefaults(body.project) })); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
    }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('retry: 5000\n\n');
      sseClients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 25000);
      req.on('close', () => { clearInterval(ping); sseClients.delete(res); });
      return;
    }
    if (fromComfyPage(req) && !req.kid) return rootProxy.web(req, res); // a ComfyUI extension's own /api route (Batch 43: not for kid devices: the node view is closed there)
    return json(res, 404, { error: 'Unknown API route' });
  }

  // True when the request comes from the proxied ComfyUI frontend (/comfy/...).
  function fromComfyPage(req) {
    try { return new URL(req.headers.referer).pathname.startsWith('/comfy/'); } catch { return false; }
  }

  // Deletes History entries and their files (used by Files' Delete and, batch 36, by
  // deleting a project or folder). An entry leaves History only when all its files are gone.
  async function deleteEntries(ids, outputDir) {
    const deleted = [], refused = [], trimmed = new Map();
    // One locked or refused file never stops the rest of the selection, and
    // History always ends up matching the disk: an entry whose files are all
    // gone is removed; an entry with some files left keeps only those (finally,
    // so this also happens if something unexpected throws half way).
    try {
      for (const id of ids) {
        const e = history.get(id);
        if (!e) { refused.push({ id, reason: 'Not found' }); continue; }
        const left = { images: [], files: [] }, gone = [];
        for (const key of ['images', 'files']) {
          for (const f of e[key] || []) {
            // A ComfyUI preview (type temp, e.g. PreviewAudio) is not a saved result: there is
            // nothing of ours to delete (ComfyUI empties its temp folder on start), so it just
            // leaves History. Before this, such an entry could never be deleted.
            if ((f?.type || 'output') === 'temp') continue;
            // Batch 43: ComfyUI reuses a file name once its file is gone (deleted in ComfyUI's own window): a newer result
            // that names the same file owns it now, so this entry's file is already gone and the new one stays.
            if (reusedBy(e, f)) { gone.push(f); continue; }
            let r;
            try { r = await deleteAppFile(f, { outputDir, outputSubfolder: cfg.outputSubfolder, unlink: opts.unlink, wait: opts.wait, anywhere: e.origin === 'desktop' }); } catch (err) { r = { ok: false, reason: err.message }; }
            if (r.ok) { gone.push(f); continue; }
            left[key].push(f);
            refused.push({ id, file: `${f.subfolder ? f.subfolder + '/' : ''}${f.filename}`, reason: r.reason });
          }
        }
        // Batch 11: its filed copies on Drive go too (Drive for Desktop puts them in the Drive trash).
        if (gone.length) await filer.trash(e, gone);
        if (!left.images.length && !left.files.length) deleted.push(id);
        else if (left.images.length + left.files.length < (e.images?.length || 0) + (e.files?.length || 0)) trimmed.set(id, left);
      }
    } finally {
      pcSync.forget(deleted.map((id) => history.get(id)?.promptId)); // never re-recorded from ComfyUI's history
      await history.remove(deleted);
      await tagger.dropPreviews(deleted);
      for (const [id, left] of trimmed) await history.update(id, left);
      await folders.forget(deleted);
    }
    return { deleted, refused };
  }

  /** Batch 43: a newer History entry names the same output file (ComfyUI reused the name). */
  function reusedBy(e, f) {
    const same = (x) => x && x.filename === f.filename && String(x.subfolder || '') === String(f.subfolder || '') && (x.type || 'output') === (f.type || 'output');
    return history.data.entries.some((o) => o !== e && o.id !== e.id && (o.createdAt || 0) > (e.createdAt || 0) && [...(o.images || []), ...(o.files || [])].some(same));
  }

  /** GET /comfy/view for an output ComfyUI no longer has: its Drive copy. -> true when it answered. */
  async function viewDriveCopy(req, res, url) {
    const q = url.searchParams;
    if ((q.get('type') || 'output') !== 'output') return false;
    const f = { filename: q.get('filename') || '', subfolder: q.get('subfolder') || '' };
    const outputDir = await outputDirOf().catch(() => null);
    const local = localPath(outputDir, f);
    if (!local) return false;
    try { fs.statSync(local); return false; } catch (e) { if (e.code !== 'ENOENT') return false; }
    const copy = driveCopyOf(history, filer, f);
    return copy ? serveCopy(req, res, copy) : false;
  }
  /** Entries whose files are gone from ComfyUI and Drive leave History (checked every 10 min). */
  const pruneGuard = createPruneGuard({ dataDir: cfg.dataDir, history, log });
  async function pruneVanished() {
    if (history.locked) return [];
    const outputDir = await outputDirOf({ fresh: true }).catch(() => null);
    const ids = pruneGuard(vanishedEntries({ history, filer, projects, outputDir, holds: (e) => !!kidsafe?.holds(e.promptId) }), outputDir);
    if (!ids.length) return [];
    pruneGuard.note(ids); // what they were stays in data/history-removed.jsonl
    pcSync.forget(ids.map((id) => history.get(id)?.promptId)); // never re-recorded from ComfyUI's history
    await history.remove(ids);
    await tagger.dropPreviews(ids);
    await folders.forget(ids);
    log(`history: ${ids.length} removed, their files are gone from ComfyUI and Drive (${ids.slice(0, 3).join(', ')})`);
    return ids;
  }

  /** Kid mode: each job of a batch checked; a blocked one stops the whole add (403). */
  async function kidJobs(jobs, devId) {
    const out = [];
    for (const j of jobs) {
      const v = await kidsafe.checkGraph(j?.graph, devId);
      if (!v.ok) throw Object.assign(new Error(v.message), { status: 403 });
      // Batch 43: seed targets only where a seed lives (a number under seed / noise_seed / a primitive's value):
      // a crafted target could otherwise have the scheduler write over the safety negative.
      const seeds = (Array.isArray(j.seeds) ? j.seeds : []).filter((t) => t && ['seed', 'noise_seed', 'value'].includes(t.input) && typeof v.graph?.[t.node]?.inputs?.[t.input] === 'number');
      out.push({ ...j, graph: v.graph, seeds, kid: devId });
    }
    return out;
  }
  /** Kid mode: POST /prompt from a kid device: checked, safety negative added, then queued and watched. */
  async function kidPrompt(req, res, devId) {
    let body;
    try { body = parseJsonBody((await readBody(req, 50 * 1024 * 1024)).toString('utf8')); } catch (e) { return json(res, e.status || 400, { error: { message: e.status ? e.message : 'Bad JSON' }, node_errors: {} }); }
    const v = await kidsafe.checkGraph(body?.prompt, devId);
    if (!v.ok) return json(res, 403, { error: { type: 'kid_mode', message: v.message, details: '' }, node_errors: {}, kidMode: true });
    body.prompt = v.graph;
    delete body.prompt_id; // ComfyUI picks the id: a chosen one could be another device's job
    let r;
    try { r = await (opts.fetchImpl || fetch)(`${cfg.comfyUrl}/api/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) }); } catch (e) { return json(res, 502, { error: { message: `ComfyUI unreachable: ${e.message}` }, node_errors: {} }); }
    const text = await r.text();
    let d = null; try { d = JSON.parse(text); } catch {}
    if (r.ok && d?.prompt_id) kidsafe.track(d.prompt_id, devId, graphTexts(v.graph).join(' '));
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store' });
    res.end(text);
  }
  /**
   * COMFY-624 (Jesse, 2026-12-27: "Kids can't cancel my runs"): a kid device takes only its own jobs out of ComfyUI's
   * queue, and stops the running one only when that one is its own. Anything else (another device's job, "clear", a stop
   * that names no job) is refused here, whatever the page shows.
   */
  async function kidCancel(req, res, devId, what) {
    let body;
    try { const t = (await readBody(req, 256 * 1024)).toString('utf8'); body = t ? parseJsonBody(t) : {}; } catch (e) { return json(res, e.status || 400, { error: e.status ? e.message : 'Bad JSON' }); }
    const no = () => json(res, 403, { error: 'Kid mode: only runs started on this device can be cancelled here', kidMode: true });
    const mine = (id) => typeof id === 'string' && ownJob(id, devId);
    const ids = what === 'queue' ? body?.delete : [body?.prompt_id];
    if (!Array.isArray(ids) || !ids.length || !ids.every(mine)) return no();
    const comfy = (p, o) => (opts.fetchImpl || fetch)(`${cfg.comfyUrl}/api${p}`, { signal: AbortSignal.timeout(15000), ...o });
    try {
      if (what === 'interrupt') {
        // Older ComfyUI versions ignore prompt_id and stop whatever runs: only passed on while its own job is the running one.
        const q = await (await comfy('/queue')).json();
        if (!(q.queue_running || []).some((x) => x?.[1] === ids[0])) return json(res, 200, {});
      }
      const r = await comfy(`/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(what === 'queue' ? { delete: ids } : { prompt_id: ids[0] }) });
      return json(res, r.status, {});
    } catch (e) { return json(res, 502, { error: 'ComfyUI unreachable', detail: e.message }); }
  }
  /** Kid devices: refuse /comfy paths with % escapes, // , backslashes or dot segments in the RAW url
   *  (the raw url is what gets forwarded to ComfyUI, which decodes it, so the gate must not be dodged). */
  function kidOddPath(req) { return kidOddRawPath(req.url); }
  /** Kid devices: routes that are closed (chat on the parent's key, LoRA training and library changes, deletes, video editor writes). */
  function kidApiClosed(req, p) { return kidApiClosedFor(req.method, p); }
  /** Kid mode gate in front of ComfyUI. -> true when it answered. */
  async function kidGate(req, res, url, devId) {
    const p = url.pathname;
    const sub = p.startsWith('/comfy/') ? p.slice(6) : p;
    const comfyish = p.startsWith('/comfy/') || ((p === '/api/prompt' || p === '/api/view') && fromComfyPage(req));
    if (!comfyish) return false;
    if (req.method === 'POST' && /^\/(api\/)?prompt$/.test(sub)) { await kidPrompt(req, res, devId); return true; }
    const cancel = req.method === 'POST' && /^\/(?:api\/)?(queue|interrupt)$/.exec(sub);
    if (cancel) { await kidCancel(req, res, devId, cancel[1]); return true; }
    if ((req.method === 'GET' || req.method === 'HEAD') && isViewPath(sub + url.search)) {
      const v = await kidsafe.viewAllowed(url.searchParams, devId);
      // Batch 43: a text result (.txt / .json, e.g. from another device) passes the word list before a kid device reads it.
      if (v.ok && v.skipped && /\.(txt|json)$/i.test(url.searchParams.get('filename') || '')) { await kidTextFile(req, res, url); return true; }
      if (v.ok) return false;
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'X-Kid-Mode': v.reason ? 'unchecked' : 'hidden' });
      res.end(req.method === 'HEAD' ? undefined : HIDDEN_SVG);
      return true;
    }
    if (req.method === 'GET' && /^\/(index\.html)?$/.test(sub)) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(CLOSED_HTML); return true; }
    if (/^\/(api\/)?(manager|customnode|externalmodel|internal\/models\/download)\b/.test(sub)) { json(res, 403, { error: 'Closed in Kid mode' }); return true; }
    // Batch 43: only the ComfyUI routes the app itself uses (every other route, e.g. user data, model previews and
    // metadata, is closed); ComfyUI's history and queue show this device's own jobs only, model lists pass the word list.
    const get = req.method === 'GET' || req.method === 'HEAD';
    if (!(get ? KID_COMFY_GET : req.method === 'POST' ? KID_COMFY_POST : /^$/).test(sub)) { json(res, 403, { error: 'Closed in Kid mode' }); return true; }
    if (get && /^\/(api\/)?object_info(\/[\w-]+)?$/.test(sub)) { await kidObjectInfo(req, res, sub); return true; }
    if (get && /^\/(api\/)?(history(\/[\w-]+)?|queue|models(\/[\w-]+)?)$/.test(sub)) { await kidComfyJson(req, res, url, devId, sub); return true; }
    return false;
  }
  /** COMFY-617: a picture or model of a 3D build. Kid devices: pictures pass the picture check; a model by its render. */
  async function build3dFile(req, res, url, f) {
    if (req.kid) {
      const look = f.type.startsWith('image/') ? f.path : path.join(path.dirname(f.path), 'render.png');
      if (!(await kidsafe.scanPath(look)).ok) { res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'X-Kid-Mode': 'hidden' }); return res.end(HIDDEN_SVG); }
    }
    const st = fs.statSync(f.path);
    res.writeHead(200, { 'Content-Type': f.type, 'Content-Length': st.size, 'Cache-Control': url.searchParams.has('v') && !req.kid ? 'private, max-age=31536000, immutable' : 'no-store' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(f.path).on('error', () => res.destroy()).pipe(res);
  }
  /** Batch 43: a .txt / .json result for a kid device: shown only without a listed word (at most 2 MB). */
  async function kidTextFile(req, res, url) {
    let r;
    try { r = await (opts.fetchImpl || fetch)(`${cfg.comfyUrl}/api/view${url.search}`, { signal: AbortSignal.timeout(30000) }); } catch (e) { return json(res, 502, { error: 'ComfyUI unreachable', detail: e.message }); }
    const buf = Buffer.from(await r.arrayBuffer());
    if (!r.ok) { res.writeHead(r.status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(); }
    const hidden = buf.length > 2 * 1024 * 1024 || !!kidsafe.textHit(buf.toString('utf8'));
    res.writeHead(200, { 'Content-Type': hidden ? 'text/plain; charset=utf-8' : r.headers.get('content-type') || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...(hidden ? { 'X-Kid-Mode': 'hidden' } : {}) });
    res.end(req.method === 'HEAD' ? undefined : hidden ? 'Hidden by Kid mode' : buf);
  }
  /** Batch 43: a job this device queued (kid jobs are tracked by kidsafe; History knows the rest). */
  function ownJob(promptId, devId) {
    if (!promptId) return false;
    if (kidsafe.ownerOf(promptId) === devId) return true;
    const tag = deviceTag(devId);
    return history.data.entries.some((e) => e.promptId === promptId && e.device === tag);
  }
  /** ComfyUI's node list for a kid device: the file names the word list hides are left out of its dropdowns.
   *  Megabytes, so the whole list is filtered and zipped once and kept until ComfyUI's answer or the word list changes. */
  let kidInfo = { key: '', etag: '', gz: null };
  async function kidObjectInfo(req, res, sub) {
    const route = sub.replace(/^\/api\//, '/');
    let r, raw;
    try { r = await (opts.fetchImpl || fetch)(`${cfg.comfyUrl}/api${route}`, { signal: AbortSignal.timeout(30000) }); raw = Buffer.from(await r.arrayBuffer()); } catch (e) { return json(res, 502, { error: 'ComfyUI unreachable', detail: e.message }); }
    if (!r.ok) return json(res, r.status, { error: `ComfyUI answered ${r.status}` });
    const rules = kidsafe.wordRules().list.join('\n');
    const key = crypto.createHash('sha256').update(raw).update(`|${route}|${rules}`).digest('base64url');
    let hit = kidInfo.key === key ? kidInfo : null;
    if (!hit) {
      let d; try { d = JSON.parse(raw.toString('utf8')); } catch { return json(res, 502, { error: 'ComfyUI sent no JSON' }); }
      const seen = new Map(); // the same choices stand in many nodes
      const bad = (t) => { if (!seen.has(t)) seen.set(t, !!kidsafe.textHit(t)); return seen.get(t); };
      const text = JSON.stringify(scrubObjectInfo(d, bad));
      hit = { key, etag: `"kid-${key.slice(0, 24)}"`, gz: await new Promise((ok, no) => zlib.gzip(text, (e, z) => (e ? no(e) : ok(z)))) };
      if (route === '/object_info') kidInfo = hit;
    }
    const head = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', ETag: hit.etag, Vary: 'Accept-Encoding' };
    if (String(req.headers['if-none-match'] || '').includes(hit.etag)) { res.writeHead(304, head); return res.end(); }
    const zip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const out = zip ? hit.gz : zlib.gunzipSync(hit.gz);
    res.writeHead(200, { ...head, 'Content-Length': out.length, ...(zip ? { 'Content-Encoding': 'gzip' } : {}) });
    res.end(req.method === 'HEAD' ? undefined : out);
  }
  /** Batch 43: ComfyUI's history / queue / model lists for a kid device, filtered. */
  async function kidComfyJson(req, res, url, devId, sub) {
    const route = sub.replace(/^\/api\//, '/');
    let r;
    try { r = await (opts.fetchImpl || fetch)(`${cfg.comfyUrl}/api${route}${url.search}`, { signal: AbortSignal.timeout(30000) }); } catch (e) { return json(res, 502, { error: 'ComfyUI unreachable', detail: e.message }); }
    let d; try { d = await r.json(); } catch { return json(res, 502, { error: 'ComfyUI sent no JSON' }); }
    if (!r.ok) return json(res, r.status, d);
    if (route.startsWith('/history')) d = Object.fromEntries(Object.entries(d && typeof d === 'object' ? d : {}).filter(([id]) => ownJob(id, devId)));
    else if (route === '/queue') {
      const own = (x) => (Array.isArray(x) && ownJob(x[1], devId) ? x : Array.isArray(x) ? [x[0], x[1], {}, {}, []] : x);
      d = { ...d, queue_running: (d?.queue_running || []).map(own), queue_pending: (d?.queue_pending || []).map(own) };
    } else d = scrubText(d, (t) => kidsafe.textHit(t));
    return json(res, 200, d);
  }

  const refusedHosts = new Set();
  function hostOk(req) {
    if (hostAllowed(req, cfg.allowedHosts)) return true;
    const h = String(req.headers.host).slice(0, 100);
    if (refusedHosts.size < 20 && !refusedHosts.has(h)) { refusedHosts.add(h); log(`refused: the app was opened as "${h}" (not in allowedHosts)`); }
    return false;
  }
  const server = http.createServer(async (req, res) => {
    // On every answer: no other site may show the app in a frame (the node view is a frame of our own), no guessing of file types.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    if (!hostOk(req)) { json(res, 403, { error: 'This address is not one of the app\'s own. Add it to "allowedHosts" in config.local.json on the PC to use it.' }); return; }
    // One "/" and a path: "//x/..." or "http://..." would be read as another host here but passed on to ComfyUI as it is.
    let url; try { if (!/^\/(?![/\\])/.test(req.url)) throw new Error(); url = new URL(req.url, 'http://localhost'); } catch { json(res, 400, { error: 'Bad URL' }); return; }
    try {
      // Batch 42: another web page (any site open on the PC / a tailnet device) must not drive the API.
      if (req.method !== 'GET' && req.method !== 'HEAD' && crossOriginRequest(req)) { json(res, 403, { error: 'Cross-origin request refused' }); return; }
      // Kid mode: which device is this (cookie "cdev"; a new one gets an id now).
      let devId = readCookie(req);
      const known = !!devId;
      if (!devId) { devId = crypto.randomBytes(18).toString('base64url'); res.setHeader('Set-Cookie', `${COOKIE}=${devId}; Path=/; Max-Age=315360000; SameSite=Lax; HttpOnly`); }
      req.deviceId = devId;
      let kid = false;
      if (url.pathname.startsWith('/comfy') || url.pathname.startsWith('/api/')) {
        kid = known ? kidsafe.device(devId, req.headers['user-agent'])?.kid : kidsafe.kidForNew();
        req.kid = !!kid;
        // Batch 43: every JSON answer to a kid device passes the word list (not Kid mode's own settings: the word list itself)
        if (kid && !url.pathname.startsWith('/api/kidsafe')) res.kidScrub = (b) => scrubText(b, (t) => kidsafe.textHit(t));
        if (kid && kidOddPath(req)) { json(res, 403, { error: 'Closed in Kid mode' }); return; }
        if (kid && kidApiClosed(req, url.pathname)) { json(res, 403, { error: 'Closed in Kid mode' }); return; }
        if (kid && await kidGate(req, res, url, devId)) return;
      }
      if (url.pathname === '/comfy' ) { res.writeHead(301, { Location: '/comfy/' }); return res.end(); }
      // A result whose file left ComfyUI's output folder: play / show its Drive copy instead
      // (not on a kid device: a Drive copy has no picture check of its own).
      if (!kid && url.pathname.startsWith('/comfy/') && (req.method === 'GET' || req.method === 'HEAD') && isViewPath(url.pathname.slice(6) + url.search) && await viewDriveCopy(req, res, url)) return;
      if (url.pathname.startsWith('/comfy/')) return proxy.web(req, res);
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (url.pathname === '/share' && req.method === 'POST') return await handleShare(req, res, cfg);
      // Browsers ask for /favicon.ico regardless of <link rel=icon>; answer with the app icon.
      if (url.pathname === '/favicon.ico') req.url = '/icons/icon-192.png';
      if ((req.method === 'GET' || req.method === 'HEAD') && serveStatic(appDir, req, res)) return;
      // ComfyUI root paths used by custom-node extensions (the app has no such folders).
      if (/^\/(scripts|extensions|assets)\//.test(url.pathname)) return rootProxy.web(req, res);
      // Unknown paths in the app (e.g. "/?ref=..") fall back to index.html.
      if (req.method === 'GET' && !path.extname(url.pathname)) { req.url = '/'; if (serveStatic(appDir, req, res)) return; }
      json(res, 404, { error: 'Not found' });
    } catch (e) {
      if (!e.status || e.status >= 500) log(`${req.method} ${url.pathname} failed:`, e.stack || e.message);
      if (!res.headersSent) json(res, e.status || 500, { error: e.message });
      else res.end();
    }
  });
  // Upgraded (websocket) sockets are no longer tracked by the http server, so
  // keep them ourselves to be able to shut down cleanly.
  const upgraded = new Set();
  server.on('upgrade', (req, socket, head) => {
    // Batch 42: first thing: a client reset before ComfyUI answers 101 was an unhandled 'error' that killed node.
    socket.on('error', () => socket.destroy());
    if (!hostOk(req) || crossOriginRequest(req)) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
    upgraded.add(socket); socket.on('close', () => upgraded.delete(socket));
    if (req.url.startsWith('/comfy/')) {
      // Kid devices get no live preview frames (unchecked pictures); the app ignores them anyway.
      const devId = readCookie(req);
      const kid = devId ? !!kidsafe.device(devId, req.headers['user-agent'])?.kid : kidsafe.kidForNew();
      proxy.upgrade(req, socket, head, { dropBinary: kid });
    }
    else socket.destroy();
  });
  const close = server.close.bind(server);
  server.close = (cb) => {
    workflows.close();
    tagger.stop();
    filer.stop();
    scheduler.stopTimer();
    clearInterval(pcTimer);
    clearInterval(pruneTimer);
    kidsafe.close();
    posters.close(); covers.close();
    modelLite.close();
    editor.stop();
    builds3d.close();
    notionLists.close();
    for (const r of sseClients) r.end();
    for (const sock of upgraded) sock.destroy();
    server.closeAllConnections?.();
    return close(cb);
  };
  let pcTimer = null, pruneTimer = null;
  const startPc = () => { if (!pcTimer) { pcTimer = setInterval(() => pcSync.tick().catch(() => {}), 15000); pcSync.tick().catch(() => {}); } };
  const startPrune = () => { if (!pruneTimer) pruneTimer = setInterval(() => pruneVanished().catch((e) => log(`history: ${e.message}`)), 10 * 60000); };
  return { server, loraBuilds, builds3d, workflows, history, folders, memory, hardware, cfg, presets, comfyInfo, tagger, projects, filer, pcSync, scheduler, notionLists, startPc, startPrune, pruneVanished, claude, kidsafe, posters, covers, modelLite, editor };
}

// Run directly: `node server/index.js` / `npm start` / start.bat
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Batch 42: one stray error (a dropped socket, a rejected promise in a timer) must not take the whole server down.
  process.on('uncaughtException', (e) => log('uncaughtException (kept running):', e?.stack || e));
  process.on('unhandledRejection', (e) => log('unhandledRejection (kept running):', e?.stack || e));
  /** Log the reason, then end (exit code 1): a server without its port, or without its data, must not live on. */
  const quit = (why) => new Promise(() => process.stderr.write(`${new Date().toISOString()} ${why}\n`, () => process.exit(1)));
  const cfg = loadConfig();
  // The port first, before any of data/ is read: a second copy of the app would work on the same History, batch and
  // training queue. Requests that come in while the app loads wait for it. After a restart the port can take a moment.
  let app = null;
  const early = [];
  const gate = http.createServer((...a) => (app ? app.server.emit('request', ...a) : early.push(['request', ...a])));
  gate.on('upgrade', (...a) => {
    if (app) return void app.server.emit('upgrade', ...a);
    a[1].on('error', () => a[1].destroy());
    early.push(['upgrade', ...a]);
  });
  const claim = () => new Promise((ok) => { gate.once('error', ok); gate.listen(cfg.port, cfg.host, () => { gate.off('error', ok); ok(null); }); });
  let taken = await claim();
  for (let i = 0; i < 3 && taken?.code === 'EADDRINUSE'; i++) { await new Promise((ok) => setTimeout(ok, 400)); taken = await claim(); }
  if (taken) await quit(taken.code === 'EADDRINUSE' ? `Already running on port ${cfg.port} (or another program uses that port). This second start stops here.` : `Could not open port ${cfg.port}: ${taken.message}`);
  const probe = await probeComfy(cfg);
  if (probe.ok) cfg.comfyUrl = probe.url;
  let made;
  try { made = createApp(cfg); } catch (e) { await quit(`The app could not start: ${e.stack || e.message}`); }
  const { memory, tagger, filer, scheduler, startPc, startPrune, posters, modelLite } = made;
  tagger.start(); // only in the real server (tests drive tagger.tick() themselves)
  filer.start();  // batch 11: files every output on Drive (tests drive filer.tick())
  scheduler.start_(); // batch 12: runs saved batches (tests drive scheduler.tick())
  made.notionLists.flush().catch(() => {}); // results Notion did not take before the last stop
  startPc();          // batch 12: desktop ComfyUI jobs into History (tests drive pcSync.tick())
  posters.scan({ full: true }).catch(() => {}); // premade thumbnails for everything in History (once, then only new results)
  modelLite.scan({ full: true }).catch(() => {}); // light copies of every 3D result (once, then only new ones)
  startPrune();       // results gone from ComfyUI and Drive leave History (tests call pruneVanished())
  app = made;
  for (const [event, ...a] of early.splice(0)) app.server.emit(event, ...a);
  {
    console.log(`Comfy UI app:       http://${cfg.host}:${cfg.port}/`);
    console.log(`ComfyUI target:     ${cfg.comfyUrl}  (${probe.ok ? 'reachable' : 'NOT reachable yet - start Comfy Desktop'})`);
    console.log(`Workflows folder:   ${cfg.workflowsDir}`);
    console.log(`Projects folder:    ${cfg.projectsDir}`);
    memory.status({ fresh: true }).then((s) => console.log(`GPU / RAM:          ${s.hardware.gpu ? `${s.hardware.gpu.name} ${s.hardware.gpu.totalMB} MiB (${s.hardware.gpu.source})` : 'no GPU detected'} / ${s.hardware.ram.totalMB} MiB RAM -> memory profile "${s.profile.id}" (${s.profile.source})`)).catch(() => {});
    console.log(`Remote access:      tailscale serve --bg ${cfg.port}`);
  }
}
