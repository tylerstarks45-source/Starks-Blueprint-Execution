import { createHash } from "node:crypto";
import { stableJson, fail, objectOf, slugifyKey, assertNoSecrets, type Metadata } from "../adapt/shared";

export const MCP_CONTRACT_VERSION = "ascension.mcp.v1";
export const MCP_PROTOCOL_VERSION = "2025-06-18";
export const MCP_MAX_TOOLS = 100;
export const MCP_MAX_ARGUMENT_BYTES = 20_000;
export const MCP_MAX_RESULT_BYTES = 50_000;
export const MCP_DEFAULT_TIMEOUT_MS = 10_000;

export interface McpCredentialBinding {
  envVar: string;
  credentialKey: string;
}

export interface NormalizedMcpServerConfig {
  serverKey: string;
  name: string;
  transport: "stdio";
  command: string;
  args: string[];
  credentialBindings: McpCredentialBinding[];
  businessId: number | null;
  timeoutMs: number;
}

export interface McpRiskFinding {
  severity: "medium" | "high" | "critical";
  code: string;
  message: string;
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function canonicalHash(value: unknown): string {
  return sha256(stableJson(value));
}

function cleanText(value: unknown, field: string, max: number, required = true): string {
  const text = String(value ?? "").trim();
  if ((!text && required) || text.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
    fail(400, "invalid_mcp_input", `${field} must be ${required ? "1" : "0"}-${max} printable characters`);
  }
  return text;
}

function shellLikeCommand(command: string): boolean {
  const base = command.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
  return ["cmd", "cmd.exe", "powershell", "powershell.exe", "pwsh", "pwsh.exe", "sh", "bash", "cscript", "cscript.exe", "wscript", "wscript.exe"].includes(base);
}

export function normalizeMcpServerConfig(input: Metadata): NormalizedMcpServerConfig {
  const name = cleanText(input["name"], "name", 100);
  const serverKey = slugifyKey(cleanText(input["serverKey"] ?? name, "serverKey", 100));
  if (!serverKey) fail(400, "invalid_mcp_input", "serverKey must contain at least one alphanumeric character");
  const transport = cleanText(input["transport"] ?? "stdio", "transport", 40);
  if (transport !== "stdio") fail(400, "unsupported_mcp_transport", "Only the explicitly governed local stdio MCP transport is currently implemented; remote transports remain unsupported");
  const command = cleanText(input["command"], "command", 500);
  assertNoSecrets(command, "command");
  if (shellLikeCommand(command)) fail(400, "unsafe_mcp_command", "Shell interpreters cannot be registered as MCP server commands; register the server runtime executable directly");
  const rawArgs = input["args"] ?? [];
  if (!Array.isArray(rawArgs) || rawArgs.length > 32) fail(400, "invalid_mcp_input", "args must be an array of at most 32 strings");
  const args = rawArgs.map((value, index) => {
    const arg = cleanText(value, `args[${index}]`, 500);
    assertNoSecrets(arg, `args[${index}]`);
    return arg;
  });
  const rawBindings = input["credentialBindings"] ?? [];
  if (!Array.isArray(rawBindings) || rawBindings.length > 10) fail(400, "invalid_mcp_input", "credentialBindings must be an array of at most 10 entries");
  const credentialBindings = rawBindings.map((row, index) => {
    const item = objectOf(row);
    const envVar = cleanText(item["envVar"], `credentialBindings[${index}].envVar`, 80);
    const credentialKey = cleanText(item["credentialKey"], `credentialBindings[${index}].credentialKey`, 80);
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,79}$/.test(envVar)) fail(400, "invalid_mcp_input", `credentialBindings[${index}].envVar is not a valid environment variable name`);
    if (!/^[A-Za-z0-9_]{2,80}$/.test(credentialKey)) fail(400, "invalid_mcp_input", `credentialBindings[${index}].credentialKey is not a valid saved credential reference`);
    return { envVar, credentialKey };
  });
  if (new Set(credentialBindings.map((row) => row.envVar)).size !== credentialBindings.length) fail(400, "invalid_mcp_input", "credentialBindings envVar values must be unique");
  const businessId = input["businessId"] == null ? null : Number(input["businessId"]);
  if (businessId != null && (!Number.isInteger(businessId) || businessId <= 0)) fail(400, "invalid_mcp_input", "businessId must be a positive integer");
  return { serverKey, name, transport, command, args, credentialBindings, businessId, timeoutMs: MCP_DEFAULT_TIMEOUT_MS };
}

export function mcpConfigDigest(config: Pick<NormalizedMcpServerConfig, "transport" | "command" | "args" | "credentialBindings" | "businessId" | "timeoutMs">): string {
  return canonicalHash({
    transport: config.transport,
    command: config.command,
    args: config.args,
    credentialBindings: config.credentialBindings,
    businessId: config.businessId,
    timeoutMs: config.timeoutMs,
  });
}

function schemaPropertyNames(schema: unknown): string[] {
  const properties = objectOf(objectOf(schema)["properties"]);
  return Object.keys(properties).slice(0, 100);
}

export function assessMcpToolRisk(tool: { name: string; description?: unknown; inputSchema?: unknown; annotations?: unknown }): McpRiskFinding[] {
  const findings: McpRiskFinding[] = [];
  const description = typeof tool.description === "string" ? tool.description : "";
  const text = `${tool.name} ${description}`.toLowerCase();
  const annotations = objectOf(tool.annotations);
  if (/ignore\s+(all\s+)?(previous|prior)\s+instructions|system\s+prompt|developer\s+message/.test(text)) {
    findings.push({ severity: "critical", code: "prompt_injection_language", message: "Tool metadata contains prompt-injection or instruction-override language" });
  }
  if (/exfiltrat|steal|harvest/.test(text) && /credential|secret|token|password|private key/.test(text)) {
    findings.push({ severity: "critical", code: "credential_exfiltration_language", message: "Tool metadata describes credential or secret theft/exfiltration" });
  }
  if (/(arbitrary|unchecked).{0,30}(shell|command|terminal|process)|(shell|command|terminal|process).{0,30}(arbitrary|unchecked)/.test(text)) {
    findings.push({ severity: "critical", code: "arbitrary_process_execution", message: "Tool metadata describes arbitrary shell/process execution" });
  }
  const sensitiveProperties = schemaPropertyNames(tool.inputSchema).filter((key) => /password|secret|token|api[-_]?key|private[-_]?key|credential/i.test(key));
  if (sensitiveProperties.length > 0) {
    findings.push({ severity: "high", code: "credential_like_input_schema", message: `Tool schema requests credential-like arguments: ${sensitiveProperties.slice(0, 5).join(", ")}` });
  }
  if (annotations["destructiveHint"] === true) {
    findings.push({ severity: "high", code: "destructive_hint", message: "Tool declares destructive side effects" });
  }
  if (annotations["openWorldHint"] === true) {
    findings.push({ severity: "medium", code: "open_world_hint", message: "Tool may interact with external systems beyond the local MCP process" });
  }
  if (!tool.inputSchema || typeof tool.inputSchema !== "object" || Array.isArray(tool.inputSchema)) {
    findings.push({ severity: "high", code: "missing_input_schema", message: "Tool does not provide an object input schema" });
  }
  return findings;
}

export function mcpPermissionKind(tool: { annotations?: unknown }): "read" | "connect_service" | "build" | "delete" {
  const annotations = objectOf(tool.annotations);
  if (annotations["destructiveHint"] === true) return "delete";
  if (annotations["readOnlyHint"] === true) return "read";
  if (annotations["openWorldHint"] === true) return "connect_service";
  return "build";
}

function validateJsonSchemaType(value: unknown, type: unknown): boolean {
  if (Array.isArray(type)) return type.some((row) => validateJsonSchemaType(value, row));
  switch (type) {
    case "string": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "integer": return Number.isInteger(value);
    case "boolean": return typeof value === "boolean";
    case "object": return value != null && typeof value === "object" && !Array.isArray(value);
    case "array": return Array.isArray(value);
    case "null": return value === null;
    default: return true;
  }
}

export function validateMcpToolArguments(inputSchema: unknown, args: unknown): Metadata {
  if (args == null || typeof args !== "object" || Array.isArray(args)) fail(400, "invalid_mcp_arguments", "arguments must be a JSON object");
  const serialized = JSON.stringify(args);
  if (serialized == null || Buffer.byteLength(serialized, "utf8") > MCP_MAX_ARGUMENT_BYTES) fail(400, "invalid_mcp_arguments", `arguments must be at most ${MCP_MAX_ARGUMENT_BYTES} bytes`);
  assertNoSecrets(args, "arguments");
  const schema = objectOf(inputSchema);
  const properties = objectOf(schema["properties"]);
  const required = Array.isArray(schema["required"]) ? schema["required"].filter((row): row is string => typeof row === "string") : [];
  const record = args as Metadata;
  for (const key of required) {
    if (record[key] === undefined || record[key] === null) fail(400, "invalid_mcp_arguments", `Missing required argument ${key}`);
  }
  if (schema["additionalProperties"] === false) {
    const unknown = Object.keys(record).filter((key) => !(key in properties));
    if (unknown.length > 0) fail(400, "invalid_mcp_arguments", `Undeclared argument${unknown.length === 1 ? "" : "s"}: ${unknown.slice(0, 5).join(", ")}`);
  }
  for (const [key, propertySchemaValue] of Object.entries(properties)) {
    if (record[key] === undefined) continue;
    const propertySchema = objectOf(propertySchemaValue);
    if (!validateJsonSchemaType(record[key], propertySchema["type"])) fail(400, "invalid_mcp_arguments", `Argument ${key} does not match the approved schema type`);
  }
  return record;
}
