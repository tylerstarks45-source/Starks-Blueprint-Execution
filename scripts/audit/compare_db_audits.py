#!/usr/bin/env python3
"""Compare two database audit JSON files produced by scripts/src/db-schema-audit.ts."""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any


def stable(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def rows_by_key(rows: list[dict[str, Any]], keys: list[str]) -> dict[str, dict[str, Any]]:
    return {stable({key: row.get(key) for key in keys}): row for row in rows}


def diff_maps(left: dict[str, Any], right: dict[str, Any]) -> dict[str, Any]:
    left_keys = set(left)
    right_keys = set(right)
    changed = []
    for key in sorted(left_keys & right_keys):
        if stable(left[key]) != stable(right[key]):
            changed.append({"key": json.loads(key), "left": left[key], "right": right[key]})
    return {
        "onlyInLeft": [json.loads(key) for key in sorted(left_keys - right_keys)],
        "onlyInRight": [json.loads(key) for key in sorted(right_keys - left_keys)],
        "changed": changed,
    }


def compare_rows(a: dict[str, Any], b: dict[str, Any], section: str, keys: list[str]) -> dict[str, Any]:
    result = diff_maps(rows_by_key(a["schema"][section], keys), rows_by_key(b["schema"][section], keys))
    result["counts"] = {"left": len(a["schema"][section]), "right": len(b["schema"][section])}
    result["changedCount"] = len(result["changed"])
    result["onlyInLeftCount"] = len(result["onlyInLeft"])
    result["onlyInRightCount"] = len(result["onlyInRight"])
    return result


def histogram_intersection(left: dict[str, int] | None, right: dict[str, int] | None) -> tuple[int, int, int] | None:
    if left is None or right is None:
        return None
    shared = sum(min(count, right.get(row_hash, 0)) for row_hash, count in left.items())
    left_only = sum(max(0, count - right.get(row_hash, 0)) for row_hash, count in left.items())
    right_only = sum(max(0, count - left.get(row_hash, 0)) for row_hash, count in right.items())
    return shared, left_only, right_only


def compare_data(left_audit: dict[str, Any], right_audit: dict[str, Any]) -> dict[str, Any] | None:
    if not left_audit.get("data") or not right_audit.get("data"):
        return None
    left_algorithm = left_audit["data"].get("rowHashAlgorithm", "md5-row-to-json-text-v1")
    right_algorithm = right_audit["data"].get("rowHashAlgorithm", "md5-row-to-json-text-v1")
    if left_algorithm != right_algorithm:
        return {
            "orientation": "left is the first audit file",
            "comparable": False,
            "reason": "row hash algorithms differ; regenerate both audits with the same db-schema-audit version before comparing data",
            "hashAlgorithms": {"left": left_algorithm, "right": right_algorithm},
        }
    left_rows = {row["tableName"]: row for row in left_audit["data"]["tables"]}
    right_rows = {row["tableName"]: row for row in right_audit["data"]["tables"]}
    tables: list[dict[str, Any]] = []
    summary = {
        "identicalNonempty": 0,
        "leftRowsSubsetOfRight": 0,
        "divergent": 0,
        "countOnlyBothNonempty": 0,
        "emptyBoth": 0,
        "leftEmptyRightNonempty": 0,
        "leftNonemptyRightEmpty": 0,
    }
    for table in sorted(set(left_rows) | set(right_rows)):
        left = left_rows.get(table, {"rowCount": 0, "classification": "missing", "aggregateHash": None, "rowHashCounts": None})
        right = right_rows.get(table, {"rowCount": 0, "classification": "missing", "aggregateHash": None, "rowHashCounts": None})
        lc = int(left.get("rowCount") or 0)
        rc = int(right.get("rowCount") or 0)
        item: dict[str, Any] = {
            "table": table,
            "leftRowCount": lc,
            "rightRowCount": rc,
            "leftClassification": left.get("classification"),
            "rightClassification": right.get("classification"),
        }
        if lc == 0 and rc == 0:
            status = "emptyBoth"
        elif lc == 0:
            status = "leftEmptyRightNonempty"
        elif rc == 0:
            status = "leftNonemptyRightEmpty"
        elif left.get("aggregateHash") and left.get("aggregateHash") == right.get("aggregateHash") and lc == rc:
            status = "identicalNonempty"
        elif left.get("rowHashCounts") is None or right.get("rowHashCounts") is None:
            status = "countOnlyBothNonempty" if "count-only" in str(left.get("classification")) or "count-only" in str(right.get("classification")) else "divergent"
        else:
            overlap = histogram_intersection(left.get("rowHashCounts"), right.get("rowHashCounts"))
            assert overlap is not None
            shared, left_only, right_only = overlap
            item.update({"sharedRows": shared, "leftOnlyRows": left_only, "rightOnlyRows": right_only})
            status = "leftRowsSubsetOfRight" if left_only == 0 and shared > 0 else "divergent"
        item["status"] = status
        summary[status] += 1
        if status != "emptyBoth":
            tables.append(item)
    return {"orientation": "left is the first audit file; subset means every hashed left row is present at least as many times in right", "comparable": True, "hashAlgorithms": {"left": left_algorithm, "right": right_algorithm}, "summary": summary, "tables": tables}


def main() -> int:
    if len(sys.argv) not in {3, 4}:
        print("usage: compare_db_audits.py LEFT_AUDIT.json RIGHT_AUDIT.json [OUT.json]", file=sys.stderr)
        return 2
    left_path, right_path = Path(sys.argv[1]), Path(sys.argv[2])
    left = json.loads(left_path.read_text(encoding="utf-8"))
    right = json.loads(right_path.read_text(encoding="utf-8"))
    keys = {
        "tables": ["table_name"],
        "columns": ["table_name", "column_name"],
        "constraints": ["table_name", "constraint_name"],
        "indexes": ["table_name", "index_name"],
        "rlsTables": ["table_name"],
        "policies": ["table_name", "policy_name"],
        "sequences": ["sequence_name"],
        "triggers": ["table_name", "trigger_name", "event_manipulation"],
        "views": ["view_name"],
        "extensions": ["extension_name"],
    }
    sections = {section: compare_rows(left, right, section, key) for section, key in keys.items()}
    migration = {
        "left": {k: left["migrations"][k] for k in ["canonicalCount", "journalCount", "latestCanonicalTag", "latestJournalCreatedAt"]},
        "right": {k: right["migrations"][k] for k in ["canonicalCount", "journalCount", "latestCanonicalTag", "latestJournalCreatedAt"]},
        "leftMissingCanonical": left["migrations"]["missingCanonical"],
        "rightMissingCanonical": right["migrations"]["missingCanonical"],
        "leftUnexpectedRows": left["migrations"]["unexpectedRows"],
        "rightUnexpectedRows": right["migrations"]["unexpectedRows"],
        "leftDuplicateRows": left["migrations"].get("duplicateRows", []),
        "rightDuplicateRows": right["migrations"].get("duplicateRows", []),
    }
    fingerprintDifferences = {
        key: {"left": left["schema"]["fingerprints"].get(key), "right": right["schema"]["fingerprints"].get(key)}
        for key in sorted(set(left["schema"]["fingerprints"]) | set(right["schema"]["fingerprints"]))
        if left["schema"]["fingerprints"].get(key) != right["schema"]["fingerprints"].get(key)
    }
    result = {
        "left": {"label": left.get("label"), "database": left.get("database", {}).get("database_name"), "generatedAt": left.get("generatedAt")},
        "right": {"label": right.get("label"), "database": right.get("database", {}).get("database_name"), "generatedAt": right.get("generatedAt")},
        "migration": migration,
        "schemaFingerprintDifferences": fingerprintDifferences,
        "schemaSections": sections,
        "data": compare_data(left, right),
        "summary": {
            "schemaSectionsWithDifferences": [
                section for section, value in sections.items()
                if value["onlyInLeftCount"] or value["onlyInRightCount"] or value["changedCount"]
            ],
            "schemaFingerprintDifferenceCount": len(fingerprintDifferences),
        },
    }
    output = json.dumps(result, indent=2) + "\n"
    if len(sys.argv) == 4:
        Path(sys.argv[3]).write_text(output, encoding="utf-8")
    else:
        print(output, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
