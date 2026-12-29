# Historical Git remediation dry-run procedure — non-destructive

This procedure is preparation only. It does not rewrite authoritative history, force-push, purge objects, delete refs, expose raw sensitive values, or upload sensitive data to another service.

## Controlled procedure

1. Confirm owner credential rotation/classification and encrypted offline preservation first. Active-source deletion or history rewrite without rotation does not contain the exposure.
2. Create a fresh local disposable mirror inside the authorized secure environment only, synchronized read-only from the configured upstream. Do not upload it anywhere.
3. Run `python scripts/security/git_history_remediation_dry_run.py` and review `git-history-remediation-dry-run.json`.
4. Inventory all affected branches/tags, open PRs, protected branches, rulesets, GitHub Apps, deploy keys, webhooks, Dependabot state, Devin access, Replit synchronization, forks, and local workspace owners.
5. Preserve all unmerged work and operational deployment state. Choose a maintenance window and freeze pushes/synchronization.
6. In the disposable mirror only, generate a temporary replacement map in memory or in a permissions-restricted local file by scanning the affected objects directly. Never commit or distribute the raw replacement map. Categories are:
   - complete historical removal of sensitive archives, runtime SQLite databases, and obsolete runtime artifacts;
   - replacement/removal of credential-bearing migration files;
   - replacement of credential-shaped documentation examples with placeholders or secret names.
7. Perform the dry-run rewrite only in the disposable mirror using a controlled history-filtering tool after the tool/version is reviewed and pinned. Keep the original object database until verification finishes.
8. Scan every rewritten object with `scripts/security/scan_secrets.py --history --fail-on new`; confirm zero unregistered actionable critical/high/medium findings and confirm required non-sensitive engineering files remain.
9. Verify branch/tag counts, migration count, source tree expectations, application builds/tests, reference initialization, and integrity hashes. Compare expected deleted paths with accidental deletion scope.
10. Report exact before/after ref counts, object counts, affected paths, test evidence, and residual exposure. Owner then explicitly approves or declines authoritative rewrite.
11. If approved, coordinate Devin/Replit cutover, rewrite authoritative history through the approved process, rotate protected-branch refs as required, force-push only within the authorized window, retain owner-controlled encrypted backup until post-verification, and then revalidate all integrations.
12. If declined, keep active-source cleanup and credential rotation as the containment boundary and document residual public-history exposure.

## Important limits

A rewrite cannot recall public clones, forks, caches, search indexes, local copies, screenshots, or archives already distributed. It also changes commit identities and can break existing PRs, deployment lineage, Replit synchronization, audit references, and integration state. It must remain a separate owner-approved destructive operation.
