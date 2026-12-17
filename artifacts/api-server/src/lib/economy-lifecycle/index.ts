import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import {
  db,
  businessesTable,
  economyEvents,
  economyGrowthExperiments,
  economyLedgerEntries,
  economyMeasureEvents,
  economyReconciliations,
  economyReservations,
  economyWallets,
} from "@workspace/db";
import { userOwnsBusiness } from "../tenant-access";

class ServiceException extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function fail(status: number, message: string): never {
  throw new ServiceException(status, message);
}

function serviceError(error: unknown): { error: string; status: number } | null {
  if (error instanceof ServiceException) return { error: error.message, status: error.status };
  return null;
}

function hasUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const row = error as { code?: unknown; cause?: unknown };
  if (row.code === "23505") return true;
  return hasUniqueViolation(row.cause);
}

async function capture<T>(work: () => Promise<T>): Promise<T | { error: string; status: number }> {
  try {
    return await work();
  } catch (error) {
    const known = serviceError(error);
    if (known) return known;
    if (hasUniqueViolation(error)) return { error: "The operation conflicts with an existing record; retry with the same idempotency key or use a different key", status: 409 };
    return Promise.reject(error);
  }
}

function publicId(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

function stableNormalized(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => stableNormalized(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stableNormalized(item)]));
  }
  return value;
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(stableNormalized(value))).digest("hex");
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function numberValue(value: unknown): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

const MAX_STORED_CENTS = 2_000_000_000;

function integerCents(value: unknown, label: string, minimum = 0): number {
  const parsed = numberValue(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > MAX_STORED_CENTS) fail(400, `${label} must be an exact integer cent amount`);
  return parsed;
}

function assertStoredTotal(value: number, label: string): void {
  if (!Number.isInteger(value) || value < -MAX_STORED_CENTS || value > MAX_STORED_CENTS) fail(409, `${label} would exceed the supported exact-cent storage range`);
}

function normalizeCurrency(value: string): string {
  const currency = value.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) fail(400, "currency must be a three-letter ISO-style code");
  return currency;
}

function percent(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 10000) / 100;
}

function wholePercent(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 100);
}

async function requireBusinessAccess(userId: number, businessId: number): Promise<void> {
  if (!(await userOwnsBusiness(userId, businessId))) fail(403, "Business not found or not owned by caller");
}

async function recordEvent(tx: any, input: {
  userId: number;
  businessId: number;
  walletDbId?: number | null;
  entityType: string;
  entityDbId?: number | null;
  eventType: string;
  payload?: Record<string, unknown>;
}) {
  await tx.insert(economyEvents).values({
    userId: input.userId,
    businessId: input.businessId,
    walletDbId: input.walletDbId ?? null,
    entityType: input.entityType,
    entityDbId: input.entityDbId ?? null,
    eventType: input.eventType,
    payload: input.payload ?? {},
  });
}

const ENTRY_CATEGORIES = new Set([
  "receipt",
  "refund",
  "fee",
  "expense",
  "acquisition_spend",
  "ai_cost",
  "infrastructure_cost",
  "sustainability_cost",
  "liability",
  "liability_payment",
  "cash_adjustment",
  "simulated_allocation",
  "reversal",
]);

const COST_CATEGORIES = new Set([
  "fee",
  "expense",
  "acquisition_spend",
  "ai_cost",
  "infrastructure_cost",
  "sustainability_cost",
  "liability",
  "simulated_allocation",
]);

const MEASURE_EVENT_TYPES = new Set(["click", "conversion", "customer_acquired", "customer_retained"]);

function assertEntryCategory(category: string): void {
  if (!ENTRY_CATEGORIES.has(category)) fail(400, `Unsupported economy ledger category ${category}`);
}

function assertEntryImpacts(category: string, amountCents: number, cashImpactCents: number, liabilityImpactCents: number): void {
  if (category === "receipt") {
    if (cashImpactCents !== amountCents || liabilityImpactCents !== 0) fail(400, "receipt entries must increase cash by exactly amountCents and must not change liabilities");
    return;
  }
  if (category === "refund") {
    if (cashImpactCents !== -amountCents || liabilityImpactCents !== 0) fail(400, "refund entries must reduce cash by exactly amountCents and must not change liabilities");
    return;
  }
  if (category === "liability") {
    if (cashImpactCents !== 0 || liabilityImpactCents !== amountCents) fail(400, "liability entries must increase liabilities by exactly amountCents without changing cash");
    return;
  }
  if (category === "liability_payment") {
    if (cashImpactCents !== -amountCents || liabilityImpactCents !== -amountCents) fail(400, "liability_payment entries must reduce cash and liabilities by exactly amountCents");
    return;
  }
  if (category === "cash_adjustment" || category === "reversal") {
    if (cashImpactCents === 0 && liabilityImpactCents === 0) fail(400, `${category} entries must have a non-zero cash or liability impact`);
    return;
  }
  if (cashImpactCents !== -amountCents || liabilityImpactCents !== 0) fail(400, `${category} entries must reduce cash by exactly amountCents and must not change liabilities`);
}

async function getWalletForUpdate(tx: any, userId: number, walletId: string) {
  const rows = await tx.select().from(economyWallets)
    .where(and(eq(economyWallets.walletId, walletId), eq(economyWallets.userId, userId)))
    .for("update");
  return rows[0] ?? null;
}

async function getReservationForUpdate(tx: any, userId: number, reservationId: string) {
  const rows = await tx.select().from(economyReservations)
    .where(and(eq(economyReservations.reservationId, reservationId), eq(economyReservations.userId, userId)))
    .for("update");
  return rows[0] ?? null;
}

export async function createEconomyWallet(userId: number, input: {
  businessId: number;
  name: string;
  currency: string;
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
}) {
  await requireBusinessAccess(userId, input.businessId);
  const currency = normalizeCurrency(input.currency);
  const requestFingerprint = fingerprint({ businessId: input.businessId, name: input.name, currency, metadata: input.metadata ?? {} });
  return capture(async () => db.transaction(async (tx) => {
    const existingRows = await tx.select().from(economyWallets)
      .where(and(eq(economyWallets.businessId, input.businessId), eq(economyWallets.idempotencyKey, input.idempotencyKey)));
    const existing = existingRows[0];
    if (existing) {
      if (objectValue(existing.metadata).requestFingerprint !== requestFingerprint) fail(409, "Economy wallet idempotency key was already used with different parameters");
      return { duplicate: true, wallet: existing };
    }
    const inserted = await tx.insert(economyWallets).values({
      walletId: publicId("ewal"),
      userId,
      businessId: input.businessId,
      name: input.name,
      currency,
      idempotencyKey: input.idempotencyKey,
      metadata: { ...(input.metadata ?? {}), requestFingerprint, simulationOnly: true },
    }).onConflictDoNothing().returning();
    if (!inserted[0]) {
      const conflictRows = await tx.select().from(economyWallets)
        .where(and(eq(economyWallets.businessId, input.businessId), eq(economyWallets.idempotencyKey, input.idempotencyKey)));
      const conflict = conflictRows[0];
      if (!conflict) fail(409, "Economy wallet conflicts with an existing record");
      if (objectValue(conflict.metadata).requestFingerprint !== requestFingerprint) fail(409, "Economy wallet idempotency key was already used with different parameters");
      return { duplicate: true, wallet: conflict };
    }
    await recordEvent(tx, {
      userId,
      businessId: input.businessId,
      walletDbId: inserted[0]!.id,
      entityType: "wallet",
      entityDbId: inserted[0]!.id,
      eventType: "economy_wallet_created",
      payload: { currency, simulationOnly: true },
    });
    return { wallet: inserted[0] };
  }));
}

export async function recordEconomyLedgerEntry(userId: number, input: {
  businessId: number;
  walletId?: string;
  category: string;
  amountCents: number;
  cashImpactCents: number;
  liabilityImpactCents?: number;
  currency: string;
  attribution?: Record<string, unknown>;
  occurredAt?: Date;
  metadata?: Record<string, unknown>;
  idempotencyKey: string;
}) {
  await requireBusinessAccess(userId, input.businessId);
  assertEntryCategory(input.category);
  const amountCents = integerCents(input.amountCents, "amountCents", 1);
  const cashImpactCents = integerCents(input.cashImpactCents, "cashImpactCents", -MAX_STORED_CENTS);
  const liabilityImpactCents = integerCents(input.liabilityImpactCents ?? 0, "liabilityImpactCents", -MAX_STORED_CENTS);
  assertEntryImpacts(input.category, amountCents, cashImpactCents, liabilityImpactCents);
  const currency = normalizeCurrency(input.currency);
  const occurredAt = input.occurredAt ?? new Date();
  const requestFingerprint = fingerprint({
    businessId: input.businessId,
    walletId: input.walletId ?? null,
    category: input.category,
    amountCents,
    cashImpactCents,
    liabilityImpactCents,
    currency,
    attribution: input.attribution ?? {},
    occurredAt: input.occurredAt ? input.occurredAt.toISOString() : null,
    metadata: input.metadata ?? {},
  });
  return capture(async () => db.transaction(async (tx) => {
    const existingRows = await tx.select().from(economyLedgerEntries)
      .where(and(eq(economyLedgerEntries.businessId, input.businessId), eq(economyLedgerEntries.idempotencyKey, input.idempotencyKey)));
    const existing = existingRows[0];
    if (existing) {
      if (objectValue(existing.metadata).requestFingerprint !== requestFingerprint) fail(409, "Economy ledger idempotency key was already used with different parameters");
      return { duplicate: true, entry: existing };
    }
    let wallet: any = null;
    if (input.walletId) {
      wallet = await getWalletForUpdate(tx, userId, input.walletId);
      if (!wallet || wallet.businessId !== input.businessId) fail(404, "Economy wallet not found for this business");
      if (wallet.status !== "active") fail(409, "Economy wallet is not active");
      if (wallet.currency !== currency) fail(409, "Ledger entry currency does not match wallet currency");
      const nextCash = wallet.cashCents + cashImpactCents;
      const nextLiabilities = wallet.liabilityCents + liabilityImpactCents;
      assertStoredTotal(nextCash, "Wallet cash");
      assertStoredTotal(nextLiabilities, "Wallet liabilities");
      if (nextCash < 0) fail(409, "Ledger entry would make wallet cash negative");
      if (nextCash < wallet.reservedCents) fail(409, "Ledger entry would make wallet cash lower than active reservations");
      if (nextLiabilities < 0) fail(409, "Ledger entry would make wallet liabilities negative");
    }
    const inserted = await tx.insert(economyLedgerEntries).values({
      entryId: publicId("eent"),
      userId,
      businessId: input.businessId,
      walletDbId: wallet?.id ?? null,
      category: input.category,
      amountCents,
      cashImpactCents,
      liabilityImpactCents,
      currency,
      attribution: input.attribution ?? {},
      occurredAt,
      idempotencyKey: input.idempotencyKey,
      metadata: { ...(input.metadata ?? {}), requestFingerprint },
    }).onConflictDoNothing().returning();
    if (!inserted[0]) {
      const conflictRows = await tx.select().from(economyLedgerEntries)
        .where(and(eq(economyLedgerEntries.businessId, input.businessId), eq(economyLedgerEntries.idempotencyKey, input.idempotencyKey)));
      const conflict = conflictRows[0];
      if (!conflict) fail(409, "Economy ledger entry conflicts with an existing record");
      if (objectValue(conflict.metadata).requestFingerprint !== requestFingerprint) fail(409, "Economy ledger idempotency key was already used with different parameters");
      return { duplicate: true, entry: conflict };
    }
    if (wallet) {
      await tx.update(economyWallets).set({
        cashCents: wallet.cashCents + cashImpactCents,
        liabilityCents: wallet.liabilityCents + liabilityImpactCents,
        updatedAt: new Date(),
      }).where(eq(economyWallets.id, wallet.id));
    }
    await recordEvent(tx, {
      userId,
      businessId: input.businessId,
      walletDbId: wallet?.id ?? null,
      entityType: "ledger_entry",
      entityDbId: inserted[0]!.id,
      eventType: "economy_ledger_entry_recorded",
      payload: { category: input.category, amountCents, cashImpactCents, liabilityImpactCents, currency },
    });
    return { entry: inserted[0], wallet: wallet ? { ...wallet, cashCents: wallet.cashCents + cashImpactCents, liabilityCents: wallet.liabilityCents + liabilityImpactCents } : null };
  }));
}

export async function recordEconomyMeasureEvent(userId: number, input: {
  businessId: number;
  eventType: string;
  quantity: number;
  currency: string;
  attribution?: Record<string, unknown>;
  occurredAt?: Date;
  metadata?: Record<string, unknown>;
  idempotencyKey: string;
}) {
  await requireBusinessAccess(userId, input.businessId);
  if (!MEASURE_EVENT_TYPES.has(input.eventType)) fail(400, "Unsupported economy measurement event type");
  const quantity = integerCents(input.quantity, "quantity", 1);
  const occurredAt = input.occurredAt ?? new Date();
  const currency = normalizeCurrency(input.currency);
  const requestFingerprint = fingerprint({ businessId: input.businessId, eventType: input.eventType, quantity, currency, attribution: input.attribution ?? {}, occurredAt: input.occurredAt ? input.occurredAt.toISOString() : null, metadata: input.metadata ?? {} });
  return capture(async () => db.transaction(async (tx) => {
    const existingRows = await tx.select().from(economyMeasureEvents)
      .where(and(eq(economyMeasureEvents.businessId, input.businessId), eq(economyMeasureEvents.idempotencyKey, input.idempotencyKey)));
    const existing = existingRows[0];
    if (existing) {
      if (objectValue(existing.metadata).requestFingerprint !== requestFingerprint) fail(409, "Economy measure idempotency key was already used with different parameters");
      return { duplicate: true, measureEvent: existing };
    }
    const inserted = await tx.insert(economyMeasureEvents).values({
      eventId: publicId("emea"),
      userId,
      businessId: input.businessId,
      eventType: input.eventType,
      quantity,
      currency,
      attribution: input.attribution ?? {},
      occurredAt,
      idempotencyKey: input.idempotencyKey,
      metadata: { ...(input.metadata ?? {}), requestFingerprint },
    }).onConflictDoNothing().returning();
    if (!inserted[0]) {
      const conflictRows = await tx.select().from(economyMeasureEvents)
        .where(and(eq(economyMeasureEvents.businessId, input.businessId), eq(economyMeasureEvents.idempotencyKey, input.idempotencyKey)));
      const conflict = conflictRows[0];
      if (!conflict) fail(409, "Economy measure event conflicts with an existing record");
      if (objectValue(conflict.metadata).requestFingerprint !== requestFingerprint) fail(409, "Economy measure idempotency key was already used with different parameters");
      return { duplicate: true, measureEvent: conflict };
    }
    await recordEvent(tx, {
      userId,
      businessId: input.businessId,
      entityType: "measure_event",
      entityDbId: inserted[0]!.id,
      eventType: "economy_measure_event_recorded",
      payload: { measureType: input.eventType, quantity },
    });
    return { measureEvent: inserted[0] };
  }));
}

type EconomyReservationInput = {
  walletId: string;
  amountCents: number;
  purpose: string;
  metadata?: Record<string, unknown>;
  idempotencyKey: string;
};

async function createEconomyReservationTx(tx: any, userId: number, input: EconomyReservationInput) {
  const amountCents = integerCents(input.amountCents, "amountCents", 1);
  const requestFingerprint = fingerprint({ walletId: input.walletId, amountCents, purpose: input.purpose, metadata: input.metadata ?? {} });
  const wallet = await getWalletForUpdate(tx, userId, input.walletId);
  if (!wallet) fail(404, "Economy wallet not found");
  await requireBusinessAccess(userId, wallet.businessId);
  if (wallet.status !== "active") fail(409, "Economy wallet is not active");
  const existingRows = await tx.select().from(economyReservations)
    .where(and(eq(economyReservations.businessId, wallet.businessId), eq(economyReservations.idempotencyKey, input.idempotencyKey)));
  const existing = existingRows[0];
  if (existing) {
    if (objectValue(existing.metadata).requestFingerprint !== requestFingerprint) fail(409, "Economy reservation idempotency key was already used with different parameters");
    return { duplicate: true, reservation: existing, wallet };
  }
  const availableCents = wallet.cashCents - wallet.reservedCents;
  if (amountCents > availableCents) fail(409, `Insufficient simulated wallet funds: requested ${amountCents} cents, available ${availableCents} cents`);
  assertStoredTotal(wallet.reservedCents + amountCents, "Wallet reserved cash");
  const inserted = await tx.insert(economyReservations).values({
    reservationId: publicId("eres"),
    userId,
    businessId: wallet.businessId,
    walletDbId: wallet.id,
    amountCents,
    currency: wallet.currency,
    purpose: input.purpose,
    idempotencyKey: input.idempotencyKey,
    metadata: { ...(input.metadata ?? {}), requestFingerprint, simulationOnly: true },
  }).onConflictDoNothing().returning();
  if (!inserted[0]) {
    const conflictRows = await tx.select().from(economyReservations)
      .where(and(eq(economyReservations.businessId, wallet.businessId), eq(economyReservations.idempotencyKey, input.idempotencyKey)));
    const conflict = conflictRows[0];
    if (!conflict) fail(409, "Economy reservation conflicts with an existing record");
    if (objectValue(conflict.metadata).requestFingerprint !== requestFingerprint) fail(409, "Economy reservation idempotency key was already used with different parameters");
    return { duplicate: true, reservation: conflict, wallet };
  }
  const updated = await tx.update(economyWallets).set({ reservedCents: wallet.reservedCents + amountCents, updatedAt: new Date() })
    .where(eq(economyWallets.id, wallet.id)).returning();
  await recordEvent(tx, {
    userId,
    businessId: wallet.businessId,
    walletDbId: wallet.id,
    entityType: "reservation",
    entityDbId: inserted[0]!.id,
    eventType: "economy_reservation_created",
    payload: { amountCents, currency: wallet.currency, purpose: input.purpose, simulationOnly: true },
  });
  return { reservation: inserted[0], wallet: updated[0], simulationOnly: true, liveTransferDispatched: false };
}

export async function createEconomyReservation(userId: number, input: EconomyReservationInput) {
  return capture(async () => db.transaction(async (tx) => createEconomyReservationTx(tx, userId, input)));
}

function actionMap(reservation: any): Record<string, unknown> {
  return objectValue(objectValue(reservation.metadata).actions);
}

function actionReplay(reservation: any, action: string, requestFingerprint: string): { duplicate: true; reservation: any; actionState: Record<string, unknown> } | null {
  const existing = objectValue(actionMap(reservation)[action]);
  if (!Object.keys(existing).length) return null;
  if (existing.requestFingerprint !== requestFingerprint) fail(409, `Economy reservation ${action} idempotency key was already used with different parameters`);
  return { duplicate: true, reservation, actionState: existing };
}

async function transitionReservation(userId: number, reservationId: string, action: "settle" | "release" | "reverse", input: {
  note?: string;
  category?: string;
  idempotencyKey: string;
}) {
  const requestFingerprint = fingerprint({ reservationId, action, note: input.note ?? null, category: input.category ?? null, idempotencyKey: input.idempotencyKey });
  return capture(async () => db.transaction(async (tx) => {
    const reservation = await getReservationForUpdate(tx, userId, reservationId);
    if (!reservation) fail(404, "Economy reservation not found");
    await requireBusinessAccess(userId, reservation.businessId);
    const replay = actionReplay(reservation, action, requestFingerprint);
    if (replay) {
      let entry = null;
      if (typeof replay.actionState.ledgerEntryId === "string" && replay.actionState.ledgerEntryId) {
        const entryRows = await tx.select().from(economyLedgerEntries).where(eq(economyLedgerEntries.entryId, replay.actionState.ledgerEntryId));
        entry = entryRows[0] ?? null;
      }
      return { duplicate: true, reservation: replay.reservation, ...(entry ? { entry } : {}), simulationOnly: true, liveTransferDispatched: false };
    }
    const walletRows = await tx.select().from(economyWallets).where(eq(economyWallets.id, reservation.walletDbId)).for("update");
    const wallet = walletRows[0];
    if (!wallet) fail(409, "Economy reservation wallet is missing");
    const actions = actionMap(reservation);
    const nextActions = {
      ...actions,
      [action]: { requestFingerprint, idempotencyKey: input.idempotencyKey, note: input.note ?? null, completedAt: new Date().toISOString() },
    };
    const metadata = { ...objectValue(reservation.metadata), actions: nextActions };

    if (action === "settle") {
      if (reservation.status !== "held") fail(409, `Cannot settle a ${reservation.status} reservation`);
      const category = input.category ?? "simulated_allocation";
      assertEntryCategory(category);
      if (!new Set(["fee", "expense", "acquisition_spend", "ai_cost", "infrastructure_cost", "sustainability_cost", "simulated_allocation"]).has(category)) fail(400, "Reservation settlement category must represent a cash cost or simulated allocation");
      if (wallet.reservedCents < reservation.amountCents || wallet.cashCents < reservation.amountCents) fail(409, "Wallet no longer has enough reserved cash to settle this reservation");
      const entryInsert = await tx.insert(economyLedgerEntries).values({
        entryId: publicId("eent"),
        userId,
        businessId: reservation.businessId,
        walletDbId: wallet.id,
        category,
        amountCents: reservation.amountCents,
        cashImpactCents: -reservation.amountCents,
        liabilityImpactCents: 0,
        currency: reservation.currency,
        attribution: { reservationId: reservation.reservationId, purpose: reservation.purpose, growthExperimentId: objectValue(reservation.metadata).experimentId ?? null, financialGrowthMissionId: objectValue(reservation.metadata).financialGrowthMissionId ?? null, spendingDecisionId: objectValue(reservation.metadata).spendingDecisionId ?? null },
        occurredAt: new Date(),
        idempotencyKey: `economy-settle:${input.idempotencyKey}`,
        metadata: { requestFingerprint, reservationId: reservation.reservationId, simulated: true },
      }).returning();
      nextActions[action] = { ...objectValue(nextActions[action]), ledgerEntryId: entryInsert[0]!.entryId };
      assertStoredTotal(wallet.cashCents - reservation.amountCents, "Wallet cash");
      assertStoredTotal(wallet.reservedCents - reservation.amountCents, "Wallet reserved cash");
      await tx.update(economyWallets).set({
        cashCents: wallet.cashCents - reservation.amountCents,
        reservedCents: wallet.reservedCents - reservation.amountCents,
        updatedAt: new Date(),
      }).where(eq(economyWallets.id, wallet.id));
      const updated = await tx.update(economyReservations).set({ status: "settled", settledAt: new Date(), metadata, updatedAt: new Date() })
        .where(eq(economyReservations.id, reservation.id)).returning();
      await recordEvent(tx, {
        userId,
        businessId: reservation.businessId,
        walletDbId: wallet.id,
        entityType: "reservation",
        entityDbId: reservation.id,
        eventType: "economy_reservation_settled",
        payload: { amountCents: reservation.amountCents, ledgerEntryId: entryInsert[0]!.entryId, simulationOnly: true },
      });
      return { reservation: updated[0], entry: entryInsert[0], simulationOnly: true, liveTransferDispatched: false };
    }

    if (action === "release") {
      if (reservation.status !== "held") fail(409, `Cannot release a ${reservation.status} reservation`);
      if (wallet.reservedCents < reservation.amountCents) fail(409, "Wallet reserved balance is inconsistent with this reservation");
      assertStoredTotal(wallet.reservedCents - reservation.amountCents, "Wallet reserved cash");
      await tx.update(economyWallets).set({ reservedCents: wallet.reservedCents - reservation.amountCents, updatedAt: new Date() })
        .where(eq(economyWallets.id, wallet.id));
      const updated = await tx.update(economyReservations).set({ status: "released", releasedAt: new Date(), metadata, updatedAt: new Date() })
        .where(eq(economyReservations.id, reservation.id)).returning();
      await recordEvent(tx, {
        userId,
        businessId: reservation.businessId,
        walletDbId: wallet.id,
        entityType: "reservation",
        entityDbId: reservation.id,
        eventType: "economy_reservation_released",
        payload: { amountCents: reservation.amountCents, simulationOnly: true },
      });
      return { reservation: updated[0], simulationOnly: true, liveTransferDispatched: false };
    }

    if (reservation.status !== "settled") fail(409, `Cannot reverse a ${reservation.status} reservation`);
    const entryInsert = await tx.insert(economyLedgerEntries).values({
      entryId: publicId("eent"),
      userId,
      businessId: reservation.businessId,
      walletDbId: wallet.id,
      category: "reversal",
      amountCents: reservation.amountCents,
      cashImpactCents: reservation.amountCents,
      liabilityImpactCents: 0,
      currency: reservation.currency,
      attribution: { reservationId: reservation.reservationId, purpose: reservation.purpose, growthExperimentId: objectValue(reservation.metadata).experimentId ?? null, financialGrowthMissionId: objectValue(reservation.metadata).financialGrowthMissionId ?? null, spendingDecisionId: objectValue(reservation.metadata).spendingDecisionId ?? null },
      occurredAt: new Date(),
      idempotencyKey: `economy-reverse:${input.idempotencyKey}`,
      metadata: { requestFingerprint, reservationId: reservation.reservationId, simulated: true },
    }).returning();
    nextActions[action] = { ...objectValue(nextActions[action]), ledgerEntryId: entryInsert[0]!.entryId };
    assertStoredTotal(wallet.cashCents + reservation.amountCents, "Wallet cash");
    await tx.update(economyWallets).set({ cashCents: wallet.cashCents + reservation.amountCents, updatedAt: new Date() })
      .where(eq(economyWallets.id, wallet.id));
    const updated = await tx.update(economyReservations).set({ status: "reversed", reversedAt: new Date(), metadata, updatedAt: new Date() })
      .where(eq(economyReservations.id, reservation.id)).returning();
    await recordEvent(tx, {
      userId,
      businessId: reservation.businessId,
      walletDbId: wallet.id,
      entityType: "reservation",
      entityDbId: reservation.id,
      eventType: "economy_reservation_reversed",
      payload: { amountCents: reservation.amountCents, reversalEntryId: entryInsert[0]!.entryId, simulationOnly: true },
    });
    return { reservation: updated[0], entry: entryInsert[0], simulationOnly: true, liveTransferDispatched: false };
  }));
}

export async function settleEconomyReservation(userId: number, reservationId: string, input: { note?: string; category?: string; idempotencyKey: string }) {
  return transitionReservation(userId, reservationId, "settle", input);
}

export async function releaseEconomyReservation(userId: number, reservationId: string, input: { note?: string; idempotencyKey: string }) {
  return transitionReservation(userId, reservationId, "release", input);
}

export async function reverseEconomyReservation(userId: number, reservationId: string, input: { note?: string; idempotencyKey: string }) {
  return transitionReservation(userId, reservationId, "reverse", input);
}

function summarizeEntries(entries: any[]) {
  const sum = (predicate: (entry: any) => boolean, field: "amountCents" | "cashImpactCents" | "liabilityImpactCents" = "amountCents") => entries.filter(predicate).reduce((total, entry) => total + entry[field], 0);
  const receiptCents = sum((entry) => entry.category === "receipt");
  const refundCents = sum((entry) => entry.category === "refund");
  const feeCents = sum((entry) => entry.category === "fee");
  const acquisitionSpendCents = sum((entry) => entry.category === "acquisition_spend");
  const aiCostCents = sum((entry) => entry.category === "ai_cost");
  const infrastructureCostCents = sum((entry) => entry.category === "infrastructure_cost");
  const sustainabilityCostCents = sum((entry) => entry.category === "sustainability_cost");
  const expenseCents = sum((entry) => entry.category === "expense");
  const liabilityCents = sum((entry) => entry.category === "liability");
  const simulatedAllocationCents = sum((entry) => entry.category === "simulated_allocation");
  const reversalCents = sum((entry) => entry.category === "reversal");
  const cashCents = entries.reduce((total, entry) => total + entry.cashImpactCents, 0);
  const liabilitiesOutstandingCents = entries.reduce((total, entry) => total + entry.liabilityImpactCents, 0);
  const costCents = feeCents + acquisitionSpendCents + aiCostCents + infrastructureCostCents + sustainabilityCostCents + expenseCents + liabilityCents + simulatedAllocationCents - reversalCents;
  const netRevenueCents = receiptCents - refundCents;
  return {
    receiptCents,
    refundCents,
    netRevenueCents,
    feeCents,
    acquisitionSpendCents,
    aiCostCents,
    infrastructureCostCents,
    sustainabilityCostCents,
    expenseCents,
    liabilityCents,
    simulatedAllocationCents,
    reversalCents,
    costCents,
    cashCents,
    liabilitiesOutstandingCents,
    netProfitCents: netRevenueCents - costCents,
  };
}

export async function reconcileEconomy(userId: number, input: {
  businessId: number;
  currency?: string;
  idempotencyKey: string;
}) {
  await requireBusinessAccess(userId, input.businessId);
  const currency = input.currency ? normalizeCurrency(input.currency) : null;
  const requestFingerprint = fingerprint({ businessId: input.businessId, currency });
  return capture(async () => db.transaction(async (tx) => {
    const existingRows = await tx.select().from(economyReconciliations)
      .where(and(eq(economyReconciliations.businessId, input.businessId), eq(economyReconciliations.idempotencyKey, input.idempotencyKey)));
    const existing = existingRows[0];
    if (existing) {
      if (fingerprint({ businessId: input.businessId, currency: existing.currency ?? null }) !== requestFingerprint) fail(409, "Economy reconciliation idempotency key was already used with different parameters");
      return { duplicate: true, reconciliation: existing };
    }
    const wallets = (await tx.select().from(economyWallets).where(eq(economyWallets.businessId, input.businessId)).orderBy(asc(economyWallets.id)).for("update"))
      .filter((wallet: any) => !currency || wallet.currency === currency);
    const entries = (await tx.select().from(economyLedgerEntries).where(eq(economyLedgerEntries.businessId, input.businessId)).orderBy(asc(economyLedgerEntries.id)))
      .filter((entry: any) => !currency || entry.currency === currency);
    const reservations = (await tx.select().from(economyReservations).where(eq(economyReservations.businessId, input.businessId)))
      .filter((reservation: any) => !currency || reservation.currency === currency);
    const byCurrency = new Map<string, any[]>();
    for (const entry of entries) {
      const list = byCurrency.get(entry.currency) ?? [];
      list.push(entry);
      byCurrency.set(entry.currency, list);
    }
    const summaries: Record<string, unknown> = {};
    for (const [entryCurrency, rows] of byCurrency) summaries[entryCurrency] = summarizeEntries(rows);
    const walletSummaries = wallets.map((wallet: any) => {
      const walletEntries = entries.filter((entry: any) => entry.walletDbId === wallet.id);
      const expectedCashCents = walletEntries.reduce((total, entry) => total + entry.cashImpactCents, 0);
      const expectedLiabilitiesCents = walletEntries.reduce((total, entry) => total + entry.liabilityImpactCents, 0);
      const expectedReservedCents = reservations.filter((reservation: any) => reservation.walletDbId === wallet.id && reservation.status === "held")
        .reduce((total, reservation) => total + reservation.amountCents, 0);
      const cashMatches = wallet.cashCents === expectedCashCents;
      const liabilitiesMatch = wallet.liabilityCents === expectedLiabilitiesCents;
      const reservationsMatch = wallet.reservedCents === expectedReservedCents;
      return {
        walletId: wallet.walletId,
        currency: wallet.currency,
        cashCents: wallet.cashCents,
        expectedCashCents,
        reservedCents: wallet.reservedCents,
        expectedReservedCents,
        liabilityCents: wallet.liabilityCents,
        expectedLiabilitiesCents,
        availableCents: wallet.cashCents - wallet.reservedCents,
        cashMatches,
        liabilitiesMatch,
        reservationsMatch,
        status: cashMatches && liabilitiesMatch && reservationsMatch ? "pass" : "mismatch",
      };
    });
    const status = walletSummaries.every((summary) => summary.status === "pass") ? "pass" : "mismatch";
    const inserted = await tx.insert(economyReconciliations).values({
      reconciliationId: publicId("erec"),
      userId,
      businessId: input.businessId,
      currency,
      status,
      summary: { currencies: summaries, entryCount: entries.length, simulationOnly: true },
      walletSummaries,
      idempotencyKey: input.idempotencyKey,
    }).onConflictDoNothing().returning();
    if (!inserted[0]) {
      const conflictRows = await tx.select().from(economyReconciliations)
        .where(and(eq(economyReconciliations.businessId, input.businessId), eq(economyReconciliations.idempotencyKey, input.idempotencyKey)));
      const conflict = conflictRows[0];
      if (!conflict) fail(409, "Economy reconciliation conflicts with an existing record");
      if (fingerprint({ businessId: input.businessId, currency: conflict.currency ?? null }) !== requestFingerprint) fail(409, "Economy reconciliation idempotency key was already used with different parameters");
      return { duplicate: true, reconciliation: conflict };
    }
    await recordEvent(tx, {
      userId,
      businessId: input.businessId,
      entityType: "reconciliation",
      entityDbId: inserted[0]!.id,
      eventType: status === "pass" ? "economy_reconciliation_passed" : "economy_reconciliation_mismatch",
      payload: { currency, entryCount: entries.length, walletCount: wallets.length },
    });
    return { reconciliation: inserted[0], simulationOnly: true, liveTransferDispatched: false };
  }));
}

function measureSummary(events: any[]) {
  const total = (type: string) => events.filter((event) => event.eventType === type).reduce((sum, event) => sum + event.quantity, 0);
  return {
    clicks: total("click"),
    conversions: total("conversion"),
    newCustomers: total("customer_acquired"),
    retainedCustomers: total("customer_retained"),
  };
}

function attributionKey(attribution: unknown): string {
  const row = objectValue(attribution);
  if (typeof row.campaignId === "string" && row.campaignId) return `campaign:${row.campaignId}`;
  if (typeof row.channel === "string" && row.channel) return `channel:${row.channel}`;
  if (typeof row.stream === "string" && row.stream) return `stream:${row.stream}`;
  return "unattributed";
}

async function loadEconomyMetrics(userId: number, businessId: number, currency?: string) {
  await requireBusinessAccess(userId, businessId);
  if (!currency) fail(400, "A currency is required for exact economy metrics");
  const normalizedCurrency = normalizeCurrency(currency);
  const entries = (await db.select().from(economyLedgerEntries).where(eq(economyLedgerEntries.businessId, businessId)).orderBy(asc(economyLedgerEntries.id)))
    .filter((entry: any) => entry.currency === normalizedCurrency);
  const measures = (await db.select().from(economyMeasureEvents).where(eq(economyMeasureEvents.businessId, businessId)).orderBy(asc(economyMeasureEvents.id)))
    .filter((event: any) => event.currency === normalizedCurrency);
  const financial = summarizeEntries(entries);
  const measured = measureSummary(measures);
  const acquisitionCacCents = measured.newCustomers > 0 ? Math.round(financial.acquisitionSpendCents / measured.newCustomers) : null;
  const conversionRatePercent = percent(measured.conversions, measured.clicks);
  const retentionRatePercent = percent(measured.retainedCustomers, measured.newCustomers);
  const profitMarginPercent = percent(financial.netProfitCents, financial.netRevenueCents);
  const attributed = new Map<string, any>();
  const attributeRow = (key: string) => {
    if (!attributed.has(key)) {
      attributed.set(key, {
        key,
        receiptCents: 0,
        acquisitionSpendCents: 0,
        costCents: 0,
        conversions: 0,
        newCustomers: 0,
        retainedCustomers: 0,
      });
    }
    return attributed.get(key);
  };
  for (const entry of entries) {
    const row = attributeRow(attributionKey(entry.attribution));
    if (entry.category === "receipt") row.receiptCents += entry.amountCents;
    if (entry.category === "refund") row.receiptCents -= entry.amountCents;
    if (entry.category === "acquisition_spend") row.acquisitionSpendCents += entry.amountCents;
    if (COST_CATEGORIES.has(entry.category)) row.costCents += entry.amountCents;
    if (entry.category === "reversal") row.costCents -= entry.amountCents;
  }
  for (const measure of measures) {
    const row = attributeRow(attributionKey(measure.attribution));
    if (measure.eventType === "conversion") row.conversions += measure.quantity;
    if (measure.eventType === "customer_acquired") row.newCustomers += measure.quantity;
    if (measure.eventType === "customer_retained") row.retainedCustomers += measure.quantity;
  }
  const attribution = [...attributed.values()].map((row) => ({
    ...row,
    netProfitCents: row.receiptCents - row.costCents,
    cacCents: row.newCustomers > 0 ? Math.round(row.acquisitionSpendCents / row.newCustomers) : null,
    retentionRatePercent: percent(row.retainedCustomers, row.newCustomers),
  })).sort((left, right) => right.netProfitCents - left.netProfitCents);
  return {
    businessId,
    currency: normalizedCurrency,
    ...financial,
    ...measured,
    cacCents: acquisitionCacCents,
    conversionRatePercent,
    retentionRatePercent,
    profitMarginPercent,
    costPerConversionCents: measured.conversions > 0 ? Math.round(financial.costCents / measured.conversions) : null,
    sustainabilityCostPerRevenuePercent: percent(financial.sustainabilityCostCents, financial.netRevenueCents),
    attribution,
    entryCount: entries.length,
    measureEventCount: measures.length,
  };
}

export async function getEconomyProfitability(userId: number, businessId: number, currency?: string) {
  return capture(async () => ({ metrics: await loadEconomyMetrics(userId, businessId, currency), simulationOnly: true }));
}

export async function getEconomyPortfolio(userId: number, currency?: string) {
  return capture(async () => {
    const owned = await db.select().from(businessesTable).where(eq(businessesTable.ownerId, userId)).orderBy(asc(businessesTable.id));
    const rows: any[] = [];
    for (const business of owned) {
      const metrics = await loadEconomyMetrics(userId, business.id, currency);
      rows.push({
        businessId: business.id,
        name: business.name,
        status: business.status,
        netRevenueCents: metrics.netRevenueCents,
        netProfitCents: metrics.netProfitCents,
        profitMarginPercent: metrics.profitMarginPercent,
        cacCents: metrics.cacCents,
        conversionRatePercent: metrics.conversionRatePercent,
        retentionRatePercent: metrics.retentionRatePercent,
        sustainabilityCostCents: metrics.sustainabilityCostCents,
      });
    }
    rows.sort((left, right) => right.netProfitCents - left.netProfitCents);
    rows.forEach((row, index) => { row.profitabilityRank = index + 1; });
    return { businesses: rows, simulationOnly: true };
  });
}

export async function getCostSustainability(userId: number, businessId: number, currency?: string) {
  return capture(async () => {
    const metrics = await loadEconomyMetrics(userId, businessId, currency);
    const recommendations: string[] = [];
    if (metrics.costCents > 0 && metrics.costCents > metrics.netRevenueCents) {
      recommendations.push("Costs exceed attributed net revenue; pause expansion until unit economics are positive.");
    }
    if (metrics.sustainabilityCostCents > 0 && metrics.netRevenueCents <= 0) {
      recommendations.push("Sustainability cost exists without positive net revenue; review infrastructure and model usage efficiency.");
    } else if ((metrics.sustainabilityCostPerRevenuePercent ?? 0) > 15) {
      recommendations.push("Sustainability cost is above 15 percent of net revenue; review infrastructure and model usage efficiency.");
    }
    if (metrics.cacCents !== null && (metrics.netRevenueCents <= 0 || metrics.cacCents > Math.max(1, Math.round(metrics.netRevenueCents / Math.max(1, metrics.newCustomers))))) {
      recommendations.push("Acquisition cost exceeds observed revenue per acquired customer; tighten risk limits before reinvestment.");
    }
    if (!recommendations.length) recommendations.push("No immediate cost or sustainability threshold breach in measured evidence; continue bounded experiments.");
    return {
      intelligence: {
        businessId,
        currency: metrics.currency,
        costBreakdown: {
          feeCents: metrics.feeCents,
          acquisitionSpendCents: metrics.acquisitionSpendCents,
          aiCostCents: metrics.aiCostCents,
          infrastructureCostCents: metrics.infrastructureCostCents,
          sustainabilityCostCents: metrics.sustainabilityCostCents,
          expenseCents: metrics.expenseCents,
          simulatedAllocationCents: metrics.simulatedAllocationCents,
          reversalCents: metrics.reversalCents,
          totalCostCents: metrics.costCents,
        },
        costPerConversionCents: metrics.costPerConversionCents,
        sustainabilityCostPerRevenuePercent: metrics.sustainabilityCostPerRevenuePercent,
        profitMarginPercent: metrics.profitMarginPercent,
        recommendations,
      },
      simulationOnly: true,
    };
  });
}

export async function createGrowthExperiment(userId: number, input: {
  businessId: number;
  name: string;
  hypothesis: string;
  currency: string;
  riskMaxCents: number;
  reinvestmentPercent?: number;
  evidence?: Record<string, unknown>;
  idempotencyKey: string;
}) {
  await requireBusinessAccess(userId, input.businessId);
  const currency = normalizeCurrency(input.currency);
  const riskMaxCents = integerCents(input.riskMaxCents, "riskMaxCents", 1);
  const reinvestmentPercent = integerCents(input.reinvestmentPercent ?? 30, "reinvestmentPercent", 1);
  if (reinvestmentPercent > 100) fail(400, "reinvestmentPercent cannot exceed 100");
  const requestFingerprint = fingerprint({ businessId: input.businessId, name: input.name, hypothesis: input.hypothesis, currency, riskMaxCents, reinvestmentPercent, evidence: input.evidence ?? {} });
  return capture(async () => db.transaction(async (tx) => {
    const existingRows = await tx.select().from(economyGrowthExperiments)
      .where(and(eq(economyGrowthExperiments.businessId, input.businessId), eq(economyGrowthExperiments.idempotencyKey, input.idempotencyKey)));
    const existing = existingRows[0];
    if (existing) {
      if (objectValue(existing.metadata).requestFingerprint !== requestFingerprint) fail(409, "Growth experiment idempotency key was already used with different parameters");
      return { duplicate: true, experiment: existing };
    }
    const inserted = await tx.insert(economyGrowthExperiments).values({
      experimentId: publicId("egxp"),
      userId,
      businessId: input.businessId,
      name: input.name,
      hypothesis: input.hypothesis,
      currency,
      riskMaxCents,
      reinvestmentPercent,
      evidence: input.evidence ?? {},
      idempotencyKey: input.idempotencyKey,
      metadata: { requestFingerprint, simulationOnly: true },
    }).onConflictDoNothing().returning();
    if (!inserted[0]) {
      const conflictRows = await tx.select().from(economyGrowthExperiments)
        .where(and(eq(economyGrowthExperiments.businessId, input.businessId), eq(economyGrowthExperiments.idempotencyKey, input.idempotencyKey)));
      const conflict = conflictRows[0];
      if (!conflict) fail(409, "Growth experiment conflicts with an existing record");
      if (objectValue(conflict.metadata).requestFingerprint !== requestFingerprint) fail(409, "Growth experiment idempotency key was already used with different parameters");
      return { duplicate: true, experiment: conflict };
    }
    await recordEvent(tx, {
      userId,
      businessId: input.businessId,
      entityType: "growth_experiment",
      entityDbId: inserted[0]!.id,
      eventType: "economy_growth_experiment_created",
      payload: { riskMaxCents, reinvestmentPercent, currency },
    });
    return { experiment: inserted[0] };
  }));
}

function evaluateEvidence(evidence: Record<string, unknown>, riskMaxCents: number, reinvestmentPercent: number) {
  const revenueCents = integerCents(evidence.revenueCents ?? 0, "evidence.revenueCents", -MAX_STORED_CENTS);
  const spendCents = integerCents(evidence.spendCents ?? evidence.acquisitionSpendCents ?? 0, "evidence.spendCents");
  const feesCents = integerCents(evidence.feesCents ?? 0, "evidence.feesCents");
  const liabilityCents = integerCents(evidence.liabilityCents ?? 0, "evidence.liabilityCents");
  const sustainabilityCostCents = integerCents(evidence.sustainabilityCostCents ?? 0, "evidence.sustainabilityCostCents");
  const aiCostCents = integerCents(evidence.aiCostCents ?? 0, "evidence.aiCostCents");
  const infrastructureCostCents = integerCents(evidence.infrastructureCostCents ?? 0, "evidence.infrastructureCostCents");
  const operatingExpenseCents = integerCents(evidence.operatingExpenseCents ?? 0, "evidence.operatingExpenseCents");
  const simulatedAllocationCents = integerCents(evidence.simulatedAllocationCents ?? 0, "evidence.simulatedAllocationCents");
  const reversalCents = integerCents(evidence.reversalCents ?? 0, "evidence.reversalCents");
  const conversions = integerCents(evidence.conversions ?? 0, "evidence.conversions");
  const clicks = integerCents(evidence.clicks ?? 0, "evidence.clicks");
  const newCustomers = integerCents(evidence.newCustomers ?? 0, "evidence.newCustomers");
  const retainedCustomers = integerCents(evidence.retainedCustomers ?? 0, "evidence.retainedCustomers");
  const profitCents = revenueCents - spendCents - feesCents - liabilityCents - sustainabilityCostCents - aiCostCents - infrastructureCostCents - operatingExpenseCents - simulatedAllocationCents + reversalCents;
  const evidenceBackedAllocationCents = Math.max(0, Math.floor((profitCents * reinvestmentPercent) / 100));
  const allocationCents = Math.min(riskMaxCents, evidenceBackedAllocationCents);
  const positiveUnitEvidence = profitCents > 0 && revenueCents > 0;
  return {
    actualTestEvidence: {
      revenueCents,
      spendCents,
      feesCents,
      liabilityCents,
      sustainabilityCostCents,
      aiCostCents,
      infrastructureCostCents,
      operatingExpenseCents,
      simulatedAllocationCents,
      reversalCents,
      conversions,
      clicks,
      newCustomers,
      retainedCustomers,
    },
    derived: {
      profitCents,
      profitMarginPercent: percent(profitCents, revenueCents),
      cacCents: newCustomers > 0 ? Math.round(spendCents / newCustomers) : null,
      conversionRatePercent: percent(conversions, clicks),
      retentionRatePercent: percent(retainedCustomers, newCustomers),
    },
    comparison: {
      riskMaxCents,
      reinvestmentPercent,
      evidenceBackedAllocationCents,
      selectedAllocationCents: allocationCents,
      allocationLimitedBy: allocationCents === 0 ? "no_positive_evidence" : allocationCents === riskMaxCents && riskMaxCents < evidenceBackedAllocationCents ? "risk_cap" : "actual_test_evidence",
    },
    verdict: positiveUnitEvidence && allocationCents > 0 ? "pass" : "fail",
    allocationCents,
  };
}

function attributedToExperiment(attribution: unknown, experimentId: string): boolean {
  const row = objectValue(attribution);
  return row.growthExperimentId === experimentId || row.experimentId === experimentId || row.growthTestId === experimentId;
}

async function measuredExperimentEvidence(tx: any, businessId: number, experimentId: string, currency: string) {
  const entries = (await tx.select().from(economyLedgerEntries).where(eq(economyLedgerEntries.businessId, businessId)).orderBy(asc(economyLedgerEntries.id)))
    .filter((entry: any) => entry.currency === currency && attributedToExperiment(entry.attribution, experimentId));
  const measures = (await tx.select().from(economyMeasureEvents).where(eq(economyMeasureEvents.businessId, businessId)).orderBy(asc(economyMeasureEvents.id)))
    .filter((event: any) => event.currency === currency && attributedToExperiment(event.attribution, experimentId));
  const sum = (category: string) => entries.filter((entry: any) => entry.category === category).reduce((total: number, entry: any) => total + entry.amountCents, 0);
  const measureTotal = (eventType: string) => measures.filter((event: any) => event.eventType === eventType).reduce((total: number, event: any) => total + event.quantity, 0);
  return {
    entryCount: entries.length,
    measureEventCount: measures.length,
    evidence: {
      revenueCents: sum("receipt") - sum("refund"),
      spendCents: sum("acquisition_spend"),
      feesCents: sum("fee"),
      liabilityCents: sum("liability"),
      sustainabilityCostCents: sum("sustainability_cost"),
      aiCostCents: sum("ai_cost"),
      infrastructureCostCents: sum("infrastructure_cost"),
      operatingExpenseCents: sum("expense"),
      simulatedAllocationCents: sum("simulated_allocation"),
      reversalCents: sum("reversal"),
      conversions: measureTotal("conversion"),
      clicks: measureTotal("click"),
      newCustomers: measureTotal("customer_acquired"),
      retainedCustomers: measureTotal("customer_retained"),
    },
  };
}

export async function evaluateGrowthExperiment(userId: number, experimentId: string, input: {
  evidence?: Record<string, unknown>;
  idempotencyKey: string;
}) {
  return capture(async () => db.transaction(async (tx) => {
    const rows = await tx.select().from(economyGrowthExperiments)
      .where(and(eq(economyGrowthExperiments.experimentId, experimentId), eq(economyGrowthExperiments.userId, userId)))
      .for("update");
    const experiment = rows[0];
    if (!experiment) fail(404, "Growth experiment not found");
    await requireBusinessAccess(userId, experiment.businessId);
    const suppliedEvidence = { ...objectValue(experiment.evidence), ...(input.evidence ?? {}) };
    const requestFingerprint = fingerprint({ experimentDbId: experiment.id, evidence: suppliedEvidence });
    const metadataBefore = objectValue(experiment.metadata);
    const evaluationKeys = objectValue(metadataBefore.evaluationKeys);
    const priorEvaluation = objectValue(evaluationKeys[input.idempotencyKey]);
    if (Object.keys(priorEvaluation).length) {
      if (priorEvaluation.requestFingerprint !== requestFingerprint) fail(409, "Growth experiment evaluation idempotency key was already used with different evidence");
      return { duplicate: true, experiment, evaluation: objectValue(priorEvaluation.evaluation) };
    }
    const measured = await measuredExperimentEvidence(tx, experiment.businessId, experiment.experimentId, experiment.currency);
    if (measured.entryCount + measured.measureEventCount === 0) fail(409, "Growth experiment evaluation requires recorded economy ledger or measurement evidence attributed to the experiment");
    const evidence = { ...suppliedEvidence, ...measured.evidence };
    const evaluated = evaluateEvidence(evidence, experiment.riskMaxCents, experiment.reinvestmentPercent);
    const evaluation = {
      ...evaluated,
      requestFingerprint,
      idempotencyKey: input.idempotencyKey,
      evidenceSource: "recorded_economy_evidence",
      measuredEntryCount: measured.entryCount,
      measuredEventCount: measured.measureEventCount,
      evaluatedAt: new Date().toISOString(),
    };
    const metadata = {
      ...metadataBefore,
      evaluationKeys: {
        ...evaluationKeys,
        [input.idempotencyKey]: { requestFingerprint, evaluation },
      },
    };
    const updated = await tx.update(economyGrowthExperiments).set({
      evaluation,
      status: evaluated.verdict === "pass" ? "evaluated_pass" : "evaluated_fail",
      metadata,
      updatedAt: new Date(),
    }).where(eq(economyGrowthExperiments.id, experiment.id)).returning();
    await recordEvent(tx, {
      userId,
      businessId: experiment.businessId,
      entityType: "growth_experiment",
      entityDbId: experiment.id,
      eventType: evaluated.verdict === "pass" ? "economy_growth_experiment_passed" : "economy_growth_experiment_failed",
      payload: { allocationCents: evaluated.allocationCents, verdict: evaluated.verdict },
    });
    return { experiment: updated[0], evaluation, simulationOnly: true };
  }));
}

export async function allocateGrowthExperiment(userId: number, experimentId: string, input: {
  walletId: string;
  idempotencyKey: string;
  dispatchLive?: boolean;
}) {
  if (input.dispatchLive === true) fail(422, "Simulated treasury operations cannot dispatch live transfers");
  return capture(async () => db.transaction(async (tx) => {
    const rows = await tx.select().from(economyGrowthExperiments)
      .where(and(eq(economyGrowthExperiments.experimentId, experimentId), eq(economyGrowthExperiments.userId, userId))).for("update");
    const experiment = rows[0];
    if (!experiment) fail(404, "Growth experiment not found");
    await requireBusinessAccess(userId, experiment.businessId);
    const allocationFingerprint = fingerprint({ experimentDbId: experiment.id, walletId: input.walletId });
    const existingAllocation = objectValue(objectValue(experiment.metadata).allocation);
    if (Object.keys(existingAllocation).length) {
      if (existingAllocation.requestFingerprint !== allocationFingerprint || existingAllocation.idempotencyKey !== input.idempotencyKey) fail(409, "Growth allocation idempotency key was already used with different parameters");
      const reservationRows = await tx.select().from(economyReservations).where(eq(economyReservations.reservationId, String(existingAllocation.reservationId ?? "")));
      return { duplicate: true, experiment, reservation: reservationRows[0] ?? null, simulationOnly: true, liveTransferDispatched: false, allocationEvidence: objectValue(existingAllocation.allocationEvidence) };
    }
    const evaluation = objectValue(experiment.evaluation);
    const allocationCents = integerCents(evaluation.allocationCents ?? 0, "evaluation allocation", 0);
    if (evaluation.verdict !== "pass" || allocationCents <= 0) fail(409, "Growth experiment has no passing measured allocation evidence");
    const currentMeasured = await measuredExperimentEvidence(tx, experiment.businessId, experiment.experimentId, experiment.currency);
    if (fingerprint(currentMeasured.evidence) !== fingerprint(objectValue(evaluation.actualTestEvidence))) fail(409, "Growth experiment evidence changed after evaluation; re-evaluate before allocating");
    const reservationResult = await createEconomyReservationTx(tx, userId, {
      walletId: input.walletId,
      amountCents: allocationCents,
      purpose: "growth_experiment_reinvestment",
      metadata: { experimentId, riskLimited: true, evidenceBackedAllocationCents: evaluation.comparison ? objectValue(evaluation.comparison).evidenceBackedAllocationCents : null },
      idempotencyKey: `growth-allocation:${experimentId}`,
    });
    const reservation = reservationResult.reservation;
    const metadata = {
      ...objectValue(experiment.metadata),
      allocation: {
        requestFingerprint: allocationFingerprint,
        idempotencyKey: input.idempotencyKey,
        reservationId: reservation.reservationId,
        amountCents: allocationCents,
        allocationEvidence: evaluation.comparison ?? {},
        allocatedAt: new Date().toISOString(),
      },
    };
    const updated = await tx.update(economyGrowthExperiments).set({ status: "allocated", metadata, updatedAt: new Date() })
      .where(eq(economyGrowthExperiments.id, experiment.id)).returning();
    await recordEvent(tx, {
      userId,
      businessId: experiment.businessId,
      walletDbId: reservation.walletDbId,
      entityType: "growth_experiment",
      entityDbId: experiment.id,
      eventType: "economy_growth_allocation_reserved",
      payload: { amountCents: allocationCents, reservationId: reservation.reservationId, simulationOnly: true },
    });
    return {
      experiment: updated[0],
      reservation,
      simulationOnly: true,
      liveTransferDispatched: false,
      allocationEvidence: evaluation.comparison ?? {},
    };
  }));
}

export async function getEconomyOverview(userId: number, businessId: number, currency?: string) {
  return capture(async () => {
    const metrics = await loadEconomyMetrics(userId, businessId, currency);
    const wallets = (await db.select().from(economyWallets).where(eq(economyWallets.businessId, businessId)).orderBy(desc(economyWallets.id)))
      .filter((wallet: any) => !metrics.currency || wallet.currency === metrics.currency)
      .map((wallet: any) => ({
        walletId: wallet.walletId,
        name: wallet.name,
        currency: wallet.currency,
        status: wallet.status,
        cashCents: wallet.cashCents,
        reservedCents: wallet.reservedCents,
        availableCents: wallet.cashCents - wallet.reservedCents,
        liabilityCents: wallet.liabilityCents,
        simulationOnly: true,
      }));
    return { metrics, wallets, simulationOnly: true, liveTransferDispatched: false };
  });
}
