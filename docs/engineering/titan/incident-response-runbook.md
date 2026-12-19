# Project TITAN Incident Response Runbook

This runbook covers backend security, execution-control, financial, marketplace, browser/device, OpenRouter, OMEGA, database and recovery incidents. It is operational guidance, not permission for production mutation. Production deployment, real-money activation, external account transfer and destructive operations still require explicit owner authorization.

## Severity

| Severity | Examples | Immediate response |
|---|---|---|
| Critical | Active credential disclosure, cross-tenant data access, unauthorized financial movement, remote execution outside authorized device/browser scope, production data destruction | Stop affected execution paths, preserve evidence, revoke exposed credentials, notify owner, isolate impacted systems before continuing |
| High | Authentication/authorization bypass without confirmed exploitation, persisted malicious job, marketplace ownership inconsistency, audit-log corruption, uncontrolled outbound network access | Contain the pathway, block new jobs, preserve evidence, patch and regression-test before restoring normal operation |
| Medium | Provider outage, recoverable worker failure, rate-limit pressure, sandbox isolation failure without external side effect, dependency advisory with plausible exploit path | Degrade safely, reconcile state, schedule remediation, monitor recurrence |
| Low | Hardening gap, noisy logs, non-exploitable dependency advisory, documentation inconsistency | Track, prioritize and verify in normal engineering flow |

## Incident lifecycle

### 1. Detect

Detection sources:

- Structured system logs and governed audit-trail entries.
- Runtime job dead letters, reconciliation-required outcomes and worker heartbeat loss.
- Device/browser approval anomalies, emergency-stop events and revoked session attempts.
- OpenRouter/OMEGA circuit-breaker or outage reports.
- Marketplace/transfer state mismatches and financial reconciliation discrepancies.
- Dependency scans, CI, regression tests, backup/restore drills and owner reports.

Record the first detection timestamp, reporter/source, affected subsystem, user/business scope, whether external side effects may have occurred, and current containment state. Do not delete evidence to make the system look clean.

### 2. Triage

Determine, with evidence:

1. Is the incident active or contained?
2. Which users, businesses, workspaces, devices, browser sessions, credentials, financial records, marketplace assets or runtime jobs are affected?
3. Could untrusted webpage/document/tool content have influenced an execution decision?
4. Did any external provider side effect occur, or is the outcome ambiguous?
5. Is the issue a security defect, availability incident, data-integrity incident, financial inconsistency or operational degradation?
6. Is owner approval required before any irreversible or externally visible action?

Ambiguous external side effects are reconciliation-required. Never assume a failed request means no provider action happened.

### 3. Contain

Use the least destructive effective control:

- Pause or revoke the affected device/browser/control sessions.
- Use device emergency stop or OMEGA emergency stop where execution control is implicated.
- Revoke or rotate exposed credentials using the approved vault/rotation path.
- Disable the affected connector, integration, workflow, mission, marketplace listing or transfer path.
- Pause runtime-job classes or workers; do not delete queued evidence.
- Block the affected network destination or integration at the application/control-plane level.
- Reject further approvals for affected sensitive actions.

Containment inside isolated development may be performed when it does not mutate production or external providers. Production and real-money containment still require owner authorization unless the owner has pre-authorized a narrow emergency-stop mechanism.

### 4. Preserve evidence

Before repair, capture:

- Exact timestamps, commit SHA, migration state and environment classification.
- Relevant audit events, system logs, runtime-job events, dead letters and reconciliation state.
- Affected user/business/workspace/device/browser/session identifiers.
- Error responses with secrets redacted.
- Backup/archive location if database state is relevant.
- Whether credentials, tokens, provider payloads, screenshots, webpage content or documents were involved.

Do not write secrets, tokens, credential values or private provider payloads into incident evidence.

### 5. Eradicate

Remove the defect or malicious capability using upgrade-only development:

- Patch authorization, validation, SSRF, egress, permission, credential-handling, prompt-injection or sandbox controls at the enforcing layer.
- Rotate exposed secrets and revoke sessions/tokens that may be compromised.
- Remove malicious or incorrect jobs only after preserving evidence; prefer cancellation/quarantine over deletion.
- Update vulnerable dependencies with focused, compatible versions and lockfile evidence.
- Add regression coverage that would have caught the defect.

Do not erase historical migrations, user/business data, runtime evidence, memory, knowledge, assets or engineering evidence as a shortcut.

### 6. Recover

Recovery requires verification, not simply service restart:

- Run focused regression tests for the affected domain.
- Run migration consistency checks when schema/data changed.
- Restore normal worker execution only after leases, retries, dead letters and ambiguous external effects are reconciled.
- Resume browser/device/OMEGA operation only after permission scopes and revocation state are verified.
- Reconcile financial or marketplace state exactly; mismatches remain open until explained.
- Verify backup/restore or rollback evidence where recovery used those mechanisms.
- Document what was mutated, what was not mutated, remaining risk and rollback state.

### 7. Post-incident

Within the engineering record:

1. State root cause and contributing causes.
2. State blast radius with evidence.
3. List fixes, regression tests and scan results.
4. List owner actions still required.
5. Decide whether severity was correctly assigned.
6. Add or update runbooks, audit checks, alerts and tests.
7. Do not claim closure while a critical security defect, unresolved high-severity finding, financial mismatch or unexplained external side effect remains.

## Special incident playbooks

### Credential or token exposure

1. Treat the credential as compromised.
2. Redact copies in logs/evidence without deleting original system evidence needed for investigation.
3. Revoke/rotate at the provider or vault layer according to owner authority.
4. Revoke affected sessions and tokenVersion-dependent bearer tokens.
5. Search recent audit/device/browser/connection execution for misuse.
6. Reissue only through the approved server-side credential flow.

### Prompt injection or untrusted-content driven action

1. Preserve the untrusted source reference and exact tool/action chain.
2. Stop pending actions and approvals created after exposure.
3. Verify deterministic gates denied any unauthorized sensitive action; if not, treat as a security defect.
4. Quarantine affected research/memory/knowledge entries rather than deleting all knowledge.
5. Add regression coverage proving external content cannot become authorization.

### Device/browser control incident

1. Activate emergency stop for the affected device or browser pathway.
2. Revoke active sessions and pairing/agent credentials as needed.
3. Capture active jobs, approvals, permission profile revision and audit events.
4. Do not reconnect until the permission boundary and agent evidence are verified.

### Database corruption or migration mismatch

1. Stop mutating jobs where practical.
2. Preserve the current database with a backup before repair.
3. Compare schema, constraints, indexes and `drizzle.__drizzle_migrations` rows.
4. Repair forward where possible; do not falsify migration rows.
5. Restore only into a validated target with the documented backup/restore procedure.

### Financial or marketplace inconsistency

1. Freeze the affected mission/listing/transaction/transfer path.
2. Preserve exact-cent ledger, reservation, transaction and audit evidence.
3. Distinguish sandbox evidence from live settlement/provider evidence.
4. Reconcile externally visible side effects before retrying.
5. Do not mark recovered while amounts, ownership, access rotation or settlement state are unexplained.

### OpenRouter, OMEGA, integration or visualization outage

1. Classify as provider/subsystem outage, not successful execution.
2. Preserve queue depth, dead letters, circuit-breaker state and recovery timestamps.
3. Verify independent continuation of unaffected ASH/core services where designed.
4. Requeue/retry only idempotent or reconciled work.
5. Record measured recovery duration and remaining unavailable capability honestly.
