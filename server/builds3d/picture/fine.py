"""outline cover measured finely: many surface points on a fine grid, no thickening, camera refined there. fit(P,m,cam) -> (iou, az, el, f)"""
import numpy as np, cv2
N=400
def norm(m,n=N):
    y,x=np.where(m); a,b,c,d=y.min(),y.max()+1,x.min(),x.max()+1; s=(n-12)/max(b-a,d-c); q=cv2.resize(m[a:b,c:d].astype(np.uint8)*255,(max(1,round((d-c)*s)),max(1,round((b-a)*s))),interpolation=cv2.INTER_AREA)>127
    o=np.zeros((n,n),bool); y0,x0=(n-q.shape[0])//2,(n-q.shape[1])//2; o[y0:y0+q.shape[0],x0:x0+q.shape[1]]=q; return o
def sil(P,az,el,f,roll=0.,n=N):
    a,e=np.radians(az),np.radians(el); v=np.array([np.sin(a)*np.cos(e),-np.cos(a)*np.cos(e),np.sin(e)]); r=np.array([np.cos(a),np.sin(a),0]); u=np.cross(v,r); u=u if u[2]>0 else -u; X,Y,Z=P@r,P@u,P@v; w=1/(1-Z*f); X,Y=X*w,Y*w
    c,s=np.cos(np.radians(roll)),np.sin(np.radians(roll)); X,Y=X*c-Y*s,X*s+Y*c; x0,x1,y0,y1=X.min(),X.max(),Y.min(),Y.max(); k=(n-13)/max(x1-x0,y1-y0); i=np.int32((X-(x0+x1)/2)*k+n/2); j=np.int32(n/2-(Y-(y0+y1)/2)*k); o=np.zeros((n,n),np.uint8); o[np.clip(j,0,n-1),np.clip(i,0,n-1)]=1; return cv2.morphologyEx(o,cv2.MORPH_CLOSE,np.ones((3,3),np.uint8))>0
iou=lambda a,b:(a&b).sum()/max((a|b).sum(),1)
def shift(a,T):
    """the outlines may sit a few pixels apart when one thin tip differs: best small move"""
    b=0; A=a.astype(np.float32)
    for dx in range(-6,7,3):
        for dy in range(-6,7,3): b=max(b,iou(cv2.warpAffine(A,np.float32([[1,0,dx],[0,1,dy]]),a.shape[::-1])>.5,T))
    return b
def fit(P,m,cam):
    P=P-(P.max(0)+P.min(0))/2; P=P/np.linalg.norm(P,axis=1).max(); T=norm(m); g=lambda c:iou(sil(P,*c),T); b=(g((*cam,0.)),*cam,0.)
    for st in((4,4,.12,2),(2,2,.06,1),(1,1,.03,.5)):
        for _ in range(3):
            o=b
            for q in range(4):
                for d in(-1,1): c=list(b[1:]); c[q]+=d*st[q]; c[1]=float(np.clip(c[1],-25,65)); c[2]=float(np.clip(c[2],0,.7)); b=max(b,(g(c),*c))
            if b is o: break
    return (shift(sil(P,*b[1:]),T),*b[1:])
