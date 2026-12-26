"""the vision model sorts the pictures that were found, up to 8 are picked by rule, their proportions are read. a1_refs.py [items]
in: found/<item>/<search>/<n>.jpg + captions.json   out: v3/<item>/ref1..8.png, refs.json"""
import sys,glob,os
from cx import *; from PIL import ImageDraw,ImageFont; import numpy as np
def found(k,q):
    """the pictures of one search, with their captions"""
    d=f'found/{k}/{q}'; C=json.load(open(d+'/captions.json',encoding='utf8')) if os.path.exists(d+'/captions.json') else {}; o=[]
    for f,c in C.items():
        try: im=Image.open(f'{d}/{f}').convert('RGB')
        except Exception: continue
        if min(im.size)>=90: o.append(dict(pic=im,cap=c))
    return o
A=json.load(open('v2/a.json')); K=list(A); F=ImageFont.truetype('C:/Windows/Fonts/segoeuib.ttf',30); S=ImageFont.truetype('C:/Windows/Fonts/segoeui.ttf',16)
P='''The picture is a grid of numbered image-search results for: {t}. The object we care about is a {st} {t} (second picture).
For every numbered result answer: "n"; "match" 0-10 (how much it is the same kind of object, or a real part of one, like the second picture; indoor rooms, floor plans of rooms, packaging, other objects = 0); "view": one of side, front, back, top, below, three-quarter, close-up, drawing (drawing = a line or technical drawing that shows two or more flat views); "whole": true if the complete object is visible, down to its lowest point, nothing covering it; "straight": true if it is seen exactly square on, almost without perspective; "caption": its caption text.
JSON only: {{"results":[{{"n":1,"match":0,"view":"..","whole":false,"straight":false,"caption":".."}}]}}'''
B='''These are pictures of a {t}. Find each separate flat view of the complete object, seen exactly square on: "front" (or back), "side", "top" (or bottom). Give a tight box around the object only, no dimension lines or text, [x1,y1,x2,y2] on a 0-1000 scale. Skip three-quarter views, details, and views where part of the object is covered or cut off (for example below water or ground).
"front" means the narrow or main face a person would call the front of a {t}; "side" is 90 degrees from it. For "top" also say toward which edge the front of the object points.
JSON only: {{"views":[{{"view":"front|side|top","box":[x1,y1,x2,y2],"front_points":"up|down|left|right"}}]}}'''
def go(k):
    os.makedirs(f'v3/{k}',exist_ok=True); t,st=A[k]['type'],A[k]['style']; T=[]
    for q in range(8):
        Q=found(k,q)
        if not Q: continue
        g=Image.new('RGB',(4*300,300*((len(Q)+3)//4)),'white'); d=ImageDraw.Draw(g)
        for i,x in enumerate(Q):
            a=x['pic'].copy(); s=min(290/a.width,225/a.height); a=a.resize((int(a.width*s),int(a.height*s)),Image.LANCZOS); X,Y=(i%4)*300,(i//4)*300; g.paste(a,(X+5,Y+5)); d.text((X+5,Y+240),x['cap'][:34],font=S,fill='black'); d.rectangle((X+5,Y+5,X+45,Y+42),fill='yellow'); d.text((X+14,Y+2),str(i+1),font=F,fill='black')
        g.save(f'v3/{k}/grid{q}.png'); r=js(ask(P.format(t=t,st=st),[g,f'v2/{k}_src.png'],n=2500,size=1200)) or {'results':[]}
        for z in r['results']:
            if 1<=int(z['n'])<=len(Q): T.append(dict(z,q=q,img=Q[int(z['n'])-1]['pic']))
    T=[z for z in T if z.get('match',0)>=5]; H=[]
    for z in list(T):     # same picture twice?
        h=np.array(z['img'].convert('L').resize((16,16)),float); h=(h>h.mean()).ravel()
        if any((h!=o).mean()<.06 for o in H): T.remove(z)
        else: H.append(h)
    sc=lambda z:z['match']+2*bool(z.get('whole'))+1.5*bool(z.get('straight'))+min(1,z['img'].width*z['img'].height/50000); T.sort(key=sc,reverse=True); pick=[]
    for want,n in(('drawing',2),('side',1),('back',1),('front',1),('below',1),('close-up',2),('top',1),('three-quarter',1)): pick+=[z for z in T if z.get('view')==want][:n]
    pick=pick[:8]; R=[]
    if not pick: pick=[dict(n=1,match=0,view='three-quarter',caption='Your picture',img=Image.open(f'v2/{k}_src.png').convert('RGB'),own=True)]      # nothing usable was found: the later steps need one picture
    for i,z in enumerate(pick): z['img'].save(f'v3/{k}/ref{i+1}.png'); R.append({a:b for a,b in z.items() if a!='img'})
    # proportions: from every straight picture or drawing, not only the picked ones
    X=[]
    for z in [z for z in T if z['view']=='drawing' or (z.get('straight') and z.get('whole') and z['view'] in('side','front','back','top'))][:9]:
        q_=max(1,1100/max(z['img'].size)); im=z['img'].resize((round(z['img'].width*q_),round(z['img'].height*q_)),Image.LANCZOS); r=js(ask(B.format(t=t),[im],size=1100)) or {}
        for v in r.get('views',[]):
            b=v.get('box') or []
            if len(b)!=4: continue
            w,h=(b[2]-b[0])*im.width,(b[3]-b[1])*im.height
            if min(w,h)<=0 or max(b)>1000: continue
            if v['view']=='front': X.append(['w/h',w/h])
            elif v['view']=='side': X.append(['d/h',w/h])
            elif v['view']=='top': X.append(['d/w',(h/w) if v.get('front_points') in('up','down') else w/h])
    json.dump(dict(refs=R,meas=X),open(f'v3/{k}/refs.json','w'),indent=1); print(k,len(T),'usable,',len(R),'picked',[(z['view'],z['match'],z['caption'][:26]) for z in R],'\n   ',{a:[round(x[1],2) for x in X if x[0]==a] for a in('w/h','d/h','d/w')},flush=True)
if __name__=='__main__':
    for k in(sys.argv[1:] or K): go(k)
    unload()
