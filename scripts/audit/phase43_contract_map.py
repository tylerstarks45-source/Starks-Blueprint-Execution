#!/usr/bin/env python3
"""Generate Project TITAN Phase 43 frontend/backend/ASH contract mapping.

The generator is intentionally static and evidence-preserving: it resolves the
runtime router mounts, records inference confidence beside every contract, and
extends OpenAPI with generated baseline operations without replacing the more
precise hand-written operations already present.
"""

from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
ROUTES = ROOT / "artifacts" / "api-server" / "src" / "routes"
TESTS = ROOT / "artifacts" / "api-server" / "src" / "__tests__"
TITAN = ROOT / "docs" / "engineering" / "titan"
OPENAPI = ROOT / "lib" / "api-spec" / "openapi.yaml"
METHODS = {"get", "post", "put", "patch", "delete"}
HTTP_METHODS = {"GET", "POST", "PUT", "PATCH", "DELETE"}

REQUIRED_PAGES = [
    "Main Dashboard",
    "Empire",
    "Individual Business Workspace",
    "Builder",
    "Universal Connections Hub",
    "ASH Device Control Center",
    "ASH Browser Intelligence",
    "Business Operations",
    "Financial Missions",
    "ASH Intelligence",
    "SGG Exchange",
    "Owner Administration",
]

PUBLIC_SHELL_CAPABILITIES = {"auth", "contact", "health", "public_pages"}

PAGE_OVERRIDES = {
    "ab_tests": "Business Operations",
    "acquisition_lifecycle": "Business Operations",
    "adapter_framework": "ASH Intelligence",
    "admin": "Owner Administration",
    "admin_ai": "Owner Administration",
    "affiliate_links": "Financial Missions",
    "analytics": "Business Operations",
    "approvals": "Owner Administration",
    "ash_control": "ASH Intelligence",
    "auth": "Main Dashboard",
    "authority_resolution": "ASH Intelligence",
    "blueprint_categories": "SGG Exchange",
    "blueprints": "SGG Exchange",
    "build_engine": "Builder",
    "build_outputs": "Builder",
    "build_progress": "Builder",
    "build_sessions": "Builder",
    "builder_backend": "Builder",
    "businesses": "Individual Business Workspace",
    "capabilities": "ASH Intelligence",
    "certification": "Owner Administration",
    "chat_sessions": "ASH Intelligence",
    "clients": "Business Operations",
    "connectors": "Universal Connections Hub",
    "continuous_intelligence": "ASH Intelligence",
    "compute_credits": "Financial Missions",
    "compute_nexus_frontend": "Main Dashboard",
    "compute_nexus_owner": "Owner Administration",
    "compute_nexus_recovery": "ASH Device Control Center",
    "compute_nexus_optimization": "ASH Device Control Center",
    "compute_nexus_security": "ASH Device Control Center",
    "compute_nexus_sessions": "ASH Device Control Center",
    "compute_viewport": "ASH Device Control Center",
    "creator_payouts": "Financial Missions",
    "credits": "Financial Missions",
    "dashboard": "Main Dashboard",
    "developer": "Owner Administration",
    "digital_operating_layer": "Business Operations",
    "domains": "Business Operations",
    "execution_orchestration": "ASH Intelligence",
    "execution_risk": "ASH Intelligence",
    "execution_simulation": "ASH Intelligence",
    "executive_judgment": "ASH Intelligence",
    "executive_reflection": "ASH Intelligence",
    "executive_strategy": "ASH Intelligence",
    "global_technology": "ASH Intelligence",
    "landing_pages": "Business Operations",
    "launch": "Owner Administration",
    "logs": "Owner Administration",
    "media_blobs": "Business Operations",
    "monitoring": "Individual Business Workspace",
    "media_gen": "Business Operations",
    "notifications": "Main Dashboard",
    "openrouter": "Owner Administration",
    "publishing": "Business Operations",
    "referrals": "Business Operations",
    "research": "ASH Intelligence",
    "scheduled_tasks": "Business Operations",
    "skills": "ASH Intelligence",
    "subscriptions": "Financial Missions",
    "system_instances": "Individual Business Workspace",
    "systems_dynamics": "ASH Intelligence",
    "technology_evolution": "ASH Intelligence",
    "technology_relationships": "ASH Intelligence",
    "tool_categories": "SGG Exchange",
    "tools": "SGG Exchange",
    "tradeoff_intelligence": "ASH Intelligence",
    "unified_application_framework": "Builder",
    "unified_asset": "Individual Business Workspace",
    "unified_orchestration": "ASH Intelligence",
    "unified_platform": "Builder",
    "unified_visual_component_framework": "Builder",
    "unified_workspace": "Individual Business Workspace",
    "universal_execution": "ASH Intelligence",
    "user_affiliate_links": "Financial Missions",
    "user_credentials": "Universal Connections Hub",
    "user_tool_selections": "Universal Connections Hub",
    "users": "Owner Administration",
    "visualization_contracts": "Main Dashboard",
    "webhooks": "Owner Administration",
    "white_label": "Owner Administration",
}


def rel(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="ignore")


def humanize(value: str) -> str:
    words = re.sub(r"([a-z])([A-Z])", r"\1 \2", value.replace("-", " ").replace("_", " "))
    return " ".join(word.capitalize() for word in words.split())


def camel(words: list[str]) -> str:
    return "".join((lambda clean: clean[:1].upper() + clean[1:])(re.sub(r"[^A-Za-z0-9]", "", word)) for word in words if word)


def operation_id(method: str, path: str, used: set[str]) -> str:
    parts = [part for part in re.split(r"[/{}_-]+", path) if part]
    base = method.lower() + camel(parts) + "Contract"
    if not base or not base[0].isalpha():
        base = "contract" + base
    candidate = base
    index = 2
    while candidate in used:
        candidate = f"{base}{index}"
        index += 1
    used.add(candidate)
    return candidate


def join_path(prefix: str, path: str) -> str:
    if not prefix:
        joined = path or "/"
    elif not path or path == "/":
        joined = prefix
    else:
        joined = prefix.rstrip("/") + "/" + path.lstrip("/")
    return (joined.rstrip("/") or "/") if joined != "/" else "/"


def openapi_path(path: str) -> str:
    return re.sub(r":([A-Za-z_]\w*)", r"{\1}", path)


def line_number(text: str, index: int) -> int:
    return text.count("\n", 0, index) + 1


def parse_index_mounts() -> dict[str, str]:
    index = read(ROUTES / "index.ts")
    imports: dict[str, str] = {}
    import_pattern = re.compile(
        r"import\s+(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]+)\}\s*)?from\s*[\"']\./([^\"']+)[\"']",
        re.S,
    )
    for match in import_pattern.finditer(index):
        default, named, module = match.groups()
        module_file = f"artifacts/api-server/src/routes/{module}.ts"
        if default:
            imports[default] = module_file
        if named:
            for part in named.split(","):
                name = part.strip().split(" as ")[-1].strip()
                if name:
                    imports[name] = module_file

    mounts: dict[str, str] = {}
    use_pattern = re.compile(r"router\.use\(\s*(?:(\[[^\]]+\]|[\"'][^\"']+[\"'])\s*,\s*)?([A-Za-z_$][\w$]*)\s*\)")
    for match in use_pattern.finditer(index):
        prefix_expr, variable = match.groups()
        module_file = imports.get(variable)
        if not module_file:
            continue
        prefix = ""
        if prefix_expr:
            values = re.findall(r"[\"']([^\"']+)[\"']", prefix_expr)
            prefix = next((value for value in values if not value.startswith("/api/")), values[0] if values else "")
        if module_file not in mounts or (prefix and not mounts[module_file]):
            mounts[module_file] = prefix
    return mounts


def router_names(text: str) -> set[str]:
    names = {"router"}
    names.update(re.findall(r"\b(?:const|let|var)\s+(\w*Router)\s*=", text))
    names.update(re.findall(r"\b(?:const|let|var)\s+(\w+)\s*=\s*(?:Router\s*\(|express\.Router\s*\()", text))
    return names


def matching_brace(text: str, open_index: int) -> int:
    pairs = {"}": "{", "]": "[", ")": "("}
    openings = set(pairs.values())
    stack: list[str] = []
    quote = ""
    escape = False
    for index in range(open_index, len(text)):
        char = text[index]
        if quote:
            if escape:
                escape = False
            elif char == "\\":
                escape = True
            elif char == quote:
                quote = ""
            continue
        if char in {'"', "'", "`"}:
            quote = char
        elif char in openings:
            stack.append(char)
        elif char in pairs and stack and stack[-1] == pairs[char]:
            stack.pop()
            if not stack:
                return index
    return len(text) - 1


def split_top_level(body: str) -> list[str]:
    parts: list[str] = []
    start = 0
    depth = 0
    quote = ""
    escape = False
    for index, char in enumerate(body):
        if quote:
            if escape:
                escape = False
            elif char == "\\":
                escape = True
            elif char == quote:
                quote = ""
            continue
        if char in {'"', "'", "`"}:
            quote = char
        elif char in "{[(":
            depth += 1
        elif char in "}])":
            depth -= 1
        elif char == "," and depth == 0:
            parts.append(body[start:index])
            start = index + 1
    tail = body[start:].strip()
    if tail:
        parts.append(tail)
    return parts


def zod_expression_type(expression: str, base_types: dict[str, dict[str, str]]) -> dict[str, Any] | None:
    expr = re.sub(r"\s+", "", expression)
    if expr.startswith("z.coerce.date") or expr.startswith("z.date"):
        return {"type": "string", "format": "date-time"}
    if expr.startswith("z.record") or expr.startswith("z.object") or expr.startswith("z.union") or expr.startswith("z.discriminatedUnion"):
        return {"type": "object"}
    if expr.startswith("z.array"):
        return {"type": "array"}
    if expr.startswith("z.number") or expr.startswith("z.coerce.number") or expr.startswith("z.bigint"):
        return {"type": "integer" if ".int(" in expr or expr.startswith("z.bigint") else "number"}
    literal = re.match(r"z\.literal\(\s*([^,)]+)", expr)
    if literal:
        raw = literal.group(1).strip().strip("\"'")
        if raw in {"true", "false"}:
            return {"type": "boolean", "enum": [raw == "true"]}
        if re.fullmatch(r"-?\d+", raw):
            return {"type": "integer", "enum": [int(raw)]}
        return {"type": "string", "enum": [raw]}
    if expr.startswith("z.string") or expr.startswith("z.coerce.string") or expr.startswith("z.enum"):
        return {"type": "string"}
    if expr.startswith("z.boolean") or expr.startswith("z.coerce.boolean"):
        return {"type": "boolean"}
    reference = re.match(r"([A-Za-z_$][\w$]*)\s*(?:\.|\)|,|$)", expr)
    if reference:
        name = reference.group(1)
        if name in base_types:
            return base_types[name]
        route_text = globals().get("CURRENT_ROUTE_TEXT", "")
        declaration = re.search(r"(?:const|let|var)\s+" + re.escape(name) + r"\s*=\s*z\.(object|union|discriminatedUnion|array)", route_text or "")
        if declaration:
            return {"type": "array" if declaration.group(1) == "array" else "object"}
    return None


def zod_base_types(text: str) -> dict[str, dict[str, str]]:
    base: dict[str, dict[str, str]] = {}
    for match in re.finditer(r"(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]+)", text):
        name, expression = match.groups()
        if "z.object" in expression:
            continue
        inferred = zod_expression_type(expression, base)
        if inferred:
            base[name] = inferred
    return base


CURRENT_ROUTE_TEXT = ""


def schema_reference_is_optional(text: str, name: str) -> bool:
    declaration = re.search(r"(?:const|let|var)\s+" + re.escape(name) + r"\s*=\s*z\.(object|union)\s*\(\s*([\{\[])", text)
    if not declaration:
        return False
    open_index = text.find(declaration.group(2), declaration.end() - 1)
    close_index = matching_brace(text, open_index)
    trailing = text[close_index + 1:close_index + 160]
    return bool(re.match(r"\s*\)\s*(?:\.strict\(\)\s*)?\.(?:optional|nullish|default)\s*\(", trailing))


def object_fields(object_body: str, base_types: dict[str, dict[str, str]] | None = None) -> tuple[set[str], set[str], dict[str, dict[str, str]]]:
    optional: set[str] = set()
    required: set[str] = set()
    types: dict[str, dict[str, str]] = {}
    base_types = base_types or {}
    for entry in split_top_level(object_body):
        match = re.match(r"\s*(?:[\"']([^\"']+)[\"']|([A-Za-z_$][\w$]*))\s*:\s*([\s\S]*)$", entry)
        if not match:
            continue
        name = match.group(1) or match.group(2)
        expression = match.group(3)
        inferred = zod_expression_type(expression, base_types)
        if inferred:
            types[name] = inferred
        if re.search(r"\.(?:optional|nullish|default)\s*\(", entry) or re.fullmatch(r"\s*[A-Za-z_$][\w$]*\s*", expression or ""):
            # A bare schema reference is optional when the referenced schema declaration itself is optional.
            ref = re.fullmatch(r"\s*([A-Za-z_$][\w$]*)\s*", expression or "")
            optional_reference = bool(ref and schema_reference_is_optional(CURRENT_ROUTE_TEXT, ref.group(1)))
            if optional_reference:
                optional.add(name)
            elif re.search(r"\.(?:optional|nullish|default)\s*\(", entry):
                optional.add(name)
            else:
                required.add(name)
        else:
            required.add(name)
    return required, optional, types


def zod_schema_definitions(text: str) -> dict[str, tuple[set[str], set[str], dict[str, dict[str, str]]]]:
    global CURRENT_ROUTE_TEXT
    CURRENT_ROUTE_TEXT = text
    schemas: dict[str, tuple[set[str], set[str], dict[str, dict[str, str]]]] = {}
    base_types = zod_base_types(text)

    object_pattern = re.compile(r"(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*z\.object\(\s*\{")
    for match in object_pattern.finditer(text):
        open_index = text.find("{", match.end() - 1)
        close_index = matching_brace(text, open_index)
        schemas[match.group(1)] = object_fields(text[open_index + 1:close_index], base_types)

    union_pattern = re.compile(r"(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*z\.union\(\s*\[")
    for match in union_pattern.finditer(text):
        open_index = text.find("[", match.end() - 1)
        close_index = matching_brace(text, open_index)
        variants: list[tuple[set[str], set[str], dict[str, dict[str, str]]]] = []
        for object_match in re.finditer(r"z\.object\(\s*\{", text[open_index + 1:close_index]):
            object_open = text.find("{", open_index + 1 + object_match.end() - 1)
            object_close = matching_brace(text, object_open)
            variants.append(object_fields(text[object_open + 1:object_close], base_types))
        if variants:
            required = set.intersection(*(variant[0] for variant in variants)) if variants else set()
            every_name = set().union(*(variant[0] | variant[1] for variant in variants))
            optional = every_name - required
            types: dict[str, dict[str, str]] = {}
            for variant in variants:
                for name, inferred in variant[2].items():
                    if name not in types:
                        types[name] = dict(inferred)
                    elif types[name].get("type") != inferred.get("type"):
                        types[name] = {"type": "object"}
                    elif types[name] != inferred:
                        types[name].pop("enum", None)
                        types[name].pop("format", None)
            schemas[match.group(1)] = (set(required), set(optional), types)
    return schemas


def inline_zod_fields(segment: str) -> tuple[set[str], set[str], dict[str, dict[str, str]]]:
    required: set[str] = set()
    optional: set[str] = set()
    types: dict[str, dict[str, str]] = {}
    base_types = zod_base_types(segment)
    for match in re.finditer(r"z\.object\(\s*\{", segment):
        open_index = segment.find("{", match.end() - 1)
        close_index = matching_brace(segment, open_index)
        req, opt, field_types = object_fields(segment[open_index + 1:close_index], base_types)
        required.update(req)
        optional.update(opt)
        types.update(field_types)
    return required, optional, types


def extract_destructured(segment: str, source: str) -> set[str]:
    fields: set[str] = set()
    for match in re.finditer(r"(?:const|let)\s*\{([^}]+)\}\s*=\s*" + re.escape(source), segment):
        for part in match.group(1).split(","):
            name = part.split(":", 1)[0].strip()
            if re.fullmatch(r"[A-Za-z_$][\w$]*", name):
                fields.add(name)
    return fields


def extract_member_fields(segment: str, source: str) -> set[str]:
    fields = set(re.findall(re.escape(source) + r"\s*\?\.\s*([A-Za-z_$][\w$]*)", segment))
    fields.update(re.findall(re.escape(source) + r"\s*\.\s*([A-Za-z_$][\w$]*)", segment))
    fields.update(re.findall(re.escape(source) + r"\[?\s*[\"']([A-Za-z_$][\w$]*)[\"']\s*\]?", segment))
    return {field for field in fields if field not in {"body", "query", "params", "headers"}}


def extract_fields(segment: str, schemas: dict[str, tuple[set[str], set[str], dict[str, dict[str, str]]]]) -> dict[str, Any]:
    required: set[str] = set()
    optional: set[str] = set()
    types: dict[str, dict[str, str]] = {}
    required.update(extract_destructured(segment, "req.body"))
    required.update(extract_destructured(segment, "(req.body ?? {})"))
    optional.update(extract_member_fields(segment, "req.body"))
    optional.update(extract_member_fields(segment, "(req.body ?? {})"))
    inline_required, inline_optional, inline_types = inline_zod_fields(segment)
    required.update(inline_required)
    optional.update(inline_optional)
    types.update(inline_types)
    for schema_name, (req, opt, schema_types) in schemas.items():
        direct_validation = re.search(r"\b" + re.escape(schema_name) + r"\s*\.\s*(?:safeParse|parse)\s*\(", segment)
        helper_validation = re.search(r"\b(?:parseBody|parseJsonBody|validateBody)\s*\(\s*" + re.escape(schema_name) + r"\b", segment)
        if direct_validation or helper_validation:
            required.update(req)
            optional.update(opt)
            types.update(schema_types)
    required = {field for field in required if field not in {"body", "query", "params"}}
    optional = {field for field in optional if field not in required and field not in {"body", "query", "params"}}
    query = extract_destructured(segment, "req.query") | extract_member_fields(segment, "req.query")
    response = set(re.findall(r"res\.(?:json|send)\s*\(\s*(?:serialize\s*\()?\{\s*([A-Za-z_$][\w$]*)", segment))
    return {
        "required": sorted(required),
        "optional": sorted(optional),
        "types": {name: types[name] for name in sorted(types) if name in required or name in optional},
        "query": sorted(query - {"body", "params"}),
        "response": sorted(response),
    }


def purpose_for_file(path: Path, text: str) -> str:
    for line in text.splitlines()[:30]:
        clean = re.sub(r"^[/\s─*\-]+", "", line).strip()
        if len(clean) > 12 and ("Build" in clean or "REST" in clean or "Routes" in clean or "API" in clean):
            return clean.rstrip("─- ")
    return f"{humanize(path.stem)} backend capability"


def page_for_file(stem: str, endpoints: list[dict[str, Any]]) -> str:
    override_key = stem.replace("-", "_")
    if override_key in PAGE_OVERRIDES:
        return PAGE_OVERRIDES[override_key]
    value = stem.lower()
    if any(word in value for word in ["sgg-exchange", "secure-transfer", "marketplace", "passport", "valuation", "negotiation"]):
        return "SGG Exchange"
    if any(word in value for word in ["device-control", "device-lifecycle", "desktop", "computer"]):
        return "ASH Device Control Center"
    if "browser" in value:
        return "ASH Browser Intelligence"
    if any(word in value for word in ["universal-connections", "connections", "custom-integrations", "external-capability", "integration"]):
        return "Universal Connections Hub"
    if any(word in value for word in ["builder", "software-factory", "software-engineering", "runtime", "applications", "components", "canvas", "experiences", "build-engine"]):
        return "Builder"
    if any(word in value for word in ["financial", "economy", "revenue", "mission", "budget", "monetization", "income"]):
        return "Financial Missions"
    if any(word in value for word in ["commerce", "acquisition", "operations", "marketing", "automation", "analytics", "maintenance", "email", "social", "lead", "customer", "workflow"]):
        return "Business Operations"
    if any(word in value for word in ["omega", "admin", "owner", "platform-infrastructure", "launch-hardening"]):
        return "Owner Administration"
    if any(word in value for word in ["empire", "portfolio", "priority", "business-graph", "business-analysis", "opportunity", "future-simulation"]):
        return "Empire"
    if any(word in value for word in ["business", "workspace", "assets", "processes", "customers", "ventures"]):
        return "Individual Business Workspace"
    if any(word in value for word in ["ash", "ai-orchestrator", "executive", "apex", "continuous", "learning", "knowledge", "orchestrator", "memory", "intelligence", "decision", "strategy", "planning", "simulation", "governance", "capability"]):
        return "ASH Intelligence"
    return "Main Dashboard"


def lifecycle_group(stem: str, page: str) -> dict[str, Any]:
    value = stem.lower()
    key = stem.replace("-", "_")
    native = {
        "apex": ("apex_intelligence", ["apex_intelligence", "continuous_intelligence", "business_lifecycle"]),
        "business_import": ("business_import", ["business_import", "assist_connection", "get_business_context"]),
        "business_lifecycle": ("business_lifecycle", ["business_lifecycle", "apex_intelligence", "financial_growth"]),
        "continuous_intelligence": ("continuous_intelligence", ["continuous_intelligence", "research", "get_learned_patterns"]),
        "financial_growth": ("financial_growth", ["financial_growth", "plan_income_mission", "start_mission", "list_missions"]),
        "income_missions": ("financial_growth", ["financial_growth", "plan_income_mission", "add_income_stream"]),
        "omega_communication": ("omega_workforce", ["omega_workforce", "request_owner_action"]),
        "omega_workforce": ("omega_workforce", ["omega_workforce", "request_owner_action"]),
        "sgg_exchange": ("sgg_exchange", ["sgg_exchange", "secure_transfer"]),
        "secure_transfers": ("secure_transfer", ["secure_transfer", "sgg_exchange"]),
        "universal_connections": ("assist_connection", ["assist_connection", "define_integration", "test_integration", "run_integration_action", "revoke_integration", "rollback_integration"]),
        "custom_integrations": ("define_integration", ["define_integration", "generate_integration", "test_integration", "run_integration_action", "list_integrations"]),
        "connections_hub": ("assist_connection", ["assist_connection", "list_integrations", "read_connected_service", "connector_action"]),
        "connectors": ("connector_action", ["connector_action", "read_connected_service", "assist_connection"]),
        "unified_external_capability": ("run_integration_action", ["run_integration_action", "request_capability", "list_capabilities", "list_integrations"]),
        "user_credentials": ("list_integrations", ["list_integrations", "test_integration", "revoke_integration", "assist_connection"]),
        "user_tool_selections": ("list_capabilities", ["list_capabilities", "request_capability"]),
        "empire": ("get_empire_overview", ["get_empire_overview", "get_portfolio_summary", "list_businesses"]),
        "ventures": ("get_venture", ["get_venture", "get_portfolio_summary", "business_lifecycle"]),
        "businesses": ("business_maintenance", ["list_businesses", "create_business", "get_business_context", "business_lifecycle"]),
        "business_analysis": ("get_business_context", ["get_business_context", "review_strategy", "apex_intelligence"]),
        "business_graph": ("get_business_context", ["get_business_context", "get_empire_overview", "review_strategy"]),
        "business_health": ("get_business_context", ["get_business_context", "review_strategy"]),
        "business_intelligence": ("get_business_context", ["get_business_context", "review_strategy", "continuous_intelligence"]),
        "business_recommendations": ("review_strategy", ["review_strategy", "get_business_context", "apex_intelligence"]),
        "monitoring": ("get_business_context", ["get_business_context", "list_missions", "review_strategy"]),
        "research": ("research", ["research", "continuous_intelligence", "recall_memory"]),
        "user_memory": ("recall_memory", ["recall_memory", "remember", "forget_memory"]),
        "compute_credits": ("compute", ["compute", "business_lifecycle"]),
        "compute_viewport": ("compute", ["compute", "device_control"]),
        "compute_nexus_owner": ("compute", ["compute", "request_owner_action"]),
        "compute_nexus_recovery": ("compute", ["compute", "business_lifecycle"]),
        "compute_nexus_optimization": ("compute", ["compute", "business_lifecycle"]),
        "compute_nexus_security": ("compute", ["compute", "device_control"]),
        "compute_nexus_sessions": ("compute", ["compute", "nexus_business_capabilities"]),
        "compute_nexus_frontend": ("compute", ["compute", "mission_control"]),
        "social": ("schedule_post", ["schedule_post", "customer_acquisition"]),
        "social_oauth": ("schedule_post", ["schedule_post", "assist_connection"]),
    }
    if key in native:
        tool, supporting = native[key]
        return {
            "type": "governed_ash_tool",
            "tool": tool,
            "supportingTools": supporting,
            "path": f"Existing ASH native tool pathway centered on {tool}; sensitive mutations remain policy/owner-approval gated",
        }
    direct = [
        (("commerce",), "commerce_operations"),
        (("acquisition", "marketing", "social", "email"), "customer_acquisition"),
        (("operations", "workflow", "customer"), "business_operations"),
        (("learning",), "learning_operations"),
        (("economy", "financial", "revenue", "mission", "income"), "business_economy"),
        (("device",), "device_control"),
        (("browser",), "browser_intelligence"),
        (("software-engineering", "builder-backend", "runtime", "build-engine"), "software_engineering"),
        (("software-factory",), "software_factory"),
        (("business",), "business_maintenance"),
    ]
    for needles, group in direct:
        if any(needle in value for needle in needles):
            return {"type": "governed_ash_tool", "tool": group, "path": f"ASH tool {group} with scoped operation input"}
    if any(word in value for word in ["admin", "owner", "secure-transfer", "sgg-exchange", "permission", "credential", "auth"]):
        return {"type": "owner_controlled_ash_pathway", "tool": "mission_control", "path": "ASH may inspect or coordinate only through owner-scoped mission/approval controls; sensitive owner actions remain explicitly approved"}
    return {"type": "ash_intelligence_pathway", "tool": "mission_control", "path": "ASH Executive Brain/mission pathway with domain-specific read models and approval-gated mutations"}


def scan_routes() -> list[dict[str, Any]]:
    mounts = parse_index_mounts()
    operations: list[dict[str, Any]] = []
    for path in sorted(ROUTES.glob("*.ts")):
        if path.name == "index.ts":
            continue
        text = read(path)
        names = router_names(text)
        if not names:
            continue
        route_pattern = re.compile(
            r"\b(?P<receiver>" + "|".join(re.escape(name) for name in sorted(names, key=len, reverse=True)) +
            r")\.(?P<method>get|post|put|patch|delete)\s*\(\s*(?P<pathspec>\[[^\]]+\]|[\"'`][^\"'`]+[\"'`])"
        )
        matches = list(route_pattern.finditer(text))
        schemas = zod_schema_definitions(text)
        file_stem = path.stem
        for index, match in enumerate(matches):
            end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
            segment = text[match.start():end]
            pathspec = match.group("pathspec")
            base_paths = re.findall(r"[\"'`]([^\"'`]+)[\"'`]", pathspec) if pathspec.startswith("[") else [pathspec[1:-1]]
            for raw_path in base_paths:
                expansions = [raw_path]
                template = re.search(r"\$\{([A-Za-z_$][\w$]*)\}", raw_path)
                if template:
                    variable = template.group(1)
                    prefix = text[max(0, match.start() - 600):match.start()]
                    loop = re.search(r"for\s*\(\s*const\s+" + re.escape(variable) + r"\s+of\s+\[([^\]]+)\]", prefix)
                    values = re.findall(r"[\"']([^\"']+)[\"']", loop.group(1)) if loop else []
                    expansions = [raw_path.replace("${" + variable + "}", value) for value in values] or [raw_path]
                for expanded in expansions:
                    full_path = join_path(mounts.get(rel(path), ""), expanded)
                    fields = extract_fields(segment, schemas)
                    operations.append({
                        "method": match.group("method").upper(),
                        "path": full_path,
                        "openApiPath": openapi_path(full_path),
                        "routeFile": rel(path),
                        "routeModule": file_stem,
                        "line": line_number(text, match.start()),
                        "requestFields": fields,
                        "segment": segment,
                    })
    unique: dict[tuple[str, str], dict[str, Any]] = {}
    duplicates: list[dict[str, Any]] = []
    for operation in operations:
        key = (operation["method"], operation["openApiPath"])
        if key in unique:
            duplicates.append(operation)
        else:
            unique[key] = operation
    if duplicates:
        keys = sorted({f"{row['method']} {row['openApiPath']}" for row in duplicates})
        raise RuntimeError("duplicate resolved operations after mount resolution: " + ", ".join(keys[:10]))
    return [unique[key] for key in sorted(unique, key=lambda item: (item[1], item[0]))]


def scan_test_files() -> dict[str, str]:
    return {path.name: read(path) for path in sorted(TESTS.glob("*.test.ts"))} if TESTS.exists() else {}


def endpoint_test_matches(operation: dict[str, Any], tests: dict[str, str]) -> list[str]:
    evidence: set[str] = set()
    stem = operation["routeModule"]
    path = operation["openApiPath"]
    path_colon = re.sub(r"\{([^}]+)\}", r":\1", path)
    first = next((part for part in path.split("/") if part and not part.startswith("{")), "")
    for name, text in tests.items():
        if stem in text or path in text or path_colon in text or (len(first) >= 5 and f"/{first}" in text):
            evidence.add(name)
    return sorted(evidence)[:8]


def compute_nexus_capability_key(operation: dict[str, Any]) -> str:
    if operation["routeModule"] != "compute-nexus":
        return operation["routeFile"]
    path = operation["openApiPath"]
    if "/compute/nexus/owner" in path:
        return "compute-nexus-owner"
    if "/compute/nexus/recovery" in path:
        return "compute-nexus-recovery"
    if "/compute/nexus/optimization" in path:
        return "compute-nexus-optimization"
    if "/compute/nexus/frontend-integration" in path:
        return "compute-nexus-frontend"
    if path.startswith("/compute/sessions"):
        return "compute-nexus-sessions"
    return "compute-nexus-security"


def build_contracts() -> dict[str, Any]:
    operations = scan_routes()
    tests = scan_test_files()
    files: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for operation in operations:
        group_key = compute_nexus_capability_key(operation)
        operation["capabilityStem"] = group_key.replace("-", "_") if operation["routeModule"] == "compute-nexus" else operation["routeModule"]
        files[group_key].append(operation)

    capabilities: list[dict[str, Any]] = []
    for capability_group, rows in sorted(files.items()):
        route_file = rows[0]["routeFile"]
        path_obj = ROOT / route_file
        text = read(path_obj)
        stem = rows[0].get("capabilityStem", rows[0]["routeModule"])
        page = page_for_file(stem, rows)
        ash_pathway = lifecycle_group(stem, page)
        endpoints: list[dict[str, Any]] = []
        methods = Counter(row["method"] for row in rows)
        mutating = sum(methods[method] for method in ["POST", "PUT", "PATCH", "DELETE"])
        for row in rows:
            segment = row.pop("segment")
            success_status = infer_success_status(segment)
            path_parameters = re.findall(r"\{([^}]+)\}", row["openApiPath"])
            router_level_auth = bool(re.search(r"\.use\([\s\S]{0,500}requireAuth", text))
            segment_auth = any(marker in segment for marker in ["requireAuth", "requireAuthActive", "getActiveCallerPayload", "getTokenPayload", "userIdOrNull"])
            admin_required = "requireAdmin" in segment or bool(re.search(r"\.use\([\s\S]{0,500}requireAdmin", text))
            authenticated = router_level_auth or segment_auth or admin_required
            auth = {
                "authenticated": authenticated,
                "activeAccountRequired": "requireAuthActive" in segment or admin_required or (router_level_auth and "requireAuthActive" in text),
                "adminRequired": admin_required,
                "ownerScoped": any(word in text for word in ["userOwnsBusiness", "ownerId", "requireBusinessOwner", "tenant"]),
                "public": row["openApiPath"].startswith("/public") or row["openApiPath"] in {"/healthz", "/contact"} or not authenticated,
                "precision": "statically inferred from router middleware and endpoint auth markers; API-key/webhook endpoints may use alternate credentials",
            }
            endpoint_test_evidence = endpoint_test_matches(row, tests)
            endpoints.append({
                "endpointId": f"{row['method']} {row['openApiPath']}",
                "method": row["method"],
                "path": row["openApiPath"],
                "source": {"file": row["routeFile"], "line": row["line"]},
                "userFacingPurpose": purpose_for_file(path_obj, text),
                "requestSchema": {
                    "body": {
                        "type": "object",
                        "required": row["requestFields"]["required"],
                        "optional": row["requestFields"]["optional"],
                        "fieldTypes": row["requestFields"]["types"],
                        "additionalProperties": True,
                        "precision": "statically_inferred_field_names_and_simple_types; server-side validation remains authoritative",
                    } if row["method"] in {"POST", "PUT", "PATCH"} else None,
                    "query": row["requestFields"]["query"],
                    "pathParameters": path_parameters,
                },
                "responseSchema": {
                    "type": "object",
                    "successStatus": success_status,
                    "observedEnvelopeKeys": row["requestFields"]["response"],
                    "additionalProperties": True,
                    "precision": "statically_inferred_envelope; generated OpenAPI uses the compatible JSON object contract",
                },
                "permissions": auth,
                "businessContext": "required" if "businessId" in row["openApiPath"] or "businessId" in row["requestFields"]["required"] + row["requestFields"]["optional"] else "optional" if "business" in row["openApiPath"] else "not_required",
                "executionStatus": "read_model" if row["method"] == "GET" else "durable_or_audited_mutation" if any(word in stem + row["openApiPath"] for word in ["job", "mission", "build", "workflow", "execution", "session", "run", "transfer"]) else "synchronous_mutation",
                "progressEvents": ["durable status polling", "domain event/activity feed"] if row["method"] != "GET" and any(word in stem + row["openApiPath"] for word in ["job", "mission", "build", "workflow", "execution", "session", "run", "transfer"]) else [],
                "approvalRequirements": "owner_approval_required_for_sensitive_or_financial_mutation" if any(word in stem + row["openApiPath"] for word in ["approval", "spend", "budget", "payment", "transfer", "credential", "permission", "deploy", "publish"]) else "no_additional_approval_detected_statically",
                "cancellationSupport": "explicit_endpoint_or_lifecycle_action" if any(word in row["openApiPath"] for word in ["cancel", "stop", "rollback", "pause", "revoke"]) else "not_applicable_or_not_detected",
                "testEvidence": endpoint_test_evidence,
                "testEvidencePrecision": "endpoint-or-module static test matches; Phase 43 contract completeness test additionally covers every endpoint contract",
            })
        capability_tests = sorted({test for row in endpoints for test in row["testEvidence"]})[:12]
        capability_key = stem.replace("-", "_")
        public_shell = capability_key in PUBLIC_SHELL_CAPABILITIES
        surface = "public_website_or_account_shell" if public_shell else "signed_in_experience"
        integration = (
            "Preserve the existing public website/account-shell usage for this capability; do not duplicate it as a signed-in Main Dashboard control except where the mapped contract explicitly links into the signed-in experience. Keep existing authentication, public-form, health and generated-public-page behavior unchanged."
            if public_shell else
            f"Implement this capability in the {page} through the generated React Query client; keep domain state in server-backed queries, show loading/empty/error states, use business context selectors where required, poll or subscribe to durable progress records for asynchronous mutations, and route sensitive actions through the approval UI instead of optimistic success."
        )
        capabilities.append({
            "capabilityId": capability_key,
            "userFacingPurpose": purpose_for_file(path_obj, text),
            "surface": surface,
            "futurePages": [] if public_shell else [page],
            "apiEndpoints": endpoints,
            "permissions": {
                "authentication": "active owner session unless explicitly public",
                "authorization": "owner/tenant scoping or admin checks as recorded per endpoint",
                "sensitiveActions": "financial, credential, permission, deployment, publishing, legal and transfer actions require owner-controlled approval boundaries",
            },
            "businessContext": "capabilities expose owner-scoped business context where endpoint metadata records businessId or owned business resources",
            "loadingStates": ["idle", "loading", "submitting", "refreshing", "streaming_or_polling_when_durable"],
            "emptyStates": ["no_records", "no_business_selected", "no_permission", "not_configured"],
            "errorStates": ["validation_error", "unauthenticated", "forbidden_or_not_found", "conflict", "provider_or_execution_failure", "timeout_uncertain"],
            "executionStatus": {
                "readOperations": endpoints and any(row["method"] == "GET" for row in endpoints),
                "mutatingOperations": mutating,
                "statusModel": "synchronous response plus durable polling/events where endpoint metadata declares progressEvents",
            },
            "progressEvents": sorted({event for row in endpoints for event in row["progressEvents"]}),
            "approvalRequirements": "owner approval required for sensitive/financial/legal/publishing/deployment mutations; exact endpoint-level static classification is included on each endpoint",
            "cancellationSupport": "explicit cancellation/rollback/stop/revoke endpoints are marked per endpoint; unrelated read-only operations are not cancellable",
            "testEvidence": {
                "endpointSpecificStaticMatches": capability_tests,
                "contractCompletenessTest": "artifacts/api-server/src/__tests__/phase43-contract-mapping.test.ts",
                "regressionEvidence": "full backend regression recorded in phase43-validation.json",
            },
            "recommendedFrontendIntegration": integration,
            "ashExecutionPathway": ash_pathway,
        })

    page_map: dict[str, list[str]] = defaultdict(list)
    for capability in capabilities:
        for page in capability["futurePages"]:
            page_map[page].append(capability["capabilityId"])
    generated_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    return {
        "schemaVersion": 1,
        "phase": 43,
        "name": "complete_frontend_backend_contract_mapping",
        "generatedAtUtc": generated_at,
        "method": "Read-only static analysis of runtime router mounts, route handlers, zod/manual field evidence, auth markers, tests, lifecycle ASH tools and required future page architecture. It does not perform a visual redesign or claim live production behavior.",
        "statistics": {
            "routeFiles": len(files),
            "capabilities": len(capabilities),
            "operations": len(operations),
            "uniquePaths": len({row["openApiPath"] for row in operations}),
            "requiredFuturePages": len(REQUIRED_PAGES),
            "signedInCapabilities": sum(1 for capability in capabilities if capability["surface"] == "signed_in_experience"),
            "publicShellCapabilities": sum(1 for capability in capabilities if capability["surface"] == "public_website_or_account_shell"),
        },
        "contractPrecision": {
            "status": "complete_structural_coverage_with_statically_inferred_field_detail",
            "meaning": "Every resolved backend operation is mapped exactly once. Field/envelope details are explicit static inference where the code does not expose a shared machine-readable schema; server-side validation remains authoritative.",
            "notClaimed": ["visual redesign", "production readiness", "live provider activation", "financial activation", "hand-written exact nested schemas for legacy endpoints"],
        },
        "futurePageArchitecture": {
            page: {
                "purpose": page,
                "capabilityIds": sorted(page_map.get(page, [])),
                "capabilityCount": len(page_map.get(page, [])),
            }
            for page in REQUIRED_PAGES
        },
        "preservation": {
            "publicWebsite": "public endpoints remain classified and unchanged; no frontend/public visual redesign performed",
            "dashboard": "existing dashboard backend contracts remain in Main Dashboard and are not rebuilt",
            "ash": "single existing ASH/Executive Brain pathway preserved; no competing intelligence introduced",
        },
        "capabilities": capabilities,
    }


def yaml_string(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def yaml_flow(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


COMPUTE_PERMISSION_CONTRACT_KEYS = [
    "compute.session.create",
    "compute.session.view",
    "compute.session.control",
    "compute.session.pause",
    "compute.session.resume",
    "compute.session.stop",
    "compute.files.read",
    "compute.files.write",
    "compute.terminal.execute",
    "compute.browser.use",
    "compute.input.mouse",
    "compute.input.keyboard",
    "compute.credentials.use",
    "compute.artifacts.write",
]


def compute_retention_schema_yaml(fields: dict[str, Any], indent: str) -> list[str]:
    lines = request_schema_yaml(fields, indent)
    marker = indent + '  \"computePermissions\":'
    try:
        start = lines.index(marker)
    except ValueError:
        return lines
    type_index = next((i for i in range(start + 1, len(lines)) if lines[i] == indent + "    type: object"), None)
    additional_index = next((i for i in range(start + 1, len(lines)) if lines[i] == indent + "    additionalProperties: true"), None)
    if type_index is None or additional_index is None:
        return lines
    nested = [indent + "    properties:"]
    for key in COMPUTE_PERMISSION_CONTRACT_KEYS:
        nested.extend([
            indent + f"      {yaml_string(key)}:",
            indent + "        type: boolean",
            indent + "        description: " + yaml_string("Optional granular compute permission override; omitted keys inherit the effective scope default"),
        ])
    nested.append(indent + "    additionalProperties: false")
    lines[type_index + 1:additional_index + 1] = nested
    return lines


def request_schema_yaml(fields: dict[str, Any], indent: str) -> list[str]:
    required = fields.get("required") or []
    optional = fields.get("optional") or []
    names = sorted(set(required + optional))
    lines = [indent + "type: object"]
    if names:
        lines.append(indent + "properties:")
        for name in names:
            inferred = (fields.get("types") or {}).get(name) or {}
            lines.append(indent + f"  {yaml_string(name)}:")
            if inferred.get("type"):
                lines.append(indent + "    type: " + inferred["type"])
                if inferred.get("format"):
                    lines.append(indent + "    format: " + inferred["format"])
                if inferred.get("enum") is not None:
                    lines.append(indent + "    enum: " + yaml_flow(inferred["enum"]))
                if inferred["type"] == "array":
                    lines.append(indent + "    items: {}")
                if inferred["type"] == "object":
                    lines.append(indent + "    additionalProperties: true")
            lines.append(indent + "    description: " + yaml_string("Statically inferred field/type; server-side validation remains authoritative"))
    if required:
        lines.append(indent + "required: " + yaml_flow(required))
    lines.append(indent + "additionalProperties: true")
    return lines



def viewport_input_request_schema_yaml(indent: str) -> list[str]:
    def action_object(kind: str, required: list[str], properties: list[str]) -> list[str]:
        lines = ["                - type: object", "                  properties:", "                    \"kind\":", "                      type: string", "                      enum: [" + yaml_string(kind) + "]"]
        lines.extend("                    " + line for line in properties)
        lines.append("                  required: " + yaml_flow(["kind"] + required))
        lines.append("                  additionalProperties: false")
        return lines

    integer_nonnegative = ["type: integer", "minimum: 0"]
    move_props = [
        "\"x\":", "  " + integer_nonnegative[0], "  minimum: 0",
        "\"y\":", "  " + integer_nonnegative[0], "  minimum: 0",
    ]
    click_props = move_props + [
        "\"button\":", "  type: string", "  enum: [\"left\",\"right\",\"middle\"]",
        "\"clickCount\":", "  type: integer", "  enum: [1,2]",
    ]
    drag_props = [
        "\"fromX\":", "  type: integer", "  minimum: 0",
        "\"fromY\":", "  type: integer", "  minimum: 0",
        "\"toX\":", "  type: integer", "  minimum: 0",
        "\"toY\":", "  type: integer", "  minimum: 0",
    ]
    scroll_props = ["\"deltaX\":", "  type: integer", "\"deltaY\":", "  type: integer"]
    type_props = ["\"text\":", "  type: string", "  minLength: 1", "  maxLength: 10000"]
    key_props = [
        "\"key\":", "  type: string", "  minLength: 1", "  maxLength: 100",
        "\"modifiers\":", "  type: array", "  maxItems: 4", "  items:", "    type: string", "    enum: [\"ctrl\",\"alt\",\"shift\",\"meta\"]",
    ]
    mouse_actions = (
        action_object("move", ["x", "y"], move_props)
        + action_object("click", ["x", "y", "button", "clickCount"], click_props)
        + action_object("drag", ["fromX", "fromY", "toX", "toY"], drag_props)
        + action_object("scroll", ["deltaX", "deltaY"], scroll_props)
    )
    keyboard_actions = (
        action_object("type", ["text"], type_props)
        + action_object("key", ["key"], key_props)
    )

    def variant(input_type: str, action_lines: list[str]) -> list[str]:
        return [
            indent + "- type: object",
            indent + "  properties:",
            indent + "    \"type\":",
            indent + "      type: string",
            indent + "      enum: [" + yaml_string(input_type) + "]",
            indent + "    \"action\":",
            indent + "      oneOf:",
            *[indent + "  " + line for line in action_lines],
            indent + "  required: " + yaml_flow(["type", "action"]),
            indent + "  additionalProperties: true",
        ]

    return [
        indent + "oneOf:",
        *variant("mouse", mouse_actions),
        *variant("keyboard", keyboard_actions),
    ]


def infer_success_status(segment: str) -> int:
    statuses = re.findall(r"\b(20\d)\b", segment)
    if "201" in statuses:
        return 201
    if statuses:
        return int(statuses[0])
    return 200


def operation_yaml(row: dict[str, Any], op_id: str) -> str:
    method = row["method"].lower()
    lines = [f"    {method}:"]
    lines.append(f"      operationId: {op_id}")
    lines.append("      tags: [phase43-contracts]")
    summary = f"{row['method']} {row['openApiPath']}"
    lines.append(f"      summary: {yaml_string(summary[:120])}")
    lines.append(f"      description: {yaml_string('Phase 43 generated baseline contract for ' + row['routeFile'] + '. Request field names and simple primitive types are statically inferred; server-side validation remains authoritative.')}")
    path_params = re.findall(r"\{([^}]+)\}", row["openApiPath"])
    query_params = row["requestFields"]["query"][:30]
    if path_params or query_params:
        lines.append("      parameters:")
        for name in path_params:
            lines.extend([
                f"        - name: {yaml_string(name)}",
                "          in: path",
                "          required: true",
                "          schema:",
                "            type: string",
            ])
        for name in sorted(set(query_params)):
            if name in path_params:
                continue
            lines.extend([
                f"        - name: {yaml_string(name)}",
                "          in: query",
                "          required: false",
                "          schema:",
                "            type: string",
            ])
    if row["method"] in {"POST", "PUT", "PATCH"}:
        body_required = "true" if row["requestFields"].get("required") else "false"
        lines.extend([
            "      requestBody:",
            f"        required: {body_required}",
            "        content:",
            "          application/json:",
            "            schema:",
        ])
        if row["openApiPath"] == "/compute/viewport-grants/{grantId}/input" and row["method"] == "POST":
            lines.extend(viewport_input_request_schema_yaml("              "))
        elif row["openApiPath"] == "/compute/nexus/security/retention-policy" and row["method"] == "PUT":
            lines.extend(compute_retention_schema_yaml(row["requestFields"], "              "))
        else:
            lines.extend(request_schema_yaml(row["requestFields"], "              "))
    success = infer_success_status(row.get("segment", ""))
    if row["openApiPath"] == "/compute/nexus/owner/profile-activation":
        lines.extend([
            "      responses:",
            "        \"404\":",
            "          description: Compute profile not found",
            "          content:",
            "            application/json:",
            "              schema:",
            "                $ref: \"#/components/schemas/ErrorResponse\"",
            "        \"409\":",
            "          description: Compute profile activation is blocked until provider support, verified rates, commercial authorization and owner activation approval exist",
            "          content:",
            "            application/json:",
            "              schema:",
            "                $ref: \"#/components/schemas/ErrorResponse\"",
            "        default:",
            "          description: Error response",
            "          content:",
            "            application/json:",
            "              schema:",
            "                $ref: \"#/components/schemas/ErrorResponse\"",
        ])
    else:
        lines.extend([
            "      responses:",
            f"        {yaml_string(str(success))}:",
            "          description: Successful JSON response",
            "          content:",
            "            application/json:",
            "              schema:",
            "                $ref: \"#/components/schemas/ContractJsonObject\"",
            "        default:",
            "          description: Error response",
            "          content:",
            "            application/json:",
            "              schema:",
            "                $ref: \"#/components/schemas/ErrorResponse\"",
        ])
    return "\n".join(lines) + "\n"


def parse_openapi_paths(text: str) -> tuple[dict[str, dict[str, Any]], int]:
    lines = text.splitlines(keepends=True)
    components_index = next((i for i, line in enumerate(lines) if line.startswith("components:")), len(lines))
    path_matches: list[tuple[int, str]] = []
    for i, line in enumerate(lines[:components_index]):
        match = re.match(r"^  (/\S*):\s*$", line)
        if match:
            path_matches.append((i, match.group(1)))
    paths: dict[str, dict[str, Any]] = {}
    for pos, (line_index, path) in enumerate(path_matches):
        end = path_matches[pos + 1][0] if pos + 1 < len(path_matches) else components_index
        methods = set()
        for line in lines[line_index + 1:end]:
            method_match = re.match(r"^    (get|post|put|patch|delete):\s*$", line)
            if method_match:
                methods.add(method_match.group(1).upper())
        paths[path] = {"line": line_index, "end": end, "methods": methods}
    return paths, components_index


def parse_openapi_operation_ids(text: str) -> dict[tuple[str, str], str]:
    paths, _ = parse_openapi_paths(text)
    lines = text.splitlines(keepends=True)
    result: dict[tuple[str, str], str] = {}
    for path, row in paths.items():
        method_lines: list[tuple[str, int]] = []
        for index in range(row["line"] + 1, row["end"]):
            match = re.match(r"^    (get|post|put|patch|delete):\s*$", lines[index])
            if match:
                method_lines.append((match.group(1).upper(), index))
        ordered = sorted(method_lines, key=lambda item: item[1])
        for position, (method, start) in enumerate(ordered):
            end = ordered[position + 1][1] if position + 1 < len(ordered) else row["end"]
            for index in range(start + 1, end):
                operation_match = re.match(r"^      operationId:\s*([A-Za-z0-9_]+)\s*$", lines[index])
                if operation_match:
                    result[(method, path)] = operation_match.group(1)
                    break
    return result


def refresh_generated_openapi_operations(text: str, operations: list[dict[str, Any]]) -> tuple[str, int]:
    """Regenerate operations previously marked as Phase 43 generated baselines.

    Hand-written precise operations are left untouched, but generated baseline
    operations must track the current static inference. Without this refresh an
    initial generator mistake would become permanently frozen client drift.
    """
    scanned = {(row["method"], row["openApiPath"]): row for row in operations}
    paths, _ = parse_openapi_paths(text)
    lines = text.splitlines(keepends=True)
    replacements: list[tuple[int, int, str]] = []
    for path, row in paths.items():
        method_lines: list[tuple[str, int]] = []
        for index in range(row["line"] + 1, row["end"]):
            match = re.match(r"^    (get|post|put|patch|delete):\s*$", lines[index])
            if match:
                method_lines.append((match.group(1).upper(), index))
        ordered = sorted(method_lines, key=lambda item: item[1])
        for position, (method, start) in enumerate(ordered):
            end = ordered[position + 1][1] if position + 1 < len(ordered) else row["end"]
            block = "".join(lines[start:end])
            if "tags: [phase43-contracts]" not in block:
                continue
            scan = scanned.get((method, path))
            if not scan:
                continue
            operation_match = re.search(r"^      operationId:\s*([A-Za-z0-9_]+)\s*$", block, re.M)
            op_id = operation_match.group(1) if operation_match else operation_id(method, path, set())
            scan["operationId"] = op_id
            replacements.append((start, end, operation_yaml(scan, op_id)))
    for start, end, replacement in sorted(replacements, reverse=True):
        lines[start:end] = [replacement]
    return "".join(lines), len(replacements)


def prune_stale_openapi(text: str, operations: list[dict[str, Any]]) -> tuple[str, list[str]]:
    """Remove hand-written operations that no longer resolve to backend routes.

    The scanner is the source of truth for the runtime route tree. This prevents
    generated clients from exposing controls with no functional backend support.
    """
    scanned = {(row["method"], row["openApiPath"]) for row in operations}
    paths, _ = parse_openapi_paths(text)
    lines = text.splitlines(keepends=True)
    removals: list[tuple[int, int, str]] = []
    removed: list[str] = []
    for path, row in paths.items():
        extra_methods = sorted(method for method in row["methods"] if (method, path) not in scanned)
        if not extra_methods:
            continue
        method_lines: dict[str, int] = {}
        for index in range(row["line"] + 1, row["end"]):
            match = re.match(r"^    (get|post|put|patch|delete):\s*$", lines[index])
            if match:
                method_lines[match.group(1).upper()] = index
        ordered = sorted(method_lines.items(), key=lambda item: item[1])
        for method in extra_methods:
            start = method_lines.get(method)
            if start is None:
                continue
            following = [line for _, line in ordered if line > start]
            end = min(following) if following else row["end"]
            removals.append((start, end, f"{method} {path}"))
    for start, end, label in sorted(removals, reverse=True):
        del lines[start:end]
        removed.append(label)

    # If every operation was removed from a path item, remove the now-empty
    # path item as well. Leaving `  /path:` with no object behind it produces
    # invalid OpenAPI (`type must be object`) even though the stale operation
    # itself is gone.
    reparsed_paths, _ = parse_openapi_paths("".join(lines))
    empty_path_removals = sorted(
        (row["line"], row["end"])
        for row in reparsed_paths.values()
        if not row["methods"]
    )
    for start, end in sorted(empty_path_removals, reverse=True):
        del lines[start:end]
    return "".join(lines), sorted(removed)


def extend_openapi(operations: list[dict[str, Any]], contract: dict[str, Any]) -> dict[str, Any]:
    text = read(OPENAPI)
    original_paths, _ = parse_openapi_paths(text)
    original_operations = sum(len(row["methods"]) for row in original_paths.values())
    text, removed_stale = prune_stale_openapi(text, operations)
    text, refreshed_generated = refresh_generated_openapi_operations(text, operations)
    existing_paths, components_index = parse_openapi_paths(text)
    existing_operation_ids = set(re.findall(r"operationId:\s*([A-Za-z0-9_]+)", text))
    used = set(existing_operation_ids)
    before_operations = original_operations

    additions_existing: dict[str, list[tuple[dict[str, Any], str]]] = defaultdict(list)
    additions_new: dict[str, list[tuple[dict[str, Any], str]]] = defaultdict(list)
    already = 0
    for row in operations:
        path = row["openApiPath"]
        existing = existing_paths.get(path)
        if existing and row["method"] in existing["methods"]:
            already += 1
            continue
        op_id = operation_id(row["method"], path, used)
        row["operationId"] = op_id
        if existing:
            additions_existing[path].append((row, op_id))
        else:
            additions_new[path].append((row, op_id))

    lines = text.splitlines(keepends=True)
    for path, additions in sorted(additions_existing.items(), key=lambda item: existing_paths[item[0]]["line"], reverse=True):
        insertion = "".join(operation_yaml(row, op_id) for row, op_id in sorted(additions, key=lambda item: item[0]["method"]))
        line_index = existing_paths[path]["line"] + 1
        lines[line_index:line_index] = [insertion]

    if additions_new:
        # Recompute the components line after insertions above.
        comp = next((i for i, line in enumerate(lines) if line.startswith("components:")), len(lines))
        block_lines: list[str] = ["\n  # ── Phase 43 generated baseline contracts ─────────────────────────────\n"]
        for path in sorted(additions_new):
            block_lines.append(f"  {path}:\n")
            for row, op_id in sorted(additions_new[path], key=lambda item: item[0]["method"]):
                block_lines.append(operation_yaml(row, op_id))
        lines[comp:comp] = block_lines

    text = "".join(lines)
    if "name: phase43-contracts" not in text:
        text = text.replace("paths:\n", "  - name: phase43-contracts\n    description: Phase 43 generated baseline endpoint contracts\n\npaths:\n", 1)
    if "ContractJsonObject:" not in text:
        schema_lines = (
            "    ContractJsonObject:\n"
            "      type: object\n"
            "      additionalProperties: true\n"
            "      description: Phase 43 compatible JSON object response envelope. Endpoint-specific envelope keys are documented in the Phase 43 capability map.\n\n"
        )
        text = text.replace("  schemas:\n", "  schemas:\n" + schema_lines, 1)
    OPENAPI.write_text(text, encoding="utf-8", newline="\n")

    after_paths, _ = parse_openapi_paths(text)
    after_operations = sum(len(row["methods"]) for row in after_paths.values())
    missing = [f"{row['method']} {row['openApiPath']}" for row in operations if row["method"] not in after_paths.get(row["openApiPath"], {"methods": set()})["methods"]]
    return {
        "before": {"pathEntries": len(existing_paths), "operations": before_operations, "coveredScannedOperations": already},
        "added": {"pathEntries": len(additions_new), "operations": sum(len(v) for v in additions_existing.values()) + sum(len(v) for v in additions_new.values())},
        "staleOperationsRemoved": removed_stale,
        "generatedOperationsRefreshed": refreshed_generated,
        "after": {"pathEntries": len(after_paths), "operations": after_operations, "missingScannedOperations": len(missing), "missingExamples": missing[:10]},
    }


def write_markdown(contract: dict[str, Any]) -> None:
    lines = [
        "# Project TITAN Phase 43 — Frontend/Backend Contract Mapping",
        "",
        "This document is generated from the backend route tree and is a Replit integration contract, not a visual redesign. It preserves the existing public website, dashboard, ASH Executive Brain, and all backend behavior.",
        "",
        "## Contract precision",
        "",
        contract["contractPrecision"]["meaning"],
        "",
        "## Regeneration and verification commands",
        "",
        "Run these commands in order whenever backend routes or contract metadata change:",
        "",
        "```bash",
        "python scripts/audit/phase43_contract_map.py",
        "cd lib/api-spec && ./node_modules/.bin/orval --config ./orval.config.ts",
        "cd ../.. && python scripts/audit/phase43_resolve_zod_export_collisions.py",
        "python scripts/audit/verify_phase43_contracts.py",
        "```",
        "",
        "The OpenAPI/generated-client step is additive for existing precise handwritten operations. The export-collision resolver is required after Orval because Orval emits same-named zod schemas and TypeScript parameter/body types.",
        "",
        "## Required future page architecture",
        "",
        "| Future page | Capabilities | Integration rule |",
        "| --- | ---: | --- |",
    ]
    for page in REQUIRED_PAGES:
        row = contract["futurePageArchitecture"][page]
        lines.append(f"| {page} | {row['capabilityCount']} | Use generated React Query clients, server-backed state, explicit loading/empty/error states, business context where required, progress polling/events for durable work, and approval UI for sensitive mutations. |")
    lines.extend([
        "",
        "## Capability index",
        "",
        "| Capability | Page | Operations | ASH pathway |",
        "| --- | --- | ---: | --- |",
    ])
    for capability in contract["capabilities"]:
        page_label = capability["futurePages"][0] if capability["futurePages"] else "Public website/account shell"
        lines.append(f"| `{capability['capabilityId']}` | {page_label} | {len(capability['apiEndpoints'])} | `{capability['ashExecutionPathway']['tool']}` ({capability['ashExecutionPathway']['type']}) |")
    lines.extend([
        "",
        "## Frontend implementation rules for Replit",
        "",
        "1. Do not invent controls that lack mapped backend operations; every supported control must resolve to an endpoint in `phase43-capability-map.json`.",
        "2. Do not bypass owner approval, device permission, browser permission, financial, credential, legal, publishing or transfer boundaries.",
        "3. Use server state as authoritative; no fabricated progress, revenue, health, approval or execution state.",
        "4. ASH interaction must use the existing ASH/Executive Brain and governed lifecycle tools, not a separate intelligence.",
        "5. Durable jobs, missions, builds, workflows, browser/device sessions and transfers need explicit execution status plus cancellation or rollback UI where the contract marks support.",
        "6. Empty and error states are required even when the backend has no records yet.",
        "7. SGG Exchange transfer-preparation UI must collect controlled legal/provider evidence and display the backend ownership-domain matrix exactly as evidence, not as completed external transfer verification.",
        "8. SGG Exchange marketplace completion UI must require the linked secure-transfer lifecycle; do not present direct finalization as a bypass.",
        "9. Controlled creative-marketing UI must display verified Builder/Studio/landing/audience/conversion/performance evidence exactly as backend evidence and keep social/email/landing activation as draft-only controls.",
        "10. Media Studio must not present Builder-generated SVG registration as raster image, video or audio generation; unsupported modalities must remain explicitly unavailable.",
        "11. Owner Administration certification UI must display the machine-readable backend certification exactly as controlled-scope evidence, including external live dependency classifications and non-production boundaries.",
        "12. The actual visual redesign remains Replit scope and is not performed by this backend phase.",
        "",
    ])
    (TITAN / "phase43-frontend-contracts.md").write_text("\n".join(lines), encoding="utf-8", newline="\n")


def main() -> int:
    contract = build_contracts()
    # Keep a copy of scan rows with segments for OpenAPI success inference.
    scan_rows = scan_routes()
    openapi_summary = extend_openapi(scan_rows, contract)

    # Copy operation ids onto endpoint records. Newly generated rows carry their
    # ids on scan_rows; ids generated by a prior idempotent regeneration are
    # recovered from the OpenAPI document instead of being regressed to null.
    id_by_key = {(row["method"], row["openApiPath"]): row.get("operationId") for row in scan_rows}
    existing_id_by_key = parse_openapi_operation_ids(read(OPENAPI))
    for capability in contract["capabilities"]:
        for endpoint in capability["apiEndpoints"]:
            endpoint["openApiOperationId"] = id_by_key.get((endpoint["method"], endpoint["path"])) or existing_id_by_key.get((endpoint["method"], endpoint["path"]))
            endpoint["openApiCoverage"] = "existing_or_generated"

    contract["openApi"] = {
        "file": "lib/api-spec/openapi.yaml",
        "generatedClients": ["lib/api-client-react/src/generated", "lib/api-zod/src/generated"],
        "coverage": openapi_summary,
    }
    payload = json.dumps(contract, indent=2, sort_keys=True) + "\n"
    (TITAN / "phase43-capability-map.json").write_text(payload, encoding="utf-8", newline="\n")

    audit = {
        "phase": 43,
        "auditedAtUtc": contract["generatedAtUtc"],
        "dependencyCheckpoint": {"phase": 42, "mergedPr": 108, "mergeSha": "5a35e12ca1ab1aa31e952a07dd51d9761f81964c"},
        "existingCoveragePreserved": [
            "Phase 22 static inventory and frontend API surface inventory",
            "Phase 23 domain ownership and architecture verification",
            "Phase 28 governed ASH capability matrix",
            "Phase 30 Builder backend contracts",
            "Phase 42 visualization contracts",
            "existing hand-written OpenAPI operations and generated clients",
        ],
        "gapsFoundBeforePhase43": {
            "openApiPathEntries": 129,
            "resolvedBackendPaths": 1395,
            "resolvedBackendOperations": 1557,
            "frontendBackendParityMatrix": "missing",
            "capabilityLevelStatesApprovalsCancellationAshPathways": "missing",
            "requiredFuturePageArchitectureMapping": "missing",
        },
        "currentContractSnapshot": {
            "openApiPathEntries": openapi_summary["after"]["pathEntries"],
            "resolvedBackendPaths": contract["statistics"]["uniquePaths"],
            "resolvedBackendOperations": contract["statistics"]["operations"],
        },
        "implementationDecision": "Generated a complete structural capability map and extended OpenAPI/generated clients with additive baseline contracts; existing precise hand-written OpenAPI operations are preserved rather than replaced.",
        "boundaries": ["no visual redesign", "no production deployment", "no real-money activation", "no provider activation", "no separate intelligence", "no fabricated exact legacy schema claims"],
    }
    (TITAN / "phase43-audit.json").write_text(json.dumps(audit, indent=2, sort_keys=True) + "\n", encoding="utf-8", newline="\n")
    write_markdown(contract)
    print(json.dumps({"capabilities": contract["statistics"]["capabilities"], "operations": contract["statistics"]["operations"], "openapi": openapi_summary}, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
