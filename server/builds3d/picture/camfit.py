"""general: which camera makes the 3D shape cover the picture's outline best? also: how much should each axis be stretched to match the picture"""
import numpy as np, cv2
N=112
def norm(m):
    y,x=np.where(m); a,b,c,d=y.min(),y.max()+1,x.min(),x.max()+1; s=(N-12)/max(b-a,d-c); q=cv2.resize(m[a:b,c:d].astype(np.uint8)*255,(max(1,round((d-c)*s)),max(1,round((b-a)*s))),interpolation=cv2.INTER_AREA)>127
    o=np.zeros((N,N),bool); y0,x0=(N-q.shape[0])//2,(N-q.shape[1])//2; o[y0:y0+q.shape[0],x0:x0+q.shape[1]]=q; return o
K=np.ones((3,3),np.uint8)
def sil(P,az,el,f):   # az 0 = camera in front (-y), +90 = camera at +x
    a,e=np.radians(az),np.radians(el); v=np.array([np.sin(a)*np.cos(e),-np.cos(a)*np.cos(e),np.sin(e)]); r=np.array([np.cos(a),np.sin(a),0]); u=np.cross(v,r)*1.0
    u=np.cross(v,r); u=u if u[2]>0 else -u; X,Y,Z=P@r,P@u,P@v; w=1/(1-Z*f); X,Y=X*w,Y*w
    x0,x1,y0,y1=X.min(),X.max(),Y.min(),Y.max(); s=(N-13)/max(x1-x0,y1-y0); i=np.int32((X-(x0+x1)/2)*s+N/2); j=np.int32(N/2-(Y-(y0+y1)/2)*s); o=np.zeros((N,N),np.uint8); o[np.clip(j,0,N-1),np.clip(i,0,N-1)]=1
    return cv2.morphologyEx(cv2.dilate(o,K),cv2.MORPH_CLOSE,np.ones((5,5),np.uint8))>0
iou=lambda a,b:(a&b).sum()/max((a|b).sum(),1)
def fit(P,m,az0=None):
    """P centred points, any scale -> (iou, az, el, f)"""
    P=P-(P.max(0)+P.min(0))/2; P=P/np.linalg.norm(P,axis=1).max(); T=norm(m); best=[]
    for az in (range(0,360,15) if az0 is None else np.arange(az0-15,az0+16,7.5)):
        for el in(-8,4,16,30):
            for f in(.15,): best.append((iou(sil(P,az,el,f),T),az,el,f))
    best=sorted(best,reverse=True)[:4 if az0 is None else 2]; out=[]
    for b in best:
        for sa,se,sf in((6,6,.15),(2.5,2.5,.08),(1,1,.04)):
            for _ in range(2): b=max([b]+[(iou(sil(P,b[1]+i*sa,np.clip(b[2]+j*se,-25,65),fv),T),b[1]+i*sa,float(np.clip(b[2]+j*se,-25,65)),fv) for i in(-1,0,1) for j in(-1,0,1) for fv in {round(float(np.clip(b[3]+q*sf,0,.6)),3) for q in(-1,0,1)}])
        out.append(b)
    return max(out)
def sweep(P,m,axis,S,az=None):
    """same fit with the shape stretched along one axis; returns iou per stretch"""
    o=[]
    for s in S: Q=P.copy(); Q[:,axis]*=s; o.append(fit(Q,m,az)[0])
    return o
