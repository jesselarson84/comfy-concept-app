"""general: carry the visible detail of the picture onto the flat views. The picture is thrown back onto the rough model through its fitted camera; mirrored for the far side."""
import sys; import numpy as np, trimesh, cv2, camfit as cf; from PIL import Image
AX=dict(front=((1,0,0),(0,-1,0)),back=((-1,0,0),(0,1,0)),right=((0,1,0),(1,0,0)),left=((0,-1,0),(-1,0,0)),top=((1,0,0),(0,0,1)),bottom=((-1,0,0),(0,0,-1)))
class Cam:
    def __init__(s,P,m,fit):
        s.c=(P.max(0)+P.min(0))/2; s.n=np.linalg.norm(P-s.c,axis=1).max(); _,az,el,s.f=fit[:4]; ro=np.radians(fit[4]) if len(fit)>4 else 0.; a,e=np.radians(az),np.radians(el); s.v=np.array([np.sin(a)*np.cos(e),-np.cos(a)*np.cos(e),np.sin(e)]); s.r=np.array([np.cos(a),np.sin(a),0]); u=np.cross(s.v,s.r); u=u if u[2]>0 else -u; s.r,s.u=s.r*np.cos(ro)-u*np.sin(ro),s.r*np.sin(ro)+u*np.cos(ro)
        X,Y=s.raw(P); y,x=np.where(m); s.k=max(x.max()-x.min(),y.max()-y.min())/max(np.ptp(X),np.ptp(Y)); s.o=((x.max()+x.min())/2-(X.max()+X.min())/2*s.k,(y.max()+y.min())/2+(Y.max()+Y.min())/2*s.k)
    def raw(s,P): Q=(P-s.c)/s.n; w=1/(1-(Q@s.v)*s.f); return (Q@s.r)*w,(Q@s.u)*w
    def px(s,P): X,Y=s.raw(P); return X*s.k+s.o[0],s.o[1]-Y*s.k
    def eye(s): return s.c+s.v*s.n/s.f if s.f>.02 else s.c+s.v*s.n*50
def zbuf(ix,iy,depth,W,H):
    """index of the nearest point per pixel, -1 where none"""
    ok=(ix>=0)&(iy>=0)&(ix<W)&(iy<H); q=np.nonzero(ok)[0]; q=q[np.argsort(-depth[q],kind='stable')]; b=np.full(W*H,-1,np.int64); b[iy[q]*W+ix[q]]=q; return b.reshape(H,W)
def cloud(V,F,n=5000000):
    m=trimesh.Trimesh(V,F,process=False); P,t=trimesh.sample.sample_surface(m,n,seed=0); return np.asarray(P),m.face_normals[t]
def points(C,view,W,S,c):
    """nearest surface point behind every pixel of a flat view (W px wide, S units wide, centred on c): its index"""
    P=C[0]; X,D=(np.array(q,float) for q in AX[view]); U=np.array([0,0,1.]) if view not in('top','bottom') else np.cross(D,X); q=P-c; return zbuf(np.int32((q@X)*W/S+W/2),np.int32(W/2-(q@U)*W/S),-(q@D),W,W)
def seen(C,cam,img,mask,mirror_x=None):
    """for every surface point: the colour the picture has there, and how squarely the picture sees it (0 = not seen)"""
    P,N=C; P=P.copy(); N=N.copy()
    if mirror_x is not None: P[:,0]=2*mirror_x-P[:,0]; N[:,0]*=-1
    d=cam.eye()-P; L=np.linalg.norm(d,axis=1); face=(N*d).sum(1)/L; x,y=cam.px(P); return x,y,L,face
def colour(C,cam,img,mask,mirror_x=None):
    H,W=mask.shape; x,y,L,face=seen(C,cam,img,mask); k=700/max(H,W); w,h=int(W*k)+1,int(H*k)+1; b=zbuf(np.int32(x*k),np.int32(y*k),L,w,h); D=np.where(b>=0,L[b],np.inf); D=cv2.erode(np.float32(np.where(np.isfinite(D),D,1e9)),np.ones((3,3),np.uint8))
    e=np.ptp(C[0],0).max(); tol=.012*e
    Dw=cv2.erode(D,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(21,21)))
    if mirror_x is not None: x,y,L,face=seen(C,cam,img,mask,mirror_x)
    ix,iy=np.clip(np.int32(x*k),0,w-1),np.clip(np.int32(y*k),0,h-1); vis=(face>.12)&(L<D[iy,ix]+tol/np.maximum(face,.2)); X,Y=np.clip(np.int32(x),0,W-1),np.clip(np.int32(y),0,H-1); inn=cv2.erode(mask.astype(np.uint8),np.ones((5,5),np.uint8))>0; vis&=inn[Y,X]; vis&=L<Dw[iy,ix]+.035*e/np.maximum(face,.2)+.01*e      # close behind another part the throw is not reliable
    return img[Y,X],np.where(vis,face,0).astype(np.float32)
def own_colour(g,t):
    """the rough model's own grey value for each sampled face"""
    try:
        im=np.array(g.visual.material.baseColorTexture.convert('L')).astype(np.float32); uv=np.asarray(g.visual.uv)[g.faces[t]].mean(1); H,W=im.shape; return im[np.clip(((1-uv[:,1])*H).astype(int),0,H-1),np.clip((uv[:,0]*W).astype(int),0,W-1)]
    except Exception: return None
def look_fit(C,own,pic,mk):
    """camera: outline first, and among directions with a similar outline the one where the surface pattern agrees"""
    np.random.seed(0); q=np.random.permutation(len(C[0])); P=C[0][q[:9000]]; R=[]; sub=q[:350000]; c2=(C[0][sub],C[1][sub]); g=cv2.cvtColor(pic,cv2.COLOR_RGB2GRAY).astype(np.float32); L=max(np.ptp(np.where(mk)[0]),np.ptp(np.where(mk)[1])); H,W=mk.shape; M=mk.astype(np.float32); B=lambda a,s:cv2.GaussianBlur(a,(0,0),s); hp=lambda a,m:B(a*m,.008*L)/(B(m,.008*L)+1e-3)-B(a*m,.06*L)/(B(m,.06*L)+1e-3); G=hp(g,M)
    s=.3; w,h=int(W*s)+1,int(H*s)+1; Gs,Ms=cv2.resize(G,(w,h),interpolation=cv2.INTER_AREA),cv2.resize(M,(w,h),interpolation=cv2.INTER_AREA)>.99; Ls=L*s; T=cf.norm(mk); P0=(P-(P.max(0)+P.min(0))/2); P0=P0/np.linalg.norm(P0,axis=1).max(); hs=lambda a,m:B(a*m,.008*Ls)/(B(m,.008*Ls)+1e-3)-B(a*m,.06*Ls)/(B(m,.06*Ls)+1e-3); memo={}
    def score(az,el,f):
        key=(round(az%360,2),round(el,2),round(f,3))
        if key in memo: return memo[key]
        r=(cf.iou(cf.sil(P0,az,el,f),T),az%360,el,f); t=0
        if own is not None and r[0]>top-.08:
            cam=Cam(C[0][q[:60000]],mk,r); x,y,D,_=seen(c2,cam,pic,mk); b=zbuf(np.int32(x*s),np.int32(y*s),D,w,h); m=(b>=0).astype(np.float32); O=hs(np.where(b>=0,own[sub][b],0).astype(np.float32),m); k=cv2.erode((Ms&(b>=0)).astype(np.uint8),np.ones((5,5),np.uint8))>0; t=float(np.corrcoef(O[k],Gs[k])[0,1]) if k.sum()>300 else 0
        memo[key]=(r[0]+.35*t,r,round(t,3)); return memo[key]
    best=cf.fit(P,mk); top=best[0]; _,a1,e1,f1=best; sub=sub[:200000]; c2=(C[0][sub],C[1][sub]); K=[score(a1,e1,f1)]+[score(a,e1,f1) for a in np.arange(a1%5,360,5)]; K=sorted(K,key=lambda z:-z[0])[:3]; o=[]
    for z in K:
        for sa,se,sf in((3,4,.1),(1.5,2,.05),(.7,1,.03)):
            for _ in range(2):
                r=z[1]; z=max([z]+[score(r[1]+da,float(np.clip(r[2]+de,-25,65)),float(np.clip(r[3]+df,.02,.6))) for da,de,df in((sa,0,0),(-sa,0,0),(0,se,0),(0,-se,0),(0,0,sf),(0,0,-sf))],key=lambda u:u[0])
        o.append(z)
    o.sort(key=lambda z:-z[0]); return o[0][1],[(round(float(z[1][0]),3),round(float(z[1][1]),1),z[2]) for z in o]
def flat_views(g,V,pic,mk,W=1000,S=None,mirror=True,views=('right','left','front','back','top'),cam=None):
    """picture thrown onto the shape -> per flat view: colours, how squarely seen, object mask"""
    F=g.faces; m=trimesh.Trimesh(V,F,process=False); P,t=trimesh.sample.sample_surface(m,5000000,seed=0); C=(np.asarray(P),m.face_normals[t]); f,K=(cam,None) if cam else look_fit(C,own_colour(g,t),pic,mk); np.random.seed(0); q=np.random.permutation(len(P)); cam=Cam(C[0][q[:200000]],mk,f); lo,hi=V[np.unique(F)].min(0),V[np.unique(F)].max(0); c=(lo+hi)/2; S=S or (hi-lo).max()*1.12
    a,wa=colour(C,cam,pic,mk)
    if mirror: b,wb=colour(C,cam,pic,mk,c[0]); u=wb*.8>wa; a=np.where(u[:,None],b,a); wa=np.maximum(wa,wb*.8)
    o={}
    for v in views:
        i=points(C,v,W,S,c); m=i>=0
        z=(C[0]-c)@np.array(AX[v][1],float); dz=np.where(m,z[i],-1e9).astype(np.float32); m&=dz>cv2.dilate(dz,np.ones((7,7),np.uint8))-.012*S      # an inner surface seen through a gap between the points is not the surface
        T,w_=np.where(m[...,None],a[i],0).astype(np.float32),np.where(m,wa[i],0).astype(np.float32); full=cv2.morphologyEx(m.astype(np.uint8),cv2.MORPH_CLOSE,np.ones((9,9),np.uint8))>0; h=m.astype(np.float32)
        for sg in(.8,1.6,3.):      # pinholes between the sampled points: filled from the points right next to them
            B=lambda z:cv2.GaussianBlur(z,(0,0),sg); n=B(h); g_=(h==0)&full&(n>.08)
            if not g_.any(): break
            T[g_]=(B(T)/(n[...,None]+1e-6))[g_]; w_[g_]=(B(w_)/(n+1e-6))[g_]; h[g_]=1
        ok=h>0; T[~ok]=128; o[v]=(T.clip(0,255).astype(np.uint8),w_,ok&full)
    return o,f,K
def detail(a): g=cv2.cvtColor(a,cv2.COLOR_RGB2GRAY).astype(np.float32); return g
def kept(thrown,w,painted,pm):
    """how much of the picture's visible detail (edges, openings, markings) is in the painted view at the same place, small shifts allowed. 0..1, and the share of the view that could be compared"""
    H=thrown.shape[0]; ok=(cv2.morphologyEx((w>.12).astype(np.uint8),cv2.MORPH_CLOSE,np.ones((9,9),np.uint8))>0)&pm; ok=cv2.erode(ok.astype(np.uint8),np.ones((9,9),np.uint8))>0
    if ok.sum()<.08*pm.sum(): return None,float(ok.sum()/max(pm.sum(),1))
    y,x=np.where(pm); L=max(np.ptp(x),np.ptp(y)); s1,s2=.004*L,.022*L; best=np.full((H,H),-1,np.float32); o8=ok.astype(np.float32); B=lambda q,s:cv2.GaussianBlur(q,(0,0),s); nm=lambda q,m:(lambda g:(B(g*m,s1)/(B(m,s1)+1e-3)-B(g*m,s2)/(B(m,s2)+1e-3)))(q)
    A=nm(detail(thrown),o8); C=nm(detail(painted),pm.astype(np.float32)); sw=.03*L; sa=B(A*A*o8,sw); r=int(.012*L); 
    for dx in range(-r,r+1,max(1,r//3)):
        for dy in range(-r,r+1,max(1,r//3)): T=cv2.warpAffine(C,np.float32([[1,0,dx],[0,1,dy]]),(H,H)); best=np.maximum(best,B(A*T*o8,sw)/np.sqrt(sa*B(T*T*o8,sw)+1e-3))
    e=np.sqrt(sa/(B(o8,sw)+1e-3)); W=e*ok; return float((np.clip(best,0,1)*W).sum()/W.sum()),float(ok.sum()/pm.sum())
def load(n,mat=None):
    g=trimesh.load(f'v2/glb/{n}.glb',force='mesh'); V=np.c_[g.vertices[:,0],-g.vertices[:,2],g.vertices[:,1]]; return g,(V@np.array(json.load(open(mat))).T if mat else V)
import json
