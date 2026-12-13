#!/usr/bin/env python3
"""Structural verifier for post-backend launch phases.

This validates launch-program evidence consistency only. It is not a runtime
test and does not prove frontend integration, live-provider acceptance,
production deployment, or public-launch authorization.
"""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DOCS = ROOT / "docs" / "engineering"
LAUNCH = DOCS / "launch-program"
UNIFIED = DOCS / "unified-program"
API = ROOT / "artifacts" / "api-server"

errors: list[str] = []


def fail(message: str) -> None:
    errors.append(message)


def read_json(path: Path):
    if not path.exists():
        fail(f"missing required file: {path.relative_to(ROOT)}")
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001 - report exact parse failure
        fail(f"{path.relative_to(ROOT)} is invalid JSON: {exc}")
        return None


def read_text(path: Path) -> str:
    if not path.exists():
        fail(f"missing required file: {path.relative_to(ROOT)}")
        return ""
    return path.read_text(encoding="utf-8")


ledger = read_json(LAUNCH / "launch-phase-ledger.json")
validation16 = read_json(LAUNCH / "phase16-validation.json")
validation17 = read_json(LAUNCH / "phase17-validation.json")
chain17 = read_json(LAUNCH / "phase17-chain.json")
final_candidate_doc = read_text(DOCS / "FINAL-INTEGRATION-CANDIDATE.md")
replit_handoff = read_text(DOCS / "REPLIT-HANDOFF.md")
verify_launch = read_text(LAUNCH / "verify-launch.py")
if len(verify_launch.strip()) < 200:
    fail("verify-launch.py is too small/empty")

if not isinstance(ledger, list):
    fail("launch-phase-ledger.json must be a list")
    ledger = []

phase16 = next((row for row in ledger if row.get("phase") == 16), None)
if phase16 is None:
    fail("launch ledger does not contain Phase 16")
else:
    if phase16.get("implementation_status") != "COMPLETE":
        fail("Phase 16 implementation_status is not COMPLETE")
    if not str(phase16.get("final_status", "")).startswith("ACCEPTED"):
        fail("Phase 16 final_status is not ACCEPTED")
    if phase16.get("known_defects") != []:
        fail("Phase 16 ledger still records known defects")
    evidence = phase16.get("evidence", [])
    if "launch-program/phase16-validation.json" not in evidence:
        fail("Phase 16 ledger does not reference phase16-validation.json")
    if "launch-program/verify-launch.py" not in evidence:
        fail("Phase 16 ledger does not reference verify-launch.py")

if validation16:
    if validation16.get("phase") != 16:
        fail("phase16-validation.json does not record phase 16")
    if validation16.get("validated_revision") != "e23855b1fd21238eca85246b9aaf7b66c7177d9c":
        fail("phase16-validation.json does not record the validated code revision")
    if validation16.get("externalProviderAcceptance") != "independent/not claimed":
        fail("Phase 16 must keep external provider acceptance independent/not claimed")
    if validation16.get("known_critical_defects") != []:
        fail("Phase 16 validation still records critical defects")
    gates = validation16.get("gates", {})
    required_gates = [
        "fullApiRegression",
        "focusedPhase16Regression",
        "browserEgress",
        "typecheck",
        "apiBuild",
        "webBuild",
        "codegen",
        "audit",
        "migrations",
        "freshMigration",
        "drizzleGenerate",
        "drill",
        "programVerifier",
        "phase15Verifier",
        "startupSmoke",
        "githubCi",
        "devinReview",
        "launchVerifier",
    ]
    for gate in required_gates:
        if gates.get(gate) != "PASS":
            fail(f"Phase 16 gate {gate} is not PASS: {gates.get(gate)}")

phase17 = next((row for row in ledger if row.get("phase") == 17), None)
if phase17 is None:
    fail("launch ledger does not contain Phase 17")
else:
    if phase17.get("implementation_status") != "COMPLETE":
        fail("Phase 17 implementation_status is not COMPLETE")
    if not str(phase17.get("final_status", "")).startswith("ACCEPTED"):
        fail("Phase 17 final_status is not ACCEPTED")
    if phase17.get("known_defects") != []:
        fail("Phase 17 ledger still records known defects")
    evidence = phase17.get("evidence", [])
    for required_evidence in [
        "launch-program/phase17-validation.json",
        "launch-program/phase17-chain.json",
        "launch-program/verify-launch.py",
        "docs/engineering/FINAL-INTEGRATION-CANDIDATE.md",
        "docs/engineering/REPLIT-HANDOFF.md",
    ]:
        if required_evidence not in evidence:
            fail(f"Phase 17 ledger does not reference {required_evidence}")

if validation17:
    expected_sha = "3a92a173856a493962e963fcf6318008c3289473"
    if validation17.get("phase") != 17:
        fail("phase17-validation.json does not record phase 17")
    if validation17.get("candidate_sha") != expected_sha:
        fail("phase17-validation.json does not record the exact candidate SHA")
    if validation17.get("candidate_branch") != "devin/final-integration-candidate":
        fail("phase17-validation.json does not record the fixed candidate branch")
    if validation17.get("externalProviderAcceptance") != "independent/not claimed":
        fail("Phase 17 must keep external provider acceptance independent/not claimed")
    approval = validation17.get("ownerApproval", {})
    if approval.get("approved") is not True or approval.get("approved_exact_sha") != expected_sha:
        fail("Phase 17 exact candidate SHA is not owner-approved")
    if validation17.get("known_critical_defects") != []:
        fail("Phase 17 validation still records critical defects")
    gates = validation17.get("gates", {})
    required_gates = [
        "dependencyChainAncestry",
        "stackObservation",
        "exactCandidateSha",
        "ownerApprovedExactSha",
        "cleanCheckoutFrozenInstall",
        "cleanCheckoutFullApiRegression",
        "cleanCheckoutBrowserEgress",
        "cleanCheckoutTypecheck",
        "cleanCheckoutApiBuild",
        "cleanCheckoutWebBuild",
        "cleanCheckoutCodegen",
        "cleanCheckoutAudit",
        "cleanCheckoutMigrations",
        "cleanCheckoutDrizzleGenerate",
        "cleanCheckoutDrill",
        "cleanCheckoutStructuralVerifiers",
        "cleanCheckoutStartupSmoke",
        "replitCandidateDirective",
        "launchVerifier",
        "phase17PrGithubCi",
        "phase17PrDevinReview",
    ]
    for gate in required_gates:
        if gates.get(gate) != "PASS":
            fail(f"Phase 17 gate {gate} is not PASS: {gates.get(gate)}")

if chain17:
    if chain17.get("candidateSha") != "3a92a173856a493962e963fcf6318008c3289473":
        fail("phase17-chain.json does not record the exact candidate SHA")
    prs = chain17.get("pullRequests", [])
    if len(prs) != 30:
        fail(f"phase17-chain.json must contain 30 PRs, found {len(prs)}")
    if [pr.get("pr") for pr in prs] != list(range(33, 63)):
        fail("phase17-chain.json does not contain ordered PRs 33-62")
    if not all(pr.get("ancestorOfCandidate") is True for pr in prs):
        fail("phase17-chain.json has a PR not marked as an exact ancestor of the candidate")

for needle in [
    "devin/final-integration-candidate",
    "3a92a173856a493962e963fcf6318008c3289473",
    "GitHub stack #64",
    "PR #33 through PR #62",
    "Owner approval of the exact candidate SHA is required before any merge",
]:
    if needle not in final_candidate_doc:
        fail(f"FINAL-INTEGRATION-CANDIDATE.md missing required statement: {needle}")

for needle in [
    "FINAL-INTEGRATION-CANDIDATE.md",
    "devin/final-integration-candidate",
    "exactly `3a92a173856a493962e963fcf6318008c3289473`",
    "FINAL-BACKEND-CANDIDATE.md` remains the historical Phase 15 handoff record",
]:
    if needle not in replit_handoff:
        fail(f"REPLIT-HANDOFF.md missing updated candidate directive: {needle}")

original_ledger = read_json(UNIFIED / "phase-ledger.json")
if isinstance(original_ledger, list):
    phases = sorted(row.get("phase") for row in original_ledger if isinstance(row.get("phase"), int))
    if phases != list(range(16)):
        fail("original unified phase ledger no longer contains exactly phases 0-15")

schema_doc = read_text(DOCS / "BACKEND-API-SCHEMA.md")
for needle in ["requireAuthActive", "tokenVersion", "getOptionalActiveCallerPayload"]:
    if needle not in schema_doc:
        fail(f"BACKEND-API-SCHEMA.md missing authentication documentation: {needle}")

orchestrator = read_text(API / "src" / "lib" / "unified-external-capability" / "uecios-orchestrator.ts")
for needle in ["CROSS JOIN LATERAL jsonb_array_elements_text", "coveredCoreDomains", "CORE_DOMAINS"]:
    if needle not in orchestrator:
        fail(f"UECIOS orchestrator missing readiness implementation marker: {needle}")

registration = read_text(API / "src" / "routes" / "unified-external-capability.ts")
if "domains: JSON.stringify(domains)" in registration or "authMethods: JSON.stringify(authMethods)" in registration:
    fail("provider registration still serializes jsonb arrays as JSON strings")

route_offenders = []
routes_dir = API / "src" / "routes"
if routes_dir.exists():
    for path in sorted(routes_dir.glob("*.ts")):
        text = path.read_text(encoding="utf-8")
        if re.search(r"\brequireAuth\b", text):
            route_offenders.append(str(path.relative_to(ROOT)))
if route_offenders:
    fail(f"route files still reference deprecated requireAuth: {route_offenders}")

phase16_test = read_text(API / "src" / "__tests__" / "phase16-launch-hardening.test.ts")
for needle in [
    "rejects revoked tokens across the converted legacy route families",
    "uses the current database role instead of a stale elevated JWT role",
    "treats revoked credentials as anonymous on public personalized routes",
    "rejects revoked admin tokens on admin-only routes",
    "stores registered provider domains as arrays and counts only covered core domains",
]:
    if needle not in phase16_test:
        fail(f"Phase 16 regression test missing evidence case: {needle}")

for path in [LAUNCH / "launch-phase-ledger.json", LAUNCH / "phase16-validation.json", LAUNCH / "phase17-validation.json", LAUNCH / "phase17-chain.json", DOCS / "FINAL-INTEGRATION-CANDIDATE.md"]:
    text = read_text(path)
    if re.search(r"\b(TODO|TBD|fill this in|placeholder text)\b", text, re.I):
        fail(f"unresolved placeholder language in {path.relative_to(ROOT)}")

if errors:
    print(json.dumps({"result": "FAIL", "errors": errors}, indent=2))
    sys.exit(1)

print(json.dumps({
    "result": "PASS",
    "launchPhasesRecorded": len(ledger),
    "phase16ValidatedRevision": validation16.get("validated_revision") if validation16 else None,
    "phase17CandidateSha": validation17.get("candidate_sha") if validation17 else None,
    "phase17OwnerApprovedExactSha": validation17.get("ownerApproval", {}).get("approved_exact_sha") if validation17 else None,
    "originalBackendPhases": "0-15",
    "externalProviderAcceptance": "independent/not claimed",
}, indent=2))
