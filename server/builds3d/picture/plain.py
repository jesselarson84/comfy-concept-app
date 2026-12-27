"""the six rough views to paint over. Seen side: the picture itself, laid on where its details meet the shape's. Unseen side: only the plain colours of the same surface (no lettering, no parts), with the shape's own relief"""
import sys; import numpy as np,cv2,json,trimesh,proj,cam2,os,land; from PIL import Image; from scipy.spatial import cKDTree as KD
lab=lambda a:cv2.cvtColor(np.float32(a)/255,cv2.COLOR_RGB2LAB); rgb=lambda L:np.uint8(cv2.cvtColor(np.float32(L),cv2.COLOR_LAB2RGB).clip(0,1)*255); VS=('front','back','right','left','top','bottom'); G=lambda a,s:cv2.GaussianBlur(np.float32(a),(0,0),s)
def fill(g,edge):
    """grey picture with every patch removed that is closed in on all sides: dark ones, then bright ones"""
    k=np.ones((3,3),np.uint8)
    for sg in(1,-1):
        q=np.int16(g)*sg; m=np.where(edge,q,300).astype(np.int16)
        for i in range(900):
            n=np.maximum(cv2.erode(m,k),q)
            if i%20==0 and (n==m).all(): break
            m=n
        g=m*sg
    return g
def plain_picture(pic,mk,n=600):
    """the picture without its markings: thin strokes and closed-in patches go, broad colour fields stay"""
    H,W=mk.shape; y,x=np.where(mk); s=n/max(np.ptp(x),np.ptp(y)); w,h=int(W*s),int(H*s); p=cv2.resize(pic,(w,h),interpolation=cv2.INTER_AREA); m=cv2.resize(mk.astype(np.uint8),(w,h),interpolation=cv2.INTER_AREA)>0; m=cv2.erode(m.astype(np.uint8),np.ones((3,3),np.uint8))>0; p=cv2.inpaint(p,(~m).astype(np.uint8),3,cv2.INPAINT_TELEA) if False else p; I=nearest(p,m); L=np.uint8(np.clip(lab(I)*[2.55,1,1]+[0,128,128],0,255)); edge=~cv2.erode(m.astype(np.uint8),np.ones((3,3),np.uint8)).astype(bool)
    k=int(.018*n)*2+1; L=np.dstack([cv2.medianBlur(L[...,i],k) for i in range(3)]); f=small_only(L,n,edge); f=np.dstack([cv2.medianBlur(f[...,i],k) for i in range(3)]); d=cv2.distanceTransform(m.astype(np.uint8),cv2.DIST_L2,5); thick=cv2.dilate((d>.03*n).astype(np.uint8),cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(int(.07*n)|1,)*2))>0; al=G(thick,2)[...,None]; raw=np.uint8(np.clip(lab(I)*[2.55,1,1]+[0,128,128],0,255)); raw=np.dstack([cv2.medianBlur(raw[...,i],5) for i in range(3)]); f=f*al+raw*(1-al); return cv2.resize(rgb((np.float32(f)-[0,128,128])/[2.55,1,1]),(W,H),interpolation=cv2.INTER_LINEAR)
def small_only(a,n,edge):
    """only marking-sized patches are taken out: broad fields of colour are the paint itself. A taken patch gets the colour around it"""
    f=fill(a[...,0],edge); ch=(np.abs(np.int16(a[...,0])-f)>14).astype(np.uint8); k,l,q,_=cv2.connectedComponentsWithStats(ch); d=cv2.distanceTransform(ch,cv2.DIST_L2,5); big=np.zeros(k); np.maximum.at(big,l.ravel(),d.ravel()); ok=(big*2<.11*n)&(np.maximum(q[:,2],q[:,3])<.2*n); ok[0]=False; z=cv2.dilate(ok[l].astype(np.uint8),np.ones((7,7),np.uint8))>0; return nearest(a,~z)
def nearest(p,m):
    _,l=cv2.distanceTransformWithLabels((~m).astype(np.uint8),cv2.DIST_L2,5,labelType=cv2.DIST_LABEL_PIXEL); y,x=np.where(m); t=np.zeros(l.max()+1,int); t[l[y,x]]=np.arange(len(y)); q=t[l]; return p[y[q],x[q]]
def build(k,n,comp,cam,W=2048,H=512,out=None):
    g,X=proj.load(n,f'v2/glb/{n}_mat.json'); pic=np.array(Image.open(f'v3/{k}/comp{comp}.png').convert('RGB')); mk=np.array(Image.open(f'v3/{k}/comp{comp}_m.png').convert('L'))>127; m=trimesh.Trimesh(X,g.faces,process=False); P,t=trimesh.sample.sample_surface(m,5000000,seed=0); P=np.asarray(P); N=m.face_normals[t]; C=(P,N); S=json.load(open(f'v2/o/{n}/geo.json'))['scale']; V=X[np.unique(g.faces)]; c=(V.min(0)+V.max(0))/2; own=lab(cam2.rgb_of(g,t)[None])[0]
    K=proj.Cam(P[:200000],mk,(0,*cam[:4])); q=slice(0,900000); F,(w_,h_,s_),l0,l1,KK,dbg=land.shift((P[q],N[q]),proj.own_colour(g,t)[q],K,pic,mk); base_px=K.px
    def px(Q): x,y=base_px(Q); i,j=np.clip(np.int32(x*s_),0,w_-1),np.clip(np.int32(y*s_),0,h_-1); return x+F[j,i,0],y+F[j,i,1]
    K.px=px; e=KK&(np.abs(np.float32(dbg[0])-128)>12); rep=dict(agree_before=round(float(l0[e].mean()),2),agree_after=round(float(l1[e].mean()),2),shift=round(float(np.linalg.norm(F,axis=2)[KK].mean()*s_/7),2)); pl=plain_picture(pic,mk); a,wt=proj.colour(C,K,pic,mk); b,_=proj.colour(C,K,pl,mk)
    # colours for the unseen surface
    r=np.random.default_rng(0); src=np.nonzero(wt>.3)[0]; src=src[r.permutation(len(src))[:700000]]; sr2=np.nonzero(wt>.12)[0]; sr2=sr2[r.permutation(len(sr2))[:300000]]; T=KD(P[src]); bl=lab(b[None])[0]
    ft=lambda i:np.c_[np.abs(P[i,0]-c[0])/S*3,(P[i,1]-c[1])/S*2,(P[i,2]-c[2])/S*4,N[i]*[0,.25,.5],own[i]*[.012,.03,.03]]; T2=KD(ft(sr2)); sr3=sr2[:12000]; T3=KD(ft(sr3)); O={}
    for v in VS:
        i=proj.points(C,v,H,S,c); m_=i>=0; j=i[m_]; col=np.zeros((len(j),3),np.float32); got=np.zeros(len(j),bool)
        for M in(np.array([-1,1,1]),):
            z=np.nonzero(~got)[0]; p=(P[j[z]]-c)*M+c; d,u=T.query(p,8,distance_upper_bound=.014*S,workers=8); f=np.isfinite(d); u2=np.where(f,u,0); ok=f&((N[src[u2]]*(N[j[z]]*M)[:,None]).sum(2)>.75); hit=ok.sum(1)>=3; ww=ok[hit][...,None]; col[z[hit]]=(bl[src[u2[hit]]]*ww).sum(1)/ww.sum(1); got[z[hit]]=True
        z=np.nonzero(~got)[0]
        if len(z):
            td=cv2.distanceTransform(m_.astype(np.uint8),cv2.DIST_L2,5); th=(cv2.dilate((td>.03*H).astype(np.uint8),cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(int(.07*H)|1,)*2))>0)[m_][z]      # broad surfaces ask a wide neighbourhood, thin parts only what is right beside them
            for q_,T_k,s_k in((th,T3,sr3),(~th,T2,sr2)):
                if q_.any(): _,u=T_k.query(ft(j[z[q_]]),61,workers=8); col[z[q_]]=np.median(bl[s_k[u]],1)
        B=np.zeros((H,H,3),np.float32); B[m_]=col; B=nearest(B,m_); q8=np.uint8(np.clip(B*[2.55,1,1]+[0,128,128],0,255)); td=cv2.distanceTransform(m_.astype(np.uint8),cv2.DIST_L2,5); th=cv2.dilate((td>.03*H).astype(np.uint8),cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(int(.07*H)|1,)*2))>0; ta=G(th,1.5)[...,None]; md=lambda k:np.float32(np.dstack([cv2.medianBlur(q8[...,x],k) for x in range(3)])); B=((G(md(31),4)*ta+md(3)*(1-ta))-[0,128,128])/[2.55,1,1]; o_=np.zeros((H,H),np.float32); o_[m_]=own[j,0]; o_=nearest(o_[...,None],m_)[...,0]; wv=np.zeros((H,H),np.float32); wv[m_]=wt[j]
        up=lambda x:cv2.resize(np.float32(x),(W,W),interpolation=cv2.INTER_LINEAR); ge=Image.open(f'v2/o/{n}/geo_{v}.png').resize((W,W)); al=np.array(ge.getchannel('A'))>127; gl=lab(np.array(ge.convert('RGB')))[...,0]; gl=nearest(gl[...,None],al)[...,0]; med=np.median(gl[al]); rel=gl-med; sup=np.clip(G(np.abs(gl-G(gl,.006*W)),.006*W)/2.5,0,1); oh=up(o_); oh=np.clip(G(oh,2)-G(oh,.03*W),-25,25)
        L=up(B); L[...,0]=(L[...,0]*(1+.011*rel)+.5*oh*sup).clip(2,99); base=rgb(L); O[v]=dict(base=base,al=al,plain=up(B),geo=gl)
    fv,_,_=proj.flat_views(g,X,pic,mk,W,S,mirror=False,cam=(0,*cam[:4]),views=('front','back','right','left','top')) if False else (None,0,0)
    for v in VS:
        i=proj.points(C,v,W,S,c) if v!='bottom' else None; o=O[v]; al=o['al']
        if i is None: o['guide']=np.where(al[...,None],o['base'],128).astype(np.uint8); o['seen']=np.zeros((W,W),np.float32); continue
        h=(i>=0).astype(np.float32); z=(P-c)@np.array(proj.AX[v][1],float); dz=np.where(i>=0,z[i],-1e9).astype(np.float32); h*=dz>cv2.dilate(dz,np.ones((7,7),np.uint8))-.012*S; A=a[i].astype(np.float32)*h[...,None]; w=wt[i]*h; T_=np.zeros_like(A); wo=np.zeros_like(w); d_=h>0; T_[d_]=A[d_]; wo[d_]=w[d_]
        for sg in(.8,1.6,3.): nn=G(h,sg); g_=(~d_)&al&(nn>.08); T_[g_]=(G(A,sg)/(nn[...,None]+1e-6))[g_]; wo[g_]=(G(w,sg)/(nn+1e-6))[g_]; d_|=g_
        ok=cv2.morphologyEx((wo>.15).astype(np.uint8),cv2.MORPH_CLOSE,np.ones((15,15),np.uint8)); ok=cv2.morphologyEx(ok,cv2.MORPH_OPEN,np.ones((21,21),np.uint8))>0; hole=ok&(wo<=.12)&al; T8=np.uint8(T_.clip(0,255)); T8=cv2.inpaint(T8,hole.astype(np.uint8),5,cv2.INPAINT_TELEA) if hole.any() else T8
        # the unseen part takes over the light of the seen part next to it
        La,Lt=lab(o['base']),lab(T8); s_ok=ok&al; far=G(s_ok,.05*W)+1e-3; D=(G(np.where(s_ok,Lt[...,0]-La[...,0],0),.05*W)/far)*np.clip(far*4,0,1); La[...,0]=(La[...,0]+np.clip(D,-20,20)).clip(2,99); ba=rgb(La); al_=np.clip(G(cv2.erode(ok.astype(np.uint8),np.ones((9,9),np.uint8)),8),0,1)[...,None]; gd=ba*(1-al_)+T8*al_; o['guide']=np.where(al[...,None],gd,128).clip(0,255).astype(np.uint8); o['seen']=np.where(al,al_[...,0],0)
    if out:
        os.makedirs(out,exist_ok=True)
        for v in VS: o=O[v]; Image.fromarray(o['guide']).save(f'{out}/g_{v}.png'); Image.fromarray(np.where(o['al'][...,None],o['base'],128).astype(np.uint8)).save(f'{out}/b_{v}.png'); Image.fromarray(np.uint8(o['al'])*255).save(f'{out}/m_{v}.png'); Image.fromarray(np.uint8(o['seen']*255)).save(f'{out}/s_{v}.png')
        np.savez_compressed(f'{out}/plain.npz',**{v:np.float16(cv2.resize(O[v]['plain'],(512,512))) for v in VS}); json.dump(rep,open(f'{out}/rep.json','w')); Image.fromarray(np.hstack(dbg)).save(f'{out}/flow.png'); q=Image.new('RGB',(1800,1200)); [q.paste(Image.open(f'{out}/g_{v}.png').resize((600,600)),(600*(i%3),600*(i//3))) for i,v in enumerate(('left','front','right','back','top','bottom'))]; q.save(f'{out}/all.png'); Image.fromarray(pl).save(f'{out}/plain.png')
    print(n,rep,flush=True); return O
def camera(k,n,comp,width=False):
    g,X=proj.load(n,f'v2/glb/{n}_mat.json'); D,t=trimesh.sample.sample_surface(trimesh.Trimesh(X,g.faces,process=False),250000,seed=0); pic=np.array(Image.open(f'v3/{k}/comp{comp}.png').convert('RGB')); mk=np.array(Image.open(f'v3/{k}/comp{comp}_m.png').convert('L'))>127; c=json.load(open(f'v2/glb/{n}_cam.json'))['cam']; return land.solve(np.asarray(D),proj.own_colour(g,t),pic,mk,tuple(c[1:4])+(c[4] if len(c)>4 else 0.,),width,W=400)[0]
if __name__=='__main__': k,n,comp,out=sys.argv[1:5]; r=camera(k,n,comp); print(n,np.round(r[:3],3),np.round(r[3],2)); json.dump(r,open(f'v2/glb/{n}_land.json','w')); build(k,n,comp,r[3],out=out); json.dump({v:round(float((np.array(Image.open(f'{out}/s_{v}.png'))>127).sum()/(np.array(Image.open(f'{out}/m_{v}.png'))>127).sum()),2) for v in VS},open(f'{out}/seen.json','w'))      # how much of each view comes from the picture
