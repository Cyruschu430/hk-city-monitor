#!/usr/bin/env python3
"""build_audio_brief.py — Pre-render natural Hong Kong Cantonese audio for the static City Brief.

Reads `brief.spoken_tc` from `data/ai_summary.json` and synthesizes a compact static audio file
(`data/ai_summary_tc.mp3`) using Microsoft Edge's free `zh-HK-HiuMaanNeural` Cantonese voice via
`edge-tts` (zero API key, zero runtime browser cost).

Degrades gracefully with exit 0 if `edge-tts` is not installed, so forks and offline builds stay
green.

Usage:
  pip install edge-tts   # optional
  python3 scripts/build_audio_brief.py
"""
from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
IN_PATH = ROOT / "data" / "ai_summary.json"
OUT_PATH = ROOT / "data" / "ai_summary_tc.mp3"
VOICE = "zh-HK-HiuMaanNeural"


async def synthesize(text: str, out_path: Path) -> None:
    import edge_tts  # type: ignore

    comm = edge_tts.Communicate(text=text, voice=VOICE, rate="+0%")
    await comm.save(str(out_path))


def main() -> int:
    if not IN_PATH.exists():
        print(f"WARN {IN_PATH} missing — skipped audio brief", file=sys.stderr)
        return 0
    payload = json.loads(IN_PATH.read_text(encoding="utf-8"))
    spoken = str((payload.get("brief") or {}).get("spoken_tc") or "").strip()
    if not spoken:
        print("WARN spoken_tc empty — skipped audio brief", file=sys.stderr)
        return 0
    try:
        asyncio.run(synthesize(spoken, OUT_PATH))
    except ImportError:
        print("SKIP edge-tts not installed (`pip install edge-tts` to render Cantonese audio)", file=sys.stderr)
        return 0
    except Exception as exc:  # noqa: BLE001
        print(f"WARN audio brief failed ({exc}) — keeping text brief intact", file=sys.stderr)
        return 0
    print(f"OK   wrote {OUT_PATH.name} ({OUT_PATH.stat().st_size:,} bytes) using {VOICE}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
