# nsfw_check.py - Kid mode's picture check (server/kidsafe.js starts this once and keeps it).
# -----------------------------------------------------------------------------
# A small image classifier (Falconsai/nsfw_image_detection, a ViT, Apache-2.0,
# about 340 MB, downloaded once into the Hugging Face cache) runs on the CPU, so
# it never takes GPU memory from ComfyUI. One picture takes about 0.15 s.
#
# It runs in ComfyUI's own Python (which already has torch + transformers); it
# installs nothing and touches nothing in ComfyUI.
#
# Protocol (one JSON object per line):
#   out  {"ready": true}                          once the model is loaded
#   in   {"id": 7, "paths": ["C:/.../a.png", ...]}  pictures (an animated GIF or
#                                                  WebP is checked frame by frame)
#   out  {"id": 7, "scores": [0.01, 0.97, ...]}     the "nsfw" score of each path
#                                                  (the highest of its frames)
#   out  {"id": 7, "error": "..."}                  when a file can't be read
# -----------------------------------------------------------------------------
import json
import sys

MODEL = "Falconsai/nsfw_image_detection"
MAX_FRAMES = 12


def say(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def frames_of(path, Image, ImageSequence):
    im = Image.open(path)
    n = getattr(im, "n_frames", 1) or 1
    if n <= 1:
        return [im.convert("RGB")]
    step = max(1, n // MAX_FRAMES)
    out = []
    for i, frame in enumerate(ImageSequence.Iterator(im)):
        if i % step == 0:
            out.append(frame.convert("RGB"))
        if len(out) >= MAX_FRAMES:
            break
    return out


def main():
    try:
        import torch
        from PIL import Image, ImageSequence
        from transformers import pipeline

        torch.set_num_threads(4)
        clf = pipeline("image-classification", model=MODEL, device="cpu")
    except Exception as e:  # noqa: BLE001 - reported to the app as the reason
        say({"ready": False, "error": f"{type(e).__name__}: {e}"})
        return
    say({"ready": True, "model": MODEL})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            continue
        rid = req.get("id")
        try:
            scores = []
            for p in req.get("paths", []):
                frames = frames_of(p, Image, ImageSequence)
                results = clf(frames)
                if frames and isinstance(results[0], dict):
                    results = [results]
                best = 0.0
                for r in results:
                    for item in r:
                        if item.get("label") == "nsfw":
                            best = max(best, float(item.get("score", 0)))
                scores.append(best)
            say({"id": rid, "scores": scores})
        except Exception as e:  # noqa: BLE001
            say({"id": rid, "error": f"{type(e).__name__}: {e}"})


if __name__ == "__main__":
    main()
