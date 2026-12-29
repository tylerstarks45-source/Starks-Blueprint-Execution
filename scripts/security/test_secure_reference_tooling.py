#!/usr/bin/env python3
"""Regression tests for secure PocketBase reference replacement tooling."""
from __future__ import annotations

import json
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
        self.assertNotIn("setPassword(\"", initializer)


if __name__ == "__main__":
    unittest.main()
