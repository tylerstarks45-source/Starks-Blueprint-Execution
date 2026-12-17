/** Unified Builder Runtime sessions, drafts, diagnostics and business links are tenant-scoped. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { and, eq, inArray } from "drizzle-orm";
import app from "../app";
import {
  db, usersTable, businessesTable, builderSessions, builderDrafts, builderValidation,
  builderEvents, runtimeRegistry, businessProjects,
} from "@workspace/db";

let victimId: number;
let attackerId: number;
let adminId: number;
let victimBusinessId: number;
let secondVictimBusinessId: number;
const sessionIds: number[] = [];
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `ubre_victim_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `ubre_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `ubre_admin_${stamp}@test.internal`, role: "SUPER_ADMIN", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  victimId = users[0]!.id;
  attackerId = users[1]!.id;
  adminId = users[2]!.id;
  const [business, secondBusiness] = await db.insert(businessesTable).values([
    { ownerId: victimId, name: "Victim Co", businessType: "saas" },
    { ownerId: victimId, name: "Victim Co Two", businessType: "saas" },
  ]).returning({ id: businessesTable.id });
  victimBusinessId = business!.id;
  secondVictimBusinessId = secondBusiness!.id;
}, 120_000);

afterAll(async () => {
  if (sessionIds.length) {
    await db.delete(builderValidation).where(inArray(builderValidation.sessionId, sessionIds));
    await db.delete(builderDrafts).where(inArray(builderDrafts.sessionId, sessionIds));
    await db.delete(builderEvents).where(inArray(builderEvents.sessionId, sessionIds));
    await db.delete(runtimeRegistry).where(inArray(runtimeRegistry.sessionId, sessionIds));
    await db.delete(builderSessions).where(inArray(builderSessions.id, sessionIds));
  }
  await db.delete(businessProjects).where(eq(businessProjects.userId, victimId));
  await db.delete(businessesTable).where(inArray(businessesTable.id, [victimBusinessId, secondVictimBusinessId]));
  await db.delete(usersTable).where(inArray(usersTable.id, [victimId, attackerId, adminId]));
});

async function startSession(userId: number, body: Record<string, unknown> = {}) {
  const res = await request(app).post("/api/runtime/session").set(auth(userId))
    .send({ builderType: "website_builder", ...body });
  if (res.status === 201) sessionIds.push(res.body.sessionId);
  return res;
}

describe("unified builder runtime isolation", () => {
  it("prevents another user from writing drafts or validations into a victim session", async () => {
    const started = await startSession(victimId);
    expect(started.status).toBe(201);
    const sessionId = started.body.sessionId;

    const attackerDraft = await request(app).post("/api/runtime/autosave").set(auth(attackerId))
      .send({ sessionId, builderType: "website_builder", content: { title: "attacker write" } });
    expect(attackerDraft.status).toBe(404);
    expect(await db.select().from(builderDrafts).where(eq(builderDrafts.sessionId, sessionId))).toHaveLength(0);

    const attackerValidation = await request(app).post("/api/runtime/validate").set(auth(attackerId))
      .send({ sessionId, builderType: "website_builder", content: { title: "attacker validation" } });
    expect(attackerValidation.status).toBe(404);
    expect(await db.select().from(builderValidation).where(eq(builderValidation.sessionId, sessionId))).toHaveLength(0);

    const victimDraft = await request(app).post("/api/runtime/autosave").set(auth(victimId))
      .send({ sessionId, builderType: "website_builder", content: { title: "Victim page" } });
    expect(victimDraft.status).toBe(201);

    expect((await request(app).get(`/api/runtime/drafts?sessionId=${sessionId}`).set(auth(attackerId))).body).toEqual([]);
    const attackerHistory = await request(app).get(`/api/runtime/history?sessionId=${sessionId}`).set(auth(attackerId));
    expect(attackerHistory.status).toBe(200);
    expect(attackerHistory.body).toEqual([]);
    expect((await request(app).post("/api/runtime/undo").set(auth(attackerId)).send({ sessionId })).body).toMatchObject({ success: false });
    expect((await request(app).post("/api/runtime/redo").set(auth(attackerId)).send({ sessionId })).body).toMatchObject({ success: false });

    const victimDrafts = await request(app).get(`/api/runtime/drafts?sessionId=${sessionId}`).set(auth(victimId));
    expect(victimDrafts.body).toHaveLength(1);
    expect(victimDrafts.body[0].content).toMatchObject({ title: "Victim page" });
  });

  it("does not let a session link to another tenant's business", async () => {
    const stolen = await startSession(attackerId, { businessId: victimBusinessId });
    expect(stolen.status).toBe(404);
    expect(stolen.body.error).toBe("Business not found");

    const owned = await startSession(victimId, { businessId: victimBusinessId });
    expect(owned.status).toBe(201);
    const [session] = await db.select().from(builderSessions).where(and(eq(builderSessions.id, owned.body.sessionId), eq(builderSessions.userId, victimId)));
    expect(session).toMatchObject({ businessId: victimBusinessId });
  });

  it("derives builder business context from projects and rejects cross-business project binding", async () => {
    const [project] = await db.insert(businessProjects).values({
      userId: victimId,
      businessId: victimBusinessId,
      projectName: "Victim scoped project",
      projectType: "website",
    }).returning({ id: businessProjects.id });

    const mismatch = await startSession(victimId, { businessId: secondVictimBusinessId, projectId: project!.id });
    expect(mismatch.status).toBe(404);
    expect(mismatch.body.error).toBe("Project is outside the selected business context");

    const derived = await startSession(victimId, { projectId: project!.id });
    expect(derived.status).toBe(201);
    const [session] = await db.select().from(builderSessions).where(eq(builderSessions.id, derived.body.sessionId));
    expect(session).toMatchObject({ businessId: victimBusinessId, projectId: project!.id });
    expect((session!.metadata as { businessContext?: { businessId?: number; contractVersion?: string } }).businessContext)
      .toMatchObject({ businessId: victimBusinessId, contractVersion: "business-context/v1" });
  });

  it("keeps runtime operational telemetry behind admin authorization", async () => {
    const workerHealth = await request(app).get("/api/runtime/health");
    expect(workerHealth.status).toBe(200);
    expect(workerHealth.body).toMatchObject({ worker: "running" });
    for (const path of ["snapshots", "diagnostics", "builder-health"]) {
      expect((await request(app).get(`/api/runtime/${path}`)).status).toBe(401);
      expect((await request(app).get(`/api/runtime/${path}`).set(auth(attackerId))).status).toBe(403);
      expect((await request(app).get(`/api/runtime/${path}`).set(auth(adminId))).status).toBe(200);
    }
  });
});
