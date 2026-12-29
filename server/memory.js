// memory.js - applies the memory profile (app/js/lib/memory-profiles.js) using
// live numbers: detected VRAM/RAM (hardware.js), Ollama's /api/ps and /api/tags.
//
//   status()            hardware + active profile + what Ollama has loaded
//
// The profile is ALWAYS chosen automatically from the detected total VRAM.
// There is no override any more: an old data/memory-profile.json, a "profile"
// in config/memory-profiles.json and MEMORY_PROFILE are all ignored.
//   beforeQueue(wf)     unload Ollama or keep it, per profile and free VRAM
import fs from 'node:fs';
import path from 'node:path';
import { readRamHolders } from './hardware.js';
import { normalizeMemoryConfig, selectProfile, workflowNeedMB, decideBeforeQueue, decideFreeBeforeQueue, offloadBadge } from '../app/js/lib/memory-profiles.js';

export function loadMemoryConfig(file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    const r = normalizeMemoryConfig(undefined);
    r.warnings.push(e.code === 'ENOENT' ? `${path.basename(file)} not found - using built-in defaults` : `${path.basename(file)} is not valid JSON (${e.message}) - using built-in defaults`);
    return r;
  }
  return normalizeMemoryConfig(raw);
}

export function createMemory({ cfg, hardware, ollama, getComfyUrl, ramHolders = readRamHolders, ramSettleMs = 1500 }) {
  const file = cfg.memoryProfilesFile;
  let cached = { mtime: -1, value: null };
  const config = () => {
    let m = 0; try { m = fs.statSync(file).mtimeMs; } catch {}
    if (m !== cached.mtime || !cached.value) cached = { mtime: m, value: loadMemoryConfig(file) };
    return cached.value;
  };
  const getJson = async (p, opts = {}) => {
    const r = await fetch(cfg.ollamaUrl + p, { ...opts, signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error(`Ollama ${p} ${r.status}`);
    return r.json();
  };
  const ps = async () => { try { return (await getJson('/api/ps')).models || []; } catch { return null; } };

  async function active({ fresh = false } = {}) {
    const { config: c, warnings } = config();
    const hw = await hardware.detect({ fresh });
    const sel = selectProfile(hw.gpu?.totalMB, { ...c, profile: 'auto' });
    return { c, hw, sel, warnings: [...warnings, ...sel.warnings] };
  }

  async function status({ fresh = false } = {}) {
    const { c, hw, sel, warnings } = await active({ fresh });
    const loaded = await ps();
    return {
      hardware: hw,
      profile: { ...sel.profile, source: sel.source },
      profiles: c.profiles.map((p) => ({ id: p.id, label: p.label, minVramMB: p.minVramMB })),
      headroomMB: c.headroomMB, workflowVramNeedMB: c.workflowVramNeedMB,
      ollama: { reachable: loaded !== null, loaded: (loaded || []).map((m) => ({ name: m.name, size: m.size, size_vram: m.size_vram, badge: offloadBadge(m) })) },
      warnings,
    };
  }

  let lastWorkflow = null;
  // ---- batch 3 memory settings (data/memory-settings.json) ----
  const settingsFile = path.join(cfg.dataDir, 'memory-settings.json');
  const SETTINGS_DEFAULT = { textEncoderCpu: false };
  function getSettings() {
    try { const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); return { textEncoderCpu: s.textEncoderCpu === true }; } catch { return { ...SETTINGS_DEFAULT }; }
  }
  function setSettings(patch = {}) {
    const next = getSettings();
    for (const k of Object.keys(SETTINGS_DEFAULT)) if (typeof patch[k] === 'boolean') next[k] = patch[k];
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    fs.writeFileSync(settingsFile + '.tmp', JSON.stringify(next, null, 1));
    fs.renameSync(settingsFile + '.tmp', settingsFile);
    return next;
  }

  async function profileId() { try { return (await active()).sel.profile.id; } catch { return undefined; } }

  /**
   * Dec 2026: presets that keep weights in system RAM (vram.ramMB, e.g. LTX-2.5
   * ~34 GB). Short on free RAM -> ask ComfyUI to drop its cached models and look
   * again; still short -> ramShort with the programs holding the most RAM, so the
   * job is not sent to fail half way.
   */
  async function ramCheck(ramMB) {
    if (!ramMB) return null;
    const reserve = 4096; // Windows + the app itself
    let hw = await hardware.detect({ fresh: true });
    const free0 = hw.ram?.freeMB;
    if (typeof free0 !== 'number' || free0 - reserve >= ramMB) return { needMB: ramMB, freeMB: free0, ok: true };
    const freed = await comfyFree({ unload_models: true, free_memory: true });
    await new Promise((r) => setTimeout(r, ramSettleMs));
    hw = await hardware.detect({ fresh: true });
    const free1 = hw.ram?.freeMB ?? free0;
    if (free1 - reserve >= ramMB) return { needMB: ramMB, freeMB: free1, ok: true, comfyFreed: freed.ok };
    const holders = await ramHolders();
    const gb = (mb) => Math.round(mb / 1024);
    const who = holders.length ? ` Most RAM is held by ${holders.map((h) => `${h.name} (${gb(h.mb)} GB)`).join(', ')}.` : '';
    return { needMB: ramMB, freeMB: free1, ok: false, holders, comfyFreed: freed.ok, message: `Not enough free RAM: this needs about ${gb(ramMB + reserve)} GB free and ${gb(free1)} GB is free.${who} Close it or wait, then run again.` };
  }

  async function beforeQueue(workflowId = 'default', { estMB, ramMB, heavy = false, light = false } = {}) {
    // no AI model in this run (Make Seamless without AI redraw): nothing has to make room for it
    if (light) return { workflow: workflowId, unload: false, reason: 'no model in this run' };
    const ram = await ramCheck(ramMB);
    if (ram && !ram.ok) return { workflow: workflowId, ramShort: ram };
    const { c, hw, sel } = await active({ fresh: true });
    const loaded = await ps();
    const needMB = workflowNeedMB(c, workflowId, estMB);
    const d = decideBeforeQueue({ profile: sel.profile, freeMB: hw.gpu?.freeMB, ollamaModels: loaded || [], needMB, headroomMB: c.headroomMB, heavy });
    const out = { profile: sel.profile.id, workflow: workflowId, freeMB: hw.gpu?.freeMB ?? null, needMB, heavy, loaded: (loaded || []).map((m) => m.name), ...d };
    if (d.unload) out.result = await ollama.unloadAll();
    const freedMB = d.unload ? Math.round((loaded || []).reduce((a, m) => a + (m.size_vram || 0), 0) / 1048576) : 0;
    const f = decideFreeBeforeQueue({ profile: sel.profile, freeMB: hw.gpu?.freeMB, ollamaFreedMB: freedMB, needMB, headroomMB: c.headroomMB, lastWorkflow, workflow: workflowId });
    out.comfyFree = f;
    if (f.freeComfy) out.comfyFree.result = await comfyFree(sel.profile.comfyFree);
    lastWorkflow = workflowId;
    if (ram) out.ram = ram;
    return out;
  }

  async function comfyFree(body) {
    try {
      const r = await fetch(getComfyUrl() + '/api/free', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
      return { ok: r.ok, body };
    } catch (e) { return { ok: false, body, error: e.message }; }
  }
  return { status, beforeQueue, config, getSettings, setSettings, profileId };
}
