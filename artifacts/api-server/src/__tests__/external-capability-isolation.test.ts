/** External-capability operational data and sync jobs are tenant-scoped. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { inArray } from "drizzle-orm";
import app from "../app";
import { db, usersTable, providerHealth, providerDiagnostics } from "@workspace/db";
import { buildUECIOSSummary } from "../lib/unified-external-capability/uecios-orchestrator";

let victimId: number;
let attackerId: number;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `cap_victim_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `cap_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  victimId = users[0]!.id;
  attackerId = users[1]!.id;
  await db.insert(providerHealth).values({ healthId: `health-${stamp}`, providerId: "victim-provider", connectionId: `conn-victim-${stamp}`, userId: victimId, healthStatus: "degraded" });
  await db.insert(providerDiagnostics).values({ diagnosticId: `diag-${stamp}`, providerId: "victim-provider", connectionId: `conn-victim-${stamp}`, userId: victimId, engineName: "test", severity: "critical", category: "auth_failure", title: "victim secret operational detail" });
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [victimId, attackerId]));
});

describe("external capability tenant isolation", () => {
  it("hides victim operational data and rejects sync jobs for victim connections", async () => {
    const health = await request(app).get("/api/capabilities/health").set(auth(attackerId));
    expect(health.status).toBe(200);
    expect(JSON.stringify(health.body)).not.toContain("victim-provider");

    const diagnostics = await request(app).get("/api/capabilities/diagnostics").set(auth(attackerId));
    expect(diagnostics.status).toBe(200);
    expect(JSON.stringify(diagnostics.body)).not.toContain("victim secret operational detail");

    const made = await request(app).post("/api/capabilities/connections").set(auth(victimId)).send({ providerId: "victim-provider" });
    expect(made.status).toBe(200);
    const connectionId = made.body.connection.connectionId as string;
    const sync = await request(app).post("/api/capabilities/sync").set(auth(attackerId)).send({ providerId: "victim-provider", connectionId });
    expect(sync.status).toBe(404);

    const attackerSummary = await buildUECIOSSummary(attackerId);
    expect(attackerSummary.activeConnections).toBe(0);
    expect(attackerSummary.degradedProviders).toBe(0);
  });
});
