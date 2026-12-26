"""general camera: outline at fine scale from every direction, then the surface pattern decides between directions with a similar outline"""
import numpy as np, cv2, trimesh, camfit as cf, fine
def starts(P,m,k=4):
    Q=P-(P.max(0)+P.min(0))/2; Q=Q/np.linalg.norm(Q,axis=1).max(); T=cf.norm(m); R=[]
    for az in range(0,360,15): R.append(max((cf.iou(cf.sil(Q,az,el,f),T),az,el,f) for el in(-8,4,16,30) for f in(.05,.3)))
    R.sort(reverse=True); o=[]
    for r in R:
        if all(abs((r[1]-q[1]+180)%360-180)>=30 for q in o): o.append(r)
        if len(o)==k: break
    return o
def pattern(D,N,own,pic,m,cam,W=700):
    """how well the model's own surface pattern agrees with the picture at this camera (correlation of mid-scale light and dark)"""
    y,x=np.where(m); a,b,c,d=y.min(),y.max()+1,x.min(),x.max()+1; s=(W-12)/max(b-a,d-c); g=cv2.cvtColor(pic,cv2.COLOR_RGB2GRAY)[a:b,c:d]; g=cv2.resize(g,(round((d-c)*s),round((b-a)*s)),interpolation=cv2.INTER_AREA).astype(np.float32); mm=cv2.resize(m[a:b,c:d].astype(np.uint8),g.shape[::-1],interpolation=cv2.INTER_NEAREST)
    G=np.zeros((W,W),np.float32); M=G.copy(); y0,x0=(W-g.shape[0])//2,(W-g.shape[1])//2; G[y0:y0+g.shape[0],x0:x0+g.shape[1]]=g; M[y0:y0+g.shape[0],x0:x0+g.shape[1]]=mm
    _,az,el,f,roll=cam; P=D-(D.max(0)+D.min(0))/2; P=P/np.linalg.norm(P,axis=1).max(); a_,e=np.radians(az),np.radians(el); v=np.array([np.sin(a_)*np.cos(e),-np.cos(a_)*np.cos(e),np.sin(e)]); r=np.array([np.cos(a_),np.sin(a_),0]); u=np.cross(v,r); u=u if u[2]>0 else -u; X,Y,Z=P@r,P@u,P@v; w=1/(1-Z*f); X,Y=X*w,Y*w; c,q=np.cos(np.radians(roll)),np.sin(np.radians(roll)); X,Y=X*c-Y*q,X*q+Y*c
    x0,x1,y0,y1=X.min(),X.max(),Y.min(),Y.max(); k=(W-13)/max(x1-x0,y1-y0); i=np.clip(np.int32((X-(x0+x1)/2)*k+W/2),0,W-1); j=np.clip(np.int32(W/2-(Y-(y0+y1)/2)*k),0,W-1); o=np.argsort(Z*w,kind='stable'); im=np.zeros((W,W),np.float32); h=np.zeros((W,W),np.float32); im[j[o],i[o]]=own[o]; h[j,i]=1
    B=lambda a,s:cv2.GaussianBlur(a,(0,0),s); hp=lambda a,m,s1,s2:B(a*m,s1)/(B(m,s1)+1e-3)-B(a*m,s2)/(B(m,s2)+1e-3); k_=cv2.erode(np.uint8((M>0)&(B(h,2)>.5)),np.ones((9,9),np.uint8))>0; A,C=hp(im,h,5,40),hp(G,M,5,40); best=-1
    for dx in range(-12,13,4):
        for dy in range(-12,13,4): t=cv2.warpAffine(A,np.float32([[1,0,dx],[0,1,dy]]),(W,W)); best=max(best,float(np.corrcoef(t[k_],C[k_])[0,1]))
    return best
def find(D,N,own,pic,m):
    q=np.random.default_rng(0).permutation(len(D)); o=[]
    for r in starts(D[q[:9000]],m): c=fine.fit(D[q[:350000]],m,r[1:]); o.append((c[0]+.2*pattern(D[q[:900000]],N,own[q[:900000]],pic,m,c),c))
    return sorted(o,key=lambda z:-z[0])
def rgb_of(g,t):
    im=np.array(g.visual.material.baseColorTexture.convert('RGB')); uv=np.asarray(g.visual.uv)[g.faces[t]].mean(1); H,W=im.shape[:2]; return im[np.clip(((1-uv[:,1])*H).astype(int),0,H-1),np.clip((uv[:,0]*W).astype(int),0,W-1)]
def draw(D,col,cam,W=700):
    _,az,el,f,roll=cam; P=D-(D.max(0)+D.min(0))/2; P=P/np.linalg.norm(P,axis=1).max(); a_,e=np.radians(az),np.radians(el); v=np.array([np.sin(a_)*np.cos(e),-np.cos(a_)*np.cos(e),np.sin(e)]); r=np.array([np.cos(a_),np.sin(a_),0]); u=np.cross(v,r); u=u if u[2]>0 else -u; X,Y,Z=P@r,P@u,P@v; w=1/(1-Z*f); X,Y=X*w,Y*w; c,q=np.cos(np.radians(roll)),np.sin(np.radians(roll)); X,Y=X*c-Y*q,X*q+Y*c
    x0,x1,y0,y1=X.min(),X.max(),Y.min(),Y.max(); k=(W-13)/max(x1-x0,y1-y0); i=np.clip(np.int32((X-(x0+x1)/2)*k+W/2),0,W-1); j=np.clip(np.int32(W/2-(Y-(y0+y1)/2)*k),0,W-1); o=np.argsort(Z*w,kind='stable'); im=np.full((W,W,3),128,np.uint8); im[j[o],i[o]]=col[o]; return cv2.medianBlur(im,3)
def framed(pic,m,W=700):
    y,x=np.where(m); a,b,c,d=y.min(),y.max()+1,x.min(),x.max()+1; s=(W-12)/max(b-a,d-c); g=np.where(m[...,None],pic,128).astype(np.uint8)[a:b,c:d]; g=cv2.resize(g,(round((d-c)*s),round((b-a)*s)),interpolation=cv2.INTER_AREA); o=np.full((W,W,3),128,np.uint8); y0,x0=(W-g.shape[0])//2,(W-g.shape[1])//2; o[y0:y0+g.shape[0],x0:x0+g.shape[1]]=g; return o
def spots(a,b,W=700,near=.05):
    """surface points that match between two pictures AND sit at the same place; chance level = the same count with one picture shifted"""
    s=cv2.SIFT_create(4000,contrastThreshold=.008); G=lambda q:cv2.createCLAHE(3,(8,8)).apply(cv2.cvtColor(q,cv2.COLOR_RGB2GRAY)); ka,da=s.detectAndCompute(G(a),None); kb,db=s.detectAndCompute(G(b),None)
    if da is None or db is None: return 0,0
    pa,pb=np.float32([k.pt for k in ka]),np.float32([k.pt for k in kb]); da,db=(np.sqrt(q/(q.sum(1,keepdims=True)+1e-6)) for q in(da,db)); S=da@db.T; d=np.linalg.norm(pa[:,None]-pb[None],axis=2); n=0; best=S.max(1); loc=np.where(d<near*W,S,-1); return int((loc.max(1)>=best-1e-6).sum()),len(pa)
def agree(im,b,hm,bm,W=350):
    """light, dark and colour differences inside the object, broad and middle size, at the same place"""
    f=lambda q:cv2.cvtColor(cv2.resize(q,(W,W),interpolation=cv2.INTER_AREA).astype(np.float32)/255,cv2.COLOR_RGB2LAB); g=lambda m:cv2.resize(m.astype(np.uint8),(W,W),interpolation=cv2.INTER_NEAREST).astype(np.float32); A,B_,ma,mb=f(im),f(b),g(hm),g(bm); B=lambda a,s:cv2.GaussianBlur(a,(0,0),s); k=cv2.erode(np.uint8((ma>0)&(mb>0)),np.ones((7,7),np.uint8))>0; best=-1; U=[]
    for X,m in((A,ma),(B_,mb)):
        n=B(m,2)+1e-3; Y=np.dstack([B(X[...,i]*m,2)/n for i in range(3)]); U.append(Y-Y[k].mean(0))
    w=np.array([.5,1,1])
    for dx in range(-8,9,4):
        for dy in range(-8,9,4): t=cv2.warpAffine(U[0],np.float32([[1,0,dx],[0,1,dy]]),(W,W))[k]*w; q=U[1][k]*w; t=t-t.mean(0); q=q-q.mean(0); best=max(best,float((t*q).sum()/np.sqrt((t*t).sum()*(q*q).sum()+1e-6)))
    return best
def of(g,V,pic,m):
    """camera of the picture for this shape, how sure, and why"""
    import proj; P,f=trimesh.sample.sample_surface(trimesh.Trimesh(V,g.faces,process=False),1000000,seed=0); P=np.asarray(P); col=rgb_of(g,f); own=proj.own_colour(g,f); b=framed(pic,m); bm=fine.norm(m,700); q=np.random.default_rng(0).permutation(len(P)); o=[]
    for r in starts(P[q[:9000]],m,5): c=refine(P[q[:600000]],col[q[:600000]],own[q[:600000]],pic,m,fine.fit(P[q[:250000]],m,r[1:]),quick=True); a=agree(draw(P,col,c),b,fine.sil(P,*c[1:],n=700),bm); o.append((c[0]+.3*a,a,c))
    o.sort(key=lambda z:-z[0]); s,a,c=o[0]; pt=pattern(P,None,own,pic,m,c); far=[z[0] for z in o if abs((z[2][1]-c[1]+180)%360-180)>=60]; mg=s-max(far) if far else 1.
    return dict(cam=tuple(float(x) for x in c),agree=a,pattern=pt,margin=mg,sure=bool(c[0]>=.88 and (pt>=.4 or (a>=.25 and mg>=.03))))
def refine(P,col,own,pic,m,cam,quick=False):
    """the outline alone does not fix the camera height: settle direction, height, nearness and tilt with outline, colours and pattern together"""
    b=framed(pic,m); T=fine.norm(m); bm=fine.norm(m,700); q=np.random.default_rng(1).permutation(len(P)); Q=P[q[:250000]]; Q=Q-(Q.max(0)+Q.min(0))/2; Q=Q/np.linalg.norm(Q,axis=1).max(); S=P[q[:600000]]; cs,os_=col[q[:600000]],own[q[:600000]]; memo={}
    def sc(c):
        c=(float(c[0]%360),float(np.clip(c[1],-25,65)),float(np.clip(c[2],0,.7)),float(c[3])); k=tuple(round(x,3) for x in c)
        if k not in memo: u=fine.iou(fine.sil(Q,*c),T); z=(u,*c); memo[k]=(u+.3*agree(draw(S,cs,z),b,fine.sil(Q,*c,n=700),bm)+.2*pattern(S,None,os_,pic,m,z),z) if u>top-.03 else (u-1,z)
        return memo[k]
    top=0; top=fine.iou(fine.sil(Q,*cam[1:]),T); B=sc(cam[1:])
    for e in range(-12,37,6): B=max(B,sc((cam[1],cam[2]+e,cam[3],cam[4])),key=lambda z:z[0])
    for st in((4,5,.12,1.5),(2,2.5,.06,.7),(1,1.2,.03,.4))[:2 if quick else 3]:
        for _ in range(2):
            o=B[0]
            for i in range(4):
                for s in(-1,1): c=list(B[1][1:]); c[i]+=s*st[i]; B=max(B,sc(c),key=lambda z:z[0])
            if B[0]==o: break
    return B[1]
