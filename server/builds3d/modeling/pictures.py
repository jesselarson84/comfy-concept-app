"""The pictures Claude looks at while it builds. Run in <folder>, which holds in/ (the picture and the six views) and r/ (the last round).
  pictures.py intro           -> see/<view>.jpg (each view with a grid in model units), frame.json
  pictures.py round           -> see/round0.jpg, round1.jpg (view | model | difference), corner.jpg; prints how well the outlines match
  pictures.py look <what> <x0> <y0> <x1> <y1>   -> see/look.jpg"""
import json
import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFont

VIEWS = ('front', 'back', 'left', 'right', 'top', 'bottom')
# across, up: the model axis of each and its direction in the picture
AXES = dict(front=('x', 1, 'z', 1), back=('x', -1, 'z', 1), right=('y', 1, 'z', 1), left=('y', -1, 'z', 1), top=('x', 1, 'y', 1), bottom=('x', -1, 'y', 1))
GREY = (150, 152, 155)
font = lambda s: ImageFont.load_default(s)


def outline(v, size=2048):
    return np.array(Image.open(f'in/m_{v}.png').convert('L').resize((size, size), Image.BOX)) > 127


def on_grey(f, size=None):
    a = Image.open(f).convert('RGBA')
    b = Image.new('RGBA', a.size, (*GREY, 255))
    b.alpha_composite(a)
    b = b.convert('RGB')
    return b.resize(size, Image.LANCZOS) if size else b


def view(v):
    a = Image.open(f'in/{v}.png').convert('RGB').resize((2048, 2048), Image.LANCZOS)
    g = Image.new('RGB', a.size, GREY)
    g.paste(a, (0, 0), Image.open(f'in/m_{v}.png').convert('L').resize(a.size, Image.BOX))
    return g


def to_px(v, across, up, floor):
    _, s, axis, _ = AXES[v]
    return 1024 + s * across, (floor if axis == 'z' else 1024) - up


def of_px(v, px, py, floor):
    _, s, axis, _ = AXES[v]
    return s * (px - 1024), (floor if axis == 'z' else 1024) - py


def grid(im, v, box, floor, want=1100):
    """a crop with grid lines; the numbers are model units, so no sums are needed"""
    x0, y0, x1, y1 = box
    q = min(3, want / max(x1 - x0, y1 - y0))
    im = im.crop(box).resize((max(1, round((x1 - x0) * q)), max(1, round((y1 - y0) * q))), Image.LANCZOS)
    span = max(x1 - x0, y1 - y0)
    step = next(s for s in (5, 10, 20, 50, 100, 200) if span / s <= 14)
    c = Image.new('RGB', (im.width + 46, im.height + 22), 'white')
    c.paste(im, (46, 22))
    d, (a0, u0), (a1, u1) = ImageDraw.Draw(c), of_px(v, x0, y0, floor), of_px(v, x1, y1, floor)
    n = lambda lo, hi: range(int(np.ceil(min(lo, hi) / step)) * step, int(max(lo, hi)) + 1, step)
    for a in n(a0, a1):
        X = 46 + (to_px(v, a, 0, floor)[0] - x0) * q
        d.line([(X, 22), (X, c.height)], fill=(220, 40, 160) if a == 0 else (90, 150, 210), width=1)
        d.text((X - 10, 4), str(a), fill='black', font=font(13))
    for u in n(u1, u0):
        Y = 22 + (to_px(v, 0, u, floor)[1] - y0) * q
        d.line([(46, Y), (c.width, Y)], fill=(220, 40, 160) if u == 0 else (90, 150, 210), width=1)
        d.text((4, Y - 8), str(u), fill='black', font=font(13))
    return c


def around(m, pad=30):
    y, x = np.where(m)
    return max(0, int(x.min()) - pad), max(0, int(y.min()) - pad), min(2048, int(x.max()) + pad), min(2048, int(y.max()) + pad)


def intro():
    M = {v: outline(v) for v in VIEWS}
    rows = np.where(M['front'].any(1))[0]
    floor, top = int(rows.max()) + 1, int(rows.min())
    size = {}
    for v in VIEWS:
        b = around(M[v], 0)
        a0, u0 = of_px(v, b[0], b[1], floor)
        a1, u1 = of_px(v, b[2] + 1, b[3] + 1, floor)
        size[v] = dict(across=[AXES[v][0], *sorted((a0, a1))], up=[AXES[v][2], *sorted((u0, u1))])
        grid(view(v), v, around(M[v]), floor).save(f'see/{v}.jpg', quality=88)
    json.dump(dict(floor=floor, height=floor - top, size=size), open('frame.json', 'w'))


def grown(m, k):
    from PIL import ImageFilter
    return np.array(Image.fromarray(np.uint8(m) * 255).filter(ImageFilter.MaxFilter(k))) > 127


def match():
    N, out, tiles = 1024, {}, {}
    for v in VIEWS:
        a, b = np.array(Image.open(f'r/{v}.png').getchannel('A').resize((N, N), Image.BOX)) > 127, outline(v, N)
        out[v] = round(100 * float((a & grown(b, 7)).sum() + (b & grown(a, 7)).sum()) / max(1, int(a.sum() + b.sum())), 1)
        d = np.full((N, N, 3), 255, np.uint8)
        d[a & b], d[b & ~a], d[a & ~b] = 205, (220, 30, 30), (30, 60, 220)
        x0, y0, x1, y1 = around(np.kron(a | b, np.ones((2, 2), bool)), 20)
        box = tuple(q // 2 for q in (x0, y0, x1, y1))
        tiles[v] = [im.crop(box) for im in (view(v).resize((N, N), Image.LANCZOS), on_grey(f'r/{v}.png', (N, N)), Image.fromarray(d))]
    return out, tiles


def compare():
    out, tiles = match()
    for i, vs in enumerate((('front', 'back', 'left'), ('right', 'top', 'bottom'))):
        c = Image.new('RGB', (1500, 1560), 'white')
        d = ImageDraw.Draw(c)
        for r, v in enumerate(vs):
            d.text((8, r * 520 + 2), f'{v}: view | model | red = missing, blue = too much   ({out[v]}%)', fill='black', font=font(15))
            for k, t in enumerate(tiles[v]):
                t.thumbnail((494, 496), Image.LANCZOS)
                c.paste(t, (k * 500 + (500 - t.width) // 2, r * 520 + 22 + (496 - t.height) // 2))
        c.save(f'see/round{i}.jpg', quality=86)
    P = [Image.open('in/original.png').convert('RGB'), on_grey('r/q1.png'), on_grey('r/q2.png')]
    P = [p.resize((max(1, round(p.width * 560 / p.height)), 560), Image.LANCZOS) for p in P]
    c = Image.new('RGB', (sum(p.width for p in P) + 20, 560), 'white')
    x = 0
    for p in P:
        c.paste(p, (x, 0))
        x += p.width + 10
    c.thumbnail((1700, 1700))
    c.save('see/corner.jpg', quality=88)
    i = 0
    while os.path.exists(f'r/near{i}.png'):
        on_grey(f'r/near{i}.png').save(f'see/near{i}.jpg', quality=88)
        i += 1
    print('MATCH', json.dumps(out))


def look(what, x0, y0, x1, y1):
    if what in ('picture', 'completed'):
        im = Image.open('in/original.png' if what == 'picture' else 'in/completed.png').convert('RGB')
        b = sorted((x0, x1)), sorted((y0, y1))
        im = im.crop((int(b[0][0] * im.width), int(b[1][0] * im.height), max(int(b[0][1] * im.width), int(b[0][0] * im.width) + 8), max(int(b[1][1] * im.height), int(b[1][0] * im.height) + 8)))
        q = min(4, 1300 / max(im.size))
        im.resize((max(1, round(im.width * q)), max(1, round(im.height * q))), Image.LANCZOS).save('see/look.jpg', quality=90)
        return
    model, v = what.startswith('model_'), what.replace('model_', '')
    floor = json.load(open('frame.json'))['floor']
    im = on_grey(f'r/{v}.png', (2048, 2048)) if model else view(v)
    (a, b), (c, d) = to_px(v, x0, y0, floor), to_px(v, x1, y1, floor)
    box = [max(0, int(min(a, c))), max(0, int(min(b, d))), min(2048, int(max(a, c))), min(2048, int(max(b, d)))]
    if box[2] - box[0] < 16 or box[3] - box[1] < 16:
        sys.exit('that area is outside the view or too small')
    grid(im, v, tuple(box), floor, 1300).save('see/look.jpg', quality=90)


os.makedirs('see', exist_ok=True)
{'intro': intro, 'round': compare}[sys.argv[1]]() if sys.argv[1] != 'look' else look(sys.argv[2], *map(float, sys.argv[3:7]))
