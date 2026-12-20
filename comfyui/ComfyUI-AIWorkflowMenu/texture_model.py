"""Texture a Model nodes (Comfy UI app, batch 44).

  Fill Unseen Texture (Concept)   Texture a Model paints a model from 6 cameras. Spots no camera saw
                                  head-on (hidden ones, and ones only seen at a steep angle, where the
                                  streaks came from) are filled over the model's surface with the local
                                  main colour, blended softly into the painted texture. Uses the real
                                  visibility of the 6 cameras (not the bake's own confidence, which is low
                                  along every edge and wiped good detail). Tested 2026-12-20 on an owl,
                                  a robot and a rocket (see the Work board row COMFY-18).
  Has Usable UVs (Concept)        True when the model has UVs the paint can go on: present, inside 0..1 and
                                  not overlapping (a model with several materials often reuses the same
                                  0..1 square for each one). Texture a Model unwraps new UVs when this is false.

They need a ComfyUI restart after installing or changing.
"""
import math

import numpy as np
import torch
from scipy.sparse import coo_matrix
from scipy.sparse.linalg import spsolve

import comfy.model_management
from comfy_extras.nodes_save_3d import get_mesh_batch_item
from comfy_extras.nodes_mesh_postprocess import (
    _rasterize_uv_barycentric, _normalize_uvs_to_unit, _jfa_fill, _mesh_view_cameras, _mesh_view_camera,
    _views_depth, _build_triangle_bvh, _compute_vertex_normals)

# the settings that worked best in the 2026-12-20 tests
DOMINANT, BAND, LOCALK = True, 0.02, 24


def best_cos_map(lv, lf, normals, uv_np, R, camera_info, depth_res=1024):
    """[R,R]: per texel, the cosine of the most head-on view that actually sees it (0 = no view)."""
    dev = lv.device
    face_idx, bary, cov = _rasterize_uv_barycentric(lf.cpu().numpy(), uv_np, R)
    fv = lf[face_idx[cov]]; b = bary[cov][:, :, None]
    P = (b * lv[fv]).sum(1)
    N = torch.nn.functional.normalize((b * normals[fv]).sum(1), dim=-1, eps=1e-6)
    tri = lv[lf]; bvh = _build_triangle_bvh(tri)
    views = [_mesh_view_camera(c, dev) for c in _mesh_view_cameras(camera_info, lv)]
    H = W = depth_res
    depth = _views_depth(tri, bvh, views, H, W, lambda n: None)
    best = torch.zeros(P.shape[0], device=dev)
    for i, (eye, f, r, u, fov, oh) in enumerate(views):
        rel = P - eye; z = rel @ f
        if oh is None:
            tn = math.tan(0.5 * fov); dist = rel.norm(dim=-1)
            gx = (rel @ r) / (z * tn * W / H); gy = (rel @ u) / (z * tn)
            cos = -(N * rel).sum(-1) / dist; px = z * (2.0 * tn / H)
        else:
            dist = z; gx = (rel @ r) / (oh * W / H); gy = (rel @ u) / oh
            cos = -(N @ f); px = torch.full_like(z, 2.0 * oh / H)
        ok = (z > 0) & (gx.abs() < 1) & (gy.abs() < 1) & (cos > 0)
        ix = ((gx + 1) * 0.5 * W).long().clamp(0, W - 1); iy = ((1 - gy) * 0.5 * H).long().clamp(0, H - 1)
        tan = (1 - cos.clamp(0, 1).square()).sqrt() / cos.clamp_min(0.05)
        tol = 3.0 * px * (1 + tan) + 1e-3 * dist
        vis = ok & ((depth[i][iy, ix] - dist).abs() <= tol)
        best = torch.where(vis, torch.maximum(best, cos), best)
    out = torch.zeros((R, R), device=dev)
    out[cov] = best
    return out


def smooth_fill(lv, lf, uv_np, img, conf, t0, t1):
    dev = img.device
    R = img.shape[0]
    if img.shape[0] != img.shape[1]:
        raise ValueError("square textures only")
    face_idx, bary, cov = _rasterize_uv_barycentric(lf.cpu().numpy(), uv_np, R)
    c = conf.to(dev).float()
    if c.shape[0] != R:
        c = torch.nn.functional.interpolate(c[None, None], size=(R, R), mode="bilinear")[0, 0]
    w = ((c - t0) / max(t1 - t0, 1e-6)).clamp(0, 1)
    w = w * w * (3 - 2 * w)                           # trust in the projected colour
    # weld coincident vertices (UV seam copies) into groups
    lo = lv.amin(0)
    q = ((lv - lo) / (float((lv.amax(0) - lo).max().clamp_min(1e-9)) * 1e-5)).round().long()
    _, g = torch.unique(q, dim=0, return_inverse=True)
    G = int(g.max()) + 1
    C = img.shape[-1]
    fv = g[lf[face_idx[cov]]]                         # [K,3] group ids
    b = bary[cov]                                     # [K,3]
    wk = (b * w[cov][:, None]).reshape(-1)
    acc = torch.zeros((G, C), device=dev).index_add_(0, fv.reshape(-1), wk[:, None] * img[cov].repeat_interleave(3, 0))
    den = torch.zeros(G, device=dev).index_add_(0, fv.reshape(-1), wk)
    # a vertex is "known" when well-seen texels around it carry enough weight
    tot = torch.zeros(G, device=dev).index_add_(0, fv.reshape(-1), b.reshape(-1))
    known = den > 0.5 * tot.clamp_min(1e-6)
    col = acc / den.clamp_min(1e-6)[:, None]
    # harmonic (Laplace) fill of the unknown vertices over the mesh, known ones fixed
    e = g[lf]
    src = torch.cat([e[:, 0], e[:, 1], e[:, 2]]).cpu().numpy()
    dst = torch.cat([e[:, 1], e[:, 2], e[:, 0]]).cpu().numpy()
    A = coo_matrix((np.ones(len(src) * 2), (np.concatenate([src, dst]), np.concatenate([dst, src]))), shape=(G, G)).tocsr()
    A.data[:] = 1.0
    deg = np.asarray(A.sum(1)).ravel()
    kn = known.cpu().numpy()
    un = np.nonzero(~kn)[0]
    kk = np.nonzero(kn)[0]
    colnp = col.cpu().numpy().astype(np.float64)
    if len(un) and len(kk):
        from scipy.sparse import diags
        L = diags(deg) - A
        Luu = L[un][:, un].tocsc()
        rhs = -(L[un][:, kk] @ colnp[kk])
        # components with no known vertex make Luu singular: tiny regulariser pulls them to the mean
        Luu = Luu + diags(np.full(len(un), 1e-6))
        rhs = rhs + 1e-6 * colnp[kk].mean(0)[None]
        colnp[un] = spsolve(Luu, rhs).reshape(len(un), C)
        if DOMINANT:
            # Inside each hidden region use the main colour around it (a painter's base coat) rather than
            # the average, which mixes pattern colours into a smudge; keep the smooth blend near the edge.
            from scipy.sparse.csgraph import connected_components, dijkstra
            gv = torch.zeros((G, 3), device=dev).index_add_(0, g, lv)
            gv = (gv / torch.bincount(g, minlength=G).clamp_min(1)[:, None].float()).cpu().numpy()
            Au = A[un][:, un]
            ncomp, lab = connected_components(Au, directed=False)
            Ak = A.tocoo()
            ln = np.linalg.norm(gv[Ak.row] - gv[Ak.col], axis=1) + 1e-9
            from scipy.sparse import csr_matrix
            Wg = csr_matrix((ln, (Ak.row, Ak.col)), shape=(G, G))
            diag = float(np.linalg.norm(gv.max(0) - gv.min(0)))
            # distance from the seen surface (multi-source: a virtual node joined to every known vertex)
            src_w = csr_matrix((np.full(len(kk), 1e-9), (np.full(len(kk), G), kk)), shape=(G + 1, G + 1))
            Wfull = csr_matrix((Wg.data, Wg.indices, Wg.indptr), shape=(G, G))
            Wfull.resize((G + 1, G + 1))
            dist = dijkstra(Wfull + src_w, directed=True, indices=G)[:G]
            band = BAND * diag
            kmask = np.zeros(G, bool); kmask[kk] = True
            for ci in range(ncomp):
                mem = un[lab == ci]
                nb = np.unique(A[mem].indices)
                nb = nb[kmask[nb]]
                if len(nb) == 0:
                    continue
                X = colnp[nb]
                from scipy.spatial import cKDTree
                kq = min(LOCALK, len(nb))
                _, nn = cKDTree(gv[nb]).query(gv[mem], k=kq)
                nn = np.asarray(nn).reshape(len(mem), kq)
                dom = np.median(X[nn], axis=1)          # local majority colour of the seen edge nearby
                t = np.clip(dist[mem] / band, 0, 1)[:, None]
                t = t * t * (3 - 2 * t)
                colnp[mem] = colnp[mem] * (1 - t) + dom * t
    fillv = torch.from_numpy(colnp).float().to(dev)
    fill_tex = (b[:, :, None] * fillv[fv]).sum(1)
    out = img.clone()
    out[cov] = torch.lerp(fill_tex, img[cov], w[cov][:, None])
    out = _jfa_fill(out, cov)
    filled = torch.zeros_like(c)
    filled[cov] = 1 - w[cov]
    return out.clamp(0, 1), filled


class ConceptFillUnseenTexture:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"mesh": ("MESH",), "image": ("IMAGE",), "confidence": ("MASK",),
                             "low": ("FLOAT", {"default": 0.10, "min": 0, "max": 1, "step": 0.01}),
                             "high": ("FLOAT", {"default": 0.25, "min": 0, "max": 1, "step": 0.01})},
                "optional": {"camera_info": ("LOAD3D_CAMERA",)}}
    RETURN_TYPES = ("IMAGE", "MASK")
    RETURN_NAMES = ("image", "filled")
    FUNCTION = "run"
    CATEGORY = "concept/3d"

    def run(self, mesh, image, confidence, low, high, camera_info=None):
        dev = comfy.model_management.get_torch_device()
        v, f, _, uv, _ = get_mesh_batch_item(mesh, 0)
        if uv is None:
            raise ValueError("The model has no UVs to fill.")
        uv_np = _normalize_uvs_to_unit(uv.cpu().numpy())
        if camera_info is not None:
            lvd = v.to(dev).float(); lfd = f.to(dev).long()
            confidence = best_cos_map(lvd, lfd, _compute_vertex_normals(lvd, lfd), uv_np, image.shape[1], camera_info)[None]
        outs, fills = [], []
        for i in range(image.shape[0]):
            o, fm = smooth_fill(v.to(dev).float(), f.to(dev).long(), uv_np, image[i].to(dev).float(),
                                confidence[min(i, confidence.shape[0] - 1)], low, high)
            outs.append(o); fills.append(fm)
        idev = comfy.model_management.intermediate_device()
        return (torch.stack(outs).to(idev), torch.stack(fills).to(idev))


class ConceptMeshHasUsableUVs:
    """True when the mesh's own UVs can carry a texture: present, inside 0..1 (a little spill allowed),
    and not stacked on each other (summed UV area no more than 8 % over the area they cover)."""
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"mesh": ("MESH",)}}
    RETURN_TYPES = ("BOOLEAN",)
    RETURN_NAMES = ("usable",)
    FUNCTION = "run"
    CATEGORY = "concept/3d"

    def run(self, mesh):
        v, f, _, uv, _ = get_mesh_batch_item(mesh, 0)
        if uv is None or f.shape[0] == 0:
            return (False,)
        uv_np = uv.detach().cpu().numpy().astype(np.float64)
        if not np.isfinite(uv_np).all() or uv_np.min() < -0.01 or uv_np.max() > 1.01:
            return (False,)
        fn = f.detach().cpu().numpy().astype(np.int64)
        t = uv_np[fn]
        area = 0.5 * np.abs((t[:, 1, 0] - t[:, 0, 0]) * (t[:, 2, 1] - t[:, 0, 1]) - (t[:, 2, 0] - t[:, 0, 0]) * (t[:, 1, 1] - t[:, 0, 1]))
        total = float(area.sum())
        if total < 0.02:
            return (False,)
        R = 1024
        _, _, cov = _rasterize_uv_barycentric(fn, uv_np.astype(np.float32), R)
        union = float(cov.float().mean().item())
        # thin triangles that miss texel centres make the union a little smaller than the true area
        usable = union > 0.01 and total <= union * 1.08 + 0.01
        print(f"[Concept] UVs: total area {total:.3f}, covered {union:.3f}, usable {usable}")
        return (bool(usable),)


NODE_CLASS_MAPPINGS = {"ConceptFillUnseenTexture": ConceptFillUnseenTexture, "ConceptMeshHasUsableUVs": ConceptMeshHasUsableUVs}
NODE_DISPLAY_NAME_MAPPINGS = {"ConceptFillUnseenTexture": "Fill Unseen Texture (Concept)", "ConceptMeshHasUsableUVs": "Has Usable UVs (Concept)"}
