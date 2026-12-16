import { randomUUID } from "node:crypto";
import os from "node:os";
import { db, runtimeWorkersTable, type RuntimeWorker } from "@workspace/db";
import { and, eq } from "drizzle-orm";

export interface RuntimeWorkerRegistration {
  id: number;
  workerId: string;
  workerKind: string;
  capacity: number;
}

export function defaultWorkerId(kind: string): string {
  return `${kind}-${os.hostname()}-${process.pid}-${randomUUID()}`;
}

export async function registerRuntimeWorker(input: {
  workerKind: string;
  capacity?: number;
  workerId?: string;
  metadata?: Record<string, unknown>;
}): Promise<RuntimeWorkerRegistration> {
  const workerId = input.workerId ?? defaultWorkerId(input.workerKind);
  const requestedCapacity = Number(input.capacity ?? 1);
  const capacity = Number.isFinite(requestedCapacity) ? Math.max(1, Math.min(16, Math.round(requestedCapacity))) : 1;
  const now = new Date();
  const [worker] = await db
    .insert(runtimeWorkersTable)
    .values({
      workerId,
      workerKind: input.workerKind,
      hostname: os.hostname(),
      processId: process.pid,
      status: "active",
      capacity,
      metadata: input.metadata ?? {},
      startedAt: now,
      lastHeartbeatAt: now,
      stoppedAt: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: runtimeWorkersTable.workerId,
      set: {
        workerKind: input.workerKind,
        hostname: os.hostname(),
        processId: process.pid,
        status: "active",
        capacity,
        metadata: input.metadata ?? {},
        startedAt: now,
        lastHeartbeatAt: now,
        stoppedAt: null,
        updatedAt: now,
      },
    })
    .returning({ id: runtimeWorkersTable.id, workerId: runtimeWorkersTable.workerId, workerKind: runtimeWorkersTable.workerKind, capacity: runtimeWorkersTable.capacity });
  return worker!;
}

export async function heartbeatRuntimeWorker(workerId: string): Promise<void> {
  await db
    .update(runtimeWorkersTable)
    .set({ lastHeartbeatAt: new Date(), status: "active", updatedAt: new Date() })
    .where(and(eq(runtimeWorkersTable.workerId, workerId), eq(runtimeWorkersTable.status, "active")));
}

export async function stopRuntimeWorker(workerId: string): Promise<void> {
  const now = new Date();
  await db
    .update(runtimeWorkersTable)
    .set({ status: "stopped", stoppedAt: now, updatedAt: now })
    .where(eq(runtimeWorkersTable.workerId, workerId));
}

export async function getRuntimeWorker(workerId: string): Promise<RuntimeWorker | null> {
  const [worker] = await db.select().from(runtimeWorkersTable).where(eq(runtimeWorkersTable.workerId, workerId)).limit(1);
  return worker ?? null;
}

export function startWorkerHeartbeat(workerId: string, intervalMs = 10_000): () => void {
  const timer = setInterval(() => {
    heartbeatRuntimeWorker(workerId).catch(() => {});
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
