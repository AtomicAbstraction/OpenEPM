#!/usr/bin/env python3
"""Run the owned real-OIDC qualification with one process owning its lifetime.

Environment and disposable-resource checks remain in the qualifier. Replacing
this launcher is essential: a parent subprocess.run kills its child on Ctrl-C,
which can terminate the child's mandatory cleanup before it finishes.
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import sys


def exec_qualification(output: Path, log: Path, environment: dict[str, str]) -> None:
    """Replace the caller; never supervise a resource-owning child with run()."""
    output, log = output.resolve(), log.resolve()
    if output == log:
        raise ValueError('Qualification output and log must be different files')
    if environment.get('EPM_TEST_REAL_OIDC_DISPOSABLE') != '1':
        raise ValueError('Explicit disposable opt-in required')
    qualifier = Path(__file__).resolve().parents[1] / 'tests/qualify_postgres_real_oidc.py'
    # Resolve/validate before redirecting so launch errors remain visible.
    if not qualifier.is_file() or not log.parent.is_dir():
        raise ValueError('Qualifier and log parent must exist')
    sys.stdout.flush()
    sys.stderr.flush()
    with log.open('w') as stream:
        os.dup2(stream.fileno(), sys.stdout.fileno())
        os.dup2(stream.fileno(), sys.stderr.fileno())
        os.execve(sys.executable,
                  [sys.executable, str(qualifier), '--output', str(output)],
                  environment)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--log', required=True, type=Path)
    arguments = parser.parse_args()
    exec_qualification(arguments.output, arguments.log, dict(os.environ))


if __name__ == '__main__':
    main()
