import sys
from cx import *
def to3d(img,out,trellis=False,seed=42,small=False):
    g=graph('pixal3d-trellis2'); g['122']['inputs']['image']=upload(img); g['316']['inputs']['value']=trellis; g['186']['inputs']['target_face_count']=300000; g['288']['inputs']['value']=2048
    for n in('18','23'): g[n]['inputs']['seed']=seed
    if small: g['94']['inputs']['target_resolution']=1024; g['288']['inputs']['value']=1024; g['241']['inputs']['resolution']=512; g['186']['inputs']['target_face_count']=60000; g['224']['inputs']['resolution']=1024
    for d in('d1','d2','d3','d4','d5'): g.pop(d,None)
    g['186']['inputs']['mesh']=['241',0]; g['224']['inputs']['high_poly']=['241',0]; g['233']['inputs']['high_poly']=['241',0]; g.pop('d6')
    # drop the branch that isn't used, as the app does
    for a in('314','315'):
        s=g[a]['inputs']['on_true' if trellis else 'on_false']
        for v in g.values():
            for k,x in list(v['inputs'].items()):
                if isinstance(x,list) and x[0]==a: v['inputs'][k]=[s[0],x[1] if False else (0 if a=='314' else 1)] if False else s
    m=g['318']['inputs']['on_true' if trellis else 'on_false']
    for v in g.values():
        for k,x in list(v['inputs'].items()):
            if isinstance(x,list) and x[0]=='318': v['inputs'][k]=m
    for k in('314','315','318','316'): g.pop(k,None)
    for k in(['298','55','56','242','319'] if trellis else ['299','40']): g.pop(k,None)
    g['322']['class_type']='Preview3DAdvanced'; g['322']['inputs'].pop('filename_prefix')
    pid=json.loads(_req(H+'/api/prompt',json.dumps({'prompt':g,'client_id':'build3d'}).encode(),{'Content-Type':'application/json'}))['prompt_id']; return pid,out
def get(job):
    pid,out=job
    while True:
        h=json.loads(_req(H+'/api/history/'+pid))
        if pid in h and h[pid].get('status',{}).get('completed') is not None:
            h=h[pid]
            if h['status']['status_str']!='success': raise RuntimeError(json.dumps(h['status'])[-1500:])
            f=h['outputs']['322']['3d'][0]; open(out,'wb').write(_req(H+'/api/view?'+urllib.parse.urlencode({k:f[k] for k in('filename','subfolder','type')}))); return out
        time.sleep(1)
from cx import _req
if __name__=='__main__':
    I=dict(yacht='v2/d5/q3.png',chair='iso/chair_box1.png',lantern='iso/lantern_box1.png'); J=[]
    for tr in(False,True):
        for k,p in I.items():
            o=f"v2/glb/{k}_{'tre' if tr else 'pix'}.glb"
            if not os.path.exists(o): J.append(to3d(p,o,tr))
    for j in J: print(get(j),round(time.time()),flush=True)
