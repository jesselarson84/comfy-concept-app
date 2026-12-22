"""ComfyUI-AIWorkflowMenu (local).

Adds an "AI Workflow" entry to the canvas right-click menu (3D / Image / Video / Audio
submenus, one ready-made workflow per installed free local model family) and, optionally,
re-files node categories in the Add Node menu / node library via the documented
frontend extension hooks. No model downloads.

Batch 28: two Python nodes for textures that tile (seamless.py): "Seamless Model
(wrap-around)" and "VAE Decode (Seamless)", used by Make Seamless, Photo to Texture
and Grunge Map. They need a ComfyUI restart after installing or changing.
Batch 35: five music edit nodes (audio_tools.py), same restart rule.
Batch 37: "Pattern Tile (whole repeats)" (pattern_tile.py) for Make Seamless, same restart rule.
Batch 39: "Perspective Correct (4 corners)" and "Deskew (level lines)" (straighten.py) for Photo to Texture, and
"Treble Shelf" (audio_tools.py) for LTX sound; same restart rule.

Batch 12 (Comfy UI app): progress for every job. ComfyUI sends live progress
("step 12 of 30", "now running node 7") only to the browser window that queued the
job, so the phone app could not show a percentage for jobs started in desktop
ComfyUI. This keeps a copy of the latest progress of whatever job is running and
answers it at GET /concept/progress (read-only, same machine/port as ComfyUI).
It only reads events ComfyUI already sends; nothing about how jobs run changes.
"""
import time

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}
# Batch 28: two small nodes for textures that tile (seamless.py)
try:
    from .seamless import NODE_CLASS_MAPPINGS as _SEAM_NODES, NODE_DISPLAY_NAME_MAPPINGS as _SEAM_NAMES
    NODE_CLASS_MAPPINGS.update(_SEAM_NODES)
    NODE_DISPLAY_NAME_MAPPINGS.update(_SEAM_NAMES)
except Exception as e:  # never stop the menus and progress from loading
    print("[ComfyUI-AIWorkflowMenu] seamless nodes not loaded:", e)
# Batch 37: Pattern Tile (pattern_tile.py): Make Seamless's Pattern / Auto method
try:
    from .pattern_tile import NODE_CLASS_MAPPINGS as _PAT_NODES, NODE_DISPLAY_NAME_MAPPINGS as _PAT_NAMES
    NODE_CLASS_MAPPINGS.update(_PAT_NODES)
    NODE_DISPLAY_NAME_MAPPINGS.update(_PAT_NAMES)
except Exception as e:
    print("[ComfyUI-AIWorkflowMenu] pattern tile node not loaded:", e)
# Batch 39: Perspective Correct + Deskew (straighten.py): Photo to Texture
try:
    from .straighten import NODE_CLASS_MAPPINGS as _STR_NODES, NODE_DISPLAY_NAME_MAPPINGS as _STR_NAMES
    NODE_CLASS_MAPPINGS.update(_STR_NODES)
    NODE_DISPLAY_NAME_MAPPINGS.update(_STR_NAMES)
except Exception as e:
    print("[ComfyUI-AIWorkflowMenu] straighten nodes not loaded:", e)

# PBR Maps (CHORD): CHORD's grey maps come out mask-shaped; this makes them normal images
try:
    from .texture_maps import NODE_CLASS_MAPPINGS as _TEX_NODES, NODE_DISPLAY_NAME_MAPPINGS as _TEX_NAMES
    NODE_CLASS_MAPPINGS.update(_TEX_NODES)
    NODE_DISPLAY_NAME_MAPPINGS.update(_TEX_NAMES)
except Exception as e:
    print("[ComfyUI-AIWorkflowMenu] texture map nodes not loaded:", e)
# Batch 35: music edit nodes (audio_tools.py): pops, edit seams, key/tempo, stems
try:
    from .audio_tools import NODE_CLASS_MAPPINGS as _AUD_NODES, NODE_DISPLAY_NAME_MAPPINGS as _AUD_NAMES
    NODE_CLASS_MAPPINGS.update(_AUD_NODES)
    NODE_DISPLAY_NAME_MAPPINGS.update(_AUD_NAMES)
except Exception as e:
    print("[ComfyUI-AIWorkflowMenu] audio nodes not loaded:", e)
# Batch 44: Texture a Model (texture_model.py): fill spots no camera saw, and a usable-UVs check
try:
    from .texture_model import NODE_CLASS_MAPPINGS as _TM_NODES, NODE_DISPLAY_NAME_MAPPINGS as _TM_NAMES
    NODE_CLASS_MAPPINGS.update(_TM_NODES)
    NODE_DISPLAY_NAME_MAPPINGS.update(_TM_NAMES)
except Exception as e:
    print("[ComfyUI-AIWorkflowMenu] texture model nodes not loaded:", e)
# LTX-2.5 Video Control (video_tools.py): the motion video at its real speed
try:
    from .video_tools import NODE_CLASS_MAPPINGS as _VID_NODES, NODE_DISPLAY_NAME_MAPPINGS as _VID_NAMES
    NODE_CLASS_MAPPINGS.update(_VID_NODES)
    NODE_DISPLAY_NAME_MAPPINGS.update(_VID_NAMES)
except Exception as e:
    print("[ComfyUI-AIWorkflowMenu] video nodes not loaded:", e)
WEB_DIRECTORY = "./web"
__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]

_progress = {}


def _record(event, data):
    """Keep the running job's prompt id, current node, step value/max and nodes done."""
    try:
        if not isinstance(data, dict):
            return
        pid = data.get("prompt_id")
        if not pid:
            return
        if event == "execution_start" or _progress.get("prompt_id") != pid:
            _progress.clear()
            _progress.update(prompt_id=pid, started=time.time(), node=None, value=0, max=0, nodes_done=0, done=False)
        if event == "executing":
            node = data.get("node")
            if node is None:
                _progress.update(done=True, node=None)
            else:
                if _progress.get("node") is not None:
                    _progress["nodes_done"] = _progress.get("nodes_done", 0) + 1
                _progress.update(node=str(node), value=0, max=0)
        elif event == "progress":
            _progress.update(value=data.get("value", 0) or 0, max=data.get("max", 0) or 0)
            if data.get("node") is not None:
                _progress["node"] = str(data.get("node"))
        elif event == "execution_cached":
            _progress["cached"] = len(data.get("nodes") or [])
        elif event in ("execution_success", "execution_error", "execution_interrupted"):
            _progress.update(done=True)
        _progress["updated"] = time.time()
    except Exception:  # never let this break ComfyUI's own messages
        pass


def _install():
    try:
        from server import PromptServer
        from aiohttp import web
    except Exception:
        return
    inst = getattr(PromptServer, "instance", None)
    if inst is None or getattr(inst, "_concept_progress", False):
        return
    original = inst.send_sync

    def send_sync(event, data, sid=None):
        _record(event, data)
        return original(event, data, sid)

    inst.send_sync = send_sync
    inst._concept_progress = True

    @inst.routes.get("/concept/progress")
    async def concept_progress(request):
        return web.json_response(dict(_progress))


_install()
