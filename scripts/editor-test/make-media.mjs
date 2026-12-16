// Step 0 of the video editor: preview copies of a few real videos for the tablet
// playback test. Writes to data/editor-test/ (git-ignored); originals are only read.
//   node scripts/editor-test/make-media.mjs <ComfyUI output folder>
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'data', 'editor-test');
const src = process.argv[2];
if (!src) throw new Error('give the ComfyUI output folder');
fs.mkdirSync(OUT, { recursive: true });

// Every copy starts with PAD seconds of the first frame (silent), so a player can
// be started just before the cut and be moving when it is shown.
const PAD = 0.5;
// [file, in point in the source, length used]
const CLIPS = [
  ['ltx25_t2v_00011_.mp4', 0, 4],
  ['ltx25_t2v_00021_.mp4', 2, 3.5],
  ['ltx25_t2v_00025_.mp4', 0, 4],
  ['wan22_14b_i2v_00002_.mp4', 0, 3],
  ['ltx25_t2v_00006_.mp4', 3, 4],
  ['ltx25_t2v_00003_.mp4', 0, 3],
  ['ltx25_t2v_00026_.mp4', 4, 4],
  ['ltx25_t2v_00019_.mp4', 1, 3.5],
];
const MUSIC = 'ace_step15_00013.mp3';

const ff = (...a) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a], { stdio: ['ignore', 'inherit', 'inherit'] });
const probe = (f) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,avg_frame_rate', '-of', 'json', f]));

const clips = CLIPS.map(([name, inAt, len], i) => {
  const file = path.join(src, 'concept-app', name);
  const info = probe(file);
  const video = info.streams.find((s) => s.codec_type === 'video');
  const hasAudio = info.streams.some((s) => s.codec_type === 'audio');
  const [n, d] = video.avg_frame_rate.split('/').map(Number);
  const fps = n / d;
  const duration = Number(info.format.duration);
  // Fit inside 1280x720 without enlarging, even sizes.
  const vf = `fps=${fps},scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,tpad=start_duration=${PAD}:start_mode=clone,format=yuv420p`;
  const audioIn = hasAudio ? [] : ['-f', 'lavfi', '-t', String(duration + PAD), '-i', 'anullsrc=r=48000:cl=stereo'];
  const audioOut = hasAudio ? ['-map', '0:a:0', '-af', `adelay=${PAD * 1000}:all=1,apad`] : ['-map', '1:a:0'];
  const encode = (out, gop, rate) => ff('-i', file, ...audioIn, '-map', '0:v:0', ...audioOut, '-vf', vf,
    // NVENC cannot make every-frame keyframes (gop 1), so that kind is made on the processor.
    ...(gop > 1 ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-forced-idr', '1'] : ['-c:v', 'libx264', '-preset', 'veryfast']), '-profile:v', 'high', '-b:v', rate, '-maxrate', rate, '-bufsize', rate,
    '-g', String(gop), '-bf', '0', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '128k',
    '-t', String(duration + PAD), '-movflags', '+faststart', path.join(OUT, out));
  encode(`c${i}-half.mp4`, Math.max(1, Math.round(fps / 2)), '4M');
  encode(`c${i}-all.mp4`, 1, '12M');
  const frames = Math.ceil((duration + PAD) * 2);
  ff('-i', path.join(OUT, `c${i}-half.mp4`), '-vf', `fps=2:round=up,scale=160:90:force_original_aspect_ratio=increase,crop=160:90,tile=${frames}x1`, '-frames:v', '1', '-q:v', '5', path.join(OUT, `c${i}-strip.jpg`));
  const size = (f) => fs.statSync(path.join(OUT, f)).size;
  console.log(name, `${fps} fps`, 'half', size(`c${i}-half.mp4`), 'all', size(`c${i}-all.mp4`));
  return { name, fps, in: inAt + PAD, len: Math.min(len, duration - inAt), half: `c${i}-half.mp4`, all: `c${i}-all.mp4`, strip: `c${i}-strip.jpg`, frames };
});

ff('-i', path.join(src, 'concept-app', MUSIC), '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-movflags', '+faststart', path.join(OUT, 'music.m4a'));
fs.writeFileSync(path.join(OUT, 'clips.json'), JSON.stringify({ pad: PAD, music: 'music.m4a', clips }, null, 1));
console.log('done', OUT);
