"""part count and matching pairs, measured in 3D. The part list and counts come from the pictures; each part is found in the picture, carried onto the shape through its camera, and then looked for at the mirrored place on the other side"""
import sys; from auto import *; import re,count,proj,fine,trimesh,cv2; from scipy.spatial import cKDTree as KD; from scipy import ndimage as nd
def read(t):
    """name -> box, whatever way the list was written"""
    o={}
    for n,b in re.findall(r'"name"\s*:\s*"([^"]+)"\s*,\s*"box"\s*:\s*"?\[([^\]]+)\]',t)+re.findall(r'"([^"]+)"\s*:\s*"?\[\s*([\d.,\s]+)\]',t):
        q=[float(x) for x in re.findall(r'[\d.]+',b)]
        if n!='box' and len(q)==4: o.setdefault(n.lower().strip().rstrip('s'),q)
    return o
def boxes(k,comp,E):
    """where each part is in the picture: two votes that must agree"""
    f=f'v3/{k}/boxes_{comp}.json'
    if os.path.exists(f): return json.load(open(f))
    n=', '.join(p['part'] for p in E); q=f'Find these parts of the {A[k]["type"]} in the picture: {n}. Give one tight box around ONE clearly visible example of each, the one nearest to us. Leave out parts you cannot see. Coordinates 0 to 1000 as [left, top, right, bottom]. JSON only: {{"part name":[0,0,0,0]}}'
    R=[]; o={}
    def iou(a,c): I=max(0,min(a[2],c[2])-max(a[0],c[0]))*max(0,min(a[3],c[3])-max(a[1],c[1])); U=(a[2]-a[0])*(a[3]-a[1])+(c[2]-c[0])*(c[3]-c[1])-I; return I/U if U>0 else 0
    for z in(1000,1300,900,1150,800):      # up to five answers; a part counts as found once two of them agree
        R.append(read(ask(q,[f'v3/{k}/comp{comp}.png'],size=z)))
        for p in E:
            nm=p['part'].lower().strip().rstrip('s'); b=[r[nm] for r in R if nm in r]
            for a in range(len(b)):
                for c in range(a):
                    if p['part'] not in o and iou(b[a],b[c])>.4: o[p['part']]=((np.array(b[a])+np.array(b[c]))/2).tolist()
        if len(R)>1 and len(o)>=.7*len(E): break
    json.dump(o,open(f,'w')); return o
def thin(P,S,n=72,r=.045):
    """points on pieces that stick out: gone after rounding the solid off with a ball"""
    lo=P.min(0)-3*S/n; h=S/n; I=np.floor((P-lo)/h).astype(int); G=np.zeros(I.max(0)+4,bool); G[tuple(I.T)]=1; G=nd.binary_closing(np.pad(G,2),iterations=1)[2:-2,2:-2,2:-2]; F=nd.binary_fill_holes(G)
    for a in range(3):      # solid seen from the axes too, so small holes in the skin do not matter
        F|=np.stack([nd.binary_fill_holes(s) for s in np.moveaxis(G,a,0)]).transpose(np.argsort([a]+[b for b in range(3) if b!=a])) if a<0 else F
    d=nd.distance_transform_edt(F); q=r*n; core=d>q; O=nd.distance_transform_edt(~core)<=q+1; return ~O[tuple(I.T)],F.mean()
EXTRA=[]
def check(k,b,comp,log_=print):
    EXTRA.clear(); E=count.expected(k); B=boxes(k,comp,E); g,X=proj.load(b,f'v2/glb/{b}_mat.json'); P,_=trimesh.sample.sample_surface(trimesh.Trimesh(X,g.faces,process=False),400000,seed=0); P=np.asarray(P); c0=(P.max(0)+P.min(0))/2; P=P-c0; S=np.ptp(P,0).max(); mk=np.array(Image.open(f'v3/{k}/comp{comp}_m.png').convert('L'))>127; c=json.load(open(f'v2/glb/{b}_cam.json')); cam=fine.fit(P[:200000],mk,c['cam'][1:4])
    # the shape's own mirror plane: the one across which it repeats itself best, whichever side was named the front
    q_=P[::40]; kd=KD(P[::4]); err_=[np.minimum(kd.query(q_*m_)[0],.1*S).mean()/S for m_ in(np.array([-1,1,1]),np.array([1,-1,1]))]; ax=int(err_[1]<err_[0]*.8)
    Q=P/np.linalg.norm(P,axis=1).max(); _,az,el,f,roll=cam; a,e=np.radians(az),np.radians(el); v=np.array([np.sin(a)*np.cos(e),-np.cos(a)*np.cos(e),np.sin(e)]); r=np.array([np.cos(a),np.sin(a),0]); u=np.cross(v,r); u=u if u[2]>0 else -u; x,y,z=Q@r,Q@u,Q@v; w=1/(1-z*f); x,y=x*w,y*w; q=np.radians(roll); x,y=x*np.cos(q)-y*np.sin(q),x*np.sin(q)+y*np.cos(q)
    ys,xs=np.where(mk); H,W=mk.shape; px=(x-x.min())/np.ptp(x)*(xs.max()-xs.min())+xs.min(); py=(y.max()-y)/np.ptp(y)*(ys.max()-ys.min())+ys.min(); zw=z*w; gi=(py/H*250).astype(int)*400+(px/W*250).astype(int); o=np.full(400*400,-9.); np.maximum.at(o,gi,zw); vis=zw>o[gi]-.03
    T,_=thin(P,S); hh=S/60; IT=np.floor(P[T]/hh).astype(int); I0=IT.min(0)-1; GT=np.zeros(IT.max(0)-I0+2,bool); GT[tuple((IT-I0).T)]=1; LT,_n=nd.label(GT,np.ones((3,3,3))); lab_=lambda Z:LT[tuple((np.floor(Z/hh).astype(int)-I0).T)]; mir=np.array([1,-1,1]) if ax else np.array([-1,1,1]); t=KD(P[T]) if T.sum()>50 else None; allt=KD(P); F=[]; J=[]
    for p in E:
        if p['part'] not in B: J.append((p['part'],'NOT JUDGED','not found in the picture')); continue
        l,tp,rr,bt=np.array(B[p['part']])/1000*[W,H,W,H]; s=(px>=l)&(px<=rr)&(py>=tp)&(py<=bt)&vis
        if s.sum()<80: J.append((p['part'],'NOT JUDGED','not on the shape')); continue
        out=T[s].mean(); K=P[s&T]
        if len(K)<60 or out<.25: J.append((p['part'],'flush',round(float(out),2))); continue
        # the biggest connected piece inside the box
        h=S/60; I=np.floor((K-K.min(0))/h).astype(int)+1; G=np.zeros(I.max(0)+2,bool); G[tuple(I.T)]=1; L,_n=nd.label(G,np.ones((3,3,3))); li=L[tuple(I.T)]; K=K[li==np.bincount(li).argmax()]; size=np.ptp(K,0).max()/S
        if len(K)<60 or size<.08: J.append((p['part'],'small',round(float(size),2))); continue
        K=K[np.random.default_rng(0).permutation(len(K))[:3000]]; M=K*mir; best=0; bo=np.zeros(3); tol=.02*S; big=max(.15*np.ptp(K,0).max(),.03*S)
        for i in range(3):      # the twin may sit a little differently
            off=np.zeros(3) if i==0 else off
            for d in np.array(np.meshgrid(*[[-1,0,1]]*3)).reshape(3,-1).T*big/2**i:
                sh=(t.query(M+off+d,distance_upper_bound=tol)[0]<tol).mean()
                if sh>best: best,bo=sh,off+d
            off=bo if best>0 else off
        MM=M+bo; near=t.query(MM,distance_upper_bound=tol); tw=P[T][near[1][near[0]<tol]]; joined=len(tw)>30 and np.bincount(lab_(K)).argmax()==np.bincount(lab_(tw)).argmax(); mid=abs(K[:,ax].mean())/S; cross=(K[:,ax]>.01*S).mean()*(K[:,ax]<-.01*S).mean()
        J.append((p['part'],p['count'],'pair' if p['pair'] else 'single','twin',round(float(best),2),'off middle',round(float(mid),2),'size',round(float(size),2),'one piece' if joined else 'apart')+(('twin joined to it: cannot tell one from two',) if joined and p['count']==1 and cross<.05 and mid>.03 and best>.6 else ()))
        if p['count']==1 and not p['pair'] and cross<.05 and mid>.03 and best>.6 and not joined:
            F.append(f"two of the {p['part']}, the picture shows one"); sd=np.sign(MM[:,ax].mean()); Pt=P[T]; lt=lab_(Pt); own_l=np.bincount(lab_(tw)).argmax() if len(tw)>30 else -1; nr=KD(MM).query(Pt,distance_upper_bound=.08*S)[0]; EXTRA.append((p['part'],Pt[np.isfinite(nr)&(lt==own_l)&(Pt[:,ax]*sd>.03*S)]+c0,S))
        if p['pair'] and p['count']==2 and cross<.05 and best<.6: F.append(f"left and right {p['part']} do not match ({best:.0%})")
    J.append(('mirror plane','side to side' if ax==0 else 'front to back',[round(float(x),4) for x in err_])); return F,J
if __name__=='__main__':
    for a in sys.argv[1:]: k,b,c=a.split(','); print(k,b,*check(k,b,int(c)),flush=True)
