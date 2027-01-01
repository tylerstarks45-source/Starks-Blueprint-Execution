import { and, eq, sql } from "drizzle-orm";
import {
  db,
  platformFundingBudgetsTable,
  platformFundingOperationsTable,
  type PlatformFundingBudget,
  type PlatformFundingOperation,
} from "@workspace/db";
import { ComputeCreditError } from "./credits";

function micros(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new ComputeCreditError(400, "invalid_platform_funding_micros", `${field} must be a positive exact integer number of micro-dollars`);
  return value;
}

async function lockBudget(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], budgetKey: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"platform-funding:" + budgetKey}, 0))`);
}

export interface PlatformFundingAuthorization {
  budgetKey: string;
  authorizationReference: string;
  budgetLimitMicros: number;
  operationKey: string;
  amountMicros: number;
  evidence?: Record<string, unknown>;
}

export async function reservePlatformFunding(input: PlatformFundingAuthorization): Promise<{
  budget: PlatformFundingBudget;
  operation: PlatformFundingOperation;
  deduplicated: boolean;
}> {
  const budgetLimitMicros = micros(input.budgetLimitMicros, "platform budget limit");
  const amountMicros = micros(input.amountMicros, "platform operation reservation");
  if (amountMicros > budgetLimitMicros) throw new ComputeCreditError(402, "platform_inference_budget_exceeded", "platform operation authorization exceeds the total platform budget limit");
  return db.transaction(async (tx) => {
    await lockBudget(tx, input.budgetKey);
    let [budget] = await tx.select().from(platformFundingBudgetsTable).where(eq(platformFundingBudgetsTable.budgetKey, input.budgetKey)).for("update").limit(1);
    if (!budget) {
      const [created] = await tx.insert(platformFundingBudgetsTable).values({
        budgetKey: input.budgetKey,
        authorizationReference: input.authorizationReference,
        budgetLimitMicros,
        evidence: { createdByAuthorization: input.authorizationReference },
      }).returning();
      if (!created) throw new ComputeCreditError(500, "platform_funding_budget_failed", "platform funding budget could not be created");
      budget = created;
    }
    if (budget.status !== "active") throw new ComputeCreditError(409, "platform_funding_budget_inactive", "platform funding budget is not active");
    if (budget.budgetLimitMicros !== budgetLimitMicros) {
      throw new ComputeCreditError(409, "platform_funding_budget_conflict", "platform funding budget limit cannot be redefined");
    }

    const [existing] = await tx.select().from(platformFundingOperationsTable).where(eq(platformFundingOperationsTable.operationKey, input.operationKey)).for("update").limit(1);
    if (existing) {
      if (existing.status === "active" && existing.budgetId === budget.id && existing.reservedMicros === amountMicros) {
        return { budget, operation: existing, deduplicated: true };
      }
      throw new ComputeCreditError(409, "uncertain_repeat_blocked", "platform funding operation cannot be repeated while its outcome is unresolved or finalized");
    }

    const projected = budget.reservedMicros + budget.consumedMicros + amountMicros;
    if (!Number.isSafeInteger(projected)) throw new ComputeCreditError(409, "platform_funding_overflow", "platform funding exposure cannot be represented exactly");
    if (projected > budget.budgetLimitMicros) {
      throw new ComputeCreditError(402, "platform_inference_budget_exceeded", "platform funding budget does not have enough remaining exact micros for this operation");
    }

    const [operation] = await tx.insert(platformFundingOperationsTable).values({
      budgetId: budget.id,
      operationKey: input.operationKey,
      reservedMicros: amountMicros,
      evidence: input.evidence ?? {},
    }).returning();
    if (!operation) throw new ComputeCreditError(500, "platform_funding_operation_failed", "platform funding operation could not be reserved");
    const [updatedBudget] = await tx.update(platformFundingBudgetsTable)
      .set({ reservedMicros: budget.reservedMicros + amountMicros, updatedAt: new Date() })
      .where(eq(platformFundingBudgetsTable.id, budget.id))
      .returning();
    return { budget: updatedBudget!, operation, deduplicated: false };
  });
}

export type PlatformFundingOutcome =
  | { kind: "metered"; actualMicros: number; evidence?: Record<string, unknown> }
  | { kind: "nonbillable_rejected"; evidence?: Record<string, unknown> }
  | { kind: "uncertain"; evidence?: Record<string, unknown> };

export async function finalizePlatformFunding(input: {
  operationKey: string;
  outcome: PlatformFundingOutcome;
}): Promise<PlatformFundingOperation> {
  return db.transaction(async (tx) => {
    const [operation] = await tx.select().from(platformFundingOperationsTable).where(eq(platformFundingOperationsTable.operationKey, input.operationKey)).for("update").limit(1);
    if (!operation) throw new ComputeCreditError(404, "platform_funding_operation_not_found", "platform funding operation was not found");
    await lockBudget(tx, `operation:${input.operationKey}`);
    const [budget] = await tx.select().from(platformFundingBudgetsTable).where(eq(platformFundingBudgetsTable.id, operation.budgetId)).for("update").limit(1);
    if (!budget) throw new ComputeCreditError(500, "platform_funding_budget_missing", "platform funding operation budget is missing");
    if (operation.status === "settled") return operation;
    if (operation.status === "reconciliation_required" && input.outcome.kind === "uncertain") {
      throw new ComputeCreditError(409, "uncertain_repeat_blocked", "uncertain platform funding operation cannot be finalized without authoritative billing evidence");
    }

    const finish = async (actualMicros: number, evidence: Record<string, unknown>) => {
      if (!Number.isSafeInteger(actualMicros) || actualMicros < 0) throw new ComputeCreditError(400, "invalid_platform_funding_actual_cost", "platform funding actual cost must be a nonnegative exact integer number of micro-dollars");
      if (actualMicros > operation.reservedMicros) {
        const [uncertain] = await tx.update(platformFundingOperationsTable)
          .set({ status: "reconciliation_required", evidence: { ...((operation.evidence ?? {}) as Record<string, unknown>), ...evidence, overrunActualMicros: actualMicros }, updatedAt: new Date() })
          .where(eq(platformFundingOperationsTable.id, operation.id))
          .returning();
        return uncertain!;
      }
      const released = operation.reservedMicros - actualMicros;
      const [updated] = await tx.update(platformFundingOperationsTable)
        .set({
          status: "settled",
          consumedMicros: operation.consumedMicros + actualMicros,
          releasedMicros: operation.releasedMicros + released,
          evidence: { ...((operation.evidence ?? {}) as Record<string, unknown>), ...evidence },
          updatedAt: new Date(),
        })
        .where(eq(platformFundingOperationsTable.id, operation.id))
        .returning();
      await tx.update(platformFundingBudgetsTable)
        .set({
          reservedMicros: budget.reservedMicros - operation.reservedMicros,
          consumedMicros: budget.consumedMicros + actualMicros,
          updatedAt: new Date(),
        })
        .where(eq(platformFundingBudgetsTable.id, budget.id));
      return updated!;
    };

    if (input.outcome.kind === "uncertain") {
      if (operation.status === "reconciliation_required") return operation;
      const [updated] = await tx.update(platformFundingOperationsTable)
        .set({ status: "reconciliation_required", evidence: { ...((operation.evidence ?? {}) as Record<string, unknown>), ...(input.outcome.evidence ?? {}) }, updatedAt: new Date() })
        .where(and(eq(platformFundingOperationsTable.id, operation.id), eq(platformFundingOperationsTable.status, "active")))
        .returning();
      return updated ?? operation;
    }
    if (input.outcome.kind === "nonbillable_rejected") return finish(0, input.outcome.evidence ?? {});
    return finish(input.outcome.actualMicros, input.outcome.evidence ?? {});
  });
}
