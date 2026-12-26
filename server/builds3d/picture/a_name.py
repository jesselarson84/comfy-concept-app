"""step A, same prompt for every item: what is it, what can't be seen, what to search for"""
import sys
from cx import *
P='''Look at the main object in this picture. It will be rebuilt as a complete 3D model, so we must know what its unseen parts really look like on real objects of this kind.
Answer JSON only:
{"type":"the generic kind of object, 2 to 5 words, no brand","style":"era, class or style in a few words","hidden":[{"part":"..","why":"one of: under water / below ground / behind something / outside the picture / facing away"}],
"searches":["4 image search phrases, each 4 to 9 words"]}
"hidden" lists real functional or structural parts on the OUTSIDE surface that this kind of object has and this picture does not show, most important first, at most 6. Leave out everything inside it. If any of the main body itself is covered, sunk, buried or cut off, the first entry must be that rest of the main body, named plainly, such as "lower part of the ..." ; the smaller parts fixed to it come after it.
"searches": one for a full side view of the whole object, one for the bottom or underside, one for the back, one that names the first one or two hidden parts together with the kind of object. Use only the generic kind of object.'''
if __name__=='__main__':      # a_name.py item picture [x0 y0 x1 y1]   WHAT = what the person calls it
    k,f,*b=sys.argv[1:]; w=os.environ.get('WHAT'); P+=f' The person who made the picture says the main object is: "{w}".' if w else ''; os.makedirs('v2',exist_ok=True); R=json.load(open('v2/a.json')) if os.path.exists('v2/a.json') else {}; im=Image.open(f).convert('RGB'); im=im.crop([int(q) for q in b]) if b else im; im.save(f'v2/{k}_src.png'); R[k]=js(ask(P,[im])); print(k,json.dumps(R[k])); assert R[k],'no usable answer'; json.dump(R,open('v2/a.json','w'),indent=1); unload()
