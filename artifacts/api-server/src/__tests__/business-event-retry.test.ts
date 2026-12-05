/** Durable business-event outbox retry: lost post-commit processing is redriven, retries are bounded, and timeline delivery stays idempotent. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import {
  db, usersTable, businessesTable, businessDomainEventsTable, businessTimelineEventsTable,
} from "@workspace/db";
import {
  publishBusinessEvent,
  publishBusinessEventTx,
  redriveDueBusinessEvents,
  registerBusinessEventSubscriber,
} from "../lib/business-intelligence";

let userId: number;
let businessId: number;

beforeAll(async () => {
  const stamp = Date.now();
  const [user] = await db.insert(usersTable).values({ email: `event_retry_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" }).returning({ id: usersTable.id });
  userId = user!.id;
  const [business] = await db.insert(businessesTable).values({ ownerId: userId, name: "Event Retry Co", businessType: "saas" }).returning({ id: businessesTable.id });
  businessId = business!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(businessesTable).where(eq(businessesTable.id, businessId));
  await db.delete(usersTable).where(inArray(usersTable.id, [userId]));
});

describe("business event outbox retry", () => {
  it("redrives a pending event whose post-commit processing was lost", async () => {
    const stamp = Date.now();
    const eventId = await publishBusinessEventTx(db, {
      businessId,
      eventType: `test.pending_redrive_${stamp}`,
      source: "test",
      payload: { description: "pending redrive" },
      dedupeKey: `pending-redrive-${stamp}`,
    });
    expect(eventId).toBeTruthy();

    const result = await redriveDueBusinessEvents(100);
    expect(result.candidates).toBeGreaterThan(0);
    const [event] = await db.select().from(businessDomainEventsTable).where(eq(businessDomainEventsTable.id, eventId!));
    expect(event).toMatchObject({ status: "processed", processingAttempts: 1, nextRetryAt: null });
    const timeline = await db.select().from(businessTimelineEventsTable).where(eq(businessTimelineEventsTable.domainEventId, eventId!));
    expect(timeline).toHaveLength(1);
  });

  it("retries a failed subscriber without duplicating timeline delivery", async () => {
    const stamp = Date.now();
    const eventType = `test.transient_retry_${stamp}`;
    let calls = 0;
    registerBusinessEventSubscriber([eventType], async () => {
      calls += 1;
      if (calls === 1) throw new Error("transient failure");
    });

    await publishBusinessEvent({
      businessId,
      eventType,
      source: "test",
      payload: { description: "transient retry" },
      dedupeKey: `transient-retry-${stamp}`,
    });
    const [initial] = await db.select().from(businessDomainEventsTable).where(eq(businessDomainEventsTable.dedupeKey, `transient-retry-${stamp}`));
    expect(initial).toMatchObject({ status: "failed", processingAttempts: 1 });
    expect(initial.nextRetryAt).toBeTruthy();
    expect(calls).toBe(1);

    await redriveDueBusinessEvents(100);
    expect(calls).toBe(1);

    await db.update(businessDomainEventsTable).set({ nextRetryAt: new Date(Date.now() - 1000) }).where(eq(businessDomainEventsTable.id, initial.id));
    const result = await redriveDueBusinessEvents(100);
    expect(result.candidates).toBeGreaterThan(0);
    expect(calls).toBe(2);
    const [retried] = await db.select().from(businessDomainEventsTable).where(eq(businessDomainEventsTable.id, initial.id));
    expect(retried).toMatchObject({ status: "processed", processingAttempts: 2, nextRetryAt: null, errorMessage: null });
    const timeline = await db.select().from(businessTimelineEventsTable).where(eq(businessTimelineEventsTable.domainEventId, initial.id));
    expect(timeline).toHaveLength(1);
  });

  it("stops retrying after the bounded attempt ceiling", async () => {
    const stamp = Date.now();
    const eventType = `test.exhausted_retry_${stamp}`;
    let calls = 0;
    registerBusinessEventSubscriber([eventType], async () => {
      calls += 1;
      throw new Error("permanent failure");
    });

    await publishBusinessEvent({
      businessId,
      eventType,
      source: "test",
      payload: { description: "exhausted retry" },
      dedupeKey: `exhausted-retry-${stamp}`,
    });
    const [initial] = await db.select().from(businessDomainEventsTable).where(eq(businessDomainEventsTable.dedupeKey, `exhausted-retry-${stamp}`));
    await db.update(businessDomainEventsTable).set({ processingAttempts: 4, nextRetryAt: new Date(Date.now() - 1000) }).where(eq(businessDomainEventsTable.id, initial.id));

    await redriveDueBusinessEvents(100);
    expect(calls).toBe(2);
    const [exhausted] = await db.select().from(businessDomainEventsTable).where(eq(businessDomainEventsTable.id, initial.id));
    expect(exhausted).toMatchObject({ status: "failed", processingAttempts: 5, nextRetryAt: null });

    await redriveDueBusinessEvents(100);
    expect(calls).toBe(2);
  });
});
