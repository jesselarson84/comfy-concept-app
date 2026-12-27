# blender -b -P ortho.py -- glb outdir [res] [mat.json] : six flat orthographic views at one scale + a quarter view
import bpy,sys,math,os,json
from mathutils import Vector,Matrix
a=sys.argv[sys.argv.index('--')+1:]; glb,out=a[0],os.path.abspath(a[1]); res=1400; back=float(a[2]); a=a[:2]
0; bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.import_scene.gltf(filepath=glb)
ms=[o for o in bpy.data.objects if o.type=='MESH']
if len(a)>3:
    R=Matrix(json.load(open(a[3]))).to_4x4()
    for o in ms: o.parent=None; o.matrix_world=R@o.matrix_world
bpy.context.view_layer.update()
P=[o.matrix_world@v.co for o in ms for v in o.data.vertices]
lo=Vector([min(p[i] for p in P) for i in range(3)]); hi=Vector([max(p[i] for p in P) for i in range(3)]); c=(lo+hi)/2; S=max(hi-lo)*1.12
s=bpy.context.scene; s.render.engine='BLENDER_WORKBENCH'; s.render.resolution_x=s.render.resolution_y=res
sh=s.display.shading; sh.light='STUDIO'; sh.color_type='TEXTURE'; s.render.film_transparent=True; s.render.image_settings.color_mode='RGBA'; s.view_settings.view_transform='Standard'
cam=bpy.data.objects.new('c',bpy.data.cameras.new('c')); s.collection.objects.link(cam); s.camera=cam; cam.data.type='ORTHO'; cam.data.ortho_scale=S; cam.data.clip_end=S*10
def shot(n,v,up):
    v=Vector(v).normalized(); u=Vector(up); x=u.cross(v).normalized(); y=v.cross(x); M=Matrix((x,y,v)).transposed().to_4x4(); M.translation=c+v*S*3; cam.matrix_world=M; s.render.filepath=out; bpy.ops.render.render(write_still=True)
import math
shot('x',(.8,back,-.28),(0,0,1))
