#!/usr/bin/env python3
"""Project TITAN Phase 22 static repository inventory generator.

This is a read-only static inventory tool. It does not prove runtime behavior,
production deployment state, provider readiness, or live financial execution.
It intentionally records counting methods and limitations beside the inventory.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

ROOT = Path(__file__).resolve().parents[2]
API_SRC = ROOT / "artifacts" / "api-server" / "src"
ROUTES = API_SRC / "routes"
LIB = API_SRC / "lib"
DB_SCHEMA = ROOT / "lib" / "db" / "src" / "schema"
DRIZZLE = ROOT / "lib" / "db" / "drizzle"
MANUAL_MIGRATIONS = ROOT / "lib" / "db" / "manual-migrations"
WEB_SRC = ROOT / "artifacts" / "web" / "src"
MOBILE = ROOT / "artifacts" / "mobile"
DESKTOP = ROOT / "artifacts" / "desktop"
LAUNCH = ROOT / "docs" / "engineering" / "launch-program"

SOURCE_EXTENSIONS = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".rs"}
ROUTE_METHODS = ("get", "post", "put", "patch", "delete", "all", "use")
SECRET_WORDS = ("KEY", "SECRET", "TOKEN", "PASSWORD", "PRIVATE", "CREDENTIAL")


def rel(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


def read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return ""


def source_files(base: Path) -> list[Path]:
    if not base.exists():
        return []
    excluded_dirs = {"node_modules", "dist", ".expo", ".git", "build", "coverage"}
    rows: list[Path] = []
    for current, dirs, files in os.walk(base):
        dirs[:] = [name for name in dirs if name not in excluded_dirs]
        for name in files:
            path = Path(current) / name
            if path.suffix in SOURCE_EXTENSIONS:
                rows.append(path)
    return sorted(rows)


def line_number(text: str, index: int) -> int:
    return text.count("\n", 0, index) + 1


def comment_spans(text: str) -> list[tuple[int, int]]:
    spans: list[tuple[int, int]] = []
    quote: str | None = None
    index = 0
    while index < len(text):
        char = text[index]
        if quote:
            if char == "\\":
                index += 2
                continue
            if char == quote:
                quote = None
            index += 1
            continue
        if text.startswith("//", index):
            end = text.find("\n", index + 2)
            end = len(text) if end == -1 else end
            spans.append((index, end))
            index = end
            continue
        if text.startswith("/*", index):
            end = text.find("*/", index + 2)
            end = len(text) if end == -1 else end + 2
            spans.append((index, end))
            index = end
            continue
        if char in {"'", '"', "`"}:
            quote = char
        index += 1
    return spans


def in_spans(position: int, spans: list[tuple[int, int]]) -> bool:
    return any(start <= position < end for start, end in spans)


def git(args: list[str], timeout: int = 10) -> str:
    try:
        proc = subprocess.run(
            ["git", *args],
            cwd=ROOT,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return f"ERROR: {exc}"
    if proc.returncode != 0:
        return f"ERROR: {proc.stderr.strip()}"
    return proc.stdout.strip()


def git_lines(args: list[str]) -> list[str]:
    out = git(args)
    if out.startswith("ERROR:") or not out:
        return []
    return out.splitlines()


def unique_sorted(values: Iterable[str]) -> list[str]:
    return sorted(set(values))


def scan_routes() -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for path in sorted(ROUTES.glob("*.ts")):
        text = read(path)
        router_names = {"router"}
        router_names.update(re.findall(r"\b(?:const|let|var)\s+(\w*Router)\s*=", text))
        router_names.update(re.findall(r"\b(?:const|let|var)\s+(\w+)\s*=\s*(?:Router\s*\(|express\.Router\s*\()", text))
        if not router_names:
            continue
        router_pattern = re.compile(
            r"\b(?P<receiver>" + "|".join(re.escape(name) for name in sorted(router_names, key=len, reverse=True)) +
            r")\.(?P<method>get|post|put|patch|delete|all|use)\s*\(\s*[\"'`](?P<path>[^\"'`]+)[\"'`]"
        )
        file_auth = {
            "requireAuthActive": "requireAuthActive" in text,
            "requireAuth": bool(re.search(r"\brequireAuth\b", text)),
            "adminGuard": "requireAdmin" in text or "requireAdminActive" in text or "admin" in path.name,
            "rateLimit": "rateLimit" in text,
        }
        for match in router_pattern.finditer(text):
            rows.append({
                "method": match.group("method").upper(),
                "path": match.group("path"),
                "receiver": match.group("receiver"),
                "file": rel(path),
                "line": line_number(text, match.start()),
                "fileAuthMarkers": file_auth,
                "resolution": "literal router path; mount prefix and nested routers must be applied separately",
            })
    return rows


def scan_db_schema() -> tuple[list[dict[str, Any]], list[str]]:
    rows: list[dict[str, Any]] = []
    duplicates: list[str] = []
    seen: dict[str, str] = {}
    for path in sorted(DB_SCHEMA.glob("*.ts")):
        text = read(path)
        tables = []
        for match in re.finditer(r"pgTable\(\s*[\"']([^\"']+)[\"']", text):
            name = match.group(1)
            if name in seen:
                duplicates.append(f"{name}: {seen[name]} and {rel(path)}")
            seen.setdefault(name, rel(path))
            tables.append({"name": name, "line": line_number(text, match.start())})
        exports = re.findall(r"export\s+(?:const|type|interface)\s+(\w+)", text)
        rows.append({"file": rel(path), "tables": tables, "exports": sorted(exports)})
    return rows, duplicates


def scan_ash_tools() -> list[dict[str, Any]]:
    path = LIB / "ash-agent" / "tools.ts"
    text = read(path)
    tools: list[dict[str, Any]] = []
    for match in re.finditer(r"\bname:\s*[\"']([a-z][a-z0-9_]*)[\"']", text):
        name = match.group(1)
        line = line_number(text, match.start())
        # The tool registry uses lower snake_case names. This filter prevents
        # incidental object keys elsewhere in the file from being counted.
        if "_" in name or name in {"navigate", "image", "file", "launch", "research", "remember"}:
            tools.append({"name": name, "file": rel(path), "line": line})
    dedup: dict[str, dict[str, Any]] = {}
    for tool in tools:
        dedup[tool["name"]] = tool
    return [dedup[name] for name in sorted(dedup)]


def scan_model_invocations() -> dict[str, Any]:
    api_files = source_files(API_SRC)
    invocation_patterns = {
        "complete": re.compile(r"\bcomplete\s*\("),
        "streamCompletion": re.compile(r"\bstreamCompletion\s*\("),
        "transcribeAudio": re.compile(r"\btranscribeAudio\s*\("),
        "synthesizeSpeech": re.compile(r"\bsynthesizeSpeech\s*\("),
        "generateImage": re.compile(r"\bgenerateImage\s*\("),
    }
    invocations: list[dict[str, Any]] = []
    imports: dict[str, list[str]] = defaultdict(list)
    direct_indicators: list[dict[str, Any]] = []
    indicator_patterns = [
        "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GROQ_API_KEY",
        "PERPLEXITY_API_KEY", "ELEVENLABS_API_KEY", "api.openai.com", "api.anthropic.com",
        "generativelanguage.googleapis.com", "api.elevenlabs.io",
    ]
    for path in api_files:
        text = read(path)
        if "openrouter" in text.lower():
            imports[str(rel(path))].append("mentions_openrouter")
        for kind, pattern in invocation_patterns.items():
            for match in pattern.finditer(text):
                invocations.append({
                    "kind": kind,
                    "file": rel(path),
                    "line": line_number(text, match.start()),
                    "note": "static call-like token; inspect import/context before treating as model invocation",
                })
        for indicator in indicator_patterns:
            start = 0
            while True:
                idx = text.find(indicator, start)
                if idx < 0:
                    break
                direct_indicators.append({
                    "indicator": indicator,
                    "file": rel(path),
                    "line": line_number(text, idx),
                    "classification": "provider credential/catalog/reference or endpoint indicator; not proof of direct model inference",
                })
                start = idx + len(indicator)
    central_files = [
        "artifacts/api-server/src/lib/openrouter.ts",
        "artifacts/api-server/src/lib/openrouter-media.ts",
        "artifacts/api-server/src/lib/models.ts",
    ]
    return {
        "centralGatewayFiles": [p for p in central_files if (ROOT / p).exists()],
        "filesMentioningOpenRouter": len(imports),
        "staticCallLikeTokens": invocations,
        "providerExceptionAndReferenceIndicators": direct_indicators,
        "limitations": [
            "Static scanning cannot distinguish a definition, import, comment, prompt string, credential catalog entry, or real invocation.",
            "Model IDs containing provider names may still be routed through OpenRouter.",
            "A complete invocation inventory requires import-graph and runtime-trace validation in a later phase.",
        ],
    }


def scan_integrations() -> dict[str, Any]:
    registry_path = LIB / "connectors" / "registry.ts"
    registry_text = read(registry_path)
    registry_match = re.search(r"const\s+REGISTRY:\s*Record<[^>]+>\s*=\s*\{(.*?)\n\};", registry_text, re.S)
    connector_ids: list[str] = []
    if registry_match:
        connector_ids = re.findall(r"^\s*([a-z][a-z0-9_]*)\s*:\s*\w+Connector", registry_match.group(1), re.M)

    catalog_path = LIB / "connectors" / "catalog-map.ts"
    catalog_text = read(catalog_path)
    catalog_match = re.search(r"CATALOG_CONNECTOR_MAP[^=]*=\s*\{(.*?)\n\};", catalog_text, re.S)
    credential_map: dict[str, str] = {}
    if catalog_match:
        for key, connector in re.findall(r"^\s*([A-Z0-9_]+):\s*\{\s*connectorId:\s*[\"']([^\"']+)[\"']", catalog_match.group(1), re.M):
            credential_map[key] = connector
    functional_match = re.search(r"PLATFORM_FUNCTIONAL_KEYS[^=]*=\s*\{(.*?)\n\};", catalog_text, re.S)
    platform_keys: dict[str, list[str]] = {}
    if functional_match:
        for key, actions in re.findall(r"^\s*([A-Z0-9_]+):\s*\{\s*actions:\s*\[([^\]]*)\]", functional_match.group(1), re.M):
            platform_keys[key] = re.findall(r"[\"']([^\"']+)[\"']", actions)

    revenue_path = LIB / "revenue" / "registry.ts"
    revenue_text = read(revenue_path)
    revenue_match = re.search(r"const\s+PROVIDERS[^=]*=\s*\{(.*?)\n\};", revenue_text, re.S)
    revenue_providers = re.findall(r"^\s*(\w+):\s*new\s+\w+", revenue_match.group(1), re.M) if revenue_match else []

    social_path = LIB / "social-oauth.ts"
    social_text = read(social_path)
    social_providers = re.findall(r"^  (\w+):\s*\{", social_text, re.M)

    return {
        "connectorAdapters": sorted(connector_ids),
        "credentialCatalogMap": dict(sorted(credential_map.items())),
        "platformFunctionalCredentialKeys": dict(sorted(platform_keys.items())),
        "revenueProviders": sorted(set(revenue_providers)),
        "socialOauthProviders": sorted(set(social_providers)),
        "catalogVsExecutionWarning": "Catalog/seed entries are not executable connectors; executable status must come from adapter registration, credential readiness and successful tests.",
    }


def scan_browser_capabilities() -> dict[str, Any]:
    path = LIB / "browser" / "agent.ts"
    text = read(path)
    prompt_actions = unique_sorted(re.findall(r"\{\"action\":\"([a-z_]+)\"", text))
    implemented_cases = unique_sorted(re.findall(r"case\s+[\"']([a-z_]+)[\"']\s*:", text))
    route_text = read(ROUTES / "browser-agent.ts")
    return {
        "implementationFiles": [rel(p) for p in sorted((LIB / "browser").glob("*.ts"))] if (LIB / "browser").exists() else [],
        "routeFiles": ["artifacts/api-server/src/routes/browser-agent.ts"] if (ROUTES / "browser-agent.ts").exists() else [],
        "promptedActions": prompt_actions,
        "implementedActionCases": implemented_cases,
        "maxSteps": int(re.search(r"MAX_STEPS\s*=\s*(\d+)", text).group(1)) if re.search(r"MAX_STEPS\s*=\s*(\d+)", text) else None,
        "businessIdAccepted": "businessId" in route_text,
        "limitations": [
            "Current browser agent is an authorized backend browser automation foundation, not proof of unrestricted desktop control.",
            "Provider CAPTCHA, authentication, MFA and anti-bot restrictions remain external boundaries.",
        ],
    }


def scan_device_capabilities() -> dict[str, Any]:
    lifecycle_path = LIB / "device-lifecycle" / "index.ts"
    lifecycle = read(lifecycle_path)
    control_path = LIB / "device-control" / "index.ts"
    control = read(control_path)

    def const_array(source: str, name: str) -> list[str]:
        match = re.search(rf"export\s+const\s+{name}\s*=\s*\[(.*?)\]\s*as\s*const", source, re.S)
        return re.findall(r"[\"']([^\"']+)[\"']", match.group(1)) if match else []

    scopes = const_array(lifecycle, "DEVICE_SCOPES")
    surfaces = const_array(lifecycle, "DEVICE_SURFACES")
    actions = const_array(control, "DEVICE_CONTROL_ACTIONS")
    default_match = re.search(r"DEFAULT_DEVICE_SCOPES\s*=\s*\[(.*?)\]", lifecycle, re.S)
    default_scopes = re.findall(r"[\"']([^\"']+)[\"']", default_match.group(1)) if default_match else []
    return {
        "surfaces": surfaces,
        "scopes": scopes,
        "defaultScopes": default_scopes,
        "desktopControlActions": actions,
        "controlQueueTtlHours": 24 if "24 * 60 * 60 * 1000" in control else None,
        "implementedBoundary": {
            "system_info": "implemented reference action",
            "open_url": "implemented with https and loopback-http validation",
            "show_notification": "implemented reference action",
            "shell_commands": "not implemented",
            "file_access": "not implemented",
            "credential_access": "not implemented",
            "screen_capture": "not implemented",
            "mouse_control": "not implemented",
            "keyboard_control": "not implemented",
        },
        "limitations": [
            "The desktop agent is a reference implementation, not a signed production computer-use client.",
            "Static contracts do not prove physical device validation or OS-level permission availability.",
        ],
    }


def scan_permissions(routes: list[dict[str, Any]]) -> dict[str, Any]:
    api_files = source_files(API_SRC)
    auth_counts: Counter[str] = Counter()
    auth_files: dict[str, list[str]] = defaultdict(list)
    for path in api_files:
        text = read(path)
        for marker in ["requireAuthActive", "requireAuth", "requireAdmin", "createPendingApproval", "ownedBusinessIds", "deviceScopes"]:
            if re.search(rf"\b{re.escape(marker)}\b", text):
                auth_counts[marker] += 1
                auth_files[marker].append(rel(path))
    route_auth_counts = Counter()
    for row in routes:
        markers = row["fileAuthMarkers"]
        if markers["requireAuthActive"]:
            route_auth_counts["route_literals_in_files_using_requireAuthActive"] += 1
        if markers["requireAuth"]:
            route_auth_counts["route_literals_in_files_using_legacy_requireAuth"] += 1
        if markers["rateLimit"]:
            route_auth_counts["route_literals_in_files_using_rateLimit"] += 1
    return {
        "authMarkerFileCounts": dict(sorted(auth_counts.items())),
        "routeLiteralAuthMarkerCounts": dict(route_auth_counts),
        "authMarkerFiles": {k: sorted(v) for k, v in sorted(auth_files.items())},
        "notes": [
            "File-level auth markers do not prove every endpoint is correctly protected; route-by-route authorization verification remains a later security phase.",
            "Presence of legacy requireAuth in a file is not proof of an active defect; inspect handler usage before changing it.",
        ],
    }


def scan_background_jobs() -> dict[str, Any]:
    path = LIB / "runtime" / "jobs.ts"
    text = read(path)
    union_match = re.search(r"export\s+type\s+JobType\s*=\s*(.*?);", text, re.S)
    job_types = re.findall(r"[\"']([a-z_]+)[\"']", union_match.group(1)) if union_match else []
    worker_text = read(LIB / "runtime" / "worker.ts")
    return {
        "runtimeJobTypes": sorted(set(job_types)),
        "runtimeFiles": [rel(p) for p in sorted((LIB / "runtime").glob("*.ts"))] if (LIB / "runtime").exists() else [],
        "workerMarkers": {
            "claimNextJob": "claimNextJob" in worker_text,
            "resetOrphanedJobs": "resetOrphanedJobs" in worker_text,
            "retryBackoff": "retry" in worker_text.lower() and "backoff" in worker_text.lower(),
            "watchdogOrHungRecovery": "hung" in worker_text.lower() or "watchdog" in worker_text.lower(),
        },
        "limitations": [
            "Single-database claiming and orphan recovery do not by themselves prove multi-worker distributed coordination.",
            "No capacity or throughput claim is made by this inventory.",
        ],
    }


def scan_frontend_contracts() -> dict[str, Any]:
    app_path = WEB_SRC / "App.jsx"
    app_text = read(app_path)
    routes = unique_sorted(re.findall(r"<Route\s+[^>]*path=[\"']([^\"']+)[\"']", app_text))
    endpoint_pattern = re.compile(r"([\"'`])(/api/[^\s\"'`]+)\1")
    endpoint_rows: dict[str, set[str]] = defaultdict(set)
    for path in source_files(WEB_SRC):
        text = read(path)
        comments = comment_spans(text)
        for match in endpoint_pattern.finditer(text):
            if not in_spans(match.start(), comments):
                endpoint_rows[match.group(2)].add(rel(path))
    endpoints = [
        {"path": endpoint, "referencedBy": sorted(files)}
        for endpoint, files in sorted(endpoint_rows.items())
    ]
    page_files = sorted(rel(p) for p in (WEB_SRC / "pages").glob("*.jsx")) if (WEB_SRC / "pages").exists() else []
    component_files = sorted(rel(p) for p in source_files(WEB_SRC / "components")) if (WEB_SRC / "components").exists() else []
    return {
        "appFile": rel(app_path) if app_path.exists() else None,
        "declaredReactRoutes": routes,
        "pageFiles": page_files,
        "componentFiles": component_files,
        "apiPathLiterals": endpoints,
        "limitations": [
            "API literals include dynamic templates and may not correspond one-to-one with backend routes.",
            "This is a contract surface inventory, not a frontend/backend parity acceptance matrix.",
        ],
    }


def scan_openapi_contract() -> dict[str, Any]:
    path = ROOT / "lib" / "api-spec" / "openapi.yaml"
    text = read(path)
    if not path.exists() or "\npaths:\n" not in text:
        return {"file": rel(path) if path.exists() else None, "pathEntries": [], "operations": 0, "status": "missing"}
    section = text.split("\npaths:\n", 1)[1].split("\ncomponents:", 1)[0]
    paths = re.findall(r"^  (/[^:]+):", section, re.M)
    operations = len(re.findall(r"^    (get|post|put|patch|delete):", section, re.M))
    return {
        "file": rel(path),
        "pathEntries": paths,
        "pathEntryCount": len(paths),
        "operations": operations,
        "status": "present",
        "limitations": ["OpenAPI coverage must be compared with mounted runtime routes in Phase 43; route-file count alone is not endpoint coverage."],
    }


def scan_tests() -> dict[str, Any]:
    api_tests = sorted((API_SRC / "__tests__").glob("*.test.ts")) if (API_SRC / "__tests__").exists() else []
    rows = []
    for path in api_tests:
        text = read(path)
        rows.append({
            "file": rel(path),
            "testCases": len(re.findall(r"\b(?:it|test)\s*\(", text)),
            "describeBlocks": len(re.findall(r"\bdescribe\s*\(", text)),
            "skips": len(re.findall(r"\b(?:it|test|describe)\.skip\s*\(", text)),
        })
    return {
        "apiTestFiles": rows,
        "counts": {
            "files": len(rows),
            "testCases": sum(row["testCases"] for row in rows),
            "describeBlocks": sum(row["describeBlocks"] for row in rows),
            "skips": sum(row["skips"] for row in rows),
        },
    }


def scan_env_and_flags() -> dict[str, Any]:
    roots = [API_SRC, WEB_SRC, MOBILE, DESKTOP, ROOT / "scripts" / "src"]
    rows: dict[str, dict[str, Any]] = {}
    env_patterns = [
        re.compile(r"process\.env\.([A-Z][A-Z0-9_]*)"),
        re.compile(r"process\.env\[[\"']([A-Z][A-Z0-9_]*)[\"']\]"),
        re.compile(r"import\.meta\.env\.([A-Z][A-Z0-9_]*)"),
    ]
    for base in roots:
        for path in source_files(base):
            text = read(path)
            for pattern in env_patterns:
                for match in pattern.finditer(text):
                    name = match.group(1)
                    row = rows.setdefault(name, {"name": name, "uses": [], "secretLike": any(word in name for word in SECRET_WORDS)})
                    row["uses"].append({"file": rel(path), "line": line_number(text, match.start())})
    for row in rows.values():
        row["useCount"] = len(row["uses"])
        row["uses"] = sorted(row["uses"], key=lambda item: (item["file"], item["line"]))[:50]
    return {
        "environmentVariables": [rows[key] for key in sorted(rows)],
        "limitations": [
            "Names only are inventoried; no secret values are read or emitted.",
            "Not every environment variable is a feature flag; later phases must classify configuration versus rollout flags.",
        ],
    }


def scan_pending_branches() -> list[dict[str, Any]]:
    branches = [
        "origin/devin/1797130226-income-plan-retry",
        "origin/devin/1796171000-unified-backend-program",
    ]
    rows = []
    for branch in branches:
        exists = bool(git_lines(["rev-parse", "--verify", branch]))
        row: dict[str, Any] = {"branch": branch.replace("origin/", ""), "localRemoteRefPresent": exists}
        if exists:
            row["head"] = git(["rev-parse", branch])
            row["mergeBase"] = git(["merge-base", "origin/main", branch])
            row["diffStat"] = git(["--no-pager", "diff", "--stat", f"origin/main...{branch}"], timeout=20)
            row["changedFiles"] = git_lines(["--no-pager", "diff", "--name-status", f"origin/main...{branch}"])
        rows.append(row)
    return rows


def scan_phase21_remaining() -> dict[str, Any]:
    path = LAUNCH / "phase21-validation.json"
    if not path.exists():
        return {"source": None, "remainingExternalBoundaries": [], "ownerActionsRequired": [], "note": "phase21-validation.json missing"}
    try:
        data = json.loads(read(path))
    except json.JSONDecodeError as exc:
        return {"source": rel(path), "error": str(exc)}
    return {
        "source": rel(path),
        "implementationStatus": data.get("implementation_status") or data.get("status"),
        "remainingExternalBoundaries": data.get("remaining_external_boundaries", []),
        "ownerActionsRequired": data.get("owner_actions_required", []),
        "knownCriticalDefects": data.get("known_critical_defects", []),
    }


def repository_state() -> dict[str, Any]:
    tracked = git_lines(["ls-files"])
    remote_lines = git_lines(["ls-remote", "--heads", "origin"])
    remote_heads = {}
    for line in remote_lines:
        parts = line.split()
        if len(parts) == 2 and parts[1].startswith("refs/heads/"):
            remote_heads[parts[1].removeprefix("refs/heads/")] = parts[0]
    return {
        "branch": git(["branch", "--show-current"]),
        "head": git(["rev-parse", "HEAD"]),
        "originMain": git(["rev-parse", "origin/main"]),
        "shallow": git(["rev-parse", "--is-shallow-repository"]),
        "statusShort": git_lines(["status", "--short", "--branch"]),
        "trackedFiles": len(tracked),
        "remoteHeadsCount": len(remote_heads),
        "remoteDevinHeadsCount": sum(1 for name in remote_heads if name.startswith("devin/")),
        "remoteHeads": dict(sorted(remote_heads.items())),
        "note": "remote heads are read-only git ls-remote results; inaccessible remotes produce an empty map rather than a guessed count",
    }


def domain_inventory() -> list[dict[str, Any]]:
    rows = []
    if not LIB.exists():
        return rows
    for entry in sorted(LIB.iterdir(), key=lambda p: p.name):
        if entry.name.startswith("."):
            continue
        if entry.is_dir():
            files = source_files(entry)
            rows.append({
                "domain": entry.name,
                "kind": "directory",
                "path": rel(entry),
                "sourceFiles": len(files),
                "entryFiles": [rel(p) for p in files[:8]],
            })
        elif entry.suffix in SOURCE_EXTENSIONS:
            rows.append({"domain": entry.stem, "kind": "module", "path": rel(entry), "sourceFiles": 1, "entryFiles": [rel(entry)]})
    return rows


def build_inventory() -> dict[str, Any]:
    routes = scan_routes()
    schemas, duplicate_tables = scan_db_schema()
    ash_tools = scan_ash_tools()
    integrations = scan_integrations()
    frontend = scan_frontend_contracts()
    tests = scan_tests()
    migrations = sorted(p.name for p in DRIZZLE.glob("*.sql")) if DRIZZLE.exists() else []
    manual_migrations = sorted(p.name for p in MANUAL_MIGRATIONS.glob("*.sql")) if MANUAL_MIGRATIONS.exists() else []
    table_names = [table["name"] for schema in schemas for table in schema["tables"]]
    api_ts = source_files(API_SRC)
    web_files = source_files(WEB_SRC)
    mobile_files_all = source_files(MOBILE)
    mobile_generated_bundle_files = [p for p in mobile_files_all if "static-build" in p.parts]
    mobile_files = [p for p in mobile_files_all if p not in mobile_generated_bundle_files]
    desktop_files = source_files(DESKTOP)
    route_files = sorted(ROUTES.glob("*.ts")) if ROUTES.exists() else []

    inventory = {
        "schemaVersion": 1,
        "generatedAtUtc": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "generatedBy": "scripts/audit/phase22_inventory.py",
        "classification": "IMPLEMENTED BUT UNVERIFIED static baseline inventory; runtime verification recorded separately",
        "repository": repository_state(),
        "countingMethod": {
            "routes": "literal method matches on variables initialized as Express routers in artifacts/api-server/src/routes/*.ts; not a public endpoint count",
            "tables": "pgTable(\"name\") declarations in lib/db/src/schema/*.ts; duplicate declarations are reported separately",
            "frontendApiPaths": "literal strings beginning /api/ in web source",
            "modelInvocations": "call-like tokens and provider indicators; requires import-graph/runtime validation before use as a compliance proof",
        },
        "summary": {
            "apiTypeScriptFiles": len(api_ts),
            "backendRouteFiles": len(route_files),
            "backendLibInventoryEntries": len(domain_inventory()),
            "backendLibSubsystemDirectories": len([row for row in domain_inventory() if row["kind"] == "directory"]),
            "backendLibTopLevelModules": len([row for row in domain_inventory() if row["kind"] == "module"]),
            "apiRouteLiterals": len(routes),
            "apiRouteReceiverCounts": dict(sorted(Counter(r["receiver"] for r in routes).items())),
            "uniqueApiMethodPathFileLiterals": len({(r["method"], r["path"], r["file"]) for r in routes}),
            "schemaFiles": len(schemas),
            "declaredTableDefinitions": len(table_names),
            "uniqueDeclaredTableNames": len(set(table_names)),
            "duplicateDeclaredTableNames": len(table_names) - len(set(table_names)),
            "canonicalMigrationFiles": len(migrations),
            "manualMigrationFiles": len(manual_migrations),
            "ashNativeTools": len(ash_tools),
            "connectorAdapters": len(integrations["connectorAdapters"]),
            "credentialCatalogKeysMappedToConnectors": len(integrations["credentialCatalogMap"]),
            "webSourceFiles": len(web_files),
            "webPageFiles": len(frontend["pageFiles"]),
            "webComponentFiles": len(frontend["componentFiles"]),
            "mobileSourceFiles": len(mobile_files),
            "mobileGeneratedBundleFilesExcluded": len(mobile_generated_bundle_files),
            "desktopSourceFiles": len(desktop_files),
            "apiTestFiles": tests["counts"]["files"],
            "apiTestCases": tests["counts"]["testCases"],
            "openApiPathEntries": scan_openapi_contract().get("pathEntryCount", 0),
            "declaredReactRoutes": len(frontend["declaredReactRoutes"]),
            "frontendApiPathLiterals": len(frontend["apiPathLiterals"]),
        },
        "backendDomains": domain_inventory(),
        "apiRoutes": routes,
        "databaseSchemas": schemas,
        "duplicateDeclaredTableNames": duplicate_tables,
        "migrations": {
            "canonicalDrizzle": migrations,
            "manualSql": manual_migrations,
            "journalTableExpected": "drizzle.__drizzle_migrations",
            "productionJournalCount": "UNABLE TO VERIFY from static repository inventory",
        },
        "ashTools": ash_tools,
        "modelInvocations": scan_model_invocations(),
        "externalIntegrations": integrations,
        "browserCapabilities": scan_browser_capabilities(),
        "deviceCapabilities": scan_device_capabilities(),
        "permissions": scan_permissions(routes),
        "backgroundJobs": scan_background_jobs(),
        "frontendContracts": frontend,
        "openApiContract": scan_openapi_contract(),
        "tests": tests,
        "featureFlagsAndEnvironment": scan_env_and_flags(),
        "phase21Remaining": scan_phase21_remaining(),
        "pendingBranchReviews": scan_pending_branches(),
        "knownStaticInventoryLimitations": [
            "This generator does not contact Replit, production, live providers, external databases, or GitHub APIs.",
            "Static route extraction is not a substitute for runtime router mounting or authorization analysis.",
            "Static provider key references are not proof of direct provider model inference.",
            "Operational classifications must remain separate until execution evidence exists.",
        ],
    }
    return inventory


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, help="Write inventory JSON to this path")
    parser.add_argument("--check", action="store_true", help="Validate inventory structure and print summary")
    args = parser.parse_args()

    inventory = build_inventory()
    payload = json.dumps(inventory, indent=2, sort_keys=True) + "\n"
    if args.output:
        output = args.output if args.output.is_absolute() else ROOT / args.output
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(payload, encoding="utf-8", newline="\n")

    summary = inventory["summary"]
    print(json.dumps({
        "head": inventory["repository"]["head"],
        "branch": inventory["repository"]["branch"],
        "apiTypeScriptFiles": summary["apiTypeScriptFiles"],
        "routeFiles": summary["backendRouteFiles"],
        "routeLiterals": summary["apiRouteLiterals"],
        "schemaFiles": summary["schemaFiles"],
        "uniqueDeclaredTableNames": summary["uniqueDeclaredTableNames"],
        "canonicalMigrationFiles": summary["canonicalMigrationFiles"],
        "ashNativeTools": summary["ashNativeTools"],
        "connectorAdapters": summary["connectorAdapters"],
        "webPageFiles": summary["webPageFiles"],
        "apiTestFiles": summary["apiTestFiles"],
    }, indent=2, sort_keys=True))

    if args.check:
        required = ["backendDomains", "apiRoutes", "databaseSchemas", "ashTools", "modelInvocations", "externalIntegrations", "browserCapabilities", "deviceCapabilities", "permissions", "backgroundJobs", "frontendContracts", "tests", "featureFlagsAndEnvironment", "phase21Remaining"]
        missing = [key for key in required if key not in inventory]
        if missing:
            print(f"missing inventory sections: {missing}", file=sys.stderr)
            return 1
        if summary["ashNativeTools"] != 42:
            print(f"unexpected ASH tool count: {summary['ashNativeTools']}", file=sys.stderr)
            return 1
        if summary["connectorAdapters"] != 25:
            print(f"unexpected connector adapter count: {summary['connectorAdapters']}", file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
