"""general: finished picture + rough model -> six painted flat views in one shared frame. views.py item model look [sidelook]"""
import sys
from cx import *; from sheet import sheet; from flat import near,ext,V; from masks import mask; import tone as T; import numpy as np, cv2; from PIL import ImageDraw
SEEN=dict(front='its front',back='its back',right='its side',left='its side',top='straight above',bottom='straight below')
R=2048; PM={}; PA={}
def lab(a): return cv2.cvtColor(np.float32(a)/255,cv2.COLOR_RGB2LAB)
MD={}; PAIR={}; LV={}
def materials(own,pic,w,k=7):
    """the rough model's own colours in a few materials; each with the colour and contrast the picture has on that same material"""
    z=np.float32(own*[.6,1.5,1.5]); cv2.setRNGSeed(0); _,l,c=cv2.kmeans(z,k,None,(3,60,.1),3,cv2.KMEANS_PP_CENTERS); l=l.ravel(); o=[]
    for i in range(k):
        q=l==i
        if q.sum()<.01*len(l): continue
        W=w[q]; m=lambda x:(x*W[:,None]).sum(0)/W.sum(); a,b=m(own[q]),m(pic[q]); sd=lambda x,u:np.sqrt(((x-u)**2*W[:,None]).sum(0)/W.sum())+.5; r=np.clip(sd(pic[q],b)/sd(own[q],a),.9,1.7); o.append((c[i],a,b,[r[0],1,1]))
    return [np.array(x,np.float32) for x in zip(*o)]
def by_place(rgb,m,md,lv):
    C,a,b,r=md; L=lab(rgb); x_,y_=lv; k_=(y_[2]-y_[0])/max(x_[2]-x_[0],1); L[...,0]=(y_[1]+(L[...,0]-x_[1])*np.clip(k_,.7,1.4)).clip(0,100); M=m.astype(np.float32); s=max(2,.008*max(rgb.shape[:2])); n=cv2.GaussianBlur(M,(0,0),s)+1e-3; lo=np.dstack([cv2.GaussianBlur(L[...,i]*M,(0,0),s)/n for i in range(3)])[m]; d=((lo[:,None]*np.float32([.6,1.5,1.5])-C[None])**2).sum(2); w=np.exp(-(d-d.min(1,keepdims=True))/(2*7.**2)); w/=w.sum(1,keepdims=True); p=L[m]; q=sum(w[:,i:i+1]*(b[i]+(p-a[i])*r[i]) for i in range(len(C))); L[m]=q; L[...,0]=L[...,0].clip(0,100); o=rgb.copy(); o[m]=np.uint8((cv2.cvtColor(np.float32(L),cv2.COLOR_LAB2RGB).clip(0,1)*255)[m]); return o
def tone(rgb,m,n,look):
    if n in PAIR: return by_place(rgb,m,PAIR[n],LV[n])
    if n not in MD:   # one mapping, learnt from all six views together
        px=[]
        for v in V: i=Image.open(f'v2/o/{n}/{v}.png').resize((512,512)); px.append(np.array(i.convert('RGB'))[np.array(i.getchannel('A'))>127])
        l=Image.open(look).convert('RGB'); l.thumbnail((700,700)); mk=mask(l); mk=np.array(mk.convert('L') if isinstance(mk,Image.Image) else mk); mk=mk>(.5 if mk.max()<=1 else 127); MD[n]=T.learn(np.concatenate(px),np.array(l)[mk])
    return T.apply(rgb,m,MD[n])
def guide(n,v,look):
    im=Image.open(f'v2/o/{n}/{v}.png'); m=np.array(im.getchannel('A'))>127; a=tone(np.array(im.convert('RGB')),m,n,look); a[~m]=128; g=Image.fromarray(a); mm=Image.fromarray(np.uint8(m)*255)
    f=f'v2/glb/{n}_parts.json'
    if os.path.exists(f):
        J=json.load(open(f)); S=json.load(open(f'v2/o/{n}/geo.json'))['scale']; c=[(x+y)/2 for x,y in zip(J['lo'],J['hi'])]; W=g.width; u=lambda d:W/2+d*W/S
        body=m.copy(); far=dict(front=lambda p:-p['y'][0],back=lambda p:p['y'][1],right=lambda p:p['x'][1],left=lambda p:-p['x'][0],top=lambda p:p['z'][1],bottom=lambda p:-p['z'][0])[v]
        lay=Image.new('RGBA',g.size,(0,0,0,0)); d=ImageDraw.Draw(lay)
        for p in sorted(J['parts'],key=far):
            X,Y,Z=[[q-c[i] for q in p[a]] for i,a in enumerate('xyz')]
            h=dict(front=(X[0],X[1]),back=(-X[1],-X[0]),right=(Y[0],Y[1]),left=(-Y[1],-Y[0]),top=(X[0],X[1]),bottom=(-X[1],-X[0]))[v]; w=(-Z[1],-Z[0]) if v not in('top','bottom') else ((-Y[1],-Y[0]) )
            sh=p['side'] if v in('right','left') else p['back'] if v in('front','back') else 'rectangle'; b=[u(h[0]),u(w[0]),u(h[1]),u(w[1])]; col=(150,112,60,255) if sh=='ellipse' or p['back']=='ellipse' else (70,72,78,255)
            near_=(v=='right' and p['x'][1]>c[0]) or (v=='left' and p['x'][0]<c[0])
            if v=='top': continue
            one=Image.new('RGBA',g.size,(0,0,0,0)); (ImageDraw.Draw(one).ellipse if sh=='ellipse' else ImageDraw.Draw(one).rectangle)(b,fill=col,outline=(30,30,30,255))
            if v=='front' or (v in('right','left') and not near_): q=np.array(one); q[body]=0; one=Image.fromarray(q)
            lay.alpha_composite(one)
        pm=np.array(lay.getchannel('A'))>127; PM[(n,v)]=pm&~body; PA[(n,v)]=pm;  g.paste(lay.convert('RGB'),(0,0),lay.getchannel('A')); mm.paste(255,(0,0),lay.getchannel('A'))
    return g,np.array(mm)>127
THR={}; GD={}; PMK={}; near=near
def throw_in(g,v):
    """put the picture's own visible detail into the rough view where the camera match is sure"""
    if v not in THR: return g
    t,w,_=THR[v]; A=np.array(g).astype(np.float32); W=A.shape[0]; w=cv2.resize(w,(W,W)); t=cv2.resize(t,(W,W)); ok=cv2.morphologyEx((w>.12).astype(np.uint8),cv2.MORPH_CLOSE,np.ones((15,15),np.uint8)); ok=cv2.morphologyEx(ok,cv2.MORPH_OPEN,np.ones((25,25),np.uint8)); hole=(ok>0)&(w<=.12)
    if hole.any(): t=cv2.inpaint(t,hole.astype(np.uint8),5,cv2.INPAINT_TELEA)
    # the part the picture does not reach takes over its light: brightness difference at the seam, fading out away from it
    obj=THR[v][2].astype(np.uint8); obj=cv2.resize(obj,(W,W),interpolation=cv2.INTER_NEAREST)>0; La,Lt=lab(A.clip(0,255)),lab(t); sg=W*.02; o_=(cv2.erode(ok,np.ones((9,9),np.uint8))>0)&obj; q=cv2.resize(o_.astype(np.float32),(512,512),interpolation=cv2.INTER_AREA); df=cv2.resize((Lt-La)*o_[...,None],(512,512),interpolation=cv2.INTER_AREA); s0=512*.03; far=cv2.GaussianBlur(q,(0,0),s0*3)+1e-3; D=cv2.GaussianBlur(df,(0,0),s0*3)/far[...,None]; fade=np.clip(far*4,0,1)[...,None]; mean=np.clip((Lt-La)[o_].mean(0),-25,25) if o_.sum()>500 else np.zeros(3); D=cv2.resize(np.float32(D*fade+mean*(1-fade)),(W,W));      # away from the seam: the average difference, so no part keeps another light
    Lb=La+D*[1,.7,.7]; Lb[...,0]=np.maximum(Lb[...,0],La[...,0]*.45).clip(0,100); A2=cv2.cvtColor(np.float32(Lb),cv2.COLOR_LAB2RGB).clip(0,1)*255; A=np.where((obj&(PMK.get(v,np.zeros_like(obj))==0))[...,None],A2,A)
    al=np.clip(cv2.GaussianBlur(cv2.erode(ok,np.ones((7,7),np.uint8)).astype(np.float32),(0,0),9),0,1)[...,None]; return Image.fromarray(np.uint8(np.clip(A*(1-al)+t*al,0,255)))
def twin(X,F):
    """are the left and right sides of the shape the same? only then may the picture be thrown on the far side too"""
    import steps; H=steps.maps(X,F); h=H['right']; f=H['left']; ok=(h>-2)&(f>-2); return float(((np.abs(h-f)>.03)&ok).sum()/max(ok.sum(),1))
CAM={}
def prepare(k,n,look):
    """throw the picture back through the camera found for the kept shape; only when that camera is sure"""
    import proj; THR.clear(); GD.clear(); mt=f'v2/glb/{n}_mat.json'; full=n.endswith('_full'); g,X=proj.load(n,mt if os.path.exists(mt) and not full else None); b=n.replace('_full',''); c=json.load(open(f'v2/glb/{b}_cam.json')); s=json.load(open(f'v3/{k}/state.json')); pic=np.array(Image.open(look).convert('RGB')); mk=np.array(Image.open(f"v3/{k}/comp{s['comp']}_m.png").convert('L'))>127
    cam=tuple(c['cam']); w=np.ptp(proj.load(b,f'v2/glb/{b}_mat.json')[1],0); tw=twin(X,g.faces); S=json.load(open(f'v2/o/{n}/geo.json'))['scale']
    import cam2,fine,trimesh; D,t_=trimesh.sample.sample_surface(trimesh.Trimesh(X,g.faces,process=False),900000,seed=0); D=np.asarray(D); cam=fine.fit(D[:250000],mk,cam[1:4]); cam=cam2.refine(D,cam2.rgb_of(g,t_),proj.own_colour(g,t_),pic,mk,cam)      # the kept shape may have been corrected after the camera was found: settle it again nearby
    if c['sure']:
        import colcheck; C_,ow,pc_,ww=colcheck.pairs(g,X,pic,mk,cam); q_=np.nonzero(ww>.35)[0]; q_=np.random.default_rng(0).permutation(q_)[:80000]
        if len(q_)>5000: PAIR[n]=materials(ow[q_],pc_[q_],ww[q_])
        V_=X[np.unique(g.faces)]; o_,r_=[],[]       # the flat renders are lit, the own colours are not: bring them to the same level first
        for v in('front','back','right','left','top'):
            i_=proj.points(C_,v,512,S,(V_.min(0)+V_.max(0))/2); z_=Image.open(f'v2/o/{n}/{v}.png').resize((512,512)); k_=(i_>=0)&(np.array(z_.getchannel('A'))>200); o_.append(ow[i_[k_]]); r_.append(lab(np.array(z_.convert('RGB')))[k_])
        o_,r_=np.concatenate(o_),np.concatenate(r_); LV[n]=[np.percentile(r_[:,0],p_) for p_ in(10,50,90)],[np.percentile(o_[:,0],p_) for p_ in(10,50,90)]; print('light of render and of own colour',np.round(LV[n]))
    r=dict(camera=[round(float(q),3) for q in cam],sure=c['sure'],agree=round(c['agree'],2),pattern=round(c['pattern'],2),sides_differ=round(tw,3))
    a,e=np.radians(cam[1]),np.radians(cam[2]); mir=tw<.06; d=dict(front=np.cos(a)*np.cos(e),back=-np.cos(a)*np.cos(e),right=np.sin(a)*np.cos(e),left=-np.sin(a)*np.cos(e),top=np.sin(e)); CAM.clear(); CAM.update(d)
    if mir: d['right']=d['left']=max(d['right'],d['left'])
    if c['sure']: o,_,_=proj.flat_views(g,X,pic,mk,R,S,mirror=mir,cam=cam); THR.update({v:o[v] for v in o if d[v]>=.4})
    r['sides']=list(THR); json.dump(r,open(f'v2/f/{k}/throw.json','w')); print(k,'picture put back onto the shape:',r,flush=True)
def fine_energy(im,m,size=900):
    """how much fine surface detail (specks, grain, lines) an object shows, at the same size for every picture; its outer rim left out"""
    y,x=np.where(m); a,b,c,d=y.min(),y.max()+1,x.min(),x.max()+1; s=size/max(b-a,d-c); q=cv2.resize(np.array(im)[a:b,c:d],None,fx=s,fy=s,interpolation=cv2.INTER_AREA); mm=cv2.resize(m[a:b,c:d].astype(np.uint8),q.shape[1::-1],interpolation=cv2.INTER_NEAREST); mm=cv2.erode(mm,np.ones((25,25),np.uint8))>0; L=cv2.cvtColor(q.astype(np.float32)/255,cv2.COLOR_RGB2LAB); B=lambda z:cv2.GaussianBlur(z,(0,0),6); h=np.sqrt(((cv2.GaussianBlur(L,(0,0),1.2)-B(L))**2).sum(2)); return float(np.median(cv2.blur(h,(31,31))[mm])) if mm.sum()>500 else 0.
def outline_ok(im,cm):
    """the painting must stay inside the shape's own outline and fill it: 1 = perfect"""
    a=np.array(im).astype(np.float32); m=cm>127; far=cv2.dilate(m.astype(np.uint8),np.ones((15,15),np.uint8))>0; bg=np.median(a[~far],0) if (~far).sum()>500 else np.full(3,128.); d=np.abs(a-bg).max(2); dv=cv2.blur(d,(9,9)); stray=((dv>22)&~far).sum()/m.sum(); inn=cv2.erode(m.astype(np.uint8),np.ones((15,15),np.uint8))>0; g=cv2.cvtColor(np.uint8(a),cv2.COLOR_RGB2GRAY).astype(np.float32); sd=np.sqrt(np.maximum(cv2.blur(g*g,(15,15))-cv2.blur(g,(15,15))**2,0)); empty=(inn&(dv<5)&(sd<1.5)).sum()/m.sum(); return float(1-stray-empty)
def detail_kept(v,im,mk):
    import proj
    if v not in THR: return None
    t,w,m=THR[v]; z=lambda a,i=cv2.INTER_AREA:cv2.resize(a,(1000,1000),interpolation=i); d,sh=proj.kept(z(t),z(w),z(np.array(im)),z(np.uint8(mk))>0); return None if d is None else round(d,3)
def crop(m):
    y,x=ext(m,1),ext(m,0); w,h=x[1]-x[0],y[1]-y[0]; mx=.08*max(w,h); W=max(w+2*mx,(h+2*mx)*.5); H=max(h+2*mx,W*.5); cx,cy=sum(x)/2,sum(y)/2; return [int(cx-W/2),int(cy-H/2),int(cx+W/2),int(cy+H/2)]
def pad(im,b,fill): c=Image.new(im.mode,(b[2]-b[0],b[3]-b[1]),fill); c.paste(im,(-b[0],-b[1])); return c
def P(v,note): return (f'Picture 1 is a rough flat view of an object, seen from {SEEN[v]}, no perspective. Picture 2 is the same object, finished, seen from another angle. Make picture 1 into a sharp finished picture: every part keeps its exact outline, place and size from picture 1, and gets the material, colour, pattern and light of the same part in picture 2. Keep every opening, line, edge and marking that picture 1 shows, at the same place. Clean smooth surfaces, no crumples or smears. {note}Plain even mid-grey background (#808080), soft even light, no floor, no shadow.')
def run(k,n,look,side=None,chs=(.88,.8,.7),only=V):
    t=time.time(); out=f'v2/f/{k}'; os.makedirs(out,exist_ok=True); note=''; prepare(k,n,look)
    if os.path.exists(f'v2/glb/{n}_parts.json'):
        pr=json.load(open(f'v2/glb/{n}_parts.json'))['parts']; N={p['part']:p for p in json.load(open('v2/b.json'))[k]['parts']}; nm=[]; [nm.append(p['part']) for p in pr if p['part'] not in nm]
        note='The plain flat shapes under the body are its '+' and '.join(f"{q} ({N[q]['shape']})" for q in nm)+': render them as those real parts, at that exact place and size, fixed to the body. '
    ff=f"v2/glb/{n.replace('_full','')}_fit.json"
    if n.endswith('_full') and os.path.exists(ff):
        N={p['part']:p for p in json.load(open('v2/b.json'))[k]['parts']}; nm=[p['part'] for p in json.load(open(ff))['parts']]; mt=json.load(open(f'v3/{k}/material.json')) if os.path.exists(f'v3/{k}/material.json') else {}; note='Among its parts are '+' and '.join(f"{nm.count(q)} {q} ({N[q]['shape']}"+(f"; plain smooth {mt[q]}, no wood, no grain, no pattern" if q in mt else '')+")" for q in dict.fromkeys(nm))+': keep each one exactly where picture 1 has it. '
    G={}; SF={}; pic_=Image.open(look).convert('RGB'); fp=fine_energy(pic_,np.array(Image.open(look[:-4]+'_m.png').convert('L'))>127) if os.path.exists(look[:-4]+'_m.png') else 0
    for v in only:
        lk=look
        if side and v in('right','left'): lk=f'{out}/look_{v}.png'; s=Image.open(side).convert('RGB'); (s if v=='left' else s.transpose(Image.FLIP_LEFT_RIGHT)).save(lk)
        g,m=guide(n,v,look); g=throw_in(g,v); GD[v]=detail_kept(v,g,m); b=crop(m); c=pad(g,b,(128,128,128)); cm=pad(Image.fromarray(np.uint8(m)*255),b,0); c.save(f'{out}/guide_{v}.png'); G[v]=(c,cm,b,lk,g.size); SF[v]=fine_energy(c,np.array(cm)>127)/fp if fp else 1.
    print(k,'surface detail of the rough views against the picture',{v:round(q,2) for v,q in SF.items()},flush=True)
    log={}; lf=f'{out}/log.json'
    if os.path.exists(lf): log=json.load(open(lf))
    for v in only:                      # one view at a time, saved at once, so a restart loses at most one
        if v in log and os.path.exists(f'{out}/m_{v}.png'): continue
        best=None; L=[]; c,cm,b,lk,sz=G[v]
        soft=SF[v]<.6       # the rough model is only a blur here: more freedom, and the surface has to come from the picture
        for ch in ((.96,.92)+tuple(chs) if soft else chs):
            im=wait(klein(c,P(v,('Large surfaces in picture 1 are blurred: give them the full crisp surface that the same material has in picture 2. ' if soft else '')+(note if v!='top' else '')),int(os.environ.get('SEED','1')),mp=1.5,change=ch,second=lk)).resize(c.size,Image.LANCZOS); mk=np.array(cm)>127       # the outline is the shape's own, never cut out again
            s=outline_ok(im,np.array(cm)); 0 and near(mk,np.array(cm)>127,max(3,round(max(c.size)*.006))); L.append([ch,round(float(s),3)]); pm=PM.get((n,v))
            if pm is not None and pm.sum()>200: q=np.array(pad(Image.fromarray(np.uint8(pm)*255),b,0))>127; r=(mk&q).sum()/q.sum(); s=min(s,r+.03); L[-1].append(round(float(r),2))
            fi=Image.new('RGB',sz,(128,)*3); fi.paste(im,(b[0],b[1])); fm=Image.new('L',sz,0); fm.paste(Image.fromarray(np.uint8(mk)*255),(b[0],b[1])); d=detail_kept(v,fi,np.array(fm)>127)
            if d is not None: ok_=d>=.8*GD[v]; L[-1].append(dict(detail=d,guide=GD[v],lost=not ok_)); s=s if ok_ else s-.05
            if soft: fe=fine_energy(fi,np.array(fm)>127)/fp; L[-1].append(dict(surface=round(fe,2),rough=round(SF[v],2))); s=s if fe>=.6 else s-.04
            if best is None or s>best[0]: best=(s,im,mk)
            if s>=.98: break
        s,im,mk=best; e=np.array(im); lim=cv2.erode(mk.astype(np.uint8),np.ones((9,9),np.uint8))>0; ed=mk&~lim&(np.abs(e.astype(int)-128).max(2)<14); im=Image.fromarray(cv2.inpaint(e,ed.astype(np.uint8),3,cv2.INPAINT_TELEA)) if ed.any() else im; f=Image.new('RGB',sz,(128,128,128)); a=Image.fromarray(np.uint8(mk)*255); f.paste(im,(b[0],b[1]),a); f.save(f'{out}/{v}.png'); q=Image.new('L',sz,0); q.paste(a,(b[0],b[1])); q.save(f'{out}/m_{v}.png')
        log[v]=L; json.dump(log,open(lf,'w')); print(k,v,L,round(time.time()-t),'s',flush=True)
    # an answer for every item, also when the picture could not be put back: fine detail of the side the picture faces most, against the picture itself
    FF=[v for v in only if CAM.get(v,0)>=.4 and v!='top'] or [max((v for v in only if v in CAM),key=CAM.get)]; pic=Image.open(look).convert('RGB'); st_=json.load(open(f'v3/{k}/state.json')); pm=np.array(Image.open(f"v3/{k}/comp{st_['comp']}_m.png").convert('L'))>127; a,ff=max((fine_energy(Image.open(f'{out}/{v}.png').convert('RGB'),np.array(Image.open(f'{out}/m_{v}.png'))>127),v) for v in FF); b=fine_energy(pic,pm); json.dump(dict(view=ff,painted=round(a,2),picture=round(b,2),share=round(a/max(b,1e-3),2)),open(f'{out}/fine.json','w')); print(k,'fine detail',a,b)
    sheet([(v,f'{out}/{v}.png') for v in only]+[('guide '+v,f'{out}/guide_{v}.png') for v in only],f'look/f_{k}.png',6,420)
if __name__=='__main__': run(*sys.argv[1:4],side=sys.argv[4] if len(sys.argv)>4 else None)
