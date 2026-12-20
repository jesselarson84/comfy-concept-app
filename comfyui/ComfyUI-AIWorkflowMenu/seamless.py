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
"""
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


NODE_CLASS_MAPPINGS = {
    "ConceptSeamlessModel": ConceptSeamlessModel,
    "ConceptVAEDecodeSeamless": ConceptVAEDecodeSeamless,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "ConceptSeamlessModel": "Seamless Model (wrap-around)",
    "ConceptVAEDecodeSeamless": "VAE Decode (Seamless)",
}
