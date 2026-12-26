"""general: one clean picture of each missing part, taken from the photos that show it largest"""
import sys
from cx import *; from sheet import sheet
k,n=sys.argv[1:3]; M=json.load(open('v2/measure.json'))[k]; ty=json.load(open('v2/a.json'))[k]['type']; N={p['part']:p for p in json.load(open('v2/b.json'))[k]['parts']}
names=list(dict.fromkeys(p['part'] for p in json.load(open(f'v2/glb/{n}_parts.json'))['parts'])); os.makedirs('v2/part',exist_ok=True); J=[]; L=[]
import glob
for q in names:
    if glob.glob(f'v2/glb/part_{k}_{q}_*.glb'): continue
    C=[]; RV=[z['view'] for z in json.load(open(f'v3/{k}/refs.json'))['refs']]
    for i,r in enumerate(M):
        im=Image.open(f'v2/ref/{k}{i+1}.png').convert('RGB'); W,H=im.size
        for x in r.get('boxes',[]):
            if x['name']==q: b=x['box']; w,h=(b[2]-b[0])*W/1000,(b[3]-b[1])*H/1000; C.append((w*h*(.02 if RV[i]=='drawing' else 1),i,(int(max(0,b[0]*W/1000-w*.3)),int(max(0,b[1]*H/1000-h*.3)),int(min(W,b[2]*W/1000+w*.3)),int(min(H,b[3]*H/1000+h*.3)))))
    seen=[]; C.sort(reverse=True)
    if any(RV[c[1]]!='drawing' for c in C): C=[c for c in C if RV[c[1]]!='drawing']      # real photos before drawings
    for ar,i,b in C:
        if i in seen: continue
        seen.append(i); im=Image.open(f'v2/ref/{k}{i+1}.png').convert('RGB').crop(b); s=900/max(im.size); im=im.resize((round(im.width*s),round(im.height*s)),Image.LANCZOS); f=f'v2/part/{k}_{q}_ref{i+1}.png'; im.save(f); L.append((f'{q}: photo {i+1}',f))
        p=f'This photo shows {q} of a {ty} ({N[q]["shape"]}). Make a clean product picture of ONE single one of them, alone: the complete part, upright exactly the way it is mounted, seen slightly from the side at eye level. Nothing of the {ty} itself, no second part, no other object. Same design as in the photo, correct working shape, clean unworn material. Whole part in the frame with a wide margin, plain mid-grey background (#808080), soft even light.'
        for sd in(1,2): f=f'v2/part/{k}_{q}_{i+1}_{sd}.png'; J.append((klein(im,p,sd,mp=1),f)); L.append((f'{q} from photo {i+1}, s{sd}',f))
        if len(seen)==2: break
for j,f in J: wait(j,f)
sheet(L,f'look/part_{k}.png',6,360)
