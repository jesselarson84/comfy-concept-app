"""Models stay in quads: many-sided faces become quads, pairs of triangles become quads, and the real edges go to
the app, because its GLB can only hold triangles."""
import math
import struct
from array import array

import bpy
import bmesh


def strips(face):
    """a flat outline with an even number of points as one row of quads, or None where a row does not fit inside it"""
    vs, n = list(face.verts), len(face.verts)
    if n % 2:
        return None
    # flat numbers from here on, seen along the face
    no = face.normal
    x = (vs[1].co - vs[0].co).normalized()
    y = no.cross(x)
    P = [(v.co.dot(x), v.co.dot(y)) for v in vs]
    least, best = face.calc_area() * 1e-6, None

    def good(q):
        size = 0
        for i in range(4):
            a, b, c = P[q[i - 1]], P[q[i]], P[q[(i + 1) % 4]]
            t = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
            if t < -least:
                return False
            size += t
        return size > least * 4
    for s in range(n // 2):         # where the row starts: the shortest cross edges win
        rungs = [((s + j) % n, (s - 1 - j) % n) for j in range(n // 2)]
        long = sum(math.dist(P[a], P[b]) for a, b in rungs[1:-1])
        if best and long >= best[0] * .999:
            continue
        row = [(b, a, c, d) for (a, b), (c, d) in zip(rungs, rungs[1:])]
        if all(good(q) for q in row):
            best = (long, row)
    return best and [[vs[i] for i in q] for q in best[1]]


def clean(me, weld=False):
    b = bmesh.new()
    b.from_mesh(me)
    if weld:
        bmesh.ops.remove_doubles(b, verts=b.verts, dist=1e-5)
    b.normal_update()
    for f in [f for f in b.faces if len(f.verts) > 4]:
        row = strips(f)
        if row:
            for q in row:
                b.faces.new(q, f)       # f: the material and the shading come along
            b.faces.remove(f)
        else:
            bmesh.ops.triangulate(b, faces=[f])
    b.normal_update()
    tris = [f for f in b.faces if len(f.verts) == 3]
    if tris:
        bmesh.ops.join_triangles(b, faces=tris, cmp_sharp=True, cmp_materials=True, angle_face_threshold=math.radians(30), angle_shape_threshold=math.pi)
    b.to_mesh(me)
    b.free()
    me.update()


def volume(o):
    b = bmesh.new()
    b.from_object(o, bpy.context.evaluated_depsgraph_get())
    v = b.calc_volume()
    b.free()
    return v


def bevelled(o):
    """a part with soft edges. New short edges in a flat end can hold its bevel back: then the bevel is made first, for good"""
    before, own = volume(o), o.data.copy()
    clean(o.data)
    bpy.context.view_layer.update()
    if abs(volume(o) - before) <= abs(before) * 1e-4:
        bpy.data.meshes.remove(own)
        return
    done, o.data = o.data, own
    bpy.context.view_layer.update()
    me = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    me.name = done.name
    o.modifiers.clear()
    o.data = me
    for m in (done, own):
        bpy.data.meshes.remove(m)
    clean(me)


def tidy():
    """every part of the scene, before its mirror and bevels"""
    for o in [o for o in bpy.context.scene.objects if o.type in ('FONT', 'CURVE', 'SURFACE') and not o.children and not o.hide_render]:
        me = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        name, m = o.name, bpy.data.objects.new(o.name, me)
        for c in o.users_collection:
            c.objects.link(m)
        m.matrix_world = o.matrix_world
        bpy.data.objects.remove(o)
        m.name = name
        clean(me, weld=True)        # text: its front, sides and back come as loose sheets
        me.set_sharp_from_angle(angle=math.radians(35))
    soft = [o for o in bpy.context.scene.objects if o.type == 'MESH' and o.data.users == 1 and any(m.type == 'BEVEL' for m in o.modifiers)]
    for me in {o.data for o in bpy.context.scene.objects if o.type == 'MESH' and o not in soft}:
        clean(me)
    for o in soft:
        bevelled(o)
    bpy.context.view_layer.update()


def edges(path):
    """the edges as they are in Blender, placed as in the GLB: 4 counts (points, edges, faces, quads), the points, the edges"""
    dg, P, E, faces, four = bpy.context.evaluated_depsgraph_get(), array('f'), array('I'), 0, 0
    for o in [o for o in bpy.context.scene.objects if o.type == 'MESH' and not o.hide_render]:
        e = o.evaluated_get(dg)
        me = e.to_mesh()
        at = len(P) // 3
        for v in me.vertices:
            x, y, z = o.matrix_world @ v.co
            P.extend((x, z, -y))
        for g in me.edges:
            E.extend((at + g.vertices[0], at + g.vertices[1]))
        faces += len(me.polygons)
        four += sum(1 for p in me.polygons if p.loop_total == 4)
        e.to_mesh_clear()
    with open(path, 'wb') as f:
        f.write(struct.pack('<4I', len(P) // 3, len(E) // 2, faces, four))
        P.tofile(f)
        E.tofile(f)
