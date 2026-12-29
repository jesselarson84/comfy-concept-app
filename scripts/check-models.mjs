// check-models.mjs - which model files the app's presets need are missing
// (the list is config/models.json), and optionally download them.
//
//   node scripts/check-models.mjs                      check every model
//   node scripts/check-models.mjs --required           only the minimum to start (Z-Image Turbo)
//   node scripts/check-models.mjs --preset qwen-edit-2511,klein-4b-edit
//   node scripts/check-models.mjs --download           also download what is missing
//   node scripts/check-models.mjs --models-dir "D:\ComfyUI\models"
//   node scripts/check-models.mjs --comfy http://127.0.0.1:8188
//   node scripts/check-models.mjs --json               machine-readable result
//
// A file counts as present when the running ComfyUI lists it (GET /models/<folder>,
// so extra model folders count too) or it is on disk in the models folder.
// ComfyUI: --comfy, else COMFY_URL, else http://127.0.0.1:8188 (skipped if not running).
// Models folder (where downloads go): --models-dir, else COMFY_MODELS_DIR, else
// Comfy Desktop's default %LOCALAPPDATA%\Comfy-Desktop\ComfyUI-Shared\models.
// Exit code: 0 = nothing missing, 1 = something missing, 2 = bad input.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** ComfyUI also reads these older folder names (e.g. GGUF files in models/unet). */
const ALIASES = { diffusion_models: ['unet'], text_encoders: ['clip'] };
const norm = (p) => String(p).replace(/\\/g, '/');

export function loadModels(file = path.join(ROOT, 'config/models.json')) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).models;
}

export function defaultModelsDir(env = process.env) {
  if (env.COMFY_MODELS_DIR) return env.COMFY_MODELS_DIR;
  if (env.LOCALAPPDATA) return path.join(env.LOCALAPPDATA, 'Comfy-Desktop', 'ComfyUI-Shared', 'models');
  return null;
}

/** The models to look at: all, the required ones, or those of some presets (ids with or without "ai:"). */
export function pickModels(models, { required = false, presets = [] } = {}) {
  const want = new Set(presets.map((p) => String(p).replace(/^ai:/, '')));
  return models.filter((m) => (!required || m.required) && (!want.size || m.presets.some((p) => want.has(p))));
}

/** What the running ComfyUI lists: { key -> Set of paths } for the folders asked, or null if it is not reachable. */
export async function comfyListing(comfyUrl, keys) {
  const out = {};
  try {
    for (const k of new Set(keys)) {
      const r = await fetch(`${comfyUrl.replace(/\/$/, '')}/api/models/${encodeURIComponent(k)}`, { signal: AbortSignal.timeout(8000) });
      out[k] = new Set(r.ok ? (await r.json()).map(norm) : []);
    }
  } catch { return null; }
  return out;
}

/** -> [{ ...model, path (where it is, or where it goes), present }] */
export function checkModels(models, modelsDir, listing = null) {
  return models.map((m) => {
    const [top, ...rest] = m.folder.split('/');
    const comfy = norm(m.comfy || [m.folder, m.file].join('/')).split('/');
    const listed = !!listing && [comfy[0], ...(ALIASES[comfy[0]] || [])].some((k) => listing[k]?.has(comfy.slice(1).join('/')));
    const where = modelsDir ? [top, ...(ALIASES[top] || [])].map((f) => path.join(modelsDir, f, ...rest, m.file)) : [];
    const found = where.find((p) => fs.existsSync(p));
    return { ...m, path: found || where[0] || null, present: listed || !!found };
  });
}

/**
 * Download to <dest>.part, then rename. A dropped connection resumes where it stopped
 * (HTTP Range, also across runs: the .part is kept) and is retried up to `tries` times.
 */
export async function download(m, dest, { tries = 30, fetchImpl = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {} } = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  for (let attempt = 1; ; attempt++) {
    const have = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0;
    try {
      const r = await fetchImpl(m.url, { redirect: 'follow', headers: have ? { Range: `bytes=${have}-` } : {} });
      if (have && r.status === 416) break; // nothing left to fetch
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
      const append = have > 0 && r.status === 206; // a 200 means the server sent the whole file again
      const total = Number(/\/(\d+)$/.exec(r.headers.get('content-range') || '')?.[1]) || (Number(r.headers.get('content-length')) || 0) + (append ? have : 0);
      await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(tmp, { flags: append ? 'a' : 'w' }));
      const got = fs.statSync(tmp).size;
      if (total && got < total) throw new Error(`stopped at ${Math.round(got / 1e6)} of ${Math.round(total / 1e6)} MB`);
      break;
    } catch (e) {
      if (attempt >= tries) throw e;
      log(`      ${e.message}: resuming (try ${attempt + 1} of ${tries})`);
      await wait(Math.min(60000, 2000 * 2 ** (attempt - 1)));
    }
  }
  if (m.rekey) { rekeySafetensors(tmp, `${tmp}.rekey`, m.rekey); fs.renameSync(`${tmp}.rekey`, tmp); }
  fs.renameSync(tmp, dest); // only a finished download gets the real name
}

/**
 * Rename the tensors of a .safetensors file: drop every `remove` text from each name and put
 * `prefix` in front (models.json "rekey"). For LoRAs saved with key names ComfyUI does not
 * read, e.g. DiffSynth's "transformer_blocks.0.attn.to_q.lora_A.default.weight" ->
 * "diffusion_model.transformer_blocks.0.attn.to_q.lora_A.weight". The tensor data is copied
 * as it is (offsets in the header count from the start of the data, so they stay right).
 */
export function rekeySafetensors(src, dest, { prefix = '', remove = '' } = {}) {
  const fd = fs.openSync(src, 'r');
  try {
    const len = Buffer.alloc(8);
    fs.readSync(fd, len, 0, 8, 0);
    const n = Number(len.readBigUInt64LE());
    const head = Buffer.alloc(n);
    fs.readSync(fd, head, 0, n, 8);
    const out = {};
    for (const [k, v] of Object.entries(JSON.parse(head.toString('utf8')))) {
      const name = k === '__metadata__' || k.startsWith(prefix) ? k : prefix + (remove ? k.split(remove).join('') : k);
      out[k === '__metadata__' ? k : name] = v;
    }
    let h = Buffer.from(JSON.stringify(out), 'utf8');
    h = Buffer.concat([h, Buffer.alloc((8 - (h.length % 8)) % 8, 0x20)]); // header padded with spaces to 8 bytes
    const lb = Buffer.alloc(8);
    lb.writeBigUInt64LE(BigInt(h.length));
    const w = fs.openSync(dest, 'w');
    try {
      fs.writeSync(w, lb); fs.writeSync(w, h);
      const size = fs.fstatSync(fd).size, buf = Buffer.alloc(1 << 24);
      for (let pos = 8 + n; pos < size;) { const r = fs.readSync(fd, buf, 0, buf.length, pos); fs.writeSync(w, buf, 0, r); pos += r; }
    } finally { fs.closeSync(w); }
  } finally { fs.closeSync(fd); }
}

function parseArgs(argv) {
  const o = { required: false, presets: [], download: false, json: false, modelsDir: null, comfy: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--required') o.required = true;
    else if (a === '--download') o.download = true;
    else if (a === '--json') o.json = true;
    else if (a === '--preset') o.presets.push(...String(argv[++i] || '').split(',').filter(Boolean));
    else if (a === '--models-dir') o.modelsDir = argv[++i];
    else if (a === '--comfy') o.comfy = argv[++i];
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`Unknown option ${a} (try --help)`);
  }
  return o;
}

async function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
  if (o.help) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n')); return; }
  let dir = o.modelsDir || defaultModelsDir();
  if (dir && !fs.existsSync(dir)) { if (o.modelsDir) { console.error(`Models folder not found: ${dir}`); process.exit(2); } dir = null; }
  const picked = pickModels(loadModels(), o);
  if (!picked.length) { console.error('No models match.'); process.exit(2); }
  const comfyUrl = o.comfy || process.env.COMFY_URL || 'http://127.0.0.1:8188';
  const listing = await comfyListing(comfyUrl, picked.map((m) => norm(m.comfy || m.folder).split('/')[0]).flatMap((k) => [k, ...(ALIASES[k] || [])]));
  if (!listing && !dir) { console.error(`ComfyUI is not running at ${comfyUrl} and no models folder was found. Start ComfyUI or pass --models-dir "<path to ComfyUI>\\models".`); process.exit(2); }
  let rows = checkModels(picked, dir, listing);
  if (o.download) {
    if (!dir) { console.error('--download needs the models folder: pass --models-dir.'); process.exit(2); }
    for (const m of rows.filter((x) => !x.present)) {
      if (m.gated) { if (!o.json) console.log(`SKIP  ${m.folder}/${m.file}: needs a Hugging Face sign-in, download it in the browser: ${m.url}`); continue; }
      if (!o.json) console.log(`GET   ${m.folder}/${m.file} ...`);
      try { await download(m, m.path, { log: o.json ? () => {} : console.log }); m.present = true; } catch (e) { m.error = e.message; if (!o.json) console.log(`FAIL  ${m.folder}/${m.file}: ${e.message}`); }
    }
  }
  const missing = rows.filter((m) => !m.present);
  const from = [listing ? `ComfyUI at ${comfyUrl}` : null, dir].filter(Boolean).join(' + ');
  if (o.json) {
    console.log(JSON.stringify({ checkedIn: from, checked: rows.length, missing: missing.map(({ file, folder, url, presets, required, gated, error }) => ({ file, folder, url, presets, required: !!required, gated: !!gated, error })) }, null, 1));
  } else {
    for (const m of rows) console.log(`${m.present ? 'OK   ' : 'MISS '} ${m.folder}/${m.file}${m.present ? '' : `\n      ${m.url}${m.note ? `\n      ${m.note}` : ''}`}`);
    console.log(`\n${rows.length - missing.length} of ${rows.length} present (checked ${from}).${missing.length ? ` ${missing.length} missing${o.download ? '' : ' (add --download to fetch them)'}.` : ''}`);
  }
  process.exit(missing.length ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
