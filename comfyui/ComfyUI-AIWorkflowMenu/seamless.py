"""Seamless tiling nodes (Comfy UI app, batch 28).

Patching the joins of a finished picture (shift by half, repaint a band) leaves lines and
darker bands. These make the model draw a picture that tiles in the first place:

  Seamless Model (wrap-around)   every time the model is called, the latent is rolled by a
                                 random amount (wrapping around the edges) and rolled back
                                 afterwards. Over the steps every spot spends time in the middle
                                 of the picture, so nothing is ever drawn "at an edge": the
                                 result continues across the edges. Works for any model (also
                                 transformer models such as Z-Image, where padding tricks do not
                                 apply). Direction: both, horizontal (x) or vertical (y).
  VAE Decode (Seamless)          decodes with the latent wrapped around by a few latent pixels
                                 on each side and crops them off again, so the edges are decoded
                                 with the pixels from the other side as their neighbours.
  Wrap Pad / Wrap Crop           around a step that knows nothing about tiling (an upscale model):
                                 the picture gets a border copied from its other side first, and the
                                 (enlarged) border is cut off again afterwards. Direction "auto" looks
                                 which sides of the picture tile and gives only those a border.
  Resize (tiling kept)           a new size without a line at the join: the edge pixels are worked out
                                 with the other side as their neighbours, on the sides that tile.
"""
import numpy as np
import torch
import torch.nn.functional as F


def step_seed(seed, timestep):
    """The roll's random seed for one model call: the node's seed and the call's timestep."""
    try:
        t = float(timestep.flatten()[0]) if torch.is_tensor(timestep) else float(timestep)
    except (TypeError, ValueError, IndexError):
        t = 0.0
    return (int(seed) * 1000003 + int(round(t * 1000))) % (2 ** 63)


class ConceptSeamlessModel:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "model": ("MODEL",),
            "direction": (["both", "x", "y"], {"default": "both"}),
            "seed": ("INT", {"default": 0, "min": 0, "max": 0xFFFFFFFFFFFFFFFF}),
        }}

    RETURN_TYPES = ("MODEL",)
    FUNCTION = "patch"
    CATEGORY = "concept/seamless"
    DESCRIPTION = "Makes the model draw a picture that tiles: the latent is rolled (wrapping around) by a random amount on every call."

    def patch(self, model, direction, seed):
        m = model.clone()
        rx = direction in ("both", "x")
        ry = direction in ("both", "y")
        previous = m.model_options.get("model_function_wrapper")

        def wrapper(apply_model, args):
            x = args["input"]
            h, w = x.shape[-2], x.shape[-1]
            # batch 43: a generator per call, from the seed and this step's timestep: the patched model is
            # cached between runs, and one generator kept across them gave a new picture for the same seed
            gen = torch.Generator().manual_seed(step_seed(seed, args.get("timestep")))
            dy = int(torch.randint(0, h, (1,), generator=gen)) if ry else 0
            dx = int(torch.randint(0, w, (1,), generator=gen)) if rx else 0

            def roll(t, sy, sx):
                if torch.is_tensor(t) and t.dim() >= 3 and t.shape[-2] == h and t.shape[-1] == w:
                    return torch.roll(t, shifts=(sy, sx), dims=(-2, -1))
                return t

            c = dict(args["c"])
            for k, v in list(c.items()):
                c[k] = roll(v, dy, dx)  # e.g. c_concat (inpaint / edit models) moves with the picture
            inp = roll(x, dy, dx)
            if previous is not None:
                out = previous(apply_model, {**args, "input": inp, "c": c})
            else:
                out = apply_model(inp, args["timestep"], **c)
            return roll(out, -dy, -dx)

        m.set_model_unet_function_wrapper(wrapper)
        return (m,)


class ConceptVAEDecodeSeamless:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "samples": ("LATENT",),
            "vae": ("VAE",),
            "direction": (["both", "x", "y"], {"default": "both"}),
            "wrap": ("INT", {"default": 8, "min": 1, "max": 64, "tooltip": "Latent pixels wrapped around on each side while decoding."}),
        }}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "decode"
    CATEGORY = "concept/seamless"
    DESCRIPTION = "VAE decode with wrap-around edges, so a tiling latent stays tiling as a picture."

    def decode(self, samples, vae, direction, wrap):
        s = samples["samples"]
        h, w = s.shape[-2], s.shape[-1]
        px = min(wrap, w) if direction in ("both", "x") else 0
        py = min(wrap, h) if direction in ("both", "y") else 0
        flat = s.reshape(-1, *s.shape[-3:]) if s.dim() > 4 else s
        padded = F.pad(flat, (px, px, py, py), mode="circular") if (px or py) else flat
        img = vae.decode(padded)
        if img.dim() == 5:  # some VAEs return [B, T, H, W, C]
            img = img.reshape(-1, *img.shape[-3:])
        fy = img.shape[1] // padded.shape[-2]  # pixels per latent pixel
        fx = img.shape[2] // padded.shape[-1]
        img = img[:, py * fy: img.shape[1] - py * fy, px * fx: img.shape[2] - px * fx, :]
        return (img,)


DIRECTIONS = ["both", "x", "y", "off", "auto"]


def tiles(image):
    """Which sides of a picture ([b,h,w,c]) go on at the other side: "both", "x", "y" or "off". The step across the
    join is compared with the usual step between neighbouring rows: 1.0 to 1.1 times that in a tile, over 2 in a photo."""
    a = image[..., :3].float()
    ok = []
    for d in (2, 1):
        if a.shape[d] < 8:
            ok.append(False)
            continue
        other = tuple(i for i in range(4) if i != d)
        steps = a.diff(dim=d).abs().mean(dim=other)
        join = (a.select(d, 0) - a.select(d, a.shape[d] - 1)).abs().mean()
        ok.append(bool(join <= 1.5 * steps.median() + 1e-4))
    return "both" if all(ok) else "x" if ok[0] else "y" if ok[1] else "off"


def wrap_px(direction, pixels, w, h):
    """Border (left/right, top/bottom) for a w x h picture; a border can be at most the picture itself."""
    return (min(pixels, w) if direction in ("both", "x") else 0, min(pixels, h) if direction in ("both", "y") else 0)


def overlap(image, dim, border):
    """Fades the start of the picture inside the border into the border past its end: both show the same spot. The outer
    quarter of the border, where a model may draw a rim, is not used."""
    n = border - border // 4
    if n < 2:
        return image
    size = image.shape[dim] - 2 * border
    t = (torch.arange(n, dtype=image.dtype, device=image.device) + 0.5) / n
    t = (t * t * (3 - 2 * t)).reshape([-1 if i == dim else 1 for i in range(image.dim())])
    out = image.clone()
    out.narrow(dim, border, n).copy_(image.narrow(dim, border + size, n) * (1 - t) + image.narrow(dim, border, n) * t)
    return out


class ConceptWrapPad:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "image": ("IMAGE",),
            "direction": (DIRECTIONS, {"default": "both"}),
            "pixels": ("INT", {"default": 32, "min": 0, "max": 1024, "tooltip": "Border added on each side that tiles."}),
        }}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "pad"
    CATEGORY = "concept/seamless"
    DESCRIPTION = "Adds a border copied from the other side of a tiling picture, so the next step (an upscale) sees what comes after each edge. Wrap Crop cuts it off again."

    def pad(self, image, direction, pixels):
        px, py = wrap_px(tiles(image) if direction == "auto" else direction, pixels, image.shape[2], image.shape[1])
        if not (px or py):
            return (image,)
        return (F.pad(image.movedim(-1, 1), (px, px, py, py), mode="circular").movedim(1, -1),)


class ConceptWrapCrop:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "image": ("IMAGE", {"tooltip": "The padded picture after the step, at any size."}),
            "original": ("IMAGE", {"tooltip": "The picture before Wrap Pad: its size tells how much the step enlarged it."}),
            "direction": (DIRECTIONS, {"default": "both"}),
            "pixels": ("INT", {"default": 32, "min": 0, "max": 1024, "tooltip": "The same border as in Wrap Pad."}),
        }, "optional": {
            "blend": ("BOOLEAN", {"default": False, "tooltip": "For a step that works out the picture as a whole (a material model): its two versions of the same spot, inside and in the border, are faded into each other, so the edges agree."}),
        }}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "crop"
    CATEGORY = "concept/seamless"
    DESCRIPTION = "Cuts the border Wrap Pad added off again, enlarged along with the picture."

    def crop(self, image, original, direction, pixels, blend=False):
        h, w = original.shape[1], original.shape[2]
        px, py = wrap_px(tiles(original) if direction == "auto" else direction, pixels, w, h)
        H, W = image.shape[1], image.shape[2]
        x, y = round(px * W / (w + 2 * px)), round(py * H / (h + 2 * py))
        if blend:
            image = overlap(overlap(image, 2, x), 1, y)
        return (image[:, y:H - y, x:W - x],)  # a mask-shaped map ([b,h,w]) too


class ConceptTileSides:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "image": ("IMAGE",),
            "direction": (DIRECTIONS, {"default": "auto"}),
        }}

    RETURN_TYPES = ("BOOLEAN", "BOOLEAN")
    RETURN_NAMES = ("tile_x", "tile_y")
    FUNCTION = "sides"
    CATEGORY = "concept/seamless"
    DESCRIPTION = "The two switches of ComfyUI's Seamless Tiling: on for the sides you pick, or (auto) for the sides of the picture that already match."

    def sides(self, image, direction):
        d = tiles(image) if direction == "auto" else direction
        return (d in ("both", "x"), d in ("both", "y"))


class ConceptTileResize:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "image": ("IMAGE",),
            "longer_edge": ("INT", {"default": 2048, "min": 16, "max": 16384}),
        }, "optional": {
            "width": ("INT", {"default": 0, "min": 0, "max": 16384, "tooltip": "With Height: this exact size instead of Longer edge. 0 = not used."}),
            "height": ("INT", {"default": 0, "min": 0, "max": 16384}),
        }}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "resize"
    CATEGORY = "concept/seamless"
    DESCRIPTION = "Resizes to a long side, or to an exact size (Lanczos). A picture that tiles still does afterwards; any other is resized as usual."

    def resize(self, image, longer_edge, width=0, height=0):
        from PIL import Image
        h, w = image.shape[1], image.shape[2]
        k = longer_edge / max(h, w)
        W, H = max(1, round(w * k)), max(1, round(h * k))
        if width > 0 and height > 0:
            W, H, k = width, height, min(width / w, height / h)
        if (W, H) == (w, h):
            return (image,)
        reach = 4 * max(1, int(np.ceil(1 / k)))  # Lanczos looks 3 pixels far, more when it makes the picture smaller
        px, py = wrap_px(tiles(image), reach, w, h)
        src = F.pad(image.movedim(-1, 1), (px, px, py, py), mode="circular").movedim(1, -1) if (px or py) else image
        out = []
        for a in src[..., :3].cpu().numpy():
            chans = [np.asarray(Image.fromarray(a[..., c].astype(np.float32), "F").resize((W, H), Image.LANCZOS, box=(px, py, px + w, py + h))) for c in range(a.shape[-1])]
            out.append(np.stack(chans, -1))
        return (torch.from_numpy(np.stack(out)).clamp(0, 1),)


NODE_CLASS_MAPPINGS = {
    "ConceptSeamlessModel": ConceptSeamlessModel,
    "ConceptVAEDecodeSeamless": ConceptVAEDecodeSeamless,
    "ConceptWrapPad": ConceptWrapPad,
    "ConceptWrapCrop": ConceptWrapCrop,
    "ConceptTileSides": ConceptTileSides,
    "ConceptTileResize": ConceptTileResize,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "ConceptSeamlessModel": "Seamless Model (wrap-around)",
    "ConceptVAEDecodeSeamless": "VAE Decode (Seamless)",
    "ConceptWrapPad": "Wrap Pad (tiling border on)",
    "ConceptWrapCrop": "Wrap Crop (tiling border off)",
    "ConceptTileSides": "Which Sides Tile",
    "ConceptTileResize": "Resize (tiling kept)",
}
