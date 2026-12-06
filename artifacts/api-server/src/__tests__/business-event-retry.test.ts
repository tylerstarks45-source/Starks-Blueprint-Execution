/** Durable business-event outbox retry: lost post-commit processing is redriven, retries are bounded, and timeline delivery stays idempotent. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  db, usersTable, businessesTable, businessDomainEventsTable, businessTimelineEventsTable, auditTrailEntriesTable,
} from "@workspace/db";
import {
  publishBusinessEvent,
  publishBusinessEventTx,
  redriveDueBusinessEvents,
  registerBusinessEventSubscriber,
  processBusinessEvent,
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

  it("redrives legacy failed events that predate retry deadlines", async () => {
    const stamp = Date.now();
    const [legacy] = await db.insert(businessDomainEventsTable).values({
      businessId,
      eventType: `test.legacy_failed_${stamp}`,
      source: "test",
      payload: { description: "legacy failed recovery" },
      dedupeKey: `legacy-failed-${stamp}`,
      status: "failed",
      processingAttempts: 1,
      nextRetryAt: null,
      ownerUserId: userId,
      sourceEngine: "test",
    }).returning({ id: businessDomainEventsTable.id });

    const result = await redriveDueBusinessEvents(100);
    expect(result.candidates).toBeGreaterThan(0);
    const [recovered] = await db.select().from(businessDomainEventsTable).where(eq(businessDomainEventsTable.id, legacy!.id));
    expect(recovered.status).toBe("processed");
    expect(await db.select().from(businessTimelineEventsTable).where(eq(businessTimelineEventsTable.domainEventId, legacy!.id))).toHaveLength(1);
  });

  it("links an unambiguous legacy timeline row instead of duplicating it on retry", async () => {
    const stamp = Date.now();
    const occurredAt = new Date();
    const eventType = `test.legacy_linked_${stamp}`;
    const [event] = await db.insert(businessDomainEventsTable).values({
      businessId,
      eventType,
      source: "test",
      payload: { description: "legacy linked recovery" },
      dedupeKey: `legacy-linked-${stamp}`,
      status: "failed",
      processingAttempts: 1,
      nextRetryAt: null,
      ownerUserId: userId,
      sourceEngine: "test",
      createdAt: occurredAt,
    }).returning({ id: businessDomainEventsTable.id });
    await db.insert(businessTimelineEventsTable).values({
      businessId,
      eventType,
      source: "test",
      description: "legacy linked recovery",
      trigger: eventType,
      relatedObjects: {},
      domainEventId: null,
      ownerUserId: userId,
      sourceEngine: "test",
      occurredAt,
    });

    const beforeRows = await db.select().from(businessTimelineEventsTable).where(eq(businessTimelineEventsTable.businessId, businessId));
    const beforeCount = beforeRows.filter((row) => row.eventType === eventType).length;
    expect(beforeCount).toBe(1);

    // PostgreSQL stores event timestamps at microsecond precision, while the
    // original writer copied them through JavaScript Date at millisecond
    // precision. Keep the fixture honest instead of passing the same JS Date
    // to both rows.
    await db.execute(sql`update "business_domain_events" set "created_at" = ${occurredAt}::timestamptz + interval '456 microseconds' where "id" = ${event!.id}`);

    const migrationSql = readFileSync(path.resolve(process.cwd(), "../../lib/db/drizzle/0020_recover_legacy_business_events.sql"), "utf8");
    const linkStatement = migrationSql.split("--> statement-breakpoint")[0]!;
    expect(linkStatement).toContain("WITH legacy_matches");
    await db.execute(linkStatement as any);
    const linkedBeforeRetry = (await db.select().from(businessTimelineEventsTable).where(eq(businessTimelineEventsTable.businessId, businessId)))
      .filter((row) => row.eventType === eventType);
    expect(linkedBeforeRetry).toHaveLength(1);
    expect(linkedBeforeRetry[0]!.domainEventId).toBe(event!.id);

    const result = await redriveDueBusinessEvents(100);
    expect(result.candidates).toBeGreaterThan(0);
    const [recovered] = await db.select().from(businessDomainEventsTable).where(eq(businessDomainEventsTable.id, event!.id));
    expect(recovered.status).toBe("processed");
    const rows = await db.select().from(businessTimelineEventsTable).where(eq(businessTimelineEventsTable.businessId, businessId));
    const matching = rows.filter((row) => row.eventType === eventType);
    expect(matching).toHaveLength(1);
    expect(matching[0]!.domainEventId).toBe(event!.id);
  });

  it("replays distinct events that share a timeline signature when no legacy row exists", async () => {
    const stamp = Date.now();
    const occurredAt = new Date();
    const eventType = `test.shared_signature_${stamp}`;
    for (const suffix of ["a", "b"]) {
      await db.insert(businessDomainEventsTable).values({
        businessId,
        eventType,
        source: "test",
        payload: { description: "shared signature replay" },
        dedupeKey: `shared-signature-${suffix}-${stamp}`,
        status: "failed",
        processingAttempts: 1,
        nextRetryAt: null,
        ownerUserId: userId,
        sourceEngine: "test",
        createdAt: occurredAt,
      });
    }

    await redriveDueBusinessEvents(100);
    const rows = (await db.select().from(businessTimelineEventsTable).where(eq(businessTimelineEventsTable.businessId, businessId)))
      .filter((row) => row.eventType === eventType);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.domainEventId)).size).toBe(2);
  });

  it("does not claim one legacy timeline row when multiple matching events exist", async () => {
    const stamp = Date.now();
    const occurredAt = new Date();
    const eventType = `test.legacy_event_ambiguous_${stamp}`;
    const values = (dedupeKey: string, status: string) => ({
      businessId,
      eventType,
      source: "test",
      payload: { description: "multi-event legacy recovery" },
      dedupeKey,
      status,
      processingAttempts: 1,
      nextRetryAt: status === "failed" ? null : null,
      processedAt: status === "processed" ? occurredAt : null,
      ownerUserId: userId,
      sourceEngine: "test",
      createdAt: occurredAt,
    });
    const [first] = await db.insert(businessDomainEventsTable).values(values(`legacy-multi-a-${stamp}`, "processed")).returning({ id: businessDomainEventsTable.id });
    const [second] = await db.insert(businessDomainEventsTable).values(values(`legacy-multi-b-${stamp}`, "failed")).returning({ id: businessDomainEventsTable.id });
    await db.insert(businessTimelineEventsTable).values({
      businessId,
      eventType,
      source: "test",
      description: "multi-event legacy recovery",
      trigger: eventType,
      relatedObjects: {},
      domainEventId: null,
      ownerUserId: userId,
      sourceEngine: "test",
      occurredAt,
    });

    await redriveDueBusinessEvents(100);
    const [failed] = await db.select().from(businessDomainEventsTable).where(eq(businessDomainEventsTable.id, second!.id));
    expect(failed.status).toBe("failed");
    expect(failed.errorMessage).toContain("Ambiguous legacy timeline rows");
    const rows = (await db.select().from(businessTimelineEventsTable).where(eq(businessTimelineEventsTable.businessId, businessId)))
      .filter((row) => row.eventType === eventType);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.domainEventId).toBeNull();
    expect(first).toBeTruthy();
  });

  it("does not guess when multiple identical legacy timeline rows are ambiguous", async () => {
    const stamp = Date.now();
    const occurredAt = new Date();
    const eventType = `test.legacy_ambiguous_${stamp}`;
    const [event] = await db.insert(businessDomainEventsTable).values({
      businessId,
      eventType,
      source: "test",
      payload: { description: "ambiguous legacy recovery" },
      dedupeKey: `legacy-ambiguous-${stamp}`,
      status: "failed",
      processingAttempts: 1,
      nextRetryAt: null,
      ownerUserId: userId,
      sourceEngine: "test",
      createdAt: occurredAt,
    }).returning({ id: businessDomainEventsTable.id });
    for (let i = 0; i < 2; i++) {
      await db.insert(businessTimelineEventsTable).values({
        businessId,
        eventType,
        source: "test",
        description: "ambiguous legacy recovery",
        trigger: eventType,
        relatedObjects: {},
        domainEventId: null,
        ownerUserId: userId,
        sourceEngine: "test",
        occurredAt,
      });
    }

    await redriveDueBusinessEvents(100);
    const [failed] = await db.select().from(businessDomainEventsTable).where(eq(businessDomainEventsTable.id, event!.id));
    expect(failed.status).toBe("failed");
    expect(failed.errorMessage).toContain("Ambiguous legacy timeline rows");
    const rows = await db.select().from(businessTimelineEventsTable).where(eq(businessTimelineEventsTable.businessId, businessId));
    expect(rows.filter((row) => row.eventType === eventType)).toHaveLength(2);
  });

  it("keeps timeline insertion and audit recording atomic across retries", async () => {
    const stamp = Date.now();
    const eventId = await publishBusinessEventTx(db, {
      businessId,
      eventType: `test.audit_atomic_${stamp}`,
      source: "test",
      payload: { description: "audit atomic retry" },
      dedupeKey: `audit-atomic-${stamp}`,
    });
    expect(eventId).toBeTruthy();

    await db.execute(`CREATE OR REPLACE FUNCTION fail_timeline_audit_for_test() RETURNS trigger AS $func$
      BEGIN
        IF NEW.record_table = 'business_timeline_events' AND NEW.business_id = ${businessId} THEN
          RAISE EXCEPTION 'forced audit failure';
        END IF;
        RETURN NEW;
      END;
      $func$ LANGUAGE plpgsql` as any);
    await db.execute(`DROP TRIGGER IF EXISTS fail_timeline_audit_for_test ON audit_trail_entries` as any);
    await db.execute(`CREATE TRIGGER fail_timeline_audit_for_test BEFORE INSERT ON audit_trail_entries FOR EACH ROW EXECUTE FUNCTION fail_timeline_audit_for_test()` as any);

    try {
      await processBusinessEvent(eventId!);
      const [failed] = await db.select().from(businessDomainEventsTable).where(eq(businessDomainEventsTable.id, eventId!));
      expect(failed.status).toBe("failed");
      expect(await db.select().from(businessTimelineEventsTable).where(eq(businessTimelineEventsTable.domainEventId, eventId!))).toHaveLength(0);
    } finally {
      await db.execute(`DROP TRIGGER IF EXISTS fail_timeline_audit_for_test ON audit_trail_entries` as any);
      await db.execute(`DROP FUNCTION IF EXISTS fail_timeline_audit_for_test()` as any);
    }

    await db.update(businessDomainEventsTable).set({ nextRetryAt: new Date(Date.now() - 1000) }).where(eq(businessDomainEventsTable.id, eventId!));
    await processBusinessEvent(eventId!);
    const [processed] = await db.select().from(businessDomainEventsTable).where(eq(businessDomainEventsTable.id, eventId!));
    expect(processed.status).toBe("processed");
    const timeline = await db.select().from(businessTimelineEventsTable).where(eq(businessTimelineEventsTable.domainEventId, eventId!));
    expect(timeline).toHaveLength(1);
    const audits = await db.select().from(auditTrailEntriesTable).where(eq(auditTrailEntriesTable.recordId, timeline[0]!.id));
    expect(audits.filter((a) => a.recordTable === "business_timeline_events")).toHaveLength(1);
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
