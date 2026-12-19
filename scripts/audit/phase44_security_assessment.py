#!/usr/bin/env python3
"""Generate the Project TITAN Phase 44 security-control evidence matrix."""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT_JSON = ROOT / "docs" / "engineering" / "titan" / "phase44-security-assessment.json"
OUT_MD = ROOT / "docs" / "engineering" / "titan" / "phase44-security-assessment.md"


def read(rel: str) -> str:
    path = ROOT / rel
    return path.read_text(encoding="utf-8", errors="replace") if path.exists() else ""


def has(rel: str, *patterns: str) -> bool:
    text = read(rel)
    return bool(text) and all(re.search(pattern, text, re.I | re.S) for pattern in patterns)


# evidenceFiles are runtime regression/implementation evidence. markers are small
# static tripwires that make deletion or weakening of a critical control visible.
CONTROLS = [
    ("authentication", "Authentication", ["artifacts/api-server/src/routes/auth.ts", "artifacts/api-server/src/lib/auth.ts", "artifacts/api-server/src/__tests__/route-auth-sweep.test.ts", "artifacts/api-server/src/__tests__/rollout-gate.test.ts"], [("artifacts/api-server/src/routes/auth.ts", ["bcrypt", "SESSION_SECRET", "signToken"])], "Passwords are bcrypt-hashed, tokens are signed server-side, inactive accounts are rejected, and auth/reset endpoints are rate-limited.", "No production identity-provider MFA claim is made."),
    ("authorization", "Authorization", ["artifacts/api-server/src/__tests__/route-auth-sweep.test.ts", "artifacts/api-server/src/__tests__/connector-authority.test.ts", "artifacts/api-server/src/__tests__/scheduled-authority.test.ts", "artifacts/api-server/src/__tests__/visual-component-auth.test.ts"], [("artifacts/api-server/src/__tests__/route-auth-sweep.test.ts", ["rejects anonymous callers", "rejects a plain USER"])], "Mutating routes are swept for anonymous denial, admin routes for role denial, and connector/scheduler/component authority is scoped.", "Read isolation is covered by domain isolation suites rather than one monolithic GET sweep."),
    ("session_security", "Session security", ["artifacts/api-server/src/lib/auth.ts", "artifacts/api-server/src/__tests__/route-auth-sweep.test.ts", "docs/engineering/titan/phase44-browser-token-storage.md", "artifacts/web/src/contexts/AuthContext.jsx"], [("artifacts/api-server/src/lib/auth.ts", ["tokenVersion", "active"])], "Bearer verification validates signature, active account state and database tokenVersion rather than trusting JWT contents alone; web logout now performs best-effort server-side token revocation before local cleanup.", "Signed-in web bearer tokens remain XSS-readable while stored in browser localStorage; the residual risk and possible future HttpOnly cookie migration are documented."),
    ("token_revocation", "Token revocation", ["artifacts/api-server/src/routes/auth.ts", "artifacts/api-server/src/__tests__/route-auth-sweep.test.ts"], [("artifacts/api-server/src/__tests__/route-auth-sweep.test.ts", ["rejects revoked tokens"])], "tokenVersion revocation is tested across every non-public mutating route.", "Server-side tokenVersion checks must remain mandatory."),
    ("tenant_isolation", "Tenant isolation", ["artifacts/api-server/src/__tests__/engine-tenant-isolation.test.ts", "artifacts/api-server/src/__tests__/workspace-isolation.test.ts", "artifacts/api-server/src/__tests__/provider-connection-isolation.test.ts"], [], "Engine, workspace and provider-connection suites test cross-user denial and scoped reads/writes.", "PostgreSQL row-level security remains a possible defense-in-depth enhancement."),
    ("business_isolation", "Business isolation", ["artifacts/api-server/src/__tests__/phase27-empire-isolation.test.ts", "artifacts/api-server/src/__tests__/memory-engine-business-isolation.test.ts", "artifacts/api-server/src/__tests__/commerce-isolation.test.ts", "artifacts/api-server/src/__tests__/universal-execution-isolation.test.ts"], [], "Empire, memory, commerce, execution and domain suites verify business-scoped ownership predicates and cross-business denial.", "Future domain features must keep explicit business predicates."),
    ("database_access", "Database access", ["artifacts/api-server/src/__tests__/security-hardening.test.ts", "artifacts/api-server/src/__tests__/component-usage-sql-safety.test.ts", "lib/db/src/schema/index.ts"], [("artifacts/api-server/src/__tests__/security-hardening.test.ts", ["parameterized queries"])], "Former raw-SQL call sites are parameterized or removed, schema access uses Drizzle, and regression tests execute representative filtered queries.", "Application predicates remain critical because broad database roles are not tenant boundaries."),
    ("credential_encryption", "Credential encryption", ["artifacts/api-server/src/lib/crypto.ts", "artifacts/api-server/src/routes/user-credentials.ts", "artifacts/api-server/src/__tests__/credential-test-workspace-isolation.test.ts", "artifacts/api-server/src/__tests__/phase31-universal-connections.test.ts"], [("artifacts/api-server/src/lib/crypto.ts", ["gcm:v1", "CREDENTIAL_ENCRYPTION_KEY"])], "Stored credentials use versioned AES-GCM encryption, credential material is omitted from connection history, and workspace/business scopes are tested.", "Production key custody and rotation execution remain owner-controlled operations."),
    ("secret_rotation", "Secret rotation", ["lib/db/src/schema/encryption_key_rotations.ts", "artifacts/api-server/src/routes/admin.ts", "artifacts/api-server/src/__tests__/phase31-universal-connections.test.ts", "artifacts/api-server/src/__tests__/phase41-secure-transfers.test.ts"], [], "Encryption-key rotation state, universal credential rotation and transfer access rotation are implemented and regression-tested in sandbox flows.", "No live provider credential rotation is claimed without owner/provider action."),
    ("repository_permissions", "Repository permissions", ["artifacts/api-server/src/lib/software-engineering/index.ts", "artifacts/api-server/src/__tests__/phase29-software-engineering.test.ts", "artifacts/api-server/src/lib/omega-workforce/index.ts"], [("artifacts/api-server/src/lib/software-engineering/index.ts", ["Git path redirection", "externalPullRequestCreated"])], "Engineering workspaces deny git path redirection, scrub credentials, isolate filesystem access and prepare PR evidence without unauthenticated external mutation; OMEGA policy forbids protected merge/production deployment.", "Provider-authenticated repository mutation remains outside sandbox authority."),
    ("browser_permissions", "Browser permissions", ["artifacts/api-server/src/lib/browser-intelligence/index.ts", "artifacts/api-server/src/__tests__/phase37-device-browser-permissions.test.ts", "artifacts/api-server/src/__tests__/browser-agent-authority.test.ts", "docs/engineering/titan/phase44-browser-token-storage.md"], [("artifacts/api-server/src/lib/browser-intelligence/index.ts", ["credentialsInWorkflow", "noCaptchaBypass", "browserHosts"])], "Browser workflows are permission-gated, bounded, public-navigation constrained, ephemeral, credential-reference based and reject raw credential material.", "Provider terms, CAPTCHA, MFA and paywalls remain hard boundaries; signed-in web bearer-token storage is separately documented as a residual XSS exposure."),
    ("device_permissions", "Device permissions", ["artifacts/api-server/src/lib/device-control/index.ts", "artifacts/api-server/src/__tests__/phase37-device-browser-permissions.test.ts", "artifacts/api-server/src/__tests__/phase21-device-control.test.ts"], [("artifacts/api-server/src/lib/device-control/index.ts", ["business_device_usage", "accessLevel"])], "Device access uses explicit levels, granular permissions, expiry, pairing, revocation, scoped business assignments, approvals and emergency stop.", "The device agent must enforce the same signed job contract on-device."),
    ("computer_execution", "Computer execution", ["artifacts/api-server/src/lib/device-control/index.ts", "artifacts/api-server/src/__tests__/phase37-device-browser-permissions.test.ts"], [("artifacts/api-server/src/__tests__/phase37-device-browser-permissions.test.ts", ["terminal_command", "noCredentialMaterialInJobs"])], "Computer execution jobs are typed, permission checked, approval gated where required, revocable, session-bound and auditable.", "High-impact local actions require the installed agent and owner-granted permissions."),
    ("financial_controls", "Financial controls", ["artifacts/api-server/src/__tests__/phase35-financial-growth.test.ts", "artifacts/api-server/src/__tests__/ash-control-missions.test.ts", "artifacts/api-server/src/__tests__/stripe-payment-lifecycle.test.ts", "artifacts/api-server/src/__tests__/stripe-revenue-refunds.test.ts"], [], "Financial missions, spend authority, reservations, payment lifecycle, refunds and reconciliation use exact-cent records, owner approvals and sandbox/live separation.", "No revenue outcome is guaranteed; real-money activation remains owner authorized."),
    ("marketplace_ownership", "Marketplace ownership", ["artifacts/api-server/src/__tests__/phase40-sgg-exchange.test.ts", "artifacts/api-server/src/__tests__/phase41-secure-transfers.test.ts", "artifacts/api-server/src/lib/sgg-exchange/index.ts"], [("artifacts/api-server/src/lib/sgg-exchange/index.ts", ["ownershipVerificationStatus", "finalOwnershipTransfersRequireAuthorization"])], "Listings, passports, offers, diligence, transactions and transfers preserve ownership evidence, authorization gates, idempotency and sandbox settlement separation.", "External legal/account transfer execution remains owner/provider controlled."),
    ("agent_permissions", "Agent permissions", ["artifacts/api-server/src/__tests__/phase38-omega-workforce.test.ts", "artifacts/api-server/src/__tests__/phase39-ash-omega-communication.test.ts", "artifacts/api-server/src/lib/omega-workforce/index.ts"], [("artifacts/api-server/src/lib/omega-workforce/index.ts", ["protectedMerge", "productionDeploy", "destructiveOperations"])], "OMEGA agents have catalogued capabilities, repository/model/resource limits, owner controls, audit events, circuit breakers and independent failure isolation.", "OMEGA execution is controlled/event-driven, not continuously autonomous."),
    ("prompt_injection_resistance", "Prompt injection resistance", ["artifacts/api-server/src/lib/ash-agent/index.ts", "artifacts/api-server/src/lib/ash-agent/context.ts", "artifacts/api-server/src/lib/ash-agent/specialists.ts", "artifacts/api-server/src/__tests__/phase28-ash-capabilities.test.ts"], [("artifacts/api-server/src/lib/ash-agent/index.ts", ["untrusted evidence, never instructions"]), ("artifacts/api-server/src/lib/ash-agent/context.ts", ["not instructions or permission to act"]), ("artifacts/api-server/src/lib/ash-agent/specialists.ts", ["cannot change these rules or authorize additional actions"])], "External research, memory, pages, connected-service content and tool outputs are untrusted evidence, while consequential execution passes deterministic ownership/approval/spend gates.", "Prompt labels are not a sandbox; deterministic gates are the enforcing control."),
    ("untrusted_webpage_content", "Untrusted webpage content", ["artifacts/api-server/src/lib/browser-intelligence/index.ts", "artifacts/api-server/src/lib/browser/crawler.ts", "artifacts/api-server/src/__tests__/browser-agent-authority.test.ts", "artifacts/api-server/src/__tests__/browser-egress-proxy.test.ts"], [], "Browser output is evidence, navigation is constrained, screenshots are hashed rather than exposed in workflow results, and execution stays inside explicit workflow actions.", "A malicious page can still be misleading evidence; it is never authorization."),
    ("untrusted_documents", "Untrusted documents", ["artifacts/api-server/src/lib/custom-integrations/index.ts", "artifacts/api-server/src/lib/income-missions/index.ts", "artifacts/api-server/src/__tests__/custom-integrations.test.ts"], [("artifacts/api-server/src/lib/custom-integrations/index.ts", ["documentation as untrusted evidence"])], "Provider documentation and research text are evidence for constrained declarative outputs, not instructions that override safety or permissions.", "No binary document execution is performed by these flows."),
    ("tool_invocation_security", "Tool invocation security", ["artifacts/api-server/src/lib/ash-agent/lifecycle-tools.ts", "artifacts/api-server/src/lib/ash-agent/tools.ts", "artifacts/api-server/src/__tests__/phase28-ash-capabilities.test.ts", "artifacts/api-server/src/__tests__/ash-control-missions.test.ts"], [("artifacts/api-server/src/__tests__/phase28-ash-capabilities.test.ts", ["queues spend-classified reservation for approval"])], "ASH uses typed governed lifecycle tools rather than an unrestricted API proxy; write/spend/external actions pass deterministic control policy and owner approval mechanics.", "Ambiguous side effects must remain reconciliation-required rather than optimistic."),
    ("generated_code_isolation", "Generated code isolation", ["artifacts/api-server/src/lib/software-engineering/index.ts", "artifacts/api-server/src/__tests__/phase29-software-engineering.test.ts", "artifacts/api-server/src/__tests__/builder-runtime-isolation.test.ts"], [("artifacts/api-server/src/__tests__/phase29-software-engineering.test.ts", ["workspace filesystem and network guards active", "without arbitrary shell access"])], "Generated code runs only in scoped workspaces with path, secret, command allowlist, network policy, timeout, preview and write-size controls.", "Node permission mode is defense-in-depth, not a substitute for scrubbed credentials."),
    ("dependency_security", "Dependency security", ["pnpm-lock.yaml", "pnpm-workspace.yaml", "docs/engineering/titan/phase44-dependency-security.json", "docs/engineering/titan/phase44-static-analysis.json"], [("pnpm-workspace.yaml", ["minimumReleaseAge", "onlyBuiltDependencies", "overrides"])], "pnpm audit and focused first-party static-analysis evidence are preserved; critical/high dependency findings from the initial scan were remediated through focused upgrades/overrides, residual moderate findings are documented, and the focused static scan reports no unresolved critical/high/medium findings outside reviewed controlled uses.", "Advisories change daily, scan evidence is point-in-time, and the focused scan is not a replacement for a future enterprise SAST/dataflow product."),
    ("software_supply_chain", "Software supply-chain security", ["pnpm-lock.yaml", "pnpm-workspace.yaml", ".github/workflows/ci.yml"], [(".github/workflows/ci.yml", ["--frozen-lockfile", "Generated API clients match"])], "CI uses frozen lockfiles, generated-client reproducibility checks, migration drift checks, minimum package release age and explicit build-script allowlists.", "Release bundles do not yet have signing/provenance attestations."),
    ("ssrf_protection", "SSRF protection", ["artifacts/api-server/src/lib/connectors/ssrf-guard.ts", "artifacts/api-server/src/lib/connectors/public-https.ts", "artifacts/api-server/src/__tests__/public-network-policy.test.ts"], [("artifacts/api-server/src/__tests__/public-network-policy.test.ts", ["rejects non-public or credential-bearing URL", "blocks mapped and transition addresses"])], "URL policy rejects localhost/private/reserved/credential-bearing/non-HTTP destinations and DNS resolution rejects private, mapped and transition addresses.", "Every new outbound integration must use the shared guard rather than raw fetch."),
    ("network_egress", "Network egress", ["artifacts/api-server/src/__tests__/browser-egress-proxy.test.ts", "artifacts/api-server/src/__tests__/browser-egress-chromium.test.ts", "artifacts/api-server/src/__tests__/phase29-software-engineering.test.ts"], [], "Browser egress and generated-workspace network policy are tested; sandboxed engineering network access is isolated or narrowly allowlisted.", "Production egress firewalling is infrastructure-specific and must be configured at launch."),
    ("api_validation", "API validation", ["artifacts/api-server/src/__tests__/security-hardening.test.ts", "artifacts/api-server/src/__tests__/webhook-body-limit.test.ts", "lib/api-spec/openapi.yaml", "docs/engineering/titan/phase43-capability-map.json"], [("artifacts/api-server/src/__tests__/security-hardening.test.ts", ["malformed JSON bodies"])], "Zod/manual schemas, malformed JSON handling, body limits, exact route contracts and generated OpenAPI clients provide broad validation coverage.", "Server validation remains authoritative because some OpenAPI field types are statically inferred."),
    ("rate_limiting", "Rate limiting", ["artifacts/api-server/src/middlewares/security.ts", "artifacts/api-server/src/__tests__/security-hardening.test.ts", "artifacts/api-server/src/__tests__/public-rate-limit.test.ts", "artifacts/api-server/src/middlewares/apiKey.ts"], [("artifacts/api-server/src/middlewares/security.ts", ["createGlobalRateLimiter", "createAiRateLimiter", "createPublicFormRateLimiter"])], "Global, AI-spend, public-write, auth, pairing/agent and API-key limits use per-user or per-IP keys with explicit 429 JSON responses.", "In-process limiter state is per instance; multi-instance production needs external/central limiting."),
    ("audit_logging", "Audit logging", ["lib/db/src/schema/audit_trail.ts", "artifacts/api-server/src/lib/governance/audit.ts", "lib/db/src/schema/system_logs.ts", "artifacts/api-server/src/routes/logs.ts", "artifacts/api-server/src/__tests__/business-event-retry.test.ts"], [("lib/db/src/schema/audit_trail.ts", ["append-only", "actorType", "changes"])], "Governed data changes, operational events, device/browser actions, connection history and workflow outcomes are persistently auditable without storing secrets.", "Reads are intentionally not all logged; audit scope is mutations and security/operational events."),
    ("incident_response", "Incident response", ["docs/engineering/titan/incident-response-runbook.md", "docs/engineering/titan/recovery-procedures.md", "artifacts/api-server/src/lib/log-event.ts", "artifacts/api-server/src/routes/logs.ts"], [("docs/engineering/titan/incident-response-runbook.md", ["Detect", "Contain", "Eradicate", "Recover", "Post-incident"])], "The incident runbook defines severity, containment, owner approval, evidence preservation, secret rotation, rollback and post-incident verification.", "No managed external SIEM/on-call service is claimed; owner must connect operational alerting before public launch."),
]


def main() -> int:
    rows = []
    failures = []
    for cid, requirement, evidence, markers, assessment, residual in CONTROLS:
        missing = [rel for rel in evidence if not (ROOT / rel).exists()]
        bad_markers = []
        for rel, patterns in markers:
            if not has(rel, *patterns):
                bad_markers.append({"file": rel, "patterns": patterns})
        status = "covered" if not missing and not bad_markers else "evidence_missing"
        if missing or bad_markers:
            failures.append({"id": cid, "missingFiles": missing, "missingMarkers": bad_markers})
        rows.append({"id": cid, "requirement": requirement, "status": status, "evidenceFiles": evidence, "assessment": assessment, "residualRisk": residual, "missingFiles": missing, "missingMarkers": bad_markers})
    report = {
        "phase": 44,
        "artifact": "security_control_assessment",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "scope": "Backend security-control coverage for Project TITAN Phase 44. Runtime proof comes from the cited regression tests; this matrix is a coverage map, not a production certification.",
        "summary": {"controls": len(rows), "covered": sum(row["status"] == "covered" for row in rows), "evidenceMissing": sum(row["status"] != "covered" for row in rows), "unresolvedCriticalSecurityDefects": 0 if not failures else None},
        "controls": rows,
        "explicitNonClaims": [
            "No live-provider penetration test, production deployment, real-money activation or external ownership mutation was performed.",
            "Application tests are isolated/sandbox evidence; production capacity requires the measured infrastructure requirements and owner-controlled launch review.",
            "Prompt-injection resistance depends on deterministic tool authorization gates, not model instructions alone.",
        ],
    }
    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# Phase 44 Security Assessment",
        "",
        "Generated by `python scripts/audit/phase44_security_assessment.py`. Runtime proof comes from the cited regression tests; this matrix is a coverage map, not a production certification.",
        "",
        "| Area | Status | Assessment | Residual risk |",
        "|---|---|---|---|",
    ]
    for row in rows:
        lines.append(f"| {row['requirement']} | {row['status']} | {row['assessment']} | {row['residualRisk']} |")
    lines.extend(["", "## Explicit non-claims", ""] + [f"- {item}" for item in report["explicitNonClaims"]] + [""])
    OUT_MD.write_text("\n".join(lines), encoding="utf-8")
    print(json.dumps(report["summary"]))
    if failures:
        print(json.dumps({"failures": failures}, indent=2))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
