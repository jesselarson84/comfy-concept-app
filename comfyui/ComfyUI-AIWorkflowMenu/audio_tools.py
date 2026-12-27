"""Music edit nodes (Comfy UI app, batch 35).

Five small nodes for fixing and changing a finished music track. They work on
ComfyUI's AUDIO type ({"waveform": [batch, channels, samples], "sample_rate"}) and
keep the length of the track unless the job is to change it (tempo).

  Fix Pops and Clicks   finds short bursts that stand out from the music around
                        them (a click, a pop, a digital glitch) and rebuilds those
                        few milliseconds from the audio on both sides (LPC
                        interpolation). Everything else is left bit for bit.
  Seam Mask (audio)     marks short windows around edit points so a sampler only
                        redraws those windows (latent noise mask). Times are typed
                        in ("1:23.4, 2:05") or found from hard jumps in the wave.
  Paste Seams Back      puts only the redrawn windows back into the original track,
                        with short crossfades, so the rest stays untouched and the
                        length is the same.
  Retake Part           two nodes for redoing one part of a song (COMFY-620): a mask from a
                        start and an end time, and a paste that keeps the rest bit for bit.
  Change Key / Tempo    pitch in semitones and speed in percent, independently
                        (phase vocoder with phase locking, then resampling).
  Split Stems (HDemucs) drums, bass, other, vocals with torchaudio's Hybrid Demucs
                        (weights download once into torch's cache).
"""
import json
import math
import re

import numpy as np
import torch


# ---------------------------------------------------------------- helpers
def _wave(audio):
    w = audio["waveform"]
    if w.dim() == 2:
        w = w.unsqueeze(0)
    return w.float().cpu(), int(audio["sample_rate"])


def _out(w, sr):
    return {"waveform": w.contiguous(), "sample_rate": int(sr)}


def parse_times(text):
    """'1:23.4, 2:05; 95, 42.5s, 1m23' -> [42.5, 83.0, 83.4, 95.0, 125.0] (seconds, sorted).
    Something with a digit in it that is not a time, or a box with no time at all, is an error:
    skipping it silently worked on the whole track instead of the spot that was typed."""
    raw = str(text or "").strip()
    t = re.sub(r"(\d+)\s*m(?:ins?|inutes?)?\s*(\d+(?:\.\d+)?)", r"\1:\2", raw, flags=re.I)        # 1m23.4 -> 1:23.4
    t = re.sub(r"(\d)\s*m(?:ins?|inutes?)?\b", r"\1:0", t, flags=re.I)                              # 2m -> 2:0
    t = re.sub(r"(\d)\s*s(?:ecs?|econds?)?\b", r"\1", t, flags=re.I)                                # 42.5s -> 42.5
    out, bad = [], False
    for tok in re.split(r"[,;\s]+", t):
        if re.fullmatch(r"(?:\d+:)*(?:\d+\.?\d*|\.\d+)", tok):
            s = 0.0
            for p in tok.split(":"):
                s = s * 60 + float(p)
            out.append(s)
        elif re.search(r"\d", tok):
            bad = True
    if bad or (raw and not out):
        raise ValueError(f'Could not read the times "{raw}": use 1:23.4 or 83.4, separated by commas')
    return sorted(out)


def _levinson(r, order):
    """AR coefficients a (x[n] ~ -sum a[k] x[n-k]) from autocorrelation r."""
    a = np.zeros(order + 1)
    a[0] = 1.0
    e = r[0] if r[0] > 0 else 1e-12
    for i in range(1, order + 1):
        acc = r[i] + np.dot(a[1:i], r[i - 1:0:-1])
        k = -acc / e
        a[1:i] = a[1:i] + k * a[i - 1:0:-1]
        a[i] = k
        e *= 1 - k * k
        if e <= 1e-12:
            break
    return a


def _ar_extrapolate(ctx, n, order):
    """Continue ctx by n samples with an AR model fitted on ctx."""
    ctx = np.asarray(ctx, dtype=np.float64)
    order = int(min(order, max(2, len(ctx) // 4)))
    if len(ctx) < 8:
        return np.full(n, ctx[-1] if len(ctx) else 0.0)
    win = ctx * np.hanning(len(ctx))
    r = np.correlate(win, win, "full")[len(win) - 1:len(win) + order]
    r[0] *= 1.0001  # a little white noise keeps the model stable
    a = _levinson(r, order)
    buf = list(ctx[-order:])
    out = np.empty(n)
    for i in range(n):
        v = -np.dot(a[1:], buf[::-1][:order])
        out[i] = v
        buf.append(v)
        buf.pop(0)
    return out


def repair_gap(x, start, end, ctx=1024, order=48):
    """Rebuild x[start:end] (1-D) from both sides: forward and backward AR, crossfaded."""
    n = end - start
    if n <= 0:
        return
    before = x[max(0, start - ctx):start]
    after = x[end:end + ctx]
    fwd = _ar_extrapolate(before, n, order) if len(before) else None
    bwd = _ar_extrapolate(after[::-1], n, order)[::-1] if len(after) else None
    if fwd is None and bwd is None:
        return
    if fwd is None:
        fill = bwd
    elif bwd is None:
        fill = fwd
    else:
        t = 0.5 - 0.5 * np.cos(np.linspace(0, math.pi, n))
        fill = fwd * (1 - t) + bwd * t
    x[start:end] = fill


def _local_scale(d, block):
    """Robust local level of |d| per sample (median of blocks, smoothed)."""
    n = len(d)
    if n == 0:
        return np.zeros(0)
    block = max(1, min(block, n))  # batch 43: a clip shorter than one block (under 20 ms) is one block
    nb = max(1, n // block)
    m = np.abs(d[:nb * block]).reshape(nb, block)
    med = np.median(m, axis=1) + 1e-9
    if nb > 2:  # take the larger of a block and its neighbours: a loud hit next door is not a click
        med = np.maximum(med, np.minimum(np.r_[med[1:], med[-1]], np.r_[med[0], med[:-1]]))
    centers = (np.arange(nb) + 0.5) * block
    return np.interp(np.arange(n), centers, med)


def find_clicks(mono, sr, sensitivity=5.0, max_ms=20.0, only=None, window_s=0.5):
    """[(start, end)] sample ranges that look like clicks/pops."""
    x = np.asarray(mono, dtype=np.float64)
    d = np.zeros_like(x)
    d[2:] = x[2:] - 2 * x[1:-1] + x[:-2]  # second difference: hides the music's low end
    scale = _local_scale(d, max(256, int(sr * 0.02)))
    k = float(np.interp(sensitivity, [1, 5, 10], [30, 14, 7]))
    from scipy.ndimage import maximum_filter1d
    z = np.abs(d) / scale
    env = maximum_filter1d(z, size=max(3, int(sr * 0.001)))  # bridges zero crossings inside a burst
    hit = z > k
    if only:
        keep = np.zeros_like(hit)
        for t in only:
            a, b = int(max(0, (t - window_s) * sr)), int(min(len(x), (t + window_s) * sr))
            keep[a:b] = True
        hit &= keep
    if not hit.any():
        return []
    # a region = a run where the envelope is above a third of the trigger level, holding a trigger
    above = np.r_[False, env > k / 3, False].astype(np.int8)
    edges = np.flatnonzero(np.diff(above))
    runs = [(int(a), int(b)) for a, b in zip(edges[::2], edges[1::2])]
    cum = np.r_[0, np.cumsum(hit)]
    regions = [(a, b) for a, b in runs if cum[b] - cum[a] > 0]
    pad = max(2, int(sr * 0.001))
    maxlen = int(sr * max_ms / 1000)
    gap, span = int(sr * 0.003), int(sr * 0.03)
    rms = lambda a: float(np.sqrt(np.mean(a * a))) if len(a) else 0.0
    out = []
    for s, e in regions:
        lim = maxlen + 2 * pad
        s, e = max(0, s - pad), min(len(x), e + pad)
        if e - s > lim:
            continue
        # A drum hit or a plucked note starts with a burst too, but its bright sound
        # carries on afterwards; a click is over at once. Keep only bursts after which
        # the high end is back to what it was just before.
        pre, post = rms(d[max(0, s - gap - span):max(0, s - gap)]), rms(d[e + gap:e + gap + span])
        # (Also after digital silence, pre = 0: a drum stem's hits used to be taken for pops.)
        if not only and post > 1.8 * pre and rms(d[s:e]) < 6 * post:
            continue  # bright sound carries on and the burst is not far above it: a hit, not a click
        out.append((int(s), int(e)))
    return out


def declick(w, sr, sensitivity=5.0, max_ms=20.0, only=None):
    """w: [C, N] numpy. Returns (repaired copy, regions)."""
    regions = find_clicks(w.mean(axis=0), sr, sensitivity, max_ms, only)
    y = w.astype(np.float64).copy()
    order = 48 if sr <= 48000 else 64
    for c in range(y.shape[0]):
        for s, e in regions:
            repair_gap(y[c], s, e, ctx=max(512, int(sr * 0.025)), order=order)
    return y.astype(np.float32), regions


def find_seams(mono, sr, count=8):
    """Edit points: the strongest wave jumps that are not part of a drum hit."""
    regions = find_clicks(mono, sr, sensitivity=6, max_ms=6)
    if not regions:
        return []
    x = np.asarray(mono, dtype=np.float64)
    score = [(float(np.max(np.abs(np.diff(x[max(0, s - 1):e + 1])))), (s + e) / 2 / sr) for s, e in regions]
    score.sort(reverse=True)
    picked = []
    for _, t in score:
        if all(abs(t - p) > 1.0 for p in picked):
            picked.append(t)
        if len(picked) >= count:
            break
    return sorted(picked)


def seam_windows(times, width, duration):
    out = []
    for t in times:
        a, b = max(0.0, t - width / 2), min(duration, t + width / 2)
        if b > a:
            if out and a <= out[-1][1]:
                out[-1][1] = max(out[-1][1], b)
            else:
                out.append([a, b])
    return out


def paste_windows(orig, new, sr, windows, fade_s):
    """orig/new [C, N] same rate & length: new inside each window, crossfaded at its edges."""
    y = orig.copy()
    n = orig.shape[-1]
    for a, b in windows:
        s, e = int(a * sr), min(n, int(b * sr))
        if e <= s:
            continue
        f = min(int(fade_s * sr), (e - s) // 2)
        g = np.ones(e - s)
        if f > 0:
            ramp = 0.5 - 0.5 * np.cos(np.linspace(0, math.pi, f))
            g[:f] = ramp
            g[-f:] = ramp[::-1]
        # batch 38: the redraw of a short window came out up to 12 dB quieter than the music
        # around it; bring it to the original's level. A redraw more than 18 dB too quiet is
        # near silence (the model failed there), so that window keeps the original.
        ro = float(np.sqrt(np.mean(orig[:, s:e] ** 2))) + 1e-9
        rn = float(np.sqrt(np.mean(new[:, s:e] ** 2))) + 1e-9
        gain = ro / rn
        if gain > 8.0:
            continue
        y[:, s:e] = orig[:, s:e] * (1 - g) + new[:, s:e] * gain * g
    return y


def paste_range(orig, new, sr, start, end, fade_s=0.12, fade_out_s=1.5, end_snap_s=0.25):
    """Retake (COMFY-620). orig/new [C, N] same rate: new between start and end, orig bit for bit outside.

    The sampler was given the original outside the range, so what it decoded there is the same music
    at its own level: that sets one gain for the new part, and its own loud and quiet moments stay as
    they were sung. A range that reaches the end of the song keeps its new ending (faded out like the
    app's songs) instead of fading back to the old one; one that starts at 0 has no fade in."""
    y = np.array(orig, dtype=np.float32, copy=True)
    n = y.shape[-1]
    new = np.asarray(new, dtype=np.float64)
    got = min(new.shape[-1], n)      # how much the model really made (the rest is padding)
    if new.shape[-1] < n:
        new = np.pad(new, ((0, 0), (0, n - new.shape[-1])))
    new = new[:, :n]
    s, e = max(0, int(round(start * sr))), min(n, int(round(end * sr)))
    to_end = e >= n - int(end_snap_s * sr)
    if to_end:
        e = n
    if e <= s:
        raise ValueError("The part to redo is outside the song")
    rms = lambda a: float(np.sqrt(np.mean(np.square(a, dtype=np.float64)))) if a.size else 0.0
    keep = np.ones(n, dtype=bool)
    keep[s:e] = False
    keep[got:] = False
    ro, rn = (rms(orig[:, keep]), rms(new[:, keep])) if keep.sum() >= sr else (0.0, 0.0)
    if ro < 1e-3 or rn < 1e-3:       # nothing to compare with outside: match the part itself
        ro, rn = rms(orig[:, s:e]), rms(new[:, s:e])
    gain = min(8.0, max(0.125, ro / rn)) if ro > 1e-6 and rn > 1e-6 else 1.0
    part = new[:, s:e] * gain
    # never louder than the song's own loudest point, or -1 dB
    cap = min(1.0, max(10 ** (-1 / 20.0), float(np.abs(orig).max()) if orig.size else 0.0))
    peak = float(np.abs(part).max()) if part.size else 0.0
    if peak > cap:
        part = part * (cap / peak)
    m = e - s
    ramp = lambda k: 0.5 - 0.5 * np.cos(np.linspace(0, math.pi, k))
    g = np.ones(m)
    f = min(int(fade_s * sr), m // 2)
    if f > 1 and s > 0:
        g[:f] = ramp(f)
    if f > 1 and not to_end:
        g[m - f:] = ramp(f)[::-1]
    if to_end:                       # the new ending, faded out where the new sound stops
        stop = max(0, min(m, got - s))
        k = min(int(fade_out_s * sr), stop)
        if k > 1:
            part[:, stop - k:stop] *= ramp(k)[::-1]
    y[:, s:e] = (orig[:, s:e] * (1 - g) + part * g).astype(np.float32)
    return y


# --- phase vocoder with identity phase locking (Laroche & Dolson) -------------
def _stft(x, n_fft, hop):
    win = np.hanning(n_fft + 1)[:-1]
    pad = np.pad(x, (n_fft // 2, n_fft // 2 + n_fft))
    frames = 1 + (len(pad) - n_fft) // hop
    idx = np.arange(n_fft)[None, :] + hop * np.arange(frames)[:, None]
    return np.fft.rfft(pad[idx] * win, axis=1)


def _istft(S, n_fft, hop, length):
    win = np.hanning(n_fft + 1)[:-1]
    frames = np.fft.irfft(S, n=n_fft, axis=1) * win
    out = np.zeros(hop * (len(S) - 1) + n_fft)
    norm = np.zeros_like(out)
    for i, f in enumerate(frames):
        out[i * hop:i * hop + n_fft] += f
        norm[i * hop:i * hop + n_fft] += win ** 2
    out /= np.maximum(norm, 1e-8)
    return out[n_fft // 2:n_fft // 2 + length]


def time_stretch(x, rate, n_fft=2048, hop=512):
    """rate > 1 = faster/shorter. x: 1-D, or [C, N] for channels stretched together.

    Phase-locked vocoder. Batch 38: the channels share one phase track (from their sum), and each
    keeps its own phase offset from it, so a stereo picture stays where it was (stretched one by
    one, left and right drifted apart and the image smeared). At a sudden rise in level (a drum
    hit) the phases restart from the input, so attacks stay sharp instead of smeared; with the
    shorter window (46 ms at 44.1 kHz instead of 93 ms) this keeps drums from sounding muffled."""
    mono = x.ndim == 1
    X = x[None] if mono else x
    if abs(rate - 1) < 1e-6:
        return x.copy()
    Ss = [_stft(c, n_fft, hop) for c in X]
    M = sum(Ss)
    steps = np.arange(0, len(M) - 1, rate)
    bins = M.shape[1]
    omega = 2 * np.pi * hop * np.arange(bins) / n_fft
    hi = slice(bins // 16, None)            # above about 1.4 kHz: where an attack shows first
    energy = (np.abs(M[:, hi]) ** 2).sum(1)
    phase = np.angle(M[0])
    outs = [np.empty((len(steps), bins), dtype=complex) for _ in Ss]
    idx = np.arange(bins)
    last = -1
    for i, t in enumerate(steps):
        k = int(t)
        frac = t - k
        a, b = M[k], M[k + 1]
        if k != last and energy[k + 1] > 2.0 * energy[k] + 1e-12:
            phase = np.angle(a)              # attack: start again from the input's own phases
        last = k
        m = np.abs(b)
        peak = np.r_[False, (m[1:-1] > m[:-2]) & (m[1:-1] >= m[2:]), False]
        pk = np.flatnonzero(peak)
        if len(pk):
            pos = np.searchsorted(pk, idx)
            near = pk[np.clip(pos, 0, len(pk) - 1)]
            left = pk[np.clip(pos - 1, 0, len(pk) - 1)]
            near = np.where(np.abs(left - idx) < np.abs(near - idx), left, near)
        else:
            near = idx
        common = phase[near] + (np.angle(b) - np.angle(b[near]))
        for S, out in zip(Ss, outs):
            sa, sb = S[k], S[k + 1]
            mag = (1 - frac) * np.abs(sa) + frac * np.abs(sb)
            out[i] = mag * np.exp(1j * (common + np.angle(sb) - np.angle(b)))
        dphi = np.angle(b) - np.angle(a) - omega
        dphi -= 2 * np.pi * np.round(dphi / (2 * np.pi))
        phase = phase + omega + dphi
    n = int(round(X.shape[-1] / rate))
    y = np.stack([_istft(o, n_fft, hop, n) for o in outs])
    return y[0] if mono else y


def _resample(w, sr_in, sr_out):
    import torchaudio.functional as F
    return F.resample(torch.from_numpy(np.ascontiguousarray(w)).float(), int(sr_in), int(sr_out)).numpy()


def pitch_tempo(w, sr, semitones=0.0, tempo=100.0):
    """w [C, N]. Pitch by semitones, speed in percent (100 = same)."""
    ratio = 2 ** (semitones / 12.0)  # pitch factor
    speed = tempo / 100.0
    stretch = speed / ratio  # stretch first, then resample by ratio
    y = time_stretch(w.astype(np.float64), stretch).astype(np.float32)   # all channels together
    if abs(ratio - 1) > 1e-6:
        # play the stretched audio ratio x faster: resample by den/num (a small fraction
        # close to 1/ratio; under 0.1 cent off, and the resampling kernel stays small)
        from fractions import Fraction
        fr = Fraction(ratio).limit_denominator(200)
        y = _resample(y, fr.numerator, fr.denominator)
    # the vocoder lifts the peaks of loud music by 3 to 5 dB: turn the whole clip down (never up) so nothing is cut flat
    peak = float(np.abs(y).max()) if y.size else 0.0
    if peak > 0.98:
        y = y * np.float32(0.98 / peak)
    return y


# ---------------------------------------------------------------- nodes
class ConceptAudioDeclick:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "audio": ("AUDIO",),
            "sensitivity": ("FLOAT", {"default": 4.0, "min": 1.0, "max": 10.0, "step": 0.5, "tooltip": "Higher finds quieter clicks (and risks touching sharp drum hits)."}),
            "max_length_ms": ("FLOAT", {"default": 20.0, "min": 1.0, "max": 60.0, "step": 1.0, "tooltip": "Longest burst treated as a click."}),
        }, "optional": {
            "only_near": ("STRING", {"default": "", "tooltip": "Times to look at, e.g. 1:23.4, 2:05 (half a second either side). Empty: the whole track."}),
        }}

    RETURN_TYPES = ("AUDIO", "STRING")
    RETURN_NAMES = ("audio", "report")
    FUNCTION = "run"
    CATEGORY = "concept/audio"
    DESCRIPTION = "Finds short clicks and pops and rebuilds those milliseconds from the music either side. The rest of the track is untouched."

    def run(self, audio, sensitivity, max_length_ms, only_near=""):
        w, sr = _wave(audio)
        only = parse_times(only_near) or None
        outs, report = [], []
        for b in range(w.shape[0]):
            y, regions = declick(w[b].numpy(), sr, sensitivity, max_length_ms, only)
            outs.append(torch.from_numpy(y))
            report.append(f"{len(regions)} fixed" + (": " + ", ".join(f"{s / sr:.3f}s" for s, _ in regions[:40]) if regions else ""))
        print("[Concept] Fix Pops and Clicks:", "; ".join(report))
        return (_out(torch.stack(outs), sr), "; ".join(report))


class ConceptAudioSeamMask:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "latent": ("LATENT",),
            "audio": ("AUDIO",),
            "times": ("STRING", {"default": "", "tooltip": "Edit points, e.g. 0:42.5, 1:31. Empty: found from hard jumps in the wave."}),
            "width": ("FLOAT", {"default": 1.0, "min": 0.2, "max": 8.0, "step": 0.1, "tooltip": "Seconds redrawn around each edit point."}),
        }}

    RETURN_TYPES = ("LATENT", "STRING")
    RETURN_NAMES = ("latent", "windows")
    FUNCTION = "run"
    CATEGORY = "concept/audio"
    DESCRIPTION = "Marks a short window around each edit point so the sampler redraws only there."

    def run(self, latent, audio, times, width):
        w, sr = _wave(audio)
        dur = w.shape[-1] / sr
        ts = parse_times(times) or find_seams(w[0].mean(dim=0).numpy(), sr)
        wins = seam_windows([t for t in ts if t < dur], width, dur)
        if not wins:  # without a window the model would run for nothing and give the same track back
            raise ValueError(f"None of the edit points are inside the track ({dur:.1f} s)" if ts else
                             "No edit points found: type the times of your cuts, e.g. 0:42.5, 1:31")
        T = latent["samples"].shape[-1]
        mask = torch.zeros((1, 1, T))
        for a, b in wins:
            mask[..., int(a / dur * T):max(int(a / dur * T) + 1, int(math.ceil(b / dur * T)))] = 1.0
        out = dict(latent)
        out["noise_mask"] = mask
        print("[Concept] Seam windows:", wins)
        return (out, json.dumps(wins))


def _same_shape(o, sr, redrawn):
    """The redrawn clip at the original's sample rate and channel count."""
    r, sr2 = _wave(redrawn)
    if sr2 != sr:
        r = torch.from_numpy(_resample(r.numpy(), sr2, sr))
    if r.shape[1] != o.shape[1]:
        r = r.mean(dim=1, keepdim=True).expand(-1, o.shape[1], -1) if r.shape[1] > o.shape[1] or r.shape[1] == 1 else r[:, :1].expand(-1, o.shape[1], -1)
    return r


class ConceptAudioPasteSeams:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "original": ("AUDIO",),
            "redrawn": ("AUDIO",),
            "windows": ("STRING", {"forceInput": True}),
            "fade_ms": ("FLOAT", {"default": 120.0, "min": 5.0, "max": 1000.0, "step": 5.0}),
        }}

    RETURN_TYPES = ("AUDIO",)
    FUNCTION = "run"
    CATEGORY = "concept/audio"
    DESCRIPTION = "Puts only the redrawn windows back into the original track (same length, crossfaded edges)."

    def run(self, original, redrawn, windows, fade_ms):
        o, sr = _wave(original)
        r = _same_shape(o, sr, redrawn)
        n = o.shape[-1]
        r = r[..., :n] if r.shape[-1] >= n else torch.nn.functional.pad(r, (0, n - r.shape[-1]))
        wins = json.loads(windows or "[]")
        outs = [torch.from_numpy(paste_windows(o[b].numpy(), r[min(b, r.shape[0] - 1)].numpy(), sr, wins, fade_ms / 1000).astype(np.float32)) for b in range(o.shape[0])]
        return (_out(torch.stack(outs), sr),)


class ConceptAudioRangeMask:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "latent": ("LATENT",),
            "audio": ("AUDIO",),
            "start": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 3600.0, "step": 0.01, "tooltip": "Seconds: where the new part starts."}),
            "end": ("FLOAT", {"default": 10.0, "min": 0.0, "max": 3600.0, "step": 0.01, "tooltip": "Seconds: where the new part ends."}),
        }}

    RETURN_TYPES = ("LATENT",)
    FUNCTION = "run"
    CATEGORY = "concept/audio"
    DESCRIPTION = "Marks one part of a song so the sampler redraws only that part."

    def run(self, latent, audio, start, end):
        w, sr = _wave(audio)
        dur = w.shape[-1] / sr
        a, b = max(0.0, float(start)), min(dur, float(end))
        if b - a < 0.5:
            raise ValueError(f"The part to redo is outside the song or too short ({dur:.1f} s song, {start:.1f} to {end:.1f} s)")
        T = latent["samples"].shape[-1]
        mask = torch.zeros((1, 1, T))
        # (the end reaches the last step: a leftover sliver of the old ending would be sung over)
        mask[..., int(a / dur * T):T if b >= dur - 0.25 else max(int(a / dur * T) + 1, int(math.ceil(b / dur * T)))] = 1.0
        out = dict(latent)
        out["noise_mask"] = mask
        return (out,)


class ConceptAudioPasteRange:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "original": ("AUDIO",),
            "redrawn": ("AUDIO",),
            "start": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 3600.0, "step": 0.01}),
            "end": ("FLOAT", {"default": 10.0, "min": 0.0, "max": 3600.0, "step": 0.01}),
            "fade_ms": ("FLOAT", {"default": 120.0, "min": 5.0, "max": 1000.0, "step": 5.0}),
        }}

    RETURN_TYPES = ("AUDIO",)
    FUNCTION = "run"
    CATEGORY = "concept/audio"
    DESCRIPTION = "Puts the redrawn part into the original song. Everything outside it stays the same, bit for bit."

    def run(self, original, redrawn, start, end, fade_ms):
        o, sr = _wave(original)
        r = _same_shape(o, sr, redrawn)
        outs = [torch.from_numpy(paste_range(o[b].numpy(), r[min(b, r.shape[0] - 1)].numpy(), sr, start, end, fade_ms / 1000)) for b in range(o.shape[0])]
        return (_out(torch.stack(outs), sr),)


class ConceptAudioPitchTempo:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "audio": ("AUDIO",),
            "semitones": ("FLOAT", {"default": 0.0, "min": -12.0, "max": 12.0, "step": 0.5}),
            "tempo_percent": ("FLOAT", {"default": 100.0, "min": 50.0, "max": 200.0, "step": 0.5}),
        }}

    RETURN_TYPES = ("AUDIO",)
    FUNCTION = "run"
    CATEGORY = "concept/audio"
    DESCRIPTION = "Changes the key (semitones) and the speed (percent) independently."

    def run(self, audio, semitones, tempo_percent):
        w, sr = _wave(audio)
        if abs(semitones) < 1e-6 and abs(tempo_percent - 100) < 1e-6:
            return (_out(w, sr),)
        outs = [pitch_tempo(w[b].numpy(), sr, semitones, tempo_percent) for b in range(w.shape[0])]
        n = min(o.shape[-1] for o in outs)
        return (_out(torch.from_numpy(np.stack([o[..., :n] for o in outs])), sr),)


def finish(w, sr, level="peak", peak_db=-1.0, fade_in_ms=0.0, fade_out_ms=0.0, sample_rate=0):
    """w [C, N] float. Level, fades and sample rate for a finished clip.

    level: "peak" brings the loudest sample to peak_db (up or down: no clipping, nothing left
    too quiet), "loudness" aims at about -16 LUFS (spoken word and sound for video) and then
    caps the peak at peak_db, "keep" leaves the level alone. Fades are smooth (raised cosine)."""
    y = np.asarray(w, dtype=np.float64)
    if sample_rate and int(sample_rate) != int(sr):
        y = _resample(y, sr, int(sample_rate)).astype(np.float64)
        sr = int(sample_rate)
    n = y.shape[-1]
    for ms, end in ((fade_in_ms, False), (fade_out_ms, True)):
        k = min(n, int(sr * ms / 1000.0))
        if k > 1:
            ramp = 0.5 - 0.5 * np.cos(np.linspace(0, np.pi, k))
            if end:
                y[..., n - k:] *= ramp[::-1]
            else:
                y[..., :k] *= ramp
    cap = 10 ** (peak_db / 20.0)
    peak = float(np.abs(y).max()) if y.size else 0.0
    if peak > 1e-6 and level != "keep":
        gain = cap / peak
        if level == "loudness":
            try:
                import pyloudnorm
                lufs = pyloudnorm.Meter(sr).integrated_loudness(y.T if y.shape[0] > 1 else y[0])
            except Exception:
                lufs = 20 * math.log10(float(np.sqrt(np.mean(y ** 2))) + 1e-12) - 3.0
            if np.isfinite(lufs):
                gain = min(gain, 10 ** ((-16.0 - lufs) / 20.0))
        y = y * min(gain, 100.0)  # 40 dB at most: a nearly silent clip stays quiet instead of becoming loud hiss
    return y.astype(np.float32), sr


class ConceptAudioFinish:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "audio": ("AUDIO",),
            "level": (["peak", "loudness", "keep"], {"default": "peak", "tooltip": "peak: loudest point at the peak level. loudness: about -16 LUFS, peak capped. keep: level unchanged."}),
            "peak_db": ("FLOAT", {"default": -1.0, "min": -12.0, "max": 0.0, "step": 0.5}),
            "fade_in_ms": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 10000.0, "step": 1.0}),
            "fade_out_ms": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 10000.0, "step": 1.0}),
            "sample_rate": ("INT", {"default": 0, "min": 0, "max": 192000, "tooltip": "0 keeps the clip's own rate."}),
        }}

    RETURN_TYPES = ("AUDIO",)
    FUNCTION = "run"
    CATEGORY = "concept/audio"
    DESCRIPTION = "Finishes a clip: sets the level without clipping, fades in and out, and optionally resamples."

    def run(self, audio, level, peak_db, fade_in_ms, fade_out_ms, sample_rate):
        w, sr = _wave(audio)
        outs, rate = [], sr
        for b in range(w.shape[0]):
            y, rate = finish(w[b].numpy(), sr, level, peak_db, fade_in_ms, fade_out_ms, sample_rate)
            outs.append(torch.from_numpy(y))
        n = min(o.shape[-1] for o in outs)
        return (_out(torch.stack([o[..., :n] for o in outs]), rate),)


def treble_shelf(w, sr, gain_db=8.0, freq=10000.0, slope=0.7):
    """w [C, N] float. High shelf the way ffmpeg's treble=g:f:t=s:w does it (RBJ cookbook
    shelf with slope S, beta sqrt(2A)), so the result matches the clips the owner picked by ear (batch 39).
    Peaks are turned down only if the lift would clip."""
    from scipy.signal import lfilter
    y = np.asarray(w, dtype=np.float64)
    if abs(gain_db) < 1e-6 or freq >= sr / 2:
        return y.astype(np.float32)
    A = 10 ** (gain_db / 40.0)
    w0 = 2 * math.pi * freq / sr
    cw, sw = math.cos(w0), math.sin(w0)
    alpha = sw / 2 * math.sqrt((A + 1 / A) * (1 / slope - 1) + 2)
    sa = math.sqrt(2 * A) * alpha  # ffmpeg's treble uses beta = sqrt(2A), not the cookbook's 2 sqrt(A)
    b = [A * ((A + 1) + (A - 1) * cw + sa), -2 * A * ((A - 1) + (A + 1) * cw), A * ((A + 1) + (A - 1) * cw - sa)]
    a = [(A + 1) - (A - 1) * cw + sa, 2 * ((A - 1) - (A + 1) * cw), (A + 1) - (A - 1) * cw - sa]
    y = lfilter(np.array(b) / a[0], np.array(a) / a[0], y, axis=-1)
    peak = float(np.abs(y).max()) if y.size else 0.0
    if peak > 0.989:
        y *= 0.989 / peak
    return y.astype(np.float32)


class ConceptAudioTreble:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "audio": ("AUDIO",),
            "gain_db": ("FLOAT", {"default": 8.0, "min": -12.0, "max": 12.0, "step": 0.5}),
            "freq": ("FLOAT", {"default": 10000.0, "min": 1000.0, "max": 20000.0, "step": 100.0}),
            "slope": ("FLOAT", {"default": 0.7, "min": 0.1, "max": 1.0, "step": 0.05}),
        }}

    RETURN_TYPES = ("AUDIO",)
    FUNCTION = "run"
    CATEGORY = "concept/audio"
    DESCRIPTION = ("Treble shelf (like ffmpeg treble, slope width). Default +8 dB from 10 kHz: brings back the top end "
                   "LTX-2.5 rolls off above 9 kHz. Turns the clip down only if the lift would clip.")

    def run(self, audio, gain_db, freq, slope):
        w, sr = _wave(audio)
        outs = [torch.from_numpy(treble_shelf(w[b].numpy(), sr, gain_db, freq, slope)) for b in range(w.shape[0])]
        return (_out(torch.stack(outs), sr),)


def join_after(clip, sr_clip, new, sr_new, seconds):
    """clip [C, N] or None, then new [C', M], both stereo at the higher rate. The first part is made
    exactly `seconds` long (silence added or the end cut), so the new sound starts with the new picture."""
    sr = max(int(sr_new), int(sr_clip) if clip is not None else 0)
    n = int(round(seconds * sr))

    def stereo(w, s):
        w = np.asarray(w, dtype=np.float32)
        if int(s) != sr:
            w = _resample(w, s, sr)
        return np.repeat(w, 2, axis=0) if w.shape[0] == 1 else w[:2]

    first = np.zeros((2, n), dtype=np.float32)
    if clip is not None:
        c = stereo(clip, sr_clip)[:, :n]
        first[:, :c.shape[1]] = c
    return np.concatenate([first, stereo(new, sr_new)], axis=1), sr


class ConceptAudioJoin:
    """LTX Extend: "Concatenate Audio" gives only the second sound back when the clip has none, so a
    silent clip got the new part's sound at 0:00; a sound shorter or longer than its picture shifted it too."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "new_audio": ("AUDIO", {"tooltip": "The sound of the new part."}),
            "frames": ("IMAGE", {"tooltip": "The clip's frames: they set how long its sound part is."}),
            "fps": ("FLOAT", {"default": 24.0, "min": 0.01, "max": 1000.0, "step": 0.01}),
        }, "optional": {"clip_audio": ("AUDIO", {"tooltip": "The clip's own sound; silence when it has none."})}}

    RETURN_TYPES = ("AUDIO",)
    FUNCTION = "run"
    CATEGORY = "concept/audio"
    DESCRIPTION = "Clip sound, then new sound, with the join exactly where the clip's picture ends. A clip without sound gets silence."

    def run(self, new_audio, frames, fps, clip_audio=None):
        nw, nsr = _wave(new_audio)
        cw, csr = _wave(clip_audio) if clip_audio is not None else (None, 0)
        y, sr = join_after(cw[0].numpy() if cw is not None else None, csr, nw[0].numpy(), nsr, frames.shape[0] / fps)
        return (_out(torch.from_numpy(y).unsqueeze(0), sr),)


class ConceptAudioUnique:
    """Chatterbox voice conversion keeps its results under a key made from the recording's
    length and the settings only, so a new recording of the same length, or a new target voice,
    gave back the last result. This adds 1 to 997 samples of silence to the end of the recording
    (under 21 ms), the count taken from the content of both clips, so the key changes whenever
    either clip does and stays the same when neither does."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"audio": ("AUDIO",)}, "optional": {"other": ("AUDIO",)}}

    RETURN_TYPES = ("AUDIO",)
    FUNCTION = "run"
    CATEGORY = "concept/audio"
    DESCRIPTION = "Adds a few samples of silence, the number set by the content of both clips, so a node that caches by clip length sees a new clip."

    def run(self, audio, other=None):
        import hashlib
        h = hashlib.blake2b(digest_size=8)
        for a in (audio, other):
            if a is not None:
                w, sr = _wave(a)
                h.update(str(sr).encode())
                h.update(w.float().contiguous().numpy().tobytes())
        k = 1 + int.from_bytes(h.digest(), "little") % 997
        w, sr = _wave(audio)
        return (_out(torch.nn.functional.pad(w, (0, k)), sr),)


def match_to(y, sr_y, ref, sr_ref, max_shift_ms=250.0):
    """Line a redrawn clip y [C, N] up with the track it came from, ref [C', M]: same sample
    rate, the same start (cross-correlation of the two envelopes, within max_shift_ms), the
    same length, and the same loudness (RMS), with the peak no higher than the input's own (never clipped)."""
    y = np.asarray(y, dtype=np.float64)
    ref = np.asarray(ref, dtype=np.float64)
    if int(sr_y) != int(sr_ref):
        y = _resample(y, sr_y, sr_ref).astype(np.float64)
    sr = int(sr_ref)
    m = ref.shape[-1]
    # start: compare 10 ms envelopes over the first 20 s
    hop = max(1, sr // 100)
    def env(a):
        a = np.abs(a.mean(0))[: sr * 20]
        k = len(a) // hop
        return a[: k * hop].reshape(k, hop).mean(1) if k else a
    ea, eb = env(ref), env(y)
    ea, eb = ea - ea.mean(), eb - eb.mean()
    lag = 0
    if len(ea) > 10 and len(eb) > 10:
        maxl = int(max_shift_ms / 10)
        n = min(len(ea), len(eb))
        best = None
        for l in range(-maxl, maxl + 1):
            a = ea[max(0, l): n + min(0, l)]
            b = eb[max(0, -l): n - max(0, l)]
            c = float((a * b).sum() / (np.sqrt((a * a).sum() * (b * b).sum()) + 1e-12))
            if best is None or c > best[0]:
                best = (c, l)
        # refine to the sample within one envelope step
        lag = best[1] * hop
    # positive lag: y starts early by lag samples -> delay it
    if lag > 0:
        y = np.concatenate([np.zeros((y.shape[0], lag)), y], 1)
    elif lag < 0:
        y = y[:, -lag:]
    y = y[:, :m] if y.shape[1] >= m else np.pad(y, ((0, 0), (0, m - y.shape[1])))
    rr = float(np.sqrt(np.mean(ref ** 2))) + 1e-12
    ry = float(np.sqrt(np.mean(y ** 2))) + 1e-12
    y = y * (rr / ry)
    cap = min(0.999, max(float(np.abs(ref).max()), 10 ** (-1 / 20)))   # as loud as the input's own peak, never clipped
    # batch 43: only a clip whose peaks go past the cap is limited (a knee from 60% reshaped
    # tracks that never needed it); the knee is narrow, so the loudness still matches
    if float(np.abs(y).max()) > cap:
        t = 0.9 * cap
        a = np.abs(y)
        over = a > t
        y[over] = np.sign(y[over]) * (t + (cap - t) * np.tanh((a[over] - t) / (cap - t)))
    return y.astype(np.float32), sr, lag


class ConceptAudioMatch:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"audio": ("AUDIO",), "reference": ("AUDIO",)}}

    RETURN_TYPES = ("AUDIO",)
    FUNCTION = "run"
    CATEGORY = "concept/audio"
    DESCRIPTION = "Lines a redrawn clip up with the track it came from: same sample rate, start, length and loudness."

    def run(self, audio, reference):
        w, sr = _wave(audio)
        rw, rsr = _wave(reference)
        outs = []
        for b in range(w.shape[0]):
            y, sr_o, lag = match_to(w[b].numpy(), sr, rw[min(b, rw.shape[0] - 1)].numpy(), rsr)
            print(f"[Concept] Match to input: moved {lag / rsr * 1000:+.0f} ms, {sr} -> {sr_o} Hz")
            outs.append(torch.from_numpy(y))
        return (_out(torch.stack(outs), rsr),)


_DEMUCS = {}


class ConceptStemSplit:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"audio": ("AUDIO",)},
                "optional": {"vocals": ("AUDIO", {"tooltip": "Vocals from a better vocal model (MelBand RoFormer); replaces Demucs' vocals."}),
                             "instrumental": ("AUDIO", {"tooltip": "Instrumental from the same vocal model; replaces the track minus Demucs' vocals."})}}

    RETURN_TYPES = ("AUDIO", "AUDIO", "AUDIO", "AUDIO", "AUDIO")
    RETURN_NAMES = ("drums", "bass", "other", "vocals", "instrumental")
    FUNCTION = "run"
    CATEGORY = "concept/audio"
    DESCRIPTION = ("Splits music into drums, bass, other and vocals (torchaudio Hybrid Demucs, MUSDB-HQ+ weights). "
                   "Instrumental is the track minus the vocals, so the two add back to the original. "
                   "If vocals and instrumental come in from a vocal model (MelBand RoFormer), those are used instead, "
                   "brought back to the track's sample rate and length. "
                   "All five are turned down together if any would clip.")

    @staticmethod
    def _fit(audio, sr, n):
        """An AUDIO input as [2, n] at sr (resampled, trimmed or padded)."""
        import torchaudio
        w, s = _wave(audio)
        x = w[0]
        if x.shape[0] == 1:
            x = x.repeat(2, 1)
        x = x[:2]
        if s != sr:
            x = torchaudio.functional.resample(x, s, sr)
        x = x[..., :n]
        if x.shape[-1] < n:
            x = torch.nn.functional.pad(x, (0, n - x.shape[-1]))
        return x.float()

    def run(self, audio, vocals=None, instrumental=None):
        import torchaudio
        import comfy.model_management as mm
        bundle = torchaudio.pipelines.HDEMUCS_HIGH_MUSDB_PLUS
        dev = mm.get_torch_device()
        if "model" not in _DEMUCS:
            _DEMUCS["model"] = bundle.get_model()
        model = _DEMUCS["model"].to(dev).eval()
        w, sr = _wave(audio)
        msr = bundle.sample_rate
        x = w[0]
        if x.shape[0] == 1:
            x = x.repeat(2, 1)
        x = x[:2]
        if sr != msr:
            x = torchaudio.functional.resample(x, sr, msr)
        ref = x.mean(0)
        mean, std = ref.mean(), ref.std() + 1e-8
        x = (x - mean) / std
        # batch 38: two passes, the second shifted by half a second, averaged (Demucs' "shifts"):
        # less of the singer is left in the other stems
        sh = int(msr * 0.5)
        a = self._separate(model, x, msr, dev)
        b = self._separate(model, torch.nn.functional.pad(x, (sh, 0)), msr, dev)[..., sh:]
        out = (a + b) / 2 * std + mean / 4
        model.to("cpu")
        mm.soft_empty_cache()
        names = list(getattr(_DEMUCS["model"], "sources", None) or ["drums", "bass", "other", "vocals"])
        stems = {name: out[i] for i, name in enumerate(names)}
        mix = w[0][:2] if w[0].shape[0] >= 2 else w[0].repeat(2, 1)
        res = []
        for name in ("drums", "bass", "other", "vocals"):
            s = stems[name]
            if sr != msr:
                s = torchaudio.functional.resample(s, msr, sr)
            s = s[..., :mix.shape[-1]]
            if s.shape[-1] < mix.shape[-1]:
                s = torch.nn.functional.pad(s, (0, mix.shape[-1] - s.shape[-1]))
            res.append(s)
        res.append(mix.float() - res[3])
        # batch 39: MelBand RoFormer leaves about 20 dB less singer in the instrumental than Demucs
        if vocals is not None and instrumental is not None:
            n = mix.shape[-1]
            res[3] = self._fit(vocals, sr, n)
            res[4] = self._fit(instrumental, sr, n)
            print("[Concept] Split Stems: vocals and instrumental from the vocal model, drums/bass/other from Demucs")
        # one gain for all, so they still add up; a stem's peaks can pass 0 dB even when the mix does not
        peak = max(float(t.abs().max()) for t in res)
        g = min(1.0, 0.98 / peak) if peak > 0 else 1.0
        return tuple(_out((t * g).unsqueeze(0), sr) for t in res)

    @staticmethod
    def _separate(model, x, msr, dev):
        seg, overlap = int(msr * 10), int(msr * 1)
        n = x.shape[-1]
        out = torch.zeros((4, 2, n))
        weight = torch.zeros(n)
        fade = torch.ones(seg)
        ramp = torch.linspace(0, 1, overlap)
        fade[:overlap], fade[-overlap:] = ramp, ramp.flip(0)
        start = 0
        with torch.no_grad():
            while start < n:
                end = min(n, start + seg)
                chunk = x[:, start:end]
                if chunk.shape[-1] < seg:
                    chunk = torch.nn.functional.pad(chunk, (0, seg - chunk.shape[-1]))
                y = model(chunk.unsqueeze(0).to(dev))[0].float().cpu()[..., :end - start]
                f = fade[:end - start].clone()
                if start == 0:
                    f[:overlap] = 1
                if end == n:  # no fade-out at the end, but keep the fade-in of a short last chunk (a jump otherwise)
                    f[overlap if start else 0:] = 1
                out[..., start:end] += y * f
                weight[start:end] += f
                if end == n:
                    break
                start = end - overlap
        return out / weight.clamp(min=1e-8)


NODE_CLASS_MAPPINGS = {
    "ConceptAudioDeclick": ConceptAudioDeclick,
    "ConceptAudioSeamMask": ConceptAudioSeamMask,
    "ConceptAudioPasteSeams": ConceptAudioPasteSeams,
    "ConceptAudioRangeMask": ConceptAudioRangeMask,
    "ConceptAudioPasteRange": ConceptAudioPasteRange,
    "ConceptAudioPitchTempo": ConceptAudioPitchTempo,
    "ConceptStemSplit": ConceptStemSplit,
    "ConceptAudioJoin": ConceptAudioJoin,
    "ConceptAudioUnique": ConceptAudioUnique,
    "ConceptAudioFinish": ConceptAudioFinish,
    "ConceptAudioMatch": ConceptAudioMatch,
    "ConceptAudioTreble": ConceptAudioTreble,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "ConceptAudioDeclick": "Fix Pops and Clicks",
    "ConceptAudioSeamMask": "Seam Mask (audio)",
    "ConceptAudioPasteSeams": "Paste Seams Back",
    "ConceptAudioRangeMask": "Retake Part: mask (audio)",
    "ConceptAudioPasteRange": "Retake Part: paste back (audio)",
    "ConceptAudioPitchTempo": "Change Key / Tempo",
    "ConceptStemSplit": "Split Stems (HDemucs)",
    "ConceptAudioJoin": "Join Clip + New Sound",
    "ConceptAudioUnique": "Unique Length (cache fix)",
    "ConceptAudioFinish": "Finish Audio (level, fades)",
    "ConceptAudioMatch": "Match to Input (rate, start, length, level)",
    "ConceptAudioTreble": "Treble Shelf (brighten)",
}
