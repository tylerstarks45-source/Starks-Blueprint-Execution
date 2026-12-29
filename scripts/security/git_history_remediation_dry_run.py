#!/usr/bin/env python3
"""Non-destructive historical Git remediation dry-run analysis in a disposable local mirror."""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CLEANUP_MATRIX = ROOT / "docs" / "engineering" / "security" / "phase01c" / "active-source-cleanup-matrix.json"
OUT_DIR = ROOT / "docs" / "engineering" / "security" / "phase01c"


def git(cwd: Path, args: list[str], check: bool = True) -> str:
    result = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    if check and result.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout


def analyze() -> dict:
    matrix = json.loads(CLEANUP_MATRIX.read_text(encoding="utf-8"))
    paths = sorted({row["path"] for row in matrix["rows"]})
    temp = Path(tempfile.mkdtemp(prefix="sgg-git-remediation-dry-run-"))
    mirror = temp / "mirror.git"
    try:
        upstream_url = git(ROOT, ["config", "--get", "remote.origin.url"]).strip()
        if not upstream_url:
            raise RuntimeError("remote.origin.url is required for an authoritative branch inventory")
        subprocess.run(["git", "clone", "--mirror", upstream_url, str(mirror)], capture_output=True, text=True, check=True, timeout=300)
        affected_commits = set()
        per_path = {}
        for path in paths:
            output = git(mirror, ["log", "--all", "--format=%H", "--", path], check=False)
            commits = sorted(set(filter(None, output.splitlines())))
            per_path[path] = {"commitCount": len(commits), "commitIds": commits}
            affected_commits.update(commits)

        refs_output = git(mirror, ["for-each-ref", "--format=%(refname)%09%(symref)", "refs/heads"])
        branch_refs = sorted({
            line.split("	", 1)[0]
            for line in refs_output.splitlines()
            if line and not (len(line.split("	", 1)) > 1 and line.split("	", 1)[1])
        })
        tags_output = git(mirror, ["for-each-ref", "--format=%(refname)", "refs/tags"])
        tag_refs = sorted(set(filter(None, tags_output.splitlines())))

        branch_details = []
        unique_descendants = set()
        descendant_ref_count = 0
        for ref in branch_refs:
            commits = git(mirror, ["rev-list", "--reverse", ref], check=False).splitlines()
            affected_indexes = [index for index, commit in enumerate(commits) if commit in affected_commits]
            if not affected_indexes:
                continue
            first = min(affected_indexes)
            descendants = commits[first:]
            unique_descendants.update(descendants)
            descendant_ref_count += len(descendants)
            branch_details.append({
                "ref": ref,
                "totalCommits": len(commits),
                "firstAffectedCommit": commits[first],
                "estimatedRewrittenCommitPositionsOnThisRef": len(descendants),
            })

        categories = {
            "binary/archive/database path removal": [p for p in paths if p.endswith((".zip", ".gz", ".db"))],
            "legacy migration removal or replacement": [p for p in paths if "/pb_migrations/" in p],
            "credential-shaped documentation replacement": [p for p in paths if p == "scripts/STRIPE_TESTING.md"],
        }
        return {
            "version": 1,
            "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "rawCredentialValuesIncluded": False,
            "mirrorPolicy": "local disposable mirror inside the authorized VM only; synchronized read-only from the configured upstream before analysis; destroyed afterward; no objects uploaded to additional services",
            "mirrorDestroyed": True,
            "rewriteExecuted": False,
            "forcePushExecuted": False,
            "affectedPathCount": len(paths),
            "affectedPaths": paths,
            "replacementCategories": {key: {"count": len(value), "paths": value} for key, value in categories.items()},
            "uniqueCommitsTouchingAffectedPaths": len(affected_commits),
            "affectedCommitIds": sorted(affected_commits),
            "branchRefCount": len(branch_refs),
            "tagRefCount": len(tag_refs),
            "affectedBranchRefCount": len(branch_details),
            "affectedTagRefCount": 0,
            "estimatedUniqueCommitsRequiringNewIdentityUpperBound": len(unique_descendants),
            "estimatedRefPositionRewriteTotal": descendant_ref_count,
            "branchDetails": branch_details,
            "perPath": per_path,
            "expectedEffects": {
                "commitIdentityChanges": "Every descendant of the earliest affected commit on each affected ref receives a new commit ID; exact IDs cannot be known before the approved rewrite.",
                "devinReplitSynchronization": "Existing clones/workspaces become divergent and must be re-cloned or reset from the rewritten authoritative ref during a coordinated maintenance window; unmerged work must be preserved first.",
                "githubIntegrations": "Open PRs, reviews, branch protections, rulesets, deploy keys, webhooks, GitHub Apps, Dependabot metadata, cached checks, forks, and Replit sync connections must be inventoried and revalidated.",
                "residualExposure": "Public clones, forks, caches, search indexes, local copies, and previously distributed archives may retain exposed material even after rewrite; credential rotation remains the primary containment control.",
            },
        }
    finally:
        shutil.rmtree(temp, ignore_errors=True)


def write_plan(path: Path) -> None:
    path.write_text("""# Historical Git remediation dry-run procedure — non-destructive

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
""", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-dir", default=str(OUT_DIR))
    parser.add_argument("--skip-analysis", action="store_true")
    args = parser.parse_args()
    out = Path(args.output_dir)
    out.mkdir(parents=True, exist_ok=True)
    write_plan(out / "git-history-remediation-dry-run-plan.md")
    if not args.skip_analysis:
        data = analyze()
    else:
        data = {"analysisSkipped": True, "rewriteExecuted": False, "rawCredentialValuesIncluded": False}
    (out / "git-history-remediation-dry-run.json").write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({key: data.get(key) for key in ["affectedPathCount", "uniqueCommitsTouchingAffectedPaths", "affectedBranchRefCount", "estimatedUniqueCommitsRequiringNewIdentityUpperBound", "rewriteExecuted"]}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
