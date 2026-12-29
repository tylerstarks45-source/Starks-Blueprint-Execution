#!/usr/bin/env python3
"""Extract fail-closed schema-only PocketBase migration candidates.

The extractor copies only migrations that appear to manipulate collections/schema.
It skips record mutations, credential creation, seed/update/delete-by-filter data
migrations, archives and runtime databases. Mixed or uncertain files are skipped
rather than rewritten because silently dropping data logic could corrupt ordering.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
from pathlib import Path

from secret_scanner import ACTIONABLE_SEVERITIES, FindingStore, finalize_findings, scan_bytes

DATA_MUTATION_PATTERNS = [
    re.compile(r"\bnew\s+Record\s*\(", re.I),
    re.compile(r"\bsetPassword\s*\(", re.I),
    re.compile(r"\bfindFirstRecordByData\s*\(", re.I),
    re.compile(r"\bfindRecordById\s*\(", re.I),
    re.compile(r"\bdeleteRecord\s*\(", re.I),
]
DATA_NAME_PATTERN = re.compile(r"(?:^|_)(?:seed|create_user|delete_.+_by_filter|update_.+_by_filter)(?:_|\.|$)", re.I)
SCHEMA_PATTERN = re.compile(r"\bnew\s+Collection\s*\(|\bapp\.save\s*\(\s*collection\s*\)|\bapp\.save\s*\(\s*collection\s*\w*\s*\)", re.I | re.S)




def has_symlink_component(path: Path) -> bool:
    absolute = path.absolute()
    current = Path(absolute.anchor)
    if not str(current):
        return False
    for part in absolute.parts[1:]:
        current = current / part
        if current.is_symlink():
            return True
    return False


def migration_kind(name: str, text: str) -> tuple[str, str]:
    lower_name = name.lower()
    if DATA_NAME_PATTERN.search(lower_name):
        return "skip", "filename indicates record seed/update/delete migration"
    for pattern in DATA_MUTATION_PATTERNS:
        if pattern.search(text):
            return "skip", "contains record or credential mutation logic"
    if SCHEMA_PATTERN.search(text):
        return "copy", "collection/schema-shaped migration"
    if "app.save(collection" in text:
        return "copy", "collection save migration"
    return "skip", "no collection-schema operation recognized; fail-closed manual review required"


def main() -> int:
    parser = argparse.ArgumentParser(description="Extract schema-only PocketBase migration candidates without copying record data or credentials.")
    parser.add_argument("--input", default="horizons-reference/apps/pocketbase/pb_migrations")
    parser.add_argument("--output", required=True)
    parser.add_argument("--manifest", help="write extraction manifest JSON")
    parser.add_argument("--replace-output", action="store_true", help="replace an existing output directory after overlap checks")
    args = parser.parse_args()

    src = Path(args.input).resolve()
    out_input = Path(args.output)
    if has_symlink_component(out_input):
        raise SystemExit("output path must not contain symlink components")
    out = out_input.resolve()
    if not src.is_dir():
        raise SystemExit(f"input migrations directory not found: {src}")
    if src == out or src in out.parents or out in src.parents:
        raise SystemExit("input and output migration directories must not overlap")
    if out.exists() and any(out.iterdir()):
        if not args.replace_output:
            raise SystemExit("output directory is not empty; pass --replace-output to regenerate it intentionally")
        shutil.rmtree(out)
    out.mkdir(parents=True, exist_ok=True)

    entries = []
    copied = 0
    for path in sorted(src.glob("*.js")):
        text = path.read_text(encoding="utf-8", errors="replace")
        action, reason = migration_kind(path.name, text)
        entry = {"file": path.name, "action": action, "reason": reason}
        entries.append(entry)
        if action == "copy":
            header = "// Schema-only extraction candidate. Record/credential mutations were not copied.\n// Review ordering and manual-review gaps before use.\n"
            # Historical reference comments pointed at generated runtime pb_data types.
            # They are comments only, but removing them keeps the disposable reference
            # independent of excluded runtime database artifacts.
            schema_text = re.sub(r"^/// <reference path=\"[^\"]*pb_data/[^\"]*\" />\r?\n", "", text, count=1, flags=re.M)
            (out / path.name).write_text(header + schema_text, encoding="utf-8")
            copied += 1

    store = FindingStore()
    for path in sorted(out.glob("*.js")):
        scan_bytes(path.read_bytes(), path.name, "schema-extraction-output", store)
    rows = finalize_findings(store)
    actionable = [row for row in rows if row["severity"] in ACTIONABLE_SEVERITIES and row["status"] != "false-positive"]
    manifest = {
        "input": str(src),
        "output": str(out),
        "copiedSchemaMigrationCount": copied,
        "skippedMigrationCount": len(entries) - copied,
        "securityFindings": actionable,
        "failClosedRule": "mixed, uncertain, record, seed, credential, and filter-data migrations are skipped for manual review rather than rewritten",
        "entries": entries,
    }
    if args.manifest:
        manifest_path = Path(args.manifest)
        manifest_path.parent.mkdir(parents=True, exist_ok=True)
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in manifest.items() if k != "entries"}, indent=2))
    return 1 if actionable else 0


if __name__ == "__main__":
    raise SystemExit(main())
