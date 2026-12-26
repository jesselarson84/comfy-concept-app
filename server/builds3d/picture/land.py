"""camera of the picture for a shape, found from where the details land and not only from the outline; the shape's width may be a little off, and is found with it.
then a gentle local shift (flow) so each detail of the picture sits on the same detail of the shape"""
import sys; import numpy as np,cv2,json,trimesh,proj,fine,cam2; from PIL import Image
def edges(g,m,s1,s2):
    B=lambda a,s:cv2.GaussianBlur(a,(0,0),s); m=m.astype(np.float32); d=B(g*m,s1)/(B(m,s1)+1e-3)-B(g*m,s2)/(B(m,s2)+1e-3); sd=np.sqrt(B(d*d*m,s2*2)/(B(m,s2*2)+1e-3)); return d/(sd+2)*m
def view(P,own,c,W=500):
    """grey picture of the shape through a camera, filling the frame the way fine.norm does"""
    a,e=np.radians(c[0]),np.radians(c[1]); v=np.array([np.sin(a)*np.cos(e),-np.cos(a)*np.cos(e),np.sin(e)]); r=np.array([np.cos(a),np.sin(a),0]); u=np.cross(v,r); u=u if u[2]>0 else -u; X,Y,Z=P@r,P@u,P@v; w=1/(1-Z*c[2]); X,Y=X*w,Y*w; q=np.radians(c[3]); X,Y=X*np.cos(q)-Y*np.sin(q),X*np.sin(q)+Y*np.cos(q); x0,x1,y0,y1=X.min(),X.max(),Y.min(),Y.max(); k=(W-13)/max(x1-x0,y1-y0); i=np.clip(np.int32((X-(x0+x1)/2)*k+W/2),0,W-1); j=np.clip(np.int32(W/2-(Y-(y0+y1)/2)*k),0,W-1); o=np.argsort(Z*w,kind='stable'); im=np.zeros((W,W),np.float32); h=np.zeros((W,W),np.uint8); im[j[o],i[o]]=own[o]; h[j,i]=1; f=cv2.morphologyEx(h,cv2.MORPH_CLOSE,np.ones((3,3),np.uint8)); hf=h.astype(np.float32); bl=cv2.GaussianBlur(im*hf,(0,0),1)/(cv2.GaussianBlur(hf,(0,0),1)+1e-3); return np.where(h>0,im,bl),f>0
def solve(P,own,pic,mk,start,width=True,W=500):
    P=P-(P.max(0)+P.min(0))/2; g=cam2.framed(pic,mk,W); T=fine.norm(mk,W); G=edges(cv2.cvtColor(g,cv2.COLOR_RGB2GRAY).astype(np.float32),T,2,14); memo={}
    def sc(c):
        c=(float(c[0]%360),float(np.clip(c[1],-25,65)),float(np.clip(c[2],0,.6)),float(np.clip(c[3],-4,4)),float(np.clip(c[4],.85,1.18))); k=tuple(round(x,3) for x in c)
        if k in memo: return memo[k]
        Q=P*np.array([c[4],c[4],1]); Q=Q/np.linalg.norm(Q,axis=1).max(); im,h=view(Q,own,c,W); iou=fine.iou(h,T); k_=cv2.erode((h&T).astype(np.uint8),np.ones((7,7),np.uint8))>0; E=edges(im,h,2,14); n=-1
        for dx in(-3,0,3):
            for dy in(-3,0,3): A=np.roll(E,(dy,dx),(0,1))[k_]; B=G[k_]; n=max(n,float((A*B).sum()/np.sqrt((A*A).sum()*(B*B).sum()+1e-6)))
        memo[k]=(iou+1.*n-.6*abs(c[4]-1),iou,n,c); return memo[k]
    L=[]
    for el in(-12,-4,4,14,26):
        for f in(.08,.3): L.append(max(sc((start[0]+d,el,f,0,w)) for d in(-8,0,8) for w in((.92,1,1.08) if width else (1,))))
    L.append(sc((*start[:4],1.))); L=sorted(set(L),reverse=True)[:4]; R=[]
    for b in L:
        for s in((4,4,.1,1,.04),(2,2,.05,.5,.02),(.7,.7,.02,.25,.01)):
            for _ in range(3):
                o=b
                for i in range(5 if width else 4):
                    for d in(-1,1): q=list(b[3]); q[i]+=d*s[i]; b=max(b,sc(q))
                if b is o: break
        R.append(b)
    return sorted(R,reverse=True)
def shift(C,own,cam,pic,mk,lim=.035):
    """picture-sized field: how far to move so the picture's details meet the shape's; and how well they agree afterwards"""
    H,W=mk.shape; y,x=np.where(mk); L=max(np.ptp(x),np.ptp(y)); k=700/L; w,h=int(W*k)+1,int(H*k)+1; X,Y,D,_=proj.seen(C,cam,pic,mk); b=proj.zbuf(np.int32(X*k),np.int32(Y*k),D,w,h); m=b>=0; im=np.where(m,own[b],0).astype(np.float32); T=cv2.resize(mk.astype(np.uint8),(w,h),interpolation=cv2.INTER_AREA)>0; g=cv2.resize(cv2.cvtColor(pic,cv2.COLOR_RGB2GRAY),(w,h),interpolation=cv2.INTER_AREA).astype(np.float32); u8=lambda e:np.uint8(np.clip(e*35+128,0,255))
    A,B=edges(im,m,1.5,16),edges(g,T,1.5,16); dis=cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM); dis.setFinestScale(1); f=dis.calc(u8(A),u8(B),None); r=dis.calc(u8(B),u8(A),None); gx,gy=np.meshgrid(np.arange(w,dtype=np.float32),np.arange(h,dtype=np.float32)); back=cv2.remap(r,gx+f[...,0],gy+f[...,1],cv2.INTER_LINEAR); bad=np.linalg.norm(f+back,axis=2); size=np.linalg.norm(f,axis=2); K=m&T
    c=np.exp(-(bad/3)**2)*(size<lim*700)*K*np.minimum(np.abs(A),1); G=lambda a,s:cv2.GaussianBlur(np.float32(a),(0,0),s); 
    u,v=(gx-w/2)/350,(gy-h/2)/350; Z=np.dstack([np.ones_like(u),u,v,u*u,u*v,v*v]); q=np.nonzero(c.ravel()>.05)[0]; q=q[np.random.default_rng(0).permutation(len(q))[:60000]]; Q=Z.reshape(-1,6)[q]; t=f.reshape(-1,2)[q]; w0=c.ravel()[q]; W_=w0.copy()      # one smooth bend for the whole picture, so straight lines stay straight
    for _ in range(12): qw=Q*W_[:,None]; M_=np.linalg.solve(Q.T@qw+np.diag([1,1,1,30,30,30]),qw.T@t); W_=w0/(1+(np.linalg.norm(Q@M_-t,axis=1)/3)**2)
    F=np.float32(Z@M_).clip(-lim*700,lim*700); BB=cv2.remap(B,gx+F[...,0],gy+F[...,1],cv2.INTER_LINEAR)
    s=12; loc=lambda Z:G(A*Z*K,s)/np.sqrt(G(A*A*K,s)*G(Z*Z*K,s)+1e-3); return F/k,(w,h,k),loc(B),loc(BB),K,(u8(A),u8(B),u8(BB))
