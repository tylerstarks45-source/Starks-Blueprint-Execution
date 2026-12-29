#!/usr/bin/env python3
"""Build the complete sanitized PocketBase migration disposition matrix."""
from __future__ import annotations

import argparse
import csv
import json
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SECURE_REF = ROOT / "horizons-reference" / "apps" / "pocketbase" / "secure-reference"
LEGACY_MIGRATIONS = ROOT / "horizons-reference" / "apps" / "pocketbase" / "pb_migrations"

SETTINGS_REPLACEMENT = "horizons-reference/apps/pocketbase/secure-reference/pb_migrations/1790000000050_secure_reference_settings_from_env.js"
FIXTURE_REPLACEMENT = "horizons-reference/apps/pocketbase/secure-reference/pb_migrations/1790000000100_synthetic_reference_fixtures.js"
ADMIN_REPLACEMENT = "horizons-reference/apps/pocketbase/secure-reference/pb_migrations/1790000000000_secure_admin_from_env.js"


def classification(entry: dict) -> dict:
    filename = entry["file"]
    action = entry["action"]
    reason = entry["reason"]

    if action == "copy":
        return {
            "disposition": "required safe replacement",
            "replacementArtifact": f"horizons-reference/apps/pocketbase/secure-reference/pb_schema_only/{filename}",
            "functionalRequirement": "Preserve the final collection schema, access rules, field evolution, and indexes without copying record or credential mutations.",
            "ownerReviewRequired": False,
            "sensitiveDataClass": "none identified in schema-only candidate",
            "rationale": "Extractor classified this as collection/schema-shaped and the reviewed candidate is committed.",
        }

    credential_user = "create_user" in filename or filename == "1764579159_create_superuser.js"
    if credential_user or "credential mutation" in reason:
        return {
            "disposition": "credential-bearing material that must not be restored",
            "replacementArtifact": ADMIN_REPLACEMENT,
            "functionalRequirement": "Only the legitimate administrator-initialization intent is replaced, using environment-injected disposable credentials and reserved synthetic domains.",
            "ownerReviewRequired": True,
            "sensitiveDataClass": "credential-bearing account creation logic",
            "rationale": "The legacy migration creates or mutates an account credential and must never be restored as reusable source data.",
        }

    if "no collection-schema operation" in reason:
        return {
            "disposition": "required safe replacement",
            "replacementArtifact": SETTINGS_REPLACEMENT,
            "functionalRequirement": "Preserve legitimate disposable-reference application, rate-limit, logging, proxy, and auth-alert configuration through explicit safe defaults/environment input.",
            "ownerReviewRequired": False,
            "sensitiveDataClass": "environment-specific non-schema configuration; no reusable credential identified",
            "rationale": "This is operational configuration rather than collection schema; it is replaced explicitly instead of copying environment-specific historical settings.",
        }

    if "seed" in filename:
        collection = "unknown"
        for candidate in ("tools", "blueprints", "updates", "ai_feed_posts", "integrations"):
            if candidate in filename:
                collection = candidate
                break
        return {
            "disposition": "optional synthetic fixture",
            "replacementArtifact": FIXTURE_REPLACEMENT,
            "functionalRequirement": f"Represent the minimum legitimate browse/demonstration fixture need for {collection} with clearly synthetic records only; historical record contents are not restored.",
            "ownerReviewRequired": False,
            "sensitiveDataClass": "record seed content; no credential pattern identified by filename/content rule",
            "rationale": "Seed data may help demonstrate reference workflows but is not required to construct the schema. A small synthetic fixture replaces it.",
        }

    if filename.startswith(("1775830470",)) or "delete" in filename or "update" in filename:
        return {
            "disposition": "obsolete runtime data",
            "replacementArtifact": "none",
            "functionalRequirement": "No fresh-runtime replacement; these operations mutated or cleaned prior runtime state and are unnecessary in a disposable schema-first initialization.",
            "ownerReviewRequired": False,
            "sensitiveDataClass": "runtime state mutation; no reusable credential pattern identified by filename/content rule",
            "rationale": "Fresh secure reference initialization should not replay historical data correction/update/delete operations.",
        }

    return {
        "disposition": "uncertain and requiring owner review",
        "replacementArtifact": "none",
        "functionalRequirement": "Manual owner/security review required before any replacement decision.",
        "ownerReviewRequired": True,
        "sensitiveDataClass": "uncertain",
        "rationale": "The migration did not match a deterministic safe classification rule.",
    }


def build() -> dict:
    manifest = json.loads((SECURE_REF / "schema-extraction-manifest.json").read_text(encoding="utf-8"))
    entries = []
    for entry in manifest["entries"]:
        item = {
            "file": entry["file"],
            "extractionAction": entry["action"],
            "extractionReason": entry["reason"],
            **classification(entry),
        }
        entries.append(item)

    counts = {}
    for item in entries:
        counts[item["disposition"]] = counts.get(item["disposition"], 0) + 1

    return {
        "version": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "rawCredentialValuesIncluded": False,
        "totalMigrations": len(entries),
        "copiedSchemaMigrationCount": manifest["copiedSchemaMigrationCount"],
        "skippedMigrationCount": manifest["skippedMigrationCount"],
        "dispositionCounts": counts,
        "classificationPolicy": {
            "schema-shaped copies": "required safe replacement",
            "account creation/credential mutation": "credential-bearing material that must not be restored",
            "non-schema app/rate-limit/auth-alert configuration": "required safe replacement",
            "record seeds without credential indications": "optional synthetic fixture",
            "record update/delete runtime mutations": "obsolete runtime data",
            "unmatched content": "uncertain and requiring owner review",
        },
        "entries": entries,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--json-output", default=str(SECURE_REF / "migration-disposition-matrix.json"))
    parser.add_argument("--csv-output", default=str(SECURE_REF / "migration-disposition-matrix.csv"))
    args = parser.parse_args()

    data = build()
    if data["totalMigrations"] != 197:
        raise SystemExit(f"expected 197 migrations, found {data['totalMigrations']}")
    expected = {"required safe replacement": 118, "optional synthetic fixture": 22, "obsolete runtime data": 53, "credential-bearing material that must not be restored": 4}
    for key, count in expected.items():
        if data["dispositionCounts"].get(key) != count:
            raise SystemExit(f"unexpected count for {key}: {data['dispositionCounts'].get(key)} != {count}")
    if data["dispositionCounts"].get("uncertain and requiring owner review", 0) != 0:
        raise SystemExit("unexpected uncertain migrations remain")

    json_path = Path(args.json_output)
    csv_path = Path(args.csv_output)
    json_path.parent.mkdir(parents=True, exist_ok=True)
    json_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    with csv_path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=["file", "extractionAction", "extractionReason", "disposition", "replacementArtifact", "functionalRequirement", "ownerReviewRequired", "sensitiveDataClass", "rationale"])
        writer.writeheader()
        writer.writerows(data["entries"])
    print(json.dumps({"totalMigrations": data["totalMigrations"], "dispositionCounts": data["dispositionCounts"]}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
