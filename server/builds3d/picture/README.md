# The picture steps of a 3D build (COMFY-617)

One picture becomes a completed item, then six flat views. `../pipeline.js` runs these scripts in `<build>/work/`, always
for one item called `item`. They use ComfyUI (the app's own presets, read-only), the local Qwen through Ollama, and
Blender in the background. Python is ComfyUI's own; nothing extra is installed (numpy, opencv, pillow, scipy, trimesh and
rtree are there already).

| Step | Script | Makes |
| :-- | :-- | :-- |
| Name it, list what is hidden | `a_name.py` | `v2/a.json`, `v2/item_src.png` |
| Sort the found pictures | `a1_refs.py` | `v3/item/ref1..8.png`, `refs.json` (the search itself is `../refs.js`) |
| Read the hidden parts and sizes | `auto.py notes` | `v2/b.json`, `v2/measure.json` |
| Complete the item, four tries | `auto.py comp` | `v3/item/comp1..4.png` |
| Keep the best | `auto.py pick` | `comp` in `v3/item/state.json` |
| A change the person asked for | `auto.py change` | the chosen picture, changed |
| Rough 3D, up to three rounds | `loop.py` | `v2/glb/item_A..C.glb`, `model` in `state.json` |
| Flat renders | `ortho.py`, `geo.py` (in Blender) | `v2/o/<model>/` |
| Lay the picture on them | `plain.py` | `v2/gd/item/`: views `g_`, outlines `m_`, share seen `s_`, `seen.json` |
| Paint one view sharper | `paint.py` | `v2/f/item/` |
| Views of a model with added hidden parts | `auto.py views` | `v2/f/item/` (always painted) |

Every decision is written to `v3/item/log.txt`. The limits in `loop.py` were set on about ten objects. Its verdict is a
hint, not proof: the person looks at the item and at the views. An outline match just under 0.90 is normal for things with
thin rails and cables.
