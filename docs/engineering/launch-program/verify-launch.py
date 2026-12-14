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
validation18 = read_json(LAUNCH / "phase18-validation.json")
validation19 = read_json(LAUNCH / "phase19-validation.json")
runtime19 = read_json(LAUNCH / "phase19-runtime-smoke.json")
browser19 = read_json(LAUNCH / "phase19-browser-smoke.json")
validation20 = read_json(LAUNCH / "phase20-validation.json")
browser20 = read_json(LAUNCH / "phase20-browser-smoke.json")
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

phase18 = next((row for row in ledger if row.get("phase") == 18), None)
if phase18 is None:
    fail("launch ledger does not contain Phase 18")
else:
    if phase18.get("implementation_status") != "COMPLETE":
        fail("Phase 18 implementation_status is not COMPLETE")
    if not str(phase18.get("final_status", "")).startswith("ACCEPTED"):
        fail("Phase 18 final_status is not ACCEPTED")
    if "launch-program/phase18-validation.json" not in phase18.get("evidence", []):
        fail("Phase 18 ledger does not reference phase18-validation.json")

if validation18:
    if validation18.get("phase") != 18:
        fail("phase18-validation.json does not record phase 18")
    if validation18.get("final_integration_head") != "6d12fff0481051f621ac180377194c5542855e6d":
        fail("phase18-validation.json does not record the final integration head")
    for gate in ["migrationCheck", "backendBoot", "healthCheck", "rollbackRehearsal", "pullRequestCi", "devinReview", "replitFinalSynchronization"]:
        if validation18.get("gates", {}).get(gate) != "PASS":
            fail(f"Phase 18 gate {gate} is not PASS")

phase19 = next((row for row in ledger if row.get("phase") == 19), None)
if phase19 is None:
    fail("launch ledger does not contain Phase 19")
else:
    if phase19.get("implementation_status") != "COMPLETE":
        fail("Phase 19 implementation_status is not COMPLETE")
    if not str(phase19.get("final_status", "")).startswith("ACCEPTED"):
        fail("Phase 19 final_status is not ACCEPTED")
    if phase19.get("known_defects") != []:
        fail("Phase 19 ledger still records known defects")
    for required_evidence in [
        "launch-program/phase19-validation.json",
        "launch-program/phase19-runtime-smoke.json",
        "launch-program/phase19-browser-smoke.json",
    ]:
        if required_evidence not in phase19.get("evidence", []):
            fail(f"Phase 19 ledger does not reference {required_evidence}")

if validation19:
    if validation19.get("phase") != 19:
        fail("phase19-validation.json does not record phase 19")
    validated_revision19 = validation19.get("validated_code_revision")
    if not isinstance(validated_revision19, str) or not re.fullmatch(r"[0-9a-f]{40}", validated_revision19):
        fail("phase19-validation.json does not record one full lowercase validated code revision")
    else:
        phase19_text = json.dumps(phase19, sort_keys=True)
        ledger_revisions = set(re.findall(r"\b[0-9a-f]{40}\b", phase19_text))
        if validated_revision19 not in ledger_revisions:
            fail("Phase 19 ledger does not record the same validated code revision as phase19-validation.json")
        conflicting_revisions = ledger_revisions - {validated_revision19}
        if conflicting_revisions:
            fail(f"Phase 19 ledger records conflicting validated revisions: {sorted(conflicting_revisions)}")
    if validation19.get("externalProviderAcceptance") != "independent/not claimed":
        fail("Phase 19 must keep external provider acceptance independent/not claimed")
    required_gates = [
        "webTypecheck", "apiTypecheck", "webProductionBuild", "apiBuild", "backendBoot", "healthCheck",
        "runtimeApiSmoke", "browserRouteSmoke", "operationsSideEffectVisibility", "learningResearchState",
        "workspaceSnapshotBoundary", "replitExactHeadSynchronization", "pullRequestCi", "devinReview",
        "noProductionDeployment", "noLiveProviderVerification", "noLivePaymentOperation", "noPublicLaunch", "forbiddenClaimScan", "smokeCredentialDisposal",
    ]
    for gate in required_gates:
        if validation19.get("gates", {}).get(gate) != "PASS":
            fail(f"Phase 19 gate {gate} is not PASS: {validation19.get('gates', {}).get(gate)}")

if runtime19:
    if runtime19.get("status") != "PASS":
        fail("phase19 runtime smoke is not PASS")
    results19 = runtime19.get("results", [])
    if len(results19) < 70 or any(row.get("status") != "pass" for row in results19):
        fail("phase19 runtime smoke does not contain at least 70 passing steps")
    if "runId" in runtime19 or any("p19-" in str(row) and "[redacted-run-id]" not in str(row) for row in results19):
        fail("phase19 runtime smoke exposes an unredacted credential-adjacent run identifier")
    names19 = {row.get("name") for row in results19}
    for required_step in ["operations inspect completed workflow", "learning inspect recurring research state", "devices replay server event history", "auth rotate disposable smoke password", "auth old smoke password rejected"]:
        if required_step not in names19:
            fail(f"phase19 runtime smoke missing required step: {required_step}")

if browser19:
    if browser19.get("status") != "PASS":
        fail("phase19 browser smoke is not PASS")
    expected_routes = {"/workspace", "/factory", "/economy", "/commerce", "/acquisition", "/operations", "/learning", "/devices"}
    route_results = browser19.get("results", {})
    if set(route_results) != expected_routes or not all(row.get("ok") is True and not row.get("errors") for row in route_results.values()):
        fail("phase19 browser smoke does not pass exactly the required lifecycle routes")


phase20 = next((row for row in ledger if row.get("phase") == 20), None)
if phase20 is None:
    fail("launch ledger does not contain Phase 20")
else:
    if phase20.get("implementation_status") != "COMPLETE":
        fail("Phase 20 implementation_status is not COMPLETE")
    if not str(phase20.get("final_status", "")).startswith("ACCEPTED"):
        fail("Phase 20 final_status is not ACCEPTED")
    if phase20.get("known_defects") != []:
        fail("Phase 20 ledger still records known defects")
    for required_evidence in ["launch-program/phase20-validation.json", "launch-program/phase20-browser-smoke.json", "launch-program/verify-launch.py"]:
        if required_evidence not in phase20.get("evidence", []):
            fail(f"Phase 20 ledger does not reference {required_evidence}")

if validation20:
    if validation20.get("phase") != 20:
        fail("phase20-validation.json does not record phase 20")
    validated_revision20 = validation20.get("validated_code_revision")
    if not isinstance(validated_revision20, str) or not re.fullmatch(r"[0-9a-f]{40}", validated_revision20):
        fail("phase20-validation.json does not record one full lowercase validated code revision")
    elif validated_revision20 not in json.dumps(phase20, sort_keys=True):
        fail("Phase 20 ledger does not record the same validated code revision as phase20-validation.json")
    if validation20.get("externalProviderAcceptance") != "independent/not claimed":
        fail("Phase 20 must keep external provider acceptance independent/not claimed")
    if validation20.get("known_critical_defects") != []:
        fail("Phase 20 validation still records critical defects")
    required_gates20 = [
        "rootTypecheck", "webProductionBuild", "apiBuild", "backendBoot", "healthCheck",
        "focusedAshContinuityRegression", "browserContinuitySmoke", "replitExactHeadSynchronization",
        "pullRequestCi", "devinReview", "noProductionDeployment", "noLiveProviderVerification",
        "noLivePaymentOperation", "noLiveFinancialCustody", "noPublicLaunch",
    ]
    for gate in required_gates20:
        if validation20.get("gates", {}).get(gate) != "PASS":
            fail(f"Phase 20 gate {gate} is not PASS: {validation20.get('gates', {}).get(gate)}")

if browser20:
    if browser20.get("status") != "PASS":
        fail("phase20 browser continuity smoke is not PASS")
    results20 = browser20.get("results", [])
    if len(results20) != 12 or any(row.get("status") != "pass" for row in results20):
        fail("phase20 browser continuity smoke does not contain exactly 12 passing steps")
    names20 = {row.get("name") for row in results20}
    for required_step in [
        "record page change without restarting the conversation",
        "restore server history after reload and browser-cache clearing",
        "share the same browser-device session across a second tab",
        "closing the final enabled tab disconnects the shared session",
        "restore shared conversation on a separate browser device",
        "turning ASH off disconnects and turning it on reconnects the session",
        "in-app logout disconnects the final active session",
    ]:
        if required_step not in names20:
            fail(f"phase20 browser continuity smoke missing required step: {required_step}")
    safety20 = browser20.get("safety", {})
    for boundary in ["liveProviderVerification", "livePaymentOperation", "liveFinancialCustody", "productionDeployment", "publicLaunch"]:
        if safety20.get(boundary) is not False:
            fail(f"phase20 browser smoke safety boundary {boundary} is not false")

continuity_source = read_text(ROOT / "artifacts" / "web" / "src" / "lib" / "ashDeviceContinuity.js")
ash_context_source = read_text(ROOT / "artifacts" / "web" / "src" / "contexts" / "AshConversationContext.jsx")
device_lifecycle_source = read_text(API / "src" / "lib" / "device-lifecycle" / "index.ts")
ash_live_source = read_text(API / "src" / "lib" / "ash-live" / "server.ts")
for needle in ["ensureWebAshContinuity", "ash-shared-conversation-v1", "expectedReconnectCount", "navigator.locks"]:
    if needle not in continuity_source:
        fail(f"web continuity helper missing implementation marker: {needle}")
for needle in ["deviceSessionId", "session.history", "sbep:before-logout", "countWebAshPresence"]:
    if needle not in ash_context_source:
        fail(f"ASH conversation context missing continuity marker: {needle}")
for needle in ["expectedReconnectCount", "Device session changed after disconnect was requested"]:
    if needle not in device_lifecycle_source:
        fail(f"device lifecycle missing generation-guard marker: {needle}")
for needle in ["validateLiveDeviceSession", "device_session_invalid", "session.history"]:
    if needle not in ash_live_source:
        fail(f"ASH Live server missing durable-session marker: {needle}")

app_source = read_text(ROOT / "artifacts" / "web" / "src" / "App.jsx")
for route in ["/workspace", "/factory", "/economy", "/commerce", "/acquisition", "/operations", "/learning", "/devices"]:
    if f'path="{route}"' not in app_source:
        fail(f"App.jsx missing protected lifecycle route {route}")
if "<AshDock" not in app_source:
    fail("App.jsx no longer renders the global AshDock")

operations_source = read_text(API / "src" / "lib" / "operations-lifecycle" / "index.ts")
learning_source = read_text(API / "src" / "lib" / "learning-lifecycle" / "index.ts")
operations_page = read_text(ROOT / "artifacts" / "web" / "src" / "pages" / "OperationsPage.jsx")
learning_page = read_text(ROOT / "artifacts" / "web" / "src" / "pages" / "LearningPage.jsx")
workspace_panel = read_text(ROOT / "artifacts" / "web" / "src" / "components" / "workspace" / "WorkspaceProjectsPanel.jsx")
if "sideEffects," not in operations_source:
    fail("operations workflow detail does not expose persisted sideEffects")
if "listLearningResearchCycles" not in learning_source:
    fail("learning lifecycle does not expose recurring research state")
if "External side effects" not in operations_page or "owner resolution is required" not in operations_page:
    fail("operations page missing persistent side-effect resolution visibility")
if "Inspect recurring research state" not in learning_page or "next due" not in learning_page:
    fail("learning page missing recurring cadence/next-due visibility")
if "Workspace snapshots" not in workspace_panel or "admin snapshot endpoint" not in workspace_panel:
    fail("workspace panel missing snapshot state/admin-boundary visibility")
web_source = "".join(path.read_text(encoding="utf-8", errors="ignore") for path in (ROOT / "artifacts" / "web" / "src").rglob("*.jsx"))
for forbidden_claim in [
    "live revenue verified",
    "money transferred",
    "desktop controlled",
    "Unreal connected",
    "production deployed",
    "Provider connected",
    "guaranteed earnings",
]:
    if forbidden_claim.lower() in web_source.lower():
        fail(f"web source still contains forbidden unverified claim: {forbidden_claim}")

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

for path in [LAUNCH / "launch-phase-ledger.json", LAUNCH / "phase16-validation.json", LAUNCH / "phase17-validation.json", LAUNCH / "phase17-chain.json", LAUNCH / "phase20-validation.json", DOCS / "FINAL-INTEGRATION-CANDIDATE.md"]:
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
    "phase20ValidatedRevision": validation20.get("validated_code_revision") if validation20 else None,
    "originalBackendPhases": "0-15",
    "externalProviderAcceptance": "independent/not claimed",
}, indent=2))
