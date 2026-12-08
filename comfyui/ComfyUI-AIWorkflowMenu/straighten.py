"""Straighten nodes for Photo to Texture (Comfy UI app, batch 39).

  Perspective Correct (4 corners)  takes the four corners of the surface, marked in the
                                   app on the photo, and warps that quadrilateral to a
                                   straight-on rectangle. No corners: the photo passes through.
  Deskew (level lines)             finds the angle at which the picture's strongest straight
                                   lines (mortar, grout, plank joints) run level, rotates the
                                   picture by it and crops the empty corners away, keeping its
                                   size. A rotation cannot undo perspective: that is what the
                                   corners are for.

Tested 2026-12-07 on an angled brick photo: Qwen Image Edit alone left rows tilted up to
9 degrees and fanning; deskew alone levelled a plain tilt but left a 3 to 5 degree fan;
corners first, then deskew: level within about 0.5 degrees, fan 0 to 2.
"""
import math

import numpy as np
import torch
import torch.nn.functional as F


def parse_corners(text):
    """'x,y;x,y;x,y;x,y' in 0..1 of the picture's width and height -> [4, 2] or None."""
    try:
        pts = [[float(v) for v in p.split(",")] for p in str(text or "").replace(" ", "").split(";") if p]
    except ValueError:
        return None
    if len(pts) != 4 or any(len(p) != 2 for p in pts):
        return None
    return np.clip(np.array(pts, dtype=np.float64), -0.5, 1.5)


def order_corners(pts):
    """Top-left, top-right, bottom-right, bottom-left, whatever order they were marked in."""
    c = pts.mean(0)
    ang = np.arctan2(pts[:, 1] - c[1], pts[:, 0] - c[0])
    p = pts[np.argsort(ang)]  # clockwise on screen (y down), starting at the left-most angle
    start = int(np.argmin(p.sum(1)))  # top-left has the smallest x + y
    return np.roll(p, -start, axis=0)


def homography(src, dst):
    """3x3 H with H @ [x, y, 1] ~ dst for the four point pairs."""
    A = []
    for (x, y), (u, v) in zip(src, dst):
        A.append([x, y, 1, 0, 0, 0, -u * x, -u * y, -u])
        A.append([0, 0, 0, x, y, 1, -v * x, -v * y, -v])
    _, _, vt = np.linalg.svd(np.array(A))
    H = vt[-1].reshape(3, 3)
    return H / H[2, 2]


def warp_perspective(img, pts_px, out_w, out_h):
    """img [H, W, C] tensor; pts_px TL, TR, BR, BL in pixels -> [out_h, out_w, C]."""
    h, w = img.shape[:2]
    dst = np.array([[0, 0], [out_w - 1, 0], [out_w - 1, out_h - 1], [0, out_h - 1]], dtype=np.float64)
    Hinv = homography(dst, pts_px)  # output pixel -> source pixel
    ys, xs = np.mgrid[0:out_h, 0:out_w].astype(np.float64)
    q = Hinv @ np.stack([xs.ravel(), ys.ravel(), np.ones(xs.size)])
    sx, sy = q[0] / q[2], q[1] / q[2]
    grid = np.stack([sx / (w - 1) * 2 - 1, sy / (h - 1) * 2 - 1], -1).reshape(1, out_h, out_w, 2)
    src = img.permute(2, 0, 1).unsqueeze(0).float()
    out = F.grid_sample(src, torch.from_numpy(grid).float(), mode="bicubic", padding_mode="border", align_corners=True)
    return out[0].permute(1, 2, 0).clamp(0, 1)


def perspective_correct(img, corners):
    """img [H, W, C]; corners 0..1 -> straight-on picture of the marked area (or img)."""
    pts = parse_corners(corners)
    if pts is None:
        return img
    h, w = img.shape[:2]
    p = order_corners(pts * np.array([w - 1, h - 1]))
    top, bottom = np.linalg.norm(p[1] - p[0]), np.linalg.norm(p[2] - p[3])
    left, right = np.linalg.norm(p[3] - p[0]), np.linalg.norm(p[2] - p[1])
    out_w, out_h = int(round(max(top, bottom))), int(round(max(left, right)))
    if out_w < 16 or out_h < 16:
        return img
    # keep about the photo's pixel count, so a small marked area is not left tiny
    k = min(4.0, math.sqrt(h * w / float(out_w * out_h)))
    k = max(k, 1.0)
    return warp_perspective(img, p, int(out_w * k), int(out_h * k))


def _rotate(gray, deg):
    """gray [1, 1, H, W] rotated by deg (counter-clockwise on screen)."""
    a = math.radians(deg)
    theta = torch.tensor([[math.cos(a), -math.sin(a), 0.0], [math.sin(a), math.cos(a), 0.0]], dtype=gray.dtype).unsqueeze(0)
    grid = F.affine_grid(theta, list(gray.shape), align_corners=False)
    return F.grid_sample(gray, grid, mode="bilinear", padding_mode="zeros", align_corners=False)


def find_skew(img, max_deg=12.0):
    """Angle in degrees that levels the strongest straight lines (projection profiles of
    the edges, both directions, coarse then fine search)."""
    g = img[..., :3].float().mean(-1)
    h, w = g.shape
    s = 512.0 / max(h, w)
    g = F.interpolate(g[None, None], size=(max(32, int(h * s)), max(32, int(w * s))), mode="area")
    gy = (g[..., 2:, 1:-1] - g[..., :-2, 1:-1]).abs()  # horizontal lines
    gx = (g[..., 1:-1, 2:] - g[..., 1:-1, :-2]).abs()  # vertical lines
    # only the middle disc counts, so rotating does not move the frame into the score
    H, W = gy.shape[-2:]
    yy, xx = torch.meshgrid(torch.linspace(-1, 1, H), torch.linspace(-1, 1, W), indexing="ij")
    disc = ((yy ** 2 + xx ** 2) < 0.8).float()[None, None]

    def score(deg):
        ry, rx = _rotate(gy * disc, deg), _rotate(gx * disc, deg)
        py, px = ry.sum(-1).flatten(), rx.sum(-2).flatten()
        return float(py.var() / (py.mean() ** 2 + 1e-9) + px.var() / (px.mean() ** 2 + 1e-9))

    best = max(np.arange(-max_deg, max_deg + 1e-6, 0.5), key=score)
    best = max(np.arange(best - 0.5, best + 0.5 + 1e-6, 0.05), key=score)
    return float(best)


def deskew(img, max_deg=12.0, min_deg=0.2):
    """img [H, W, C] -> (levelled img of the same size, angle used)."""
    deg = find_skew(img, max_deg)
    if abs(deg) < min_deg or abs(abs(deg) - max_deg) < 0.3:  # nothing to do, or no clear lines
        return img, 0.0
    h, w = img.shape[:2]
    x = img.permute(2, 0, 1).unsqueeze(0).float()
    r = _rotate(x, deg)[0].permute(1, 2, 0)
    # largest centred rectangle of the same shape that holds no empty corner
    a = math.radians(abs(deg))
    k = 1.0 / (math.cos(a) + max(w / h, h / w) * math.sin(a))
    cw, ch = max(8, int(w * k)), max(8, int(h * k))
    y0, x0 = (h - ch) // 2, (w - cw) // 2
    crop = r[y0:y0 + ch, x0:x0 + cw].permute(2, 0, 1).unsqueeze(0)
    out = F.interpolate(crop, size=(h, w), mode="bicubic", align_corners=False)[0].permute(1, 2, 0)
    return out.clamp(0, 1), deg


class ConceptPerspective:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "image": ("IMAGE",),
            "corners": ("STRING", {"default": "", "tooltip": "x,y;x,y;x,y;x,y, each 0 to 1 of the picture's width and height, any order. Empty: no change."}),
        }}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "run"
    CATEGORY = "concept/image"
    DESCRIPTION = "Warps the area inside four marked corners to a straight-on rectangle. Empty corners: the picture passes through."

    def run(self, image, corners):
        if parse_corners(corners) is None:
            return (image,)
        outs = [perspective_correct(image[b], corners) for b in range(image.shape[0])]
        print(f"[Concept] Perspective: {image.shape[2]}x{image.shape[1]} -> {outs[0].shape[1]}x{outs[0].shape[0]}")
        return (torch.stack(outs),)


class ConceptDeskew:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "image": ("IMAGE",),
            "max_degrees": ("FLOAT", {"default": 12.0, "min": 1.0, "max": 30.0, "step": 0.5}),
        }}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "run"
    CATEGORY = "concept/image"
    DESCRIPTION = ("Levels the picture's strongest straight lines (mortar, grout, plank joints): rotates by the "
                   "angle found and crops the empty corners, keeping the size. Pictures with no clear lines pass through.")

    def run(self, image, max_degrees):
        outs = []
        for b in range(image.shape[0]):
            y, deg = deskew(image[b], max_degrees)
            print(f"[Concept] Deskew: {deg:+.2f} degrees")
            outs.append(y)
        return (torch.stack(outs),)


NODE_CLASS_MAPPINGS = {"ConceptPerspective": ConceptPerspective, "ConceptDeskew": ConceptDeskew}
NODE_DISPLAY_NAME_MAPPINGS = {"ConceptPerspective": "Perspective Correct (4 corners)", "ConceptDeskew": "Deskew (level lines)"}
