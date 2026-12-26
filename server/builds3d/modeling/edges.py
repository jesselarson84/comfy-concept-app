"""model.edges: the edges of a finished model as they were built. A GLB can only hold triangles, so the 3D view of the app draws these.
six numbers (uint32): 'B3E1', points, edges, triangles, quads, faces with more sides; then the points (float32 x, y, z as in the GLB: y up), then two point numbers for each edge
For a model from before this file was made:  blender -b model.blend --python edges.py -- <out>"""
import os
import sys
from array import array

import bpy

MAGIC = 0x31453342


def write(out):
    dg, co, ed, n, sides = bpy.context.evaluated_depsgraph_get(), array('f'), array('I'), 0, [0, 0, 0]
    for o in [o for o in bpy.context.scene.objects if o.type in ('MESH', 'CURVE', 'FONT', 'SURFACE') and not o.hide_render]:
        e = o.evaluated_get(dg)
        me = e.to_mesh()
        me.transform(o.matrix_world)
        for v in me.vertices:
            co.extend((v.co.x, v.co.z, -v.co.y))
        for x in me.edges:
            ed.extend((x.vertices[0] + n, x.vertices[1] + n))
        for p in me.polygons:
            sides[min(len(p.vertices), 5) - 3] += 1
        n += len(me.vertices)
        e.to_mesh_clear()
    tmp = out + '.tmp'
    with open(tmp, 'wb') as f:
        for a in (array('I', (MAGIC, n, len(ed) // 2, *sides)), co, ed):
            a.tofile(f)
    os.replace(tmp, out)


if __name__ == '__main__':
    write(sys.argv[sys.argv.index('--') + 1])
