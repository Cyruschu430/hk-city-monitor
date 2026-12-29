#!/usr/bin/env python3
"""fast_feeder.py — Optional VPS 15–30s fast-feeder for HK City Monitor 2.0.

Pushes high-frequency live aviation (ADS-B) and maritime (AIS) JSON snapshots
to Cloudflare R2 (or falls back to the public `live-data` GitHub branch when
R2 credentials are unset). Open-source forks need NO VPS at all — they run
zero-config on Worker Cron + GitHub Actions `live-data`.

Environment variables (for R2 S3-compatible upload, optional):
  R2_ENDPOINT_URL     e.g. https://<account_id>.r2.cloudflarestorage.com
  R2_BUCKET           e.g. hkcm-pulse
  R2_ACCESS_KEY_ID
  R2_SECRET_ACCESS_KEY
  FEED_INTERVAL_S     default 20 (seconds between ADS-B pushes)
  AIS_EVERY_N         default 6  (poll AIS every N aviation cycles)

Usage:
  python3 scripts/fast_feeder.py --once
  python3 scripts/fast_feeder.py            # continuous daemon
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DATA = ROOT / "data"


def upload_r2(local_path: Path, object_key: str) -> bool:
    endpoint = os.environ.get("R2_ENDPOINT_URL", "").strip()
    bucket = os.environ.get("R2_BUCKET", "").strip()
    ak = os.environ.get("R2_ACCESS_KEY_ID", "").strip()
    sk = os.environ.get("R2_SECRET_ACCESS_KEY", "").strip()
    if not (endpoint and bucket and ak and sk):
        return False
    try:
        import boto3  # type: ignore
    except ImportError:
        print("WARN boto3 not installed — run `pip install boto3` for R2 uploads", file=sys.stderr)
        return False
    s3 = boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=ak,
        aws_secret_access_key=sk,
        region_name="auto",
    )
    s3.upload_file(
        str(local_path),
        bucket,
        object_key,
        ExtraArgs={
            "ContentType": "application/json; charset=utf-8",
            "CacheControl": "public, max-age=15, s-maxage=15",
        },
    )
    print(f"R2   uploaded {object_key} ({local_path.stat().st_size:,} bytes)")
    return True


def run_script(name: str) -> bool:
    r = subprocess.run([sys.executable, str(HERE / name)], cwd=str(ROOT))
    return r.returncode == 0


def cycle(include_ais: bool, publish_github: bool) -> int:
    ok_ac = run_script("collect_aircraft.py")
    if ok_ac:
        upload_r2(DATA / "aircraft.json", "live/aircraft.json")
    ok_ais = True
    if include_ais and os.environ.get("VESSELAPI_KEY", "").strip():
        ok_ais = run_script("collect_vessels.py")
        if ok_ais:
            upload_r2(DATA / "vessels.json", "live/vessels.json")
    if publish_github:
        files = ["data/aircraft.json"]
        if include_ais and (DATA / "vessels.json").exists():
            files.append("data/vessels.json")
        subprocess.run([sys.executable, str(HERE / "publish_live.py"), *files], cwd=str(ROOT))
    return 0 if (ok_ac and ok_ais) else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--publish-github", action="store_true", help="also push to live-data branch")
    args = ap.parse_args()

    interval = max(15, int(os.environ.get("FEED_INTERVAL_S", "20")))
    ais_every = max(1, int(os.environ.get("AIS_EVERY_N", "6")))
    if args.once:
        return cycle(include_ais=True, publish_github=args.publish_github)

    n = 0
    while True:
        started = time.monotonic()
        cycle(include_ais=(n % ais_every == 0), publish_github=args.publish_github)
        n += 1
        sleep_s = max(1.0, interval - (time.monotonic() - started))
        time.sleep(sleep_s)


if __name__ == "__main__":
    raise SystemExit(main())
