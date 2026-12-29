# Phase 01D final security certification procedure — preparation

Phase 01D must not classify the historical security incident as resolved until the evidence below supports that conclusion. This procedure is preparation only; no final certification is claimed now.

## Required evidence categories

### 1. Permanent prevention controls implemented

Evidence required:

- PR #122 merged and post-merge CI passed.
- PR diff scanner active.
- Scheduled historical scanner active.
- Sanitized recursive archive scanner present.
- Sensitive-file detection present.
- Secure artifact packaging active.
- Dependency monitoring configuration present.
- Admin bootstrap hardening regression passed.
- No blanket scanner exceptions.

Current status: implemented and merged; remains subject to continuous regression.

### 2. Historical credentials confirmed rotated or revoked

Evidence required from owner-controlled processes, using service/secret names and dates only:

- OpenRouter key rotation/revocation.
- SGG admin/SUPER_ADMIN password resets and privileged session invalidation.
- `ADMIN_BOOTSTRAP_TOKEN` removal/rotation and workspace copy review.
- PocketBase account password rotation where real/reused.
- Stripe test credential classification and rotation/removal if real or uncertain.
- Test admin password classification and rotation if real/reused.

Current status: not confirmed.

### 3. Credentials confirmed synthetic or nonfunctional

Evidence required:

- Owner classification for PocketBase account-shaped records.
- Owner/Stripe classification for the Stripe-shaped test value.
- Owner classification for the test admin password.
- Any provider-side evidence the owner elects to provide in sanitized form.

Current status: not confirmed. External credential testing remains prohibited.

### 4. Active-source sensitive artifacts remediated

Evidence required:

- Owner approval of exact cleanup matrix.
- Preservation verification complete.
- Controlled cleanup branch/PR reviewed and merged.
- Current-tree scanner shows no unregistered actionable critical/high/medium findings.
- Diff scanner confirms no reintroduction.
- Functional regression/build evidence passes after cleanup.

Current status: exact preparation matrix proposed; cleanup not executed.

### 5. Historical Git remediation completed or explicitly declined

Evidence required for completion:

- Owner-approved dry-run reviewed.
- Disposable mirror verification passed.
- Coordinated maintenance window completed.
- All affected refs rewritten or intentionally preserved by documented exception.
- Post-rewrite full-history scan passed.
- Devin/Replit/GitHub integration continuity verified.
- New authoritative commit/tree identities recorded.

Evidence required for decline:

- Owner explicitly declines rewrite after reviewing residual exposure and commit-identity consequences.
- Documented acceptance that public history copies may persist.
- Credential rotation and active-source cleanup still complete.

Current status: neither completed nor declined; non-destructive dry-run preparation only.

### 6. Remaining residual exposure

The certification must state residual exposure honestly, including unknown clones, forks, caches, search indexes, local copies, workspace copies, and any explicitly declined historical artifacts.

### 7. Existing functionality preservation

Evidence required after final cleanup:

- Full backend regression.
- Worker/TEI convergence.
- Authentication/authorization and tenant/business isolation tests.
- Financial protection tests.
- ASH/OMEGA/NEXUS/ADAPT/APEX coverage from the existing regression.
- 63/63 database migrations.
- TypeScript verification.
- API and web production builds.
- Secure PocketBase initialization/workflow validation.
- Frontend compatibility shim remains unchanged unless separately approved.

### 8. Authorized Replit synchronization readiness

Evidence required:

- Owner confirms Replit integration/secret state.
- Secure configuration handoff applied without reusing exposed values.
- Replit workspace synchronization is separately authorized.
- Post-sync health/readiness and smoke checks pass.
- Production bootstrap remains disabled by default.

### 9. Final authoritative source identity

Record:

- Final repository visibility state.
- Final main commit SHA.
- Final tree SHA.
- Final PR(s).
- Final CI/check statuses.
- Final scanner report hashes.
- Package SHA-256.

## Certification decision rules

- `resolved`: all applicable categories above have supporting evidence.
- `contained but unresolved`: prevention and rotation are complete, but active-source/history remediation or classification remains incomplete.
- `not resolved`: any critical rotation, preservation, active-source cleanup, or required classification remains incomplete.

Current Phase 01C status: **not resolved**. Permanent prevention is implemented, but no credential rotation/classification, encrypted preservation, active-source cleanup, history decision, privacy change, or Replit synchronization has been confirmed.
