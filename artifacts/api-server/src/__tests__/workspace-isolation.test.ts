/** Unified workspace, project, platform and asset creation must reject cross-tenant resource links. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { inArray } from "drizzle-orm";
import app from "../app";
import {
  db, usersTable, businessesTable, businessWorkspaces, businessProjects, projectAssets, projectRegistry,
  projectActivity, assetVersions, platformWorkspaces, platformProjects, platformActivity, canonicalAssets,
  assetRegistry, assetLifecycle,
} from "@workspace/db";

let victimId: number;
let attackerId: number;
let victimBusinessId: number;
let victimWorkspaceId: number;
let victimProjectId: number;
let victimPlatformWorkspaceId: number;
let victimCanonicalAssetId: number;
const userIds: number[] = [];
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `ws_victim_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `ws_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  victimId = users[0]!.id;
  attackerId = users[1]!.id;
  userIds.push(victimId, attackerId);
  const [business] = await db.insert(businessesTable).values({ ownerId: victimId, name: "Victim workspace biz", businessType: "saas" }).returning({ id: businessesTable.id });
  victimBusinessId = business!.id;
  const [workspace] = await db.insert(businessWorkspaces).values({ userId: victimId, businessId: victimBusinessId, workspaceName: "Victim workspace" }).returning({ id: businessWorkspaces.id });
  victimWorkspaceId = workspace!.id;
  const [project] = await db.insert(businessProjects).values({ userId: victimId, workspaceId: victimWorkspaceId, businessId: victimBusinessId, projectName: "Victim project", projectType: "website" }).returning({ id: businessProjects.id });
  victimProjectId = project!.id;
  const [platformWorkspace] = await db.insert(platformWorkspaces).values({ userId: victimId, workspaceName: "Victim platform workspace" }).returning({ id: platformWorkspaces.id });
  victimPlatformWorkspaceId = platformWorkspace!.id;
  const [canonical] = await db.insert(canonicalAssets).values({ userId: victimId, businessId: victimBusinessId, projectId: victimProjectId, workspaceId: victimWorkspaceId, classKey: "website", canonicalName: "Victim canonical", canonicalSlug: "victim-canonical" }).returning({ id: canonicalAssets.id });
  victimCanonicalAssetId = canonical!.id;
}, 120_000);

afterAll(async () => {
  const ids = userIds.length ? userIds : [-1];
  await db.delete(assetLifecycle).where(inArray(assetLifecycle.userId, ids));
  await db.delete(assetRegistry).where(inArray(assetRegistry.userId, ids));
  await db.delete(canonicalAssets).where(inArray(canonicalAssets.userId, ids));
  await db.delete(platformActivity).where(inArray(platformActivity.userId, ids));
  await db.delete(platformProjects).where(inArray(platformProjects.userId, ids));
  await db.delete(platformWorkspaces).where(inArray(platformWorkspaces.userId, ids));
  await db.delete(assetVersions).where(inArray(assetVersions.userId, ids));
  await db.delete(projectActivity).where(inArray(projectActivity.userId, ids));
  await db.delete(projectRegistry).where(inArray(projectRegistry.userId, ids));
  await db.delete(projectAssets).where(inArray(projectAssets.userId, ids));
  await db.delete(businessProjects).where(inArray(businessProjects.userId, ids));
  await db.delete(businessWorkspaces).where(inArray(businessWorkspaces.userId, ids));
  await db.delete(businessesTable).where(inArray(businessesTable.ownerId, ids));
  await db.delete(usersTable).where(inArray(usersTable.id, ids));
});

describe("unified workspace isolation", () => {
  it("rejects workspace, project and asset creation linked to another tenant", async () => {
    const stolenWorkspace = await request(app).post("/api/workspace/businesses").set(auth(attackerId))
      .send({ businessId: victimBusinessId, workspaceName: "stolen workspace" });
    expect(stolenWorkspace.status).toBe(404);

    const stolenProject = await request(app).post("/api/workspace/projects").set(auth(attackerId))
      .send({ workspaceId: victimWorkspaceId, businessId: victimBusinessId, projectName: "stolen project", projectType: "website" });
    expect(stolenProject.status).toBe(404);

    const stolenAsset = await request(app).post("/api/workspace/assets").set(auth(attackerId))
      .send({ projectId: victimProjectId, assetName: "stolen asset", assetType: "website" });
    expect(stolenAsset.status).toBe(404);

    expect((await request(app).post("/api/workspace/projects").set(auth(victimId))
      .send({ workspaceId: victimWorkspaceId, businessId: victimBusinessId, projectName: "owned project", projectType: "website" })).status).toBe(200);
  });

  it("rejects platform projects and canonical assets linked to another tenant", async () => {
    const stolenPlatformProject = await request(app).post("/api/platform/projects").set(auth(attackerId))
      .send({ workspaceId: victimPlatformWorkspaceId, projectName: "stolen platform project", projectType: "website" });
    expect(stolenPlatformProject.status).toBe(404);

    for (const link of [
      { businessId: victimBusinessId },
      { projectId: victimProjectId },
      { workspaceId: victimWorkspaceId },
    ]) {
      const stolenCanonical = await request(app).post("/api/assets/register").set(auth(attackerId))
        .send({ classKey: "website", canonicalName: `stolen ${Object.keys(link)[0]}`, ...link });
      expect(stolenCanonical.status).toBe(404);
    }

    expect((await request(app).get(`/api/assets/lifecycle?assetId=${victimCanonicalAssetId}`).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).get(`/api/assets/relationships?assetId=${victimCanonicalAssetId}`).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).post("/api/assets/manifest").set(auth(attackerId)).send({ assetId: victimCanonicalAssetId })).status).toBe(404);
    expect((await request(app).get("/api/assets/snapshots")).status).toBe(401);
    expect((await request(app).get("/api/assets/snapshots").set(auth(attackerId))).status).toBe(403);
  });
});
