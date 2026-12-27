"""count the parts: what the object has (from the original picture), against what each finished view shows. Nothing specific to one item: the part list comes from the picture"""
import sys; from auto import *; import collections
V=('front','right','back','left','top','bottom'); SAY=dict(front='the front',right='the right side',back='the back',left='the left side',top='straight above',bottom='straight below')
def expected(k,d='v3'):
    f=f'{d}/{k}/expected.json'
    if os.path.exists(f): return json.load(open(f))
    t=A[k]['type']; c=st(k)['comp']; q=f'Pictures 1 and 2 show the same {t}. List its distinct parts that a modeller could count: limbs, attachments, openings, fittings, things that stick out. Use plain common names, at most 10 parts, no surface patterns, no tiny repeated details. For each: "count" = how many the WHOLE object has, also on the sides we cannot see (use what such an object normally has); "pair" = true only if it is a left and right one that must be the same size and shape. JSON only: {{"parts":[{{"part":"name","count":1,"pair":false}}]}}'
    R=[(js(ask(q,[f'v2/{k}_src.png',f'v3/{k}/comp{c}.png'],size=1000)) or {}).get('parts',[]) for _ in range(3)]; N=collections.defaultdict(list)
    for r in R:
        for p in r:
            try: N[p['part'].lower().strip().rstrip('s')].append((int(p['count']),bool(p.get('pair'))))
            except Exception: pass
    o=[dict(part=n,count=collections.Counter(c for c,_ in v).most_common(1)[0][0],pair=sum(b for _,b in v)*2>len(v),votes=[c for c,_ in v]) for n,v in N.items() if len(v)>=2]; json.dump(o,open(f,'w'),indent=1); return o
def seen(im,t,v,parts):
    names=', '.join(p['part'] for p in parts); r=js(ask(f'This is a flat view of one {t} from {SAY[v]}. Count only what you can really see in this picture; do not guess hidden ones. How many separate ones of each are visible: {names}? JSON only: {{"name":number}}',[im],size=1100)) or {}
    return {p['part']:int(r[p['part']]) for p in parts if str(r.get(p['part'],'')).isdigit()}
if 0 and __name__=='__main__':
    k,d=sys.argv[1:3]; E=expected(k); print(k,[(p['part'],p['count'],p['pair'],p['votes']) for p in E],flush=True); os.makedirs(f'v3/{k}/cnt',exist_ok=True)
    for v in V[:5]:
        a=Image.open(f'{d}/{v}.png').convert('RGB'); m=Image.open(f'{d}/m_{v}.png').convert('L'); b=m.getbbox(); a=a.crop((b[0]-20,b[1]-20,b[2]+20,b[3]+20)); a.thumbnail((1000,1000)); f=f'v3/{k}/cnt/{v}.png'; a.save(f)
        print(' ',v,[seen(f,A[k]['type'],v,E) for _ in range(2)],flush=True)
