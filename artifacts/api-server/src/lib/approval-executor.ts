import { db, pool, systemActivityEventsTable, ashMissionsTable, pendingApprovalsTable, type PendingApproval } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import { getTool, checkToolArgs } from "./ash-agent/tools";
import { connectorScope, runConnectorAction } from "./connector-actions";
import { runMissionAction } from "./ash-missions/action-journal";
import { launchInput, runLaunchAction } from "./launch";
import { integrationExecutionFingerprint, runIntegrationAction } from "./custom-integrations";
import { executeApprovedBusinessImportSandboxImprovement } from "./business-import";
import { executeApprovedApexSandboxLaunch } from "./apex";
import { executeApprovedFinancialGrowthSpending } from "./financial-growth";
import { executeApprovedUnifiedTool } from "./unified-tool-execution";

// ─── Autonomous action executor ───────────────────────────────────────────────
//
// ASH proposes higher-risk growth actions as pending_approvals rows (see
// lib/approvals.ts). Nothing is applied until the owner explicitly approves.
// When they do, this executor carries out the action described by the row's
// `payload.action`, records `executedAt`, and snapshots the prior state into
// `undoPayload` so the action can be reversed. Every action is also logged to
// the system activity feed so the user has a full audit trail.
//
// Actions are intentionally allow-listed here — an approval whose payload has no
// recognized `action` is treated as a decision-only record (e.g. an "investigate
// this failure" escalation) and simply left approved with no side effects.

export interface ExecutionResult {
  executed: boolean;
  reversible: boolean;
  detail: string;
  checkoutUrl?: string;
  undoPayload?: Record<string, unknown> | null;
}

type ActionPayload = Record<string, unknown> & { action?: string };

const REVERSIBLE_ACTIONS = new Set(["promote_ab_variant"]);

export function isExecutableApproval(approval: Pick<PendingApproval, "payload">): boolean {
  const action = (approval.payload as ActionPayload | null)?.action;
  return typeof action === "string" && KNOWN_ACTIONS.has(action);
}

const KNOWN_ACTIONS = new Set(["promote_ab_variant", "ash_tool", "unified_tool", "run_connector_action", "business_import_sandbox_improvement", "apex_sandbox_launch", "financial_growth_mission_spending"]);

// ─── Execute an approved action ───────────────────────────────────────────────

export async function executeApprovedAction(approval: PendingApproval): Promise<ExecutionResult> {
  const payload = (approval.payload ?? {}) as ActionPayload;
  const action = typeof payload.action === "string" ? payload.action : null;

  if (!action || !KNOWN_ACTIONS.has(action)) {
    return { executed: false, reversible: false, detail: "No executable action on this approval." };
  }

  switch (action) {
    case "promote_ab_variant":
      return promoteAbVariant(approval, payload);
    case "ash_tool":
      return runApprovedAshTool(approval, payload);
    case "unified_tool":
      return runApprovedUnifiedToolAction(approval);
    case "run_connector_action":
      return runApprovedConnectorAction(approval, payload);
    case "business_import_sandbox_improvement":
      return runApprovedBusinessImportSandboxImprovement(approval, payload);
    case "apex_sandbox_launch":
      return runApprovedApexSandboxLaunch(approval, payload);
    case "financial_growth_mission_spending":
      return runApprovedFinancialGrowthMissionSpending(approval, payload);
    default:
      return { executed: false, reversible: false, detail: `Unknown action: ${action}` };
  }
}

async function runApprovedUnifiedToolAction(approval: PendingApproval): Promise<ExecutionResult> {
  const result = await executeApprovedUnifiedTool(approval);
  if (result.status !== "completed") {
    return { executed: false, reversible: false, detail: result.error ?? "Unified tool execution did not verify." };
  }
  const payload = approval.payload && typeof approval.payload === "object" && !Array.isArray(approval.payload)
    ? approval.payload as Record<string, unknown>
    : {};
  const executionInput = payload["executionInput"] && typeof payload["executionInput"] === "object" && !Array.isArray(payload["executionInput"])
    ? payload["executionInput"] as Record<string, unknown>
    : {};
  const checkoutUrl = payload["tool"] === "launch" && executionInput["connectorId"] === "stripe" &&
    result.result && typeof result.result === "object" && !Array.isArray(result.result) &&
    typeof (result.result as Record<string, unknown>)["url"] === "string"
    ? String((result.result as Record<string, unknown>)["url"])
    : undefined;
  return {
    executed: true,
    reversible: false,
    detail: JSON.stringify({
      executionId: result.receipt?.executionId,
      verificationPassed: result.receipt?.verification.passed === true,
      resultPreview: result.result,
    }).slice(0, 500),
    ...(checkoutUrl ? { checkoutUrl } : {}),
  };
}

// A server-side ASH tool call that the owner's ASH Control settings held back.
// The tool itself re-checks ownership of everything it touches.
async function runApprovedAshTool(approval: PendingApproval, payload: ActionPayload): Promise<ExecutionResult> {
  const tool = typeof payload["tool"] === "string" ? getTool(payload["tool"]) : undefined;
  if (!tool || tool.kind !== "server" || !tool.run) {
    return { executed: false, reversible: false, detail: "This ASH action can't be run automatically." };
  }
  const journalArgs = (payload["args"] ?? {}) as Record<string, unknown>;
  const executionArgsValue = payload["executionArgs"];
  const executionArgs = executionArgsValue && typeof executionArgsValue === "object" && !Array.isArray(executionArgsValue)
    ? executionArgsValue as Record<string, unknown>
    : journalArgs;
  const checked = checkToolArgs(tool.name, executionArgs);
  if (!checked.ok) return { executed: false, reversible: false, detail: checked.error };
  const journalChecked = checkToolArgs(tool.name, journalArgs);
  if (!journalChecked.ok) return { executed: false, reversible: false, detail: journalChecked.error };
  if (tool.name === "run_integration_action") {
    const expectedIntegrationFingerprint = payload["integrationFingerprint"];
    if (typeof expectedIntegrationFingerprint !== "string") {
      return { executed: false, reversible: false, detail: "This integration approval predates revision binding. Request a new approval." };
    }
    const currentIntegrationFingerprint = await integrationExecutionFingerprint(approval.userId, String(checked.args["integration"] ?? ""), approval.businessId ?? null);
    if (currentIntegrationFingerprint !== expectedIntegrationFingerprint) {
      return { executed: false, reversible: false, detail: "The integration or its credential changed after approval. Request a new approval." };
    }
  }
  const fingerprint = tool.name === "launch" && typeof payload.connectionFingerprint === "string" ? payload.connectionFingerprint : undefined;
  // Legacy custom-integration approvals may predate the business argument.
  const runArgs = tool.name === "run_integration_action" && approval.businessId != null
    ? { ...checked.args, businessId: approval.businessId }
    : tool.name === "research"
      ? { ...checked.args, __ownerApproved: true }
      : checked.args;
  const run = () => {
    if (fingerprint) return runLaunchAction(approval.userId, launchInput(checked.args), fingerprint);
    if (tool.name === "run_integration_action") {
      return runIntegrationAction(
        approval.userId,
        String(checked.args["integration"] ?? ""),
        String(checked.args["action"] ?? ""),
        ((checked.args["params"] ?? {}) as Record<string, unknown>),
        approval.businessId ?? null,
        String(payload["integrationFingerprint"] ?? ""),
      );
    }
    return tool.run!(approval.userId, runArgs);
  };
  const missionId = Number(payload["missionId"]);
  const stepIndex = typeof payload["stepIndex"] === "number" && Number.isInteger(payload["stepIndex"]) ? payload["stepIndex"] : null;
  const result = Number.isInteger(missionId) && missionId > 0
    ? await runMissionAction(approval.userId, missionId, stepIndex, tool.name, journalChecked.args, run, approval.id)
    : await run();
  if (result && typeof result === "object" && "error" in result) {
    const detail = String(result.error);
    if (fingerprint && "needsConnection" in result && result.needsConnection) {
      await db.transaction(async tx => {
        const [mission] = await tx.select().from(ashMissionsTable).where(and(eq(ashMissionsTable.id, missionId),
          eq(ashMissionsTable.userId, approval.userId))).for("update");
        const step = stepIndex == null ? undefined : mission?.steps[stepIndex];
        if (!mission || !step?.connectionWait || step.connectionWait.fingerprint !== fingerprint ||
          !["running", "waiting_approval", "paused"].includes(mission.status)) return;
        step.connectionWait = { input: step.connectionWait.input };
        await tx.update(ashMissionsTable).set({
          steps: mission.steps, approvalId: null, waitingFor: detail, updatedAt: new Date(),
          ...(mission.status === "paused" ? {} : { status: "waiting_connection" }),
        }).where(eq(ashMissionsTable.id, missionId));
        await tx.update(pendingApprovalsTable).set({ status: "rejected", resolvedAt: new Date() })
          .where(and(eq(pendingApprovalsTable.id, approval.id), eq(pendingApprovalsTable.status, "pending")));
      });
    }
    if ("reconciliationRequired" in result && result.reconciliationRequired) {
      await db.update(ashMissionsTable).set({ status: "waiting_owner", waitingFor: detail, updatedAt: new Date() })
        .where(and(eq(ashMissionsTable.id, missionId), eq(ashMissionsTable.userId, approval.userId),
          inArray(ashMissionsTable.status, ["running", "waiting_approval"])));
    }
    return { executed: false, reversible: false, detail };
  }
  const checkoutUrl = tool.name === "launch" && checked.args.connectorId === "stripe" &&
    result && typeof result === "object" && "url" in result && typeof result.url === "string" ? result.url : undefined;
  return { executed: true, reversible: false, detail: JSON.stringify(result ?? null).slice(0, 500), checkoutUrl };
}

async function runApprovedFinancialGrowthMissionSpending(approval: PendingApproval, payload: ActionPayload): Promise<ExecutionResult> {
  if (approval.businessId == null || payload["businessId"] == null || approval.businessId !== Number(payload["businessId"])) {
    return { executed: false, reversible: false, detail: "Approval business scope does not match the financial growth spending payload." };
  }
  const result = await executeApprovedFinancialGrowthSpending(approval.userId, payload);
  if (result && typeof result === "object" && "error" in result) {
    return { executed: false, reversible: false, detail: String(result.error) };
  }
  return {
    executed: true,
    reversible: false,
    detail: `Financial growth simulated budget reservation completed for spending decision ${String(payload.decisionId ?? "unknown")}; no live money movement occurred.`,
  };
}

// A sandbox-only APEX launch. The approval is re-bound to the exact cycle,
// business, tested build artifact and integration package at execution time.
async function runApprovedApexSandboxLaunch(approval: PendingApproval, payload: ActionPayload): Promise<ExecutionResult> {
  if (approval.businessId !== Number(payload["businessId"] ?? NaN)) {
    return { executed: false, reversible: false, detail: "Approval business scope does not match the APEX sandbox launch payload." };
  }
  const result = await executeApprovedApexSandboxLaunch(approval.userId, payload);
  if ("error" in result) return { executed: false, reversible: false, detail: String(result.error) };
  return {
    executed: true,
    reversible: false,
    detail: `APEX sandbox launch completed for cycle ${String(payload.cycleId ?? "unknown")}; no production deployment, external mutation or real-money activation occurred.`,
  };
}

async function runApprovedBusinessImportSandboxImprovement(approval: PendingApproval, payload: ActionPayload): Promise<ExecutionResult> {
  const result = await executeApprovedBusinessImportSandboxImprovement(approval.userId, payload);
  if (!result.ok) return { executed: false, reversible: false, detail: result.error ?? "The imported-business sandbox improvement failed." };
  return {
    executed: true,
    reversible: false,
    detail: `Imported-business sandbox improvement completed (${String((result.outcome as Record<string, unknown> | undefined)?.actionType ?? "sandbox")}).`,
  };
}

// A connector action ASH proposed in chat or the Builder. It runs with the owner's credentials as they are at approval time.
async function runApprovedConnectorAction(approval: PendingApproval, payload: ActionPayload): Promise<ExecutionResult> {
  const { connectorId, connectorAction, params, systemInstanceId, workspaceId } = payload;
  if (typeof connectorId !== "string" || typeof connectorAction !== "string" ||
      (systemInstanceId !== null && typeof systemInstanceId !== "number") ||
      !params || typeof params !== "object" || Array.isArray(params)) {
    return { executed: false, reversible: false, detail: "This connector action is missing its service or action name." };
  }
  const scope = await connectorScope(approval.userId, systemInstanceId);
  if (!scope || scope.businessId !== approval.businessId || scope.workspaceId !== workspaceId) {
    return { executed: false, reversible: false, detail: "The connector action's system or business changed. Request a new approval." };
  }
  const expectedFingerprint = payload["credentialFingerprint"];
  if (typeof expectedFingerprint !== "string") {
    return { executed: false, reversible: false, detail: "This connector approval predates credential binding. Request a new approval." };
  }
  const result = await runConnectorAction(scope, connectorId, connectorAction, params as Record<string, unknown>, true, expectedFingerprint);
  if (!result.ok) return { executed: false, reversible: false, detail: result.error ?? "The connector action failed." };
  const outcome = { executed: true, reversible: false, detail: `${result.connectorName} reported success for ${connectorAction}.` };
  if (connectorId === "stripe" && (connectorAction === "createCheckout" || connectorAction === "createPaymentLink")) {
    const data = result.data as { checkoutUrl?: unknown } | null | undefined;
    if (typeof data?.checkoutUrl === "string") {
      try {
        const url = new URL(data.checkoutUrl);
        if (url.protocol === "https:" && !url.username && !url.password) return { ...outcome, checkoutUrl: url.href };
      } catch { /* The approval ran, but Stripe did not return a usable checkout URL. */ }
    }
  }
  return outcome;
}

async function promoteAbVariant(approval: PendingApproval, payload: ActionPayload): Promise<ExecutionResult> {
  const landingPageId = Number(payload["landingPageId"]);
  const winnerHtml = typeof payload["winnerHtml"] === "string" ? (payload["winnerHtml"] as string) : "";
  const systemInstanceId = payload["systemInstanceId"] != null ? Number(payload["systemInstanceId"]) : null;
  const winnerName = typeof payload["winnerName"] === "string" ? (payload["winnerName"] as string) : "the winning variant";

  if (!Number.isInteger(landingPageId) || winnerHtml.length < 1) {
    return { executed: false, reversible: false, detail: "Missing landing page id or winner HTML — nothing to promote." };
  }

  // Authorization: the landing page must belong to the approval's owner. This
  // guards against a stale/tampered payload pointing at another tenant's page
  // (the approve route only checks that the approval row itself belongs to the
  // caller, not that the referenced resource does).
  const current = await pool.query<{ html_content: string | null }>(
    `SELECT html_content FROM landing_pages WHERE id = $1 AND user_id = $2`,
    [landingPageId, approval.userId],
  );
  if (current.rowCount === 0) {
    return { executed: false, reversible: false, detail: "Landing page not found or not owned by this account." };
  }
  const previousHtml = current.rows[0]?.html_content ?? null;

  await pool.query(
    `UPDATE landing_pages SET html_content = $1 WHERE id = $2 AND user_id = $3`,
    [winnerHtml, landingPageId, approval.userId],
  );

  const undoPayload: Record<string, unknown> = { action: "promote_ab_variant", landingPageId, previousHtml };

  if (systemInstanceId != null) {
    await db.insert(systemActivityEventsTable).values({
      systemInstanceId,
      eventType: "action",
      description: `ASH published the A/B winner "${winnerName}" to your landing page (approved by you).`,
      metadata: JSON.stringify({ approvalId: approval.id, action: "promote_ab_variant", landingPageId, reversible: true }),
    });
  }

  return {
    executed: true,
    reversible: true,
    detail: `Promoted "${winnerName}" to landing page #${landingPageId}.`,
    undoPayload,
  };
}

// ─── Reverse a previously-executed action ─────────────────────────────────────

export async function revertApprovedAction(approval: PendingApproval): Promise<ExecutionResult> {
  const undo = (approval.undoPayload ?? null) as ActionPayload | null;
  const action = undo && typeof undo.action === "string" ? undo.action : null;

  if (!undo || !action || !REVERSIBLE_ACTIONS.has(action)) {
    return { executed: false, reversible: false, detail: "This action cannot be reversed." };
  }

  switch (action) {
    case "promote_ab_variant": {
      const landingPageId = Number(undo["landingPageId"]);
      const previousHtml = undo["previousHtml"];
      if (!Number.isInteger(landingPageId)) {
        return { executed: false, reversible: false, detail: "Missing landing page id for revert." };
      }
      // Same ownership guard as the forward action: only touch a page owned by
      // the approval's owner.
      const res = await pool.query(
        `UPDATE landing_pages SET html_content = $1 WHERE id = $2 AND user_id = $3`,
        [previousHtml ?? null, landingPageId, approval.userId],
      );
      if (res.rowCount === 0) {
        return { executed: false, reversible: false, detail: "Landing page not found or not owned by this account." };
      }
      return { executed: true, reversible: false, detail: `Restored landing page #${landingPageId} to its previous version.` };
    }
    default:
      return { executed: false, reversible: false, detail: `Cannot reverse action: ${action}` };
  }
}
