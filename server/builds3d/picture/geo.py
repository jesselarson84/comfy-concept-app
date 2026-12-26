# blender -b -P geo.py -- glb outdir res [mat.json] : the six flat views of the bare shape, no colour, same frame as ortho.py
import bpy,sys,os,json
from mathutils import Vector,Matrix
a=sys.argv[sys.argv.index('--')+1:]; glb,out=a[0],os.path.abspath(a[1]); res=int(a[2]); os.makedirs(out,exist_ok=True); bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.import_scene.gltf(filepath=glb); ms=[o for o in bpy.data.objects if o.type=='MESH']
if len(a)>3:
    R=Matrix(json.load(open(a[3]))).to_4x4()
    for o in ms: o.parent=None; o.matrix_world=R@o.matrix_world
bpy.context.view_layer.update(); P=[o.matrix_world@v.co for o in ms for v in o.data.vertices]; lo=Vector([min(p[i] for p in P) for i in range(3)]); hi=Vector([max(p[i] for p in P) for i in range(3)]); c=(lo+hi)/2; S=max(hi-lo)*1.12
s=bpy.context.scene; s.render.engine='BLENDER_WORKBENCH'; s.render.resolution_x=s.render.resolution_y=res; sh=s.display.shading; sh.light='STUDIO'; sh.color_type='SINGLE'; sh.single_color=(.5,.5,.5); sh.show_cavity=True; sh.cavity_type='BOTH'; s.render.film_transparent=True; s.render.image_settings.color_mode='RGBA'; s.view_settings.view_transform='Standard'
cam=bpy.data.objects.new('c',bpy.data.cameras.new('c')); s.collection.objects.link(cam); s.camera=cam; cam.data.type='ORTHO'; cam.data.ortho_scale=S; cam.data.clip_end=S*10
Z=(0,0,1); Y=(0,1,0)
for n,v,up in(('front',(0,-1,0),Z),('back',(0,1,0),Z),('right',(1,0,0),Z),('left',(-1,0,0),Z),('top',Z,Y),('bottom',(0,0,-1),Y)):
    v=Vector(v); u=Vector(up); x=u.cross(v).normalized(); y=v.cross(x); M=Matrix((x,y,v)).transposed().to_4x4(); M.translation=c+v*S*3; cam.matrix_world=M; s.render.filepath=f'{out}/geo_{n}.png'; bpy.ops.render.render(write_still=True)
