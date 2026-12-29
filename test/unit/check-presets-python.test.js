// Check of the presets: the add-on's Python nodes, run for real where numpy / scipy / torch are installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './helpers.js';

const PY = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const has = (mods) => spawnSync(PY, ['-c', `import ${mods}`], { encoding: 'utf8' }).status === 0;
const noNumpy = !has('numpy, scipy') && 'numpy / scipy not installed';
const noTorch = (noNumpy || !has('torch, torchaudio')) && 'torch not installed';
const ADDON = path.join(ROOT, 'comfyui/ComfyUI-AIWorkflowMenu');
function py(code, { torch = false } = {}) {
  const head = `
import sys, types, json, importlib, math
import numpy as np
sys.dont_write_bytecode = True
${torch ? 'import torch' : "sys.modules.setdefault('torch', types.ModuleType('torch'))"}
sys.path.insert(0, sys.argv[1])
`;
  const r = spawnSync(PY, ['-I', '-c', head + code, ADDON], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').at(-1));
}

test('times: seconds and minutes typed with letters are read; what cannot be read is an error', { skip: noNumpy }, () => {
  const o = py(`
import audio_tools as a
def t(s):
    try: return a.parse_times(s)
    except ValueError as e: return str(e)
print(json.dumps([t(s) for s in ['1:23.4, 2:05; 95', '42.5s', '1m23', '1m23.4s', '2m', '1:23.4s', '', None, '0:12 and 0:24', '12..5', 'the start', '1:2x']]))`);
  assert.deepEqual(o.slice(0, 9), [[83.4, 95, 125], [42.5], [83], [83.4], [120], [83.4], [], [], [12, 24]]);
  for (const e of o.slice(9)) assert.match(e, /^Could not read the times/);
});

test('Change Key / Tempo: a loud track is turned down, not cut flat; a quiet one keeps its level', { skip: noTorch }, () => {
  const o = py(`
import audio_tools as a
sr = 44100; t = np.arange(sr * 3) / sr
rng = np.random.default_rng(1)
x = sum(np.sin(2 * np.pi * f * t + p) for f, p in zip([110, 220, 331, 554, 987, 1760, 3520], rng.uniform(0, 6, 7))) + rng.normal(0, .3, t.size)
x = np.clip(x * 0.6, -0.97, 0.97)[None].astype(np.float32)
loud = a.pitch_tempo(np.repeat(x, 2, 0), sr, -2, 95)
quiet = a.pitch_tempo(np.repeat(x * 0.1, 2, 0), sr, -2, 95)
print(json.dumps([float(np.abs(loud).max()), float(np.sqrt((quiet ** 2).mean()) / np.sqrt(((x * .1) ** 2).mean()))]))`, { torch: true });
  assert.ok(o[0] <= 0.9801, `peak ${o[0]}`);
  assert.ok(o[1] > 0.8 && o[1] < 1.2, `level ${o[1]}`);
});

test('Finish Audio: a nearly silent clip stays quiet; a quiet voice still reaches its level', { skip: noNumpy }, () => {
  const o = py(`
import audio_tools as a
sr = 48000; rng = np.random.default_rng(2); t = np.arange(sr * 3) / sr
db = lambda y: float(20 * np.log10(np.sqrt((y ** 2).mean()) + 1e-12))
hiss = (rng.normal(0, 10 ** (-92 / 20), (2, sr * 3))).astype(np.float32)
voice = np.repeat((np.sin(2 * np.pi * 1000 * t) * 10 ** (-47 / 20))[None], 2, 0).astype(np.float32)
print(json.dumps([db(a.finish(hiss, sr, 'speech')[0]), db(a.finish(hiss, sr, 'peak')[0]), db(a.finish(voice, sr, 'speech')[0]) - db(voice)]))`);
  assert.ok(o[0] < -50 && o[1] < -50, `hiss ${o}`);
  assert.ok(o[2] > 25 && o[2] <= 40.01, `voice gain ${o[2]}`);
});

test('Fix Pops: a drum hit out of silence is not a pop; a click still is', { skip: noNumpy }, () => {
  const o = py(`
import audio_tools as a
sr = 44100; rng = np.random.default_rng(3)
hit = np.zeros(sr * 2); n = int(.06 * sr); hit[sr:sr + n] = rng.normal(0, .3, n) * np.exp(-np.arange(n) / (n / 5))
click = np.zeros(sr * 2); click[sr:sr + 12] = .8 * (-1.0) ** np.arange(12)
print(json.dumps([len(a.find_clicks(hit, sr)), len(a.find_clicks(click, sr))]))`);
  assert.deepEqual(o, [0, 1]);
});

test('Join Clip + New Sound: the new sound starts where the clip\'s picture ends', { skip: noTorch }, () => {
  const o = py(`
import audio_tools as a
new = np.ones((1, 48000), dtype=np.float32) * .5
at = lambda y: int(np.argmax(y[0] > .4))
s, sr = a.join_after(None, 0, new, 48000, 2.0)
short, _ = a.join_after(np.ones((2, 44100), dtype=np.float32) * .1, 44100, new, 48000, 2.0)
long, _ = a.join_after(np.ones((2, 44100 * 3), dtype=np.float32) * .1, 44100, new, 48000, 2.0)
print(json.dumps([sr, list(s.shape), at(s), float(np.abs(s[:, :96000]).max()), at(short), at(long), list(long.shape)]))`, { torch: true });
  assert.deepEqual(o, [48000, [2, 144000], 96000, 0, 96000, 96000, [2, 144000]]);
});

test('Split Stems: no jump where a short last chunk joins', { skip: noTorch }, () => {
  const o = py(`
import audio_tools as a
sr = 8000; out = []
for sec in (9.0, 10.2, 19.3, 25.0):
    calls = []
    def model(x):  # each chunk comes back at another level: only the crossfade can hide that
        calls.append(1)
        return torch.full((1, 4, 2, x.shape[-1]), float(len(calls) % 2))
    y = a.ConceptStemSplit._separate(model, torch.zeros(2, int(sr * sec)), sr, 'cpu')
    out.append(float((y[..., 1:] - y[..., :-1]).abs().max()))
print(json.dumps(out))`, { torch: true });
  for (const step of o) assert.ok(step < 0.001, `largest step ${o}`);
});

test('Seam Mask: no window to redraw is an error, not a full run for nothing', { skip: noTorch }, () => {
  const o = py(`
import audio_tools as a
sr = 44100; w = (torch.sin(torch.arange(sr * 4) / 30) * .1).repeat(1, 2, 1)
def t(times):
    try: a.ConceptAudioSeamMask().run(**{**dict(audio={'waveform': w, 'sample_rate': sr}, latent={'samples': torch.zeros(1, 64, 43)}, times=times, width=2.0)}); return 'ran'
    except ValueError as e: return str(e)
print(json.dumps([t('0:02'), t('0:30'), t('')]))`, { torch: true });
  assert.equal(o[0], 'ran');
  assert.match(o[1], /^None of the edit points are inside the track/);
  assert.match(o[2], /^No edit points found/);
});

test('Wrap Pad + Wrap Crop give the enlarged picture back; each border comes from the other side', { skip: noTorch }, () => {
  const o = py(`
import seamless as s
x = torch.rand(1, 50, 70, 3); out = []
for d in s.DIRECTIONS:
    q = s.ConceptWrapPad().pad(x, d, 32)[0]
    up = q.repeat_interleave(4, 1).repeat_interleave(4, 2)
    c = s.ConceptWrapCrop().crop(up, x, d, 32)[0]
    out.append([list(q.shape[1:3]), bool(torch.equal(c, x.repeat_interleave(4, 1).repeat_interleave(4, 2)))])
q = s.ConceptWrapPad().pad(x, 'x', 32)[0]
out.append(bool(torch.equal(q[:, :, :32], x[:, :, -32:])))
print(json.dumps(out))`, { torch: true });
  assert.deepEqual(o, [[[114, 134], true], [[50, 134], true], [[114, 70], true], [[50, 70], true], [[114, 134], true], true]); // auto: noise goes on at the other side like a tile
});

test('Pattern Tile "square": a 2:1 brick gives a square tile of whole repeats; off keeps the old shape', { skip: noTorch }, () => {
  const o = py(`
import pattern_tile as p
g = torch.Generator().manual_seed(0); N, Lx, Ly = 1024, 600, 300
m = torch.nn.functional.interpolate(torch.rand(1, 3, 12, 12, generator=g), size=(Ly, Lx), mode='bicubic').clamp(0, 1)
m[:, :, :15] = .05; m[:, :, :, :30] = .95
im = (m.repeat(1, 1, 6, 4)[0, :, 13:13 + N, 29:29 + N] + torch.rand(3, N, N, generator=g) * .03).clamp(0, 1).permute(1, 2, 0)
out = [list(p.pattern_tile(im, d, 'auto', q)[0].shape[:2]) for d in ('both', 'x', 'y') for q in (True, False)]
out += [list(p.cut_tile(im[:700], d, True).shape[:2]) for d in ('both', 'x', 'y')]
print(json.dumps([out, p.square_plan(1024, 1024, 600, 300)]))`, { torch: true });
  const [s, plan] = o;
  for (const i of [0, 2, 4, 6, 7, 8]) assert.ok(Math.abs(s[i][0] / s[i][1] - 1) < 0.02, `${i}: ${s[i]}`);
  assert.ok(s[1][1] / s[1][0] > 0.6 && Math.abs(s[1][0] / s[1][1] - 1) > 0.2, `square off keeps the crop's own shape: ${s[1]}`);
  assert.equal((plan[0] * plan[2] * 600) / (plan[1] * plan[3] * 300), 1);
});

test('Motion Frames: frames are picked by time, so 30 and 60 fps clips keep their speed', { skip: noTorch }, () => {
  const o = py(`
import video_tools as v
def worst(rate, sec, frames=121, fps=24):
    times = [i / rate for i in range(round(rate * sec))]
    k = v.pick_times(times, frames, fps)
    return [len(k), max(abs(times[j] - i / fps) for i, j in enumerate(k))]
same = v.pick_times([i / 24 for i in range(200)], 121, 24) == list(range(121))
print(json.dumps([same, worst(24, 8), worst(30, 8), worst(60, 8), worst(60, 2), worst(30, 0.034)]))`, { torch: true });
  assert.equal(o[0], true, 'a 24 fps clip is used frame by frame, as before');
  for (const [n, off] of o.slice(1, 4)) { assert.equal(n, 121); assert.ok(off <= 0.017, `off by ${off} s`); }
  assert.ok(o[4][0] >= 47 && o[4][0] <= 49, `a 2 s clip gives about 48 frames, got ${o[4][0]}`);
  assert.equal(o[5][0], 1);
});

test('Wrap Pad / Crop "auto" and Resize (tiling kept): a tile keeps its join, a photo gets no border', { skip: noTorch || (!has('PIL') && 'Pillow not installed') }, () => {
  const o = py(`
import seamless as s
g = torch.Generator().manual_seed(1)
yy, xx = torch.meshgrid(torch.arange(128) / 128, torch.arange(128) / 128, indexing='ij')
tile = (0.5 + 0.2 * torch.sin(xx * 2 * math.pi * 9) * torch.cos(yy * 2 * math.pi * 7))[None, ..., None].repeat(1, 1, 1, 3)
photo = (0.1 + 0.8 * xx * yy)[None, ..., None].repeat(1, 1, 1, 3)
one = tile * (0.4 + 0.6 * yy[None, ..., None])
def ratio(t, d):
    st = t.diff(dim=d).abs().mean(dim=[i for i in range(4) if i != d])
    return float((t.select(d, 0) - t.select(d, t.shape[d] - 1)).abs().mean() / st.max())
pad, crop = s.ConceptWrapPad(), s.ConceptWrapCrop()
p = pad.pad(tile, 'auto', 16)[0]
big = s.ConceptTileResize().resize(tile, 256)[0]
small = s.ConceptTileResize().resize(tile, 48)[0]
ramp = p + torch.linspace(0, .2, 160)[None, :, None, None] + torch.linspace(0, .2, 160)[None, None, :, None]  # a model that is off by more towards one side
joins = [[ratio(crop.crop(ramp, tile, 'auto', 16, blend=b)[0], d) for d in (1, 2)] for b in (False, True)]
print(json.dumps({'joins': joins,
  'kinds': [s.tiles(x) for x in (tile, photo, one)], 'padded': [list(p.shape), list(pad.pad(photo, 'auto', 16)[0].shape)],
  'back': bool(torch.equal(crop.crop(p, tile, 'auto', 16)[0], tile)), 'mask': list(crop.crop(p[..., 0], tile, 'auto', 16)[0].shape),
  'big': [list(big.shape), ratio(big, 1), ratio(big, 2)], 'small': [list(small.shape), ratio(small, 1), ratio(small, 2)],
  'photo': list(s.ConceptTileResize().resize(photo[:, :64], 256)[0].shape)}))`, { torch: true });
  assert.deepEqual(o.kinds, ['both', 'off', 'x']);
  assert.ok(Math.min(...o.joins[0]) > 1.5 && Math.max(...o.joins[1]) <= 1.05, `edges that disagree are matched: ${o.joins}`);
  assert.deepEqual(o.padded, [[1, 160, 160, 3], [1, 128, 128, 3]]);
  assert.equal(o.back, true);
  assert.deepEqual(o.mask, [1, 128, 128], 'a mask-shaped map (CHORD roughness) is cropped too');
  assert.deepEqual([o.big[0], o.small[0], o.photo], [[1, 256, 256, 3], [1, 48, 48, 3], [1, 128, 256, 3]]);
  for (const r of [o.big[1], o.big[2], o.small[1], o.small[2]]) assert.ok(r <= 1.05, `the join is no bigger than any other step: ${r}`);
});

test('Which Sides Tile, and Resize to an exact size (COMFY-635)', { skip: noTorch || (!has('PIL') && 'Pillow not installed') }, () => {
  const o = py(`
import seamless as s
x, y = np.meshgrid(np.arange(96), np.arange(64))
wave = np.sin(x * 2 * np.pi / 96 * 3 + y * 2 * np.pi / 64) * np.cos(y * 2 * np.pi / 64 * 2) * .4 + .5
tile = torch.from_numpy(np.stack([wave] * 3, -1).astype(np.float32))[None]
ramp = torch.from_numpy(np.stack([np.clip(x / 96 * .6 + y / 64 * .4, 0, 1)] * 3, -1).astype(np.float32))[None]
f = s.ConceptTileSides().sides
r = s.ConceptTileResize().resize
back = r(r(tile, 2048, 192, 128)[0], 2048, 96, 64)[0]
print(json.dumps({'tile': [bool(v) for v in f(tile, 'auto')], 'photo': [bool(v) for v in f(ramp, 'auto')], 'x': [bool(v) for v in f(ramp, 'x')], 'off': [bool(v) for v in f(tile, 'off')],
  'size': list(r(ramp, 2048, 101, 53)[0].shape), 'same': list(r(ramp, 96)[0].shape), 'err': float((back - tile).abs().max())}))`, { torch: true });
  assert.deepEqual([o.tile, o.photo, o.x, o.off], [[true, true], [false, false], [true, false], [false, false]]);
  assert.deepEqual(o.size, [1, 53, 101, 3]); assert.deepEqual(o.same, [1, 64, 96, 3]);
  assert.ok(o.err < 0.02, `edges and all come back (${o.err})`);
});
