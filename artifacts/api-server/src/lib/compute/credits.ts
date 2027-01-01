import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import {
  computeCreditAccountsTable,
  computeCreditLedgerEntriesTable,
  computeCreditPaymentEventsTable,
  computeCreditPurchasesTable,
  computeCreditReservationsTable,
  computeProviderRateCardsTable,
  computeSessionEventsTable,
  computeSessionsTable,
  computeSpendingLimitsTable,
  computeUsageRecordsTable,
  creditTransactionsTable,
  db,
  legacyCreditCompatibilityStatesTable,
  notificationsTable,
  platformSettingsTable,
  subscriptionsTable,
  usersTable,
  type ComputeCreditAccount,
  type ComputeCreditLedgerEntry,
  type ComputeCreditPurchase,
  type ComputeCreditReservation,
  type ComputeProviderRateCard,
  type ComputeSession,
  type ComputeUsageRecord,
} from "@workspace/db";
import { assertComputeMicros, computeMicrosFromCents, type ComputeProviderGateway } from "./contracts";
import { getComputeProfile } from "./profiles";
import { insertSecurityAudit } from "./security";
import { recordComputeEvent, transitionComputeSession } from "./state";
import { ComputeProviderError } from "./errors";
import type { DbExecutor } from "../credits";

export const COMPUTE_CREDITS_VERSION = "nexus-compute-credits/v1";
export const COMPUTE_CREDIT_MICROS_PER_DOLLAR = 1_000_000;
export const COMPUTE_CREDIT_MICROS_PER_CENT = 10_000;
export const COMPUTE_MIN_PURCHASE_MICROS = 5_000_000;
export const COMPUTE_MAX_PURCHASE_MICROS = 1_000_000_000;
export const COMPUTE_RESERVATION_SHUTDOWN_GRACE_SECONDS = 600;
export const COMPUTE_MAX_ACTIVE_SESSIONS_PER_CUSTOMER = 3;
export const COMPUTE_MAX_ACTIVE_SESSIONS_GLOBAL = 100;

const ACTIVE_COMPUTE_STATES = [
  "authorized",
  "provisioning",
  "starting",
  "ready",
  "idle",
  "executing",
  "suspending",
  "suspended",
  "resuming",
  "reconciling",
  "recovery_required",
] as const;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Nullable<T> = T | null;

export class ComputeCreditError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ComputeCreditError";
  }
}

function fail(statusCode: number, code: string, message: string): never {
  throw new ComputeCreditError(statusCode, code, message);
}

function micros(value: unknown, field: string): number {
  let amount: unknown = value;
  if (typeof value === "string") {
    if (!/^\d+$/.test(value.trim())) fail(400, "invalid_micros", `${field} must be a non-negative safe integer number of micro-dollars`);
    const exact = BigInt(value.trim());
    if (exact > BigInt(Number.MAX_SAFE_INTEGER)) fail(400, "invalid_micros", `${field} must be a non-negative safe integer number of micro-dollars`);
    amount = Number(exact);
  }
  try {
    assertComputeMicros(amount as number, field);
  } catch {
    fail(400, "invalid_micros", `${field} must be a non-negative safe integer number of micro-dollars`);
  }
  return amount as number;
}

function signedMicros(value: number, field: string): number {
  if (!Number.isSafeInteger(value)) fail(400, "invalid_micros", `${field} must be an exact integer number of micro-dollars`);
  return value;
}

function exactMicroSum(values: number[], field: string): number {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (!Number.isSafeInteger(total)) fail(409, "financial_arithmetic_unsafe", `${field} exceeds exact integer arithmetic bounds`);
  return total;
}

function dollars(amountMicros: number): string {
  return `$${(amountMicros / COMPUTE_CREDIT_MICROS_PER_DOLLAR).toFixed(2)}`;
}

function id(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

function monthStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function nextMonthStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
}

function asDate(value: Date | string | undefined, fallback = new Date()): Date {
  if (value instanceof Date) return value;
  if (typeof value === "string") return new Date(value);
  return fallback;
}

function reservationOutstanding(reservation: Pick<ComputeCreditReservation, "amountMicros" | "consumedMicros" | "releasedMicros">): number {
  return Math.max(0, reservation.amountMicros - reservation.consumedMicros - reservation.releasedMicros);
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { code?: string }).code === "23505");
}

async function lockComputeCreditUser(tx: Tx, userId: number): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`compute-credit-user:${userId}`}, 0))`);
}

async function lockComputeCreditProvider(tx: Tx, providerId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`compute-credit-provider:${providerId}`}, 0))`);
}

async function lockComputeCreditGlobalControls(tx: Tx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"compute-credit-global-controls"}, 0))`);
}

async function ensureAccountTx(tx: Tx, userId: number): Promise<ComputeCreditAccount> {
  const [existing] = await tx
    .select()
    .from(computeCreditAccountsTable)
    .where(eq(computeCreditAccountsTable.userId, userId))
    .for("update")
    .limit(1);
  if (existing) return existing;
  try {
    await tx.insert(computeCreditAccountsTable).values({ userId }).onConflictDoNothing();
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
  const [created] = await tx
    .select()
    .from(computeCreditAccountsTable)
    .where(eq(computeCreditAccountsTable.userId, userId))
    .for("update")
    .limit(1);
  if (!created) fail(500, "account_creation_failed", "compute credit account could not be created");
  return created;
}

export async function ensureComputeCreditAccount(userId: number, executor: DbExecutor = db): Promise<ComputeCreditAccount> {
  const [existing] = await executor.select().from(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.userId, userId)).limit(1);
  if (existing) return existing;
  await executor.insert(computeCreditAccountsTable).values({ userId }).onConflictDoNothing();
  const [created] = await executor.select().from(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.userId, userId)).limit(1);
  if (!created) fail(500, "account_creation_failed", "compute credit account could not be created");
  return created;
}

export async function getComputeCreditAccount(userId: number): Promise<ComputeCreditAccount> {
  return ensureComputeCreditAccount(userId);
}

interface LedgerInput {
  userId: number;
  businessId?: number | null;
  computeSessionDbId?: number | null;
  reservationDbId?: number | null;
  entryType: string;
  amountMicros: number;
  availableDeltaMicros: number;
  reservedDeltaMicros: number;
  consumedDeltaMicros: number;
  idempotencyKey: string;
  referenceType?: string | null;
  referenceId?: string | null;
  stripeEventId?: string | null;
  stripeCheckoutSessionId?: string | null;
  stripePaymentIntentId?: string | null;
  actorType?: "user" | "ash" | "system" | "stripe" | "admin";
  actorUserId?: number | null;
  reason?: string;
  correctionOfEntryId?: string | null;
  metadata?: Record<string, unknown>;
  allowNegativeAvailable?: boolean;
  lifetimePurchasedDeltaMicros?: number;
  lifetimeRefundedDeltaMicros?: number;
  lifetimeDisputedDeltaMicros?: number;
  recordEvenWithoutDelta?: boolean;
}

async function appendLedgerTx(tx: Tx, input: LedgerInput): Promise<{ entry: ComputeCreditLedgerEntry; account: ComputeCreditAccount; deduplicated: boolean }> {
  micros(input.amountMicros, "ledger amount");
  signedMicros(input.availableDeltaMicros, "available delta");
  signedMicros(input.reservedDeltaMicros, "reserved delta");
  signedMicros(input.consumedDeltaMicros, "consumed delta");

  const account = await ensureAccountTx(tx, input.userId);
  const [existing] = await tx
    .select()
    .from(computeCreditLedgerEntriesTable)
    .where(and(
      eq(computeCreditLedgerEntriesTable.userId, input.userId),
      eq(computeCreditLedgerEntriesTable.idempotencyKey, input.idempotencyKey),
    ))
    .limit(1);
  if (existing) {
    const conflict = existing.entryType !== input.entryType
      || existing.amountMicros !== input.amountMicros
      || existing.availableDeltaMicros !== input.availableDeltaMicros
      || existing.reservedDeltaMicros !== input.reservedDeltaMicros
      || existing.consumedDeltaMicros !== input.consumedDeltaMicros
      || (existing.referenceType ?? null) !== (input.referenceType ?? null)
      || (existing.referenceId ?? null) !== (input.referenceId ?? null)
      || (existing.correctionOfEntryId ?? null) !== (input.correctionOfEntryId ?? null);
    if (conflict) fail(409, "idempotency_conflict", "immutable compute credit ledger idempotency key was already used with different financial parameters");
    return { entry: existing, account, deduplicated: true };
  }

  const availableAfter = exactMicroSum([account.availableMicros, input.availableDeltaMicros], "available compute balance");
  const reservedAfter = exactMicroSum([account.reservedMicros, input.reservedDeltaMicros], "reserved compute balance");
  const consumedAfter = exactMicroSum([account.consumedMicros, input.consumedDeltaMicros], "consumed compute balance");
  const lifetimePurchasedAfter = exactMicroSum([account.lifetimePurchasedMicros, input.lifetimePurchasedDeltaMicros ?? 0], "lifetime purchased compute balance");
  const lifetimeRefundedAfter = exactMicroSum([account.lifetimeRefundedMicros, input.lifetimeRefundedDeltaMicros ?? 0], "lifetime refunded compute balance");
  const lifetimeDisputedAfter = exactMicroSum([account.lifetimeDisputedMicros, input.lifetimeDisputedDeltaMicros ?? 0], "lifetime disputed compute balance");
  if (availableAfter < 0 && !input.allowNegativeAvailable) {
    fail(409, "insufficient_compute_credits", "available compute credits are insufficient for this operation");
  }
  if (reservedAfter < 0 || consumedAfter < 0) {
    fail(409, "invalid_credit_balance_transition", "reserved and consumed compute credit balances cannot become negative");
  }

  const financialMovement = input.availableDeltaMicros !== 0 || input.reservedDeltaMicros !== 0 || input.consumedDeltaMicros !== 0;
  if (!financialMovement && !input.recordEvenWithoutDelta) {
    fail(400, "zero_delta_ledger_entry", "immutable ledger entries must record a financial movement unless explicitly audit-only");
  }

  const [updated] = await tx
    .update(computeCreditAccountsTable)
    .set({
      availableMicros: availableAfter,
      reservedMicros: reservedAfter,
      consumedMicros: consumedAfter,
      lifetimePurchasedMicros: lifetimePurchasedAfter,
      lifetimeRefundedMicros: lifetimeRefundedAfter,
      lifetimeDisputedMicros: lifetimeDisputedAfter,
      updatedAt: new Date(),
    })
    .where(eq(computeCreditAccountsTable.id, account.id))
    .returning();
  if (!updated) fail(500, "account_update_failed", "compute credit account update failed");

  const [entry] = await tx
    .insert(computeCreditLedgerEntriesTable)
    .values({
      entryId: id("ccle"),
      userId: input.userId,
      businessId: input.businessId ?? null,
      computeSessionDbId: input.computeSessionDbId ?? null,
      reservationDbId: input.reservationDbId ?? null,
      entryType: input.entryType,
      amountMicros: input.amountMicros,
      availableDeltaMicros: input.availableDeltaMicros,
      reservedDeltaMicros: input.reservedDeltaMicros,
      consumedDeltaMicros: input.consumedDeltaMicros,
      availableAfterMicros: availableAfter,
      reservedAfterMicros: reservedAfter,
      consumedAfterMicros: consumedAfter,
      idempotencyKey: input.idempotencyKey,
      referenceType: input.referenceType ?? null,
      referenceId: input.referenceId ?? null,
      stripeEventId: input.stripeEventId ?? null,
      stripeCheckoutSessionId: input.stripeCheckoutSessionId ?? null,
      stripePaymentIntentId: input.stripePaymentIntentId ?? null,
      actorType: input.actorType ?? "system",
      actorUserId: input.actorUserId ?? null,
      reason: input.reason ?? "",
      correctionOfEntryId: input.correctionOfEntryId ?? null,
      metadata: input.metadata ?? {},
    })
    .returning();
  if (!entry) fail(500, "ledger_insert_failed", "compute credit ledger insert failed");
  if (input.availableDeltaMicros < 0) {
    await notifyLowComputeBalanceTx(tx, input.userId, availableAfter, updated.lowBalanceThresholdMicros);
  }
  return { entry, account: updated, deduplicated: false };
}

async function notifyLowComputeBalanceTx(tx: Tx, userId: number, availableMicros: number, thresholdMicros: number | null): Promise<void> {
  if (thresholdMicros === null || availableMicros >= thresholdMicros) return;
  const dedupeKey = "compute_credit_low_balance";
  const [existing] = await tx
    .select({ id: notificationsTable.id })
    .from(notificationsTable)
    .where(and(
      eq(notificationsTable.userId, userId),
      eq(notificationsTable.dedupeKey, dedupeKey),
      eq(notificationsTable.read, false),
    ))
    .limit(1);
  if (existing) return;
  await tx.insert(notificationsTable).values({
    userId,
    title: "Compute credit balance is low",
    message: `Your prepaid compute credit balance is ${dollars(availableMicros)}. Add compute credits before starting additional paid computing work.`,
    notificationType: "warn",
    linkUrl: "/compute/credits",
    dedupeKey,
    metadata: { availableMicros, thresholdMicros, currency: "USD", zeroMarkup: true },
  });
}



async function notifyComputeCreditUser(userId: number, notificationKind: string, title: string, message: string, metadata: Record<string, unknown>): Promise<void> {
  const purchasePart = typeof metadata.purchaseId === "string" ? metadata.purchaseId : "general";
  await db.insert(notificationsTable).values({
    userId,
    title,
    message,
    notificationType: notificationKind.includes("failed") ? "error" : notificationKind.includes("succeeded") ? "success" : "info",
    linkUrl: "/compute/credits",
    dedupeKey: `${notificationKind}_${purchasePart}`,
    metadata: { ...metadata, kind: notificationKind, zeroMarkup: true },
  });
}

const GLOBAL_COMPUTE_EMERGENCY_KEY = "compute_emergency_spend_blocked";

export async function setGlobalComputeEmergencySpendBlocked(blocked: boolean, actorUserId: number): Promise<{ blocked: boolean }> {
  await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(platformSettingsTable).where(eq(platformSettingsTable.key, GLOBAL_COMPUTE_EMERGENCY_KEY)).limit(1);
    await tx.insert(platformSettingsTable).values({
      key: GLOBAL_COMPUTE_EMERGENCY_KEY,
      value: blocked ? "true" : "false",
      updatedAt: new Date(),
    }).onConflictDoUpdate({
      target: platformSettingsTable.key,
      set: { value: blocked ? "true" : "false", updatedAt: new Date() },
    });
    await insertSecurityAudit({
      ownerUserId: actorUserId,
      recordTable: "platform_settings",
      recordId: 0,
      action: "update",
      actorUserId,
      changes: { key: GLOBAL_COMPUTE_EMERGENCY_KEY, before: existing?.value ?? null, after: blocked },
      metadata: { operation: "set_global_compute_emergency_spend_blocked" },
    }, tx);
  });
  return { blocked };
}

async function globalComputeEmergencyBlockedTx(tx: Tx): Promise<boolean> {
  const [row] = await tx.select({ value: platformSettingsTable.value })
    .from(platformSettingsTable)
    .where(eq(platformSettingsTable.key, GLOBAL_COMPUTE_EMERGENCY_KEY))
    .limit(1);
  return row?.value === "true";
}


const VERIFIED_COMPUTE_PAYMENT_BINDING_STATUSES = ["issued", "partially_refunded", "refunded", "disputed", "charged_back", "payment_review_required"];

async function hasVerifiedStripeCustomerBindingTx(tx: Tx, userId: number, stripeCustomerId: string): Promise<boolean> {
  const [purchaseBinding] = await tx.select({ id: computeCreditPurchasesTable.id }).from(computeCreditPurchasesTable)
    .where(and(
      eq(computeCreditPurchasesTable.userId, userId),
      eq(computeCreditPurchasesTable.stripeCustomerId, stripeCustomerId),
      inArray(computeCreditPurchasesTable.status, VERIFIED_COMPUTE_PAYMENT_BINDING_STATUSES),
    ))
    .limit(1);
  if (purchaseBinding) return true;
  const [subscriptionBinding] = await tx.select({ id: subscriptionsTable.id }).from(subscriptionsTable)
    .where(and(
      eq(subscriptionsTable.userId, userId),
      eq(subscriptionsTable.stripeCustomerId, stripeCustomerId),
      inArray(subscriptionsTable.status, ["active", "trialing", "past_due"]),
    ))
    .limit(1);
  return Boolean(subscriptionBinding);
}

export async function configureComputeReplenishment(userId: number, input: {
  enabled: boolean;
  thresholdMicros?: number;
  amountMicros?: number;
  monthlyCapMicros?: number;
  stripeCustomerId?: string | null;
  paymentMethodId?: string | null;
  customerAuthorized?: boolean;
}): Promise<ComputeCreditAccount> {
  if (input.enabled && input.customerAuthorized !== true) {
    fail(403, "explicit_customer_authorization_required", "automatic compute credit replenishment requires explicit customer authorization");
  }
  const threshold = micros(input.thresholdMicros ?? 0, "replenishment threshold");
  const amount = micros(input.amountMicros ?? 0, "replenishment amount");
  const cap = micros(input.monthlyCapMicros ?? 0, "monthly replenishment cap");
  if (input.enabled) {
    if (!threshold || !amount || !cap) fail(400, "invalid_replenishment_limits", "enabled replenishment requires positive threshold, amount, and monthly cap");
    if (amount < COMPUTE_MIN_PURCHASE_MICROS || amount > COMPUTE_MAX_PURCHASE_MICROS) fail(400, "invalid_replenishment_limits", "replenishment amount is outside permitted compute purchase bounds");
    if (amount > cap) fail(400, "invalid_replenishment_limits", "replenishment amount cannot exceed the monthly cap");
    if (!input.stripeCustomerId?.trim() || !input.paymentMethodId?.trim()) fail(400, "explicit_payment_method_required", "enabled replenishment requires an explicitly selected Stripe customer and payment method");
    if (!input.stripeCustomerId.trim().startsWith("cus_") || !input.paymentMethodId.trim().startsWith("pm_")) fail(400, "invalid_payment_method_binding", "replenishment payment method binding must use Stripe customer and payment method identifiers");
  }
  return db.transaction(async (tx) => {
    await lockComputeCreditUser(tx, userId);
    await ensureAccountTx(tx, userId);
    const [before] = await tx.select().from(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.userId, userId)).limit(1);
    if (input.enabled && !await hasVerifiedStripeCustomerBindingTx(tx, userId, input.stripeCustomerId!.trim())) {
      fail(403, "stripe_customer_binding_unverified", "automatic replenishment requires a Stripe customer already bound to this user by verified platform payment evidence");
    }
    const [updated] = await tx
      .update(computeCreditAccountsTable)
      .set({
        autoReplenishEnabled: input.enabled,
        autoReplenishThresholdMicros: input.enabled ? threshold : 0,
        autoReplenishAmountMicros: input.enabled ? amount : 0,
        autoReplenishMonthlyCapMicros: input.enabled ? cap : 0,
        autoReplenishStripeCustomerId: input.enabled ? input.stripeCustomerId!.trim() : null,
        autoReplenishPaymentMethodId: input.enabled ? input.paymentMethodId!.trim() : null,
        autoReplenishAuthorizedAt: input.enabled ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(eq(computeCreditAccountsTable.userId, userId))
      .returning();
    if (!updated) fail(500, "account_update_failed", "compute credit replenishment configuration failed");
    await insertSecurityAudit({
      ownerUserId: userId,
      recordTable: "compute_credit_accounts",
      recordId: updated.id,
      action: "update",
      actorUserId: userId,
      changes: {
        before: {
          autoReplenishEnabled: before?.autoReplenishEnabled ?? false,
          autoReplenishThresholdMicros: before?.autoReplenishThresholdMicros ?? 0,
          autoReplenishAmountMicros: before?.autoReplenishAmountMicros ?? 0,
          autoReplenishMonthlyCapMicros: before?.autoReplenishMonthlyCapMicros ?? 0,
          autoReplenishStripeCustomerId: before?.autoReplenishStripeCustomerId ?? null,
          autoReplenishPaymentMethodId: before?.autoReplenishPaymentMethodId ?? null,
        },
        after: {
          autoReplenishEnabled: updated.autoReplenishEnabled,
          autoReplenishThresholdMicros: updated.autoReplenishThresholdMicros,
          autoReplenishAmountMicros: updated.autoReplenishAmountMicros,
          autoReplenishMonthlyCapMicros: updated.autoReplenishMonthlyCapMicros,
          autoReplenishStripeCustomerId: updated.autoReplenishStripeCustomerId,
          autoReplenishPaymentMethodId: updated.autoReplenishPaymentMethodId,
        },
      },
      metadata: { operation: "configure_compute_replenishment" },
    }, tx);
    return updated;
  });
}

export async function configureComputeCreditProtection(userId: number, input: {
  monthlySpendLimitMicros?: number | null;
  lowBalanceThresholdMicros?: number | null;
}): Promise<ComputeCreditAccount> {
  const monthly = input.monthlySpendLimitMicros === null || input.monthlySpendLimitMicros === undefined
    ? null
    : micros(input.monthlySpendLimitMicros, "monthly spending limit");
  const low = input.lowBalanceThresholdMicros === null || input.lowBalanceThresholdMicros === undefined
    ? null
    : micros(input.lowBalanceThresholdMicros, "low balance threshold");
  if (monthly === 0 || low === 0) fail(400, "invalid_limit", "limits must be positive when configured");
  return db.transaction(async (tx) => {
    await lockComputeCreditUser(tx, userId);
    await ensureAccountTx(tx, userId);
    const [before] = await tx.select().from(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.userId, userId)).limit(1);
    const [updated] = await tx
      .update(computeCreditAccountsTable)
      .set({ monthlySpendLimitMicros: monthly, lowBalanceThresholdMicros: low, updatedAt: new Date() })
      .where(eq(computeCreditAccountsTable.userId, userId))
      .returning();
    if (!updated) fail(500, "account_update_failed", "compute credit protection configuration failed");
    await insertSecurityAudit({
      ownerUserId: userId,
      recordTable: "compute_credit_accounts",
      recordId: updated.id,
      action: "update",
      actorUserId: userId,
      changes: {
        before: { monthlySpendLimitMicros: before?.monthlySpendLimitMicros ?? null, lowBalanceThresholdMicros: before?.lowBalanceThresholdMicros ?? null },
        after: { monthlySpendLimitMicros: updated.monthlySpendLimitMicros, lowBalanceThresholdMicros: updated.lowBalanceThresholdMicros },
      },
      metadata: { operation: "configure_compute_credit_protection" },
    }, tx);
    return updated;
  });
}

export async function setComputeEmergencySpendBlocked(userId: number, blocked: boolean): Promise<ComputeCreditAccount> {
  return db.transaction(async (tx) => {
    await lockComputeCreditUser(tx, userId);
    await ensureAccountTx(tx, userId);
    const [before] = await tx.select().from(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.userId, userId)).limit(1);
    const [updated] = await tx
      .update(computeCreditAccountsTable)
      .set({ emergencySpendBlocked: blocked, updatedAt: new Date() })
      .where(eq(computeCreditAccountsTable.userId, userId))
      .returning();
    if (!updated) fail(500, "account_update_failed", "compute emergency spending control failed");
    await insertSecurityAudit({
      ownerUserId: userId,
      recordTable: "compute_credit_accounts",
      recordId: updated.id,
      action: "update",
      actorUserId: userId,
      changes: { before: { emergencySpendBlocked: before?.emergencySpendBlocked ?? false }, after: { emergencySpendBlocked: updated.emergencySpendBlocked } },
      metadata: { operation: "set_compute_emergency_spend_blocked" },
    }, tx);
    return updated;
  });
}

export async function upsertComputeSpendingLimit(actorUserId: number, input: {
  scopeType: "customer" | "business" | "task" | "session" | "global_provider";
  scopeKey: string;
  window?: "monthly" | "total";
  limitMicros: number;
  active?: boolean;
  ownerUserId?: number | null;
}): Promise<typeof computeSpendingLimitsTable.$inferSelect> {
  const limit = micros(input.limitMicros, "spending limit");
  if (!limit) fail(400, "invalid_limit", "spending limits must be positive");
  const scopeKey = input.scopeKey.trim();
  if (!scopeKey) fail(400, "invalid_scope", "spending limit scope key is required");
  const window = input.window ?? "monthly";
  const ownerUserId = input.ownerUserId === undefined ? actorUserId : input.ownerUserId;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`compute-spending-limit:${ownerUserId ?? "global"}:${input.scopeType}:${scopeKey}:${window}`}, 0))`);
    const values = {
      userId: ownerUserId,
      scopeType: input.scopeType,
      scopeKey,
      window,
      limitMicros: limit,
      active: input.active ?? true,
      createdByUserId: actorUserId,
      updatedAt: new Date(),
    };
    const existing = await tx
      .select()
      .from(computeSpendingLimitsTable)
      .where(and(
        ownerUserId === null ? isNull(computeSpendingLimitsTable.userId) : eq(computeSpendingLimitsTable.userId, ownerUserId),
        eq(computeSpendingLimitsTable.scopeType, input.scopeType),
        eq(computeSpendingLimitsTable.scopeKey, scopeKey),
        eq(computeSpendingLimitsTable.window, window),
      ))
      .limit(1);
    const auditLimit = async (row: typeof computeSpendingLimitsTable.$inferSelect, action: "create" | "update", before: typeof computeSpendingLimitsTable.$inferSelect | undefined) => {
      await insertSecurityAudit({
        ownerUserId: ownerUserId ?? actorUserId,
        recordTable: "compute_spending_limits",
        recordId: row.id,
        action,
        actorUserId,
        changes: {
          before: before ? { limitMicros: before.limitMicros, active: before.active, window: before.window } : null,
          after: { scopeType: row.scopeType, scopeKey: row.scopeKey, window: row.window, limitMicros: row.limitMicros, active: row.active },
        },
        metadata: { operation: "upsert_compute_spending_limit", globallyScoped: ownerUserId === null },
      }, tx);
    };
    if (existing[0]) {
      const [updated] = await tx.update(computeSpendingLimitsTable).set(values).where(eq(computeSpendingLimitsTable.id, existing[0].id)).returning();
      await auditLimit(updated!, "update", existing[0]);
      return updated!;
    }
    const [created] = await tx.insert(computeSpendingLimitsTable).values(values).returning();
    await auditLimit(created!, "create", undefined);
    return created!;
  });
}

async function usageAndOutstandingTx(tx: Tx, input: {
  userId?: number;
  businessId?: number | null;
  taskKey?: string | null;
  providerId?: string | null;
  sessionDbId?: number | null;
  now: Date;
  window?: "monthly" | "total";
}): Promise<{ usageMicros: number; reservedOutstandingMicros: number; exposureMicros: number }> {
  const start = monthStart(input.now);
  const end = nextMonthStart(input.now);
  const usageFilters = [
    inArray(computeUsageRecordsTable.status, ["estimated", "metered", "reconciled", "final"]),
  ];
  if ((input.window ?? "monthly") === "monthly") {
    usageFilters.push(gte(computeUsageRecordsTable.usageEndedAt, start), lt(computeUsageRecordsTable.usageEndedAt, end));
  }
  if (input.userId !== undefined) usageFilters.push(eq(computeUsageRecordsTable.userId, input.userId));
  if (input.businessId) usageFilters.push(eq(computeUsageRecordsTable.businessId, input.businessId));
  if (input.taskKey) usageFilters.push(eq(computeUsageRecordsTable.taskKey, input.taskKey));
  if (input.providerId) usageFilters.push(eq(computeUsageRecordsTable.providerId, input.providerId));
  if (input.sessionDbId) usageFilters.push(eq(computeUsageRecordsTable.computeSessionDbId, input.sessionDbId));
  const usageRows = await tx.select({ amountMicros: computeUsageRecordsTable.amountMicros })
    .from(computeUsageRecordsTable)
    .where(and(...usageFilters));
  const usageMicros = exactMicroSum(usageRows.map((row) => row.amountMicros), "monthly compute usage total");

  const reservationFilters = [eq(computeCreditReservationsTable.status, "active")];
  if (input.userId !== undefined) reservationFilters.push(eq(computeCreditReservationsTable.userId, input.userId));
  if (input.businessId) reservationFilters.push(eq(computeCreditReservationsTable.businessId, input.businessId));
  if (input.taskKey) reservationFilters.push(eq(computeCreditReservationsTable.taskKey, input.taskKey));
  if (input.providerId) reservationFilters.push(eq(computeCreditReservationsTable.providerId, input.providerId));
  if (input.sessionDbId) reservationFilters.push(eq(computeCreditReservationsTable.computeSessionDbId, input.sessionDbId));
  const reservations = await tx.select({
    amountMicros: computeCreditReservationsTable.amountMicros,
    consumedMicros: computeCreditReservationsTable.consumedMicros,
    releasedMicros: computeCreditReservationsTable.releasedMicros,
  }).from(computeCreditReservationsTable).where(and(...reservationFilters));
  const reservedOutstandingMicros = exactMicroSum(reservations.map((row) => Math.max(0, row.amountMicros - row.consumedMicros - row.releasedMicros)), "outstanding compute reservation total");
  return { usageMicros, reservedOutstandingMicros, exposureMicros: exactMicroSum([usageMicros, reservedOutstandingMicros], "monthly compute exposure") };
}

async function activeLimitTx(tx: Tx, input: {
  scopeType: "customer" | "business" | "task" | "session" | "global_provider";
  scopeKey: string;
  ownerUserId?: number | null;
  window?: "monthly" | "total";
}): Promise<number | null> {
  const ownerFilter = input.scopeType === "global_provider"
    ? isNull(computeSpendingLimitsTable.userId)
    : input.ownerUserId === null || input.ownerUserId === undefined
      ? undefined
      : eq(computeSpendingLimitsTable.userId, input.ownerUserId);
  const filters = [
    eq(computeSpendingLimitsTable.scopeType, input.scopeType),
    eq(computeSpendingLimitsTable.scopeKey, input.scopeKey),
    eq(computeSpendingLimitsTable.window, input.window ?? "monthly"),
    eq(computeSpendingLimitsTable.active, true),
  ];
  if (ownerFilter) filters.push(ownerFilter);
  const rows = await tx
    .select({ limitMicros: computeSpendingLimitsTable.limitMicros })
    .from(computeSpendingLimitsTable)
    .where(and(...filters));
  if (!rows.length) return null;
  return Math.min(...rows.map((row) => row.limitMicros));
}

async function verifiedRateTx(tx: Tx, providerId: string, profileKey: string, now: Date): Promise<ComputeProviderRateCard | null> {
  const rows = await tx
    .select()
    .from(computeProviderRateCardsTable)
    .where(and(
      eq(computeProviderRateCardsTable.providerId, providerId),
      eq(computeProviderRateCardsTable.profileKey, profileKey),
      eq(computeProviderRateCardsTable.status, "verified"),
    ))
    .orderBy(desc(computeProviderRateCardsTable.effectiveFrom))
    .limit(5);
  return rows.find((row) => row.effectiveFrom <= now && (!row.effectiveTo || row.effectiveTo > now)) ?? null;
}

export type ComputeCreditReservationResult =
  | {
      authorized: true;
      reservation: ComputeCreditReservation;
      ledgerEntry: ComputeCreditLedgerEntry;
      requiredMicros: number;
      rateCard: ComputeProviderRateCard | null;
      expiresAt: Date;
      deduplicated: boolean;
    }
  | {
      authorized: false;
      code: string;
      reason: string;
      requiredMicros?: number;
    };

export async function reserveComputeCreditsForSession(session: ComputeSession, options: {
  providerId?: string;
  now?: Date;
} = {}): Promise<ComputeCreditReservationResult> {
  const providerId = options.providerId ?? "e2b";
  const now = options.now ?? new Date();
  const profile = getComputeProfile(session.profileKey as never);
  if (!profile) fail(400, "unknown_compute_profile", "compute session profile is unknown");
  const maximumAuthorized = micros(session.maximumAuthorizedCostMicros, "maximum authorized cost");
  const shutdownAllowance = micros(session.shutdownAllowanceMicros, "shutdown allowance");
  if (!maximumAuthorized) fail(409, "missing_cost_authorization", "compute session has no positive maximum authorized cost");

  try {
    return await db.transaction(async (tx): Promise<ComputeCreditReservationResult> => {
      await lockComputeCreditGlobalControls(tx);
      await lockComputeCreditUser(tx, session.userId);
      await lockComputeCreditProvider(tx, providerId);

      const priorReservations = await tx
        .select()
        .from(computeCreditReservationsTable)
        .where(and(
          eq(computeCreditReservationsTable.userId, session.userId),
          eq(computeCreditReservationsTable.computeSessionDbId, session.id),
        ))
        .orderBy(desc(computeCreditReservationsTable.createdAt));
      const activeReservation = priorReservations.find((row) => row.status === "active") ?? null;
      const expiredActiveReservation = activeReservation && activeReservation.expiresAt <= now ? activeReservation : null;
      const existing = activeReservation && !expiredActiveReservation ? activeReservation : null;
      const reservationCycle = priorReservations.length + 1;
      const idempotencyKey = existing?.idempotencyKey ?? (reservationCycle === 1
        ? `reserve:${session.sessionId}`
        : `reserve:${session.sessionId}:cycle:${reservationCycle}`);
      const rateCard = await verifiedRateTx(tx, providerId, session.profileKey, now);
      if (!rateCard || !rateCard.microsPerHour) {
        return { authorized: false, code: "provider_rate_unverified", reason: `no verified ${providerId} rate card exists for ${session.profileKey}` };
      }
      const runtimeMicroProduct = rateCard.microsPerHour * profile.maxRuntimeSeconds;
      if (!Number.isSafeInteger(runtimeMicroProduct)) {
        fail(409, "rate_calculation_unsafe", "verified provider rate calculation exceeds exact integer arithmetic bounds");
      }
      const runtimeCost = Math.ceil(runtimeMicroProduct / 3600);
      const requiredMicros = runtimeCost + shutdownAllowance;
      if (!Number.isSafeInteger(requiredMicros)) {
        fail(409, "cost_authorization_unsafe", "required compute authorization exceeds exact integer arithmetic bounds");
      }
      if (requiredMicros <= 0 || requiredMicros > maximumAuthorized) {
        return {
          authorized: false,
          code: "cost_authorization_insufficient",
          requiredMicros,
          reason: `required authorization ${dollars(requiredMicros)} exceeds session maximum ${dollars(maximumAuthorized)}`,
        };
      }
      if (expiredActiveReservation) {
        return { authorized: false, code: "reservation_expiration_reconciliation_required", requiredMicros, reason: "the prior active reservation expired and must be reconciled before a new authorization cycle can reserve more credits" };
      }
      if (existing) {
        if (existing.status === "active") {
          if (existing.computeSessionDbId !== session.id || existing.providerId !== providerId || existing.amountMicros !== requiredMicros) {
            fail(409, "idempotency_conflict", "compute credit reservation idempotency key was already used with different session, provider, or amount parameters");
          }
          const [ledgerEntry] = await tx.select().from(computeCreditLedgerEntriesTable)
            .where(eq(computeCreditLedgerEntriesTable.entryId, existing.ledgerEntryId ?? "")).limit(1);
          if (!ledgerEntry) fail(500, "ledger_missing", "existing reservation is missing its immutable ledger entry");
          return { authorized: true, reservation: existing, ledgerEntry, requiredMicros, rateCard, expiresAt: existing.expiresAt, deduplicated: true };
        }
      }

      const [unresolvedUser] = await tx.select({ id: computeCreditReservationsTable.id })
        .from(computeCreditReservationsTable)
        .where(and(eq(computeCreditReservationsTable.userId, session.userId), eq(computeCreditReservationsTable.status, "reconciliation_required")))
        .limit(1);
      if (unresolvedUser) {
        return { authorized: false, code: "usage_reconciliation_required", requiredMicros, reason: "additional paid compute creation is blocked until unresolved provider usage reconciliation is corrected" };
      }

      const account = await ensureAccountTx(tx, session.userId);
      if (account.emergencySpendBlocked) {
        return { authorized: false, code: "emergency_spend_blocked", requiredMicros, reason: "emergency compute spending controls are enabled for this customer" };
      }
      if (await globalComputeEmergencyBlockedTx(tx)) {
        return { authorized: false, code: "global_emergency_spend_blocked", requiredMicros, reason: "global emergency compute spending controls are enabled" };
      }

      const activeUserSessions = await tx.select({ id: computeSessionsTable.id })
        .from(computeSessionsTable)
        .where(and(eq(computeSessionsTable.userId, session.userId), inArray(computeSessionsTable.state, [...ACTIVE_COMPUTE_STATES])));
      const activeUserReservations = await tx.select({ computeSessionDbId: computeCreditReservationsTable.computeSessionDbId })
        .from(computeCreditReservationsTable)
        .where(and(eq(computeCreditReservationsTable.userId, session.userId), eq(computeCreditReservationsTable.status, "active")));
      const activeCustomerCompute = new Set([
        ...activeUserSessions.filter((row) => row.id !== session.id).map((row) => row.id),
        ...activeUserReservations.map((row) => row.computeSessionDbId).filter((row): row is number => row !== null && row !== session.id),
      ]).size;
      if (activeCustomerCompute >= COMPUTE_MAX_ACTIVE_SESSIONS_PER_CUSTOMER) {
        return { authorized: false, code: "customer_concurrency_limit", requiredMicros, reason: "customer compute concurrency limit reached" };
      }
      const activeGlobal = await tx.select({ id: computeCreditReservationsTable.id })
        .from(computeCreditReservationsTable)
        .where(and(eq(computeCreditReservationsTable.providerId, providerId), eq(computeCreditReservationsTable.status, "active")));
      if (activeGlobal.length >= COMPUTE_MAX_ACTIVE_SESSIONS_GLOBAL) {
        return { authorized: false, code: "global_concurrency_limit", requiredMicros, reason: "global provider compute concurrency limit reached" };
      }

      if (account.availableMicros < requiredMicros) {
        return { authorized: false, code: "insufficient_compute_credits", requiredMicros, reason: `available compute credits ${dollars(account.availableMicros)} are below required authorization ${dollars(requiredMicros)}` };
      }

      const checks: Array<{
        scopeType: "customer" | "business" | "task" | "session" | "global_provider";
        scopeKey: string;
        limit: number | null;
        exposure: number;
        required: boolean;
        window: "monthly" | "total";
      }> = [];
      const addScopeChecks = async (
        scopeType: "customer" | "business" | "task" | "session" | "global_provider",
        scopeKey: string,
        exposureInput: Omit<Parameters<typeof usageAndOutstandingTx>[1], "now" | "window">,
        options: { ownerUserId?: number | null; required?: boolean; accountMonthlyLimit?: number | null } = {},
      ) => {
        const monthlyConfiguredLimit = await activeLimitTx(tx, { scopeType, scopeKey, ownerUserId: options.ownerUserId, window: "monthly" });
        const monthlyLimit = scopeType === "customer"
          ? [options.accountMonthlyLimit, monthlyConfiguredLimit].filter((value): value is number => typeof value === "number").reduce((minimum, value) => Math.min(minimum, value), Number.MAX_SAFE_INTEGER)
          : monthlyConfiguredLimit;
        const effectiveMonthlyLimit = scopeType === "customer" && monthlyLimit === Number.MAX_SAFE_INTEGER ? null : monthlyLimit;
        if (effectiveMonthlyLimit !== null) {
          const exposure = await usageAndOutstandingTx(tx, { ...exposureInput, now, window: "monthly" });
          checks.push({ scopeType, scopeKey, limit: effectiveMonthlyLimit, exposure: exposure.exposureMicros, required: options.required ?? false, window: "monthly" });
        } else if (options.required) {
          checks.push({ scopeType, scopeKey, limit: null, exposure: 0, required: true, window: "monthly" });
        }
        const totalLimit = await activeLimitTx(tx, { scopeType, scopeKey, ownerUserId: options.ownerUserId, window: "total" });
        if (totalLimit !== null) {
          const exposure = await usageAndOutstandingTx(tx, { ...exposureInput, now, window: "total" });
          checks.push({ scopeType, scopeKey, limit: totalLimit, exposure: exposure.exposureMicros, required: false, window: "total" });
        }
      };
      await addScopeChecks("customer", String(session.userId), { userId: session.userId }, { ownerUserId: session.userId, accountMonthlyLimit: account.monthlySpendLimitMicros });
      if (session.businessId) {
        await addScopeChecks("business", String(session.businessId), { userId: session.userId, businessId: session.businessId }, { ownerUserId: session.userId });
      }
      if (session.taskKey) {
        await addScopeChecks("task", session.taskKey, { userId: session.userId, taskKey: session.taskKey }, { ownerUserId: session.userId });
      }
      await addScopeChecks("session", session.sessionId, { userId: session.userId, sessionDbId: session.id }, { ownerUserId: session.userId });
      await addScopeChecks("global_provider", providerId, { providerId }, { required: true });
      for (const check of checks) {
        if (check.required && check.limit === null) {
          return { authorized: false, code: "global_provider_limit_missing", requiredMicros, reason: `no active global provider spending limit exists for ${providerId}; paid compute creation fails closed` };
        }
        if (check.limit !== null && exactMicroSum([check.exposure, requiredMicros], "projected compute spending exposure") > check.limit) {
          return { authorized: false, code: `${check.scopeType}_spending_limit_exceeded`, requiredMicros, reason: `${check.scopeType} ${check.window} compute spending limit would be exceeded` };
        }
      }

      const expiresAt = new Date(Math.min(
        now.getTime() + (profile.maxRuntimeSeconds + COMPUTE_RESERVATION_SHUTDOWN_GRACE_SECONDS) * 1000,
        asDate(session.authorizationExpiresAt ?? undefined, new Date(now.getTime() + 24 * 3600 * 1000)).getTime(),
      ));
      const reservationId = id("ccr");
      const [reservation] = await tx.insert(computeCreditReservationsTable).values({
        reservationId,
        userId: session.userId,
        businessId: session.businessId,
        computeSessionDbId: session.id,
        providerId,
        taskKey: session.taskKey || null,
        status: "active",
        amountMicros: requiredMicros,
        expiresAt,
        idempotencyKey,
        metadata: {
          rateCardVersion: rateCard.rateCardVersion,
          microsPerHour: rateCard.microsPerHour,
          runtimeCostMicros: runtimeCost,
          shutdownAllowanceMicros: shutdownAllowance,
          zeroMarkup: true,
        },
      }).returning();
      if (!reservation) fail(500, "reservation_insert_failed", "compute credit reservation insert failed");
      const ledger = await appendLedgerTx(tx, {
        userId: session.userId,
        businessId: session.businessId,
        computeSessionDbId: session.id,
        reservationDbId: reservation.id,
        entryType: "reservation",
        amountMicros: requiredMicros,
        availableDeltaMicros: -requiredMicros,
        reservedDeltaMicros: requiredMicros,
        consumedDeltaMicros: 0,
        idempotencyKey,
        referenceType: "compute_credit_reservation",
        referenceId: reservationId,
        actorType: "system",
        reason: "atomic pre-provisioning compute credit reservation",
        metadata: { providerId, rateCardVersion: rateCard.rateCardVersion },
      });
      await tx.update(computeCreditReservationsTable)
        .set({ ledgerEntryId: ledger.entry.entryId, updatedAt: new Date() })
        .where(eq(computeCreditReservationsTable.id, reservation.id));
      await notifyLowComputeBalanceTx(tx, session.userId, ledger.account.availableMicros, ledger.account.lowBalanceThresholdMicros);
      return {
        authorized: true,
        reservation: { ...reservation, ledgerEntryId: ledger.entry.entryId },
        ledgerEntry: ledger.entry,
        requiredMicros,
        rateCard,
        expiresAt,
        deduplicated: ledger.deduplicated,
      };
    });
  } catch (error) {
    if (error instanceof ComputeCreditError) throw error;
    throw error;
  }
}

export type ComputeOperationBillingOutcome =
  | { kind: "metered"; actualCostMicros: number; evidence?: Record<string, unknown>; usageStatus?: "estimated" | "metered" | "reconciled" | "final" }
  | { kind: "nonbillable_rejected"; reason: string; evidence?: Record<string, unknown> }
  | { kind: "uncertain"; reason: string; evidence?: Record<string, unknown> };

function operationMetadata(reservation: ComputeCreditReservation): Record<string, unknown> {
  return (reservation.metadata ?? {}) as Record<string, unknown>;
}

function outcomeSignature(outcome: ComputeOperationBillingOutcome): Record<string, unknown> {
  if (outcome.kind === "metered") return { kind: outcome.kind, actualCostMicros: outcome.actualCostMicros };
  return { kind: outcome.kind, reason: outcome.reason };
}

function sameOutcomeSignature(left: Record<string, unknown> | undefined, outcome: ComputeOperationBillingOutcome): boolean {
  if (!left) return false;
  const expected = outcomeSignature(outcome);
  return left.kind === expected.kind
    && String(left.actualCostMicros ?? "") === String(expected.actualCostMicros ?? "")
    && String(left.reason ?? "") === String(expected.reason ?? "");
}

async function operationScopeLimitExceededTx(tx: Tx, input: {
  userId: number;
  businessId?: number | null;
  taskKey?: string | null;
  providerId: string;
  amountMicros: number;
  account: ComputeCreditAccount;
  now: Date;
}): Promise<{ code: string; reason: string } | null> {
  const checks: Array<{ scopeType: string; limit: number | null; exposure: number; required: boolean; window: "monthly" | "total" }> = [];
  const add = async (
    scopeType: "customer" | "business" | "task" | "global_provider",
    scopeKey: string,
    exposureInput: Omit<Parameters<typeof usageAndOutstandingTx>[1], "now" | "window">,
    options: { ownerUserId?: number | null; required?: boolean; accountMonthlyLimit?: number | null } = {},
  ) => {
    for (const window of ["monthly", "total"] as const) {
      const configured = await activeLimitTx(tx, { scopeType, scopeKey, ownerUserId: options.ownerUserId, window });
      let limit = configured;
      if (scopeType === "customer" && window === "monthly" && options.accountMonthlyLimit != null) {
        limit = configured == null ? options.accountMonthlyLimit : Math.min(configured, options.accountMonthlyLimit);
      }
      if (limit == null) {
        if (window === "monthly" && options.required) checks.push({ scopeType, limit: null, exposure: 0, required: true, window });
        continue;
      }
      const exposure = await usageAndOutstandingTx(tx, { ...exposureInput, now: input.now, window });
      checks.push({ scopeType, limit, exposure: exposure.exposureMicros, required: false, window });
    }
  };
  await add("customer", String(input.userId), { userId: input.userId }, { ownerUserId: input.userId, accountMonthlyLimit: input.account.monthlySpendLimitMicros });
  if (input.businessId) await add("business", String(input.businessId), { userId: input.userId, businessId: input.businessId }, { ownerUserId: input.userId });
  if (input.taskKey) await add("task", input.taskKey, { userId: input.userId, taskKey: input.taskKey }, { ownerUserId: input.userId });
  await add("global_provider", input.providerId, { providerId: input.providerId }, { required: true });
  for (const check of checks) {
    if (check.required && check.limit === null) return { code: "global_provider_limit_missing", reason: `no active global provider spending limit exists for ${input.providerId}; paid compute execution fails closed` };
    if (check.limit !== null && exactMicroSum([check.exposure, input.amountMicros], "projected compute spending exposure") > check.limit) {
      return { code: `${check.scopeType}_spending_limit_exceeded`, reason: `${check.scopeType} ${check.window} compute spending limit would be exceeded` };
    }
  }
  return null;
}

export const LEGACY_CREDIT_COMPATIBILITY_VERSION = "legacy-credit-compatibility/v1";
export const LEGACY_CREDIT_COMPATIBILITY_MICROS_PER_CREDIT = 20_000;

function legacyCredits(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/**
 * Reversible compatibility bridge for pre-NEXUS AI credit balances.
 *
 * Legacy rows remain authoritative historical evidence and are never overwritten
 * or reset by this bridge. The compatibility layer grants exact NEXUS micros at
 * the documented non-promotional base rate ($1 = 50 legacy credits, therefore
 * one legacy credit = $0.02 = 20,000 micros) while recording cumulative monthly
 * and wallet conversion state. Subscription-cycle grants are keyed by the latest
 * immutable legacy grant transaction so a new billing cycle can be converted
 * without double-counting the prior cycle. Corrections remain possible through
 * the immutable ledger correction pathway because the original balances and the
 * conversion evidence are both preserved.
 */
export async function ensureLegacyComputeCompatibility(userId: number): Promise<{
  state: typeof legacyCreditCompatibilityStatesTable.$inferSelect;
  ledgerEntry: ComputeCreditLedgerEntry | null;
  convertedMicros: number;
  deduplicated: boolean;
}> {
  if (!Number.isInteger(userId) || userId <= 0) fail(400, "invalid_user", "legacy compatibility migration requires a valid user");
  return db.transaction(async (tx) => {
    await lockComputeCreditUser(tx, userId);
    const [user] = await tx.select({
      creditsBalance: usersTable.creditsBalance,
      walletBalance: usersTable.walletBalance,
    }).from(usersTable).where(eq(usersTable.id, userId)).for("update").limit(1);
    if (!user) fail(404, "user_not_found", "legacy compatibility migration user was not found");

    const [latestGrant] = await tx.select({ id: creditTransactionsTable.id, type: creditTransactionsTable.type })
      .from(creditTransactionsTable)
      .where(and(
        eq(creditTransactionsTable.userId, userId),
        inArray(creditTransactionsTable.type, ["signup_grant", "tier_grant"]),
      ))
      .orderBy(desc(creditTransactionsTable.id))
      .limit(1);
    const monthlyCycleKey = latestGrant ? `${latestGrant.type}:${latestGrant.id}` : "legacy-initial";
    const monthlyBalance = legacyCredits(user.creditsBalance);
    const walletBalance = legacyCredits(user.walletBalance);

    let [state] = await tx.select().from(legacyCreditCompatibilityStatesTable)
      .where(eq(legacyCreditCompatibilityStatesTable.userId, userId)).for("update").limit(1);
    if (!state) {
      const [inserted] = await tx.insert(legacyCreditCompatibilityStatesTable).values({
        userId,
        migrationVersion: LEGACY_CREDIT_COMPATIBILITY_VERSION,
        conversionMicrosPerLegacyCredit: LEGACY_CREDIT_COMPATIBILITY_MICROS_PER_CREDIT,
        monthlyCycleKey,
        evidence: {
          conversionBasis: "legacy base rate: 50 legacy credits per USD; exact compute conversion: 20,000 micros per legacy credit",
          originalBalancesPreserved: true,
          migrationEvents: [],
        },
      }).returning();
      if (!inserted) fail(500, "legacy_compatibility_state_failed", "legacy compatibility state could not be created");
      state = inserted;
    }
    if (state.status !== "active") {
      return { state, ledgerEntry: null, convertedMicros: 0, deduplicated: true };
    }

    const priorMonthlyConverted = state.monthlyCycleKey === monthlyCycleKey ? state.monthlyLegacyCreditsConverted : 0;
    const monthlyDelta = Math.max(0, monthlyBalance - priorMonthlyConverted);
    const walletDelta = Math.max(0, walletBalance - state.walletLegacyCreditsConverted);
    const deltaCredits = monthlyDelta + walletDelta;
    if (deltaCredits === 0) return { state, ledgerEntry: null, convertedMicros: 0, deduplicated: true };

    const convertedMicros = deltaCredits * LEGACY_CREDIT_COMPATIBILITY_MICROS_PER_CREDIT;
    if (!Number.isSafeInteger(convertedMicros) || convertedMicros <= 0) fail(409, "legacy_conversion_overflow", "legacy credit compatibility conversion cannot be represented exactly");

    const monthlyAfter = priorMonthlyConverted + monthlyDelta;
    const walletAfter = state.walletLegacyCreditsConverted + walletDelta;
    const totalCreditsAfter = state.totalLegacyCreditsConverted + deltaCredits;
    const idempotencyKey = `legacy-compatibility:${LEGACY_CREDIT_COMPATIBILITY_VERSION}:${userId}:${monthlyCycleKey}:${monthlyAfter}:${walletAfter}`;
    const ledger = await appendLedgerTx(tx, {
      userId,
      entryType: "legacy_compatibility_migration",
      amountMicros: convertedMicros,
      availableDeltaMicros: convertedMicros,
      reservedDeltaMicros: 0,
      consumedDeltaMicros: 0,
      idempotencyKey,
      referenceType: "legacy_credit_compatibility_state",
      referenceId: String(state.id),
      actorType: "system",
      reason: "reversible legacy AI credit compatibility conversion into exact NEXUS compute micros",
      metadata: {
        migrationVersion: LEGACY_CREDIT_COMPATIBILITY_VERSION,
        conversionMicrosPerLegacyCredit: LEGACY_CREDIT_COMPATIBILITY_MICROS_PER_CREDIT,
        conversionBasis: "legacy base rate: 50 legacy credits per USD",
        originalLegacyBalancesPreserved: true,
        monthlyCycleKey,
        monthlyBalanceObserved: monthlyBalance,
        walletBalanceObserved: walletBalance,
        monthlyLegacyCreditsConverted: monthlyDelta,
        walletLegacyCreditsConverted: walletDelta,
      },
    });

    const priorEvidence = typeof state.evidence === "object" && state.evidence !== null && !Array.isArray(state.evidence)
      ? state.evidence as Record<string, unknown>
      : {};
    const priorEvents = Array.isArray(priorEvidence.migrationEvents) ? priorEvidence.migrationEvents : [];
    const migrationEvent = {
      at: new Date().toISOString(),
      ledgerEntryId: ledger.entry.entryId,
      monthlyCycleKey,
      monthlyBalanceObserved: monthlyBalance,
      walletBalanceObserved: walletBalance,
      monthlyLegacyCreditsConverted: monthlyDelta,
      walletLegacyCreditsConverted: walletDelta,
      convertedMicros,
      deduplicated: ledger.deduplicated,
    };
    const [updated] = await tx.update(legacyCreditCompatibilityStatesTable).set({
      monthlyCycleKey,
      monthlyLegacyCreditsConverted: monthlyAfter,
      walletLegacyCreditsConverted: walletAfter,
      totalLegacyCreditsConverted: totalCreditsAfter,
      totalMicrosConverted: state.totalMicrosConverted + convertedMicros,
      evidence: {
        ...priorEvidence,
        conversionBasis: "legacy base rate: 50 legacy credits per USD; exact compute conversion: 20,000 micros per legacy credit",
        originalBalancesPreserved: true,
        migrationEvents: [...priorEvents, migrationEvent].slice(-50),
      },
      updatedAt: new Date(),
    }).where(eq(legacyCreditCompatibilityStatesTable.id, state.id)).returning();
    if (!updated) fail(500, "legacy_compatibility_update_failed", "legacy compatibility state update failed");
    return { state: updated, ledgerEntry: ledger.entry, convertedMicros, deduplicated: ledger.deduplicated };
  });
}

export async function reserveComputeCreditsForOperation(input: {
  userId: number;
  businessId?: number | null;
  providerId: string;
  resourceKind: string;
  operationKey: string;
  taskKey?: string | null;
  amountMicros: number;
  maximumAuthorizedCostMicros?: number;
  idempotencyKey: string;
  ttlMs?: number;
  expiresAt?: Date;
  metadata?: Record<string, unknown>;
}): Promise<ComputeCreditReservationResult> {
  const providerId = input.providerId.trim();
  const resourceKind = input.resourceKind.trim();
  const operationKey = input.operationKey.trim();
  if (!providerId || !resourceKind || !operationKey) fail(400, "invalid_operation_scope", "provider, resource kind and operation key are required");
  if (!input.idempotencyKey.trim()) fail(400, "idempotency_key_required", "operation reservation requires an idempotency key");
  const amountMicros = micros(input.amountMicros, "operation reservation amount");
  if (!amountMicros) fail(400, "invalid_operation_amount", "operation reservation amount must be positive");
  if (input.maximumAuthorizedCostMicros != null && amountMicros > micros(input.maximumAuthorizedCostMicros, "maximum authorized operation cost")) {
    return { authorized: false, code: "cost_authorization_insufficient", requiredMicros: amountMicros, reason: "operation reservation exceeds the maximum authorized operation cost" };
  }
  const now = new Date();
  const ttlMs = input.ttlMs ?? 10 * 60_000;
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > 3_600_000) fail(400, "invalid_operation_ttl", "operation reservation ttl must be an exact integer between 1 second and 1 hour");
  const expiresAt = input.expiresAt ?? new Date(now.getTime() + ttlMs);

  return db.transaction(async (tx): Promise<ComputeCreditReservationResult> => {
    await lockComputeCreditGlobalControls(tx);
    await lockComputeCreditUser(tx, input.userId);
    await lockComputeCreditProvider(tx, providerId);
    const [existing] = await tx.select().from(computeCreditReservationsTable)
      .where(and(eq(computeCreditReservationsTable.userId, input.userId), eq(computeCreditReservationsTable.idempotencyKey, input.idempotencyKey)))
      .for("update")
      .limit(1);
    if (existing) {
      const metadata = operationMetadata(existing);
      const conflict = existing.providerId !== providerId
        || (existing.businessId ?? null) !== (input.businessId ?? null)
        || (existing.taskKey ?? null) !== (input.taskKey ?? null)
        || existing.amountMicros !== amountMicros
        || metadata.resourceKind !== resourceKind
        || metadata.operationKey !== operationKey;
      if (conflict) fail(409, "idempotency_conflict", "compute operation reservation idempotency key was already used with different financial or scope parameters");
      const [ledgerEntry] = await tx.select().from(computeCreditLedgerEntriesTable)
        .where(eq(computeCreditLedgerEntriesTable.entryId, existing.ledgerEntryId ?? "")).limit(1);
      if (!ledgerEntry) fail(500, "ledger_missing", "existing operation reservation is missing its immutable ledger entry");
      return { authorized: true, reservation: existing, ledgerEntry, requiredMicros: amountMicros, rateCard: null, expiresAt: existing.expiresAt, deduplicated: true };
    }

    const [unresolvedUser] = await tx.select({ id: computeCreditReservationsTable.id }).from(computeCreditReservationsTable)
      .where(and(eq(computeCreditReservationsTable.userId, input.userId), eq(computeCreditReservationsTable.status, "reconciliation_required"))).limit(1);
    if (unresolvedUser) {
      return { authorized: false, code: "usage_reconciliation_required", requiredMicros: amountMicros, reason: "additional paid compute execution is blocked until unresolved provider usage reconciliation is corrected" };
    }
    const account = await ensureAccountTx(tx, input.userId);
    if (account.emergencySpendBlocked) return { authorized: false, code: "emergency_spend_blocked", requiredMicros: amountMicros, reason: "emergency compute spending controls are enabled for this customer" };
    if (await globalComputeEmergencyBlockedTx(tx)) return { authorized: false, code: "global_emergency_spend_blocked", requiredMicros: amountMicros, reason: "global emergency compute spending controls are enabled" };
    if (account.availableMicros < amountMicros) return { authorized: false, code: "insufficient_compute_credits", requiredMicros: amountMicros, reason: `available compute credits ${dollars(account.availableMicros)} are below required authorization ${dollars(amountMicros)}` };
    const limited = await operationScopeLimitExceededTx(tx, { userId: input.userId, businessId: input.businessId ?? null, taskKey: input.taskKey ?? null, providerId, amountMicros, account, now });
    if (limited) return { authorized: false, code: limited.code, requiredMicros: amountMicros, reason: limited.reason };

    const reservationId = id("ccr");
    const [reservation] = await tx.insert(computeCreditReservationsTable).values({
      reservationId,
      userId: input.userId,
      businessId: input.businessId ?? null,
      computeSessionDbId: null,
      providerId,
      taskKey: input.taskKey ?? null,
      status: "active",
      amountMicros,
      expiresAt,
      idempotencyKey: input.idempotencyKey,
      metadata: { ...(input.metadata ?? {}), resourceKind, operationKey, executionStatus: "reserved", zeroMarkup: true },
    }).returning();
    if (!reservation) fail(500, "reservation_insert_failed", "compute operation reservation insert failed");
    const ledger = await appendLedgerTx(tx, {
      userId: input.userId,
      businessId: input.businessId ?? null,
      reservationDbId: reservation.id,
      entryType: "reservation",
      amountMicros,
      availableDeltaMicros: -amountMicros,
      reservedDeltaMicros: amountMicros,
      consumedDeltaMicros: 0,
      idempotencyKey: input.idempotencyKey,
      referenceType: "compute_credit_reservation",
      referenceId: reservationId,
      actorType: "system",
      reason: `atomic ${resourceKind} compute credit reservation`,
      metadata: { providerId, resourceKind, operationKey },
    });
    await tx.update(computeCreditReservationsTable).set({ ledgerEntryId: ledger.entry.entryId, updatedAt: new Date() }).where(eq(computeCreditReservationsTable.id, reservation.id));
    await notifyLowComputeBalanceTx(tx, input.userId, ledger.account.availableMicros, ledger.account.lowBalanceThresholdMicros);
    return { authorized: true, reservation: { ...reservation, ledgerEntryId: ledger.entry.entryId }, ledgerEntry: ledger.entry, requiredMicros: amountMicros, rateCard: null, expiresAt, deduplicated: ledger.deduplicated };
  });
}

export async function beginComputeOperationExecution(input: {
  userId: number;
  reservationId: string;
  executionReference: string;
}): Promise<ComputeCreditReservation> {
  if (!input.executionReference.trim()) fail(400, "execution_reference_required", "operation execution requires an execution reference");
  return db.transaction(async (tx) => {
    await lockComputeCreditUser(tx, input.userId);
    const [reservation] = await tx.select().from(computeCreditReservationsTable)
      .where(and(eq(computeCreditReservationsTable.userId, input.userId), eq(computeCreditReservationsTable.reservationId, input.reservationId)))
      .for("update")
      .limit(1);
    if (!reservation) fail(404, "reservation_not_found", "compute operation reservation not found");
    if (reservation.status !== "active") fail(409, "reservation_not_active", `compute operation reservation is ${reservation.status}`);
    const metadata = operationMetadata(reservation);
    const executionStatus = String(metadata.executionStatus ?? "reserved");
    if (executionStatus === "started") fail(409, "uncertain_repeat_blocked", "this compute operation already started; repeating it could duplicate uncertain billable provider execution");
    if (executionStatus !== "reserved") fail(409, "operation_already_finalized", `compute operation is already ${executionStatus}; it must not be repeated automatically`);
    const [updated] = await tx.update(computeCreditReservationsTable).set({
      metadata: { ...metadata, executionStatus: "started", executionReference: input.executionReference, executionStartedAt: new Date().toISOString() },
      updatedAt: new Date(),
    }).where(eq(computeCreditReservationsTable.id, reservation.id)).returning();
    if (!updated) fail(500, "reservation_update_failed", "compute operation execution-start update failed");
    return updated;
  });
}

export async function finalizeComputeOperationReservation(input: {
  userId: number;
  reservationId: string;
  idempotencyKey: string;
  outcome: ComputeOperationBillingOutcome;
  usageStartedAt?: Date | string;
  usageEndedAt?: Date | string;
  actorType?: "user" | "ash" | "system" | "admin";
  actorUserId?: number | null;
}): Promise<{
  reservation: ComputeCreditReservation;
  usageRecord: ComputeUsageRecord | null;
  ledgerEntries: ComputeCreditLedgerEntry[];
  billedMicros: number;
  releasedMicros: number;
  reconciliationRequired: boolean;
  deduplicated: boolean;
}> {
  if (!input.idempotencyKey.trim()) fail(400, "idempotency_key_required", "operation reconciliation requires an idempotency key");
  const outcomeData = outcomeSignature(input.outcome);
  return db.transaction(async (tx) => {
    await lockComputeCreditUser(tx, input.userId);
    const [reservation] = await tx.select().from(computeCreditReservationsTable)
      .where(and(eq(computeCreditReservationsTable.userId, input.userId), eq(computeCreditReservationsTable.reservationId, input.reservationId)))
      .for("update")
      .limit(1);
    if (!reservation) fail(404, "reservation_not_found", "compute operation reservation not found");
    const metadata = operationMetadata(reservation);
    const priorFinalization = metadata.finalization as Record<string, unknown> | undefined;
    let resolvingPriorUncertainty = false;
    if (priorFinalization) {
      const sameFinalization = priorFinalization.idempotencyKey === input.idempotencyKey && sameOutcomeSignature(priorFinalization.outcome as Record<string, unknown> | undefined, input.outcome);
      const priorOutcome = (priorFinalization.outcome ?? {}) as Record<string, unknown>;
      resolvingPriorUncertainty = !sameFinalization
        && priorOutcome.kind === "uncertain"
        && priorFinalization.reconciliationRequired === true
        && reservation.status === "reconciliation_required"
        && input.outcome.kind !== "uncertain";
      if (!sameFinalization && !resolvingPriorUncertainty) {
        fail(409, "idempotency_conflict", "compute operation reconciliation idempotency key was already used with different outcome parameters");
      }
      if (sameFinalization) {
        const usageRows = await tx.select().from(computeUsageRecordsTable)
          .where(and(eq(computeUsageRecordsTable.userId, input.userId), eq(computeUsageRecordsTable.idempotencyKey, `${input.idempotencyKey}:usage`))).limit(1);
        const ledgerRows = await tx.select().from(computeCreditLedgerEntriesTable)
          .where(and(eq(computeCreditLedgerEntriesTable.userId, input.userId), eq(computeCreditLedgerEntriesTable.reservationDbId, reservation.id)))
          .orderBy(asc(computeCreditLedgerEntriesTable.createdAt));
        return {
          reservation,
          usageRecord: usageRows[0] ?? null,
          ledgerEntries: ledgerRows.filter((entry) => String(entry.idempotencyKey).startsWith(`${input.idempotencyKey}:`)),
          billedMicros: Number(priorFinalization.billedMicros ?? 0),
          releasedMicros: Number(priorFinalization.releasedMicros ?? 0),
          reconciliationRequired: reservation.status === "reconciliation_required",
          deduplicated: true,
        };
      }
    }
    if (reservation.status !== "active" && reservation.status !== "reconciliation_required") fail(409, "reservation_not_active", `compute operation reservation is ${reservation.status}`);
    const executionState = String(metadata.executionStatus ?? "reserved");
    const executionEvidenceStarted = executionState === "started" || (resolvingPriorUncertainty && typeof metadata.executionReference === "string" && metadata.executionReference.length > 0);
    if (!priorFinalization && input.outcome.kind === "metered" && !executionEvidenceStarted) {
      fail(409, "operation_execution_not_started", "metered compute operation settlement requires recorded execution start evidence");
    }
    if (resolvingPriorUncertainty && input.outcome.kind === "metered" && !executionEvidenceStarted) {
      fail(409, "operation_execution_not_started", "late metered resolution requires preserved execution start evidence");
    }

    const now = new Date();
    const outstanding = reservationOutstanding(reservation);
    const ledgerEntries: ComputeCreditLedgerEntry[] = [];
    let usageRecord: ComputeUsageRecord | null = null;
    let billedMicros = 0;
    let releasedMicros = 0;
    let nextStatus = reservation.status;
    let nextConsumed = reservation.consumedMicros;
    let nextReleased = reservation.releasedMicros;
    let executionStatus = "reconciliation_required";
    let reconciliationRequired = false;
    let reconciliationReason: string | null = null;

    if (input.outcome.kind === "uncertain") {
      reconciliationRequired = true;
      reconciliationReason = input.outcome.reason;
    } else if (input.outcome.kind === "nonbillable_rejected") {
      releasedMicros = outstanding;
      nextReleased += releasedMicros;
      nextStatus = "released";
      executionStatus = "completed_nonbillable";
      if (releasedMicros > 0) {
        const releaseLedger = await appendLedgerTx(tx, {
          userId: input.userId,
          businessId: reservation.businessId,
          reservationDbId: reservation.id,
          entryType: "reservation_release",
          amountMicros: releasedMicros,
          availableDeltaMicros: releasedMicros,
          reservedDeltaMicros: -releasedMicros,
          consumedDeltaMicros: 0,
          idempotencyKey: `${input.idempotencyKey}:release`,
          referenceType: "compute_credit_reservation",
          referenceId: reservation.reservationId,
          actorType: input.actorType ?? "system",
          actorUserId: input.actorUserId ?? null,
          reason: input.outcome.reason,
          metadata: { resourceKind: metadata.resourceKind ?? null, operationKey: metadata.operationKey ?? null, outcome: "nonbillable_rejected" },
        });
        ledgerEntries.push(releaseLedger.entry);
      }
    } else {
      const actualAmount = micros(input.outcome.actualCostMicros, "operation actual cost");
      if (actualAmount > outstanding) {
        reconciliationRequired = true;
        reconciliationReason = "provider usage exceeds authorized operation reservation";
      } else {
        billedMicros = actualAmount;
        if (billedMicros > 0) {
          const startedAt = asDate(input.usageStartedAt, new Date(now.getTime() - 1));
          const endedAt = asDate(input.usageEndedAt, now);
          if (!(startedAt < endedAt)) fail(400, "invalid_usage_window", "usage start must precede usage end");
          const [insertedUsage] = await tx.insert(computeUsageRecordsTable).values({
            usageRecordId: id("cur"),
            userId: input.userId,
            businessId: reservation.businessId,
            computeSessionDbId: null,
            reservationDbId: reservation.id,
            providerId: reservation.providerId,
            providerComputerId: null,
            taskKey: reservation.taskKey,
            status: input.outcome.usageStatus ?? "metered",
            amountMicros: billedMicros,
            usageStartedAt: startedAt,
            usageEndedAt: endedAt,
            meteredAt: now,
            evidence: { resourceKind: metadata.resourceKind ?? null, operationKey: metadata.operationKey ?? null, executionReference: metadata.executionReference ?? null, ...(input.outcome.evidence ?? {}) },
            idempotencyKey: `${input.idempotencyKey}:usage`,
          }).returning();
          if (!insertedUsage) fail(500, "usage_insert_failed", "compute operation usage record insert failed");
          usageRecord = insertedUsage;
          const usageLedger = await appendLedgerTx(tx, {
            userId: input.userId,
            businessId: reservation.businessId,
            reservationDbId: reservation.id,
            entryType: "usage",
            amountMicros: billedMicros,
            availableDeltaMicros: 0,
            reservedDeltaMicros: -billedMicros,
            consumedDeltaMicros: billedMicros,
            idempotencyKey: `${input.idempotencyKey}:usage`,
            referenceType: "compute_usage_record",
            referenceId: insertedUsage.usageRecordId,
            actorType: input.actorType ?? "system",
            actorUserId: input.actorUserId ?? null,
            reason: `metered ${String(metadata.resourceKind ?? "compute operation")} usage settlement`,
            metadata: { providerId: reservation.providerId, resourceKind: metadata.resourceKind ?? null, operationKey: metadata.operationKey ?? null },
          });
          ledgerEntries.push(usageLedger.entry);
          nextConsumed += billedMicros;
        }
        releasedMicros = outstanding - billedMicros;
        nextReleased += releasedMicros;
        nextStatus = billedMicros > 0 ? "settled" : "released";
        executionStatus = "completed";
        if (releasedMicros > 0) {
          const releaseLedger = await appendLedgerTx(tx, {
            userId: input.userId,
            businessId: reservation.businessId,
            reservationDbId: reservation.id,
            entryType: "reservation_release",
            amountMicros: releasedMicros,
            availableDeltaMicros: releasedMicros,
            reservedDeltaMicros: -releasedMicros,
            consumedDeltaMicros: 0,
            idempotencyKey: `${input.idempotencyKey}:release`,
            referenceType: "compute_credit_reservation",
            referenceId: reservation.reservationId,
            actorType: input.actorType ?? "system",
            actorUserId: input.actorUserId ?? null,
            reason: "unused compute operation reservation released after exact reconciliation",
            metadata: { resourceKind: metadata.resourceKind ?? null, operationKey: metadata.operationKey ?? null, outcome: "metered" },
          });
          ledgerEntries.push(releaseLedger.entry);
        }
      }
    }

    const finalization = { idempotencyKey: input.idempotencyKey, outcome: outcomeData, billedMicros, releasedMicros, reconciliationRequired, reconciliationReason, finalizedAt: now.toISOString() };
    const [updated] = await tx.update(computeCreditReservationsTable).set({
      consumedMicros: nextConsumed,
      releasedMicros: nextReleased,
      status: reconciliationRequired ? "reconciliation_required" : nextStatus,
      lastReconciledAt: reconciliationRequired ? reservation.lastReconciledAt : now,
      settledAt: reconciliationRequired ? reservation.settledAt : now,
      updatedAt: now,
      metadata: {
        ...metadata,
        executionStatus,
        finalization,
        ...(resolvingPriorUncertainty ? { priorUncertainFinalization: priorFinalization } : {}),
        ...(reconciliationRequired ? { reconciliationReason, reconciliationEvidence: input.outcome.kind === "metered" ? { actualCostMicros: input.outcome.actualCostMicros, evidence: input.outcome.evidence ?? {} } : input.outcome.evidence ?? {} } : { reconciliationReason: null }),
      },
    }).where(eq(computeCreditReservationsTable.id, reservation.id)).returning();
    if (!updated) fail(500, "reservation_update_failed", "compute operation reservation finalization failed");
    return { reservation: updated, usageRecord, ledgerEntries, billedMicros, releasedMicros, reconciliationRequired, deduplicated: false };
  });
}

export function computeCreditsFinancialAuthorizer(providerId = "e2b") {
  return async (session: ComputeSession) => {
    const result = await reserveComputeCreditsForSession(session, { providerId });
    if (!result.authorized) return { authorized: false as const, reason: result.reason };
    return {
      authorized: true as const,
      reason: `compute credits reserved at verified zero-markup provider cost (${dollars(result.requiredMicros)})`,
      reservationReference: result.reservation.reservationId,
      expiresAt: result.expiresAt.toISOString(),
    };
  };
}

export async function recordComputeUsage(input: {
  userId: number;
  sessionDbId: number;
  amountMicros: number;
  usageStartedAt: Date | string;
  usageEndedAt: Date | string;
  status?: "estimated" | "metered" | "reconciled" | "final";
  idempotencyKey: string;
  evidence?: Record<string, unknown>;
}): Promise<{ usageRecord: typeof computeUsageRecordsTable.$inferSelect; reservation: ComputeCreditReservation; ledgerEntry: ComputeCreditLedgerEntry; deduplicated: boolean }> {
  const amount = micros(input.amountMicros, "usage amount");
  if (!amount) fail(400, "invalid_usage_amount", "usage amount must be positive");
  const startedAt = asDate(input.usageStartedAt);
  const endedAt = asDate(input.usageEndedAt);
  if (!(startedAt < endedAt)) fail(400, "invalid_usage_window", "usage start must precede usage end");
  return db.transaction(async (tx) => {
    await lockComputeCreditUser(tx, input.userId);
    const [existingUsage] = await tx.select().from(computeUsageRecordsTable)
      .where(and(eq(computeUsageRecordsTable.userId, input.userId), eq(computeUsageRecordsTable.idempotencyKey, input.idempotencyKey)))
      .limit(1);
    const [reservation] = await tx.select().from(computeCreditReservationsTable)
      .where(and(eq(computeCreditReservationsTable.computeSessionDbId, input.sessionDbId), eq(computeCreditReservationsTable.userId, input.userId)))
      .orderBy(desc(computeCreditReservationsTable.createdAt))
      .for("update")
      .limit(1);
    if (!reservation) fail(404, "reservation_not_found", "compute credit reservation not found for usage settlement");
    if (existingUsage) {
      if (
        existingUsage.computeSessionDbId !== input.sessionDbId
        || existingUsage.amountMicros !== amount
        || existingUsage.usageStartedAt.getTime() !== startedAt.getTime()
        || existingUsage.usageEndedAt.getTime() !== endedAt.getTime()
      ) {
        fail(409, "idempotency_conflict", "compute usage idempotency key was already used with different session, amount, or time-window parameters");
      }
      const [entry] = await tx.select().from(computeCreditLedgerEntriesTable)
        .where(and(eq(computeCreditLedgerEntriesTable.userId, input.userId), eq(computeCreditLedgerEntriesTable.idempotencyKey, input.idempotencyKey)))
        .limit(1);
      if (!entry) fail(500, "ledger_missing", "usage record is missing its immutable ledger entry");
      return { usageRecord: existingUsage, reservation, ledgerEntry: entry, deduplicated: true };
    }
    if (!["active", "reconciliation_required"].includes(reservation.status)) fail(409, "reservation_not_active", `compute credit reservation is ${reservation.status}`);
    const outstanding = reservationOutstanding(reservation);
    if (amount > outstanding) {
      fail(409, "usage_exceeds_reservation", `metered usage ${dollars(amount)} exceeds remaining authorized reservation ${dollars(outstanding)}`);
    }

    const [usageRecord] = await tx.insert(computeUsageRecordsTable).values({
      usageRecordId: id("cur"),
      userId: input.userId,
      businessId: reservation.businessId,
      computeSessionDbId: input.sessionDbId,
      reservationDbId: reservation.id,
      providerId: reservation.providerId,
      taskKey: reservation.taskKey,
      status: input.status ?? "metered",
      amountMicros: amount,
      usageStartedAt: startedAt,
      usageEndedAt: endedAt,
      meteredAt: new Date(),
      evidence: input.evidence ?? {},
      idempotencyKey: input.idempotencyKey,
    }).returning();
    if (!usageRecord) fail(500, "usage_insert_failed", "compute usage record insert failed");

    const consumedAfter = reservation.consumedMicros + amount;
    const terminal = consumedAfter + reservation.releasedMicros >= reservation.amountMicros;
    const [updatedReservation] = await tx.update(computeCreditReservationsTable).set({
      consumedMicros: consumedAfter,
      status: terminal ? "settled" : "active",
      lastReconciledAt: new Date(),
      settledAt: terminal ? new Date() : null,
      updatedAt: new Date(),
    }).where(eq(computeCreditReservationsTable.id, reservation.id)).returning();

    const ledger = await appendLedgerTx(tx, {
      userId: input.userId,
      businessId: reservation.businessId,
      computeSessionDbId: input.sessionDbId,
      reservationDbId: reservation.id,
      entryType: "usage",
      amountMicros: amount,
      availableDeltaMicros: 0,
      reservedDeltaMicros: -amount,
      consumedDeltaMicros: amount,
      idempotencyKey: input.idempotencyKey,
      referenceType: "compute_usage_record",
      referenceId: usageRecord.usageRecordId,
      actorType: "system",
      reason: "metered compute usage settlement",
      metadata: { providerId: reservation.providerId, usageStatus: input.status ?? "metered" },
    });
    return { usageRecord, reservation: updatedReservation!, ledgerEntry: ledger.entry, deduplicated: ledger.deduplicated };
  });
}

export async function releaseComputeReservation(input: {
  userId: number;
  reservationDbId?: number;
  sessionDbId?: number;
  idempotencyKey: string;
  reason?: string;
}): Promise<{ reservation: ComputeCreditReservation; ledgerEntry: ComputeCreditLedgerEntry | null; releasedMicros: number; deduplicated: boolean }> {
  return db.transaction(async (tx) => {
    await lockComputeCreditUser(tx, input.userId);
    const filters = [eq(computeCreditReservationsTable.userId, input.userId)];
    if (input.reservationDbId) filters.push(eq(computeCreditReservationsTable.id, input.reservationDbId));
    if (input.sessionDbId) filters.push(eq(computeCreditReservationsTable.computeSessionDbId, input.sessionDbId));
    const [reservation] = await tx.select().from(computeCreditReservationsTable)
      .where(and(...filters)).orderBy(desc(computeCreditReservationsTable.createdAt)).for("update").limit(1);
    if (!reservation) fail(404, "reservation_not_found", "compute credit reservation not found");
    if (!["active", "reconciliation_required"].includes(reservation.status)) {
      return { reservation, ledgerEntry: null, releasedMicros: 0, deduplicated: true };
    }
    const releaseAmount = reservationOutstanding(reservation);
    const releasedAfter = reservation.releasedMicros + releaseAmount;
    const status = reservation.consumedMicros > 0 ? "settled" : "released";
    const [updated] = await tx.update(computeCreditReservationsTable).set({
      releasedMicros: releasedAfter,
      status,
      lastReconciledAt: new Date(),
      settledAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(computeCreditReservationsTable.id, reservation.id)).returning();
    let ledgerEntry: ComputeCreditLedgerEntry | null = null;
    let deduplicated = false;
    if (releaseAmount > 0) {
      const ledger = await appendLedgerTx(tx, {
        userId: input.userId,
        businessId: reservation.businessId,
        computeSessionDbId: reservation.computeSessionDbId,
        reservationDbId: reservation.id,
        entryType: "reservation_release",
        amountMicros: releaseAmount,
        availableDeltaMicros: releaseAmount,
        reservedDeltaMicros: -releaseAmount,
        consumedDeltaMicros: 0,
        idempotencyKey: input.idempotencyKey,
        referenceType: "compute_credit_reservation",
        referenceId: reservation.reservationId,
        actorType: "system",
        reason: input.reason ?? "unused compute credit reservation released",
      });
      ledgerEntry = ledger.entry;
      deduplicated = ledger.deduplicated;
    }
    return { reservation: updated!, ledgerEntry, releasedMicros: releaseAmount, deduplicated };
  });
}

export async function markComputeReservationReconciliationRequired(input: {
  userId: number;
  sessionDbId: number;
  reason: string;
  evidence?: Record<string, unknown>;
}): Promise<ComputeCreditReservation | null> {
  return db.transaction(async (tx) => {
    await lockComputeCreditUser(tx, input.userId);
    const [reservation] = await tx.select().from(computeCreditReservationsTable)
      .where(and(eq(computeCreditReservationsTable.userId, input.userId), eq(computeCreditReservationsTable.computeSessionDbId, input.sessionDbId)))
      .orderBy(desc(computeCreditReservationsTable.createdAt))
      .for("update")
      .limit(1);
    if (!reservation || reservation.status !== "active") return null;
    const [updated] = await tx.update(computeCreditReservationsTable).set({
      status: "reconciliation_required",
      metadata: { ...(reservation.metadata as Record<string, unknown>), reconciliationReason: input.reason, reconciliationEvidence: input.evidence ?? {} },
      updatedAt: new Date(),
    }).where(eq(computeCreditReservationsTable.id, reservation.id)).returning();
    return updated ?? null;
  });
}

export async function reconcileComputeSessionCredits(input: {
  userId: number;
  sessionDbId: number;
  provider: ComputeProviderGateway;
  providerComputerId: string;
  startedAt: Date | string;
  endedAt?: Date | string;
}): Promise<{ status: "no_reservation" | "reconciled" | "unverifiable" | "usage_exceeds_reservation"; amountMicros?: number }> {
  const endedAt = asDate(input.endedAt, new Date());
  const [reservation] = await db.select().from(computeCreditReservationsTable)
    .where(and(eq(computeCreditReservationsTable.userId, input.userId), eq(computeCreditReservationsTable.computeSessionDbId, input.sessionDbId)))
    .orderBy(desc(computeCreditReservationsTable.createdAt))
    .limit(1);
  if (!reservation || !["active", "reconciliation_required"].includes(reservation.status)) return { status: "no_reservation" };
  let report;
  try {
    report = await input.provider.retrieveUsage({ providerId: input.provider.providerId, providerComputerId: input.providerComputerId, providerState: "unknown" }, {
      startedAt: asDate(input.startedAt).toISOString(),
      endedAt: endedAt.toISOString(),
    });
  } catch (error) {
    await markComputeReservationReconciliationRequired({
      userId: input.userId,
      sessionDbId: input.sessionDbId,
      reason: "provider usage retrieval failed or is unsupported",
      evidence: { error: error instanceof Error ? error.message : String(error) },
    });
    return { status: "unverifiable" };
  }
  if (report.usageSource !== "provider_actual") {
    await markComputeReservationReconciliationRequired({
      userId: input.userId,
      sessionDbId: input.sessionDbId,
      reason: "provider returned estimated rather than actual usage; paid compute creation remains blocked",
      evidence: { usageSource: report.usageSource, providerEvidence: report.providerEvidence ?? {} },
    });
    return { status: "unverifiable" };
  }
  const amount = micros(report.amountMicros, "provider usage amount");
  if (amount === 0) {
    await releaseComputeReservation({
      userId: input.userId,
      sessionDbId: input.sessionDbId,
      idempotencyKey: `provider-release-zero:${input.sessionDbId}:${report.endedAt}`,
      reason: "zero-use reservation released after provider usage reconciliation",
    });
    return { status: "reconciled", amountMicros: 0 };
  }
  try {
    await recordComputeUsage({
      userId: input.userId,
      sessionDbId: input.sessionDbId,
      amountMicros: amount,
      usageStartedAt: report.startedAt,
      usageEndedAt: report.endedAt,
      status: "reconciled",
      idempotencyKey: `provider-usage:${input.sessionDbId}:${report.startedAt}:${report.endedAt}`,
      evidence: { usageSource: report.usageSource, providerEvidence: report.providerEvidence ?? {} },
    });
    await releaseComputeReservation({
      userId: input.userId,
      sessionDbId: input.sessionDbId,
      idempotencyKey: `provider-release:${input.sessionDbId}:${report.endedAt}`,
      reason: "unused reservation released after provider usage reconciliation",
    });
    return { status: "reconciled", amountMicros: amount };
  } catch (error) {
    if (error instanceof ComputeCreditError && error.code === "usage_exceeds_reservation") {
      await markComputeReservationReconciliationRequired({
        userId: input.userId,
        sessionDbId: input.sessionDbId,
        reason: "provider usage exceeds authorized reservation",
        evidence: { amountMicros: amount },
      });
      return { status: "usage_exceeds_reservation", amountMicros: amount };
    }
    throw error;
  }
}

export async function resolveComputeReservationManually(adminUserId: number, input: {
  reservationId: string;
  providerActualAmountMicros: number | string;
  usageStartedAt: Date | string;
  usageEndedAt: Date | string;
  ownerAbsorbExcess?: boolean;
  evidenceReference: string;
  reason: string;
  idempotencyKey: string;
  evidence?: Record<string, unknown>;
}): Promise<{
  reservation: ComputeCreditReservation;
  usageRecord: ComputeUsageRecord | null;
  ledgerEntries: ComputeCreditLedgerEntry[];
  billedMicros: number;
  releasedMicros: number;
  ownerAbsorbedUnbilledMicros: number;
  deduplicated: boolean;
}> {
  const actualAmount = micros(input.providerActualAmountMicros, "provider actual usage amount");
  const startedAt = asDate(input.usageStartedAt);
  const endedAt = asDate(input.usageEndedAt);
  if (!(startedAt < endedAt)) fail(400, "invalid_usage_window", "usage start must precede usage end");
  if (!input.evidenceReference.trim()) fail(400, "evidence_reference_required", "manual reconciliation resolution requires external evidence reference");
  if (!input.reason.trim()) fail(400, "resolution_reason_required", "manual reconciliation resolution requires a reason");
  if (!input.idempotencyKey.trim()) fail(400, "idempotency_key_required", "manual reconciliation resolution requires an idempotency key");

  return db.transaction(async (tx) => {
    const [initial] = await tx.select().from(computeCreditReservationsTable)
      .where(eq(computeCreditReservationsTable.reservationId, input.reservationId))
      .limit(1);
    if (!initial) fail(404, "reservation_not_found", "compute credit reservation not found");
    await lockComputeCreditUser(tx, initial.userId);
    const [reservation] = await tx.select().from(computeCreditReservationsTable)
      .where(and(eq(computeCreditReservationsTable.reservationId, input.reservationId), eq(computeCreditReservationsTable.userId, initial.userId)))
      .for("update")
      .limit(1);
    if (!reservation) fail(404, "reservation_not_found", "compute credit reservation not found");

    const metadata = (reservation.metadata ?? {}) as Record<string, unknown>;
    const priorResolution = metadata.manualResolution as Record<string, unknown> | undefined;
    if (priorResolution) {
      const sameResolution = priorResolution.idempotencyKey === input.idempotencyKey
        && String(priorResolution.providerActualAmountMicrosExact ?? priorResolution.providerActualAmountMicros) === String(actualAmount)
        && String(priorResolution.evidenceReference) === input.evidenceReference;
      if (!sameResolution) fail(409, "reservation_already_resolved", "compute credit reservation already has a different manual reconciliation resolution");
      const usageRows = await tx.select().from(computeUsageRecordsTable)
        .where(and(eq(computeUsageRecordsTable.userId, reservation.userId), eq(computeUsageRecordsTable.idempotencyKey, `${input.idempotencyKey}:usage`)))
        .limit(1);
      const ledgerRows = await tx.select().from(computeCreditLedgerEntriesTable)
        .where(and(eq(computeCreditLedgerEntriesTable.userId, reservation.userId), eq(computeCreditLedgerEntriesTable.reservationDbId, reservation.id)))
        .orderBy(asc(computeCreditLedgerEntriesTable.createdAt));
      return {
        reservation,
        usageRecord: usageRows[0] ?? null,
        ledgerEntries: ledgerRows.filter((entry) => String(entry.idempotencyKey).startsWith(`${input.idempotencyKey}:`)),
        billedMicros: Number(priorResolution.billedMicros ?? 0),
        releasedMicros: Number(priorResolution.releasedMicros ?? 0),
        ownerAbsorbedUnbilledMicros: Number(priorResolution.ownerAbsorbedUnbilledMicros ?? 0),
        deduplicated: true,
      };
    }
    if (reservation.status !== "reconciliation_required") {
      fail(409, "reservation_not_reconciliation_required", `compute credit reservation is ${reservation.status}; manual resolution is only available for reconciliation_required reservations`);
    }
    let session: ComputeSession | null = null;
    if (reservation.computeSessionDbId) {
      const [sessionRow] = await tx.select().from(computeSessionsTable)
        .where(eq(computeSessionsTable.id, reservation.computeSessionDbId))
        .limit(1);
      if (!sessionRow) fail(404, "compute_session_not_found", "compute session for reservation was not found");
      session = sessionRow;
      if (session.providerComputerId && !["terminated", "failed", "cancelled"].includes(session.state)) {
        fail(409, "terminate_before_manual_resolution", "provider computer must be terminated or verifiably absent before manual financial resolution");
      }
      if (!session.providerComputerId) {
        const manualEvidence = (input.evidence ?? {}) as Record<string, unknown>;
        const providerState = String(manualEvidence.providerComputerState ?? "").toLowerCase();
        const terminalEvidence = manualEvidence.providerComputerTerminated === true || ["terminated", "stopped", "deleted", "not_found", "absent"].includes(providerState);
        if (!terminalEvidence) {
          fail(409, "provider_termination_evidence_required", "manual resolution for a missing provider computer reference requires explicit owner-verified evidence that the provider computer terminated or never existed");
        }
      }
    } else {
      const manualEvidence = (input.evidence ?? {}) as Record<string, unknown>;
      if (manualEvidence.providerBillingFinal !== true && manualEvidence.operationTerminated !== true) {
        fail(409, "provider_final_billing_evidence_required", "manual resolution for a non-session compute operation requires explicit owner-verified final provider billing or termination evidence");
      }
    }

    if (actualAmount < reservation.consumedMicros) {
      fail(409, "manual_amount_below_existing_billing", "verified provider usage is lower than usage already billed; use a financial correction workflow instead of manual settlement");
    }
    const outstandingBefore = reservationOutstanding(reservation);
    const unbilledVerifiedMicros = actualAmount - reservation.consumedMicros;
    const billedMicros = Math.min(unbilledVerifiedMicros, outstandingBefore);
    const ownerAbsorbedUnbilledMicros = unbilledVerifiedMicros - billedMicros;
    if (ownerAbsorbedUnbilledMicros > 0 && input.ownerAbsorbExcess !== true) {
      fail(409, "owner_absorption_required", "verified provider usage exceeds the customer reservation; explicit owner absorption is required because the customer cannot be overcharged");
    }
    const releaseMicros = outstandingBefore - billedMicros;
    const now = new Date();
    const ledgerEntries: ComputeCreditLedgerEntry[] = [];
    let usageRecord: ComputeUsageRecord | null = null;

    if (billedMicros > 0) {
      const [insertedUsage] = await tx.insert(computeUsageRecordsTable).values({
        usageRecordId: id("cur"),
        userId: reservation.userId,
        businessId: reservation.businessId,
        computeSessionDbId: reservation.computeSessionDbId,
        reservationDbId: reservation.id,
        providerId: reservation.providerId,
        providerComputerId: session?.providerComputerId ?? null,
        taskKey: reservation.taskKey,
        status: "final",
        amountMicros: billedMicros,
        usageStartedAt: startedAt,
        usageEndedAt: endedAt,
        meteredAt: now,
        evidence: {
          usageSource: "owner_verified_manual_provider_evidence",
          evidenceReference: input.evidenceReference,
          providerActualAmountMicros: actualAmount,
          customerBilledAmountMicros: billedMicros,
          ownerAbsorbedUnbilledMicros,
          evidence: input.evidence ?? {},
        },
        idempotencyKey: `${input.idempotencyKey}:usage`,
      }).returning();
      if (!insertedUsage) fail(500, "usage_insert_failed", "manual compute usage record insert failed");
      usageRecord = insertedUsage;
      const usageLedger = await appendLedgerTx(tx, {
        userId: reservation.userId,
        businessId: reservation.businessId,
        computeSessionDbId: reservation.computeSessionDbId,
        reservationDbId: reservation.id,
        entryType: "usage",
        amountMicros: billedMicros,
        availableDeltaMicros: 0,
        reservedDeltaMicros: -billedMicros,
        consumedDeltaMicros: billedMicros,
        idempotencyKey: `${input.idempotencyKey}:usage`,
        referenceType: "compute_usage_record",
        referenceId: insertedUsage.usageRecordId,
        actorType: "admin",
        actorUserId: adminUserId,
        reason: input.reason,
        allowNegativeAvailable: true,
        metadata: {
          manualResolution: true,
          evidenceReference: input.evidenceReference,
          usageSource: "owner_verified_manual_provider_evidence",
          providerActualAmountMicros: actualAmount,
        },
      });
      ledgerEntries.push(usageLedger.entry);
    }

    if (releaseMicros > 0) {
      const releaseLedger = await appendLedgerTx(tx, {
        userId: reservation.userId,
        businessId: reservation.businessId,
        computeSessionDbId: reservation.computeSessionDbId,
        reservationDbId: reservation.id,
        entryType: "reservation_release",
        amountMicros: releaseMicros,
        availableDeltaMicros: releaseMicros,
        reservedDeltaMicros: -releaseMicros,
        consumedDeltaMicros: 0,
        idempotencyKey: `${input.idempotencyKey}:release`,
        referenceType: "compute_credit_reservation",
        referenceId: reservation.reservationId,
        actorType: "admin",
        actorUserId: adminUserId,
        reason: input.reason,
        allowNegativeAvailable: true,
        metadata: { manualResolution: true, evidenceReference: input.evidenceReference },
      });
      ledgerEntries.push(releaseLedger.entry);
    }

    if (ownerAbsorbedUnbilledMicros > 0) {
      const exposureLedger = await appendLedgerTx(tx, {
        userId: reservation.userId,
        businessId: reservation.businessId,
        computeSessionDbId: reservation.computeSessionDbId,
        reservationDbId: reservation.id,
        entryType: "manual_resolution_owner_absorbed_exposure",
        amountMicros: ownerAbsorbedUnbilledMicros,
        availableDeltaMicros: 0,
        reservedDeltaMicros: 0,
        consumedDeltaMicros: 0,
        idempotencyKey: `${input.idempotencyKey}:exposure`,
        referenceType: "compute_credit_reservation",
        referenceId: reservation.reservationId,
        actorType: "admin",
        actorUserId: adminUserId,
        reason: input.reason,
        correctionOfEntryId: null,
        recordEvenWithoutDelta: true,
        metadata: {
          manualResolution: true,
          evidenceReference: input.evidenceReference,
          exposureBearer: "sgg_company_owner_absorption",
          customerOverchargePrevented: true,
        },
      });
      ledgerEntries.push(exposureLedger.entry);
    }

    const manualResolution = {
      operation: "manual_reconciliation_resolution",
      idempotencyKey: input.idempotencyKey,
      evidenceReference: input.evidenceReference,
      reason: input.reason,
      providerActualAmountMicros: actualAmount,
      providerActualAmountMicrosExact: String(actualAmount),
      terminationEvidence: {
        providerComputerTerminated: input.evidence?.providerComputerTerminated === true,
        providerComputerState: typeof input.evidence?.providerComputerState === "string" ? input.evidence.providerComputerState.slice(0, 120) : null,
      },
      billedMicros,
      releasedMicros: releaseMicros,
      ownerAbsorbedUnbilledMicros,
      resolvedByUserId: adminUserId,
      resolvedAt: now.toISOString(),
    };
    const [updatedReservation] = await tx.update(computeCreditReservationsTable).set({
      consumedMicros: reservation.consumedMicros + billedMicros,
      releasedMicros: reservation.releasedMicros + releaseMicros,
      status: billedMicros > 0 ? "settled" : "released",
      lastReconciledAt: now,
      settledAt: now,
      updatedAt: now,
      metadata: { ...metadata, manualResolution },
    }).where(eq(computeCreditReservationsTable.id, reservation.id)).returning();
    if (!updatedReservation) fail(500, "reservation_update_failed", "compute credit reservation update failed");

    await insertSecurityAudit({
      ownerUserId: reservation.userId,
      businessId: reservation.businessId,
      recordTable: "compute_credit_reservations",
      recordId: reservation.id,
      action: "update",
      actorUserId: adminUserId,
      changes: { status: { before: reservation.status, after: updatedReservation.status } },
      metadata: {
        operation: "manual_reconciliation_resolution",
        reservationId: reservation.reservationId,
        evidenceReference: input.evidenceReference,
        providerActualAmountMicros: actualAmount,
        billedMicros,
        releasedMicros: releaseMicros,
        ownerAbsorbedUnbilledMicros,
      },
    }, tx);

    return {
      reservation: updatedReservation,
      usageRecord,
      ledgerEntries,
      billedMicros,
      releasedMicros: releaseMicros,
      ownerAbsorbedUnbilledMicros,
      deduplicated: false,
    };
  });
}

export async function runComputeCreditProtectionSweep(options: {
  now?: Date;
  limit?: number;
  providerFactory?: (providerId: string) => ComputeProviderGateway;
} = {}): Promise<{
  expiredReleased: number;
  expiredTerminated: number;
  reconciliationRequired: number;
  providerErrors: number;
}> {
  const now = options.now ?? new Date();
  const limit = options.limit ?? 100;
  const expired = await db.select().from(computeCreditReservationsTable)
    .where(and(eq(computeCreditReservationsTable.status, "active"), lt(computeCreditReservationsTable.expiresAt, now)))
    .orderBy(asc(computeCreditReservationsTable.expiresAt))
    .limit(limit);
  let expiredReleased = 0;
  let expiredTerminated = 0;
  let reconciliationRequired = 0;
  let providerErrors = 0;
  for (const reservation of expired) {
    if (!reservation.computeSessionDbId) {
      const metadata = (reservation.metadata ?? {}) as Record<string, unknown>;
      const started = metadata.executionStatus === "started";
      const finalization = await finalizeComputeOperationReservation({
        userId: reservation.userId,
        reservationId: reservation.reservationId,
        idempotencyKey: `sweep-operation-finalize:${reservation.reservationId}`,
        outcome: started
          ? { kind: "uncertain", reason: "operation reservation expired after provider execution started; billing could not be verified automatically", evidence: { sweep: true, executionReference: metadata.executionReference ?? null } }
          : { kind: "nonbillable_rejected", reason: "operation reservation expired before provider execution started", evidence: { sweep: true } },
      });
      if (finalization.reconciliationRequired) reconciliationRequired += 1;
      else expiredReleased += 1;
      continue;
    }
    const [storedSession] = reservation.computeSessionDbId
      ? await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, reservation.computeSessionDbId)).limit(1)
      : [];
    let session = storedSession;
    const orphanProviderId = session?.providerId ?? reservation.providerId;
    const creationMayHaveStarted = Boolean(session && ["provisioning", "starting", "recovery_required", "reconciling"].includes(session.state));
    if (session && !session.providerComputerId && creationMayHaveStarted && options.providerFactory && orphanProviderId) {
      try {
        const provider = options.providerFactory(orphanProviderId);
        const recovered = await provider.recoverSession({
          intentId: session.sessionId,
          userId: session.userId,
          businessId: session.businessId,
          workspaceId: session.workspaceId,
          missionId: session.missionId == null ? null : String(session.missionId),
          runtimeJobId: session.runtimeJobId,
          profileKey: session.profileKey as never,
          idempotencyKey: session.idempotencyKey,
          maximumAuthorizedCostMicros: String(session.maximumAuthorizedCostMicros),
          shutdownAllowanceMicros: String(session.shutdownAllowanceMicros),
          expiresAt: session.authorizationExpiresAt?.toISOString() ?? now.toISOString(),
        });
        if (recovered.reference.providerComputerId) {
          const [updatedSession] = await db.update(computeSessionsTable).set({
            providerId: orphanProviderId,
            providerComputerId: recovered.reference.providerComputerId,
            providerState: recovered.reference.providerState,
            providerReference: { ...recovered.reference },
            lastProviderObservedAt: new Date(recovered.providerObservedAt),
            updatedAt: now,
          }).where(eq(computeSessionsTable.id, session.id)).returning();
          session = updatedSession ?? { ...session, providerId: orphanProviderId, providerComputerId: recovered.reference.providerComputerId, providerState: recovered.reference.providerState };
          await db.insert(computeSessionEventsTable).values({
            sessionDbId: session.id,
            eventType: "orphaned_provider_computer_detected",
            actor: "system",
            message: "Expiration sweep recovered a provider computer created before its identifier was persisted",
            payload: { reservationId: reservation.reservationId, providerComputerId: recovered.reference.providerComputerId },
          });
        }
      } catch (error) {
        providerErrors += error instanceof ComputeProviderError && error.code === "provider_session_not_found" ? 0 : 1;
        const updated = await markComputeReservationReconciliationRequired({
          userId: reservation.userId,
          sessionDbId: reservation.computeSessionDbId!,
          reason: error instanceof ComputeProviderError && error.code === "provider_session_not_found"
            ? "provider creation may have started, but no recoverable computer or reliable final usage record exists"
            : "orphaned provider computer detection could not verify provider state",
          evidence: { error: error instanceof Error ? error.message : String(error) },
        });
        if (updated) reconciliationRequired += 1;
        continue;
      }
    }
    if (session && !session.providerComputerId && creationMayHaveStarted) {
      const updated = await markComputeReservationReconciliationRequired({
        userId: reservation.userId,
        sessionDbId: reservation.computeSessionDbId!,
        reason: "provider creation may have started, but provider verification is unavailable; paid creation fails closed",
      });
      if (updated) reconciliationRequired += 1;
      continue;
    }
    if (!session?.providerComputerId) {
      const result = await releaseComputeReservation({
        userId: reservation.userId,
        reservationDbId: reservation.id,
        idempotencyKey: `sweep-release:${reservation.reservationId}`,
        reason: "expired reservation released because provider creation never started",
      });
      if (result.releasedMicros >= 0) expiredReleased += 1;
      continue;
    }

    const providerId = session.providerId ?? reservation.providerId;
    if (!options.providerFactory || !providerId) {
      const updated = await markComputeReservationReconciliationRequired({
        userId: reservation.userId,
        sessionDbId: reservation.computeSessionDbId!,
        reason: "reservation expired while provider computer state or usage remained unresolved",
      });
      if (updated) reconciliationRequired += 1;
      continue;
    }

    try {
      const provider = options.providerFactory(providerId);
      if (session.state !== "terminating") {
        await transitionComputeSession(session.id, [session.state], "terminating", {}, "system", "Compute reservation expiration started independent provider termination");
      }
      const report = await provider.terminateComputer({
        providerId,
        providerComputerId: session.providerComputerId,
        providerState: session.providerState ?? "unknown",
        metadata: (session.providerReference ?? {}) as Record<string, unknown>,
      });
      await transitionComputeSession(session.id, "terminating", "terminated", {
        providerState: report.reference.providerState,
        providerReference: { ...report.reference },
        terminatedAt: now,
        lastProviderObservedAt: new Date(report.providerObservedAt),
      }, "system", "Compute reservation expiration completed independent provider termination");
      await recordComputeEvent(session.id, "maximum_execution_duration_enforced", "Compute reservation expiration triggered independent provider termination", { reservationId: reservation.reservationId, providerComputerId: session.providerComputerId }, "system");
      expiredTerminated += 1;
      const reconciliation = await reconcileComputeSessionCredits({
        userId: reservation.userId,
        sessionDbId: session.id,
        provider,
        providerComputerId: session.providerComputerId,
        startedAt: session.createdAt,
        endedAt: now,
      });
      if (reconciliation.status !== "reconciled" && reconciliation.status !== "no_reservation") reconciliationRequired += 1;
    } catch (error) {
      providerErrors += 1;
      const updated = await markComputeReservationReconciliationRequired({
        userId: reservation.userId,
        sessionDbId: reservation.computeSessionDbId!,
        reason: "independent expiration enforcement could not verify provider termination or usage",
        evidence: { error: error instanceof Error ? error.message : String(error) },
      });
      if (updated) reconciliationRequired += 1;
    }
  }
  return { expiredReleased, expiredTerminated, reconciliationRequired, providerErrors };
}


export async function runComputeUsageReconciliationSweep(options: {
  now?: Date;
  limit?: number;
  reservationDbId?: number;
  computeSessionDbId?: number;
  providerFactory: (providerId: string) => ComputeProviderGateway;
}): Promise<{ scanned: number; reconciled: number; stillUnverifiable: number; providerErrors: number; terminationRetries: number; terminationRetryFailures: number }> {
  const limit = options.limit ?? 25;
  const filters = [eq(computeCreditReservationsTable.status, "reconciliation_required")];
  if (options.reservationDbId != null) filters.push(eq(computeCreditReservationsTable.id, options.reservationDbId));
  if (options.computeSessionDbId != null) filters.push(eq(computeCreditReservationsTable.computeSessionDbId, options.computeSessionDbId));
  const rows = await db.select().from(computeCreditReservationsTable)
    .where(and(...filters))
    .orderBy(asc(computeCreditReservationsTable.updatedAt))
    .limit(limit);
  let reconciled = 0;
  let stillUnverifiable = 0;
  let providerErrors = 0;
  let terminationRetries = 0;
  let terminationRetryFailures = 0;
  for (const reservation of rows) {
    if (!reservation.computeSessionDbId) {
      stillUnverifiable += 1;
      continue;
    }
    const [session] = await db.select().from(computeSessionsTable)
      .where(eq(computeSessionsTable.id, reservation.computeSessionDbId))
      .limit(1);
    if (!session?.providerComputerId || !session.providerId) {
      stillUnverifiable += 1;
      continue;
    }
    try {
      const provider = options.providerFactory(session.providerId);
      // A reconciliation-required reservation can represent a worker or provider
      // failure after termination was already attempted. Retry independent
      // termination before usage reconciliation so a live computer cannot keep
      // accruing cost merely because final metering remains unavailable.
      if ((ACTIVE_COMPUTE_STATES as readonly string[]).includes(session.state) || session.state === "terminating") {
        terminationRetries += 1;
        try {
          let working = session;
          if (working.state !== "terminating") {
            working = await transitionComputeSession(working.id, [working.state], "terminating", {}, "system", "Reconciliation sweep retrying independent provider termination");
          }
          const termination = await provider.terminateComputer({
            providerId: session.providerId,
            providerComputerId: session.providerComputerId,
            providerState: session.providerState ?? "unknown",
            metadata: (session.providerReference ?? {}) as Record<string, unknown>,
          });
          await transitionComputeSession(working.id, "terminating", "terminated", {
            providerState: termination.reference.providerState,
            providerReference: { ...termination.reference },
            terminatedAt: options.now ?? new Date(),
            lastProviderObservedAt: new Date(termination.providerObservedAt),
          }, "system", "Reconciliation sweep completed independent provider termination retry");
          await recordComputeEvent(session.id, "termination_retry_completed", "Independent reconciliation sweep retried and verified provider termination", { reservationId: reservation.reservationId }, "system");
        } catch (error) {
          terminationRetryFailures += 1;
          await recordComputeEvent(session.id, "termination_retry_unverified", `Independent termination retry could not be verified: ${error instanceof Error ? error.message.slice(0, 400) : String(error).slice(0, 400)}`, { reservationId: reservation.reservationId }, "system");
        }
      }
      const result = await reconcileComputeSessionCredits({
        userId: reservation.userId,
        sessionDbId: reservation.computeSessionDbId,
        provider,
        providerComputerId: session.providerComputerId,
        startedAt: session.createdAt,
        endedAt: options.now ?? new Date(),
      });
      if (result.status === "reconciled") reconciled += 1;
      else stillUnverifiable += 1;
    } catch {
      providerErrors += 1;
    }
  }
  return { scanned: rows.length, reconciled, stillUnverifiable, providerErrors, terminationRetries, terminationRetryFailures };
}

function purchaseAmountCents(amountMicros: number): number {
  if (amountMicros % COMPUTE_CREDIT_MICROS_PER_CENT !== 0) {
    fail(400, "non_cent_precision", "compute credit purchases must be representable in exact cents");
  }
  return amountMicros / COMPUTE_CREDIT_MICROS_PER_CENT;
}

type ComputeAutoReplenishmentStripe = {
  paymentMethods: {
    list(input: { customer: string; type: "card"; limit: number }): Promise<{ data?: Array<{ id?: string }> }>;
    retrieve?(input: string): Promise<{ id?: string; customer?: string | { id?: string } | null }>;
  };
  paymentIntents: { create(input: Record<string, unknown>, options?: { idempotencyKey?: string }): Promise<{ id?: string; status?: string; amount?: number; metadata?: Record<string, unknown> | null }> };
};

async function verifySelectedReplenishmentPaymentMethod(stripe: ComputeAutoReplenishmentStripe, stripeCustomerId: string, paymentMethodId: string): Promise<boolean> {
  if (stripe.paymentMethods.retrieve) {
    const method = await stripe.paymentMethods.retrieve(paymentMethodId);
    const attachedCustomer = typeof method.customer === "string" ? method.customer : method.customer?.id;
    return method.id === paymentMethodId && attachedCustomer === stripeCustomerId;
  }
  const methods = await stripe.paymentMethods.list({ customer: stripeCustomerId, type: "card", limit: 100 });
  return Boolean(methods.data?.some((method) => method.id === paymentMethodId));
}

function currentMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export async function evaluateComputeAutoReplenishment(userId: number, input: {
  stripe?: ComputeAutoReplenishmentStripe;
  now?: Date;
  allowInactiveTest?: boolean;
}): Promise<{ status: string; purchase?: ComputeCreditPurchase; paymentIntentId?: string | null; reason?: string }> {
  const now = input.now ?? new Date();
  if (process.env.COMPUTE_CREDIT_PURCHASES_ENABLED !== "true" && input.allowInactiveTest !== true) {
    return { status: "inactive", reason: "commercial compute credit purchases are disabled pending external review" };
  }
  if (!input.stripe) return { status: "unavailable", reason: "payment provider unavailable" };

  const prepared = await db.transaction(async (tx) => {
    await lockComputeCreditUser(tx, userId);
    const account = await ensureAccountTx(tx, userId);
    if (!account.autoReplenishEnabled || !account.autoReplenishAuthorizedAt) {
      return { status: "not_authorized" as const };
    }
    if (account.emergencySpendBlocked) {
      return { status: "emergency_blocked" as const, reason: "customer emergency compute spending control blocks automatic replenishment charges" };
    }
    if (await globalComputeEmergencyBlockedTx(tx)) {
      return { status: "global_emergency_blocked" as const, reason: "global emergency compute spending control blocks automatic replenishment charges" };
    }
    if (account.autoReplenishThresholdMicros <= 0 || account.autoReplenishAmountMicros <= 0 || account.autoReplenishMonthlyCapMicros <= 0) {
      return { status: "invalid_configuration" as const };
    }
    if (account.availableMicros >= account.autoReplenishThresholdMicros) {
      return { status: "not_needed" as const };
    }
    const monthStart = currentMonthStart(now);
    const monthlyPurchases = await tx.select().from(computeCreditPurchasesTable)
      .where(and(eq(computeCreditPurchasesTable.userId, userId), gte(computeCreditPurchasesTable.createdAt, monthStart)));
    const automatic = monthlyPurchases.filter((row) => (row.metadata as Record<string, unknown> | null)?.automaticReplenishment === true);
    const unresolved = automatic.find((row) => ["pending", "checkout_created", "payment_pending", "auto_charge_pending"].includes(row.status));
    if (unresolved) {
      return { status: "pending_existing" as const, purchase: unresolved, reason: "an earlier automatic replenishment attempt must be reconciled before another charge is created" };
    }
    const counted = exactMicroSum(automatic
      .filter((row) => !["payment_failed", "checkout_failed", "checkout_expired"].includes(row.status))
      .map((row) => row.amountMicros), "monthly automatic replenishment exposure");
    if (exactMicroSum([counted, account.autoReplenishAmountMicros], "projected automatic replenishment exposure") > account.autoReplenishMonthlyCapMicros) {
      return { status: "monthly_cap_reached" as const, reason: "customer-defined monthly automatic replenishment cap reached" };
    }
    const amountMicros = micros(account.autoReplenishAmountMicros, "automatic replenishment amount");
    if (amountMicros < COMPUTE_MIN_PURCHASE_MICROS || amountMicros > COMPUTE_MAX_PURCHASE_MICROS) {
      return { status: "invalid_configuration" as const, reason: "automatic replenishment amount is outside permitted purchase bounds" };
    }
    if (!account.autoReplenishStripeCustomerId || !account.autoReplenishPaymentMethodId) {
      return { status: "explicit_payment_method_missing" as const, reason: "automatic replenishment requires an explicitly selected Stripe customer payment method" };
    }
    const idempotencyKey = `auto-replenish:${userId}:${now.toISOString().slice(0, 10)}`;
    const [existing] = await tx.select().from(computeCreditPurchasesTable)
      .where(and(eq(computeCreditPurchasesTable.userId, userId), eq(computeCreditPurchasesTable.idempotencyKey, idempotencyKey)))
      .limit(1);
    if (existing) return { status: "deduplicated" as const, purchase: existing, paymentIntentId: existing.stripePaymentIntentId };
    const purchaseId = id("ccp");
    const [purchase] = await tx.insert(computeCreditPurchasesTable).values({
      purchaseId,
      userId,
      amountMicros,
      currency: "usd",
      status: "auto_charge_pending",
      stripeCustomerId: account.autoReplenishStripeCustomerId,
      idempotencyKey,
      metadata: {
        zeroMarkup: true,
        automaticReplenishment: true,
        explicitlyAuthorizedAt: account.autoReplenishAuthorizedAt.toISOString(),
        customerMonthlyCapMicros: account.autoReplenishMonthlyCapMicros,
      },
    }).returning();
    return { status: "prepared" as const, purchase: purchase!, stripeCustomerId: account.autoReplenishStripeCustomerId, paymentMethodId: account.autoReplenishPaymentMethodId };
  });

  if (prepared.status !== "prepared") return prepared;
  if (!("stripeCustomerId" in prepared) || !prepared.stripeCustomerId) return { status: "missing_payment_method" };
  const purchase = prepared.purchase!;
  const cents = purchaseAmountCents(purchase.amountMicros);

  const paymentMethodId = "paymentMethodId" in prepared ? prepared.paymentMethodId : null;
  let paymentMethodVerified = false;
  if (paymentMethodId) {
    try {
      paymentMethodVerified = await verifySelectedReplenishmentPaymentMethod(input.stripe, prepared.stripeCustomerId, paymentMethodId);
    } catch {
      paymentMethodVerified = false;
    }
  }
  if (!paymentMethodId || !paymentMethodVerified) {
    const [updated] = await db.update(computeCreditPurchasesTable).set({ status: "payment_failed", failureReason: "explicitly selected payment method was unavailable, detached, or not verified as belonging to the Stripe customer; no credits issued", updatedAt: new Date() }).where(eq(computeCreditPurchasesTable.id, purchase.id)).returning();
    await notifyComputeCreditUser(userId, "compute_auto_replenishment_failed", "Automatic compute credit replenishment failed", "The explicitly selected payment method could not be verified. No compute credits were issued.", { purchaseId: purchase.purchaseId });
    return { status: "payment_method_unverified", purchase: updated, reason: "explicitly selected payment method was unavailable or no longer attached to the customer" };
  }

  let paymentIntent: { id?: string; status?: string; amount?: number; metadata?: Record<string, unknown> | null };
  try {
    paymentIntent = await input.stripe.paymentIntents.create({
      amount: cents,
      currency: "usd",
      customer: prepared.stripeCustomerId,
      payment_method: paymentMethodId,
      off_session: true,
      confirm: true,
      metadata: {
        kind: "compute_credit_purchase",
        purchaseId: purchase.purchaseId,
        userId: String(userId),
        amountMicros: String(purchase.amountMicros),
        automaticReplenishment: "true",
      },
    }, { idempotencyKey: purchase.idempotencyKey });
  } catch (error) {
    const [updated] = await db.update(computeCreditPurchasesTable).set({ status: "payment_failed", failureReason: "off-session automatic replenishment payment failed", updatedAt: new Date() }).where(eq(computeCreditPurchasesTable.id, purchase.id)).returning();
    await notifyComputeCreditUser(userId, "compute_auto_replenishment_failed", "Automatic compute credit replenishment failed", "The explicitly authorized off-session payment failed. No compute credits were issued.", { purchaseId: purchase.purchaseId, error: error instanceof Error ? error.message.slice(0, 180) : "payment provider error" });
    return { status: "payment_failed", purchase: updated, reason: "off-session automatic replenishment payment failed" };
  }

  const paymentIntentId = paymentIntent.id ?? null;
  if (!paymentIntentId || paymentIntent.amount !== cents) {
    const [updated] = await db.update(computeCreditPurchasesTable).set({ status: "payment_review_required", stripePaymentIntentId: paymentIntentId, failureReason: "automatic replenishment payment amount or identifier could not be verified; no credits issued", updatedAt: new Date() }).where(eq(computeCreditPurchasesTable.id, purchase.id)).returning();
    return { status: "payment_review_required", purchase: updated, paymentIntentId, reason: "payment amount or identifier could not be verified" };
  }
  if (paymentIntent.status === "succeeded") {
    const issued = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.id, purchase.id)).limit(1).for("update");
      if (!current) fail(404, "purchase_not_found", "compute credit purchase not found");
      const result = await issueComputePurchaseTx(tx, current, { eventId: `auto-payment-intent:${paymentIntentId}`, paymentIntentId });
      return result.purchase;
    });
    await notifyComputeCreditUser(userId, "compute_auto_replenishment_succeeded", "Automatic compute credit replenishment completed", `${dollars(purchase.amountMicros)} of prepaid compute credits was issued after verified payment confirmation.`, { purchaseId: purchase.purchaseId, paymentIntentId });
    return { status: "issued", purchase: issued, paymentIntentId };
  }
  const pending = paymentIntent.status === "processing";
  const [updated] = await db.update(computeCreditPurchasesTable).set({
    status: pending ? "payment_pending" : "payment_failed",
    stripePaymentIntentId: paymentIntentId,
    failureReason: pending ? null : `automatic replenishment payment ended in provider status ${paymentIntent.status ?? "unknown"}; no credits issued`,
    updatedAt: new Date(),
  }).where(eq(computeCreditPurchasesTable.id, purchase.id)).returning();
  if (!pending) {
    await notifyComputeCreditUser(userId, "compute_auto_replenishment_failed", "Automatic compute credit replenishment failed", "The explicitly authorized payment could not be completed off-session. No compute credits were issued.", { purchaseId: purchase.purchaseId, paymentIntentId, providerStatus: paymentIntent.status ?? "unknown" });
  }
  return { status: pending ? "payment_pending" : "payment_failed", purchase: updated, paymentIntentId };
}


export async function runComputeAutoReplenishmentSweep(input: {
  now?: Date;
  limit?: number;
  stripeFactory: () => Promise<ComputeAutoReplenishmentStripe> | ComputeAutoReplenishmentStripe;
}): Promise<{ scanned: number; issued: number; skipped: number; failures: number; inactive: boolean }> {
  const now = input.now ?? new Date();
  if (process.env.COMPUTE_CREDIT_PURCHASES_ENABLED !== "true") {
    return { scanned: 0, issued: 0, skipped: 0, failures: 0, inactive: true };
  }
  const accounts = await db.select().from(computeCreditAccountsTable)
    .where(and(eq(computeCreditAccountsTable.autoReplenishEnabled, true), sql`${computeCreditAccountsTable.autoReplenishAuthorizedAt} is not null`))
    .orderBy(asc(computeCreditAccountsTable.updatedAt))
    .limit(input.limit ?? 50);
  let stripe: ComputeAutoReplenishmentStripe | null = null;
  let issued = 0;
  let skipped = 0;
  let failures = 0;
  for (const account of accounts) {
    try {
      stripe ??= await input.stripeFactory();
      const result = await evaluateComputeAutoReplenishment(account.userId, { stripe, now });
      if (result.status === "issued") issued += 1;
      else skipped += 1;
    } catch {
      failures += 1;
    }
  }
  return { scanned: accounts.length, issued, skipped, failures, inactive: false };
}

export async function processComputePaymentIntentSucceededTx(tx: Tx, event: { id?: string; type?: string }, paymentIntent: {
  id?: string;
  amount?: number;
  currency?: string;
  metadata?: Record<string, unknown> | null;
}): Promise<{ handled: boolean; reason?: string }> {
  const purchaseId = typeof paymentIntent.metadata?.purchaseId === "string" ? paymentIntent.metadata.purchaseId : null;
  if (!purchaseId && !paymentIntent.id) return { handled: false };
  const purchase = await purchaseBySessionOrPaymentTx(tx, { purchaseId, paymentIntentId: paymentIntent.id ?? null });
  if (!purchase) return { handled: false };
  await paymentEventTx(tx, event, paymentIntent.id, paymentIntent);
  if (purchase.issuedMicros >= purchase.amountMicros) {
    return {
      handled: true,
      reason: paymentIntent.id && purchase.stripePaymentIntentId && purchase.stripePaymentIntentId !== paymentIntent.id
        ? "compute credits already issued; conflicting payment intent linkage ignored"
        : "compute credits already issued",
    };
  }
  const metadataKind = paymentIntent.metadata?.kind;
  const metadataPurchaseId = typeof paymentIntent.metadata?.purchaseId === "string" ? paymentIntent.metadata.purchaseId : null;
  const metadataUserId = Number(paymentIntent.metadata?.userId);
  const verifiedComputeMetadata = metadataKind === "compute_credit_purchase" && metadataPurchaseId === purchase.purchaseId && metadataUserId === purchase.userId;
  const alreadyLinked = Boolean(paymentIntent.id && purchase.stripePaymentIntentId === paymentIntent.id);
  if (!verifiedComputeMetadata && !alreadyLinked) {
    await tx.update(computeCreditPurchasesTable).set({
      status: "payment_review_required",
      failureReason: "payment intent metadata did not verify as belonging to this compute purchase; no credits issued",
      updatedAt: new Date(),
    }).where(eq(computeCreditPurchasesTable.id, purchase.id));
    return { handled: true, reason: "payment intent ownership metadata mismatch" };
  }
  if (purchase.stripePaymentIntentId && paymentIntent.id && purchase.stripePaymentIntentId !== paymentIntent.id) {
    await tx.update(computeCreditPurchasesTable).set({
      status: "payment_review_required",
      failureReason: "payment intent identifier conflicted with the compute purchase payment linkage; no credits issued",
      updatedAt: new Date(),
    }).where(eq(computeCreditPurchasesTable.id, purchase.id));
    return { handled: true, reason: "payment intent identifier conflict" };
  }
  const cents = purchaseAmountCents(purchase.amountMicros);
  const automaticReplenishment = paymentIntent.metadata?.automaticReplenishment === "true" || Boolean((purchase.metadata as Record<string, unknown> | null)?.automaticReplenishment);
  if (paymentIntent.currency !== "usd") {
    await tx.update(computeCreditPurchasesTable).set({ status: "payment_review_required", failureReason: "verified payment currency did not match the compute purchase exactly; no credits issued", stripePaymentIntentId: paymentIntent.id ?? purchase.stripePaymentIntentId, updatedAt: new Date() }).where(eq(computeCreditPurchasesTable.id, purchase.id));
    return { handled: true, reason: "payment currency mismatch" };
  }
  if (paymentIntent.amount !== cents) {
    if (!automaticReplenishment) {
      return { handled: true, reason: "checkout payment intent gross amount requires checkout-session tax verification; no credits issued from the payment intent alone" };
    }
    await tx.update(computeCreditPurchasesTable).set({ status: "payment_review_required", failureReason: "verified payment amount did not match the compute purchase exactly; no credits issued", stripePaymentIntentId: paymentIntent.id ?? purchase.stripePaymentIntentId, updatedAt: new Date() }).where(eq(computeCreditPurchasesTable.id, purchase.id));
    return { handled: true, reason: "payment amount mismatch" };
  }
  await issueComputePurchaseTx(tx, purchase, { eventId: event.id, paymentIntentId: paymentIntent.id ?? null });
  return { handled: true };
}

export async function processComputePaymentIntentFailureTx(tx: Tx, event: { id?: string; type?: string }, paymentIntent: {
  id?: string;
  last_payment_error?: { message?: string } | null;
  metadata?: Record<string, unknown> | null;
}): Promise<{ handled: boolean }> {
  const purchaseId = typeof paymentIntent.metadata?.purchaseId === "string" ? paymentIntent.metadata.purchaseId : null;
  if (!purchaseId && !paymentIntent.id) return { handled: false };
  const purchase = await purchaseBySessionOrPaymentTx(tx, { purchaseId, paymentIntentId: paymentIntent.id ?? null });
  if (!purchase) return { handled: false };
  await paymentEventTx(tx, event, paymentIntent.id, paymentIntent);
  const metadataKind = paymentIntent.metadata?.kind;
  const metadataPurchaseId = typeof paymentIntent.metadata?.purchaseId === "string" ? paymentIntent.metadata.purchaseId : null;
  const metadataUserId = Number(paymentIntent.metadata?.userId);
  const verifiedComputeMetadata = metadataKind === "compute_credit_purchase" && metadataPurchaseId === purchase.purchaseId && metadataUserId === purchase.userId;
  const alreadyLinked = Boolean(paymentIntent.id && purchase.stripePaymentIntentId === paymentIntent.id);
  if (!verifiedComputeMetadata && !alreadyLinked) return { handled: true };
  if (purchase.issuedMicros >= purchase.amountMicros) return { handled: true };
  if (purchase.stripePaymentIntentId && paymentIntent.id && purchase.stripePaymentIntentId !== paymentIntent.id) return { handled: true };
  await tx.update(computeCreditPurchasesTable).set({
    status: "payment_failed",
    stripePaymentIntentId: paymentIntent.id ?? purchase.stripePaymentIntentId,
    failureReason: paymentIntent.last_payment_error?.message ?? "payment failed; no compute credits issued",
    updatedAt: new Date(),
  }).where(eq(computeCreditPurchasesTable.id, purchase.id));
  await notifyComputeCreditUser(purchase.userId, "compute_payment_failed", "Compute credit payment failed", "The payment failed before verified confirmation. No compute credits were issued.", { purchaseId: purchase.purchaseId, paymentIntentId: paymentIntent.id ?? null });
  return { handled: true };
}

export async function createComputeCreditCheckout(userId: number, input: {
  amountMicros: number;
  idempotencyKey: string;
  successUrl: string;
  cancelUrl: string;
  customerEmail?: string | null;
  allowInactiveTest?: boolean;
  stripe?: {
    checkout: { sessions: { create(input: Record<string, unknown>, options?: { idempotencyKey?: string }): Promise<{ id: string; url?: string | null; customer?: string | { id?: string } | null }> } };
    customers?: { create(input: Record<string, unknown>): Promise<{ id: string }> };
  };
}): Promise<{ purchase: ComputeCreditPurchase; checkoutSessionId?: string; checkoutUrl?: string | null; deduplicated: boolean }> {
  const amount = micros(input.amountMicros, "purchase amount");
  if (amount < COMPUTE_MIN_PURCHASE_MICROS || amount > COMPUTE_MAX_PURCHASE_MICROS) {
    fail(400, "purchase_amount_out_of_range", `compute credit purchases must be between ${dollars(COMPUTE_MIN_PURCHASE_MICROS)} and ${dollars(COMPUTE_MAX_PURCHASE_MICROS)}`);
  }
  const cents = purchaseAmountCents(amount);
  if (process.env.COMPUTE_CREDIT_PURCHASES_ENABLED !== "true" && input.allowInactiveTest !== true) {
    fail(503, "commercial_review_required", "compute credit purchases are inactive pending legal, accounting, payment-provider, and owner commercial review");
  }

  const purchaseId = id("ccp");
  const created = await db.transaction(async (tx) => {
    await lockComputeCreditUser(tx, userId);
    await ensureAccountTx(tx, userId);
    const [existing] = await tx.select().from(computeCreditPurchasesTable)
      .where(and(eq(computeCreditPurchasesTable.userId, userId), eq(computeCreditPurchasesTable.idempotencyKey, input.idempotencyKey)))
      .limit(1);
    if (existing) {
      if (existing.amountMicros !== amount) fail(409, "idempotency_conflict", "compute credit purchase idempotency key was already used with a different amount");
      return { purchase: existing, deduplicated: true, stripeCustomerId: existing.stripeCustomerId };
    }
    const [paymentSource] = await tx.select({ stripeCustomerId: computeCreditPurchasesTable.stripeCustomerId }).from(computeCreditPurchasesTable)
      .where(and(eq(computeCreditPurchasesTable.userId, userId), sql`${computeCreditPurchasesTable.stripeCustomerId} is not null`))
      .orderBy(desc(computeCreditPurchasesTable.createdAt))
      .limit(1);
    const [purchase] = await tx.insert(computeCreditPurchasesTable).values({
      purchaseId,
      userId,
      amountMicros: amount,
      currency: "usd",
      status: "pending",
      idempotencyKey: input.idempotencyKey,
      metadata: { zeroMarkup: true, denomination: "1 credit = 1 USD prepaid compute purchasing power" },
    }).returning();
    if (!purchase) fail(500, "purchase_insert_failed", "compute credit purchase insert failed");
    return { purchase, deduplicated: false, stripeCustomerId: paymentSource?.stripeCustomerId ?? null };
  });
  if (created.deduplicated) {
    return { purchase: created.purchase, checkoutSessionId: created.purchase.stripeCheckoutSessionId ?? undefined, checkoutUrl: null, deduplicated: true };
  }
  if (!input.stripe) return { purchase: created.purchase, deduplicated: false };

  let stripeCustomerId = "stripeCustomerId" in created ? created.stripeCustomerId ?? null : null;
  if (!stripeCustomerId && input.customerEmail && input.stripe.customers?.create) {
    try {
      const customer = await input.stripe.customers.create({
        email: input.customerEmail,
        metadata: { userId: String(userId), kind: "compute_credit_customer" },
      });
      stripeCustomerId = customer.id;
    } catch {
      stripeCustomerId = null;
    }
  }
  let session: { id: string; url?: string | null; customer?: string | { id?: string } | null };
  try {
    session = await input.stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      ...(stripeCustomerId
        ? { customer: stripeCustomerId }
        : { customer_email: input.customerEmail ?? undefined, customer_creation: "always" }),
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: cents,
          product_data: {
            name: "Starks Global Group prepaid compute credits",
            description: `${dollars(amount)} of zero-markup prepaid computing purchasing power`,
          },
        },
      }],
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      metadata: {
        kind: "compute_credit_purchase",
        purchaseId,
        userId: String(userId),
        amountMicros: String(amount),
        zeroMarkup: "true",
      },
      payment_intent_data: {
        setup_future_usage: "off_session",
        metadata: {
          kind: "compute_credit_purchase",
          purchaseId,
          userId: String(userId),
          amountMicros: String(amount),
        },
      },
    }, { idempotencyKey: input.idempotencyKey });
  } catch (error) {
    await db.update(computeCreditPurchasesTable).set({
      status: "checkout_failed",
      failureReason: "stripe checkout session creation failed before payment",
      updatedAt: new Date(),
    }).where(eq(computeCreditPurchasesTable.id, created.purchase.id));
    throw new ComputeCreditError(502, "stripe_checkout_creation_failed", `secure compute credit checkout could not be created: ${error instanceof Error ? error.message.slice(0, 180) : "unknown payment provider error"}`);
  }

  stripeCustomerId = typeof session.customer === "string" ? session.customer : session.customer?.id ?? stripeCustomerId;
  const updated = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.id, created.purchase.id)).limit(1).for("update");
    if (!current) fail(404, "purchase_not_found", "compute credit purchase not found");
    const financiallyTerminal = ["issued", "partially_refunded", "refunded", "disputed", "charged_back", "payment_review_required"].includes(current.status);
    const [row] = await tx.update(computeCreditPurchasesTable).set({
      stripeCheckoutSessionId: session.id,
      stripeCustomerId,
      status: financiallyTerminal ? current.status : "checkout_created",
      updatedAt: new Date(),
    }).where(eq(computeCreditPurchasesTable.id, created.purchase.id)).returning();
    return row ?? current;
  });
  return { purchase: updated, checkoutSessionId: session.id, checkoutUrl: session.url ?? null, deduplicated: false };
}

async function paymentEventTx(tx: Tx, event: { id?: string; type?: string }, objectId: string | undefined, payload: unknown): Promise<void> {
  if (!event.id) return;
  await tx.insert(computeCreditPaymentEventsTable).values({
    stripeEventId: String(event.id),
    eventType: String(event.type ?? "unknown"),
    stripeObjectId: objectId ?? null,
    payloadHash: createHash("sha256").update(JSON.stringify(payload ?? {})).digest("hex"),
    status: "processed",
    processedAt: new Date(),
  }).onConflictDoNothing();
}

async function purchaseBySessionOrPaymentTx(tx: Tx, input: {
  purchaseId?: string | null;
  checkoutSessionId?: string | null;
  paymentIntentId?: string | null;
}): Promise<ComputeCreditPurchase | null> {
  if (input.purchaseId) {
    const [row] = await tx.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.purchaseId, input.purchaseId)).limit(1).for("update");
    if (row) return row;
  }
  if (input.checkoutSessionId) {
    const [row] = await tx.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.stripeCheckoutSessionId, input.checkoutSessionId)).limit(1).for("update");
    if (row) return row;
  }
  if (input.paymentIntentId) {
    const [row] = await tx.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.stripePaymentIntentId, input.paymentIntentId)).limit(1).for("update");
    if (row) return row;
  }
  return null;
}

async function issueComputePurchaseTx(tx: Tx, purchase: ComputeCreditPurchase, input: {
  eventId?: string;
  checkoutSessionId?: string | null;
  paymentIntentId?: string | null;
}): Promise<{ purchase: ComputeCreditPurchase; ledgerEntry: ComputeCreditLedgerEntry | null; deduplicated: boolean }> {
  if (purchase.issuedMicros >= purchase.amountMicros) {
    return { purchase, ledgerEntry: null, deduplicated: true };
  }
  if (["verification_discrepancy", "payment_review_required"].includes(purchase.status)) {
    return { purchase, ledgerEntry: null, deduplicated: true };
  }
  const ledger = await appendLedgerTx(tx, {
    userId: purchase.userId,
    entryType: "purchase_issue",
    amountMicros: purchase.amountMicros,
    availableDeltaMicros: purchase.amountMicros,
    reservedDeltaMicros: 0,
    consumedDeltaMicros: 0,
    idempotencyKey: `purchase-issue:${purchase.purchaseId}`,
    referenceType: "compute_credit_purchase",
    referenceId: purchase.purchaseId,
    stripeEventId: input.eventId ?? null,
    stripeCheckoutSessionId: input.checkoutSessionId ?? null,
    stripePaymentIntentId: input.paymentIntentId ?? null,
    actorType: "stripe",
    reason: "verified zero-markup compute credit purchase issued",
    lifetimePurchasedDeltaMicros: purchase.amountMicros,
    allowNegativeAvailable: true,
  });
  const statusAfterIssuance = purchase.status === "charged_back" || purchase.status === "refunded" || purchase.status === "partially_refunded"
    ? purchase.status
    : "issued";
  const [updated] = await tx.update(computeCreditPurchasesTable).set({
    issuedMicros: purchase.amountMicros,
    status: statusAfterIssuance,
    stripeCheckoutSessionId: input.checkoutSessionId ?? purchase.stripeCheckoutSessionId,
    stripePaymentIntentId: input.paymentIntentId ?? purchase.stripePaymentIntentId,
    paidAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(computeCreditPurchasesTable.id, purchase.id)).returning();
  await tx.insert(notificationsTable).values({
    userId: purchase.userId,
    title: "Compute credits added",
    message: `${dollars(purchase.amountMicros)} of zero-markup prepaid compute credits was added after verified payment confirmation.`,
    notificationType: "success",
    linkUrl: "/compute/credits",
    dedupeKey: `compute_credit_receipt_${purchase.purchaseId}`,
    metadata: { purchaseId: purchase.purchaseId, amountMicros: purchase.amountMicros, currency: "usd", zeroMarkup: true },
  });
  return { purchase: updated!, ledgerEntry: ledger.entry, deduplicated: ledger.deduplicated };
}

export async function processComputeCheckoutSessionTx(tx: Tx, event: { id?: string; type?: string }, session: {
  id: string;
  amount_total?: number | null;
  amount_subtotal?: number | null;
  currency?: string | null;
  payment_status?: string | null;
  status?: string | null;
  payment_intent?: string | { id?: string } | null;
  total_details?: { amount_tax?: number | null } | null;
  metadata?: Record<string, unknown> | null;
}): Promise<{ handled: boolean; purchase?: ComputeCreditPurchase; reason?: string }> {
  const metadata = session.metadata ?? {};
  if (metadata.kind !== "compute_credit_purchase") return { handled: false };
  await paymentEventTx(tx, event, session.id, session);
  const purchase = await purchaseBySessionOrPaymentTx(tx, {
    purchaseId: typeof metadata.purchaseId === "string" ? metadata.purchaseId : null,
    checkoutSessionId: session.id,
  });
  if (!purchase) return { handled: true, reason: "compute credit purchase not found; no credits issued" };
  if (purchase.stripeCheckoutSessionId && purchase.stripeCheckoutSessionId !== session.id) {
    await tx.update(computeCreditPurchasesTable).set({ status: "verification_discrepancy", failureReason: "stripe checkout session identifier did not match the compute purchase exactly", updatedAt: new Date() }).where(eq(computeCreditPurchasesTable.id, purchase.id));
    return { handled: true, purchase, reason: "stripe checkout session identifier mismatch; no credits issued" };
  }
  if (Number(metadata.userId) !== purchase.userId) {
    await tx.update(computeCreditPurchasesTable).set({ status: "verification_discrepancy", failureReason: "stripe metadata user mismatch", updatedAt: new Date() }).where(eq(computeCreditPurchasesTable.id, purchase.id));
    return { handled: true, purchase, reason: "stripe metadata user mismatch; no credits issued" };
  }
  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null;
  if (purchase.stripePaymentIntentId && paymentIntentId && purchase.stripePaymentIntentId !== paymentIntentId) {
    await tx.update(computeCreditPurchasesTable).set({ status: "verification_discrepancy", failureReason: "stripe payment intent identifier did not match the compute purchase exactly", updatedAt: new Date() }).where(eq(computeCreditPurchasesTable.id, purchase.id));
    return { handled: true, purchase, reason: "stripe payment intent identifier mismatch; no credits issued" };
  }
  const taxCents = session.total_details?.amount_tax ?? 0;
  const creditBasisCents = session.amount_total == null ? -1 : session.amount_total - taxCents;
  const amountMicros = creditBasisCents < 0 ? -1 : computeMicrosFromCents(creditBasisCents);
  if (session.currency !== "usd" || amountMicros !== purchase.amountMicros) {
    await tx.update(computeCreditPurchasesTable).set({ status: "verification_discrepancy", failureReason: "stripe amount or currency mismatch", stripePaymentIntentId: paymentIntentId, updatedAt: new Date() }).where(eq(computeCreditPurchasesTable.id, purchase.id));
    return { handled: true, purchase, reason: "stripe amount or currency mismatch; no credits issued" };
  }
  const taxMicros = session.total_details?.amount_tax == null ? null : computeMicrosFromCents(session.total_details.amount_tax);
  if (session.payment_status !== "paid") {
    const [updated] = await tx.update(computeCreditPurchasesTable).set({ status: "payment_pending", stripePaymentIntentId: paymentIntentId, taxMicros, updatedAt: new Date() }).where(eq(computeCreditPurchasesTable.id, purchase.id)).returning();
    return { handled: true, purchase: updated, reason: "payment is not verified as paid; no credits issued" };
  }
  const [prepared] = await tx.update(computeCreditPurchasesTable).set({ stripePaymentIntentId: paymentIntentId, taxMicros, updatedAt: new Date() }).where(eq(computeCreditPurchasesTable.id, purchase.id)).returning();
  const issued = await issueComputePurchaseTx(tx, prepared ?? purchase, { eventId: event.id, checkoutSessionId: session.id, paymentIntentId });
  return { handled: true, purchase: issued.purchase };
}

export async function processComputeCheckoutFailureTx(tx: Tx, event: { id?: string; type?: string }, session: {
  id: string;
  metadata?: Record<string, unknown> | null;
  payment_intent?: string | { id?: string } | null;
}): Promise<{ handled: boolean }> {
  const metadata = session.metadata ?? {};
  if (metadata.kind !== "compute_credit_purchase") return { handled: false };
  await paymentEventTx(tx, event, session.id, session);
  const purchase = await purchaseBySessionOrPaymentTx(tx, {
    purchaseId: typeof metadata.purchaseId === "string" ? metadata.purchaseId : null,
    checkoutSessionId: session.id,
  });
  if (!purchase) return { handled: true };
  if (purchase.issuedMicros >= purchase.amountMicros) return { handled: true };
  if (purchase.stripeCheckoutSessionId && purchase.stripeCheckoutSessionId !== session.id) return { handled: true };
  if (Number(metadata.userId) !== purchase.userId) return { handled: true };
  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null;
  if (purchase.stripePaymentIntentId && paymentIntentId && purchase.stripePaymentIntentId !== paymentIntentId) return { handled: true };
  const status = event.type === "checkout.session.expired" ? "expired" : "failed";
  await tx.update(computeCreditPurchasesTable).set({
    status,
    stripePaymentIntentId: paymentIntentId ?? purchase.stripePaymentIntentId,
    failureReason: status === "expired" ? "stripe checkout expired before verified payment" : "stripe asynchronous payment failed",
    updatedAt: new Date(),
  }).where(eq(computeCreditPurchasesTable.id, purchase.id));
  return { handled: true };
}

async function syncPurchaseDebitTx(tx: Tx, purchase: ComputeCreditPurchase, input: {
  eventId?: string;
  entryType: string;
  reason: string;
  chargeId?: string | null;
  lifetimeRefundedDeltaMicros?: number;
  lifetimeDisputedDeltaMicros?: number;
  recordEvenWithoutDelta?: boolean;
}): Promise<{ purchase: ComputeCreditPurchase; debitDeltaMicros: number; ledgerEntry: ComputeCreditLedgerEntry | null }> {
  const target = Math.min(purchase.amountMicros, purchase.heldMicros + purchase.reversedMicros);
  const delta = target - purchase.debitedMicros;
  let ledgerEntry: ComputeCreditLedgerEntry | null = null;
  if (delta !== 0 || input.recordEvenWithoutDelta) {
    const movement = Math.abs(delta);
    const ledger = await appendLedgerTx(tx, {
      userId: purchase.userId,
      entryType: input.entryType,
      amountMicros: movement,
      availableDeltaMicros: -delta,
      reservedDeltaMicros: 0,
      consumedDeltaMicros: 0,
      idempotencyKey: `${input.entryType}:${purchase.purchaseId}:${input.eventId ?? input.reason}`,
      referenceType: "compute_credit_purchase",
      referenceId: purchase.purchaseId,
      stripeEventId: input.eventId ?? null,
      stripeCheckoutSessionId: purchase.stripeCheckoutSessionId,
      stripePaymentIntentId: purchase.stripePaymentIntentId,
      actorType: "stripe",
      reason: input.reason,
      allowNegativeAvailable: true,
      lifetimeRefundedDeltaMicros: input.lifetimeRefundedDeltaMicros ?? 0,
      lifetimeDisputedDeltaMicros: input.lifetimeDisputedDeltaMicros ?? 0,
      recordEvenWithoutDelta: input.recordEvenWithoutDelta,
      metadata: { targetDebitMicros: target, previousDebitMicros: purchase.debitedMicros, chargeId: input.chargeId ?? null, zeroMarkup: true },
    });
    ledgerEntry = ledger.entry;
  }
  const status = purchase.reversedMicros >= purchase.amountMicros
    ? input.entryType.includes("chargeback") ? "charged_back" : "refunded"
    : purchase.heldMicros > 0
      ? "disputed"
      : purchase.reversedMicros > 0
        ? "partially_refunded"
        : purchase.issuedMicros > 0
          ? "issued"
          : purchase.status;
  const [updated] = await tx.update(computeCreditPurchasesTable).set({
    debitedMicros: target,
    status,
    updatedAt: new Date(),
  }).where(eq(computeCreditPurchasesTable.id, purchase.id)).returning();
  return { purchase: updated!, debitDeltaMicros: delta, ledgerEntry };
}


export async function prepareComputeChargeEvidence(charge: {
  payment_intent?: string | null;
  balance_transaction?: string | { id?: string } | null;
  customer?: string | { id?: string } | null;
  amount?: number;
}, stripe: {
  checkout: { sessions: { list(input: { payment_intent: string; limit: number }): Promise<{ data?: Array<{ id?: string; metadata?: Record<string, unknown> | null }> }> } };
  balanceTransactions?: { retrieve(id: string): Promise<{ fee?: number | null }> };
}, options: { includeProcessorFee?: boolean } = {}): Promise<{
  purchaseId: string | null;
  checkoutSessionId: string | null;
  processorFeeMicros: number | null;
  checkoutSession: { id?: string | null; metadata?: Record<string, unknown> | null } | null;
} | null> {
  const paymentIntentId = charge.payment_intent ? String(charge.payment_intent) : null;
  if (!paymentIntentId) return null;
  const [localPurchase] = await db.select({ purchaseId: computeCreditPurchasesTable.purchaseId, userId: computeCreditPurchasesTable.userId }).from(computeCreditPurchasesTable)
    .where(eq(computeCreditPurchasesTable.stripePaymentIntentId, paymentIntentId))
    .limit(1);
  let purchaseId: string | null = null;
  let checkoutSessionId: string | null = null;
  let checkoutSession: { id?: string | null; metadata?: Record<string, unknown> | null } | null = null;
  if (localPurchase) {
    purchaseId = localPurchase.purchaseId;
    checkoutSession = {
      id: null,
      metadata: {
        kind: "compute_credit_purchase",
        purchaseId: localPurchase.purchaseId,
        userId: String(localPurchase.userId),
      },
    };
  } else {
    // Keep every Stripe API call outside the webhook database transaction while
    // preserving linkage for the valid out-of-order charge-before-checkout case.
    // Do not invoke Stripe for unrelated subscription/commerce charges: a valid
    // out-of-order compute charge must already have a same-customer pending
    // compute purchase awaiting payment linkage.
    const stripeCustomerId = typeof charge.customer === "string" ? charge.customer : charge.customer?.id ?? null;
    const amountMicros = typeof charge.amount === "number" && Number.isSafeInteger(charge.amount) && charge.amount <= Math.floor(Number.MAX_SAFE_INTEGER / 10_000)
      ? charge.amount * 10_000
      : null;
    if (!stripeCustomerId || !amountMicros) return null;
    const [pendingPurchase] = await db.select({ id: computeCreditPurchasesTable.id }).from(computeCreditPurchasesTable)
      .where(and(
        eq(computeCreditPurchasesTable.amountMicros, amountMicros),
        eq(computeCreditPurchasesTable.stripeCustomerId, stripeCustomerId),
        inArray(computeCreditPurchasesTable.status, ["checkout_created", "payment_pending"]),
      ))
      .limit(1);
    if (!pendingPurchase) return null;
    const sessions = await stripe.checkout.sessions.list({ payment_intent: paymentIntentId, limit: 1 });
    const session = sessions?.data?.[0];
    if (session?.metadata?.kind !== "compute_credit_purchase") return null;
    purchaseId = typeof session.metadata.purchaseId === "string" ? session.metadata.purchaseId : null;
    checkoutSessionId = session.id ?? null;
    checkoutSession = session;
  }
  let processorFeeMicros: number | null = null;
  const balanceTransactionId = typeof charge.balance_transaction === "string" ? charge.balance_transaction : charge.balance_transaction?.id ?? null;
  if (options?.includeProcessorFee !== false && balanceTransactionId && stripe.balanceTransactions?.retrieve) {
    try {
      const balanceTransaction = await stripe.balanceTransactions.retrieve(balanceTransactionId);
      processorFeeMicros = typeof balanceTransaction.fee === "number" && Number.isFinite(balanceTransaction.fee)
        ? computeMicrosFromCents(balanceTransaction.fee)
        : null;
    } catch {
      processorFeeMicros = null;
    }
  }
  return { purchaseId, checkoutSessionId, processorFeeMicros, checkoutSession };
}

export async function processComputeChargeSucceededTx(tx: Tx, event: { id?: string; type?: string }, charge: {
  id?: string;
  payment_intent?: string | null;
  receipt_url?: string | null;
}, prefetchedEvidence?: { purchaseId: string | null; checkoutSessionId: string | null; processorFeeMicros: number | null } | null): Promise<{ handled: boolean }> {
  const paymentIntentId = charge.payment_intent ? String(charge.payment_intent) : null;
  if (!paymentIntentId) return { handled: false };
  const purchase = await purchaseBySessionOrPaymentTx(tx, {
    purchaseId: prefetchedEvidence?.purchaseId ?? null,
    checkoutSessionId: prefetchedEvidence?.checkoutSessionId ?? null,
    paymentIntentId,
  });
  if (!purchase) return { handled: prefetchedEvidence != null };
  await paymentEventTx(tx, event, charge.id, charge);
  if (purchase.stripePaymentIntentId && purchase.stripePaymentIntentId !== paymentIntentId) {
    if (purchase.issuedMicros < purchase.amountMicros) {
      await tx.update(computeCreditPurchasesTable).set({ status: "payment_review_required", failureReason: "charge payment intent conflicted with the compute purchase payment linkage", updatedAt: new Date() }).where(eq(computeCreditPurchasesTable.id, purchase.id));
    }
    return { handled: true };
  }
  await tx.update(computeCreditPurchasesTable).set({
    stripePaymentIntentId: paymentIntentId,
    receiptUrl: charge.receipt_url ?? purchase.receiptUrl,
    processorFeeMicros: prefetchedEvidence?.processorFeeMicros ?? purchase.processorFeeMicros,
    updatedAt: new Date(),
  }).where(eq(computeCreditPurchasesTable.id, purchase.id));
  return { handled: true };
}

export async function reverseComputePurchaseChargeTx(tx: Tx, input: {
  charge: { id?: string; amount?: number; amount_refunded?: number; payment_intent?: string | null };
  session?: { id?: string; metadata?: Record<string, unknown> | null } | null;
  eventId?: string;
  why: "refund" | "chargeback";
  reversalAmountCents?: number;
}): Promise<{ handled: boolean; detail?: string }> {
  const metadata = input.session?.metadata ?? {};
  const paymentIntentId = input.charge.payment_intent ? String(input.charge.payment_intent) : null;
  const purchase = await purchaseBySessionOrPaymentTx(tx, {
    purchaseId: typeof metadata.purchaseId === "string" ? metadata.purchaseId : null,
    checkoutSessionId: input.session?.id ?? null,
    paymentIntentId,
  });
  const linkedComputePurchase = Boolean(paymentIntentId && purchase?.stripePaymentIntentId === paymentIntentId);
  if (metadata.kind !== "compute_credit_purchase" && !linkedComputePurchase) return { handled: false };
  await paymentEventTx(tx, { id: input.eventId, type: input.why === "refund" ? "charge.refunded" : "charge.dispute.closed" }, input.charge.id, input.charge);
  if (!purchase) return { handled: true, detail: "compute credit purchase not found; no ledger reversal applied" };
  if (purchase.stripePaymentIntentId && paymentIntentId && purchase.stripePaymentIntentId !== paymentIntentId) {
    if (purchase.issuedMicros < purchase.amountMicros) {
      await tx.update(computeCreditPurchasesTable).set({ status: "payment_review_required", failureReason: "reversal payment intent conflicted with the compute purchase payment linkage", updatedAt: new Date() }).where(eq(computeCreditPurchasesTable.id, purchase.id));
    }
    return { handled: true, detail: "reversal payment intent conflicted with the compute purchase payment linkage; no ledger reversal applied" };
  }
  const amountMicros = input.why === "refund"
    ? computeMicrosFromCents(input.charge.amount_refunded ?? input.charge.amount ?? 0)
    : computeMicrosFromCents(input.reversalAmountCents ?? input.charge.amount ?? 0);
  if (input.why === "refund" && (purchase.taxMicros ?? 0) > 0) {
    const grossChargeMicros = computeMicrosFromCents(input.charge.amount ?? 0);
    const fullGrossRefund = grossChargeMicros > 0 && amountMicros >= grossChargeMicros;
    if (!fullGrossRefund && amountMicros > purchase.reversedMicros) {
      await tx.update(computeCreditPurchasesTable).set({
        status: "payment_review_required",
        failureReason: "partial Stripe refund includes tax evidence that cannot be exactly allocated to the prepaid compute credit basis; manual accounting review required",
        stripePaymentIntentId: paymentIntentId ?? purchase.stripePaymentIntentId,
        updatedAt: new Date(),
      }).where(eq(computeCreditPurchasesTable.id, purchase.id));
      return { handled: true, detail: "partial taxed refund requires manual accounting review; no imprecise credit reversal was written" };
    }
  }
  const reversalTarget = Math.min(purchase.amountMicros, Math.max(purchase.reversedMicros, amountMicros));
  const reversalIncrease = Math.max(0, reversalTarget - purchase.reversedMicros);
  const [locked] = await tx.update(computeCreditPurchasesTable).set({
    reversedMicros: reversalTarget,
    heldMicros: input.why === "chargeback" ? 0 : purchase.heldMicros,
    stripePaymentIntentId: paymentIntentId ?? purchase.stripePaymentIntentId,
    updatedAt: new Date(),
  }).where(eq(computeCreditPurchasesTable.id, purchase.id)).returning();
  const synced = await syncPurchaseDebitTx(tx, locked!, {
    eventId: input.eventId,
    entryType: input.why === "refund" ? "refund_reversal" : "chargeback_reversal",
    reason: input.why === "refund" ? "verified Stripe refund reversed prepaid compute credits" : "verified Stripe chargeback reversed prepaid compute credits",
    chargeId: input.charge.id ?? null,
    lifetimeRefundedDeltaMicros: input.why === "refund" ? reversalIncrease : 0,
    recordEvenWithoutDelta: true,
  });
  return {
    handled: true,
    detail: `${input.why === "refund" ? "refund" : "chargeback"} reversed ${dollars(Math.max(0, synced.debitDeltaMicros))} of compute credits${purchase.heldMicros ? " (open dispute hold already debited part of this amount)" : ""}`,
  };
}

export async function applyComputeDisputeTx(tx: Tx, input: {
  dispute: { id?: string; amount?: number; status?: string; charge?: unknown };
  charge: { id?: string; payment_intent?: string | null };
  session?: { id?: string; metadata?: Record<string, unknown> | null } | null;
  eventId?: string;
  opened: boolean;
}): Promise<{ handled: boolean }> {
  const metadata = input.session?.metadata ?? {};
  const paymentIntentId = input.charge.payment_intent ? String(input.charge.payment_intent) : null;
  const purchase = await purchaseBySessionOrPaymentTx(tx, {
    purchaseId: typeof metadata.purchaseId === "string" ? metadata.purchaseId : null,
    checkoutSessionId: input.session?.id ?? null,
    paymentIntentId,
  });
  const linkedComputePurchase = Boolean(paymentIntentId && purchase?.stripePaymentIntentId === paymentIntentId);
  if (metadata.kind !== "compute_credit_purchase" && !linkedComputePurchase) return { handled: false };
  await paymentEventTx(tx, { id: input.eventId, type: input.opened ? "charge.dispute.created" : "charge.dispute.closed" }, input.charge.id, input.dispute);
  if (!purchase) return { handled: true };
  if (purchase.stripePaymentIntentId && paymentIntentId && purchase.stripePaymentIntentId !== paymentIntentId) {
    if (purchase.issuedMicros < purchase.amountMicros) {
      await tx.update(computeCreditPurchasesTable).set({ status: "payment_review_required", failureReason: "dispute payment intent conflicted with the compute purchase payment linkage", updatedAt: new Date() }).where(eq(computeCreditPurchasesTable.id, purchase.id));
    }
    return { handled: true };
  }
  const disputedMicros = Math.min(purchase.amountMicros, computeMicrosFromCents(input.dispute.amount ?? 0));
  if (input.opened) {
    const increase = Math.max(0, disputedMicros - purchase.heldMicros);
    const [locked] = await tx.update(computeCreditPurchasesTable).set({
      heldMicros: Math.max(purchase.heldMicros, disputedMicros),
      stripePaymentIntentId: input.charge.payment_intent ? String(input.charge.payment_intent) : purchase.stripePaymentIntentId,
      updatedAt: new Date(),
    }).where(eq(computeCreditPurchasesTable.id, purchase.id)).returning();
    await syncPurchaseDebitTx(tx, locked!, {
      eventId: input.eventId,
      entryType: "dispute_hold",
      reason: "open Stripe dispute temporarily debited compute credits",
      chargeId: input.charge.id ?? null,
      lifetimeDisputedDeltaMicros: increase,
      recordEvenWithoutDelta: true,
    });
    return { handled: true };
  }

  const won = input.dispute.status === "won" || input.dispute.status === "warning_closed";
  const lost = input.dispute.status === "lost";
  const patch: Partial<typeof computeCreditPurchasesTable.$inferInsert> = {
    heldMicros: 0,
    stripePaymentIntentId: input.charge.payment_intent ? String(input.charge.payment_intent) : purchase.stripePaymentIntentId,
    updatedAt: new Date(),
  };
  if (lost) patch.reversedMicros = Math.max(purchase.reversedMicros, disputedMicros);
  const [locked] = await tx.update(computeCreditPurchasesTable).set(patch).where(eq(computeCreditPurchasesTable.id, purchase.id)).returning();
  await syncPurchaseDebitTx(tx, locked!, {
    eventId: input.eventId,
    entryType: won ? "dispute_release" : lost ? "chargeback_reversal" : "dispute_closed",
    reason: won ? "won Stripe dispute released temporarily debited compute credits" : lost ? "lost Stripe dispute made the compute credit reversal permanent" : "Stripe dispute closed without a credit movement",
    chargeId: input.charge.id ?? null,
    recordEvenWithoutDelta: true,
  });
  return { handled: true };
}


export async function computePurchaseLinkedToPaymentIntentTx(tx: Tx, paymentIntentId?: string | null): Promise<boolean> {
  if (!paymentIntentId) return false;
  const [row] = await tx.select({ id: computeCreditPurchasesTable.id })
    .from(computeCreditPurchasesTable)
    .where(eq(computeCreditPurchasesTable.stripePaymentIntentId, String(paymentIntentId)))
    .limit(1);
  return Boolean(row);
}

export async function computePurchaseExistsForPaymentRefTx(tx: Tx, paymentIntentId?: string | null, amountMicros?: number, stripeCustomerId?: string | null): Promise<boolean> {
  if (paymentIntentId) {
    const [row] = await tx.select({ id: computeCreditPurchasesTable.id })
      .from(computeCreditPurchasesTable)
      .where(eq(computeCreditPurchasesTable.stripePaymentIntentId, String(paymentIntentId)))
      .limit(1);
    if (row) return true;
  }
  if (!amountMicros || !stripeCustomerId) return false;
  const [candidate] = await tx.select({ id: computeCreditPurchasesTable.id })
    .from(computeCreditPurchasesTable)
    .where(and(
      eq(computeCreditPurchasesTable.amountMicros, amountMicros),
      eq(computeCreditPurchasesTable.stripeCustomerId, stripeCustomerId),
      inArray(computeCreditPurchasesTable.status, ["checkout_created", "payment_pending"]),
    ))
    .limit(1);
  return Boolean(candidate);
}


export async function recordComputeCreditCorrection(input: {
  userId: number;
  correctionOfEntryId: string;
  amountMicros: number;
  direction: "credit" | "debit";
  reason: string;
  idempotencyKey: string;
  actorUserId: number;
}): Promise<{ entry: ComputeCreditLedgerEntry; deduplicated: boolean }> {
  const amount = micros(input.amountMicros, "correction amount");
  if (!amount) fail(400, "invalid_correction_amount", "correction amount must be positive");
  if (!input.reason.trim()) fail(400, "correction_reason_required", "corrections require an explicit reason");
  return db.transaction(async (tx) => {
    await lockComputeCreditUser(tx, input.userId);
    const [original] = await tx.select().from(computeCreditLedgerEntriesTable)
      .where(and(eq(computeCreditLedgerEntriesTable.userId, input.userId), eq(computeCreditLedgerEntriesTable.entryId, input.correctionOfEntryId)))
      .limit(1);
    if (!original) fail(404, "ledger_entry_not_found", "ledger entry to correct was not found");
    const signed = input.direction === "credit" ? amount : -amount;
    const result = await appendLedgerTx(tx, {
      userId: input.userId,
      businessId: original.businessId,
      computeSessionDbId: original.computeSessionDbId,
      reservationDbId: original.reservationDbId,
      entryType: "adjustment_correction",
      amountMicros: amount,
      availableDeltaMicros: signed,
      reservedDeltaMicros: 0,
      consumedDeltaMicros: 0,
      idempotencyKey: input.idempotencyKey,
      referenceType: "compute_credit_ledger_correction",
      referenceId: original.entryId,
      actorType: "admin",
      actorUserId: input.actorUserId,
      reason: input.reason,
      correctionOfEntryId: original.entryId,
      metadata: { correctionDirection: input.direction, originalEntryType: original.entryType, reviewRequired: true },
    });
    return { entry: result.entry, deduplicated: result.deduplicated };
  });
}

export async function listComputeCreditLedger(userId: number, limit = 100): Promise<ComputeCreditLedgerEntry[]> {
  return db.select().from(computeCreditLedgerEntriesTable)
    .where(eq(computeCreditLedgerEntriesTable.userId, userId))
    .orderBy(desc(computeCreditLedgerEntriesTable.createdAt))
    .limit(Math.min(500, Math.max(1, limit)));
}

export async function listComputeCreditPurchases(userId: number, limit = 100): Promise<ComputeCreditPurchase[]> {
  return db.select().from(computeCreditPurchasesTable)
    .where(eq(computeCreditPurchasesTable.userId, userId))
    .orderBy(desc(computeCreditPurchasesTable.createdAt))
    .limit(Math.min(500, Math.max(1, limit)));
}

export async function getComputeCreditReceipt(userId: number, purchaseId: string): Promise<{
  purchase: ComputeCreditPurchase;
  ledgerEntries: ComputeCreditLedgerEntry[];
} | null> {
  const [purchase] = await db.select().from(computeCreditPurchasesTable)
    .where(and(eq(computeCreditPurchasesTable.userId, userId), eq(computeCreditPurchasesTable.purchaseId, purchaseId)))
    .limit(1);
  if (!purchase) return null;
  const ledgerEntries = await db.select().from(computeCreditLedgerEntriesTable)
    .where(and(eq(computeCreditLedgerEntriesTable.userId, userId), eq(computeCreditLedgerEntriesTable.referenceId, purchaseId)))
    .orderBy(asc(computeCreditLedgerEntriesTable.createdAt));
  return { purchase, ledgerEntries };
}

export async function computeCreditOwnerReport(executor: DbExecutor = db): Promise<{
  generatedAt: string;
  totals: Record<string, number>;
  separation: Record<string, string>;
}> {
  const exactSqlNumber = (value: unknown, label: string): number => {
    let exact: bigint;
    try {
      exact = BigInt(String(value ?? 0));
    } catch {
      throw new Error(`${label} was not an exact integer`);
    }
    if (exact > BigInt(Number.MAX_SAFE_INTEGER) || exact < BigInt(-Number.MAX_SAFE_INTEGER)) throw new Error(`${label} exceeded exact integer range`);
    return Number(exact);
  };
  const [accounts] = await executor.select({
    availableMicros: sql<unknown>`coalesce(sum(${computeCreditAccountsTable.availableMicros}), 0)::text`,
    reservedMicros: sql<unknown>`coalesce(sum(${computeCreditAccountsTable.reservedMicros}), 0)::text`,
    consumedMicros: sql<unknown>`coalesce(sum(${computeCreditAccountsTable.consumedMicros}), 0)::text`,
    lifetimePurchasedMicros: sql<unknown>`coalesce(sum(${computeCreditAccountsTable.lifetimePurchasedMicros}), 0)::text`,
    lifetimeRefundedMicros: sql<unknown>`coalesce(sum(${computeCreditAccountsTable.lifetimeRefundedMicros}), 0)::text`,
    lifetimeDisputedMicros: sql<unknown>`coalesce(sum(${computeCreditAccountsTable.lifetimeDisputedMicros}), 0)::text`,
    negativeAvailableLiabilityMicros: sql<unknown>`coalesce(sum(greatest(-${computeCreditAccountsTable.availableMicros}, 0)), 0)::text`,
  }).from(computeCreditAccountsTable);
  const [paymentCosts] = await executor.select({
    processorFeeMicros: sql<unknown>`coalesce(sum(${computeCreditPurchasesTable.processorFeeMicros}), 0)::text`,
    taxMicros: sql<unknown>`coalesce(sum(${computeCreditPurchasesTable.taxMicros}), 0)::text`,
  }).from(computeCreditPurchasesTable);
  const [reconciliation] = await executor.select({
    unreconciledReservationCount: sql<unknown>`count(*)::text`,
    unreconciledReservationExposureMicros: sql<unknown>`coalesce(sum(greatest(${computeCreditReservationsTable.amountMicros} - ${computeCreditReservationsTable.consumedMicros} - ${computeCreditReservationsTable.releasedMicros}, 0)), 0)::text`,
  }).from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.status, "reconciliation_required"));
  const totals = {
    availableMicros: exactSqlNumber(accounts?.availableMicros, "available compute credit total"),
    reservedMicros: exactSqlNumber(accounts?.reservedMicros, "reserved compute credit total"),
    consumedMicros: exactSqlNumber(accounts?.consumedMicros, "consumed compute credit total"),
    lifetimePurchasedMicros: exactSqlNumber(accounts?.lifetimePurchasedMicros, "lifetime purchased compute credit total"),
    lifetimeRefundedMicros: exactSqlNumber(accounts?.lifetimeRefundedMicros, "lifetime refunded compute credit total"),
    lifetimeDisputedMicros: exactSqlNumber(accounts?.lifetimeDisputedMicros, "lifetime disputed compute credit total"),
  };
  const residualExposure = {
    negativeAvailableLiabilityMicros: exactSqlNumber(accounts?.negativeAvailableLiabilityMicros, "negative compute clawback liability total"),
    activeReservationExposureMicros: totals.reservedMicros,
    unreconciledReservationCount: exactSqlNumber(reconciliation?.unreconciledReservationCount, "unreconciled compute reservation count"),
    unreconciledReservationExposureMicros: exactSqlNumber(reconciliation?.unreconciledReservationExposureMicros, "unreconciled compute reservation exposure"),
  };
  return {
    generatedAt: new Date().toISOString(),
    totals: {
      ...totals,
      processorFeeMicros: exactSqlNumber(paymentCosts?.processorFeeMicros, "processor fee total"),
      taxMicros: exactSqlNumber(paymentCosts?.taxMicros, "payment tax total"),
      ...residualExposure,
    },
    separation: {
      subscriptionRevenue: "separate_existing_subscription_accounting",
      aiCredits: "separate_integer_ai_credit_ledger_not_reused",
      advertisingBudgets: "not_commingled",
      businessOperatingCapital: "not_commingled",
      businessAcquisitionFunds: "not_commingled",
      marketplaceProceeds: "not_commingled",
      customerBusinessRevenue: "not_commingled",
      omegaOperatingFunds: "not_commingled",
      sggCompanyFunds: "provider_costs_payable_by_company_not_customer_credit_assets",
    },
  };
}
