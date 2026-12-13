#!/usr/bin/env python3
"""Validate the Phase 14 regression evidence matrix against repository evidence."""

import csv
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
errors: list[str] = []


def fail(message: str) -> None:
    errors.append(message)


def read_csv(name: str) -> list[dict[str, str]]:
    with (HERE / name).open(newline="", encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


def evidence_refs(value):
    if isinstance(value, str) and "::" in value:
        yield value
    elif isinstance(value, list):
        for item in value:
            yield from evidence_refs(item)
    elif isinstance(value, dict):
        for item in value.values():
            yield from evidence_refs(item)


def validate_evidence_refs(matrix) -> None:
    refs = sorted(set(evidence_refs({
        "families": matrix.get("families"),
        "scenarios": matrix.get("scenarios"),
        "revenueStreams": matrix.get("revenueStreams"),
        "qualityGates": matrix.get("qualityGates"),
    })))
    if not refs:
        fail("matrix contains no evidence references")
    for item in refs:
        path_text, token = item.split("::", 1)
        path = REPO / path_text
        if not path.is_file():
            fail(f"evidence file missing: {path_text}")
            continue
        try:
            content = path.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            fail(f"evidence file unreadable: {path_text}: {exc}")
            continue
        if token not in content:
            fail(f"evidence token missing in {path_text}: {token}")


def main() -> int:
    matrix_path = HERE / "phase14-regression-matrix.json"
    if not matrix_path.is_file():
        print("FAIL: phase14-regression-matrix.json is missing")
        return 1
    matrix = json.loads(matrix_path.read_text(encoding="utf-8"))
    if matrix.get("phase") != 14 or matrix.get("taskId") != "REGRESS":
        fail("matrix phase/taskId is incorrect")

    ledger = json.loads((HERE / "phase-ledger.json").read_text(encoding="utf-8"))
    for phase in range(0, 14):
        row = next((item for item in ledger if item.get("phase") == phase), None)
        if row is None:
            fail(f"phase {phase} missing from ledger")
        elif not str(row.get("final_status", "")).startswith("ACCEPTED"):
            fail(f"phase {phase} is not accepted before Phase 14: {row.get('final_status')}")

    businesses = read_csv("business-lifecycles.csv")
    streams = read_csv("revenue-streams.csv")
    if {int(row["business_id"]) for row in businesses} != set(range(1, 51)):
        fail("business-lifecycles.csv does not contain exactly businesses 001-050")
    if [row["id"] for row in streams] != [f"R{n:02d}" for n in range(1, 27)]:
        fail("revenue-streams.csv does not contain exactly R01-R26 in order")
    for row in businesses:
        if not row["backend_acceptance"].startswith("ACCEPTED"):
            fail(f"business {row['business_id']} backend acceptance is not recorded")
        if not row["provider_acceptance"].startswith("UNVERIFIED"):
            fail(f"business {row['business_id']} incorrectly claims provider acceptance")
        for stage in ["research", "creation", "product_or_service", "acquisition", "payments", "fulfillment", "support", "operations", "measurement", "scaling"]:
            if "ACCEPTED" not in row[stage]:
                fail(f"business {row['business_id']} stage {stage} lacks accepted regression evidence")

    coverage = matrix.get("businessCoverage", [])
    if sorted(int(row["businessId"]) for row in coverage) != list(range(1, 51)):
        fail("matrix businessCoverage does not cover all 50 businesses exactly once")
    csv_family = {int(row["business_id"]): row["workflow_family"] for row in businesses}
    for row in coverage:
        if row.get("workflowFamily") != csv_family.get(int(row["businessId"])):
            fail(f"matrix family mismatch for business {row.get('businessId')}")
        if row.get("backendAcceptance") != "ACCEPTED_SHARED_FAMILY_BACKEND":
            fail(f"matrix business {row.get('businessId')} backend acceptance missing")
        if row.get("providerAcceptance") != "UNVERIFIED_EXTERNAL_PROVIDER_ACCEPTANCE":
            fail(f"matrix business {row.get('businessId')} provider acceptance is not independent")

    families = matrix.get("families", {})
    expected_families = sorted(set(csv_family.values()))
    if sorted(families) != expected_families:
        fail(f"matrix family keys {sorted(families)} do not match CSV families {expected_families}")
    seen_businesses: list[int] = []
    for key, family in families.items():
        ids = [int(item) for item in family.get("coveredBusinessIds", [])]
        seen_businesses.extend(ids)
        expected_ids = sorted(int(row["business_id"]) for row in businesses if row["workflow_family"] == key)
        if sorted(ids) != expected_ids:
            fail(f"family {key} covers {sorted(ids)}, expected {expected_ids}")
        boundary = family.get("boundaryEvidence", {})
        if not boundary:
            fail(f"family {key} has no boundary evidence")
        for boundary_name, refs in boundary.items():
            if not refs:
                fail(f"family {key} boundary {boundary_name} has no evidence")
        if not family.get("primaryEvidence"):
            fail(f"family {key} has no primary evidence")
    if sorted(seen_businesses) != list(range(1, 51)):
        fail("family coverage does not cover all 50 businesses exactly once")

    scenarios = matrix.get("scenarios", {})
    if sorted(scenarios) != list("ABCDEFGHIJKL"):
        fail("matrix does not cover scenarios A-L exactly")
    expected_gates = {
        "A": ["P2", "P3", "P6", "P10"], "B": ["P3", "P7", "P9", "P10"], "C": ["P7", "P8", "P10"],
        "D": ["P6", "P8", "P9", "P10"], "E": ["P3", "P5", "P7", "P10"], "F": ["P4", "P5"],
        "G": ["P11"], "H": ["P9"], "I": ["P6", "P10", "P12"], "J": ["P10", "P14"],
        "K": ["P2", "P13"], "L": ["P1", "P4", "P8", "P10", "P14"],
    }
    for key, gates in expected_gates.items():
        scenario = scenarios.get(key, {})
        if scenario.get("primaryGates") != gates:
            fail(f"scenario {key} gates mismatch: {scenario.get('primaryGates')} != {gates}")
        if not scenario.get("evidence"):
            fail(f"scenario {key} has no evidence")

    matrix_streams = matrix.get("revenueStreams", {})
    for row in streams:
        item = matrix_streams.get(row["id"])
        if item is None:
            fail(f"matrix missing revenue stream {row['id']}")
            continue
        if row["id"] == "R26":
            if item.get("backendStatus") != "BLOCKED_MISSING_SOURCE_SPECIFICATION" or row["final_status"] != "BLOCKED":
                fail("R26 must remain blocked until the missing source specification is recovered")
        else:
            if item.get("backendStatus") != "ACCEPTED_BACKEND_COMPOSED_LIFECYCLE":
                fail(f"matrix revenue stream {row['id']} backend status is not accepted")
            if not item.get("lifecycleEvidence"):
                fail(f"matrix revenue stream {row['id']} has no lifecycle evidence")
            if not row["backend_status"].startswith("ACCEPTED"):
                fail(f"CSV revenue stream {row['id']} backend status is not accepted")
            if not row["final_status"].startswith("BACKEND ACCEPTED"):
                fail(f"CSV revenue stream {row['id']} final status is not backend accepted")
        if row["id"] != "R26" and not row["provider_evidence"].startswith("UNVERIFIED"):
            fail(f"CSV revenue stream {row['id']} incorrectly claims provider evidence")

    gates = matrix.get("qualityGates", {})
    for key in ["compatibility", "security", "load_reliability", "reproducibility"]:
        if key not in gates or not gates[key].get("evidence"):
            fail(f"quality gate {key} missing evidence")
    external = matrix.get("externalProviderAcceptance", {})
    if external.get("independent") is not True or not external.get("notClaimed"):
        fail("external provider acceptance is not independently and explicitly bounded")

    validate_evidence_refs(matrix)

    if errors:
        print(json.dumps({"result": "FAIL", "errors": errors}, indent=2))
        return 1
    print(json.dumps({
        "result": "PASS",
        "businesses": len(businesses),
        "revenueStreams": len(streams),
        "families": len(families),
        "scenarios": len(scenarios),
        "evidenceRefs": len(set(evidence_refs({
            "families": matrix.get("families"),
            "scenarios": matrix.get("scenarios"),
            "revenueStreams": matrix.get("revenueStreams"),
            "qualityGates": matrix.get("qualityGates"),
        }))),
        "externalProviderAcceptance": "independent/not claimed",
    }, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
