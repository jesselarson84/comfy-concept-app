"""Talks to ComfyUI and Ollama. The app's own presets are used read-only; every result goes to ComfyUI's temp folder, then here."""
import json,urllib.request,urllib.parse,uuid,time,io,os,base64,re,copy,hashlib
from PIL import Image
WF=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','..','workflows','ai')).replace('\\','/')+'/'
H=os.environ.get('COMFY_URL','http://127.0.0.1:8188'); OL=os.environ.get('OLLAMA_URL','http://127.0.0.1:11434'); QW=os.environ.get('QWEN_MODEL','qwen4:35b-a3b')
def _req(u,data=None,hdr={},to=900):
    return urllib.request.urlopen(urllib.request.Request(u,data=data,headers=hdr),timeout=to).read()
def graph(n): return copy.deepcopy(json.load(open(WF+n+'.json',encoding='utf8'))['workflow'])
def upload(img):
    if isinstance(img,str): img=Image.open(img)
    b=io.BytesIO(); img.convert('RGB').save(b,'PNG'); b=b.getvalue()
    name=hashlib.md5(b).hexdigest()[:16]+'.png'; bd=uuid.uuid4().hex
    parts=b''
    for k,v in (('type','temp'),('subfolder','build3d'),('overwrite','true')):
        parts+=f'--{bd}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
    parts+=f'--{bd}\r\nContent-Disposition: form-data; name="image"; filename="{name}"\r\nContent-Type: image/png\r\n\r\n'.encode()+b+f'\r\n--{bd}--\r\n'.encode()
    _req(H+'/api/upload/image',parts,{'Content-Type':'multipart/form-data; boundary='+bd})
    return f'build3d/{name} [temp]'
def submit(g):
    for k,v in list(g.items()):
        if v['class_type']=='SaveImage': v['class_type']='PreviewImage'; v['inputs'].pop('filename_prefix',None); g['_o']=k
    out=g.pop('_o')
    pid=json.loads(_req(H+'/api/prompt',json.dumps({'prompt':g,'client_id':'build3d'}).encode(),{'Content-Type':'application/json'}))['prompt_id']
    return pid,out
def wait(job,save=None):
    pid,out=job
    while True:
        h=json.loads(_req(H+'/api/history/'+pid))
        if pid in h and h[pid].get('status',{}).get('completed') is not None:
            h=h[pid]
            if h['status']['status_str']!='success': raise RuntimeError(json.dumps(h['status'])[:1500])
            im=h['outputs'][out]['images'][0]
            im=Image.open(io.BytesIO(_req(H+'/api/view?'+urllib.parse.urlencode({k:im[k] for k in('filename','subfolder','type')})))).convert('RGB')
            if save: os.makedirs(os.path.dirname(save),exist_ok=True); im.save(save)
            return im
        time.sleep(1)
def klein(img,prompt,seed,mp=1,change=1,second=None):
    g=graph('flux3-klein-edit'); g['10']['inputs']['image']=upload(img); g['4']['inputs']['text']=prompt
    g['7']['inputs'].update(seed=seed,denoise=change); g['11']['inputs']['megapixels']=mp
    if second is not None: g['20']['inputs']['image']=upload(second); g['21']['inputs']['megapixels']=mp
    else:
        for k in('20','21','22'): g.pop(k)
        g['31']['inputs']['latent']=['12',0]; g['33']['inputs']['latent']=['12',0]
        # same as the app: drop the second reference
        g['7']['inputs']['positive']=['30',0]; g['7']['inputs']['negative']=['32',0]; g.pop('31'); g.pop('33')
    return submit(g)
AZ=['front view','front-right quarter view','right side view','back-right quarter view','back view','back-left quarter view','left side view','front-left quarter view']
def angle(img,az,seed,el='eye-level shot',di='medium shot',keep='',strength=.8,sharp=True):
    g=graph('wf-camera-angles'); g['6']['inputs']['image']=upload(img)
    g['31']['inputs'].update(string_a='<sks> '+az,string_b=el); g['32']['inputs']['string_b']=di; g['48']['inputs']['value']=keep
    g['2']['inputs']['lora_name']='Qwen-Image-Edit-2511-Lightning-8steps-V1.0-bf16.safetensors'
    g['10']['inputs'].update(seed=seed,steps=8); g['30']['inputs']['strength_model']=strength; g['47']['inputs']['switch']=sharp
    return submit(g)
def free(): _req(H+'/free',b'{"unload_models":true,"free_memory":true}',{'Content-Type':'application/json'})
def ask(prompt,imgs=(),think=False,n=1500,keep='5m',size=1024):
    b=[]
    for i in imgs:
        i=(Image.open(i) if isinstance(i,str) else i).convert('RGB'); i.thumbnail((size,size)); s=io.BytesIO(); i.save(s,'JPEG',quality=92); b.append(base64.b64encode(s.getvalue()).decode())
    r=json.loads(_req(OL+'/api/chat',json.dumps(dict(model=QW,stream=False,think=think,keep_alive=keep,options=dict(temperature=0,num_predict=n,num_ctx=16384),messages=[dict(role='user',content=prompt,images=b)])).encode(),{'Content-Type':'application/json'}))
    return r['message']['content']
def unload():
    _req(OL+'/api/generate',json.dumps(dict(model=QW,keep_alive=0)).encode(),{'Content-Type':'application/json'})
def js(t):
    m=re.search(r'\{.*\}',t,re.S)
    try: return json.loads(m.group(0))
    except Exception: return None
