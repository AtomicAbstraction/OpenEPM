#!/usr/bin/env python3
"""Run the public repository's explicit portable source-contract suite.

Native database/browser qualification is separate. This runner removes ambient
test database opt-ins so source checks cannot attach to a developer database.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    for name in tuple(os.environ):
        if name.startswith("EPM_TEST_"):
            os.environ.pop(name)
    sys.path.insert(0, str(ROOT))
    sys.path.insert(1, str(ROOT / "tests"))
    manifest = json.loads((ROOT / "deploy/release/public-tests.manifest.json").read_text())
    modules = manifest.get("modules")
    if (manifest.get("format") != "openepm-public-tests-v1"
            or not isinstance(modules, list) or not modules
            or len(set(modules)) != len(modules)
            or any(not isinstance(name, str) or not name.startswith("tests.test_")
                   for name in modules)):
        raise ValueError("Invalid public source test manifest")
    missing = [name for name in manifest["files"] if not (ROOT / name).is_file()]
    if missing:
        raise ValueError("Public test dependencies are absent: " + ", ".join(missing))
    suite = unittest.defaultTestLoader.loadTestsFromNames(modules)
    result = unittest.TextTestRunner(verbosity=1).run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(main())
