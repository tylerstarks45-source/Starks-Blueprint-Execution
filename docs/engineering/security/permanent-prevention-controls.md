# Permanent repository security prevention controls

Project ASCENSION Phase 01B adds repository-local controls intended to prevent recurrence of the historical public-credential exposure without weakening existing SGG/ASH functionality.

## Controls

1. **Sanitized secret scanner** — `scripts/security/scan_secrets.py`
   - scans current tracked files, staged content, pull-request diffs, explicit paths, or all reachable Git objects;
   - recursively scans supported `.zip`, `.tar`, `.tar.gz` and `.tgz` archives in memory, including nested archives up to a bounded depth/size;
   - detects high-confidence provider tokens, private keys, bcrypt hashes, credentialed database URLs, JWT-shaped tokens, sensitive environment/runtime database/backup/key/archive paths, generic secret assignments and plaintext password assignments;
   - never writes raw matched values to stdout, logs, reports, test output, packages, or artifacts;
   - emits only truncated SHA-256 fingerprints, lengths, entropy, key names, paths, object IDs and line numbers;
   - distinguishes obvious synthetic fixtures/placeholders from potentially sensitive values while still reporting them as confirmed false positives for auditability.

2. **Known-exposure tracking** — `scripts/security/known-exposures.json`
   - exact sanitized fingerprint plus exact path/narrow path pattern matching;
   - not a blanket exception: the same value in a new path is a new finding and fails `--fail-on new`;
   - no entry asserts rotation is complete;
   - entries remain until owner-confirmed rotation, preservation, active-source cleanup, and any authorized history remediation are complete.

3. **Secure fixture validation** — `scripts/security/test_secret_scanner.py` and `scripts/security/test_secure_reference_tooling.py`
   - regression-test high-confidence detection, recursive archive scanning, sensitive runtime file detection, fixture classification, path-precise known findings, artifact blocking, schema extraction, environment-injected admin bootstrap, and synthetic seed metadata;
   - runtime test credentials are constructed dynamically or use explicit synthetic labels so scanner tests do not commit reusable secrets.

4. **Pull-request CI scanning** — `.github/workflows/ci.yml`
   - runs scanner regression tests;
   - scans files changed by the PR/commit with `--fail-on any` so even a previously known exposed value cannot be reintroduced through a changed file;
   - uploads only the sanitized JSON report as CI evidence.

5. **Scheduled historical scanning** — `.github/workflows/security-history-scan.yml`
   - weekly/manual scan of all reachable Git object blobs;
   - uses `--fail-on new` so tracked Phase 01 findings remain visible but do not create ambiguous duplicate noise;
   - any occurrence outside a precisely registered path fails the scan.

6. **Secure artifact packaging** — `scripts/security/package_artifact.py`
   - explicit input allowlist;
   - refuses environment files, runtime databases, key material, backups/dumps and archive nesting;
   - scans every file before writing the zip;
   - writes `SHA256SUMS.txt` and `ARTIFACT_SECURITY_MANIFEST.json` inside the zip plus an external `.sha256` file;
   - blocks distribution if actionable scanner findings exist.

7. **Expanded Git exclusions** — `.gitignore`
   - environment files, key material, runtime SQLite databases, `pb_data`, backups/dumps, export archives, Python cache artifacts and the Windows reserved-name `nul` artifact;
   - tracked historical files are not untracked by these rules and remain subject to separate owner-approved remediation.

8. **Dependency security monitoring** — `.github/dependabot.yml`
   - weekly npm/pnpm and GitHub Actions update configuration;
   - existing frozen-lockfile, minimum-release-age, build-script allowlist, typecheck, migration and regression CI remain mandatory.

9. **PocketBase reference replacement preparation** — `horizons-reference/apps/pocketbase/secure-reference/`
   - fail-closed schema-only migration extractor plus 114 committed schema-only migration candidates;
   - environment-injected disposable admin bootstrap;
   - clearly synthetic fixture records;
   - runtime data outside the repository;
   - precise cleanup proposal that does not delete or modify historical sensitive artifacts.

## Operational commands

Pull-request/diff scan:

```sh
python scripts/security/scan_secrets.py --diff-base origin/main --json-output security-scan-report.json --fail-on any
```

Staged scan before commit:

```sh
python scripts/security/scan_secrets.py --staged --json-output security-staged-scan.json --fail-on any
```

Full current-tree scan:

```sh
python scripts/security/scan_secrets.py --current --json-output security-current-scan.json --fail-on never
```

Historical scan:

```sh
python scripts/security/scan_secrets.py --history --json-output security-history-scan.json --fail-on new
```

Secure artifact package:

```sh
python scripts/security/package_artifact.py release-report.zip README.md docs/example.md --base-dir . --scan-report artifact-scan.json
```

## Scanner limitations

- Pattern-based scanning cannot prove that every unconventional, split, encoded, compressed or encrypted secret is absent.
- Binary executable content is scanned only for high-confidence patterns because generic assignment scanning in binaries creates unacceptable false-positive noise.
- Standalone high-entropy strings are not treated as actionable findings because lockfiles, generated clients, content hashes, UUIDs and documentation contain many high-entropy non-secrets. Secret-shaped assignments and provider-specific patterns remain actionable.
- Synthetic/fixture classification is a precision aid, not permission to commit real credentials. Test and fixture paths must never contain live reusable values.
- A scanner pass does not prove historical credentials are inactive. Rotation/revocation remains an owner-controlled external-account action and must never be tested by using a potentially exposed credential.
