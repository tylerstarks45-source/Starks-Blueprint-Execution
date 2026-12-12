import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq } from "drizzle-orm";
import app from "../app";
import { db, usersTable, capabilityProviders, blueprintsTable } from "@workspace/db";
import { buildUECIOSSummary, CORE_DOMAINS } from "../lib/unified-external-capability/uecios-orchestrator";

const secret = () => process.env["SESSION_SECRET"]!;
const tokenFor = (id: number, tokenVersion: number, role = "USER") => jwt.sign({ sub: id, email: "", role, tokenVersion }, secret());

let userId: number | null = null;
let providerId: string | null = null;

beforeAll(async () => {
  const stamp = Date.now();
  const [user] = await db.insert(usersTable).values({
    email: `phase16_auth_${stamp}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    tokenVersion: 2,
  }).returning({ id: usersTable.id });
  userId = user!.id;
}, 120_000);

afterAll(async () => {
  if (providerId) await db.delete(capabilityProviders).where(eq(capabilityProviders.providerId, providerId));
  if (userId) await db.delete(usersTable).where(eq(usersTable.id, userId));
});

describe("Phase 16 launch hardening", () => {
  it("rejects revoked tokens across the converted legacy route families", async () => {
    const revoked = { Authorization: `Bearer ${tokenFor(userId!, 1)}` };
    const endpoints = [
      "/api/auth/me",
      "/api/notifications",
      "/api/experiences",
      "/api/applications",
      "/api/assets",
      "/api/runtime/session",
      "/api/processes",
      "/api/customers",
      "/api/capabilities/domains",
      "/api/commerce/catalogs",
      "/api/components",
      "/api/canvas",
    ];

    for (const endpoint of endpoints) {
      const response = await request(app).get(endpoint).set(revoked);
      expect(response.status, endpoint).toBe(401);
    }

    const current = { Authorization: `Bearer ${tokenFor(userId!, 2)}` };
    const valid = await request(app).get("/api/notifications").set(current);
    expect(valid.status).toBe(200);

    await db.update(usersTable).set({ active: false }).where(eq(usersTable.id, userId!));
    const suspended = await request(app).get("/api/notifications").set(current);
    expect(suspended.status).toBe(403);
    await db.update(usersTable).set({ active: true }).where(eq(usersTable.id, userId!));
  });

  it("uses the current database role instead of a stale elevated JWT role", async () => {
    const stamp = Date.now();
    const [victim] = await db.insert(usersTable).values({
      email: `phase16_victim_${stamp}@test.internal`,
      role: "USER",
      membershipStatus: "active",
      membershipTier: "starter",
      tokenVersion: 1,
    }).returning({ id: usersTable.id });

    try {
      const staleElevated = { Authorization: `Bearer ${tokenFor(userId!, 2, "ADMIN")}` };
      const response = await request(app).get(`/api/user-memory?userId=${victim!.id}`).set(staleElevated);
      expect(response.status).toBe(403);
    } finally {
      await db.delete(usersTable).where(eq(usersTable.id, victim!.id));
    }
  });

  it("treats revoked credentials as anonymous on public personalized routes", async () => {
    const stamp = Date.now();
    const [blueprint] = await db.insert(blueprintsTable).values({
      slug: `phase16-unapproved-${stamp}`,
      name: "Phase 16 Unapproved Blueprint",
      source: "community",
      reviewStatus: "pending",
      authorUserId: userId!,
    }).returning({ id: blueprintsTable.id });

    try {
      const revoked = await request(app)
        .get(`/api/blueprints/${blueprint!.id}`)
        .set("Authorization", `Bearer ${tokenFor(userId!, 1)}`);
      expect(revoked.status).toBe(404);

      const current = await request(app)
        .get(`/api/blueprints/${blueprint!.id}`)
        .set("Authorization", `Bearer ${tokenFor(userId!, 2)}`);
      expect(current.status).toBe(200);
    } finally {
      await db.delete(blueprintsTable).where(eq(blueprintsTable.id, blueprint!.id));
    }
  });

  it("rejects revoked admin tokens on admin-only routes", async () => {
    const stamp = Date.now();
    const [admin] = await db.insert(usersTable).values({
      email: `phase16_admin_${stamp}@test.internal`,
      role: "ADMIN",
      membershipStatus: "active",
      membershipTier: "starter",
      tokenVersion: 2,
    }).returning({ id: usersTable.id });

    try {
      const revoked = await request(app)
        .get("/api/skills/analytics")
        .set("Authorization", `Bearer ${tokenFor(admin!.id, 1, "ADMIN")}`);
      expect(revoked.status).toBe(401);

      const current = await request(app)
        .get("/api/skills/analytics")
        .set("Authorization", `Bearer ${tokenFor(admin!.id, 2, "ADMIN")}`);
      expect(current.status).toBe(200);
    } finally {
      await db.delete(usersTable).where(eq(usersTable.id, admin!.id));
    }
  });

  it("counts only covered core provider domains and clears missing-domain coverage", async () => {
    const stamp = Date.now();
    providerId = `phase16-provider-${stamp}`;
    try {
      await db.insert(capabilityProviders).values({
        providerId,
        name: "Phase 16 Coverage Provider",
        slug: `phase16-coverage-${stamp}`,
        domains: [...CORE_DOMAINS, "non_core_review_domain"],
        status: "active",
      });

      const summary = await buildUECIOSSummary();
      expect(summary.coveredDomains).toBe(CORE_DOMAINS.length);
      expect(summary.missingDomains).toEqual([]);
      expect(summary.integrationReadiness).toBeGreaterThanOrEqual(40);

      const current = { Authorization: `Bearer ${tokenFor(userId!, 2)}` };
      const registry = await request(app).get("/api/capabilities/registry").set(current);
      expect(registry.status).toBe(200);
      expect(registry.body.summary.coveredDomains).toBe(CORE_DOMAINS.length);
      expect(registry.body.summary.missingDomains).toEqual([]);
    } finally {
      await db.delete(capabilityProviders).where(eq(capabilityProviders.providerId, providerId));
      providerId = null;
    }
  });
});
