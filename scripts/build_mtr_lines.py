#!/usr/bin/env python3
"""Build accurate curved Hong Kong MTR line geometries in data/mtr_lines.json.

Fetches the official OpenStreetMap subway route relations for all 10 heavy-rail
MTR lines (including East Rail Lok Ma Chau spur and Tseung Kwan O LOHAS Park
spur) via the public keyless OSM v0.6 API, stitches their track ways into
ordered continuous LineStrings, simplifies with Douglas-Peucker (~8m tolerance),
and writes data/mtr_lines.json (ODbL 1.0).

Usage:
    python3 scripts/build_mtr_lines.py
"""
from __future__ import annotations

import json
import math
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "mtr_lines.json"

# Verified OpenStreetMap route relations for all 10 HK MTR heavy-rail lines + spurs.
LINES = [
    ("AEL", "機場快線", "Airport Express", "#00888A", 5317238, None),
    ("DRL", "迪士尼線", "Disneyland Resort Line", "#F1478B", 4709540, None),
    ("EAL", "東鐵線", "East Rail Line", "#53B7E8", 4248590, None),
    ("EAL", "東鐵線（落馬洲支線）", "East Rail Line (Lok Ma Chau Spur)", "#53B7E8", 4248589, "LMC"),
    ("ISL", "港島線", "Island Line", "#007DC5", 4432666, None),
    ("KTL", "觀塘線", "Kwun Tong Line", "#00AB4E", 6452935, None),
    ("SIL", "南港島線", "South Island Line", "#CBD300", 6827211, None),
    ("TCL", "東涌線", "Tung Chung Line", "#F7943E", 5317706, None),
    ("TKL", "將軍澳線", "Tseung Kwan O Line", "#7D499D", 269672, None),
    ("TKL", "將軍澳線（康城支線）", "Tseung Kwan O Line (LOHAS Park Spur)", "#7D499D", 9736610, "LHP"),
    ("TML", "屯馬線", "Tuen Ma Line", "#923011", 6102299, None),
    ("TWL", "荃灣線", "Tsuen Wan Line", "#ED1D24", 9736530, None),
]

M_PER_LAT = 110_950.0
M_PER_LON = 111_320.0 * math.cos(math.radians(22.32))


def dist_m(a: list[float], b: list[float]) -> float:
    return math.hypot((b[0] - a[0]) * M_PER_LON, (b[1] - a[1]) * M_PER_LAT)


def point_seg_dist_m(p: list[float], a: list[float], b: list[float]) -> float:
    ax, ay = (a[0] - p[0]) * M_PER_LON, (a[1] - p[1]) * M_PER_LAT
    bx, by = (b[0] - p[0]) * M_PER_LON, (b[1] - p[1]) * M_PER_LAT
    vx, vy = bx - ax, by - ay
    l2 = vx * vx + vy * vy
    if l2 < 1e-9:
        return math.hypot(ax, ay)
    t = max(0.0, min(1.0, -(ax * vx + ay * vy) / l2))
    return math.hypot(ax + vx * t, ay + vy * t)


def rdp(pts: list[list[float]], tol_m: float) -> list[list[float]]:
    if len(pts) <= 2:
        return pts
    a, b = pts[0], pts[-1]
    best_i = -1
    best_d = -1.0
    for i in range(1, len(pts) - 1):
        d = point_seg_dist_m(pts[i], a, b)
        if d > best_d:
            best_d = d
            best_i = i
    if best_d > tol_m and best_i > 0:
        left = rdp(pts[: best_i + 1], tol_m)
        right = rdp(pts[best_i:], tol_m)
        return left[:-1] + right
    return [a, b]


def fetch_relation(rel_id: int) -> dict:
    url = f"https://api.openstreetmap.org/api/0.6/relation/{rel_id}/full.json"
    req = urllib.request.Request(url, headers={"User-Agent": "hk-city-monitor/0.2 (+https://github.com/Cyruschu430/hk-city-monitor)"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def stitch_relation_ways(data: dict, rel_id: int) -> list[list[float]]:
    nodes: dict[int, list[float]] = {}
    ways: dict[int, list[int]] = {}
    rel = None
    for el in data.get("elements", []):
        t = el.get("type")
        if t == "node":
            nodes[el["id"]] = [round(el["lon"], 6), round(el["lat"], 6)]
        elif t == "way":
            ways[el["id"]] = el.get("nodes", [])
        elif t == "relation" and el.get("id") == rel_id:
            rel = el
    if not rel:
        raise RuntimeError(f"Relation {rel_id} missing from payload")

    track_ways: list[list[int]] = []
    for m in rel.get("members", []):
        if m.get("type") != "way":
            continue
        role = m.get("role", "")
        if role not in ("", "forward", "backward"):
            continue
        nds = ways.get(m["ref"])
        if nds and len(nds) >= 2:
            track_ways.append(list(nds))

    if not track_ways:
        raise RuntimeError(f"No track ways in relation {rel_id}")

    # Stitch ordered ways continuously, flipping direction when endpoints match.
    chain: list[int] = list(track_ways[0])
    # Orient first way against second way if needed
    if len(track_ways) >= 2:
        w2 = track_ways[1]
        if chain[0] in (w2[0], w2[-1]) and chain[-1] not in (w2[0], w2[-1]):
            chain.reverse()

    for w in track_ways[1:]:
        if w[0] == chain[-1]:
            chain.extend(w[1:])
        elif w[-1] == chain[-1]:
            chain.extend(reversed(w[:-1]))
        else:
            # Small gap between ways: orient by nearest endpoint
            end_pt = nodes.get(chain[-1])
            s_pt = nodes.get(w[0])
            e_pt = nodes.get(w[-1])
            if end_pt and s_pt and e_pt:
                if dist_m(end_pt, e_pt) < dist_m(end_pt, s_pt):
                    w = list(reversed(w))
                # Skip tiny duplicate overlaps or append cleanly
                chain.extend(w)

    coords = [nodes[nid] for nid in chain if nid in nodes]
    # Deduplicate consecutive identical points
    dedup: list[list[float]] = []
    for pt in coords:
        if not dedup or dist_m(dedup[-1], pt) > 0.5:
            dedup.append(pt)
    return dedup


def slice_after_station(coords: list[list[float]], sta_lon: float, sta_lat: float) -> list[list[float]]:
    """Keep the spur section from the branch junction station to the terminus."""
    target = [sta_lon, sta_lat]
    best_i = min(range(len(coords)), key=lambda i: dist_m(coords[i], target))
    # Pick whichever side goes toward the spur terminus (shorter side for LMC spur)
    left = coords[: best_i + 1]
    right = coords[best_i:]
    return left if len(left) < len(right) else right


def main() -> None:
    mtr_stations = json.loads((ROOT / "data" / "mtr_stations.json").read_text(encoding="utf-8"))
    shs = mtr_stations["stations"]["SHS"]
    features = []

    for line_code, name_tc, name_en, color, rel_id, branch in LINES:
        print(f"Fetching {line_code} (rel {rel_id})...", flush=True)
        raw = fetch_relation(rel_id)
        coords = stitch_relation_ways(raw, rel_id)
        if branch == "LMC":
            # Keep only the Sheung Shui -> Lok Ma Chau spur so it doesn't duplicate main EAL
            coords = slice_after_station(coords, shs["lon"], shs["lat"])
        simplified = rdp(coords, 8.0)
        # Round to 5 decimal places (~1.1 m precision) to keep JSON compact
        simplified = [[round(c[0], 5), round(c[1], 5)] for c in simplified]
        props = {
            "line": line_code,
            "name_tc": name_tc,
            "name_en": name_en,
            "color": color,
        }
        if branch:
            props["branch"] = branch
        features.append({
            "type": "Feature",
            "geometry": {"type": "LineString", "coordinates": simplified},
            "properties": props,
        })
        print(f"  -> {len(coords)} raw pts -> {len(simplified)} simplified pts", flush=True)
        time.sleep(0.4)

    fc = {"type": "FeatureCollection", "features": features}
    OUT.write_text(json.dumps(fc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"Wrote {OUT} ({OUT.stat().st_size:,} bytes, {len(features)} features)")


if __name__ == "__main__":
    main()
