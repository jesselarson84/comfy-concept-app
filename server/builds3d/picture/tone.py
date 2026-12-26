"""general colour match: ONE mapping for all six views, learnt from the pooled views against the finished picture"""
import numpy as np, cv2
from scipy.spatial import cKDTree
def lab(a): return cv2.cvtColor(np.float32(a)/255,cv2.COLOR_RGB2LAB)
def learn(src,dst,n=6000,it=60,seed=0):   # src,dst: Nx3 rgb pixels
    r=np.random.default_rng(seed); p=lab(src[r.integers(0,len(src),n)][None])[0].astype(float); q=lab(dst[r.integers(0,len(dst),n)][None])[0].astype(float); x=p.copy()
    for _ in range(it):
        Q,_r=np.linalg.qr(r.normal(size=(3,3)))
        for k in range(3): u=x@Q[:,k]; o=np.argsort(u); t=np.sort(q@Q[:,k]); x[o]+=np.outer(t-u[o],Q[:,k])*.5
    T=cKDTree(p); D=x-p; _,i=T.query(p,60); D=D[i].mean(1); return T,D      # neighbours averaged, so nearby colours move together
def apply(rgb,m,md):
    T,D=md; g=lab(rgb); p=g[m].astype(float); d,i=T.query(p[:, :],12,workers=8); w=1/(d+1); g[m]=p+(D[i]*w[...,None]).sum(1)/w.sum(1,keepdims=True); o=rgb.copy(); o[m]=np.uint8(np.clip(cv2.cvtColor(np.float32(g),cv2.COLOR_LAB2RGB),0,1)[m]*255); return o
