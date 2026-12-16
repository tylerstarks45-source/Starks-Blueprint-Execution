import { db, systemRevenueProvidersTable, systemActivityEventsTable, usersTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { connectorScope, loadConnectorCredentials, type ConnectorScope } from "../connector-actions";
import { getRevenueProvider } from "./registry";
import { logger } from "../logger";
import { notifyAdmins } from "../admin-alerts";
import { runIfLockAcquired, REVENUE_SYNC_LOCK_KEY } from "../runtime/single-runner";
import { checkMilestones } from "../milestones";
import { sendPushNotification } from "../push";
import type { RevenueProvider } from "./types";
import { registerRuntimeWorker, startWorkerHeartbeat, stopRuntimeWorker, type RuntimeWorkerRegistration } from "../runtime/workers";

const POLL_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
let running = false;
let inFlight: Promise<void> = Promise.resolve();
let revenueWorker: RuntimeWorkerRegistration | null = null;
let stopRevenueWorkerHeartbeat: (() => void) | null = null;

// Parse stored credentialKey column — either JSON map (new) or plain key name (legacy).
// Returns { providerKeyName → stored credential key }.
function parseCredentialKeyMap(credentialKey: string, provider: RevenueProvider): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(credentialKey);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {
    // Old format: single plain-text credential key name
  }
  // Backward compat: map plain key to the provider's first required key
  const firstKey = provider.credentialKeys[0];
  return firstKey ? { [firstKey]: credentialKey } : {};
}

// Load and decrypt only the specific credentials needed, remapped to provider key names.
export async function loadMappedRevenueCredentials(
  scope: ConnectorScope,
  provider: RevenueProvider,
  keyMap: Record<string, string>,
): Promise<Record<string, string> | null> {
  const keys = provider.credentialKeys.map(key => keyMap[key]);
  if (!keys.every((key): key is string => typeof key === "string" && key.length > 0)) return null;
  const scoped = await loadConnectorCredentials(scope, keys);
  if (!keys.every(key => scoped[key])) return null;
  return Object.fromEntries(provider.credentialKeys.map(key => [key, scoped[keyMap[key]!]!]));
}

async function insertRevenueOnce(event: typeof systemActivityEventsTable.$inferInsert & { externalTxId: string }, snapshotAt: Date): Promise<boolean> {
  return db.transaction(async tx => {
    // A manual sync can overlap with a worker sync for the same system.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('revenue_import'), ${event.systemInstanceId}::int)`);
    const [existing] = await tx.select({
      id: systemActivityEventsTable.id,
      metadata: systemActivityEventsTable.metadata,
      provider: systemActivityEventsTable.revenueProvider,
      type: systemActivityEventsTable.eventType,
      fee: systemActivityEventsTable.providerFeeCents,
    })
      .from(systemActivityEventsTable)
      .where(and(
        eq(systemActivityEventsTable.systemInstanceId, event.systemInstanceId),
        eq(systemActivityEventsTable.externalTxId, event.externalTxId),
      )).limit(1);
    if (existing) {
      const reconcileStripe = event.revenueProvider === "stripe" && existing.provider === "stripe"
        && event.providerFeeCents != null
        && ((existing.fee == null && event.eventType !== "revenue_unreconciled")
          || (existing.type === "revenue_unreconciled"
            && (event.eventType === "revenue" || event.eventType === "revenue_unconverted")));
      if (reconcileStripe || event.revenueProvider === "gumroad" || event.revenueProvider === "paypal") {
        // Replace corrected provider snapshots and held legacy rows. The newest fetch wins.
        let previousAt = 0;
        try { previousAt = Date.parse(JSON.parse(existing.metadata ?? "{}").snapshotAt) || 0; } catch { /* legacy metadata */ }
        if (previousAt <= snapshotAt.getTime()) {
          await tx.update(systemActivityEventsTable).set(event).where(eq(systemActivityEventsTable.id, existing.id));
        }
      }
      return false;
    }
    await tx.insert(systemActivityEventsTable).values(event);
    return true;
  });
}

export async function syncProvider(providerId: number): Promise<{ synced: number; errors: string[] }> {
  const [record] = await db
    .select()
    .from(systemRevenueProvidersTable)
    .where(eq(systemRevenueProvidersTable.id, providerId));

  if (!record || !record.enabled) return { synced: 0, errors: [] };

  const provider = getRevenueProvider(record.provider);
  if (!provider) {
    return { synced: 0, errors: [`Unknown provider: ${record.provider}`] };
  }

  const scope = await connectorScope(record.userId, record.systemInstanceId);
  const keyMap = parseCredentialKeyMap(record.credentialKey, provider);
  const creds = scope ? await loadMappedRevenueCredentials(scope, provider, keyMap) : null;
  if (!creds) {
    const error = "Reconnect this provider with active credentials for the system's workspace.";
    await db.update(systemRevenueProvidersTable)
      .set({ syncStatus: "error", syncMessage: error })
      .where(eq(systemRevenueProvidersTable.id, providerId));
    return { synced: 0, errors: [error] };
  }

  await db
    .update(systemRevenueProvidersTable)
    .set({ syncStatus: "syncing" })
    .where(eq(systemRevenueProvidersTable.id, providerId));

  const fetchStartedAt = new Date();
  const since = record.lastSyncAt ?? new Date(fetchStartedAt.getTime() - 30 * 86_400_000);

  const result = await provider.fetchTransactions(creds, since);

  if (!result.ok) {
    await db
      .update(systemRevenueProvidersTable)
      .set({ syncStatus: "error", syncMessage: result.error ?? "Unknown error" })
      .where(eq(systemRevenueProvidersTable.id, providerId));
    return { synced: 0, errors: [result.error ?? "Unknown error"] };
  }

  let synced = 0;
  let unconverted = 0;
  let unreconciled = 0;
  const errors: string[] = [];
  const savedTxIds = new Set<string>();

  for (const tx of result.transactions) {
    try {
      // Providers emit required debits first. Other write failures don't stop a matched credit.
      if (tx.requiredDebitExternalIds?.some(debitId => !savedTxIds.has(debitId))) {
        throw new Error("A linked provider debit did not save. Its reversal will retry with the debit.");
      }
      // Revenue totals are reported in USD. Other currencies are kept on record, outside those totals,
      // until they can be converted at the provider's settlement rate.
      const isUsd = tx.currency?.toLowerCase() === "usd";
      if (tx.disposition === "unreconciled") unreconciled++;
      const inserted = await insertRevenueOnce({
        systemInstanceId: record.systemInstanceId,
        eventType: tx.disposition ? `revenue_${tx.disposition}` : isUsd ? "revenue" : "revenue_unconverted",
        amountCents: tx.amountCents,
        description: tx.description,
        externalTxId: tx.externalId,
        revenueProvider: record.provider,
        providerFeeCents: tx.providerFeeCents,
        // Use the actual transaction date so time-series analytics are accurate
        createdAt: tx.occurredAt,
        metadata: JSON.stringify({
          provider: record.provider, currency: tx.currency, reportingCategory: tx.reportingCategory,
          importVersion: 2, snapshotAt: fetchStartedAt.toISOString(),
        }),
      }, fetchStartedAt);
      savedTxIds.add(tx.externalId);
      if (!inserted) continue;
      if (!isUsd) unconverted++;
      // Push notification for new revenue event
      (async () => {
        try {
          const [user] = await db.select({
            expoPushToken: usersTable.expoPushToken,
            notifyRevenue: usersTable.notifyRevenue,
          }).from(usersTable).where(eq(usersTable.id, record.userId)).limit(1);
          if (user?.notifyRevenue && user.expoPushToken && isUsd && !tx.disposition && tx.amountCents > 0
            && (tx.reportingCategory == null || tx.reportingCategory === "charge")) {
            const dollars = (tx.amountCents / 100).toFixed(2);
            await sendPushNotification(
              user.expoPushToken,
              "💸 Revenue Received",
              `$${dollars} ${tx.currency ?? "USD"} — ${tx.description ?? record.provider}`,
              { type: "revenue", systemInstanceId: record.systemInstanceId },
            );
          }
        } catch { /* non-fatal */ }
      })();

      synced++;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  await db
    .update(systemRevenueProvidersTable)
    .set({
      syncStatus: errors.length > 0 ? "error" : "ok",
      syncMessage: errors.length > 0
        ? errors[0]
        : `Synced ${synced} transactions${unconverted ? ` (${unconverted} in other currencies, excluded from USD totals)` : ""}${unreconciled ? ` (${unreconciled} transactions require reconciliation and are excluded)` : ""}`,
      // Keep the window open after a partial import and catch arrivals during a successful fetch.
      ...(errors.length === 0 ? {
        lastSyncAt: sql`greatest(${systemRevenueProvidersTable.lastSyncAt}, ${fetchStartedAt.toISOString()}::timestamptz)`,
      } : {}),
    })
    .where(eq(systemRevenueProvidersTable.id, providerId));

  // Evaluate the completed import, including any offsets, before awarding milestones.
  if (errors.length === 0 && result.transactions.some(tx => !tx.disposition && tx.currency?.toLowerCase() === "usd")) {
    await checkMilestones(record.userId, record.systemInstanceId);
  }

  return { synced, errors };
}

async function runSyncCycle(): Promise<void> {
  const providers = await db
    .select()
    .from(systemRevenueProvidersTable)
    .where(eq(systemRevenueProvidersTable.enabled, true));

  if (providers.length === 0) return;

  logger.info({ count: providers.length }, "Revenue sync: starting cycle");

  for (const p of providers) {
    try {
      const { synced, errors } = await syncProvider(p.id);
      if (errors.length > 0) {
        logger.warn({ providerId: p.id, provider: p.provider, errors }, "Revenue sync: provider errors");
      } else {
        logger.info({ providerId: p.id, provider: p.provider, synced }, "Revenue sync: provider done");
      }
    } catch (err) {
      logger.error({ providerId: p.id, err }, "Revenue sync: unhandled error");
      void notifyAdmins({
        title: "Revenue sync failed",
        message: `Revenue sync for provider connection #${p.id} (${p.provider}) threw: ${String((err as Error)?.message ?? err).slice(0, 200)}`,
        dedupeKey: `admin_revenue_sync_${p.id}`,
      });
    }
  }
}

export function startRevenueSync(): void {
  if (running) return;
  running = true;
  registerRuntimeWorker({ workerKind: "revenue", capacity: 1, metadata: { pollIntervalMs: POLL_INTERVAL_MS } })
    .then((registration) => {
      if (!running) {
        void stopRuntimeWorker(registration.workerId).catch(() => {});
        return;
      }
      revenueWorker = registration;
      stopRevenueWorkerHeartbeat = startWorkerHeartbeat(registration.workerId);
    })
    .catch((err) => logger.warn({ err }, "Revenue worker registration unavailable"));

  async function loop(): Promise<void> {
    let done!: () => void;
    inFlight = new Promise<void>((r) => (done = r));
    try {
      const outcome = await runIfLockAcquired(REVENUE_SYNC_LOCK_KEY, runSyncCycle);
      if (!outcome.ran) logger.debug("Revenue sync skipped: another instance holds the lock");
    } catch (err) {
      logger.error({ err }, "Revenue sync loop error");
    } finally {
      done();
      if (running) setTimeout(loop, POLL_INTERVAL_MS);
    }
  }

  loop();
  logger.info({ pollIntervalMs: POLL_INTERVAL_MS }, "Revenue sync worker started");
}

// Resolves once the tick in progress (if any) has finished.
export async function stopRevenueSync(): Promise<void> {
  running = false;
  stopRevenueWorkerHeartbeat?.();
  stopRevenueWorkerHeartbeat = null;
  const worker = revenueWorker;
  revenueWorker = null;
  if (worker) await stopRuntimeWorker(worker.workerId).catch((err) => logger.warn({ err }, "Failed to mark revenue worker stopped"));
  logger.info("Revenue sync worker stopped");
  return inFlight;
}
