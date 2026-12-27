"""cut-out with the installed background remover (BiRefNet) through ComfyUI; + check (a) each view alone"""
from cx import *; import numpy as np, cv2
def cut_job(img):
    g={'1':{'class_type':'LoadImage','inputs':{'image':upload(img)}},'2':{'class_type':'LoadBackgroundRemovalModel','inputs':{'bg_removal_name':'birefnet_v2_dis5k_bf16.safetensors'}},
       '3':{'class_type':'RemoveBackground','inputs':{'bg_removal_model':['2',0],'image':['1',0]}},'4':{'class_type':'MaskToImage','inputs':{'mask':['3',0]}},'5':{'class_type':'SaveImage','inputs':{'images':['4',0],'filename_prefix':'x'}}}
    return submit(g)
def clean(m):
    """drop specks under 1% of the biggest piece"""
    n,l,s,_=cv2.connectedComponentsWithStats(m.astype(np.uint8)); k=[i for i in range(1,n) if s[i,4]>.01*s[1:,4].max()]; return np.isin(l,k)
def mask(img,save=None):
    a=np.array(wait(cut_job(img)).convert('L'))>127; a=clean(a)
    if save: Image.fromarray((a*255).astype(np.uint8)).save(save)
    return a
def alone(img,m):
    """(a) whole, in frame, sharp, plain grey"""
    im=np.array(img.convert('RGB')).astype(np.float32); h,w=m.shape; out=[]
    if im.shape[:2]!=(h,w): im=cv2.resize(im,(w,h))
    b=max(2,round(.004*w)); e=[m[:b].any(),m[-b:].any(),m[:,:b].any(),m[:,-b:].any()]
    if any(e): out.append('touches edge')
    bg=im[~cv2.dilate(m.astype(np.uint8),np.ones((25,25)))>0] if 0 else im[cv2.dilate(m.astype(np.uint8),np.ones((25,25)))==0]
    med=np.median(bg,0); 
    if med.max()-med.min()>14: out.append('grey has a tint')
    if not 70<med.mean()<215: out.append('background not mid-grey')
    f=m.mean(); 
    if f<.04: out.append('too small')
    gr=cv2.cvtColor(im.astype(np.uint8),cv2.COLOR_RGB2GRAY); s=cv2.Laplacian(cv2.resize(gr,(1024,round(1024*h/w))),cv2.CV_64F); mm=cv2.resize(m.astype(np.uint8),(1024,round(1024*h/w)))>0
    sharp=float(s[mm].var()); 
    if sharp<25: out.append('soft')
    return out,dict(bg=[int(x) for x in med],size=round(float(f),3),sharp=round(sharp))
