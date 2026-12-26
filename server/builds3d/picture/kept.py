"""what a completed picture lost: every try is laid over the original, and places that most tries kept and one did not are found by measuring"""
import json,numpy as np,cv2; from PIL import Image,ImageDraw
W=1000; C=20      # width the pictures are compared at, and the size of one cell
def grey(f,w=W): im=Image.open(f).convert('L'); return np.array(im.resize((w,round(im.height*w/im.width)),Image.LANCZOS))
def over(a,src):
    """matrix that lays picture a over src, or None"""
    S=cv2.SIFT_create(6000,contrastThreshold=.01); k1,d1=S.detectAndCompute(a,None); k2,d2=S.detectAndCompute(src,None)
    if d1 is None or d2 is None or min(len(k1),len(k2))<20: return None
    g=[m for m,n in (q for q in cv2.BFMatcher().knnMatch(d1,d2,k=2) if len(q)==2) if m.distance<.75*n.distance]
    if len(g)<20: return None
    M,i=cv2.estimateAffine2D(np.float32([k1[m.queryIdx].pt for m in g]),np.float32([k2[m.trainIdx].pt for m in g]),ransacReprojThreshold=5)
    return M if M is not None and i.sum()>=15 else None
def same(a,b):
    """how alike two pictures are around every cell, -1..1; b's own detail strength"""
    g=lambda x:cv2.GaussianBlur(x,(0,0),2); f=lambda x:cv2.GaussianBlur(x,(0,0),C*.6); a,b=g(a.astype(np.float32)),g(b.astype(np.float32)); ma,mb=f(a),f(b); va,vb=f(a*a)-ma*ma,f(b*b)-mb*mb; return (f(a*b)-ma*mb)/np.sqrt(np.maximum(va,4)*np.maximum(vb,4)),np.sqrt(np.maximum(vb,0))
def lost(src,comps):
    """{try: [(share of the item's cells, box in the original 0..1)]} biggest first; tries that cannot be laid over the original are left out"""
    s=grey(src); h,w=s.shape; K={}; M={}
    for i,f in comps.items():
        a=grey(f); m=over(a,s)
        if m is None: continue
        b=cv2.warpAffine(a,m,(w,h),borderMode=cv2.BORDER_REPLICATE); q=cv2.warpAffine(np.array(Image.open(f[:-4]+'_m.png').convert('L').resize(a.shape[::-1])),m,(w,h))>127
        # a small shift between the two is no loss: the best of a few places counts
        r=np.max([same(np.roll(b,(y,x),(0,1)),s)[0] for y in(-5,0,5) for x in(-5,0,5)],0); K[i]=r[C//2::C,C//2::C]; M[i]=q[C//2::C,C//2::C]
    if len(K)<3: return {}
    d=same(s,s)[1][C//2::C,C//2::C]>6; item=np.sum([M[i] for i in M],0)>=2; good={i:(K[i]>.6)&d for i in K}; many=np.sum([good[i] for i in K],0)>=2; base=max(1,(item&d).sum()); out={}
    for i in K:
        z=(many&item&(K[i]<.35)).astype(np.uint8); n,l,t,_=cv2.connectedComponentsWithStats(cv2.dilate(z,np.ones((3,3),np.uint8)),connectivity=8); o=[]
        for j in range(1,n):
            y,x=np.nonzero((l==j)&(z>0)); o.append((round(float(len(y)/base),4),[float(max(0,x.min()*C/w-.01)),float(max(0,y.min()*C/h-.01)),float(min(1,(x.max()+1)*C/w+.01)),float(min(1,(y.max()+1)*C/h+.01))]))
        out[i]=sorted(o,key=lambda q:-q[0])
    return out
def framed(f,box):
    """the picture with a red frame around the place, cut to its surroundings"""
    im=Image.open(f).convert('RGB'); w,h=im.size; b=[box[0]*w,box[1]*h,box[2]*w,box[3]*h]; ImageDraw.Draw(im).rectangle(b,outline=(255,0,0),width=max(3,w//250)); return im
def parts_gone(k,t,comps,ask,js,least=.015):
    """{try: [what is gone]}: only places the local AI calls a part of the item, not something that stood in front of it"""
    src=f'v2/{k}_src.png'; out={}
    for i,L in lost(src,comps).items():
        for share,box in L[:3]:
            if share<least: continue
            r=js(ask(f'Both pictures should show the same {t}. Picture 1 is the original; a red frame marks one place in it. Picture 2 is a copy in which something inside that frame is gone or different. What is it? "part": something that belongs to the {t} or is fixed to it. "other": a separate thing that only stands in front of it or beside it. "none": nothing of importance is gone.\nJSON only: {{"gone":"name what is gone","kind":"part, other or none"}}',[framed(src,box),comps[i]],size=1000)) or {}
            if str(r.get('kind')).lower()=='part':      # a second look at the copy alone: a part that only moved a little is still there
                q=js(ask(f'This is a picture of a {t}. Look for this on it: {r.get("gone")}. Is it there?\nJSON only: {{"there":true}}',[comps[i]],size=1000)) or {}
                if q.get('there') is not False: r['kind']='still there'
            out.setdefault(i,[]).append(dict(share=share,box=box,gone=r.get('gone'),kind=str(r.get('kind')).lower()))
    return out
