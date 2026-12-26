"""turn a rough model so its mirror plane faces front; writes mat.json (Blender axes: z up, front = -y)"""
import sys,json,numpy as np,trimesh
from scipy.spatial import cKDTree
def run(n):
    m=trimesh.load(f'v2/glb/{n}.glb',force='mesh'); P=m.sample(12000,seed=0) if True else None; P=np.c_[P[:,0],-P[:,2],P[:,1]]  # gltf y-up -> z-up
    c=(P.max(0)+P.min(0))/2; c[:2]=P[:,:2].mean(0); Q=P-c; T=cKDTree(Q); size=np.ptp(Q,0).max(); R=Q[::4]
    def score(t,d):
        nrm=np.array([np.cos(t),np.sin(t),0]); r=R-2*((R@nrm)-d)[:,None]*nrm; return T.query(r)[0].mean()/size
    def best(ts,ds): return min((score(t,d),t,d) for t in ts for d in ds)
    s=[(score(t,0),t) for t in np.radians(np.arange(0,180,3))]; cand=sorted(s)[:6]; res=[]
    for _,t in cand:
        b=(9,t,0)
        for st in(3,1,.3): b=best(b[1]+np.radians(st*np.linspace(-1,1,5)),b[2]+size*.01*st*np.linspace(-1,1,5))
        res.append(b)
    lo=min(r[0] for r in res); ok=[r for r in res if r[0]<lo*1.15+.0003]
    turn=lambda t:(np.degrees(t)+45)%90-45
    b=min(ok,key=lambda r:abs(turn(r[1]))); a=-b[1]; M=[[np.cos(a),-np.sin(a),0],[np.sin(a),np.cos(a),0],[0,0,1]]
    print(n,'mirror error %.4f of size, plane at %.1f deg'%(b[0],np.degrees(b[1])),[(round(r[0],4),round(np.degrees(r[1]),1)) for r in res]); return np.array(M),b[0],P
def run2(n):
    R,err,P=run(n)
    if err>.012:      # not a mirrored object: square it up to its own footprint
        import cv2
        Q=P[:,:2]; h=cv2.convexHull(np.float32(Q))[:,0]; a=min(np.radians(np.arange(0,90,.5)),key=lambda t:np.ptp(h@[np.cos(t),np.sin(t)])*np.ptp(h@[-np.sin(t),np.cos(t)])); print(n,'no mirror plane, squared to its footprint at',np.degrees(a)); R=np.array([[np.cos(a),np.sin(a),0],[-np.sin(a),np.cos(a),0],[0,0,1]])
    return R,float(err)
if __name__=='__main__':
    for n in sys.argv[1:]: json.dump(run(n)[0].tolist(),open(f'v2/glb/{n}_mat.json','w'))
