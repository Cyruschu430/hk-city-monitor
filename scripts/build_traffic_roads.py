#!/usr/bin/env python3
"""build_traffic_roads.py — Build compact GeoJSON for Hong Kong's ~4,500 live-monitored
Transport Department road segments by joining:
  - TD Road Network (2nd Generation) CENTERLINE.kmz (`ROUTE_ID`, `STREET_CNAME`, `STREET_ENAME`)
  - TD Traffic Speeds of Road Network Segments (`irnAvgSpeed-all.xml`, `<segment_id>`)

Output: `data/traffic_roads.geojson` (only segments present in the live 2-min speed feed,
simplified with 4m Douglas-Peucker tolerance & 5-decimal WGS84 coordinates so it loads in <150ms).
"""
from __future__ import annotations

import json
import math
import os
import re
import sys
import urllib.request
import zipfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT_PATH = os.path.join(ROOT, "data", "traffic_roads.geojson")
IRN_SPEED_URL = "https://resource.data.one.gov.hk/td/traffic-detectors/irnAvgSpeed-all.xml"
CENTERLINE_URL = "https://static.data.gov.hk/td/road-network-v2/CENTERLINE.kmz"
UA = "hk-city-monitor/2.2 (+https://github.com/Cyruschu430/hk-city-monitor)"


def rdp_simplify(pts: list[tuple[float, float]], eps: float) -> list[tuple[float, float]]:
    if len(pts) <= 2:
        return pts
    x1, y1 = pts[0]
    x2, y2 = pts[-1]
    dx, dy = x2 - x1, y2 - y1
    denom = math.hypot(dx, dy)
    max_d = -1.0
    idx = 0
    for i in range(1, len(pts) - 1):
        px, py = pts[i]
        if denom == 0.0:
            d = math.hypot(px - x1, py - y1)
        else:
            d = abs(dy * px - dx * py + x2 * y1 - y2 * x1) / denom
        if d > max_d:
            max_d = d
            idx = i
    if max_d > eps:
        left = rdp_simplify(pts[: idx + 1], eps)
        right = rdp_simplify(pts[idx:], eps)
        return left[:-1] + right
    return [pts[0], pts[-1]]


def parse_coords(raw: str) -> list[list[float]]:
    pts: list[tuple[float, float]] = []
    for token in raw.strip().split():
        parts = token.split(",")
        if len(parts) < 2:
            continue
        try:
            lon = float(parts[0])
            lat = float(parts[1])
        except ValueError:
            continue
        if 113.7 <= lon <= 114.6 and 22.05 <= lat <= 22.65:
            pts.append((lon, lat))
    if len(pts) < 2:
        return []
    simp = rdp_simplify(pts, 0.000045)  # ~5m tolerance
    return [[round(lon, 5), round(lat, 5)] for lon, lat in simp]


def clean_str(val: str) -> str:
    s = val.strip()
    if s in ("", "-99", "–９９", "&lt;Null&gt;", "<Null>", "Null", "NULL"):
        return ""
    return s


def main() -> int:
    kmz_arg = sys.argv[1] if len(sys.argv) > 1 else ""
    req = urllib.request.Request(IRN_SPEED_URL, headers={"User-Agent": UA})
    xml_txt = urllib.request.urlopen(req, timeout=25).read().decode("utf-8", "replace")
    live_ids = set(re.findall(r"<segment_id>(\d+)</segment_id>", xml_txt))
    print(f"Live irnAvgSpeed segment_ids: {len(live_ids):,}")

    kmz_path = kmz_arg
    tmp_created = False
    if not kmz_path or not os.path.exists(kmz_path):
        import tempfile

        fd, kmz_path = tempfile.mkstemp(prefix="hkcm-centerline-", suffix=".kmz")
        os.close(fd)
        tmp_created = True
        print("Downloading TD CENTERLINE.kmz (~124 MB)...")
        req2 = urllib.request.Request(CENTERLINE_URL, headers={"User-Agent": UA})
        with urllib.request.urlopen(req2, timeout=180) as r, open(kmz_path, "wb") as out:
            while True:
                chunk = r.read(1 << 20)
                if not chunk:
                    break
                out.write(chunk)

    rid_re = re.compile(r"<td>ROUTE_ID</td>\s*<td>(\d+)</td>")
    en_re = re.compile(r"<td>STREET_ENAME</td>\s*<td>([^<]*)</td>")
    tc_re = re.compile(r"<td>STREET_CNAME</td>\s*<td>([^<]*)</td>")
    rnum_re = re.compile(r"<td>ROUTE_NUM</td>\s*<td>([^<]*)</td>")
    coord_re = re.compile(r"<coordinates>\s*([^<]+?)\s*</coordinates>")

    features: list[dict] = []
    seen: set[str] = set()
    try:
        with zipfile.ZipFile(kmz_path) as zf:
            kml_name = [n for n in zf.namelist() if n.lower().endswith(".kml")][0]
            with zf.open(kml_name) as f:
                buf = ""
                for raw in f:
                    line = raw.decode("utf-8", "replace")
                    if "<Placemark" in line:
                        buf = line
                    elif buf:
                        buf += line
                        if "</Placemark>" in line:
                            m_rid = rid_re.search(buf)
                            if m_rid:
                                sid = m_rid.group(1)
                                if sid in live_ids and sid not in seen:
                                    blocks = coord_re.findall(buf)
                                    lines = [parse_coords(b) for b in blocks]
                                    lines = [ln for ln in lines if len(ln) >= 2]
                                    if lines:
                                        seen.add(sid)
                                        m_tc = tc_re.search(buf)
                                        m_en = en_re.search(buf)
                                        m_rn = rnum_re.search(buf)
                                        props: dict[str, str] = {"id": sid}
                                        tc = clean_str(m_tc.group(1)) if m_tc else ""
                                        en = clean_str(m_en.group(1)) if m_en else ""
                                        rn = clean_str(m_rn.group(1)) if m_rn else ""
                                        if tc:
                                            props["tc"] = tc
                                        if en:
                                            props["en"] = en
                                        if rn:
                                            props["rt"] = rn
                                        geom = (
                                            {"type": "LineString", "coordinates": lines[0]}
                                            if len(lines) == 1
                                            else {"type": "MultiLineString", "coordinates": lines}
                                        )
                                        features.append({"type": "Feature", "geometry": geom, "properties": props})
                            buf = ""
    finally:
        if tmp_created and os.path.exists(kmz_path):
            os.remove(kmz_path)

    fc = {
        "type": "FeatureCollection",
        "source": "HKSAR Transport Department Road Network (2nd Generation) CENTERLINE.kmz",
        "features": features,
    }
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as out:
        json.dump(fc, out, ensure_ascii=False, separators=(",", ":"))
    size_kb = os.path.getsize(OUT_PATH) / 1024
    print(f"OK wrote {OUT_PATH}: {len(features):,} road segments ({size_kb:.1f} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
