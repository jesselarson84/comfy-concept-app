"""sheet.py out.png cols cell label=path ... : labelled contact sheet"""
import sys
from PIL import Image, ImageDraw, ImageFont
def sheet(items, out, cols=4, cell=512, title=None):
    f=ImageFont.truetype('C:/Windows/Fonts/segoeui.ttf',max(16,cell//18)); lh=cell//13
    rows=(len(items)+cols-1)//cols; top=lh+14 if title else 0
    im=Image.new('RGB',(cols*cell,rows*(cell+lh)+top),(245,245,245)); d=ImageDraw.Draw(im)
    if title: d.text((10,4),title,fill=(0,0,0),font=ImageFont.truetype('C:/Windows/Fonts/segoeuib.ttf',max(18,cell//15)))
    for i,(l,p) in enumerate(items):
        x,y=(i%cols)*cell,(i//cols)*(cell+lh)+top
        a=(p if isinstance(p,Image.Image) else Image.open(p)).convert('RGB'); a.thumbnail((cell-6,cell-6))
        im.paste(a,(x+(cell-a.width)//2,y+lh+(cell-a.height)//2)); d.text((x+8,y+1),l,fill=(0,0,0),font=f)
    im.save(out)
if __name__=='__main__':
    sheet([a.split('=',1) for a in sys.argv[4:]],sys.argv[1],int(sys.argv[2]),int(sys.argv[3]))
