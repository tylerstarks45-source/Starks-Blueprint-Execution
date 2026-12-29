# Phase 01B remediation preparation procedures

This document contains owner-controlled remediation procedures prepared during Project ASCENSION Phase 01B. It uses secret names, configuration locations, sanitized fingerprints, paths and verification requirements only. It does not contain or request replacement credential values.

## 1. Owner credential rotation instructions

Do not test a potentially exposed credential by using it against an external service. Treat every exposed value as potentially active until the owner completes the relevant rotation/revocation or proves the value was disposable through account-side evidence.

1. **OpenRouter (`SEC-001`)**
   - Location/type: OpenRouter API key named `OPENROUTER_API_KEY` in authorized secret storage.
   - Owner action: create a replacement key if needed, update authorized secret storage, then revoke/delete the old key in the OpenRouter account. Review usage/billing for unexpected activity.
   - Do not paste either value into chat, Git, Replit files, tickets, or this repository.
   - Required confirmation: owner states that revocation/rotation is complete and whether any unexpected usage was observed.

2. **PocketBase account data (`SEC-002`/`SEC-003`)**
   - Locations/types: historical PocketBase runtime databases and migration-created account credentials.
   - Owner action: classify whether the account-shaped emails are synthetic, owner-controlled, or external people. Reset/rotate every real or uncertain password. Do not reuse the historical password anywhere.
   - Required confirmation: classification decision, rotation completion, and whether encrypted preservation is required for legitimate reference data.

3. **Seeded SGG SUPER_ADMIN (`SEC-004`)**
   - Location/type: application admin account password in each dev/prod database where it may have been used.
   - Owner action: reset the password in every environment, invalidate existing privileged sessions, and review user/role audit records for unexpected privileged changes.
   - The hardened bootstrap flow invalidates existing sessions for the affected user when used, but rotation remains owner-controlled.

4. **Admin bootstrap token (`SEC-005`)**
   - Location/type: `ADMIN_BOOTSTRAP_TOKEN` in Replit/deployment secret storage and any `.replit` user environment sections.
   - Owner action: delete or rotate the token; remove workspace copies; keep `ADMIN_BOOTSTRAP_ENABLED` unset except during a controlled recovery window. Production use additionally requires `ADMIN_BOOTSTRAP_ALLOW_PRODUCTION=true` and should be time-boxed.
   - Required confirmation: old token deleted/replaced and workspace copies removed.

5. **Stripe/test-admin documentation values (`SEC-006`/`SEC-007`)**
   - Locations/types: Stripe secret-key-shaped and test-admin-password-shaped values in `scripts/STRIPE_TESTING.md` history/current documentation.
   - Owner action: classify whether they are real/reused. Rotate/revoke through Stripe or reset the relevant test account if real or uncertain. Replace documentation with placeholders/generated-per-test instructions only after classification.

## 2. Repository privacy/access-control procedure — preparation only

Do not change visibility or permissions until the owner explicitly approves the exact sequence. Recommended sequence:

1. Record current repository state: public/private status, collaborators, outside collaborators, team access, GitHub Apps, deploy keys, webhooks, branch protection, rulesets, Actions permissions, secrets/variables names, Dependabot/secret-scanning/push-protection settings, Replit connection, deployment/sync dependencies.
2. Confirm Devin and Replit retain required access after private visibility. Do not guess: verify each integration/app installation scope and test a non-destructive sync/read operation after the change.
3. Enable or confirm available no-cost GitHub security features appropriate to the repository plan: secret scanning, push protection, Dependabot alerts/security updates, dependency graph, code scanning if available. Do not activate paid Advanced Security unless separately authorized.
4. Configure branch protection/rulesets before or immediately after visibility change: require PR review/status checks, disallow force-push/deletion on main, require linear history if compatible with the workflow.
5. Make the repository private through GitHub Settings > General > Danger Zone > Change visibility.
6. Reconfirm: Devin read/write, Replit import/sync, GitHub Actions, deploy keys, webhooks, collaborator access, package/token access, and CI on a controlled no-op PR.
7. Document any feature that becomes unavailable after visibility change, especially GitHub Advanced Security features on private repositories without a license.

API evidence during Phase 01 was incomplete for branch protection, Actions permissions, hooks, deploy keys, secret-scanning alerts and code scanning because some endpoints returned 403. Those checks remain owner-console verification requirements.

## 3. Encrypted offline preservation procedure — owner approval required first

No sensitive data should be copied to additional services. Before deletion/cleanup, the owner must approve destination, encryption method and key custody.

Prepared procedure:

1. Inventory exact files/objects by path, size and SHA-256 without printing sensitive contents.
2. Choose owner-controlled offline destination, for example owner-held encrypted removable storage or an owner-controlled encrypted archive location. Do not use additional cloud services unless explicitly approved.
3. Generate a fresh encryption key or use an owner-controlled key-management process. Devin must not retain the key.
4. Create the smallest necessary encrypted preservation archive containing only approved affected files. Do not duplicate the full repository merely because a few files are affected.
5. Record non-sensitive metadata outside the encrypted archive: file paths, sizes, SHA-256 hashes, counts, date, operator, purpose and decryption-verification status.
6. Verify decryption/recovery on a disposable copy: decrypt to a temporary owner-controlled location, compare hashes/counts, then securely delete the decrypted verification copy.
7. Record key custody and recovery procedure separately from the encrypted archive.
8. Only after successful verification may active-source cleanup proceed.
9. Update `.gitignore`, scanner registry and cleanup review so preserved sensitive material cannot be recommitted.

This procedure is prepared but not executed because destination/key custody requires owner approval.

## 4. Historical Git remediation proposal — not executed

Active-source deletion does not remove public Git history. Historical remediation is destructive and requires separate authorization.

Prepared scope:

- all 124 remote branches and any tags/refs present at remediation time;
- affected archives, PocketBase runtime SQLite files, plaintext migration credential files and historical documentation values;
- exact text replacement only where a stable exposed value must be redacted and path removal where whole sensitive artifacts must be removed;
- preservation must be completed and verified first;
- maintenance window required because commit IDs will change across all affected branches;
- Devin, Replit, local clones, open PRs, deployments and automation must be coordinated before rewriting;
- force-push, object purge, branch/tag deletion and GitHub cache/support follow-up are explicit separate owner approvals.

Prepared dry-run sequence:

1. Clone a fresh mirror into a disposable location.
2. Verify current commit/ref inventory and compare against the Phase 01 object/path inventory.
3. Run `git filter-repo` or an equivalent controlled tool in dry-run/analysis mode with exact path-removal and text-replacement rules. Do not push.
4. Scan the rewritten mirror using `scripts/security/scan_secrets.py --history --fail-on new` plus the pre-remediation registry.
5. Verify expected commit count, ref count, tree behavior, migrations, builds and regression tests in the rewritten disposable mirror.
6. Produce sanitized before/after object/path evidence and exact force-push ref list.
7. Stop for owner approval before any force-push, purge, branch deletion, tag deletion, or external cache request.

Expected implications: every rewritten commit receives a new SHA; open PRs and clones may need rebase/reclone; Replit may need re-import or reset; CI/deployment pins may break; public copies remain outside control. Rotation remains the primary mitigation even if history is rewritten.

## 5. Merge/remediation authorization boundaries

The Phase 01B engineering branch may be ordinarily reviewed for additive prevention and bootstrap-hardening changes. The following remain owner-approval-required even after review:

- merge into main;
- credential rotation/revocation confirmation;
- repository visibility or permission changes;
- encrypted preservation destination/key custody;
- deletion/replacement of affected archives, SQLite databases, plaintext migration files or historical documentation;
- Git-history rewrite, force-push, object purge, branch/tag deletion;
- Replit workspace modification;
- paid security services/providers;
- deployment, public registration, financial transactions or full ASCENSION feature development.
