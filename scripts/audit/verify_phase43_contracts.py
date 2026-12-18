#!/usr/bin/env python3
"""Structural verifier for Project TITAN Phase 43 contract evidence."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TITAN = ROOT / "docs" / "engineering" / "titan"
OPENAPI = ROOT / "lib" / "api-spec" / "openapi.yaml"

errors: list[str] = []


def fail(message: str) -> None:
    errors.append(message)


def read_json(path: Path):
    if not path.exists():
        fail(f"missing required file: {path.relative_to(ROOT)}")
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        fail(f"{path.relative_to(ROOT)} is invalid JSON: {exc}")
        return None


def load_generator():
    path = ROOT / "scripts" / "audit" / "phase43_contract_map.py"
    spec = importlib.util.spec_from_file_location("phase43_contract_map", path)
    if spec is None or spec.loader is None:
        fail("unable to load phase43_contract_map.py")
        return None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


contract = read_json(TITAN / "phase43-capability-map.json")
audit = read_json(TITAN / "phase43-audit.json")
markdown_path = TITAN / "phase43-frontend-contracts.md"
markdown = markdown_path.read_text(encoding="utf-8") if markdown_path.exists() else ""
openapi_text = OPENAPI.read_text(encoding="utf-8", errors="ignore") if OPENAPI.exists() else ""
generator = load_generator()

if not markdown:
    fail("phase43-frontend-contracts.md is missing")
if not openapi_text:
    fail("openapi.yaml is missing")

if generator is not None and contract is not None:
    scan = generator.scan_routes()
    scan_keys = sorted((row["method"], row["openApiPath"]) for row in scan)
    map_rows = []
    for capability in contract.get("capabilities", []):
        for endpoint in capability.get("apiEndpoints", []):
            map_rows.append((capability, endpoint))
    map_keys = sorted((endpoint.get("method"), endpoint.get("path")) for _, endpoint in map_rows)
    if scan_keys != map_keys:
        fail(f"capability map does not exactly match resolved backend operations: scan={len(scan_keys)} map={len(map_keys)}")
    stats = contract.get("statistics", {})
    if stats.get("operations") != len(scan_keys):
        fail(f"statistics.operations expected {len(scan_keys)}, got {stats.get('operations')}")
    if stats.get("uniquePaths") != len({path for _, path in scan_keys}):
        fail("statistics.uniquePaths does not match resolved scan")
    if stats.get("capabilities") != len(contract.get("capabilities", [])):
        fail("statistics.capabilities does not match capability list")
    if any("${" in path for _, path in scan_keys):
        fail("unexpanded dynamic route template remains in scan")

    required_pages = set(generator.REQUIRED_PAGES)
    architecture = contract.get("futurePageArchitecture", {})
    if set(architecture) != required_pages:
        fail(f"futurePageArchitecture pages mismatch: {sorted(set(architecture) ^ required_pages)}")
    for page in generator.REQUIRED_PAGES:
        row = architecture.get(page, {})
        if not row.get("capabilityIds"):
            fail(f"future page has no capabilities: {page}")
        if page not in markdown:
            fail(f"future page missing from markdown guide: {page}")

    required_capability_keys = {
        "capabilityId", "userFacingPurpose", "surface", "futurePages", "apiEndpoints", "permissions", "businessContext",
        "loadingStates", "emptyStates", "errorStates", "executionStatus", "progressEvents", "approvalRequirements",
        "cancellationSupport", "testEvidence", "recommendedFrontendIntegration", "ashExecutionPathway",
    }
    endpoint_keys = {
        "endpointId", "method", "path", "source", "userFacingPurpose", "requestSchema", "responseSchema", "permissions",
        "businessContext", "executionStatus", "progressEvents", "approvalRequirements", "cancellationSupport",
        "testEvidence", "openApiCoverage",
    }
    capability_ids: set[str] = set()
    for capability in contract.get("capabilities", []):
        cid = capability.get("capabilityId")
        if not cid or cid in capability_ids:
            fail(f"duplicate or missing capabilityId: {cid}")
        capability_ids.add(cid)
        missing = sorted(required_capability_keys - set(capability))
        if missing:
            fail(f"capability {cid} missing keys {missing}")
        if not capability.get("apiEndpoints"):
            fail(f"capability {cid} has no endpoints")
        if capability.get("surface") not in {"signed_in_experience", "public_website_or_account_shell"}:
            fail(f"capability {cid} has missing or invalid surface")
        if capability.get("surface") == "signed_in_experience" and not capability.get("futurePages"):
            fail(f"signed-in capability {cid} has no future page")
        if not capability.get("loadingStates") or not capability.get("emptyStates") or not capability.get("errorStates"):
            fail(f"capability {cid} has empty state contract lists")
        pathway = capability.get("ashExecutionPathway", {})
        if pathway.get("type") not in {"governed_ash_tool", "owner_controlled_ash_pathway", "ash_intelligence_pathway"} or not pathway.get("tool") or not pathway.get("path"):
            fail(f"capability {cid} lacks an explicit ASH execution pathway")
        if capability.get("recommendedFrontendIntegration", "") == "":
            fail(f"capability {cid} lacks frontend integration guidance")

    for capability, endpoint in map_rows:
        cid = capability.get("capabilityId")
        missing = sorted(endpoint_keys - set(endpoint))
        if missing:
            fail(f"endpoint {endpoint.get('endpointId')} in {cid} missing keys {missing}")
            continue
        if endpoint.get("method") not in {"GET", "POST", "PUT", "PATCH", "DELETE"}:
            fail(f"endpoint has invalid method: {endpoint.get('endpointId')}")
        request = endpoint.get("requestSchema", {})
        response = endpoint.get("responseSchema", {})
        if "pathParameters" not in request or "query" not in request:
            fail(f"endpoint lacks parameter schema: {endpoint.get('endpointId')}")
        if endpoint.get("method") in {"POST", "PUT", "PATCH"} and not isinstance(request.get("body"), dict):
            fail(f"mutating endpoint lacks body schema object: {endpoint.get('endpointId')}")
        if not isinstance(response.get("successStatus"), int) or not (200 <= response.get("successStatus", 0) < 300):
            fail(f"endpoint lacks valid success status: {endpoint.get('endpointId')}")
        if "additionalProperties" not in response:
            fail(f"endpoint lacks response schema object contract: {endpoint.get('endpointId')}")

    paths, _ = generator.parse_openapi_paths(openapi_text)
    missing_openapi = []
    for method, path in scan_keys:
        if method not in paths.get(path, {}).get("methods", set()):
            missing_openapi.append(f"{method} {path}")
    if missing_openapi:
        fail(f"OpenAPI missing scanned operations ({len(missing_openapi)}): {missing_openapi[:8]}")
    scanned_set = set(scan_keys)
    extra_openapi = []
    for path, row in paths.items():
        for method in row.get("methods", set()):
            if (method, path) not in scanned_set:
                extra_openapi.append(f"{method} {path}")
    if extra_openapi:
        fail(f"OpenAPI exposes operations with no resolved backend route ({len(extra_openapi)}): {sorted(extra_openapi)[:8]}")

    operation_ids = []
    for line in openapi_text.splitlines():
        stripped = line.strip()
        if stripped.startswith("operationId:"):
            operation_ids.append(stripped.split(None, 1)[1])
    if len(operation_ids) != len(set(operation_ids)):
        duplicates = sorted({op for op in operation_ids if operation_ids.count(op) > 1})
        fail(f"OpenAPI operationIds are not unique: {duplicates[:8]}")
    if "name: phase43-contracts" not in openapi_text:
        fail("OpenAPI missing phase43-contracts tag")
    if "ContractJsonObject:" not in openapi_text:
        fail("OpenAPI missing ContractJsonObject schema")

    coverage = contract.get("openApi", {}).get("coverage", {})
    if coverage.get("after", {}).get("missingScannedOperations") != 0:
        fail("contract evidence does not record zero missing OpenAPI operations")
    if coverage.get("after", {}).get("operations") != sum(len(row["methods"]) for row in paths.values()):
        fail("recorded OpenAPI operation count does not match current file")

if audit is not None:
    if audit.get("phase") != 43:
        fail("audit does not record phase 43")
    if audit.get("dependencyCheckpoint", {}).get("phase") != 42:
        fail("audit does not record the Phase 42 dependency checkpoint")
    if "no visual redesign" not in audit.get("boundaries", []):
        fail("audit does not preserve the no-visual-redesign boundary")

if errors:
    for error in errors[:80]:
        print(f"ERROR: {error}", file=sys.stderr)
    if len(errors) > 80:
        print(f"ERROR: ... {len(errors) - 80} additional errors", file=sys.stderr)
    raise SystemExit(1)

print("phase43 contract verification passed")
