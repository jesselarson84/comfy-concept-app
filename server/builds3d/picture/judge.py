"""general judge: each flat view beside the source picture and references -> structured faults. No object words in here."""
import sys
from cx import *; from PIL import ImageDraw,ImageFont
F=ImageFont.truetype('C:/Windows/Fonts/segoeuib.ttf',30); A=json.load(open('v2/a.json'))
WANT=dict(right=('side','drawing','below','close-up'),front=('front','drawing','below'),back=('back','drawing','below','close-up'),bottom=('below','drawing','close-up','top'))
SAY=dict(right='its side',front='its front',back='its back',bottom='straight below')
P='''You check a 3D asset of a {t} like a strict workshop foreman. The LEFT half of the picture (blue frame) is the asset, seen flat from {v}. The RIGHT half shows the source picture (green frame) and real references of the same kind of object (red frames).
The asset may differ from the references in style, colour and decoration: that is fine. Look for real faults only:
1 proportions: is the whole too wide, narrow, long, short, tall or low for such an object?
2 every part that real ones have, seen from here: is it there, right count, right shape, right size, right place, separate from its neighbours, held by something? {parts}
3 body shape: does its outline or cross-section have the form real ones have?
4 anything that does not belong: stubs, lumps, slabs, merged or floating pieces
5 surface: does each part have the material such a part really has?
List only faults you can point at. If it is fine, return an empty list.
JSON only: {{"faults":[{{"part":"..","wrong":"one short sentence","kind":"proportion|missing|count|shape|size|position|merged|floating|extra|material","fix":"one short sentence","sure":0-10}}]}}'''
def board(k,d,v,refs,src):
    a=Image.open(f'{d}/{v}.png').convert('RGB'); m=Image.open(f'{d}/m_{v}.png').convert('L').getbbox(); p=30; a=a.crop((max(0,m[0]-p),max(0,m[1]-p),min(a.width,m[2]+p),min(a.height,m[3]+p)))
    if v=='bottom' and a.width<a.height*.6: a=a.rotate(90,expand=True)
    c=Image.new('RGB',(1600,900),'white'); D=ImageDraw.Draw(c)
    def put(im,x,y,w,h,col): s=min(w/im.width,h/im.height); im=im.resize((max(1,int(im.width*s)),max(1,int(im.height*s))),Image.LANCZOS); X,Y=x+(w-im.width)//2,y+(h-im.height)//2; c.paste(im,(X,Y)); D.rectangle((X-3,Y-3,X+im.width+2,Y+im.height+2),outline=col,width=4)
    put(a,10,10,880,880,'blue'); L=[(Image.open(src).convert('RGB'),'green')]+[(Image.open(f).convert('RGB'),'red') for f in refs[:5]]
    for i,(im,col) in enumerate(L): put(im,910+(i%2)*345,10+(i//2)*297,330,283,col)
    return c
def judge(k,d,src=None,views=('right','front','back','bottom'),save=None):
    R=json.load(open(f'v3/{k}/refs.json'))['refs']; N=json.load(open('v2/b.json')).get(k) or {}; ps='; '.join(f"{p['part']}"+(f" ({p['count']})" if p.get('count') else '')+f": {p['where']}, {p['shape']}" for p in N.get('parts',[]) if p.get('seen_in')); o=[]
    for v in views:
        rf=[f'v3/{k}/ref{i+1}.png' for w in WANT[v] for i,z in enumerate(R) if z['view']==w]; b=board(k,d,v,rf,src or f'v2/{k}_src.png')
        if save: b.save(f'{save}_{v}.png')
        r=js(ask(P.format(t=A[k]['type'],v=SAY[v],parts='From a look at the references: '+ps if ps else ''),[b],size=1600,n=900)) or {}
        o+=[dict(f,view=v) for f in r.get('faults',[])]
    return o
