#!/usr/bin/env python3
"""
build_glb_models.py — Procedural photorealistic glTF 2.0 PBR (.glb) generator for
HK City Monitor's 3D Digital Twin aircraft and Victoria Harbour Star Ferry models.

Generates smooth-shaded, UV-mapped, multi-station lofted meshes with embedded high-resolution
procedural PBR PNG textures (BaseColor + MetallicRoughness):
  - web/public/models/aircraft.glb : Widebody commercial airliner (A350/B777-inspired HK livery)
  - web/public/models/ferry.glb    : Double-ended Hong Kong Star Ferry with timber/emerald hull

Coordinate convention (glTF 2.0 right-handed):
  +Z = forward (nose / bow)
  +Y = up
  +X = starboard (right)
"""

from __future__ import annotations

import io
import json
import math
import struct
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageFilter

OUT_DIR = Path(__file__).resolve().parents[1] / "web" / "public" / "models"


def _norm(v: Tuple[float, float, float]) -> Tuple[float, float, float]:
    l = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
    if l < 1e-12:
        return (0.0, 1.0, 0.0)
    return (v[0] / l, v[1] / l, v[2] / l)


def _sub(a: Tuple[float, float, float], b: Tuple[float, float, float]) -> Tuple[float, float, float]:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _cross(a: Tuple[float, float, float], b: Tuple[float, float, float]) -> Tuple[float, float, float]:
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def _img_to_png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


class PBRPrimitive:
    """Single material-grouped mesh primitive with positions, normals, UVs, and triangle indices."""

    def __init__(self, material_idx: int):
        self.material_idx = material_idx
        self.positions: List[Tuple[float, float, float]] = []
        self.normals: List[Tuple[float, float, float]] = []
        self.uvs: List[Tuple[float, float]] = []
        self.indices: List[int] = []

    def add_flat_tri(
        self,
        a: Tuple[float, float, float],
        b: Tuple[float, float, float],
        c: Tuple[float, float, float],
        uva: Tuple[float, float] = (0.0, 0.0),
        uvb: Tuple[float, float] = (1.0, 0.0),
        uvc: Tuple[float, float] = (1.0, 1.0),
    ) -> None:
        n = _norm(_cross(_sub(b, a), _sub(c, a)))
        base = len(self.positions)
        self.positions.extend([a, b, c])
        self.normals.extend([n, n, n])
        self.uvs.extend([uva, uvb, uvc])
        self.indices.extend([base, base + 1, base + 2])

    def add_flat_quad(
        self,
        a: Tuple[float, float, float],
        b: Tuple[float, float, float],
        c: Tuple[float, float, float],
        d: Tuple[float, float, float],
        uv0: Tuple[float, float] = (0.0, 0.0),
        uv1: Tuple[float, float] = (1.0, 0.0),
        uv2: Tuple[float, float] = (1.0, 1.0),
        uv3: Tuple[float, float] = (0.0, 1.0),
    ) -> None:
        self.add_flat_tri(a, b, c, uv0, uv1, uv2)
        self.add_flat_tri(a, c, d, uv0, uv2, uv3)

    def add_box(
        self,
        cx: float,
        cy: float,
        cz: float,
        sx: float,
        sy: float,
        sz: float,
        uv_box: Tuple[float, float, float, float] = (0.0, 0.0, 1.0, 1.0),
    ) -> None:
        hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
        u0, v0, u1, v1 = uv_box
        v = [
            (cx - hx, cy - hy, cz - hz),
            (cx + hx, cy - hy, cz - hz),
            (cx + hx, cy + hy, cz - hz),
            (cx - hx, cy + hy, cz - hz),
            (cx - hx, cy - hy, cz + hz),
            (cx + hx, cy - hy, cz + hz),
            (cx + hx, cy + hy, cz + hz),
            (cx - hx, cy + hy, cz + hz),
        ]
        # Winding outward for right-handed glTF
        faces = [
            (4, 5, 6, 7),  # +Z front
            (1, 0, 3, 2),  # -Z back
            (5, 1, 2, 6),  # +X right
            (0, 4, 7, 3),  # -X left
            (7, 6, 2, 3),  # +Y top
            (0, 1, 5, 4),  # -Y bottom
        ]
        for i0, i1, i2, i3 in faces:
            self.add_flat_quad(v[i0], v[i1], v[i2], v[i3], (u0, v1), (u1, v1), (u1, v0), (u0, v0))

    def add_smooth_grid(
        self,
        rings: List[List[Tuple[float, float, float]]],
        ring_uvs: List[List[Tuple[float, float]]],
        closed_ring: bool = False,
        flip_winding: bool = False,
    ) -> None:
        """Loft a smooth surface through ordered cross-section rings with area-weighted smooth normals."""
        n_rings = len(rings)
        if n_rings < 2:
            return
        n_pts = len(rings[0])
        base = len(self.positions)
        grid_idx: List[List[int]] = []
        acc_n: List[List[float]] = []

        for r_i, ring in enumerate(rings):
            row: List[int] = []
            for p_i, pt in enumerate(ring):
                row.append(len(self.positions) - base)
                self.positions.append(pt)
                self.uvs.append(ring_uvs[r_i][p_i])
                acc_n.append([0.0, 0.0, 0.0])
            grid_idx.append(row)

        tris: List[Tuple[int, int, int]] = []
        seg_count = n_pts if closed_ring else (n_pts - 1)
        for r_i in range(n_rings - 1):
            for s_i in range(seg_count):
                s_next = (s_i + 1) % n_pts
                a = grid_idx[r_i][s_i]
                b = grid_idx[r_i + 1][s_i]
                c = grid_idx[r_i + 1][s_next]
                d = grid_idx[r_i][s_next]
                if flip_winding:
                    tris.append((a, c, b))
                    tris.append((a, d, c))
                else:
                    tris.append((a, b, c))
                    tris.append((a, c, d))

        for i0, i1, i2 in tris:
            p0 = self.positions[base + i0]
            p1 = self.positions[base + i1]
            p2 = self.positions[base + i2]
            fn = _cross(_sub(p1, p0), _sub(p2, p0))
            for idx in (i0, i1, i2):
                acc_n[idx][0] += fn[0]
                acc_n[idx][1] += fn[1]
                acc_n[idx][2] += fn[2]
            self.indices.extend([base + i0, base + i1, base + i2])

        # Seam normal averaging when first & last ring vertex coincide (closed UV seam)
        if not closed_ring and n_pts >= 3:
            for r_i in range(n_rings):
                i_first = grid_idx[r_i][0]
                i_last = grid_idx[r_i][-1]
                pf = self.positions[base + i_first]
                pl = self.positions[base + i_last]
                if math.dist(pf, pl) < 1e-4:
                    sx = acc_n[i_first][0] + acc_n[i_last][0]
                    sy = acc_n[i_first][1] + acc_n[i_last][1]
                    sz = acc_n[i_first][2] + acc_n[i_last][2]
                    acc_n[i_first] = [sx, sy, sz]
                    acc_n[i_last] = [sx, sy, sz]

        for nvec in acc_n:
            self.normals.append(_norm((nvec[0], nvec[1], nvec[2])))

    def add_cylinder(
        self,
        p0: Tuple[float, float, float],
        p1: Tuple[float, float, float],
        r0: float,
        r1: float,
        segs: int = 20,
        cap0: bool = True,
        cap1: bool = True,
    ) -> None:
        axis = _sub(p1, p0)
        length = math.sqrt(axis[0] ** 2 + axis[1] ** 2 + axis[2] ** 2)
        if length < 1e-6:
            return
        d = (axis[0] / length, axis[1] / length, axis[2] / length)
        ref = (0.0, 1.0, 0.0) if abs(d[1]) < 0.92 else (1.0, 0.0, 0.0)
        u_ax = _norm(_cross(ref, d))
        v_ax = _norm(_cross(d, u_ax))

        ring0: List[Tuple[float, float, float]] = []
        ring1: List[Tuple[float, float, float]] = []
        uv0: List[Tuple[float, float]] = []
        uv1: List[Tuple[float, float]] = []
        for i in range(segs + 1):
            ang = 2.0 * math.pi * (i / segs)
            ca, sa = math.cos(ang), math.sin(ang)
            nx = u_ax[0] * ca + v_ax[0] * sa
            ny = u_ax[1] * ca + v_ax[1] * sa
            nz = u_ax[2] * ca + v_ax[2] * sa
            ring0.append((p0[0] + nx * r0, p0[1] + ny * r0, p0[2] + nz * r0))
            ring1.append((p1[0] + nx * r1, p1[1] + ny * r1, p1[2] + nz * r1))
            uv0.append((i / segs, 0.0))
            uv1.append((i / segs, 1.0))

        self.add_smooth_grid([ring0, ring1], [uv0, uv1], closed_ring=False, flip_winding=False)

        if cap0 and r0 > 1e-5:
            for i in range(segs):
                self.add_flat_tri(p0, ring0[i + 1], ring0[i])
        if cap1 and r1 > 1e-5:
            for i in range(segs):
                self.add_flat_tri(p1, ring1[i], ring1[i + 1])

    def add_torus(
        self,
        center: Tuple[float, float, float],
        axis: Tuple[float, float, float],
        major_r: float,
        minor_r: float,
        major_segs: int = 18,
        minor_segs: int = 10,
    ) -> None:
        d = _norm(axis)
        ref = (0.0, 1.0, 0.0) if abs(d[1]) < 0.9 else (1.0, 0.0, 0.0)
        u_ax = _norm(_cross(ref, d))
        v_ax = _norm(_cross(d, u_ax))
        rings: List[List[Tuple[float, float, float]]] = []
        uvs: List[List[Tuple[float, float]]] = []
        for i in range(major_segs + 1):
            phi = 2.0 * math.pi * (i / major_segs)
            cp, sp = math.cos(phi), math.sin(phi)
            rx = u_ax[0] * cp + v_ax[0] * sp
            ry = u_ax[1] * cp + v_ax[1] * sp
            rz = u_ax[2] * cp + v_ax[2] * sp
            cx = center[0] + rx * major_r
            cy = center[1] + ry * major_r
            cz = center[2] + rz * major_r
            ring: List[Tuple[float, float, float]] = []
            ruv: List[Tuple[float, float]] = []
            for j in range(minor_segs + 1):
                th = 2.0 * math.pi * (j / minor_segs)
                ct, st = math.cos(th), math.sin(th)
                px = cx + (rx * ct + d[0] * st) * minor_r
                py = cy + (ry * ct + d[1] * st) * minor_r
                pz = cz + (rz * ct + d[2] * st) * minor_r
                ring.append((px, py, pz))
                ruv.append((i / major_segs, j / minor_segs))
            rings.append(ring)
            uvs.append(ruv)
        self.add_smooth_grid(rings, uvs, closed_ring=False, flip_winding=False)


class GLBBuilder:
    """Packs multiple PBR materials, embedded PNG textures, and primitives into a valid glTF 2.0 .glb."""

    def __init__(self, name: str):
        self.name = name
        self.materials: List[dict] = []
        self.images_png: List[bytes] = []
        self.textures: List[dict] = []
        self.primitives: Dict[int, PBRPrimitive] = {}

    def add_texture(self, img: Image.Image) -> int:
        img_idx = len(self.images_png)
        self.images_png.append(_img_to_png_bytes(img))
        tex_idx = len(self.textures)
        self.textures.append({"sampler": 0, "source": img_idx})
        return tex_idx

    def add_material(
        self,
        name: str,
        base_color: Tuple[float, float, float, float] = (1.0, 1.0, 1.0, 1.0),
        metallic: float = 0.1,
        roughness: float = 0.5,
        emissive: Optional[Tuple[float, float, float]] = None,
        base_color_tex: Optional[int] = None,
        metallic_roughness_tex: Optional[int] = None,
        double_sided: bool = False,
    ) -> int:
        pbr: dict = {
            "baseColorFactor": list(base_color),
            "metallicFactor": metallic,
            "roughnessFactor": roughness,
        }
        if base_color_tex is not None:
            pbr["baseColorTexture"] = {"index": base_color_tex}
        if metallic_roughness_tex is not None:
            pbr["metallicRoughnessTexture"] = {"index": metallic_roughness_tex}
        mat: dict = {"name": name, "pbrMetallicRoughness": pbr}
        if emissive is not None:
            mat["emissiveFactor"] = list(emissive)
        if double_sided:
            mat["doubleSided"] = True
        idx = len(self.materials)
        self.materials.append(mat)
        self.primitives[idx] = PBRPrimitive(idx)
        return idx

    def prim(self, mat_idx: int) -> PBRPrimitive:
        return self.primitives[mat_idx]

    def to_glb(self) -> bytes:
        bin_blob = bytearray()
        buffer_views: List[dict] = []
        accessors: List[dict] = []
        images_meta: List[dict] = []

        def push_bytes(raw: bytes, target: Optional[int] = None) -> int:
            while len(bin_blob) % 4 != 0:
                bin_blob.append(0)
            offset = len(bin_blob)
            bin_blob.extend(raw)
            bv: dict = {"buffer": 0, "byteOffset": offset, "byteLength": len(raw)}
            if target is not None:
                bv["target"] = target
            idx = len(buffer_views)
            buffer_views.append(bv)
            return idx

        for png in self.images_png:
            bv_idx = push_bytes(png)
            images_meta.append({"bufferView": bv_idx, "mimeType": "image/png"})

        gltf_prims: List[dict] = []
        for mat_idx, prim in self.primitives.items():
            if not prim.indices:
                continue
            pos_raw = bytearray()
            min_p = [1e9, 1e9, 1e9]
            max_p = [-1e9, -1e9, -1e9]
            for x, y, z in prim.positions:
                pos_raw.extend(struct.pack("<fff", x, y, z))
                min_p[0], max_p[0] = min(min_p[0], x), max(max_p[0], x)
                min_p[1], max_p[1] = min(min_p[1], y), max(max_p[1], y)
                min_p[2], max_p[2] = min(min_p[2], z), max(max_p[2], z)

            norm_raw = bytearray()
            for nx, ny, nz in prim.normals:
                norm_raw.extend(struct.pack("<fff", nx, ny, nz))

            uv_raw = bytearray()
            for u, v in prim.uvs:
                uv_raw.extend(struct.pack("<ff", u, v))

            use_u32 = len(prim.positions) > 65535
            idx_raw = bytearray()
            fmt = "<I" if use_u32 else "<H"
            for i in prim.indices:
                idx_raw.extend(struct.pack(fmt, i))

            pos_bv = push_bytes(bytes(pos_raw), 34962)
            norm_bv = push_bytes(bytes(norm_raw), 34962)
            uv_bv = push_bytes(bytes(uv_raw), 34962)
            idx_bv = push_bytes(bytes(idx_raw), 34963)

            pos_acc = len(accessors)
            accessors.append(
                {
                    "bufferView": pos_bv,
                    "componentType": 5126,
                    "count": len(prim.positions),
                    "type": "VEC3",
                    "min": min_p,
                    "max": max_p,
                }
            )
            norm_acc = len(accessors)
            accessors.append(
                {
                    "bufferView": norm_bv,
                    "componentType": 5126,
                    "count": len(prim.normals),
                    "type": "VEC3",
                }
            )
            uv_acc = len(accessors)
            accessors.append(
                {
                    "bufferView": uv_bv,
                    "componentType": 5126,
                    "count": len(prim.uvs),
                    "type": "VEC2",
                }
            )
            idx_acc = len(accessors)
            accessors.append(
                {
                    "bufferView": idx_bv,
                    "componentType": 5125 if use_u32 else 5123,
                    "count": len(prim.indices),
                    "type": "SCALAR",
                }
            )

            gltf_prims.append(
                {
                    "attributes": {
                        "POSITION": pos_acc,
                        "NORMAL": norm_acc,
                        "TEXCOORD_0": uv_acc,
                    },
                    "indices": idx_acc,
                    "material": mat_idx,
                }
            )

        while len(bin_blob) % 4 != 0:
            bin_blob.append(0)

        gltf: dict = {
            "asset": {"version": "2.0", "generator": "HK City Monitor Photorealistic PBR Builder"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [{"name": self.name, "mesh": 0}],
            "meshes": [{"name": self.name, "primitives": gltf_prims}],
            "materials": self.materials,
            "buffers": [{"byteLength": len(bin_blob)}],
            "bufferViews": buffer_views,
            "accessors": accessors,
        }
        if images_meta:
            gltf["images"] = images_meta
            gltf["textures"] = self.textures
            gltf["samplers"] = [
                {
                    "magFilter": 9729,  # LINEAR
                    "minFilter": 9987,  # LINEAR_MIPMAP_LINEAR
                    "wrapS": 10497,     # REPEAT
                    "wrapT": 33071,     # CLAMP_TO_EDGE
                }
            ]

        json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
        while len(json_bytes) % 4 != 0:
            json_bytes += b" "

        total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
        header = struct.pack("<III", 0x46546C67, 2, total_len)
        jchunk = struct.pack("<II", len(json_bytes), 0x4E4F534A) + json_bytes
        bchunk = struct.pack("<II", len(bin_blob), 0x004E4942) + bytes(bin_blob)
        return header + jchunk + bchunk


# =============================================================================
# 1. PHOTOREALISTIC WIDEBODY COMMERCIAL AIRLINER (aircraft.glb)
# =============================================================================

def _make_aircraft_fuselage_textures() -> Tuple[Image.Image, Image.Image]:
    """
    Create 1024x512 BaseColor + MetallicRoughness PBR textures for the widebody fuselage.
    u in [0, 1] maps from tail (-Z) to nose (+Z).
    v in [0, 1] maps around circumference:
      v = 0.00 -> top crown (+Y)
      v = 0.25 -> starboard (+X)
      v = 0.50 -> belly (-Y)
      v = 0.75 -> port (-X)
      v = 1.00 -> top crown (+Y)
    """
    W, H = 1024, 512
    bc = Image.new("RGB", (W, H), (242, 245, 248))
    # glTF MetallicRoughness: G = roughness (0..255), B = metallic (0..255)
    mr = Image.new("RGB", (W, H), (0, 62, 28))  # glossy clearcoat composite paint

    d_bc = ImageDraw.Draw(bc)
    d_mr = ImageDraw.Draw(mr)

    # Metallic cool-grey lower belly fairing (v around 0.36..0.64)
    belly_top = int(H * 0.355)
    belly_bot = int(H * 0.645)
    d_bc.rectangle([0, belly_top, W, belly_bot], fill=(198, 206, 214))
    d_mr.rectangle([0, belly_top, W, belly_bot], fill=(0, 82, 115))

    # Subtle fuselage vertical shading gradient for realism
    for y in range(H):
        v = y / H
        # Slight sun-warmed crown, cool belly shadow
        if 0.34 <= v <= 0.66:
            depth = 1.0 - abs(v - 0.50) / 0.16
            shade = int(196 - depth * 18)
            d_bc.line([(0, y), (W, y)], fill=(shade, shade + 6, shade + 12))

    # Iconic HK emerald-teal lower cheatline & swept tail fairing
    emerald = (0, 102, 98)
    gold_pin = (196, 174, 122)
    for band_y in (belly_top - 6, belly_bot + 1):
        d_bc.rectangle([0, band_y, W, band_y + 5], fill=emerald)
    for pin_y in (belly_top - 9, belly_bot + 7):
        d_bc.rectangle([0, pin_y, W, pin_y + 2], fill=gold_pin)

    # Rear emerald-teal tail sweep (u < 0.22)
    for x in range(int(W * 0.23)):
        t = x / (W * 0.23)
        # Sweep rises towards top at the tail
        y_hi_s = int(H * (0.04 + t * 0.31))
        y_hi_p = int(H * (0.96 - t * 0.31))
        d_bc.line([(x, y_hi_s), (x, belly_top)], fill=emerald)
        d_bc.line([(x, belly_bot), (x, y_hi_p)], fill=emerald)
        d_mr.line([(x, y_hi_s), (x, belly_top)], fill=(0, 52, 85))
        d_mr.line([(x, belly_bot), (x, y_hi_p)], fill=(0, 52, 85))

    # Subtle fuselage skin panel rings & longitudinal stringer seams
    for x in range(40, W - 40, 28):
        d_bc.line([(x, 0), (x, H)], fill=(222, 228, 234), width=1)
    for y_frac in (0.14, 0.28, 0.72, 0.86):
        yy = int(H * y_frac)
        d_bc.line([(40, yy), (W - 40, yy)], fill=(224, 230, 236), width=1)

    # Radome nose cap seam (u ~ 0.945)
    rad_x = int(W * 0.945)
    d_bc.line([(rad_x, 0), (rad_x, H)], fill=(176, 184, 192), width=2)
    d_mr.rectangle([rad_x, 0, W, H], fill=(0, 72, 10))  # composite radome non-metallic

    # Passenger doors (4 pairs along port & starboard)
    door_us = (0.21, 0.44, 0.67, 0.855)
    for u in door_us:
        dx = int(W * u)
        for side_v in (0.245, 0.755):
            dy = int(H * side_v)
            d_bc.rounded_rectangle([dx - 8, dy - 16, dx + 8, dy + 16], radius=3, outline=(120, 130, 140), width=2)
            # Small door peep window
            d_bc.rounded_rectangle([dx - 3, dy - 9, dx + 3, dy - 2], radius=1, fill=(18, 28, 42))
            d_mr.rounded_rectangle([dx - 3, dy - 9, dx + 3, dy - 2], radius=1, fill=(0, 18, 200))

    # Crisp oval passenger cabin windows (port & starboard rows)
    win_ranges = [(0.24, 0.415), (0.465, 0.645), (0.695, 0.835)]
    for u0, u1 in win_ranges:
        u = u0
        idx = 0
        while u <= u1:
            wx = int(W * u)
            for side_v in (0.235, 0.765):
                wy = int(H * side_v)
                # Subtle metallic bezel
                d_bc.rounded_rectangle([wx - 4, wy - 6, wx + 4, wy + 6], radius=3, fill=(170, 180, 190))
                # Deep tinted glass with subtle warm interior / sky reflection gradient
                is_lit = (idx % 5 == 0) or (idx % 7 == 2)
                glass_top = (22, 34, 48)
                glass_bot = (68, 86, 102) if not is_lit else (142, 134, 112)
                d_bc.rounded_rectangle([wx - 3, wy - 5, wx + 3, wy + 5], radius=2, fill=glass_top)
                d_bc.rectangle([wx - 2, wy, wx + 2, wy + 4], fill=glass_bot)
                # Smooth reflective glass in MR map
                d_mr.rounded_rectangle([wx - 3, wy - 5, wx + 3, wy + 5], radius=2, fill=(0, 16, 210))
            u += 0.0115
            idx += 1

    # Modern A350-style black cockpit bandit mask + 6 angled smoked windscreen panes (u ~ 0.89..0.935)
    c_x0, c_x1 = int(W * 0.892), int(W * 0.934)
    # Wraps across upper-front crown (v near 0.0..0.19 and 0.81..1.0)
    for y0, y1 in ((0, int(H * 0.195)), (int(H * 0.805), H)):
        d_bc.rounded_rectangle([c_x0, y0 - 6, c_x1, y1 + 6], radius=8, fill=(16, 22, 30))
        d_mr.rounded_rectangle([c_x0, y0 - 6, c_x1, y1 + 6], radius=8, fill=(0, 20, 190))
    # Specular cyan-silver glass pane reflections inside cockpit mask
    for y0, y1 in ((int(H * 0.015), int(H * 0.075)), (int(H * 0.095), int(H * 0.17)),
                   (int(H * 0.83), int(H * 0.905)), (int(H * 0.925), int(H * 0.985))):
        d_bc.rounded_rectangle([c_x0 + 4, y0, c_x1 - 4, y1], radius=4, fill=(32, 54, 76))
        d_bc.line([(c_x0 + 6, y0 + 2), (c_x1 - 6, y0 + 2)], fill=(125, 168, 204), width=2)

    # Airline wordmark accent stripe (minimal geometric emerald bar along forward upper fuselage)
    for side_v in (0.175, 0.825):
        wy = int(H * side_v)
        d_bc.rectangle([int(W * 0.68), wy - 4, int(W * 0.82), wy + 4], fill=emerald)
        d_bc.rectangle([int(W * 0.825), wy - 4, int(W * 0.84), wy + 4], fill=gold_pin)

    bc = bc.filter(ImageFilter.SMOOTH)
    return bc, mr


def _make_aircraft_wing_textures() -> Tuple[Image.Image, Image.Image]:
    """512x512 brushed aerospace aluminium-composite wing skin with slats, flaps, and panel lines."""
    W, H = 512, 512
    bc = Image.new("RGB", (W, H), (222, 228, 234))
    mr = Image.new("RGB", (W, H), (0, 88, 125))
    d_bc = ImageDraw.Draw(bc)
    d_mr = ImageDraw.Draw(mr)

    # Leading-edge brushed titanium anti-ice slat strip (v < 0.13)
    d_bc.rectangle([0, 0, W, int(H * 0.13)], fill=(196, 204, 212))
    d_mr.rectangle([0, 0, W, int(H * 0.13)], fill=(0, 38, 225))
    d_bc.line([(0, int(H * 0.13)), (W, int(H * 0.13))], fill=(140, 148, 158), width=2)

    # Center wingbox darker grey composite inspection zone
    d_bc.rectangle([int(W * 0.05), int(H * 0.24), int(W * 0.82), int(H * 0.68)], fill=(208, 215, 222))

    # Flap & aileron hinge lines (v ~ 0.72)
    d_bc.line([(0, int(H * 0.72)), (W, int(H * 0.72))], fill=(125, 134, 145), width=3)
    for x in range(32, W, 48):
        d_bc.line([(x, int(H * 0.13)), (x, H)], fill=(182, 190, 198), width=1)

    # Subtle red no-step outline markings
    d_bc.rectangle([int(W * 0.08), int(H * 0.30), int(W * 0.72), int(H * 0.64)], outline=(186, 86, 86), width=2)

    # Emerald-teal sharklet tip paint (u > 0.88)
    d_bc.rectangle([int(W * 0.88), 0, W, H], fill=(0, 102, 98))
    d_mr.rectangle([int(W * 0.88), 0, W, H], fill=(0, 52, 85))
    return bc, mr


def _make_aircraft_tail_textures() -> Tuple[Image.Image, Image.Image]:
    """512x512 HK emerald-teal metallic tailfin with brushstroke wing accent & rudder seam."""
    W, H = 512, 512
    bc = Image.new("RGB", (W, H), (0, 98, 94))
    mr = Image.new("RGB", (W, H), (0, 56, 95))
    d_bc = ImageDraw.Draw(bc)
    d_mr = ImageDraw.Draw(mr)

    # Brushed titanium leading edge (v < 0.08)
    d_bc.rectangle([0, 0, W, int(H * 0.08)], fill=(204, 212, 220))
    d_mr.rectangle([0, 0, W, int(H * 0.08)], fill=(0, 36, 225))

    # Sweeping white brushstroke arc across tailfin
    d_bc.polygon(
        [
            (int(W * 0.14), int(H * 0.78)),
            (int(W * 0.42), int(H * 0.24)),
            (int(W * 0.82), int(H * 0.14)),
            (int(W * 0.56), int(H * 0.36)),
            (int(W * 0.34), int(H * 0.72)),
        ],
        fill=(244, 248, 250),
    )
    d_bc.polygon(
        [
            (int(W * 0.36), int(H * 0.68)),
            (int(W * 0.62), int(H * 0.36)),
            (int(W * 0.88), int(H * 0.28)),
            (int(W * 0.68), int(H * 0.48)),
            (int(W * 0.48), int(H * 0.72)),
        ],
        fill=(196, 174, 122),
    )

    # Rudder hinge seam (v ~ 0.68)
    d_bc.line([(0, int(H * 0.68)), (W, int(H * 0.68))], fill=(0, 62, 60), width=3)
    return bc, mr


def _naca_airfoil_ring(
    x: float,
    y_center: float,
    z_le: float,
    chord: float,
    thickness: float,
    n_pts: int = 16,
    twist_deg: float = 0.0,
) -> List[Tuple[float, float, float]]:
    """Generate a closed 3D supercritical airfoil cross-section ring in the Y-Z plane at span X."""
    pts: List[Tuple[float, float, float]] = []
    tw = math.radians(twist_deg)
    ct, st = math.cos(tw), math.sin(tw)
    # Parameterize around airfoil: leading edge (0) -> upper -> trailing edge (1) -> lower -> leading edge (0)
    for i in range(n_pts + 1):
        frac = i / n_pts
        ang = frac * 2.0 * math.pi
        xc = 0.5 * (1.0 - math.cos(ang))  # 0 at LE, 1 at TE
        upper = frac <= 0.5
        # NACA 4-digit thickness distribution
        yt = 5.0 * thickness * (
            0.2969 * math.sqrt(max(0.0, xc))
            - 0.1260 * xc
            - 0.3516 * xc * xc
            + 0.2843 * xc ** 3
            - 0.1015 * xc ** 4
        )
        camber = 0.022 * chord * math.sin(math.pi * xc)
        dy_local = camber + (yt if upper else -yt * 0.85)
        dz_local = -xc * chord  # LE is at z_le, TE extends towards -Z
        # Apply twist around quarter-chord
        dz_c = dz_local + 0.25 * chord
        dz_rot = dz_c * ct - dy_local * st - 0.25 * chord
        dy_rot = dz_c * st + dy_local * ct
        pts.append((x, y_center + dy_rot, z_le + dz_rot))
    return pts


def build_aircraft_glb() -> bytes:
    gb = GLBBuilder("HK_Widebody_Airliner")

    fuse_bc, fuse_mr = _make_aircraft_fuselage_textures()
    wing_bc, wing_mr = _make_aircraft_wing_textures()
    tail_bc, tail_mr = _make_aircraft_tail_textures()

    m_fuse = gb.add_material(
        "fuselage_pbr",
        metallic=1.0,
        roughness=1.0,
        base_color_tex=gb.add_texture(fuse_bc),
        metallic_roughness_tex=gb.add_texture(fuse_mr),
    )
    m_wing = gb.add_material(
        "wing_pbr",
        metallic=1.0,
        roughness=1.0,
        base_color_tex=gb.add_texture(wing_bc),
        metallic_roughness_tex=gb.add_texture(wing_mr),
    )
    m_tail = gb.add_material(
        "tail_pbr",
        metallic=1.0,
        roughness=1.0,
        base_color_tex=gb.add_texture(tail_bc),
        metallic_roughness_tex=gb.add_texture(tail_mr),
    )
    m_cowl = gb.add_material("engine_cowl", (0.94, 0.96, 0.98, 1.0), metallic=0.22, roughness=0.22)
    m_titanium = gb.add_material("brushed_titanium", (0.76, 0.80, 0.84, 1.0), metallic=0.92, roughness=0.18)
    m_dark_metal = gb.add_material("turbofan_core", (0.12, 0.14, 0.17, 1.0), metallic=0.82, roughness=0.35)
    m_fan_blade = gb.add_material("fan_blade", (0.34, 0.38, 0.43, 1.0), metallic=0.88, roughness=0.26, double_sided=True)
    m_pylon = gb.add_material("engine_pylon", (0.78, 0.82, 0.86, 1.0), metallic=0.45, roughness=0.35)
    m_nav_red = gb.add_material("nav_red", (1.0, 0.15, 0.18, 1.0), metallic=0.1, roughness=0.2, emissive=(0.95, 0.1, 0.1))
    m_nav_green = gb.add_material("nav_green", (0.12, 0.98, 0.42, 1.0), metallic=0.1, roughness=0.2, emissive=(0.1, 0.9, 0.35))
    m_strobe = gb.add_material("strobe_white", (1.0, 1.0, 1.0, 1.0), metallic=0.0, roughness=0.1, emissive=(0.95, 0.98, 1.0))

    # --- 1. Sculpted 40-station Double-Bubble Oval Fuselage (length 66 m: z in [-33, +33]) ---
    # Stations: (z, rx, ry, y_center)
    z_min, z_max = -33.0, 33.0
    stations: List[Tuple[float, float, float, float]] = [
        (-33.0, 0.14, 0.14, 1.55),  # APU exhaust tip
        (-32.2, 0.48, 0.52, 1.48),
        (-30.5, 0.95, 1.05, 1.32),
        (-28.0, 1.52, 1.68, 1.08),
        (-25.0, 2.08, 2.25, 0.80),
        (-22.0, 2.52, 2.68, 0.52),
        (-19.0, 2.82, 2.94, 0.26),
        (-16.0, 2.96, 3.06, 0.08),
        (-12.0, 3.00, 3.12, 0.00),
        (-6.0,  3.00, 3.12, 0.00),
        (0.0,   3.00, 3.12, 0.00),
        (6.0,   3.00, 3.12, 0.00),
        (12.0,  3.00, 3.12, 0.00),
        (18.0,  3.00, 3.12, 0.00),
        (22.0,  2.96, 3.06, -0.02),
        (24.5,  2.82, 2.90, -0.08),
        (26.5,  2.55, 2.58, -0.22),  # Cockpit brow transition
        (28.2,  2.18, 2.15, -0.44),
        (29.8,  1.72, 1.66, -0.68),
        (31.2,  1.16, 1.12, -0.88),
        (32.2,  0.64, 0.62, -1.00),
        (32.8,  0.24, 0.24, -1.06),
        (33.0,  0.03, 0.03, -1.08),  # Radome tip
    ]
    n_rad = 36
    fuse_rings: List[List[Tuple[float, float, float]]] = []
    fuse_uvs: List[List[Tuple[float, float]]] = []
    for z, rx, ry, yc in stations:
        u = (z - z_min) / (z_max - z_min)
        ring: List[Tuple[float, float, float]] = []
        ruv: List[Tuple[float, float]] = []
        for j in range(n_rad + 1):
            v = j / n_rad
            ang = v * 2.0 * math.pi  # 0 = +Y top, pi/2 = +X starboard, pi = -Y belly, 3pi/2 = -X port
            px = math.sin(ang) * rx
            py = yc + math.cos(ang) * ry
            ring.append((px, py, z))
            ruv.append((u, v))
        fuse_rings.append(ring)
        fuse_uvs.append(ruv)
    gb.prim(m_fuse).add_smooth_grid(fuse_rings, fuse_uvs, closed_ring=False, flip_winding=False)

    # Metallic APU exhaust cone at tail tip
    gb.prim(m_titanium).add_cylinder((0.0, 1.55, -32.4), (0.0, 1.58, -33.4), 0.34, 0.20, 16, cap0=False, cap1=False)
    gb.prim(m_dark_metal).add_cylinder((0.0, 1.58, -33.35), (0.0, 1.58, -33.45), 0.19, 0.16, 12, cap0=False, cap1=True)

    # Belly wing-root Karman fairing
    karman_stations = [
        (-9.5, 1.8, 0.55, -2.65),
        (-5.0, 3.2, 1.05, -2.45),
        (0.5,  3.45, 1.15, -2.42),
        (6.0,  3.1, 0.98, -2.48),
        (10.5, 1.6, 0.45, -2.72),
    ]
    k_rings, k_uvs = [], []
    for idx, (z, rx, ry, yc) in enumerate(karman_stations):
        ring, ruv = [], []
        for j in range(17):
            th = (j / 16) * 2.0 * math.pi
            ring.append((math.sin(th) * rx, yc + math.cos(th) * ry, z))
            ruv.append((idx / 4, j / 16))
        k_rings.append(ring)
        k_uvs.append(ruv)
    gb.prim(m_wing).add_smooth_grid(k_rings, k_uvs, closed_ring=False)

    # Dorsal Satcom radome hump + VHF blade antennas
    gb.prim(m_cowl).add_cylinder((0.0, 3.12, -8.5), (0.0, 3.12, -4.5), 0.55, 0.55, 14)
    gb.prim(m_cowl).add_cylinder((0.0, 3.12, -4.5), (0.0, 3.05, -2.8), 0.55, 0.05, 14)
    gb.prim(m_cowl).add_cylinder((0.0, 3.12, -8.5), (0.0, 3.05, -10.2), 0.55, 0.05, 14)
    gb.prim(m_titanium).add_box(0.0, 3.45, 11.5, 0.10, 0.72, 1.1)
    gb.prim(m_titanium).add_box(0.0, -3.40, 14.0, 0.10, 0.55, 0.85)

    # --- 2. Swept Supercritical Airfoil Main Wings + Blended Sharklet Winglets ---
    # Spanwise stations for starboard wing (+X); mirrored for port wing (-X)
    # (x, y_center, z_le, chord, thickness, twist_deg, u_span)
    wing_stations = [
        (2.3,  -1.45, 9.2,  12.6, 1.48,  1.5, 0.00),
        (5.5,  -1.15, 7.6,  10.8, 1.24,  1.0, 0.12),
        (10.5, -0.58, 4.4,   8.3, 0.92,  0.4, 0.30),
        (17.5,  0.15, -0.2,  6.0, 0.64, -0.4, 0.54),
        (24.5,  0.88, -4.9,  4.1, 0.42, -1.2, 0.76),
        (30.2,  1.48, -8.8,  2.7, 0.28, -2.0, 0.89),
        # Blended upward-curved A350 Sharklet winglet
        (31.4,  2.15, -9.8,  2.2, 0.22, -2.0, 0.93),
        (32.2,  3.45, -11.0, 1.65, 0.16, -2.0, 0.97),
        (32.6,  4.95, -12.1, 1.05, 0.10, -2.0, 1.00),
    ]
    n_af = 18
    for side in (1.0, -1.0):
        w_rings: List[List[Tuple[float, float, float]]] = []
        w_uvs: List[List[Tuple[float, float]]] = []
        for x, yc, zle, chord, thick, twist, u_span in wing_stations:
            ring = _naca_airfoil_ring(side * x, yc, zle, chord, thick, n_af, twist)
            ruv = [(u_span, abs(1.0 - 2.0 * (i / n_af))) for i in range(n_af + 1)]
            w_rings.append(ring)
            w_uvs.append(ruv)
        gb.prim(m_wing).add_smooth_grid(w_rings, w_uvs, closed_ring=False, flip_winding=(side < 0))

        # 4 Aerodynamic Flap-Track Fairings (canoes) under each wing
        for fx, fy, fz, flen in [
            (7.4,  -1.45, -1.6, 3.6),
            (13.2, -0.78, -4.8, 3.1),
            (18.8, -0.15, -7.8, 2.5),
            (24.0,  0.45, -10.5, 2.0),
        ]:
            gb.prim(m_cowl).add_cylinder((side * fx, fy, fz - flen * 0.5), (side * fx, fy, fz + flen * 0.5), 0.14, 0.28, 10)
            gb.prim(m_cowl).add_cylinder((side * fx, fy, fz + flen * 0.5), (side * fx, fy, fz + flen * 0.8), 0.28, 0.04, 10)

        # Navigation LED pods at wingtip base
        nav_m = m_nav_green if side > 0 else m_nav_red
        gb.prim(nav_m).add_box(side * 31.0, 1.85, -9.2, 0.35, 0.30, 0.65)
        gb.prim(m_strobe).add_box(side * 31.2, 1.92, -10.2, 0.25, 0.22, 0.35)

    # --- 3. Twin High-Bypass Turbofan Engines (Rolls-Royce Trent XWB inspired) ---
    for side in (1.0, -1.0):
        ex = side * 9.8
        ey = -2.25
        ez_front = 7.4
        # Sculpted aerodynamic nacelle barrel (external + internal inlet lip)
        cowl_profile = [
            # (z_offset, radius) from exhaust rear -> max barrel -> lip -> recessed inner intake
            (-4.2, 1.48),
            (-3.2, 1.72),
            (-1.5, 1.94),
            (0.0,  1.98),
            (1.1,  1.92),
            (1.55, 1.78),
        ]
        c_rings, c_uvs = [], []
        for idx, (dz, r) in enumerate(cowl_profile):
            ring, ruv = [], []
            for j in range(29):
                ang = (j / 28) * 2.0 * math.pi
                ring.append((ex + math.sin(ang) * r, ey + math.cos(ang) * r, ez_front + dz))
                ruv.append((idx / (len(cowl_profile) - 1), j / 28))
            c_rings.append(ring)
            c_uvs.append(ruv)
        gb.prim(m_cowl).add_smooth_grid(c_rings, c_uvs, closed_ring=False)

        # Brushed titanium intake lip ring
        lip_profile = [
            (1.50, 1.80),
            (1.85, 1.68),
            (2.02, 1.54),
            (1.92, 1.42),
            (1.35, 1.44),
        ]
        l_rings, l_uvs = [], []
        for idx, (dz, r) in enumerate(lip_profile):
            ring, ruv = [], []
            for j in range(29):
                ang = (j / 28) * 2.0 * math.pi
                ring.append((ex + math.sin(ang) * r, ey + math.cos(ang) * r, ez_front + dz))
                ruv.append((idx / (len(lip_profile) - 1), j / 28))
            l_rings.append(ring)
            l_uvs.append(ruv)
        gb.prim(m_titanium).add_smooth_grid(l_rings, l_uvs, closed_ring=False)

        # Dark intake shroud & fan backing disk
        gb.prim(m_dark_metal).add_cylinder((ex, ey, ez_front + 0.5), (ex, ey, ez_front + 1.38), 1.43, 1.43, 24, cap0=True, cap1=False)
        # Central spinner cone
        gb.prim(m_dark_metal).add_cylinder((ex, ey, ez_front + 0.8), (ex, ey, ez_front + 1.72), 0.44, 0.04, 16)
        # 20 twisted metallic turbofan blades
        for b_i in range(20):
            ang = (b_i / 20.0) * 2.0 * math.pi
            ang2 = ang + 0.14
            r_in, r_out = 0.40, 1.40
            z_b = ez_front + 1.15
            p0 = (ex + math.sin(ang) * r_in, ey + math.cos(ang) * r_in, z_b + 0.06)
            p1 = (ex + math.sin(ang) * r_out, ey + math.cos(ang) * r_out, z_b + 0.14)
            p2 = (ex + math.sin(ang2) * r_out, ey + math.cos(ang2) * r_out, z_b - 0.12)
            p3 = (ex + math.sin(ang2) * r_in, ey + math.cos(ang2) * r_in, z_b - 0.06)
            gb.prim(m_fan_blade).add_flat_quad(p0, p1, p2, p3)

        # Stepped titanium hot-core exhaust nozzle + plug
        gb.prim(m_titanium).add_cylinder((ex, ey, ez_front - 5.4), (ex, ey, ez_front - 4.15), 1.02, 1.38, 22, cap0=False, cap1=False)
        gb.prim(m_dark_metal).add_cylinder((ex, ey, ez_front - 6.35), (ex, ey, ez_front - 5.15), 0.12, 0.62, 16)

        # Swept aerodynamic engine pylon joining nacelle to wing
        py_rings = [
            [(ex - 0.34, ey + 1.65, ez_front - 3.6), (ex + 0.34, ey + 1.65, ez_front - 3.6),
             (ex + 0.30, ey + 1.65, ez_front + 0.9), (ex - 0.30, ey + 1.65, ez_front + 0.9),
             (ex - 0.34, ey + 1.65, ez_front - 3.6)],
            [(ex - 0.28, ey + 3.05, ez_front - 4.8), (ex + 0.28, ey + 3.05, ez_front - 4.8),
             (ex + 0.22, ey + 3.05, ez_front - 0.4), (ex - 0.22, ey + 3.05, ez_front - 0.4),
             (ex - 0.28, ey + 3.05, ez_front - 4.8)],
        ]
        py_uvs = [[(0.0, i / 4) for i in range(5)], [(1.0, i / 4) for i in range(5)]]
        gb.prim(m_pylon).add_smooth_grid(py_rings, py_uvs, closed_ring=False)

    # --- 4. Swept Airfoil Vertical Tailfin (with HK Emerald-Teal Brushstroke Livery) ---
    # Lofted along +Y from dorsal root (y = 2.0) to fin tip (y = 14.4)
    vfin_stations = [
        (2.0,  -19.2, 11.4, 1.05, 0.00),
        (4.8,  -22.0,  9.2, 0.85, 0.24),
        (8.2,  -25.2,  6.8, 0.62, 0.52),
        (11.6, -28.4,  4.7, 0.42, 0.80),
        (14.4, -30.8,  3.1, 0.24, 1.00),
    ]
    vf_rings: List[List[Tuple[float, float, float]]] = []
    vf_uvs: List[List[Tuple[float, float]]] = []
    for y_h, z_le, chord, thick, u_h in vfin_stations:
        ring: List[Tuple[float, float, float]] = []
        ruv: List[Tuple[float, float]] = []
        for i in range(15):
            frac = i / 14
            ang = frac * 2.0 * math.pi
            xc = 0.5 * (1.0 - math.cos(ang))
            right = frac <= 0.5
            xt = 5.0 * thick * (0.2969 * math.sqrt(max(0.0, xc)) - 0.1260 * xc - 0.3516 * xc * xc + 0.2843 * xc ** 3 - 0.1015 * xc ** 4)
            px = xt if right else -xt
            pz = z_le - xc * chord
            ring.append((px, y_h, pz))
            ruv.append((u_h, xc))
        vf_rings.append(ring)
        vf_uvs.append(ruv)
    gb.prim(m_tail).add_smooth_grid(vf_rings, vf_uvs, closed_ring=False, flip_winding=True)
    # Tail white strobe light
    gb.prim(m_strobe).add_box(0.0, 1.85, -33.2, 0.28, 0.28, 0.32)

    # --- 5. Swept Airfoil Horizontal Stabilizers ---
    htail_stations = [
        (1.0,  1.25, -24.0, 5.4, 0.52, 0.0, 0.0),
        (5.2,  1.62, -26.8, 3.8, 0.36, 0.0, 0.45),
        (10.6, 2.15, -30.5, 2.1, 0.20, 0.0, 0.90),
    ]
    for side in (1.0, -1.0):
        h_rings, h_uvs = [], []
        for x, yc, zle, chord, thick, twist, u_s in htail_stations:
            ring = _naca_airfoil_ring(side * x, yc, zle, chord, thick, 14, twist)
            ruv = [(u_s, abs(1.0 - 2.0 * (i / 14))) for i in range(15)]
            h_rings.append(ring)
            h_uvs.append(ruv)
        gb.prim(m_wing).add_smooth_grid(h_rings, h_uvs, closed_ring=False, flip_winding=(side < 0))

    return gb.to_glb()


# =============================================================================
# 2. PHOTOREALISTIC ICONIC HONG KONG STAR FERRY (ferry.glb)
# =============================================================================

def _make_ferry_hull_textures() -> Tuple[Image.Image, Image.Image]:
    """1024x512 riveted Victoria Harbour emerald steel hull + anti-fouling red waterline + white trim + portholes."""
    W, H = 1024, 512
    # v = 0 -> keel bottom, v = 1 -> gunwale top
    bc = Image.new("RGB", (W, H), (14, 84, 62))  # Star Ferry heritage deep emerald green
    mr = Image.new("RGB", (W, H), (0, 118, 72))  # semi-gloss marine enamel over steel
    d_bc = ImageDraw.Draw(bc)
    d_mr = ImageDraw.Draw(mr)

    # Anti-fouling red-oxide lower hull (v < 0.36)
    y_boot = int(H * 0.36)
    d_bc.rectangle([0, 0, W, y_boot], fill=(116, 30, 28))
    d_mr.rectangle([0, 0, W, y_boot], fill=(0, 165, 25))

    # Crisp white waterline stripe
    d_bc.rectangle([0, y_boot, W, y_boot + 18], fill=(240, 242, 236))
    # Heritage emerald freeboard (y_boot+18 .. H*0.80)
    y_cream = int(H * 0.80)
    d_bc.rectangle([0, y_boot + 18, W, y_cream], fill=(12, 82, 60))
    # Welded hull steel plate seams & subtle marine salt weathering
    for x in range(32, W, 64):
        d_bc.line([(x, y_boot + 18), (x, y_cream)], fill=(9, 64, 46), width=2)
    for y in (int(H * 0.52), int(H * 0.66)):
        d_bc.line([(0, y), (W, y)], fill=(9, 66, 48), width=2)

    # Classic ivory-cream upper gunwale bulwark band (H*0.80 .. H)
    d_bc.rectangle([0, y_cream, W, H], fill=(238, 234, 218))
    d_bc.rectangle([0, y_cream - 8, W, y_cream], fill=(192, 162, 82))  # brass/gold pinstripe

    # Brass circular portholes along mid-hull
    py = int(H * 0.60)
    for u_frac in (0.18, 0.28, 0.38, 0.50, 0.62, 0.72, 0.82):
        px = int(W * u_frac)
        d_bc.ellipse([px - 12, py - 12, px + 12, py + 12], fill=(186, 152, 74))
        d_bc.ellipse([px - 8, py - 8, px + 8, py + 8], fill=(18, 30, 38))
        d_mr.ellipse([px - 12, py - 12, px + 12, py + 12], fill=(0, 50, 220))
        d_mr.ellipse([px - 8, py - 8, px + 8, py + 8], fill=(0, 18, 180))

    return bc, mr


def _make_ferry_cabin_textures() -> Tuple[Image.Image, Image.Image]:
    """1024x256 Star Ferry cream-white upper/lower saloon facade with green-framed panoramic windows & warm cabin glow."""
    W, H = 1024, 256
    bc = Image.new("RGB", (W, H), (242, 239, 228))
    mr = Image.new("RGB", (W, H), (0, 110, 24))
    d_bc = ImageDraw.Draw(bc)
    d_mr = ImageDraw.Draw(mr)

    # Bottom emerald skirting & top green cornice fascia
    d_bc.rectangle([0, 0, W, 32], fill=(14, 86, 62))
    d_bc.rectangle([0, 32, W, 38], fill=(198, 168, 86))
    d_bc.rectangle([0, H - 52, W, H], fill=(14, 86, 62))
    d_bc.rectangle([0, H - 56, W, H - 52], fill=(198, 168, 86))

    # 12 panoramic wooden-mullion saloon windows with dark reflective harbour glass & warm interior benches
    n_win = 12
    pad = 22
    step = (W - pad * 2) / n_win
    for i in range(n_win):
        x0 = int(pad + i * step + 5)
        x1 = int(pad + (i + 1) * step - 5)
        y0, y1 = 48, H - 72
        # Dark teak window sash frame
        d_bc.rounded_rectangle([x0 - 3, y0 - 3, x1 + 3, y1 + 3], radius=5, fill=(78, 52, 30))
        # Glass pane: dark cool sky reflection on top, warm interior deck light below
        d_bc.rectangle([x0, y0, x1, y1], fill=(20, 38, 46))
        d_bc.rectangle([x0 + 2, y0 + 4, x1 - 2, y0 + 36], fill=(56, 92, 108))
        d_bc.rectangle([x0 + 2, y1 - 36, x1 - 2, y1 - 4], fill=(112, 92, 62))
        # Central horizontal sash bar
        ym = (y0 + y1) // 2
        d_bc.rectangle([x0, ym - 2, x1, ym + 2], fill=(92, 62, 36))
        # Glossy reflective glass roughness/metallic
        d_mr.rectangle([x0, y0, x1, y1], fill=(0, 18, 195))

    return bc, mr


def _make_teak_deck_textures() -> Tuple[Image.Image, Image.Image]:
    """512x512 weathered marine teak wood plank decking with black caulk seams."""
    W, H = 512, 512
    bc = Image.new("RGB", (W, H), (148, 108, 68))
    mr = Image.new("RGB", (W, H), (0, 178, 8))
    d_bc = ImageDraw.Draw(bc)

    plank_w = 16
    for i, x in enumerate(range(0, W, plank_w)):
        # Natural plank tone variation
        delta = ((i * 37) % 21) - 10
        col = (max(90, 148 + delta), max(65, 108 + delta), max(40, 68 + delta // 2))
        d_bc.rectangle([x, 0, x + plank_w - 2, H], fill=col)
        # Black marine caulk line
        d_bc.rectangle([x + plank_w - 2, 0, x + plank_w, H], fill=(42, 32, 24))
        # Butt joints
        butt_y = (i * 113) % H
        d_bc.line([(x, butt_y), (x + plank_w, butt_y)], fill=(48, 36, 26), width=2)
    return bc, mr


def build_ferry_glb() -> bytes:
    gb = GLBBuilder("HK_Star_Ferry")

    hull_bc, hull_mr = _make_ferry_hull_textures()
    cab_bc, cab_mr = _make_ferry_cabin_textures()
    teak_bc, teak_mr = _make_teak_deck_textures()

    m_hull = gb.add_material(
        "star_ferry_hull",
        metallic=1.0,
        roughness=1.0,
        base_color_tex=gb.add_texture(hull_bc),
        metallic_roughness_tex=gb.add_texture(hull_mr),
    )
    m_cabin = gb.add_material(
        "star_ferry_cabin",
        metallic=1.0,
        roughness=1.0,
        base_color_tex=gb.add_texture(cab_bc),
        metallic_roughness_tex=gb.add_texture(cab_mr),
    )
    m_teak = gb.add_material(
        "teak_deck",
        metallic=1.0,
        roughness=1.0,
        base_color_tex=gb.add_texture(teak_bc),
        metallic_roughness_tex=gb.add_texture(teak_mr),
    )
    m_cream = gb.add_material("heritage_cream", (0.94, 0.93, 0.88, 1.0), metallic=0.08, roughness=0.42)
    m_emerald = gb.add_material("heritage_emerald", (0.05, 0.34, 0.25, 1.0), metallic=0.18, roughness=0.34)
    m_rubber = gb.add_material("rubber_fender", (0.08, 0.09, 0.10, 1.0), metallic=0.05, roughness=0.82)
    m_glass = gb.add_material("bridge_glass", (0.12, 0.24, 0.32, 1.0), metallic=0.82, roughness=0.12)
    m_brass = gb.add_material("marine_brass", (0.82, 0.66, 0.28, 1.0), metallic=0.92, roughness=0.22)
    m_lifebuoy = gb.add_material("lifebuoy_orange", (0.96, 0.34, 0.08, 1.0), metallic=0.05, roughness=0.48)
    m_dark = gb.add_material("funnel_soot", (0.11, 0.12, 0.14, 1.0), metallic=0.45, roughness=0.62)
    m_red = gb.add_material("port_light", (0.95, 0.12, 0.12, 1.0), metallic=0.1, roughness=0.2, emissive=(0.85, 0.08, 0.08))
    m_green = gb.add_material("stbd_light", (0.10, 0.92, 0.36, 1.0), metallic=0.1, roughness=0.2, emissive=(0.08, 0.82, 0.30))

    # --- 1. Sculpted Double-Ended Naval Hull (length 34 m: z in [-17, +17], max beam 8.8 m) ---
    # 21 longitudinal stations (symmetric fore/aft)
    z_samples = [
        -17.0, -16.2, -14.8, -12.8, -10.2, -7.2, -4.0, -1.5, 0.0,
         1.5,   4.0,   7.2,  10.2,  12.8,  14.8,  16.2,  17.0,
    ]
    # Vertical hull cross-section fractions: keel -> chine -> waterline -> flared freeboard -> gunwale
    v_levels = [
        (0.00, 0.00, -0.40),  # Keel
        (0.18, 0.56,  0.00),  # Lower bilge
        (0.38, 0.88,  0.55),  # Waterline
        (0.68, 0.97,  1.45),  # Mid freeboard
        (0.86, 1.00,  2.10),  # Rub rail flare
        (1.00, 1.01,  2.55),  # Bulwark top
    ]

    def beam_at(z: float) -> float:
        t = min(1.0, abs(z) / 17.0)
        # Smooth double-ended hull fullness curve (full midbody, graceful pointed bow/stern)
        return 4.4 * math.pow(max(0.0, 1.0 - math.pow(t, 2.35)), 0.52)

    for side in (1.0, -1.0):
        h_rings: List[List[Tuple[float, float, float]]] = []
        h_uvs: List[List[Tuple[float, float]]] = []
        for z in z_samples:
            u = (z + 17.0) / 34.0
            half_b = beam_at(z)
            ring: List[Tuple[float, float, float]] = []
            ruv: List[Tuple[float, float]] = []
            for v_f, w_scale, y_h in v_levels:
                # Subtle sheer rise towards bow & stern
                sheer = 0.28 * ((abs(z) / 17.0) ** 2.2)
                px = side * max(0.02, half_b * w_scale)
                ring.append((px, y_h + sheer, z))
                ruv.append((u, v_f))
            h_rings.append(ring)
            h_uvs.append(ruv)
        gb.prim(m_hull).add_smooth_grid(h_rings, h_uvs, closed_ring=False, flip_winding=(side < 0))

        # Heavy black rubber D-fender strake wrapping gunwale
        f_rings, f_uvs = [], []
        for z in z_samples:
            hb = beam_at(z)
            sheer = 0.28 * ((abs(z) / 17.0) ** 2.2)
            yc = 2.12 + sheer
            xc = side * (hb * 1.01 + 0.10)
            ring = [
                (xc - side * 0.10, yc - 0.16, z),
                (xc + side * 0.14, yc - 0.10, z),
                (xc + side * 0.14, yc + 0.10, z),
                (xc - side * 0.10, yc + 0.16, z),
            ]
            f_rings.append(ring)
            f_uvs.append([(0.0, 0.0), (0.5, 0.0), (0.5, 1.0), (0.0, 1.0)])
        gb.prim(m_rubber).add_smooth_grid(f_rings, f_uvs, closed_ring=False, flip_winding=(side < 0))

    # --- 2. Main Teak Deck Surface (follows hull beam contour!) ---
    deck_rings, deck_uvs = [], []
    for z in z_samples:
        hb = max(0.15, beam_at(z) * 0.99)
        sheer = 0.28 * ((abs(z) / 17.0) ** 2.2)
        y_d = 2.38 + sheer
        u = (z + 17.0) / 34.0
        deck_rings.append([(-hb, y_d, z), (0.0, y_d + 0.06, z), (hb, y_d, z)])
        deck_uvs.append([(0.0, u * 3.0), (0.5, u * 3.0), (1.0, u * 3.0)])
    gb.prim(m_teak).add_smooth_grid(deck_rings, deck_uvs, closed_ring=False, flip_winding=True)

    # Bow & stern mooring bollards + fairleads
    for z_end in (-14.2, 14.2):
        for sx in (-1.1, 1.1):
            gb.prim(m_dark).add_cylinder((sx, 2.55, z_end), (sx, 3.10, z_end), 0.16, 0.14, 10)
            gb.prim(m_brass).add_cylinder((sx, 3.05, z_end), (sx, 3.16, z_end), 0.18, 0.18, 10)

    # --- 3. Lower Saloon Deckhouse (Panoramic Windows + Boarding Promenade) ---
    # Side walls (with cabin window texture mapped cleanly along length Z)
    lo_x, lo_y0, lo_y1, lo_z = 3.55, 2.42, 4.92, 10.6
    for side in (1.0, -1.0):
        a = (side * lo_x, lo_y0, -lo_z)
        b = (side * lo_x, lo_y0,  lo_z)
        c = (side * lo_x, lo_y1,  lo_z)
        d = (side * lo_x, lo_y1, -lo_z)
        if side > 0:
            gb.prim(m_cabin).add_flat_quad(a, b, c, d, (0.0, 1.0), (1.0, 1.0), (1.0, 0.0), (0.0, 0.0))
        else:
            gb.prim(m_cabin).add_flat_quad(b, a, d, c, (0.0, 1.0), (1.0, 1.0), (1.0, 0.0), (0.0, 0.0))
    # Fore & aft bulkheads
    for z_end, flip in ((lo_z, False), (-lo_z, True)):
        p0, p1, p2, p3 = (-lo_x, lo_y0, z_end), (lo_x, lo_y0, z_end), (lo_x, lo_y1, z_end), (-lo_x, lo_y1, z_end)
        if flip:
            gb.prim(m_cream).add_flat_quad(p1, p0, p3, p2)
        else:
            gb.prim(m_cream).add_flat_quad(p0, p1, p2, p3)

    # Lower deck structural white stanchion posts along outer promenade
    for side in (-1.0, 1.0):
        for zp in range(-10, 11, 2):
            px = side * min(4.15, beam_at(float(zp)) * 0.96)
            gb.prim(m_cream).add_cylinder((px, 2.40, float(zp)), (px, 4.95, float(zp)), 0.075, 0.075, 8)

    # --- 4. Upper Deck (First-Class Teak Promenade + Stanchion Perimeter Railings) ---
    up_deck_rings, up_deck_uvs = [], []
    for z in [-14.2, -12.6, -10.0, -5.0, 0.0, 5.0, 10.0, 12.6, 14.2]:
        hb = min(4.35, beam_at(z) * 1.01)
        u = (z + 14.2) / 28.4
        up_deck_rings.append([(-hb, 4.96, z), (0.0, 5.04, z), (hb, 4.96, z)])
        up_deck_uvs.append([(0.0, u * 2.5), (0.5, u * 2.5), (1.0, u * 2.5)])
    gb.prim(m_teak).add_smooth_grid(up_deck_rings, up_deck_uvs, closed_ring=False, flip_winding=True)
    # Upper deck white coaming / trim edge
    gb.prim(m_cream).add_box(0.0, 4.90, 0.0, 8.6, 0.16, 22.8)

    # Perimeter upper-deck railings (fore & aft open viewing terraces)
    for z_sign in (-1.0, 1.0):
        rail_pts = [
            (-3.7, z_sign * 9.8),
            (-3.4, z_sign * 12.2),
            (-2.1, z_sign * 13.7),
            (0.0,  z_sign * 14.1),
            (2.1,  z_sign * 13.7),
            (3.4,  z_sign * 12.2),
            (3.7,  z_sign * 9.8),
        ]
        for i in range(len(rail_pts)):
            rx, rz = rail_pts[i]
            gb.prim(m_cream).add_cylinder((rx, 4.98, rz), (rx, 6.02, rz), 0.045, 0.045, 6)
            if i + 1 < len(rail_pts):
                nx, nz = rail_pts[i + 1]
                # Top teak handrail & mid white bar
                gb.prim(m_teak).add_cylinder((rx, 6.00, rz), (nx, 6.00, nz), 0.055, 0.055, 6)
                gb.prim(m_cream).add_cylinder((rx, 5.52, rz), (nx, 5.52, nz), 0.032, 0.032, 6)

    # --- 5. Upper First-Class Saloon Cabin + Curved Canopied Roof ---
    u_x, u_y0, u_y1, u_z = 3.50, 5.02, 7.52, 9.8
    for side in (1.0, -1.0):
        a = (side * u_x, u_y0, -u_z)
        b = (side * u_x, u_y0,  u_z)
        c = (side * u_x, u_y1,  u_z)
        d = (side * u_x, u_y1, -u_z)
        if side > 0:
            gb.prim(m_cabin).add_flat_quad(a, b, c, d, (0.0, 1.0), (1.0, 1.0), (1.0, 0.0), (0.0, 0.0))
        else:
            gb.prim(m_cabin).add_flat_quad(b, a, d, c, (0.0, 1.0), (1.0, 1.0), (1.0, 0.0), (0.0, 0.0))
    for z_end, flip in ((u_z, False), (-u_z, True)):
        p0, p1, p2, p3 = (-u_x, u_y0, z_end), (u_x, u_y0, z_end), (u_x, u_y1, z_end), (-u_x, u_y1, z_end)
        if flip:
            gb.prim(m_cream).add_flat_quad(p1, p0, p3, p2)
        else:
            gb.prim(m_cream).add_flat_quad(p0, p1, p2, p3)

    # Gently cambered Star Ferry white roof canopy with green overhang fascia
    roof_rings, roof_uvs = [], []
    for z in [-11.8, -10.2, -5.0, 0.0, 5.0, 10.2, 11.8]:
        rw = 3.95 if abs(z) <= 10.5 else 3.45
        u = (z + 11.8) / 23.6
        roof_rings.append([
            (-rw, 7.52, z),
            (-rw * 0.55, 7.78, z),
            (0.0, 7.88, z),
            (rw * 0.55, 7.78, z),
            (rw, 7.52, z),
        ])
        roof_uvs.append([(0.0, u), (0.25, u), (0.5, u), (0.75, u), (1.0, u)])
    gb.prim(m_cream).add_smooth_grid(roof_rings, roof_uvs, closed_ring=False, flip_winding=True)
    gb.prim(m_emerald).add_box(0.0, 7.54, 0.0, 7.92, 0.16, 21.8)

    # --- 6. Twin Double-Ended Wheelhouses (Fore & Aft Bridges) + Navigation Lights ---
    for z_sign in (-1.0, 1.0):
        wz = z_sign * 9.8
        # Lower cream wheelhouse base
        gb.prim(m_cream).add_box(0.0, 8.28, wz, 3.3, 0.92, 2.8)
        # Angled smoked bridge windscreen cabin
        gb.prim(m_glass).add_box(0.0, 9.05, wz, 3.1, 0.72, 2.65)
        # Window corner mullions
        for mx in (-1.52, -0.52, 0.52, 1.52):
            gb.prim(m_cream).add_box(mx, 9.05, wz + z_sign * 1.33, 0.10, 0.74, 0.10)
        # Wheelhouse brow visor & roof
        gb.prim(m_cream).add_box(0.0, 9.52, wz + z_sign * 0.18, 3.55, 0.22, 3.25)
        gb.prim(m_emerald).add_box(0.0, 9.65, wz, 3.2, 0.08, 2.8)
        # Port (red) & Starboard (green) marine sidelight boxes on bridge wings
        gb.prim(m_red).add_box(-1.82, 8.65, wz + z_sign * 0.4, 0.24, 0.24, 0.34)
        gb.prim(m_green).add_box(1.82, 8.65, wz + z_sign * 0.4, 0.24, 0.24, 0.34)

    # --- 7. Iconic Star Ferry Heritage Oval Smokestack Funnel + Radar & Flag Mast ---
    # Classic cream & emerald lower funnel body + dark soot-rimmed top cowl
    fun_profile = [
        (7.70, 0.78, 1.25),
        (9.10, 0.74, 1.18),
        (10.35, 0.70, 1.10),
    ]
    f_rings, f_uvs = [], []
    for idx, (yh, rx, rz) in enumerate(fun_profile):
        ring, ruv = [], []
        for j in range(25):
            ang = (j / 24) * 2.0 * math.pi
            ring.append((math.sin(ang) * rx, yh, math.cos(ang) * rz))
            ruv.append((idx / 2, j / 24))
        f_rings.append(ring)
        f_uvs.append(ruv)
    gb.prim(m_cream).add_smooth_grid(f_rings, f_uvs, closed_ring=False)
    # Green heritage star band mid-funnel
    gb.prim(m_emerald).add_cylinder((0.0, 8.75, 0.0), (0.0, 9.45, 0.0), 0.79, 0.77, 22)
    # Black funnel crown & twin metallic diesel exhaust stacks
    gb.prim(m_dark).add_cylinder((0.0, 10.32, 0.0), (0.0, 10.95, 0.0), 0.73, 0.70, 22)
    gb.prim(m_brass).add_cylinder((0.0, 10.92, -0.25), (0.0, 11.42, -0.25), 0.16, 0.15, 12)
    gb.prim(m_brass).add_cylinder((0.0, 10.92,  0.25), (0.0, 11.42,  0.25), 0.16, 0.15, 12)

    # Radar arch & marine mast forward of funnel
    gb.prim(m_cream).add_cylinder((0.0, 7.80, 4.2), (0.0, 12.2, 3.8), 0.10, 0.05, 10)
    gb.prim(m_cream).add_box(0.0, 10.6, 4.0, 1.8, 0.09, 0.09)
    # Marine spinning radar scanner bar
    gb.prim(m_cream).add_box(0.0, 11.45, 3.9, 1.35, 0.14, 0.22)
    gb.prim(m_brass).add_cylinder((0.0, 12.15, 3.8), (0.0, 12.45, 3.8), 0.10, 0.06, 10)

    # --- 8. Bright Orange Marine Lifebuoys Mounted Along Upper Deck Sides ---
    for side in (-1.0, 1.0):
        for z_lb in (-7.2, -1.8, 1.8, 7.2):
            gb.prim(m_lifebuoy).add_torus((side * 3.68, 6.22, z_lb), (side, 0.0, 0.0), 0.38, 0.10, 14, 8)

    return gb.to_glb()


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    builders = {
        "aircraft.glb": build_aircraft_glb,
        "ferry.glb": build_ferry_glb,
    }
    for fname, fn in builders.items():
        data = fn()
        out_path = OUT_DIR / fname
        out_path.write_bytes(data)
        print(f"Wrote {out_path} ({len(data):,} bytes)")


if __name__ == "__main__":
    main()
