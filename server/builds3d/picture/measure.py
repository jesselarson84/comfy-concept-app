"""general: read where the hidden parts sit in each reference photo, as shares of the whole object. No object-specific words here."""
import sys
from cx import *; from b_refs import REF,collage; from PIL import ImageDraw
A=json.load(open('v2/a.json')); N=json.load(open('v2/b.json'))
P='''This picture shows a {type}, or part of one. Find these things and give a tight box for each as [x1,y1,x2,y2] on a 0-1000 scale of the picture: "whole" (the whole visible object), {parts}.
One box per separate piece: if two of a part are visible, give two boxes. Leave out anything you cannot clearly see.
Also say from which side the picture is taken, and toward which picture edge the front of the object points.
Answer JSON only: {{"seen_from":"side|front|back|below|above|three-quarter","front_points":"left|right|toward camera|away","shows_whole_object":true or false,"boxes":[{{"name":"..","box":[x1,y1,x2,y2]}}]}}'''
def go(k):
    collage(k); R=[]; parts=', '.join('"'+p['part']+'"' for p in N[k]['parts'])
    for i in range(len(REF[k])):
        im=Image.open(f'v2/ref/{k}{i+1}.png'); im=im.resize((im.width*3,im.height*3),Image.LANCZOS); r=js(ask(P.format(type=A[k]['type'],parts=parts),[im],n=900)) or {}
        ok=[]
        for b in r.get('boxes',[]):
            try:
                q=[float(z) for z in b['box']]
                if len(q)==4 and q[2]>q[0] and q[3]>q[1]: ok.append(dict(name=str(b['name']),box=q))
            except Exception: pass
        r['boxes']=ok; r.setdefault('seen_from','unknown'); r.setdefault('front_points','unknown')
        d=ImageDraw.Draw(im)
        for b in r.get('boxes',[]):
            x=[v*(im.width if j%2==0 else im.height)/1000 for j,v in enumerate(b['box'])]; d.rectangle(x,outline=(255,0,0),width=3); d.text((x[0]+4,x[1]+2),b['name'][:22],fill=(255,0,0))
        im.save(f'v2/ref/{k}{i+1}_box.png'); R.append(r); print(k,i+1,json.dumps(r),flush=True)
    return R
if __name__=='__main__':
    from sheet import sheet
    M=json.load(open('v2/measure.json')) if os.path.exists('v2/measure.json') else {}
    for k in sys.argv[1:]: M[k]=go(k); sheet([(f"{i+1} {r.get('seen_from')} front {r.get('front_points')}",f'v2/ref/{k}{i+1}_box.png') for i,r in enumerate(M[k])],f'look/measure_{k}.png',4,560)
    json.dump(M,open('v2/measure.json','w'),indent=1); unload()
