"""parts that cut into each other, do not reach what holds them, or float. Works on closed pieces with search trees.
check(objects, allow, contacts, tol, limit) -> (number of pieces, [(kind, part, other part, size, where)], finished in time)"""
import collections
import fnmatch
import time
from mathutils import Vector as V
from mathutils.bvhtree import BVHTree

DIRS = [V((.3713, .5571, .7429)).normalized(), V((-.61, .27, -.745)).normalized(), V((.12, -.93, .34)).normalized()]


class Piece:
    pass


def split(o, step):
    """the closed pieces of one object, each with a search tree and points along its edges and faces"""
    ids, tris = {}, []
    for t in o['tris']:
        tris.append([ids.setdefault(tuple(round(c, 4) for c in p), len(ids)) for p in t])
    parent = list(range(len(ids)))

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    for a, b, c in tris:
        parent[root(a)] = root(b)
        parent[root(b)] = root(c)
    groups, points = collections.defaultdict(list), [V(p) for p in ids]
    for t in tris:
        if len(set(t)) == 3:
            groups[root(t[0])].append(t)
    for k, g in enumerate(groups.values()):
        q, m = Piece(), {}
        q.name, q.k = o['name'], k
        q.t = [[m.setdefault(i, len(m)) for i in t] for t in g]
        q.v = [points[i] for i in m]
        q.lo = [min(v[i] for v in q.v) for i in range(3)]
        q.hi = [max(v[i] for v in q.v) for i in range(3)]
        q.tree = BVHTree.FromPolygons(q.v, q.t, epsilon=0)
        edges = {tuple(sorted((t[i], t[(i + 1) % 3]))) for t in q.t for i in range(3)}
        q.s = list(q.v) + [(q.v[a] + q.v[b] + q.v[c]) / 3 for a, b, c in q.t]
        for a, b in edges:
            n = max(2, min(40, int((q.v[a] - q.v[b]).length / step) + 1))
            q.s += [q.v[a].lerp(q.v[b], i / n) for i in range(1, n)]
        yield q


def inside(q, p):
    """three rays, two must agree"""
    n = 0
    for d in DIRS:
        o, c = p.copy(), 0
        while c < 200:
            h = q.tree.ray_cast(o, d)
            if h[0] is None:
                break
            c += 1
            o = h[0] + d * 1e-3
        n += c % 2
    return n >= 2


def check(objs, allow=(), contacts=(), tol=1.5, limit=60):
    t0 = time.time()
    P = [q for o in objs for q in split(o, 12)]
    fails, near, held = [], set(), collections.defaultdict(set)

    def allowed(a, b):
        return any((fnmatch.fnmatch(a, x) and fnmatch.fnmatch(b, y)) or (fnmatch.fnmatch(b, x) and fnmatch.fnmatch(a, y)) for x, y in allow)
    order, active, done = sorted(range(len(P)), key=lambda i: P[i].lo[0]), [], True
    for i in order:
        a = P[i]
        active = [j for j in active if P[j].hi[0] >= a.lo[0] - tol]
        for j in active:
            b = P[j]
            if any(a.lo[k] - tol > b.hi[k] or b.lo[k] - tol > a.hi[k] for k in (1, 2)):
                continue
            if time.time() - t0 > limit:
                done = False
                break
            gap, deep, at = 1e9, 0, None
            for s, d in ((a, b), (b, a)):
                for p in s.s:
                    if any(p[k] < d.lo[k] - tol or p[k] > d.hi[k] + tol for k in range(3)):
                        continue
                    h = d.tree.find_nearest(p)
                    if h[0] is None:
                        continue
                    gap = min(gap, h[3])
                    if h[3] > max(tol, deep) and inside(d, p):
                        deep, at = h[3], p
            if deep or (gap > tol and a.tree.overlap(b.tree)):
                gap = 0
            if gap <= tol:
                held[i].add(j)
                held[j].add(i)
                near.add(frozenset((a.name, b.name)))
            if deep > tol and not allowed(a.name, b.name):
                fails.append(('cuts into', a.name, b.name, round(deep, 1), [round(c) for c in at]))
        if not done:
            break
        active.append(i)
    if not done:
        return len(P), fails, False
    for a, b in contacts:
        if frozenset((a, b)) not in near:
            fails.append(('does not touch', a, b, '', ''))
    floor = min(q.lo[2] for q in P)
    stack = [i for i, q in enumerate(P) if q.lo[2] <= floor + tol]
    seen = set(stack)
    while stack:
        for j in held[stack.pop()] - seen:
            seen.add(j)
            stack.append(j)
    for i, q in enumerate(P):
        if i not in seen:
            fails.append(('floats', q.name, 'held by nothing that reaches the floor', '', [round((x + y) / 2) for x, y in zip(q.lo, q.hi)]))
    return len(P), fails, True


def grouped(fails):
    """one line for every pair of parts, the worst spot of each"""
    g = collections.OrderedDict()
    for f in fails:
        kind, a, b = f[:3]
        g.setdefault((kind, *(sorted((a, b)) if kind == 'cuts into' else (a, b))), []).append(f)
    out = []
    for (kind, a, b), v in g.items():
        w = max(v, key=lambda f: f[3] or 0)
        out.append(f'{a} {kind}{": " if kind == "floats" else " "}{b}' + (f' by {w[3]}' if w[3] else '') + (f' at {w[4]}' if w[4] else '') + (f' ({len(v)} places)' if len(v) > 1 else ''))
    return out
