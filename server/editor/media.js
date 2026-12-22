// media.js - what the editor plays and draws, made by ffmpeg from a result and
// cached on the PC (data/editor/media, never on Drive):
//   video  proxy.mp4  720p H.264, a picture every 0.5 s can be jumped to (keyframes),
//                     no B-frames, constant frame rate, AAC 48 kHz; starts with 0.5 s
//                     of the first picture (the player's pre-roll)
//          strip.jpg  the filmstrip on the timeline
//   audio  audio.m4a  + peaks in info.json (the waveform)
//   image  image.jpg, or image.png when it has see-through parts
// A source is { h: History id, name: file name }: never a path from the client.
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileKind } from '../../app/js/lib/outputs.js';
import { PAD } from '../../app/js/lib/edit-model.js';
import { localPath, driveCopyOf } from '../vanished.js';
import { posterKey } from '../posters.js';

export const STRIP_W = 160, STRIP_H = 90, STRIP_MAX = 240, PEAKS_PER_S = 20;
const FILES = { 'proxy.mp4': 1, 'strip.jpg': 1, 'audio.m4a': 1, 'image.jpg': 1, 'image.png': 1 };

/** ffmpeg filters that lay a picture over black: the colour under see-through parts never shows. */
export const OVER_BLACK = 'format=rgba,premultiply=inplace=1,format=rgb24';
/** The same for a picture that stays see-through: scaled without the hidden colour leaking into the edges. */
export const scaleAlpha = (scale) => `format=rgba,premultiply=inplace=1,${scale},format=rgba,unpremultiply=inplace=1`;
/** Does a picture have see-through parts? (An alpha channel that is solid everywhere does not count.) */
export async function seeThrough(ffmpeg, file) {
  if (!/\.(png|webp)$/i.test(file)) return false;
  // the alpha as brightness, solid = 235 (TV range)
  const out = await run(ffmpeg, ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', 'format=rgba,alphaextract,format=gray,scale=out_range=tv,format=yuv420p,signalstats,metadata=mode=print:key=lavfi.signalstats.YMIN:file=-', '-f', 'null', '-'], 60e3);
  const min = Number(/YMIN=(\d+)/.exec(out)?.[1] ?? 235);
  return min < 230;
}
const UNREADABLE = 'The PC cannot read this file. It may be damaged or of a kind the editor cannot use.';
/** An error whose text is for the user (others hold command lines and paths: only for the log). */
const friendly = (message) => Object.assign(new Error(message), { friendly: true });

export const run = (cmd, args, timeout = 15 * 60e3) => new Promise((resolve, reject) => execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 8 << 20 }, (e, out, se) => (e ? reject(Object.assign(e, { stderr: String(se || '') })) : resolve(String(out)))));
export const probeOf = (ffmpeg) => (/ffmpeg(\.exe)?$/i.test(ffmpeg) ? ffmpeg.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace('ffmpeg', 'ffprobe')) : 'ffprobe');

/** Try the graphics card's H.264 encoder, else the processor's. gop = frames between keyframes. */
export async function encodeH264(ffmpeg, before, after, { gop, bitrate, runner = run, state = encodeH264 }) {
  const common = ['-g', String(gop), '-bf', '0', '-pix_fmt', 'yuv420p'];
  if (state.nvenc !== false) {
    try {
      await runner(ffmpeg, [...before, '-c:v', 'h264_nvenc', '-preset', 'p5', '-b:v', bitrate, '-forced-idr', '1', ...common, ...after]);
      return;
    } catch (e) { if (/nvenc|No capable devices|Unknown encoder|Unrecognized option|CUDA/i.test(e.stderr || '')) state.nvenc = false; else throw e; }
  }
  await runner(ffmpeg, [...before, '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', bitrate, '-sc_threshold', '0', ...common, ...after]);
}

export async function probe(ffprobe, file) {
  const out = JSON.parse(await run(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,avg_frame_rate,duration,color_space:format=duration', '-of', 'json', file], 60e3));
  const v = out.streams?.find((s) => s.codec_type === 'video'), a = out.streams?.find((s) => s.codec_type === 'audio');
  const [n, d] = String(v?.avg_frame_rate || '0/1').split('/').map(Number);
  // Players read a video that names no colour matrix by its size: BT.601 under 720 lines, BT.709 from there. ComfyUI's have no name.
  const named = v?.color_space && v.color_space !== 'unknown' ? v.color_space : '';
  const small = !named && v?.height > 0 && v.height < 720;
  return { dur: Number(out.format?.duration) || Number(v?.duration) || 0, w: v?.width || 0, h: v?.height || 0, fps: d ? n / d : 0, audio: !!a, video: !!v, matrix: named || (small ? 'smpte170m' : ''), guessed: small };
}

/** Loudest sample in every 1/20 s, 0..100. */
function peaksOf(ffmpeg, file) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ['-v', 'error', '-i', file, '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], { windowsHide: true });
    const per = 8000 / PEAKS_PER_S, out = [];
    let max = 0, n = 0, odd = null;
    p.stdout.on('data', (b) => {
      if (odd) b = Buffer.concat([odd, b]);
      for (let i = 0; i + 1 < b.length; i += 2) {
        const v = Math.abs(b.readInt16LE(i));
        if (v > max) max = v;
        if (++n === per) { out.push(Math.round((max / 32768) * 100)); max = 0; n = 0; }
      }
      odd = b.length % 2 ? b.subarray(b.length - 1) : null;
    });
    p.on('error', reject);
    p.on('close', (code) => (code ? reject(new Error('could not read the sound')) : resolve(out)));
  });
}

export function createEditorMedia({ dataDir, ffmpeg = 'ffmpeg', history, filer, outputDirOf, log = () => {} }) {
  const root = path.join(dataDir, 'editor', 'media');
  const ffprobe = probeOf(ffmpeg);
  const jobs = new Map(); // key -> Promise
  const failed = new Map(); // key -> message
  const refs = new Map(); // Batch 43: key -> the result file it was made from (Kid mode checks it before serving a copy)
  let chain = Promise.resolve(); // one copy made at a time: the card may be busy generating

  const exists = (p) => { try { return fs.statSync(p).size > 0; } catch { return false; } };

  /** The file behind { h, name }: { ref, src, key, kind } or null. */
  async function source(s) {
    const e = s && history.get(s.h);
    if (!e) return null;
    const ref = [...(e.files || []), ...(e.images || [])].find((f) => f && f.filename === s.name && (f.type || 'output') === 'output');
    if (!ref) return null;
    const out = await outputDirOf().catch(() => null);
    for (const get of [() => localPath(out, ref), () => driveCopyOf(history, filer, ref)]) {
      const src = get();
      if (!src) continue;
      let st; try { st = fs.statSync(src); } catch { continue; }
      if (!st.isFile()) continue;
      const k = fileKind(ref);
      const kind = k === 'video' && !/\.gif$/i.test(ref.filename) ? 'video' : k === 'audio' ? 'audio' : /\.(png|jpe?g|webp|bmp)$/i.test(ref.filename) ? 'image' : null;
      if (!kind) return null;
      const plain = posterKey(ref, st.mtimeMs);
      // v3: pictures keep their see-through parts. v2 videos: small ones without a colour tag are read as players do; a HD one made before that is right as it is
      const key = plain + (kind === 'image' ? 'v3' : kind === 'video' && !(readInfo(plain)?.height >= 720) ? 'v2' : '');
      refs.set(key, ref); if (refs.size > 5000) refs.delete(refs.keys().next().value);
      return { ref, src, kind, key };
    }
    return null;
  }

  const infoFile = (key) => path.join(root, key, 'info.json');
  const readInfo = (key) => { try { return JSON.parse(fs.readFileSync(infoFile(key), 'utf8')); } catch { return null; } };

  async function make({ src, kind, key }) {
    const dir = path.join(root, key);
    fs.mkdirSync(dir, { recursive: true });
    const p = (n) => path.join(dir, n);
    const tmp = (n) => path.join(dir, `tmp-${n}`);
    const done = (n) => fs.renameSync(tmp(n), p(n));
    const meta = await probe(ffprobe, src);
    const info = { kind, width: meta.w, height: meta.h, dur: Math.round(meta.dur * 1000) / 1000 };
    if (kind === 'image') {
      for (const old of ['', 'v2']) fs.rmSync(path.join(root, key.replace(/v3$/, old)), { recursive: true, force: true }); // the copies from before v3
      const scale = 'scale=1280:1280:force_original_aspect_ratio=decrease:force_divisible_by=2';
      info.alpha = await seeThrough(ffmpeg, src);
      const name = info.alpha ? 'image.png' : 'image.jpg';
      await run(ffmpeg, ['-v', 'error', '-y', '-i', src, '-vf', info.alpha ? scaleAlpha(scale) : `${OVER_BLACK},${scale}`, '-frames:v', '1', ...(info.alpha ? [] : ['-q:v', '3']), tmp(name)]);
      done(name);
      info.dur = 0;
    } else if (kind === 'audio') {
      if (!meta.audio || !meta.dur) throw friendly('This file has no sound.');
      await run(ffmpeg, ['-v', 'error', '-y', '-i', src, '-vn', '-c:a', 'aac', '-ar', '48000', '-b:a', '160k', '-movflags', '+faststart', tmp('audio.m4a')]);
      done('audio.m4a');
      info.peaks = await peaksOf(ffmpeg, src);
    } else {
      if (!meta.video || !meta.dur) throw friendly('This file has no picture.');
      if (/v2$/.test(key)) fs.rmSync(path.join(root, key.replace(/v2$/, '')), { recursive: true, force: true }); // the copy from before v2
      const guess = meta.guessed ? ':in_color_matrix=bt601:in_range=tv:out_color_matrix=bt709:out_range=tv' : '';
      const fps = Math.round(Math.min(30, meta.fps || 30) * 1000) / 1000;
      const vf = `scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2${guess},fps=${fps},tpad=start_duration=${PAD}:start_mode=clone,format=yuv420p`;
      const audio = meta.audio ? ['-af', `adelay=${PAD * 1000}:all=1,apad`, '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '128k', '-shortest'] : ['-an'];
      await encodeH264(ffmpeg, ['-v', 'error', '-y', '-i', src, '-map', '0:v:0', ...(meta.audio ? ['-map', '0:a:0'] : []), '-vf', vf], [...audio, ...(guess ? ['-colorspace', 'bt709'] : []), '-t', String(meta.dur + PAD), '-movflags', '+faststart', tmp('proxy.mp4')], { gop: Math.max(1, Math.round(fps / 2)), bitrate: '4M' });
      done('proxy.mp4');
      const rate = Math.min(2, STRIP_MAX / meta.dur);
      const frames = Math.max(1, Math.ceil(meta.dur * rate));
      await run(ffmpeg, ['-v', 'error', '-y', '-i', src, '-vf', `fps=${rate},scale=${STRIP_W}:${STRIP_H}:force_original_aspect_ratio=increase${meta.guessed ? ':in_color_matrix=bt601:in_range=tv' : ''},crop=${STRIP_W}:${STRIP_H},tile=${frames}x1`, '-frames:v', '1', '-q:v', '5', tmp('strip.jpg')]);
      done('strip.jpg');
      Object.assign(info, { fps, audio: meta.audio, strip: { rate, frames } });
    }
    fs.writeFileSync(infoFile(key), JSON.stringify(info));
    return info;
  }

  function start(s) {
    let j = jobs.get(s.key);
    if (j) return j;
    failed.delete(s.key);
    j = chain.then(() => readInfo(s.key) || make(s));
    chain = j.catch(() => {});
    jobs.set(s.key, j);
    j.catch((e) => { failed.set(s.key, e.friendly ? e.message : e.code === 'ENOENT' ? 'ffmpeg is not installed on the PC, and the editor needs it.' : UNREADABLE); log(`editor: ${s.ref.filename}: ${e.message} ${(e.stderr || '').slice(-400)}`); }).finally(() => jobs.delete(s.key));
    return j;
  }

  return {
    source,
    /** Where each item stands; anything not made yet is queued. retry: try failed ones again. */
    async status(items, { retry = false } = {}) {
      return Promise.all(items.map(async (it) => {
        const base = { h: it.h, name: it.name };
        const s = await source(it);
        if (!s) return { ...base, status: 'missing' };
        const info = readInfo(s.key);
        if (info) return { ...base, ...info, key: s.key, status: 'ready' };
        if (failed.has(s.key) && !retry) return { ...base, kind: s.kind, key: s.key, status: 'error', error: failed.get(s.key) };
        start(s).catch(() => {});
        return { ...base, kind: s.kind, key: s.key, status: 'working' };
      }));
    },
    /** Wait for an item's copies (export). */
    async ready(it) {
      const s = await source(it);
      if (!s) return null;
      return { ...s, info: readInfo(s.key) || (await start(s)) };
    },
    /** Batch 43: the result a copy was made from (known once its item was asked for since the start), or null. */
    refOf: (key) => refs.get(key) || null,
    /** Path of a cached file, or null. */
    file(key, name) {
      if (!/^[a-f0-9]{20}-[a-z0-9]+$/.test(key) || !FILES[name]) return null;
      const p = path.join(root, key, name);
      return exists(p) ? p : null;
    },
    idle: () => chain,
  };
}
