#!/usr/bin/env python3
"""Regression tests for the sanitized repository secret scanner."""
from __future__ import annotations

import io
import json
import subprocess
import sys
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path

from secret_scanner import FindingStore, finalize_findings, scan_bytes, scan_history, should_fail

SECURITY_DIR = Path(__file__).resolve().parent


def shaped_openrouter() -> bytes:
    return ("sk-or-v1-" + "a1b2c3" * 8).encode()


def scan(data: bytes, path: str):
    store = FindingStore()
    scan_bytes(data, path, "test", store)
    return store, finalize_findings(store)


class SecretScannerTests(unittest.TestCase):
    def test_high_confidence_key_detection_is_sanitized(self):
        secret = shaped_openrouter()
        store, rows = scan(b"OPENROUTER_API_KEY=" + secret + b"\n", "apps/api/runtime.txt")
        matches = [row for row in rows if row["category"] == "openrouter_api_key"]
        self.assertEqual(len(matches), 1)
        rendered = json.dumps(rows)
        self.assertNotIn(secret.decode(), rendered)
        self.assertIn("sanitizedFingerprintSha256_12", rendered)
        self.assertTrue(should_fail(rows, "new"))

    def test_detects_unquoted_environment_style_assignment(self):
        value = bytes((x % 26) + 97 for x in range(40))
        _, rows = scan(b"PRIVATE_SERVICE_TOKEN=" + value + b"\n", "service.conf")
        generic = [row for row in rows if row["category"] == "generic_secret_assignment"]
        self.assertEqual(len(generic), 1)
        self.assertEqual(generic[0]["status"], "new")

    def test_base64_punctuation_does_not_make_assignment_synthetic(self):
        value = b"Ab0" + b"a1B2+/==" * 5
        _, rows = scan(b"SERVICE_API_KEY=" + value + b"\n", "service.env")
        generic = [row for row in rows if row["category"] == "generic_secret_assignment"]
        self.assertEqual(len(generic), 1)
        self.assertEqual(generic[0]["status"], "new")

    def test_identifier_references_are_not_reported_as_unquoted_secrets(self):
        _, rows = scan(b"SESSION_SECRET: sessionSecret\nCONVERGENCE_TEST_CREDENTIAL_ENCRYPTION_KEY: credentialEncryptionKey\n", "vitest.config.ts")
        generic = [row for row in rows if row["category"] == "generic_secret_assignment" and row["status"] == "new"]
        self.assertEqual(generic, [])

    def test_placeholder_ellipsis_and_namespaced_identifiers_are_not_actionable(self):
        payload = b"STRIPE_SECRET_KEY=sk_test_..." + bytes([10]) + b'DESIGN_TOKENS: "uvcf.design_tokens"' + bytes([10])
        _, rows = scan(payload, "docs.ts")
        actionable = [row for row in rows if row["category"] == "generic_secret_assignment" and row["status"] == "new"]
        self.assertEqual(actionable, [])

    def test_recursive_zip_and_tar_archive_scanning(self):
        secret = shaped_openrouter()
        tar_buffer = io.BytesIO()
        with tarfile.open(fileobj=tar_buffer, mode="w:gz") as tar:
            payload = b"OPENROUTER_API_KEY=" + secret + b"\n"
            info = tarfile.TarInfo("./apps/api/.env")
            info.size = len(payload)
            tar.addfile(info, io.BytesIO(payload))
        zip_buffer = io.BytesIO()
        with zipfile.ZipFile(zip_buffer, "w") as archive:
            archive.writestr("app.tar.gz", tar_buffer.getvalue())
        _, rows = scan(zip_buffer.getvalue(), "release/export.zip")
        key_rows = [row for row in rows if row["category"] == "openrouter_api_key"]
        self.assertEqual(len(key_rows), 1)
        self.assertIn("export.zip!app.tar.gz!./apps/api/.env", key_rows[0]["occurrences"][0]["path"])

    def test_sensitive_runtime_files_are_detected(self):
        _, rows = scan(b"not a real database", "reference/pb_data/data.db")
        self.assertTrue(any(row["category"] == "runtime_database_file" for row in rows))
        _, rows = scan(b"x", "config/.env")
        self.assertTrue(any(row["category"] == "environment_file" for row in rows))
        _, rows = scan(b"x", "backups/prod.dump")
        self.assertTrue(any(row["category"] == "backup_or_dump_file" for row in rows))

    def test_plaintext_password_detection_and_fixture_classification(self):
        password = ("Correct" + "Horse" + "12345").encode()
        payload = b'password = "' + password + b'"\n'
        _, rows = scan(payload, "src/config.js")
        plaintext = [row for row in rows if row["category"] == "plaintext_password_assignment"]
        self.assertEqual(len(plaintext), 1)
        self.assertEqual(plaintext[0]["status"], "new")

        fixture = b'password = "test-only-placeholder-password"\n'
        _, rows = scan(fixture, "src/__tests__/fixture.js")
        plaintext = [row for row in rows if row["category"] == "plaintext_password_assignment"]
        self.assertEqual(len(plaintext), 1)
        self.assertEqual(plaintext[0]["status"], "false-positive")
        self.assertFalse(should_fail(rows, "new"))

    def test_fixture_occurrence_does_not_hide_same_value_in_production_source(self):
        password = ("Production" + "Runtime" + "12345").encode()
        payload = b'password = "' + password + b'"' + bytes([10])
        store = FindingStore()
        scan_bytes(payload, "src/__tests__/fixture.js", "test", store)
        scan_bytes(payload, "src/runtime/config.js", "test", store)
        rows = finalize_findings(store)
        plaintext = [row for row in rows if row["category"] == "plaintext_password_assignment"]
        self.assertEqual(len(plaintext), 1)
        self.assertEqual(plaintext[0]["status"], "new")
        self.assertEqual(plaintext[0]["severity"], "high")

    def test_known_registry_is_path_precise_not_blanket(self):
        secret = shaped_openrouter()
        known_path = SECURITY_DIR / "known-exposures.json"
        registry = json.loads(known_path.read_text(encoding="utf-8"))
        fp = registry["knownFindings"][0]["sanitizedFingerprintSha256_12"]
        exact = registry["knownFindings"][0]["paths"][0]
        payload = b"OPENROUTER_API_KEY=" + secret + b"\n"

        # This test deliberately rewrites the fixture fingerprint to match the test value in memory only.
        import hashlib
        test_fp = hashlib.sha256(secret).hexdigest()[:12]
        registry["knownFindings"][0]["sanitizedFingerprintSha256_12"] = test_fp
        with tempfile.TemporaryDirectory() as tmp:
            tmp_registry = Path(tmp) / "known.json"
            tmp_registry.write_text(json.dumps(registry), encoding="utf-8")
            store = FindingStore()
            scan_bytes(payload, exact, "test", store)
            rows = finalize_findings(store, tmp_registry)
            key_rows = [row for row in rows if row["category"] == "openrouter_api_key"]
            self.assertEqual(key_rows[0]["status"], "known")

            store = FindingStore()
            scan_bytes(payload, "different/path/.env", "test", store)
            rows = finalize_findings(store, tmp_registry)
            key_rows = [row for row in rows if row["category"] == "openrouter_api_key"]
            self.assertEqual(key_rows[0]["status"], "new")

    def test_artifact_packager_blocks_sensitive_names_and_packages_allowlisted_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "safe.txt").write_text("safe report\n", encoding="utf-8")
            (root / ".env").write_text("SAFE=value\n", encoding="utf-8")
            blocked = subprocess.run(
                [sys.executable, str(SECURITY_DIR / "package_artifact.py"), str(root / "bad.zip"), "safe.txt", ".env", "--base-dir", str(root), "--known-findings", str(SECURITY_DIR / "known-exposures.json")],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(blocked.returncode, 0)
            self.assertIn("artifact packaging blocked", blocked.stderr)

            ok = subprocess.run(
                [sys.executable, str(SECURITY_DIR / "package_artifact.py"), str(root / "good.zip"), "safe.txt", "--base-dir", str(root), "--known-findings", str(SECURITY_DIR / "known-exposures.json")],
                capture_output=True,
                text=True,
            )
            self.assertEqual(ok.returncode, 0, ok.stderr)
            with zipfile.ZipFile(root / "good.zip") as archive:
                self.assertIn("safe.txt", archive.namelist())
                self.assertIn("SHA256SUMS.txt", archive.namelist())
                self.assertIn("ARTIFACT_SECURITY_MANIFEST.json", archive.namelist())
            self.assertTrue((root / "good.zip.sha256").exists())

    def test_history_scan_covers_duplicate_git_paths_for_identical_blobs(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            subprocess.run(["git", "init", "-q"], cwd=root, check=True)
            payload = b"OPENROUTER_API_KEY=" + shaped_openrouter() + bytes([10])
            (root / "first.env").write_bytes(payload)
            (root / "second.env").write_bytes(payload)
            subprocess.run(["git", "add", "first.env", "second.env"], cwd=root, check=True)
            subprocess.run(
                ["git", "-c", "user.name=Scanner Test", "-c", "user.email=scanner@test.internal", "commit", "-q", "-m", "fixture"],
                cwd=root,
                check=True,
            )
            store = FindingStore()
            scan_history(root, store)
            rows = finalize_findings(store)
            keys = [row for row in rows if row["category"] == "openrouter_api_key"]
            self.assertEqual(len(keys), 1)
            paths = {occurrence["path"] for occurrence in keys[0]["occurrences"]}
            self.assertIn("first.env", paths)
            self.assertIn("second.env", paths)

    def test_artifact_packager_rejects_symlinked_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            selected = root / "selected"
            selected.mkdir()
            (root / "outside.txt").write_text("outside" + chr(10), encoding="utf-8")
            try:
                (selected / "linked.txt").symlink_to(root / "outside.txt")
            except (OSError, NotImplementedError):
                self.skipTest("symlink creation unavailable")
            result = subprocess.run(
                [sys.executable, str(SECURITY_DIR / "package_artifact.py"), str(root / "out.zip"), "--base-dir", str(root), "--include-dir", "selected", "--known-findings", str(SECURITY_DIR / "known-exposures.json")],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("symlink input is not allowed", result.stderr)
            self.assertFalse((root / "out.zip").exists())

if __name__ == "__main__":
    unittest.main()
