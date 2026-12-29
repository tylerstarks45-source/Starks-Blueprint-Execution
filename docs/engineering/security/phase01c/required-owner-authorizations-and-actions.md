# Required owner authorizations and actions — Phase 01C

No remediation has been executed. The following items remain owner-controlled.

## Confirmations accepted without credential values

Provide only service name, secret/account name, completion status, and completion date. Do not paste actual values.

1. OpenRouter exposed key replaced/revoked.
2. SGG SUPER_ADMIN/admin account passwords reset.
3. Privileged sessions invalidated.
4. `ADMIN_BOOTSTRAP_TOKEN` removed/replaced and all workspace copies reviewed.
5. Historical PocketBase accounts classified as synthetic, test-only, real, reused, or uncertain; passwords rotated where real/reused/uncertain.
6. Stripe-shaped test value classified as synthetic/revoked/real/uncertain; revoked/replaced where needed.
7. Potential reused test administrator password classified and remediated where needed.

## Authorizations required before execution

### Active-source cleanup

Authorize exact rows in `active-source-cleanup-matrix.json` only after encrypted preservation is approved and verified. Approval should reference the matrix path and SHA-256, not sensitive values. Cleanup will be performed on a controlled branch/PR and must pass functional verification before merge.

### Encrypted offline preservation

Approve:

- exact artifact set;
- owner-controlled offline storage location;
- encryption algorithm/container and password/key custody;
- recovery/decryption verification;
- retention and eventual secure disposal rule.

Engineering must not copy or transfer sensitive artifacts before this approval.

### Git history remediation decision

Choose one owner-controlled outcome:

1. Approve controlled history rewrite after reviewing `git-history-remediation-dry-run-plan.md`; or
2. Explicitly decline history rewrite and accept residual historical exposure.

If approved, separately authorize the maintenance window, final replacement mapping, force-push workflow, branch/tag handling, GitHub integration coordination, and post-rewrite validation. This Phase 01C work did not execute any rewrite.

### Repository visibility and access

Approve any visibility change separately after reviewing `github-privacy-integration-continuity.md` and confirming Devin/Replit access continuity. No visibility or access permission was changed.

### Replit synchronization

Approve synchronization only after credential classification/rotation and secure secret handoff. The original Replit workspace and Replit secrets were not modified.

## Still prohibited until separately authorized

- paid-provider activation;
- real financial transactions;
- public registration;
- production deployment or publishing;
- full Project ASCENSION feature development;
- deletion or destructive modification of historical sensitive artifacts;
- authoritative history rewrite, force-push, object purge, or branch/tag deletion.
