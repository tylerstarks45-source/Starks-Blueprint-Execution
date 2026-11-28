import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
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

/** Save intent before a side effect and its result immediately after. Never repeat an uncertain action. */
export async function runMissionAction(userId: number, missionId: number, stepIndex: number, tool: string,
  args: Record<string, unknown>, run: () => Promise<unknown>): Promise<unknown> {
  const key = createHash("sha256").update(JSON.stringify([tool, canonical(args)])).digest("hex");
  const claim = await db.transaction(async tx => {
    const [m] = await tx.select().from(ashMissionsTable)
      .where(and(eq(ashMissionsTable.id, missionId), eq(ashMissionsTable.userId, userId))).for("update");
    if (!m || m.status !== "running" || m.steps.findIndex(s => s.status === "pending") !== stepIndex) {
      return { value: { error: "The mission changed. Stop this step." } };
    }
    const step = m.steps[stepIndex]!;
    const pending = step.actions?.find(a => a.status === "started");
    if (pending) return { value: uncertain(pending.key) };
    const previous = step.actions?.find(a => a.key === key);
    if (previous) return { value: JSON.parse(previous.result ?? "null") as unknown };
    if ((step.actions?.length ?? 0) >= 40) return { value: { error: "This step reached its action limit. Split the remaining work into another step." } };
    step.actions = [...(step.actions ?? []), { key, tool, status: "started" }];
    await tx.update(ashMissionsTable).set({ steps: m.steps, updatedAt: new Date() }).where(eq(ashMissionsTable.id, missionId));
    return { execute: true };
  });
  if ("value" in claim) return claim.value;
  try {
    const value = await run();
    if (value && typeof value === "object" && "error" in value && value.error) {
      // These internal tools return errors only from validation before writing.
      if (!["create_business", "add_income_stream", "register_asset"].includes(tool)) return uncertain(key);
      await db.transaction(async tx => {
        const [m] = await tx.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, missionId)).for("update");
        if (!m) return;
        const step = m.steps[stepIndex];
        if (step) step.actions = step.actions?.filter(a => a.key !== key);
        await tx.update(ashMissionsTable).set({ steps: m.steps }).where(eq(ashMissionsTable.id, missionId));
      });
      return value;
    }
    const text = JSON.stringify(value ?? null);
    const result = text.length <= 12000 ? text : JSON.stringify({ truncated: true, partial: text.slice(0, 12000) });
    await db.transaction(async tx => {
      const [m] = await tx.select().from(ashMissionsTable)
        .where(and(eq(ashMissionsTable.id, missionId), eq(ashMissionsTable.userId, userId))).for("update");
      const action = m?.steps[stepIndex]?.actions?.find(a => a.key === key);
      if (!m || !action) throw new Error("Mission action record disappeared");
      action.status = "succeeded";
      action.result = result;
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
    const step = m.steps.find(s => s.actions?.some(a => a.key === key && a.status === "started"));
    const action = step?.actions?.find(a => a.key === key);
    if (!step || !action) return { error: "Uncertain action not found", status: 404 } as const;
    if (resolution === "done") {
      action.status = "succeeded";
      action.result = JSON.stringify({ ownerConfirmed: true, note });
      step.notes = [...(step.notes ?? []), `Owner confirmed ${action.tool} completed. ${note}`];
    } else {
      step.actions = step.actions!.filter(a => a.key !== key);
    }
    const [mission] = await tx.update(ashMissionsTable).set({
      steps: m.steps, updatedAt: new Date(),
      log: withLog(m.log, logEntry("owner", `Owner reconciled ${action.tool} (${key.slice(0, 12)}): ${resolution}. ${note}`)),
    }).where(eq(ashMissionsTable.id, missionId)).returning();
    return { mission: mission! };
  });
}
