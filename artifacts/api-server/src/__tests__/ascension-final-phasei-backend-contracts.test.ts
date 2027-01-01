import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import app from "../app";
import { auditTrailEntriesTable, db, landingPagesTable, usersTable } from "@workspace/db";
import { certificationFrameworkMetadata, getCertificationProfile } from "../lib/certification-framework";
import { buildAscensionBackendCertification } from "../lib/ascension-certification";
import { ASH_LIVE_SERVER_EVENT_TYPES, REALTIME_EVENT_CONTRACTS } from "../lib/realtime-events";

const stamp = Date.now();
let ownerId: number;
let attackerId: number;
let pageId: number;

function auth(id: number) {
  return { Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env.SESSION_SECRET!)}` };
}

beforeAll(async () => {
  const rows = await db.insert(usersTable).values([
    { email: `phasei-owner-${stamp}-${randomUUID()}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `phasei-attacker-${stamp}-${randomUUID()}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = rows[0]!.id;
  attackerId = rows[1]!.id;
}, 60_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, attackerId]));
});

describe.sequential("ASCENSION final Phase I backend contracts and certification", () => {
  it("implements governed owned landing-page publication without external deployment or compute charges", async () => {
    const created = await request(app).post("/api/landing-pages").set(auth(ownerId)).send({ title: `Phase I controlled page ${stamp}` });
    expect(created.status).toBe(201);
    pageId = created.body.id;

    const emptyPublish = await request(app).post(`/api/landing-pages/${pageId}/publish`).set(auth(ownerId)).send({ publish: true });
    expect(emptyPublish.status).toBe(409);
    expect(emptyPublish.body.code).toBe("landing_page_has_no_content");

    const saved = await request(app).patch(`/api/landing-pages/${pageId}`).set(auth(ownerId)).send({ htmlContent: "<html><body><h1>Controlled test asset</h1></body></html>" });
    expect(saved.status).toBe(200);

    const stolen = await request(app).post(`/api/landing-pages/${pageId}/publish`).set(auth(attackerId)).send({ publish: true });
    expect(stolen.status).toBe(404);

    const published = await request(app).post(`/api/landing-pages/${pageId}/publish`).set(auth(ownerId)).send({ publish: true });
    expect(published.status).toBe(200);
    expect(published.body.isPublished).toBe(true);
    expect(published.body.publicUrl).toMatch(/^\/p\//);
    expect(published.body.publicationContract).toMatchObject({
      ownershipVerified: true,
      permissions: {
        authenticated: true,
        activeAccountRequired: true,
        ownerRequired: true,
      },
      publicationStateValidated: true,
      stateChanged: true,
      resourceAccounting: {
        inferenceOperations: 0,
        customerAttributableComputeMicrosCharged: 0,
      },
    });
    expect(published.body.publicationContract.approval.externalDeploymentOccurred).toBe(false);

    const auditRows = await db.select().from(auditTrailEntriesTable).where(and(
      eq(auditTrailEntriesTable.recordTable, "landing_pages"),
      eq(auditTrailEntriesTable.recordId, pageId),
      eq(auditTrailEntriesTable.sourceEngine, "landing_page_publishing"),
    ));
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]!.actorUserId).toBe(ownerId);

    const repeated = await request(app).post(`/api/landing-pages/${pageId}/publish`).set(auth(ownerId)).send({ publish: true });
    expect(repeated.status).toBe(200);
    expect(repeated.body.publicationContract.stateChanged).toBe(false);
    const auditRowsAfterRepeat = await db.select().from(auditTrailEntriesTable).where(and(
      eq(auditTrailEntriesTable.recordTable, "landing_pages"),
      eq(auditTrailEntriesTable.recordId, pageId),
      eq(auditTrailEntriesTable.sourceEngine, "landing_page_publishing"),
    ));
    expect(auditRowsAfterRepeat).toHaveLength(1);

    const unpublished = await request(app).post(`/api/landing-pages/${pageId}/publish`).set(auth(ownerId)).send({ publish: false });
    expect(unpublished.status).toBe(200);
    expect(unpublished.body.isPublished).toBe(false);
    expect(unpublished.body.publicUrl).toBeNull();

    const mixed = await request(app).patch(`/api/landing-pages/${pageId}`).set(auth(ownerId)).send({ isPublished: true, title: "mixed compatible controlled update" });
    expect(mixed.status).toBe(200);
    expect(mixed.body.isPublished).toBe(true);
    expect(mixed.body.publicationContract.stateChanged).toBe(true);
    expect(mixed.body.publicationContract.contentUpdatesApplied).toBe(true);
    const [mixedRow] = await db.select().from(landingPagesTable).where(eq(landingPagesTable.id, pageId));
    expect(mixedRow!.isPublished).toBe(true);
    expect(mixedRow!.title).toBe("mixed compatible controlled update");

    const patchPublish = await request(app).patch(`/api/landing-pages/${pageId}`).set(auth(ownerId)).send({ isPublished: true });
    expect(patchPublish.status).toBe(200);
    expect(patchPublish.body.isPublished).toBe(true);
    expect(patchPublish.body.publicationContract.ownershipVerified).toBe(true);

    const unpublishForConcurrency = await request(app).post(`/api/landing-pages/${pageId}/publish`).set(auth(ownerId)).send({ publish: false });
    expect(unpublishForConcurrency.status).toBe(200);
    const countAudits = async () => db.select().from(auditTrailEntriesTable).where(and(
      eq(auditTrailEntriesTable.recordTable, "landing_pages"),
      eq(auditTrailEntriesTable.recordId, pageId),
      eq(auditTrailEntriesTable.sourceEngine, "landing_page_publishing"),
    ));
    const beforeConcurrent = await countAudits();
    const concurrent = await Promise.all([
      request(app).post(`/api/landing-pages/${pageId}/publish`).set(auth(ownerId)).send({ publish: true }),
      request(app).post(`/api/landing-pages/${pageId}/publish`).set(auth(ownerId)).send({ publish: true }),
    ]);
    expect(concurrent.map((row) => row.status)).toEqual([200, 200]);
    expect(concurrent.map((row) => row.body.publicationContract.stateChanged).sort()).toEqual([false, true]);
    expect(await countAudits()).toHaveLength(beforeConcurrent.length + 1);
  }, 60_000);

  it("declares matching realtime event contracts and versioned certification profiles", () => {
    const ashLive = REALTIME_EVENT_CONTRACTS.find((contract) => contract.contractId === "ash-live.websocket.v1");
    expect(ashLive).toBeTruthy();
    expect([...ashLive!.serverEventTypes]).toEqual(expect.arrayContaining([...ASH_LIVE_SERVER_EVENT_TYPES]));
    expect(ashLive!.clientMessageSchemaExport).toBe("ClientMessage");
    expect((ashLive as { serverMessageSchemaExport?: string }).serverMessageSchemaExport).toBe("AshLiveServerMessage");
    const viewport = REALTIME_EVENT_CONTRACTS.find((contract) => contract.contractId === "compute.viewport-rfb.websocket.v1");
    expect(viewport).toMatchObject({ transport: "websocket binary RFB proxy", path: "/api/compute/viewport-proxy/", subprotocol: "compute-viewport.v1", sensitivePayloadsProhibited: true });

    const metadata = certificationFrameworkMetadata();
    expect(metadata.profiles.map((profile) => profile.profileId)).toEqual(expect.arrayContaining([
      "titan-legacy-six-brain-certification",
      "ascension-25-brain-controlled-backend",
      "launch-readiness-hardening",
    ]));
    expect(getCertificationProfile("ascension-25-brain-controlled-backend")).toMatchObject({ brainCount: 25, controlledCertificationNotLiveProduction: true });
    expect(metadata.sharedVerificationPrimitives.length).toBeGreaterThan(0);
    expect(metadata.criteriaWeakened).toBe(false);
  });

  it("includes Phase I required certification coverage in the controlled backend artifact", () => {
    const certification = buildAscensionBackendCertification();
    const subsystemIds = (certification.operationalSubsystems as { rows: Array<{ id: string; status: string }> }).rows.map((row) => row.id);
    expect(subsystemIds).toEqual(expect.arrayContaining([
      "universal-intelligence",
      "autonomous-capability-creation",
      "cross-mission-learning",
      "nexus-business-operating-system",
      "builder-landing-page-publication",
      "unified-certification-profiles",
      "realtime-event-contracts",
    ]));
    expect((certification.eventContracts as Array<{ contractId: string }>).map((row) => row.contractId)).toEqual(expect.arrayContaining([
      "cognitive.telemetry.v1",
      "runtime.job-events.v1",
      "ash-live.websocket.v1",
      "compute.viewport-rfb.websocket.v1",
    ]));
    const coverage = certification.requiredCoverage as { requiredCount: number; satisfiedCount: number; rows: Array<{ requirement: string; satisfied: boolean }> };
    expect(coverage.requiredCount).toBeGreaterThanOrEqual(28);
    expect(coverage.satisfiedCount).toBe(coverage.requiredCount);
    expect(coverage.rows.map((row) => row.requirement)).toEqual(expect.arrayContaining([
      "all-25-brains",
      "universal-intelligence",
      "autonomous-capability-creation",
      "cross-mission-learning",
      "openrouter-exclusivity",
      "strict-nexus-accounting",
      "all-ten-nexus-business-capabilities",
      "builder-publication-contract",
      "duplicate-prevention-controls",
      "frontend-integration-contracts",
    ]));
    expect(certification.status).toBe("certified_controlled_backend_scope");
  }, 60_000);
});
