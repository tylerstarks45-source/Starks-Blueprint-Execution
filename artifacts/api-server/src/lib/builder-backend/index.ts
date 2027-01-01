// Phase 30 next-generation Builder backend. This is a composition layer over
// Unified Workspace, Builder Runtime sessions, ASH, OpenRouter, custom integrations
// and Phase 29 engineering workspaces; it does not replace those systems.
import { and, desc, eq, sql } from "drizzle-orm";
import {
  db,
  builderEvents,
  builderSessions,
  businessProjects,
  chatSessionsTable,
  engineeringWorkspaces,
  factoryBuilds,
  factoryDeployments,
  openrouterUsageTable,
  pendingApprovalsTable,
  runtimeRegistry,
} from "@workspace/db";
import { freezeBusinessContext, resolveBusinessContext } from "../business-context";
import { listConnectionProfiles } from "../connections-hub/hub-lifecycle-engine";
import { listProviders } from "../connections-hub/hub-registry-engine";
import { createProject, listProjects } from "../unified-workspace/project-lifecycle-engine";
import type { ProjectType } from "../unified-workspace/types";
import {
  ENGINEERING_OPERATION_TYPES,
  createEngineeringWorkspace,
  executeEngineeringOperation,
  getEngineeringGitSummary,
  getEngineeringWorkspaceDetail,
  listEngineeringWorkspaceFiles,
  readEngineeringWorkspaceFile,
  type EngineeringOperationType,
} from "../software-engineering";
import { deployCanonicalFactoryBuild, executeCanonicalFactoryBuild, rollbackCanonicalFactoryDeployment } from "../architectural-consolidation";
import { runAshTurn, type AgentStep } from "../ash-agent";
import { buildAshSystemPrompt } from "../ash-agent/context";
import { complete, type ChatMessage } from "../openrouter";
import { chainFor } from "../models";
import { listIntegrations } from "../custom-integrations";
import { executeApprovedAction, isExecutableApproval } from "../approval-executor";
import { onApprovalResolved } from "../ash-missions";
import { settleOperationsTaskApprovalDecision } from "../operations-lifecycle";
import { ASH_LIVE_PATH, ASH_LIVE_SUBPROTOCOL, AVATAR_STATES, DEFAULT_VOICE, LIVE_VOICES, cueForReply, toSpokenText } from "../ash-live/protocol";

export const BUILDER_CONTRACT_VERSION = "builder-backend/v1";
export const BUILDER_PARTICLE_STATES = [
  "listening", "speaking", "thinking", "researching", "planning", "building", "testing", "debugging", "deploying", "monitoring", "waiting_for_approval", "completed", "error", "idle",
] as const;

type BuilderSessionRow = typeof builderSessions.$inferSelect;
type Metadata = Record<string, unknown>;

const READ_ONLY_OPERATIONS = new Set<EngineeringOperationType>(["inspect_workspace", "analyze_dependencies", "inspect_logs", "review_code", "security_scan", "performance_review"]);
const builderExecutionControllers = new Map<number, AbortController>();
const builderChatControllers = new Map<number, AbortController>();

function particleForOperation(type: EngineeringOperationType): string {
  if (type === "analyze_dependencies" || type === "inspect_workspace") return "researching";
  if (type === "plan_implementation") return "planning";
  if (type === "run_tests" || type === "browser_test") return "testing";
  if (type === "debug_failure" || type === "inspect_logs") return "debugging";
  if (type === "prepare_deployment" || type === "sync_factory_revision") return "deploying";
  if (type === "review_code" || type === "security_scan" || type === "performance_review") return "thinking";
  return "building";
}

function metadataOf(session: BuilderSessionRow): Metadata {
  return session.metadata && typeof session.metadata === "object" && !Array.isArray(session.metadata) ? session.metadata as Metadata : {};
}

function stateObject(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

async function updateBuilderMetadata(session: BuilderSessionRow, patch: Metadata): Promise<BuilderSessionRow> {
  const patchWithContract = { ...patch, contractVersion: BUILDER_CONTRACT_VERSION };
  // JSONB concatenation is atomic and preserves keys written concurrently by a
  // simultaneous chat/control request while a long-running engineering command
  // is only updating its own activeWork/particle keys.
  const [updated] = await db.update(builderSessions).set({
    metadata: sql`coalesce(${builderSessions.metadata}, '{}'::jsonb) || ${JSON.stringify(patchWithContract)}::jsonb`,
    lastActivityAt: new Date(),
  }).where(eq(builderSessions.id, session.id)).returning();
  const fallbackMetadata = { ...metadataOf(session), ...patchWithContract };
  return updated ?? { ...session, metadata: fallbackMetadata };
}

async function recordBuilderEvent(input: {
  session: BuilderSessionRow;
  eventType: string;
  summary: string;
  particleState?: string;
  severity?: "info" | "warn" | "error" | "critical";
  progress?: number | null;
  details?: Metadata;
}) {
  const details = {
    contractVersion: BUILDER_CONTRACT_VERSION,
    particleState: input.particleState ?? metadataOf(input.session).particleState ?? "idle",
    progress: input.progress ?? null,
    visualizationDependency: false,
    ...(input.details ?? {}),
  };
  await db.insert(builderEvents).values({
    sessionId: input.session.id,
    userId: input.session.userId,
    builderType: input.session.builderType,
    eventType: input.eventType,
    severity: input.severity ?? "info",
    summary: input.summary,
    details,
  });
}

export function builderVisualizationMetadata() {
  return {
    contractVersion: BUILDER_CONTRACT_VERSION,
    runtimeDependency: false,
    particleStates: BUILDER_PARTICLE_STATES,
    voiceTiming: {
      listening: { minMs: 250, pulseMs: 900 },
      speaking: { minMs: 400, syllableMs: 90 },
      thinking: { minMs: 300, orbitMs: 1400 },
      researching: { minMs: 500, orbitMs: 1100 },
      planning: { minMs: 350, orbitMs: 1300 },
      building: { minMs: 400, pulseMs: 700 },
      testing: { minMs: 400, pulseMs: 650 },
      debugging: { minMs: 450, pulseMs: 800 },
      deploying: { minMs: 500, pulseMs: 1000 },
      monitoring: { minMs: 1000, pulseMs: 1600 },
      waiting_for_approval: { minMs: 500, pulseMs: 1800 },
      completed: { minMs: 600, settleMs: 900 },
      error: { minMs: 500, alertMs: 500 },
      idle: { minMs: 1000, driftMs: 2400 },
    },
    animationChannels: ["position", "scale", "opacity", "hue", "pulse", "orbit", "trail"],
    ashLive: {
      path: ASH_LIVE_PATH,
      subprotocol: ASH_LIVE_SUBPROTOCOL,
      voices: LIVE_VOICES,
      defaultVoice: DEFAULT_VOICE,
      avatarStates: AVATAR_STATES,
      stateMapping: {
        listening: "listening", speaking: "speaking", thinking: "thinking", researching: "thinking", planning: "thinking",
        building: "thinking", testing: "thinking", debugging: "thinking", deploying: "thinking", monitoring: "idle",
        waiting_for_approval: "listening", completed: "idle", error: "idle", idle: "idle",
      },
    },
    accessibility: { reducedMotionFallback: "static-state-label", textAlternativeRequired: true },
  };
}

export async function createBuilderProject(userId: number, input: {
  name: string;
  projectType: ProjectType;
  businessId?: number;
  description?: string;
  tags?: string[];
  metadata?: Metadata;
}) {
  if (input.businessId != null) {
    const context = await resolveBusinessContext({ userId, businessId: input.businessId });
    if (!context) return { error: "Business not found", status: 404 } as const;
  }
  const project = await createProject({
    userId,
    businessId: input.businessId,
    projectName: input.name,
    projectType: input.projectType,
    description: input.description,
    tags: input.tags,
    metadata: { ...(input.metadata ?? {}), builderContractVersion: BUILDER_CONTRACT_VERSION, compatibility: "SBEP_DATA adapter preserved" },
  });
  return { project } as const;
}

export async function listBuilderProjects(userId: number, businessId?: number) {
  return listProjects(userId, businessId);
}

async function reconcileInterruptedSessionWork(session: BuilderSessionRow): Promise<BuilderSessionRow> {
  const metadata = metadataOf(session);
  const staleWork = metadata.activeWork && !builderExecutionControllers.has(session.id);
  const staleConversation = metadata.activeConversation && !builderChatControllers.has(session.id);
  if (!staleWork && !staleConversation) return session;
  const recovery = {
    detectedAt: new Date().toISOString(),
    interruptedWork: staleWork ? metadata.activeWork : null,
    interruptedConversation: staleConversation ? metadata.activeConversation : null,
    reason: "session recovered after the owning execution was no longer active",
  };
  const updated = await updateBuilderMetadata(session, {
    activeWork: staleWork ? null : metadata.activeWork,
    activeConversation: staleConversation ? null : metadata.activeConversation,
    particleState: "error",
    lastRecovery: recovery,
  });
  await recordBuilderEvent({ session: updated, eventType: "session_work_recovered", summary: "Interrupted Builder work was reconciled during session recovery", particleState: "error", severity: "warn", details: recovery });
  return updated;
}

export async function getBuilderSession(userId: number, sessionId: number): Promise<BuilderSessionRow | null> {
  const [session] = await db.select().from(builderSessions).where(and(eq(builderSessions.id, sessionId), eq(builderSessions.userId, userId))).limit(1);
  return session ? reconcileInterruptedSessionWork(session) : null;
}

async function projectForSession(userId: number, session: BuilderSessionRow) {
  if (session.projectId == null) return null;
  const [project] = await db.select().from(businessProjects).where(and(eq(businessProjects.id, session.projectId), eq(businessProjects.userId, userId))).limit(1);
  return project ?? null;
}

export async function startBuilderSession(userId: number, input: {
  projectId: number;
  businessId?: number;
  agentMode?: string;
  model?: string;
  reasoning?: Metadata;
  repositoryUrl?: string;
}) {
  const [project] = await db.select().from(businessProjects).where(and(eq(businessProjects.id, input.projectId), eq(businessProjects.userId, userId))).limit(1);
  if (!project) return { error: "Project not found", status: 404 } as const;
  if (input.businessId != null && project.businessId !== input.businessId) return { error: "Project does not belong to the verified business context", status: 409 } as const;
  const businessId = input.businessId ?? project.businessId ?? undefined;
  let verifiedBusinessContext = null;
  if (businessId != null) {
    const context = await resolveBusinessContext({ userId, businessId });
    if (!context) return { error: "Business not found", status: 404 } as const;
    if (project.businessId != null && project.businessId !== businessId) return { error: "Project does not belong to the verified business context", status: 409 } as const;
    verifiedBusinessContext = freezeBusinessContext(context);
  }
  const [build] = await db.select().from(factoryBuilds).where(and(eq(factoryBuilds.projectId, project.id), eq(factoryBuilds.userId, userId))).orderBy(desc(factoryBuilds.updatedAt)).limit(1);
  const [existingWorkspace] = await db.select().from(engineeringWorkspaces).where(and(eq(engineeringWorkspaces.projectId, project.id), eq(engineeringWorkspaces.userId, userId), eq(engineeringWorkspaces.status, "active"))).orderBy(desc(engineeringWorkspaces.updatedAt)).limit(1);
  let workspace = existingWorkspace;
  if (!workspace) {
    const created = await createEngineeringWorkspace({
      userId,
      businessId,
      projectId: project.id,
      factoryBuildId: build?.id,
      name: `${project.projectName} Builder Workspace`,
      repositoryUrl: input.repositoryUrl,
      networkPolicy: input.repositoryUrl ? "public-git" : "isolated",
    });
    if (!created.workspace) return { error: created.error ?? "Workspace creation failed", status: created.status ?? 400 } as const;
    workspace = created.workspace;
  }
  const metadata: Metadata = {
    contractVersion: BUILDER_CONTRACT_VERSION,
    compatibility: "SBEP_DATA adapter preserved",
    engineeringWorkspaceId: workspace.id,
    factoryBuildId: workspace.factoryBuildId ?? build?.id ?? null,
    particleState: "idle",
    agentMode: input.agentMode ?? "business",
    model: input.model ?? null,
    reasoning: input.reasoning ?? { depth: "standard", maxSteps: 4, verbosity: "concise" },
    tasks: [],
    pendingInstructions: [],
    activeWork: null,
    researchProgress: null,
    ...(verifiedBusinessContext ? { businessContext: verifiedBusinessContext } : {}),
  };
  const [session] = await db.insert(builderSessions).values({
    userId,
    builderType: "software_engineering",
    projectId: project.id,
    businessId: businessId ?? null,
    assetId: build?.assetId ?? null,
    sessionState: "active",
    metadata,
  }).returning();
  await db.insert(runtimeRegistry).values({
    sessionId: session.id,
    userId,
    builderType: "software_engineering",
    assetId: build?.assetId ?? null,
    sessionState: "active",
    hasUnsavedWork: false,
    isPublishReady: false,
  }).onConflictDoNothing();
  await recordBuilderEvent({ session, eventType: "session_started", summary: "Unified Builder engineering session started", particleState: "idle", progress: 0, details: { projectId: project.id, engineeringWorkspaceId: workspace.id } });
  return { session, project, workspace } as const;
}

async function ensureSessionWorkspace(userId: number, session: BuilderSessionRow) {
  const workspaceId = Number(metadataOf(session).engineeringWorkspaceId ?? 0);
  if (workspaceId) {
    const detail = await getEngineeringWorkspaceDetail(userId, workspaceId);
    if (detail) return detail;
  }
  if (session.projectId == null) throw new Error("Builder session has no project");
  const [workspace] = await db.select().from(engineeringWorkspaces).where(and(eq(engineeringWorkspaces.projectId, session.projectId), eq(engineeringWorkspaces.userId, userId), eq(engineeringWorkspaces.status, "active"))).orderBy(desc(engineeringWorkspaces.updatedAt)).limit(1);
  if (!workspace) throw new Error("Engineering workspace not found");
  await updateBuilderMetadata(session, { engineeringWorkspaceId: workspace.id, factoryBuildId: workspace.factoryBuildId ?? null });
  const detail = await getEngineeringWorkspaceDetail(userId, workspace.id);
  if (!detail) throw new Error("Engineering workspace not found");
  return detail;
}

export async function executeBuilderOperation(userId: number, sessionId: number, type: EngineeringOperationType, input: Metadata = {}, idempotencyKey?: string) {
  if (!ENGINEERING_OPERATION_TYPES.includes(type)) return { error: "Unsupported Builder engineering operation", status: 400 } as const;
  const session = await getBuilderSession(userId, sessionId);
  if (!session) return { error: "Builder session not found", status: 404 } as const;
  if (session.sessionState === "ended") return { error: "Builder session has been cancelled or ended", status: 409 } as const;
  if (session.sessionState === "paused" && !READ_ONLY_OPERATIONS.has(type)) return { error: "Builder session is paused; resume it before starting mutation or execution work", status: 409 } as const;
  if (metadataOf(session).activeWork) return { error: "Another authorized Builder operation is already active; inspect progress or pause/cancel instead of starting conflicting work", status: 409 } as const;
  const detail = await ensureSessionWorkspace(userId, session);
  const particleState = particleForOperation(type);
  const work = { operationType: type, startedAt: new Date().toISOString(), inputKeys: Object.keys(input), idempotencyKeyPresent: Boolean(idempotencyKey) };
  const controller = new AbortController();
  builderExecutionControllers.set(sessionId, controller);
  const activePatch = JSON.stringify({ activeWork: work, particleState, contractVersion: BUILDER_CONTRACT_VERSION });
  const [activeSession] = await db.update(builderSessions).set({
    metadata: sql`coalesce(${builderSessions.metadata}, '{}'::jsonb) || ${activePatch}::jsonb`,
    lastActivityAt: new Date(),
  }).where(and(
    eq(builderSessions.id, session.id),
    sql`(${builderSessions.metadata}->'activeWork' is null or ${builderSessions.metadata}->'activeWork' = 'null'::jsonb)`,
    sql`(${builderSessions.metadata}->'activeConversation' is null or ${builderSessions.metadata}->'activeConversation' = 'null'::jsonb)`,
  )).returning();
  if (!activeSession) {
    builderExecutionControllers.delete(sessionId);
    return { error: "Another authorized Builder operation is already active; inspect progress or pause/cancel instead of starting conflicting work", status: 409 } as const;
  }
  try {
    await recordBuilderEvent({ session: activeSession, eventType: `${type}_started`, summary: `${type} started`, particleState, progress: 0, details: { operationType: type, progressBasis: "lifecycle_event" } });
  } catch (error) {
    await updateBuilderMetadata(activeSession, { activeWork: null, particleState: "error", lastOperationType: type }).catch(() => activeSession);
    if (builderExecutionControllers.get(sessionId) === controller) builderExecutionControllers.delete(sessionId);
    throw error;
  }
  let result: Awaited<ReturnType<typeof executeEngineeringOperation>>;
  try {
    result = await executeEngineeringOperation(userId, detail.workspace.id, type, input, idempotencyKey, { signal: controller.signal });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Builder operation failed";
    const failedSession = await updateBuilderMetadata(activeSession, { activeWork: null, particleState: "error", lastOperationType: type });
    if (builderExecutionControllers.get(sessionId) === controller) builderExecutionControllers.delete(sessionId);
    await recordBuilderEvent({ session: failedSession, eventType: `${type}_error`, summary: `${type} failed before completion`, particleState: "error", severity: "error", details: { operationType: type, error: message } });
    throw error;
  }
  const operation = result.operation;
  const status = operation?.status === "succeeded" ? "completed" : operation?.status === "failed" ? "error" : "idle";
  const finishedSession = await updateBuilderMetadata(activeSession, { activeWork: null, particleState: status, lastOperationType: type });
  if (builderExecutionControllers.get(sessionId) === controller) builderExecutionControllers.delete(sessionId);
  await recordBuilderEvent({
    session: finishedSession,
    eventType: `${type}_${operation?.status ?? "rejected"}`,
    summary: `${type} ${operation?.status ?? "rejected"}`,
    particleState: status,
    severity: operation?.status === "failed" || result.error ? "error" : "info",
    progress: operation?.status === "succeeded" ? 100 : null,
    details: { operationType: type, operationId: operation?.id ?? null, error: operation?.error ?? result.error ?? null },
  });
  return { ...result, session: finishedSession } as const;
}

export async function writeBuilderFile(userId: number, sessionId: number, input: { path: string; content?: string; append?: string; replacements?: Array<{ find: string; replace: string }> }) {
  return executeBuilderOperation(userId, sessionId, "apply_changes", { files: [input] });
}

export async function readBuilderFile(userId: number, sessionId: number, relativePath: string) {
  const session = await getBuilderSession(userId, sessionId);
  if (!session) return null;
  const detail = await ensureSessionWorkspace(userId, session);
  return readEngineeringWorkspaceFile(userId, detail.workspace.id, relativePath);
}

export async function listBuilderFiles(userId: number, sessionId: number, query?: string) {
  const session = await getBuilderSession(userId, sessionId);
  if (!session) return null;
  const detail = await ensureSessionWorkspace(userId, session);
  return listEngineeringWorkspaceFiles(userId, detail.workspace.id, query);
}


export async function getBuilderGitSummary(userId: number, sessionId: number) {
  const session = await getBuilderSession(userId, sessionId);
  if (!session) return null;
  const detail = await ensureSessionWorkspace(userId, session);
  return getEngineeringGitSummary(userId, detail.workspace.id);
}

function latestOperation(operations: Array<Record<string, unknown>>, type: string) {
  return operations.find((operation) => operation.operationType === type) ?? null;
}

export async function getBuilderState(userId: number, sessionId: number) {
  const session = await getBuilderSession(userId, sessionId);
  if (!session) return null;
  const project = await projectForSession(userId, session);
  const detail = await ensureSessionWorkspace(userId, session);
  const [events, files, integrations, approvals, connectionProfiles, connectionProviders] = await Promise.all([
    db.select().from(builderEvents).where(eq(builderEvents.sessionId, session.id)).orderBy(desc(builderEvents.createdAt)).limit(100),
    listEngineeringWorkspaceFiles(userId, detail.workspace.id).catch(() => null),
    listIntegrations(userId, session.businessId).catch(() => []),
    db.select().from(pendingApprovalsTable).where(and(eq(pendingApprovalsTable.userId, userId), sql`(${pendingApprovalsTable.businessId} is null or ${pendingApprovalsTable.businessId} = ${session.businessId ?? -1})`)).orderBy(desc(pendingApprovalsTable.createdAt)).limit(50),
    listConnectionProfiles(userId).catch(() => []),
    listProviders().catch(() => []),
  ]);
  const providerById = new Map(connectionProviders.map((provider) => [provider.id, provider]));
  const universalConnectionRows = connectionProfiles.map((profile) => {
    const provider = providerById.get(profile.providerId);
    return { ...profile, providerName: provider?.providerName ?? null, domain: provider?.domain ?? null, providerStatus: provider?.status ?? null };
  });
  const operations = detail.operations as unknown as Array<Record<string, unknown>>;
  const [cost] = await db.select({
    totalTokens: sql<number>`coalesce(sum(${openrouterUsageTable.totalTokens}),0)::int`,
    actualCost: sql<string>`coalesce(sum(${openrouterUsageTable.actualCost}),0)::text`,
    estimatedCost: sql<string>`coalesce(sum(${openrouterUsageTable.estimatedCost}),0)::text`,
    requests: sql<number>`count(*)::int`,
  }).from(openrouterUsageTable).where(and(
    eq(openrouterUsageTable.userId, userId),
    project ? eq(openrouterUsageTable.projectId, String(project.id)) : sql`true`,
  ));
  const buildId = (detail.workspace.factoryBuildId ?? Number(metadataOf(session).factoryBuildId ?? 0)) || null;
  const [build, deployments] = buildId ? await Promise.all([
    db.select().from(factoryBuilds).where(eq(factoryBuilds.id, buildId)).limit(1).then((rows) => rows[0] ?? null),
    db.select().from(factoryDeployments).where(eq(factoryDeployments.buildId, buildId)).orderBy(desc(factoryDeployments.createdAt)).limit(20),
  ]) : [null, []];
  const metadata = metadataOf(session);
  const chatSessionId = Number(metadata.chatSessionId ?? 0);
  const [chatSession] = chatSessionId ? await db.select().from(chatSessionsTable).where(and(eq(chatSessionsTable.id, chatSessionId), eq(chatSessionsTable.userId, userId))).limit(1) : [];
  return {
    contractVersion: BUILDER_CONTRACT_VERSION,
    session,
    project,
    workspace: detail.workspace,
    projectSelection: { selectedProjectId: project?.id ?? null, projects: project ? [project] : [] },
    fileExplorer: { files: files?.files ?? [], fileCount: files?.fileCount ?? 0, truncated: files?.truncated ?? false },
    codeEditor: { selectedFile: metadata.selectedFile ?? null, workspaceId: detail.workspace.id },
    repository: { branchName: detail.workspace.branchName, repositoryUrl: detail.workspace.repositoryUrl, statusOperation: latestOperation(operations, "run_terminal") },
    engineering: { operations: detail.operations, artifacts: detail.artifacts },
    tasks: Array.isArray(metadata.tasks) ? metadata.tasks : [],
    agentActivity: events,
    liveBuildProgress: events.filter((event) => typeof (event.details as Metadata)?.progress === "number").slice(0, 30),
    researchProgress: metadata.researchProgress ?? null,
    applicationPreviews: operations.filter((operation) => ["start_preview", "browser_test", "stop_preview"].includes(String(operation.operationType))).slice(0, 10),
    browserTesting: latestOperation(operations, "browser_test"),
    testResults: latestOperation(operations, "run_tests"),
    errors: detail.operations.filter((operation) => operation.status === "failed").slice(0, 20),
    debugging: latestOperation(operations, "debug_failure"),
    codeReview: {
      review: latestOperation(operations, "review_code"),
      security: latestOperation(operations, "security_scan"),
      performance: latestOperation(operations, "performance_review"),
    },
    deployment: { build, deployments, preparation: latestOperation(operations, "prepare_deployment") },
    integrations,
    universalConnections: {
      connections: universalConnectionRows,
      connectedCount: universalConnectionRows.filter((row) => row.status === "connected").length,
      availableProviderCount: connectionProviders.length,
      credentialValuesExposed: false,
    },
    modelSelection: { selectedModel: metadata.model ?? null, agentMode: metadata.agentMode ?? "business" },
    reasoningSettings: metadata.reasoning ?? { depth: "standard", maxSteps: 4, verbosity: "concise" },
    costTracking: cost ?? { totalTokens: 0, actualCost: "0", estimatedCost: "0", requests: 0 },
    versionHistory: { currentVersion: build?.currentVersion ?? null, sourceDigest: build?.sourceDigest ?? null, checkpoints: operations.filter((operation) => operation.operationType === "git_commit").slice(0, 20) },
    checkpoints: operations.filter((operation) => operation.operationType === "git_commit" && operation.status === "succeeded").slice(0, 20),
    rollback: { availableDeploymentCount: deployments.length, deployments: deployments.slice(0, 5) },
    approvals,
    control: { state: session.sessionState, pauseResumeCancellationSupported: true, activeWork: metadata.activeWork ?? null, activeConversation: metadata.activeConversation ?? null },
    persistentSession: { recoverable: true, sessionId: session.id, startedAt: session.startedAt, lastActivityAt: session.lastActivityAt },
    chatSession: chatSession ?? null,
    visualization: {
      particleState: metadata.particleState ?? "idle",
      supportedStates: BUILDER_PARTICLE_STATES,
      runtimeDependency: false,
      latestEvent: events[0] ?? null,
    },
  };
}


export async function addBuilderTask(userId: number, sessionId: number, input: { title: string; instructions?: string; ownerApprovalRequired?: boolean }) {
  const session = await getBuilderSession(userId, sessionId);
  if (!session) return null;
  const metadata = metadataOf(session);
  const tasks = Array.isArray(metadata.tasks) ? [...metadata.tasks] as Array<Record<string, unknown>> : [];
  const task = {
    id: `builder-task-${sessionId}-${tasks.length + 1}`,
    title: input.title,
    instructions: input.instructions ?? "",
    ownerApprovalRequired: input.ownerApprovalRequired === true,
    status: "queued",
    createdAt: new Date().toISOString(),
  };
  tasks.push(task);
  const updated = await updateBuilderMetadata(session, { tasks });
  await recordBuilderEvent({ session: updated, eventType: "task_created", summary: `Builder task queued: ${input.title}`, particleState: "planning", details: { task } });
  return { task, session: updated } as const;
}


export async function updateBuilderTaskStatus(userId: number, sessionId: number, taskId: string, status: "queued" | "running" | "completed" | "cancelled" | "failed") {
  const session = await getBuilderSession(userId, sessionId);
  if (!session) return null;
  const metadata = metadataOf(session);
  const tasks = Array.isArray(metadata.tasks) ? [...metadata.tasks] as Array<Record<string, unknown>> : [];
  const index = tasks.findIndex((task) => task.id === taskId);
  if (index < 0) return { error: "Builder task not found", status: 404 } as const;
  tasks[index] = { ...tasks[index], status, updatedAt: new Date().toISOString() };
  const updated = await updateBuilderMetadata(session, { tasks });
  await recordBuilderEvent({ session: updated, eventType: "task_status_updated", summary: `Builder task ${taskId} marked ${status}`, particleState: status === "running" ? "building" : status === "completed" ? "completed" : status === "failed" ? "error" : "idle", details: { taskId, status } });
  return { task: tasks[index], session: updated } as const;
}

export async function updateBuilderSettings(userId: number, sessionId: number, input: { model?: string | null; agentMode?: string; reasoning?: Metadata; selectedFile?: string | null }) {
  const session = await getBuilderSession(userId, sessionId);
  if (!session) return null;
  const patch: Metadata = {};
  if (input.model !== undefined) patch.model = input.model;
  if (input.agentMode !== undefined) patch.agentMode = input.agentMode;
  if (input.reasoning !== undefined) patch.reasoning = input.reasoning;
  if (input.selectedFile !== undefined) patch.selectedFile = input.selectedFile;
  const updated = await updateBuilderMetadata(session, patch);
  await recordBuilderEvent({ session: updated, eventType: "settings_updated", summary: "Builder model/editor settings updated", particleState: metadataOf(updated).particleState as string | undefined, details: { settings: patch } });
  return updated;
}

export async function controlBuilderSession(userId: number, sessionId: number, action: "pause" | "resume" | "cancel") {
  const session = await getBuilderSession(userId, sessionId);
  if (!session) return null;
  if (action === "pause" && session.sessionState !== "active") return { error: "Only an active Builder session can be paused", status: 409 } as const;
  if (action === "resume" && session.sessionState !== "paused") return { error: "Only a paused Builder session can be resumed", status: 409 } as const;
  if (action === "cancel" && session.sessionState === "ended") return { error: "Builder session is already ended", status: 409 } as const;
  const nextState = action === "pause" ? "paused" : action === "resume" ? "active" : "ended";
  const particleState = action === "cancel" ? "completed" : "idle";
  const stateGuard = action === "cancel"
    ? sql`${builderSessions.sessionState} <> 'ended'`
    : eq(builderSessions.sessionState, session.sessionState);
  const [updated] = await db.update(builderSessions).set({
    sessionState: nextState,
    endedAt: action === "cancel" ? new Date() : null,
    lastActivityAt: new Date(),
  }).where(and(eq(builderSessions.id, session.id), stateGuard)).returning();
  if (!updated) return { error: "Builder session control state changed concurrently", status: 409 } as const;
  await db.update(runtimeRegistry).set({ sessionState: nextState, updatedAt: new Date() }).where(eq(runtimeRegistry.sessionId, sessionId));
  if (action === "cancel") {
    builderExecutionControllers.get(sessionId)?.abort();
    builderChatControllers.get(sessionId)?.abort();
  }
  const withMetadata = await updateBuilderMetadata(updated, { cancellationRequested: action === "cancel", particleState });
  const eventType = action === "pause" ? "session_paused" : action === "resume" ? "session_resumed" : "session_cancelled";
  await recordBuilderEvent({ session: withMetadata, eventType, summary: `Builder session ${action} requested`, particleState, details: { action, activeWorkAtRequest: metadataOf(session).activeWork ?? null } });
  return { session: withMetadata } as const;
}

function controlIntent(message: string): "pause" | "resume" | "cancel" | null {
  const normalized = message.trim();
  if (/^(please\s+)?(cancel|stop|abort)(\s+(everything|work|the work))?\b/i.test(normalized)) return "cancel";
  if (/^(please\s+)?(pause|hold work|wait)(\s+(work|the work))?\b/i.test(normalized)) return "pause";
  if (/^(please\s+)?(resume|continue work|unpause)\b/i.test(normalized)) return "resume";
  return null;
}

export async function sendBuilderChat(userId: number, sessionId: number, message: string) {
  const session = await getBuilderSession(userId, sessionId);
  if (!session) return null;
  let workingSession = session;
  const intent = controlIntent(message);
  let controlResult: unknown = null;
  if (intent) {
    controlResult = await controlBuilderSession(userId, sessionId, intent);
    if (controlResult && typeof controlResult === "object" && "session" in controlResult) workingSession = controlResult.session as BuilderSessionRow;
  }
  const currentMetadata = metadataOf(workingSession);
  let activeWork = currentMetadata.activeWork ?? null;
  const modificationIntent = /\b(change|modify|add|fix|build|implement|edit|update)\b/i.test(message);
  const pendingInstructions = Array.isArray(currentMetadata.pendingInstructions) ? [...currentMetadata.pendingInstructions] as unknown[] : [];
  let queuedInstruction = false;
  if (activeWork && modificationIntent && !intent) {
    pendingInstructions.push({ message, queuedAt: new Date().toISOString(), reason: "mutation requested while authorized work is active" });
    if (pendingInstructions.length > 20) pendingInstructions.splice(0, pendingInstructions.length - 20);
    queuedInstruction = true;
    workingSession = await updateBuilderMetadata(workingSession, { pendingInstructions });
  }

  let chatSessionId = Number(metadataOf(workingSession).chatSessionId ?? 0);
  let chatRow = chatSessionId ? (await db.select().from(chatSessionsTable).where(and(eq(chatSessionsTable.id, chatSessionId), eq(chatSessionsTable.userId, userId))).limit(1))[0] : null;
  if (!chatRow) {
    [chatRow] = await db.insert(chatSessionsTable).values({ userId, title: `Builder session ${sessionId}`, stateJson: "{}", messageCount: 0, phase: "builder" }).returning();
    workingSession = await updateBuilderMetadata(workingSession, { chatSessionId: chatRow.id });
    chatSessionId = chatRow.id;
  }
  const state = stateObject(chatRow.stateJson);
  const priorMessages = (Array.isArray(state.messages) ? state.messages : []) as ChatMessage[];
  const project = await projectForSession(userId, workingSession);
  const workspaceDetail = await ensureSessionWorkspace(userId, workingSession);
  await recordBuilderEvent({ session: workingSession, eventType: "conversation_listening", summary: "Builder received a user message", particleState: "listening", details: { queuedInstruction } });
  const chatController = new AbortController();
  const conversationClaim = { startedAt: new Date().toISOString(), toolsEnabled: false };
  const conversationPatch = JSON.stringify({ activeConversation: conversationClaim, particleState: "thinking", contractVersion: BUILDER_CONTRACT_VERSION });
  const [claimedSession] = await db.update(builderSessions).set({
    metadata: sql`coalesce(${builderSessions.metadata}, '{}'::jsonb) || ${conversationPatch}::jsonb`,
    lastActivityAt: new Date(),
  }).where(and(
    eq(builderSessions.id, sessionId),
    sql`(${builderSessions.metadata}->'activeConversation' is null or ${builderSessions.metadata}->'activeConversation' = 'null'::jsonb)`,
  )).returning();
  if (!claimedSession) {
    if (builderChatControllers.get(sessionId) === chatController) builderChatControllers.delete(sessionId);
    return { error: "Another Builder conversation turn is already active; wait for ASH to finish responding", status: 409 } as const;
  }
  workingSession = claimedSession;
  builderChatControllers.set(sessionId, chatController);
  try {
  activeWork = metadataOf(workingSession).activeWork ?? activeWork;
  if (activeWork && modificationIntent && !intent && !queuedInstruction) {
    pendingInstructions.push({ message, queuedAt: new Date().toISOString(), reason: "mutation requested while authorized work is active" });
    if (pendingInstructions.length > 20) pendingInstructions.splice(0, pendingInstructions.length - 20);
    queuedInstruction = true;
    workingSession = await updateBuilderMetadata(workingSession, { pendingInstructions });
  }
  const canUseTools = workingSession.sessionState === "active" && !queuedInstruction && !activeWork;
  if (canUseTools) {
    workingSession = await updateBuilderMetadata(workingSession, { activeConversation: { ...conversationClaim, toolsEnabled: true } });
  }
  const builderContractPrompt = [
    "You are ASH inside the SGG next-generation Builder.",
    `Verified context: user=${userId}, business=${workingSession.businessId ?? "none"}, project=${project?.id ?? "none"}, engineeringWorkspace=${workspaceDetail.workspace.id}.`,
    "Answer the user while respecting the current session control state. You may use governed software_engineering tools only when the session is active and the request requires engineering work.",
    activeWork ? `Authorized work is active: ${JSON.stringify(activeWork)}. Do not claim it is finished; report live state and coordinate safely.` : "No engineering operation is currently active.",
    queuedInstruction ? "The user's modification was queued as a conflicting/pending instruction instead of silently changing active work." : "No conflicting modification was queued.",
  ].join("\n");
  const systemPrompt = await buildAshSystemPrompt({
    userId,
    message,
    surface: "builder",
    businessId: workingSession.businessId,
    spoken: false,
    extra: `\n\n${builderContractPrompt}`,
  });
  await recordBuilderEvent({ session: workingSession, eventType: "conversation_thinking", summary: "ASH is reasoning about the Builder message", particleState: "thinking", progress: 0, details: { progressBasis: "lifecycle_event", toolsEnabled: canUseTools } });
  let result: Awaited<ReturnType<typeof runAshTurn>>;
  try {
    result = await runAshTurn({
      userId,
      message,
      history: priorMessages.slice(-12).filter((row): row is { role: "user" | "assistant"; content: string } => row.role === "user" || row.role === "assistant"),
      mode: String(metadataOf(workingSession).agentMode ?? "business"),
      systemPrompt,
      models: typeof metadataOf(workingSession).model === "string" ? [metadataOf(workingSession).model as string] : undefined,
      maxSteps: Number((metadataOf(workingSession).reasoning as Metadata | undefined)?.maxSteps ?? 4),
      toolNames: canUseTools ? ["software_engineering", "research"] : [],
      businessId: workingSession.businessId,
      projectId: project?.id ?? null,
      preserveStepArgs: true,
      signal: chatController.signal,
    });
  } catch (error) {
    const messageText = error instanceof Error ? error.message : "ASH Builder conversation failed";
    await recordBuilderEvent({ session: workingSession, eventType: "conversation_error", summary: "ASH Builder conversation failed", particleState: "error", severity: "error", details: { error: messageText } }).catch(() => undefined);
    throw error;
  }
  const assistant = result.content || (queuedInstruction ? "I queued that modification safely while the active work continues." : "I am ready.");
  const messages = [...priorMessages, { role: "user", content: message }, { role: "assistant", content: assistant }].slice(-40);
  const nextState = { ...state, messages, builderSessionId: sessionId, projectId: project?.id ?? null, businessId: workingSession.businessId ?? null };
  await db.update(chatSessionsTable).set({ stateJson: JSON.stringify(nextState), messageCount: messages.length, phase: workingSession.sessionState }).where(eq(chatSessionsTable.id, chatSessionId));
  for (const step of result.steps.filter((row) => row.tool === "software_engineering" || row.tool === "research")) {
    let operationType: string | null = null;
    let inputKeys: string[] = [];
    try {
      const args = step.args ? JSON.parse(step.args) as Record<string, unknown> : {};
      operationType = typeof args.operationType === "string" ? args.operationType : typeof args.type === "string" ? args.type : null;
      inputKeys = Object.keys(args).slice(0, 12);
    } catch {
      inputKeys = [];
    }
    await recordBuilderEvent({
      session: workingSession,
      eventType: `ash_${step.tool}_${step.ok ? "completed" : "failed"}`,
      summary: `ASH ${step.tool} tool ${step.ok ? "completed" : "failed"} inside the Builder conversation`,
      particleState: step.ok ? (step.tool === "research" ? "researching" : "building") : "error",
      severity: step.ok ? "info" : "error",
      progress: step.ok ? 100 : null,
      details: { tool: step.tool, ok: step.ok, operationType, inputKeys, approvalId: step.approvalId ?? null, note: step.note ?? null, progressBasis: "tool_completion" },
    });
  }
  const safeSteps = result.steps.map(({ args: _args, ...step }) => step);
  const approvalSteps = safeSteps.filter((step) => typeof step.approvalId === "number");
  if (approvalSteps.length) {
    workingSession = await updateBuilderMetadata(workingSession, { particleState: "waiting_for_approval" });
    await recordBuilderEvent({ session: workingSession, eventType: "waiting_for_approval", summary: "Builder is waiting for owner approval", particleState: "waiting_for_approval", details: { approvalIds: approvalSteps.map((step) => step.approvalId) } });
  }
  await recordBuilderEvent({ session: workingSession, eventType: "conversation_speaking", summary: "Builder produced an ASH response", particleState: "speaking", details: { steps: safeSteps as AgentStep[], queuedInstruction, controlIntent: intent } });
  return {
    chatSessionId,
    content: assistant,
    steps: safeSteps,
    clientCalls: result.clientCalls,
    model: result.model,
    sessionState: workingSession.sessionState,
    activeWork,
    queuedInstruction,
    controlResult,
    executiveBrain: result.brain ?? null,
    voice: {
      spokenText: toSpokenText(assistant),
      cue: cueForReply(assistant, safeSteps),
      timing: builderVisualizationMetadata().voiceTiming.speaking,
      defaultVoice: DEFAULT_VOICE,
    },
    persistent: true,
  } as const;
  } finally {
    workingSession = await updateBuilderMetadata(workingSession, { activeConversation: null });
    if (builderChatControllers.get(sessionId) === chatController) builderChatControllers.delete(sessionId);
  }
}

export async function runBuilderResearch(userId: number, sessionId: number, topic: string) {
  const session = await getBuilderSession(userId, sessionId);
  if (!session) return null;
  if (session.sessionState !== "active") return { error: "Builder session is not active", status: 409 } as const;
  const project = await projectForSession(userId, session);
  const working = await updateBuilderMetadata(session, { particleState: "researching", researchProgress: { topic, status: "running", progress: 0, startedAt: new Date().toISOString() } });
  await recordBuilderEvent({ session: working, eventType: "research_started", summary: `Builder research started: ${topic}`, particleState: "researching", progress: 0 });
  try {
    const result = await complete({
      systemPrompt: "Research the requested software/business implementation topic. Return concise, sourced, implementation-relevant findings.",
      prompt: topic,
      models: chainFor("research"),
      userId,
      businessId: session.businessId ?? undefined,
      projectId: project?.id,
      ashSubsystem: "next_generation_builder_research",
      capability: "research",
    });
    const progress = { topic, status: "completed", progress: 100, completedAt: new Date().toISOString(), digestInput: topic.length, resultPreview: result.content.slice(0, 2000) };
    const finished = await updateBuilderMetadata(working, { particleState: "completed", researchProgress: progress });
    await recordBuilderEvent({ session: finished, eventType: "research_completed", summary: "Builder research completed", particleState: "completed", progress: 100, details: { model: result.model } });
    return { research: progress, content: result.content, model: result.model } as const;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Research failed";
    const failed = await updateBuilderMetadata(working, { particleState: "error", researchProgress: { topic, status: "failed", progress: 100, error: message } });
    await recordBuilderEvent({ session: failed, eventType: "research_failed", summary: "Builder research failed", particleState: "error", severity: "error", details: { error: message } });
    return { error: message, status: 502 } as const;
  }
}

export async function deployBuilderProject(userId: number, sessionId: number, adapter: "local_process" | "sandbox_host" = "local_process") {
  const session = await getBuilderSession(userId, sessionId);
  if (!session) return null;
  if (session.sessionState !== "active") return { error: "Builder session is not active", status: 409 } as const;
  const detail = await ensureSessionWorkspace(userId, session);
  const buildId = detail.workspace.factoryBuildId;
  if (!buildId) return { error: "Builder workspace is not attached to a Software Factory build", status: 409 } as const;
  const sync = await executeBuilderOperation(userId, sessionId, "sync_factory_revision");
  if (sync.error || sync.operation?.status !== "succeeded") return { error: sync.error ?? sync.operation?.error ?? "Factory revision synchronization failed", status: 422, sync } as const;
  await recordBuilderEvent({ session, eventType: "deployment_started", summary: "Builder sandbox deployment started", particleState: "deploying", progress: 0, details: { buildId, adapter, progressBasis: "lifecycle_event" } });
  const tested = await executeCanonicalFactoryBuild(userId, buildId);
  if (!tested) return { error: "Factory build not found", status: 404 } as const;
  const deployed = await deployCanonicalFactoryBuild(userId, buildId, adapter);
  if (!deployed) return { error: "Factory build not found", status: 404 } as const;
  if ("error" in deployed) return { error: deployed.error, status: 422 } as const;
  if (!("deployment" in deployed)) return { error: "Factory deployment did not produce a deployment receipt", status: 422 } as const;
  await recordBuilderEvent({ session, eventType: "deployment_completed", summary: "Builder sandbox deployment completed", particleState: "deploying", progress: 100, details: { deploymentId: deployed.deployment.id, targetRef: deployed.deployment.targetRef, progressBasis: "lifecycle_event" } });
  return { sync, tested, deployed } as const;
}

export async function rollbackBuilderDeployment(userId: number, sessionId: number, deploymentId: number, toVersion: string) {
  const session = await getBuilderSession(userId, sessionId);
  if (!session) return null;
  if (session.sessionState !== "active") return { error: "Builder session is not active", status: 409 } as const;
  const detail = await ensureSessionWorkspace(userId, session);
  const [targetDeployment] = await db.select().from(factoryDeployments).where(and(eq(factoryDeployments.id, deploymentId), eq(factoryDeployments.userId, userId))).limit(1);
  if (!targetDeployment) return { error: "Deployment not found", status: 404 } as const;
  if (detail.workspace.factoryBuildId != null && targetDeployment.buildId !== detail.workspace.factoryBuildId) return { error: "Deployment is outside the selected Builder session", status: 409 } as const;
  const result = await rollbackCanonicalFactoryDeployment(userId, deploymentId, toVersion);
  if (!result) return { error: "Deployment not found", status: 404 } as const;
  if ("error" in result) return { error: result.error, status: 422 } as const;
  if (!("deployment" in result)) return { error: "Rollback did not produce a deployment receipt", status: 422 } as const;
  await recordBuilderEvent({ session, eventType: "deployment_rollback", summary: "Builder deployment rollback completed", particleState: "monitoring", details: { deploymentId, rollbackDeploymentId: result.deployment.id, toVersion: result.deployment.version } });
  return result;
}

export async function decideBuilderApproval(userId: number, sessionId: number, approvalId: number, decision: "approve" | "reject") {
  const session = await getBuilderSession(userId, sessionId);
  if (!session) return null;
  const [approval] = await db.select().from(pendingApprovalsTable).where(and(eq(pendingApprovalsTable.id, approvalId), eq(pendingApprovalsTable.userId, userId))).limit(1);
  if (!approval) return { error: "Approval not found", status: 404 } as const;
  if (approval.businessId != null && approval.businessId !== session.businessId) return { error: "Approval is outside the selected Builder business context", status: 409 } as const;
  if (approval.status !== "pending") return { error: `Approval already ${approval.status}`, status: 409 } as const;
  if (decision === "reject") {
    const [row] = await db.update(pendingApprovalsTable)
      .set({ status: "rejected", resolvedAt: new Date() })
      .where(and(eq(pendingApprovalsTable.id, approvalId), eq(pendingApprovalsTable.userId, userId), eq(pendingApprovalsTable.status, "pending")))
      .returning();
    if (!row) return { error: "Approval is already being processed", status: 409 } as const;
    await onApprovalResolved(row, false).catch(() => undefined);
    await settleOperationsTaskApprovalDecision(userId, approvalId, false).catch(() => undefined);
    await recordBuilderEvent({ session, eventType: "approval_rejected", summary: "Builder approval rejected", particleState: "idle", details: { approvalId } });
    return { approval: row } as const;
  }

  return db.transaction(async (lockTx) => {
    const { rows } = await lockTx.execute(sql`select pg_try_advisory_xact_lock(hashtext('builder_approval_approve'), ${approvalId}) as locked`);
    if (!(rows[0] as { locked: boolean } | undefined)?.locked) return { error: "This approval is already being processed", status: 409 } as const;
    const [lockedApproval] = await db.select().from(pendingApprovalsTable).where(and(eq(pendingApprovalsTable.id, approvalId), eq(pendingApprovalsTable.userId, userId))).limit(1);
    if (!lockedApproval) return { error: "Approval not found", status: 404 } as const;
    if (lockedApproval.status !== "pending") return { error: `Approval already ${lockedApproval.status}`, status: 409 } as const;
    const executable = isExecutableApproval(lockedApproval);
    const outcome = await executeApprovedAction(lockedApproval);
    if (!outcome.executed && executable) return { error: outcome.detail, status: 422 } as const;
    const [row] = await db.update(pendingApprovalsTable).set({
      status: "approved",
      resolvedAt: new Date(),
      executedAt: outcome.executed ? new Date() : null,
      checkoutUrl: outcome.checkoutUrl ?? null,
      undoPayload: outcome.undoPayload ?? null,
    }).where(eq(pendingApprovalsTable.id, approvalId)).returning();
    if (!row) return { error: "Approval update failed", status: 409 } as const;
    await onApprovalResolved(lockedApproval, true, outcome.executed ? "done" : undefined).catch(() => undefined);
    await settleOperationsTaskApprovalDecision(userId, approvalId, true).catch(() => undefined);
    await recordBuilderEvent({ session, eventType: "approval_approved", summary: "Builder approval approved", particleState: "completed", details: { approvalId, executed: outcome.executed } });
    return { approval: row, execution: outcome } as const;
  });
}
