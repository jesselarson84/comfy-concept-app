"""general: take off narrow lumps, fins and stubs that hang under the body but are not in the completed picture. + measured check for loose pieces"""
import numpy as np, trimesh, cv2, camfit as cf
from scipy import ndimage as nd
def closed(P,lo,hi,G=260,w=.13):
    s=G/max(hi[0]-lo[0],hi[1]-lo[1]); n=(int((hi[0]-lo[0])*s)+3,int((hi[1]-lo[1])*s)+3); i=np.int32((P[:,:2]-lo[:2])*s)+1; h=np.full(n,np.inf); np.minimum.at(h,(i[:,0],i[:,1]),P[:,2]); bad=~np.isfinite(h)
    j=nd.distance_transform_edt(bad,return_distances=False,return_indices=True); h=nd.grey_opening(h[tuple(j)],size=(5,5)); r=max(2,int(w/2*min(n))); y,x=np.ogrid[-r:r+1,-r:r+1]; c=nd.grey_closing(h,footprint=x*x+y*y<=r*r); c=nd.gaussian_filter(c,1.2); return h,c,s
def clean(V,F,mask,uv=None,sym=True):
    """V z-up front -y. cuts narrow lumps off under the body, only well inside its outline, and closes the spot with a smooth patch. undoes itself if that opens the shell. returns V,F,uv,share,why"""
    P=trimesh.Trimesh(V,F,process=False).sample(500000,seed=0); lo,hi=V.min(0),V.max(0); L=max(hi-lo); h,c,s=closed(P,lo,hi); H,W=h.shape; e=max(4,int(.1*min(H,W))); lowz=lo[2]+.45*(hi[2]-lo[2]); no=lambda sh,w:(V,F,uv,sh,w)
    foot=np.zeros((H,W),bool); i=i0=np.int32((P[:,:2]-lo[:2])*s)+1; low=P[:,2]<lowz; foot[i[low,0],i[low,1]]=True; foot=nd.binary_fill_holes(nd.binary_closing(foot,iterations=2)); dist=nd.distance_transform_edt(foot)
    # a solid underside that no picture shows: both lumps and trenches there are invented. Use a smooth, mirrored version of it
    solid=float((h[2:-2,2:-2]<lowz).mean()); smooth=solid>.8 and sym
    if smooth:
        hm=nd.median_filter(h,size=7,mode='nearest'); gx,gy=np.gradient(hm*s); flat=(np.hypot(gx,gy)<.9)&foot&(h<lowz); flat=nd.binary_opening(flat,iterations=2); q,nn=nd.label(flat); flat=q==1+np.argmax(np.bincount(q.ravel())[1:]) if nn else flat
        flat=nd.binary_fill_holes(nd.binary_closing(np.pad(flat,20),iterations=max(3,int(.12*min(H,W))))[20:-20,20:-20]); flat=(flat|flat[::-1])&foot; dist=nd.distance_transform_edt(flat); e=max(3,int(.05*min(H,W)))
        k=max(7,int(.3*min(H,W))|1); m=nd.median_filter(h,size=k,mode='nearest'); m=nd.gaussian_filter((m+m[::-1])/2,k/5); u=np.clip((dist-1)/(e*1.5),0,1); u=u*u*(3-2*u); c=h*(1-u)+m*u
    d=c-h; seed=(d>.012*L)&(dist>e); l,n=nd.label(d>.004*L); keep=[q for q in np.unique(l[seed]) if q]; cut=np.isin(l,keep)&(dist>3)
    if smooth: cut=u>.02; keep=[1]
    if not keep: return no(0.,'nothing hangs under it')
    sh=float(cut.mean()); f=lambda a,X:nd.map_coordinates(a,((X[:,:2]-lo[:2])*s+1).T,order=1,mode='nearest')
    if mask is not None:
        A=P[::55]; B=A.copy(); q=(f(cut.astype(float),A)>.5)&(A[:,2]<f(c,A))&(A[:,2]<lowz); B[q,2]=f(c,A)[q]; a=cf.fit(A,mask); g=cf.fit(B,mask,a[1])
        if g[0]<a[0]-.004: return no(sh,f'kept: they are in the picture ({a[0]:.3f} with, {g[0]:.3f} without)')
    full=np.zeros((H,W),bool); full[i0[:,0],i0[:,1]]=True; full=nd.binary_erosion(nd.binary_closing(full),iterations=1) if smooth else full
    if smooth:      # stop before steep edges, one clean area only
        st=nd.binary_dilation(np.hypot(*np.gradient(h*s))>1.3,iterations=1)&(u<.75); cut&=full&~st; cut=nd.binary_opening(cut,iterations=2); q,nn=nd.label(cut); cut=nd.binary_fill_holes(q==1+np.argmax(np.bincount(q.ravel())[1:])) if nn else cut
    big=nd.binary_dilation(cut,iterations=1 if smooth else 2)&(full|(not smooth)); t=np.where(cut,c,h)+.0008*L
    T=V[F].mean(1); gone=(f((nd.binary_erosion(cut)&(u>.12)).astype(float) if smooth else cut.astype(float),T)>.5)&(T[:,2]<(np.maximum(f(c,T),f(h,T))+.006*L if smooth else f(c,T)-.002*L))&(T[:,2]<lowz); K=F[~gone]
    a,b=np.nonzero(big[:-1,:-1]&big[1:,:-1]&big[:-1,1:]&big[1:,1:]); pt=lambda x,y:np.c_[(x-.5)/s+lo[0],(y-.5)/s+lo[1],t[x,y]]; p0,p1,p2,p3=pt(a,b),pt(a+1,b),pt(a+1,b+1),pt(a,b+1)
    Q=[np.stack([p0,p2,p1],1),np.stack([p0,p3,p2],1)]; cell=np.zeros((H+1,W+1),bool); cell[a,b]=True; up=np.array([0,0,.02*L])
    for dx,dy,A_,B_ in((-1,0,p3,p0),(1,0,p1,p2),(0,-1,p0,p1),(0,1,p2,p3)):      # a rim going up into the body along the patch's edge, so no slit stays open
        r=~cell[a+dx,b+dy]; A_,B_=A_[r],B_[r]; Q+=[np.stack([A_,B_,B_+up],1),np.stack([A_,B_+up,A_+up],1)]
    N=np.concatenate(Q).reshape(-1,3); V2=np.r_[V,N]; F2=np.r_[K,np.arange(len(N)).reshape(-1,3)+len(V)]; u2=uv
    if uv is not None:
        from scipy.spatial import cKDTree
        ks=np.unique(F if smooth else K); ks=ks[V[ks,2]<lowz]; u2=np.r_[uv,np.repeat(uv[ks[cKDTree(V[ks]).query(N.reshape(-1,3,3).mean(1))[1]]],3,0)]
    a,b=inside_seen(V,F),inside_seen(V2,F2)
    if max(b[k]-a[k] for k in a)>.003: return no(sh,f'left as it was: taking them off would open the shell {b}')
    return V2,F2,u2,sh,'smoothed: the underside is in no picture' if smooth else 'cut off and closed'
def loose(V,F,N=110):
    P=trimesh.Trimesh(V,F,process=False).sample(400000,seed=0); lo=P.min(0); s=(N-3)/np.ptp(P,0).max(); g=np.zeros((N,)*3,bool); i=np.int32((P-lo)*s)+1; g[i[:,0],i[:,1],i[:,2]]=True; l,n=nd.label(g,np.ones((3,3,3))); c=np.sort(np.bincount(l.ravel())[1:])[::-1]; return [round(float(x/c.sum()),4) for x in c[1:] if x/c.sum()>.002]
def inside_seen(V,F,N=70):
    """share of each flat view in which the first surface hit is seen from behind (an open or torn shell). dict side->share"""
    m=trimesh.Trimesh(V,F,process=False); lo,hi=V.min(0),V.max(0); L=max(hi-lo); o={}
    for nme,ax,sg in(('bottom',2,1),('top',2,-1),('front',1,1),('back',1,-1),('left',0,1),('right',0,-1)):
        a,b=[i for i in range(3) if i!=ax]; st=L/N; A,B=np.meshgrid(np.arange(lo[a]+st/2,hi[a],st),np.arange(lo[b]+st/2,hi[b],st)); O=np.zeros((A.size,3)); O[:,a]=A.ravel(); O[:,b]=B.ravel(); O[:,ax]=lo[ax]-L*.1 if sg>0 else hi[ax]+L*.1; D=np.zeros_like(O); D[:,ax]=sg
        T=m.ray.intersects_first(O,D); T=T[T>=0]; o[nme]=round(float((m.face_normals[T][:,ax]*sg>.05).mean()),3) if len(T) else 0.
    return o

def make_room(V,y_in,need,back,start=.33):
    """raise the unseen underside smoothly towards one end so that hidden parts fit above the lowest line, as the references show. y_in: inner end of the parts, need: how much at that place"""
    lo,hi=V.min(0),V.max(0); L=hi[1]-lo[1]; lowz=lo[2]+.45*(hi[2]-lo[2]); sg=1 if back else -1; r=np.clip((sg*(V[:,1]-y_in)+start*L)/(start*L),0,1); r=r*r*(3-2*r); f=np.clip((lowz-V[:,2])/(lowz-lo[2]),0,1); f=f*f*(3-2*f); Y=V.copy(); Y[:,2]+=need*r*f; return Y
