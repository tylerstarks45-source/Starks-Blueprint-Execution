import {
  claimNextJob,
  completeJob,
  failJob,
  deferJob,
  upsertConnectorStatus,
  resetOrphanedJobs,
  reclaimExpiredJobLeases,
  heartbeatJob,
  updateJobCheckpoint,
  isJobCancellationRequested,
  cancelClaimedJob,
  type RuntimeJob,
} from "./jobs";
import { registerRuntimeWorker, startWorkerHeartbeat, stopRuntimeWorker, type RuntimeWorkerRegistration } from "./workers";
import { getConnector } from "../connectors/registry";
import { executeConnectorContract, recordConnectionTestHealth } from "../provider-gateway/execution";
import {
  db, pool, systemInstancesTable, systemActivityEventsTable, usersTable,
  businessesTable, businessHealthScoresTable, businessRecommendationsTable, toolsTable, toolCategoriesTable,
  generatedFilesTable,
  type RecommendationCategory,
} from "@workspace/db";
import { eq, and, inArray } from "drizzle-orm";
import { logger } from "../logger";
import { complete } from "../openrouter";
import { OutOfCreditsError } from "../credits";
import { chainFor, MODELS } from "../models";
import { getRevenueSummaryForInstance, revenueContextLine } from "../revenue-summary";
import { retrieveRelevantLessons, formatLessonsForPrompt } from "../ash-brain";
import { getRecommendationLessons, calibrateConfidence, formatRecommendationLessons } from "../recommendation-outcomes";
import { notifyUser } from "../notify";
import { notifyAdmins } from "../admin-alerts";
import { sendPushNotification } from "../push";
import { sendAutomationPausedEmail } from "../email";
import { fetchPage } from "../browser/crawler";
import { publishBusinessEvent } from "../business-intelligence";
import { isBlockedUrl } from "../connectors/ssrf-guard";
import { computeSystemHealth } from "../health-monitor";
import { attemptSelfHeal } from "../self-healing";
import { logEvent } from "../log-event";
import { refreshExpiringCredentials } from "../social-oauth";
import { insertHealthScore } from "../governance/writes/health-writes";
import { insertRecommendation, updateRecommendation } from "../governance/writes/recommendations-writes";
import { actorFor, type GovernedWriteContext } from "../governance/types";
import { connectorScope, loadConnectorCredentials } from "../connector-actions";
import { executeOmegaRuntimeTask, failOmegaRuntimeTaskExecution, getOmegaRuntimeTaskStatus, OmegaTaskCancelledError, OmegaTaskExecutionInProgressError } from "../omega-workforce";
import { handleComputeExecuteTaskJob, handleComputeMonitorJob, handleComputeProvisionJob } from "../compute/orchestrator";
import { adaptOperationRuntimeHandler } from "../adapt/orchestrator";
import { executeScheduledTaskJob } from "./scheduled-task-execution";
import { controlledBusinessLifecycleInputSchema, runControlledBusinessLifecycle } from "../business-lifecycle/controlled-end-to-end";
import { handleNexusMeteredOperationJob } from "../compute/nexus-metered-operation";

// Notify the owner (deduped) that an AI-powered automation paused because their
// credit balance hit zero, with a one-click link to top up.
// Sends both an in-app notification AND a platform email so users on mobile or
// away from the app learn about the pause immediately.
export async function notifyOutOfCredits(userId: number, whatPaused: string): Promise<void> {
  await notifyUser({
    userId,
    notificationType: "warn",
    title: "Automation paused — out of AI credits",
    message: `${whatPaused} paused because your AI credit balance reached zero. Top up to resume automatic optimization.`,
    linkUrl: "/wallet",
    dedupeKey: "credits_paused",
  });

  // Platform email — fire-and-forget, don't block the calling handler
  try {
    const [user] = await db
      .select({ email: usersTable.email, name: usersTable.name })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);
    if (user) {
      // sendAutomationPausedEmail resolves false (not reject) on send failure,
      // so check the boolean result AND handle unexpected rejections.
      sendAutomationPausedEmail(user.email, user.name ?? "", whatPaused)
        .then((sent) => {
          if (!sent) {
            logger.warn({ userId }, "Automation paused email returned false — delivery likely failed");
          }
        })
        .catch((err: unknown) => {
          logger.warn({ err, userId }, "Automation paused email threw unexpectedly");
        });
    }
  } catch (err: unknown) {
    logger.warn({ err, userId }, "Failed to look up user for automation paused email");
  }
}

const POLL_INTERVAL_MS = 5_000;
function envBoundedInteger(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  const n = raw == null ? fallback : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}
const JOB_LEASE_MS = envBoundedInteger("RUNTIME_JOB_LEASE_MS", 60_000, 15_000, 5 * 60_000);
const JOB_HEARTBEAT_INTERVAL_MS = Math.max(5_000, Math.floor(JOB_LEASE_MS / 3));
const WORKER_CAPACITY = envBoundedInteger("RUNTIME_WORKER_CONCURRENCY", 1, 1, 8);
const JOB_TYPE_CONCURRENCY = envBoundedInteger("RUNTIME_JOB_TYPE_CONCURRENCY", 4, 1, 32);
const JOB_TENANT_CONCURRENCY = envBoundedInteger("RUNTIME_JOB_TENANT_CONCURRENCY", 8, 1, 64);
let running = false;
let inFlight: Promise<void> = Promise.resolve();
let workerRegistration: RuntimeWorkerRegistration | null = null;
let stopRegistrationHeartbeat: (() => void) | null = null;
const activeJobs = new Set<Promise<void>>();
let lastLeaseReclaimAt = 0;

class JobCancelledError extends Error {
  constructor() { super("Job cancellation requested"); }
}

class JobOwnershipLostError extends Error {
  constructor() { super("Job ownership was lost before completion"); }
}

class PermanentJobError extends Error {
  constructor(message: string) { super(message); }
}

export interface JobExecutionContext {
  jobId: string;
  workerId: string;
  claimToken: string;
  workerDbId?: number | null;
  userId: number | null;
  businessId: number | null;
  signal: AbortSignal;
  checkpoint(stage: string, progress: number, data?: Record<string, unknown>): Promise<void>;
  checkCancellation(): Promise<void>;
}

// ─── Per-job execution timeout ────────────────────────────────────────────────
// Each handler still has an outer bounded watchdog, but the timeout now aborts
// the job execution signal before rejecting. Cooperative handlers (including
// OMEGA/provider inference) propagate that signal into their underlying work,
// while the database watchdog remains a safety net if Node.js itself stalls.
const JOB_EXEC_TIMEOUT_MS: Record<string, number> = {
  connector_test:              90_000,  // 1.5 min  (watchdog fires at 2 min)
  system_startup:              90_000,
  send_email:                  90_000,
  health_check:               4 * 60_000, // 4 min   (watchdog fires at 5 min)
  ash_task:                   4 * 60_000,
  scheduled_task:             9 * 60_000, // 9 min   (watchdog fires at 10 min)
  business_health_analysis:   9 * 60_000,
  business_improvement_pass:  9 * 60_000,
  business_lifecycle_controlled: 9 * 60_000,
  nexus_metered_operation:      90_000,
  omega_agent_task:           2 * 60_000,
  compute_provision:          4 * 60_000,
  compute_execute_task:      14 * 60_000,
  compute_monitor_session:    90_000,
  adapt_operation:           14 * 60_000,
  media_gen_audio:            4 * 60_000, // ElevenLabs generation (watchdog fires at 5 min)
};

const DEFAULT_EXEC_TIMEOUT_MS = 5 * 60_000;

function withJobTimeout<T>(promise: Promise<T>, jobType: string, jobId: string, timeoutMs?: number | null, onTimeout?: (error: Error) => void): Promise<T> {
  const ms = timeoutMs ?? JOB_EXEC_TIMEOUT_MS[jobType] ?? DEFAULT_EXEC_TIMEOUT_MS;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => {
        const error = new Error(`Job execution timed out after ${ms / 1000}s (type: ${jobType})`);
        error.name = "JobExecutionTimeoutError";
        onTimeout?.(error);
        reject(error);
      },
      ms,
    );
    promise.then(
      (val) => { clearTimeout(timer); resolve(val); },
      (err: unknown) => { clearTimeout(timer); reject(err); },
    );
  });
}

// Dispatch to the correct handler; timeout/cancellation controls are applied by the caller.
function invokeHandler(jobType: string, payload: Record<string, unknown>, context?: JobExecutionContext): Promise<unknown> {
  switch (jobType) {
    case "connector_test":          return handleConnectorTest(payload);
    case "system_startup":          return handleSystemStartup(payload);
    case "health_check":            return handleHealthCheck(payload);
    case "ash_task":                return handleAshTask(payload);
    case "scheduled_task":          return executeScheduledTaskJob(payload, context);
    case "send_email":              return handleSendEmail(payload);
    case "business_health_analysis":return handleBusinessHealthAnalysis(payload);
    case "business_improvement_pass":return handleBusinessImprovementPass(payload);
    case "business_lifecycle_controlled": return handleControlledBusinessLifecycleJob(payload, context);
    case "nexus_metered_operation": return handleNexusMeteredOperationJob(payload, context);
    case "omega_agent_task":          return executeOmegaRuntimeTask(payload, context ? { signal: context.signal, ownership: { workerId: context.workerId, claimToken: context.claimToken } } : {});
    case "compute_provision":         return handleComputeProvisionJob(payload);
    case "compute_execute_task":      return handleComputeExecuteTaskJob(payload);
    case "compute_monitor_session":   return handleComputeMonitorJob(payload);
    case "adapt_operation":          return adaptOperationRuntimeHandler(payload);
    case "media_gen_audio":         return handleMediaGenAudio(payload, context);
    default: return Promise.reject(new Error(`Unknown job type: ${jobType}`));
  }
}

// Decrypt credentials for a system instance's tools.
// `user_credentials.user_id` references the owning platform user (usersTable.id),
// NOT the system instance id, so we must resolve the instance's owner first.
export async function loadCredentials(systemInstanceId: number): Promise<Record<string, string>> {
  const [instance] = await db
    .select({ userId: systemInstancesTable.userId })
    .from(systemInstancesTable)
    .where(eq(systemInstancesTable.id, systemInstanceId));

  if (!instance) return {};

  // Best-effort proactive refresh: rotate any refreshable social token that
  // is expired or within its expiry window *before* a connector call is even
  // attempted, so the common case is "token was already fresh" rather than
  // "connector failed, then self-healing fixed it on the next pass".
  // Non-refreshable platforms and failed refresh attempts are left as-is —
  // the reactive self-healing path (see self-healing.ts) is still the
  // backstop that surfaces and escalates a real failure.
  try {
    await refreshExpiringCredentials(instance.userId);
  } catch (err) {
    logger.warn({ err, systemInstanceId }, "Proactive credential refresh check failed");
  }

  const scope = await connectorScope(instance.userId, systemInstanceId);
  return scope?.businessActive ? loadConnectorCredentials(scope) : {};
}

// ─── Job Handlers ─────────────────────────────────────────────────────────────

async function handleConnectorTest(payload: Record<string, unknown>): Promise<unknown> {
  const connectorId = payload["connectorId"] as string;
  const systemInstanceId = payload["systemInstanceId"] as number | undefined;
  const rawCreds = (payload["credentials"] as Record<string, string>) ?? {};
  const adHocCredentials = Object.keys(rawCreds).length > 0;
  let effectiveCreds = rawCreds;
  let ownerId: number | null = null;
  if (systemInstanceId && !adHocCredentials) {
    const [instance] = await db.select({ userId: systemInstancesTable.userId }).from(systemInstancesTable).where(eq(systemInstancesTable.id, systemInstanceId)).limit(1);
    ownerId = instance?.userId ?? null;
    effectiveCreds = await loadCredentials(systemInstanceId);
  }

  const connector = getConnector(connectorId, effectiveCreds);
  if (!connector) throw new Error(`Unknown connector: ${connectorId}`);

  const result = await connector.testConnection(ownerId == null ? undefined : { userId: ownerId, tenantId: ownerId, systemInstanceId: systemInstanceId ?? undefined });

  if (systemInstanceId) {
    if (!adHocCredentials && ownerId != null) {
      await recordConnectionTestHealth({ userId: ownerId, connectorId, systemInstanceId, ok: result.ok, latencyMs: result.latencyMs, message: result.message });
    }
    await upsertConnectorStatus(
      systemInstanceId,
      connectorId,
      result.ok ? "connected" : "error",
      result.ok ? null : result.message,
    );

    // Event-triggered recompute + self-heal on connector failure (Task #246).
    if (!result.ok) {
      (async () => {
        try {
          await computeSystemHealth(systemInstanceId);
          await attemptSelfHeal(systemInstanceId, loadCredentials);
        } catch (healErr) {
          logger.warn({ healErr, systemInstanceId }, "Event-triggered health recompute failed");
        }
      })();
    }
  }

  return result;
}

async function handleSystemStartup(payload: Record<string, unknown>): Promise<unknown> {
  const systemInstanceId = payload["systemInstanceId"] as number;

  await db
    .update(systemInstancesTable)
    .set({ buildStatus: "running", healthStatus: "healthy" })
    .where(eq(systemInstancesTable.id, systemInstanceId));

  logger.info({ systemInstanceId }, "System started — marked running");
  return { started: true, systemInstanceId };
}

async function handleHealthCheck(payload: Record<string, unknown>): Promise<unknown> {
  const systemInstanceId = payload["systemInstanceId"] as number;
  const connectorIds = (payload["connectors"] as string[]) ?? [];

  const creds = await loadCredentials(systemInstanceId);
  const results: Record<string, boolean> = {};
  let allOk = true;

  for (const connectorId of connectorIds) {
    const connector = getConnector(connectorId, creds);
    if (!connector) continue;

    try {
      const res = await connector.testConnection();
      results[connectorId] = res.ok;
      if (!res.ok) allOk = false;
      await upsertConnectorStatus(
        systemInstanceId,
        connectorId,
        res.ok ? "connected" : "degraded",
        res.ok ? null : res.message,
      );
    } catch (err: unknown) {
      results[connectorId] = false;
      allOk = false;
      await upsertConnectorStatus(systemInstanceId, connectorId, "error", String(err));
    }
  }

  const health = allOk ? "healthy" : "degraded";
  await db
    .update(systemInstancesTable)
    .set({ healthStatus: health })
    .where(eq(systemInstancesTable.id, systemInstanceId));

  return { health, connectors: results };
}

// ─── Credential loader ────────────────────────────────────────────────────────

async function loadUserCredentialsByUserId(userId: number): Promise<Record<string, string>> {
  return loadConnectorCredentials((await connectorScope(userId, null))!);
}

// ─── ash_task handler ─────────────────────────────────────────────────────────
// Calls the OpenRouter LLM with the provided prompt and logs the AI response
// as a system activity event so it surfaces in the user's activity feed.

async function handleAshTask(payload: Record<string, unknown>): Promise<unknown> {
  const systemInstanceId = payload["systemInstanceId"] as number;
  const userId = payload["userId"] as number | undefined;
  const prompt = (payload["prompt"] as string | undefined) ?? "Process this webhook-triggered task.";

  const result = await complete({
    prompt,
    systemPrompt:
      "You are ASH, an AI automation assistant. A webhook has triggered a task for the user's automation system. " +
      "Process the request concisely and report what you did or recommend.",
    model: MODELS.utility,
    userId,
    systemInstanceId,
    ashSubsystem: "runtime_worker",
    agentId: "ash_task",
    capability: "classification",
  });

  const response = result.content?.slice(0, 1000) ?? "(no response)";

  await db.insert(systemActivityEventsTable).values({
    systemInstanceId,
    eventType: "action",
    description: `ASH task completed (webhook): ${response.slice(0, 200)}`,
    metadata: JSON.stringify({ triggeredBy: "webhook_ash_task", prompt, response }),
  });

  return { ok: true, response };
}

// ─── send_email handler ───────────────────────────────────────────────────────
// Loads user credentials and calls the sendgrid or email connector to deliver
// the message. Falls back to logging the intent if no API key is configured.

async function handleSendEmail(payload: Record<string, unknown>): Promise<unknown> {
  const systemInstanceId = payload["systemInstanceId"] as number;
  const userId = payload["userId"] as number | undefined;
  const to = (payload["to"] as string | undefined) ?? "";
  const subject = (payload["subject"] as string | undefined) ?? "Webhook notification";
  const body = (payload["body"] as string | undefined) ?? "Webhook triggered this email.";

  if (!to) throw new Error("send_email job missing required field: to");

  const creds = userId != null ? await loadUserCredentialsByUserId(userId) : {};

  // Prefer SendGrid when the user has a key configured; otherwise use the
  // EmailConnector which calls Resend via the RESEND_API_KEY env var.
  const hasSendGrid = !!(creds["SENDGRID_API_KEY"] ?? creds["sendgrid_api_key"]);
  const preferredId = hasSendGrid ? "sendgrid" : "email";
  const connector = getConnector(preferredId, creds);
  if (!connector) throw new Error(`No email connector available (tried ${preferredId})`);

  if (userId == null) throw new Error("send_email job missing required field: userId");
  const scope = await connectorScope(userId, systemInstanceId ?? null);
  if (!scope) throw new Error("send_email job system is unavailable for connector execution");
  const result = await executeConnectorContract(scope, connector, "sendEmail", { to, subject, body, html: body });

  await db.insert(systemActivityEventsTable).values({
    systemInstanceId,
    eventType: result.ok ? "action" : "error",
    description: result.ok
      ? `Email sent to ${to}: "${subject}"`
      : `Email to ${to} failed: ${(result.error ?? "unknown").slice(0, 150)}`,
    metadata: JSON.stringify({ triggeredBy: "webhook_send_email", to, subject, result: ("data" in result ? result.data : undefined) ?? result.error }),
  });

  if (!result.ok) throw new Error(result.error ?? "Email send failed");
  return { ok: true, to, subject };
}

async function handleControlledBusinessLifecycleJob(payload: Record<string, unknown>, context?: JobExecutionContext): Promise<unknown> {
  const parsed = controlledBusinessLifecycleInputSchema.safeParse(payload.controlled);
  if (!parsed.success) {
    throw new PermanentJobError(`Controlled business lifecycle job payload is invalid: ${parsed.error.issues[0]?.message ?? "schema validation failed"}`);
  }
  if (context?.userId != null && parsed.data.userId !== context.userId) {
    throw new PermanentJobError("Controlled business lifecycle payload user scope does not match the claimed runtime job");
  }
  if (context?.businessId != null && parsed.data.businessId !== context.businessId) {
    throw new PermanentJobError("Controlled business lifecycle payload business scope does not match the claimed runtime job");
  }
  return runControlledBusinessLifecycle(parsed.data);
}

// ─── business_health_analysis handler ────────────────────────────────────────
// Runs an ASH analysis pass over a business: optionally fetches the live
// website via the browser crawler, then asks OpenRouter for a structured JSON
// health score (overall + 5 sub-scores, opportunities/risks/recommendations),
// and writes a fresh business_health_scores row.

interface HealthAnalysisPayload {
  businessId: number;
  userId: number;
}

interface HealthAnalysisJson {
  overallHealth: number;
  automationScore: number;
  growthScore: number;
  marketingScore: number;
  seoScore: number;
  contentScore: number;
  summary: string;
  revenueOpportunities: string[];
  operationalRisks: string[];
  missingIntegrations: string[];
  recommendations: string[];
  estimatedGrowthPotential: string;
}

function clampScore(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 50;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string").slice(0, 12);
}

async function handleBusinessHealthAnalysis(payload: Record<string, unknown>): Promise<unknown> {
  const { businessId, userId } = payload as unknown as HealthAnalysisPayload;

  const [business] = await db
    .select()
    .from(businessesTable)
    .where(eq(businessesTable.id, businessId));
  if (!business) throw new Error(`Business ${businessId} not found`);

  let siteContext = "No website URL is on file for this business.";
  if (business.websiteUrl && isBlockedUrl(business.websiteUrl)) {
    siteContext = `The website URL on file (${business.websiteUrl}) targets a private, loopback, or reserved address and was not fetched. Treat this as a data-quality issue — ask the user to provide a real public URL.`;
  } else if (business.websiteUrl) {
    try {
      const page = await fetchPage(business.websiteUrl);
      if (page.error) {
        siteContext = `Attempted to load ${business.websiteUrl} but failed: ${page.error}. Treat this as a strong operational risk (site may be down or unreachable).`;
      } else {
        siteContext = `Live site check of ${page.finalUrl} — Title: "${page.title}" (HTTP ${page.statusCode}).\nVisible text (first 2000 chars):\n${page.text.slice(0, 2000)}\nLinks found: ${page.links.length}. Forms found: ${page.forms.length}.`;
      }
    } catch (err) {
      siteContext = `Could not check the live site (${business.websiteUrl}): ${err instanceof Error ? err.message : String(err)}.`;
    }
  }

  const prompt = `Analyze this business and produce a Business Health Score.

Business name: ${business.name}
Business type: ${business.businessType}
Revenue model: ${business.revenueModel ?? "unknown"}
Origin: ${business.origin === "built" ? "Built on SBEP by ASH" : "Imported from an existing business"}
Status: ${business.status}
Notes: ${business.notes ?? "(none)"}

${siteContext}

Respond with ONLY a single JSON object (no markdown, no prose) with this exact shape:
{
  "overallHealth": <0-100 integer>,
  "automationScore": <0-100 integer, how automated/hands-off the business is>,
  "growthScore": <0-100 integer, growth trajectory/momentum>,
  "marketingScore": <0-100 integer, marketing presence/effectiveness>,
  "seoScore": <0-100 integer, SEO/discoverability>,
  "contentScore": <0-100 integer, content quality/freshness>,
  "summary": "<1-2 sentence plain-English explanation of the overall score>",
  "revenueOpportunities": ["<short concrete opportunity>", ...up to 5],
  "operationalRisks": ["<short concrete risk>", ...up to 5],
  "missingIntegrations": ["<tool/platform that would help but isn't connected>", ...up to 5],
  "recommendations": ["<short concrete next step>", ...up to 5],
  "estimatedGrowthPotential": "<short phrase, e.g. 'High — untapped SEO traffic'>"
}`;

  let result;
  try {
    result = await complete({
      prompt,
      systemPrompt:
        "You are ASH, an AI business analyst for the SBEP platform. You objectively score businesses on automation, " +
        "growth, marketing, SEO, and content, then surface concrete, actionable opportunities and risks. Be honest — " +
        "score low when evidence is thin or the site is unreachable. Always respond with strictly valid JSON matching the requested shape.",
      models: chainFor("reasoning"),
      userId,
      businessId: business.id,
      ashSubsystem: "runtime_worker",
      agentId: "business_health_analysis",
      capability: "business_reasoning",
    });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      await notifyOutOfCredits(userId, `The business health analysis for "${business.name}"`);
    }
    throw err;
  }

  let parsed: Partial<HealthAnalysisJson>;
  try {
    const jsonMatch = result.content.match(/\{[\s\S]*\}/);
    parsed = JSON.parse(jsonMatch ? jsonMatch[0] : result.content);
  } catch {
    throw new Error("ASH returned a non-JSON health analysis response");
  }

  // AI-narrated health analysis — distinct sub-engine from the heuristic
  // businessHealthMetricsTable insert in health-monitor.ts.
  const healthCtx: GovernedWriteContext = {
    ownerUserId: business.ownerId,
    sourceEngine: "business_intelligence.health_analysis",
    actor: actorFor("ai"),
    businessId,
  };
  const row = await insertHealthScore(db, healthCtx, {
      businessId,
      overallHealth: clampScore(parsed.overallHealth),
      automationScore: clampScore(parsed.automationScore),
      growthScore: clampScore(parsed.growthScore),
      marketingScore: clampScore(parsed.marketingScore),
      seoScore: clampScore(parsed.seoScore),
      contentScore: clampScore(parsed.contentScore),
      summary: typeof parsed.summary === "string" ? parsed.summary.slice(0, 500) : null,
      revenueOpportunities: toStringArray(parsed.revenueOpportunities),
      operationalRisks: toStringArray(parsed.operationalRisks),
      missingIntegrations: toStringArray(parsed.missingIntegrations),
      recommendations: toStringArray(parsed.recommendations),
      estimatedGrowthPotential:
        typeof parsed.estimatedGrowthPotential === "string" ? parsed.estimatedGrowthPotential.slice(0, 200) : null,
  });

  logger.info({ businessId, overallHealth: row.overallHealth }, "Business health analysis completed");
  await publishBusinessEvent({
    businessId,
    eventType: "health.analysis_completed",
    source: "business_health_analysis",
    payload: { description: `ASH completed a business health analysis (${row.overallHealth}/100).`, relatedObjects: { healthScoreId: row.id } },
    dedupeKey: `health.analysis_completed:${row.id}`,
  });
  return { ok: true, businessId, healthScoreId: row.id, overallHealth: row.overallHealth };
}

// ─── business_improvement_pass handler (Task #248) ─────────────────────────
// Scheduled AI Improvement Engine pass: analyzes the business + live site,
// checks the Marketplace catalog first for any tool recommendations, and
// produces categorized, confidence-scored recommendations stored in
// business_recommendations for the Growth Recommendations panel.

interface ImprovementPassPayload {
  businessId: number;
}

interface RawRecommendation {
  category: string;
  title: string;
  description: string;
  confidence: number;
  suggestedToolSlug?: string | null;
}

const RECOMMENDATION_CATEGORY_SET = new Set<RecommendationCategory>([
  "conversion", "seo", "marketing", "automation", "revenue", "content", "risk",
]);

async function handleBusinessImprovementPass(payload: Record<string, unknown>): Promise<unknown> {
  const { businessId } = payload as unknown as ImprovementPassPayload;

  const [business] = await db.select().from(businessesTable).where(eq(businessesTable.id, businessId));
  if (!business) throw new Error(`Business ${businessId} not found`);

  await logEvent({
    businessId,
    category: "optimization",
    severity: "info",
    component: "improvement-engine",
    action: "pass_started",
    message: `Improvement pass started for business "${business.name}"`,
  });

  let siteContext = "No website URL is on file for this business.";
  if (business.websiteUrl && isBlockedUrl(business.websiteUrl)) {
    siteContext = `The website URL on file (${business.websiteUrl}) targets a private/reserved address and was not fetched.`;
  } else if (business.websiteUrl) {
    try {
      const page = await fetchPage(business.websiteUrl);
      siteContext = page.error
        ? `Attempted to load ${business.websiteUrl} but failed: ${page.error}.`
        : `Live site check of ${page.finalUrl} — Title: "${page.title}" (HTTP ${page.statusCode}).\nVisible text (first 1500 chars):\n${page.text.slice(0, 1500)}\nLinks found: ${page.links.length}. Forms found: ${page.forms.length}.`;
    } catch (err) {
      siteContext = `Could not check the live site: ${err instanceof Error ? err.message : String(err)}.`;
    }
  }

  // Marketplace-first: load the active tool catalog so the AI recommends
  // tools we already sell/support before ever suggesting an external one.
  const marketplaceTools = await db
    .select({
      id: toolsTable.id,
      name: toolsTable.name,
      description: toolsTable.description,
      category: toolCategoriesTable.name,
    })
    .from(toolsTable)
    .leftJoin(toolCategoriesTable, eq(toolsTable.categoryId, toolCategoriesTable.id))
    .where(eq(toolsTable.activeStatus, true));

  const marketplaceContext = marketplaceTools.length
    ? marketplaceTools.map((t) => `- "${t.name}" (${t.category ?? "uncategorized"}): ${t.description ?? "no description"}`).join("\n")
    : "(Marketplace catalog is currently empty.)";

  // Revenue-aware: ground the pass in the business's actual money so ASH
  // prioritizes what will move the number rather than guessing.
  const revenue = await getRevenueSummaryForInstance(business.systemInstanceId);

  // Self-improving brain (Task #312): weight recommendations by learned
  // outcomes — proven patterns for this niche should rank above unproven ones.
  // Honest fallback when the brain has little data; Marketplace-first preserved.
  const learnedLessons = await retrieveRelevantLessons({
    businessType: business.businessType,
    goalText: `${business.name} ${business.revenueModel ?? ""} ${business.notes ?? ""}`,
  });
  const outcomeLessons = await getRecommendationLessons();
  const learnedPatternsNote = formatLessonsForPrompt(learnedLessons) + formatRecommendationLessons(outcomeLessons);

  const prompt = `You are running a scheduled AI Improvement Engine pass for a business on the SBEP platform.

Business name: ${business.name}
Business type: ${business.businessType}
Revenue model: ${business.revenueModel ?? "unknown"}
Status: ${business.status}
Notes: ${business.notes ?? "(none)"}

${revenueContextLine(revenue)}

${siteContext}

Our Marketplace already sells/curates these tools — ALWAYS check this list first and prefer recommending one of these by exact name over any external tool:
${marketplaceContext}
${learnedPatternsNote}

Ranking rule: weight your recommendations by what has ACTUALLY worked. Recommendations that align with higher-confidence PROVEN learned patterns above should rank first and carry higher confidence; treat PROMISING/EMERGING patterns as softer signals; be cautious about STRUGGLING patterns. Still respect the Marketplace-first rule when suggesting tools.

Produce 3-6 concrete, categorized improvement recommendations. Respond with ONLY a JSON array (no markdown, no prose), each item shaped exactly like:
{
  "category": "<one of: conversion, seo, marketing, automation, revenue, content, risk>",
  "title": "<short actionable title, <= 80 chars>",
  "description": "<1-3 sentences explaining the recommendation and why it matters>",
  "confidence": <0-100 integer, how confident you are this is a real, worthwhile opportunity>,
  "suggestedToolSlug": "<exact Marketplace tool name from the list above if one directly helps, else null>"
}`;

  let result;
  try {
    result = await complete({
      prompt,
      systemPrompt:
        "You are ASH, an AI growth analyst for the SBEP platform. You produce specific, actionable recommendations " +
        "grounded in the evidence given — never generic filler. You always check the Marketplace tool list first and " +
        "only suggest an external tool (by leaving suggestedToolSlug null and naming it in the description) when nothing " +
        "in the Marketplace fits. Always respond with strictly valid JSON matching the requested shape.",
      models: chainFor("reasoning"),
      userId: business.ownerId,
      businessId: business.id,
      ashSubsystem: "runtime_worker",
      agentId: "growth_improvement_pass",
      capability: "business_reasoning",
    });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      await notifyOutOfCredits(business.ownerId, `The daily growth improvement pass for "${business.name}"`);
    }
    throw err;
  }

  let parsed: unknown;
  try {
    const jsonMatch = result.content.match(/\[[\s\S]*\]/);
    parsed = JSON.parse(jsonMatch ? jsonMatch[0] : result.content);
  } catch {
    throw new Error("ASH returned a non-JSON improvement pass response");
  }
  if (!Array.isArray(parsed)) throw new Error("ASH improvement pass response was not a JSON array");

  const raw = parsed as RawRecommendation[];
  const toolByName = new Map(marketplaceTools.map((t) => [t.name.toLowerCase(), t.id]));

  const passCtx: GovernedWriteContext = {
    ownerUserId: business.ownerId,
    sourceEngine: "business_intelligence.improvement_pass",
    actor: actorFor("system"),
    businessId,
  };

  // Supersede the previous pass's unactioned recommendations instead of
  // letting them pile up forever — dismissed/applied history is preserved.
  // Looped rather than one bulk UPDATE so each superseded recommendation
  // still gets its own accurate before/after audit entry.
  const staleCandidates = await db
    .select()
    .from(businessRecommendationsTable)
    .where(
      and(
        eq(businessRecommendationsTable.businessId, businessId),
        eq(businessRecommendationsTable.sourceType, "improvement_pass"),
        eq(businessRecommendationsTable.status, "new"),
      ),
    );
  for (const stale of staleCandidates) {
    await updateRecommendation(db, passCtx, stale, { status: "stale", resolvedAt: new Date() });
  }

  let inserted = 0;
  let marketplaceMatches = 0;
  for (const item of raw.slice(0, 8)) {
    if (typeof item?.title !== "string" || typeof item?.description !== "string") continue;
    const category: RecommendationCategory = RECOMMENDATION_CATEGORY_SET.has(item.category as RecommendationCategory)
      ? (item.category as RecommendationCategory)
      : "automation";
    const calibration = calibrateConfidence(Math.max(0, Math.min(100, Math.round(Number(item.confidence) || 50))), outcomeLessons.get(category));
    const confidence = calibration.confidence;
    const suggestedToolId = item.suggestedToolSlug
      ? (toolByName.get(item.suggestedToolSlug.toLowerCase()) ?? null)
      : null;
    if (suggestedToolId) marketplaceMatches++;

    await insertRecommendation(db, { ...passCtx, actor: actorFor("ai") }, {
      businessId,
      category,
      title: item.title.slice(0, 200),
      description: item.description.slice(0, 1000),
      confidence,
      status: "new",
      sourceType: "improvement_pass",
      suggestedToolId,
      payload: { rawSuggestedToolSlug: item.suggestedToolSlug ?? null, calibration },
    });
    inserted++;
  }

  await logEvent({
    businessId,
    category: "optimization",
    severity: "info",
    component: "improvement-engine",
    action: "pass_completed",
    message: `Improvement pass completed for "${business.name}": ${inserted} recommendation(s), ${marketplaceMatches} matched to Marketplace tools`,
    metadata: { inserted, marketplaceMatches },
  });

  logger.info({ businessId, inserted, marketplaceMatches }, "Business improvement pass completed");
  await publishBusinessEvent({
    businessId,
    eventType: "recommendations.generated",
    source: "business_improvement_pass",
    payload: { description: `ASH generated ${inserted} business recommendation(s).`, relatedObjects: { recommendationCount: inserted } },
    dedupeKey: `recommendations.generated:${businessId}:${Date.now()}`,
  });
  return { ok: true, businessId, inserted, marketplaceMatches };
}

// ─── media_gen_audio handler (Task #283) ──────────────────────────────────────
// Legacy music/sound generation jobs fail closed. The centralized inference
// gateway currently has no owner-approved OpenRouter music-generation route,
// and direct ElevenLabs execution is prohibited.

interface MediaGenAudioPayload {
  userId: number;
  prompt: string;
  fullPrompt?: string;
  durationSeconds?: number;
  style?: string | null;
  mood?: string | null;
}

async function handleMediaGenAudio(payload: Record<string, unknown>, context?: JobExecutionContext): Promise<unknown> {
  const p = payload as unknown as MediaGenAudioPayload;
  const userId = Number(p.userId);
  if (!Number.isInteger(userId)) throw new Error("media_gen_audio job missing userId");
  if (context) {
    await context.checkCancellation();
    await context.checkpoint("unsupported_gateway_blocked", 15, { provider: "openrouter", modality: "music" });
  }
  throw new PermanentJobError("Music generation is unsupported: direct ElevenLabs inference is prohibited and no owner-approved OpenRouter music-generation route is implemented");
}

// ─── Main Worker Loop ─────────────────────────────────────────────────────────

function createJobContext(job: RuntimeJob, registration: RuntimeWorkerRegistration, signal: AbortSignal): JobExecutionContext {
  const base = {
    jobId: job.jobId,
    workerId: registration.workerId,
    claimToken: job.claimToken!,
    workerDbId: registration.id,
    userId: job.userId,
    businessId: job.businessId,
  };
  return {
    ...base,
    signal,
    async checkpoint(stage, progress, data) {
      const ok = await updateJobCheckpoint({
        ...base,
        stage,
        progress,
        data,
      });
      if (!ok) throw new JobOwnershipLostError();
    },
    async checkCancellation() {
      if (await isJobCancellationRequested(job.jobId, job.claimToken!)) throw new JobCancelledError();
    },
  };
}

async function notifyFinalFailure(job: RuntimeJob, error: string): Promise<void> {
  void notifyAdmins({
    title: `Background job failed: ${job.jobType}`,
    message: `Job #${job.jobId} (${job.jobType}) failed permanently after ${job.maxAttempts} attempt${job.maxAttempts === 1 ? "" : "s"}. Error: ${error.slice(0, 200)}`,
    dedupeKey: `admin_job_fail_${job.jobType}`,
    metadata: { jobId: job.jobId, jobType: job.jobType, systemInstanceId: job.systemInstanceId ?? null, error: error.slice(0, 500) },
  });

  if (!job.systemInstanceId) return;
  (async () => {
    try {
      const [instance] = await db
        .select({ userId: systemInstancesTable.userId, name: systemInstancesTable.name })
        .from(systemInstancesTable)
        .where(eq(systemInstancesTable.id, job.systemInstanceId!))
        .limit(1);
      if (!instance) return;

      // In-app notification — deduped to exactly once per job failure
      await notifyUser({
        userId: instance.userId,
        notificationType: "error",
        title: `System error: ${instance.name ?? "Your system"}`,
        message: `A background job (${job.jobType}) failed permanently after ${job.maxAttempts} attempt${job.maxAttempts === 1 ? "" : "s"}. Error: ${error.slice(0, 200)}`,
        linkUrl: `/systems/${job.systemInstanceId}`,
        dedupeKey: `job_perm_fail_${job.jobId}`,
      });

      const [user] = await db
        .select({ expoPushToken: usersTable.expoPushToken, notifyBuild: usersTable.notifyBuild })
        .from(usersTable)
        .where(eq(usersTable.id, instance.userId))
        .limit(1);
      if (user?.notifyBuild && user.expoPushToken) {
        await sendPushNotification(
          user.expoPushToken,
          "⚠️ System Error",
          `${instance.name ?? "Your system"} encountered an error: ${error.slice(0, 100)}`,
          { type: "system_error", systemInstanceId: job.systemInstanceId, jobType: job.jobType },
        );
      }
    } catch { /* non-fatal */ }
  })();

  // Event-triggered recompute + self-heal on final failure (Task #246).
  (async () => {
    try {
      await computeSystemHealth(job.systemInstanceId!);
      await attemptSelfHeal(job.systemInstanceId!, loadCredentials);
    } catch (healErr) {
      logger.warn({ healErr, systemInstanceId: job.systemInstanceId }, "Event-triggered health recompute failed");
    }
  })();
}

async function settleOmegaAfterWorkerError(
  job: RuntimeJob,
  payload: Record<string, unknown>,
  claim: { workerId: string; claimToken: string; workerDbId?: number | null },
  workerError?: unknown,
): Promise<boolean> {
  if (job.jobType !== "omega_agent_task") return false;
  const taskId = String(payload.omegaTaskId ?? "");
  if (!taskId) return false;
  const status = await getOmegaRuntimeTaskStatus(taskId).catch(() => null);
  if (status === "completed") {
    // The execution timeout races the still-running OMEGA promise. Once that
    // promise finishes, the OMEGA task is terminal even though this worker's
    // timeout handler won the race; settle the runtime job from the idempotent
    // terminal read rather than dead-lettering the dependency edge. A pending
    // cancellation must win over this late completion recovery.
    if (await isJobCancellationRequested(job.jobId, claim.claimToken).catch(() => true)) return false;
    const terminalResult = await executeOmegaRuntimeTask(payload);
    const completed = await completeJob(job.jobId, terminalResult, claim);
    if (completed) logger.info({ jobId: job.jobId, taskId }, "OMEGA runtime job settled from completed task after worker timeout");
    return completed;
  }
  if (status === "cancelled") return cancelClaimedJob(job.jobId, claim);
  if (status === "failed" || status === "escalated") {
    // The OMEGA task is already terminal. Do not let the generic runtime retry
    // machinery create another execution generation for an operation that may
    // have unresolved external provider effects.
    return failJob(job.jobId, `OMEGA task reached terminal ${status} state during execution settlement`, job.maxAttempts, job.maxAttempts, claim);
  }
  if (status === "active" || status === "leased") {
    const activeWorkDeferrals = Number(job.checkpoint?.activeWorkDeferrals ?? 0);
    if (activeWorkDeferrals >= 10) {
      // Timeout is a bounded execution contract, not an indefinite wait. After a
      // short settlement grace period, transition the OMEGA task itself so a
      // hung inference promise cannot strand its reservation or dependencies.
      const timeoutSettlement = await failOmegaRuntimeTaskExecution(taskId, {
        attempt: job.attempt,
        maxAttempts: job.maxAttempts,
        message: "OMEGA task exceeded its runtime execution timeout and settlement grace period",
        runtimeJobId: job.jobId,
      });
      if (timeoutSettlement.status === "completed") {
        if (await isJobCancellationRequested(job.jobId, claim.claimToken).catch(() => true)) return false;
        const terminalResult = await executeOmegaRuntimeTask(payload);
        return completeJob(job.jobId, terminalResult, claim);
      }
      if (timeoutSettlement.status === "cancelled") return cancelClaimedJob(job.jobId, claim);
      if (timeoutSettlement.transitioned || ["failed", "escalated"].includes(timeoutSettlement.status)) {
        logger.warn({ jobId: job.jobId, taskId, status: timeoutSettlement.status }, "OMEGA task settled after exceeding runtime settlement grace period");
        // The OMEGA task is terminal. Force the runtime job terminal as well so
        // its automatic retry machinery cannot create overlapping executions.
        return failJob(job.jobId, "OMEGA task exceeded its runtime execution timeout and settlement grace period", job.attempt, job.attempt, claim);
      }
      return false;
    }
    const deferred = await deferJob(job.jobId, "OMEGA task execution is still active; deferring runtime settlement", 30_000, claim, {
      discardAttempt: workerError instanceof OmegaTaskExecutionInProgressError,
    });
    if (deferred) logger.info({ jobId: job.jobId, taskId, status }, "OMEGA runtime job deferred while task execution remains active");
    return deferred;
  }
  return false;
}

async function processClaimedJob(job: RuntimeJob, registration: RuntimeWorkerRegistration): Promise<void> {
  if (!job.claimToken) return;
  const claim = { workerId: registration.workerId, claimToken: job.claimToken, workerDbId: registration.id };
  const executionAbort = new AbortController();
  const context = createJobContext(job, registration, executionAbort.signal);
  let ownershipLost = false;

  const heartbeatTimer = setInterval(() => {
    heartbeatJob(job.jobId, registration.workerId, job.claimToken!, JOB_LEASE_MS)
      .then((ok) => {
        if (!ok) {
          ownershipLost = true;
          executionAbort.abort(new JobOwnershipLostError());
          logger.warn({ jobId: job.jobId }, "Job heartbeat lost ownership");
        }
      })
      .catch((err) => logger.warn({ err, jobId: job.jobId }, "Job heartbeat failed"));
  }, JOB_HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref();

  logger.info({ jobId: job.jobId, jobType: job.jobType, attempt: job.attempt, workerId: registration.workerId }, "Worker claimed job");

  try {
    const payload = (job.payload ?? {}) as Record<string, unknown>;
    await context.checkpoint("execution_started", 5, { jobType: job.jobType, attempt: job.attempt });

    // OMEGA owns its end-to-end deadline internally so timeout cancellation can
    // reach provider execution and finish uncertainty settlement before the
    // worker observes failure. Other job types keep the outer bounded watchdog.
    const invocation = invokeHandler(job.jobType, payload, context);
    const result = job.jobType === "omega_agent_task"
      ? await invocation
      : await withJobTimeout(
        invocation,
        job.jobType,
        job.jobId,
        job.timeoutMs,
        (timeoutError) => executionAbort.abort(timeoutError),
      );

    await context.checkCancellation();
    const completed = await completeJob(job.jobId, result, claim);
    if (!completed) throw new JobOwnershipLostError();
    logger.info({ jobId: job.jobId, jobType: job.jobType }, "Job completed");
  } catch (err: unknown) {
    if (err instanceof JobOwnershipLostError || ownershipLost) {
      logger.warn({ jobId: job.jobId, jobType: job.jobType }, "Job settlement skipped because ownership was lost");
      return;
    }

    if (err instanceof JobCancelledError || err instanceof OmegaTaskCancelledError) {
      const cancelled = await cancelClaimedJob(job.jobId, claim);
      if (cancelled) logger.info({ jobId: job.jobId, jobType: job.jobType }, "Job cancellation settled");
      return;
    }

    if (await isJobCancellationRequested(job.jobId, claim.claimToken).catch(() => false)) {
      const cancelled = await cancelClaimedJob(job.jobId, claim);
      if (cancelled) logger.info({ jobId: job.jobId, jobType: job.jobType }, "Job cancellation settled after execution error");
      return;
    }

    const payload = (job.payload ?? {}) as Record<string, unknown>;
    if (await settleOmegaAfterWorkerError(job, payload, claim, err).catch((settleError) => {
      logger.warn({ settleError, jobId: job.jobId, jobType: job.jobType }, "OMEGA post-error settlement check failed");
      return false;
    })) return;

    const error = err instanceof Error ? err.message : String(err);
    const failureAttempt = err instanceof PermanentJobError ? job.maxAttempts : job.attempt;
    const settled = await failJob(job.jobId, error, failureAttempt, job.maxAttempts, claim);
    if (!settled) {
      logger.warn({ jobId: job.jobId, jobType: job.jobType }, "Job failure settlement skipped because ownership was lost");
      return;
    }
    logger.warn({ jobId: job.jobId, error, attempt: job.attempt }, "Job failed");

    const finalFailure = failureAttempt >= job.maxAttempts;
    if (finalFailure) await notifyFinalFailure(job, error);
  } finally {
    clearInterval(heartbeatTimer);
  }
}

export async function executeClaimedRuntimeJob(job: RuntimeJob, registration: RuntimeWorkerRegistration): Promise<void> {
  if (job.ownerWorkerId !== registration.workerId) throw new Error("Claimed job worker ownership does not match the executing worker registration");
  return processClaimedJob(job, registration);
}

function trackClaimedJob(job: RuntimeJob, registration: RuntimeWorkerRegistration): void {
  const execution = processClaimedJob(job, registration).catch((err) => {
    logger.error({ err, jobId: job.jobId }, "Unexpected claimed-job processing error");
  });
  activeJobs.add(execution);
  void execution.finally(() => activeJobs.delete(execution));
}

async function recoverOrphanedJobs(): Promise<void> {
  const count = await resetOrphanedJobs();
  if (count > 0) {
    logger.warn({ count }, "Reclaimed expired execution leases on startup");
  }
}

export function startWorker(): void {
  if (running) return;
  running = true;

  async function loop(): Promise<void> {
    // A poll already scheduled when stopWorker() ran must not claim a new job.
    const registration = workerRegistration;
    if (!running || !registration) return;
    let done!: () => void;
    inFlight = new Promise<void>((r) => (done = r));
    try {
      if (Date.now() - lastLeaseReclaimAt >= 60_000) {
        lastLeaseReclaimAt = Date.now();
        await reclaimExpiredJobLeases();
      }
      while (running && activeJobs.size < WORKER_CAPACITY) {
        const job = await claimNextJob({
          workerId: registration.workerId,
          workerDbId: registration.id,
          leaseMs: JOB_LEASE_MS,
          maxActivePerType: JOB_TYPE_CONCURRENCY,
          maxActivePerTenant: JOB_TENANT_CONCURRENCY,
        });
        if (!job) break;
        trackClaimedJob(job, registration);
      }
    } catch (err) {
      logger.error({ err }, "Worker loop error");
    } finally {
      done();
      if (running) setTimeout(loop, POLL_INTERVAL_MS);
    }
  }

  registerRuntimeWorker({
    workerKind: "runtime",
    capacity: WORKER_CAPACITY,
    metadata: {
      pollIntervalMs: POLL_INTERVAL_MS,
      jobLeaseMs: JOB_LEASE_MS,
      perTypeConcurrency: JOB_TYPE_CONCURRENCY,
      perTenantConcurrency: JOB_TENANT_CONCURRENCY,
    },
  })
    .then(async (registration) => {
      if (!running) {
        await stopRuntimeWorker(registration.workerId).catch(() => {});
        return;
      }
      workerRegistration = registration;
      stopRegistrationHeartbeat = startWorkerHeartbeat(registration.workerId);
      logger.info({ pollIntervalMs: POLL_INTERVAL_MS, workerId: registration.workerId, capacity: WORKER_CAPACITY }, "Runtime worker started");
      try {
        await recoverOrphanedJobs();
      } catch (err) {
        logger.error({ err }, "Worker startup recovery failed");
      }
      void loop();
    })
    .catch((err) => {
      logger.error({ err }, "Runtime worker registration failed; retrying");
      if (running) {
        setTimeout(() => {
          if (!running) return;
          running = false;
          startWorker();
        }, 5_000);
      }
    });
}

// Resolves once the poll in progress and all claimed jobs have finished.
export async function stopWorker(): Promise<void> {
  running = false;
  stopRegistrationHeartbeat?.();
  stopRegistrationHeartbeat = null;
  const registration = workerRegistration;
  workerRegistration = null;
  if (registration) {
    await stopRuntimeWorker(registration.workerId).catch((err) => logger.warn({ err }, "Failed to mark runtime worker stopped"));
  }
  await inFlight;
  await Promise.allSettled([...activeJobs]);
  logger.info("Runtime worker stopped");
}
