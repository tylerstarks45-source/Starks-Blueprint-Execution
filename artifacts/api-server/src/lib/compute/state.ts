import { and, eq, inArray } from "drizzle-orm";
import {
  computeSessionEventsTable,
  computeSessionsTable,
  db,
  type ComputeSession,
} from "@workspace/db";
import { COMPUTE_SESSION_STATES, type ComputeSessionState } from "./contracts";

export class ComputeSessionError extends Error {
  constructor(message: string, readonly statusCode = 400, readonly code = "compute_session_error") {
    super(message);
    this.name = "ComputeSessionError";
  }
}

const TRANSITIONS: Record<string, string[]> = {
  intent_created: ["authorization_pending", "authorized", "terminating", "failed", "terminated", "reconciling"],
  authorization_pending: ["authorized", "terminating", "failed", "terminated", "reconciling"],
  authorized: ["provisioning", "terminating", "terminated", "failed", "reconciling"],
  provisioning: ["starting", "terminating", "recovery_required", "terminated", "failed", "reconciling"],
  starting: ["ready", "terminating", "recovery_required", "terminated", "failed", "reconciling"],
  ready: ["executing", "idle", "suspending", "shutting_down", "terminating", "recovery_required", "reconciling"],
  executing: ["idle", "ready", "shutting_down", "terminating", "recovery_required", "reconciling", "failed"],
  idle: ["executing", "suspending", "shutting_down", "terminating", "recovery_required", "reconciling"],
  suspending: ["suspended", "terminating", "recovery_required", "failed", "reconciling"],
  suspended: ["resuming", "shutting_down", "terminating", "terminated", "recovery_required", "reconciling"],
  resuming: ["ready", "terminating", "recovery_required", "failed", "reconciling"],
  shutting_down: ["stopped", "terminating", "failed"],
  stopped: ["starting", "terminating", "terminated", "failed", "reconciling"],
  terminating: ["terminated", "failed", "recovery_required"],
  recovery_required: ["reconciling", "provisioning", "terminating", "failed", "terminated"],
  reconciling: ["ready", "executing", "idle", "suspending", "suspended", "resuming", "shutting_down", "stopped", "starting", "provisioning", "terminating", "terminated", "failed", "recovery_required"],
};

export function assertComputeState(state: string): asserts state is ComputeSessionState {
  if (!(COMPUTE_SESSION_STATES as readonly string[]).includes(state)) throw new ComputeSessionError(`Unknown compute state ${state}`, 500, "invalid_state");
}

export async function recordComputeEvent(sessionDbId: number, eventType: string, message: string, payload: Record<string, unknown> = {}, actor = "system"): Promise<void> {
  await db.insert(computeSessionEventsTable).values({ sessionDbId, eventType, actor, message: message.slice(0, 1000), payload });
}

export async function getComputeSessionByDbId(id: number): Promise<ComputeSession | null> {
  const [row] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, id)).limit(1);
  return row ?? null;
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
