import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";
import request from "supertest";
import { and, eq, inArray, sql } from "drizzle-orm";
import app from "../app";
import {
  canonicalCapabilitiesTable,
  canonicalCapabilityAliasesTable,
  capabilityReuseDecisionsTable,
  capabilityRequestsTable,
  businessesTable,
  db,
  usersTable,
} from "@workspace/db";
import {
  assessCapabilityReuse,
  canonicalCapabilityRegistryMetadata,
  getCanonicalCapability,
  listCapabilityReuseDecisions,
  recordCapabilityReuseDecision,
  registerCanonicalCapability,
  resolveCanonicalCapability,
  searchCanonicalCapabilities,
  syncCanonicalCapabilityRegistry,
  validateCanonicalCapabilityRegistry,
} from "../lib/canonical-capabilities";
import { CANONICAL_CAPABILITY_SEED } from "../lib/canonical-capabilities/reconciliation-seed";
import { requestMissingCapabilities } from "../lib/capabilities";
import { ALL_TOOL_DEFS } from "../lib/ash-agent/tools";

async function makeUser(prefix: string, role: "USER" | "ADMIN" = "USER"): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `phasea-${prefix}-${randomUUID()}@test.internal`,
    role,
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1_000,
  }).returning({ id: usersTable.id });
  return user!.id;
}

function as(userId: number, role: "USER" | "ADMIN" = "USER") {
  return { Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role, tokenVersion: 1 }, process.env.SESSION_SECRET!)}` };
}

describe("ASCENSION final Phase A canonical capability governance", () => {
  it("seeds the reconciliation inventory idempotently with stable typed identities and aliases", async () => {
    const first = await syncCanonicalCapabilityRegistry("phasea-test");
    const second = await syncCanonicalCapabilityRegistry("phasea-test");
    expect(first.seedCount).toBe(466);
    expect(second.inserted).toBe(0);
    expect(second.updated).toBe(0);

    const [counts] = await db.select({ count: sql<number>`count(*)::int` }).from(canonicalCapabilitiesTable);
    expect(counts!.count).toBeGreaterThanOrEqual(466);
    const seedCanonicalIds = CANONICAL_CAPABILITY_SEED.map((row) => row.canonicalId);
    const rows = await db.select({ recordType: canonicalCapabilitiesTable.recordType, count: sql<number>`count(*)::int` })
      .from(canonicalCapabilitiesTable)
      .where(inArray(canonicalCapabilitiesTable.canonicalId, seedCanonicalIds))
      .groupBy(canonicalCapabilitiesTable.recordType);
    const byType = Object.fromEntries(rows.map((row) => [row.recordType, row.count]));
    expect(byType).toMatchObject({
      cognitive_capability: 146,
      backend_feature_capability: 155,
      internal_subsystem: 140,
      nexus_business_capability: 10,
      shared_infrastructure: 15,
    });
    const [aliasCount] = await db.select({ count: sql<number>`count(*)::int` }).from(canonicalCapabilityAliasesTable);
    expect(aliasCount!.count).toBeGreaterThan(463);
  }, 120_000);

  it("resolves canonical capabilities and historical aliases without treating ambiguity as a single owner", async () => {
    const matches = await searchCanonicalCapabilities({ query: "durable job coordination", includeInternal: true, limit: 5 });
    expect(matches[0]?.canonicalId).toBe("cognitive-capability:automation-execution-brain:durable-job-coordination");
    expect(matches[0]?.searchScoreBasisPoints).toBe(10_000);

    const exact = await getCanonicalCapability("cognitive-capability:automation-execution-brain:durable-job-coordination");
    expect(exact?.responsibleBrainOrSystem).toBe("automation-execution-brain");
    expect(exact?.requiredPermissions).toContain("brain:automation-execution-brain");

    const ambiguous = await resolveCanonicalCapability("business-analysis");
    expect(ambiguous.status).toBe("ambiguous");
    if (ambiguous.status === "ambiguous") expect(ambiguous.canonicalIds.length).toBeGreaterThan(1);
    expect(await getCanonicalCapability("business-analysis")).toBeNull();
    const ambiguousAssessment = await assessCapabilityReuse({ objective: "Analyze an unfamiliar business model.", proposedCapabilityName: "business-analysis" });
    expect(ambiguousAssessment.outcome).toBe("review_required");
    expect(ambiguousAssessment.canonicalId).toBeNull();
    expect(ambiguousAssessment.canonicalCapabilityDbId).toBeNull();
  });

  it("records reuse, extension, new-implementation and review-required decisions with idempotent replay", async () => {
    const userId = await makeUser("reuse");
    const reuse = await recordCapabilityReuseDecision({
      userId,
      requester: "ash",
      objective: "Coordinate durable runtime work without duplicating infrastructure",
      proposedCapabilityName: "durable job coordination",
      idempotencyKey: `reuse-${randomUUID()}`,
    });
    expect(reuse.assessment.outcome).toBe("reuse");
    expect(reuse.assessment.canonicalId).toBe("cognitive-capability:automation-execution-brain:durable-job-coordination");

    const replayKey = `replay-${randomUUID()}`;
    const original = await recordCapabilityReuseDecision({
      userId,
      requester: "omega",
      objective: "Research durable execution",
      proposedCapabilityName: "durable job coordination",
      idempotencyKey: replayKey,
    });
    const replay = await recordCapabilityReuseDecision({
      userId,
      requester: "omega",
      objective: "Research durable execution",
      proposedCapabilityName: "durable job coordination",
      idempotencyKey: replayKey,
    });
    expect(replay.idempotentReplay).toBe(true);
    expect((replay.decision as { decisionId?: string }).decisionId).toBe((original.decision as { decisionId?: string }).decisionId);

    const systemKey = `system-${randomUUID()}`;
    const systemOriginal = await recordCapabilityReuseDecision({ requester: "system", objective: "System governance probe", proposedCapabilityName: "zzqxx system capability", newImplementationReason: "controlled fixture", idempotencyKey: systemKey });
    const systemReplay = await recordCapabilityReuseDecision({ requester: "system", objective: "System governance probe", proposedCapabilityName: "zzqxx system capability", newImplementationReason: "controlled fixture", idempotencyKey: systemKey });
    expect(systemReplay.idempotentReplay).toBe(true);
    expect((systemReplay.decision as { decisionId?: string }).decisionId).toBe((systemOriginal.decision as { decisionId?: string }).decisionId);

    const blocked = await assessCapabilityReuse({
      objective: "zzqxx unfamiliar objective",
      proposedCapabilityName: "zzqxx completely unfamiliar operational capability",
    });
    expect(blocked.outcome).toBe("review_required");
    expect(blocked.canonicalId).toBeNull();

    const genuinelyNew = await assessCapabilityReuse({
      objective: "zzqxx unfamiliar objective",
      proposedCapabilityName: "zzqxx completely unfamiliar operational capability",
      newImplementationReason: "Controlled fixture proves no existing implementation provides the required interface.",
    });
    expect(genuinelyNew.outcome).toBe("new_implementation");
  });

  it("integrates reuse-before-build into ASH missing-capability requests", async () => {
    const userId = await makeUser("ash-policy");
    const key = `zzqxx_missing_${randomUUID().slice(0, 8)}`;
    const created = await requestMissingCapabilities(userId, [key], { reason: "Controlled Phase A capability-governance test" });
    expect(created).toHaveLength(1);
    const [request] = await db.select().from(capabilityRequestsTable).where(and(
      eq(capabilityRequestsTable.userId, userId),
      eq(capabilityRequestsTable.capability, key),
    ));
    expect(request?.status).toBe("open");
    const decisions = await listCapabilityReuseDecisions(userId, 10);
    expect(decisions.some((row) => row.proposedCapabilityName === key)).toBe(true);
    const [stored] = await db.select().from(capabilityReuseDecisionsTable).where(and(
      eq(capabilityReuseDecisionsTable.userId, userId),
      eq(capabilityReuseDecisionsTable.proposedCapabilityName, key),
    ));
    expect(stored?.searchEvidence).toHaveProperty("registryVersion");
  });

  it("serves governed discovery, detail, reuse decisions and admin validation through authenticated API contracts", async () => {
    const userId = await makeUser("api");
    const adminId = await makeUser("api-admin", "ADMIN");
    expect((await request(app).get("/api/canonical-capabilities")).status).toBe(401);

    const search = await request(app).get("/api/canonical-capabilities?q=durable%20job%20coordination&limit=3").set(as(userId));
    expect(search.status).toBe(200);
    expect(search.body.metadata).toMatchObject({ seedCount: 466, reuseBeforeBuildRequired: true });
    expect(search.body.capabilities[0]).toMatchObject({ canonicalId: "cognitive-capability:automation-execution-brain:durable-job-coordination" });

    const detail = await request(app).get(`/api/canonical-capabilities/${encodeURIComponent("cognitive-capability:automation-execution-brain:durable-job-coordination")}`).set(as(userId));
    expect(detail.status).toBe(200);
    expect(detail.body.capability.aliases).toContain("durable-job-coordination");
    expect(detail.body.capability.implementationEntryPoints).toBeUndefined();

    const ambiguous = await request(app).get("/api/canonical-capabilities/business-analysis").set(as(userId));
    expect(ambiguous.status).toBe(409);
    expect(ambiguous.body.canonicalIds.length).toBeGreaterThan(1);

    const idempotencyKey = `api-${randomUUID()}`;
    const body = {
      objective: "Coordinate durable runtime work in a controlled test",
      proposedCapabilityName: "durable job coordination",
      idempotencyKey,
    };
    const first = await request(app).post("/api/canonical-capability-reuse-decisions").set(as(userId)).send(body);
    expect(first.status).toBe(201);
    expect(first.body.assessment.outcome).toBe("reuse");
    const replay = await request(app).post("/api/canonical-capability-reuse-decisions").set(as(userId)).send(body);
    expect(replay.status).toBe(200);
    expect(replay.body.idempotentReplay).toBe(true);

    const otherUserId = await makeUser("api-other");
    const [otherBusiness] = await db.insert(businessesTable).values({ ownerId: otherUserId, name: `phasea-other-${randomUUID()}` }).returning({ id: businessesTable.id });
    const crossTenant = await request(app).post("/api/canonical-capability-reuse-decisions").set(as(userId)).send({ ...body, businessId: otherBusiness!.id, idempotencyKey: `cross-${randomUUID()}` });
    expect(crossTenant.status).toBe(403);

    expect((await request(app).get("/api/canonical-capability-registry/validation").set(as(userId))).status).toBe(403);
    const validation = await request(app).get("/api/canonical-capability-registry/validation").set(as(adminId, "ADMIN"));
    expect(validation.status).toBe(200);
    expect(validation.body.validation).toMatchObject({ passed: true, checkedSeedCount: 466, violations: [] });
  });

  it("registers newly approved capabilities without overwriting stable identities", async () => {
    const seed = {
      canonicalId: "backend-feature-capability:phasea-controlled-registration-fixture",
      recordType: "backend_feature_capability",
      name: "Phase A controlled registration fixture",
      description: "Controlled fixture proving approved new capabilities can be registered after reuse review.",
      aliases: ["controlled registration fixture"],
      originalProgram: "ASCENSION Final Phase A test",
      authoritativeOwner: "canonical-capability-governance",
      responsibleBrainOrSystem: "canonical-capability-governance",
      implementationEntryPoints: ["artifacts/api-server/src/__tests__/ascension-final-phasea-canonical-capabilities.test.ts::registration-fixture"],
      consumingBrains: [],
      ashTools: [],
      apiOperations: [],
      requiredPermissions: ["authenticated_user"],
      modelRequirements: {},
      databaseDependencies: ["canonicalCapabilitiesTable"],
      workerDependencies: [],
      resourceAccountingRequirements: { customerAttributable: "no", strictNexusRequired: false },
      operationalMaturity: "implemented_controlled_verified",
      controlledEvidence: ["ascension-final-phasea-canonical-capabilities.test.ts"],
      liveEvidence: [],
      knownLimitations: ["Fixture is not a production capability."],
      frontendIntegrationRequirements: [],
      sourceIdentity: { fixture: true },
      version: "test/v1",
    };
    const first = await registerCanonicalCapability(seed, "phasea-test");
    expect(first.created).toBe(true);
    expect(first.capability.canonicalId).toBe(seed.canonicalId);
    const replay = await registerCanonicalCapability(seed, "phasea-test");
    expect(replay.created).toBe(false);
    await expect(registerCanonicalCapability({ ...seed, description: "conflicting implementation" }, "phasea-test")).rejects.toThrow("Canonical capability identifier conflict");
    const found = await searchCanonicalCapabilities({ query: "controlled registration fixture", includeInternal: false, limit: 2 });
    expect(found[0]?.canonicalId).toBe(seed.canonicalId);
  });

  it("validates seed ownership, OpenRouter-only inference declarations and duplicate-prevention invariants", async () => {
    const validation = await validateCanonicalCapabilityRegistry({ knownOperationalToolNames: ALL_TOOL_DEFS.map((tool) => tool.function.name) });
    expect(validation.checkedSeedCount).toBe(466);
    expect(validation.violations).toEqual([]);
    expect(validation.passed).toBe(true);
    expect(validation.warnings.some((warning) => warning.includes("ambiguous"))).toBe(true);
    const metadata = canonicalCapabilityRegistryMetadata();
    expect(metadata).toMatchObject({ seedCount: 466, reuseBeforeBuildRequired: true, automaticDeletionBySimilarity: false });
  });
});
