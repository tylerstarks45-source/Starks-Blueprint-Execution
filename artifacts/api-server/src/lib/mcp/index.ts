import { and, desc, eq, inArray } from "drizzle-orm";
import { db, mcpAuditEvents, mcpExecutions, mcpServers, mcpToolDefinitions, type McpServer, type McpToolDefinition } from "@workspace/db";
import { redactComputeSensitiveMaterial } from "../compute/security";
import { businessConnectorScope, connectorCredentialFingerprint, loadConnectorCredentials } from "../connector-actions";
import { boundedText, errorResult, fail, objectOf, publicId, stableJson, validateAdaptBusinessScope, type ErrorResult, type Metadata } from "../adapt/shared";
import {
  MCP_CONTRACT_VERSION,
  MCP_MAX_RESULT_BYTES,
  assessMcpToolRisk,
  canonicalHash,
  mcpConfigDigest,
  mcpPermissionKind,
  normalizeMcpServerConfig,
  validateMcpToolArguments,
  type McpCredentialBinding,
  type NormalizedMcpServerConfig,
  type McpRiskFinding,
} from "./security";
import { McpStdioClient, type McpInitializeInfo } from "./stdio-client";

export * from "./security";

function jsonArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? value as T[] : [];
}

function boundedRedactedJson(value: unknown, maxBytes = MCP_MAX_RESULT_BYTES): unknown {
  const redacted = redactComputeSensitiveMaterial(value);
  const serialized = stableJson(redacted ?? {});
  if (Buffer.byteLength(serialized, "utf8") <= maxBytes) return redacted ?? {};
  return { truncated: true, originalBytes: Buffer.byteLength(serialized, "utf8"), contentOmittedToAvoidPersistingUnreviewedLargeOutput: true };
}

function sanitizedError(error: unknown): string {
  const row = errorResult(error);
  return String(redactComputeSensitiveMaterial(row.error) ?? row.error).slice(0, 1000);
}

function configFromRow(row: McpServer): NormalizedMcpServerConfig {
  return {
    serverKey: row.serverKey,
    name: row.name,
    transport: "stdio",
    command: row.command,
    args: jsonArray<string>(row.args),
    credentialBindings: jsonArray<McpCredentialBinding>(row.credentialBindings),
    businessId: row.businessId,
    timeoutMs: 10_000,
  };
}

async function audit(input: {
  userId: number;
  serverDbId?: number | null;
  toolDefinitionDbId?: number | null;
  executionDbId?: number | null;
  eventType: string;
  severity?: "info" | "warning" | "security";
  summary: string;
  details?: unknown;
}, client: Pick<typeof db, "insert"> = db): Promise<void> {
  await client.insert(mcpAuditEvents).values({
    auditEventId: publicId("mcp_audit"),
    userId: input.userId,
    serverDbId: input.serverDbId ?? null,
    toolDefinitionDbId: input.toolDefinitionDbId ?? null,
    executionDbId: input.executionDbId ?? null,
    eventType: input.eventType.slice(0, 100),
    severity: input.severity ?? "info",
    summary: input.summary.slice(0, 1000),
    details: objectOf(redactComputeSensitiveMaterial(input.details ?? {})),
  });
}

async function requireServer(userId: number, ref: string): Promise<McpServer> {
  const numeric = Number(ref);
  const clauses = Number.isInteger(numeric) && numeric > 0
    ? and(eq(mcpServers.userId, userId), eq(mcpServers.id, numeric))
    : and(eq(mcpServers.userId, userId), eq(mcpServers.serverId, ref));
  const [server] = await db.select().from(mcpServers).where(clauses).limit(1);
  if (!server) fail(404, "mcp_server_not_found", "MCP server not found");
  return server;
}

async function requireTool(userId: number, ref: string): Promise<McpToolDefinition> {
  const numeric = Number(ref);
  const clauses = Number.isInteger(numeric) && numeric > 0
    ? and(eq(mcpToolDefinitions.userId, userId), eq(mcpToolDefinitions.id, numeric))
    : and(eq(mcpToolDefinitions.userId, userId), eq(mcpToolDefinitions.toolDefinitionId, ref));
  const [tool] = await db.select().from(mcpToolDefinitions).where(clauses).limit(1);
  if (!tool) fail(404, "mcp_tool_not_found", "MCP tool definition not found");
  return tool;
}

function requireConfigApproved(server: McpServer): void {
  if (server.status === "revoked") fail(409, "mcp_server_revoked", "MCP server approval has been revoked");
  if (!server.approvedConfigDigest || server.approvedConfigDigest !== server.configDigest) {
    fail(409, "mcp_config_not_approved", "The exact MCP server configuration requires explicit owner approval before process launch");
  }
}

async function credentialEnvironment(server: McpServer): Promise<{ env: Record<string, string>; fingerprint: string | null }> {
  const config = configFromRow(server);
  if (config.credentialBindings.length === 0) return { env: {}, fingerprint: null };
  const scope = await businessConnectorScope(server.userId, server.businessId);
  if (!scope) fail(404, "business_not_found", "MCP credential scope is unavailable for this server");
  const keys = config.credentialBindings.map((row) => row.credentialKey);
  const credentials = await loadConnectorCredentials(scope, keys);
  const missing = keys.filter((key) => !credentials[key]);
  if (missing.length > 0) fail(412, "mcp_credential_missing", `Saved credential reference${missing.length === 1 ? "" : "s"} missing or disconnected: ${missing.join(", ")}`);
  const scopedCredentials = Object.fromEntries(keys.map((key) => [key, credentials[key]!]));
  return {
    env: Object.fromEntries(config.credentialBindings.map((row) => [row.envVar, credentials[row.credentialKey]!])),
    fingerprint: connectorCredentialFingerprint(scope, scopedCredentials),
  };
}

function requireCurrentCredentialFingerprint(server: McpServer, fingerprint: string | null): void {
  if ((server.approvedCredentialFingerprint ?? null) !== fingerprint) {
    fail(409, "mcp_credential_changed", "MCP server credential state changed after approval; renewed owner approval is required");
  }
}

async function launchServer(server: McpServer, credentialState?: { env: Record<string, string>; fingerprint: string | null }) {
  requireConfigApproved(server);
  const config = configFromRow(server);
  const credentials = credentialState ?? await credentialEnvironment(server);
  requireCurrentCredentialFingerprint(server, credentials.fingerprint);
  return McpStdioClient.launch({
    command: config.command,
    args: config.args,
    credentialEnv: credentials.env,
    timeoutMs: config.timeoutMs,
  });
}

function publicServer(server: McpServer): Metadata {
  return {
    contractVersion: MCP_CONTRACT_VERSION,
    id: server.id,
    serverId: server.serverId,
    serverKey: server.serverKey,
    name: server.name,
    transport: server.transport,
    command: server.command,
    args: server.args,
    credentialBindings: server.credentialBindings,
    businessId: server.businessId,
    configDigest: server.configDigest,
    approvedConfigDigest: server.approvedConfigDigest,
    approvedCredentialFingerprint: server.approvedCredentialFingerprint,
    credentialFingerprintBound: server.approvedCredentialFingerprint != null,
    configApproved: server.approvedConfigDigest === server.configDigest,
    status: server.status,
    protocolVersion: server.protocolVersion,
    serverName: server.serverName,
    serverVersion: server.serverVersion,
    identityDigest: server.identityDigest,
    trustedIdentityDigest: server.trustedIdentityDigest,
    identityReviewRequired: server.identityReviewRequired,
    toolDefinitionsDigest: server.toolDefinitionsDigest,
    discoveryStatus: server.discoveryStatus,
    healthStatus: server.healthStatus,
    availability: server.availability,
    sandboxProfile: server.sandboxProfile,
    lastDiscoveredAt: server.lastDiscoveredAt,
    lastHealthCheckAt: server.lastHealthCheckAt,
    lastError: server.lastError,
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
  };
}

function publicTool(tool: McpToolDefinition): Metadata {
  return {
    id: tool.id,
    toolDefinitionId: tool.toolDefinitionId,
    serverDbId: tool.serverDbId,
    toolName: tool.toolName,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: tool.annotations,
    definitionHash: tool.definitionHash,
    approvedDefinitionHash: tool.approvedDefinitionHash,
    definitionPinned: tool.approvedDefinitionHash === tool.definitionHash,
    status: tool.status,
    riskFindings: tool.riskFindings,
    approvalRequiredReason: tool.approvalRequiredReason,
    approvedAt: tool.approvedAt,
    successCount: tool.successCount,
    failureCount: tool.failureCount,
    firstSeenAt: tool.firstSeenAt,
    lastSeenAt: tool.lastSeenAt,
    changedAt: tool.changedAt,
  };
}

function mcpIdentityDigest(initialize: McpInitializeInfo): string {
  return canonicalHash({
    protocolVersion: initialize.protocolVersion,
    serverName: initialize.serverName,
    serverVersion: initialize.serverVersion,
    capabilities: initialize.capabilities,
  });
}

function normalizeDiscoveredTool(tool: Record<string, unknown>): { name: string; description: string; inputSchema: Metadata; annotations: Metadata; riskFindings: McpRiskFinding[]; definitionHash: string } {
  const name = boundedText(tool["name"], "tool name", 120);
  const description = typeof tool["description"] === "string" ? tool["description"].slice(0, 4000) : "";
  const inputSchema = objectOf(tool["inputSchema"] ?? tool["input_schema"]);
  const annotations = objectOf(tool["annotations"]);
  const riskFindings = assessMcpToolRisk({ name, description, inputSchema, annotations });
  const definitionHash = canonicalHash({ name, description, inputSchema, annotations });
  return { name, description, inputSchema, annotations, riskFindings, definitionHash };
}

async function assertCredentialBindingsExclusive(userId: number, config: NormalizedMcpServerConfig, excludeServerDbId?: number): Promise<void> {
  const keys = new Set(config.credentialBindings.map((row) => row.credentialKey));
  if (keys.size === 0) return;
  const rows = await db.select({ id: mcpServers.id, serverKey: mcpServers.serverKey, status: mcpServers.status, credentialBindings: mcpServers.credentialBindings })
    .from(mcpServers).where(eq(mcpServers.userId, userId)).limit(100);
  for (const row of rows) {
    if (row.id === excludeServerDbId || row.status === "revoked") continue;
    const overlapping = jsonArray<McpCredentialBinding>(row.credentialBindings).filter((binding) => keys.has(binding.credentialKey)).map((binding) => binding.credentialKey);
    if (overlapping.length > 0) {
      fail(409, "mcp_credential_scope_conflict", `Saved credential reference${overlapping.length === 1 ? "" : "s"} already scoped to MCP server ${row.serverKey}: ${[...new Set(overlapping)].join(", ")}`);
    }
  }
}

export async function registerMcpServer(userId: number, input: Metadata): Promise<Metadata> {
  const config = normalizeMcpServerConfig(input);
  if (config.businessId != null) await validateAdaptBusinessScope(userId, config.businessId);
  const digest = mcpConfigDigest(config);
  const [existing] = await db.select().from(mcpServers).where(and(eq(mcpServers.userId, userId), eq(mcpServers.serverKey, config.serverKey))).limit(1);
  await assertCredentialBindingsExclusive(userId, config, existing?.id);
  const now = new Date();
  if (!existing) {
    const [server] = await db.insert(mcpServers).values({
      serverId: publicId("mcp_srv"),
      serverKey: config.serverKey,
      userId,
      businessId: config.businessId,
      name: config.name,
      transport: config.transport,
      command: config.command,
      args: config.args,
      credentialBindings: config.credentialBindings,
      configDigest: digest,
      status: "registered",
      sandboxProfile: {
        type: "constrained_process_sandbox",
        shell: false,
        inheritedEnvironment: false,
        credentialInjection: "declared_saved_credential_references_only",
        ephemeralWorkingDirectory: true,
        timeoutMs: config.timeoutMs,
        osMandatoryIsolation: false,
        directNodeEntrypointPermissionModel: "enabled_when_node_launches_an_absolute_script_path",
      },
      metadata: { registrationSource: "owner_api" },
    }).returning();
    await audit({ userId, serverDbId: server.id, eventType: "server_registered", summary: `MCP server ${config.name} registered without launching`, details: { serverId: server.serverId, configDigest: digest } });
    return { server: publicServer(server), duplicate: false, launched: false };
  }

  const changed = existing.configDigest !== digest;
  const [server] = await db.update(mcpServers).set({
    businessId: config.businessId,
    name: config.name,
    transport: config.transport,
    command: config.command,
    args: config.args,
    credentialBindings: config.credentialBindings,
    configDigest: digest,
    ...(changed ? {
      approvedConfigDigest: null,
      approvedCredentialFingerprint: null,
      configApprovedByUserId: null,
      configApprovedAt: null,
      trustedIdentityDigest: null,
      identityReviewRequired: false,
      status: existing.status === "revoked" ? "revoked" : "registered",
      discoveryStatus: "not_started",
    } : {}),
    updatedAt: now,
  }).where(eq(mcpServers.id, existing.id)).returning();
  if (changed) {
    await db.update(mcpToolDefinitions).set({ status: "changed", changedAt: now, updatedAt: now })
      .where(and(eq(mcpToolDefinitions.serverDbId, existing.id), inArray(mcpToolDefinitions.status, ["discovered", "approved", "quarantined"])));
  }
  await audit({
    userId,
    serverDbId: existing.id,
    eventType: changed ? "server_config_changed" : "server_registration_refreshed",
    severity: changed ? "warning" : "info",
    summary: changed ? "MCP server configuration changed; prior launch approval invalidated" : "MCP server registration refreshed",
    details: { serverId: existing.serverId, previousDigest: existing.configDigest, configDigest: digest, approvalInvalidated: changed },
  });
  return { server: publicServer(server!), duplicate: true, changed, launched: false };
}

export async function approveMcpServerConfig(userId: number, serverRef: string, input: Metadata): Promise<Metadata> {
  const server = await requireServer(userId, serverRef);
  if (input["confirm"] !== true) fail(400, "mcp_confirmation_required", "confirm:true is required to approve the exact MCP server configuration");
  if (server.status === "revoked") fail(409, "mcp_server_revoked", "MCP server approval has been revoked");
  const credentialState = await credentialEnvironment(server);
  const [updated] = await db.update(mcpServers).set({
    approvedConfigDigest: server.configDigest,
    approvedCredentialFingerprint: credentialState.fingerprint,
    configApprovedByUserId: userId,
    configApprovedAt: new Date(),
    status: "config_approved",
    trustedIdentityDigest: server.identityDigest ?? server.trustedIdentityDigest,
    identityReviewRequired: false,
    updatedAt: new Date(),
  }).where(and(eq(mcpServers.id, server.id), eq(mcpServers.userId, userId))).returning();
  await audit({ userId, serverDbId: server.id, eventType: "server_config_approved", summary: "Exact MCP server configuration approved by owner", details: { serverId: server.serverId, configDigest: server.configDigest } });
  return { server: publicServer(updated!), approved: true };
}

export async function discoverMcpServerTools(userId: number, serverRef: string): Promise<Metadata> {
  const existing = await requireServer(userId, serverRef);
  requireConfigApproved(existing);
  let launched: Awaited<ReturnType<typeof launchServer>> | null = null;
  try {
    launched = await launchServer(existing);
    const initialize = launched.initialize;
    const tools = await launched.client.listTools();
    const now = new Date();
    const identityDigest = mcpIdentityDigest(initialize);
    const identityChanged = existing.trustedIdentityDigest != null && existing.trustedIdentityDigest !== identityDigest;
    const rows = tools.map(normalizeDiscoveredTool);
    if (new Set(rows.map((row) => row.name)).size !== rows.length) fail(502, "mcp_duplicate_tool_names", "MCP server returned duplicate tool names");
    const digest = canonicalHash(rows.map((row) => ({ name: row.name, definitionHash: row.definitionHash })).sort((a, b) => a.name.localeCompare(b.name)));

    const result = await db.transaction(async (tx) => {
      const persisted: McpToolDefinition[] = [];
      for (const row of rows) {
        const [existingTool] = await tx.select().from(mcpToolDefinitions).where(and(eq(mcpToolDefinitions.serverDbId, existing.id), eq(mcpToolDefinitions.toolName, row.name))).limit(1);
        const critical = row.riskFindings.some((finding) => finding.severity === "critical");
        const approvalReason = critical
          ? "Automatically quarantined: critical malicious-tool indicators must be rejected, not approved"
          : row.riskFindings.some((finding) => finding.severity === "high")
            ? "High-risk tool requires explicit security-review confirmation before approval"
            : "Exact pinned tool definition requires explicit owner approval before execution";
        if (!existingTool) {
          const [inserted] = await tx.insert(mcpToolDefinitions).values({
            toolDefinitionId: publicId("mcp_tool"),
            serverDbId: existing.id,
            userId,
            toolName: row.name,
            description: row.description,
            inputSchema: row.inputSchema,
            annotations: row.annotations,
            definitionHash: row.definitionHash,
            status: critical ? "quarantined" : "discovered",
            riskFindings: row.riskFindings,
            approvalRequiredReason: approvalReason,
            firstSeenAt: now,
            lastSeenAt: now,
          }).returning();
          persisted.push(inserted!);
          await audit({ userId, serverDbId: existing.id, toolDefinitionDbId: inserted!.id, eventType: critical ? "tool_quarantined" : "tool_discovered", severity: critical ? "security" : "info", summary: critical ? `MCP tool ${row.name} automatically quarantined` : `MCP tool ${row.name} discovered`, details: { definitionHash: row.definitionHash, riskFindings: row.riskFindings } }, tx);
          continue;
        }
        let status = existingTool.status;
        let changedAt = existingTool.changedAt;
        if (existingTool.definitionHash !== row.definitionHash) {
          status = critical ? "quarantined" : "changed";
          changedAt = now;
        } else if (critical && existingTool.status !== "rejected") {
          status = "quarantined";
        }
        const [updated] = await tx.update(mcpToolDefinitions).set({
          description: row.description,
          inputSchema: row.inputSchema,
          annotations: row.annotations,
          definitionHash: row.definitionHash,
          status,
          riskFindings: row.riskFindings,
          approvalRequiredReason: approvalReason,
          lastSeenAt: now,
          changedAt,
          updatedAt: now,
        }).where(eq(mcpToolDefinitions.id, existingTool.id)).returning();
        persisted.push(updated!);
        if (existingTool.definitionHash !== row.definitionHash) {
          await audit({ userId, serverDbId: existing.id, toolDefinitionDbId: existingTool.id, eventType: "tool_definition_changed", severity: "warning", summary: `MCP tool ${row.name} material definition changed; renewed review required`, details: { previousHash: existingTool.definitionHash, definitionHash: row.definitionHash, previousApprovedHash: existingTool.approvedDefinitionHash } }, tx);
        }
      }
      const names = rows.map((row) => row.name);
      const prior = await tx.select().from(mcpToolDefinitions).where(eq(mcpToolDefinitions.serverDbId, existing.id));
      for (const missing of prior.filter((row) => !names.includes(row.toolName) && row.status !== "removed")) {
        await tx.update(mcpToolDefinitions).set({ status: "removed", changedAt: now, updatedAt: now }).where(eq(mcpToolDefinitions.id, missing.id));
        await audit({ userId, serverDbId: existing.id, toolDefinitionDbId: missing.id, eventType: "tool_removed", severity: "warning", summary: `MCP tool ${missing.toolName} no longer advertised`, details: { definitionHash: missing.definitionHash } }, tx);
      }
      const status = identityChanged ? "review_required" : "discovered";
      const [server] = await tx.update(mcpServers).set({
        protocolVersion: initialize.protocolVersion,
        serverName: initialize.serverName,
        serverVersion: initialize.serverVersion,
        serverInstructions: initialize.instructions,
        capabilities: initialize.capabilities,
        identityDigest,
        trustedIdentityDigest: existing.trustedIdentityDigest ?? identityDigest,
        identityReviewRequired: identityChanged,
        toolDefinitionsDigest: digest,
        discoveryStatus: "completed",
        healthStatus: identityChanged ? "degraded" : "healthy",
        status: existing.status === "revoked" ? "revoked" : status,
        lastDiscoveredAt: now,
        lastHealthCheckAt: now,
        lastError: null,
        availability: {
          lastDiscoverySucceeded: true,
          toolCount: rows.length,
          approvedToolCount: persisted.filter((row) => row.status === "approved" && row.approvedDefinitionHash === row.definitionHash).length,
          quarantinedToolCount: persisted.filter((row) => row.status === "quarantined").length,
        },
        updatedAt: now,
      }).where(eq(mcpServers.id, existing.id)).returning();
      await audit({ userId, serverDbId: existing.id, eventType: identityChanged ? "server_identity_changed" : "tool_discovery_completed", severity: identityChanged ? "security" : "info", summary: identityChanged ? "MCP server identity changed; renewed owner review required" : "MCP tool discovery completed", details: { serverId: existing.serverId, identityDigest, trustedIdentityDigest: existing.trustedIdentityDigest ?? identityDigest, toolCount: rows.length, toolDefinitionsDigest: digest } }, tx);
      return { server: server!, tools: persisted, identityChanged, initialize };
    });
    return {
      server: publicServer(result.server),
      tools: result.tools.map(publicTool),
      discovery: {
        contractVersion: MCP_CONTRACT_VERSION,
        initialized: true,
        toolCount: result.tools.length,
        identityChanged: result.identityChanged,
        renewedReviewRequired: result.identityChanged,
        noExecutionPerformed: true,
      },
    };
  } catch (error) {
    const message = sanitizedError(error);
    await db.update(mcpServers).set({ discoveryStatus: "failed", healthStatus: "unhealthy", lastError: message, lastHealthCheckAt: new Date(), updatedAt: new Date() }).where(eq(mcpServers.id, existing.id));
    await audit({ userId, serverDbId: existing.id, eventType: "tool_discovery_failed", severity: "warning", summary: "MCP tool discovery failed", details: { error: message } });
    if (error && typeof error === "object" && "status" in error) throw error;
    fail(502, "mcp_discovery_failed", message);
  } finally {
    if (launched) await launched.client.close();
  }
  throw new Error("unreachable");
}

export async function listMcpServers(userId: number): Promise<Metadata> {
  const rows = await db.select().from(mcpServers).where(eq(mcpServers.userId, userId)).orderBy(desc(mcpServers.updatedAt)).limit(100);
  return { contractVersion: MCP_CONTRACT_VERSION, servers: rows.map(publicServer) };
}

export async function getMcpServerDetail(userId: number, serverRef: string): Promise<Metadata> {
  const server = await requireServer(userId, serverRef);
  const tools = await db.select().from(mcpToolDefinitions).where(eq(mcpToolDefinitions.serverDbId, server.id)).orderBy(mcpToolDefinitions.toolName).limit(200);
  return { server: publicServer(server), tools: tools.map(publicTool) };
}

function criticalFindings(tool: McpToolDefinition): McpRiskFinding[] {
  return jsonArray<McpRiskFinding>(tool.riskFindings).filter((row) => row?.severity === "critical");
}

export async function approveMcpTool(userId: number, toolRef: string, input: Metadata): Promise<Metadata> {
  const tool = await requireTool(userId, toolRef);
  if (tool.status === "rejected") fail(409, "mcp_tool_rejected", "Rejected MCP tools cannot be approved; rediscovery after a material definition change is required");
  const critical = criticalFindings(tool);
  if (critical.length > 0) fail(403, "mcp_malicious_tool_rejected", `MCP tool is quarantined for critical security indicators: ${critical.map((row) => row.code).join(", ")}`);
  const highRisk = jsonArray<McpRiskFinding>(tool.riskFindings).some((row) => row?.severity === "high");
  if ((highRisk || tool.status === "quarantined") && input["confirmSecurityReview"] !== true) {
    fail(400, "mcp_security_review_required", "confirmSecurityReview:true is required for high-risk or quarantined MCP tool approval");
  }
  if (!["discovered", "changed", "quarantined", "approved"].includes(tool.status)) fail(409, "mcp_tool_not_approvable", `MCP tool status ${tool.status} is not approvable`);
  const [updated] = await db.update(mcpToolDefinitions).set({
    status: "approved",
    approvedDefinitionHash: tool.definitionHash,
    approvedByUserId: userId,
    approvedAt: new Date(),
    updatedAt: new Date(),
  }).where(and(eq(mcpToolDefinitions.id, tool.id), eq(mcpToolDefinitions.userId, userId))).returning();
  await audit({ userId, serverDbId: tool.serverDbId, toolDefinitionDbId: tool.id, eventType: "tool_definition_approved", summary: `Exact MCP tool definition ${tool.toolName} approved`, details: { definitionHash: tool.definitionHash, securityReviewConfirmed: input["confirmSecurityReview"] === true } });
  return { tool: publicTool(updated!), approved: true };
}

export async function rejectMcpTool(userId: number, toolRef: string, input: Metadata): Promise<Metadata> {
  const tool = await requireTool(userId, toolRef);
  const reason = boundedText(input["reason"] ?? "Rejected by owner", "reason", 500);
  const [updated] = await db.update(mcpToolDefinitions).set({ status: "rejected", updatedAt: new Date() }).where(and(eq(mcpToolDefinitions.id, tool.id), eq(mcpToolDefinitions.userId, userId))).returning();
  await audit({ userId, serverDbId: tool.serverDbId, toolDefinitionDbId: tool.id, eventType: "tool_rejected", severity: "security", summary: `MCP tool ${tool.toolName} rejected`, details: { reason, definitionHash: tool.definitionHash } });
  return { tool: publicTool(updated!), rejected: true };
}

async function denyExecution(userId: number, server: McpServer | null, tool: McpToolDefinition | null, code: string, message: string, status = 409): Promise<never> {
  await audit({ userId, serverDbId: server?.id ?? null, toolDefinitionDbId: tool?.id ?? null, eventType: "tool_execution_denied", severity: "security", summary: message, details: { code } });
  fail(status, code, message);
}

export async function executeMcpTool(userId: number, toolRef: string, input: Metadata): Promise<Metadata> {
  const tool = await requireTool(userId, toolRef);
  const [server] = await db.select().from(mcpServers).where(and(eq(mcpServers.id, tool.serverDbId), eq(mcpServers.userId, userId))).limit(1);
  if (!server) fail(404, "mcp_server_not_found", "MCP server not found");
  if (server.status === "revoked") return denyExecution(userId, server, tool, "mcp_server_revoked", "MCP server approval has been revoked");
  if (!server.approvedConfigDigest || server.approvedConfigDigest !== server.configDigest) return denyExecution(userId, server, tool, "mcp_config_not_approved", "MCP server configuration is not owner-approved", 409);
  let executionCredentialState: { env: Record<string, string>; fingerprint: string | null };
  try {
    executionCredentialState = await credentialEnvironment(server);
  } catch (error) {
    return denyExecution(userId, server, tool, error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "mcp_credential_unavailable", sanitizedError(error), error && typeof error === "object" && "status" in error && typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 409);
  }
  if ((server.approvedCredentialFingerprint ?? null) !== executionCredentialState.fingerprint) {
    return denyExecution(userId, server, tool, "mcp_credential_changed", "MCP server credential state changed after approval; renewed owner approval is required", 409);
  }
  if (server.identityReviewRequired || server.status === "review_required") return denyExecution(userId, server, tool, "mcp_identity_review_required", "MCP server identity changed and requires renewed owner review", 409);
  if (criticalFindings(tool).length > 0 || tool.status === "quarantined") return denyExecution(userId, server, tool, "mcp_malicious_tool_rejected", "Malicious or quarantined MCP tools cannot execute", 403);
  if (tool.status === "rejected") return denyExecution(userId, server, tool, "mcp_tool_rejected", "Rejected MCP tools cannot execute", 403);
  if (tool.status !== "approved" || !tool.approvedDefinitionHash || tool.approvedDefinitionHash !== tool.definitionHash) {
    return denyExecution(userId, server, tool, "mcp_tool_not_approved", "The exact current MCP tool definition requires renewed owner approval before execution", 403);
  }
  const args = validateMcpToolArguments(tool.inputSchema, input["arguments"] ?? {});
  const argumentsHash = canonicalHash(args);
  const permissionMapping = {
    actionKind: mcpPermissionKind({ annotations: tool.annotations }),
    approvalMode: "owner_approved_exact_tool_definition",
    approvedDefinitionHash: tool.approvedDefinitionHash,
    approvedConfigDigest: server.approvedConfigDigest,
    credentialScope: jsonArray<McpCredentialBinding>(server.credentialBindings).map((row) => ({ envVar: row.envVar, credentialKey: row.credentialKey, valueIncluded: false })),
    sandbox: "constrained_process_sandbox",
  };
  const startedAt = new Date();
  const [execution] = await db.insert(mcpExecutions).values({
    executionId: publicId("mcp_exec"),
    serverDbId: server.id,
    toolDefinitionDbId: tool.id,
    userId,
    businessId: server.businessId,
    toolName: tool.toolName,
    status: "running",
    argumentsHash,
    argumentsRedacted: objectOf(boundedRedactedJson(args, 10_000)),
    permissionMapping,
    startedAt,
  }).returning();
  await audit({ userId, serverDbId: server.id, toolDefinitionDbId: tool.id, executionDbId: execution!.id, eventType: "tool_execution_started", summary: `Approved MCP tool ${tool.toolName} execution started`, details: { argumentsHash, permissionMapping } });

  let launched: Awaited<ReturnType<typeof launchServer>> | null = null;
  const started = Date.now();
  try {
    launched = await launchServer(server, executionCredentialState);
    const liveIdentityDigest = mcpIdentityDigest(launched.initialize);
    if (!server.trustedIdentityDigest || liveIdentityDigest !== server.trustedIdentityDigest) {
      fail(409, "mcp_server_identity_changed", "The live MCP server identity differs from the trusted reviewed identity; renewed discovery and owner approval are required");
    }
    const advertised = await launched.client.listTools();
    const currentTool = advertised.find((row) => row["name"] === tool.toolName);
    if (!currentTool) fail(409, "mcp_tool_no_longer_available", "The approved MCP tool is no longer advertised by the server; renewed discovery and owner review are required");
    const currentDefinition = normalizeDiscoveredTool(currentTool);
    if (currentDefinition.definitionHash !== tool.approvedDefinitionHash) {
      fail(409, "mcp_tool_definition_changed", "The live MCP tool definition differs from the exact owner-approved definition; renewed discovery and owner approval are required");
    }
    const result = await launched.client.callTool(tool.toolName, args);
    const completedAt = new Date();
    const durationMs = Date.now() - started;
    const redactedResult = boundedRedactedJson(result);
    const [updated] = await db.update(mcpExecutions).set({ status: "completed", result: objectOf(redactedResult), durationMs, completedAt, updatedAt: completedAt }).where(eq(mcpExecutions.id, execution!.id)).returning();
    await db.update(mcpToolDefinitions).set({ successCount: tool.successCount + 1, lastSuccessfulExecutionAt: completedAt, updatedAt: completedAt }).where(eq(mcpToolDefinitions.id, tool.id));
    await db.update(mcpServers).set({ healthStatus: "healthy", lastHealthCheckAt: completedAt, lastError: null, updatedAt: completedAt }).where(eq(mcpServers.id, server.id));
    await audit({ userId, serverDbId: server.id, toolDefinitionDbId: tool.id, executionDbId: execution!.id, eventType: "tool_execution_completed", summary: `Approved MCP tool ${tool.toolName} execution completed`, details: { durationMs, argumentsHash } });
    return { execution: updated, result: redactedResult, executionEvidence: { contractVersion: MCP_CONTRACT_VERSION, approvedDefinitionPinned: true, processLaunched: true, automaticRetry: false, credentialValuesReturned: false } };
  } catch (error) {
    const known = errorResult(error);
    const message = sanitizedError(error);
    const completedAt = new Date();
    const timeout = /timed out/i.test(message);
    const denied = known.status >= 400 && known.status < 500;
    await db.update(mcpExecutions).set({ status: timeout ? "timeout" : denied ? "denied" : "failed", error: message, durationMs: Date.now() - started, completedAt, updatedAt: completedAt }).where(eq(mcpExecutions.id, execution!.id));
    await db.update(mcpToolDefinitions).set({ failureCount: tool.failureCount + 1, lastFailureAt: completedAt, updatedAt: completedAt }).where(eq(mcpToolDefinitions.id, tool.id));
    await db.update(mcpServers).set({ healthStatus: denied ? server.healthStatus : "degraded", lastHealthCheckAt: completedAt, lastError: message, updatedAt: completedAt }).where(eq(mcpServers.id, server.id));
    await audit({ userId, serverDbId: server.id, toolDefinitionDbId: tool.id, executionDbId: execution!.id, eventType: timeout ? "tool_execution_timeout" : denied ? "tool_execution_denied" : "tool_execution_failed", severity: denied ? "security" : "warning", summary: `Approved MCP tool ${tool.toolName} execution ${denied ? "denied" : "failed"}`, details: { error: message, automaticRetry: false } });
    if (denied) throw error;
    fail(timeout ? 504 : 502, timeout ? "mcp_execution_timeout" : "mcp_execution_failed", message);
  } finally {
    if (launched) await launched.client.close();
  }
  throw new Error("unreachable");
}

export async function checkMcpServerHealth(userId: number, serverRef: string): Promise<Metadata> {
  const server = await requireServer(userId, serverRef);
  requireConfigApproved(server);
  let launched: Awaited<ReturnType<typeof launchServer>> | null = null;
  const started = Date.now();
  try {
    launched = await launchServer(server);
    const tools = await launched.client.listTools();
    const now = new Date();
    const [updated] = await db.update(mcpServers).set({ healthStatus: "healthy", lastHealthCheckAt: now, lastError: null, updatedAt: now }).where(eq(mcpServers.id, server.id)).returning();
    await audit({ userId, serverDbId: server.id, eventType: "server_health_checked", summary: "MCP server health check succeeded", details: { durationMs: Date.now() - started, advertisedToolCount: tools.length } });
    return { server: publicServer(updated!), healthy: true, durationMs: Date.now() - started, advertisedToolCount: tools.length };
  } catch (error) {
    const message = sanitizedError(error);
    const now = new Date();
    const [updated] = await db.update(mcpServers).set({ healthStatus: "unhealthy", lastHealthCheckAt: now, lastError: message, updatedAt: now }).where(eq(mcpServers.id, server.id)).returning();
    await audit({ userId, serverDbId: server.id, eventType: "server_health_failed", severity: "warning", summary: "MCP server health check failed", details: { error: message } });
    return { server: publicServer(updated!), healthy: false, error: message };
  } finally {
    if (launched) await launched.client.close();
  }
}

export async function revokeMcpServer(userId: number, serverRef: string, input: Metadata): Promise<Metadata> {
  const server = await requireServer(userId, serverRef);
  const reason = boundedText(input["reason"] ?? "Revoked by owner", "reason", 500);
  const [updated] = await db.update(mcpServers).set({ status: "revoked", updatedAt: new Date() }).where(and(eq(mcpServers.id, server.id), eq(mcpServers.userId, userId))).returning();
  await audit({ userId, serverDbId: server.id, eventType: "server_revoked", severity: "security", summary: "MCP server approval revoked", details: { reason, destructiveHistoryDeletionNotPerformed: true } });
  return { server: publicServer(updated!), revoked: true };
}

export async function listMcpAuditEvents(userId: number, serverRef?: string): Promise<Metadata> {
  const server = serverRef ? await requireServer(userId, serverRef) : null;
  const rows = await db.select().from(mcpAuditEvents)
    .where(server ? and(eq(mcpAuditEvents.userId, userId), eq(mcpAuditEvents.serverDbId, server.id)) : eq(mcpAuditEvents.userId, userId))
    .orderBy(desc(mcpAuditEvents.id)).limit(200);
  return { contractVersion: MCP_CONTRACT_VERSION, auditEvents: rows };
}
