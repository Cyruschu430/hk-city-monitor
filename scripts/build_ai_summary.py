#!/usr/bin/env python3
r"""build_ai_summary.py - one short bilingual brief from data this project already publishes.

WHY THIS IS ALLOWED TO EXIST. An LLM is banned from the RUNTIME path, with exactly one
exception: "a future feature wants an LLM, it must be low-frequency (daily/weekly) with a small
context, and the frequency + context size get reported before it is added." Reported to the owner
2026-10-01, who halved the proposed frequency himself (12/24):

    runs        2/day  - cron `0 0,12 * * *` UTC = 08:00 and 20:00 HKT
    context     < 7 KB of JSON, the fields listed in SOURCES + LIVE_API (the script fails above that)
    output      ONE static file, `data/ai_summary.json`, published to the `live-data` branch
    runtime     zero model calls. The browser fetches a JSON file like any other panel.

WHAT IT DOES NOT DO. It computes nothing. Figures go in with their publishers' own field names and
timestamps, and the model is told to summarise only what it was handed. A model that invents a
number cannot be caught by the app, so the prompt forbids it, the output carries the model id, and
every input's timestamp ships beside the prose.

MEASURED 2026-10-01, and why the first version of this file was thrown away: the field names in it
were GUESSED. `berths_total` came back 0 against a real 120-berth file, so the first brief this
script could have produced would have said "no berths are vacant" - a false statement of exactly
the kind this project bans. The shapes below are read from the files, and where a producer's
vocabulary is unknown (a berth's vacancy is `Vacancy_tc`/`Vacancy_en`, values only known at
runtime) the script reports the VALUE HISTOGRAM rather than a count it would have to guess at.

Run:
    python3 scripts/build_ai_summary.py --dry-run      # print the exact context, call nothing
    python3 scripts/build_ai_summary.py --offline      # read the committed files, not live-data
    OPENROUTER_API_KEY=... python3 scripts/build_ai_summary.py --out data/ai_summary.json
"""
from __future__ import annotations

import argparse
import csv
import io
import re
import xml.etree.ElementTree as ET
import json
import os
import re
import sys
import urllib.error
import urllib.request
import time
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

HKT = timezone(timedelta(hours=8))
ROOT = Path(__file__).resolve().parent.parent
LIVE_BASE = "https://raw.githubusercontent.com/Cyruschu430/hk-city-monitor/live-data"

# Files whose committed copy is a SNAPSHOT with a cadence: read the live branch instead, or the
# brief describes a week-old city as if it were this morning. Their names match the three files
# live_cycle.sh publishes, and the fallback is a read of the same payload - which carries the
# publisher's own timestamp, so the brief shows its age rather than hiding it.
LIVE_FILES = ("aircraft.json", "berth_vacancy.json", "water_suspension.json")

# The whole context, and the ceiling it must stay under.
SOURCES = ("aircraft.json", "berth_vacancy.json", "water_suspension.json", "carpark_info.json", "baselines.json")
MAX_CONTEXT_BYTES = 7000

# Six additional LIVE sources (2026-10-03: "依家多了其他data, 會唔會可以多D insight").
# Fetched server-side straight from the publisher endpoints — no CORS on a GitHub runner, so the
# app's browser/proxy split does not apply here. Each is slimmed to a couple of fields; a source
# that cannot be reached is skipped with a warning, never fatal.
LIVE_API = {
    "ae_waiting": "https://www.ha.org.hk/opendata/aed/aedwtdata2-tc.json",
    "cp_queue": "https://secure1.info.gov.hk/immd/mobileapps/2bb9ae17/data/CPQueueTimeR.json",
    "aqhi": "https://dashboard.data.gov.hk/api/aqhi-individual?format=json",
    "wind_10min": "https://data.weather.gov.hk/weatherAPI/hko_data/regional-weather/latest_10min_wind.csv",
    "warnsum": "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=warnsum&lang=tc",
    "special_traffic": "https://resource.data.one.gov.hk/td/tc/specialtrafficnews.xml",
    # Added 2026-10-14 ("簡報依家多咗 feed"): the app gained beaches, tunnel journey times and
    # on-street sensor parking since the last brief, so the brief was describing a smaller city
    # than the dashboard shows. Same rule as the six above — the payload is slimmed to counts and
    # maxima the script computed, never a figure the model is asked to add up.
    "beach_grading": "https://cd.epic.epd.gov.hk/beachpsi/tc/beach2.rss",
    "journey_time": "https://resource.data.one.gov.hk/td/jss/Journeytimev2.xml",
    "sensor_parking": "https://resource.data.one.gov.hk/td/psiparkingspaces/occupancystatus/occupancystatus.csv",
}

# Official Hospital Authority bilingual A&E names (source: aedwtdata2-tc.json / aedwtdata2-en.json).
# Used so the LLM never guesses an English hospital name (e.g. translating 基督教聯合醫院 as
# "Christian Alliance Hospital" or 瑪嘉烈醫院 as "Margaret Hospital", observed 2026-10-14).
HOSP_NAMES_EN = {
    "雅麗氏何妙齡那打素醫院": "Alice Ho Miu Ling Nethersole Hospital",
    "明愛醫院": "Caritas Medical Centre",
    "廣華醫院": "Kwong Wah Hospital",
    "北區醫院": "North District Hospital",
    "北大嶼山醫院": "North Lantau Hospital",
    "東區尤德夫人那打素醫院": "Pamela Youde Nethersole Eastern Hospital",
    "博愛醫院": "Pok Oi Hospital",
    "威爾斯親王醫院": "Prince of Wales Hospital",
    "瑪嘉烈醫院": "Princess Margaret Hospital",
    "伊利沙伯醫院": "Queen Elizabeth Hospital",
    "瑪麗醫院": "Queen Mary Hospital",
    "律敦治醫院": "Ruttonjee Hospital",
    "長洲醫院": "St. John Hospital",
    "天水圍醫院": "Tin Shui Wai Hospital",
    "將軍澳醫院": "Tseung Kwan O Hospital",
    "屯門醫院": "Tuen Mun Hospital",
    "基督教聯合醫院": "United Christian Hospital",
    "仁濟醫院": "Yan Chai Hospital",
}

# Known mistranslations caught in production briefs — rejected via _Busy so the chain retries.
WRONG_EN_TERMS = (
    "Christian Alliance Hospital",
    "Margaret Hospital",
)

def _check_en_hospital_names(en_text: str) -> str | None:
    """Return the first offending mistranslated hospital name, or None."""
    for bad in WRONG_EN_TERMS:
        if bad == "Margaret Hospital":
            # Only flag bare "Margaret Hospital" (without "Princess " right before it).
            if re.search(r"(?<!Princess\s)Margaret Hospital", en_text):
                return bad
        elif bad in en_text:
            return bad
    return None

# Land control-point codes → names (TC and EN), so the brief never prints bare codes like HYW.
CP_NAMES = {
    "HYW": "香園圍", "HZM": "港珠澳大橋", "LMC": "落馬洲", "LSC": "落馬洲支線",
    "LWS": "羅湖", "MKT": "文錦渡", "SBC": "深圳灣", "STK": "沙頭角",
}
CP_NAMES_EN = {
    "HYW": "Heung Yuen Wai", "HZM": "Hong Kong-Zhuhai-Macao Bridge", "LMC": "Lok Ma Chau",
    "LSC": "Lok Ma Chau Spur Line", "LWS": "Lo Wu", "MKT": "Man Kam To",
    "SBC": "Shenzhen Bay", "STK": "Sha Tau Kok",
}

def _minutes(s: str) -> float:
    """'1 小時 30 分鐘' / '2.5 小時' / '少於 15 分鐘' → minutes, for ordering only."""
    s = s.replace("少於", "").replace("約", "").strip()
    h = re.search(r"(\d+(?:\.\d+)?)\s*小時", s)
    m = re.search(r"(\d+)\s*分鐘", s)
    return (float(h.group(1)) if h else 0) * 60 + (int(m.group(1)) if m else 0)

# MEASURED 2026-10-18 against the public model list (re-check before trusting the ids below:
# the free catalogue rotates — one entry here went 404 within 17 days) (openrouter.ai/api/v1/models needs no key):
# 462 models, 16 end in `:free`, and only 6 of those support `response_format` - which this script
# needs, because the panel renders fields rather than prose. The id this file originally carried
# (`deepseek/deepseek-chat-v3.1:free`) DOES NOT EXIST, so the first run would have died on a 400.
#
# A CHAIN, not a model. The first live run answered HTTP 429 - "temporarily rate-limited upstream,
# upstream_provider_shared_pool" - which is what the free tier is: a shared pool that is sometimes
# busy at the moment a cron fires. Retrying one model at 08:00 does not help; falling through the
# list does, and the output records which model actually answered rather than the one we asked for
# (a brief attributed to a model that did not write it is the kind of claim this project bans).
MODEL_CHAIN = (
    # FREE MODELS ONLY, owner's rule 2026-11-27: this is a free public dashboard, so not one link
    # in the chain may cost money. The paid DeepSeek key that used to sit first was removed —
    # reasoning: a paid link is a link that can silently turn the project into a bill the day a
    # card or a balance lapses, and the failure it produced (5 days of red runs behind one 402)
    # was worse than the 429s it was added to dodge.
    # ChatAnywhere first (added 2026-10-02): a dedicated key with its own quota, because the free
    # pool below answered 429 on every scheduled run for days. Provider by prefix - see PROVIDERS.
    "ca/gpt-4o-mini",
    "ca/deepseek-chat",
    # 2026-10-18: qwen3.8-27b:free is DELISTED (HTTP 404) — it was the 3rd link, so once
    # ca/* failed there was nothing usable behind them and the run died instead of
    # degrading. This id answered a real response_format call the same day.
    "nvidia/nemotron-3.5-super-vl:free",
    "google/gemma-4-31b-it:free",
    "google/gemma-4-26b-a4b-it:free",
    # Only reachable once GROQ_API_KEY exists; until then provider_of() + the empty-key guard skip it.
    "groq/llama-3.3-70b-versatile",
)
# Three more free models supported `response_format` on paper and returned an EMPTY body in
# practice (nemotron-3-super, dots-3-note-preview, lfm-2.5): measured 2026-10-01, all three came
# back with "did not return JSON: " and no content at all. They are out of the chain - a model
# that answers nothing costs a round-trip and hides the one that would have answered.
#
# ROUNDS because the pool is shared. The same measurement: all three remaining models answered
# HTTP 429 "temporarily rate-limited upstream, upstream_provider_shared_pool" at once, at 14:10
# UTC. A cron that fires at 08:00 or 20:00 HKT will sometimes land on a busy pool, so the job
# waits and tries the whole chain again rather than failing on the first pass. The ceiling is
# named: ROUNDS x len(MODEL_CHAIN) requests, ~2 minutes worst case, and NO brief is published
# when every attempt fails - the previous file stays and shows its own age, which is the honest
# degradation this project uses everywhere else.
ROUNDS = 2
ROUND_SLEEP_S = 20
DEFAULT_MODEL = MODEL_CHAIN[0]

PROMPT = """You are writing a short situational brief for a Hong Kong public-data dashboard.

RULES, in order of importance:
1. Use ONLY the numbers in DATA. Do not compute, extrapolate, or round differently, and never add
   a figure that is not there. If a number is missing, say nothing about it.
2. No advice, no predictions, no politics, no speculation about causes. Describe what the data
   shows, in the present tense.
3. You may add AT MOST ONE grounded cross-reference ("X is high while Y is light", across two data
   sources) — only when BOTH sides are numbers already in DATA, and you must name them. Never
   infer a cause the data does not show.
4. Work down this list and skip a level only when DATA holds nothing for it:
   (a) an active warning, suspension or closure; (b) a waiting time or a queue; (c) beach water
   quality, air quality, wind or rain; (d) flights, vessels, traffic, tunnel journey times;
   (e) berth, carpark or on-street sensor parking counts.
   The aircraft and berth counts on their own are NOT a brief — they are where a lazy summary
   stops, and every run of this job used to stop there.
5. Plain language a resident understands. No jargon, no "insights", no "leverage", no emoji.
6. Three or four sentences per language, under 80 words each. Never pad: a level with no data is
   left out rather than filled with filler.
7. The "en" field must contain NO Chinese characters. Copy official English names verbatim from
   DATA whenever provided (`hosp_en`, `point_en`, district names). Never invent or literally
   translate a Hong Kong hospital name (e.g. always United Christian Hospital, Princess Margaret
   Hospital, Caritas Medical Centre).
8. The data is public open data from Hong Kong government departments and public bodies.
9. "spoken_tc" and "spoken_en" are the SAME brief written to be READ ALOUD by a speech engine,
   and they are the fields a listener hears instead of the prose. Write every number as words
   (7.5 hours → 七個半鐘; 30 km/h → 時速三十公里), never as digits, and never as a symbol a voice
   would spell out — no "%", "/", "km/h", "AQHI" or department initials. For "spoken_tc", use
   natural Hong Kong Cantonese broadcast register (e.g. 而家、暫時、大約、要等), NOT copied
   written Mandarin prose, keep sentences short, and do not add facts missing from "tc"/"en".

Return ONLY JSON, no prose around it: {"tc": "<three or four sentences, Traditional Chinese, Cantonese register>", "en": "<the same brief in English, no Chinese characters>", "spoken_tc": "<the same brief, written for a Cantonese voice: numbers as words, no symbols or abbreviations>", "spoken_en": "<the same brief, written for an English voice>"}

DATA (verbatim from the publishers, with their own timestamps):
"""


def fetch(file: str) -> tuple[dict | None, str]:
    """(payload, where it came from). Live branch first for cadenced files, committed copy after."""
    if file in LIVE_FILES:
        try:
            req = urllib.request.Request(f"{LIVE_BASE}/{file}", headers={"User-Agent": "hkcm-ai-brief"})
            with urllib.request.urlopen(req, timeout=30) as res:
                return json.loads(res.read().decode()), "live-data"
        except (urllib.error.URLError, json.JSONDecodeError, TimeoutError) as exc:
            print(f"  WARN {file}: live branch unreachable ({exc}); using the committed snapshot", file=sys.stderr)
    path = ROOT / "data" / file
    if not path.exists():
        return None, "missing"
    try:
        return json.loads(path.read_text(encoding="utf-8")), "bundle"
    except (json.JSONDecodeError, OSError) as exc:
        print(f"  WARN {file}: unreadable ({exc})", file=sys.stderr)
        return None, "missing"


def slim(file: str, payload: dict) -> dict:
    """The fields worth quoting. Shapes read from the files on 2026-10-01 - see the module docstring
    for what guessing cost. A histogram replaces a count wherever the vocabulary is the producer's
    to choose."""
    if file == "aircraft.json":
        ac = payload.get("ac") or []
        # `alt_baro` is the string "ground" for an aircraft on the apron — read from the app's own
        # parser (web/src/lib/parsers.ts, `const onGround = rawAlt === "ground"`). The first version
        # of this file tested `a["ground"]`, which does not exist in the feed, and reported
        # 62 airborne / 0 on the ground against a real 49/13. Duplicating a rule is how two answers
        # to one question get shipped; the honest fix is to read the feed the way the app reads it.
        ground = [a for a in ac if a.get("alt_baro") == "ground"]
        return {
            "observed_ms": payload.get("now"),
            "aircraft": len(ac),
            "airborne": len(ac) - len(ground),
            "on_ground": len(ground),
        }
    if file == "berth_vacancy.json":
        props = [f.get("properties") or {} for f in payload.get("features") or []]
        # The producer's own words, counted. "使用中" / "Vacant" is their vocabulary; asking the
        # model to add these up itself is how a summary invents a number.
        return {
            "observed": max((p.get("LastUpdate") or "" for p in props), default=""),
            "berths": len(props),
            "by_status_tc": dict(Counter(p.get("Vacancy_tc") or "?" for p in props)),
        }
    if file == "water_suspension.json":
        counts = payload.get("counts") or {}
        return {
            "observed": payload.get("generated"),
            "active": counts.get("active", 0),
            "records": counts.get("records", 0),
            "districts": (payload.get("districts") or [])[:6],
        }
    if file == "carpark_info.json":
        return {"carparks_listed": len(payload.get("car_park") or [])}
    if file == "baselines.json":
        days = payload.get("days") or {}
        return {
            "metrics": sorted(days),
            "days_accumulated": {k: len(v) for k, v in days.items()},
        }
    return {}


def fetch_api(key: str, url: str):
    """Fetch one LIVE publisher endpoint. Returns decoded text for csv/xml, a parsed dict for JSON,
    or None when unreachable — a source that cannot be reached is skipped, never fatal."""
    try:
        req = urllib.request.Request(url, headers={"User-Agent": BROWSER_UA})
        with urllib.request.urlopen(req, timeout=25) as res:
            raw = res.read()
    except (urllib.error.URLError, TimeoutError) as exc:
        print(f"  WARN {key}: unreachable ({exc})", file=sys.stderr)
        return None
    # Sniff the body rather than keep a list of which sources are CSV or XML: the list grew by
    # three the day beaches, journey times and sensor parking were added, and a source that is
    # silently skipped for being "not JSON" is worse than one that fails loudly.
    text = raw.decode("utf-8-sig", errors="replace")
    if not text.lstrip()[:1] in ("{", "["):
        return text
    try:
        return json.loads(text)
    except json.JSONDecodeError as exc:
        print(f"  WARN {key}: not JSON ({exc})", file=sys.stderr)
        return None


def slim_api(key: str, payload) -> dict:
    """A couple of signal fields per LIVE source. Figures come straight out of the payload, or are a
    count/max over it — the script never hands the model a number it should add up itself."""
    if key == "ae_waiting":
        rows = payload.get("waitTime") or []
        by_wait = sorted(rows, key=lambda r: _minutes(str(r.get("t45p50") or "")), reverse=True)
        return {
            "observed": payload.get("updateTime"),
            "hospitals": len(rows),
            "longest": [
                {
                    "hosp": r.get("hospName"),
                    "hosp_en": HOSP_NAMES_EN.get(str(r.get("hospName") or ""), ""),
                    "t45p50": r.get("t45p50"),
                }
                for r in by_wait[:3]
            ],
        }
    if key == "cp_queue":
        open_pts = {c: v for c, v in (payload or {}).items()
                    if v.get("arrQueue", 99) < 95 or v.get("depQueue", 99) < 95}
        if not open_pts:
            return {"open": 0, "busiest": None}
        busiest = max(open_pts.items(), key=lambda kv: max(kv[1].get("arrQueue", 0), kv[1].get("depQueue", 0)))
        return {
            "open": len(open_pts),
            "busiest": {
                "point": CP_NAMES.get(busiest[0], busiest[0]),
                "point_en": CP_NAMES_EN.get(busiest[0], busiest[0]),
                "arr_min": busiest[1].get("arrQueue"),
                "dep_min": busiest[1].get("depQueue"),
            },
        }
    if key == "aqhi":
        rows = payload if isinstance(payload, list) else []
        top = max(rows, key=lambda r: int(r.get("aqhi") or 0), default=None)
        return {
            "stations": len(rows),
            "max": top.get("aqhi") if top else None,
            "risk": top.get("health_risk") if top else None,
            "observed": top.get("publish_date") if top else None,
        }
    if key == "wind_10min":
        rows = list(csv.DictReader(io.StringIO(payload)))
        gusts = []
        for r in rows:
            g = str(r.get("10-Minute Maximum Gust(km/hour)") or "").strip()
            if g.isdigit():
                gusts.append((r.get("Automatic Weather Station"), int(g)))
        top = max(gusts, key=lambda x: x[1]) if gusts else None
        return {
            "stations": len(rows),
            "max_gust_kmh": top,
            "observed": rows[0].get("Date time") if rows else None,
        }
    if key == "warnsum":
        return {"active": len(payload or {}), "names": [str(v.get("name") or k) for k, v in (payload or {}).items()]}
    if key == "special_traffic":
        return {"messages": payload.count("<message>")}
    if key == "beach_grading":
        # EPD publishes one RSS item per beach; the grade is in the title
        # ("…水質被評為一般(二級)"). Only the tally is handed on.
        items = ET.fromstring(payload).findall(".//item")
        # Named levels, not {"一": 23}: the first brief written from the bare keys said 二十七
        # beaches were level one while the feed said 23 (27 was a berth figure from another
        # source, so the figure check below could not tell them apart).
        grades: dict[str, int] = {}
        for it in items:
            m = re.search(r"\((一|二|三|四)級\)", it.findtext("title") or "")
            if m:
                key = {"一": "level_one", "二": "level_two", "三": "level_three", "四": "level_four"}[m.group(1)]
                grades[key] = grades.get(key, 0) + 1
        return {"beaches": len(items), "water_quality": grades,
                "observed": (items[0].findtext("pubDate") if items else None)}
    if key == "journey_time":
        # TD's journey-time indicators: one record per location/destination pair, with the
        # travel time and the sign colour (1 red, 2 amber, 3 green — same map as the app).
        recs = [e for e in ET.fromstring(payload).iter() if e.tag.split("}")[-1] == "jtis_journey_time"]
        band: dict[str, int] = {}
        observed = None

        def field(rec, tag):  # noqa: E306 - local helper
            return next((c.text for c in rec if c.tag.split("}")[-1] == tag), None)

        for r in recs:
            colour = field(r, "COLOUR_ID") or "?"
            band[colour] = band.get(colour, 0) + 1
            observed = field(r, "CAPTURE_DATE") or observed
        # Named bands, not the raw ids. TD's numbers mean red/amber/green on its own signs — the
        # same map the app draws — but "by_colour_id": {"1": 1} reads as a code, and the first
        # brief written from it said only that 83 segments "had been recorded" while one road was
        # showing a red sign. The pair ids ("SJ4>TMCLK") are dropped: TD's two location tables
        # carry no names, so a segment could only be quoted as initials.
        named = {"1": "serious_red", "2": "busy_amber", "3": "clear_green"}
        return {"segments": len(recs), "signs": {named.get(k, k): v for k, v in band.items()},
                "observed": observed}
    if key == "sensor_parking":
        rows = list(csv.DictReader(io.StringIO(payload)))
        status: dict[str, int] = {}
        stamp: datetime | None = None
        for r in rows:
            s = (r.get("OccupancyStatus") or "?").strip()
            status[s] = status.get(s, 0) + 1
            try:
                # The file mixes 12-hour stamps from different days. Comparing them as strings
                # picked 12/29/2025 as the newest and would have dated the brief to last year.
                at = datetime.strptime((r.get("OccupancyDateChanged") or "").strip(), "%m/%d/%Y %I:%M:%S %p")
            except ValueError:
                continue
            stamp = at if stamp is None or at > stamp else stamp
        return {"bays": len(rows), "status": status,
                "observed": stamp.strftime("%Y-%m-%d %H:%M") if stamp else None}
    return {}


_PRIORITY = (
    # The prompt walks a priority list - warnings, then waits, then air/wind, then movement, then
    # counts. A weak model mirrors the ORDER of what it is handed, so the data is handed in that
    # same order: the 00:52 brief led with water suspensions and then padded with aircraft, berth
    # and carpark counts while the A&E wait, the AQHI and the wind sat below them, unmentioned.
    # Same keys, same bytes, ordered the way the prompt already asks for them.
    "water_suspension.json",
    "special_traffic", "warnsum",
    "ae_waiting", "cp_queue", "beach_grading",
    "aqhi", "wind_10min",
    "journey_time", "aircraft.json",
    "berth_vacancy.json", "carpark_info.json", "sensor_parking",
    "baselines.json",
)


def build_context(offline: bool) -> tuple[dict, list[dict], list[str]]:
    facts, inputs, warnings = {}, [], []
    for file in SOURCES:
        payload, where = (None, "offline") if offline and file in LIVE_FILES else fetch(file)
        if payload is None:
            if not offline:
                path = ROOT / "data" / file
                payload = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
            if payload is None:
                warnings.append(f"{file}: absent")
                continue
            where = "bundle"
        s = slim(file, payload)
        if not s:
            warnings.append(f"{file}: shape not recognised - slim() needs a branch for it")
            continue
        facts[file] = s
        inputs.append({"file": file, "from": where, "observed": s.get("observed") or s.get("observed_ms")})
    for key, url in LIVE_API.items():
        payload = fetch_api(key, url)
        if payload is None:
            warnings.append(f"{key}: unreachable")
            continue
        s = slim_api(key, payload)
        if not s:
            warnings.append(f"{key}: shape not recognised")
            continue
        facts[key] = s
        inputs.append({"file": key, "from": "live-api", "observed": s.get("observed")})
    ordered = {k: facts[k] for k in sorted(facts, key=lambda k: _PRIORITY.index(k) if k in _PRIORITY else len(_PRIORITY))}
    return ordered, inputs, warnings


# TWO PROVIDERS, ONE SHAPE. A ChatAnywhere key was added on 2026-10-02 because the OpenRouter
# free pool answered 429 on every run for days. Both speak the OpenAI chat-completions protocol, so
# the only difference is the base URL and which environment variable holds the key - which means the
# fallback order can stay one visible list instead of two code paths.
#
# The provider is named by a PREFIX on the chain entry ("ca/gpt-4o-mini") rather than a second data
# structure: a tuple per model would touch the loop that walks the chain, and the loop is not what
# changed. An entry with no prefix is OpenRouter, so every existing id keeps working untouched.
#
# Host note, from ChatAnywhere's own docs (read 2026-10-02): api.chatanywhere.tech for a China route,
# api.chatanywhere.org abroad - and GitHub Actions runs in the US, so .org is the one that matters
# here. Their free tier is capped at 100 requests/day and 50,000 points/week; this job makes two
# requests a day. NOT VERIFIED YET: the exact free model ids - their README says the free tier covers
# "deepseek, gpt-3.5-turbo, embedding, gpt-4o series, gpt-5 series" but not the literal ids, so the
# first run with the key should hit GET /v1/models and the chain should be corrected from that.
BROWSER_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
             "(KHTML, like Gecko) Chrome/140.0 Safari/537.36")

PROVIDERS = {
    "openrouter": ("https://openrouter.ai/api/v1/chat/completions", "OPENROUTER_API_KEY"),
    "ca": ("https://api.chatanywhere.org/v1/chat/completions", "CHATANYWHERE_API_KEY"),
    # Groq added 2026-10-02 as a second escape hatch: OpenAI-compatible, free tier, no per-account
    # cap on how many keys you may create (ChatAnywhere refused a new key with "已超过当前 Key
    # 配额"). Wire it the same way - a prefix and one env var - so whichever key he can actually
    # obtain is a one-line change, not a second code path.
    "groq": ("https://api.groq.com/openai/v1/chat/completions", "GROQ_API_KEY"),
    # DeepSeek direct — DELIBERATELY EMPTY (owner's rule, 2026-11-27: free models only, this is a
    # free public dashboard). The mapping stays so the prefix is still understood, but no chain
    # entry names it, the workflow no longer passes its key, and the repository secret is deleted.
    # Do not add a paid model back here without an explicit instruction to spend money.
    "ds": ("https://api.deepseek.com/v1/chat/completions", "DEEPSEEK_API_KEY"),
}


def provider_of(model: str) -> tuple[str, str]:
    """Return (base_url, key env var) for a chain entry, and the bare model id to send."""
    name, _, bare = model.partition("/")
    if name in PROVIDERS:
        return (*PROVIDERS[name], bare)
    return (*PROVIDERS["openrouter"], model)


# The exception classes that mean "this model could not answer", as opposed to "we sent a bad
# request". ONLY _Busy keeps the chain walking, so this tuple is the difference between a fallback
# and a dead run: a bare TimeoutError escaped it on 2026-10-04 and killed the job on model #1 while
# five others went untried. Declared here, above its use, so the reader meets it before the except.
NET_ERRORS = (TimeoutError, urllib.error.URLError, OSError)


def is_edge_block(body: str) -> bool:
    """True when a 4xx body is an edge/CDN block page rather than the API's own error.

    The distinction decides whether a rejected request stops the run or walks the chain: "your key
    is wrong" is ours and must stop it; "I do not like your IP" is the edge's and must fall through
    to the next model. MEASURED 2026-10-02 - ChatAnywhere's Cloudflare answered the GitHub runner
    with `error code: 1010` while an ordinary host got 200, and because every non-429 4xx raised
    SystemExit, one provider's edge block killed the whole chain.

    Markers are taken from real block pages (Cloudflare challenge HTML, its 1010/1020 ban codes);
    a provider's own JSON error carries none of them. Ceiling: an API error body that happens to
    say "cloudflare" reads as an edge block, which costs one extra model attempt - not a lost run.
    """
    low = body.lower()
    return ("<html" in low or "<!doctype html" in low or "cloudflare" in low
            or "attention required" in low
            or "error code: 101" in low or "error code: 102" in low)


def call_model(model: str, context: str, key: str) -> dict:
    url, key_env, bare = provider_of(model)
    payload = {
        "model": bare,
        "messages": [{"role": "user", "content": PROMPT + context}],
        # 900, NOT 500. MEASURED 2026-11-27: with 500 the four bilingual fields (tc/en/spoken_tc/
        # spoken_en, ~80 words each) ran into the cap mid-string, so `json.loads` failed and the log
        # said "did not return JSON" — a truncation dressed up as a model that cannot follow
        # instructions, and it cost two providers in the chain before anyone read the body. The
        # reasoning-style models spend this budget on their trace first, which is the other way the
        # same cap produced `content: null`.
        "max_tokens": 900,
        "temperature": 0.2,
    }
    # `response_format: json_object` is an OpenAI/OpenRouter feature that ChatAnywhere does not
    # accept on this model: measured 2026-10-02, the same request returns 503 "模型无返回結果 ...
    # 輸入格式有誤" with it and 200 without it. The prompt asks for bare JSON and the parser below
    # is tolerant, so the flag is the only thing being dropped.
    if key_env == "OPENROUTER_API_KEY":
        payload["response_format"] = {"type": "json_object"}
    body = json.dumps(payload).encode()
    if key_env != "OPENROUTER_API_KEY":
        # A second provider supplies its own key; the caller still passes the OpenRouter one because
        # its signature is not what needed to change.
        key = os.environ.get(key_env, "").strip() or key
    # The Referer/X-Title pair is an OpenRouter attribution requirement and MUST NOT go to another
    # provider. Measured 2026-10-02: with them attached, ChatAnywhere answered 403 "error code: 1010"
    # - Cloudflare's banned-signature rule - while the identical request without them from the same
    # host returned 200. A provider-specific header sent to everybody is a provider-specific outage.
    headers = {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        # Python's default UA (Python-urllib/3.x) is refused by ChatAnywhere's edge with 403
        # "error code: 1010" - Cloudflare's banned-signature rule. Measured 2026-10-02 across five
        # variants of one request: default UA = 403, browser UA = 200, curl UA = 200. The UA is the
        # difference between a provider that answers and one that looks broken.
        "User-Agent": BROWSER_UA,
    }
    if key_env == "OPENROUTER_API_KEY":
        headers["HTTP-Referer"] = "https://hk-city-monitor.pages.dev"
        headers["X-Title"] = "HK City Monitor"
    req = urllib.request.Request(
        url,
        data=body,
        headers=headers,
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=90) as res:
            body_text = res.read().decode()
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode(errors="replace")[:200]
        # 429 (the shared free pool is busy) and 5xx (the provider hiccuped) are the model's
        # problem, not ours - try the next one. A 4xx that is NOT 429 is ours: a key that is not
        # allowed to call this model, or a malformed request. Retrying those six times would turn
        # a one-line configuration error into a mystery, so they stop the run.
        if exc.code == 429 or exc.code >= 500:
            raise _Busy(f"HTTP {exc.code}: {detail}") from exc
        # A BILLING, AUTH OR DELISTING failure is about THIS account or THIS model — the next link
        # in the chain can still answer, so it walks. MEASURED 2026-11-27: the paid DeepSeek key hit
        # `402 Insufficient Balance` and, because only 429/5xx/edge-403 walked, the run died on link
        # #1 while four working models sat behind it — every scheduled brief went red for five days
        # and the panel silently served a five-day-old summary. 404 is the same class (a delisted
        # `:free` model, measured 2026-10-18). 400/422 stay fatal: those mean OUR payload is wrong,
        # and retrying them across six models only turns one bug into a mystery.
        if exc.code in (401, 402, 404, 429) or exc.code >= 500:
            raise _Busy(f"HTTP {exc.code}: {detail}") from exc
        # A 403 from the EDGE is not our request being wrong - it is the CDN refusing this IP, the
        # same class of event as a 429, so it walks the chain. A 403 from the API itself (bad key)
        # still stops the run below.
        if exc.code == 403 and is_edge_block(detail):
            raise _Busy(f"edge block HTTP 403: {detail}") from exc
        # Name the provider that ACTUALLY refused. This line hardcoded "OpenRouter", so a 403 from
        # ChatAnywhere read as an OpenRouter block - it sent a whole session hunting the wrong
        # provider and nearly dropped a key that works. Derived from PROVIDERS so it cannot drift.
        who = next((k for k, v in PROVIDERS.items() if v[1] == key_env), "unknown provider")
        raise SystemExit(f"{who} HTTP {exc.code} for {model}: {detail}")
    except NET_ERRORS as exc:
        # A connection that times out or drops is the SAME class of event as a 429: the model, not
        # us. Measured 2026-10-04 - this escaped ask_chain() as a bare TimeoutError, so the run died
        # on the FIRST model and never reached the other five, which is the one thing the chain
        # exists to prevent. Every failure that means "no usable answer" must arrive as _Busy.
        raise _Busy(f"{type(exc).__name__}: {exc}") from exc
    try:
        payload = json.loads(body_text)
    except json.JSONDecodeError as exc:
        raise _Busy(f"non-JSON body: {body_text[:200]}") from exc
    try:
        text = (payload["choices"][0]["message"]["content"] or "").strip()
        finish = payload["choices"][0].get("finish_reason") or "?"
    except (KeyError, IndexError, TypeError) as exc:
        # A free proxy can answer 200 with an error object instead of choices; that is still "this
        # model produced nothing", not a crash.
        raise _Busy(f"unexpected response shape: {json.dumps(payload)[:200]}") from exc
    if not text:
        # `finish_reason` is the difference between "the model refused to answer" and "the model ran
        # out of budget mid-thought" — measured 2026-11-27 on a reasoning model, which spent all 500
        # output tokens on its trace and returned `content: null`.
        raise _Busy(f"empty content (finish_reason={finish}) — raise max_tokens if it is 'length'")
    if text.startswith("```"):
        text = text.strip("`").split("\n", 1)[-1].rsplit("```", 1)[0]
    try:
        out = json.loads(text)
    except json.JSONDecodeError as exc:
        raise _Busy(f"did not return JSON (finish_reason={finish}): {text[:200]}") from exc
    if not out.get("tc") or not out.get("en"):
        raise _Busy(f"incomplete brief: {out}")
    known = figures(context)
    for field in ("tc", "en", "spoken_tc", "spoken_en"):
        unbacked = figures(str(out.get(field) or "")) - known
        if unbacked:
            raise _Busy(f"{field} quotes figures the data does not carry: {sorted(unbacked)}")
    for field in ("en", "spoken_en"):
        bad_hosp = _check_en_hospital_names(str(out.get(field) or ""))
        if bad_hosp:
            raise _Busy(f"{field} mistranslated official hospital name: {bad_hosp}")
    return out


class _Busy(Exception):
    """The model was unavailable or unusable - try the next one."""




# --- the figures a brief may quote -------------------------------------------
# Rule 1 of the prompt forbids inventing a number, and on 2026-10-14 a brief said 二十七 beaches
# were rated level one while the feed said 23 — a reading of the same feed two minutes apart. The
# The prompt is not a guard, so the script now checks: every figure in the reply, digits or Chinese
# numerals, must be a figure that appears in the DATA handed to the model. Its limit, measured the
# same day: a figure that collides with another source's number passes (an invented "27 beaches"
# slipped through because 27 berths were vacant), so this catches the "figure from nowhere" class
# and not a misread one. Keys are therefore named for the model where it has to quote them.
# treated as unusable and the next model in the chain is asked (see _Busy), which is the same path
# a malformed reply already takes.
_CN = {"〇": 0, "零": 0, "一": 1, "二": 2, "兩": 2, "三": 3, "四": 4, "五": 5,
       "六": 6, "七": 7, "八": 8, "九": 9}
_CN_UNIT = {"十": 10, "百": 100, "千": 1000, "萬": 10000}


def _cn_int(text: str) -> int | None:
    """二十七 → 27, 四十 → 40, 五 → 5. None when the run is not a plain numeral."""
    total, section, seen = 0, 0, False
    for ch in text:
        if ch in _CN:
            section = _CN[ch]
            seen = True
        elif ch in _CN_UNIT:
            section = (section or 1) * _CN_UNIT[ch]
            total += section
            section = 0
            seen = True
    return total + section if seen else None


def figures(text: str) -> set[str]:
    """Every figure in a text: arabic digits as written, and Chinese numerals of two or more
    characters (二十七, 十八, 四十) as their value.

    SINGLE-character numerals are deliberately NOT read as figures. 一級 and 九龍 are the level
    name and the district, not the numbers 1 and 9 — reading them as figures rejected two correct
    replies the first time this guard ran. The cost is that a lone 五 written as a word is
    unchecked; the win is that the guard does not cry wolf on the brief's own vocabulary.
    """
    out = set(re.findall(r"\d+", text))
    for run in re.findall(r"[〇零一二兩三四五六七八九十百千萬]{2,}", text):
        val = _cn_int(run)
        if val is not None:
            out.add(str(val))
    return out


def ask_chain(context: str) -> tuple[dict, str, list[str]]:
    # The pre-flight check is "is ANY provider's key set", not "is OpenRouter's". Measured
    # 2026-10-02: with only CHATANYWHERE_API_KEY present the script refused to run - and that is the
    # one key that works, because ChatAnywhere's Cloudflare answers the GitHub runner with 403
    # (code 1010) while an ordinary host gets 200. A guard that names one provider is a guard that
    # stops working the day the chain gains a second one.
    keys = {env: os.environ.get(env, "").strip() for _, env in PROVIDERS.values()}
    if not any(keys.values()):
        raise SystemExit(
            "No provider key is set. Add at least one as a repository secret:\n"
            + "\n".join(f"  gh secret set {env} --repo Cyruschu430/hk-city-monitor"
                        for _, env in PROVIDERS.values())
            + "\nThe script refuses to write a brief without one rather than publishing an empty panel."
        )
    key = keys.get("OPENROUTER_API_KEY", "")
    # Entries whose provider has no key are dropped rather than attempted: a 401 from a provider
    # nobody configured is a wasted round trip and a log line that points at the wrong thing.
    allowed = {env for env, val in keys.items() if val}
    # HKCM_AI_MODEL, when set, is tried FIRST and the chain follows: a repo variable can point at a
    # new model the day the old one dies, without a commit.
    chain = list(dict.fromkeys([m for m in [os.environ.get("HKCM_AI_MODEL") or ""] if m] + list(MODEL_CHAIN)))
    chain = [m for m in chain if provider_of(m)[1] in allowed]
    tried: list[str] = []
    for rnd in range(1, ROUNDS + 1):
        if rnd > 1:
            print(f"  round {rnd}: waiting {ROUND_SLEEP_S}s for the shared pool", file=sys.stderr)
            time.sleep(ROUND_SLEEP_S)
        for model in chain:
            try:
                return call_model(model, context, key), model, tried
            except _Busy as exc:
                tried.append(f"round {rnd} {model}: {exc}")
                print(f"  busy {model}: {exc}", file=sys.stderr)
    raise SystemExit("every model in the chain was unavailable:\n  " + "\n  ".join(tried))


def brief_age_hours(payload: dict) -> float | None:
    """Hours since the published brief was generated, or None when it cannot be read."""
    try:
        when = datetime.fromisoformat(str(payload["generated"]))
    except (KeyError, ValueError):
        return None
    return (datetime.now(HKT) - when).total_seconds() / 3600


def published_brief() -> dict | None:
    """The brief currently on the live-data branch, or None when it cannot be read.

    Read through the GitHub API rather than raw.githubusercontent.com: raw sits behind a CDN with a
    few minutes of cache, so the age check could read a brief that had already been replaced and
    regenerate one that was there - measured 2026-10-03, two runs four minutes apart, the second
    logged "wrote" when it should have logged "skip". Raw stays as the fallback.
    """
    urls = (
        "https://api.github.com/repos/Cyruschu430/hk-city-monitor/contents/ai_summary.json?ref=live-data",
        f"{LIVE_BASE}/ai_summary.json",
    )
    for url in urls:
        try:
            req = urllib.request.Request(
                url,
                headers={"User-Agent": "hkcm-ai-brief", "Accept": "application/vnd.github.raw"},
            )
            with urllib.request.urlopen(req, timeout=20) as res:
                return json.loads(res.read().decode())
        except (urllib.error.URLError, json.JSONDecodeError, TimeoutError):
            continue
    return None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data/ai_summary.json")
    ap.add_argument("--dry-run", action="store_true", help="print the context and stop")
    ap.add_argument("--offline", action="store_true", help="ignore the live-data branch")
    ap.add_argument(
        "--skip-if-fresh",
        type=float,
        default=0.0,
        metavar="HOURS",
        help="exit 0 without calling the model when the published brief is younger than this",
    )
    ap.add_argument("--self-test", action="store_true", help="assert the freshness rule and exit")
    args = ap.parse_args()

    if args.self_test:
        # The freshness rule, asserted rather than trusted: a brief from now is fresh, one from
        # eight hours ago is not, and an unreadable timestamp is not fresh either (unknown must
        # never read as "no need to work").
        now = datetime.now(HKT)
        assert brief_age_hours({"generated": now.isoformat()}) is not None
        assert brief_age_hours({"generated": (now - timedelta(hours=8)).isoformat()}) > 6.0
        assert brief_age_hours({"generated": "not a date"}) is None
        # The figure guard, on the case that shipped a wrong number (23 in the feed, 二十七 in
        # the brief) and on the words that must NOT be read as figures.
        assert _cn_int("二十七") == 27 and _cn_int("四十") == 40 and _cn_int("五") == 5
        assert "27" in figures("有二十七個海灘")
        # The 27 IS the fault: the feed said 23 — the guard must flag it, not accept it.
        assert figures("有二十七個海灘") - figures("一級 23, 二級 17") == {"27"}
        assert not (figures("一級 23") - figures("一級 23, 二級 17"))
        assert figures("二級 99") - figures("一級 23, 二級 17") == {"99"}
        assert brief_age_hours({}) is None
        # The chain only walks on _Busy, so every "cannot answer" class has to be in NET_ERRORS.
        # Narrowing that tuple back to HTTPError-only is exactly the 2026-10-04 dead run.
        assert issubclass(TimeoutError, NET_ERRORS)
        assert issubclass(urllib.error.URLError, NET_ERRORS)
        assert issubclass(ConnectionResetError, NET_ERRORS)
        # An edge block must walk the chain; the provider's own error must not. Asserted on real
        # bodies, because the decision is a body-string test and a narrowed marker list compiles
        # fine while silently killing a provider.
        assert is_edge_block("<!DOCTYPE html><html><head><title>Attention Required!") is True
        assert is_edge_block('{"error":{"message":"error code: 1010"}}') is True
        assert is_edge_block('{"error":{"message":"invalid api key"}}') is False
        assert is_edge_block('{"error":{"code":401,"message":"No auth credentials found"}}') is False
        # Asserting the tuple is not enough - someone can narrow the except clause and leave the
        # tuple intact. Provoke the failure for real: a refused connection is the same class of
        # event as the timeout that killed the 2026-10-04 run, needs no key and no network.
        real_provider = provider_of
        globals()["provider_of"] = lambda m: ("http://127.0.0.1:9/v1/chat/completions", "_SELFTEST_KEY", m)
        try:
            try:
                call_model("selftest/model", "{}", "selftest")
            except _Busy:
                pass
            except BaseException as exc:                      # noqa: BLE001 - the point of the check
                raise SystemExit(f"SELF-TEST FAILED: a dead connection escaped as "
                                 f"{type(exc).__name__}: {exc} - the chain would die on model #1")
            else:
                raise SystemExit("SELF-TEST FAILED: call_model returned without a model answering")
        finally:
            globals()["provider_of"] = real_provider
        # PROVOKE the edge block, do not assert the classifier's string list: a narrowed marker
        # list compiles and passes an assert-only check while still killing a provider in
        # production. A local server answering 403 with Cloudflare's block page exercises the whole
        # branch - urllib raising, exc.read() yielding the body, the classifier firing, _Busy
        # reaching the chain.
        import threading
        from http.server import BaseHTTPRequestHandler, HTTPServer

        class _Blocked(BaseHTTPRequestHandler):
            def do_POST(self):                                # noqa: N802 - stdlib naming
                body = (b"<!DOCTYPE html><html><head><title>Attention Required! | Cloudflare"
                        b"</title></head><body>error code: 1010</body></html>")
                self.send_response(403)
                self.send_header("Content-Type", "text/html; charset=UTF-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):              # keep the self-test output clean
                pass

        srv = HTTPServer(("127.0.0.1", 0), _Blocked)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        globals()["provider_of"] = lambda m: (
            f"http://127.0.0.1:{srv.server_port}/v1/chat/completions", "_SELFTEST_KEY", m)
        try:
            try:
                call_model("selftest/model", "{}", "selftest")
            except _Busy:
                pass
            except BaseException as exc:                       # noqa: BLE001 - the point of the check
                raise SystemExit(f"SELF-TEST FAILED: an edge 403 escaped as {type(exc).__name__}: "
                                 f"{exc} - one provider's CDN would still kill the chain")
            else:
                raise SystemExit("SELF-TEST FAILED: an edge 403 was treated as a brief")
        finally:
            srv.shutdown()
            globals()["provider_of"] = real_provider
        print("SELF-TEST OK  freshness rule holds (fresh / 8h-old / unreadable / missing); "
              "network failures stay inside the chain; an edge 403 walks the chain while a "
              "provider's own error stops it")
        return 0

    if args.skip_if_fresh > 0:
        prev = published_brief()
        age = brief_age_hours(prev) if prev else None
        if age is not None and age < args.skip_if_fresh:
            # The pool is shared and sometimes busy (a whole chain answered 429 at 14:11 UTC on
            # 2026-10-01). The cron therefore fires more often than the brief should be rebuilt:
            # an attempt that finds a recent brief leaves it alone, so the PUBLISHED frequency
            # stays the two a day that were reported, while a failed attempt gets another chance
            # half an hour later instead of losing the slot entirely.
            #
            # The publish step uploads whatever `--out` holds, and in a CI checkout that file is
            # the COMMITTED snapshot - days old. Returning here without writing it made a
            # "nothing to do" run OVERWRITE the fresh brief it had just read from live-data, so
            # each skip undid the run before it and the panel sat on a two-day-old timestamp
            # while the workflow reported success. The age check reads live-data and the publish
            # reads the checkout; writing the brief that was read makes the two agree, and the
            # publish becomes the no-op this path claims to be.
            path = ROOT / args.out
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(prev, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
            print(f"skip     published brief is {age:.1f}h old (< {args.skip_if_fresh}h) - nothing to do")
            # Tell the workflow a skip happened, so it can SKIP THE PUBLISH STEP TOO. Republishing
            # an unchanged brief is a no-op on the DATA but not on the JOB: the publish can fail on
            # its own (the shared-runner contents-API 403, 2026-10-05) and that turned a "nothing to
            # do" run red, which is why the brief read as constantly broken. Unset outside CI, hence
            # the guarded read rather than a required one.
            gh_out = os.environ.get("GITHUB_OUTPUT")
            if gh_out:
                with open(gh_out, "a", encoding="utf-8") as fh:
                    fh.write("skipped=true\n")
            return 0

    facts, inputs, warnings = build_context(args.offline)
    for w in warnings:
        print(f"  WARN {w}", file=sys.stderr)
    if not facts:
        raise SystemExit("no usable input files - run this from the repo root")
    context = json.dumps(facts, ensure_ascii=False, indent=1)
    print(f"inputs   {len(facts)} file(s) from {', '.join(sorted({i['from'] for i in inputs}))}")
    print(f"context  {len(context.encode())} bytes (ceiling {MAX_CONTEXT_BYTES})")
    if len(context.encode()) > MAX_CONTEXT_BYTES:
        raise SystemExit(
            "context grew past the reported ceiling. Do not raise the ceiling silently: the "
            "frequency and the context size were reported to the owner before this job was added, "
            "and a new report is required when either changes."
        )
    for i in inputs:
        print(f"  {i['file']:24s} from {i['from']:9s} observed {i['observed']}")

    if args.dry_run:
        print("\n--- context the model would receive ---")
        print(context)
        print("--- end (model NOT called) ---")
        return 0

    # `or`, not a default argument: a repo variable that exists but is empty (`vars.X` when
    # unset) returns "" and would be sent as a model id.
    brief, model, tried = ask_chain(context)
    if tried:
        print(f"note    {len(tried)} model(s) were busy first")
    out = {
        "generated": datetime.now(HKT).isoformat(timespec="seconds"),
        "model": model,
        # On the panel: a summary a reader cannot attribute is a claim without a source, which is
        # the one thing this project does not ship.
        "provenance": {
            "generator": "LLM summary of published open data",
            "inputs": inputs,
            "frequency": "2x daily (08:00, 20:00 HKT)",
            "disclaimer": "AI-generated from the figures above. It is not analysis, not advice, and not an official notice.",
        },
        "brief": brief,
    }
    path = ROOT / args.out
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"wrote    {args.out} ({path.stat().st_size} bytes)")
    print(f"tc       {brief['tc']}")
    print(f"en       {brief['en']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
