"""Pattern tile node (Comfy UI app, batch 37).

Make Seamless's Blend fades a picture over a shifted copy of itself. On a geometric pattern
(carpet, tiles, wallpaper) the two copies are out of step unless the pattern happens to
repeat at exactly the picture width, so the join shows ghosted shapes. An AI redraw does not
understand the geometry either. This node makes the crop fit the pattern instead:

  1. find the repeat: the autocorrelation of the picture (no AI) peaks where the pattern
     lines up with itself; the strongest near-horizontal and near-vertical peaks are the
     repeat across and down, and their angles show how far the photo is rotated or skewed;
  2. straighten: one affine warp turns those two repeats into exactly horizontal and vertical
     steps of a whole number of pixels (rotation, skew and a slight scale; not perspective);
  3. crop to whole repeats, so the left edge continues the right edge by construction;
  4. touch up: in a narrow band at each edge the pixels that really come next in the photo go over
     into the crop's own: the light as a fade, the detail along the cut where the two agree best
     (both copies are at the same point of the pattern, but no two real bricks are alike).

The tile is then scaled back to the picture's long side. Mode "auto" uses the pattern tile
only when a clear repeat is found and otherwise passes on the fallback (the Blend result);
"pattern" also accepts a weaker repeat.

"square" (Photo to Texture, whose result is resized to a square): the tile itself is made about
square, so that resize does not stretch the bricks. Off, the tile keeps the shape it comes out in.
"""
import math

import numpy as np
import torch
import torch.nn.functional as F

ANALYSIS = 384          # long side the repeat is measured at
MAX_TILT = 15.0         # degrees a repeat may lean from horizontal / vertical
MIN_SCORE = {"auto": 0.35, "pattern": 0.15}


def _gray(t):
    """[H, W, C] tensor -> [H, W] luminance."""
    if t.shape[-1] >= 3:
        return t[..., 0] * 0.299 + t[..., 1] * 0.587 + t[..., 2] * 0.114
    return t[..., 0]


def _resize(a, h, w, mode="area"):
    """[H, W] tensor -> [h, w]."""
    kw = {} if mode == "area" else {"align_corners": False}
    return F.interpolate(a[None, None], size=(int(h), int(w)), mode=mode, **kw)[0, 0]


def _prepare(gray):
    """Analysis copy: small, large-scale light removed, unit variance."""
    H, W = gray.shape
    s = ANALYSIS / max(H, W)
    h, w = max(16, round(H * s)), max(16, round(W * s))
    g = _resize(gray, h, w)
    light = _resize(_resize(g, 6, 6), h, w, "bilinear")
    g = g - light
    g = g - g.mean()
    g = g / (g.std() + 1e-6)
    return g.double().cpu().numpy(), (W / w, H / h)


def autocorr(g):
    """Normalised autocorrelation, lag (0, 0) at [H, W] of a [2H, 2W] map (1 = perfect match)."""
    H, W = g.shape
    f = np.fft.rfft2(g, s=(2 * H, 2 * W))
    ac = np.fft.irfft2(np.abs(f) ** 2, s=(2 * H, 2 * W))
    o = np.fft.rfft2(np.ones_like(g), s=(2 * H, 2 * W))
    cnt = np.fft.irfft2(np.abs(o) ** 2, s=(2 * H, 2 * W))
    ac = np.fft.fftshift(ac / np.maximum(cnt, 1.0))
    return ac / ac[H, W]


def _peaks(ac, H, W):
    """Local maxima of the autocorrelation as (dx, dy, value), lag 0 and tiny lags left out."""
    r = 3
    pad = np.pad(ac, r, mode="constant", constant_values=-np.inf)
    is_max = np.ones_like(ac, dtype=bool)
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            if dx or dy:
                is_max &= ac >= pad[r + dy: r + dy + ac.shape[0], r + dx: r + dx + ac.shape[1]]
    ys, xs = np.nonzero(is_max)
    dx, dy = xs - W, ys - H
    keep = (np.hypot(dx, dy) >= max(8, 0.05 * min(H, W))) & (np.abs(dx) <= 0.75 * W) & (np.abs(dy) <= 0.75 * H)
    return [(int(a), int(b), float(ac[b + H, a + W])) for a, b in zip(dx[keep], dy[keep])]


def _refine(ac, H, W, dx, dy):
    """Sub-pixel peak position (parabola through the neighbours)."""
    y, x = dy + H, dx + W

    def off(m, c, p):
        d = m - 2 * c + p
        return 0.0 if abs(d) < 1e-12 else max(-0.5, min(0.5, 0.5 * (m - p) / d))

    ox = off(ac[y, x - 1], ac[y, x], ac[y, x + 1]) if 0 < x < ac.shape[1] - 1 else 0.0
    oy = off(ac[y - 1, x], ac[y, x], ac[y + 1, x]) if 0 < y < ac.shape[0] - 1 else 0.0
    return dx + ox, dy + oy


def find_repeat(g, axis):
    """Repeat vector along 'x' or 'y' in analysis pixels: (vx, vy, score) or None.

    g is one analysis copy or a list of them (one per colour channel). Batch 38: in gray a blue
    dot and a yellow diamond of the same brightness look alike, so a wallpaper that alternates
    them was cut at half its real repeat; the channels' autocorrelations are averaged instead."""
    gs = g if isinstance(g, (list, tuple)) else [g]
    H, W = gs[0].shape
    ac = sum(autocorr(x) for x in gs) / len(gs)
    cands = []
    for dx, dy, v in _peaks(ac, H, W):
        if axis == "x":
            if dx <= 0:
                continue
            tilt = math.degrees(math.atan2(abs(dy), dx))
        else:
            if dy <= 0:
                continue
            tilt = math.degrees(math.atan2(abs(dx), dy))
        if tilt <= MAX_TILT:
            cands.append((dx, dy, v))
    if not cands:
        return None
    best = max(c[2] for c in cands)
    if best <= 0:
        return None
    # the shortest repeat that is nearly as strong as the best (not a multiple of it); with the colour
    # channels a half repeat (blue dot onto yellow diamond) scores clearly lower, so "nearly" is 90 %
    dx, dy, v = min((c for c in cands if c[2] >= 0.9 * best), key=lambda c: math.hypot(c[0], c[1]))
    rx, ry = _refine(ac, H, W, dx, dy)
    return rx, ry, v


def _warp(img, Minv, out_h, out_w, src_c, dst_c):
    """Inverse-map warp: source pixel = Minv @ (dest - dst_c) + src_c. img [C, H, W]."""
    C, H, W = img.shape
    ys, xs = torch.meshgrid(torch.arange(out_h, dtype=torch.float64), torch.arange(out_w, dtype=torch.float64), indexing="ij")
    qx, qy = xs - dst_c[0], ys - dst_c[1]
    px = Minv[0, 0] * qx + Minv[0, 1] * qy + src_c[0]
    py = Minv[1, 0] * qx + Minv[1, 1] * qy + src_c[1]
    grid = torch.stack([px / (W - 1) * 2 - 1, py / (H - 1) * 2 - 1], dim=-1).float()[None].to(img.device)
    out = F.grid_sample(img[None], grid, mode="bicubic", padding_mode="border", align_corners=True)[0]
    ok = ((px >= 0) & (px <= W - 1) & (py >= 0) & (py <= H - 1)).to(img.device)
    return out.clamp(0, 1), ok


def _valid_rect(ok):
    """A large axis-aligned rectangle inside the valid area: (x0, y0, x1, y1), exclusive ends."""
    rows = ok.all(dim=1).nonzero()
    cols = ok.all(dim=0).nonzero()
    oky = ok.any(dim=1).nonzero()
    okx = ok.any(dim=0).nonzero()
    if not len(oky) or not len(okx):
        return None
    # start from the bounding box of the valid area and shrink until every corner region is valid
    x0, x1 = int(okx[0]), int(okx[-1]) + 1
    y0, y1 = int(oky[0]), int(oky[-1]) + 1
    for _ in range(4096):
        sub = ok[y0:y1, x0:x1]
        if sub.numel() == 0:
            return None
        if bool(sub.all()):
            return x0, y0, x1, y1
        # shrink the side with the most invalid pixels
        bad = [(~sub[:, 0]).sum(), (~sub[:, -1]).sum(), (~sub[0, :]).sum(), (~sub[-1, :]).sum()]
        i = int(torch.stack(bad).argmax())
        if i == 0:
            x0 += 1
        elif i == 1:
            x1 -= 1
        elif i == 2:
            y0 += 1
        else:
            y1 -= 1
    return None if not len(rows) or not len(cols) else (int(cols[0]), int(rows[0]), int(cols[-1]) + 1, int(rows[-1]) + 1)


def _repeats(span, period):
    """How many whole repeats fit in span with room left for the join: half a repeat when there are plenty
    (a join in a few pixels is a visible line on bricks of different colours), else what there is."""
    if span < period + 4:
        return 1
    n = max(1, int((span - max(4, round(0.05 * period))) // period))
    return n - 1 if n >= 4 and span - n * period < 0.5 * period else n


def square_plan(span_x, span_y, Lx, Ly):
    """Repeats to crop (nx, ny) and copies of that crop to lay side by side (a, b) for a tile that is
    about square (within 5 %, else as near as it gets), from at least half of the usable photo."""
    mx, my = _repeats(span_x, Lx), _repeats(span_y, Ly)
    c = [(abs(math.log(nx * a * Lx / (ny * b * Ly))), a * b, -nx * ny, (nx, ny, a, b))
         for nx in range(1, mx + 1) for ny in range(1, my + 1) if 2 * nx * ny >= mx * my for a in (1, 2, 3) for b in (1, 2, 3)]
    near = [x for x in c if x[0] <= 0.05]
    return min(near, key=lambda x: (x[1], x[2], x[0]))[3] if near else min(c)[3]


def _centre_crop(tile, w, h):
    """[C, H, W] cut to at most w x h around its middle."""
    H, W = tile.shape[1:]
    w, h = min(w, W), min(h, H)
    y, x = (H - h) // 2, (W - w) // 2
    return tile[:, y:y + h, x:x + w]


def _place(gray, lo, hi, period, axis, other, most=None):
    """Crop along one axis: (start, length, band) of whole repeats, placed where the edge matches best.

    The length may differ from n repeats by a few pixels: a photo is never perfectly flat, so the
    repeat is a little longer on one side than the other, and the join only has to match locally.
    most: use at most this many repeats.
    """
    span = hi - lo
    if span < period:
        return None
    n = min(_repeats(span, period), most or 10 ** 6)
    slack = max(2, round(0.03 * period))
    o0, o1 = other
    best = None
    for d in range(-slack, slack + 1):
        length = n * period + d
        band = int(min(round(0.12 * length), length // 3, span - length))
        if length < 8 or band < 0:
            continue
        k = max(1, min(band, 16))
        for s in range(lo, hi - length - band + 1, 2):
            if axis == "x":
                a = gray[o0:o1, s:s + k]
                b = gray[o0:o1, s + length:s + length + k]
            else:
                a = gray[s:s + k, o0:o1]
                b = gray[s + length:s + length + k, o0:o1]
            e = float((a - b).abs().mean())
            if best is None or e < best[0]:
                best = (e, s, length, band)
    return None if best is None else best[1:]


def _highpass(gray):
    """Gray picture minus its large-scale light (for matching the two sides of a join)."""
    h, w = gray.shape
    return gray - _resize(_resize(gray, max(2, h // 64), max(2, w // 64)), h, w, "bilinear")


def _seam_shift(gh, a, b, axis, lo, hi, maxs, k):
    """How far the strip after the crop (at b) is displaced along the join from the crop's first
    strip (at a), as a straight line over the join: (offset, slope) in pixels. A photo taken at a
    slight angle stretches one side of the pattern more than the other, so the two sides of a join
    are a few pixels apart and would ghost when faded together."""
    n = hi - lo
    win = max(48, n // 6)
    pts = []
    for w0 in range(lo + maxs, hi - maxs - win + 1, max(16, win // 2)):
        if axis == "y":   # top/bottom join: shift along x
            A = gh[a:a + k, w0:w0 + win]
            errs = [float((A - gh[b:b + k, w0 + d:w0 + d + win]).abs().mean()) for d in range(-maxs, maxs + 1)]
        else:             # left/right join: shift along y
            A = gh[w0:w0 + win, a:a + k]
            errs = [float((A - gh[w0 + d:w0 + d + win, b:b + k]).abs().mean()) for d in range(-maxs, maxs + 1)]
        e = np.array(errs)
        i = int(e.argmin())
        if 0 < i < len(e) - 1:   # sub-pixel
            den = e[i - 1] - 2 * e[i] + e[i + 1]
            off = 0.0 if den <= 1e-12 else max(-0.5, min(0.5, 0.5 * (e[i - 1] - e[i + 1]) / den))
        else:
            off = 0.0
        gain = (np.median(e) - e[i]) / (np.median(e) + 1e-9)   # how clearly this shift wins
        if gain > 0.05:
            pts.append((w0 + win / 2 - lo, i - maxs + off, gain))
    if not pts:
        return 0.0, 0.0
    x = np.array([p[0] for p in pts]); y = np.array([p[1] for p in pts]); wt = np.array([p[2] for p in pts])
    if len(pts) < 3:
        return float((y * wt).sum() / wt.sum()), 0.0
    X = np.stack([np.ones_like(x), x], 1) * wt[:, None]
    c, *_ = np.linalg.lstsq(X, y * wt, rcond=None)
    return float(c[0]), float(c[1])


def _smooth(n, device):
    t = (torch.arange(n, dtype=torch.float32, device=device) + 0.5) / max(n, 1)
    return t * t * (3 - 2 * t)


def _join_band(own, nxt, feather=6):
    """The band [C, n, b] at the start of the tile: at its first column the pixels that really come next in the
    photo (nxt), at its last the tile's own. The large-scale light fades over the whole band; the detail changes
    over along the cut where the two agree best. Real bricks differ in length and colour, so fading the
    detail too left half-transparent doubled bricks."""
    C, n, b = own.shape
    t = _smooth(b, own.device)[None, None, :]
    if b < 3 * feather or n < 8:
        return nxt * (1 - t) + own * t

    def low(x):
        return F.interpolate(F.interpolate(x[None], size=(max(2, n // 64), max(2, b // 64)), mode="area"), size=(n, b), mode="bilinear", align_corners=False)[0]
    lo, ln = low(own), low(nxt)
    ho, hn = own - lo, nxt - ln
    err = ((ho - hn) ** 2).sum(0)
    err = F.avg_pool2d(err[None, None], 5, stride=1, padding=2, count_include_pad=False)[0, 0].double().cpu().numpy()
    err[:, :feather] = err[:, b - feather:] = 1e6     # the cut stays inside: both ends of the band must be pure
    path = torch.from_numpy(_min_cut(err)).to(own.device).float()
    w = ((torch.arange(b, device=own.device, dtype=torch.float32)[None, :] - path[:, None]) / feather + 0.5).clamp(0, 1)
    w = (w * w * (3 - 2 * w))[None]
    return (ln * (1 - t) + lo * t + hn * (1 - w) + ho * w).clamp(0, 1)


def _rescale_tiling(tile, long_side, tx, ty):
    """[C, h, w] tile -> long side = long_side, resampled with its wrap-around neighbours."""
    C, h, w = tile.shape
    s = long_side / max(h, w)
    H, W = max(1, round(h * s)), max(1, round(w * s))
    if (H, W) == (h, w):
        return tile
    rx, ry = (3 if tx else 1), (3 if ty else 1)
    big = tile.repeat(1, ry, rx)
    big = F.interpolate(big[None], size=(H * ry, W * rx), mode="bicubic", align_corners=False)[0].clamp(0, 1)
    return big[:, (ry // 2) * H:(ry // 2) * H + H, (rx // 2) * W:(rx // 2) * W + W]


def pattern_tile(img, direction="both", mode="auto", square=False):
    """[H, W, C] tensor (0-1) -> ([h, w, C] tile, report) or (None, report) when no repeat is found."""
    tx, ty = direction in ("both", "x"), direction in ("both", "y")
    H, W, C = img.shape
    g, (sx, sy) = _prepare(_gray(img).float())
    if C >= 3:   # colour: one analysis copy per channel (a flat channel adds nothing, so it is left out)
        chans = [_prepare(img[..., c].float())[0] for c in range(3) if float(img[..., c].std()) > 1e-3]
        g = chans or g
    need = MIN_SCORE.get(mode, MIN_SCORE["auto"])
    rh = find_repeat(g, "x") if tx else None
    rv = find_repeat(g, "y") if ty else None
    report = f"repeat x={rh and (round(rh[0] * sx, 1), round(rh[1] * sy, 1), round(rh[2], 2))} y={rv and (round(rv[0] * sx, 1), round(rv[1] * sy, 1), round(rv[2], 2))}"
    if (tx and (rh is None or rh[2] < need)) or (ty and (rv is None or rv[2] < need)):
        return None, report + f" -> no clear repeat (needs {need})"

    # repeat vectors in picture pixels; a direction that does not tile keeps its axis (rotated with the other)
    if rh:
        h = np.array([rh[0] * sx, rh[1] * sy])
    if rv:
        v = np.array([rv[0] * sx, rv[1] * sy])
    if not rh:
        h = np.array([v[1], -v[0]]) / np.linalg.norm(v)
    if not rv:
        v = np.array([-h[1], h[0]]) / np.linalg.norm(h)
    Lx = max(8, round(float(np.linalg.norm(h)))) if tx else 1
    Ly = max(8, round(float(np.linalg.norm(v)))) if ty else 1
    A = np.array([[h[0], v[0]], [h[1], v[1]]])
    if abs(np.linalg.det(A)) < 1e-6:
        return None, report + " -> repeats are parallel"
    M = np.diag([Lx, Ly]) @ np.linalg.inv(A)        # picture offsets -> straightened offsets
    Minv = torch.tensor(np.linalg.inv(M), dtype=torch.float64)
    corners = np.array([[0, 0], [W - 1, 0], [0, H - 1], [W - 1, H - 1]], dtype=np.float64) - [(W - 1) / 2, (H - 1) / 2]
    q = corners @ M.T
    out_w = int(math.ceil(q[:, 0].max() - q[:, 0].min())) + 1
    out_h = int(math.ceil(q[:, 1].max() - q[:, 1].min())) + 1
    if out_w * out_h > 64e6:
        return None, report + " -> straightened picture too large"
    chw = img.permute(2, 0, 1).float()
    warped, ok = _warp(chw, Minv, out_h, out_w, ((W - 1) / 2, (H - 1) / 2), ((out_w - 1) / 2, (out_h - 1) / 2))
    rect = _valid_rect(ok)
    if rect is None:
        return None, report + " -> nothing left after straightening"
    x0, y0, x1, y1 = rect
    gw = _highpass(_gray(warped.permute(1, 2, 0)))
    nx, ny, ca, cb = None, None, 1, 1
    if square and tx and ty:
        nx, ny, ca, cb = square_plan(x1 - x0, y1 - y0, Lx, Ly)
    elif square and tx:      # the side that does not tile is cut to match, so the other may not be longer
        nx = max(1, (y1 - y0) // Lx)
    elif square and ty:
        ny = max(1, (x1 - x0) // Ly)

    if ty:
        py = _place(gw, y0, y1, Ly, "y", (x0, x1), ny)
        if py is None:
            return None, report + f" -> picture shorter than one repeat ({y1 - y0} < {Ly})"
        cy, ch, by = py
    else:
        cy, ch, by = y0, y1 - y0, 0
    if tx:
        px = _place(gw, x0, x1, Lx, "x", (cy, cy + ch), nx)
        if px is None:
            return None, report + f" -> picture narrower than one repeat ({x1 - x0} < {Lx})"
        cx, cw, bx = px
    else:
        cx, cw, bx = x0, x1 - x0, 0

    # Line up the two sides of each join: the end of the crop (and the strip after it) is eased
    # along the join, over the last third of the tile, until the strip after the crop sits exactly
    # where the crop's own first strip is. Then fading the two together leaves no ghost.
    eh, ew = ch + by, cw + bx
    ys = torch.arange(eh, dtype=torch.float64)
    xs = torch.arange(ew, dtype=torch.float64)
    dxm = torch.zeros(eh, ew, dtype=torch.float64)
    dym = torch.zeros(eh, ew, dtype=torch.float64)
    k = 16
    if ty and by:
        maxs = max(2, round(min(0.06 * (Lx if tx else Ly), 0.015 * max(H, W))))   # a photo's tilt is a few pixels; more would lock onto the next row of bricks
        if True:  # windows stay inside the crop and its extension
            a0, sl = _seam_shift(gw, cy, cy + ch, "y", cx, cx + ew, maxs, min(k, by))
            ramp = ((ys - ch * 2 / 3) / (ch / 3)).clamp(0, 1)
            ramp = ramp * ramp * (3 - 2 * ramp)
            dxm += ramp[:, None] * (a0 + sl * xs)[None, :]
            report += f", top/bottom join shift {a0:+.1f}{sl * ew:+.1f}px"
    if tx and bx:
        maxs = max(2, round(min(0.06 * (Ly if ty else Lx), 0.015 * max(H, W))))
        if True:
            a0, sl = _seam_shift(gw, cx, cx + cw, "x", cy, cy + eh, maxs, min(k, bx))
            ramp = ((xs - cw * 2 / 3) / (cw / 3)).clamp(0, 1)
            ramp = ramp * ramp * (3 - 2 * ramp)
            dym += ramp[None, :] * (a0 + sl * ys)[:, None]
            report += f", left/right join shift {a0:+.1f}{sl * eh:+.1f}px"
    gx = (cx + xs[None, :] + dxm).clamp(0, out_w - 1)
    gy = (cy + ys[:, None] + dym).clamp(0, out_h - 1)
    grid = torch.stack([gx / (out_w - 1) * 2 - 1, gy / (out_h - 1) * 2 - 1], dim=-1).float()[None].to(warped.device)
    reg = F.grid_sample(warped[None], grid, mode="bicubic", padding_mode="border", align_corners=True)[0].clamp(0, 1)
    if by:
        reg[:, :by, :] = _join_band(reg[:, :by, :].transpose(1, 2), reg[:, ch:ch + by, :].transpose(1, 2)).transpose(1, 2)
    reg = reg[:, :ch, :]
    if bx:
        reg[:, :, :bx] = _join_band(reg[:, :, :bx], reg[:, :, cw:cw + bx])
    tile = reg[:, :, :cw]
    report += f" -> straightened {out_w}x{out_h}, tile {cw}x{ch} ({round(cw / Lx) if tx else '-'} x {round(ch / Ly) if ty else '-'} repeats), edge bands {bx}/{by} px"
    if square and tx and ty:
        tile = tile.repeat(1, cb, ca)
        report += f", {ca} x {cb} copies"
    elif square:
        tile = _centre_crop(tile, cw if tx else ch, cw if tx else ch)
    tile = _rescale_tiling(tile, max(H, W), tx, ty)
    return tile.permute(1, 2, 0), report


def _min_cut(err):
    """Cheapest top-to-bottom path through err [n, b] (one column per row, steps of at most one):
    the column of the path in each row."""
    n, b = err.shape
    cost = err.copy()
    back = np.zeros((n, b), dtype=np.int64)
    for i in range(1, n):
        prev = cost[i - 1]
        left = np.concatenate(([np.inf], prev[:-1]))
        right = np.concatenate((prev[1:], [np.inf]))
        stack = np.stack([left, prev, right])
        k = stack.argmin(0)
        cost[i] += stack[k, np.arange(b)]
        back[i] = np.arange(b) + k - 1
    path = np.zeros(n, dtype=np.int64)
    path[-1] = int(cost[-1].argmin())
    for i in range(n - 1, 0, -1):
        path[i - 1] = back[i, path[i]]
    return path


def _cut_wrap_x(img, band, feather=6):
    """[C, H, W] -> [C, H, W - band] that wraps left-right. The columns just past the new right edge
    are the ones that really come next in the photo; they replace the start of the tile up to a
    cut that runs where the two agree best (no fade of two different places, so nothing is doubled
    or ghosted), with a short fade across the cut."""
    C, H, W = img.shape
    Wt = W - band
    own = img[:, :, :band]
    nxt = img[:, :, Wt:]
    err = ((own - nxt) ** 2).sum(0)
    err = F.avg_pool2d(err[None, None], 5, stride=1, padding=2, count_include_pad=False)[0, 0]
    path = torch.from_numpy(_min_cut(err.double().cpu().numpy())).to(img.device).float()
    xs = torch.arange(band, device=img.device, dtype=torch.float32)[None, :]
    w = ((xs - path[:, None]) / feather + 0.5).clamp(0, 1)           # 0 = next, 1 = own
    w = w * w * (3 - 2 * w)
    out = img[:, :, :Wt].clone()
    out[:, :, :band] = nxt * (1 - w)[None] + own * w[None]
    return out


def cut_tile(img, direction="both", square=False):
    """[H, W, C] tensor -> [H', W', C] tile for a texture with no repeat (concrete, gravel, fabric):
    cropped a little and joined along the best cuts, then scaled back to the long side."""
    tx, ty = direction in ("both", "x"), direction in ("both", "y")
    H, W, C = img.shape
    t = img.permute(2, 0, 1).float()
    if square:
        t = _centre_crop(t, min(H, W), min(H, W))
    if tx:
        t = _cut_wrap_x(t, max(8, round(0.12 * t.shape[2])))
    if ty:
        t = _cut_wrap_x(t.transpose(1, 2), max(8, round(0.12 * t.shape[1]))).transpose(1, 2)
    if square:   # one direction only: the other side is still as long as before
        t = _centre_crop(t, min(t.shape[1:]), min(t.shape[1:]))
    return _rescale_tiling(t, max(H, W), tx, ty).permute(1, 2, 0)


def same_size(tiles):
    """Batch 43: tiles of a batch come out in different sizes (whole repeats); a batch needs one
    size, so the others are resized to the first one's (they used to be dropped)."""
    h, w = tiles[0].shape[0], tiles[0].shape[1]
    out = []
    for t in tiles:
        if t.shape[0] != h or t.shape[1] != w:
            t = F.interpolate(t.permute(2, 0, 1).unsqueeze(0).float(), size=(h, w), mode="bilinear", align_corners=False).squeeze(0).permute(1, 2, 0)
        if t.shape[2] != tiles[0].shape[2]:  # channel count (RGB / RGBA) as the first tile
            c = tiles[0].shape[2]
            t = t[..., :c] if t.shape[2] > c else torch.cat([t, torch.ones_like(t[..., :1]).expand(-1, -1, c - t.shape[2])], 2)
        out.append(t.to(device=tiles[0].device, dtype=tiles[0].dtype))
    return out


class ConceptPatternTile:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "image": ("IMAGE",),
            "direction": (["both", "x", "y"], {"default": "both"}),
            "mode": (["auto", "pattern", "cut"], {"default": "auto", "tooltip": "auto: the pattern tile for a clear repeat, else the cut join. pattern: also a weaker repeat. cut: always the cut join (no repeat search)."}),
        }, "optional": {
            "fallback": ("IMAGE", {"tooltip": "Older graphs: used when no clear repeat is found. Without it the cut join is used."}),
            "square": ("BOOLEAN", {"default": False, "tooltip": "Make the tile about square (fewer repeats, or copies side by side), for a result that is resized to a square."}),
        }}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "tile"
    CATEGORY = "concept/seamless"
    DESCRIPTION = "Makes a texture tile: a geometric pattern is straightened and cropped to whole repeats; anything else is cropped a little and joined along the best cut."

    def tile(self, image, direction, mode, fallback=None, square=False):
        outs = []
        for i in range(image.shape[0]):
            t, report = (None, "cut join") if mode == "cut" else pattern_tile(image[i], direction, mode, square)
            if t is None:
                if fallback is not None and fallback.shape[0] > 0:
                    # batch 43: only this picture takes the fallback (it used to replace the whole batch)
                    t = fallback[min(i, fallback.shape[0] - 1)]
                    report += " -> fallback"
                else:
                    t = cut_tile(image[i], direction, square)
                    report += " -> cut join"
            print(f"[Pattern tile] {report}")
            outs.append(t)
        return (torch.stack(same_size(outs)).to(image.dtype),)


NODE_CLASS_MAPPINGS = {"ConceptPatternTile": ConceptPatternTile}
NODE_DISPLAY_NAME_MAPPINGS = {"ConceptPatternTile": "Pattern Tile (whole repeats)"}
