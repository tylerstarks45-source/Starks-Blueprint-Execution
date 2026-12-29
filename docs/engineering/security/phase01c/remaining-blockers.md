# Remaining blockers — Phase 01C

The historical security incident remains **not resolved**. Blocking items are owner-controlled or require explicit authorization.

1. SEC-001: archived OpenRouter key is unconfirmed as rotated/revoked.
2. SEC-002: historical PocketBase account records are unclassified and account passwords/session state are unconfirmed.
3. SEC-003: plaintext PocketBase migration password remains unclassified/remediated.
4. SEC-004: seeded SUPER_ADMIN password remains unrotated/unconfirmed; privileged session invalidation is unconfirmed.
5. SEC-005: historical `ADMIN_BOOTSTRAP_TOKEN` remains unrotated/undisabled and all workspace copies are unreviewed.
6. SEC-006: Stripe-shaped test credential is unclassified.
7. SEC-007: potential reused test administrator password is unclassified.
8. Owner approval is required for encrypted preservation location, key custody, retention, recovery verification, and disposal.
9. Owner approval is required before executing the exact active-source cleanup matrix.
10. Owner decision is required on whether to execute or explicitly decline controlled Git history remediation.
11. Repository privacy/access continuity has not been owner-approved or executed; repository remained public during preparation.
12. Some GitHub controls could not be verified through the available token because hooks, deploy keys, Actions permissions, secret-scanning alerts, and main protection endpoint returned HTTP 403.
13. Replit synchronization readiness depends on owner verification of Replit GitHub connectivity and safe secret replacement; Replit was not modified.
14. Phase 01C preparation is already merged into authoritative main at `cd74a14b98ff340a0e3fab92fb70342e7f740ae3`; the remaining security work is execution of the Phase 01D containment and remediation gates, not further review of PR #128.
15. Production deployment, public registration, paid provider activation, real financial transactions, and full ASCENSION implementation remain outside scope.
