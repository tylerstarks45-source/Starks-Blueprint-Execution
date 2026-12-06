/** Authority, risk, and simulation intelligence records are tenant-scoped at their intended API paths. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq, inArray } from "drizzle-orm";
import app from "../app";
import {
  db, usersTable, businessesTable, authorityReports, executionRiskReports, executionSimulationReports, executiveExecutionsTable,
} from "@workspace/db";

let victimId: number;
let attackerId: number;
let businessId: number;
const stamp = Date.now();
const ids = { authority: `ar-test-${stamp}`, risk: `rk-test-${stamp}`, simulation: `sim-test-${stamp}` };
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const users = await db.insert(usersTable).values([
    { email: `ei_victim_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `ei_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  victimId = users[0]!.id;
  attackerId = users[1]!.id;
  const [business] = await db.insert(businessesTable).values({ ownerId: victimId, name: "EI Victim Co", businessType: "saas" }).returning({ id: businessesTable.id });
  businessId = business!.id;
  await db.insert(authorityReports).values({ id: ids.authority, businessId, userId: victimId });
  await db.insert(executionRiskReports).values({ id: ids.risk, businessId, userId: victimId });
  await db.insert(executionSimulationReports).values({ id: ids.simulation, businessId, userId: victimId });
}, 120_000);

afterAll(async () => {
  await db.delete(authorityReports).where(eq(authorityReports.id, ids.authority));
  await db.delete(executionRiskReports).where(eq(executionRiskReports.id, ids.risk));
  await db.delete(executionSimulationReports).where(eq(executionSimulationReports.id, ids.simulation));
  await db.delete(businessesTable).where(eq(businessesTable.id, businessId));
  await db.delete(usersTable).where(inArray(usersTable.id, [victimId, attackerId]));
});

describe("execution intelligence isolation", () => {
  it("hides victim authority, risk and simulation records from another tenant", async () => {
    const paths = [
      `/api/authority-resolution/reports/${ids.authority}`,
      `/api/authority-resolution/reports/${ids.authority}/snapshots`,
      `/api/authority-resolution/businesses/${businessId}/reports`,
      `/api/authority-resolution/businesses/${businessId}/registry`,
      `/api/execution-risk/reports/${ids.risk}`,
      `/api/execution-risk/plans/${ids.risk}/risk`,
      `/api/execution-risk/plans/${ids.risk}/mitigations`,
      `/api/execution-risk/plans/${ids.risk}/safety`,
      `/api/execution-risk/plans/${ids.risk}/reversibility`,
      `/api/execution-risk/businesses/${businessId}/reports`,
      `/api/execution-simulation/reports/${ids.simulation}`,
      `/api/execution-simulation/reports/${ids.simulation}/scenarios`,
      `/api/execution-simulation/reports/${ids.simulation}/outcomes`,
      `/api/execution-simulation/reports/${ids.simulation}/state-changes`,
      `/api/execution-simulation/reports/${ids.simulation}/rollback`,
      `/api/execution-simulation/businesses/${businessId}/reports`,
    ];
    for (const path of paths) {
      expect((await request(app).get(path).set(auth(attackerId))).status, path).toBe(404);
    }
    expect((await request(app).post(`/api/authority-resolution/resolve/${businessId}`).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).post(`/api/execution-risk/assess-risk/${businessId}`).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).post(`/api/execution-simulation/simulate-execution/${businessId}`).set(auth(attackerId))).status).toBe(404);

    expect((await request(app).get(`/api/authority-resolution/reports/${ids.authority}`).set(auth(victimId))).status).toBe(200);
    expect((await request(app).get(`/api/execution-risk/reports/${ids.risk}`).set(auth(victimId))).status).toBe(200);
    expect((await request(app).get(`/api/execution-simulation/reports/${ids.simulation}`).set(auth(victimId))).status).toBe(200);
  });

  it("does not let request bodies forge executive execution ownership", async () => {
    const created = await request(app).post("/api/executive-execution").set(auth(attackerId)).send({ userId: victimId, metadata: { test: true } });
    expect(created.status).toBe(201);
    expect(created.body.execution.userId).toBe(attackerId);
    await db.delete(executiveExecutionsTable).where(eq(executiveExecutionsTable.id, created.body.execution.id));
  });
});
