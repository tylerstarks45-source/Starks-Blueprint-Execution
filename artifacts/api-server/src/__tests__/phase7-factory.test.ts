/**
 * Phase 7 / FACTORY: deterministic requirements → source → tests → sandbox/local
 * deployment → maintenance → rollback lifecycle for representative software products.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app";
import { db, usersTable, factoryDeployments, factorySourceFiles, projectAssets, assetVersions, canonicalAssets } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import { stopFactoryDeployment } from "../lib/software-factory";

let ownerId: number;
let otherId: number;
const as = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!) }` });

beforeAll(async () => {
  const stamp = Date.now();
  const [owner, other] = await db.insert(usersTable).values([
    { email: `p7_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p7_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = owner!.id;
  otherId = other!.id;
}, 120_000);

afterAll(async () => {
  const active = await db.select().from(factoryDeployments)
    .where(and(eq(factoryDeployments.userId, ownerId), inArray(factoryDeployments.status, ["starting", "active"])));
  for (const row of active) await stopFactoryDeployment(ownerId, row.id).catch(() => null);
  await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId]));
}, 120_000);

async function createProject(name: string) {
  const businessResponse = await request(app).post("/api/empire/businesses").set(as(ownerId)).send({ name: `${name} business`, typeKey: "agency" });
  expect(businessResponse.status).toBe(201);
  const businessId = businessResponse.body.business.id;
  const workspaceResponse = await request(app).post("/api/workspace/businesses").set(as(ownerId)).send({ businessId, workspaceName: `${name} workspace` });
  expect(workspaceResponse.status).toBe(200);
  const projectResponse = await request(app).post("/api/workspace/projects").set(as(ownerId)).send({
    workspaceId: workspaceResponse.body.workspace.id,
    projectName: `${name} project`,
    projectType: "custom",
  });
  expect(projectResponse.status).toBe(200);
  return { businessId, workspaceId: workspaceResponse.body.workspace.id, projectId: projectResponse.body.project.id };
}

async function createTestedBuild(input: { projectId: number; productType: string; name: string; objective: string }) {
  const created = await request(app).post("/api/factory/builds").set(as(ownerId)).send({
    projectId: input.projectId,
    productType: input.productType,
    name: input.name,
    objective: input.objective,
    requirements: { acceptance: "phase7" },
  });
  expect(created.status).toBe(201);
  const buildId = created.body.build.id;
  const built = await request(app).post(`/api/factory/builds/${buildId}/build`).set(as(ownerId));
  expect(built.status).toBe(200);
  expect(built.body.report).toMatchObject({ ok: true, sourceDigest: created.body.build.sourceDigest });
  return { buildId, created: created.body, built: built.body };
}

async function stopDeployment(deploymentId: number | undefined) {
  if (!deploymentId) return;
  const stopped = await request(app).post(`/api/factory/deployments/${deploymentId}/stop`).set(as(ownerId));
  expect([200, 409].includes(stopped.status)).toBe(true);
}

describe("Phase 7 software factory", () => {
  it("builds, exercises, deploys, maintains and rolls back representative software products while preserving source and tests", async () => {
    const websiteScope = await createProject("Factory website");
    const originalObjective = "Validate the first public website offer and collect launch leads.";
    const website = await createTestedBuild({
      projectId: websiteScope.projectId,
      productType: "website",
      name: "Factory Website",
      objective: originalObjective,
    });

    const initialDetail = await request(app).get(`/api/factory/builds/${website.buildId}`).set(as(ownerId));
    expect(initialDetail.status).toBe(200);
    expect(initialDetail.body.build).toMatchObject({ productType: "website", status: "tested", testStatus: "passed", businessId: websiteScope.businessId, workspaceId: websiteScope.workspaceId });
    expect(initialDetail.body.sourceFiles.filter((file: { fileRole: string }) => file.fileRole === "test").length).toBeGreaterThan(0);
    expect(initialDetail.body.sourceFiles).toContainEqual(expect.objectContaining({ path: "src/index.html", version: "1.0.0" }));
    expect(initialDetail.body.artifacts).toContainEqual(expect.objectContaining({ artifactType: "source_manifest" }));
    expect(initialDetail.body.artifacts).toContainEqual(expect.objectContaining({ artifactType: "test_report", content: expect.objectContaining({ ok: true }) }));

    const foreignDetail = await request(app).get(`/api/factory/builds/${website.buildId}`).set(as(otherId));
    expect(foreignDetail.status).toBe(404);
    const foreignCreate = await request(app).post("/api/factory/builds").set(as(otherId)).send({
      projectId: websiteScope.projectId,
      productType: "website",
      name: "Foreign copy",
      objective: "This cross tenant creation must not be allowed.",
    });
    expect(foreignCreate.status).toBe(404);

    const deployV1 = await request(app).post(`/api/factory/builds/${website.buildId}/deploy`).set(as(ownerId)).send({ adapter: "local_process" });
    expect(deployV1.status).toBe(201);
    const deploymentV1 = deployV1.body.deployment;
    expect(deploymentV1).toMatchObject({ status: "active", version: "1.0.0", adapter: "local_process" });
    expect(deploymentV1.targetRef).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const renderedV1 = await fetch(deploymentV1.targetRef + "/").then((response) => response.text());
    expect(renderedV1).toContain(originalObjective);

    const maintenance = await request(app).post(`/api/factory/builds/${website.buildId}/maintenance`).set(as(ownerId)).send({ action: "health_check" });
    expect(maintenance.status).toBe(200);
    expect(maintenance.body.receipt).toMatchObject({ action: "health_check", healthy: true });
    const restart = await request(app).post(`/api/factory/builds/${website.buildId}/maintenance`).set(as(ownerId)).send({ action: "restart" });
    expect(restart.status).toBe(200);
    expect(restart.body.receipt).toMatchObject({ action: "restart", healthy: true });
    expect(restart.body.restarted.deployment).toMatchObject({ status: "active", version: "1.0.0" });
    const restartedHtml = await fetch(restart.body.restarted.deployment.targetRef + "/").then((response) => response.text());
    expect(restartedHtml).toContain(originalObjective);

    const revisedObjective = "Validate the revised second website offer with stronger proof.";
    const revision = await request(app).post(`/api/factory/builds/${website.buildId}/revisions`).set(as(ownerId)).send({
      objective: revisedObjective,
      changeSummary: "Revise the offer after launch evidence",
    });
    expect(revision.status).toBe(201);
    expect(revision.body.currentVersion).toBe("1.0.1");
    const buildV2 = await request(app).post(`/api/factory/builds/${website.buildId}/build`).set(as(ownerId));
    expect(buildV2.status).toBe(200);
    const deployV2 = await request(app).post(`/api/factory/builds/${website.buildId}/deploy`).set(as(ownerId)).send({ adapter: "local_process" });
    expect(deployV2.status).toBe(201);
    const deploymentV2 = deployV2.body.deployment;
    expect(deploymentV2.version).toBe("1.0.1");
    const renderedV2 = await fetch(deploymentV2.targetRef + "/").then((response) => response.text());
    expect(renderedV2).toContain(revisedObjective);

    const blockedRollback = await request(app).post(`/api/factory/deployments/${deploymentV2.id}/rollback`).set(as(ownerId)).send({ toVersion: "9.9.9" });
    expect(blockedRollback.status).toBe(404);
    const stillActiveAfterBlockedRollback = await fetch(deploymentV2.targetRef + "/");
    expect(stillActiveAfterBlockedRollback.status).toBe(200);

    const rollback = await request(app).post(`/api/factory/deployments/${deploymentV2.id}/rollback`).set(as(ownerId)).send({ toVersion: "1.0.0" });
    expect(rollback.status).toBe(201);
    const rollbackDeployment = rollback.body.deployment;
    expect(rollbackDeployment).toMatchObject({ status: "active", version: "1.0.0" });
    const rolledBackHtml = await fetch(rollbackDeployment.targetRef + "/").then((response) => response.text());
    expect(rolledBackHtml).toContain(originalObjective);
    expect(rolledBackHtml).not.toContain(revisedObjective);

    const afterRollback = await request(app).get(`/api/factory/builds/${website.buildId}`).set(as(ownerId));
    expect(afterRollback.body.artifacts).toContainEqual(expect.objectContaining({ artifactType: "rollback_receipt", version: "1.0.0" }));
    expect(afterRollback.body.artifacts).toContainEqual(expect.objectContaining({ artifactType: "maintenance_receipt" }));
    expect(new Set(afterRollback.body.sourceFiles.map((file: { version: string }) => file.version))).toEqual(new Set(["1.0.0", "1.0.1"]));
    expect(afterRollback.body.events).toContainEqual(expect.objectContaining({ eventType: "deployment_rolled_back" }));
    const [linkedProjectAsset] = await db.select().from(projectAssets).where(eq(projectAssets.id, afterRollback.body.build.assetId));
    expect(linkedProjectAsset).toMatchObject({ userId: ownerId, projectId: websiteScope.projectId, businessId: websiteScope.businessId, workspaceId: websiteScope.workspaceId, deploymentStatus: "deployed" });
    expect((linkedProjectAsset.metadata as Record<string, unknown>).deployedVersion).toBe("1.0.0");
    const linkedVersions = await db.select().from(assetVersions).where(eq(assetVersions.assetId, linkedProjectAsset.id));
    expect(new Set(linkedVersions.map((row) => row.changeType))).toEqual(new Set(["create", "update", "deploy"]));
    expect(linkedVersions.some((row) => row.changeSummary.includes("rollback"))).toBe(true);
    const [linkedCanonicalAsset] = await db.select().from(canonicalAssets).where(eq(canonicalAssets.id, afterRollback.body.build.canonicalAssetId));
    expect(linkedCanonicalAsset).toMatchObject({ userId: ownerId, businessId: websiteScope.businessId, projectId: websiteScope.projectId, workspaceId: websiteScope.workspaceId, classKey: "website", version: "1.0.1" });
    await stopDeployment(rollbackDeployment.id);

    const productCases = [
      {
        productType: "authenticated_database_app",
        name: "Factory Auth Database",
        objective: "Create authenticated user accounts and durable customer notes.",
        adapter: "local_process",
        smoke: "auth_notes",
      },
      {
        productType: "paid_api",
        name: "Factory Paid API",
        objective: "Meter paid API usage only after an active entitlement exists.",
        adapter: "local_process",
        smoke: "paid_entitlement_metering",
      },
      {
        productType: "native_app",
        name: "Factory Native Shell",
        objective: "Run a representative native application process with IPC state.",
        adapter: "local_process",
        smoke: "process_ready",
      },
      {
        productType: "browser_extension",
        name: "Factory Browser Extension",
        objective: "Run a least privilege browser extension action workflow.",
        adapter: "sandbox_host",
        smoke: "sandbox_manifest",
      },
    ] as const;

    for (const product of productCases) {
      const scope = await createProject(product.name);
      const built = await createTestedBuild({ projectId: scope.projectId, productType: product.productType, name: product.name, objective: product.objective });
      const deployment = await request(app).post(`/api/factory/builds/${built.buildId}/deploy`).set(as(ownerId)).send({ adapter: product.adapter });
      expect(deployment.status).toBe(201);
      expect(deployment.body.deployment).toMatchObject({ status: "active", adapter: product.adapter, version: "1.0.0" });
      expect(deployment.body.receipt.smoke).toMatchObject({ checked: product.smoke });
      const detail = await request(app).get(`/api/factory/builds/${built.buildId}`).set(as(ownerId));
      expect(detail.body.sourceFiles.filter((file: { fileRole: string }) => file.fileRole === "test").length).toBeGreaterThan(0);
      expect(detail.body.artifacts).toContainEqual(expect.objectContaining({ artifactType: "deployment_receipt" }));
      await stopDeployment(deployment.body.deployment.id);
    }

    const unsupportedExtensionProcess = await request(app).post(`/api/factory/builds/${website.buildId}/deploy`).set(as(ownerId)).send({ adapter: "sandbox_host" });
    expect(unsupportedExtensionProcess.status).toBe(422);

    const untestedScope = await createProject("Factory untested");
    const untestedCreate = await request(app).post("/api/factory/builds").set(as(ownerId)).send({
      projectId: untestedScope.projectId,
      productType: "website",
      name: "Untested Factory Website",
      objective: "Prove untested or tampered source cannot be deployed.",
    });
    expect(untestedCreate.status).toBe(201);
    const untestedBuildId = untestedCreate.body.build.id;
    const untestedDeploy = await request(app).post(`/api/factory/builds/${untestedBuildId}/deploy`).set(as(ownerId)).send({ adapter: "local_process" });
    expect(untestedDeploy.status).toBe(409);
    const untestedBuild = await request(app).post(`/api/factory/builds/${untestedBuildId}/build`).set(as(ownerId));
    expect(untestedBuild.status).toBe(200);
    await db.update(factorySourceFiles).set({ content: "tampered after the passing test report" })
      .where(and(eq(factorySourceFiles.buildId, untestedBuildId), eq(factorySourceFiles.version, "1.0.0"), eq(factorySourceFiles.path, "src/index.html")));
    const tamperedDeploy = await request(app).post(`/api/factory/builds/${untestedBuildId}/deploy`).set(as(ownerId)).send({ adapter: "local_process" });
    expect(tamperedDeploy.status).toBe(409);

    const registrant = {
      firstName: "Test", lastName: "Owner", email: "owner@example.test", address1: "1 Test Way", city: "Austin", stateProvince: "TX", postalCode: "78701", country: "US", phone: "+1.5125550100",
    };
    const missingAuthorization = await request(app).post("/api/domains/purchase").set(as(ownerId)).send({ domain: "factory-example.com", years: 1, registrant });
    expect(missingAuthorization.status).toBe(400);
    const mismatchedAuthorization = await request(app).post("/api/domains/purchase").set(as(ownerId)).send({
      domain: "factory-example.com",
      years: 1,
      costAuthorization: { confirmedDomain: "different-example.com", years: 1, maxAmount: 100, currency: "USD" },
      registrant,
    });
    expect(mismatchedAuthorization.status).toBe(409);

    const originalFetch = globalThis.fetch;
    const originalEnv = {
      key: process.env.NAMECHEAP_API_KEY,
      user: process.env.NAMECHEAP_API_USER,
      ip: process.env.NAMECHEAP_CLIENT_IP,
      sandbox: process.env.NAMECHEAP_SANDBOX,
    };
    let createCommands = 0;
    const mockedDomain = `factory-${Date.now()}.com`;
    const xmlResponse = (body: string) => new Response(body, { status: 200, headers: { "content-type": "text/xml" } });
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(String(input));
      const command = url.searchParams.get("Command") || "";
      if (command === "namecheap.domains.check") {
        return xmlResponse(`<ApiResponse Status="OK"><CommandResponse><DomainCheckResult Domain="${mockedDomain}" Available="true" IsPremiumName="false"/></CommandResponse></ApiResponse>`);
      }
      if (command === "namecheap.users.getPricing") {
        return xmlResponse(`<ApiResponse Status="OK"><CommandResponse><UserGetPricingResult IsSuccess="true"><ProductType Name="DOMAIN"><ProductCategory Name="REGISTER"><Product Name=".com"><Price Duration="1" DurationType="YEAR" Price="10.00" AdditionalCost="0.18"/></Product></ProductCategory></ProductType></UserGetPricingResult></CommandResponse></ApiResponse>`);
      }
      if (command === "namecheap.domains.create") {
        createCommands += 1;
        return xmlResponse(`<ApiResponse Status="OK"><CommandResponse><DomainCreateResult Domain="${mockedDomain}" Registered="true" ChargedAmount="20.36" OrderID="order-1" TransactionID="transaction-1"/></CommandResponse></ApiResponse>`);
      }
      return xmlResponse(`<ApiResponse Status="ERROR"><Errors><Error>unexpected command</Error></Errors></ApiResponse>`);
    }) as typeof fetch;
    process.env.NAMECHEAP_API_KEY = "test-key";
    process.env.NAMECHEAP_API_USER = "test-user";
    process.env.NAMECHEAP_CLIENT_IP = "127.0.0.1";
    process.env.NAMECHEAP_SANDBOX = "true";
    try {
      const overCap = await request(app).post("/api/domains/purchase").set(as(ownerId)).send({
        domain: mockedDomain,
        years: 2,
        costAuthorization: { confirmedDomain: mockedDomain, years: 2, maxAmount: 20.35, currency: "USD" },
        registrant,
      });
      expect(overCap.status).toBe(409);
      expect(createCommands).toBe(0);
      const authorized = await request(app).post("/api/domains/purchase").set(as(ownerId)).send({
        domain: mockedDomain,
        years: 2,
        costAuthorization: { confirmedDomain: mockedDomain, years: 2, maxAmount: 20.36, currency: "USD" },
        registrant,
      });
      expect(authorized.status).toBe(201);
      expect(createCommands).toBe(1);
      expect(Number(authorized.body.price)).toBe(20.36);
    } finally {
      globalThis.fetch = originalFetch;
      for (const [key, value] of Object.entries({ NAMECHEAP_API_KEY: originalEnv.key, NAMECHEAP_API_USER: originalEnv.user, NAMECHEAP_CLIENT_IP: originalEnv.ip, NAMECHEAP_SANDBOX: originalEnv.sandbox })) {
        if (value == null) delete process.env[key]; else process.env[key] = value;
      }
    }
  }, 180_000);
});
