"""the automatic loop: shape -> straighten -> measure -> correct -> judge -> again, at most 3 rounds, best one kept. loop.py item...
same code and settings for every item; every decision goes to v3/<item>/log.txt"""
import sys
from auto import *; from judge import judge; import trimesh,straight,propcheck as pc,camfit as cf,under,cam2,steps
from PIL import ImageDraw,ImageFont
zup=lambda V:np.c_[V[:,0],-V[:,2],V[:,1]]
def idle_comfy():
    try: free(); time.sleep(3)
    except Exception: pass
def front(k,n,R):
    """which side is the front: six questions, each with the four sides in another order, most votes win"""
    render(n,f'v2/glb/{n}_mat.json'); V4=[rgb(f'v2/o/{n}/{v}.png',500) for v in('front','right','back','left')]; t=A[k]['type']; vote=[0.]*4
    for o in((0,1,2,3),(2,3,0,1),(1,2,3,0),(3,0,1,2),(3,2,1,0),(1,0,3,2)):
        S=[V4[i].copy() for i in o]
        for i,im in enumerate(S): ImageDraw.Draw(im).text((12,4),str(i+1),font=ImageFont.truetype('C:/Windows/Fonts/segoeuib.ttf',44),fill='red')
        r=js(ask(f'The first picture shows a {t}. The second picture shows four flat views of a rough 3D copy of it, numbered 1 to 4. Which number shows its FRONT, the end or face that people call the front of a {t}, seen straight on? Which number shows its back? JSON only: {{"front":1,"back":3}}',[f'v2/{k}_src.png',row(S)],size=1600)) or {}
        try: vote[o[(int(r['front'])-1)%4]]+=1; vote[(o[(int(r['back'])-1)%4]+2)%4]+=.5
        except Exception: pass
    q=int(np.argmax(vote)); a=-np.radians(90*q); return np.array([[np.cos(a),-np.sin(a),0],[np.sin(a),np.cos(a),0],[0,0,1]]).round(9)@R,dict(votes=vote,side=q)
def facing(k):
    """which side of the object does the original picture show? asked once per item, three ways, majority"""
    f=f'v3/{k}/face.json'
    if os.path.exists(f): return json.load(open(f))['side']
    t=A[k]['type']; Q=[f'Which side of the {t} faces the camera most in this picture: its front, a side, or its back?',f'Someone photographed this {t}. Did they stand in front of it, beside it, or behind it? In front and a bit to one side still counts as front.',f'Look at the {t}. Is the side that people normally look at or use first turned towards us (front), turned away from us (back), or exactly side on (side)?']; a=[(js(ask(q+' JSON only: {"answer":"front" or "side" or "back"}',[f'v2/{k}_src.png'],size=900)) or {}).get('answer') for q in Q]; c=[x for x in a if x in('front','side','back')]; s=max(('front','side','back'),key=c.count) if c else 'front'; json.dump(dict(side=s,votes=a),open(f,'w')); log(k,'the picture shows its',s,a); return s
def body(k,n,known_front=False,comp=None):
    """straighten, face front, correct the proportions. returns facts"""
    s=st(k); g=trimesh.load(f'v2/glb/{n}.glb',force='mesh'); V=zup(g.vertices); P=zup(g.sample(9000,seed=0)); comp=comp or s['comp']; m=np.array(Image.open(f"v3/{k}/comp{comp}_m.png").convert('L'))>127
    if known_front: R,err=np.eye(3),0.
    else:
        R,err=straight.run2(n); json.dump(R.tolist(),open(f'v2/glb/{n}_mat.json','w')); R,fr=front(k,n,R); log(k,n,'front answer',fr)
    c=cam2.of(g,V@R.T,np.array(Image.open(f"v3/{k}/comp{comp}.png").convert('RGB')),m); side=facing(k); far=lambda a:abs((a+180)%360-180); fits=lambda a:dict(front=far(a)<=75,side=45<=far(a)<=135,back=far(a)>=105)[side]
    if not known_front and not fits(c['cam'][1]):
        mid=dict(front=lambda x:far(x),side=lambda x:abs(far(x)-90),back=lambda x:180-far(x))[side]; z=min((90,-90,180),key=lambda q:mid(c['cam'][1]+q)); a=np.radians(z); R=np.array([[np.cos(a),-np.sin(a),0],[np.sin(a),np.cos(a),0],[0,0,1]]).round(9)@R; log(k,n,f"camera at {c['cam'][1]:.0f} deg but the picture shows the {side} -> turned by {z}"); c['cam']=(c['cam'][0],(c['cam'][1]+z)%360,*c['cam'][2:])
    json.dump(dict(comp=comp,**{a:c[a] for a in('cam','agree','pattern','margin','sure')}),open(f'v2/glb/{n}_cam.json','w'),default=float); log(k,n,f"camera: outline {c['cam'][0]:.3f}, turn {c['cam'][1]:.0f}, colours agree {c['agree']:.2f}, ahead of other directions by {c['margin']:.3f}, {'sure' if c['sure'] else 'not sure'}")
    size=np.ptp(V@R.T,0); f=cf.fit(P@R.T,m); rg=s['ranges']; bad=pc.judge(size,rg); w=np.ones(3); lock=[]
    if bad:
        base=cf.fit(P@R.T,m,f[1])[0]
        for name in('long_short','long_high'):
            if any(b.startswith(name) for b in bad):
                f1=pc.correct(size,rg,[x for x in('long_short','long_high') if x!=name]); v=cf.fit(P@R.T*f1,m,f[1])[0]; log(k,n,f'{name}: covers the picture {base:.3f} as it is, {v:.3f} when corrected {f1.round(2)}')
                if base-v>.04: lock.append(name); log(k,n,'the picture itself clearly shows',name,'-> left as it is')
        w=pc.correct(size,rg,lock)
    M=np.diag(w)@R; new=size*w
    if os.path.exists(f'v2/glb/{n}_room.json'): os.remove(f'v2/glb/{n}_room.json')
    if covered(k):
        raw=f'v2/glb/{n}_raw.glb'; X=V@M.T; Y,F2,u2,sh,why=under.clean(X,g.faces,m,np.array(g.visual.uv),err<.03); log(k,n,'under the body:',why,f'({sh:.1%} of the underside)')
        if Y is not X:
            W=Y@np.linalg.inv(M).T; os.path.exists(raw) or shutil.copy(f'v2/glb/{n}.glb',raw); g=trimesh.Trimesh(np.c_[W[:,0],W[:,2],-W[:,1]],F2,process=False,visual=trimesh.visual.TextureVisuals(uv=u2,material=g.visual.material)); g.export(f'v2/glb/{n}.glb'); V=zup(g.vertices); new=np.ptp(Y[np.unique(F2)],0)
    op=max(under.inside_seen(V@M.T,g.faces).values())
    fl=under.loose(V@M.T,g.faces)
    left=[b for b in pc.judge(new,rg) if b.split()[0] not in lock]; json.dump(M.tolist(),open(f'v2/glb/{n}_mat.json','w')); render(n,f'v2/glb/{n}_mat.json')
    log(k,n,f'mirror error {err:.4f}, covers the picture {c['cam'][0]:.3f}, before: {bad or "fine"}, stretched {w.round(2)}, now {({a:round(float(b),2) for a,b in pc.shape(new).items()})}, left: {left or "nothing"}, loose pieces {fl or "none"}')
    return dict(err=err,comp=comp,steps=steps.find(V@M.T,g.faces),iou=float(c['cam'][0]),before=bad,stretch=w.tolist(),lock=lock,left=left,loose=fl,open=op,big=float(max(w.max()/w.min(),1)),size=new.tolist())
def add_parts(k,n):
    """missing parts: own 3D piece each (made once, reused every round), sized and placed from the reference measurements"""
    bl('scripts/orthoc.py','--',f'v2/glb/{n}.glb',f'v2/o/{n}_c','700',f'v2/glb/{n}_mat.json'); log(k,n,py('place.py',k,n)); J=json.load(open(f'v2/glb/{n}_parts.json')); pr=J['parts']
    if not pr: return n,[],[]
    names=list(dict.fromkeys(p['part'] for p in pr)); have=lambda q:glob.glob(f'v2/glb/part_{k}_{q}_*.glb')
    mf=f'v3/{k}/material.json'
    if not os.path.exists(mf):
        mt={}
        for q in names: r=js(ask(f'What are the {q} of a real {A[k]["type"]} made of, and what colour? JSON only: {{"material":"2 to 4 words"}}',[])) or {}; mt.update({q:r['material']} if r.get('material') else {})
        json.dump(mt,open(mf,'w')); log(k,'materials:',mt)
    if not all(have(q) for q in names):
        unload(); py('partpic.py',k,n); log(k,n,py('part3d.py',k,n))
        for f in glob.glob(f'v2/glb/part_{k}_*.glb'): d=os.path.basename(f)[:-4]; bl('scripts/ortho.py','--',f.replace('\\','/'),'v2/o/'+d.replace(' ','_'),'512')
        idle_comfy()
    r=py('fit.py',k,n); log(k,n,r); bl('scripts/assemble.py','--',os.getcwd().replace('\\','/'),n); F=n+'_full'; render(F); F_=json.load(open(f'v2/glb/{n}_fit.json')); bad=[]
    if 'NOT JOINED' in r: bad.append('a part is not joined to the body')
    # measured: right number, and nothing hanging lower than the references allow
    N={p['part']:p for p in parts(k)}; lo=J['lo'][2]
    for q in names:
        c=sum(p['part']==q for p in F_['parts']); w=N[q].get('count')
        if w and c!=w: bad.append(f'{q}: {c} placed, references say {w}')
        z=[]; [z.append((lambda X:(X.min(),np.ptp(X)))((zup(trimesh.load(p['glb'],force='mesh').vertices)@np.array(p['T'])[:3,:3].T+np.array(p['T'])[:3,3])[:,2])) for p in F_['parts'] if p['part']==q]
        d=max((lo-a)/h for a,h in z); 
        if d>.15: bad.append(f'{q} hang {d:.0%} of their height below the lowest line of the body')
    return F,names,bad
def look_at(k,n,full):
    """judge the flat views of this round's model"""
    d=f'v3/{k}/look_{n}'; os.makedirs(d,exist_ok=True)
    for v in('right','front','back','bottom'):
        a=Image.open(f'v2/o/{n}/{v}.png').convert('RGBA'); c=Image.new('RGB',a.size,(128,)*3); c.paste(a.convert('RGB'),(0,0),a.getchannel('A')); c.save(f'{d}/{v}.png'); a.getchannel('A').save(f'{d}/m_{v}.png')
    return judge(k,d,src=f"v3/{k}/comp{st(k)['comp']}.png")
WEIGH=dict(proportion=0,material=0)     # proportions are measured, paint comes later: the judge does not decide those here
def counted(k,n,b):
    """count the parts on the rough shape against the picture; an invented second copy of a single part is taken off once and everything is measured again"""
    import partcheck,cut,proj; unload(); idle_comfy(); mt=f'v2/glb/{n}_mat.json'
    for t in(0,1):
        pf,pj=partcheck.check(k,n,b['comp']); nj=[q[0] for q in pj if q[1]=='NOT JUDGED']; log(k,n,'parts counted:',pj,'| faults:',pf or 'none','| not judged:',nj or 'none')
        if t or not partcheck.EXTRA: break
        for q,Z,S in list(partcheck.EXTRA): log(k,n,'extra copy of the',q,'taken off:',cut.off(n,Z,S) or 'could not')
        g,X=proj.load(n,mt); b.update(open=max(under.inside_seen(X,g.faces).values()),loose=under.loose(X,g.faces),steps=steps.find(X,g.faces)); render(n,mt)
    unload(); return pf+(['no part could be counted'] if len(nj)>=len(pj)-1 else [])
def filled(k,n):
    """the outline match again with narrow gaps closed in both: rails, ladders and pipes that sit a hair off cost a good shape most of its score"""
    import proj,fine,cv2; c=json.load(open(f'v2/glb/{n}_cam.json')); g,V=proj.load(n,f'v2/glb/{n}_mat.json'); P=np.asarray(trimesh.sample.sample_surface(trimesh.Trimesh(V,g.faces,process=False),600000,seed=0)[0]); P=P-(P.max(0)+P.min(0))/2; P=P/np.linalg.norm(P,axis=1).max()
    e=cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(41,41)); q=lambda x:cv2.morphologyEx(np.pad(x>0,41).astype(np.uint8),cv2.MORPH_CLOSE,e)>0; a,b=q(fine.sil(P,*c['cam'][1:],n=700)),q(fine.norm(np.array(Image.open(f"v3/{k}/comp{c['comp']}_m.png").convert('L'))>127,700)); return float((a&b).sum()/max((a|b).sum(),1))
def round_(k,n,known=False,comp=None):
    b=body(k,n,known,comp); b['filled']=filled(k,n); log(k,n,f"covers {b['filled']:.3f} with narrow gaps closed"); pf=counted(k,n,b); F,names,bad=add_parts(k,n); J=[]   # the local judge failed its test (1 of 6 pairs right), so measurements decide; look_at() stays as the slot for a better one
    hard=b['left']+bad+([f'not one mirrored or squared shape ({b["err"]:.3f})'] if b['err']>.03 else [])+([f'covers only {b["iou"]:.2f} of the picture outline'] if b['iou']<.90 and b['filled']<.91 else [])
    hard+=([f'the shell is open or torn ({b["open"]:.3f})'] if b['open']>.003 else [])+([f'{len(b["loose"])} loose pieces'] if b['loose'] else [])+([f'needed a big stretch ({b["big"]:.2f})'] if b['big']>1.25 else [])
    hard+=pf
    ledge=max(b['steps'].values(),default=0); hard+=[f'stray steps on the {max(b["steps"],key=b["steps"].get)} ({ledge:.2f} of the size)'] if ledge>.3 else []
    soft=[f for f in J if WEIGH.get(f['kind'],1)]; sc=100-15*len(hard)-4*len(soft)+20*(b['iou']-.9)-200*min(b['err'],.03); r=dict(model=F,body=n,facts=b,parts=names,hard=hard,judge=J,score=round(sc,1)); log(k,n,'SCORE',r['score'],'| measured faults:',hard or 'none','| judge:',[(f['view'],f['kind'],f['part'],f['wrong']) for f in soft] or 'none'); return r
def best_of(R): return max(R,key=lambda r:r['score'])
def ok(r): return not r['hard'] and sum(f['kind'] in('merged','floating','extra','missing','count','shape') for f in r['judge'])<=1
def run(k):
    from to3d import to3d,get; t0=time.time(); s=st(k); R=[]; c=f"v3/{k}/comp{s['comp']}.png"
    def make(src,n):
        if os.path.exists(f'v2/glb/{n}.glb'): return
        unload(); get(to3d(src,f'v2/glb/{n}.glb',True,42)); idle_comfy()
    make(c,f'{k}_A'); R.append(round_(k,f'{k}_A')); st(k,rounds=R)
    if not ok(R[-1]):
        # round 2: a level corner picture as the start; what the judge saw wrong on the body goes into the picture first
        F=[f for f in R[-1]['judge'] if f['kind'] in('merged','extra','shape') and f['part'] not in R[-1]['parts']][:3]; src=c; unload()
        if F: src=f'v3/{k}/fixed.png'; wait(klein(c,'Keep this picture exactly as it is: same object, same camera angle, colours, materials and background. Only correct this: '+' '.join(f['fix'].rstrip('.')+'.' for f in F),1,change=.8),src); log(k,'round 2 corrections put into the picture:',[f['fix'] for f in F])
        if not os.path.exists(f'v3/{k}/level.png'): wait(angle(src,'front-right quarter view',1,keep='The same object, same parts, all of it in the frame, plain mid-grey background.'),f'v3/{k}/level.png')
        make(f'v3/{k}/level.png',f'{k}_B'); R.append(round_(k,f'{k}_B')); st(k,rounds=R)
    if not any(ok(r) for r in R):
        b=best_of(R)
        if os.path.exists('v3/USE_FOUR_VIEW'):
            from four import rebuild; unload(); rebuild(k,b['model'],f'{k}_D',mat=None if b['model'].endswith('_full') else f"v2/glb/{b['body']}_mat.json"); idle_comfy(); R.append(round_(k,f'{k}_D',True))
        else:
            n2=s['comp_rank'][1] if len(s['comp_rank'])>1 else s['comp']; make(f'v3/{k}/comp{n2}.png',f'{k}_C'); R.append(round_(k,f'{k}_C',comp=n2))
        st(k,rounds=R)
    b=best_of(R); st(k,comp=b['facts']['comp'],rounds=R,model=b['model'],body_model=b['body'],passed=ok(b)); T=st(k).get('times',{}); T['loop']=round(time.time()-t0); st(k,times=T); log(k,'KEPT',b['model'],'score',b['score'],'passed' if ok(b) else 'NEEDS A PERSON','after',len(R),'rounds,',T['loop'],'s')
if __name__=='__main__':
    for k in sys.argv[1:]:
        try: run(k)
        except Exception: import traceback; log(k,'STOPPED in loop',traceback.format_exc()[-1500:]); st(k,failed='loop'); unload(); raise
    unload()
