# GitHub privacy and integration continuity procedure — Phase 01C

No repository visibility or access permission was changed. This is an owner-approval procedure only.

## Current API-visible inventory

Machine-readable evidence: `github-access-inventory.json`.

Observed from the authorized token:

- Repository visibility: `public`.
- Default branch: `main`.
- API token repository permissions: admin/maintain/push/triage/pull.
- Collaborators visible through API: only `tylerstarks45-source` with admin-level repository permissions.
- Repository rulesets visible through API: none.
- Deployments visible through API: none.
- Branch enumeration returned 100 entries in the first page; no branches in that page were marked protected. The dedicated main protection endpoint returned HTTP 403, so main protection status could not be conclusively verified through this token.
- Hooks, deploy keys, Actions permissions, and secret-scanning alerts returned HTTP 403 and require owner/browser or correctly scoped GitHub App review.

## Exact privacy-change preparation steps

1. Owner confirms credential rotation/classification and encrypted preservation prerequisites. Making the repo private does not revoke exposed credentials.
2. In GitHub owner settings, inventory all repository collaborators, outside collaborators, teams, GitHub Apps, OAuth Apps, deploy keys, webhooks, Actions variables/secrets, environments, Pages configuration, packages, project links, and integration installations.
3. Confirm required continuity:
   - Devin retains authorized repository access after privacy change.
   - Replit retains authorized GitHub import/sync access or the synchronization process is explicitly re-planned.
   - Any deployment automation retains required access or is intentionally paused.
   - CI continues to run on pull requests and main.
4. Before changing visibility, create a controlled access-preservation test plan:
   - Verify Devin can read the repository and open a test branch/PR after privacy change.
   - Verify Replit can pull or sync the private repository using owner-authorized GitHub connection.
   - Verify no public deployment depends on anonymous raw GitHub access.
5. Owner changes repository visibility to private in GitHub repository settings. Engineering must not perform this unless separately authorized through an approved process.
6. Immediately after the change, verify repository visibility, collaborator list, app access, webhooks, deploy keys, CI, Devin access, and Replit connectivity.
7. Keep a rollback/contingency note: if Replit loses access, do not expose the repository publicly again as the first response; repair Replit's authorized GitHub connection or use controlled synchronization instead.

## Recommended protections after privacy change

- Protect `main` with required pull request review or owner approval, required CI success, no force-push, no deletions, and linear or controlled merge history as appropriate.
- Add a repository ruleset equivalent if branch protection is unavailable.
- Enable GitHub secret scanning and push protection if available for the account/repository plan.
- Keep Dependabot enabled for dependency update alerts/PRs; the merged `.github/dependabot.yml` already provides update configuration.
- Require signed or verified merge commits where practical.
- Restrict GitHub Actions secrets to protected environments only when deployment credentials are eventually introduced.

## Secret scanning and push protection

Availability could not be confirmed because the secret-scanning alert API returned HTTP 403. Owner should inspect GitHub repository **Settings → Code security** and enable secret scanning plus push protection if available. Even if unavailable, the repository-local scanner now provides PR diff and scheduled historical scanning.

## Residual risk

Changing visibility prevents new casual public access but does not remove copies already cloned, cached, forked, indexed, downloaded, or embedded in archives. Credential rotation and historical remediation decisions remain necessary.
