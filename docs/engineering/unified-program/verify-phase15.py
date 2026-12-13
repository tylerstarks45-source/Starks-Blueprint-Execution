#!/usr/bin/env python3
"""Structural verifier for Phase 15 / HANDOFF artifacts.

This checks completeness and consistency of the handoff evidence. It is not a
runtime test and does not prove production/live-provider acceptance.
"""

import csv
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DOCS = ROOT / "docs" / "engineering"
UNIFIED = DOCS / "unified-program"

errors: list[str] = []


def fail(message: str) -> None:
    errors.append(message)


def read(path: Path) -> str:
    if not path.exists():
        fail(f"missing required file: {path.relative_to(ROOT)}")
        return ""
    text = path.read_text(encoding="utf-8")
    if len(text.strip()) < 200:
        fail(f"required file is too small/empty: {path.relative_to(ROOT)}")
    return text


def app_routes() -> list[str]:
    app_path = ROOT / "artifacts" / "web" / "src" / "App.jsx"
    app = read(app_path)
    routes = []
    for match in re.finditer(r'<Route\s+path="([^"]+)"\s+element=\{', app, re.S):
        routes.append(match.group(1))
    return routes


required_files = [
    DOCS / "FINAL-BACKEND-CANDIDATE.md",
    DOCS / "BACKEND-API-SCHEMA.md",
    DOCS / "BACKEND-ENVIRONMENT.md",
    DOCS / "BACKEND-TEST-LEDGER.md",
    DOCS / "PHASE15-CLEAN-CHECKOUT-REPRODUCTION.md",
    DOCS / "ROLLBACK-RUNBOOK.md",
    DOCS / "REPLIT-HANDOFF.md",
    DOCS / "replit-page-map.json",
    DOCS / "replit-page-map.md",
    UNIFIED / "phase-ledger.json",
    UNIFIED / "business-lifecycles.csv",
    UNIFIED / "revenue-streams.csv",
    UNIFIED / "phase14-regression-matrix.json",
    UNIFIED / "phase15-validation.json",
]
texts = {path: read(path) for path in required_files}

page_map_path = DOCS / "replit-page-map.json"
page_map = None
if page_map_path.exists():
    try:
        page_map = json.loads(page_map_path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001 - verifier reports exact parse failure
        fail(f"replit-page-map.json is invalid JSON: {exc}")

if page_map:
    entries = page_map.get("entries")
    if not isinstance(entries, list):
        fail("replit-page-map.json entries is not a list")
        entries = []
    required_new = ["/factory", "/commerce", "/acquisition", "/operations", "/learning", "/economy", "/devices"]
    existing_routes = app_routes()
    mapped_existing = [entry["path"] for entry in entries if entry.get("path") not in required_new]
    if sorted(mapped_existing) != sorted(existing_routes):
        missing = sorted(set(existing_routes) - set(mapped_existing))
        extra = sorted(set(mapped_existing) - set(existing_routes))
        fail(f"page map does not exactly cover App.jsx routes; missing={missing}; extra={extra}")
    for path in required_new:
        matches = [entry for entry in entries if entry.get("path") == path]
        if len(matches) != 1:
            fail(f"required new lifecycle route missing or duplicated in page map: {path}")
    if page_map.get("existingRouteCount") != len(existing_routes):
        fail("existingRouteCount does not match parsed App.jsx route count")
    if page_map.get("requiredNewRouteCount") != len(required_new):
        fail("requiredNewRouteCount does not match required lifecycle surface count")
    for entry in entries:
        label = entry.get("path", "<missing path>")
        for key in ("path", "page", "access", "backend", "schemas", "events", "errors", "permissions", "providers", "integration"):
            if key not in entry:
                fail(f"page map entry {label} missing {key}")
        if entry.get("access") not in {"public", "authenticated_user", "admin"}:
            fail(f"page map entry {label} has invalid access")
        for key in ("backend", "permissions", "integration"):
            if not str(entry.get(key, "")).strip():
                fail(f"page map entry {label} has empty {key}")
        for key in ("events", "errors", "providers"):
            if not isinstance(entry.get(key), list) or not entry.get(key):
                fail(f"page map entry {label} must have nonempty list {key}")

ledger = []
ledger_path = UNIFIED / "phase-ledger.json"
if ledger_path.exists():
    try:
        ledger = json.loads(ledger_path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        fail(f"phase-ledger.json invalid JSON: {exc}")
for phase in range(16):
    row = next((item for item in ledger if item.get("phase") == phase), None)
    if row is None:
        fail(f"phase {phase} missing from ledger before handoff")
    elif not str(row.get("final_status", "")).startswith("ACCEPTED"):
        fail(f"phase {phase} is not accepted before handoff: {row.get('final_status')}")

matrix = None
matrix_path = UNIFIED / "phase14-regression-matrix.json"
if matrix_path.exists():
    try:
        matrix = json.loads(matrix_path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        fail(f"phase14-regression-matrix.json invalid JSON: {exc}")
if matrix:
    if len(matrix.get("businessCoverage", [])) != 50:
        fail("phase14 matrix does not cover 50 businesses")
    if sorted(matrix.get("scenarios", {}).keys()) != sorted(list("ABCDEFGHIJKL")):
        fail("phase14 matrix does not cover scenarios A-L")
    if len(matrix.get("revenueStreams", {})) != 26:
        fail("phase14 matrix does not cover R01-R26")

business_csv = UNIFIED / "business-lifecycles.csv"
stream_csv = UNIFIED / "revenue-streams.csv"
if business_csv.exists():
    with business_csv.open(newline="", encoding="utf-8") as handle:
        rows = list(csv.DictReader(handle))
    if {int(row["business_id"]) for row in rows} != set(range(1, 51)):
        fail("business-lifecycles.csv no longer contains exactly businesses 001-050")
if stream_csv.exists():
    with stream_csv.open(newline="", encoding="utf-8") as handle:
        rows = list(csv.DictReader(handle))
    if [row["id"] for row in rows] != [f"R{n:02d}" for n in range(1, 27)]:
        fail("revenue-streams.csv no longer contains exactly R01-R26 in order")

candidate = texts.get(DOCS / "FINAL-BACKEND-CANDIDATE.md", "")
for pr in range(47, 62):
    if f"#{pr}" not in candidate:
        fail(f"final candidate dependency chain does not mention PR #{pr}")
for needle in [
    "git rev-parse origin/devin/1796789400-phase15-handoff",
    "d9ead21d770b5c00464c6c7d79df819283adb948",
    "e7c49e1b2a4e7f572f6edf39d176865c63d1cb9d",
    "External provider/live acceptance remains independent",
    "Treasury/wallet behavior is simulation-only",
    "R26 remains blocked",
]:
    if needle not in candidate:
        fail(f"final candidate missing required statement: {needle}")
if re.search(r"candidate commit is [`\"][0-9a-f]{40}[`\"]", candidate, re.I):
    fail("final candidate appears to freeze a candidate commit SHA instead of requiring branch resolution")

api = texts.get(DOCS / "BACKEND-API-SCHEMA.md", "")
for needle in [
    "/api/factory/builds",
    "/api/commerce/checkout-sessions",
    "/api/acquisition/campaigns",
    "/api/operations/workflows",
    "/api/learning/packages/compile",
    "/api/economy/wallets",
    "/api/devices/register",
    "/api/ash-live",
    "not all represented in that legacy OpenAPI document",
    "drizzle.__drizzle_migrations",
]:
    if needle not in api:
        fail(f"backend API/schema doc missing required coverage: {needle}")

env = texts.get(DOCS / "BACKEND-ENVIRONMENT.md", "")
for needle in ["DATABASE_URL", "SESSION_SECRET", "CREDENTIAL_ENCRYPTION_KEY", "OPENROUTER_API_KEY", "db:migrate:check", "pg_dump"]:
    if needle not in env:
        fail(f"environment doc missing {needle}")

ledger_doc = texts.get(DOCS / "BACKEND-TEST-LEDGER.md", "")
for needle in ["524 tests passed", "635 tables", "17,346 rows", "1,906 rows", "not live-provider", "d9ead21d770b5c00464c6c7d79df819283adb948", "e7c49e1b2a4e7f572f6edf39d176865c63d1cb9d"]:
    if needle not in ledger_doc:
        fail(f"backend test ledger missing evidence/limitation: {needle}")

reproduction = texts.get(DOCS / "PHASE15-CLEAN-CHECKOUT-REPRODUCTION.md", "")
for needle in ["e7c49e1b2a4e7f572f6edf39d176865c63d1cb9d", "240/240", "635 tables and 1,906 rows", "not production deployment", "must not run concurrently"]:
    if needle not in reproduction:
        fail(f"clean-checkout reproduction missing required evidence: {needle}")

validation15 = None
validation15_path = UNIFIED / "phase15-validation.json"
if validation15_path.exists():
    try:
        validation15 = json.loads(validation15_path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        fail(f"phase15-validation.json invalid JSON: {exc}")
if validation15:
    if validation15.get("validated_revision") != "e7c49e1b2a4e7f572f6edf39d176865c63d1cb9d":
        fail("phase15 validation does not record the validated code revision")
    gates = validation15.get("gates", {})
    for key in ["fullApiRegression", "typecheck", "apiBuild", "webBuild", "codegen", "audit", "migrations", "freshMigration", "drill", "programVerifier", "phase15Verifier"]:
        if gates.get(key) != "PASS":
            fail(f"phase15 validation gate {key} is not PASS: {gates.get(key)}")
    if validation15.get("externalProviderAcceptance") != "independent/not claimed":
        fail("phase15 validation must keep external provider acceptance independent/not claimed")

rollback = texts.get(DOCS / "ROLLBACK-RUNBOOK.md", "")
for needle in ["scripts/db/drill.sh", "scratch database", "forward-only", "owner approval", "Do not"]:
    if needle not in rollback:
        fail(f"rollback runbook missing required safety content: {needle}")

handoff = texts.get(DOCS / "REPLIT-HANDOFF.md", "")
for needle in [
    "replit-page-map.json",
    "/factory",
    "/commerce",
    "/acquisition",
    "/operations",
    "/learning",
    "/economy",
    "/devices",
    "AshDock",
    "ash-live.v1",
    "simulation-only",
    "owner must review before production deployment",
]:
    if needle not in handoff:
        fail(f"Replit directive missing required directive content: {needle}")
if "guaranteed earnings" in handoff and "Forbidden UI claims" not in handoff:
    fail("Replit directive uses forbidden earnings language without the required prohibition context")

for path, text in texts.items():
    if path.suffix in {".md", ".json"} and re.search(r"\b(TODO|TBD|fill this in|placeholder text)\b", text, re.I):
        fail(f"unresolved placeholder language in {path.relative_to(ROOT)}")

if errors:
    print(json.dumps({"result": "FAIL", "errors": errors}, indent=2))
    sys.exit(1)

print(json.dumps({
    "result": "PASS",
    "existingRoutes": len(app_routes()),
    "pageMapEntries": len(page_map.get("entries", [])) if page_map else 0,
    "requiredNewSurfaces": 7,
    "dependencyPRs": "47-61",
    "externalProviderAcceptance": "independent/not claimed",
}, indent=2))
