#!/usr/bin/env python3
"""Verify Project TITAN Phase 23 architecture boundaries.

This verifier enforces the architecture documentation contract and dependency
rules that are true today. It is intentionally incremental: it does not claim
that the legacy codebase has already been fully decomposed.
"""

from __future__ import annotations

import json
import os
import re
import sys
from fnmatch import fnmatchcase
from pathlib import Path, PurePosixPath
from typing import Any

from phase22_inventory import comment_spans

ROOT = Path(__file__).resolve().parents[2]
MAP_PATH = ROOT / "docs" / "engineering" / "titan" / "phase23-domain-map.json"
INVENTORY_PATH = ROOT / "docs" / "engineering" / "titan" / "phase22-inventory.json"

SOURCE_EXTENSIONS = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".rs"}
EXCLUDED_DIRS = {"node_modules", "dist", ".expo", ".git", "build", "coverage", "static-build", "target"}
REQUIRED_DOMAINS = [
    "identity-access", "ash-intelligence", "openrouter", "research", "memory-knowledge",
    "learning", "empire-os", "software-engineering", "builder", "universal-integrations",
    "browser-execution", "computer-execution", "commerce", "acquisition", "operations",
    "finance", "devices", "marketplace", "workforce-communication", "shared-runtime-infrastructure",
]
REQUIRED_DOCS = [
    "docs/engineering/titan/phase23-architecture.md",
    "docs/engineering/titan/phase23-validation.json",
    "docs/engineering/titan/repository-guide.md",
    "docs/engineering/titan/dependency-diagram.md",
    "docs/engineering/titan/api-standards.md",
    "docs/engineering/titan/security-architecture.md",
    "docs/engineering/titan/deployment-procedures.md",
    "docs/engineering/titan/recovery-procedures.md",
    "docs/engineering/titan/contribution-standards.md",
    "docs/engineering/titan/adr/0001-domain-boundaries.md",
    "docs/engineering/titan/adr/0002-openrouter-gateway.md",
    "docs/engineering/titan/adr/0003-runtime-and-execution-boundaries.md",
]

errors: list[str] = []


def fail(message: str) -> None:
    errors.append(message)


def rel(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


def source_files(base: Path) -> list[Path]:
    if not base.exists():
        return []
    rows: list[Path] = []
    for current, dirs, files in os.walk(base):
        dirs[:] = [name for name in dirs if name not in EXCLUDED_DIRS]
        for name in files:
            path = Path(current) / name
            if path.suffix in SOURCE_EXTENSIONS:
                rows.append(path)
    return sorted(rows)


def pattern_specificity(pattern: str) -> tuple[int, int]:
    return (sum(1 for char in pattern if char not in "*?[]"), -pattern.count("*"))


def load_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001 - exact parse error is useful evidence
        fail(f"{rel(path)} is invalid JSON: {exc}")
        return None


def matches(pattern: str, path: str) -> bool:
    if fnmatchcase(path, pattern):
        return True
    # A pattern naming a backend lib directory also owns its descendants.
    if not Path(pattern).suffix and fnmatchcase(path, pattern.rstrip("/") + "/**"):
        return True
    return False


def classify(path: str, domains: list[dict[str, Any]], key: str) -> list[str]:
    candidates: list[tuple[tuple[int, int], int, str, str]] = []
    for domain_index, domain in enumerate(domains):
        for pattern in domain.get(key, []):
            if matches(pattern, path):
                candidates.append((pattern_specificity(pattern), domain_index, domain["id"], pattern))
    if not candidates:
        return []
    best = max(score for score, _, _, _ in candidates)
    winners = [domain_id for score, _, domain_id, _ in candidates if score == best]
    return sorted(set(winners))


def mask_comments(text: str) -> str:
    chars = list(text)
    for start, end in comment_spans(text):
        for index in range(start, end):
            if chars[index] not in {"\n", "\r"}:
                chars[index] = " "
    return "".join(chars)


def import_specifiers(text: str) -> list[str]:
    specs: list[str] = []
    scan_text = mask_comments(text)
    patterns = [
        re.compile(r"\bimport\s+(?:type\s+)?(?:[^;\"']*?\s+from\s+)?[\"']([^\"']+)[\"']", re.S),
        re.compile(r"\bexport\s+(?:type\s+)?[^;\"']*?\s+from\s+[\"']([^\"']+)[\"']", re.S),
        re.compile(r"\brequire\s*\(\s*[\"']([^\"']+)[\"']\s*\)"),
        re.compile(r"\bimport\s*\(\s*[\"']([^\"']+)[\"']\s*\)"),
    ]
    for pattern in patterns:
        for match in pattern.finditer(scan_text):
            spec = match.group(1)
            if spec not in specs:
                specs.append(spec)
    return specs


def path_in_scope(path: str, scope: str) -> bool:
    return fnmatchcase(path, scope) or PurePosixPath(path).match(scope)


def resolved_import_path(source: Path, specifier: str) -> str | None:
    if not specifier.startswith("."):
        return None
    try:
        return (source.parent / specifier).resolve().relative_to(ROOT.resolve()).as_posix()
    except ValueError:
        return None


def verify_domain_map(domain_map: dict[str, Any], inventory: dict[str, Any]) -> None:
    domains = domain_map.get("domains", [])
    ids = [domain.get("id") for domain in domains]
    if ids != REQUIRED_DOMAINS:
        fail(f"domain order/coverage mismatch: {ids}")
    if len(set(ids)) != len(ids):
        fail("domain ids contain duplicates")

    backend_entries = inventory.get("backendDomains", [])
    if not isinstance(backend_entries, list) or not backend_entries:
        fail("Phase 22 inventory does not include backend domain entries")
        return
    unassigned_backend: list[str] = []
    ambiguous_backend: list[str] = []
    for entry in backend_entries:
        path = entry.get("path")
        owners = classify(path, domains, "currentBackendPatterns")
        if not owners:
            unassigned_backend.append(path)
        elif len(owners) > 1:
            ambiguous_backend.append(f"{path} -> {owners}")
    if unassigned_backend:
        fail(f"backend lib entries without a domain owner: {unassigned_backend}")
    if ambiguous_backend:
        fail(f"backend lib entries with ambiguous owners: {ambiguous_backend}")

    route_dir = ROOT / "artifacts" / "api-server" / "src" / "routes"
    unassigned_routes: list[str] = []
    ambiguous_routes: list[str] = []
    for path in sorted(route_dir.glob("*.ts")):
        route_rel = rel(path)
        owners = classify(route_rel, domains, "currentRoutePatterns")
        if not owners:
            unassigned_routes.append(route_rel)
        elif len(owners) > 1:
            ambiguous_routes.append(f"{route_rel} -> {owners}")
    if unassigned_routes:
        fail(f"route files without a domain owner: {unassigned_routes}")
    if ambiguous_routes:
        fail(f"route files with ambiguous owners: {ambiguous_routes}")


def verify_dependency_rules(domain_map: dict[str, Any]) -> None:
    rules = domain_map.get("dependencyRules", [])
    if len(rules) < 6:
        fail("domain map does not define at least six enforceable dependency rules")
    all_files = source_files(ROOT / "artifacts") + source_files(ROOT / "lib" / "db")
    violations: list[str] = []
    for rule in rules:
        rule_id = rule.get("id")
        scope = rule.get("scope", "")
        forbidden = rule.get("forbiddenImportSubstrings", [])
        forbidden_exact = rule.get("forbiddenImportExact", [])
        if not rule_id or not scope or not (forbidden or forbidden_exact):
            fail(f"dependency rule is incomplete: {rule}")
            continue
        matched_files = 0
        for source in all_files:
            source_rel = rel(source)
            if not path_in_scope(source_rel, scope):
                continue
            matched_files += 1
            text = source.read_text(encoding="utf-8", errors="ignore")
            for specifier in import_specifiers(text):
                candidates = [specifier]
                resolved = resolved_import_path(source, specifier)
                if resolved:
                    candidates.append(resolved)
                hit = next((token for token in forbidden for candidate in candidates if token in candidate), None)
                exact_hit = next((token for token in forbidden_exact if specifier == token or specifier.startswith(token + "/")), None)
                if hit or exact_hit:
                    violations.append(f"{rule_id}: {source_rel} imports {specifier} forbidden by {hit or exact_hit}")
        if matched_files == 0:
            fail(f"dependency rule {rule_id} matches no source files")
    if violations:
        fail("dependency rule violations:\n" + "\n".join(violations[:50]))


def verify_documents() -> None:
    for document in REQUIRED_DOCS:
        path = ROOT / document
        if not path.exists():
            fail(f"missing required Phase 23 document: {document}")
        elif path.stat().st_size < 1000:
            fail(f"required Phase 23 document is too small to be substantive: {document}")
    validation_path = ROOT / "docs" / "engineering" / "titan" / "phase23-validation.json"
    if validation_path.exists():
        validation = load_json(validation_path)
        if validation is not None:
            if validation.get("phase") != 23:
                fail("phase23-validation.json does not record phase 23")
            if validation.get("acceptance_classification") != "VERIFIED COMPLETE for Phase 23 architecture scope only":
                fail("phase23-validation.json does not record the scoped acceptance classification")


def main() -> int:
    domain_map = load_json(MAP_PATH)
    inventory = load_json(INVENTORY_PATH)
    if domain_map is not None and inventory is not None:
        verify_domain_map(domain_map, inventory)
    if domain_map is not None:
        verify_dependency_rules(domain_map)
    verify_documents()

    if errors:
        for error in errors:
            print(f"ERROR: {error}", file=sys.stderr)
        return 1
    print("phase23 architecture verification passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
