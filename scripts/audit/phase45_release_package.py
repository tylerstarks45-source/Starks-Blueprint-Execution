#!/usr/bin/env python3
"""Generate Project TITAN Phase 45 acceptance and release-package evidence.

The script is evidentiary, not a replacement for runtime validation. It verifies
that exact acceptance-test evidence exists and assembles machine-readable
inventories from the repository. Runtime pass/fail results are recorded
separately in phase45-validation.json after the final gates execute.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
from datetime import datetime, timezone
from itertools import product
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TITAN = ROOT / "docs" / "engineering" / "titan"
TEST_DIR = ROOT / "artifacts" / "api-server" / "src" / "__tests__"
BASELINE = "46d58859"


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def rel(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


def read(path: str | Path) -> str:
    return (ROOT / path).read_text(encoding="utf-8") if isinstance(path, str) else path.read_text(encoding="utf-8")


def write_json(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def test_present(filename: str, title: str) -> bool:
    path = TEST_DIR / filename
    if not path.exists():
        return False
    text = path.read_text(encoding="utf-8")
    pattern = r"\bit(?:\.\w+)?\([\"'`]" + re.escape(title) + r"[\"'`]"
    return re.search(pattern, text) is not None


def evidence_test(filename: str, title: str, note: str, runtime_class: str | None = None) -> dict:
    row = {"type": "acceptance_test", "file": f"artifacts/api-server/src/__tests__/{filename}", "test": title, "evidenceNote": note}
    if runtime_class:
        row["runtimeClass"] = runtime_class
    return row


def evidence_artifact(path: str, note: str) -> dict:
    return {"type": "artifact", "file": path, "evidenceNote": note}


SCENARIOS = [
    (1, "ASH creates a new business.", [evidence_test("empire-structure.test.ts", "ASH tools create businesses, streams and assets for the calling user only", "The native create_business tool is executed for the authenticated owner; ownership isolation is asserted."), evidence_test("ash-control-missions.test.ts", "lets co-pilot build directly in chat", "ASH mission/chat control executes a create_business tool call in co-pilot mode.")]),
    (2, "ASH researches an unfamiliar business.", [evidence_test("phase33-apex-intelligence.test.ts", "progresses an unfamiliar business through the complete approved sandbox lifecycle", "The acceptance lifecycle begins by researching an unfamiliar API business model before execution.")]),
    (3, "APEX identifies knowledge gaps.", [evidence_test("phase33-apex-intelligence.test.ts", "progresses an unfamiliar business through the complete approved sandbox lifecycle", "The blueprint records knowledge-gap decisions and owner-action/research steps instead of fabricating competence.")]),
    (4, "APEX identifies capability gaps.", [evidence_test("phase33-apex-intelligence.test.ts", "progresses an unfamiliar business through the complete approved sandbox lifecycle", "Capability decisions include reuse, integration development, software development, browser/device operation, delegation and owner action.")]),
    (5, "ASH discovers an unfamiliar provider.", [evidence_test("phase31-universal-connections.test.ts", "supports ASH-assisted connection, explicit project/device scopes, and unfamiliar-provider discovery without fake connectors", "Provider discovery is exercised without inventing a nonfunctional connector.")]),
    (6, "ASH develops a missing integration.", [evidence_test("phase31-universal-connections.test.ts", "generates, sandbox-tests, approves, executes, versions, rolls back, repairs and revokes unfamiliar-provider adapters", "The full governed adapter lifecycle is tested in sandbox.")]),
    (7, "A user manually connects a test service.", [evidence_test("phase31-universal-connections.test.ts", "supports manual connection, testing, execution, monitoring, failure detection, repair, sharing, rotation and history without exposing credentials", "Manual connection creation, testing and execution are covered without credential exposure.")]),
    (8, "ASH connects an authorized test service.", [evidence_test("phase31-universal-connections.test.ts", "supports ASH-assisted connection, explicit project/device scopes, and unfamiliar-provider discovery without fake connectors", "ASH-assisted connection uses explicit authorization and scopes.")]),
    (9, "Connections appear under the correct business.", [evidence_test("phase32-business-import.test.ts", "auto-discovers existing authorized platform assets, revenue streams and connections without inventory input", "Discovery links authorized connections to the represented business."), evidence_test("phase31-universal-connections.test.ts", "supports manual connection, testing, execution, monitoring, failure detection, repair, sharing, rotation and history without exposing credentials", "Business/project/device scopes are part of connection state.")]),
    (10, "Shared connections enforce authorized scope.", [evidence_test("phase31-universal-connections.test.ts", "supports manual connection, testing, execution, monitoring, failure detection, repair, sharing, rotation and history without exposing credentials", "Sharing, project/device scope, rotation and credential secrecy are asserted.")]),
    (11, "ASH builds a software application.", [evidence_test("phase29-software-engineering.test.ts", "creates an isolated owner-scoped workspace from an authorized factory build", "A governed factory build creates an isolated engineering workspace."), evidence_test("phase28-ash-capabilities.test.ts", "executes representative operations across software, operations, economy and device control", "ASH executes representative software-factory operations through governed tools.")]),
    (12, "ASH edits an existing repository.", [evidence_test("phase29-software-engineering.test.ts", "applies coordinated multi-file changes, executes an allowlisted terminal command and runs regression tests", "Coordinated repository editing is tested inside the authorized workspace.")]),
    (13, "ASH repairs a defect.", [evidence_test("phase29-software-engineering.test.ts", "represents defect repair through failure diagnosis and a corrected regression run", "Failure diagnosis and corrected regression evidence demonstrate defect repair.")]),
    (14, "ASH tests and previews software.", [evidence_test("phase29-software-engineering.test.ts", "starts an isolated loopback preview, validates it in a browser and inspects bounded logs", "Preview, browser validation and bounded logs are tested."), evidence_test("phase29-software-engineering.test.ts", "applies coordinated multi-file changes, executes an allowlisted terminal command and runs regression tests", "Regression execution after edits is tested.")]),
    (15, "ASH deploys to a sandbox.", [evidence_test("phase29-software-engineering.test.ts", "deploys, monitors, rolls back and stops sandbox deployments using verified factory revisions", "Only sandbox deployment is claimed; production deployment is outside scope.")]),
    (16, "ASH monitors deployment health.", [evidence_test("phase29-software-engineering.test.ts", "deploys, monitors, rolls back and stops sandbox deployments using verified factory revisions", "The same acceptance test monitors deployment health.")]),
    (17, "ASH rolls back a failed revision.", [evidence_test("phase29-software-engineering.test.ts", "deploys, monitors, rolls back and stops sandbox deployments using verified factory revisions", "Rollback and stop behavior are exercised against verified factory revisions.")]),
    (18, "ASH imports an existing test business.", [evidence_test("phase32-business-import.test.ts", "runs the full read-only import lifecycle and executes only an approved sandbox improvement", "Import starts read-only and requires owner approval before mutation.")]),
    (19, "ASH maps its infrastructure.", [evidence_test("phase32-business-import.test.ts", "runs the full read-only import lifecycle and executes only an approved sandbox improvement", "The import lifecycle builds the infrastructure map and assessment."), evidence_test("phase32-business-import.test.ts", "auto-discovers existing authorized platform assets, revenue streams and connections without inventory input", "Asset, revenue and connection discovery feed the map.")]),
    (20, "ASH identifies growth opportunities.", [evidence_test("phase32-business-import.test.ts", "runs the full read-only import lifecycle and executes only an approved sandbox improvement", "Assessment output includes opportunities before any improvement is executed.")]),
    (21, "ASH executes an approved improvement.", [evidence_test("phase32-business-import.test.ts", "runs the full read-only import lifecycle and executes only an approved sandbox improvement", "Only the owner-approved sandbox improvement executes.")]),
    (22, "ASH manages a simulated $500 mission.", [evidence_test("phase35-financial-growth.test.ts", "creates an idempotent simulated mission with feasibility, comparison, forecast, risk and exact-cent treasury controls", "The fixture uses budgetCents 50000 ($500) with exact-cent simulation controls.")]),
    (23, "ASH evaluates a $5,000 monthly revenue objective.", [evidence_test("phase35-financial-growth.test.ts", "creates an idempotent simulated mission with feasibility, comparison, forecast, risk and exact-cent treasury controls", "The fixture targetMonthlyCents is 500000 ($5,000/month); feasibility, forecast and variance are evaluated.")]),
    (24, "ASH enforces spending limits.", [evidence_test("phase35-financial-growth.test.ts", "enforces caps, reserve floors, loss limits and real-money rejection before any reservation", "Caps, reserve floors, loss limits and simulation boundaries are enforced."), evidence_test("phase35-financial-growth.test.ts", "serializes concurrent spending decisions so simultaneous requests cannot exceed the cap", "Concurrent spending cannot bypass the cap."), evidence_test("phase35-financial-growth.test.ts", "requires central owner approval above threshold, settles exact cents, separates verified results from projections and emergency-stops deterministically", "Above-threshold spending requires central owner approval.")]),
    (25, "A user manages 20 isolated test businesses.", [evidence_test("phase27-empire-isolation.test.ts", "measures 20 isolated businesses and verifies canonical context switching, portfolio aggregation, and frozen jobs", "Exactly 20 isolated businesses are created and measured.")]),
    (26, "Business switching preserves active job context.", [evidence_test("phase27-empire-isolation.test.ts", "measures 20 isolated businesses and verifies canonical context switching, portfolio aggregation, and frozen jobs", "Canonical business switching and frozen active-job context are asserted."), evidence_test("phase27-empire-isolation.test.ts", "binds ASH conversations to verified business context and rejects foreign or conflicting businesses", "Conversation business binding rejects foreign/conflicting context.")]),
    (27, "ASH communicates while building.", [evidence_test("phase30-builder-backend.test.ts", "supports simultaneous ASH conversation and authorized engineering execution with conflict coordination", "Conversation continues while authorized engineering execution is active.")]),
    (28, "Builder receives real execution progress.", [evidence_test("phase30-builder-backend.test.ts", "runs plans, regression tests, preview/browser validation, debugging evidence, reviews and checkpoints", "Builder progress and execution evidence are exposed through the unified contract."), evidence_test("phase30-builder-backend.test.ts", "creates projects, starts persistent verified sessions and exposes the unified state contract", "The unified state contract carries real session state rather than static mock progress.")]),
    (29, "ASH opens a supported browser.", [evidence_test("phase37-device-browser-permissions.test.ts", "completes and verifies a multi-step browser workflow with interface-change recovery", "Workflow evidence begins with open_browser in an isolated supported browser.", "conditionalBrowserRuntime")]),
    (30, "ASH opens a supported search engine.", [evidence_test("phase37-device-browser-permissions.test.ts", "completes and verifies a multi-step browser workflow with interface-change recovery", "The workflow includes open_search_engine against the isolated fixture search service.", "conditionalBrowserRuntime")]),
    (31, "ASH performs multi-source research.", [evidence_test("phase34-continuous-intelligence.test.ts", "runs multi-source research, retains evidence, opens pages, detects contradictions and preserves privacy isolation", "Multi-source research is exercised with evidence and source handling.")]),
    (32, "ASH retains verified research findings.", [evidence_test("phase34-continuous-intelligence.test.ts", "runs multi-source research, retains evidence, opens pages, detects contradictions and preserves privacy isolation", "Retention and privacy isolation are asserted."), evidence_test("ash-agent.test.ts", "research tool reuses retained evidence and returns source provenance", "Retained evidence is reused with provenance.")]),
    (33, "ASH operates an authorized test website.", [evidence_test("phase37-device-browser-permissions.test.ts", "completes and verifies a multi-step browser workflow with interface-change recovery", "The workflow reads, clicks, completes forms, uploads/downloads and tests an isolated fixture website.", "conditionalBrowserRuntime")]),
    (34, "ASH navigates an authorized test account.", [evidence_test("phase37-device-browser-permissions.test.ts", "operates an authorized test account through vault-referenced protected sign-in", "Vault-referenced credentials operate only the authorized fixture account; raw credentials are rejected.", "conditionalBrowserRuntime")]),
    (35, "ASH moves the mouse in a controlled environment.", [evidence_test("phase37-device-browser-permissions.test.ts", "enforces granular scopes, approvals, sessions, audit and immediate revocation through the desktop job protocol", "mouse_move executes only after approval through the controlled desktop job protocol.")]),
    (36, "ASH clicks and types.", [evidence_test("phase37-device-browser-permissions.test.ts", "enforces granular scopes, approvals, sessions, audit and immediate revocation through the desktop job protocol", "mouse_click and keyboard_type controlled jobs are approved and completed.")]),
    (37, "ASH opens a supported application.", [evidence_test("phase37-device-browser-permissions.test.ts", "enforces granular scopes, approvals, sessions, audit and immediate revocation through the desktop job protocol", "launch_application and window-management actions are controlled protocol jobs.")]),
    (38, "ASH creates and edits a permitted file.", [evidence_test("phase37-device-browser-permissions.test.ts", "enforces granular scopes, approvals, sessions, audit and immediate revocation through the desktop job protocol", "create_file and edit_file controlled jobs are approved and completed.")]),
    (39, "ASH executes an authorized terminal command.", [evidence_test("phase37-device-browser-permissions.test.ts", "enforces granular scopes, approvals, sessions, audit and immediate revocation through the desktop job protocol", "execute_terminal is represented as a controlled job with approval and audit."), evidence_test("phase29-software-engineering.test.ts", "applies coordinated multi-file changes, executes an allowlisted terminal command and runs regression tests", "Engineering terminal execution is allowlisted rather than arbitrary shell access.")]),
    (40, "ASH completes a multi-step computer task.", [evidence_test("phase37-device-browser-permissions.test.ts", "enforces granular scopes, approvals, sessions, audit and immediate revocation through the desktop job protocol", "desktop_workflow chains controlled mouse/keyboard/browser steps.")]),
    (41, "Device permissions restrict unauthorized operations.", [evidence_test("phase37-device-browser-permissions.test.ts", "enforces granular scopes, approvals, sessions, audit and immediate revocation through the desktop job protocol", "Granular scopes, levels and approval requirements gate jobs."), evidence_test("phase21-device-control.test.ts", "enforces device scopes, safe action validation, pairing device binding and tenant isolation", "Legacy device scopes and safe-action validation remain enforced.")]),
    (42, "Revoked permissions take effect.", [evidence_test("phase37-device-browser-permissions.test.ts", "enforces granular scopes, approvals, sessions, audit and immediate revocation through the desktop job protocol", "Immediate revocation is part of the desktop job protocol acceptance."), evidence_test("phase13-devices.test.ts", "revokes device access and rejects later connect, event and cross-tenant use", "Revoked device access rejects later use.")]),
    (43, "Emergency stop terminates execution.", [evidence_test("phase37-device-browser-permissions.test.ts", "stops queued execution immediately through emergency stop and permits controlled recovery", "Queued execution stops immediately; controlled recovery is explicit."), evidence_test("phase21-device-control.test.ts", "supports emergency stop, resume, cancellation and agent revocation without hidden control", "Emergency stop and revocation have no hidden control path.")]),
    (44, "Browser and computer jobs retain business context.", [evidence_test("phase37-device-browser-permissions.test.ts", "enforces granular scopes, approvals, sessions, audit and immediate revocation through the desktop job protocol", "Control jobs carry verified businessId/project context."), evidence_test("phase37-device-browser-permissions.test.ts", "completes and verifies a multi-step browser workflow with interface-change recovery", "Browser workflow input includes verified business context.", "conditionalBrowserRuntime")]),
    (45, "ASH continues scheduled research without an active frontend session.", [evidence_test("scheduled-research.test.ts", "researches eligible businesses once per week", "Scheduler-driven research runs independently of an active frontend."), evidence_test("phase34-continuous-intelligence.test.ts", "executes event-driven and scheduler-driven missions inside run budgets", "Scheduler execution remains bounded by run budgets.")]),
    (46, "ASH delegates work to OMEGA.", [evidence_test("phase39-ash-omega-communication.test.ts", "demonstrates delegation, execution, result delivery, reports, ASH review, correction, rejection and priority coordination", "ASH-to-OMEGA delegation is exercised.")]),
    (47, "OMEGA returns verifiable results.", [evidence_test("phase39-ash-omega-communication.test.ts", "demonstrates delegation, execution, result delivery, reports, ASH review, correction, rejection and priority coordination", "Execution results and reports return through the versioned communication contract."), evidence_test("phase38-omega-workforce.test.ts", "executes representative governed tasks for every department with review, cost and telemetry evidence", "Representative OMEGA tasks include review, cost and telemetry evidence.")]),
    (48, "ASH reviews and requests corrections.", [evidence_test("phase39-ash-omega-communication.test.ts", "demonstrates delegation, execution, result delivery, reports, ASH review, correction, rejection and priority coordination", "Review, correction and rejection paths are explicit.")]),
    (49, "Owner workforce controls operate correctly.", [evidence_test("phase39-ash-omega-communication.test.ts", "provides owner command visibility and granular department, agent, pause, resume and emergency controls", "Owner visibility plus department/agent/pause/resume/emergency controls are tested.")]),
    (50, "ASH remains operational without OMEGA.", [evidence_test("phase39-ash-omega-communication.test.ts", "enforces communication idempotency, secret rejection, timeouts, retries, circuit breakers, permission approval and outage independence", "Outage independence is explicit."), evidence_test("phase38-omega-workforce.test.ts", "supports cancellation, retry recovery, escalation evidence and workforce independence controls", "Workforce independence controls are tested.")]),
    (51, "ASH prepares Business #2 for sale.", [evidence_test("phase40-sgg-exchange.test.ts", "generates a Business Digital Passport, evidence-based valuation and executes the exact ASH sell-business command", "The exact command 'Hey ASH, sell Business #2.' creates the sale preparation/listing path.")]),
    (52, "ASH generates an evidence-based valuation.", [evidence_test("phase40-sgg-exchange.test.ts", "generates a Business Digital Passport, evidence-based valuation and executes the exact ASH sell-business command", "Valuation uses ledger evidence and includes a non-guarantee disclaimer.")]),
    (53, "ASH publishes an authorized test listing.", [evidence_test("phase40-sgg-exchange.test.ts", "generates a Business Digital Passport, evidence-based valuation and executes the exact ASH sell-business command", "The exact ASH command publishes a test listing."), evidence_test("phase40-sgg-exchange.test.ts", "supports private listings, auctions, moderation, versioning and filtered access", "Listing validation, authorization, publication and moderation are covered.")]),
    (54, "Buyers search and compare businesses.", [evidence_test("phase40-sgg-exchange.test.ts", "supports marketplace search, watchlists, offers, counteroffers, confidential diligence and authorized sandbox transaction completion", "Search, comparison metadata and watchlists are exercised.")]),
    (55, "Buyers and sellers negotiate test offers.", [evidence_test("phase40-sgg-exchange.test.ts", "supports marketplace search, watchlists, offers, counteroffers, confidential diligence and authorized sandbox transaction completion", "Offers, counteroffers and idempotent negotiation state are tested.")]),
    (56, "Confidential due diligence permissions work.", [evidence_test("phase40-sgg-exchange.test.ts", "supports marketplace search, watchlists, offers, counteroffers, confidential diligence and authorized sandbox transaction completion", "Confidential diligence access is granted only through transaction scope."), evidence_test("phase40-sgg-exchange.test.ts", "supports private listings, auctions, moderation, versioning and filtered access", "Private listing access keys and filtered search behavior are tested.")]),
    (57, "A test business transfers between accounts.", [evidence_test("phase41-secure-transfers.test.ts", "completes an individual business transfer with manifests, data room, payment evidence, ownership reassignment, rotation and ASH handoff", "Individual transfer completes in an isolated environment without provider mutation.")]),
    (58, "A test empire transfers between accounts.", [evidence_test("phase41-secure-transfers.test.ts", "completes an empire transfer in an isolated environment", "Empire transfer is isolated and explicit."), evidence_test("phase41-secure-transfers.test.ts", "completes a portfolio transfer across multiple businesses with duplicate independent handoffs", "Portfolio transfer across multiple businesses is also covered.")]),
    (59, "Previous owner access is revoked.", [evidence_test("phase41-secure-transfers.test.ts", "completes an individual business transfer with manifests, data room, payment evidence, ownership reassignment, rotation and ASH handoff", "Ownership reassignment, rotation and ASH handoff revoke prior operational access.")]),
    (60, "Unrelated user data remains protected.", [evidence_test("phase41-secure-transfers.test.ts", "supports disputes, admin recovery, privacy protection and duplicate prevention without payment or provider mutation", "Privacy protection and duplicate prevention are explicit."), evidence_test("route-auth-sweep.test.ts", "keeps business-graph data scoped to the business owner", "Cross-owner business data remains hidden.")]),
    (61, "Business knowledge transfers without private memory leakage.", [evidence_test("phase41-secure-transfers.test.ts", "completes an individual business transfer with manifests, data room, payment evidence, ownership reassignment, rotation and ASH handoff", "Transfer manifests/handoff include business knowledge boundaries."), evidence_test("phase41-secure-transfers.test.ts", "supports disputes, admin recovery, privacy protection and duplicate prevention without payment or provider mutation", "Privacy protection guards unrelated/private memory.")]),
    (62, "A professional service is listed and fulfilled.", [evidence_test("phase40-sgg-exchange.test.ts", "supports professional-service packages, proposals, OMEGA sandbox fulfillment, revisions, acceptance, reviews and disputes", "Professional-service listing, proposal, sandbox fulfillment, acceptance and disputes are tested.")]),
    (63, "Marketplace fees are calculated correctly.", [evidence_test("phase40-sgg-exchange.test.ts", "preserves the legacy blueprint marketplace, rejects secret-bearing payloads and keeps monetization configurable without billing execution", "Configurable monetization and exact fee quotes are tested without live billing execution.")]),
    (64, "Interrupted transfers recover safely.", [evidence_test("phase41-secure-transfers.test.ts", "blocks execution when post-backup integrity changes and continues after the mismatch is corrected", "Interrupted/inconsistent transfer state blocks unsafe execution and recovers after correction."), evidence_test("phase41-secure-transfers.test.ts", "supports disputes, admin recovery, privacy protection and duplicate prevention without payment or provider mutation", "Dispute and admin recovery paths are covered.")]),
    (65, "Integration outages are handled correctly.", [evidence_test("phase31-universal-connections.test.ts", "supports manual connection, testing, execution, monitoring, failure detection, repair, sharing, rotation and history without exposing credentials", "Failure detection and repair are explicit."), evidence_test("phase39-ash-omega-communication.test.ts", "enforces communication idempotency, secret rejection, timeouts, retries, circuit breakers, permission approval and outage independence", "Timeouts, retries, circuit breakers and outage independence are covered.")]),
    (66, "ASH continues operating without visualization.", [evidence_test("phase42-visualization-contracts.test.ts", "supports a mock Unreal client through synchronized continuity, morph state, data channels and outage-independent recovery", "Outage-independent recovery proves visualization is not a runtime dependency."), evidence_test("phase30-builder-backend.test.ts", "publishes visualization timing and animation metadata without making visualization a runtime dependency", "Builder explicitly treats visualization metadata as optional.")]),
    (67, "Validated learning improves a subsequent comparable mission.", [evidence_test("phase34-continuous-intelligence.test.ts", "resolves contradictions and demonstrates measurable improvement in a subsequent comparable mission", "Measured improvement on a subsequent comparable mission is explicit."), evidence_test("phase11-learning.test.ts", "compiles a verified workflow, measures reuse improvement, activates it, and records cited later decisions", "Learning-package reuse improvement and cited decisions remain covered.")]),
    (68, "Every supported user-facing operation has an appropriate ASH execution pathway or documented limitation.", [evidence_test("phase43-contract-mapping.test.ts", "covers every resolved backend operation exactly once with complete frontend contract metadata", "All 1,557 resolved backend operations are mapped exactly once."), evidence_test("phase43-contract-mapping.test.ts", "maps every required future page to backend and ASH execution pathways", "Required future pages map to backend and ASH pathways."), evidence_artifact("docs/engineering/titan/phase43-capability-map.json", "Capability map is static contract evidence and records execution pathways plus limitations/precision.")]),
    (69, "Existing verified functionality remains operational.", [evidence_test("phase14-regression.test.ts", "keeps the regression matrix complete for every business, scenario, stream, family and evidence reference", "Cross-phase regression matrix completeness is enforced."), evidence_test("phase14-regression.test.ts", "composes software, acquisition, commerce, operations, economics and cross-device continuity in one owner-scoped journey", "Representative existing functionality is composed in one owner-scoped regression journey.")]),
    (70, "All critical security and permission boundaries remain enforced.", [evidence_test("route-auth-sweep.test.ts", "rejects anonymous callers on every non-public mutating route", "Anonymous callers are rejected across non-public mutations."), evidence_test("route-auth-sweep.test.ts", "rejects revoked tokens on every non-public mutating route", "Revoked tokens are rejected across non-public mutations."), evidence_test("security-hardening.test.ts", "sets helmet headers and hides x-powered-by on API responses", "Transport hardening headers are enforced."), evidence_test("public-network-policy.test.ts", "blocks mapped and transition addresses consistently at DNS resolution", "SSRF/public-network policy blocks mapped and transition addresses at DNS resolution."), evidence_artifact("docs/engineering/titan/phase44-security-assessment.json", "Phase 44 security matrix covers 29/29 controls."), evidence_artifact("docs/engineering/titan/phase44-static-analysis.json", "Final static analysis reports zero unresolved findings with controlled uses reviewed.")]),
]


def validate_scenarios() -> tuple[list[dict], list[str]]:
    rows: list[dict] = []
    problems: list[str] = []
    for number, requirement, evidence in SCENARIOS:
        checked = []
        ok = True
        for item in evidence:
            item = dict(item)
            if item["type"] == "acceptance_test":
                filename = Path(item["file"]).name
                if item.get("test"):
                    present = test_present(filename, item["test"])
                else:
                    present = (TEST_DIR / filename).exists()
                item["staticEvidencePresent"] = present
                ok = ok and present
                if not present:
                    problems.append(f"scenario {number}: missing test evidence {filename} :: {item.get('test')}")
            else:
                present = (ROOT / item["file"]).exists()
                item["staticEvidencePresent"] = present
                ok = ok and present
                if not present:
                    problems.append(f"scenario {number}: missing artifact {item['file']}")
            checked.append(item)
        rows.append({
            "scenario": number,
            "requirement": requirement,
            "status": "static_evidence_mapped" if ok else "missing_static_evidence",
            "evidence": checked,
            "executionValidation": "phase45-validation.json records the final runtime regression result; this matrix alone is a coverage map, not a pass claim",
        })
    return rows, problems


def const_array(text: str, name: str) -> list[str]:
    m = re.search(r"export const " + re.escape(name) + r"\s*=\s*\[([\s\S]*?)\]\s*as const", text)
    if not m:
        return []
    return re.findall(r"[\"']([^\"']+)[\"']", m.group(1))


def extract_ash_tools() -> dict:
    tools_text = read("artifacts/api-server/src/lib/ash-agent/tools.ts")
    lifecycle_text = read("artifacts/api-server/src/lib/ash-agent/lifecycle-tools.ts")
    native = sorted(set(re.findall(r"^    name: \"([^\"]+)\",$", tools_text, flags=re.M)))
    groups = re.findall(r"groupSpec\(\"([^\"]+)\",\s*\"([^\"]+)\"", lifecycle_text)
    lifecycle = [{"tool": name, "description": desc} for name, desc in groups]
    lifecycle.append({"tool": "browser_task", "description": "Run one bounded browser task starting at a public URL with no provider/CAPTCHA/paywall bypass."})
    return {
        "sourceFiles": ["artifacts/api-server/src/lib/ash-agent/tools.ts", "artifacts/api-server/src/lib/ash-agent/lifecycle-tools.ts"],
        "nativeTools": native,
        "nativeToolCount": len(native),
        "governedLifecycleTools": lifecycle,
        "governedLifecycleToolCount": len(lifecycle),
        "executionBoundary": "typed governed operations only; no unrestricted privileged API proxy; owner-only financial/legal/credential/deployment approvals remain outside model authority",
    }


def extract_openrouter_invocations() -> list[dict]:
    rows = []
    base = ROOT / "artifacts" / "api-server" / "src"
    for path in sorted(base.rglob("*.ts")):
        if "__tests__" in path.parts:
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        if not re.search(r"from [\"'][^\"']*openrouter[\"']|require\([\"'][^\"']*openrouter", text):
            continue
        imports = []
        for m in re.finditer(r"import\s*(?:type\s*)?\{([^}]+)\}\s*from\s*[\"'][^\"']*openrouter[\"']", text, flags=re.S):
            imports.extend([re.sub(r"^type\s+", "", part.strip().split(" as ")[0].strip()) for part in m.group(1).split(",") if part.strip()])
        if not imports and rel(path) == "artifacts/api-server/src/routes/index.ts":
            continue  # route-module registration, not an inference invocation
        rows.append({
            "file": rel(path),
            "importedSymbols": sorted(set(imports)),
            "boundary": "centralized OpenRouter gateway usage; no direct third-party model inference provider import",
        })
    return rows


def extract_integrations() -> dict:
    text = read("artifacts/api-server/src/lib/connectors/catalog-map.ts")
    connector_rows = [{"credentialKey": key, "connectorId": connector} for key, connector in re.findall(r"^\s*([A-Z0-9_]+):\s*\{\s*connectorId:\s*\"([^\"]+)\"", text, flags=re.M)]
    platform = re.search(r"PLATFORM_FUNCTIONAL_KEYS[\s\S]*?=\s*\{([\s\S]*?)\n\};", text)
    platform_rows = []
    if platform:
        platform_rows = [{"credentialKey": key, "actions": actions.split(", ")} for key, actions in re.findall(r"([A-Z0-9_]+):\s*\{\s*actions:\s*\[([^\]]+)\]", platform.group(1))]
        for row in platform_rows:
            row["actions"] = [x.strip().strip('"\'') for x in row["actions"]]
    registry_text = read("artifacts/api-server/src/lib/connectors/registry.ts")
    registry_ids = re.findall(r"^\s*([a-z0-9_]+):\s*\w+Connector,\s*$", registry_text, flags=re.M)
    registered = []
    for connector_id in sorted(set(registry_ids)):
        connector_file = ROOT / "artifacts" / "api-server" / "src" / "lib" / "connectors" / f"{connector_id.replace('_', '-')}-connector.ts"
        actions = []
        if connector_file.exists():
            ctext = connector_file.read_text(encoding="utf-8", errors="ignore")
            am = re.search(r"readonly actions\s*=\s*\[([^\]]+)\]", ctext)
            if am:
                actions = re.findall(r'["\']([^"\']+)["\']', am.group(1))
        registered.append({"connectorId": connector_id, "sourceFile": rel(connector_file) if connector_file.exists() else None, "actions": actions})
    return {
        "source": "artifacts/api-server/src/lib/connectors/catalog-map.ts",
        "registeredConnectors": registered,
        "registeredConnectorCount": len(registered),
        "catalogConnectorCredentials": connector_rows,
        "platformFunctionalCredentials": platform_rows,
        "customIntegrationLifecycle": "Phase 31 governed discovery, generation, sandbox-test, approval, execution, versioning, rollback, repair and revocation",
        "truthfulStatusBoundary": "catalog status derives from real connector action metadata; unsupported affiliate-only entries are not represented as automated",
    }


def extract_device_browser() -> dict:
    text = read("artifacts/api-server/src/lib/device-control/index.ts")
    permissions = const_array(text, "DEVICE_CONTROL_PERMISSIONS")
    actions = const_array(text, "DEVICE_CONTROL_ACTIONS")
    action_defs = {}
    for m in re.finditer(r"^\s*([a-z0-9_]+):\s*d\(\[([^\]]*)\],\s*\"([^\"]+)\",\s*(true|false),\s*(true|false),\s*(\d+)(?:,\s*\"([^\"]+)\")?(?:,\s*(true|false))?", text, flags=re.M):
        action, perms, risk, interactive, mutating, level, scope, legacy = m.groups()
        action_defs[action] = {
            "permissions": re.findall(r"\"([^\"]+)\"", perms),
            "risk": risk,
            "interactive": interactive == "true",
            "mutating": mutating == "true",
            "minimumLevel": int(level),
            "scopeKind": scope or "none",
            "legacyBaseline": legacy == "true",
        }
    return {
        "contractVersion": "device-browser-control/v1",
        "permissionKeys": permissions,
        "actions": actions,
        "actionDefinitions": action_defs,
        "browserWorkflowEvidence": "artifacts/api-server/src/__tests__/phase37-device-browser-permissions.test.ts",
        "truthfulBoundary": "backend/control-plane capabilities are demonstrated through controlled protocol jobs and isolated browser fixtures; physical unrestricted OS control requires a future signed client, OS permissions and owner authorization",
    }


def extract_omega_registry() -> dict:
    text = read("artifacts/api-server/src/lib/omega-workforce/catalog.ts")
    arch_block = re.search(r"const ARCHETYPES = \[([\s\S]*?)\] as const", text)
    dept_block = re.search(r"const DEPARTMENTS = \[([\s\S]*?)\] as const", text)
    archetypes = re.findall(r"\[\"([^\"]+)\",\s*\"([^\"]+)\",\s*\"([^\"]+)\",\s*\"([^\"]+)\"\]", arch_block.group(1) if arch_block else "")
    departments = re.findall(r"\[\"([^\"]+)\",\s*\"([^\"]+)\",\s*\"([^\"]+)\",\s*\"([^\"]+)\",\s*\"([^\"]+)\",\s*\"([^\"]+)\"\]", dept_block.group(1) if dept_block else "")
    agents = []
    for dept, arch in product(departments, archetypes):
        agents.append({
            "agentKey": f"{dept[0]}:{arch[0]}",
            "departmentKey": dept[0],
            "departmentName": dept[1],
            "roleKey": arch[0],
            "roleName": arch[1],
            "responsibility": arch[2],
            "primaryCapability": arch[3],
            "toolClass": dept[5],
        })
    return {
        "source": "artifacts/api-server/src/lib/omega-workforce/catalog.ts",
        "contractVersion": "omega-workforce/v1",
        "departmentCount": len(departments),
        "roleArchetypeCount": len(archetypes),
        "agentCount": len(agents),
        "departments": [{"key": d[0], "name": d[1], "mission": d[2], "domain": d[3], "primaryCapability": d[4], "toolClass": d[5]} for d in departments],
        "agents": agents,
        "executionBoundary": "controlled deterministic representative execution; no protected merges, production deploys, secrets, customer data or unrestricted API proxy",
    }


def extract_env() -> list[dict]:
    roots = ["artifacts/api-server/src", "artifacts/web/src", "artifacts/mobile", "lib", "scripts/src"]
    names: dict[str, set[str]] = {}
    for base in roots:
        base_path = ROOT / base
        if not base_path.exists():
            continue
        for path in base_path.rglob("*"):
            if not path.is_file() or path.suffix not in {".ts", ".tsx", ".js", ".jsx", ".mjs"}:
                continue
            parts = set(path.parts)
            if "node_modules" in parts or "generated" in parts or "__tests__" in parts:
                continue
            text = path.read_text(encoding="utf-8", errors="ignore")
            for m in re.finditer(r"process\.env\.([A-Z][A-Z0-9_]+)|process\.env\[[\"']([A-Z][A-Z0-9_]+)[\"']\]|import\.meta\.env\.([A-Z][A-Z0-9_]+)", text):
                name = next(g for g in m.groups() if g)
                names.setdefault(name, set()).add(rel(path))
    required_core = {"DATABASE_URL", "SESSION_SECRET", "CREDENTIAL_ENCRYPTION_KEY", "OPENROUTER_API_KEY"}
    provider_optional_prefixes = ("STRIPE_", "SENDGRID", "RESEND", "NAMECHEAP", "BING_", "BRAVE_", "GOOGLE_SEARCH", "SERPER", "TAVILY", "NEWS_", "SEMANTIC_", "GITHUB_SEARCH", "META_", "AI_INTEGRATIONS_")
    rows = []
    for name in sorted(names):
        classification = "required_core_backend" if name in required_core else "optional_provider_or_environment" if name.startswith(provider_optional_prefixes) else "runtime_deployment_or_test_configuration"
        rows.append({"name": name, "classification": classification, "referencedIn": sorted(names[name]), "secretValueIncluded": False})
    return rows


def extract_feature_flags(env_rows: list[dict]) -> list[dict]:
    flag_names = {
        "PUBLIC_ROLLOUT_OPEN": "public rollout open/closed gate",
        "ROLLOUT_ALLOWED_EMAILS": "closed rollout allowlist",
        "RUNTIME_EMBEDDED_WORKERS": "embedded runtime worker startup",
        "NAMECHEAP_SANDBOX": "Namecheap sandbox/live selector",
        "PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH": "supported browser executable selection",
        "VITE_DESKTOP_WINDOWS_DOWNLOAD_URL": "signed Windows desktop installer download",
        "VITE_DESKTOP_MACOS_DOWNLOAD_URL": "signed macOS desktop installer download",
        "VITE_DESKTOP_LINUX_DOWNLOAD_URL": "signed Linux desktop installer download",
        "AI_DAILY_CREDIT_LIMIT": "daily AI credit budget control",
        "AI_RATE_LIMIT_PER_MINUTE": "AI endpoint rate limit",
        "API_RATE_LIMIT_PER_MINUTE": "general API rate limit",
        "PUBLIC_FORM_RATE_LIMIT_PER_MINUTE": "public form rate limit",
    }
    present = {row["name"]: row for row in env_rows}
    return [{"name": name, "purpose": purpose, "presentInCode": name in present, "secretValueIncluded": False} for name, purpose in sorted(flag_names.items())]


def migration_inventory() -> list[dict]:
    rows = []
    folder = ROOT / "lib" / "db" / "drizzle"
    for path in sorted(folder.glob("*.sql")):
        rows.append({"file": rel(path), "migration": path.stem, "bytes": path.stat().st_size})
    return rows


def durable_event_tables() -> list[dict]:
    rows = []
    schema_dir = ROOT / "lib" / "db" / "src" / "schema"
    for path in sorted(schema_dir.glob("*.ts")):
        text = path.read_text(encoding="utf-8", errors="ignore")
        for m in re.finditer(r'export const (\w*[Ee]vents?\w*)\s*=\s*pgTable\(\s*["\']([^"\']+)["\']\s*,\s*\{([\s\S]*?)\n\}\s*(?:,|\))', text):
            export_name, table_name, body = m.groups()
            columns = re.findall(r"^  (\w+):", body, flags=re.M)
            rows.append({
                "schemaFile": rel(path),
                "export": export_name,
                "table": table_name,
                "columns": columns,
                "payloadPrecision": "event/type/status columns are authoritative at runtime; JSONB payload/evidence fields are domain-specific and endpoint-mapped in phase43-capability-map.json",
            })
    return rows


def event_inventory(capmap: dict) -> dict:
    progress = {}
    for cap in capmap.get("capabilities", []):
        for ep in cap.get("apiEndpoints", []):
            for ev in ep.get("progressEvents", []):
                progress.setdefault(ev, {"event": ev, "endpoints": []})["endpoints"].append(ep["endpointId"])
    live_text = read("artifacts/api-server/src/lib/ash-live/server.ts")
    live_events = sorted(set(re.findall(r"[\"']((?:ash|session|user|error|pong|turn_busy)[a-zA-Z0-9_.:-]*)[\"']", live_text)))
    builder_text = read("artifacts/api-server/src/lib/builder-backend/index.ts")
    builder_events = sorted(set(re.findall(r"[\"']((?:session|builder|error)[a-zA-Z0-9_.:-]*)[\"']", builder_text)))
    protocol = read("artifacts/api-server/src/lib/ash-live/protocol.ts")
    vocab = {name: const_array(protocol, name) for name in ["AVATAR_STATES", "EMOTIONS", "GESTURES", "SUPPORTED_VISEMES", "FACIAL_EXPRESSIONS", "VISUAL_FORMS", "MORPH_COMMANDS", "VISUAL_STATES", "LIVE_VOICES", "LIVE_SURFACES"]}
    return {
        "realtimeProtocols": {
            "ashLive": {"path": "/api/ash-live", "subprotocol": "ash-live.v1", "events": live_events, "fixedVocabularies": vocab},
            "builderBackend": {"events": builder_events, "boundary": "server-authoritative durable execution state and progress evidence"},
        },
        "durableEventTables": durable_event_tables(),
        "durableProgressEvents": sorted(progress.values(), key=lambda x: x["event"]),
        "domainEventEvidence": "domain lifecycle event records are exposed per capability in phase43-capability-map.json; exact endpoint progressEvents are statically mapped there",
    }


def phase45_working_tree_files() -> dict:
    rows = {"added": [], "modified": [], "deleted": []}
    try:
        out = subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT, text=True, encoding="utf-8")
    except Exception:
        return rows
    for line in out.splitlines():
        if len(line) < 4:
            continue
        xy, path = line[:2], line[3:]
        if path.startswith("scripts/audit/__pycache__/"):
            continue
        if xy == "??":
            rows["added"].append(path)
        elif "A" in xy:
            rows["added"].append(path)
        elif "D" in xy:
            rows["deleted"].append(path)
        elif "M" in xy:
            rows["modified"].append(path)
    for key in rows:
        rows[key] = sorted(rows[key])
    return rows


def file_change_inventory() -> dict:
    try:
        out = subprocess.check_output(["git", "diff", "--name-status", BASELINE], cwd=ROOT, text=True, encoding="utf-8")
    except Exception as exc:
        return {"baseline": BASELINE, "error": str(exc), "added": [], "modified": [], "deleted": [], "renamed": []}
    rows = {"A": [], "M": [], "D": [], "R": []}
    for line in out.splitlines():
        parts = line.split("\t")
        if not parts:
            continue
        status = parts[0]
        if status.startswith("R") and len(parts) >= 3:
            rows["R"].append({"from": parts[1], "to": parts[2]})
        elif status in rows and len(parts) >= 2:
            rows[status].append(parts[-1])
    try:
        untracked = subprocess.check_output(["git", "ls-files", "--others", "--exclude-standard"], cwd=ROOT, text=True, encoding="utf-8")
        for line in untracked.splitlines():
            if line and not line.startswith("scripts/audit/__pycache__/") and line not in rows["A"]:
                rows["A"].append(line)
    except Exception:
        pass
    rows["A"] = sorted(rows["A"])
    rows["M"] = sorted(rows["M"])
    return {
        "baseline": BASELINE,
        "comparison": f"git diff --name-status {BASELINE} plus untracked release files",
        "meaning": "Project TITAN cumulative backend release changes since the Phase 22 GitHub baseline; includes prior phase evidence/generated artifacts as well as runtime code",
        "added": rows["A"],
        "modified": rows["M"],
        "deleted": rows["D"],
        "renamed": rows["R"],
        "existingSystemsExtended": [
            "ASH Executive Brain/native tool system extended with governed lifecycle capability groups",
            "Durable runtime/scheduler extended with distributed execution, recovery and exact idempotency",
            "OpenRouter gateway centralized and bounded",
            "Empire/business model extended with strict owner scoping",
            "Software Factory extended with professional engineering and Builder execution contracts",
            "Connections/custom integrations extended through provider discovery and adapter lifecycle",
            "Research/learning systems extended with continuous intelligence and measured improvement",
            "Economy/financial systems extended with exact-cent simulated mission controls",
            "Device/browser control extended with granular permissions and audit",
            "OMEGA workforce and ASH communication controls added without replacing ASH",
            "SGG Exchange marketplace and secure transfer systems added in sandbox/isolated boundaries",
            "Visualization contracts added as optional clients rather than runtime dependencies",
            "Frontend/backend OpenAPI/generated contract surface extended without visual redesign",
            "Security, performance, scalability and recovery evidence/hardening extended",
        ],
    }


def pr_history() -> list[dict]:
    # Squash-merge subjects are authoritative for later phases, but the local
    # checkout history can be shallow/truncated. Keep the complete accepted
    # Project TITAN phase-to-PR map explicit and verify merge SHAs where the
    # local git history contains them.
    prs = {
        22: (88, "Project TITAN Phase 22 baseline"),
        23: (89, "Project TITAN Phase 23 enterprise architecture"),
        24: (90, "Project TITAN Phase 24 migration reconciliation"),
        25: (91, "Project TITAN Phase 25 durable distributed execution"),
        26: (92, "Project TITAN Phase 26 centralized OpenRouter infrastructure"),
        27: (93, "Project TITAN Phase 27 empire business isolation"),
        28: (94, "Project TITAN Phase 28 ASH account execution control"),
        29: (95, "Project TITAN Phase 29 professional software engineering"),
        30: (96, "Project TITAN Phase 30 unified Builder backend"),
        31: (97, "Project TITAN Phase 31 universal connections"),
        32: (98, "Project TITAN Phase 32 business import management"),
        33: (99, "Project TITAN Phase 33 adaptive APEX intelligence"),
        34: (100, "Project TITAN Phase 34 continuous research intelligence"),
        35: (101, "Project TITAN Phase 35 financial growth missions"),
        36: (102, "Project TITAN Phase 36 unified business lifecycle"),
        37: (103, "Project TITAN Phase 37 device browser permissions"),
        38: (104, "Project TITAN Phase 38 independent OMEGA workforce"),
        39: (105, "Project TITAN Phase 39 ASH-OMEGA communication controls"),
        40: (106, "Project TITAN Phase 40 SGG Exchange marketplace"),
        41: (107, "Project TITAN Phase 41 secure business transfers"),
        42: (108, "Project TITAN Phase 42 visualization contracts"),
        43: (109, "Project TITAN Phase 43 contract mapping"),
        44: (110, "Project TITAN Phase 44 enterprise security performance scalability"),
    }
    observed = {}
    try:
        out = subprocess.check_output(["git", "log", "--format=%H%x09%s", f"{BASELINE}..HEAD"], cwd=ROOT, text=True, encoding="utf-8")
        for line in out.splitlines():
            sha, _, subject = line.partition("	")
            m = re.search(r"Project TITAN Phase (\d+).*#(\d+)", subject)
            if m:
                observed[int(m.group(1))] = {"mergeSha": sha, "subject": subject}
    except Exception:
        pass
    rows = []
    for phase, (pr, title) in sorted(prs.items()):
        row = {
            "phase": phase,
            "pr": pr,
            "title": title,
            "url": f"https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/{pr}",
            "status": "merged",
        }
        row.update(observed.get(phase, {}))
        rows.append(row)
    return rows


def collect_limitations() -> list[dict]:
    rows = []
    for path in sorted(TITAN.glob("phase*-validation.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
        for key in ["limitations", "knownDeferredWork", "externalBlockersAndUnsupportedCapabilities", "documentedResidualRisksAndNonClaims"]:
            value = data.get(key)
            if value:
                rows.append({"artifact": rel(path), "phase": data.get("phase"), "field": key, "entries": value})
    return rows


def generate_replit_doc(counts: dict) -> str:
    return f"""# Project TITAN Phase 45 Replit transfer instructions

Audience: Replit AI or the engineer integrating the verified backend into the STARKS Global Group/Replit workspace.

This document supersedes older candidate-specific handoff revisions for the Project TITAN backend. It is an integration directive only. It does **not** authorize production deployment, live provider activation, real-money activation, domain migration or public launch.

## Fixed source of truth

Use the merged Phase 45 pull request and current `origin/main` after merge. Do not use older hard-coded candidate SHAs in historical handoff documents. Before integration:

```bash
git fetch origin
git rev-parse origin/main
git log --oneline --grep='Project TITAN Phase 45' -1
```

Record the resulting final repository commit in the Replit integration acceptance record. If the Phase 45 PR is not merged yet, stop; do not integrate a moving branch as final.

## Read these artifacts together

- `docs/engineering/titan/phase45-release-package.md` — final package index and non-claims.
- `docs/engineering/titan/phase45-acceptance-matrix.json` — exact 70-scenario evidence matrix.
- `docs/engineering/titan/phase45-release-inventory.json` — machine-readable inventories.
- `docs/engineering/titan/phase45-validation.json` — final runtime/build/test results once recorded.
- `docs/engineering/titan/phase43-capability-map.json` — complete static capability/API/frontend contract map ({counts['capabilities']} capabilities, {counts['operations']} operations).
- `docs/engineering/titan/phase43-frontend-contracts.md` — frontend integration matrix.
- `docs/engineering/titan/phase44-infrastructure-requirements.md` — deployment/infrastructure requirements.
- `docs/engineering/titan/recovery-procedures.md` and `docs/engineering/titan/incident-response-runbook.md` — recovery operations.
- `docs/engineering/titan/phase22-baseline.md` through `phase44-validation.json` — phase-by-phase evidence.

## Merge rules for Replit AI

1. Preserve `.replit`, `replit.nix`, `.replitignore`, Replit secrets, object-storage IDs, port mappings and deployment settings unless the owner explicitly approves a change.
2. Do not overwrite Replit-specific configuration with repository defaults. Compare first; keep Replit-managed values.
3. Pull or merge `origin/main`; do not copy files piecemeal without understanding the workspace layout.
4. Do not delete existing routes, migrations, tests, documentation, generated clients, evidence artifacts or frontend behavior because they look unfamiliar.
5. Do not recreate ASH, the Executive Brain, APEX, OMEGA, the runtime, the ledger, the marketplace or approval systems. Integrate with the existing backend.
6. Keep OpenRouter as the only model inference gateway. Browser/frontend code must not call model providers directly.
7. Apply database migrations with the documented migration command before starting the backend. Never use destructive reset against production or owner data.
8. Configure secrets through Replit Secrets. Never write secret values to files, tests, logs, frontend storage or documentation.
9. Keep financial behavior simulation-only unless a future owner-authorized phase explicitly adds licensed custody/payment execution.
10. Do not treat sandbox deployment evidence as production deployment evidence.
11. Do not hide owner approval requirements in the UI.
12. Preserve earnings/disclaimer copy and never guarantee financial outcomes.

## Required backend environment without secret values

Core required values:

- `DATABASE_URL` — PostgreSQL connection string.
- `SESSION_SECRET` — server-side session/JWT signing secret.
- `CREDENTIAL_ENCRYPTION_KEY` — exactly the configured credential-encryption key format required by the backend.
- `OPENROUTER_API_KEY` — OpenRouter key for approved centralized inference.

Common optional/provider values are inventoried in `phase45-release-inventory.json`; absence must degrade gracefully unless the corresponding provider feature is explicitly activated. Replit-managed `REPLIT_*` values are environment-provided and must not be fabricated.

## Startup verification

From the repository root in Replit:

```bash
corepack pnpm install --frozen-lockfile
node scripts/pnpm-shim.cjs --filter ./scripts run db:migrate:check
node scripts/pnpm-shim.cjs run typecheck
node scripts/pnpm-shim.cjs run build
```

Start the API and web services using the existing workspace scripts/ports. Verify:

- `GET /api/healthz` returns `ok` and the expected release header when release stamping is available;
- `GET /api/readyz` returns ready;
- authenticated login works;
- ASH conversation continuity survives navigation;
- no direct database access is added to browser code.

## Frontend redesign boundary

Replit performs the signed-in frontend redesign after backend acceptance. Use `phase43-frontend-contracts.md` and the capability map. Do not use the redesign as an excuse to replace backend behavior. Every page must handle loading, empty, error, permission, approval, conflict and rate-limit states.

The global ASH architecture must remain one server-owned conversation across pages. Voice input/output is explicit user-controlled behavior. Device/control affordances must display truthful capability status; a browser page or PWA by itself does not grant unrestricted OS control.

## External activation still required after integration

These are owner-controlled activation steps, not completed by the backend acceptance:

- production deployment approval;
- live OpenRouter spend/provider activation;
- payment/provider credentials and webhook configuration;
- domain/DNS migration in the separate launch account;
- signed desktop/mobile installers and OS-specific permission review;
- real Unreal asset/project connection;
- live marketplace custody/settlement/legal review;
- public launch approval.

## If uncertain

Stop and preserve the current state. Incorrect merging is worse than slow merging. Consult the machine-readable inventories before changing architecture or deleting anything.
"""


def main() -> int:
    TITAN.mkdir(parents=True, exist_ok=True)
    scenarios, problems = validate_scenarios()
    capmap = json.loads((TITAN / "phase43-capability-map.json").read_text(encoding="utf-8"))
    endpoints = [ep for cap in capmap["capabilities"] for ep in cap["apiEndpoints"]]
    env_rows = extract_env()
    files = file_change_inventory()
    omega = extract_omega_registry()
    inventory = {
        "schemaVersion": 1,
        "phase": "PHASE 45 — FINAL BACKEND ACCEPTANCE AND REPLIT HANDOFF",
        "generatedAtUtc": utcnow(),
        "acceptanceClassification": "controlled backend release inventory; not production deployment, live provider activation, real-money activation or public launch evidence",
        "releaseIdentity": {
            "repository": "tylerstarks45-source/Starks-Blueprint-Execution",
            "releaseBranch": "devin/phase45-final-backend-acceptance-replit-handoff",
            "finalRepositoryCommit": "recorded after merge in the final acceptance response and Replit integration record; do not hard-code before merge",
            "pullRequestHistory": pr_history(),
        },
        "architectureDocumentation": [
            "docs/engineering/titan/repository-guide.md",
            "docs/engineering/titan/phase23-architecture.md",
            "docs/engineering/titan/security-architecture.md",
            "docs/engineering/titan/dependency-diagram.md",
            "docs/engineering/titan/deployment-procedures.md",
        ],
        "capabilityInventory": {"completeArtifact": "docs/engineering/titan/phase43-capability-map.json", "capabilityCount": len(capmap["capabilities"]), "operationCount": len(endpoints), "staticEvidencePrecision": capmap.get("method")},
        "ashToolInventory": extract_ash_tools(),
        "ashExecutionCoverageMatrix": {"completeArtifact": "docs/engineering/titan/phase45-acceptance-matrix.json", "contractArtifact": "docs/engineering/titan/phase43-capability-map.json"},
        "openRouterInvocationInventory": extract_openrouter_invocations(),
        "integrationInventory": extract_integrations(),
        "browserCapabilityInventory": extract_device_browser(),
        "deviceCapabilityInventory": extract_device_browser(),
        "permissionInventory": {
            "devicePermissionArtifact": "statically extracted in deviceCapabilityInventory",
            "endpointPermissionArtifact": "docs/engineering/titan/phase43-capability-map.json",
            "permissionModel": "active authenticated owner/admin authorization server-side; business/device/project scopes; approval gates for sensitive/financial/legal/credential/deployment actions",
        },
        "omegaAgentRegistry": omega,
        "apiInventory": {"completeArtifact": "docs/engineering/titan/phase43-capability-map.json", "operationCount": len(endpoints), "uniquePathCount": capmap.get("statistics", {}).get("uniquePaths")},
        "databaseMigrationInventory": migration_inventory(),
        "eventContracts": event_inventory(capmap),
        "frontendIntegrationMatrix": {"completeArtifact": "docs/engineering/titan/phase43-frontend-contracts.md", "futurePageArchitecture": capmap.get("futurePageArchitecture")},
        "securityFindings": {"phase44Artifact": "docs/engineering/titan/phase44-security-assessment.json", "dependencyArtifact": "docs/engineering/titan/phase44-dependency-security.json", "staticAnalysisArtifact": "docs/engineering/titan/phase44-static-analysis.json"},
        "performanceResults": {"phase44Artifact": "docs/engineering/titan/phase44-performance-scalability.json"},
        "deploymentRequirements": {"artifact": "docs/engineering/titan/phase44-infrastructure-requirements.md", "rollback": "docs/engineering/titan/recovery-procedures.md"},
        "environmentVariableRequirements": env_rows,
        "externalDependencyRequirements": [
            {"dependency": "Node.js 24", "requirement": "runtime/build toolchain"},
            {"dependency": "pnpm through Corepack", "requirement": "workspace install/build scripts"},
            {"dependency": "PostgreSQL 16", "requirement": "primary database and migration validation"},
            {"dependency": "OpenRouter", "requirement": "exclusive approved model inference gateway; owner-configured secret required"},
            {"dependency": "supported Chromium/Edge executable", "requirement": "real browser execution tests and authorized browser workflows"},
            {"dependency": "Stripe/SendGrid/search/domain/social providers", "requirement": "optional external activation only after owner configuration; not required for sandbox backend acceptance"},
            {"dependency": "native desktop/mobile signer and OS permission stack", "requirement": "future external activation for real unrestricted local-device operation"},
        ],
        "featureFlagInventory": extract_feature_flags(env_rows),
        "rollbackProcedures": ["docs/engineering/titan/recovery-procedures.md", "docs/engineering/titan/incident-response-runbook.md", "docs/engineering/titan/deployment-procedures.md"],
        "replitTransferInstructions": "docs/engineering/titan/phase45-replit-transfer-instructions.md",
        "knownLimitations": collect_limitations(),
        "externalActivationRequirements": [
            "owner approval for production deployment",
            "owner-configured live provider credentials and spend limits",
            "domain/DNS migration in the separate launch account",
            "live payment/webhook/custody/legal review before real-money activation",
            "signed desktop/mobile installers plus OS-specific permissions before real local-device control claims",
            "owner-supplied Unreal project/assets before real Unreal visualization claims",
            "explicit public launch authorization",
        ],
        "phase45FileChanges": phase45_working_tree_files(),
        "cumulativeTitanFileChangeInventory": files,
        "compatibilityChanges": [
            "Existing /api/ash alias remains rewritten to the AI orchestrator surface.",
            "Generated OpenAPI clients were extended; the zod export collision resolver must run after Orval regeneration.",
            "Web logout now performs best-effort server-side token revocation while preserving immediate local logout.",
            "Browser/device control contracts are additive; legacy low-capability reference-agent actions remain explicitly marked limited.",
            "No Replit-specific configuration was overwritten in Phase 45.",
        ],
    }

    matrix = {
        "schemaVersion": 1,
        "phase": "PHASE 45 — FINAL BACKEND ACCEPTANCE AND REPLIT HANDOFF",
        "generatedAtUtc": utcnow(),
        "method": "exact mandatory scenario text mapped to pre-existing acceptance tests and artifacts; runtime outcomes are separately recorded in phase45-validation.json",
        "scenarioCount": len(scenarios),
        "staticCoverage": {
            "mapped": sum(1 for row in scenarios if row["status"] == "static_evidence_mapped"),
            "missing": sum(1 for row in scenarios if row["status"] != "static_evidence_mapped"),
        },
        "controlledEnvironmentBoundary": "mouse/keyboard/application/file/terminal scenarios are backend control-plane controlled-job evidence with simulated agent completion; real physical OS control requires signed clients, OS permissions and external activation",
        "scenarios": scenarios,
    }
    write_json(TITAN / "phase45-acceptance-matrix.json", matrix)
    write_json(TITAN / "phase45-release-inventory.json", inventory)

    counts = {"capabilities": len(capmap["capabilities"]), "operations": len(endpoints)}
    (TITAN / "phase45-replit-transfer-instructions.md").write_text(generate_replit_doc(counts), encoding="utf-8")

    package = f"""# Project TITAN Phase 45 final backend release package

Generated: {matrix['generatedAtUtc']}

Classification: controlled backend acceptance and Replit handoff evidence. This is **not** production deployment, live provider activation, real-money activation, domain migration or public launch authorization.

## Required package index

| Requirement | Artifact |
| --- | --- |
| Final repository commit | Recorded after merge; see `phase45-replit-transfer-instructions.md` fixed-source procedure |
| Release branch | `devin/phase45-final-backend-acceptance-replit-handoff` |
| Pull request history | `phase45-release-inventory.json` → `releaseIdentity.pullRequestHistory` |
| Architecture documentation | `repository-guide.md`, `phase23-architecture.md`, `security-architecture.md`, `dependency-diagram.md` |
| Capability inventory | `phase43-capability-map.json` ({counts['capabilities']} capabilities / {counts['operations']} operations) |
| ASH tool inventory | `phase45-release-inventory.json` → `ashToolInventory` |
| ASH execution coverage matrix | `phase45-acceptance-matrix.json` |
| OpenRouter invocation inventory | `phase45-release-inventory.json` → `openRouterInvocationInventory` |
| Integration inventory | `phase45-release-inventory.json` → `integrationInventory` |
| Browser capability inventory | `phase45-release-inventory.json` → `browserCapabilityInventory` |
| Device capability inventory | `phase45-release-inventory.json` → `deviceCapabilityInventory` |
| Permission inventory | `phase45-release-inventory.json` → `permissionInventory` plus endpoint-level data in `phase43-capability-map.json` |
| OMEGA agent registry | `phase45-release-inventory.json` → `omegaAgentRegistry` ({omega['departmentCount']} departments / {omega['agentCount']} agents) |
| API inventory | `phase43-capability-map.json` |
| Database migration inventory | `phase45-release-inventory.json` → `databaseMigrationInventory` |
| Event contracts | `phase45-release-inventory.json` → `eventContracts` |
| Frontend integration matrix | `phase43-frontend-contracts.md` and `phase45-release-inventory.json` |
| Test results | `phase45-validation.json` after final gates execute |
| Security findings | `phase44-security-assessment.json`, `phase44-dependency-security.json`, `phase44-static-analysis.json` |
| Performance results | `phase44-performance-scalability.json` |
| Deployment requirements | `phase44-infrastructure-requirements.md` |
| Environment variable requirements | `phase45-release-inventory.json` → `environmentVariableRequirements` (names/locations only, no secret values) |
| External dependency requirements | `phase45-release-inventory.json` → `externalDependencyRequirements` |
| Feature flag inventory | `phase45-release-inventory.json` → `featureFlagInventory` |
| Rollback procedures | `recovery-procedures.md`, `incident-response-runbook.md`, `deployment-procedures.md` |
| Replit transfer instructions | `phase45-replit-transfer-instructions.md` |
| Known limitations | `phase45-release-inventory.json` → `knownLimitations` |
| External activation requirements | `phase45-release-inventory.json` → `externalActivationRequirements` |
| Exact files added/modified/extended | `phase45-release-inventory.json` → `phase45FileChanges` for this phase and `cumulativeTitanFileChangeInventory` for the cumulative TITAN release |
| Compatibility changes | `phase45-release-inventory.json` → `compatibilityChanges` |

## Acceptance coverage

The exact 70 mandatory scenarios are mapped in `phase45-acceptance-matrix.json`. Static mapping found {matrix['staticCoverage']['mapped']} mapped and {matrix['staticCoverage']['missing']} missing. Runtime pass/fail evidence is not claimed by this document until `phase45-validation.json` records the final validation run.

## Important non-claims

- No production deployment was performed.
- No real-money custody, settlement or transfer was activated.
- No live provider credentials were purchased, exposed or activated.
- Browser/device scenarios use isolated fixtures and controlled protocol evidence; unrestricted physical computer control requires signed clients, OS permissions and explicit owner activation.
- Visualization is optional; backend operation does not depend on Unreal.
- Financial outputs are simulations/measured evidence only and never guarantees.
"""
    (TITAN / "phase45-release-package.md").write_text(package, encoding="utf-8")

    if problems:
        print(json.dumps({"ok": False, "problems": problems}, indent=2))
        return 1
    print(json.dumps({"ok": True, "scenarios": len(scenarios), "capabilities": counts["capabilities"], "operations": counts["operations"], "omegaAgents": omega["agentCount"], "migrations": len(inventory["databaseMigrationInventory"])}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
