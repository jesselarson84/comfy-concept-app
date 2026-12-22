"""Video helper node (Comfy UI app).

  Motion Frames   reads a motion video at the frame rate of the clip that is being made: result frame i
                  is what the video shows at i / fps seconds. Taking the first N frames instead played a
                  60 fps phone clip 2.5 times too slow. Only the part that is needed is decoded, a few
                  frames at a time, so a long phone video does not fill the memory. A video that ends
                  sooner gives fewer frames (the rest of the clip then moves freely).
"""
import torch

CHUNK = 24          # source frames decoded at once (24 frames of 4K are about 2.4 GB)
MAX_SHORT = 1080    # bigger frames are shrunk to this short side; the pose / depth / edge helpers work at 512


def pick_times(times, frames, fps):
    """times: sorted show times (s) of the source frames. -> for each result frame the index of the source
    frame closest to i / fps (from the first frame on), up to `frames` or the end of the video."""
    out, k, t0 = [], 0, times[0]
    half = (times[-1] - t0) / (len(times) - 1) / 2 if len(times) > 1 else 0.5 / fps
    for i in range(frames):
        t = t0 + i / fps
        if t > times[-1] + half - 1e-6 and i:
            break
        while k + 1 < len(times) and abs(times[k + 1] - t) < abs(times[k] - t) - 1e-6:
            k += 1
        out.append(k)
    return out


def frame_times(video, until):
    """Show times (s) of the video's frames up to `until` seconds in, read from the packets without
    decoding; None when the file does not say."""
    import av
    start, dur = video.get_active_trim_window() if hasattr(video, "get_active_trim_window") else (0.0, 0.0)
    out = []
    with av.open(video.get_stream_source(), mode="r") as c:
        s = c.streams.video[0]
        late = 0
        for p in c.demux(s):
            if p.size == 0:
                continue
            if p.pts is None:
                return None
            t = float(p.pts * s.time_base) - start
            if t < -1e-6 or (dur and t >= dur):
                continue
            out.append(max(0.0, t))
            late = late + 1 if t > until else 0
            if late > 32:   # packets come in decoding order: well past the last one that could still belong
                break
    return sorted(out) or None


def _shrink(img):
    """[N, H, W, C]: short side at most MAX_SHORT."""
    h, w = img.shape[1:3]
    if min(h, w) <= MAX_SHORT:
        return img
    k = MAX_SHORT / min(h, w)
    return torch.nn.functional.interpolate(img.movedim(-1, 1), size=(round(h * k), round(w * k)), mode="area").movedim(1, -1)


def motion_frames(video, frames, fps):
    times = frame_times(video, (frames + 1) / fps)
    if times is not None:
        want = pick_times(times, frames, fps)
        edge = lambda i: 0.0 if i == 0 else (times[i - 1] + times[i]) / 2  # half-way between two frames: rounding cannot move one across
        parts = []
        for a in range(0, want[-1] + 1, CHUNK):
            b = min(a + CHUNK, len(times))
            idx = [i - a for i in want if a <= i < b]
            if not idx:
                continue
            end = edge(b) if b < len(times) else times[-1] + 1.0
            piece = video.as_trimmed(edge(a), end - edge(a), strict_duration=False)
            img = piece.get_components().images if piece is not None else None
            if img is None or not len(img):
                parts = None
                break
            parts.append(_shrink(img[torch.tensor(idx).clamp(max=len(img) - 1)]))
        if parts:
            return torch.cat(parts)
    # no usable times in the file (or it cannot be cut): read it whole, evenly spaced at its average rate
    c = video.get_components()
    rate = float(c.frame_rate) or fps
    return _shrink(c.images[pick_times([i / rate for i in range(len(c.images))], frames, fps)])


class ConceptMotionFrames:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "video": ("VIDEO",),
            "frames": ("INT", {"default": 121, "min": 1, "max": 10000, "tooltip": "How many frames the new clip has."}),
            "fps": ("FLOAT", {"default": 24.0, "min": 1.0, "max": 240.0, "step": 0.01, "tooltip": "Frame rate of the new clip."}),
        }}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "run"
    CATEGORY = "concept/video"
    DESCRIPTION = "The video's frames at another frame rate, so it moves at its real speed. Only the part that is used is read. A shorter video gives fewer frames."

    def run(self, video, frames, fps):
        out = motion_frames(video, int(frames), float(fps))
        print(f"[Concept] Motion frames: {len(out)} of {frames} at {fps:g} fps, {out.shape[2]} x {out.shape[1]}")
        return (out,)


NODE_CLASS_MAPPINGS = {"ConceptMotionFrames": ConceptMotionFrames}
NODE_DISPLAY_NAME_MAPPINGS = {"ConceptMotionFrames": "Motion Frames (real speed)"}
