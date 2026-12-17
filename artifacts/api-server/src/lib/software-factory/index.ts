import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  businessProjects,
  businessWorkspaces,
  canonicalAssets,
  factoryArtifacts,
  factoryBuilds,
  factoryDeployments,
  factoryEvents,
  factorySourceFiles,
} from "@workspace/db";
import { registerAsset, updateAsset } from "../unified-workspace/asset-registry-engine";
import { initializeUBAF, registerCanonicalAsset } from "../unified-asset/ubaf-orchestrator";
import { produceManifest } from "../unified-asset/asset-manifest-engine";
import { FACTORY_PRODUCT_TYPES, renderFactorySource, type FactoryProductType, type FactorySourceFile } from "./templates";
import { freezeBusinessContext, resolveBusinessContext } from "../business-context";

export { FACTORY_PRODUCT_TYPES };
export type { FactoryProductType };

export const FACTORY_DEPLOYMENT_ADAPTERS = {
  local_process: {
    label: "Loopback local process",
    productTypes: ["website", "authenticated_database_app", "paid_api", "native_app"],
  },
  sandbox_host: {
    label: "Isolated sandbox host",
    productTypes: ["browser_extension"],
  },
} as const;

export type FactoryDeploymentAdapter = keyof typeof FACTORY_DEPLOYMENT_ADAPTERS;

type FactoryBuildRow = typeof factoryBuilds.$inferSelect;
type FactoryDeploymentRow = typeof factoryDeployments.$inferSelect;

const MAX_ACTIVE_DEPLOYMENTS_PER_USER = 5;

const activeProcesses = new Map<number, ChildProcess>();

function sandboxEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NODE_NO_WARNINGS: "1", ...overrides };
  for (const key of ["PATH", "Path", "SYSTEMROOT", "SystemRoot", "WINDIR", "HOME", "USERPROFILE", "TEMP", "TMP"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function artifactDigest(content: unknown): string {
  return sha256(stableStringify(content));
}

function sourceDigest(files: FactorySourceFile[]): string {
  const entries = files.map((file) => ({ path: file.path, sha256: sha256(file.content) })).sort((a, b) => a.path.localeCompare(b.path));
  return sha256(stableStringify(entries));
}

function bumpPatch(version: string): string {
  const parts = version.split(".").map((part) => Number(part));
  const major = Number.isFinite(parts[0]) ? parts[0] : 1;
  const minor = Number.isFinite(parts[1]) ? parts[1] : 0;
  const patch = Number.isFinite(parts[2]) ? parts[2] : 0;
  return `${major}.${minor}.${patch + 1}`;
}

function assertSafeRelativePath(filePath: string): void {
  if (!filePath || filePath.includes("\0") || path.isAbsolute(filePath)) throw new Error("Unsafe generated source path");
  const normalized = path.normalize(filePath);
  if (normalized === ".." || normalized.startsWith(`..${path.sep}`) || normalized.includes(`${path.sep}..${path.sep}`)) {
    throw new Error("Unsafe generated source path");
  }
}

async function materializeFiles(files: Array<Pick<FactorySourceFile, "path" | "content">>, prefix: string): Promise<string> {
  const root = await mkdir(path.join(os.tmpdir(), prefix), { recursive: true }).then(() => path.join(os.tmpdir(), prefix));
  for (const file of files) {
    assertSafeRelativePath(file.path);
    const destination = path.resolve(root, file.path);
    if (!destination.startsWith(path.resolve(root) + path.sep)) throw new Error("Unsafe generated source path");
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, file.content, "utf8");
  }
  return root;
}

async function runSourceTests(workspace: string): Promise<{ ok: boolean; exitCode: number | null; stdout: string; stderr: string; durationMs: number }> {
  const testDir = path.join(workspace, "tests");
  const testFiles = (await readdir(testDir)).filter((name) => name.endsWith(".test.mjs")).sort();
  if (!testFiles.length) return { ok: false, exitCode: null, stdout: "", stderr: "No generated test files found", durationMs: 0 };
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--test", ...testFiles.map((file) => path.join("tests", file))], {
      cwd: workspace,
      env: sandboxEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        resolve({ ok: false, exitCode: null, stdout, stderr: stderr + "\nTest run timed out", durationMs: Date.now() - started });
      }
    }, 30_000);
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, exitCode: null, stdout, stderr: stderr + "\n" + error.message, durationMs: Date.now() - started });
    });
    child.once("exit", (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: exitCode === 0, exitCode, stdout, stderr, durationMs: Date.now() - started });
    });
  });
}

async function writeFactoryEvent(input: {
  buildId: number;
  deploymentId?: number | null;
  userId: number;
  eventType: string;
  severity?: string;
  summary: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  await db.insert(factoryEvents).values({
    buildId: input.buildId,
    deploymentId: input.deploymentId ?? null,
    userId: input.userId,
    eventType: input.eventType,
    severity: input.severity ?? "info",
    summary: input.summary,
    details: input.details ?? {},
  });
}

async function writeArtifact(input: {
  buildId: number;
  userId: number;
  deploymentId?: number | null;
  version: string;
  artifactType: string;
  name: string;
  content: Record<string, unknown>;
}) {
  const digest = artifactDigest(input.content);
  const [artifact] = await db.insert(factoryArtifacts).values({
    buildId: input.buildId,
    userId: input.userId,
    deploymentId: input.deploymentId ?? null,
    version: input.version,
    artifactType: input.artifactType,
    name: input.name,
    digest,
    content: input.content,
  }).returning();
  return artifact;
}

function assetTypeFor(productType: FactoryProductType): "website" | "saas" | "api" | "source_code" {
  if (productType === "website") return "website";
  if (productType === "authenticated_database_app") return "saas";
  if (productType === "paid_api") return "api";
  return "source_code";
}

function canonicalClassFor(productType: FactoryProductType): "website" | "application" | "api" {
  if (productType === "website") return "website";
  if (productType === "paid_api") return "api";
  return "application";
}

async function getOwnedProjectScope(userId: number, projectId: number) {
  const [project] = await db.select().from(businessProjects)
    .where(and(eq(businessProjects.id, projectId), eq(businessProjects.userId, userId))).limit(1);
  if (!project) return null;
  const workspace = project.workspaceId == null ? null : (await db.select().from(businessWorkspaces)
    .where(and(eq(businessWorkspaces.id, project.workspaceId), eq(businessWorkspaces.userId, userId))).limit(1))[0] ?? null;
  const workspaceCompatible = project.businessId == null || workspace?.businessId == null || workspace.businessId === project.businessId;
  return {
    ...project,
    businessId: project.businessId ?? workspace?.businessId ?? null,
    workspaceId: workspaceCompatible ? project.workspaceId ?? null : null,
  };
}

async function getOwnedBuild(userId: number, buildId: number): Promise<FactoryBuildRow | null> {
  const [build] = await db.select().from(factoryBuilds)
    .where(and(eq(factoryBuilds.id, buildId), eq(factoryBuilds.userId, userId))).limit(1);
  return build ?? null;
}

async function getSourceFiles(buildId: number, version: string) {
  return db.select().from(factorySourceFiles)
    .where(and(eq(factorySourceFiles.buildId, buildId), eq(factorySourceFiles.version, version)))
    .orderBy(factorySourceFiles.path);
}

export async function createFactoryBuild(input: {
  userId: number;
  projectId: number;
  productType: FactoryProductType;
  name: string;
  objective: string;
  requirements: Record<string, unknown>;
}) {
  const project = await getOwnedProjectScope(input.userId, input.projectId);
  if (!project) return { error: "Project not found", status: 404 } as const;
  const businessContext = project.businessId == null ? null : await resolveBusinessContext({ userId: input.userId, businessId: project.businessId });
  if (project.businessId != null && !businessContext) return { error: "Business not found", status: 404 } as const;
  const frozenBusinessContext = businessContext ? freezeBusinessContext(businessContext) : null;
  const files = renderFactorySource({
    productType: input.productType,
    name: input.name,
    objective: input.objective,
    requirements: input.requirements,
  });
  const digest = sourceDigest(files);
  const projectAsset = await registerAsset({
    userId: input.userId,
    projectId: project.id,
    businessId: project.businessId ?? undefined,
    workspaceId: project.workspaceId ?? undefined,
    assetName: input.name,
    assetType: assetTypeFor(input.productType),
    externalRef: `factory-build://pending/${digest.slice(0, 16)}`,
    metadata: { factoryProductType: input.productType, objective: input.objective },
  });
  await initializeUBAF();
  const canonical = await registerCanonicalAsset({
    userId: input.userId,
    classKey: canonicalClassFor(input.productType),
    canonicalName: input.name,
    description: input.objective,
    businessId: project.businessId ?? undefined,
    projectId: project.id,
    workspaceId: project.workspaceId ?? undefined,
    tags: ["software-factory", input.productType],
    externalUrl: `factory-build://pending/${digest.slice(0, 16)}`,
  });

  const build = await db.transaction(async (tx) => {
    const [row] = await tx.insert(factoryBuilds).values({
      userId: input.userId,
      businessId: project.businessId ?? null,
      workspaceId: project.workspaceId ?? null,
      projectId: project.id,
      assetId: projectAsset.id,
      canonicalAssetId: canonical.assetId,
      productType: input.productType,
      name: input.name,
      objective: input.objective,
      requirements: input.requirements,
      status: "scaffolded",
      currentVersion: "1.0.0",
      sourceDigest: digest,
      metadata: frozenBusinessContext ? { businessContext: frozenBusinessContext } : {},
    }).returning();
    await tx.insert(factorySourceFiles).values(files.map((file) => ({
      buildId: row.id,
      userId: input.userId,
      version: "1.0.0",
      path: file.path,
      content: file.content,
      sha256: sha256(file.content),
      fileRole: file.fileRole,
    })));
    await tx.update(businessProjects).set({ phase: "building", updatedAt: new Date() }).where(eq(businessProjects.id, project.id));
    await tx.insert(factoryEvents).values({
      buildId: row.id,
      userId: input.userId,
      eventType: "source_scaffolded",
      summary: `Generated ${files.length} immutable source files for ${input.productType}`,
      details: { version: "1.0.0", sourceDigest: digest, fileCount: files.length, ...(frozenBusinessContext ? { businessContext: frozenBusinessContext } : {}) },
    });
    return row;
  });

  const externalRef = `factory-build://${build.id}/1.0.0`;
  await updateAsset(projectAsset.id, input.userId, {
    externalRef,
    checksum: digest,
    sizeBytes: files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0),
    metadata: { factoryBuildId: build.id, factoryProductType: input.productType, objective: input.objective },
  }, "update", "Factory source scaffolded");
  await db.update(canonicalAssets).set({ externalUrl: externalRef, updatedAt: new Date() }).where(eq(canonicalAssets.id, canonical.assetId));
  await produceManifest(canonical.assetId, input.userId).catch(() => null);
  await writeArtifact({
    buildId: build.id,
    userId: input.userId,
    version: "1.0.0",
    artifactType: "source_manifest",
    name: "Source manifest",
    content: { version: "1.0.0", sourceDigest: digest, files: files.map((file) => ({ path: file.path, sha256: sha256(file.content), role: file.fileRole })) },
  });
  return { build, projectAssetId: projectAsset.id, canonicalAssetId: canonical.assetId } as const;
}

export async function createFactoryRevision(input: {
  userId: number;
  buildId: number;
  objective?: string;
  requirements?: Record<string, unknown>;
  changeSummary?: string;
}) {
  const build = await getOwnedBuild(input.userId, input.buildId);
  if (!build) return null;
  const objective = input.objective ?? build.objective;
  const requirements = input.requirements ?? (build.requirements as Record<string, unknown>);
  const files = renderFactorySource({ productType: build.productType as FactoryProductType, name: build.name, objective, requirements });
  const nextVersion = bumpPatch(build.currentVersion);
  const digest = sourceDigest(files);
  await db.transaction(async (tx) => {
    await tx.update(factoryBuilds).set({
      objective,
      requirements,
      status: "scaffolded",
      currentVersion: nextVersion,
      sourceDigest: digest,
      testStatus: "not_run",
      updatedAt: new Date(),
    }).where(eq(factoryBuilds.id, build.id));
    await tx.insert(factorySourceFiles).values(files.map((file) => ({
      buildId: build.id,
      userId: input.userId,
      version: nextVersion,
      path: file.path,
      content: file.content,
      sha256: sha256(file.content),
      fileRole: file.fileRole,
    })));
    await tx.insert(factoryEvents).values({
      buildId: build.id,
      userId: input.userId,
      eventType: "revision_created",
      summary: input.changeSummary ?? `Created source revision ${nextVersion}`,
      details: { version: nextVersion, sourceDigest: digest },
    });
  });
  if (build.assetId) {
    await updateAsset(build.assetId, input.userId, {
      currentVersion: nextVersion,
      externalRef: `factory-build://${build.id}/${nextVersion}`,
      checksum: digest,
      sizeBytes: files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0),
      deploymentStatus: "undeployed",
      metadata: { factoryBuildId: build.id, factoryProductType: build.productType, objective },
    }, "update", input.changeSummary ?? `Factory revision ${nextVersion}`);
  }
  if (build.canonicalAssetId) {
    await db.update(canonicalAssets).set({ version: nextVersion, externalUrl: `factory-build://${build.id}/${nextVersion}`, description: objective, updatedAt: new Date() })
      .where(eq(canonicalAssets.id, build.canonicalAssetId));
    await produceManifest(build.canonicalAssetId, input.userId).catch(() => null);
  }
  await writeArtifact({
    buildId: build.id,
    userId: input.userId,
    version: nextVersion,
    artifactType: "source_manifest",
    name: "Source manifest",
    content: { version: nextVersion, sourceDigest: digest, changeSummary: input.changeSummary ?? null, files: files.map((file) => ({ path: file.path, sha256: sha256(file.content), role: file.fileRole })) },
  });
  return getOwnedBuild(input.userId, input.buildId);
}

export async function runFactoryBuild(userId: number, buildId: number) {
  const build = await getOwnedBuild(userId, buildId);
  if (!build) return null;
  const version = build.currentVersion;
  const rows = await getSourceFiles(build.id, version);
  if (!rows.length) throw new Error("No immutable source rows found for the current version");
  const digest = sourceDigest(rows.map((row) => ({ path: row.path, content: row.content, fileRole: row.fileRole as FactorySourceFile["fileRole"] })));
  const workspace = await materializeFiles(rows, `sgg-factory-test-${build.id}-${version.replace(/\W/g, "-")}-${randomBytes(4).toString("hex")}`);
  let result;
  try {
    result = await runSourceTests(workspace);
  } finally {
    await rm(workspace, { recursive: true, force: true }).catch(() => null);
  }
  const report = {
    version,
    sourceDigest: digest,
    ok: result.ok,
    exitCode: result.exitCode,
    stdout: result.stdout.slice(-12_000),
    stderr: result.stderr.slice(-12_000),
    durationMs: result.durationMs,
    testFileCount: rows.filter((row) => row.fileRole === "test").length,
    executedAt: new Date().toISOString(),
  };
  const artifact = await writeArtifact({
    buildId: build.id,
    userId,
    version,
    artifactType: "test_report",
    name: `Test report ${version}`,
    content: report,
  });
  const metadata = {
    ...(build.metadata as Record<string, unknown>),
    ...(result.ok ? { testedVersion: version, testedDigest: digest, lastTestReportArtifactId: artifact.id } : { lastFailedTestReportArtifactId: artifact.id }),
  };
  const [updated] = await db.update(factoryBuilds).set({
    status: result.ok ? "tested" : "failed",
    testStatus: result.ok ? "passed" : "failed",
    metadata,
    lastBuildAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(factoryBuilds.id, build.id)).returning();
  await db.update(businessProjects).set({ phase: result.ok ? "testing" : "building", updatedAt: new Date() }).where(eq(businessProjects.id, build.projectId));
  if (build.assetId) {
    await updateAsset(build.assetId, userId, {
      checksum: digest,
      metadata: { factoryBuildId: build.id, factoryProductType: build.productType, testStatus: result.ok ? "passed" : "failed" },
    }, "update", result.ok ? `Factory tests passed for ${version}` : `Factory tests failed for ${version}`);
  }
  await writeFactoryEvent({
    buildId: build.id,
    userId,
    eventType: result.ok ? "tests_passed" : "tests_failed",
    severity: result.ok ? "info" : "error",
    summary: result.ok ? `Generated tests passed for ${build.name} ${version}` : `Generated tests failed for ${build.name} ${version}`,
    details: { version, sourceDigest: digest, artifactId: artifact.id, exitCode: result.exitCode, durationMs: result.durationMs },
  });
  return { build: updated, report, artifact };
}

export async function listFactoryBuilds(userId: number, filters: { projectId?: number; businessId?: number } = {}) {
  const conditions = [eq(factoryBuilds.userId, userId)];
  if (filters.projectId != null) conditions.push(eq(factoryBuilds.projectId, filters.projectId));
  if (filters.businessId != null) conditions.push(eq(factoryBuilds.businessId, filters.businessId));
  return db.select().from(factoryBuilds).where(and(...conditions)).orderBy(desc(factoryBuilds.createdAt));
}

export async function getFactoryBuildDetail(userId: number, buildId: number) {
  const build = await getOwnedBuild(userId, buildId);
  if (!build) return null;
  const [sourceFiles, artifacts, deployments, events] = await Promise.all([
    db.select().from(factorySourceFiles).where(eq(factorySourceFiles.buildId, buildId)).orderBy(factorySourceFiles.version, factorySourceFiles.path),
    db.select().from(factoryArtifacts).where(eq(factoryArtifacts.buildId, buildId)).orderBy(desc(factoryArtifacts.createdAt)),
    db.select().from(factoryDeployments).where(eq(factoryDeployments.buildId, buildId)).orderBy(desc(factoryDeployments.createdAt)),
    db.select().from(factoryEvents).where(eq(factoryEvents.buildId, buildId)).orderBy(desc(factoryEvents.createdAt)).limit(100),
  ]);
  return { build, sourceFiles, artifacts, deployments, events };
}

function targetEntry(productType: FactoryProductType): string {
  if (productType === "native_app") return "src/main.mjs";
  return "src/server.mjs";
}

async function waitForReady(child: ChildProcess, productType: FactoryProductType): Promise<{ port: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    let output = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error("Timed out waiting for deployment readiness: " + output.slice(-1000)))), 10_000);
    child.stdout?.on("data", (chunk) => {
      output += String(chunk);
      if (productType === "native_app") {
        if (output.includes('"READY"')) finish(() => resolve({ port: null, output }));
        return;
      }
      const match = output.match(/READY (\d+)/);
      if (match) finish(() => resolve({ port: Number(match[1]), output }));
    });
    child.stderr?.on("data", (chunk) => { output += String(chunk); });
    child.once("error", (error) => finish(() => reject(error)));
    child.once("exit", (code) => finish(() => reject(new Error(`Deployment target exited before readiness with code ${code}: ${output.slice(-1000)}`))));
  });
}

async function smokeLocalDeployment(build: FactoryBuildRow, baseUrl: string | null, adminToken?: string): Promise<Record<string, unknown>> {
  const productType = build.productType as FactoryProductType;
  if (productType === "native_app") return { checked: "process_ready" };
  if (!baseUrl) throw new Error("HTTP deployment target did not expose a loopback port");
  if (productType === "website") {
    const response = await fetch(baseUrl + "/");
    const body = await response.text();
    if (response.status !== 200 || !body.includes("<h1>")) throw new Error("Website smoke check did not return the generated page");
    return { checked: "http_render", status: response.status };
  }
  if (productType === "authenticated_database_app") {
    const email = `smoke-${Date.now()}@example.test`;
    const password = "smoke-password-123";
    const signup = await fetch(baseUrl + "/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
    if (signup.status !== 201) throw new Error("Authenticated app smoke signup failed");
    const login = await fetch(baseUrl + "/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
    const session = await login.json() as { token?: string };
    const notes = await fetch(baseUrl + "/notes", { headers: { authorization: `Bearer ${session.token}` } });
    if (notes.status !== 200) throw new Error("Authenticated app smoke notes request failed");
    return { checked: "auth_notes", status: notes.status };
  }
  if (productType === "paid_api") {
    if (!adminToken) throw new Error("Paid API smoke check requires its deployment admin token");
    const customerResponse = await fetch(baseUrl + "/admin/customers", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` }, body: JSON.stringify({ email: `smoke-${Date.now()}@example.test` }) });
    if (customerResponse.status !== 201) throw new Error("Paid API smoke customer provisioning failed");
    const customer = await customerResponse.json() as { customerId: number; apiKey: string };
    const unpaid = await fetch(baseUrl + "/v1/data", { headers: { "x-api-key": customer.apiKey } });
    if (unpaid.status !== 402) throw new Error("Paid API smoke did not enforce an inactive entitlement");
    const activation = { customerId: customer.customerId, idempotencyKey: `smoke-${randomBytes(8).toString("hex")}` };
    const firstActivation = await fetch(baseUrl + "/sandbox/billing/activate", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` }, body: JSON.stringify(activation) });
    const replayActivation = await fetch(baseUrl + "/sandbox/billing/activate", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` }, body: JSON.stringify(activation) });
    const firstBody = await firstActivation.json() as { receiptCount?: number };
    const replayBody = await replayActivation.json() as { receiptCount?: number; replay?: boolean };
    if (firstActivation.status !== 200 || replayActivation.status !== 200 || firstBody.receiptCount !== 1 || replayBody.receiptCount !== 1 || replayBody.replay !== true) throw new Error("Paid API smoke idempotent activation failed");
    const paid = await fetch(baseUrl + "/v1/data", { headers: { "x-api-key": customer.apiKey } });
    const paidBody = await paid.json() as { usageCount?: number };
    if (paid.status !== 200 || paidBody.usageCount !== 1) throw new Error("Paid API smoke paid usage metering failed");
    return { checked: "paid_entitlement_metering", status: paid.status, usageCount: paidBody.usageCount, idempotentReplay: true };
  }
  return { checked: "not_applicable" };
}

async function stopDeploymentTarget(deployment: FactoryDeploymentRow): Promise<void> {
  const child = activeProcesses.get(deployment.id);
  activeProcesses.delete(deployment.id);
  if (child && !child.killed) child.kill();
  // A stored PID is only a hint. Never signal it outside this process's child-process
  // map: after a server restart the PID may have been reused by an unrelated process.
  if (deployment.workspacePath) await rm(deployment.workspacePath, { recursive: true, force: true }).catch(() => null);
}

async function validateDeployableVersion(build: FactoryBuildRow, version: string, adapter: FactoryDeploymentAdapter) {
  const supported = (FACTORY_DEPLOYMENT_ADAPTERS[adapter].productTypes as readonly string[]).includes(build.productType);
  if (!supported) return { error: `${adapter} does not support ${build.productType}`, status: 422 } as const;
  const rows = await getSourceFiles(build.id, version);
  if (!rows.length) return { error: "Version not found", status: 404 } as const;
  const digest = sourceDigest(rows.map((row) => ({ path: row.path, content: row.content, fileRole: row.fileRole as FactorySourceFile["fileRole"] })));
  const passingReports = await db.select().from(factoryArtifacts)
    .where(and(eq(factoryArtifacts.buildId, build.id), eq(factoryArtifacts.version, version), eq(factoryArtifacts.artifactType, "test_report")))
    .orderBy(desc(factoryArtifacts.createdAt));
  const passing = passingReports.find((artifact) => (artifact.content as Record<string, unknown>).ok === true && (artifact.content as Record<string, unknown>).sourceDigest === digest);
  if (!passing) return { error: "This exact source version must pass its generated tests before deployment", status: 409 } as const;
  return { rows, digest } as const;
}

async function deployVersion(input: {
  build: FactoryBuildRow;
  userId: number;
  version: string;
  adapter: FactoryDeploymentAdapter;
  rollbackOfDeploymentId?: number;
}) {
  const { build, userId, version, adapter } = input;
  const validated = await validateDeployableVersion(build, version, adapter);
  if ("error" in validated) return validated;
  const { rows, digest } = validated;

  let txResult: { deployment: FactoryDeploymentRow; superseded: FactoryDeploymentRow[] };
  try {
    txResult = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${userId})`);
      const [locked] = await tx.select().from(factoryBuilds).where(eq(factoryBuilds.id, build.id)).limit(1).for("update");
      if (!locked) throw new Error("Build not found");
      const userDeployments = await tx.select().from(factoryDeployments)
        .where(and(eq(factoryDeployments.userId, userId), inArray(factoryDeployments.status, ["starting", "active"])));
      const active = userDeployments.filter((row) => row.buildId === build.id);
      if (active.some((row) => row.status === "starting")) {
        const error = new Error("A deployment for this build is already starting") as Error & { factoryStatus?: number };
        error.factoryStatus = 409;
        throw error;
      }
      const otherActiveCount = userDeployments.length - active.length;
      if (otherActiveCount + 1 > MAX_ACTIVE_DEPLOYMENTS_PER_USER) {
        const error = new Error(`At most ${MAX_ACTIVE_DEPLOYMENTS_PER_USER} factory deployments may be active for one account`) as Error & { factoryStatus?: number };
        error.factoryStatus = 409;
        throw error;
      }
      for (const row of active) {
        await tx.update(factoryDeployments).set({ status: "superseded", updatedAt: new Date() }).where(eq(factoryDeployments.id, row.id));
      }
      const [row] = await tx.insert(factoryDeployments).values({
        buildId: build.id,
        userId,
        version,
        adapter,
        status: "starting",
      }).returning();
      return { deployment: row, superseded: active };
    });
  } catch (error) {
    const status = (error as { factoryStatus?: number }).factoryStatus;
    if (status) return { error: error instanceof Error ? error.message : "Deployment conflict", status } as const;
    throw error;
  }
  const { deployment, superseded } = txResult;

  for (const row of superseded) {
    await stopDeploymentTarget(row);
    await db.update(factoryDeployments).set({ stoppedAt: new Date(), updatedAt: new Date() }).where(eq(factoryDeployments.id, row.id));
  }

  const workspace = await materializeFiles(rows, `sgg-factory-run-${build.id}-${version.replace(/\W/g, "-")}-${randomBytes(4).toString("hex")}`);
  let child: ChildProcess | null = null;
  let targetRef = `sandbox-host://${build.id}/${version}`;
  let smoke: Record<string, unknown> = { checked: "sandbox_manifest" };
  try {
    if (adapter === "local_process") {
      const env = sandboxEnv({ PORT: "0", HOST: "127.0.0.1" });
      let smokeAdminToken: string | undefined;
      if (build.productType === "authenticated_database_app" || build.productType === "paid_api") await mkdir(path.join(workspace, "data"), { recursive: true });
      if (build.productType === "authenticated_database_app") env.APP_DB_PATH = path.join(workspace, "data/app.sqlite");
      if (build.productType === "paid_api") {
        env.API_DB_PATH = path.join(workspace, "data/paid-api.sqlite");
        smokeAdminToken = randomBytes(18).toString("hex");
        env.FACTORY_ADMIN_TOKEN = smokeAdminToken;
      }
      child = spawn(process.execPath, [path.join(workspace, targetEntry(build.productType as FactoryProductType))], {
        cwd: workspace,
        env,
        stdio: [build.productType === "native_app" ? "pipe" : "ignore", "pipe", "pipe"],
      });
      const ready = await waitForReady(child, build.productType as FactoryProductType);
      if (ready.port) targetRef = `http://127.0.0.1:${ready.port}`;
      smoke = await smokeLocalDeployment(build, ready.port ? `http://127.0.0.1:${ready.port}` : null, smokeAdminToken);
      child.stdout?.on("data", () => undefined);
      child.stderr?.on("data", () => undefined);
      activeProcesses.set(deployment.id, child);
    }
    if (adapter === "sandbox_host") {
      const manifestRow = rows.find((row) => row.path === "manifest.json");
      if (!manifestRow) throw new Error("Sandbox deployment requires manifest.json");
      const manifest = JSON.parse(manifestRow.content) as { manifest_version?: number; permissions?: string[]; host_permissions?: string[]; background?: { service_worker?: string }; action?: { default_popup?: string } };
      if (manifest.manifest_version !== 3 || !Array.isArray(manifest.permissions) || manifest.permissions.some((permission) => permission !== "storage") || (manifest.host_permissions ?? []).length !== 0) {
        throw new Error("Browser extension sandbox rejected a manifest beyond least-privilege storage scope");
      }
      smoke = {
        checked: "sandbox_manifest",
        manifestVersion: manifest.manifest_version,
        permissions: manifest.permissions,
        hostPermissions: (manifest.host_permissions ?? []).length,
        serviceWorker: Boolean(manifest.background?.service_worker && rows.some((row) => row.path === manifest.background?.service_worker)),
        popup: Boolean(manifest.action?.default_popup && rows.some((row) => row.path === manifest.action?.default_popup)),
      };
      if (!smoke.serviceWorker || !smoke.popup) throw new Error("Browser extension sandbox manifest references missing source files");
    }
    const receipt = {
      deploymentId: deployment.id,
      buildId: build.id,
      productType: build.productType,
      adapter,
      version,
      sourceDigest: digest,
      targetRef,
      smoke,
      rollbackOfDeploymentId: input.rollbackOfDeploymentId ?? null,
      deployedAt: new Date().toISOString(),
    };
    const receiptDigest = artifactDigest(receipt);
    const [updated] = await db.update(factoryDeployments).set({
      status: "active",
      targetRef,
      processPid: child?.pid ?? null,
      workspacePath: workspace,
      receiptDigest,
      metadata: { smoke, sourceDigest: digest },
      deployedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(factoryDeployments.id, deployment.id)).returning();
    await writeArtifact({
      buildId: build.id,
      userId,
      deploymentId: deployment.id,
      version,
      artifactType: input.rollbackOfDeploymentId ? "rollback_receipt" : "deployment_receipt",
      name: input.rollbackOfDeploymentId ? `Rollback receipt ${version}` : `Deployment receipt ${version}`,
      content: receipt,
    });
    await db.update(factoryBuilds).set({ status: "deployed", updatedAt: new Date() }).where(eq(factoryBuilds.id, build.id));
    await db.update(businessProjects).set({ phase: "launched", updatedAt: new Date() }).where(eq(businessProjects.id, build.projectId));
    if (build.assetId) {
      await updateAsset(build.assetId, userId, {
        deploymentStatus: "deployed",
        externalRef: targetRef,
        checksum: digest,
        metadata: { factoryBuildId: build.id, factoryProductType: build.productType, deployedVersion: version, adapter },
      }, "deploy", `Factory ${input.rollbackOfDeploymentId ? "rollback" : "deployment"} ${version}`);
    }
    await writeFactoryEvent({
      buildId: build.id,
      deploymentId: deployment.id,
      userId,
      eventType: input.rollbackOfDeploymentId ? "deployment_rolled_back" : "deployment_started",
      summary: input.rollbackOfDeploymentId ? `Rolled back deployment to ${version}` : `Deployed ${build.name} ${version} with ${adapter}`,
      details: { version, adapter, targetRef, sourceDigest: digest, smoke },
    });
    return { deployment: updated, receipt } as const;
  } catch (error) {
    activeProcesses.delete(deployment.id);
    child?.kill();
    await rm(workspace, { recursive: true, force: true }).catch(() => null);
    const message = error instanceof Error ? error.message : "deployment failed";
    await db.update(factoryDeployments).set({ status: "failed", metadata: { error: message }, stoppedAt: new Date(), updatedAt: new Date() }).where(eq(factoryDeployments.id, deployment.id));
    await writeFactoryEvent({
      buildId: build.id,
      deploymentId: deployment.id,
      userId,
      eventType: "deployment_failed",
      severity: "error",
      summary: `Deployment failed for ${build.name} ${version}: ${message}`,
      details: { version, adapter, error: message },
    });
    throw error;
  }
}

export async function deployFactoryBuild(userId: number, buildId: number, adapter: FactoryDeploymentAdapter) {
  const build = await getOwnedBuild(userId, buildId);
  if (!build) return null;
  return deployVersion({ build, userId, version: build.currentVersion, adapter });
}

export async function rollbackFactoryDeployment(userId: number, deploymentId: number, toVersion: string) {
  const [deployment] = await db.select().from(factoryDeployments)
    .where(and(eq(factoryDeployments.id, deploymentId), eq(factoryDeployments.userId, userId))).limit(1);
  if (!deployment) return null;
  const build = await getOwnedBuild(userId, deployment.buildId);
  if (!build) return null;
  if (deployment.status !== "active") return { error: "Only an active deployment can be rolled back", status: 409 } as const;
  const preflight = await validateDeployableVersion(build, toVersion, deployment.adapter as FactoryDeploymentAdapter);
  if ("error" in preflight) return preflight;
  await stopDeploymentTarget(deployment);
  await db.update(factoryDeployments).set({ status: "rolled_back", stoppedAt: new Date(), updatedAt: new Date() }).where(eq(factoryDeployments.id, deployment.id));
  const result = await deployVersion({ build, userId, version: toVersion, adapter: deployment.adapter as FactoryDeploymentAdapter, rollbackOfDeploymentId: deployment.id });
  return result;
}

export async function performFactoryMaintenance(userId: number, buildId: number, action: "health_check" | "restart") {
  const build = await getOwnedBuild(userId, buildId);
  if (!build) return null;
  const [deployment] = await db.select().from(factoryDeployments)
    .where(and(eq(factoryDeployments.buildId, build.id), eq(factoryDeployments.userId, userId), eq(factoryDeployments.status, "active")))
    .orderBy(desc(factoryDeployments.createdAt)).limit(1);
  if (!deployment) return { error: "No active deployment", status: 409 } as const;
  let healthy = true;
  let detail: Record<string, unknown> = { adapter: deployment.adapter };
  if (deployment.adapter === "local_process") {
    const child = activeProcesses.get(deployment.id);
    healthy = Boolean(child && !child.killed && child.exitCode === null);
    if (healthy && deployment.targetRef?.startsWith("http://")) {
      const response = await fetch(deployment.targetRef + "/").catch(() => null);
      healthy = response != null && response.status < 500;
      detail = { ...detail, httpStatus: response?.status ?? null };
    }
  }
  const receipt = {
    buildId: build.id,
    deploymentId: deployment.id,
    action,
    healthy,
    detail,
    checkedAt: new Date().toISOString(),
  };
  await writeArtifact({
    buildId: build.id,
    userId,
    deploymentId: deployment.id,
    version: deployment.version,
    artifactType: "maintenance_receipt",
    name: `Maintenance ${action}`,
    content: receipt,
  });
  await writeFactoryEvent({
    buildId: build.id,
    deploymentId: deployment.id,
    userId,
    eventType: "maintenance_completed",
    severity: healthy ? "info" : "error",
    summary: `Maintenance ${action} ${healthy ? "passed" : "found an unhealthy deployment"}`,
    details: receipt,
  });
  if (action === "restart") {
    await stopDeploymentTarget(deployment);
    await db.update(factoryDeployments).set({ status: "stopped", stoppedAt: new Date(), updatedAt: new Date() }).where(eq(factoryDeployments.id, deployment.id));
    const restarted = await deployVersion({ build, userId, version: deployment.version, adapter: deployment.adapter as FactoryDeploymentAdapter });
    if (restarted && typeof restarted === "object" && "error" in restarted) return restarted;
    return { receipt, restarted };
  }
  return { receipt };
}

export async function stopFactoryDeployment(userId: number, deploymentId: number) {
  const [deployment] = await db.select().from(factoryDeployments)
    .where(and(eq(factoryDeployments.id, deploymentId), eq(factoryDeployments.userId, userId))).limit(1);
  if (!deployment) return null;
  if (deployment.status !== "active" && deployment.status !== "starting") return { error: "Deployment is not active", status: 409 } as const;
  await stopDeploymentTarget(deployment);
  const [updated] = await db.update(factoryDeployments).set({ status: "stopped", stoppedAt: new Date(), updatedAt: new Date() })
    .where(eq(factoryDeployments.id, deployment.id)).returning();
  await writeFactoryEvent({
    buildId: deployment.buildId,
    deploymentId,
    userId,
    eventType: "deployment_stopped",
    summary: `Stopped deployment ${deploymentId}`,
    details: { version: deployment.version, adapter: deployment.adapter },
  });
  return { deployment: updated };
}
