// Background runner for ASH missions. Each run claims a few due missions with a
// lease (safe across replicas), does one step of each, and writes progress back.
import { db, missionLockPool, ashMissionsTable, pendingApprovalsTable, usersTable, type AshMission, type MissionStep } from "@workspace/db";
import { and, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { complete } from "../openrouter";
import { chainFor, chainForAgentMode } from "../models";
import { OutOfCreditsError, DailyAiLimitError } from "../credits";
import { logger } from "../logger";
import { notifyAdmins } from "../admin-alerts";
import { resumeMissionLaunch, runAshAgent, type AgentStep } from "../ash-agent";
import { runExecutiveBrain } from "../executive-brain";
import { actionKey } from "./action-journal";
import { MISSION_TOOL_NAMES } from "../ash-agent/tools";
import { getEffectiveControl, toolActionKind } from "../ash-control/policy";
import { logEntry, withLog, onApprovalResolved } from "./index";
import { registerRuntimeWorker, startWorkerHeartbeat, stopRuntimeWorker, type RuntimeWorkerRegistration } from "../runtime/workers";

const POLL_MS = 20_000;
const BATCH = 3;
const STEP_PACE_MS = 15_000;
const MAX_FAILURES = 3;
const MAX_PLAN_STEPS = 8;

let running = false;
let timer: NodeJS.Timeout | null = null;
let missionWorker: RuntimeWorkerRegistration | null = null;
let stopMissionWorkerHeartbeat: (() => void) | null = null;
const active = new Set<Promise<void>>();

export async function claimDueMissions(limit = BATCH): Promise<AshMission[]> {
  const res = await db.execute(sql`
    update ash_missions set lease_until = now() + interval '10 minutes'
    where id in (
      select id from ash_missions
      where status in ('planning', 'running') and next_run_at <= now()
        and (lease_until is null or lease_until < now())
      order by next_run_at limit ${limit}
      for update skip locked
    ) returning id`);
  const ids = (res.rows as Array<{ id: number }>).map((r) => Number(r.id));
  if (!ids.length) return [];
  return db.select().from(ashMissionsTable).where(inArray(ashMissionsTable.id, ids));
}

// Writes the run's outcome unless the owner paused/cancelled the mission meanwhile.
// Returns false when the owner's status was kept.
async function finish(m: AshMission, patch: Partial<AshMission>): Promise<boolean> {
  return db.transaction(async tx => {
    const [current] = await tx.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, m.id)).for("update");
    if (!current || current.leaseUntil?.getTime() !== m.leaseUntil?.getTime()) return false;
    const activeStatus = ["planning", "running"].includes(current.status);
    const steps = (patch.steps ?? current.steps).map((step, index) => ({
      ...step,
      connectionWait: activeStatus ? step.connectionWait : current.steps[index]?.connectionWait,
      actions: current.steps[index]?.actions ?? step.actions,
      notes: [...new Set([...(current.steps[index]?.notes ?? []), ...(step.notes ?? [])])],
    }));
    const newEntries = (patch.log ?? []).slice((m.log ?? []).length);
    await tx.update(ashMissionsTable).set({
      ...(activeStatus ? patch : {}), steps,
      leaseUntil: null, updatedAt: new Date(), log: withLog(current.log, ...newEntries),
    }).where(eq(ashMissionsTable.id, m.id));
    return activeStatus;
  });
}

// Approvals the owner decided while the step was still running found the mission "running" and
// couldn't wake it; replay those decisions now that it waits.
async function settleEarlyDecisions(m: AshMission, since: Date): Promise<void> {
  const decided = await db.select().from(pendingApprovalsTable).where(and(
    eq(pendingApprovalsTable.userId, m.userId), ne(pendingApprovalsTable.status, "pending"),
    gte(pendingApprovalsTable.createdAt, since), sql`${pendingApprovalsTable.payload}->>'missionId' = ${String(m.id)}`));
  for (const a of decided) await onApprovalResolved(a, a.status === "approved", a.executedAt ? "done" : undefined);
}

// Calls that failed and weren't retried successfully (same tool, same arguments) later in the same turn.
const sameCall = (a: AgentStep, b: AgentStep) => a.tool === b.tool && a.args === b.args;
const unresolvedFailures = (steps: AgentStep[]) =>
  [...new Set(steps.filter((s, i) => !s.ok && !steps.slice(i + 1).some((t) => sameCall(t, s) && t.ok)).map((s) => s.tool))];

/** A step that stopped partway: carries the step list with notes of what already succeeded, so the retry doesn't redo it. */
class StepIncomplete extends Error {
  constructor(message: string, readonly steps: MissionStep[]) { super(message); }
}

function parsePlan(text: string): string[] {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return [];
  try {
    const parsed = JSON.parse(match[0]) as { steps?: unknown };
    return Array.isArray(parsed.steps)
      ? parsed.steps.filter((s): s is string => typeof s === "string" && s.trim().length > 0).map((s) => s.trim().slice(0, 300)).slice(0, MAX_PLAN_STEPS)
      : [];
  } catch {
    return [];
  }
}

const levelNote = async (m: AshMission) => {
  const c = await getEffectiveControl(m.userId, m.businessId);
  return `Owner's ASH Control level: ${c.level}. Actions that need approval are queued for the owner automatically; when a tool returns awaiting_approval, stop and summarize.`;
};

async function canonicalMissionPlanningContext(m: AshMission): Promise<{ note: string; taskTitles: string[]; projectId: number } | null> {
  try {
    const brain = await runExecutiveBrain({
      userId: m.userId,
      message: m.goal,
      history: [],
      planningMode: "deterministic",
      includeCognitiveCycle: false,
      businessId: m.businessId,
    });
    return {
      note: (brain.canonicalPlanning?.contextNote ?? "").slice(0, 2_500),
      taskTitles: brain.canonicalPlanning?.tasks.map((task) => task.description).filter((title) => title.trim().length >= 3).slice(0, MAX_PLAN_STEPS) ?? [],
      projectId: brain.project.id,
    };
  } catch (err) {
    logger.warn({ err, missionId: m.id }, "Canonical mission cognitive scaffold failed; continuing with mission planner fallback");
    return null;
  }
}

async function planMission(m: AshMission): Promise<Partial<AshMission>> {
  const canonical = await canonicalMissionPlanningContext(m);
  const result = await complete({
    userId: m.userId,
    models: chainFor("reasoning"),
    systemPrompt: `You are ASH planning a mission for a business owner. Break the goal into 3-${MAX_PLAN_STEPS} concrete steps you can carry out with these tools: ${MISSION_TOOL_NAMES.join(", ")}. Use launch to put pages, products, newsletters and posts live on the owner's connected sites (check list_launch_options first). Use read_connected_service to look up recent Shopify orders, sample products or YouTube channel details (check list_capabilities for connection readiness). Steps that need things you can't do (payments, logins, unconnected services) should be phrased as preparing the work and asking the owner. Reply with JSON only: {"steps": ["..."]}`,
    prompt: `Goal: ${m.goal}${m.businessId != null ? `\nBusiness id: ${m.businessId}` : ""}${canonical?.note ? `\n\nCanonical executive planning evidence (use it, do not repeat it verbatim):\n${canonical.note}` : ""}`,
    businessId: m.businessId ?? undefined,
    missionId: m.id,
    ashSubsystem: "ash_missions",
    agentId: "mission_planner",
    priority: "normal",
  });
  const titles = parsePlan(result.content);
  const effectiveTitles = titles.length > 0 ? titles : (canonical?.taskTitles ?? []).slice(0, MAX_PLAN_STEPS);
  if (!effectiveTitles.length) throw new Error("Planner returned no steps");
  const steps: MissionStep[] = effectiveTitles.map((title) => ({ title, status: "pending" }));
  return {
    status: "running", steps, failureCount: 0, nextRunAt: new Date(),
    log: withLog(m.log,
      ...(canonical ? [logEntry("plan", `Canonical executive planning scaffolded mission project ${canonical.projectId} with validated readiness, risk and learning evidence.`)] : []),
      logEntry("plan", `Plan: ${effectiveTitles.map((t, i) => `${i + 1}. ${t}`).join(" ")}`),
    ),
  };
}

async function runStep(m: AshMission): Promise<Partial<AshMission>> {
  const idx = m.steps.findIndex((s) => s.status === "pending");
  if (idx < 0) {
    return { status: "completed", completedAt: new Date(), log: withLog(m.log, logEntry("status", "All steps done")) };
  }
  if (m.stepRuns >= m.maxStepRuns) {
    return { status: "paused", waitingFor: "Step budget used up. Resume to let ASH keep going.", log: withLog(m.log, logEntry("status", "Paused: step budget used up")) };
  }
  const notes = m.steps[idx]!.notes ?? [];
  if (m.steps[idx]!.actions?.some(a => a.status === "started")) {
    return { status: "waiting_owner", waitingFor: "An interrupted action needs reconciliation. Check the destination service and resolve it below before resuming." };
  }
  const completedActions = (m.steps[idx]!.actions ?? []).filter(a => a.status === "succeeded");
  const retries = (m.steps[idx]!.actions ?? []).filter(a => a.status === "retry_required");
  const connectionWait = m.steps[idx]!.connectionWait;
  if (connectionWait) {
    const result = connectionWait.fingerprint
      ? await resumeMissionLaunch(m.userId, m.id, idx, m.businessId, connectionWait.input, connectionWait.fingerprint)
      : { connectionRequired: true, message: "Verify the provider connection to resume this action." };
    if ("approvalId" in result && result.approvalId) {
      return { status: "waiting_approval", approvalId: result.approvalId, waitingFor: "Your approval in the Approvals inbox" };
    }
    if ("connectionRequired" in result && result.connectionRequired) {
      return { status: "waiting_connection", waitingFor: result.message,
        steps: m.steps.map((s, i) => i === idx ? { ...s, connectionWait: { input: connectionWait.input } } : s) };
    }
    if (!("completed" in result && result.completed)) return { status: "waiting_owner", waitingFor: result.message };
    return { nextRunAt: new Date(), failureCount: 0,
      steps: m.steps.map((s, i) => i === idx ? { ...s, connectionWait: undefined } : s),
      log: withLog(m.log, logEntry("tool", "Saved launch action recorded in the mission journal.")) };
  }
  const retryNote = retries.map(a => `${a.tool} ${a.input ? JSON.stringify(a.input) : "Original input is unavailable on this older record. Ask the owner to complete it in the destination service and confirm completion on Missions."} (action ${a.key})`).join("\n");
  const ownerConfirmation = m.steps[idx]!.ownerAction?.confirmation;
  const recorded = completedActions.map(a => `Previously completed ${a.tool}: ${a.result?.slice(0, 1500)}`).join("\n");
  const done = m.steps.map((s, i) => `${i + 1}. [${s.status}] ${s.title}${s.result ? ` → ${s.result.slice(0, 300)}` : ""}`).join("\n");
  const recent = (m.log ?? []).slice(-8).map((e) => `- ${e.kind}: ${e.message.slice(0, 300)}`).join("\n");
  const result = await runAshAgent({
    userId: m.userId,
    systemPrompt: `You are ASH working on a long-running mission for the owner, in the background (the owner isn't watching). Do only the current step, using tools. Never invent results. If the step needs something only the owner can do (log in, pay, verify identity, accept terms), call request_owner_action. Finish with a 1-3 sentence summary of what you did.\n${await levelNote(m)}`,
    messages: [{
      role: "user",
      content: `Mission goal: ${m.goal}${m.businessId != null ? `\nBusiness id: ${m.businessId}` : ""}\n\nPlan:\n${done}\n\nRecent activity:\n${recent || "- none"}\n\nCurrent step ${idx + 1}: ${m.steps[idx]!.title}${notes.length ? `\nAlready handled in this step:\n${notes.map((n) => `- ${n}`).join("\n")}` : ""}\nAlready completed actions, use these results and do not repeat them with different arguments:\n${recorded || "none"}\nActions the owner confirmed safe to retry, complete these exact calls before finishing:\n${retryNote || "none"}\nOwner confirmation for this step:\n${ownerConfirmation ? `${ownerConfirmation.completesStep ? "The owner confirmed the whole milestone." : "The owner confirmed the requested prerequisite. Continue any remaining work."} ${ownerConfirmation.note}` : "none"}`,
    }],
    models: chainForAgentMode("business"),
    maxSteps: 6,
    toolNames: MISSION_TOOL_NAMES,
    control: { interactive: false, missionId: m.id, businessId: m.businessId, stepIndex: idx },
    businessId: m.businessId,
    missionId: m.id,
    ashSubsystem: "ash_missions",
    agentId: "mission_runner",
  });
  const toolLog = result.steps.filter((s) => s.tool !== "request_owner_action")
    .map((s) => logEntry("tool", `${s.tool}${s.approvalId ? " → queued for approval" : s.ok ? "" : " failed"}`));
  const approvals = result.steps.filter((s) => s.approvalId != null);
  const approval = approvals[0];
  const ownerAsk = result.steps.find((s) => s.tool === "request_owner_action" && s.note);
  const base = { stepRuns: m.stepRuns + 1, failureCount: 0 };
  if (result.steps.some(s => s.reconciliationRequired)) {
    return { ...base, status: "waiting_owner", waitingFor: result.content.slice(0, 1000),
      log: withLog(m.log, ...toolLog, logEntry("owner", "Action result uncertain. Waiting for owner reconciliation.")) };
  }
  // What already succeeded in this attempt, so a resume or retry doesn't redo it.
  const doneNotes = result.steps.filter((s) => s.ok && s.args != null && s.approvalId == null && toolActionKind(s.tool) !== "read")
    .map((s) => `Already done in an earlier attempt, do not repeat: ${s.tool} ${s.args!.slice(0, 200)}`);
  const notedSteps = m.steps.map((s, i) => (i === idx && doneNotes.length ? { ...s, notes: [...(s.notes ?? []), ...doneNotes].slice(-20) } : s));
  const connection = result.steps.find(s => s.connectionRequired && s.args);
  if (connection?.args) {
    const input = JSON.parse(connection.args) as Record<string, unknown>;
    const key = actionKey("launch", input);
    if (retries.some(a => a.key !== key)) throw new StepIncomplete("Resolve the outstanding action before waiting for another connection.", notedSteps);
    notedSteps[idx] = { ...notedSteps[idx]!, connectionWait: { input } };
  }
  if (approval) {
    return { ...base, steps: notedSteps, status: "waiting_approval", approvalId: approval.approvalId!, waitingFor: approvals.length > 1 ? `${approvals.length} actions waiting in your Approvals inbox` : "Your approval in the Approvals inbox",
      log: withLog(m.log, ...toolLog, logEntry("approval", `Waiting for approval: ${result.content.slice(0, 500)}`)) };
  }
  if (connection) {
    return { steps: notedSteps, status: "waiting_connection", waitingFor: result.content.slice(0, 1000),
      log: withLog(m.log, ...toolLog, logEntry("status", "Waiting for the owner to verify a provider connection.")) };
  }
  if (ownerAsk) {
    notedSteps[idx] = { ...notedSteps[idx]!, ownerAction: { request: ownerAsk.note!.slice(0, 1000), requestedAt: new Date().toISOString() } };
    return { ...base, steps: notedSteps, status: "waiting_owner", waitingFor: ownerAsk.note!.slice(0, 1000),
      log: withLog(m.log, ...toolLog, logEntry("owner", `Needs the owner: ${ownerAsk.note!}`)) };
  }
  const failed = unresolvedFailures(result.steps);
  if (failed.length) throw new StepIncomplete(`Step not finished: ${failed.join(", ")} failed`, notedSteps);
  if (result.toolLimitReached) throw new StepIncomplete("Step not finished: ASH reached the tool limit with work remaining.", notedSteps);
  const [latest] = await db.select({ steps: ashMissionsTable.steps }).from(ashMissionsTable).where(eq(ashMissionsTable.id, m.id));
  if (latest?.steps[idx]?.actions?.some(action => action.status !== "succeeded")) {
    throw new StepIncomplete("Step not finished: a saved action still requires retry or reconciliation.", notedSteps);
  }
  const hasPriorEvidence = !ownerConfirmation && completedActions.length > 0;
  const hasToolEvidence = result.steps.some(s => s.ok && s.args != null && (!ownerConfirmation || !s.replayed));
  if (!ownerConfirmation?.completesStep && !hasPriorEvidence && !hasToolEvidence) {
    throw new StepIncomplete("Step not finished: ASH did not produce a successful tool result.", notedSteps);
  }
  const steps = m.steps.map((s, i) => (i === idx ? { ...s, status: "done" as const, result: result.content.slice(0, 1500) } : s));
  const allDone = steps.every((s) => s.status !== "pending");
  return {
    ...base, steps,
    status: allDone ? "completed" : "running",
    ...(allDone ? { completedAt: new Date() } : {}),
    nextRunAt: new Date(Date.now() + STEP_PACE_MS),
    log: withLog(m.log, ...toolLog, logEntry("step", `Step ${idx + 1} done: ${result.content.slice(0, 800)}`),
      ...(allDone ? [logEntry("status", "Mission completed")] : [])),
  };
}

async function runClaimedMission(m: AshMission): Promise<void> {
  try {
    const { rows } = await db.execute(sql`select now() as now`);
    const startedAt = new Date((rows[0] as { now: string | Date }).now);
    const [owner] = await db.select({ active: usersTable.active }).from(usersTable).where(eq(usersTable.id, m.userId));
    if (!owner || owner.active === false) {
      await finish(m, { status: "paused", waitingFor: "The account is suspended.", log: withLog(m.log, logEntry("status", "Paused: the account is suspended")) });
      return;
    }
    const patch = m.status === "planning" ? await planMission(m) : await runStep(m);
    await finish(m, patch);
    // Also when the owner paused meanwhile: the step list just written lacks those decisions' notes.
    if (patch.status === "waiting_approval") await settleEarlyDecisions(m, startedAt);
  } catch (err) {
    if (err instanceof OutOfCreditsError || err instanceof DailyAiLimitError) {
      await finish(m, { status: "paused", waitingFor: err.message, log: withLog(m.log, logEntry("status", `Paused: ${err.message}`)) });
      return;
    }
    const failures = m.failureCount + 1;
    const message = err instanceof Error ? err.message : String(err);
    const keep = err instanceof StepIncomplete ? { steps: err.steps } : {};
    logger.warn({ missionId: m.id, err: message }, "ASH mission step failed");
    if (failures >= MAX_FAILURES) {
      void notifyAdmins({
        title: "ASH mission failed",
        message: `Mission #${m.id} for user #${m.userId} failed ${failures} times in a row: ${message.slice(0, 200)}`,
        dedupeKey: `admin_mission_fail_${m.id}`,
      });
    }
    await finish(m, failures >= MAX_FAILURES
      ? { ...keep, status: "failed", failureCount: failures, waitingFor: "Failed 3 times in a row. Resume to retry.", log: withLog(m.log, logEntry("error", `Failed: ${message.slice(0, 300)}`)) }
      : { ...keep, failureCount: failures, nextRunAt: new Date(Date.now() + 60_000 * 2 ** failures), log: withLog(m.log, logEntry("error", `Retrying after error: ${message.slice(0, 300)}`)) });
  }
}

// A long provider call can outlast its lease. Keep another replica out until it finishes.
export async function runMissionOnce(m: AshMission): Promise<void> {
  const client = await missionLockPool.connect();
  let locked = false;
  try {
    const { rows } = await client.query<{ locked: boolean }>("select pg_try_advisory_lock(hashtext('ash_mission_run'), $1::int) as locked", [m.id]);
    locked = rows[0]?.locked === true;
    if (!locked) return;
    const [current] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, m.id));
    if (!current || current.leaseUntil?.getTime() !== m.leaseUntil?.getTime()) return;
    if (!["planning", "running"].includes(current.status)) {
      await finish(current, {});
      return;
    }
    await runClaimedMission(current);
  } finally {
    try {
      if (locked) await client.query("select pg_advisory_unlock(hashtext('ash_mission_run'), $1::int)", [m.id]);
    } finally {
      client.release();
    }
  }
}

async function poll(): Promise<void> {
  try {
    const capacity = BATCH - active.size;
    if (capacity <= 0) return;
    const missions = await claimDueMissions(capacity);
    for (const m of missions) {
      const p = runMissionOnce(m)
        .catch(err => logger.error({ err, missionId: m.id }, "Mission run interrupted before saving its outcome"))
        .finally(() => active.delete(p));
      active.add(p);
    }
  } catch (err) {
    logger.error({ err }, "ASH mission poll failed");
  } finally {
    if (running) timer = setTimeout(poll, POLL_MS);
  }
}

export function startMissionRunner(): void {
  if (running) return;
  running = true;
  registerRuntimeWorker({ workerKind: "mission", capacity: BATCH, metadata: { pollMs: POLL_MS, batch: BATCH } })
    .then((registration) => {
      if (!running) {
        void stopRuntimeWorker(registration.workerId).catch(() => {});
        return;
      }
      missionWorker = registration;
      stopMissionWorkerHeartbeat = startWorkerHeartbeat(registration.workerId);
    })
    .catch((err) => logger.warn({ err }, "Mission worker registration unavailable"));
  timer = setTimeout(poll, POLL_MS);
  logger.info({ pollMs: POLL_MS }, "ASH mission runner started");
}

// Resolves once in-flight mission steps finish.
export async function stopMissionRunner(): Promise<void> {
  running = false;
  if (timer) clearTimeout(timer);
  stopMissionWorkerHeartbeat?.();
  stopMissionWorkerHeartbeat = null;
  const worker = missionWorker;
  missionWorker = null;
  if (worker) await stopRuntimeWorker(worker.workerId).catch((err) => logger.warn({ err }, "Failed to mark mission worker stopped"));
  await Promise.allSettled([...active]);
}
