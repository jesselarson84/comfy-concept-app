"""one hands-off run, same steps and settings for every item. auto.py stage item...   Everything it decides goes to v3/<item>/log.txt"""
import sys,glob,shutil,subprocess
from cx import *; import numpy as np
HERE=os.path.dirname(os.path.abspath(__file__)).replace('\\','/')+'/'; BL=os.environ.get('BLENDER','C:/Program Files/Blender Foundation/Blender 5.3/blender.exe'); A=json.load(open('v2/a.json'))
def log(k,*a):
    t=' '.join(str(x) for x in a); print(f'[{k}]',t,flush=True); open(f'v3/{k}/log.txt','a',encoding='utf8').write(time.strftime('%H:%M:%S ')+t+'\n')
def st(k,**kw):
    f=f'v3/{k}/state.json'; s=json.load(open(f)) if os.path.exists(f) else {}; s.update(kw); json.dump(s,open(f,'w'),indent=1,default=float); return s
def bl(f,*a): r=subprocess.run([BL,'-b','--factory-startup','--offline-mode','--python-exit-code','1','-P',HERE+os.path.basename(f),*a],capture_output=True,text=True); assert r.returncode==0,(r.stdout+r.stderr)[-1500:]
def py(*a):
    r=subprocess.run([sys.executable,HERE+a[0],*a[1:]],capture_output=True,text=True); assert r.returncode==0,(r.stdout+r.stderr)[-1500:]; return r.stdout.strip()
def render(n,mat=None,res=700): bl('scripts/ortho.py','--',f'v2/glb/{n}.glb',f'v2/o/{n}',str(res),*([mat] if mat else []))
def rgb(f,s=600,bg=(200,200,200)): a=Image.open(f).convert('RGBA').resize((s,s)); im=Image.new('RGB',(s,s),bg); im.paste(a.convert('RGB'),(0,0),a.getchannel('A')); return im
def row(ims): c=Image.new('RGB',(sum(i.width for i in ims),max(i.height for i in ims)),(200,200,200)); x=0; [(c.paste(i,(sum(j.width for j in ims[:q]),0))) for q,i in enumerate(ims)]; return c
def parts(k): return json.load(open('v2/b.json'))[k]['parts']
def covered(k): p=parts(k); return bool(p) and any(w in p[0]['part'].lower() for w in('lower','rest','under'))
# ---- 1 what the unseen parts look like, and how big things are, from the references
def s_notes(k):
    import propcheck as pc; from b_refs import P as BP,collage,REF; import measure as me
    collage(k); a=A[k]; hid=', '.join(f'"{q.strip()}"' for h in a['hidden'] for q in (h['part'] if isinstance(h,dict) else h).split(' and ')); f='v2/b.json'; N=json.load(open(f)) if os.path.exists(f) else {}
    N[k]=js(ask(BP.format(type=a['type'],style=a['style'],n=len(REF[k]),hidden=hid),[f'v2/{k}_src.png']+[f'v2/ref/{k}{i+1}.png' for i in range(len(REF[k]))],size=640,n=2500)); json.dump(N,open(f,'w'),indent=1); me.N=N
    f='v2/measure.json'; M=json.load(open(f)) if os.path.exists(f) else {}; M[k]=me.go(k); json.dump(M,open(f,'w'),indent=1)
    R=pc.ranges(k); st(k,ranges=R); log(k,'parts:',[(p['part'],p.get('count'),p.get('seen_in')) for p in N[k]['parts']]); log(k,'proportion ranges [low, high, middle]:',R)
# ---- 2 completed picture: four tries
G='neutral mid-grey studio background (about #808080), no warm or cream tint, no gradient, even light, no shadow on the wall'
def reframe(f,mask,want=.88):
    """same frame for every picture: the object fills 88% of it, clean margin all round, full resolution"""
    import cv2; im=Image.open(f).convert('RGB'); m=mask(im); y,x=np.where(m); x0,x1,y0,y1=x.min(),x.max()+1,y.min(),y.max()+1; w,h=x1-x0,y1-y0; W0,H0=im.size
    if x0<3 or y0<3 or x1>W0-3 or y1>H0-3: return      # cut off at the edge: leave it, the check below sees it
    mg=max(w,h)*(1/want-1)/2; W,H=int(w+2*mg),int(h+2*mg); p=int(max(W,H)); a=cv2.copyMakeBorder(np.array(im),p,p,p,p,cv2.BORDER_REPLICATE); cx,cy=(x0+x1)//2+p,(y0+y1)//2+p; a=a[cy-H//2:cy-H//2+H,cx-W//2:cx-W//2+W]; q=1536/max(W,H); shutil.copy(f,f[:-4]+'_raw.png'); Image.fromarray(a).resize((round(W*q),round(H*q)),Image.LANCZOS).save(f)
def s_comp(k):
    n0=int(os.environ.get('SEED','0'))      # another try starts from other seeds
    t=A[k]['type']; body=''
    if covered(k):
        p=parts(k)[0]; body=f"The {p['part']}, which picture 1 hides, is there too: {p['where']}; {p['shape']}. It continues the visible shape as one plain, smooth, closed body, without small parts, fins or openings on it. "
    base=(f'Take only the {t} in the middle of the picture. Same {t}: keep the same shape, proportions, colours, materials and markings. Keep the same camera angle. Add no marks, parts or damage that are not on it in the original. Remove everything else from the picture: {G}, no furniture, no props. '
      f'It has been lifted clear of everything around it, so all of it is visible, down to its very bottom. {body}Nothing is in front of it and nothing is cut off. All of it in the frame with a margin on every side, soft even light.')
    J=[(klein(f'v2/{k}_src.png',base,s+n0),f'v3/{k}/comp{s}.png') for s in(1,2)]+[(klein(f'v2/{k}_src.png',base+' Picture 2 is a sheet of real photos of the same kind of object: use it only to learn how the parts that picture 1 hides are shaped; do not copy its materials or decoration.',s+n0,second=f'v2/ref/{k}_all.png'),f'v3/{k}/comp{s+2}.png') for s in(1,2)]
    for j,f in J: wait(j,f)
    from masks import mask,alone; o={}
    for s_ in(1,2,3,4): reframe(f'v3/{k}/comp{s_}.png',mask)
    for s in(1,2,3,4): im=Image.open(f'v3/{k}/comp{s}.png'); m=mask(im,f'v3/{k}/comp{s}_m.png'); o[s]=alone(im,m)[0]
    st(k,comp_problems=o); log(k,'completed pictures, problems found:',o)
def s_pick(k):
    s=st(k); ok=[i for i in(1,2,3,4) if not [x for x in s['comp_problems'][str(i)] if x in('touches edge','too small')]] or [1,2,3,4]; t=A[k]['type']; R={}
    p0=parts(k)[0]; cov=f'- "body": is its {p0["part"]} fully there, with the shape such an object really has ({p0["shape"]})?\n' if covered(k) else '- "body": is the whole outer body there, nothing cut off, down to its lowest point?\n'
    for i in ok:
        r=js(ask(f'Picture 1 is the original. Picture 2 should show only the {t} from it, complete and lifted clear, from the same angle. Score picture 2 from 0 to 10:\n- "same": same shape, colours, parts and proportions as the {t} in picture 1?\n{cov}- "clean": nothing else in the picture, no leftover ground, water, furniture or stand that does not belong to it?\nJSON only: {{"same":0,"body":0,"clean":0,"wrong":"what is wrong, or none"}}',[f'v2/{k}_src.png',f'v3/{k}/comp{i}.png'],size=800)) or {}
        R[i]=[r.get('same',0)+r.get('body',0)+r.get('clean',0)+min(r.get('same',0),r.get('body',0),r.get('clean',0)),r]
    import kept      # the score alone lets a try through that dropped a whole part: this is measured, and costs more than any score
    try: gone=kept.parts_gone(k,t,{i:f'v3/{k}/comp{i}.png' for i in(1,2,3,4)},ask,js)
    except Exception as x: gone={}; log(k,'check for lost parts did not run:',str(x)[:200])
    st(k,gone=gone); log(k,'lost against the original:',gone or 'nothing')
    for i in R: R[i][0]-=100*sum(g['share'] for g in gone.get(i,[]) if g['kind']=='part')+(20 if any(g['kind']=='part' for g in gone.get(i,[])) else 0)
    b=sorted(R,key=lambda i:-R[i][0]); st(k,comp=b[0],comp_rank=b,comp_scores=R); log(k,'completed picture chosen:',b[0],{i:(R[i][0],R[i][1].get('wrong')) for i in R})
# ---- a change the person asked for, put into the chosen picture
def s_change(k):
    s=st(k); c=s['comp']; f=f'v3/{k}/comp{c}.png'; from masks import mask,alone
    wait(klein(f,'Keep this picture exactly as it is: same object, same camera angle, colours, materials and background. Only change this: '+os.environ['CHANGE'].rstrip('.')+'.',int(os.environ.get('SEED','0'))+1,change=.9),f)
    reframe(f,mask); im=Image.open(f); p=alone(im,mask(im,f[:-4]+'_m.png'))[0]; st(k,comp_rank=[c],changed=p); log(k,'changed:',os.environ['CHANGE'],'| problems found:',p or 'none')
# ---- 7 the six flat views
def s_views(k):
    s=st(k); n=s['model']; full=n.endswith('_full')
    if full: os.path.exists(f'v2/glb/{n}_mat.json') and None
    render(n,None if full else f'v2/glb/{n}_mat.json',2048); comp=f"v3/{k}/comp{s['comp']}.png"
    import views; log(k,'painting'); views.run(k,n,comp); log(k,'views:',json.load(open(f'v2/f/{k}/log.json')))
    V=json.load(open(f'v2/f/{k}/log.json')); lost=[v for v,L in V.items() if all(isinstance(q[-1],dict) and q[-1].get('lost') for q in L)]; fd=json.load(open(f'v2/f/{k}/fine.json')); lost+=[f"fine surface detail ({fd['share']:.0%} of the picture's)"] if fd['share']<.75 else []; st(k,lost=lost,detail=json.load(open(f'v2/f/{k}/fine.json')),passed=bool(s['passed']) and not lost); log(k,'visible detail lost in:',lost or 'none',st(k)['detail'])
    import colcheck; cf_,cj=colcheck.check(k,n,s['comp'],f'v2/f/{k}'); log(k,'colour against the picture:',cj,'| faults:',cf_ or 'none'); lost+=cf_; st(k,lost=lost,colour=cj,passed=bool(st(k)['passed']) and not lost)
    J=json.load(open(f"v2/glb/{s['body_model']}_parts.json")) if full else None
    if full:     # the completed picture gets the added parts too: seen a little from below
        bl('scripts/low.py','--',f'v2/glb/{n}.glb',f'v3/{k}/low.png',str(1 if np.mean([sum(p['y'])/2-(J['lo'][1]+J['hi'][1])/2 for p in J['parts']])>0 else -1)); im=rgb(f'v3/{k}/low.png',1400,(128,128,128)); bb=Image.open(f'v3/{k}/low.png').getchannel('A').resize(im.size).getbbox(); mg=.07*max(bb[2]-bb[0],bb[3]-bb[1]); im=im.crop((int(bb[0]-mg),int(bb[1]-mg),int(bb[2]+mg),int(bb[3]+mg))); al=Image.open(f'v3/{k}/low.png').getchannel('A').resize((1400,1400)).crop((int(bb[0]-mg),int(bb[1]-mg),int(bb[2]+mg),int(bb[3]+mg))); g_=Image.new('RGB',im.size,(128,)*3); g_.paste(im,(0,0),al); im=g_.resize((1400,round(1400*g_.height/g_.width)),Image.LANCZOS); im.save(f'v3/{k}/low_g.png'); wait(klein(f'v3/{k}/low_g.png','Picture 1 is a rough view of an object. Picture 2 is the same object, finished, from another angle. Make picture 1 into a sharp finished picture: every part keeps its exact outline, place and size from picture 1, and gets the material, colour and light of the same part in picture 2. Clean smooth surfaces. Plain even mid-grey background (#808080), soft even light, no floor, no shadow.',1,mp=1.5,change=.85,second=comp),f'v3/{k}/final_comp.png')
    else: shutil.copy(comp,f'v3/{k}/final_comp.png')
if __name__=='__main__':
    stage,K=sys.argv[1],sys.argv[2:]
    for k in K:
        t=time.time()
        try: globals()['s_'+stage](k); e=''
        except Exception as x: import traceback; e=str(x)[-600:]; log(k,'STOPPED in',stage,traceback.format_exc()[-900:])
        T=st(k).get('times',{}); T[stage]=round(time.time()-t); st(k,times=T,failed=stage if e else None)
        if stage in('notes','pick') and k==K[-1]: unload()
        if e: sys.exit(e)
