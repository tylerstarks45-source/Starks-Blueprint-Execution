import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, ashMissionsTable } from "@workspace/db";
import { logEntry, withLog } from "./index";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

const uncertain = (key: string) => ({
  error: "An action may already have completed. Reconcile its result on the Missions page before resuming.",
  reconciliationRequired: true, actionKey: key,
});

export function actionKey(tool: string, args: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify([tool, canonical(args)])).digest("hex");
}

/** Return the saved result before requesting a fresh approval for a replay. */
export async function replayMissionAction(userId: number, missionId: number, stepIndex: number,
  tool: string, args: Record<string, unknown>): Promise<{ value: unknown } | null> {
  const [m] = await db.select({ steps: ashMissionsTable.steps }).from(ashMissionsTable)
    .where(and(eq(ashMissionsTable.id, missionId), eq(ashMissionsTable.userId, userId), eq(ashMissionsTable.status, "running")));
  const step = m?.steps[stepIndex];
  const previous = step?.status === "pending"
    ? step.actions?.find(a => a.key === actionKey(tool, args) && a.status === "succeeded") : undefined;
  return previous ? { value: JSON.parse(previous.result ?? "null") as unknown } : null;
}

/** Save intent before a side effect and its result immediately after. Never repeat an uncertain action. */
export async function runMissionAction(userId: number, missionId: number, stepIndex: number | null, tool: string,
  args: Record<string, unknown>, run: () => Promise<unknown>, approvalId?: number): Promise<unknown> {
  const key = actionKey(tool, args);
  const claim = await db.transaction(async tx => {
    const [m] = await tx.select().from(ashMissionsTable)
      .where(and(eq(ashMissionsTable.id, missionId), eq(ashMissionsTable.userId, userId))).for("update");
    const pendingIndex = m?.steps.findIndex(s => s.status === "pending") ?? -1;
    const allowed = m?.status === "running" || (approvalId != null && m?.status === "waiting_approval");
    if (!m || !allowed || pendingIndex < 0 || (stepIndex !== null && pendingIndex !== stepIndex)) {
      return { value: { error: "The mission changed. Stop this step." } };
    }
    const step = m.steps[pendingIndex]!;
    const pending = step.actions?.find(a => a.status === "started");
    if (pending && approvalId != null && pending.key !== key) {
      return { value: { error: "Another approved action is still in progress or needs reconciliation." } };
    }
    if (pending) return { value: uncertain(pending.key) };
    const previous = step.actions?.find(a => a.key === key);
    if (previous?.status === "succeeded") return { value: JSON.parse(previous.result ?? "null") as unknown };
    if (!previous && step.actions?.some(a => a.status === "retry_required")) {
      return { value: { error: "Retry the exact outstanding action before starting another action on this step." } };
    }
    if (previous) {
      previous.status = "started";
      previous.input = args;
      previous.approvalId = approvalId;
    } else {
      if ((step.actions?.length ?? 0) >= 40) return { value: { error: "This step reached its action limit. Split the remaining work into another step." } };
      step.actions = [...(step.actions ?? []), { key, tool, input: args, status: "started", ...(approvalId != null ? { approvalId } : {}) }];
    }
    await tx.update(ashMissionsTable).set({ steps: m.steps, updatedAt: new Date() }).where(eq(ashMissionsTable.id, missionId));
    return { stepIndex: pendingIndex, retry: previous != null };
  });
  if ("value" in claim) return claim.value;
  try {
    const value = await run();
    if (value && typeof value === "object" && "error" in value && value.error) {
      // Internal validation and launch preflight can reject before any side effect.
      const rejectedBeforeAction = ["create_business", "add_income_stream", "register_asset", "research"].includes(tool)
        || (["launch", "run_integration_action"].includes(tool) && "actionAttempted" in value && value.actionAttempted === false);
      if (!rejectedBeforeAction) return uncertain(key);
      await db.transaction(async tx => {
        const [m] = await tx.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, missionId)).for("update");
        if (!m) return;
        const step = m.steps[claim.stepIndex];
        if (step && claim.retry) {
          const action = step.actions?.find(a => a.key === key);
          if (action) action.status = "retry_required";
        } else if (step) step.actions = step.actions?.filter(a => a.key !== key);
        await tx.update(ashMissionsTable).set({ steps: m.steps }).where(eq(ashMissionsTable.id, missionId));
      });
      return value;
    }
    const text = JSON.stringify(value ?? null);
    const result = text.length <= 12000 ? text : JSON.stringify({ truncated: true, partial: text.slice(0, 12000) });
    await db.transaction(async tx => {
      const [m] = await tx.select().from(ashMissionsTable)
        .where(and(eq(ashMissionsTable.id, missionId), eq(ashMissionsTable.userId, userId))).for("update");
      const action = m?.steps[claim.stepIndex]?.actions?.find(a => a.key === key);
      if (!m || !action) throw new Error("Mission action record disappeared");
      action.status = "succeeded";
      action.result = result;
      if (tool === "launch" && value && typeof value === "object" && "launched" in value && value.launched === true) {
        if ("assetId" in value && typeof value.assetId === "number") action.assetId = value.assetId;
        if ("providerReceipt" in value && value.providerReceipt && typeof value.providerReceipt === "object" &&
          "provider" in value.providerReceipt && typeof value.providerReceipt.provider === "string" &&
          "id" in value.providerReceipt && typeof value.providerReceipt.id === "string") {
          action.providerReceipt = { provider: value.providerReceipt.provider, id: value.providerReceipt.id };
        }
      }
      await tx.update(ashMissionsTable).set({ steps: m.steps, updatedAt: new Date() }).where(eq(ashMissionsTable.id, missionId));
    });
    return value;
  } catch {
    // The provider may have committed before the network/database failed.
    return uncertain(key);
  }
}

/** Only the owner can clear an uncertain result after checking the destination service. */
export async function resolveMissionAction(userId: number, missionId: number, key: string, resolution: "done" | "retry", note: string) {
  return db.transaction(async tx => {
    const [m] = await tx.select().from(ashMissionsTable)
      .where(and(eq(ashMissionsTable.id, missionId), eq(ashMissionsTable.userId, userId))).for("update");
    if (!m) return { error: "Not found", status: 404 } as const;
    if (!["paused", "waiting_owner", "failed"].includes(m.status) || (m.leaseUntil && m.leaseUntil > new Date())) {
      return { error: "Wait for the mission to stop before reconciling an action.", status: 409 } as const;
    }
    const step = m.steps.find(s => s.actions?.some(a => a.key === key && a.status !== "succeeded"));
    const action = step?.actions?.find(a => a.key === key);
    if (!step || !action) return { error: "Uncertain action not found", status: 404 } as const;
    // The runner can outlive its lease, and an inbox approval runs outside the lease.
    const { rows } = await tx.execute(sql`select
      pg_try_advisory_xact_lock(hashtext('ash_mission_run'), ${missionId}::int) as mission_idle,
      case when ${action.approvalId ?? null}::int is null then true
        else pg_try_advisory_xact_lock(hashtext('approval_approve'), ${action.approvalId ?? null}::int) end as approval_idle`);
    const locks = rows[0] as { mission_idle: boolean; approval_idle: boolean };
    if (!locks.mission_idle || !locks.approval_idle) {
      return { error: "Wait for the active request to finish before reconciling this action.", status: 409 } as const;
    }
    if (resolution === "done") {
      action.status = "succeeded";
      action.result = JSON.stringify({ ownerConfirmed: true, note });
      step.notes = [...(step.notes ?? []), `Owner confirmed ${action.tool} completed. ${note}`];
    } else {
      action.status = "retry_required";
    }
    const [mission] = await tx.update(ashMissionsTable).set({
      steps: m.steps, updatedAt: new Date(),
      waitingFor: m.steps.some(s => s.actions?.some(a => a.status === "started"))
        ? "Other uncertain actions still need reconciliation."
        : resolution === "retry" ? "Action confirmed safe to retry. Resume to continue the unfinished work."
          : "Action confirmed completed. Resume to continue the mission.",
      log: withLog(m.log, logEntry("owner", `Owner reconciled ${action.tool} (${key.slice(0, 12)}): ${resolution}. ${note}`)),
    }).where(eq(ashMissionsTable.id, missionId)).returning();
    return { mission: mission! };
  });
}
