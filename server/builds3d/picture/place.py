"""general: which hidden parts does the rough model still lack, and where do the reference photos put them? No object words."""
import sys
from cx import *; import numpy as np, trimesh
def ask_missing(k,n):
    N=json.load(open('v2/b.json'))[k]['parts']; names=[p['part'] for p in N[1:] if p.get('seen_in')]
    if not any(w in N[0]['part'].lower() for w in('lower','rest','under')): return []
    c=js(ask(f'In this picture the "{N[0]["part"]}" of the object cannot be seen because something covers it. Which of these parts are fixed to that same covered area, so the same thing covers them too: {names}? Answer JSON only: {{"covered":["exact names"]}}',[f'v2/{k}_src.png'])); names=[x for x in names if x in c['covered']]; print('covered with the body:',names)
    if not names: return []
    cf_=f'v3/{k}/hung.json'      # decided once per item, three differently worded questions, two must agree; used in every round
    ty=json.load(open('v2/a.json'))[k]['type']
    if not os.path.exists(cf_):
        S={p['part']:p.get('shape','') for p in N}; H=[]
        for q in names:
            v=[]
            for t_,yes in((f'Look at the "{q}" of a real {ty} ({S[q]}). Is it A) a separate piece that sticks out underneath the body, with free space around it, or B) part of the body itself, an opening in it, or something higher up on it? JSON only: {{"answer":"A or B"}}','A'),(f'If you turned a real {ty} upside down, would the "{q}" stand out from the bottom as its own bolted-on piece? JSON only: {{"answer":"yes or no"}}','yes'),(f'A model maker builds a {ty}. Must the "{q}" be made as a separate small piece and fixed UNDER the body afterwards, instead of being shaped or cut into the body? JSON only: {{"answer":"yes or no"}}','yes')): v.append(str((js(ask(t_,[])) or {}).get('answer','')).lower().startswith(yes.lower()))
            print(q,'hangs under the body?',v); H+=[q] if sum(v)>=2 else []
        json.dump(H,open(cf_,'w'))
    names=json.load(open(cf_))
    if not names: print('nothing hangs under the body as its own piece'); return []
    im=Image.new('RGB',(1200,600),(200,200,200))
    for i,v in enumerate(('left','bottom')): a=Image.open(f'v2/o/{n}/{v}.png').resize((600,600)); im.paste(a.convert('RGB'),(600*i,0),a.getchannel('A'))
    r=js(ask(f'Two flat views of one {json.load(open("v2/a.json"))[k]["type"]}: from the side and from below. Which of these parts are NOT there: {names}? For each missing part also say its outline seen from the side and from behind on a real one, and whether it is a disc or wheel that turns on a lengthwise shaft. JSON only: {{"missing":[{{"part":"..","side_outline":"rectangle|ellipse","back_outline":"rectangle|ellipse","turning_disc":true or false}}]}}',[im],size=1200)); 
    ty=json.load(open('v2/a.json'))[k]['type']
    r=dict(missing=[m if isinstance(m,dict) else dict(part=m) for m in (r or {}).get('missing') or []]); r['missing']=[dict(dict(side_outline='rectangle',back_outline='rectangle',turning_disc=False),**m) for m in r['missing'] if m.get('part') in names]
    for m in r['missing']:   # angled photos exaggerate depth, so ask for the real proportion
        q=js(ask(f'On a real {ty}, take one single part from its "{m["part"]}". Seen exactly from the side of the {ty}, how long is that part from front to back compared with its height? Give a ratio (0.1 = very thin, 1 = as long as tall). JSON only: {{"ratio":0.0}}',[])); m['ratio']=float((q or {}).get('ratio') or 1)
    print('missing:',r); return r['missing']
def positions(k,miss):
    M=json.load(open('v2/measure.json'))[k]; S=[Image.open(f'v2/ref/{k}{i+1}.png').size for i in range(len(M))]; names=[m['part'] for m in miss]
    bx=lambda r,p:[b['box'] for b in r.get('boxes',[]) if b['name']==p]; whole=lambda r:(bx(r,'whole') or [[0,0,1000,1000]])[0]
    med=lambda x:float(np.median(x)); o=[]
    for m in miss:
        p=m['part']; T=[]; C=[]; D=[]; U=[]; main=json.load(open('v2/b.json'))[k]['parts'][0]['part']
        for i,r in enumerate(M):
            q=bx(r,p)
            if not q: continue
            w0,_,w1,_=whole(r); W,H=S[i]; L=(w1-w0)*W; hh=np.mean([(x[3]-x[1])*H for x in q])
            if r['seen_from'] in('side','below','above','three-quarter') and r['front_points'] in('left','right'):
                t=min(((x[0]-w0)*W/L,(x[2]-w0)*W/L,(x[3]-x[1])*H/L) if r['front_points']=='right' else ((w1-x[2])*W/L,(w1-x[0])*W/L,(x[3]-x[1])*H/L) for x in q); T.append(t)
            if r['seen_from'] in('front','back','side') and p!=main:   # does it hang below the lowest line of the body, or end above it?
                bb=bx(r,main) or [whole(r)]; U.append((max(z[3] for z in bb)-max(x[3] for x in q))*H/hh)
            if r['seen_from'] in('front','back') or (r['seen_from']=='below' and r['front_points'] not in('left','right')):
                D.append(np.mean([(x[2]-x[0])*W for x in q])/hh)
                if len(q)>=2 and w0>15 and w1<985: xs=sorted((x[0]+x[2])/2*W for x in q); C.append((xs[-1]-xs[0])/2/((w1-w0)*W))
        cnt=next((q.get('count') for q in json.load(open('v2/b.json'))[k]['parts'] if q['part']==p),None)
        low=[((x[1]+x[3])/2-whole(r)[1])/max(1,whole(r)[3]-whole(r)[1]) for r in M for x in bx(r,p)]
        if low and med(low)<.7: print(p,'sits higher up on the body in the photos (',round(med(low),2),'of the height down), so it is not hung underneath'); continue
        if not T: print('no photo shows where',p,'sits'); continue
        mid=med([(t[0]+t[1])/2 for t in T]); wl=med([t[1]-t[0] for t in T]); h=med([t[2] for t in T]); wd=med(D) if D else wl/h
        if m['back_outline']=='ellipse': wl=min(wl,max(.1,m.get('ratio') or 9)*h)   # round part: angled photos exaggerate its depth
        o.append(dict(m,t0=max(0,mid-wl/2),t1=mid+wl/2,h=h,off=(med(C) if C else (9 if cnt==2 else 0)),wid=wd*h,n=2 if C or cnt==2 else 1,above=float(np.clip(med(U),-.3,1)) if U else 0.)); print(len(T),'side photos,',len(D),'end photos:',{z:(round(float(v),3) if isinstance(v,float) else v) for z,v in o[-1].items()})
    # parts seen side by side in one close photo: their sizes relative to each other come from that photo
    if len(o)>1:
        hs=lambda r,p:np.mean([b[3]-b[1] for b in bx(r,p)]); a=max(o,key=lambda q:max([hs(r,q['part']) for r in M if bx(r,q['part'])]))
        for q in o:
            z=[(hs(r,a['part'])*hs(r,q['part']),hs(r,q['part'])/hs(r,a['part'])) for r in M if q is not a and bx(r,q['part']) and bx(r,a['part'])]
            if z: f=max(z)[1]*a['h']/q['h']; print(q['part'],'resized beside',a['part'],'x',round(f,2)); q['h']*=f; m_=(q['t0']+q['t1'])/2; l_=(q['t1']-q['t0'])/2*f; q['t0'],q['t1']=max(0,m_-l_),m_+l_; q['wid']*=f
    return o
def spread(k,ps):
    # separate parts may not share the same stretch of the length: put them in their real order, one after the other
    if len(ps)<2: return ps
    ty=json.load(open('v2/a.json'))[k]['type']; nm=[p['part'] for p in ps]; of=f'v3/{k}/order.json'; W=json.load(open(of)) if os.path.exists(of) else {}
    for a in range(len(nm)):
        for b in range(a+1,len(nm)):
            p,q=nm[a],nm[b]; key=p+'|'+q
            if key in W: continue
            v=[]
            for t_ in(f'On a real {ty}, seen from the side: which of these two sits closer to the BACK end, the "{p}" or the "{q}"? JSON only: {{"back":"exact name"}}',f'Walk under a real {ty} from its front end to its back end. Which do you pass LAST, the "{q}" or the "{p}"? JSON only: {{"back":"exact name"}}',f'Explain in one sentence how the "{p}" and the "{q}" of a {ty} work together and which one is mounted behind the other. JSON only: {{"why":"..","back":"exact name of the one that is behind"}}'): v.append((js(ask(t_,[])) or {}).get('back'))
            W[key]=q if v.count(q)>v.count(p) else p; print(key,'further back:',v)
    json.dump(W,open(of,'w')); O=sorted(nm,key=lambda x:-sum(v==x for v in W.values())); D={p['part']:p for p in ps}; print('order from the back:',O)
    for a,b in zip(O,O[1:]):
        p,q=D[a],D[b]; w=q['t1']-q['t0']; gap=.12*max(p['t1']-p['t0'],w); over=p['t1']+gap-q['t0']
        if over>0: d=min(over,p['t0']-.01) if p['t0']>.01 else 0; p['t0']-=d; p['t1']-=d; q['t0']+=over-d; q['t1']+=over-d; print(a,'moved',round(d,3),'back,',b,round(over-d,3),'forward')
    return ps
def solid(n,mat,parts):
    """put them on the rough model: centre x (across), y (front -, back +), top z where the body's underside is; all in model units"""
    m=trimesh.load(f'v2/glb/{n}.glb',force='mesh'); V=np.c_[m.vertices[:,0],-m.vertices[:,2],m.vertices[:,1]]@np.array(json.load(open(mat))).T; m=trimesh.Trimesh(V,m.faces,process=False); lo,hi=V.min(0),V.max(0); L=hi[1]-lo[1]; cx=(lo[0]+hi[0])/2; o=[]
    mx=.80*(hi[0]-lo[0])/2
    if parts and not os.path.exists(f'v2/glb/{n}_room.json'):
        import under; W=[]
        for p in parts:
            if p['above']!=0: continue
            h=p['h']*L*(1.13 if p['back_outline']=='ellipse' else 1.02); y0,y1=hi[1]-p['t1']*L,hi[1]-p['t0']*L; x=.5*mx if p['n']==2 else 0; pts=np.array([[cx+s*x,y,lo[2]-1] for y in np.linspace(y0,y1,5) for s in(-1,1)]); loc=m.ray.intersects_location(pts,np.tile([0,0,1.],(len(pts),1)),multiple_hits=False)[0]; W.append((h-(loc[:,2].min()-lo[2]) if len(loc) else 0,y0,y1))
        need=max([w[0] for w in W]+[0]); back=np.mean([(w[1]+w[2])/2 for w in W] or [0])>(lo[1]+hi[1])/2
        if .002*L<need<.15*(hi[2]-lo[2]):
            R=np.array(json.load(open(mat))); yin=min(w[1] for w in W) if back else max(w[2] for w in W); V=under.make_room(V,yin,need*1.15,back); g=trimesh.load(f'v2/glb/{n}.glb',force='mesh',process=False); Z=V@np.linalg.inv(R).T; os.path.exists(f'v2/glb/{n}_raw.glb') or __import__('shutil').copy(f'v2/glb/{n}.glb',f'v2/glb/{n}_raw.glb')
            trimesh.Trimesh(np.c_[Z[:,0],Z[:,2],-Z[:,1]],g.faces,process=False,visual=trimesh.visual.TextureVisuals(uv=g.visual.uv,material=g.visual.material)).export(f'v2/glb/{n}.glb'); m=trimesh.Trimesh(V,g.faces,process=False); json.dump(need/L,open(f'v2/glb/{n}_room.json','w')); lo,hi=V.min(0),V.max(0); print('the unseen underside raised by',round(need/L,3),'of the length towards the','back' if back else 'front','so the parts fit above the lowest line, as in the photos')
    for p in parts:
        y0,y1=hi[1]-p['t1']*L,hi[1]-p['t0']*L; h=p['h']*L; 
        p_,h_,y_=p,h,(y0,y1)
        for s in((-1,1) if p['n']==2 else(0,)):
            p,h,(y0,y1)=p_,h_,y_
            x=cx+s*(min(p['off']*(hi[0]-lo[0]),mx-p['wid']*L/2) if p['off']<9 else .5*mx); pts=np.array([[x,y,lo[2]-1] for y in np.linspace(y0,y1,5)]); loc,ri,_=m.ray.intersects_location(pts,np.tile([0,0,1.],(5,1)),multiple_hits=False); z=loc[:,2].max() if len(loc) else lo[2]
            room=z-(lo[2]+max(0,p['above'])*h)+max(0,-p['above'])*h; room/=1.12 if p['back_outline']=='ellipse' else 1; q=float(np.clip(room/h,.45,1)); print(p['part'],'room above the lowest line',round(room/h,2),'of its height -> scaled',round(q,2)); h*=q; p=dict(p,wid=p['wid']*(q if p['back_outline']=='ellipse' else 1)); ym=(y0+y1)/2; hy=(y1-y0)/2*(q if p['back_outline']=='ellipse' else 1); y0,y1=ym-hy,ym+hy
            o.append(dict(part=p['part'],x=[x-p['wid']*L/2,x+p['wid']*L/2],y=[y0,y1],z=[z-h,z+.004*L],side=p['side_outline'],back=p['back_outline']))
    return o,lo.tolist(),hi.tolist()
def legs(n):
    """how many separate pieces the rough model stands on: the lowest 1, 2 or 3 % of its height, seen from below (low rails join the legs)"""
    from scipy import ndimage as nd
    m=trimesh.load(f'v2/glb/{n}.glb',force='mesh'); P,_=trimesh.sample.sample_surface(m,400000,seed=0); P=np.c_[P[:,0],-P[:,2],P[:,1]]@np.array(json.load(open(f'v2/glb/{n}_mat.json'))).T
    lo=P.min(0); S=np.ptp(P,0); h=max(S[0],S[1])/80; o=[]
    for t in(.01,.02,.03):
        Q=P[P[:,2]<lo[2]+t*S[2]]; G=np.zeros((90,90)); np.add.at(G,tuple(((Q[:,:2]-lo[:2])/h).astype(int).T+2),1); L,c=nd.label(G>0,np.ones((3,3))); o.append(int(sum((L==i).sum()>=2 for i in range(1,c+1))))
    return max(o)
if __name__=='__main__':
    k,n=sys.argv[1:3]; l=legs(n); print('stands on',l,'separate pieces')
    # it stands on its own legs or wheels: they reach the ground, so no part is missing under them
    miss=ask_missing(k,n+'_c') if l<3 else []; unload(); ps=spread(k,positions(k,miss)); o,lo,hi=solid(n,f'v2/glb/{n}_mat.json',ps); json.dump(dict(parts=o,lo=lo,hi=hi),open(f'v2/glb/{n}_parts.json','w'),indent=1); print(len(o),'pieces placed')
