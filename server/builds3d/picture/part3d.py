"""one 3D copy per part: the best of its clean pictures (chosen by the vision model), smaller settings because a part is a simple shape"""
import sys,glob,os,shutil
from to3d import *; from cx import *
k,n=sys.argv[1:3]; ty=json.load(open('v2/a.json'))[k]['type']; N={p['part']:p for p in json.load(open('v2/b.json'))[k]['parts']}; J=[]
for q in dict.fromkeys(p['part'] for p in json.load(open(f'v2/glb/{n}_parts.json'))['parts']):
    if glob.glob(f'v2/glb/part_{k}_{q}_*.glb'): continue
    F=sorted(f.replace('\\','/') for f in glob.glob(f'v2/part/{k}_{q}_[0-9]_[0-9].png')); r=js(ask(f'Each picture should show ONE single {q} of a {ty}, alone and complete ({N[q]["shape"]}). Which picture is best: one part only, whole, correct working shape, nothing of the {ty} itself? JSON only: {{"best":1 to {len(F)}}}',F,size=600)) or {}; b=r.get('best',1); f=F[(b if b in range(1,len(F)+1) else 1)-1]; print(q,'picture chosen',f); J.append((f,f'v2/glb/part_{k}_{q}_{os.path.basename(f)[:-4].split("_")[-2]}.glb'))
unload(); time.sleep(3); J=[to3d(f,o,True,42,small=True) for f,o in J]
for j in J: print(get(j),flush=True)
