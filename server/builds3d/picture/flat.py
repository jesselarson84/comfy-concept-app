"""checker for six flat views (front back right left top bottom), all in one shared frame"""
import numpy as np, cv2
V=['front','back','right','left','top','bottom']
def ext(m,ax):
    i=np.where(m.any(ax))[0]; return i[0],i[-1]+1
def near(a,b,t):   # share of outline a that b covers within t pixels, worst way round
    k=np.ones((2*t+1,2*t+1),np.uint8); f=lambda x,y:1-(x&~(cv2.dilate(y.astype(np.uint8),k)>0)).sum()/max(x.sum(),1); return min(f(a,b),f(b,a))
def centre(m,like,ax):  # shift m so that its extent centre matches along axis ax
    a,b=ext(m,1-ax),ext(like,1-ax); s=round((b[0]+b[1]-a[0]-a[1])/2); return np.roll(m,s,ax)
def check(M,t=4,tol=.02,cov=.985,mir=.985):
    """M: view -> bool mask (n x n). gives list of problems, each naming the view(s)"""
    n=next(iter(M.values())).shape[0]; bad=[]; S={}
    for v,m in M.items():
        y,x=ext(m,1),ext(m,0); S[v]=(x[1]-x[0],y[1]-y[0])
        if min(x[0],y[0],n-x[1],n-y[1])<n*.012: bad.append((v,'touches the frame edge'))
    big=max(max(s) for s in S.values()); g=lambda vs,i,what:[bad.append((v,f'{what} does not match the others')) for v in vs if v in S and abs(S[v][i]-np.median([S[w][i] for w in vs if w in S]))>max(2.5,tol*big)]
    # height, width, length each appear in four views
    g(['front','back','right','left'],1,'height')
    for vs,what in((dict(front=0,back=0,top=0,bottom=0),'width'),(dict(right=0,left=0,top=1,bottom=1),'length')):
        q={v:S[v][i] for v,i in vs.items() if v in S}; md=np.median(list(q.values()))
        bad+= [(v,f'{what} does not match the others') for v,x in q.items() if abs(x-md)>max(2.5,tol*big)]
    # ortho mirror pairs; bottom is drawn with the camera's up = back, so it is the top flipped left-right
    sc={}
    for a,b in(('front','back'),('right','left'),('top','bottom')):
        if a in M and b in M:
            f=M[b][:,::-1]; f=centre(centre(f,M[a],0),M[a],1); s=near(M[a],f,t); sc[a+'/'+b]=round(float(s),4)
            if s<mir: bad.append((a+'/'+b,f'outlines are not mirror images ({s:.3f})'))
    # carve: one solid must fill all the outlines
    k=160; r=lambda m:cv2.resize(cv2.dilate(m.astype(np.uint8),np.ones((2*t-1,2*t-1),np.uint8)),(k,k),interpolation=cv2.INTER_AREA)>0
    c=lambda m:np.roll(np.roll(m,round(n/2-sum(ext(m,1))/2),0),round(n/2-sum(ext(m,0))/2),1)
    R={v:r(c(m)) for v,m in M.items()}; raw={v:cv2.resize(c(m).astype(np.uint8),(k,k),interpolation=cv2.INTER_NEAREST)>0 for v,m in M.items()}
    X=np.ones((k,k,k),bool)  # x right, y back, z down
    P=dict(front=lambda m:m.T[:,None,:],back=lambda m:m[:,::-1].T[:,None,:],right=lambda m:m.T[None],left=lambda m:m[:,::-1].T[None],top=lambda m:m[::-1].T[:,:,None],bottom=lambda m:m[::-1,::-1].T[:,:,None])
    for v in R: X&=P[v](R[v])
    J=dict(front=lambda:X.any(1).T,back=lambda:X.any(1).T[:,::-1],right=lambda:X.any(0).T,left=lambda:X.any(0).T[:,::-1],top=lambda:X.any(2).T[::-1],bottom=lambda:X.any(2).T[::-1,::-1])
    cv={v:float((J[v]()&raw[v]).sum()/raw[v].sum()) for v in R}
    for v,q in cv.items():
        if q<cov: bad.append((v,f'cannot belong to the same solid ({q:.3f})'))
    return bad,dict(mirror=sc,solid={v:round(q,4) for v,q in cv.items()},size={v:[int(x) for x in s] for v,s in S.items()})
