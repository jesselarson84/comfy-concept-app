import bpy,sys,json,os; from mathutils import Matrix,Vector
r,n=sys.argv[sys.argv.index('--')+1:]; J=json.load(open(f'{r}/v2/glb/{n}_fit.json')); bpy.ops.wm.read_factory_settings(use_empty=True)
def load(f,M):
    a=set(bpy.data.objects); bpy.ops.import_scene.gltf(filepath=f'{r}/{f}'); bpy.context.view_layer.update()
    for o in [o for o in bpy.data.objects if o not in a and o.type=='MESH']: w=o.matrix_world.copy(); o.parent=None; o.data=o.data.copy(); o.data.transform(M@w); o.matrix_world=Matrix(); (M.to_3x3().determinant()<0) and o.data.flip_normals()
load(J['body'],Matrix(J['R']).to_4x4())
for p in J['parts']:
    load(p['glb'],Matrix(p['T']))
    if 'rod' in p:
        a,b,q=p['rod']; a,b=Vector(a),Vector(b); bpy.ops.mesh.primitive_cylinder_add(radius=q,depth=(b-a).length,location=(a+b)/2,rotation=(b-a).to_track_quat('Z','Y').to_euler()); o=bpy.context.object
        im=bpy.data.images.new('rod',4,4); im.pixels=[.32,.32,.33,1]*16; im.pack(); m=bpy.data.materials.new('rod'); m.use_nodes=True; t=m.node_tree.nodes.new('ShaderNodeTexImage'); t.image=im; m.node_tree.links.new(t.outputs[0],m.node_tree.nodes['Principled BSDF'].inputs[0]); o.data.materials.append(m)
bpy.ops.export_scene.gltf(filepath=f'{r}/v2/glb/{n}_full.glb')
