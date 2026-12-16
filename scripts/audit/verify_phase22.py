#!/usr/bin/env python3
"""Structural verifier for Project TITAN Phase 22 evidence.

This checks evidence consistency only. It does not prove production behavior,
live-provider readiness, or launch authorization.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TITAN = ROOT / "docs" / "engineering" / "titan"

errors: list[str] = []


def fail(message: str) -> None:
    errors.append(message)


def read_json(path: Path):
    if not path.exists():
        fail(f"missing required file: {path.relative_to(ROOT)}")
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001 - exact parse error is useful evidence
        fail(f"{path.relative_to(ROOT)} is invalid JSON: {exc}")
        return None


inventory = read_json(TITAN / "phase22-inventory.json")
validation = read_json(TITAN / "phase22-validation.json")
branches = read_json(TITAN / "phase22-branch-compare.json")
baseline_text = (TITAN / "phase22-baseline.md").read_text(encoding="utf-8") if (TITAN / "phase22-baseline.md").exists() else ""
if len(baseline_text) < 5000:
    fail("phase22-baseline.md is missing or too small")

if inventory is not None:
    summary = inventory.get("summary", {})
    expected = {
        "apiTypeScriptFiles": 1022,
        "backendRouteFiles": 131,
        "backendLibSubsystemDirectories": 87,
        "schemaFiles": 149,
        "uniqueDeclaredTableNames": 639,
        "canonicalMigrationFiles": 34,
        "manualMigrationFiles": 1,
        "ashNativeTools": 42,
        "connectorAdapters": 25,
        "webPageFiles": 85,
        "webComponentFiles": 311,
        "apiTestFiles": 96,
        "openApiPathEntries": 129,
        "apiRouteLiterals": 1328,
        "frontendApiPathLiterals": 371,
        "declaredReactRoutes": 90,
    }
    for key, value in expected.items():
        if summary.get(key) != value:
            fail(f"inventory summary {key} expected {value}, got {summary.get(key)}")
    for section in [
        "backendDomains", "apiRoutes", "databaseSchemas", "ashTools", "modelInvocations",
        "externalIntegrations", "browserCapabilities", "deviceCapabilities", "permissions",
        "backgroundJobs", "frontendContracts", "openApiContract", "tests",
        "featureFlagsAndEnvironment", "phase21Remaining", "pendingBranchReviews",
    ]:
        if section not in inventory:
            fail(f"inventory missing section {section}")
    if len(inventory.get("ashTools", [])) != 42:
        fail("inventory ashTools does not contain exactly 42 entries")
    if len(inventory.get("externalIntegrations", {}).get("connectorAdapters", [])) != 25:
        fail("inventory connectorAdapters does not contain exactly 25 entries")
    framework_routes = [
        row for row in inventory.get("apiRoutes", [])
        if row.get("file") == "artifacts/api-server/src/routes/unified-application-framework.ts"
    ]
    if len(framework_routes) != 14:
        fail(f"inventory does not contain the 14 named-router unified application framework routes: {len(framework_routes)}")
    frontend_paths = {row.get("path") for row in inventory.get("frontendContracts", {}).get("apiPathLiterals", [])}
    if "/api/commerce/inventory?businessId=${selectedBusinessId}" not in frontend_paths:
        fail("inventory does not contain the Commerce inventory template-literal API path")
    if "/api/system-instances/12/logs" in frontend_paths or "/api/businesses/4/logs" in frontend_paths:
        fail("inventory incorrectly includes LogsPanel comment examples as frontend API dependencies")
    admin_logs = [row for row in inventory.get("frontendContracts", {}).get("apiPathLiterals", []) if row.get("path") == "/api/admin/logs"]
    if admin_logs and "artifacts/web/src/components/logs/LogsPanel.jsx" in admin_logs[0].get("referencedBy", []):
        fail("inventory incorrectly attributes /api/admin/logs to LogsPanel comment examples")

if validation is not None:
    if validation.get("phase") != 22:
        fail("validation does not record phase 22")
    if validation.get("validated_code_revision") != "46d58859f399813d6b0715c3906e652aaa03b8dd":
        fail("validation does not record the Phase 22 baseline revision")
    if not str(validation.get("status", "")).startswith("PASS"):
        fail("validation status is not PASS")
    gates = validation.get("validation_results", {})
    required_gates = [
        "inventory_generator_check", "inventory_generator_syntax", "migration_apply",
        "migration_check", "isolated_database_counts", "root_typecheck",
        "api_production_build", "web_production_build", "mobile_typecheck",
        "desktop_agent_syntax", "full_api_regression",
    ]
    for gate in required_gates:
        if gates.get(gate, {}).get("status") != "PASS":
            fail(f"validation gate {gate} is not PASS")
    if gates.get("full_api_regression", {}).get("tests") != "536 passed | 5 skipped (541)":
        fail("full API regression evidence does not record the expected result")
    replit = validation.get("replit_workspace_observation", {})
    if replit.get("source_file_differences_from_github_main") != 0:
        fail("validation does not record zero Replit/GitHub source-file differences")
    if replit.get("development_database_direct_query", {}).get("migration_journal_count") != 34:
        fail("validation does not record direct Replit development migration count 34")

if branches is not None:
    comparisons = branches.get("comparisons", [])
    if len(branches.get("branches", [])) != 88:
        fail("branch compare does not record 88 remote branches")
    if len(comparisons) != 87:
        fail("branch compare does not cover 87 non-main branches")
    expected_branch_names = sorted(name for name in branches.get("branches", []) if name != "main")
    compared_branch_names = sorted(row.get("branch") for row in comparisons)
    if compared_branch_names != expected_branch_names:
        missing = sorted(set(expected_branch_names) - set(compared_branch_names))
        unexpected = sorted(set(compared_branch_names) - set(expected_branch_names))
        duplicated = sorted({name for name in compared_branch_names if compared_branch_names.count(name) > 1})
        fail(f"branch compare coverage mismatch: missing={missing} unexpected={unexpected} duplicated={duplicated}")
    if any("error" in row for row in comparisons):
        fail("branch compare contains compare errors")
    summary = branches.get("summary", {})
    if summary.get("behind") != 83 or summary.get("diverged") != 4:
        fail(f"unexpected branch compare summary: {summary}")
    diverged = {row.get("branch") for row in comparisons if row.get("status") == "diverged"}
    required_diverged = {
        "backup/pre-phase18-integration-head-2026-12-14",
        "backup/pre-phase18-main-2026-12-14",
        "devin/1796171000-unified-backend-program",
        "devin/1797130226-income-plan-retry",
    }
    if diverged != required_diverged:
        fail(f"unexpected diverged branch set: {sorted(diverged)}")

if errors:
    for error in errors:
        print(f"ERROR: {error}", file=sys.stderr)
    raise SystemExit(1)

print("phase22 evidence verification passed")
