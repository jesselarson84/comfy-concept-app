"""stray steps: sharp little ledges on an otherwise mirrored surface that have no twin on the other side. returns {view: length as share of the object size}"""
import numpy as np, cv2, trimesh
VW=dict(top=(0,1,2,1),bottom=(0,1,2,-1),front=(0,2,1,-1),back=(0,2,1,1),right=(1,2,0,1),left=(1,2,0,-1))
def maps(V,F,N=420,n=2500000):
    P,_=trimesh.sample.sample_surface(trimesh.Trimesh(V,F,process=False),n,seed=0); P=np.asarray(P); lo,hi=V[np.unique(F)].min(0),V[np.unique(F)].max(0); c=(lo+hi)/2; L=(hi-lo).max(); Q=(P-c)/L; o={}
    for v,(a,b,d,sg) in VW.items():
        i=np.int32((Q[:,a]+.5)*(N-1)); j=np.int32((Q[:,b]+.5)*(N-1)); h=np.full(N*N,-9.,np.float32); np.maximum.at(h,j*N+i,(Q[:,d]*sg).astype(np.float32)); o[v]=cv2.medianBlur(h.reshape(N,N),5)
    return o
def find(V,F,N=420):
    H=maps(V,F,N); out={}
    for v in H:
        h=H[v]; best=None
        for fl in((1,0) if v in('top','bottom') else (1,)):
            f=np.roll(cv2.flip(h,fl),0,0); ok=(h>-2)&(f>-2); 
            if ok.sum()<500: continue
            a=((np.abs(h-f)>.02)&ok).sum()/ok.sum(); both=ok.sum()/((h>-2)|(f>-2)).sum(); best=min(best,(a,-both,fl)) if best else (a,-both,fl)
        if not best or best[0]>.08: continue            # the side is not mirrored anyway: this test has nothing to say there
        inn=cv2.erode(np.uint8(h>-2),np.ones((9,9),np.uint8))>0; x=np.where(h>-2,h,0); s=cv2.dilate(x,np.ones((3,3)))-cv2.erode(x,np.ones((3,3))); wide=cv2.blur(s,(21,21)); e=((s>.0035)&(s>3*wide)&inn).astype(np.uint8); t=cv2.dilate(cv2.flip(e,best[2]),np.ones((13,13),np.uint8)); u=e&(1-t); n,lb,st,_=cv2.connectedComponentsWithStats(cv2.dilate(u,np.ones((3,3),np.uint8))); ln=[max(st[i,2],st[i,3]) for i in range(1,n) if max(st[i,2],st[i,3])>.03*N]; out[v]=round(sum(ln)/N,3)
    return out
