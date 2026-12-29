#!/usr/bin/env python3
"""build_glb_models.py — Generate lightweight, multi-material PBR glTF 2.0 binary (.glb)
3D vehicle models for HK City Monitor's CesiumJS 3D Digital Twin:
  - web/public/models/aircraft.glb   (Commercial jetliner, 38m wingspan)
  - web/public/models/ferry.glb      (Iconic Hong Kong Star Ferry, 28m)
  - web/public/models/mtr_train.glb  (Hong Kong MTR 3-car EMU, 48m)
  - web/public/models/hk_bus.glb     (Hong Kong Double-Decker Bus, 12m)

Coordinate convention (glTF 2.0 / CesiumJS default):
  +Z = forward (nose), +Y = up, +X = port (left), right-handed, metres.
Zero external dependencies — pure Python struct + json glTF 2.0 binary writer.
"""
from __future__ import annotations

import json
import math
import os
import struct

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT_DIR = os.path.join(ROOT, "web", "public", "models")


class MeshBuilder:
    """Multi-material faceted PBR triangle mesh builder exporting valid glTF 2.0 .glb."""

    def __init__(self) -> None:
        self.materials: list[dict] = []
        self.primitives: dict[int, tuple[list[float], list[float], list[int]]] = {}

    def add_material(
        self,
        name: str,
        rgba: tuple[float, float, float, float],
        metallic: float = 0.25,
        roughness: float = 0.45,
        emissive: tuple[float, float, float] = (0.0, 0.0, 0.0),
    ) -> int:
        idx = len(self.materials)
        mat: dict = {
            "name": name,
            "pbrMetallicRoughness": {
                "baseColorFactor": [round(c, 4) for c in rgba],
                "metallicFactor": round(metallic, 3),
                "roughnessFactor": round(roughness, 3),
            },
            "doubleSided": True,
        }
        if any(e > 0 for e in emissive):
            mat["emissiveFactor"] = [round(e, 4) for e in emissive]
        self.materials.append(mat)
        self.primitives[idx] = ([], [], [])
        return idx

    def add_tri(
        self,
        mat: int,
        p0: tuple[float, float, float],
        p1: tuple[float, float, float],
        p2: tuple[float, float, float],
    ) -> None:
        ux, uy, uz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
        vx, vy, vz = p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]
        nx = uy * vz - uz * vy
        ny = uz * vx - ux * vz
        nz = ux * vy - uy * vx
        ln = math.sqrt(nx * nx + ny * ny + nz * nz)
        if ln < 1e-9:
            return
        nx, ny, nz = nx / ln, ny / ln, nz / ln
        pos, nrm, idx = self.primitives[mat]
        base = len(pos) // 3
        pos.extend((*p0, *p1, *p2))
        nrm.extend((nx, ny, nz, nx, ny, nz, nx, ny, nz))
        idx.extend((base, base + 1, base + 2))

    def add_quad(
        self,
        mat: int,
        p0: tuple[float, float, float],
        p1: tuple[float, float, float],
        p2: tuple[float, float, float],
        p3: tuple[float, float, float],
    ) -> None:
        self.add_tri(mat, p0, p1, p2)
        self.add_tri(mat, p0, p2, p3)

    def add_box(
        self,
        mat: int,
        cx: float,
        cy: float,
        cz: float,
        sx: float,
        sy: float,
        sz: float,
    ) -> None:
        x0, x1 = cx - sx / 2, cx + sx / 2
        y0, y1 = cy - sy / 2, cy + sy / 2
        z0, z1 = cz - sz / 2, cz + sz / 2
        # Top (+Y), Bottom (-Y), Front (+Z), Back (-Z), Left (+X), Right (-X)
        self.add_quad(mat, (x0, y1, z0), (x0, y1, z1), (x1, y1, z1), (x1, y1, z0))
        self.add_quad(mat, (x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1))
        self.add_quad(mat, (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1))
        self.add_quad(mat, (x1, y0, z0), (x0, y0, z0), (x0, y1, z0), (x1, y1, z0))
        self.add_quad(mat, (x1, y0, z1), (x1, y0, z0), (x1, y1, z0), (x1, y1, z1))
        self.add_quad(mat, (x0, y0, z0), (x0, y0, z1), (x0, y1, z1), (x0, y1, z0))

    def add_extruded_polygon_y(
        self,
        mat: int,
        pts_xz: list[tuple[float, float]],
        y0: float,
        y1: float,
    ) -> None:
        """Extrude a convex/star XZ polygon from y0 to y1."""
        n = len(pts_xz)
        cx = sum(p[0] for p in pts_xz) / n
        cz = sum(p[1] for p in pts_xz) / n
        for i in range(n):
            x0, z0 = pts_xz[i]
            x1, z1 = pts_xz[(i + 1) % n]
            self.add_quad(mat, (x0, y0, z0), (x1, y0, z1), (x1, y1, z1), (x0, y1, z0))
            self.add_tri(mat, (cx, y1, cz), (x0, y1, z0), (x1, y1, z1))
            self.add_tri(mat, (cx, y0, cz), (x1, y0, z1), (x0, y0, z0))

    def add_cylinder_z(
        self,
        mat: int,
        cx: float,
        cy: float,
        z0: float,
        z1: float,
        r0x: float,
        r0y: float,
        r1x: float,
        r1y: float,
        segs: int = 14,
        cap0: bool = True,
        cap1: bool = True,
    ) -> None:
        ring0: list[tuple[float, float, float]] = []
        ring1: list[tuple[float, float, float]] = []
        for i in range(segs):
            a = (2 * math.pi * i) / segs
            ca, sa = math.cos(a), math.sin(a)
            ring0.append((cx + ca * r0x, cy + sa * r0y, z0))
            ring1.append((cx + ca * r1x, cy + sa * r1y, z1))
        for i in range(segs):
            j = (i + 1) % segs
            self.add_quad(mat, ring0[i], ring0[j], ring1[j], ring1[i])
            if cap0 and r0x > 1e-4:
                self.add_tri(mat, (cx, cy, z0), ring0[j], ring0[i])
            if cap1 and r1x > 1e-4:
                self.add_tri(mat, (cx, cy, z1), ring1[i], ring1[j])

    def add_wing_pair(
        self,
        mat: int,
        y: float,
        z_lead_root: float,
        z_trail_root: float,
        x_tip: float,
        z_lead_tip: float,
        z_trail_tip: float,
        thick_root: float,
        thick_tip: float,
        dihedral: float = 0.0,
    ) -> None:
        for sign in (1.0, -1.0):
            r_fl_t = (0.0, y + thick_root / 2, z_lead_root)
            r_fl_b = (0.0, y - thick_root / 2, z_lead_root)
            r_tl_t = (0.0, y + thick_root / 2, z_trail_root)
            r_tl_b = (0.0, y - thick_root / 2, z_trail_root)
            t_fl_t = (sign * x_tip, y + dihedral + thick_tip / 2, z_lead_tip)
            t_fl_b = (sign * x_tip, y + dihedral - thick_tip / 2, z_lead_tip)
            t_tl_t = (sign * x_tip, y + dihedral + thick_tip / 2, z_trail_tip)
            t_tl_b = (sign * x_tip, y + dihedral - thick_tip / 2, z_trail_tip)
            self.add_quad(mat, r_fl_t, t_fl_t, t_tl_t, r_tl_t)
            self.add_quad(mat, r_fl_b, r_tl_b, t_tl_b, t_fl_b)
            self.add_quad(mat, r_fl_b, t_fl_b, t_fl_t, r_fl_t)
            self.add_quad(mat, r_tl_b, r_tl_t, t_tl_t, t_tl_b)
            self.add_quad(mat, t_fl_b, t_tl_b, t_tl_t, t_fl_t)

    def write_glb(self, path: str) -> int:
        bin_chunks = bytearray()
        buffer_views: list[dict] = []
        accessors: list[dict] = []
        gltf_prims: list[dict] = []

        def push_bytes(raw: bytes, target: int) -> int:
            while len(bin_chunks) % 4 != 0:
                bin_chunks.append(0)
            offset = len(bin_chunks)
            bin_chunks.extend(raw)
            bv_idx = len(buffer_views)
            buffer_views.append({"buffer": 0, "byteOffset": offset, "byteLength": len(raw), "target": target})
            return bv_idx

        for mat_idx, (pos, nrm, idx) in self.primitives.items():
            if not idx:
                continue
            vcount = len(pos) // 3
            xs = pos[0::3]
            ys = pos[1::3]
            zs = pos[2::3]
            pos_raw = struct.pack(f"<{len(pos)}f", *pos)
            nrm_raw = struct.pack(f"<{len(nrm)}f", *nrm)
            idx_raw = struct.pack(f"<{len(idx)}I", *idx)

            bv_pos = push_bytes(pos_raw, 34962)
            bv_nrm = push_bytes(nrm_raw, 34962)
            bv_idx = push_bytes(idx_raw, 34963)

            acc_pos = len(accessors)
            accessors.append({
                "bufferView": bv_pos,
                "componentType": 5126,
                "count": vcount,
                "type": "VEC3",
                "min": [min(xs), min(ys), min(zs)],
                "max": [max(xs), max(ys), max(zs)],
            })
            acc_nrm = len(accessors)
            accessors.append({
                "bufferView": bv_nrm,
                "componentType": 5126,
                "count": vcount,
                "type": "VEC3",
            })
            acc_idx = len(accessors)
            accessors.append({
                "bufferView": bv_idx,
                "componentType": 5125,
                "count": len(idx),
                "type": "SCALAR",
            })
            gltf_prims.append({
                "attributes": {"POSITION": acc_pos, "NORMAL": acc_nrm},
                "indices": acc_idx,
                "material": mat_idx,
            })

        while len(bin_chunks) % 4 != 0:
            bin_chunks.append(0)

        gltf = {
            "asset": {"version": "2.0", "generator": "hk-city-monitor/build_glb_models.py"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [{"mesh": 0, "name": os.path.basename(path)}],
            "meshes": [{"primitives": gltf_prims}],
            "materials": self.materials,
            "buffers": [{"byteLength": len(bin_chunks)}],
            "bufferViews": buffer_views,
            "accessors": accessors,
        }
        json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
        while len(json_bytes) % 4 != 0:
            json_bytes += b" "

        total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_chunks)
        header = struct.pack("<III", 0x46546C67, 2, total_len)
        json_chunk = struct.pack("<II", len(json_bytes), 0x4E4F534A) + json_bytes
        bin_chunk = struct.pack("<II", len(bin_chunks), 0x004E4942) + bytes(bin_chunks)

        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(header + json_chunk + bin_chunk)
        return total_len


def build_aircraft(out_path: str) -> int:
    m = MeshBuilder()
    body = m.add_material("fuselage", (0.94, 0.97, 1.0, 1.0), metallic=0.22, roughness=0.32, emissive=(0.12, 0.16, 0.22))
    wing = m.add_material("wing", (0.82, 0.90, 0.98, 1.0), metallic=0.35, roughness=0.36, emissive=(0.08, 0.14, 0.20))
    accent = m.add_material("tail_cyan", (0.08, 0.78, 0.94, 1.0), metallic=0.2, roughness=0.35, emissive=(0.08, 0.45, 0.58))
    glass = m.add_material("cockpit", (0.04, 0.08, 0.14, 1.0), metallic=0.8, roughness=0.15)
    engine = m.add_material("engine", (0.32, 0.39, 0.48, 1.0), metallic=0.65, roughness=0.3)
    nav = m.add_material("nav_light", (0.35, 0.95, 1.0, 1.0), metallic=0.0, roughness=0.2, emissive=(0.25, 0.85, 1.0))

    # Tapered jetliner fuselage (+Z = nose at +20m, tail at -19m)
    m.add_cylinder_z(body, 0, 0, -11.0, 13.0, 2.2, 2.35, 2.2, 2.35, segs=14, cap0=False, cap1=False)
    m.add_cylinder_z(body, 0, 0, 13.0, 17.5, 2.2, 2.35, 1.35, 1.45, segs=14, cap0=False, cap1=False)
    m.add_cylinder_z(body, 0, -0.2, 17.5, 20.5, 1.35, 1.45, 0.08, 0.08, segs=14, cap0=False, cap1=True)
    m.add_cylinder_z(body, 0, 0.2, -19.0, -11.0, 0.35, 0.45, 2.2, 2.35, segs=14, cap0=True, cap1=False)

    # Dark cockpit windshield band
    m.add_box(glass, 0, 1.25, 15.6, 2.5, 0.9, 2.2)

    # Swept main wings (38m total wingspan) + upturned winglets
    m.add_wing_pair(wing, -0.35, 5.5, -2.5, 19.0, -5.5, -8.5, 1.0, 0.32, dihedral=1.1)
    for sign in (1.0, -1.0):
        m.add_box(accent, sign * 19.1, 1.85, -7.2, 0.35, 2.4, 2.4)
        m.add_box(nav, sign * 19.3, 2.9, -7.2, 0.4, 0.4, 0.7)

    # Twin under-wing turbofan engine pods
    for sign in (1.0, -1.0):
        m.add_cylinder_z(engine, sign * 6.8, -1.65, -0.8, 3.8, 1.15, 1.15, 1.25, 1.25, segs=12)

    # Horizontal tail stabilizers
    m.add_wing_pair(wing, 0.55, -13.0, -17.5, 7.6, -16.8, -19.0, 0.55, 0.22, dihedral=0.3)

    # Vertical tail fin (cyan signature livery)
    for sign in (1.0, -1.0):
        m.add_quad(
            accent,
            (sign * 0.28, 1.4, -12.0),
            (sign * 0.28, 1.4, -18.4),
            (sign * 0.14, 7.8, -19.5),
            (sign * 0.14, 7.8, -16.5),
        )
    m.add_quad(accent, (-0.14, 7.8, -16.5), (0.14, 7.8, -16.5), (0.14, 7.8, -19.5), (-0.14, 7.8, -19.5))
    return m.write_glb(out_path)


def build_ferry(out_path: str) -> int:
    """Iconic Hong Kong Star Ferry (28m double-ended emerald-and-white harbour ferry)."""
    m = MeshBuilder()
    hull = m.add_material("star_green", (0.04, 0.64, 0.45, 1.0), metallic=0.18, roughness=0.4, emissive=(0.02, 0.28, 0.20))
    cabin = m.add_material("cabin_white", (0.95, 0.98, 0.98, 1.0), metallic=0.1, roughness=0.35, emissive=(0.14, 0.18, 0.18))
    glass = m.add_material("windows", (0.05, 0.12, 0.20, 1.0), metallic=0.7, roughness=0.18)
    funnel = m.add_material("funnel_gold", (0.96, 0.75, 0.18, 1.0), metallic=0.35, roughness=0.35, emissive=(0.25, 0.18, 0.04))
    glow = m.add_material("deck_light", (0.65, 1.0, 0.88, 1.0), metallic=0.0, roughness=0.2, emissive=(0.30, 0.72, 0.56))

    # Pointed double-ended Star Ferry hull (+Z bow at +14m, -Z stern at -14m)
    hull_pts = [
        (0.0, 14.0),
        (3.6, 9.5),
        (4.3, 0.0),
        (3.6, -9.5),
        (0.0, -14.0),
        (-3.6, -9.5),
        (-4.3, 0.0),
        (-3.6, 9.5),
    ]
    m.add_extruded_polygon_y(hull, hull_pts, 0.0, 2.3)

    # Lower white main deck + dark window ribbon
    m.add_box(cabin, 0, 3.6, 0, 7.2, 2.6, 18.0)
    m.add_box(glass, 0, 3.7, 0, 7.45, 1.25, 15.2)

    # Upper deck white saloon + panoramic dark windows + roof canopy
    m.add_box(cabin, 0, 6.2, 0, 6.8, 2.4, 15.6)
    m.add_box(glass, 0, 6.3, 0, 7.05, 1.15, 13.0)
    m.add_box(cabin, 0, 7.6, 0, 7.4, 0.45, 17.0)

    # Twin wheelhouses (double-ended bow & stern) + iconic central funnel
    m.add_box(cabin, 0, 8.4, 6.2, 2.6, 1.3, 2.4)
    m.add_box(cabin, 0, 8.4, -6.2, 2.6, 1.3, 2.4)
    m.add_cylinder_z(funnel, 0, 9.2, -1.2, 1.2, 0.9, 1.6, 0.9, 1.6, segs=10)
    m.add_box(glow, 0, 2.5, 11.5, 1.2, 0.5, 1.2)
    return m.write_glb(out_path)


def build_mtr_train(out_path: str) -> int:
    """Iconic Hong Kong MTR 3-car EMU (brushed silver + signature crimson waist stripe)."""
    m = MeshBuilder()
    silver = m.add_material("mtr_silver", (0.86, 0.90, 0.95, 1.0), metallic=0.55, roughness=0.28, emissive=(0.12, 0.14, 0.18))
    red = m.add_material("mtr_red", (0.88, 0.14, 0.20, 1.0), metallic=0.2, roughness=0.35, emissive=(0.35, 0.05, 0.08))
    glass = m.add_material("mtr_glass", (0.04, 0.08, 0.15, 1.0), metallic=0.75, roughness=0.15)
    hvac = m.add_material("mtr_roof", (0.52, 0.58, 0.66, 1.0), metallic=0.35, roughness=0.45)
    head = m.add_material("mtr_headlight", (1.0, 0.96, 0.80, 1.0), metallic=0.0, roughness=0.1, emissive=(0.95, 0.85, 0.55))

    # Three articulated carriages along Z (-24m .. +24m)
    for cz in (-16.2, 0.0, 16.2):
        m.add_box(silver, 0, 2.0, cz, 3.2, 3.6, 15.2)
        m.add_box(red, 0, 1.4, cz, 3.32, 0.72, 15.25)
        m.add_box(glass, 0, 2.65, cz, 3.30, 1.05, 13.4)
        m.add_box(hvac, 0, 4.0, cz - 3.6, 2.0, 0.45, 4.0)
        m.add_box(hvac, 0, 4.0, cz + 3.6, 2.0, 0.45, 4.0)

    # Gangway couplers between cars
    for gz in (-8.1, 8.1):
        m.add_box(glass, 0, 1.9, gz, 2.4, 3.0, 1.2)

    # Front & rear aerodynamic cab windshields + warm LED headlights
    m.add_box(glass, 0, 2.5, 23.85, 2.8, 1.4, 0.3)
    m.add_box(glass, 0, 2.5, -23.85, 2.8, 1.4, 0.3)
    m.add_box(head, -0.95, 1.15, 23.9, 0.55, 0.35, 0.2)
    m.add_box(head, 0.95, 1.15, 23.9, 0.55, 0.35, 0.2)
    return m.write_glb(out_path)


def build_hk_bus(out_path: str) -> int:
    """Iconic Hong Kong Double-Decker Bus (12m tall silhouette, champagne-red KMB/HK livery)."""
    m = MeshBuilder()
    red = m.add_material("bus_red", (0.90, 0.16, 0.18, 1.0), metallic=0.22, roughness=0.35, emissive=(0.28, 0.05, 0.06))
    gold = m.add_material("bus_gold", (0.92, 0.76, 0.44, 1.0), metallic=0.4, roughness=0.35, emissive=(0.15, 0.12, 0.06))
    glass = m.add_material("bus_glass", (0.04, 0.09, 0.16, 1.0), metallic=0.8, roughness=0.14)
    amber = m.add_material("bus_dest", (1.0, 0.68, 0.12, 1.0), metallic=0.0, roughness=0.2, emissive=(0.90, 0.55, 0.08))
    wheel = m.add_material("bus_wheel", (0.10, 0.12, 0.16, 1.0), metallic=0.1, roughness=0.8)

    # Tall double-decker body (width 2.55m, height 4.4m, length 12m)
    m.add_box(red, 0, 2.5, 0, 2.55, 4.2, 12.0)
    m.add_box(gold, 0, 2.55, 0, 2.64, 0.35, 12.05)

    # Upper & lower deck panoramic side & front glazing
    m.add_box(glass, 0, 3.65, 0.2, 2.64, 1.25, 10.8)
    m.add_box(glass, 0, 1.55, 0.3, 2.64, 1.1, 10.2)
    m.add_box(glass, 0, 3.65, 6.02, 2.3, 1.35, 0.15)
    m.add_box(glass, 0, 1.55, 6.02, 2.3, 1.15, 0.15)

    # Glowing amber front LED route display + roof HVAC pod
    m.add_box(amber, 0, 2.65, 6.05, 1.65, 0.42, 0.16)
    m.add_box(gold, 0, 4.78, -0.5, 1.85, 0.38, 5.2)

    # Wheels
    for x in (-1.2, 1.2):
        for z in (-3.8, -2.1, 3.6):
            m.add_box(wheel, x, 0.55, z, 0.38, 1.05, 1.05)
    return m.write_glb(out_path)


def main() -> int:
    os.makedirs(OUT_DIR, exist_ok=True)
    built = [
        ("aircraft.glb", build_aircraft(os.path.join(OUT_DIR, "aircraft.glb"))),
        ("ferry.glb", build_ferry(os.path.join(OUT_DIR, "ferry.glb"))),
        ("mtr_train.glb", build_mtr_train(os.path.join(OUT_DIR, "mtr_train.glb"))),
        ("hk_bus.glb", build_hk_bus(os.path.join(OUT_DIR, "hk_bus.glb"))),
    ]
    for name, size in built:
        print(f"OK built web/public/models/{name} ({size:,} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
