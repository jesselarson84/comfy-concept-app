"""general proportion check. long/short = the two ground lengths, long/high = longer ground length over height.
ranges come from published sizes + straight reference pictures; the source picture can overrule them"""
import json,numpy as np
def pooled(k):
    S=json.load(open('v3/sizes.json')).get(k,[]); M=json.load(open(f'v3/{k}/refs.json'))['meas']; A=[];B=[]
    dw=[y/x for x,y,_ in S if x and y]+[v for n,v in M if n=='d/w']; o=np.median(dw) if dw else 1
    for x,y,h in S:
        if x and y: A.append((max(x,y)/min(x,y),2))
        if h and (x or y): B.append((max(x or 0,y or 0)/h,2))
    for n,v in M:
        if n=='d/w': A.append((max(v,1/v),1))
        if n=='d/h' and o>.83: B.append((v,1))      # depth is the longer side (or about square)
        if n=='w/h' and o<1.2: B.append((v,1))
    return A,B
def rng(X):
    if len(X)<3: return None
    v=np.repeat([a for a,_ in X],[w for _,w in X]); md=np.median(v); v=v[(v>md/2.2)&(v<md*2.2)]    # misread boxes out
    lo,hi=np.percentile(v,[12,88]); return [round(float(lo*.93),2),round(float(hi*1.07),2),round(float(np.median(v)),2)]
def ranges(k): A,B=pooled(k); return dict(long_short=rng(A),long_high=rng(B),n=[len(A),len(B)])
def shape(size): a,b=max(size[:2]),min(size[:2]); return dict(long_short=a/b,long_high=a/size[2])
def judge(size,R):
    s=shape(size); return [f'{n} {s[n]:.2f} is outside {R[n][0]}-{R[n][1]}' for n in('long_short','long_high') if R[n] and not R[n][0]*.985<=s[n]<=R[n][1]*1.015]
def correct(size,R,lock=()):
    """smallest stretch of the axes that puts both ratios at the nearest edge; returns 3 factors"""
    x=np.array(size,float); f=np.ones(3); L=int(np.argmax(x[:2])); S=1-L; s=shape(x)
    if R['long_short'] and 'long_short' not in lock:
        t=np.clip(s['long_short'],*R['long_short'][:2]); q=t/s['long_short']
        # share it: whichever keeps length/height closest to its own range
        opts=[(q,1.),(1.,1/q)]; c=[]
        for a,b in opts: r=s['long_high']*a; c.append(0 if not R['long_high'] else abs(np.log(np.clip(r,*R['long_high'][:2])/r)))
        a,b=opts[int(np.argmin(c))]; f[L]*=a; f[S]*=b
    if R['long_high'] and 'long_high' not in lock:
        r=s['long_high']*f[L]; f[2]*=r/np.clip(r,*R['long_high'][:2])
    return f
