#!/usr/bin/env python3
"""CLI for sanitized secret and sensitive-artifact scanning."""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from secret_scanner import (
    FindingStore,
    finalize_findings,
    scan_current_tracked,
    scan_diff,
    scan_history,
    scan_paths,
    scan_staged,
    should_fail,
    summarize,
    write_report,
)


def main() -> int:
    parser = argparse.ArgumentParser(description="Scan source or artifacts for secrets without exposing raw values.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--current", action="store_true", help="scan current tracked files")
    mode.add_argument("--staged", action="store_true", help="scan staged file contents")
    mode.add_argument("--history", action="store_true", help="scan all reachable Git object blobs")
    mode.add_argument("--paths", dest="use_paths", action="store_true", help="scan explicit files/directories supplied as positional paths")
    parser.add_argument("--diff-base", help="scan files changed since the merge-base with this ref")
    parser.add_argument("scan_inputs", nargs="*", help="explicit files/directories for --paths")
    parser.add_argument("--repo-root", default=".", help="repository root")
    parser.add_argument("--known-findings", default="scripts/security/known-exposures.json", help="sanitized known-findings registry")
    parser.add_argument("--json-output", help="write machine-readable report to this path instead of stdout")
    parser.add_argument("--fail-on", choices=["new", "any", "known", "never"], default="new", help="new: unregistered findings; any: including known findings; known: force tracked exposures to fail; never: report only")
    args = parser.parse_args()

    cwd = Path(args.repo_root).resolve()
    store = FindingStore()

    if args.staged:
        scan_mode = "staged"
        scanned = scan_staged(cwd, store)
    elif args.history:
        scan_mode = "history"
        scanned = scan_history(cwd, store)
    elif args.diff_base:
        scan_mode = "diff"
        scanned = scan_diff(cwd, args.diff_base, store)
    elif args.use_paths:
        scan_mode = "paths"
        scanned = scan_paths(cwd, args.scan_inputs, store)
    else:
        scan_mode = "current"
        scanned = scan_current_tracked(cwd, store)

    known_path = Path(args.known_findings)
    if not known_path.is_absolute():
        known_path = cwd / known_path
    rows = finalize_findings(store, known_path)
    summary = summarize(rows, scanned, store.skipped_large, scan_mode)
    output = Path(args.json_output).resolve() if args.json_output else None
    write_report(output, summary, rows, store.skipped_large)

    if should_fail(rows, args.fail_on):
        print(f"secret-scan: actionable findings present (mode={scan_mode}, fail_on={args.fail_on}); see sanitized JSON report", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
