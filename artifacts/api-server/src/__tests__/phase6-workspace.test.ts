/**
 * Phase 6 / WORKSPACE: scoped workspace aggregation across two businesses and a
 * client workspace; missions, assets, versions, graph links, streams, finances,
 * portfolio, legacy assets, and cross-scope rejection.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app";
import { db, usersTable, clientWorkspacesTable, projectAssets, businessProjects, assetVersions } from "@workspace/db";
import { eq, inArray } from "drizzle-orm";

let ownerId: number;
let otherId: number;
const as = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const [owner, other] = await db.insert(usersTable).values([
    { email: `p6_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p6_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = owner!.id;
  otherId = other!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId]));
});

describe("Phase 6 workspace aggregation", () => {
  it("creates, lists, mutates and recovers scoped missions, assets and finances across two businesses and a client workspace", async () => {
    const customType = await request(app).post("/api/empire/business-types").set(as(ownerId)).send({
      name: "Hybrid Revenue Lab", description: "Custom mixed online income business", streamTypes: ["services", "digital_products"], assetClasses: ["website", "automation"],
    });
    expect(customType.status).toBe(201);
    const types = await request(app).get("/api/empire/business-types").set(as(ownerId));
    expect(types.body.types).toContainEqual(expect.objectContaining({ key: "hybrid_revenue_lab", builtin: false }));

    const [clientWorkspace] = await db.insert(clientWorkspacesTable).values({
      agencyUserId: ownerId, name: "Client workspace", portalToken: `p6-client-${ownerId}`,
    }).returning();

    const businessAResponse = await request(app).post("/api/empire/businesses").set(as(ownerId)).send({ name: "Business Alpha", typeKey: "hybrid_revenue_lab" });
    expect(businessAResponse.status).toBe(201);
    const businessA = businessAResponse.body.business.id;
    const businessBResponse = await request(app).post("/api/empire/businesses").set(as(ownerId)).set("X-Client-Workspace-Id", String(clientWorkspace!.id)).send({ name: "Business Beta", typeKey: "agency" });
    expect(businessBResponse.status).toBe(201);
    const businessB = businessBResponse.body.business.id;
    expect(businessBResponse.body.business.clientWorkspaceId).toBe(clientWorkspace!.id);

    const workspaceA = (await request(app).post("/api/workspace/businesses").set(as(ownerId)).send({ businessId: businessA, workspaceName: "Alpha operations" })).body.workspace;
    const workspaceB = (await request(app).post("/api/workspace/businesses").set(as(ownerId)).send({ businessId: businessB, workspaceName: "Beta operations" })).body.workspace;
    expect(workspaceA.businessId).toBe(businessA);
    expect(workspaceB.businessId).toBe(businessB);

    const mismatchedProject = await request(app).post("/api/workspace/projects").set(as(ownerId)).send({
      workspaceId: workspaceA.id, businessId: businessB, projectName: "Wrong scope", projectType: "custom",
    });
    expect(mismatchedProject.status).toBe(409);

    const projectAResponse = await request(app).post("/api/workspace/projects").set(as(ownerId)).send({ workspaceId: workspaceA.id, projectName: "Alpha site", projectType: "website" });
    expect(projectAResponse.status).toBe(200);
    const projectA = projectAResponse.body.project;
    expect(projectA.businessId).toBe(businessA);
    const projectB = (await request(app).post("/api/workspace/projects").set(as(ownerId)).send({ workspaceId: workspaceB.id, projectName: "Beta service", projectType: "automation" })).body.project;

    const assetAResponse = await request(app).post("/api/workspace/assets").set(as(ownerId)).send({ projectId: projectA.id, assetName: "Alpha website", assetType: "website" });
    expect(assetAResponse.status).toBe(200);
    const assetA = assetAResponse.body.asset;
    expect(assetA).toMatchObject({ projectId: projectA.id, businessId: businessA, workspaceId: workspaceA.id, currentVersion: "1.0.0" });
    const assetA2 = (await request(app).post("/api/workspace/assets").set(as(ownerId)).send({ projectId: projectA.id, assetName: "Alpha database", assetType: "database" })).body.asset;
    expect((await request(app).post(`/api/workspace/assets/${assetA2.id}/rollback`).set(as(ownerId)).send({ version: "1.0.0" })).status).toBe(200);
    await db.insert(assetVersions).values({
      assetId: assetA2.id, userId: ownerId, version: "1.0.0", changeType: "legacy_import", changeSummary: "Legacy unsnapshotted history", snapshotData: {}, createdAt: new Date(Date.now() - 60_000),
    });
    expect((await request(app).post(`/api/workspace/assets/${assetA2.id}/rollback`).set(as(ownerId)).send({ version: "1.0.0" })).status).toBe(200);
    const assetB = (await request(app).post("/api/workspace/assets").set(as(ownerId)).send({ projectId: projectB.id, assetName: "Beta automation", assetType: "automation" })).body.asset;
    expect(assetB.businessId).toBe(businessB);

    const wrongAssetScope = await request(app).post("/api/workspace/assets").set(as(ownerId)).send({ projectId: projectA.id, businessId: businessB, assetName: "Wrong asset", assetType: "api" });
    expect(wrongAssetScope.status).toBe(409);

    const crossRelationship = await request(app).post(`/api/workspace/assets/${assetA.id}/relationships`).set(as(ownerId)).send({ targetAssetId: assetB.id, relationshipType: "uses" });
    expect(crossRelationship.status).toBe(409);
    const relationship = await request(app).post(`/api/workspace/assets/${assetA.id}/relationships`).set(as(ownerId)).send({ targetAssetId: assetA2.id, relationshipType: "depends_on", strength: "required" });
    expect(relationship.status).toBe(201);
    const graph = await request(app).get(`/api/workspace/projects/${projectA.id}/graph`).set(as(ownerId));
    expect(graph.body.graph.relationships).toContainEqual(expect.objectContaining({ sourceAssetId: assetA.id, targetAssetId: assetA2.id, relationshipType: "depends_on" }));

    const patched = await request(app).patch(`/api/workspace/assets/${assetA.id}`).set(as(ownerId)).send({
      currentVersion: "1.1.0", deploymentStatus: "staging", assetStatus: "active", metadata: { release: "staging" }, changeSummary: "Stage alpha website",
    });
    expect(patched.status).toBe(200);
    expect(patched.body.asset).toMatchObject({ currentVersion: "1.1.0", deploymentStatus: "staging", assetStatus: "active" });
    const versionsBeforeRollback = await request(app).get(`/api/workspace/assets/${assetA.id}/versions`).set(as(ownerId));
    expect(versionsBeforeRollback.body.versions.map((v: { version: string }) => v.version)).toEqual(expect.arrayContaining(["1.0.0", "1.1.0"]));
    expect(versionsBeforeRollback.body.versions.find((v: { version: string }) => v.version === "1.1.0")?.snapshotData?.after?.metadata).toEqual({ release: "staging" });
    const rollback = await request(app).post(`/api/workspace/assets/${assetA.id}/rollback`).set(as(ownerId)).send({ version: "1.0.0" });
    expect(rollback.status).toBe(200);
    expect(rollback.body.asset).toMatchObject({ currentVersion: "1.0.0", deploymentStatus: "undeployed" });
    const versionsAfterRollback = await request(app).get(`/api/workspace/assets/${assetA.id}/versions`).set(as(ownerId));
    expect(versionsAfterRollback.body.versions[0]).toMatchObject({ changeType: "rollback", snapshotData: expect.objectContaining({ rollbackOfVersion: "1.0.0" }) });

    const metadataOnly = await request(app).patch(`/api/workspace/assets/${assetA.id}`).set(as(ownerId)).send({ metadata: { release: "metadata-only-edit" }, changeSummary: "Metadata-only edit" });
    expect(metadataOnly.status).toBe(200);
    expect(metadataOnly.body.asset.currentVersion).toBe("1.0.0");
    const rollbackSameVersion = await request(app).post(`/api/workspace/assets/${assetA.id}/rollback`).set(as(ownerId)).send({ version: "1.0.0" });
    expect(rollbackSameVersion.status).toBe(200);
    expect(rollbackSameVersion.body.asset.metadata).not.toEqual({ release: "metadata-only-edit" });

    const missionA = (await request(app).post("/api/missions").set(as(ownerId)).send({ goal: "Grow Business Alpha", businessId: businessA })).body;
    const missionB = (await request(app).post("/api/missions").set(as(ownerId)).send({ goal: "Grow Business Beta", businessId: businessB })).body;
    expect(missionA.businessId).toBe(businessA);
    expect(missionB.businessId).toBe(businessB);
    const paused = await request(app).post(`/api/missions/${missionA.id}/pause`).set(as(ownerId)).send({ note: "hold" });
    expect(paused.body.status).toBe("paused");
    const resumed = await request(app).post(`/api/missions/${missionA.id}/resume`).set(as(ownerId)).send({ note: "recover" });
    expect(["planning", "running", "waiting_owner"].includes(resumed.body.status)).toBe(true);
    const missionsA = await request(app).get("/api/missions").set(as(ownerId)).query({ businessId: businessA });
    expect(missionsA.body).toContainEqual(expect.objectContaining({ id: missionA.id, businessId: businessA }));
    expect(missionsA.body).not.toContainEqual(expect.objectContaining({ id: missionB.id }));

    const streamA = (await request(app).post("/api/empire/streams").set(as(ownerId)).send({ businessId: businessA, title: "Alpha services", streamType: "services", estimatedMonthlyRevenue: 1000 })).body;
    const streamB = (await request(app).post("/api/empire/streams").set(as(ownerId)).send({ businessId: businessB, title: "Beta retainer", streamType: "retainers", estimatedMonthlyRevenue: 2000 })).body;
    const scopedStreams = await request(app).get("/api/empire/streams").set(as(ownerId)).query({ businessId: businessA });
    expect(scopedStreams.body).toContainEqual(expect.objectContaining({ id: streamA.id, businessId: businessA }));
    expect(scopedStreams.body).not.toContainEqual(expect.objectContaining({ id: streamB.id }));
    expect((await request(app).patch(`/api/empire/streams/${streamA.id}`).set(as(ownerId)).send({ businessId: businessB })).status).toBe(409);
    expect((await request(app).patch(`/api/empire/streams/${streamA.id}`).set(as(ownerId)).send({ businessId: businessA, status: "inactive", estimatedMonthlyRevenue: 800 })).body).toMatchObject({ id: streamA.id, status: "inactive", estimatedMonthlyRevenue: 800 });
    expect((await request(app).patch(`/api/empire/streams/${streamA.id}`).set(as(ownerId)).send({ status: "active" })).body).toMatchObject({ id: streamA.id, status: "active" });
    const expense = await request(app).post(`/api/empire/businesses/${businessA}/expenses`).set(as(ownerId)).send({ amountCents: 1299, category: "software", description: "Alpha analytics", streamId: streamA.id });
    expect(expense.status).toBe(201);
    const wrongStreamExpense = await request(app).post(`/api/empire/businesses/${businessA}/expenses`).set(as(ownerId)).send({ amountCents: 500, category: "software", description: "Wrong stream", streamId: streamB.id });
    expect(wrongStreamExpense.status).toBe(400);

    const overviewA = await request(app).get(`/api/workspace/businesses/${businessA}/overview`).set(as(ownerId));
    expect(overviewA.status).toBe(200);
    expect(overviewA.body.scope).toEqual({ type: "business", id: businessA, clientWorkspaceId: null });
    expect(overviewA.body.missions).toContainEqual(expect.objectContaining({ id: missionA.id }));
    expect(overviewA.body.assets.projects).toContainEqual(expect.objectContaining({ id: assetA.id, businessId: businessA }));
    expect(overviewA.body.finances.streams).toContainEqual(expect.objectContaining({ id: streamA.id, businessId: businessA }));
    expect(overviewA.body.finances.expenses).toContainEqual(expect.objectContaining({ id: expense.body.id, businessId: businessA, amountCents: 1299 }));
    expect(overviewA.body.assets.projects).not.toContainEqual(expect.objectContaining({ id: assetB.id }));
    expect(overviewA.body.missions).not.toContainEqual(expect.objectContaining({ id: missionB.id }));

    const overviewB = await request(app).get(`/api/workspace/businesses/${businessB}/overview`).set(as(ownerId));
    expect(overviewB.body.scope.clientWorkspaceId).toBe(clientWorkspace!.id);
    expect(overviewB.body.assets.projects).toContainEqual(expect.objectContaining({ id: assetB.id, businessId: businessB }));
    expect(overviewB.body.assets.projects).not.toContainEqual(expect.objectContaining({ id: assetA.id }));

    const clientOverview = await request(app).get(`/api/workspace/client-workspaces/${clientWorkspace!.id}/overview`).set(as(ownerId));
    expect(clientOverview.status).toBe(200);
    expect(clientOverview.body.totals).toMatchObject({ businesses: 1 });
    expect(clientOverview.body.businesses).toContainEqual(expect.objectContaining({ scope: expect.objectContaining({ id: businessB }) }));
    expect(clientOverview.body.businesses).not.toContainEqual(expect.objectContaining({ scope: expect.objectContaining({ id: businessA }) }));

    const [legacyProjectAsset] = await db.insert(projectAssets).values({
      userId: ownerId, projectId: projectA.id, businessId: null, workspaceId: null, assetName: "Legacy project asset", assetType: "document",
    }).returning();
    const beforeMigrationRows = await db.select({ id: projectAssets.id }).from(projectAssets).where(eq(projectAssets.projectId, projectA.id));
    const migration = await request(app).post("/api/workspace/migrations/asset-scopes").set(as(ownerId)).send({ businessId: businessA });
    expect(migration.status).toBe(200);
    expect(migration.body.migration.migratedCount).toBe(1);
    expect(migration.body.migration.rows).toContainEqual(expect.objectContaining({ id: legacyProjectAsset!.id, businessId: null, workspaceId: null, targetBusinessId: businessA, targetWorkspaceId: workspaceA.id }));
    const migratedLegacy = await request(app).get(`/api/workspace/assets/${legacyProjectAsset!.id}`).set(as(ownerId));
    expect(migratedLegacy.body.asset).toMatchObject({ id: legacyProjectAsset!.id, businessId: businessA, workspaceId: workspaceA.id });
    const migrationRollback = await request(app).post(`/api/workspace/migrations/asset-scopes/${migration.body.migration.migrationId}/rollback`).set(as(ownerId)).send({});
    expect(migrationRollback.status).toBe(200);
    expect(migrationRollback.body.rolledBackCount).toBe(1);
    const restoredLegacy = await request(app).get(`/api/workspace/assets/${legacyProjectAsset!.id}`).set(as(ownerId));
    expect(restoredLegacy.status).toBe(200);
    expect(restoredLegacy.body.asset).toMatchObject({ id: legacyProjectAsset!.id, businessId: null, workspaceId: null });
    const afterMigrationRows = await db.select({ id: projectAssets.id }).from(projectAssets).where(eq(projectAssets.projectId, projectA.id));
    expect(afterMigrationRows.map((row) => row.id).sort()).toEqual(beforeMigrationRows.map((row) => row.id).sort());
    expect((await request(app).post(`/api/workspace/migrations/asset-scopes/${migration.body.migration.migrationId}/rollback`).set(as(otherId))).status).toBe(404);

    const [legacyWorkspaceProject] = await db.insert(businessProjects).values({
      userId: ownerId, workspaceId: workspaceA.id, businessId: null, projectName: "Legacy workspace-only project", projectType: "custom",
    }).returning();
    const [legacyAttributedAsset] = await db.insert(projectAssets).values({
      userId: ownerId, projectId: legacyWorkspaceProject!.id, businessId: businessA, workspaceId: null, assetName: "Legacy attributed asset", assetType: "document",
    }).returning();
    const workspaceMigration = await request(app).post("/api/workspace/migrations/asset-scopes").set(as(ownerId)).send({ businessId: businessA });
    expect(workspaceMigration.status).toBe(200);
    expect(workspaceMigration.body.migration.rows).toContainEqual(expect.objectContaining({ id: legacyAttributedAsset!.id, businessId: businessA, workspaceId: null, targetBusinessId: businessA, targetWorkspaceId: workspaceA.id }));
    const migratedAttributed = await request(app).get(`/api/workspace/assets/${legacyAttributedAsset!.id}`).set(as(ownerId));
    expect(migratedAttributed.body.asset).toMatchObject({ businessId: businessA, workspaceId: workspaceA.id });
    expect((await request(app).post(`/api/workspace/migrations/asset-scopes/${workspaceMigration.body.migration.migrationId}/rollback`).set(as(ownerId)).send({})).status).toBe(200);
    const restoredAttributed = await request(app).get(`/api/workspace/assets/${legacyAttributedAsset!.id}`).set(as(ownerId));
    expect(restoredAttributed.body.asset).toMatchObject({ businessId: businessA, workspaceId: null });

    const newLegacyProjectAsset = await request(app).post("/api/workspace/assets").set(as(ownerId)).send({ projectId: legacyWorkspaceProject!.id, assetName: "New asset in legacy project", assetType: "document" });
    expect(newLegacyProjectAsset.status).toBe(200);
    expect(newLegacyProjectAsset.body.asset).toMatchObject({ businessId: businessA, workspaceId: workspaceA.id });
    expect((await request(app).post(`/api/workspace/assets/${newLegacyProjectAsset.body.asset.id}/relationships`).set(as(ownerId)).send({ targetAssetId: legacyAttributedAsset!.id, relationshipType: "references" })).status).toBe(201);
    const [legacyNullAsset] = await db.insert(projectAssets).values({
      userId: ownerId, projectId: legacyWorkspaceProject!.id, businessId: null, workspaceId: null, assetName: "Legacy null-scope asset", assetType: "document",
    }).returning();
    expect((await request(app).post(`/api/workspace/assets/${newLegacyProjectAsset.body.asset.id}/relationships`).set(as(ownerId)).send({ targetAssetId: legacyNullAsset!.id, relationshipType: "references" })).status).toBe(201);

    const [businessOnlyProject] = await db.insert(businessProjects).values({
      userId: ownerId, workspaceId: null, businessId: businessA, projectName: "Legacy business-only project", projectType: "custom",
    }).returning();
    const [conflictingScopeAsset] = await db.insert(projectAssets).values({
      userId: ownerId, projectId: businessOnlyProject!.id, businessId: null, workspaceId: workspaceB.id, assetName: "Conflicting legacy scope", assetType: "document",
    }).returning();
    const conflictMigration = await request(app).post("/api/workspace/migrations/asset-scopes").set(as(ownerId)).send({ businessId: businessA });
    expect(conflictMigration.status).toBe(200);
    expect(conflictMigration.body.migration.rows).toContainEqual(expect.objectContaining({ id: conflictingScopeAsset!.id, targetBusinessId: businessA, targetWorkspaceId: null }));
    const correctedScope = await request(app).get(`/api/workspace/assets/${conflictingScopeAsset!.id}`).set(as(ownerId));
    expect(correctedScope.body.asset).toMatchObject({ businessId: businessA, workspaceId: null });

    const [internallyConflictingProject] = await db.insert(businessProjects).values({
      userId: ownerId, workspaceId: workspaceB.id, businessId: businessA, projectName: "Internally conflicting legacy project", projectType: "custom",
    }).returning();
    const [internallyConflictingAsset] = await db.insert(projectAssets).values({
      userId: ownerId, projectId: internallyConflictingProject!.id, businessId: null, workspaceId: null, assetName: "Internally conflicting asset", assetType: "document",
    }).returning();
    const internallyConflictingMigration = await request(app).post("/api/workspace/migrations/asset-scopes").set(as(ownerId)).send({ businessId: businessA });
    expect(internallyConflictingMigration.body.migration.rows).toContainEqual(expect.objectContaining({ id: internallyConflictingAsset!.id, targetBusinessId: businessA, targetWorkspaceId: null }));
    const correctedInternalScope = await request(app).get(`/api/workspace/assets/${internallyConflictingAsset!.id}`).set(as(ownerId));
    expect(correctedInternalScope.body.asset).toMatchObject({ businessId: businessA, workspaceId: null });

    const legacyAsset = await request(app).post("/api/empire/assets").set(as(ownerId)).send({ name: "Legacy unassigned asset", classKey: "document", description: "pre-workspace asset" });
    expect(legacyAsset.status).toBe(201);
    const portfolio = await request(app).get("/api/workspace/portfolio").set(as(ownerId));
    expect(portfolio.status).toBe(200);
    expect(portfolio.body.portfolio.empire.totals.businesses).toBeGreaterThanOrEqual(2);
    expect(portfolio.body.portfolio.workspace.totalWorkspaces).toBeGreaterThanOrEqual(2);
    expect(portfolio.body.portfolio.workspace.totalProjects).toBeGreaterThanOrEqual(2);
    expect(portfolio.body.portfolio.workspace.totalAssets).toBeGreaterThanOrEqual(3);
    expect(portfolio.body.portfolio.workspaceCounts[String(businessA)]).toBeGreaterThanOrEqual(1);
    expect(portfolio.body.portfolio.missionCounts[String(businessA)]).toBeGreaterThanOrEqual(1);
    expect(portfolio.body.portfolio.legacyAssets).toContainEqual(expect.objectContaining({ id: legacyAsset.body.id, businessId: null }));

    expect((await request(app).get(`/api/workspace/businesses/${businessA}/overview`).set(as(otherId))).status).toBe(404);
    expect((await request(app).get(`/api/workspace/assets/${assetA.id}`).set(as(otherId))).status).toBe(404);
    expect((await request(app).get(`/api/workspace/assets/${assetA.id}/versions`).set(as(otherId))).status).toBe(404);
    expect((await request(app).get(`/api/workspace/client-workspaces/${clientWorkspace!.id}/overview`).set(as(otherId))).status).toBe(404);

    await db.update(usersTable).set({ tokenVersion: 2 }).where(eq(usersTable.id, ownerId));
    expect((await request(app).get(`/api/workspace/businesses/${businessA}/overview`).set(as(ownerId))).status).toBe(401);
    await db.update(usersTable).set({ tokenVersion: 1, active: false }).where(eq(usersTable.id, ownerId));
    expect((await request(app).patch(`/api/workspace/assets/${assetA.id}`).set(as(ownerId)).send({ assetStatus: "active" })).status).toBe(403);
    await db.update(usersTable).set({ active: true }).where(eq(usersTable.id, ownerId));
  }, 60_000);
});
