#!/usr/bin/env python3
"""Phase 44 focused static security analysis.

This is intentionally policy-focused rather than a replacement for a full enterprise
SAST product. It scans first-party backend, web, mobile, shared-library and script
source for secret material and dangerous primitives, then verifies that recognized
sensitive uses are confined to reviewed control-plane files with the expected
isolation guard evidence.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "docs" / "engineering" / "titan" / "phase44-static-analysis.json"

SCAN_ROOTS = [
    ROOT / "artifacts" / "api-server" / "src",
    ROOT / "artifacts" / "web" / "src",
    ROOT / "artifacts" / "mobile",
    ROOT / "lib",
    ROOT / "scripts" / "src",
]
EXCLUDED_PARTS = {"__tests__", "generated", "node_modules", "dist", "static-build"}
SOURCE_SUFFIXES = {".ts", ".tsx", ".mts", ".cts", ".js", ".jsx"}

BROWSER_EVAL_FILES = {
    "artifacts/api-server/src/lib/browser-intelligence/index.ts",
    "artifacts/api-server/src/lib/browser/crawler.ts",
    "artifacts/api-server/src/lib/browser/agent.ts",
}
CHILD_PROCESS_FILES = {
    "artifacts/api-server/src/lib/software-engineering/index.ts",
    "artifacts/api-server/src/lib/software-factory/index.ts",
    "artifacts/api-server/src/lib/software-factory/templates.ts",
    "lib/integrations-openai-ai-server/src/audio/client.ts",
    "artifacts/mobile/scripts/build.js",
}
CONTROLLED_SQL_RAW_FILES = {
    "artifacts/api-server/src/lib/secure-transfers/index.ts",
    "artifacts/api-server/src/lib/sgg-exchange/index.ts",
}
CONTROLLED_HTML_FILES = {
    "artifacts/web/src/components/ui/chart.jsx": "chart CSS variables are constrained by cssIdentifier/cssValue before style interpolation",
    "artifacts/mobile/app/+html.tsx": "fixed static background CSS only; no request/user input is interpolated",
}
DOCUMENTED_TOKEN_STORAGE_FILES = {
    "artifacts/web/src/lib/pocketbaseClient.js",
    "artifacts/mobile/lib/api.ts",
}

SECRET_PATTERNS = [
    re.compile(r"sk-or-v1-[A-Za-z0-9]{20,}"),
    re.compile(r"sk-[A-Za-z0-9]{32,}"),
    re.compile(r"xox[baprs]-[A-Za-z0-9-]{20,}"),
    re.compile(r"ghp_[A-Za-z0-9]{20,}"),
    re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]{80,}?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"),
]


def source_files():
    for root in SCAN_ROOTS:
        for path in root.rglob("*"):
            if not path.is_file() or path.suffix not in SOURCE_SUFFIXES:
                continue
            rel = path.relative_to(ROOT).as_posix()
            if any(part in EXCLUDED_PARTS for part in path.parts):
                continue
            yield path, rel



def code_without_comments_or_strings(text: str) -> str:
    """Mask comments and string contents while preserving offsets/newlines."""
    chars = list(text)
    out = list(text)
    i = 0
    state = "code"
    quote = ""
    while i < len(chars):
        c = chars[i]
        nxt = chars[i + 1] if i + 1 < len(chars) else ""
        if state == "code":
            if c == "/" and nxt == "/":
                state = "line_comment"
                out[i] = out[i + 1] = " "
                i += 2
                continue
            if c == "/" and nxt == "*":
                state = "block_comment"
                out[i] = out[i + 1] = " "
                i += 2
                continue
            if c in {"'", '"', "`"}:
                quote = c
                state = "string"
                out[i] = " "
                i += 1
                continue
            i += 1
            continue
        if state == "line_comment":
            if c == "\n":
                state = "code"
            else:
                out[i] = " "
            i += 1
            continue
        if state == "block_comment":
            if c == "*" and nxt == "/":
                out[i] = out[i + 1] = " "
                i += 2
                state = "code"
                continue
            if c != "\n":
                out[i] = " "
            i += 1
            continue
        if c == "\\":
            out[i] = " "
            if i + 1 < len(chars) and chars[i + 1] != "\n":
                out[i + 1] = " "
            i += 2
            continue
        if c == quote:
            out[i] = " "
            state = "code"
            i += 1
            continue
        if c != "\n":
            out[i] = " "
        i += 1
    return "".join(out)

def line_number(text: str, index: int) -> int:
    return text.count("\n", 0, index) + 1


def main() -> int:
    matches = []
    findings = []
    reviewed = []
    scanned = 0

    for path, rel in source_files():
        scanned += 1
        text = path.read_text(encoding="utf-8", errors="replace")
        for pattern in SECRET_PATTERNS:
            for match in pattern.finditer(text):
                row = {"rule": "hardcoded-secret-material", "file": rel, "line": line_number(text, match.start()), "severity": "critical"}
                matches.append(row)
                findings.append(row)

        masked_code = code_without_comments_or_strings(text)
        for token, rule in (("new Function", "dynamic-function-constructor"), (".eval(", "direct-eval-call")):
            start = 0
            while True:
                idx = masked_code.find(token, start)
                if idx < 0:
                    break
                row = {"rule": rule, "file": rel, "line": line_number(text, idx), "severity": "high"}
                matches.append(row)
                if rel in BROWSER_EVAL_FILES and "evaluate" in text[max(0, idx - 120): idx + 160]:
                    reviewed.append({**row, "resolution": "reviewed fixed Playwright page-evaluation script; webpage/selector input is data, not executable JavaScript source"})
                else:
                    findings.append(row)
                start = idx + len(token)

        child_import = re.search(r"(?:import[^\n]*(?:node:)?child_process|require\(['\"](?:node:)?child_process['\"]\))", text)
        if child_import:
            idx = child_import.start()
            row = {"rule": "child-process-execution", "file": rel, "line": line_number(text, idx), "severity": "high"}
            matches.append(row)
            guards = ["shell: false", "sandboxEnv", "COMMAND_ALLOWLIST", "assertSafeRelativePath", "spawn(\"ffmpeg\"", "process.execPath"]
            present = [guard for guard in guards if guard in text]
            if rel in CHILD_PROCESS_FILES and present:
                reviewed.append({**row, "resolution": f"reviewed controlled execution use with guard evidence: {', '.join(present)}"})
            elif rel.endswith("software-factory/templates.ts"):
                reviewed.append({**row, "resolution": "reviewed generated test fixture source; execution is bounded by the factory test runner"})
            else:
                findings.append(row)

        idx = masked_code.find("sql.raw")
        while idx >= 0:
            row = {"rule": "raw-sql-fragment", "file": rel, "line": line_number(text, idx), "severity": "high"}
            matches.append(row)
            controlled_role_path = rel in CONTROLLED_SQL_RAW_FILES and re.search(r"const role = userId === .*\? \"buyer\" : \"seller\"", text)
            if controlled_role_path:
                reviewed.append({**row, "resolution": "reviewed jsonb path fragment; role is constrained by code to buyer/seller and is not request text"})
            else:
                findings.append(row)
            idx = masked_code.find("sql.raw", idx + 1)

        idx = masked_code.find("dangerouslySetInnerHTML")
        while idx >= 0:
            row = {"rule": "raw-html-injection", "file": rel, "line": line_number(text, idx), "severity": "high"}
            matches.append(row)
            controlled = rel in CONTROLLED_HTML_FILES and (
                ("cssIdentifier" in text and "cssValue" in text) or "responsiveBackground" in text
            )
            if controlled:
                reviewed.append({**row, "resolution": CONTROLLED_HTML_FILES[rel]})
            else:
                findings.append(row)
            idx = masked_code.find("dangerouslySetInnerHTML", idx + 1)

        for token in ("document.cookie", "localStorage.setItem"):
            start = 0
            while True:
                idx = masked_code.find(token, start)
                if idx < 0:
                    break
                line_start = text.rfind("\n", 0, idx) + 1
                line_end = text.find("\n", idx)
                line_text = text[line_start: line_end if line_end >= 0 else len(text)]
                sensitive = rel in DOCUMENTED_TOKEN_STORAGE_FILES or re.search(r"token|auth", line_text, re.I)
                if sensitive:
                    row = {"rule": "sensitive-browser-storage-use", "file": rel, "line": line_number(text, idx), "severity": "medium"}
                    matches.append(row)
                    if rel in DOCUMENTED_TOKEN_STORAGE_FILES and (ROOT / "docs/engineering/titan/phase44-browser-token-storage.md").exists():
                        reviewed.append({**row, "resolution": "documented bearer-token compatibility storage; server-side active/tokenVersion checks and best-effort logout revocation bound the residual risk"})
                    else:
                        findings.append(row)
                start = idx + len(token)

    result = {
        "phase": 44,
        "analysisType": "focused first-party static security analysis across backend, web, mobile, shared libraries and scripts plus TypeScript compiler gate",
        "scannedRoots": [path.relative_to(ROOT).as_posix() for path in SCAN_ROOTS],
        "scannedFiles": scanned,
        "matchedSensitivePatterns": len(matches),
        "reviewedControlledUses": len(reviewed),
        "unresolvedFindings": len(findings),
        "criticalUnresolved": sum(1 for row in findings if row["severity"] == "critical"),
        "highUnresolved": sum(1 for row in findings if row["severity"] == "high"),
        "mediumUnresolved": sum(1 for row in findings if row["severity"] == "medium"),
        "findings": findings,
        "reviewedControlledUseEvidence": reviewed,
        "limitations": [
            "This focused scan does not replace a full enterprise SAST/dataflow product.",
            "Generated API clients, tests, node_modules, static mobile build output and build output are excluded; dependency scanning is recorded separately in phase44-dependency-security.json.",
            "Reviewed controlled uses are not claimed risk-free; they are classified against the implemented sandbox, authorization and input-control evidence.",
        ],
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"scannedFiles": scanned, "unresolvedFindings": len(findings), "reviewedControlledUses": len(reviewed)}, separators=(",", ":")))
    return 1 if findings else 0


if __name__ == "__main__":
    raise SystemExit(main())
