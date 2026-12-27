# modelling helpers for the scripts Claude writes. Everything is in units of the view sheet (x right, y back, z up from the
# floor; the numbers on the grid of the views) and scaled to metres by K when a mesh is made
import bpy,bmesh,math
from mathutils import Vector as V,Matrix
pi=math.pi; C=dict(K=.01,col=None)
def start(name,K):
    bpy.ops.wm.read_factory_settings(use_empty=True); s=bpy.context.scene; s.unit_settings.system='METRIC'; c=bpy.data.collections.new(name); s.collection.children.link(c); C['K']=K; C['col']=c
def mat(n,c,rough,metal=0):
    m=bpy.data.materials.new(n); m.use_nodes=True; b=m.node_tree.nodes['Principled BSDF']; k=(*[(v/255)**2.2 for v in c],1); b.inputs['Base Color'].default_value=k; b.inputs['Roughness'].default_value=rough; b.inputs['Metallic'].default_value=metal; m.diffuse_color=k; return m
def add(name,bms,m,bevel=0,mirror=False,angle=35):
    """one object from one or more closed pieces"""
    bms=bms if isinstance(bms,list) else [bms]; me=bpy.data.meshes.new(name); B=bmesh.new(); K=C['K']
    for b in bms:
        bmesh.ops.recalc_face_normals(b,faces=b.faces); t=bpy.data.meshes.new('t'); b.to_mesh(t); b.free(); B.from_mesh(t); bpy.data.meshes.remove(t)
    if mirror: bmesh.ops.delete(B,geom=[f for f in B.faces if all(abs(v.co.x)<1e-4 for v in f.verts)],context='FACES_ONLY')      # no wall inside, on the mirror line
    for v in B.verts: v.co*=K
    B.to_mesh(me); B.free(); o=bpy.data.objects.new(name,me); C['col'].objects.link(o); me.materials.append(m); me.shade_smooth(); me.set_sharp_from_angle(angle=math.radians(angle))
    if mirror: q=o.modifiers.new('Mirror','MIRROR'); q.use_axis=(True,False,False); q.use_clip=True; q.merge_threshold=1e-4
    if bevel: q=o.modifiers.new('Bevel','BEVEL'); q.width=bevel*K; q.segments=2; q.limit_method='ANGLE'; q.angle_limit=math.radians(50); q.use_clamp_overlap=True; q.harden_normals=False
    return o
def loft(R,caps=(1,1),loop=False):
    bm=bmesh.new(); R=[[bm.verts.new(p) for p in r] for r in R]; n=len(R[0]); pr=list(zip(R,R[1:]))+([(R[-1],R[0])] if loop else [])
    for a,b in pr:
        for i in range(n): bm.faces.new((a[i],a[(i+1)%n],b[(i+1)%n],b[i]))
    if not loop:
        for q,c in((R[0][::-1],caps[0]),(R[-1],caps[1])):
            if c in(1,True): bm.faces.new(q)
            elif c:                                   # end lying on a curved surface: strips joining points level in axis c ('x' or 'z')
                k='xyz'.index(c); n=len(q); i0=max(range(n),key=lambda i:q[i].co[k]); 
                for j in range(n//2):
                    f=[q[(i0+j)%n],q[(i0+j+1)%n],q[(i0-j-1)%n],q[(i0-j)%n]]; bm.faces.new(list(dict.fromkeys(f)))
    return bm
def prism(poly,e):
    """polygon (list of 3D points) pushed along vector e"""
    e=V(e); return loft([[V(p) for p in poly],[V(p)+e for p in poly]])
def box(x0,x1,y0,y1,z0,z1): return prism([(x0,y0,z0),(x1,y0,z0),(x1,y1,z0),(x0,y1,z0)],(0,0,z1-z0))
def frame(d):
    d=V(d).normalized(); a=V((0,0,1)) if abs(d.z)<.9 else V((1,0,0)); u=a.cross(d).normalized(); return u,d.cross(u)
def turn(o,d,prof,n=32,ends=(None,None),phase=0,lev='x'):
    """turned part: prof is [(distance along d, radius)]; ends can move the end ring onto a surface"""
    o=V(o); d=V(d).normalized(); u,w=frame(d); R=[[o+d*t+(u*math.cos(2*pi*i/n+phase)+w*math.sin(2*pi*i/n+phase))*r for i in range(n)] for t,r in prof]
    if ends[0]: R[0]=[V(ends[0](p)) for p in R[0]]
    if ends[1]: R[-1]=[V(ends[1](p)) for p in R[-1]]
    return loft(R,(lev if ends[0] else 1,lev if ends[1] else 1))
def tube(pts,r,n=12,ends=(None,None),loop=False,lev='x'):
    P=[V(p) for p in pts]; m=len(P); T=[(P[(i+1)%m if loop else min(i+1,m-1)]-P[(i-1)%m if loop else max(i-1,0)]).normalized() for i in range(m)]; u,_=frame(T[0]); R=[]
    for i in range(m):
        u=(u-T[i]*u.dot(T[i])).normalized(); w=T[i].cross(u); q=r[i] if isinstance(r,(list,tuple)) else r; R.append([P[i]+(u*math.cos(2*pi*k/n)+w*math.sin(2*pi*k/n))*q for k in range(n)])
    if ends[0]: R[0]=[V(ends[0](p)) for p in R[0]]
    if ends[1]: R[-1]=[V(ends[1](p)) for p in R[-1]]
    return loft(R,(lev if ends[0] else 1,lev if ends[1] else 1),loop=loop)
def fillet(P,r,k=6):
    """round the corners of a path"""
    P=[V(p) for p in P]; O=[P[0]]
    for a,b,c in zip(P,P[1:],P[2:]):
        u,w=(a-b).normalized(),(c-b).normalized(); h=pi-u.angle(w)
        if h<.02: O.append(b); continue
        t=min(r*math.tan(h/2),(a-b).length*.49,(c-b).length*.49); q=t/math.tan(h/2); m=(u+w).normalized(); ce=b+m*(q/math.cos(h/2)); s=b+u*t-ce; e=b+w*t-ce
        for i in range(k+1): f=i/k; O.append(ce+(s*math.sin((1-f)*h)+e*math.sin(f*h))/math.sin(h))
    return O+[P[-1]]
def spline(P,k=6):
    P=[V(p) for p in P]; O=[]
    for i in range(len(P)-1):
        a,b,c,d=P[max(i-1,0)],P[i],P[i+1],P[min(i+2,len(P)-1)]
        for j in range(k): t=j/k; O.append(.5*((2*b)+(c-a)*t+(2*a-5*b+4*c-d)*t*t+(3*b-a-3*c+d)*t**3))
    return O+[P[-1]]
def dome(o,d,r,h,n=10):
    return turn(o,d,[(0,r),(h*.6,r*.8),(h,r*.35)],n)
def hexa(o,d,r,h): return turn(o,d,[(0,r),(h,r)],6)
def torus(o,d,R,r,n=40,k=10):
    o=V(o); u,w=frame(d); return tube([o+(u*math.cos(2*pi*i/n)+w*math.sin(2*pi*i/n))*R for i in range(n)],r,k,loop=True)
