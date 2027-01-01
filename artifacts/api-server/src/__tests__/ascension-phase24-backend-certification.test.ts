import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import jwt from "jsonwebtoken";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import app from "../app";
import { buildAscensionBackendCertification } from "../lib/ascension-certification";

const repoRoot = path.resolve(process.cwd(), "..", "..");

async function makeUser(role: "USER" | "ADMIN" = "USER") {
  const stamp = randomUUID();
  const [user] = await db.insert(usersTable).values({
    email: `phase24-${stamp}@test.internal`,
    role,
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1,
    tokenVersion: 1,
  }).returning({ id: usersTable.id });
  return user!.id;
}

function authHeader(userId: number, role: "USER" | "ADMIN" = "USER") {
  return { Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role, tokenVersion: 1 }, process.env.SESSION_SECRET!)}` };
}

describe("ASCENSION Phase 24 backend certification", () => {
  const userIds: number[] = [];

  afterEach(async () => {
    if (userIds.length > 0) await db.delete(usersTable).where(inArray(usersTable.id, userIds));
    userIds.length = 0;
  });

  it("certifies all 25 brains, operational subsystems, contracts, runtime configuration and migration requirements", () => {
    const certification = buildAscensionBackendCertification() as any;
    expect(certification.contractVersion).toBe("ascension.backend-certification.v1");
    expect(certification.status).toBe("certified_controlled_backend_scope");
    expect(certification.failures).toEqual([]);
    expect(certification.brains.requiredCount).toBe(25);
    expect(certification.brains.verifiedCount).toBe(25);
    expect(certification.brains.executableAdapterCount).toBe(25);
    expect(certification.brains.rows).toHaveLength(25);
    for (const row of certification.brains.rows) {
      expect(row.status, `${row.brainId}: ${row.failures?.join("; ")}`).toBe("verified");
      expect(row.registered).toBe(true);
      expect(row.active).toBe(true);
      expect(row.executableAdapter).toBe(true);
      expect(row.inputSchemaPresent).toBe(true);
      expect(row.outputSchemaPresent).toBe(true);
      expect(row.memoryPolicy).toBeTruthy();
      expect(row.supportedTaskClassifications.length).toBeGreaterThan(0);
      expect(row.evaluationSuiteReference).toBeTruthy();
      expect(row.acceptanceEvidencePresent).toBe(true);
      expect(row.implementedCapabilities).toBeGreaterThan(0);
    }
    expect(certification.operationalSubsystems.requiredCount).toBe(certification.operationalSubsystems.rows.length);
    expect(certification.operationalSubsystems.verifiedCount).toBe(certification.operationalSubsystems.rows.length);
    for (const row of certification.operationalSubsystems.rows) {
      expect(row.status, `${row.id}: ${row.failures?.join("; ")}`).toBe("verified");
      expect(row.implementationPaths.length).toBeGreaterThan(0);
      expect(row.acceptanceEvidence.length).toBeGreaterThan(0);
    }
    expect(certification.inventories.capabilities.count).toBe(146);
    expect(certification.inventories.capabilities.rows).toHaveLength(146);
    expect(certification.inventories.extensionPoints.count).toBe(430);
    expect(certification.inventories.extensionPoints.rows).toHaveLength(430);
    expect(certification.inventories.tools.count).toBe(69);
    expect(certification.inventories.tools.rows).toHaveLength(69);
    expect(certification.inventories.tools.rows.every((row: any) => row.implementationState !== "missing_server_executor")).toBe(true);
    expect(certification.inventories.tools.rows.every((row: any) => row.intendedFrontendPlacement.length > 0)).toBe(true);
    expect(certification.brains.rows.every((row: any) => row.intendedFrontendPlacement.length > 0)).toBe(true);
    expect(certification.apiContracts.operationCount).toBeGreaterThan(1600);
    expect(certification.apiContracts.missingScannedOperations).toBe(0);
    expect(certification.frontendIntegrationMatrix.pageCount).toBeGreaterThanOrEqual(12);
    expect(certification.frontendIntegrationMatrix.operationCount).toBe(certification.apiContracts.operationCount);
    expect(certification.eventContracts.map((row: any) => row.contractId)).toEqual(["cognitive.telemetry.v1", "runtime.job-events.v1", "ash-live.websocket.v1", "compute.viewport-rfb.websocket.v1"]);
    expect(certification.eventContracts[0].eventTypes).toContain("brain_task_completed");
    expect(certification.eventContracts[1].eventTypes).toContain("dead_lettered");
    expect(certification.migrationRequirements.journalSynchronized).toBe(true);
    expect(certification.migrationRequirements.migrationFileCount).toBeGreaterThanOrEqual(67);
    expect(certification.boundaries.productionDeployment).toBe(false);
    expect(certification.boundaries.realFinancialTransactions).toBe(false);
    expect(certification.boundaries.liveProviderInferenceClaimed).toBe(false);
  });

  it("keeps the committed machine-readable certification artifact synchronized with the executable backend certification", () => {
    const artifactPath = path.join(repoRoot, "docs/engineering/ascension/phase24/ascension-backend-certification.json");
    const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
    expect(buildAscensionBackendCertification()).toEqual(artifact);
  });

  it("serves the machine-readable certification through the authenticated backend contract without exposing secrets", async () => {
    const regularUserId = await makeUser("USER");
    userIds.push(regularUserId);
    const unauthenticated = await request(app).get("/api/certification/ascension-backend");
    expect(unauthenticated.status).toBe(401);
    const regularUserResponse = await request(app)
      .get("/api/certification/ascension-backend")
      .set(authHeader(regularUserId));
    expect(regularUserResponse.status).toBe(403);

    const adminUserId = await makeUser("ADMIN");
    userIds.push(adminUserId);
    const response = await request(app)
      .get("/api/certification/ascension-backend")
      .set(authHeader(adminUserId, "ADMIN"));
    expect(response.status).toBe(200);
    const secondRead = await request(app)
      .get("/api/certification/ascension-backend")
      .set(authHeader(adminUserId, "ADMIN"));
    const thirdRead = await request(app)
      .get("/api/certification/ascension-backend")
      .set(authHeader(adminUserId, "ADMIN"));
    const fourthRead = await request(app)
      .get("/api/certification/ascension-backend")
      .set(authHeader(adminUserId, "ADMIN"));
    expect(secondRead.status).toBe(200);
    expect(thirdRead.status).toBe(200);
    expect(fourthRead.status).toBe(429);
    expect(response.body.generatedAt).toBeTruthy();
    expect(response.body.certification.contractVersion).toBe("ascension.backend-certification.v1");
    expect(response.body.certification.status).toBe("certified_controlled_backend_scope");
    expect(response.body.certification.brains.verifiedCount).toBe(25);
    expect(response.body.certification.operationalSubsystems.verifiedCount).toBe(response.body.certification.operationalSubsystems.requiredCount);
    const serialized = JSON.stringify(response.body);
    expect(serialized).toContain("DATABASE_URL");
    expect(serialized).not.toContain("certification-fixture-not");
    expect(serialized).not.toMatch(/\bsk-[A-Za-z0-9_-]{20,}|whsec_[A-Za-z0-9]{10,}|rk_live_[A-Za-z0-9]{10,}|sk_live_[A-Za-z0-9]{10,}/);
  });
});
