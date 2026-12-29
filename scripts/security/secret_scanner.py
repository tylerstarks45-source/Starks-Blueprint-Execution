#!/usr/bin/env python3
"""Sanitized secret and sensitive-artifact scanner.

The scanner never stores or prints raw matched values. Evidence is limited to
truncated SHA-256 fingerprints, lengths, entropy, key names, paths, and object IDs.
"""
from __future__ import annotations

import hashlib
import io
import json
import math
import os
import re
import subprocess
import tarfile
import tempfile
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable

MAX_BLOB_BYTES = 40_000_000
MAX_ARCHIVE_MEMBER_BYTES = 40_000_000
MAX_ARCHIVE_TOTAL_BYTES = 240_000_000
MAX_ARCHIVE_DEPTH = 3

SECRET_PATTERNS = [
    ("openrouter_api_key", re.compile(rb"sk-or-v1-[A-Za-z0-9_-]{20,}"), "critical"),
    ("stripe_secret_or_restricted_key", re.compile(rb"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}\b"), "critical"),
    ("stripe_webhook_signing_secret", re.compile(rb"\bwhsec_[A-Za-z0-9]{10,}\b"), "high"),
    ("github_access_token", re.compile(rb"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b"), "critical"),
    ("aws_access_key_id", re.compile(rb"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"), "high"),
    ("slack_token", re.compile(rb"\bxox[baprs]-[A-Za-z0-9-]{10,}\b"), "critical"),
    ("private_key_block", re.compile(rb"-----BEGIN (?:RSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----.{80,10000}?-----END (?:RSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----", re.S), "critical"),
    ("bcrypt_password_hash", re.compile(rb"\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}"), "high"),
    ("credentialed_database_url", re.compile(rb"\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis)://[^\s/@:]+:[^\s/@]+@[^\s\"']+", re.I), "high"),
    ("jwt_or_session_token", re.compile(rb"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b"), "medium"),
]

GENERIC_SECRET_KEY = re.compile(
    rb"(?i)\b([A-Z][A-Z0-9_]*(?:API_KEY|SECRET|PASSWORD|TOKEN|PRIVATE_KEY|ENCRYPTION_KEY|AUTH_TOKEN|ACCESS_TOKEN|BEARER_TOKEN|WEBHOOK_SECRET|CLIENT_SECRET|DATABASE_URL)[A-Z0-9_]*)"
    rb"[\"']?\s*([:=])\s*(?:[\"']([^\"'\r\n#]{8,240})[\"']|([^\s\r\n#,;]{8,240}))"
)
PLAINTEXT_PASSWORD_ASSIGN = re.compile(
    rb"(?i)(?:setPassword\([\"']([^\"']{8,240})[\"']\)|(?:[\"']password(?:Confirm)?[\"']|\bpassword(?:Confirm)?)\s*[:=]\s*[\"']([^\"'\r\n#]{8,240})[\"'])"
)
FALSE_POSITIVE_WORDS = (
    b"placeholder", b"example", b"sample", b"dummy", b"fake", b"test-only",
    b"test_only", b"not_a_secret", b"not-a-secret", b"changeme", b"change-me",
    b"your_", b"your-", b"replace", b"redacted", b"release-ci", b"smoke", b"correct-horse", b"test-admin", b"test-jwt", b"automated-tests", b"development-admin", b"...", b"\xe2\x80\xa6",
)

FIXTURE_PATH_PARTS = (
    "/__tests__/", "/test/", "/tests/", "/fixture", "/fixtures/", "/mock", "/mocks/",
    "testdata", "stripe_testing.md", "validation-evidence.md",
)

SEVERITY_ORDER = {"critical": 0, "high": 1, "medium": 2, "low": 3, "informational": 4, "confirmed false positive": 5}
ACTIONABLE_SEVERITIES = {"critical", "high", "medium", "low"}


def entropy(value: bytes) -> float:
    if not value:
        return 0.0
    return -sum((value.count(bytes([b])) / len(value)) * math.log2(value.count(bytes([b])) / len(value)) for b in set(value))


def sha12(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()[:12]


def normalize_path(path: str) -> str:
    return path.replace(os.sep, "/")


def fixture_like(path: str) -> bool:
    low = normalize_path(path).lower()
    return any(part in low for part in FIXTURE_PATH_PARTS) or low.endswith((".test.ts", ".test.tsx", ".test.js", ".spec.ts", ".spec.js"))


def false_positive_value(value: bytes) -> bool:
    low = value.lower()
    if re.fullmatch(rb"\d+", value):
        return True
    return any(word in low for word in FALSE_POSITIVE_WORDS)


def local_database_url(value: bytes) -> bool:
    low = value.lower()
    return any(host in low for host in (b"localhost", b"127.0.0.1", b"postgres:postgres@", b"user:pass@", b"test:test@", b"user:password@", b"host:port", b"/database", b"/dbname"))


def env_var_name_value(value: bytes) -> bool:
    return bool(re.fullmatch(rb"[A-Z][A-Z0-9_]{7,80}", value))


def namespaced_identifier_value(value: bytes) -> bool:
    return bool(re.fullmatch(rb"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_-]+)+", value))


def code_expression_value(value: bytes) -> bool:
    lower = value.lower()
    expression_terms = (b"process.", b"process[", b"randombytes", b"crypto.", b"require(", b"import(", b"function", b"=>")
    punctuation = (b"(", b")", b"$", b"<", b">", b" ", b"\"", b"'", b"[", b"]", bytes([92]))
    return any(term in lower for term in expression_terms) or any(token in value for token in punctuation)


def binary_data(data: bytes) -> bool:
    return b"\x00" in data[:8192]


def mixed_character_secret(value: bytes) -> bool:
    classes = 0
    classes += any(97 <= b <= 122 for b in value)
    classes += any(65 <= b <= 90 for b in value)
    classes += any(48 <= b <= 57 for b in value)
    classes += any(not (48 <= b <= 57 or 65 <= b <= 90 or 97 <= b <= 122) for b in value)
    return len(value) >= 16 and entropy(value) >= 3.5 and classes >= 2


def sensitive_filename_assessment(path: str) -> tuple[str, str] | None:
    low = normalize_path(path).lower().split("!")[-1]
    name = low.rsplit("/", 1)[-1]
    if name in {".env", "env"} or (name.startswith(".env") and name not in {".env.example", ".env.sample", ".env.template"}):
        return "environment_file", "high"
    if name.endswith((".db", ".sqlite", ".sqlite3", ".db3")):
        return "runtime_database_file", "high"
    if name.endswith((".pem", ".key", ".p12", ".pfx")):
        return "key_material_file", "high"
    if name.endswith((".dump", ".bak", ".backup")):
        return "backup_or_dump_file", "medium"
    if name.endswith((".zip", ".tar", ".tar.gz", ".tgz")):
        return "archive_file", "medium"
    if any(word in name for word in ("password", "credential", "secret", "token")):
        return "sensitive_named_file", "informational"
    return None


@dataclass
class Occurrence:
    path: str
    source: str
    line: int | None = None
    object_id: str | None = None
    container: str | None = None

    def as_dict(self) -> dict:
        row = {"path": self.path, "source": self.source, "line": self.line}
        if self.object_id:
            row["objectId"] = self.object_id
        if self.container:
            row["container"] = self.container
        return row


@dataclass
class Finding:
    category: str
    severity: str
    fingerprint: str
    value_length: int
    entropy: float
    key_names: set[str] = field(default_factory=set)
    occurrences: list[Occurrence] = field(default_factory=list)
    classification: str = "credential-shaped potentially sensitive value"
    synthetic_fixture: bool = False
    intrinsic_false_positive: bool = False

    def add(self, occurrence: Occurrence) -> None:
        if len(self.occurrences) < 100:
            self.occurrences.append(occurrence)

    def as_dict(self, status: str) -> dict:
        return {
            "category": self.category,
            "severity": "confirmed false positive" if self.synthetic_fixture else self.severity,
            "status": status,
            "classification": "credential-shaped synthetic fixture/false positive" if self.synthetic_fixture else self.classification,
            "sanitizedFingerprintSha256_12": self.fingerprint,
            "valueLength": self.value_length,
            "entropyRound2": round(self.entropy, 2),
            "keyNames": sorted(self.key_names),
            "occurrenceCountObserved": len(self.occurrences),
            "occurrences": [occ.as_dict() for occ in self.occurrences[:30]],
        }


class FindingStore:
    def __init__(self) -> None:
        self.findings: dict[tuple[str, str], Finding] = {}
        self.skipped_large: list[dict] = []

    def add_value(self, category: str, base_severity: str, value: bytes, path: str, source: str, *, line: int | None = None, object_id: str | None = None, container: str | None = None, key_name: bytes | None = None, synthetic_hint: bool = False) -> None:
        if not value:
            return
        fingerprint = sha12(value)
        key = (category, fingerprint)
        fixture_candidate = category in {"plaintext_password_assignment", "generic_secret_assignment", "high_entropy_token"}
        if key not in self.findings:
            intrinsic = synthetic_hint or false_positive_value(value)
            if category == "credentialed_database_url" and local_database_url(value):
                intrinsic = True
            if category == "generic_secret_assignment" and (env_var_name_value(value) or code_expression_value(value)):
                intrinsic = True
            synthetic = intrinsic or (fixture_candidate and fixture_like(path))
            self.findings[key] = Finding(
                category=category,
                severity=base_severity,
                fingerprint=fingerprint,
                value_length=len(value),
                entropy=entropy(value),
                synthetic_fixture=synthetic,
                intrinsic_false_positive=intrinsic,
            )
        finding = self.findings[key]
        if key_name:
            finding.key_names.add(key_name.decode("utf-8", "replace"))
        if fixture_candidate and not fixture_like(path) and not finding.intrinsic_false_positive:
            finding.synthetic_fixture = False
        if false_positive_value(value):
            finding.intrinsic_false_positive = True
            finding.synthetic_fixture = True
        finding.add(Occurrence(path=normalize_path(path), source=source, line=line, object_id=object_id, container=container))


def scan_sensitive_filename(path: str, store: FindingStore, source: str, object_id: str | None = None) -> None:
    assessment = sensitive_filename_assessment(path)
    if not assessment:
        return
    category, severity = assessment
    marker = ("sensitive-path:" + category + ":" + normalize_path(path)).encode()
    key = ("sensitive_filename", sha12(marker))
    if key not in store.findings:
        store.findings[key] = Finding(category=category, severity=severity, fingerprint=sha12(marker), value_length=0, entropy=0.0, classification="sensitive file/path shape")
    store.findings[key].add(Occurrence(path=normalize_path(path), source=source, object_id=object_id))


def scan_bytes(data: bytes, path: str, source: str, store: FindingStore, *, object_id: str | None = None, depth: int = 0, container: str | None = None, archive_budget: list[int] | None = None) -> None:
    path = normalize_path(path)
    scan_sensitive_filename(path, store, source, object_id)

    for category, pattern, severity in SECRET_PATTERNS:
        for match in pattern.finditer(data):
            line = data[: match.start()].count(b"\n") + 1
            context = data[max(0, match.start() - 240):match.end() + 80].lower()
            synthetic_hint = category == "bcrypt_password_hash" and (b"123456" in context or b"example" in context or b"documentation" in context)
            store.add_value(category, severity, match.group(0), path, "archive-member" if container else source, line=line, object_id=object_id, container=container, synthetic_hint=synthetic_hint)

    # Binary runtime artifacts still receive high-confidence pattern scanning above,
    # but generic assignment scanning in binaries creates large numbers of random
    # false positives from compiled strings and compressed data.
    if not binary_data(data):
        for match in GENERIC_SECRET_KEY.finditer(data):
            key_name, separator = match.group(1), match.group(2)
            value = match.group(3) or match.group(4)
            line = data[: match.start()].count(b"\n") + 1
            # Object-literal labels such as OPENROUTER_API_KEY: "OpenRouter" are provider
            # display metadata, not credentials. Equals-sign env/shell assignments remain
            # more strongly suspicious because that is how real local secret files are written.
            unquoted = match.group(4) is not None
            if unquoted and not re.fullmatch(rb"[A-Z][A-Z0-9_]{7,80}", key_name):
                continue
            if separator == b":":
                if unquoted and re.fullmatch(rb"[A-Za-z_$][A-Za-z0-9_$]*", value):
                    continue
                if namespaced_identifier_value(value):
                    continue
                if not mixed_character_secret(value):
                    continue
            if len(value) < 12 and env_var_name_value(value):
                continue
            store.add_value("generic_secret_assignment", "high", value, path, "archive-member" if container else source, line=line, object_id=object_id, container=container, key_name=key_name)

        for match in PLAINTEXT_PASSWORD_ASSIGN.finditer(data):
            value = match.group(1) or match.group(2)
            line = data[: match.start()].count(b"\n") + 1
            store.add_value("plaintext_password_assignment", "high", value, path, "archive-member" if container else source, line=line, object_id=object_id, container=container, key_name=b"password")

        # Standalone high-entropy strings are intentionally not treated as actionable
        # findings. Lockfiles, generated clients, content hashes, UUIDs, and public
        # documentation contain large numbers of high-entropy non-secrets. Secret-shaped
        # assignments are still detected by GENERIC_SECRET_KEY and provider-specific
        # patterns above; this avoids a noisy control that teams learn to bypass.

    if depth >= MAX_ARCHIVE_DEPTH:
        return
    low = path.lower().split("!")[-1]
    try:
        if low.endswith(".zip"):
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                budget = archive_budget if archive_budget is not None else [0]
                for info in archive.infolist():
                    if info.is_dir():
                        continue
                    if info.file_size > MAX_ARCHIVE_MEMBER_BYTES or budget[0] + info.file_size > MAX_ARCHIVE_TOTAL_BYTES:
                        store.skipped_large.append({"path": path + "!" + info.filename, "size": info.file_size, "reason": "archive member budget"})
                        continue
                    member = archive.read(info.filename)
                    budget[0] += len(member)
                    scan_bytes(member, path + "!" + info.filename, "archive-member", store, object_id=object_id, depth=depth + 1, container=path if container is None else container, archive_budget=budget)
        elif low.endswith((".tar", ".tar.gz", ".tgz")):
            with tarfile.open(fileobj=io.BytesIO(data), mode="r:*") as archive:
                budget = archive_budget if archive_budget is not None else [0]
                for member_info in archive.getmembers():
                    if not member_info.isfile():
                        continue
                    if member_info.size > MAX_ARCHIVE_MEMBER_BYTES or budget[0] + member_info.size > MAX_ARCHIVE_TOTAL_BYTES:
                        store.skipped_large.append({"path": path + "!" + member_info.name, "size": member_info.size, "reason": "archive member budget"})
                        continue
                    extracted = archive.extractfile(member_info)
                    if extracted is None:
                        continue
                    member = extracted.read()
                    budget[0] += len(member)
                    scan_bytes(member, path + "!" + member_info.name, "archive-member", store, object_id=object_id, depth=depth + 1, container=path if container is None else container, archive_budget=budget)
    except (zipfile.BadZipFile, tarfile.TarError, EOFError, OSError):
        return


def git_lines(args: list[str], cwd: Path) -> list[str]:
    output = subprocess.check_output(["git", *args], cwd=cwd)
    return [part.decode("utf-8", "replace") for part in output.split(b"\0") if part]


def scan_files(paths: Iterable[Path], store: FindingStore, *, source: str = "file", relative_to: Path | None = None) -> int:
    count = 0
    for path in paths:
        try:
            if not path.is_file() or path.is_symlink():
                continue
            display = str(path)
            if relative_to is not None:
                try:
                    display = path.resolve().relative_to(relative_to.resolve()).as_posix()
                except ValueError:
                    display = str(path)
            size = path.stat().st_size
            if size > MAX_BLOB_BYTES:
                store.skipped_large.append({"path": display, "size": size, "reason": "blob budget"})
                continue
            scan_bytes(path.read_bytes(), display, source, store)
            count += 1
        except OSError:
            continue
    return count


def scan_current_tracked(cwd: Path, store: FindingStore) -> int:
    paths = [cwd / rel for rel in git_lines(["ls-files", "-z"], cwd)]
    return scan_files(paths, store, source="current-tracked-file", relative_to=cwd)


def scan_staged(cwd: Path, store: FindingStore) -> int:
    count = 0
    for rel in git_lines(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"], cwd):
        try:
            data = subprocess.check_output(["git", "show", ":" + rel], cwd=cwd, stderr=subprocess.DEVNULL)
        except subprocess.CalledProcessError:
            continue
        if len(data) > MAX_BLOB_BYTES:
            store.skipped_large.append({"path": rel, "size": len(data), "reason": "blob budget"})
            continue
        scan_bytes(data, rel, "staged-file", store)
        count += 1
    return count


def scan_diff(cwd: Path, base: str, store: FindingStore) -> int:
    try:
        merge_base = subprocess.check_output(["git", "merge-base", base, "HEAD"], cwd=cwd, text=True).strip()
    except subprocess.CalledProcessError:
        merge_base = base
    rels = git_lines(["diff", "--name-only", "--diff-filter=ACMR", "-z", merge_base, "HEAD"], cwd)
    return scan_files([cwd / rel for rel in rels], store, source="changed-file", relative_to=cwd)


def scan_paths(cwd: Path, inputs: list[str], store: FindingStore) -> int:
    files: list[Path] = []
    for item in inputs:
        path = (cwd / item).resolve() if not os.path.isabs(item) else Path(item)
        if path.is_dir():
            for root, dirs, names in os.walk(path):
                dirs[:] = [d for d in dirs if d not in {".git", "node_modules", "dist", "coverage", "__pycache__"}]
                for name in names:
                    files.append(Path(root) / name)
        else:
            files.append(path)
    return scan_files(files, store, source="explicit-path", relative_to=cwd)


def scan_history(cwd: Path, store: FindingStore) -> int:
    rev = subprocess.check_output(["git", "rev-list", "--objects", "--all"], cwd=cwd, text=True, encoding="utf-8", errors="replace")
    paths_by_oid: dict[str, list[str]] = {}
    for line in rev.splitlines():
        if " " in line:
            oid, path = line.split(" ", 1)
            paths_by_oid.setdefault(oid, []).append(path.strip())

    zero_oid = "0" * 40
    raw_diff = subprocess.check_output(
        ["git", "log", "--all", "--raw", "--no-renames", "--root", "-m", "-z", "--abbrev=40", "--format=format:COMMIT%x00%H%x00"],
        cwd=cwd,
    )
    fields = raw_diff.split(b"\x00")
    index = 0
    while index + 1 < len(fields):
        metadata = fields[index].strip()
        if metadata.startswith(b":"):
            parts = metadata.split()
            if len(parts) >= 5:
                oid = parts[3].decode("ascii", "replace")
                if oid != zero_oid:
                    object_path = fields[index + 1].decode("utf-8", "replace")
                    if oid in paths_by_oid and object_path not in paths_by_oid[oid]:
                        paths_by_oid[oid].append(object_path)
                index += 2
                continue
        index += 1
    oids = list(paths_by_oid)
    if not oids:
        return 0
    scanned = 0
    with tempfile.NamedTemporaryFile(mode="w", encoding="ascii", delete=False) as input_file:
        input_file.write("".join(oid + "\n" for oid in oids))
        input_path = input_file.name
    try:
        with open(input_path, "rb") as stdin:
            proc = subprocess.Popen(["git", "cat-file", "--batch"], cwd=cwd, stdin=stdin, stdout=subprocess.PIPE)
            assert proc.stdout is not None
            for oid in oids:
                header = proc.stdout.readline().decode("ascii", "replace").strip()
                parts = header.split()
                if len(parts) < 3:
                    break
                typ, size = parts[1], int(parts[2])
                data = proc.stdout.read(size)
                proc.stdout.read(1)
                if typ != "blob":
                    continue
                if size > MAX_BLOB_BYTES:
                    store.skipped_large.append({"path": paths_by_oid[oid][0], "objectId": oid, "size": size, "reason": "blob budget", "additionalPathCount": len(paths_by_oid[oid]) - 1})
                    continue
                for object_path in paths_by_oid[oid]:
                    scan_bytes(data, object_path, "git-object", store, object_id=oid)
                    scanned += 1
            proc.kill()
            proc.wait()
            proc.stdout.close()
    finally:
        try:
            os.unlink(input_path)
        except OSError:
            pass
    return scanned


def load_known(path: Path | None) -> list[dict]:
    if not path or not path.exists():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    return data.get("knownFindings", []) if isinstance(data, dict) else []


def occurrence_matches(occ: Occurrence, patterns: list[str]) -> bool:
    occ_path = normalize_path(occ.path)
    for pattern in patterns:
        pattern = normalize_path(pattern)
        if pattern == occ_path:
            return True
        if pattern.endswith("/**") and occ_path.startswith(pattern[:-3].rstrip("/") + "/"):
            return True
        if pattern.startswith("*/") and occ_path.endswith(pattern[1:]):
            return True
    return False


def classify_known(finding: Finding, known: list[dict]) -> str:
    if finding.synthetic_fixture:
        return "false-positive"
    matches = []
    for entry in known:
        if entry.get("sanitizedFingerprintSha256_12") != finding.fingerprint:
            continue
        if entry.get("category") not in {finding.category, "any"}:
            continue
        paths = entry.get("paths", [])
        matched = [occ for occ in finding.occurrences if occurrence_matches(occ, paths)]
        if matched:
            matches.append((entry, matched))
    if not matches:
        return "new"
    matched_occurrences = {id(occ) for _, rows in matches for occ in rows}
    if all(id(occ) in matched_occurrences for occ in finding.occurrences):
        return "known"
    return "new"


def finalize_findings(store: FindingStore, known_path: Path | None = None) -> list[dict]:
    known = load_known(known_path)
    rows = []
    for finding in store.findings.values():
        status = classify_known(finding, known)
        row = finding.as_dict(status)
        if status == "known":
            entry = next((x for x in known if x.get("sanitizedFingerprintSha256_12") == finding.fingerprint), {})
            row["knownFindingId"] = entry.get("findingId")
            row["knownTrackingNote"] = entry.get("trackingNote")
        rows.append(row)
    rows.sort(key=lambda row: (SEVERITY_ORDER.get(row["severity"], 9), row["category"], row["sanitizedFingerprintSha256_12"]))
    return rows


def summarize(rows: list[dict], scanned: int, skipped: list[dict], mode: str) -> dict:
    counts: dict[str, int] = {}
    status_counts: dict[str, int] = {}
    for row in rows:
        counts[row["severity"]] = counts.get(row["severity"], 0) + 1
        status_counts[row["status"]] = status_counts.get(row["status"], 0) + 1
    return {
        "mode": mode,
        "objectsOrFilesScanned": scanned,
        "uniqueFindings": len(rows),
        "severityCounts": counts,
        "statusCounts": status_counts,
        "skippedLargeCount": len(skipped),
        "scanBoundaries": "sanitized output only; no raw matched values; no external credential validation",
    }


def write_report(output: Path | None, summary: dict, rows: list[dict], skipped: list[dict]) -> None:
    report = {"summary": summary, "findings": rows, "skippedLarge": skipped}
    text = json.dumps(report, indent=2) + "\n"
    if output:
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(text, encoding="utf-8")
    else:
        print(text, end="")


def should_fail(rows: list[dict], fail_on: str) -> bool:
    if fail_on == "never":
        return False
    for row in rows:
        if row["severity"] not in ACTIONABLE_SEVERITIES:
            continue
        if fail_on == "any":
            return True
        if fail_on == "new" and row["status"] == "new":
            return True
        if fail_on == "known" and row["status"] in {"new", "known"}:
            return True
    return False
