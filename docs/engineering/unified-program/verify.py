"""Verify the Phase 0 source-to-plan mappings without treating them as execution proof."""
from pathlib import Path
import csv
import hashlib
import json
import re
import subprocess

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]


def read_csv(name):
    with (HERE / name).open(newline="", encoding="utf-8") as source:
        return list(csv.DictReader(source))


requirements = read_csv("requirements.csv")
assert len({row["requirement_id"] for row in requirements}) == len(requirements)
assert {int(row["requirement_id"][3:5]) for row in requirements} == set(range(1, 35))
source = (HERE / "sources/pasted-1796170246709.txt").read_text(encoding="utf-8").splitlines()
covered_lines = set()
for row in requirements:
    number = int(row["source_line"])
    assert row["original_requirement"] == source[number - 1].strip(), row["requirement_id"]
    assert (ROOT / row["existing_integration_point"]).exists(), row["existing_integration_point"]
    assert all(0 <= int(phase) <= 15 for phase in row["phase"].split(","))
    assert row["task_id"] and row["acceptance"] and row["dependencies"]
    covered_lines.add(number)
first_section = next(i for i, line in enumerate(source, 1) if line.startswith("# SECTION 1 "))
required_lines = {
    i for i, line in enumerate(source, 1)
    if i >= first_section and line.strip() and line.strip() not in {"---", "↓"}
}
assert covered_lines == required_lines, sorted(required_lines - covered_lines)

businesses = read_csv("business-lifecycles.csv")
assert {int(row["business_id"]) for row in businesses} == set(range(1, 51))
stages = ["research", "creation", "product_or_service", "acquisition", "payments",
          "fulfillment", "support", "operations", "measurement", "scaling"]
assert all(row[stage] for row in businesses for stage in stages)
streams = read_csv("revenue-streams.csv")
assert [row["id"] for row in streams] == [f"R{n:02d}" for n in range(1, 27)]
assert streams[-1]["final_status"] == "BLOCKED"
assert len(read_csv("original-economy.csv")) == 12
assert {int(row["id"]) for row in read_csv("original-abilities.csv")} == set(range(51, 156))
builds = read_csv("original-builds.csv")
assert {int(row["id"][:3]) for row in builds} == set(range(1, 58))
assert "missing original specification" in next(row["status"] for row in builds if row["id"] == "042")
inherited = read_csv("inherited-directives.csv")
assert {row["id"] for row in inherited} == (
    {f"EXP-{i:03d}" for i in range(1, 29)}
    | {f"INF-{i:02d}" for i in range(1, 25)}
    | {f"GEN-{i:02d}" for i in range(1, 31)}
)
phases = json.loads((HERE / "phase-ledger.json").read_text(encoding="utf-8"))
assert [p["phase"] for p in phases] == list(range(16))
for phase in phases:
    assert phase["acceptance_criteria"] and phase["deliverables"]
    assert phase["dependencies"] == ([] if phase["phase"] == 0 else [f"Phase {phase['phase']-1} accepted"])
prs = json.loads((HERE / "pr-inventory.json").read_text(encoding="utf-8"))
assert [row["number"] for row in prs] == list(range(33, 47))
for row in prs:
    assert row["state"] == "open"
    assert re.fullmatch(r"[0-9a-f]{40}", row["head_sha"])
    assert row["included_in_working_candidate"]
    subprocess.run(["git", "merge-base", "--is-ancestor", row["head_sha"], "HEAD"], cwd=ROOT, check=True)
for entry in json.loads((HERE / "source-inventory.json").read_text(encoding="utf-8")):
    archived = HERE / "sources" / entry["filename"]
    if archived.exists():
        archived_bytes = archived.read_bytes().replace(b"\r\n", b"\n")
        assert hashlib.sha256(archived_bytes).hexdigest() == entry["sha256"]
diagram = (HERE / "architecture.puml").read_text(encoding="utf-8")
assert "C4_Container.puml" in diagram and "C4_Component.puml" in diagram
assert diagram.index("Person(") < diagram.index("System_Boundary(")
print(json.dumps({
    "result": "PASS",
    "scope": "Phase 0 inventory structure, source wording, ownership and phase dependencies",
    "directive_clauses": len(requirements),
    "lifecycle_cells": len(businesses) * len(stages),
    "named_revenue_streams": len(streams) - 1,
    "unresolved_stream_identity": "R26",
    "historical_builds": len(builds),
    "inherited_expansion_infinity_genesis_items": len(inherited),
    "phase_gates": len(phases),
    "pr_ancestors": len(prs),
}, indent=2))
