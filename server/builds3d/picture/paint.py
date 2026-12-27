"""paint views over the plain guides: sharper hidden sides, about a minute a view. paint.py item model comp [views]"""
import sys; import views as Vw,json,numpy as np,os,shutil; from PIL import Image
k,n,comp=sys.argv[1:4]; W=sys.argv[4:] or list(Vw.V); gd=f'v2/gd/{k}'; out=f'v2/f/{k}'; os.makedirs(out,exist_ok=True); S={v:np.array(Image.open(f'{gd}/s_{v}.png'))/255. for v in Vw.V}; A={v:np.array(Image.open(f'{gd}/m_{v}.png'))>127 for v in Vw.V}; seen={v:float((S[v]>.5).sum()/A[v].sum()) for v in Vw.V}
def prepare(k_,n_,look):
    Vw.THR.clear(); Vw.CAM.clear(); Vw.CAM.update(seen)
    for v in Vw.V:
        if seen[v]>=.35: Vw.THR[v]=(np.array(Image.open(f'{gd}/g_{v}.png')),np.float32(S[v]),A[v])
own=Vw.guide
# a side the picture does not show is only a smear in the plain views, and the painter keeps a smear: it starts from the render of the shape itself
Vw.prepare=prepare; Vw.guide=lambda n_,v,look:(Image.open(f'{gd}/g_{v}.png').convert('RGB'),A[v]) if seen[v]>=.35 else own(n_,v,look); Vw.throw_in=lambda g,v:g; old=Vw.P
def P(v,note):
    if seen[v]>=.35: return old(v,note)
    return (f'Picture 1 is a plain flat view of the far side of an object, seen from {Vw.SEEN[v]}, no perspective. Picture 2 is the same object, finished, seen from another angle. Make picture 1 into a sharp finished picture: every part keeps its exact outline, place and size from picture 1, and gets the material, the colour and the wear that the same part has in picture 2. One part has one even colour, without blotches or stains. Add nothing: no lettering, no signs, no numbers, no symbols, no extra parts. {note}Plain even mid-grey background (#808080), soft even light, no floor, no shadow.')
Vw.P=P; A1=[v for v in W if seen[v]>=.35]; A2=[v for v in W if seen[v]<.35]
lf=f'{out}/log.json'; L=json.load(open(lf)) if os.path.exists(lf) else {}; json.dump({v:q for v,q in L.items() if v not in W},open(lf,'w'))      # run() skips the views it finds in the log
Vw.run(k,n,f'v3/{k}/comp{comp}.png',only=A1,chs=(.8,.7,.6)) if A1 else None
class Q: pass
Vw.fine_energy=lambda im,m,size=900:1.      # the plain guides are smooth on purpose: that is no reason to give the painter more freedom
Vw.run(k,n,f'v3/{k}/comp{comp}.png',only=A2,chs=(.75,.65,.55)) if A2 else None; print('seen',{v:round(q,2) for v,q in seen.items()})
