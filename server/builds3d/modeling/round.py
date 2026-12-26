"""One round of building, inside Blender in the background:  blender -b --python round.py -- <folder>
in:  <folder>/build.py (written by Claude), <folder>/spec.json
out: <folder>/r/: model.blend .glb .fbx, front.png .. bottom.png, q1.png, q2.png, near0.png .., result.json"""
import ast
import json
import math
import os
import sys
import time
import traceback

import bpy
import bmesh
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import check  # noqa: E402
import edges  # noqa: E402
import lib  # noqa: E402

DIR = os.path.abspath(sys.argv[sys.argv.index('--') + 1])
OUT = os.path.join(DIR, 'r')
SPEC = json.load(open(os.path.join(DIR, 'spec.json'), encoding='utf8'))
MODULES = {'bpy', 'bmesh', 'math', 'mathutils', 'random', 'colorsys', 'itertools', 'functools', 'collections', 'lib'}
NAMES = {'open', 'exec', 'eval', 'compile', '__import__', 'globals', 'locals', 'vars', 'getattr', 'setattr', 'delattr', 'input', 'breakpoint', 'help', 'exit', 'quit'}
OPS = {'mesh', 'object', 'curve', 'transform'}
# Whatever they hang on: these read or write files, run other code, or stay behind after the script
ATTRS = {'bpy', 'wm', 'libraries', 'texts', 'as_module', 'driver_add', 'handlers', 'timers', 'msgbus', 'save', 'save_render', 'save_as', 'save_as_mainfile', 'write', 'filepath', 'filepath_raw', 'unpack', 'load', 'fonts', 'sounds',
         'triangulate', 'quads_convert_to_tris', 'convex_hull', 'triangle_fill', 'poke'}       # and these make triangles: the model stays in quads


def refuse(src):
    """the script may model and nothing else: no files, no other programs, no web"""
    tree = ast.parse(src)
    for n in ast.walk(tree):
        what = None
        if isinstance(n, ast.Import):
            what = next((a.name for a in n.names if a.name not in MODULES or (a.name == 'bpy' and a.asname not in (None, 'bpy'))), None)
        elif isinstance(n, ast.ImportFrom):
            what = n.module if n.module not in MODULES - {'bpy'} else next((a.name for a in n.names if a.name.startswith('_') or a.name == 'bpy'), None)
        elif isinstance(n, ast.Attribute):
            what = n.attr if n.attr.startswith('_') or n.attr in ATTRS else None
            if isinstance(n.value, ast.Name) and n.value.id == 'bpy':
                what = what or (None if n.attr in ('data', 'context', 'ops') else f'bpy.{n.attr}')
            if isinstance(n.value, ast.Attribute) and n.value.attr == 'ops' and getattr(n.value.value, 'id', '') == 'bpy':
                what = what or (None if n.attr in OPS else f'bpy.ops.{n.attr}')
        elif isinstance(n, ast.Name) and (n.id in NAMES or n.id.startswith('__')):
            what = n.id
        if what:
            raise ValueError(f'line {getattr(n, "lineno", "?")}: "{what}" is not available here. The script only models: use lib, bpy.data, bmesh, math and mathutils')
    # bpy and bpy.ops are only used in full, never handed on under another name
    whole = {id(n) for n in ast.walk(tree) if (isinstance(n, ast.Name) and n.id == 'bpy') or (isinstance(n, ast.Attribute) and n.attr == 'ops')}
    parents = {id(c) for n in ast.walk(tree) if isinstance(n, ast.Attribute) for c in [n.value]}
    if whole - parents:
        raise ValueError('write bpy.data, bpy.context and bpy.ops out in full')


def build(src):
    lib.start(SPEC['name'], SPEC['K'])
    refuse(src)
    safe = {k: v for k, v in vars(__builtins__).items() if k not in NAMES} if not isinstance(__builtins__, dict) else {k: v for k, v in __builtins__.items() if k not in NAMES}
    real = __import__

    def only(name, *a, **k):
        if name.split('.')[0] not in MODULES:
            raise ImportError(name)
        return real(name, *a, **k)
    safe['__import__'] = only
    ns = {k: v for k, v in vars(lib).items() if not k.startswith('__')}
    ns.update(__builtins__=safe, __name__='build', bpy=bpy, bmesh=bmesh, math=math, Matrix=Matrix, Vector=Vector, K=SPEC['K'])
    exec(compile(src, 'build.py', 'exec'), ns)


def measure():
    """every part with its modifiers applied, in sheet units"""
    dg, U, objs, parts = bpy.context.evaluated_depsgraph_get(), 1 / SPEC['K'], [], []
    for o in [o for o in bpy.context.scene.objects if o.type in ('MESH', 'CURVE', 'FONT', 'SURFACE') and not o.hide_render]:
        e = o.evaluated_get(dg)
        me = e.to_mesh()
        me.transform(o.matrix_world)
        me.calc_loop_triangles()
        b = bmesh.new()
        b.from_mesh(me)
        vs = [[c * U for c in v.co] for v in me.vertices]
        parts.append(dict(name=o.name, faces=len(me.polygons), open=sum(1 for x in b.edges if not x.is_manifold), tris=sum(1 for p in me.polygons if len(p.vertices) == 3)))
        objs.append(dict(name=o.name, tris=[[vs[i] for i in t.vertices] for t in me.loop_triangles]))
        b.free()
        e.to_mesh_clear()
    pts = [p for o in objs for t in o['tris'] for p in t]
    if not pts:
        raise ValueError('the script made no parts. lib.add(name, piece, material) adds one')
    return objs, parts, [min(p[i] for p in pts) for i in range(3)], [max(p[i] for p in pts) for i in range(3)]


def shoot(lo, hi):
    """the six flat views in the frame of the sheet, two corner views, and the close-ups that were asked for"""
    K, s = SPEC['K'], bpy.context.scene
    s.render.engine = os.environ.get('BUILD3D_ENGINE', 'BLENDER_EEVEE')
    if s.render.engine == 'CYCLES':
        s.cycles.samples = 1       # only for a PC with no graphics card, and tests
    s.render.film_transparent = True
    s.render.image_settings.file_format = 'PNG'
    s.render.image_settings.color_mode = 'RGBA'
    s.view_settings.view_transform = 'Standard'
    w = bpy.data.worlds.new('w')
    s.world = w
    w.use_nodes = True
    w.node_tree.nodes['Background'].inputs[0].default_value = (.75, .78, .82, 1)
    w.node_tree.nodes['Background'].inputs[1].default_value = .5
    cam = bpy.data.objects.new('Cam', bpy.data.cameras.new('Cam'))
    s.collection.objects.link(cam)
    s.camera = cam
    suns = []
    for e in (2.6, .7):
        sun = bpy.data.objects.new('Sun', bpy.data.lights.new('Sun', 'SUN'))
        sun.data.energy, sun.data.angle = e, .2
        sun.rotation_mode = 'QUATERNION'
        s.collection.objects.link(sun)
        suns.append(sun)
    mid, Z, Y = Vector((0, 0, SPEC['midZ'])), (0, 0, 1), (0, 1, 0)
    centre, big = Vector([(a + b) / 2 for a, b in zip(lo, hi)]), max(b - a for a, b in zip(lo, hi))

    deps, P = bpy.context.evaluated_depsgraph_get(), []
    for o in [o for o in bpy.data.objects if o.type == 'MESH']:       # with its mirror and bevels
        vs = o.evaluated_get(deps).data.vertices
        P += [o.matrix_world @ v.co / K for v in list(vs)[::max(1, len(vs) // 400)]]

    def fit(view, size):
        """where to look and how wide, so that a long, a tall and a round thing all fill the picture"""
        v = Vector(view).normalized()
        x = Vector(Z).cross(v).normalized()
        y, at, wide = v.cross(x), centre.copy(), big * 2
        for _ in range(6):
            far = wide * 70 / 36
            q = [((p - at).dot(x) / (far - (p - at).dot(v)) * far, (p - at).dot(y) / (far - (p - at).dot(v)) * far) for p in P]
            x0, x1, y0, y1 = min(a for a, _ in q), max(a for a, _ in q), min(b for _, b in q), max(b for _, b in q)
            at += x * (x0 + x1) / 2 + y * (y0 + y1) / 2
            wide = max(x1 - x0, (y1 - y0) * size[0] / size[1]) * 1.12
            wide = max(wide, max((p - at).dot(v) for p in P) * 36 / 70 * 1.3)
        return dict(at=at, wide=wide, size=size)

    def shot(name, view, up=Z, at=None, wide=0, size=(1024, 1024)):
        v = Vector(view).normalized()
        up = Y if abs(v.z) > .999 else up
        x = Vector(up).cross(v).normalized()
        y = v.cross(x)
        m = Matrix((x, y, v)).transposed().to_4x4()
        if at is None:
            cam.data.type, cam.data.ortho_scale = 'ORTHO', 2048 * K
            m.translation = (mid + v * 6000) * K
        else:       # wide: how much of the object fills the picture
            cam.data.type, cam.data.lens = 'PERSP', 70
            m.translation = (Vector(at) + v * wide * 70 / 36) * K
        cam.data.clip_start, cam.data.clip_end = K, 20000 * K
        cam.matrix_world = m
        s.render.resolution_x, s.render.resolution_y = size
        for sun, d in zip(suns, ((-.5, .9, 1), (.9, .1, .7))):
            sun.rotation_quaternion = (x * d[0] + y * d[1] + v * d[2]).normalized().to_track_quat('Z', 'Y')
        s.render.filepath = os.path.join(OUT, name + '.png')
        bpy.ops.render.render(write_still=True)
    for n, v, u in (('front', (0, -1, 0), Z), ('back', (0, 1, 0), Z), ('right', (1, 0, 0), Z), ('left', (-1, 0, 0), Z), ('top', Z, Y), ('bottom', (0, 0, -1), Y)):
        shot(n, v, u)
    c = SPEC.get('corner', (.8, -1, .45))       # the side the picture was taken from, and the opposite one
    for n, d in (('q1', c), ('q2', (-c[0], -c[1], c[2]))):
        shot(n, d, **fit(d, (1100, 900)))
    for i, c in enumerate(SPEC.get('closeups', [])):
        shot(f'near{i}', c['from'], at=c['at'], wide=c['width'], size=(1000, 750))
    for o in [cam, *suns]:
        bpy.data.objects.remove(o)


def export():
    """before the cameras come in: the file holds the model and nothing else"""
    p = os.path.join(OUT, 'model')
    bpy.ops.wm.save_as_mainfile(filepath=p + '.blend', compress=True)
    edges.write(p + '.edges')
    bpy.ops.export_scene.gltf(filepath=p + '.glb', export_apply=True)
    bpy.ops.export_scene.fbx(filepath=p + '.fbx', use_mesh_modifiers=True, apply_scale_options='FBX_SCALE_ALL', object_types={'MESH', 'OTHER', 'EMPTY'})


def main():
    t = time.time()
    build(open(os.path.join(DIR, 'build.py'), encoding='utf8').read())
    bpy.context.view_layer.update()
    objs, parts, lo, hi = measure()
    n, fails, done = check.check(objs, SPEC.get('allow', []), SPEC.get('contacts', []))
    export()
    shoot(lo, hi)
    K = SPEC['K']
    return dict(ok=True, parts=len(parts), faces=sum(p['faces'] for p in parts), pieces=n, checked=done, problems=check.grouped(fails),
                open=[p['name'] for p in parts if p['open']], tris=[f"{p['name']} ({p['tris']} of {p['faces']} faces)" for p in parts if p['tris'] > max(4, .05 * p['faces'])], names=[p['name'] for p in parts], lo=[round(v, 1) for v in lo], hi=[round(v, 1) for v in hi],
                size=[round((b - a) * K, 4) for a, b in zip(lo, hi)], seconds=round(time.time() - t, 1))


os.makedirs(OUT, exist_ok=True)
try:
    R = main()
except Exception as e:
    at = [f.lineno for f in traceback.extract_tb(e.__traceback__) if f.filename == 'build.py']
    R = dict(ok=False, error=f'{type(e).__name__}: {e}'[:1500] + (f' (build.py line {at[-1]})' if at else ''))
json.dump(R, open(os.path.join(OUT, 'result.json'), 'w'))
