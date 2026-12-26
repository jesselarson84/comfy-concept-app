"""general: pick the best 3D copy of each missing part, size it to the measured box, fix it to the body. fit.py item model"""
import sys,glob,os
from cx import *; import numpy as np, trimesh
k,n=sys.argv[1:3]; J=json.load(open(f'v2/glb/{n}_parts.json')); ty=json.load(open('v2/a.json'))[k]['type']; N={p['part']:p for p in json.load(open('v2/b.json'))[k]['parts']}
zup=np.array([[1,0,0],[0,0,-1],[0,1,0.]]); R0=np.array(json.load(open(f'v2/glb/{n}_mat.json')))
b=trimesh.load(f'v2/glb/{n}.glb',force='mesh'); body=trimesh.Trimesh(b.vertices@zup.T@R0.T,b.faces,process=False); lo,hi=body.bounds; L=hi[1]-lo[1]
under=lambda P:[(lambda q:q[:,2].min() if len(q) else None)(body.ray.intersects_location([[x,y,lo[2]-1]],[[0,0,1]],multiple_hits=True)[0]) for x,y in P]
out=[]; names=list(dict.fromkeys(p['part'] for p in J['parts']))
for q in names:
    C=sorted(f.replace('\\','/') for f in glob.glob(f'v2/glb/part_{k}_{q}_*.glb')); ims=[]
    for f in C:
        d='v2/o/'+os.path.basename(f)[:-4].replace(' ','_'); im=Image.new('RGB',(1024,512),(200,200,200))
        for i,v in enumerate(('quarter','right')): a=Image.open(f'{d}/{v}.png'); im.paste(a.convert('RGB'),(512*i,0),a.getchannel('A'))
        ims.append(im)
    best=js(ask(f'Each picture shows a 3D model of one single part of the kind "{q}" from a {ty}: {N[q]["shape"]}. Which one is the most complete, regular and correctly working part, without broken, missing, hollow or loose pieces? JSON only: {{"best":number from 1 to {len(ims)},"why":".."}}',ims,size=700))
    hold=js(ask(f'How is one single part of the "{q}" of a real {ty} held? JSON only: {{"held_by":"directly" or "rod" (it sits at the end of a rod or shaft that leads into the body),"rod_leads_toward":"front|back|up|none"}}',[])); print(q,best,hold)
    f=C[best['best']-1]; m=trimesh.load(f,force='mesh'); V=m.vertices@zup.T; V0=V.mean(0); w,E=np.linalg.eigh(np.cov((V-V0).T)); thin=E[:,0]; long_=E[:,2]; el=np.sqrt(w[2]/w[1])>1.35
    ps=[p for p in J['parts'] if p['part']==q]; rod=hold['held_by']=='rod'
    for p in ps:
        size=np.array([p[a][1]-p[a][0] for a in'xyz']); size[2]/=1+.004*L/size[2]; c=np.array([sum(p[a])/2 for a in'xyz']); t=np.zeros(3); ax=int(np.argmin(size[:2])); t[ax]=1
        th=thin*np.sign(thin@t if abs(thin@t)>1e-6 else 1); th=thin-0; th[2]=0 if abs(thin[2])<.5 else th[2]; th/=np.linalg.norm(th)
        up=long_*np.sign(long_[2]) if el and abs(long_[2])>.7 else np.array([0,0,1.]); up=up-thin*(up@thin); up/=np.linalg.norm(up); s0=np.c_[thin,np.cross(up,thin),up]; s1=np.c_[t,np.cross([0,0,1.],t),[0,0,1.]]; R=s1@s0.T
        X=(V-V0)@R.T; e=np.ptp(X,0); oth=1-ax; g=np.ones(3); g[2]=size[2]/e[2]; g[oth]=size[oth]/e[oth]
        if p['back']=='ellipse': r=(size[oth]+size[2])/2; g[2]=r/e[2]; g[oth]=r/e[oth]
        else: g[oth]=g[2]      # a part keeps its own shape: the measured height sets its size
        g[ax]=np.sqrt(g[2]*g[oth]); mir=np.array([-1 if (len(ps)==2 and c[0]>(lo[0]+hi[0])/2) else 1,1,1.])
        A=np.diag(g*mir)@R; X=(V-V0)@A.T; mid=(X.min(0)+X.max(0))/2; e=np.ptp(X,0)
        P=[(c[0]+i*e[0]/2,c[1]+j*e[1]/2) for i in(-1,0,1) for j in(-1,-.5,0,.5,1)]; z=[u for u in under(P) if u is not None]
        top=(min(z)-.12*e[2]) if rod else max(z)+.03*e[2]      # on a rod: clear of the body. held directly: its top goes into the body all along
        T=np.eye(4); T[:3,:3]=A; T[:3,3]=-A@V0-mid+np.array([c[0],c[1],top-e[2]/2]); o=dict(glb=f,T=T.tolist(),part=q)
        if rod:
            s=np.array([c[0],c[1],top-e[2]/2]); y=dict(front=-1,back=1).get(hold['rod_leads_toward'],0); r=.045*e[2]
            for a in np.radians(np.arange(3,91,1.5)):
                d=np.array([0,y*np.cos(a),np.sin(a)]) if y else np.array([0,0,1.]); h=body.ray.intersects_location([s],[d],multiple_hits=False)[0]
                if len(h) and np.linalg.norm(h[0]-s)<.22*L: o['rod']=[s.tolist(),(h[0]+d*r*6).tolist(),r]; print('  rod angle',round(np.degrees(a),1),'length share',round(np.linalg.norm(h[0]-s)/L,3)); break
        # measured: is it really joined?
        W3=X-mid+np.array([c[0],c[1],top-e[2]/2]); hi_=W3[W3[:,2]>top-.04*e[2]]; ins=body.contains(hi_[::max(1,len(hi_)//60)]).mean() if not rod else None; print('  size share of length',(e/L).round(3),'joined:', f'{ins:.0%} of its top edge is inside the body' if ins is not None else ('rod reaches the body' if 'rod' in o else 'NOT JOINED')); out.append(o)
json.dump(dict(body=f'v2/glb/{n}.glb',R=R0.tolist(),parts=out),open(f'v2/glb/{n}_fit.json','w'))
