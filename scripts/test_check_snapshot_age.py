#!/usr/bin/env python3
"""A fetch stamp newer than the last commit keeps a snapshot inside its window.

No network, no git: last_commit_date is stubbed.
"""
import importlib.util
import json
import os
import tempfile
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("csa", os.path.join(HERE, "check_snapshot_age.py"))
csa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(csa)

path = "data/lcsd_facilities.geojson"
cwd = os.getcwd()
with tempfile.TemporaryDirectory() as tmp:
    os.chdir(tmp)
    try:
        os.makedirs("data")
        csa.last_commit_date = lambda p: date(2020, 1, 1)

        assert csa.snapshot_date(path) == date(2020, 1, 1), "no stamp falls back to commit date"

        with open(csa.STAMPS_PATH, "w") as fh:
            json.dump({path: date.today().isoformat()}, fh)
        assert csa.snapshot_date(path) == date.today(), "stamp newer than the commit wins"

        with open(csa.STAMPS_PATH, "w") as fh:
            json.dump({path: "2020-06-01"}, fh)
        assert csa.snapshot_date(path) == date(2020, 6, 1), "stamp still wins when only newer"

        with open(csa.STAMPS_PATH, "w") as fh:
            fh.write("{broken")
        assert csa.snapshot_date(path) == date(2020, 1, 1), "corrupt stamp falls back"
    finally:
        os.chdir(cwd)
print("ok")
