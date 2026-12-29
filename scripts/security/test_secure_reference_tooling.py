#!/usr/bin/env python3
"""Regression tests for secure PocketBase reference replacement tooling."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SECURITY_DIR = Path(__file__).resolve().parent
SECURE_REF = ROOT / "horizons-reference" / "apps" / "pocketbase" / "secure-reference"


class SecureReferenceToolingTests(unittest.TestCase):
    def test_schema_extractor_is_fail_closed_and_scanned(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            src = base / "migrations"
            src.mkdir()
            (src / "1000000000000_created_example.js").write_text('migrate((app) => { const collection = new Collection({name:"example_collection"}); app.save(collection); })', encoding="utf-8")
            password_value = "Runtime" + "Password" + "123"
            (src / "1000000000001_create_user.js").write_text('migrate((app) => { const record = new Record(collection); record.setPassword("' + password_value + '"); })', encoding="utf-8")
            (src / "1000000000002_uncertain.js").write_text('console.log("uncertain migration")', encoding="utf-8")
            out = base / "schema-only"
            manifest = base / "manifest.json"
            result = subprocess.run(
                [sys.executable, str(SECURITY_DIR / "extract_pocketbase_schema_migrations.py"), "--input", str(src), "--output", str(out), "--manifest", str(manifest)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            data = json.loads(manifest.read_text(encoding="utf-8"))
            self.assertEqual(data["copiedSchemaMigrationCount"], 1)
            self.assertEqual(data["skippedMigrationCount"], 2)
            self.assertEqual(data["securityFindings"], [])
            self.assertTrue((out / "1000000000000_created_example.js").exists())
            self.assertFalse((out / "1000000000001_create_user.js").exists())
            self.assertNotIn(password_value, json.dumps(data))

            overlapping = subprocess.run(
                [sys.executable, str(SECURITY_DIR / "extract_pocketbase_schema_migrations.py"), "--input", str(src), "--output", str(src)],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(overlapping.returncode, 0)
            self.assertIn("must not overlap", overlapping.stderr)
            self.assertTrue((src / "1000000000000_created_example.js").exists())

            outside = base / "outside-output"
            outside.mkdir()
            (outside / "keep.txt").write_text("keep", encoding="utf-8")
            link = base / "linked-output"
            try:
                link.symlink_to(outside, target_is_directory=True)
            except (OSError, NotImplementedError):
                link = None
            if link is not None:
                symlinked = subprocess.run(
                    [sys.executable, str(SECURITY_DIR / "extract_pocketbase_schema_migrations.py"), "--input", str(src), "--output", str(link), "--replace-output"],
                    capture_output=True,
                    text=True,
                )
                self.assertNotEqual(symlinked.returncode, 0)
                self.assertIn("symlink", symlinked.stderr)
                self.assertTrue((outside / "keep.txt").exists())

    def test_secure_admin_bootstrap_is_environment_injected(self):
        migration = (SECURE_REF / "pb_migrations" / "1790000000000_secure_admin_from_env.js").read_text(encoding="utf-8")
        self.assertIn('$os.getenv("PB_REFERENCE_ADMIN_EMAIL")', migration)
        self.assertIn('$os.getenv("PB_REFERENCE_ADMIN_PASSWORD")', migration)
        self.assertIn("at least 12 characters", migration)
        self.assertNotIn("setPassword(\"", migration)
        self.assertNotIn("@starksglobalgroup.net", migration)

    def test_synthetic_seed_records_are_explicitly_synthetic(self):
        seed = json.loads((SECURE_REF / "synthetic-seed" / "synthetic-records.json").read_text(encoding="utf-8"))
        self.assertTrue(seed["metadata"]["classification"].startswith("clearly synthetic"))
        self.assertFalse(seed["metadata"]["realPeople"])
        self.assertFalse(seed["metadata"]["realCredentials"])
        rendered = json.dumps(seed)
        self.assertIn("SYNTHETIC", rendered)
        self.assertIn("test.internal", rendered)
        self.assertNotIn("@starksglobalgroup.net", rendered)

    def test_reviewed_schema_only_extraction_is_committed_and_sanitized(self):
        schema_files = sorted((SECURE_REF / "pb_schema_only").glob("*.js"))
        manifest = json.loads((SECURE_REF / "schema-extraction-manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(len(schema_files), 114)
        self.assertEqual(manifest["copiedSchemaMigrationCount"], len(schema_files))
        combined = "\n".join(path.read_text(encoding="utf-8", errors="replace") for path in schema_files)
        self.assertNotIn("setPassword(", combined)
        self.assertNotIn("new Record(", combined)
        self.assertNotIn("@starksglobalgroup.net", combined)

    def test_initializer_requires_environment_and_repository_external_data_dir(self):
        initializer = (SECURE_REF / "init-disposable-admin.mjs").read_text(encoding="utf-8")
        self.assertIn("PB_REFERENCE_ADMIN_EMAIL", initializer)
        self.assertIn("PB_REFERENCE_ADMIN_PASSWORD", initializer)
        self.assertIn("runtime data directory must be outside", initializer)
        self.assertIn("refusing to modify an existing database", initializer)
        self.assertIn("credential values are intentionally not printed", initializer)
        self.assertLess(initializer.index("if (!execute)"), initializer.index("mkdirSync(emptyHooks"))
        self.assertIn('readdirSync(secureMigrationDir)', initializer)
        self.assertNotIn("setPassword(\"", initializer)

    def test_complete_migration_disposition_matrix_is_deterministic(self):
        with tempfile.TemporaryDirectory() as tmp:
            json_out = Path(tmp) / "matrix.json"
            csv_out = Path(tmp) / "matrix.csv"
            result = subprocess.run(
                [sys.executable, str(SECURITY_DIR / "build_pocketbase_migration_disposition.py"), "--json-output", str(json_out), "--csv-output", str(csv_out)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            matrix = json.loads(json_out.read_text(encoding="utf-8"))
            self.assertEqual(matrix["totalMigrations"], 197)
            self.assertEqual(matrix["dispositionCounts"]["required safe replacement"], 118)
            self.assertEqual(matrix["dispositionCounts"]["optional synthetic fixture"], 22)
            self.assertEqual(matrix["dispositionCounts"]["obsolete runtime data"], 53)
            self.assertEqual(matrix["dispositionCounts"]["credential-bearing material that must not be restored"], 4)
            self.assertNotIn("uncertain and requiring owner review", matrix["dispositionCounts"])
            self.assertEqual(len(matrix["entries"]), 197)
            self.assertIn("file,extractionAction", csv_out.read_text(encoding="utf-8"))

    def test_secure_settings_and_fixtures_are_synthetic_and_environment_controlled(self):
        settings = (SECURE_REF / "pb_migrations" / "1790000000050_secure_reference_settings_from_env.js").read_text(encoding="utf-8")
        fixtures = (SECURE_REF / "pb_migrations" / "1790000000100_synthetic_reference_fixtures.js").read_text(encoding="utf-8")
        self.assertIn("PB_REFERENCE_APP_URL", settings)
        self.assertIn("rateLimits", settings)
        self.assertNotIn("app-preview.com", settings)
        self.assertIn('PB_REFERENCE_SEED_SYNTHETIC") !== "true") return', fixtures)
        self.assertIn("SYNTHETIC Reference Tool", fixtures)
        self.assertIn('"AI Software"', fixtures)
        self.assertNotIn("@starksglobalgroup.net", fixtures)
        self.assertNotIn("setPassword(\"", fixtures)

    def test_cleanup_proposal_is_exact_sanitized_and_review_only(self):
        matrix_path = ROOT / "docs" / "engineering" / "security" / "phase01c" / "active-source-cleanup-matrix.json"
        if not matrix_path.exists():
            self.skipTest("Phase 01C cleanup matrix has not been generated")
        matrix = json.loads(matrix_path.read_text(encoding="utf-8"))
        self.assertEqual(matrix["rowCount"], 88)
        self.assertFalse(matrix["rawCredentialValuesIncluded"])
        self.assertIn("proposal only", matrix["executionStatus"])
        self.assertTrue(all(row["requiredOwnerApproval"] for row in matrix["rows"]))
        patch = (ROOT / "docs" / "engineering" / "security" / "phase01c" / "proposed-active-source-cleanup.sanitized.patch").read_text(encoding="utf-8")
        self.assertIn("REVIEW ONLY, NOT APPLY-READY", patch)
        self.assertIn("sensitive content hunks: ELIDED", patch)
        self.assertNotIn("setPassword(", patch)

    def test_git_history_dry_run_is_non_destructive_and_accounts_for_refs(self):
        evidence_path = ROOT / "docs" / "engineering" / "security" / "phase01c" / "git-history-remediation-dry-run.json"
        if not evidence_path.exists():
            self.skipTest("Phase 01C Git dry-run evidence has not been generated")
        evidence = json.loads(evidence_path.read_text(encoding="utf-8"))
        self.assertFalse(evidence["rewriteExecuted"])
        self.assertFalse(evidence["forcePushExecuted"])
        self.assertTrue(evidence["mirrorDestroyed"])
        self.assertEqual(evidence["affectedPathCount"], 88)
        self.assertGreater(evidence["branchRefCount"], 0)
        self.assertEqual(evidence["affectedBranchRefCount"], evidence["branchRefCount"])
        self.assertFalse(any(row["ref"].endswith("/HEAD") for row in evidence["branchDetails"]))
        self.assertEqual(evidence["tagRefCount"], 0)
        self.assertGreater(evidence["estimatedUniqueCommitsRequiringNewIdentityUpperBound"], 0)

    @unittest.skipIf(os.name == "nt", "Linux PocketBase reference binary cannot execute natively on Windows")
    def test_disposable_reference_runtime_validation_passes(self):
        binary = ROOT / "horizons-reference" / "apps" / "pocketbase" / "pocketbase"
        if not binary.exists() or not os.access(binary, os.X_OK):
            self.skipTest("executable PocketBase reference binary is unavailable")
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "validation.json"
            result = subprocess.run(
                [sys.executable, str(SECURITY_DIR / "validate_secure_pocketbase_reference.py"), "--output-json", str(output)],
                capture_output=True,
                text=True,
                timeout=150,
            )
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            evidence = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(evidence["validation"], "PASS")
            self.assertEqual(evidence["failed"], 0)
            self.assertGreaterEqual(evidence["passed"], 20)


if __name__ == "__main__":
    unittest.main()
