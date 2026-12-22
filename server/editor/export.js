// export.js - makes the finished video from an edit, in two steps:
//   1. every clip on its own, at the chosen size, 30 fps, 48 kHz stereo (cached,
//      so a second export only redoes the clips that changed);
//   2. those laid over black at their own times, with the picture fades and
//      transitions, the titles (pictures drawn by the app) and the music.
// The result goes into ComfyUI's output folder (<app folder>/edits/) and History,
// so it shows in Files and is filed to the project's Video folder like any result.
// One export at a time. Cancel stops ffmpeg.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { sanitize, layout, transAfter, prevOnTrack, frameSize, heard } from '../../app/js/lib/edit-model.js';
import { probeOf, probe, seeThrough, scaleAlpha, OVER_BLACK } from './media.js';

const FPS = 30;
const SEGMENT_V = 3; // part of a clip copy's cache key: raise it when segmentArgs makes them differently
// Players read a HD file without colour tags as BT.709, so everything is made that way and says so.
const BT709 = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];
const err = (status, message) => Object.assign(new Error(message), { status });
const f3 = (x) => Number(x).toFixed(3);

/** ffmpeg arguments for one clip's uniform copy (exported for the tests). meta.alpha: a picture with see-through parts keeps them (a .mov). */
export function segmentArgs(clip, src, meta, [W, H], out, nvenc) {
  if (meta.alpha) return alphaArgs(clip, src, [W, H], out);
  const image = clip.kind === 'image';
  const len = f3(clip.len);
  // A video that says it is of another kind (BT.601, BT.2020, RGB) is converted; so is a small one that says nothing (probe: players read it as BT.601).
  const guess = meta.guessed ? ':in_color_matrix=bt601:in_range=tv' : '';
  const convert = image || (meta.matrix && meta.matrix !== 'bt709');
  const fit = [`scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2${guess}:out_range=tv${convert ? ':out_color_matrix=bt709' : ''}`, 'format=yuv420p', `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black`, 'setsar=1'];
  // A picture is read and scaled once and that one frame repeated; a video's last frame is held while its sound goes on.
  const vf = (image ? [OVER_BLACK, ...fit, 'loop=loop=-1:size=1:start=0', `fps=${FPS}`, `setpts=N/${FPS}/TB`, `trim=duration=${len}`]
    : [...fit, `fps=${FPS}`, `tpad=stop_mode=clone:stop_duration=${len}`]).join(',');
  const fades = [clip.fi > 0 ? `afade=t=in:d=${f3(Math.min(clip.fi, clip.len))}` : null, clip.fo > 0 ? `afade=t=out:st=${f3(Math.max(0, clip.len - clip.fo))}:d=${f3(Math.min(clip.fo, clip.len))}` : null].filter(Boolean);
  const sound = !image && meta.audio && clip.vol > 0;
  const af = [...(sound ? [`volume=${f3(clip.vol)}`, ...fades] : []), 'apad'].join(',');
  return ['-v', 'error', '-y',
    ...(image ? [] : ['-ss', f3(clip.in), '-t', f3(clip.len + 0.5)]), '-i', src,
    ...(sound ? [] : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo']),
    '-map', '0:v:0', '-map', sound ? '0:a:0' : '1:a:0', '-vf', vf, '-af', af, '-r', String(FPS), '-t', len,
    ...(nvenc ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '18', '-b:v', '0'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17']),
    '-pix_fmt', 'yuv420p', ...BT709, '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '256k', '-movflags', '+faststart', out];
}

/** A see-through picture's copy: lossless with alpha. One picture repeated takes next to no room. */
function alphaArgs(clip, src, [W, H], out) {
  const len = f3(clip.len);
  const vf = [scaleAlpha(`scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2`), `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black@0`, 'setsar=1', 'format=argb',
    'loop=loop=-1:size=1:start=0', `fps=${FPS}`, `setpts=N/${FPS}/TB`, `trim=duration=${len}`].join(',');
  return ['-v', 'error', '-y', '-i', src, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-map', '0:v:0', '-map', '1:a:0', '-vf', vf, '-r', String(FPS), '-t', len,
    '-c:v', 'qtrle', '-c:a', 'pcm_s16le', out];
}

/**
 * ffmpeg arguments for the join (exported for the tests). segments: paths in the
 * order of doc.video (bottom track first, then by time), which is also the order
 * they are drawn: each over black at its own time, so gaps are black and an upper
 * track covers the lower ones. titles: [{ file, start, len }] full-frame
 * transparent PNGs; music: [{ file, start, in, len, vol, fi, fo }].
 */
export function joinGraph(doc, segments, titles, music) {
  const { total } = layout(doc), [W, H] = frameSize(doc);
  const inputs = [], graph = [`color=c=black:s=${W}x${H}:r=${FPS}:d=${f3(total)},format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv[base]`, `anullsrc=r=48000:cl=stereo,atrim=0:${f3(total)}[silence]`];
  for (const s of segments) inputs.push('-i', s);
  let v = 'base';
  const mix = [];
  doc.video.forEach((c, i) => {
    const before = prevOnTrack(doc.video, c);
    const tIn = before && transAfter(doc.video, doc.video.indexOf(before)), tOut = transAfter(doc.video, i);
    const fade = (name, type, st, d, alpha) => (d > 0 ? `${name}=t=${type}:st=${f3(st)}:d=${f3(d)}${alpha ? ':alpha=1' : ''}` : null);
    const shape = (name, alpha) => [
      fade(name, 'in', 0, Math.min(c.fi, c.len), alpha), fade(name, 'out', Math.max(0, c.len - c.fo), Math.min(c.fo, c.len), alpha),
      tIn ? (tIn.type === 'black' ? fade(name, 'in', tIn.d / 2, tIn.d / 2, alpha) : fade(name, 'in', 0, tIn.d, alpha)) : null,
      tOut && tOut.type === 'black' ? fade(name, 'out', c.len - tOut.d, tOut.d / 2, alpha) : null,
    ].filter(Boolean);
    // a see-through copy is RGB: to the video's own colours first
    const rgb = /\.mov$/.test(segments[i]) ? ['scale=out_color_matrix=bt709:out_range=tv'] : [];
    graph.push(`[${i}:v]${[...rgb, 'format=yuva420p', `trim=0:${f3(c.len)}`, 'setpts=PTS-STARTPTS', ...shape('fade', true), `setpts=PTS+${f3(c.start)}/TB`].join(',')}[v${i}]`);
    graph.push(`[${v}][v${i}]overlay=eof_action=pass:enable='gte(t,${f3(c.start)})*lt(t,${f3(c.start + c.len)})'[o${i}]`);
    v = `o${i}`;
    // the sound: the clip's own fades are already in its copy
    const sound = [`atrim=0:${f3(c.len)}`, 'asetpts=PTS-STARTPTS',
      tIn ? (tIn.type === 'black' ? fade('afade', 'in', tIn.d / 2, tIn.d / 2) : fade('afade', 'in', 0, tIn.d)) : null,
      tOut ? fade('afade', 'out', c.len - tOut.d, tOut.type === 'black' ? tOut.d / 2 : tOut.d) : null,
      `adelay=${Math.round(c.start * 1000)}:all=1`].filter(Boolean);
    graph.push(`[${i}:a]${sound.join(',')}[a${i}]`);
    mix.push(`[a${i}]`);
  });
  let n = segments.length;
  for (const [i, t] of titles.entries()) {
    inputs.push('-i', t.file);
    graph.push(`[${v}][${n}:v]overlay=0:0:enable='between(t,${f3(t.start)},${f3(t.start + t.len)})'[t${i}]`);
    v = `t${i}`; n++;
  }
  for (const [i, m] of music.entries()) {
    const { len, fi, fo } = heard(m, total);
    inputs.push('-ss', f3(m.in), '-t', f3(len), '-i', m.file);
    const f = [`aresample=48000`, `aformat=channel_layouts=stereo`, `volume=${f3(m.vol)}`,
      ...(fi > 0 ? [`afade=t=in:d=${f3(fi)}`] : []),
      ...(fo > 0 ? [`afade=t=out:st=${f3(len - fo)}:d=${f3(fo)}`] : []),
      `adelay=${Math.round(m.start * 1000)}:all=1`];
    graph.push(`[${n}:a]${f.join(',')}[m${i}]`);
    mix.push(`[m${i}]`); n++;
  }
  graph.push(`[silence]${mix.join('')}amix=inputs=${mix.length + 1}:duration=first:normalize=0,alimiter=limit=0.97[aout]`);
  graph.push(`[${v}]format=yuv420p[vout]`);
  return { inputs, graph: graph.join(';'), total };
}

/**
 * ffmpeg arguments for the join. With `script` (a file path) the filter graph is read
 * from that file (written by the caller from joinGraph()): about 590 characters per clip
 * would otherwise overrun the command line limit (32,767 on Windows) at about 90 clips.
 * Without it the graph is inline (the tests).
 */
export function joinArgs(doc, segments, titles, music, out, nvenc, script = null, ffMajor = 7) {
  const { inputs, graph, total } = joinGraph(doc, segments, titles, music);
  return ['-v', 'error', '-y', ...inputs, ...(script ? [scriptFlag(ffMajor), script] : ['-filter_complex', graph]), '-map', '[vout]', '-map', '[aout]', '-t', f3(total),
    ...(nvenc ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '21', '-b:v', '0'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19']),
    '-pix_fmt', 'yuv420p', ...BT709, '-c:a', 'aac', '-ar', '48000', '-b:a', '192k', '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', out];
}

/** How a graph file is passed: -/filter_complex on ffmpeg 7+ (-filter_complex_script is gone in 8+), the old option before 7. */
export function scriptFlag(major) { return Number(major) > 0 && Number(major) < 7 ? '-filter_complex_script' : '-/filter_complex'; }

/** ffmpeg's major version from `ffmpeg -version` (null when unknown: treated as current). */
export function ffmpegMajor(text) { const m = /ffmpeg version n?(\d+)\./.exec(String(text || '')); return m ? Number(m[1]) : null; }

export function createExporter({ dataDir, ffmpeg = 'ffmpeg', media, store, history, filer, projects, outputDirOf, outputSubfolder = 'concept-app', log = () => {} }) {
  const cache = path.join(dataDir, 'editor', 'segments');
  const work = path.join(dataDir, 'editor', 'export');
  const ffprobe = probeOf(ffmpeg);
  let job = null, child = null, nvenc = true;
  let major; // ffmpeg's major version, read once
  function ffMajor() {
    if (major !== undefined) return Promise.resolve(major);
    return new Promise((resolve) => {
      let out = '';
      try {
        const c = spawn(ffmpeg, ['-version'], { windowsHide: true });
        c.stdout.on('data', (d) => { out += d; });
        c.on('error', () => resolve((major = null)));
        c.on('close', () => resolve((major = ffmpegMajor(out))));
      } catch { resolve((major = null)); }
    });
  }

  /** Run ffmpeg for job j; onTime(seconds done); cwd: where relative file names start. */
  function ff(j, args, onTime, cwd) {
    return new Promise((resolve, reject) => {
      if (j.cancelled) return reject(err(499, 'Cancelled'));
      const c = (child = spawn(ffmpeg, args, { windowsHide: true, cwd }));
      let tail = '';
      c.stderr.on('data', (d) => { tail = (tail + d).slice(-3000); });
      c.stdout.on('data', (d) => { const m = [...String(d).matchAll(/out_time_us=(\d+)/g)].at(-1); if (m) onTime?.(Number(m[1]) / 1e6); });
      c.on('error', reject);
      c.on('close', (code) => { if (child === c) child = null; if (j.cancelled) reject(err(499, 'Cancelled')); else if (code) reject(Object.assign(new Error('ffmpeg failed'), { stderr: tail })); else resolve(); });
    });
  }
  /** make(nvenc) -> args; falls back to the processor's encoder when the card's fails. */
  async function encode(j, make, onTime, cwd) {
    if (nvenc) {
      try { return await ff(j, make(true), onTime, cwd); } catch (e) { if (!/nvenc|No capable devices|Unknown encoder|Unrecognized option|CUDA/i.test(e.stderr || '')) throw e; nvenc = false; }
    }
    return ff(j, make(false), onTime, cwd);
  }

  /** Each job has a folder of its own, so a cancelled job cleaning up never touches a new one's files. */
  async function render(job, doc, titles, jobWork) {
    const size = frameSize(doc), { total } = layout(doc);
    fs.mkdirSync(cache, { recursive: true });
    fs.mkdirSync(jobWork, { recursive: true });
    const segments = [];
    for (const [i, c] of doc.video.entries()) {
      job.step = `Preparing clip ${i + 1} of ${doc.video.length}`;
      const s = await media.source(c.src);
      if (!s) throw err(409, `Clip ${i + 1} is missing: its file is gone from the PC. Delete it from the timeline and export again.`);
      const key = crypto.createHash('sha1').update(JSON.stringify([SEGMENT_V, s.key, c.kind, c.in, c.len, c.vol, c.fi, c.fo, size])).digest('hex');
      const alpha = c.kind === 'image' && await seeThrough(ffmpeg, s.src).catch(() => false);
      const ext = alpha ? 'mov' : 'mp4';
      const out = path.join(cache, `${key}.${ext}`);
      if (!fs.existsSync(out)) {
        const tmp = path.join(cache, `${key}.tmp.${ext}`);
        try {
          const meta = { ...await probe(ffprobe, s.src), alpha };
          await encode(job, (nv) => segmentArgs(c, s.src, meta, size, tmp, nv));
        } catch (e) {
          fs.rmSync(tmp, { force: true });
          // no ffmpeg, or a full disk: not this file's fault
          if (job.cancelled || e.code === 'ENOENT' || /No space left/i.test(e.stderr || '')) throw e;
          throw Object.assign(err(422, `"${c.src.name}" could not be read. Take it out or replace it.`), { stderr: e.stderr });
        }
        fs.renameSync(tmp, out);
      } else fs.utimesSync(out, new Date(), new Date());
      segments.push(path.basename(out)); // joined from the cache folder: short names keep the command line short
      job.progress = 0.6 * ((i + 1) / doc.video.length);
    }
    job.step = 'Joining';
    const overlays = [];
    for (const [i, t] of doc.text.entries()) {
      const png = titles.get(t.id);
      if (!png || t.start >= total) continue;
      const file = path.join(jobWork, `title-${i}.png`);
      fs.writeFileSync(file, png);
      overlays.push({ file, start: t.start, len: t.len });
    }
    const music = [];
    for (const m of doc.music) {
      if (m.start >= total) continue;
      const s = await media.source(m.src);
      if (!s) throw err(409, 'A music file is gone from the PC. Delete it from the timeline and export again.');
      music.push({ ...m, file: s.src });
    }
    const out = await outputDirOf();
    if (!out) throw err(409, 'ComfyUI output folder is unknown, so the video cannot be saved. Start ComfyUI and try again.');
    const sub = `${outputSubfolder}/edits`;
    const dir = path.join(out, ...sub.split('/'));
    fs.mkdirSync(dir, { recursive: true });
    const base = (doc.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim() || 'edit').slice(0, 60).replace(/\.+$/, '');
    let n = 1, filename;
    do filename = `${base}_${String(n++).padStart(5, '0')}.mp4`; while (fs.existsSync(path.join(dir, filename)));
    const tmp = path.join(jobWork, 'out.mp4');
    const script = path.join(jobWork, 'graph.txt');
    fs.writeFileSync(script, joinGraph(doc, segments, overlays, music).graph);
    const fm = await ffMajor();
    await encode(job, (nv) => joinArgs(doc, segments, overlays, music, tmp, nv, script, fm ?? 7), (s) => { job.progress = 0.6 + 0.4 * Math.min(1, s / Math.max(0.1, total)); }, cache);
    try { fs.renameSync(tmp, path.join(dir, filename)); } catch (e) { if (e.code !== 'EXDEV') throw e; fs.copyFileSync(tmp, path.join(dir, filename)); fs.rmSync(tmp); }
    const file = { filename, subfolder: sub, type: 'output' };
    const project = doc.project && projects.get(doc.project) ? doc.project : null;
    if (project) await projects.touch(project);
    const entry = await history.add({ workflow: 'editor', prompt: doc.name, action: 'edit', project, folder: project ? doc.folder : '', width: size[0], height: size[1], files: [file], status: 'done' });
    filer.kick();
    await store.markExported(doc.id).catch(() => {});
    return { file, historyId: entry.id, seconds: total };
  }

  /** Segments not used for two weeks go. */
  function prune() {
    let names; try { names = fs.readdirSync(cache); } catch { return; }
    for (const n of names) { const p = path.join(cache, n); try { if (Date.now() - fs.statSync(p).mtimeMs > 14 * 864e5) fs.rmSync(p); } catch {} }
  }

  const view = () => (job ? { id: job.id, edit: job.edit, name: job.name, state: job.state, step: job.step, progress: Math.round(job.progress * 1000) / 1000, error: job.error, result: job.result } : { state: 'idle' });

  return {
    status: view,
    /** input: the edit as it is on screen; titles: [{ id, png: base64 }]. */
    start(input, titlePngs = []) {
      if (job?.state === 'running') throw err(409, `"${job.name}" is still exporting. Wait for it or cancel it.`);
      const doc = sanitize(input);
      if (!doc.video.length) throw err(400, 'Add a clip before exporting.');
      const titles = new Map((Array.isArray(titlePngs) ? titlePngs : []).filter((t) => typeof t?.png === 'string').map((t) => [t.id, Buffer.from(t.png.replace(/^data:image\/png;base64,/, ''), 'base64')]));
      const mine = (job = { id: crypto.randomUUID().slice(0, 8), edit: doc.id, name: doc.name, state: 'running', step: 'Starting', progress: 0, error: '', result: null, cancelled: false });
      const jobWork = path.join(work, mine.id);
      mine.done = render(mine, doc, titles, jobWork).then((r) => { mine.state = 'done'; mine.progress = 1; mine.step = 'Done'; mine.result = r; })
        .catch((e) => { mine.state = mine.cancelled ? 'cancelled' : 'error'; mine.error = mine.cancelled ? '' : e.status ? e.message : e.code === 'ENAMETOOLONG' ? 'This edit has too many clips for one export. Split it into two edits.' : 'The video could not be made. The PC log has the details.'; if (!mine.cancelled) log(`editor export: ${e.message} ${(e.stderr || '').slice(-1500)}`); })
        .finally(() => { try { fs.rmSync(jobWork, { recursive: true, force: true }); } catch {} prune(); });
      return view();
    },
    cancel() {
      if (job?.state === 'running') { job.cancelled = true; child?.kill(); }
      return view();
    },
    idle: () => job?.done || Promise.resolve(),
  };
}
