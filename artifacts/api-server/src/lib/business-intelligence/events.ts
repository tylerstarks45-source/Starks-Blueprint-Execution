import { db, businessDomainEventsTable, businessTimelineEventsTable, type BusinessDomainEvent } from "@workspace/db";
import { and, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { logger } from "../logger";
import { insertDomainEvent, insertTimelineEvent, markDomainEventProcessed } from "../governance/writes/events-writes";
import { resolveBusinessOwnerUserId } from "../governance/ownership";
import { actorFor, type GovernedWriteContext } from "../governance/types";

export interface PublishBusinessEventInput {
  businessId: number;
  projectId?: number | null;
  eventType: string;
  source: string;
  payload?: Record<string, unknown>;
  dedupeKey: string;
}

// Structural type lifted straight from drizzle's own transaction callback, so
// this module never has to import drizzle-orm's transaction generics
// directly — any `db.transaction(tx => ...)` callback's `tx` is assignable
// wherever a DbExecutor is expected.
type TransactionClient = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbExecutor = typeof db | TransactionClient;

type BusinessEventHandler = (event: BusinessDomainEvent) => Promise<void>;

// ─── Business Event Bus (Phase 1.5A hardening) ─────────────────────────────
// Publishers and subscribers only ever depend on this interface, never on
// the outbox table directly, so a future queue/broker can implement the same
// contract without touching a single call site. Today's implementation is a
// Postgres-backed outbox: durable, transactional (publishTx participates in
// the caller's transaction), and deduplicated by key.
export interface BusinessEventBus {
  publish(input: PublishBusinessEventInput): Promise<void>;
  // Inserts the event as part of an in-flight transaction and returns its id,
  // or null if it was a no-op duplicate. Does NOT run subscribers/timeline —
  // call processBusinessEvent(id) after the transaction commits, so
  // subscriber/timeline side effects never observe a write that later rolls back.
  publishTx(tx: DbExecutor, input: PublishBusinessEventInput): Promise<number | null>;
  subscribe(eventTypes: string[], handler: BusinessEventHandler): void;
}

const subscribers = new Map<string, BusinessEventHandler[]>();

// Modules register their own reactions instead of this file hardcoding a
// dynamic-import if-chain per event type (the old pattern). Registration
// order does not matter: every matching handler runs independently via
// Promise.allSettled, so one handler's failure never blocks another or blocks
// timeline recording.
export function registerBusinessEventSubscriber(eventTypes: string[], handler: BusinessEventHandler): void {
  for (const eventType of eventTypes) {
    const list = subscribers.get(eventType) ?? [];
    list.push(handler);
    subscribers.set(eventType, list);
  }
}

class DatabaseOutboxEventBus implements BusinessEventBus {
  async publish(input: PublishBusinessEventInput): Promise<void> {
    const eventId = await this.publishTx(db, input);
    if (eventId != null) await processBusinessEvent(eventId);
  }

  async publishTx(tx: DbExecutor, input: PublishBusinessEventInput): Promise<number | null> {
    // Domain events are system-generated records OF a fact, even when that
    // fact originated from a user action upstream (the route already
    // governs its own direct writes with the real actor) — so the event
    // record itself is always stamped as a "system" write. Resolving
    // ownership from input.businessId here (rather than requiring every one
    // of publishBusinessEvent's many external callers to pass a governance
    // context) keeps this a drop-in, signature-compatible upgrade.
    const ctx = await eventGovernanceContext(tx, input.businessId, input.source);
    const event = await insertDomainEvent(tx, ctx, {
      businessId: input.businessId,
      projectId: input.projectId ?? null,
      eventType: input.eventType,
      source: input.source,
      payload: input.payload ?? {},
      dedupeKey: input.dedupeKey,
    });
    return event?.id ?? null;
  }

  subscribe(eventTypes: string[], handler: BusinessEventHandler): void {
    registerBusinessEventSubscriber(eventTypes, handler);
  }
}

// Shared by publishTx and recordTimelineForEvent — see the comment on
// publishTx for why this resolves ownership internally instead of widening
// the public publish/publishTx signatures.
async function eventGovernanceContext(tx: DbExecutor, businessId: number, source: string): Promise<GovernedWriteContext> {
  const ownerUserId = await resolveBusinessOwnerUserId(tx, businessId);
  return {
    ownerUserId,
    sourceEngine: "business_intelligence.events",
    actor: actorFor(source === "ai_inference" ? "ai" : "system"),
    businessId,
  };
}

export const businessEventBus: BusinessEventBus = new DatabaseOutboxEventBus();

// Convenience free functions — most call sites don't need the bus instance.
export async function publishBusinessEvent(input: PublishBusinessEventInput): Promise<void> {
  return businessEventBus.publish(input);
}

export async function publishBusinessEventTx(tx: DbExecutor, input: PublishBusinessEventInput): Promise<number | null> {
  return businessEventBus.publishTx(tx, input);
}

// Runs the post-commit side effects for a durably-stored event: timeline
// recording (always, via this single shared boundary — no subsystem should
// write timeline rows ad hoc) and every registered subscriber. A subscriber
// throwing never blocks timeline recording, and never blocks other
// subscribers; failures are logged and reflected in the event's status.
const MAX_EVENT_PROCESSING_ATTEMPTS = 5;
const EVENT_PROCESSING_TIMEOUT_MS = 5 * 60 * 1000;
const EVENT_RETRY_BASE_DELAY_MS = 30 * 1000;

function eventRetryDelayMs(attempt: number): number {
  return EVENT_RETRY_BASE_DELAY_MS * 2 ** Math.max(0, attempt - 1);
}

function dueEventCondition(now: Date) {
  return or(
    eq(businessDomainEventsTable.status, "pending"),
    and(
      eq(businessDomainEventsTable.status, "failed"),
      lt(businessDomainEventsTable.processingAttempts, MAX_EVENT_PROCESSING_ATTEMPTS),
      or(lte(businessDomainEventsTable.nextRetryAt, now), isNull(businessDomainEventsTable.nextRetryAt)),
    ),
    // A crash after claiming leaves the event in processing. Its timeout was
    // stored in nextRetryAt, so only expired claims are eligible to be redriven.
    and(
      eq(businessDomainEventsTable.status, "processing"),
      lte(businessDomainEventsTable.nextRetryAt, now),
    ),
  );
}

async function claimBusinessEvent(eventId: number, now = new Date()): Promise<BusinessDomainEvent | null> {
  const [claimed] = await db
    .update(businessDomainEventsTable)
    .set({
      status: "processing",
      processingAttempts: sql`${businessDomainEventsTable.processingAttempts} + 1`,
      nextRetryAt: new Date(now.getTime() + EVENT_PROCESSING_TIMEOUT_MS),
      errorMessage: null,
    })
    .where(and(eq(businessDomainEventsTable.id, eventId), dueEventCondition(now)))
    .returning();
  return claimed ?? null;
}

export async function processBusinessEvent(eventId: number): Promise<void> {
  const event = await claimBusinessEvent(eventId);
  if (!event) return;

  let timelineError: unknown = null;
  try {
    await recordTimelineForEvent(event);
  } catch (err) {
    timelineError = err;
    logger.warn({ err, eventId, eventType: event.eventType }, "Business Intelligence: timeline recording failed");
  }

  const handlers = subscribers.get(event.eventType) ?? [];
  const results = await Promise.allSettled(
    handlers.map((handler) => Promise.resolve().then(() => handler(event))),
  );
  const failures = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  for (const failure of failures) {
    logger.warn({ err: failure.reason, eventId, eventType: event.eventType }, "Business Intelligence: event subscriber failed");
  }

  const anyFailure = failures.length > 0 || timelineError != null;
  const attempts = event.processingAttempts;
  const exhausted = attempts >= MAX_EVENT_PROCESSING_ATTEMPTS;
  const now = new Date();
  // Audit-exempt by design: this only flips the outbox's own delivery
  // status after an already-audited event runs its subscribers — see
  // markDomainEventProcessed's doc comment.
  await markDomainEventProcessed(db, event.id, {
    status: anyFailure ? "failed" : "processed",
    processedAt: now,
    errorMessage: failures.length > 0 ? String(failures[0]!.reason).slice(0, 500) : timelineError ? String(timelineError).slice(0, 500) : null,
    nextRetryAt: anyFailure && !exhausted ? new Date(now.getTime() + eventRetryDelayMs(attempts)) : null,
  }).catch(() => {});
}

/** Redrive durable outbox events whose initial post-commit processing was lost,
 * whose retry deadline elapsed, or whose processing claim expired after a crash.
 * Claims are atomic in Postgres, so overlapping scheduler ticks do not execute
 * the same event concurrently. */
export async function redriveDueBusinessEvents(limit = 50): Promise<{ candidates: number; processed: number; failed: number }> {
  const now = new Date();
  const rows = await db
    .select({ id: businessDomainEventsTable.id })
    .from(businessDomainEventsTable)
    .where(dueEventCondition(now))
    .limit(limit);

  let processed = 0;
  let failed = 0;
  for (const row of rows) {
    await processBusinessEvent(row.id);
    const [after] = await db
      .select({ status: businessDomainEventsTable.status })
      .from(businessDomainEventsTable)
      .where(eq(businessDomainEventsTable.id, row.id))
      .limit(1);
    if (after?.status === "processed") processed++;
    else if (after?.status === "failed") failed++;
  }
  return { candidates: rows.length, processed, failed };
}

async function recordTimelineForEvent(event: BusinessDomainEvent): Promise<void> {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const description = typeof payload.description === "string"
    ? payload.description
    : `${event.eventType.replaceAll(".", " ")} recorded by ${event.source}`;

  await db.transaction(async (tx) => {
    const ctx = await eventGovernanceContext(tx, event.businessId, event.source);
    const [existing] = await tx
      .select({ id: businessTimelineEventsTable.id })
      .from(businessTimelineEventsTable)
      .where(eq(businessTimelineEventsTable.domainEventId, event.id))
      .limit(1);
    if (existing) return;

    // Legacy rows written before `domainEventId` existed can already be the
    // user-visible delivery of this event even though the link column is null.
    // Link only a single exact match; if several identical rows/events make
    // the mapping ambiguous, fail the delivery rather than guess or add yet
    // another duplicate. Operators can reconcile those rows explicitly.
    const legacyMatches = await tx
      .select({ id: businessTimelineEventsTable.id })
      .from(businessTimelineEventsTable)
      .where(and(
        isNull(businessTimelineEventsTable.domainEventId),
        eq(businessTimelineEventsTable.businessId, event.businessId),
        event.projectId == null
          ? isNull(businessTimelineEventsTable.projectId)
          : eq(businessTimelineEventsTable.projectId, event.projectId),
        eq(businessTimelineEventsTable.eventType, event.eventType),
        eq(businessTimelineEventsTable.source, event.source),
        eq(businessTimelineEventsTable.description, description),
        eq(businessTimelineEventsTable.trigger, event.eventType),
        eq(businessTimelineEventsTable.occurredAt, event.createdAt),
      ));
    if (legacyMatches.length > 1) {
      throw new Error(`Ambiguous legacy timeline rows for business domain event ${event.id}`);
    }
    if (legacyMatches.length === 1) {
      const relatedObjects = JSON.stringify(payload.relatedObjects ?? {});
      const projectCondition = event.projectId == null
        ? sql`"project_id" is null`
        : sql`"project_id" = ${event.projectId}`;
      const eventCountRows = await tx.execute(sql`
        select count(*)::int as count
        from "business_domain_events"
        where "business_id" = ${event.businessId}
          and ${projectCondition}
          and "event_type" = ${event.eventType}
          and "source" = ${event.source}
          and date_trunc('milliseconds', "created_at") = ${event.createdAt}
          and coalesce("payload" ->> 'description', replace("event_type", '.', ' ') || ' recorded by ' || "source") = ${description}
          and coalesce("payload" -> 'relatedObjects', '{}'::jsonb) = ${relatedObjects}::jsonb
      `);
      const matchingEventCount = Number((eventCountRows.rows[0] as { count?: number } | undefined)?.count ?? 0);
      if (matchingEventCount !== 1) {
        throw new Error(`Ambiguous legacy timeline rows for business domain event ${event.id}`);
      }
      await tx
        .update(businessTimelineEventsTable)
        .set({ domainEventId: event.id })
        .where(and(eq(businessTimelineEventsTable.id, legacyMatches[0]!.id), isNull(businessTimelineEventsTable.domainEventId)));
      return;
    }

    await insertTimelineEvent(tx, ctx, {
      businessId: event.businessId,
      domainEventId: event.id,
      projectId: event.projectId,
      eventType: event.eventType,
      source: event.source,
      description,
      trigger: event.eventType,
      relatedObjects: payload.relatedObjects ?? {},
      occurredAt: event.createdAt,
    });
  });
}
