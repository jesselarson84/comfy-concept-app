"""Texture map helper node (Comfy UI app, CHORD fix).

ComfyUI-Chord returns its roughness, metalness and height maps as single-channel
tensors shaped [batch, height, width] (a mask's shape) on an IMAGE output. Save Image
copes with that, but the image nodes that build the AO and ORM maps (Image Blend,
Image Blur) expect [batch, height, width, channels] and fail. This node turns such a
grey map into a normal 3-channel IMAGE, and passes a normal image through unchanged.
"""
import torch


class ConceptGreyToImage:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"image": ("IMAGE",)}}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "convert"
    CATEGORY = "concept/texture"
    DESCRIPTION = "Turns a one-channel grey map (e.g. CHORD roughness, metalness or height) into a normal RGB image."

    def convert(self, image):
        t = image
        if t.dim() == 2:
            t = t.unsqueeze(0)
        if t.dim() == 3:
            t = t.unsqueeze(-1)
        if t.shape[-1] == 1:
            t = t.repeat(1, 1, 1, 3)
        elif t.shape[-1] > 3:
            t = t[..., :3]
        return (t.float().clamp(0, 1).contiguous(),)


NODE_CLASS_MAPPINGS = {"ConceptGreyToImage": ConceptGreyToImage}
NODE_DISPLAY_NAME_MAPPINGS = {"ConceptGreyToImage": "Grey Map to Image"}
