# blender -b -P ortho.py -- glb outdir [res] [mat.json] : six flat orthographic views at one scale + a quarter view
import bpy,sys,math,os,json
from mathutils import Vector,Matrix
a=sys.argv[sys.argv.index('--')+1:]; glb,out=a[0],a[1]; res=int(a[2]) if len(a)>2 else 512
out=os.path.abspath(out); os.makedirs(out,exist_ok=True); bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.import_scene.gltf(filepath=glb)
ms=[o for o in bpy.data.objects if o.type=='MESH']
if len(a)>3:
    R=Matrix(json.load(open(a[3]))).to_4x4()
    for o in ms: o.parent=None; o.matrix_world=R@o.matrix_world
bpy.context.view_layer.update()
P=[o.matrix_world@v.co for o in ms for v in o.data.vertices]
lo=Vector([min(p[i] for p in P) for i in range(3)]); hi=Vector([max(p[i] for p in P) for i in range(3)]); c=(lo+hi)/2; S=max(hi-lo)*1.12
s=bpy.context.scene; s.render.engine='BLENDER_WORKBENCH'; s.render.resolution_x=s.render.resolution_y=res
sh=s.display.shading; sh.light='STUDIO'; sh.color_type='SINGLE'; sh.single_color=(.62,.62,.62); sh.show_cavity=True; sh.cavity_type='BOTH'; s.render.film_transparent=True; s.render.image_settings.color_mode='RGBA'; s.view_settings.view_transform='Standard'
cam=bpy.data.objects.new('c',bpy.data.cameras.new('c')); s.collection.objects.link(cam); s.camera=cam; cam.data.type='ORTHO'; cam.data.ortho_scale=S; cam.data.clip_end=S*10
def shot(n,v,up):
    v=Vector(v).normalized(); u=Vector(up); x=u.cross(v).normalized(); y=v.cross(x); M=Matrix((x,y,v)).transposed().to_4x4(); M.translation=c+v*S*3; cam.matrix_world=M; s.render.filepath=f'{out}/{n}.png'; bpy.ops.render.render(write_still=True)
Z=(0,0,1)
shot('front',(0,-1,0),Z); shot('back',(0,1,0),Z); shot('right',(1,0,0),Z); shot('left',(-1,0,0),Z); shot('top',(0,0,1),(0,1,0)); shot('bottom',(0,0,-1),(0,-1,0) if False else (0,1,0)); shot('quarter',(.7,-1,.5),Z)
json.dump(dict(size=list(hi-lo),scale=S),open(out+'/geo.json','w'))
