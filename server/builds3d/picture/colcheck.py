"""colour check: every patch of the finished views against the picture. Where the picture shows the surface: the same place. Where it does not: the same material (own colour of the rough model) where the picture does show it"""
import sys; import json,cv2,numpy as np,proj,cam2,fine,trimesh; from PIL import Image; from scipy.spatial import cKDTree as KD
lab=lambda a:cv2.cvtColor(np.float32(a)/255,cv2.COLOR_RGB2LAB)
def pairs(g,X,pic,mk,cam,n=2500000,W=700):
    """surface points with their own colour, the picture's colour there and how squarely it is seen; colours averaged over a small neighbourhood"""
    F=g.faces; m=trimesh.Trimesh(X,F,process=False); P,t=trimesh.sample.sample_surface(m,n,seed=0); P=np.asarray(P); C=(P,m.face_normals[t]); q=np.random.default_rng(0).permutation(n)[:200000]; K=proj.Cam(P[q],mk,cam); s=.012*max(np.ptp(np.where(mk)[0]),np.ptp(np.where(mk)[1])); M=mk.astype(np.float32); L=lab(pic); B=lambda a:cv2.GaussianBlur(a,(0,0),s); L=np.dstack([B(L[...,i]*M)/(B(M)+1e-3) for i in range(3)]); a,w=proj.colour(C,K,L,mk); own=lab(cam2.rgb_of(g,t)[None])[0]; return C,own,np.float32(a),w
def camera(k,b,comp,g,X,pic,mk):
    D,t=trimesh.sample.sample_surface(trimesh.Trimesh(X,g.faces,process=False),700000,seed=0); c=json.load(open(f'v2/glb/{b}_cam.json')); D=np.asarray(D); return cam2.refine(D,cam2.rgb_of(g,t),proj.own_colour(g,t),pic,mk,fine.fit(D[:200000],mk,c['cam'][1:4]))
def check(k,n,comp,d,W=512,why=False):
    b=n.replace('_full',''); mt=f'v2/glb/{b}_mat.json'; g,X=proj.load(b,mt); pic=np.array(Image.open(f'v3/{k}/comp{comp}.png').convert('RGB')); mk=np.array(Image.open(f'v3/{k}/comp{comp}_m.png').convert('L'))>127; cam=camera(k,b,comp,g,X,pic,mk); C,own,a,w=pairs(g,X,pic,mk,cam); V=X[np.unique(g.faces)]; c=(V.min(0)+V.max(0))/2; S=json.load(open(f'v2/o/{b}/geo.json'))['scale']
    s=np.nonzero(w>.35)[0]; s=np.random.default_rng(0).permutation(s)[:60000]; T=KD(own[s]); R=[]; dif=[]; J=[]
    for v in('front','right','back','left','top'):
        i=proj.points(C,v,W,S,c); m=i>=0; mm=np.array(Image.open(f'{d}/m_{v}.png').convert('L').resize((W,W)))>127; m&=mm; p=lab(np.array(Image.open(f'{d}/{v}.png').convert('RGB').resize((W,W),Image.LANCZOS))); B=lambda q,z:cv2.GaussianBlur(q,(0,0),z); M=m.astype(np.float32); N=B(M,5)+1e-3; p=np.dstack([B(p[...,j]*M,5)/N for j in range(3)])
        see=m&(w[i]>.3); o=np.dstack([B(own[i][...,j]*M,2)/(B(M,2)+1e-3) for j in range(3)]); exp=np.zeros((W,W,3),np.float32); known=see.copy(); exp[see]=a[i][see]
        h=m&~see; r=np.argwhere(h)
        if len(r): D,q=T.query(o[h],25,distance_upper_bound=9,workers=8); ok=np.isfinite(D).sum(1)>=25; A=np.full((len(r),3),np.nan,np.float32); A[ok]=np.median(a[s][q[ok]],1); exp[h]=np.nan_to_num(A); kn=np.zeros_like(h); kn[h]=ok; known|=kn
        E=np.dstack([B(np.where(known,exp[...,j],0),5)/(B(known.astype(np.float32),5)+1e-3) for j in range(3)]); R.append((v,m,see,known,p,E)); dif.append((p-E)[see])
    if why: return R,np.zeros(3)
    for v,m,see,known,p,E in R:
        e=dist(p,E); A_=max(m.sum(),1); nb,q=patch(e,see,.4); hb,_=patch(e,known&~see,.4); sh=nb/A_
        J.append(dict(view=v,seen=round(float(see.sum()/A_),2),wrong=round(float(sh),2),hidden_wrong=round(float(hb/A_),2),**(dict(is_=np.round(p[q].mean(0)).tolist(),should=np.round(E[q].mean(0)).tolist()) if sh>.03 else {})))
    if max(j['seen'] for j in J)<.2: return ['colour could not be compared'],J
    return [f"wrong colour on {j['wrong']:.0%} of the {j['view']}" for j in J if j['wrong']>.18],J
def dist(p,E):
    """difference in hue and strength of colour, brightness left out: the picture's own shadows are not a fault"""
    s=lambda x:x[...,1:]/(np.maximum(x[...,:1],0)+10); N=lambda x:np.sqrt((x**2).sum(-1)); a,b=s(p),s(E); return N(a-b)/(.5*(N(a)+N(b))+.1)
def patch(e,z,lim):
    """largest connected area where most of the compared surface is off by more than lim; pinholes in the compared area do not matter"""
    z=z.astype(np.float32); n=cv2.blur(z,(15,15)); b=((cv2.blur(z*(e>lim),(15,15))>.6*n)&(n>.3)).astype(np.uint8); _n,L,q,_c=cv2.connectedComponentsWithStats(b); j=1+int(q[1:,4].argmax()) if _n>1 else 0; return (int(q[j,4]),L==j) if _n>1 else (0,L<0)
if __name__=='__main__':
    k,n,comp,d=sys.argv[1:5]; F,J=check(k,n,int(comp),d); print(k,n,F); [print('   ',j) for j in J]
