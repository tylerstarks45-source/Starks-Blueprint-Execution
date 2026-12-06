/** Universal Execution sessions, evidence, timelines, controls and registries are tenant-scoped. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq, inArray } from "drizzle-orm";
import app from "../app";
import {
  db, usersTable, businessesTable, executionSessions, executionNodes, executionEvents,
  executionEvidence, executionTimelines, executionRegistry,
} from "@workspace/db";

let victimId: number;
let attackerId: number;
let businessId: number;
const sessionId = `esess-test-${Date.now()}`;
const nodeId = `enode-test-${Date.now()}`;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `ue_victim_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `ue_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  victimId = users[0]!.id;
  attackerId = users[1]!.id;
  const [business] = await db.insert(businessesTable).values({ ownerId: victimId, name: "UE Victim Co", businessType: "saas" }).returning({ id: businessesTable.id });
  businessId = business!.id;
  await db.insert(executionSessions).values({ id: sessionId, businessId, userId: victimId, status: "running", nodeCount: 1 });
  await db.insert(executionNodes).values({ id: nodeId, sessionId, businessId, nodeTitle: "Victim node" });
  await db.insert(executionEvents).values({ id: `ee-test-${stamp}`, sessionId, businessId, eventType: "session_started", eventDescription: "secret execution event" });
  await db.insert(executionEvidence).values({ id: `ev-test-${stamp}`, sessionId, nodeId, businessId, evidenceType: "outputs", evidenceData: { secret: "victim output" } });
  await db.insert(executionTimelines).values({ id: `tl-test-${stamp}`, sessionId, businessId, nodeCount: 1 });
  await db.insert(executionRegistry).values({ id: `er-test-${stamp}`, businessId, latestSessionId: sessionId });
}, 120_000);

afterAll(async () => {
  await db.delete(executionRegistry).where(eq(executionRegistry.businessId, businessId));
  await db.delete(executionTimelines).where(eq(executionTimelines.sessionId, sessionId));
  await db.delete(executionEvidence).where(eq(executionEvidence.sessionId, sessionId));
  await db.delete(executionEvents).where(eq(executionEvents.sessionId, sessionId));
  await db.delete(executionNodes).where(eq(executionNodes.sessionId, sessionId));
  await db.delete(executionSessions).where(eq(executionSessions.id, sessionId));
  await db.delete(businessesTable).where(eq(businessesTable.id, businessId));
  await db.delete(usersTable).where(inArray(usersTable.id, [victimId, attackerId]));
});

describe("universal execution isolation", () => {
  it("does not expose or hand control of victim sessions to another tenant", async () => {
    for (const [method, path] of [
      ["get", `/api/universal-execution/sessions/${sessionId}`],
      ["post", `/api/universal-execution/sessions/${sessionId}/pause`],
      ["post", `/api/universal-execution/sessions/${sessionId}/resume`],
      ["post", `/api/universal-execution/sessions/${sessionId}/cancel`],
      ["get", `/api/universal-execution/sessions/${sessionId}/events`],
      ["get", `/api/universal-execution/sessions/${sessionId}/evidence`],
      ["get", `/api/universal-execution/sessions/${sessionId}/timeline`],
    ] as const) {
      const res = await (request(app) as any)[method](path).set(auth(attackerId));
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect((await request(app).get(`/api/universal-execution/businesses/${businessId}/registry`).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).post(`/api/universal-execution/execute/${businessId}`).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).get(`/api/universal-execution/sessions/${sessionId}`).set(auth(victimId))).status).toBe(200);
  });
});
