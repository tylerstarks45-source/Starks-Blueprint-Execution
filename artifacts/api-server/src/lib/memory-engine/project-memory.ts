import { db, ashProjectMemoryTable, ashProjectsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import type { AshProjectMemory, AshProjectMemoryType } from "@workspace/db";
import { topByRelevance } from "./relevance";
import { recordAudit } from "../governance/audit";
import { actorFor, type GovernedWriteContext } from "../governance/types";

// ─── Project Memory (Layer 3) ──────────────────────────────────────────────

export async function getRelevantProjectMemory(params: {
  projectId: number;
  message: string;
  limit?: number;
}): Promise<AshProjectMemory[]> {
  const rows = await db.select().from(ashProjectMemoryTable).where(eq(ashProjectMemoryTable.projectId, params.projectId));
  const top = topByRelevance(rows, params.message, (r) => ({
    content: `${r.title ?? ""} ${r.content}`,
    tags: r.tags,
    importanceScore: r.importanceScore,
    confidenceScore: r.confidenceScore,
    lastAccessedAt: r.lastAccessedAt,
  }), params.limit ?? 5);

  for (const row of top) {
    await db.update(ashProjectMemoryTable).set({ lastAccessedAt: new Date() }).where(eq(ashProjectMemoryTable.id, row.id)).catch(() => {});
  }
  return top;
}

export async function addProjectMemory(params: {
  projectId: number;
  type: AshProjectMemoryType;
  title?: string;
  content: string;
  metadata?: Record<string, unknown>;
  tags?: string[];
  importanceScore?: number;
  confidenceScore?: number;
}): Promise<AshProjectMemory> {
  return db.transaction(async (tx) => {
    const [project] = await tx
      .select({ userId: ashProjectsTable.userId })
      .from(ashProjectsTable)
      .where(eq(ashProjectsTable.id, params.projectId))
      .limit(1);
    if (!project) throw new Error(`Project memory write references unknown project ${params.projectId}`);

    const values = {
      projectId: params.projectId,
      type: params.type,
      title: params.title ?? null,
      content: params.content,
      metadata: params.metadata ?? {},
      tags: params.tags ?? [],
      importanceScore: params.importanceScore ?? 50,
      confidenceScore: params.confidenceScore ?? 100,
      lastAccessedAt: new Date(),
    };
    const [row] = await tx.insert(ashProjectMemoryTable).values(values).returning();
    const ctx: GovernedWriteContext = {
      ownerUserId: project.userId,
      sourceEngine: "memory_engine.project",
      actor: actorFor("ai"),
      businessId: null,
    };
    await recordAudit(tx, ctx, {
      recordTable: "ash_project_memory",
      recordId: row.id,
      action: "create",
      changes: { after: values },
    });
    return row;
  });
}

export async function listProjectMemory(projectId: number): Promise<AshProjectMemory[]> {
  return db.select().from(ashProjectMemoryTable).where(eq(ashProjectMemoryTable.projectId, projectId));
}
