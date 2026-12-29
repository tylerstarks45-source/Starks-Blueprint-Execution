#!/usr/bin/env python3
"""Build the sanitized active-source cleanup matrix and review-only proposed diff."""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "docs" / "engineering" / "security" / "phase01c"
DISPOSITION = ROOT / "horizons-reference" / "apps" / "pocketbase" / "secure-reference" / "migration-disposition-matrix.json"

STATIC_ROWS = [
    ("attached_assets/horizons-export-c23c9050-cfff-41bf-82a4-af121e0b4678_1780345572841.zip", "sensitive nested export archive", "Historical Horizons/Replit export preservation and source reconciliation reference.", "No runtime dependency found; security documentation and known-exposure registry refer to it as evidence only.", "SEC-001, SEC-002, SEC-003", "Remove from active source after encrypted preservation verification; secure schema/reference replacement and Phase 0B extracted evidence already preserve legitimate engineering value.", "Encrypted offline preservation of the complete archive plus SHA-256 and inventory metadata before deletion.", True, "Scanner shows archive absent; secure-reference validation, backend regression, builds, and Replit/Git synchronization review pass."),
    ("horizons-reference/app.tar.gz", "sensitive reference archive", "Historical reference application archive.", "No runtime dependency found; security documentation and known-exposure registry refer to it as evidence only.", "SEC-001, SEC-003", "Remove from active source after encrypted preservation verification; use the reviewed extracted reference source and secure schema-only replacement instead.", "Encrypted offline preservation of the complete archive plus SHA-256 and inventory metadata before deletion.", True, "Scanner shows archive absent; extraction manifest and secure-reference validation remain reproducible."),
    ("horizons-reference/apps/pocketbase/pb_data/data.db", "PocketBase runtime SQLite database", "Historical PocketBase runtime state.", "No active SGG runtime dependency; active frontend uses the REST compatibility shim.", "SEC-002", "Remove after owner data classification and encrypted preservation; do not restore runtime state into the secure replacement.", "Encrypted offline preservation with owner-controlled key custody, hash verification, recovery verification, and record-count metadata.", True, "Scanner shows runtime DB absent; disposable reference initialization passes without restoring it."),
    ("horizons-reference/apps/pocketbase/pb_data/auxiliary.db", "PocketBase auxiliary SQLite database", "Historical PocketBase auxiliary/runtime state.", "No active SGG runtime dependency found; referenced only by security evidence.", "SEC-002", "Remove after owner data classification and encrypted preservation; no replacement because auxiliary runtime state is disposable.", "Encrypted offline preservation with owner-controlled key custody, hash verification, recovery verification, and non-sensitive metadata.", True, "Scanner shows runtime DB absent; disposable reference initialization passes without restoring it."),
    ("scripts/STRIPE_TESTING.md", "historical testing documentation", "Documented Stripe test-mode validation procedure.", "Referenced by security remediation docs and developer testing documentation only; not executable runtime code.", "SEC-006, SEC-007", "Replace credential-shaped examples with placeholders such as secret names and owner-controlled configuration locations; retain non-sensitive procedure.", "No preservation needed if owner confirms values are synthetic/placeholders; otherwise encrypted preservation before modification.", True, "Scanner shows no credential-shaped Stripe/test-admin assignment; payment tests still use environment-injected credentials only."),
]

MIGRATION_PURPOSE = {
    "required safe replacement": "Operational PocketBase settings/auth-alert/rate-limit migration.",
    "optional synthetic fixture": "Historical record seed migration for reference/demonstration content.",
    "obsolete runtime data": "Historical runtime update/delete correction migration.",
    "credential-bearing material that must not be restored": "Historical account or credential initialization migration.",
}


def sha256(path: Path) -> str | None:
    if not path.exists() or not path.is_file():
        return None
    return hashlib.sha256(path.read_bytes()).hexdigest()


def row_for_migration(item: dict) -> dict:
    filename = item["file"]
    path = f"horizons-reference/apps/pocketbase/pb_migrations/{filename}"
    disposition = item["disposition"]
    if disposition == "required safe replacement":
        finding = "secure configuration preparation"
        replacement = f"Replace with {item['replacementArtifact']}; remove legacy environment-specific migration after validation."
        preservation = "No sensitive preservation required unless owner review reclassifies environment-specific content; retain normal Git history until approved cleanup."
    elif disposition == "optional synthetic fixture":
        finding = "obsolete record seed/runtime state"
        replacement = f"Do not restore historical records; use minimum clearly synthetic fixture migration {item['replacementArtifact']} where a workflow requires fixture data."
        preservation = "Encrypted preservation only if owner determines historical record content has independent business value; otherwise normal Git-history preservation is sufficient until history decision."
    elif disposition == "obsolete runtime data":
        finding = "obsolete runtime state mutation"
        replacement = "Remove without replacement; fresh schema-first initialization must not replay historical runtime mutations."
        preservation = "Encrypted preservation only if owner determines the historical runtime correction evidence has independent value; otherwise normal Git-history preservation is sufficient until history decision."
    else:
        finding = "SEC-003" if "create_user_admin" in filename else "credential mutation control"
        replacement = f"Remove legacy migration; use environment-injected secure bootstrap replacement {item['replacementArtifact']} only for disposable initialization."
        preservation = "Encrypted preservation required before deletion when the file contains plaintext or account-specific credential material."
    return {
        "path": path,
        "artifactType": "legacy PocketBase migration",
        "originalPurpose": MIGRATION_PURPOSE.get(disposition, "Historical PocketBase migration."),
        "currentDependencies": "No active SGG runtime dependency; legacy reference extraction input and secure-reference preparation evidence only.",
        "securityFindingAssociation": finding,
        "proposedReplacementOrRemoval": replacement,
        "requiredPreservationProcedure": preservation,
        "requiredOwnerApproval": True,
        "functionalVerificationRequirements": "Secure disposable initialization, workflow validation, scanner regression, extraction reproducibility, backend regression, and production builds pass.",
        "disposition": disposition,
        "fileSha256": sha256(ROOT / path),
    }


def build_rows() -> list[dict]:
    rows = []
    for path, artifact_type, purpose, deps, finding, replacement, preservation, approval, verification in STATIC_ROWS:
        rows.append({
            "path": path,
            "artifactType": artifact_type,
            "originalPurpose": purpose,
            "currentDependencies": deps,
            "securityFindingAssociation": finding,
            "proposedReplacementOrRemoval": replacement,
            "requiredPreservationProcedure": preservation,
            "requiredOwnerApproval": approval,
            "functionalVerificationRequirements": verification,
            "disposition": "confirmed sensitive artifact" if "STRIPE" not in path else "documentation replacement required pending classification",
            "fileSha256": sha256(ROOT / path),
        })
    matrix = json.loads(DISPOSITION.read_text(encoding="utf-8"))
    for item in matrix["entries"]:
        if item["extractionAction"] == "skip":
            rows.append(row_for_migration(item))
    return rows


def write_csv(rows: list[dict], path: Path) -> None:
    fields = ["path", "artifactType", "originalPurpose", "currentDependencies", "securityFindingAssociation", "proposedReplacementOrRemoval", "requiredPreservationProcedure", "requiredOwnerApproval", "functionalVerificationRequirements", "disposition", "fileSha256"]
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)


def write_review_diff(rows: list[dict], path: Path) -> None:
    lines = [
        "# SANITIZED PROPOSED ACTIVE-SOURCE CLEANUP DIFF — REVIEW ONLY, NOT APPLY-READY",
        "# Sensitive deleted content is intentionally elided because an apply-ready unified text deletion patch would reproduce exposed values.",
        "# Exact execution after owner approval should use the machine-readable cleanup matrix and `git rm` path list, followed by regeneration of a real diff inside the controlled review branch.",
        "",
    ]
    for row in rows:
        lines.extend([
            f"diff --git a/{row['path']} b/{row['path']}",
            "deleted file mode 100644",
            f"# path: {row['path']}",
            f"# finding: {row['securityFindingAssociation']}",
            f"# action: {row['proposedReplacementOrRemoval']}",
            "# sensitive content hunks: ELIDED",
            "",
        ])
    path.write_text("\n".join(lines), encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-dir", default=str(OUT_DIR))
    args = parser.parse_args()
    out = Path(args.output_dir)
    out.mkdir(parents=True, exist_ok=True)
    rows = build_rows()
    data = {
        "version": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "rawCredentialValuesIncluded": False,
        "executionStatus": "proposal only; no artifact deleted or modified by this matrix",
        "rowCount": len(rows),
        "rows": rows,
    }
    (out / "active-source-cleanup-matrix.json").write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    write_csv(rows, out / "active-source-cleanup-matrix.csv")
    write_review_diff(rows, out / "proposed-active-source-cleanup.sanitized.patch")
    commands = ["# review only — do not execute until owner approvals and preservation prerequisites are complete"]
    commands += [f"git rm -- '{row['path']}'" for row in rows if row["path"] != "scripts/STRIPE_TESTING.md"]
    (out / "proposed-cleanup-commands.review-only.sh").write_text("\n".join(commands) + "\n", encoding="utf-8")
    print(json.dumps({"rowCount": len(rows), "outputDir": str(out)}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
