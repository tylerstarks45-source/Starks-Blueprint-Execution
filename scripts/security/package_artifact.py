#!/usr/bin/env python3
"""Create a security-scanned explicit-allowlist artifact package.

Inputs are intentionally explicit. No directory is recursively bundled unless the
caller passes --include-dir; even then every file is scanned before packaging.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import zipfile
from pathlib import Path

from secret_scanner import ACTIONABLE_SEVERITIES, FindingStore, finalize_findings, scan_bytes, sensitive_filename_assessment, summarize


def resolve_allowed(base: Path, candidate: Path, label: str) -> Path:
    if candidate.is_symlink():
        raise ValueError(f"symlink input is not allowed: {label}")
    resolved = candidate.resolve()
    try:
        resolved.relative_to(base)
    except ValueError as exc:
        raise ValueError(f"input escapes the selected base directory: {label}") from exc
    return resolved


def collect_inputs(base: Path, inputs: list[str], include_dirs: list[str]) -> list[Path]:
    files: list[Path] = []
    for item in inputs:
        path = resolve_allowed(base, base / item, item)
        if not path.is_file():
            raise FileNotFoundError(f"input file not found: {item}")
        files.append(path)
    for item in include_dirs:
        root = resolve_allowed(base, base / item, item)
        if not root.is_dir():
            raise FileNotFoundError(f"include directory not found: {item}")
        for current, dirs, names in os.walk(root):
            dirs[:] = [d for d in dirs if d not in {".git", "node_modules", "dist", "coverage"}]
            for name in names:
                candidate = Path(current) / name
                if candidate.is_symlink():
                    raise ValueError(f"symlink input is not allowed: {candidate}")
                files.append(candidate)
    return sorted(set(files), key=lambda p: str(p).lower())


def arcname(base: Path, path: Path) -> str:
    try:
        return path.relative_to(base).as_posix()
    except ValueError:
        return path.name


def main() -> int:
    parser = argparse.ArgumentParser(description="Package explicitly allowed files after sanitized security scanning.")
    parser.add_argument("output", help="output .zip path")
    parser.add_argument("inputs", nargs="*", help="explicit input files relative to --base-dir")
    parser.add_argument("--base-dir", default=".", help="base directory for inputs and archive-relative names")
    parser.add_argument("--include-dir", action="append", default=[], help="explicit directory to include after scanning; may be repeated")
    parser.add_argument("--known-findings", default="scripts/security/known-exposures.json")
    parser.add_argument("--scan-report", help="write sanitized pre-package scan report")
    args = parser.parse_args()

    base = Path(args.base_dir).resolve()
    output = Path(args.output).resolve()
    if output.suffix.lower() != ".zip":
        print("package-artifact: output must end in .zip", file=sys.stderr)
        return 2
    if not args.inputs and not args.include_dir:
        print("package-artifact: at least one explicit input or --include-dir is required", file=sys.stderr)
        return 2

    try:
        files = collect_inputs(base, args.inputs, args.include_dir)
    except (FileNotFoundError, ValueError) as exc:
        print(f"package-artifact: {exc}", file=sys.stderr)
        return 2
    store = FindingStore()
    blocked_names = []
    for path in files:
        rel = arcname(base, path)
        assessment = sensitive_filename_assessment(rel)
        if assessment is not None and assessment[1] in {"high", "medium"}:
            blocked_names.append(rel)
            continue
        scan_bytes(path.read_bytes(), rel, "pre-package-file", store)
    rows = finalize_findings(store, Path(args.known_findings) if Path(args.known_findings).is_absolute() else base / args.known_findings)
    actionable = [row for row in rows if row["severity"] in ACTIONABLE_SEVERITIES and row["status"] != "false-positive"]
    report = {
        "summary": summarize(rows, len(files), store.skipped_large, "pre-package"),
        "inputFileCount": len(files),
        "blockedSensitiveNames": blocked_names,
        "findings": actionable,
    }
    if args.scan_report:
        scan_path = Path(args.scan_report)
        scan_path.parent.mkdir(parents=True, exist_ok=True)
        scan_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    if blocked_names or actionable:
        print(json.dumps({"error": "artifact packaging blocked", "blockedSensitiveNames": blocked_names, "actionableFindingCount": len(actionable)}, indent=2), file=sys.stderr)
        return 1

    output.parent.mkdir(parents=True, exist_ok=True)
    checksums = []
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for path in files:
            data = path.read_bytes()
            rel = arcname(base, path)
            checksums.append({"path": rel, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)})
            archive.writestr(rel, data)
        checksum_text = "".join(f"{row['sha256']}  {row['path']}\n" for row in checksums)
        archive.writestr("SHA256SUMS.txt", checksum_text)
        archive.writestr("ARTIFACT_SECURITY_MANIFEST.json", json.dumps({
            "packagingControl": "explicit-allowlist plus pre-distribution sanitized secret scan",
            "inputFileCount": len(files),
            "rawCredentialValuesIncluded": False,
            "scanReport": args.scan_report,
        }, indent=2) + "\n")
    output_sha = hashlib.sha256(output.read_bytes()).hexdigest()
    output.with_suffix(output.suffix + ".sha256").write_text(f"{output_sha}  {output.name}\n", encoding="utf-8")
    print(json.dumps({"artifact": str(output), "sha256": output_sha, "files": len(files), "scanFindings": len(rows)}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
