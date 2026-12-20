import { createHash, randomUUID } from "crypto";
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import {
  db,
  computeSessionsTable,
  computeCreditReservationsTable,
  computeSessionEventsTable,
  computeSessionArtifactsTable,
  generatedFilesTable,
  businessProjects,
  businessWorkspaces,
  projectAssets,
  projectActivity,
  type ComputeSession,
} from "@workspace/db";
import { requireBusinessContext } from "../business-context";
import { assertComputeMicros, COMPUTE_SESSION_STATES, isTerminalComputeState, type ComputeProfileKey, type ComputeProviderReference, type ComputeResourceSpec, type ComputeSessionState } from "./contracts";
import { getComputeProfile } from "./profiles";
import { computeCreditsFinancialAuthorizer } from "./credits";
import { assertComputeAccountAllowed, assertComputeAccountAllowedInTransaction, assertComputeProviderAllowsProvisioning, assertComputeTextContainsNoSecrets } from "./security";

export const COMPUTE_SESSION_MANAGER_VERSION = "nexus-compute-sessions/v1";

export class ComputeSessionError extends Error {
  constructor(message: string, readonly statusCode = 400, readonly code = "compute_session_error") {
    super(message);
    this.name = "ComputeSessionError";
  }
}

export interface CreateComputeSessionInput {
  businessId?: number | null;
  workspaceId?: number | null;
  missionId?: number | null;
  runtimeJobId?: string | null;
  taskKey?: string | null;
  profileKey: ComputeProfileKey;
  idempotencyKey?: string;
  maximumAuthorizedCostMicros?: string;
  shutdownAllowanceMicros?: string;
  authorizationExpiresAt?: string;
  resourceOverrides?: ComputeResourceSpec;
  objective?: string;
}

export interface ComputeFinancialAuthorization {
  authorized: boolean;
  reason: string;
  reservationReference?: string;
  expiresAt?: string;
}

export type ComputeFinancialAuthorizer = (session: ComputeSession) => Promise<ComputeFinancialAuthorization>;

export const computeCreditsUnavailableAuthorizer: ComputeFinancialAuthorizer = async () => ({
  authorized: false,
  reason: "compute credit reservation engine is not implemented; paid provider provisioning is blocked",
});

function parseMicros(value: string | undefined, field: string): number {
  if (value == null || value === "") return 0;
  if (!/^\d{1,16}$/.test(value)) throw new ComputeSessionError(`${field} must be an integer micro-dollar string`, 400, "invalid_micros");
  const parsed = Number(value);
  if (BigInt(value) !== BigInt(parsed)) throw new ComputeSessionError(`${field} exceeds exact integer micro-dollar precision`, 400, "invalid_micros");
  try {
    assertComputeMicros(parsed, field);
  } catch {
    throw new ComputeSessionError(`${field} must be a non-negative safe integer`, 400, "invalid_micros");
  }
  return parsed;
}

function optionalIsoDate(value: string | undefined): Date | null {
  if (value == null || value === "") return null;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new ComputeSessionError("authorization expiration must be a valid ISO date", 400, "invalid_expiration");
  if (parsed.getTime() <= Date.now()) throw new ComputeSessionError("authorization expiration must be in the future", 400, "invalid_expiration");
  return parsed;
}

function authorizationExpiry(candidate: string | undefined, ceiling: Date | null): Date {
  const parsed = candidate ? new Date(candidate) : new Date(Date.now() + 15 * 60_000);
  if (!Number.isFinite(parsed.getTime()) || parsed.getTime() <= Date.now()) {
    throw new ComputeSessionError("financial authorizer returned an invalid or expired authorization expiry", 502, "invalid_authorization_expiry");
  }
  return ceiling && ceiling.getTime() < parsed.getTime() ? ceiling : parsed;
}

function providerReferenceJson(reference: ComputeProviderReference | null): Record<string, unknown> {
  return reference ? { ...reference } : {};
}

export async function recordComputeEvent(sessionDbId: number, eventType: string, message: string, payload: Record<string, unknown> = {}, actor = "system"): Promise<void> {
  await db.insert(computeSessionEventsTable).values({ sessionDbId, eventType, actor, message: message.slice(0, 1000), payload });
}

export async function getComputeSessionByDbId(id: number): Promise<ComputeSession | null> {
  const [row] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, id)).limit(1);
  return row ?? null;
}

export async function getComputeSessionForUser(userId: number, sessionId: string): Promise<ComputeSession | null> {
  const [row] = await db.select().from(computeSessionsTable)
    .where(and(eq(computeSessionsTable.sessionId, sessionId), eq(computeSessionsTable.userId, userId)))
    .limit(1);
  return row ?? null;
}

export async function listComputeSessionsForUser(userId: number, businessId?: number): Promise<ComputeSession[]> {
  const conditions = [eq(computeSessionsTable.userId, userId)];
  if (businessId != null) conditions.push(eq(computeSessionsTable.businessId, businessId));
  return db.select().from(computeSessionsTable).where(and(...conditions)).orderBy(desc(computeSessionsTable.createdAt)).limit(100);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function isoOrNull(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function normalizedInputDate(value: string | undefined): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : `invalid:${value}`;
}

function computeSessionIdempotencyPayloadHash(input: CreateComputeSessionInput, resourceSpec: ComputeResourceSpec, maximumAuthorizedCostMicros: number, shutdownAllowanceMicros: number): string {
  return createHash("sha256").update(stableJson({
    businessId: input.businessId ?? null,
    workspaceId: input.workspaceId ?? null,
    missionId: input.missionId ?? null,
    taskKey: input.taskKey?.trim() || null,
    profileKey: input.profileKey,
    objective: input.objective ?? null,
    maximumAuthorizedCostMicros,
    shutdownAllowanceMicros,
    authorizationExpiresAt: normalizedInputDate(input.authorizationExpiresAt),
    resourceSpec,
  })).digest("hex");
}

function assertComputeSessionIdempotencyCompatible(existing: ComputeSession, input: CreateComputeSessionInput, resourceSpec: ComputeResourceSpec, maximumAuthorizedCostMicros: number, shutdownAllowanceMicros: number, payloadHash: string): void {
  if (existing.idempotencyPayloadHash) {
    if (existing.idempotencyPayloadHash !== payloadHash) {
      throw new ComputeSessionError("compute session idempotency key was already used with different execution parameters", 409, "idempotency_conflict");
    }
    return;
  }
  const expected = {
    businessId: input.businessId ?? null,
    workspaceId: input.workspaceId ?? null,
    missionId: input.missionId ?? null,
    taskKey: input.taskKey?.trim() || null,
    profileKey: input.profileKey,
    maximumAuthorizedCostMicros,
    shutdownAllowanceMicros,
    authorizationExpiresAt: normalizedInputDate(input.authorizationExpiresAt),
    resourceSpec,
  };
  const actual = {
    businessId: existing.businessId,
    workspaceId: existing.workspaceId,
    missionId: existing.missionId,
    taskKey: existing.taskKey,
    profileKey: existing.profileKey,
    maximumAuthorizedCostMicros: existing.maximumAuthorizedCostMicros,
    shutdownAllowanceMicros: existing.shutdownAllowanceMicros,
    authorizationExpiresAt: isoOrNull(existing.authorizationExpiresAt),
    resourceSpec: existing.resourceSpec,
  };
  if (stableJson(expected) !== stableJson(actual)) {
    throw new ComputeSessionError("compute session idempotency key was already used with different execution parameters", 409, "idempotency_conflict");
  }
}

export async function createComputeSessionIntent(userId: number, input: CreateComputeSessionInput): Promise<{ session: ComputeSession; deduplicated: boolean }> {
  assertComputeTextContainsNoSecrets(input.taskKey, "taskKey");
  assertComputeTextContainsNoSecrets(input.objective, "objective");
  const profile = getComputeProfile(input.profileKey);
  if (!profile) throw new ComputeSessionError("Unknown compute profile", 400, "unknown_profile");
  if (input.businessId != null) {
    await requireBusinessContext({ userId, businessId: input.businessId, workspaceId: input.workspaceId ?? null });
  } else if (input.workspaceId != null) {
    throw new ComputeSessionError("workspaceId requires a businessId", 400, "workspace_requires_business");
  }
  const maximumAuthorizedCostMicros = parseMicros(input.maximumAuthorizedCostMicros, "maximumAuthorizedCostMicros");
  const shutdownAllowanceMicros = parseMicros(input.shutdownAllowanceMicros, "shutdownAllowanceMicros");
  const idempotencyKey = input.idempotencyKey?.trim() || `compute-${createHash("sha256").update(stableJson({ userId, input, date: new Date().toISOString().slice(0, 10) })).digest("hex").slice(0, 40)}`;
  const overrides = input.resourceOverrides ?? {};
  for (const field of ["cpuCount", "memoryMb", "storageMb"] as const) {
    const requested = overrides[field];
    const maximum = profile.supportedResources[field];
    if (requested !== undefined && maximum !== undefined && requested > maximum) {
      throw new ComputeSessionError(`${field} exceeds the maximum permitted machine specification for ${input.profileKey}`, 400, "resource_limit_exceeded");
    }
  }
  if (overrides.gpu === true && profile.supportedResources.gpu !== true) {
    throw new ComputeSessionError(`gpu resources are not permitted for ${input.profileKey}`, 400, "resource_limit_exceeded");
  }
  const resourceSpec = { ...profile.supportedResources, ...overrides };
  const idempotencyPayloadHash = computeSessionIdempotencyPayloadHash(input, resourceSpec, maximumAuthorizedCostMicros, shutdownAllowanceMicros);
  const existing = await db.select().from(computeSessionsTable)
    .where(and(eq(computeSessionsTable.userId, userId), eq(computeSessionsTable.idempotencyKey, idempotencyKey)))
    .limit(1);
  if (existing[0]) {
    assertComputeSessionIdempotencyCompatible(existing[0], input, resourceSpec, maximumAuthorizedCostMicros, shutdownAllowanceMicros, idempotencyPayloadHash);
    return { session: existing[0], deduplicated: true };
  }
  const values = {
    sessionId: randomUUID(),
    userId,
    businessId: input.businessId ?? null,
    workspaceId: input.workspaceId ?? null,
    missionId: input.missionId ?? null,
    runtimeJobId: input.runtimeJobId ?? null,
    taskKey: input.taskKey?.trim() || null,
    profileKey: input.profileKey,
    state: "intent_created",
    controlOwner: "ash",
    resourceSpec,
    maximumAuthorizedCostMicros,
    shutdownAllowanceMicros,
    idempotencyKey,
    idempotencyPayloadHash,
    authorizationExpiresAt: optionalIsoDate(input.authorizationExpiresAt),
  };
  return db.transaction(async (tx) => {
    // Serialize compute-intent allocation per customer so owner concurrency
    // restrictions cannot be bypassed by simultaneous requests.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('nexus_compute_create'), ${userId})`);
    const txExisting = await tx.select().from(computeSessionsTable)
      .where(and(eq(computeSessionsTable.userId, userId), eq(computeSessionsTable.idempotencyKey, idempotencyKey)))
      .limit(1);
    if (txExisting[0]) {
      assertComputeSessionIdempotencyCompatible(txExisting[0], input, resourceSpec, maximumAuthorizedCostMicros, shutdownAllowanceMicros, idempotencyPayloadHash);
      return { session: txExisting[0], deduplicated: true };
    }
    await assertComputeAccountAllowedInTransaction(userId, tx as never);
    let row: ComputeSession;
    try {
      const inserted = await tx.insert(computeSessionsTable).values(values).returning();
      row = inserted[0]!;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        const duplicate = await tx.select().from(computeSessionsTable)
          .where(and(eq(computeSessionsTable.userId, userId), eq(computeSessionsTable.idempotencyKey, idempotencyKey)))
          .limit(1);
        if (duplicate[0]) {
          assertComputeSessionIdempotencyCompatible(duplicate[0], input, resourceSpec, maximumAuthorizedCostMicros, shutdownAllowanceMicros, idempotencyPayloadHash);
          return { session: duplicate[0], deduplicated: true };
        }
      }
      throw error;
    }
    await tx.insert(computeSessionEventsTable).values({
      sessionDbId: row.id,
      eventType: "intent_created",
      actor: "ash",
      message: "Compute execution intent created",
      payload: {
        profileKey: input.profileKey,
        profileActive: profile.active,
        resourceSpec,
        maximumAuthorizedCostMicros,
        shutdownAllowanceMicros,
      },
    });
    return { session: row, deduplicated: false };
  });
}

const TRANSITIONS: Record<string, string[]> = {
  intent_created: ["authorization_pending", "authorized", "terminating", "failed", "terminated"],
  authorization_pending: ["authorized", "terminating", "failed", "terminated"],
  authorized: ["provisioning", "terminating", "terminated", "failed"],
  provisioning: ["starting", "terminating", "recovery_required", "terminated", "failed"],
  starting: ["ready", "terminating", "recovery_required", "terminated", "failed"],
  ready: ["executing", "idle", "suspending", "terminating", "recovery_required", "reconciling"],
  executing: ["idle", "ready", "terminating", "recovery_required", "reconciling", "failed"],
  idle: ["executing", "suspending", "terminating", "recovery_required", "reconciling"],
  suspending: ["suspended", "terminating", "recovery_required", "failed"],
  suspended: ["resuming", "terminating", "terminated", "recovery_required"],
  resuming: ["ready", "terminating", "recovery_required", "failed"],
  shutting_down: ["stopped", "terminating", "failed"],
  stopped: ["starting", "terminating", "terminated", "failed"],
  terminating: ["terminated", "failed", "recovery_required"],
  recovery_required: ["reconciling", "provisioning", "terminating", "failed", "terminated"],
  reconciling: ["ready", "suspended", "provisioning", "terminating", "terminated", "failed", "recovery_required"],
};

export function assertComputeState(state: string): asserts state is ComputeSessionState {
  if (!(COMPUTE_SESSION_STATES as readonly string[]).includes(state)) throw new ComputeSessionError(`Unknown compute state ${state}`, 500, "invalid_state");
}

export async function transitionComputeSession(sessionDbId: number, from: string | string[], to: ComputeSessionState, patch: Partial<typeof computeSessionsTable.$inferInsert> = {}, actor = "system", message?: string): Promise<ComputeSession> {
  assertComputeState(to);
  const allowedFrom = Array.isArray(from) ? from : [from];
  for (const state of allowedFrom) {
    if (!(TRANSITIONS[state] ?? []).includes(to)) throw new ComputeSessionError(`Illegal compute session transition ${state} -> ${to}`, 409, "illegal_transition");
  }
  const updated = await db.update(computeSessionsTable)
    .set({ ...patch, state: to, updatedAt: new Date() })
    .where(and(eq(computeSessionsTable.id, sessionDbId), inArray(computeSessionsTable.state, allowedFrom)))
    .returning();
  if (!updated[0]) {
    const current = await getComputeSessionByDbId(sessionDbId);
    throw new ComputeSessionError(`Compute session is not in expected state (${current?.state ?? "missing"})`, 409, "state_conflict");
  }
  if (message) await recordComputeEvent(sessionDbId, `state_${to}`, message, { from: allowedFrom, to }, actor);
  return updated[0];
}

export async function provisionComputeSession(
  userId: number,
  sessionId: string,
  deps: {
    provider: {
      createComputer(intent: import("./contracts").ComputeExecutionIntent, resources: ComputeResourceSpec): Promise<ComputeProviderReference>;
      startComputer(reference: ComputeProviderReference): Promise<import("./contracts").ComputeStatusReport>;
    };
    financialAuthorizer?: ComputeFinancialAuthorizer;
  },
): Promise<ComputeSession> {
  const session = await getComputeSessionForUser(userId, sessionId);
  if (!session) throw new ComputeSessionError("Compute session not found", 404, "not_found");
  if (session.providerComputerId && ["ready", "executing", "idle"].includes(session.state)) return session;
  if (isTerminalComputeState(session.state as ComputeSessionState)) throw new ComputeSessionError("Compute session is terminal", 409, "terminal_session");
  await assertComputeAccountAllowed(userId);
  await assertComputeProviderAllowsProvisioning(session.providerId ?? "e2b");

  const authorizer = deps.financialAuthorizer ?? computeCreditsFinancialAuthorizer();
  let current = session;
  let ownsProviderCreationFlight = false;
  if (!["authorized", "provisioning", "starting", "recovery_required", "reconciling"].includes(current.state)) {
    if (current.state === "intent_created") {
      current = await transitionComputeSession(current.id, "intent_created", "authorization_pending", {}, "system", "Financial authorization evaluation started");
    }
    if (current.authorizationExpiresAt && current.authorizationExpiresAt.getTime() <= Date.now()) {
      await recordComputeEvent(current.id, "financial_authorization_expired", "Time-limited compute authorization expired before provisioning", {}, "system");
      return transitionComputeSession(current.id, "authorization_pending", "failed", { error: "compute authorization expired before provisioning" }, "system", "Compute authorization expired");
    }
    if (current.maximumAuthorizedCostMicros <= 0) {
      await recordComputeEvent(current.id, "financial_authorization_blocked", "No positive maximum authorized compute cost was supplied", {}, "system");
      return (await getComputeSessionByDbId(current.id))!;
    }
    const authorization = await authorizer(current);
    if (!authorization.authorized) {
      await recordComputeEvent(current.id, "financial_authorization_blocked", authorization.reason, { reservationReference: authorization.reservationReference ?? null }, "system");
      return (await getComputeSessionByDbId(current.id))!;
    }
    const expiresAt = authorizationExpiry(authorization.expiresAt, current.authorizationExpiresAt);
    current = await transitionComputeSession(current.id, "authorization_pending", "authorized", { authorizationExpiresAt: expiresAt }, "system", "Compute execution authorized");
  }

  if (current.authorizationExpiresAt && current.authorizationExpiresAt.getTime() <= Date.now()) {
    await recordComputeEvent(current.id, "financial_authorization_expired", "Time-limited compute authorization expired before or during provisioning", {}, "system");
    return transitionComputeSession(current.id, current.state, "failed", { error: "compute authorization expired before or during provisioning" }, "system", "Compute authorization expired");
  }
  if (["recovery_required", "reconciling"].includes(current.state)) {
    if (!current.authorizationExpiresAt) {
      throw new ComputeSessionError("cannot recover provisioning without a recorded time-limited authorization", 409, "missing_authorization");
    }
    current = await transitionComputeSession(current.id, current.state, "provisioning", {}, "system", "Interrupted provider provisioning resumed");
    ownsProviderCreationFlight = true;
  }
  if (current.state === "authorized") {
    current = await transitionComputeSession(current.id, "authorized", "provisioning", {}, "system", "Provider provisioning started");
    ownsProviderCreationFlight = true;
  }
  if (current.state === "provisioning" && !ownsProviderCreationFlight && !current.providerComputerId) {
    throw new ComputeSessionError("provider provisioning is already in progress; reconcile or recover the session instead of creating a duplicate computer", 409, "provisioning_in_progress");
  }
  if (!deps.financialAuthorizer) {
    const [activeReservation] = await db.select({ id: computeCreditReservationsTable.id })
      .from(computeCreditReservationsTable)
      .where(and(
        eq(computeCreditReservationsTable.computeSessionDbId, current.id),
        eq(computeCreditReservationsTable.userId, userId),
        eq(computeCreditReservationsTable.status, "active"),
        gt(computeCreditReservationsTable.expiresAt, new Date()),
      ))
      .limit(1);
    if (!activeReservation) {
      throw new ComputeSessionError("paid provider creation is blocked because no active compute credit reservation exists for this session", 409, "active_credit_reservation_required");
    }
  }
  try {
    const providerPatch = (reference: ComputeProviderReference) => ({
      providerId: reference.providerId,
      providerComputerId: reference.providerComputerId,
      providerState: reference.providerState,
      providerReference: providerReferenceJson(reference),
    });
    let reference: ComputeProviderReference;
    if (current.providerId && current.providerComputerId) {
      reference = {
        providerId: current.providerId,
        providerComputerId: current.providerComputerId,
        providerState: current.providerState ?? "unknown",
        metadata: (current.providerReference ?? {}) as Record<string, unknown>,
      };
    } else {
      reference = await deps.provider.createComputer({
        intentId: current.sessionId,
        userId: current.userId,
        businessId: current.businessId,
        workspaceId: current.workspaceId,
        missionId: current.missionId == null ? null : String(current.missionId),
        runtimeJobId: current.runtimeJobId,
        profileKey: current.profileKey as ComputeProfileKey,
        idempotencyKey: current.idempotencyKey,
        maximumAuthorizedCostMicros: String(current.maximumAuthorizedCostMicros),
        shutdownAllowanceMicros: String(current.shutdownAllowanceMicros),
        expiresAt: current.authorizationExpiresAt?.toISOString() ?? new Date(Date.now() + 15 * 60_000).toISOString(),
      }, (current.resourceSpec ?? {}) as ComputeResourceSpec);
    }

    if (current.state === "provisioning") {
      current = await transitionComputeSession(current.id, "provisioning", "starting", providerPatch(reference), "system", "Provider computer identifier recorded");
    } else if (current.state === "starting") {
      const updated = await db.update(computeSessionsTable)
        .set({ ...providerPatch(reference), updatedAt: new Date() })
        .where(and(eq(computeSessionsTable.id, current.id), eq(computeSessionsTable.state, "starting")))
        .returning();
      if (!updated[0]) throw new ComputeSessionError("Compute session provisioning state changed concurrently", 409, "state_conflict");
      current = updated[0];
    } else {
      throw new ComputeSessionError(`Compute session cannot continue provisioning from state ${current.state}`, 409, "state_conflict");
    }

    const started = await deps.provider.startComputer(reference);
    current = await transitionComputeSession(current.id, "starting", "ready", {
      providerState: started.reference.providerState,
      providerReference: providerReferenceJson(started.reference),
      lastProviderObservedAt: new Date(started.providerObservedAt),
    }, "system", "Provider computer reached ready state");
    return current;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await transitionComputeSession(current.id, ["provisioning", "starting"], "recovery_required", { error: message.slice(0, 1000) }, "system", "Provider provisioning requires reconciliation").catch(async () => {
      await db.update(computeSessionsTable).set({ error: message.slice(0, 1000), updatedAt: new Date() }).where(eq(computeSessionsTable.id, current.id));
    });
    throw error;
  }
}

export async function ensureComputeWorkspaceProject(session: ComputeSession): Promise<{ workspaceId: number; projectId: number }> {
  if (session.businessId == null) throw new ComputeSessionError("Artifact delivery requires a business compute session", 409, "business_required");
  let workspaceId = session.workspaceId;
  if (workspaceId == null) {
    const [existing] = await db.select().from(businessWorkspaces)
      .where(and(eq(businessWorkspaces.userId, session.userId), eq(businessWorkspaces.businessId, session.businessId), eq(businessWorkspaces.workspaceType, "business")))
      .limit(1);
    if (existing) {
      workspaceId = existing.id;
    } else {
      const inserted = await db.insert(businessWorkspaces).values({
        userId: session.userId,
        businessId: session.businessId,
        workspaceName: "Business workspace",
        workspaceType: "business",
        configuration: { createdBy: "nexus-compute", purpose: "canonical business compute workspace" },
      }).returning();
      workspaceId = inserted[0]!.id;
    }
    await db.update(computeSessionsTable).set({ workspaceId, updatedAt: new Date() }).where(eq(computeSessionsTable.id, session.id));
  }
  const [project] = await db.select().from(businessProjects)
    .where(and(eq(businessProjects.userId, session.userId), eq(businessProjects.workspaceId, workspaceId), eq(businessProjects.projectType, "compute_artifacts")))
    .limit(1);
  if (project) return { workspaceId, projectId: project.id };
  const inserted = await db.insert(businessProjects).values({
    userId: session.userId,
    workspaceId,
    businessId: session.businessId,
    projectName: "ASH compute artifacts",
    projectType: "compute_artifacts",
    description: "Files and reports delivered outside temporary compute environments",
    metadata: { createdBy: "nexus-compute" },
  }).returning();
  return { workspaceId, projectId: inserted[0]!.id };
}

export async function registerComputeArtifact(input: {
  session: ComputeSession;
  path: string;
  contentBase64: string;
  artifactType?: string;
  description?: string;
}): Promise<{ artifactId: string; generatedFileId: number; projectAssetId: number | null }> {
  const bytes = Buffer.from(input.contentBase64, "base64");
  if (!bytes.length) throw new ComputeSessionError("artifact content is empty or invalid base64", 400, "invalid_artifact");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const name = input.path.split("/").filter(Boolean).pop() || "compute-artifact.txt";
  const [generated] = await db.insert(generatedFilesTable).values({
    userId: input.session.userId,
    sessionId: input.session.sessionId,
    name,
    content: bytes.toString("base64"),
    fileType: "base64",
    description: input.description ?? `Compute artifact ${input.path}`,
  }).returning({ id: generatedFilesTable.id });

  let projectAssetId: number | null = null;
  let workspaceId = input.session.workspaceId;
  if (input.session.businessId != null) {
    const delivery = await ensureComputeWorkspaceProject(input.session);
    workspaceId = delivery.workspaceId;
    const [asset] = await db.insert(projectAssets).values({
      userId: input.session.userId,
      projectId: delivery.projectId,
      businessId: input.session.businessId,
      workspaceId: delivery.workspaceId,
      assetName: name,
      assetType: input.artifactType ?? "document",
      assetStatus: "active",
      externalRef: `generated_file:${generated!.id}`,
      checksum: sha256,
      sizeBytes: bytes.byteLength,
      metadata: { computeSessionId: input.session.sessionId, computePath: input.path },
    }).returning({ id: projectAssets.id });
    projectAssetId = asset!.id;
    await db.insert(projectActivity).values({
      userId: input.session.userId,
      workspaceId: delivery.workspaceId,
      projectId: delivery.projectId,
      assetId: projectAssetId,
      businessId: input.session.businessId,
      activityType: "asset_added",
      actor: "ash",
      summary: `ASH delivered compute artifact ${name}`,
      details: { computeSessionId: input.session.sessionId, generatedFileId: generated!.id },
    });
  }

  const artifactId = randomUUID();
  await db.insert(computeSessionArtifactsTable).values({
    sessionDbId: input.session.id,
    artifactId,
    userId: input.session.userId,
    businessId: input.session.businessId,
    workspaceId,
    path: input.path,
    artifactType: input.artifactType ?? "file",
    sha256,
    sizeBytes: bytes.byteLength,
    projectAssetId,
    preservedOutsideCompute: true,
    metadata: { generatedFileId: generated!.id },
  });
  await recordComputeEvent(input.session.id, "artifact_delivered", `Compute artifact preserved outside the virtual computer: ${input.path}`, {
    artifactId,
    generatedFileId: generated!.id,
    projectAssetId,
    sha256,
    sizeBytes: bytes.byteLength,
  }, "ash");
  return { artifactId, generatedFileId: generated!.id, projectAssetId };
}
