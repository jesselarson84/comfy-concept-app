import sys
from cx import *; import math
def _r():
    o={}
    for k in json.load(open('v2/a.json')):
        f=f'v3/{k}/refs.json'
        if os.path.exists(f): o[k]=[(f'v3/{k}/ref{i+1}.png',None,z['caption']) for i,z in enumerate(json.load(open(f))['refs'])]
    return o
REF=_r()
P='''The first picture shows one object: {type}, {style}. The other {n} pictures are real references of the same kind of object.
From the references, describe how these unseen parts really look on such objects: {hidden}.
Answer JSON only: {{"parts":[{{"part":"..","count":number or null,"where":"exactly where it sits and what it is attached to","shape":"plain shape and size compared with the whole object","seen_in":[reference numbers that show it]}}],"length_to_height_to_width":"proportions of the whole object as rough numbers","disagree":"where references disagree, or none"}}
Only write what the references show. If no reference shows a part, leave seen_in empty. Exactly one entry for each name in quotes above, with that name, in that order.'''
def collage(k,h=400):
    im=[Image.open(f).convert('RGB').copy() for f,b,_ in REF[k]]; os.makedirs('v2/ref',exist_ok=True)
    for i,x in enumerate(im): x.save(f'v2/ref/{k}{i+1}.png')
    im=[x.resize((round(x.width*h/x.height),h),Image.LANCZOS) if x.width/x.height<2.5 else x.resize((h*2,round(x.height*h*2/x.width)),Image.LANCZOS) for x in im]
    rows=[im[:3],im[3:]]; W=max(sum(x.width for x in r)+10*len(r) for r in rows); c=Image.new('RGB',(W,2*h+10),(255,255,255))
    for j,r in enumerate(rows):
        x0=0
        for x in r: c.paste(x,(x0,j*(h+10))); x0+=x.width+10
    c.save(f'v2/ref/{k}_all.png')
if __name__=='__main__':
    A=json.load(open('v2/a.json')); N=json.load(open('v2/b.json')); W=sys.argv[1:] or list(REF)
    for k in REF:
        if k not in W: continue
        collage(k); a=A[k]; hid=', '.join(h['part'] if isinstance(h,dict) else h for h in a['hidden'])
        N[k]=js(ask(P.format(type=a['type'],style=a['style'],n=len(REF[k]),hidden=hid),[f'v2/{k}_src.png']+[f'v2/ref/{k}{i+1}.png' for i in range(len(REF[k]))],size=640)); print(k,json.dumps(N[k]),flush=True)
    json.dump(N,open('v2/b.json','w'),indent=1)
