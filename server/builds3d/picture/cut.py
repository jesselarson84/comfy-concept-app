"""take off an extra copy of a single part: the picture shows one, the rough shape invented a second on the side the picture does not see. Nothing here knows what the part is"""
import sys; import json,os,shutil,numpy as np,trimesh; from scipy.spatial import cKDTree as KD; from scipy import sparse; from scipy.sparse.csgraph import connected_components as CC
def relax(V,f,m):
    """the patch as a stretched skin: border fixed, every inner point the even mean of its neighbours"""
    from scipy.sparse.linalg import spsolve
    n=len(V); E=np.unique(np.sort(np.r_[f[:,[0,1]],f[:,[1,2]],f[:,[2,0]]],1),axis=0); A=sparse.coo_matrix((np.ones(len(E)*2),(np.r_[E[:,0],E[:,1]],np.r_[E[:,1],E[:,0]])),(n,n)).tocsr(); d=np.asarray(A.sum(1)).ravel(); I=np.arange(m,n); M=(sparse.diags(d)-A).tocsr(); V=V.copy(); V[I]=np.c_[[spsolve(M[I][:,I].tocsc(),A[I][:,:m]@V[:m,c]) for c in range(3)]].T; return V
def m_area(X,F,q): a=np.linalg.norm(np.cross(X[F[:,1]]-X[F[:,0]],X[F[:,2]]-X[F[:,0]]),axis=1); return a[q].sum()/a.sum()
def off(n,Z,S):
    """Z: points on the extra copy, in the shape's straightened frame. Removes that surface and closes the hole with a flat-coloured, smoothed patch. returns a note, or None when nothing was changed"""
    import proj; mt=f'v2/glb/{n}_mat.json'; g,X=proj.load(n,mt); F=np.asarray(g.faces); uv=np.array(g.visual.uv); C=X[F].mean(1); d=KD(Z).query(C,distance_upper_bound=.012*S)[0]; gone=np.isfinite(d)
    _,w=np.unique(np.round(X/S*1e5).astype(np.int64),axis=0,return_inverse=True); w=w.reshape(-1); W=w[F]; nv=w.max()+1
    def edges(q): E=np.sort(np.r_[W[q][:,[0,1]],W[q][:,[1,2]],W[q][:,[2,0]]],1); return E
    # smooth the border: a face goes when most faces around its corners go
    for _ in range(6): c=np.zeros(nv); t=np.zeros(nv); np.add.at(c,W.ravel(),np.repeat(gone,3)); np.add.at(t,W.ravel(),1); gone=(c/t)[W].mean(1)>.5
    if gone.sum()<50 or m_area(X,F,gone)>.02: return None      # nothing there, or far too much to be one small extra piece
    K=np.nonzero(~gone)[0]; E=edges(K); l=CC(sparse.coo_matrix((np.ones(len(E)),(E[:,0],E[:,1])),(nv,nv)),directed=False)[1]; sz=np.bincount(l[W[K][:,0]]); K=K[sz[l[W[K][:,0]]]>.01*len(K)]      # crumbs left behind go too
    pos=np.zeros((nv,3)); pos[w]=X; one=np.zeros(nv,int); one[w]=np.arange(len(X)); e0=lambda q:np.r_[W[q][:,[0,1]],W[q][:,[1,2]],W[q][:,[2,0]]]
    a=e0(K); key=lambda z:z[:,0].astype(np.int64)*nv+z[:,1]; bd=a[~np.isin(key(a),key(a[:,::-1]))]; b0=e0(np.arange(len(F))); old=key(b0[~np.isin(key(b0),key(b0[:,::-1]))]); bd=bd[~np.isin(key(bd),old)]       # only the new border
    nx={}; [nx.setdefault(int(p),[]).append(int(q)) for p,q in bd]; L=[]
    while nx:
        s=next(iter(nx)); r=[s]; 
        while r[-1] in nx:
            q=nx[r[-1]].pop(); 
            if not nx[r[-1]]: del nx[r[-1]]
            if q==s: break
            r.append(q)
        if len(r)>2: L.append(r)
    NV=[]; NU=[]; NF=[]; b=len(X)
    sel=np.zeros(nv,bool)      # the cut edge itself is evened out first, a few steps, together with the faces beside it
    for r in L:
        B=pos[r].copy()
        for _ in range(12): B+=.5*((np.roll(B,1,0)+np.roll(B,-1,0))/2-B)
        lim=.006*S; mv=B-pos[r]; ln=np.linalg.norm(mv,axis=1,keepdims=True); pos[r]=pos[r]+mv*np.minimum(1,lim/np.maximum(ln,1e-12))
    X=pos[w]
    for r in L:
        B=pos[r]; m=len(r); rings=max(3,min(24,int(np.linalg.norm(B-B.mean(0),axis=1).mean()/(.008*S)))); c=B.mean(0); u=np.median(uv[one[r]],0); u=uv[one[r]][np.abs(uv[one[r]]-u).sum(1).argmin()]; R=[B]
        for i in range(1,rings): q=R[-1]; q=(q+.25*(np.roll(q,1,0)+np.roll(q,-1,0)-2*q)); R.append(q+(c-q)*(1/(rings-i+1)))
        V_=np.concatenate(R+[c[None]]); i=np.arange(m); j=(i+1)%m; f=[]
        for t in range(rings-1): o=t*m; f+=[np.c_[o+j,o+i,o+m+i],np.c_[o+j,o+m+i,o+m+j]]
        o=(rings-1)*m; f.append(np.c_[o+j,o+i,np.full(m,rings*m)]); f=np.concatenate(f); V_=relax(V_,f,m); NV.append(V_); NU.append(np.repeat(u[None],len(V_),0)); NF.append(f+b); b+=len(V_)
    V2=np.concatenate([X]+NV); U2=np.concatenate([uv]+NU); F2=np.concatenate([F[K]]+NF); M=np.array(json.load(open(mt))); Y=V2@np.linalg.inv(M).T; raw=f'v2/glb/{n}_before_cut.glb'; os.path.exists(raw) or shutil.copy(f'v2/glb/{n}.glb',raw)
    trimesh.Trimesh(np.c_[Y[:,0],Y[:,2],-Y[:,1]],F2,process=False,visual=trimesh.visual.TextureVisuals(uv=U2,material=g.visual.material)).export(f'v2/glb/{n}.glb'); return f'{len(F)-len(K)} faces off, {len(L)} holes closed'
