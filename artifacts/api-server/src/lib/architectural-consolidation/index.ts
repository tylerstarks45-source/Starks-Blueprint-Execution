import { z } from "zod";
import fs from "node:fs";
import path from "node:path";
import { DependencyManager, MilestonePlanner, handleTaskCompletion, handleTaskFailure, runPlanningEngine } from "../planning-engine";
import { captureAutoMemory, recordProjectCompletionLessons, retrieveGovernedMemory, retrieveRelevantMemory } from "../memory-engine";
import { getRelevantLongTermMemory, longTermMemoryKey, upsertLongTermMemory, withLongTermMemoryWriteLock } from "../memory-engine/long-term-memory";
import { addKnowledgeEntry, getRelevantKnowledge } from "../memory-engine/knowledge-memory";
import { getOrCreateBusinessMemory, mergeBusinessMemory } from "../memory-engine/business-memory";
import {
  FACTORY_PRODUCT_TYPES,
  createFactoryBuild,
  createFactoryRevision,
  deployFactoryBuild,
  getFactoryBuildDetail,
  listFactoryBuilds,
  performFactoryMaintenance,
  rollbackFactoryDeployment,
  runFactoryBuild,
  stopFactoryDeployment,
  type FactoryProductType,
} from "../software-factory";
import { enqueue, type EnqueueJobOptions, type JobPayload, type JobType } from "../runtime/jobs";
import {
  createComputerBrowserSession,
  executeComputerBrowserTask,
  getComputerBrowserSessionState,
} from "../computer-browser-operation";
import { routeDeviceExecution } from "../device-control";

/**
 * ASCENSION Final Phase B canonical architecture plane. This module is the
 * executable compatibility facade for planes that already have one authoritative
 * implementation. It deliberately preserves the specialized systems as
 * composition/advisory layers instead of deleting working functionality.
 */
export const ARCHITECTURAL_CONSOLIDATION_CONTRACT_VERSION = "ascension-final.architectural-consolidation/v1";

export interface CanonicalArchitecturePlane {
  id: string;
  authoritativeService: string;
  executableEntryPoint: string;
  responsibility: string;
  preservedSpecializedLayers: string[];
  compatibilityLayers: string[];
  prohibitedDuplicateBehavior: string;
  validationEvidence: string[];
}

export const CANONICAL_ARCHITECTURE_PLANES: CanonicalArchitecturePlane[] = [
  {
    id: "executable-planning",
    authoritativeService: "planning-engine",
    executableEntryPoint: "runCanonicalExecutablePlanning",
    responsibility: "Executable project/task planning, readiness validation, prioritization, milestone assignment and next-task decisioning.",
    preservedSpecializedLayers: ["executive-plan", "strategic-planning", "operational-planning", "unified-orchestration", "cognitive-foundation/orchestration"],
    compatibilityLayers: ["executive-brain advisory integrations", "HELIX cognitive collaboration"],
    prohibitedDuplicateBehavior: "No advisory or cognitive orchestration layer may become a second executable project/task planner.",
    validationEvidence: ["artifacts/api-server/src/__tests__/ascension-final-phaseb-architectural-consolidation.test.ts", "artifacts/api-server/src/__tests__/ascension-phase04-core-brains.test.ts"],
  },
  {
    id: "memory-access",
    authoritativeService: "memory-engine",
    executableEntryPoint: "retrieveCanonicalMemory",
    responsibility: "Canonical memory retrieval, scoped memory writing, governed retrieval and learning-memory provenance composition.",
    preservedSpecializedLayers: ["executive-learning", "learning-lifecycle", "knowledge-graph", "ash-brain"],
    compatibilityLayers: ["HELIX governed retrieval", "cognitive memory brain adapter"],
    prohibitedDuplicateBehavior: "Learning and knowledge systems may write/prove provenance but may not expose a parallel memory retrieval plane.",
    validationEvidence: ["artifacts/api-server/src/__tests__/ascension-final-phaseb-architectural-consolidation.test.ts", "artifacts/api-server/src/__tests__/ascension-phase09-memory-learning.test.ts"],
  },
  {
    id: "external-integration",
    authoritativeService: "universal-connections composition over connectors/provider-gateway/ADAPT/MCP/custom-integrations",
    executableEntryPoint: "canonicalIntegrationResponsibility",
    responsibility: "Known-provider connector execution, unfamiliar-platform lifecycle acquisition, generated custom adapters, governed MCP tools and credential/health/event scoping.",
    preservedSpecializedLayers: ["connectors", "connections-hub", "provider-gateway", "universal-connections", "custom-integrations", "adapt", "mcp"],
    compatibilityLayers: ["ASH capability discovery", "Connections Hub frontend contracts"],
    prohibitedDuplicateBehavior: "No plane may bypass credential scoping, provider contracts, ADAPT lifecycle controls or MCP pinning/quarantine controls.",
    validationEvidence: ["artifacts/api-server/src/__tests__/ascension-final-phaseb-architectural-consolidation.test.ts", "artifacts/api-server/src/__tests__/project-adapt-unfamiliar-platform-e2e.test.ts", "artifacts/api-server/src/__tests__/ascension-phase13-mcp.test.ts"],
  },
  {
    id: "asset-software-production",
    authoritativeService: "software-factory executable build/deployment substrate",
    executableEntryPoint: "executeCanonicalFactoryBuild",
    responsibility: "Canonical generated-source builds, isolated execution, deployment adapters, rollback and asset registration.",
    preservedSpecializedLayers: ["builder-backend", "business-lifecycle", "business-experience-builder", "unified-builder-runtime", "apex"],
    compatibilityLayers: ["Builder user experience", "controlled business lifecycle asset generation", "APEX autonomous software engineering"],
    prohibitedDuplicateBehavior: "No composition layer may implement a competing generated-source build/deploy engine.",
    validationEvidence: ["artifacts/api-server/src/__tests__/ascension-final-phaseb-architectural-consolidation.test.ts", "artifacts/api-server/src/__tests__/ascension-phase15-apex-autonomous-software.test.ts", "artifacts/api-server/src/__tests__/ascension-phase18-business-lifecycle.test.ts"],
  },
  {
    id: "durable-execution",
    authoritativeService: "runtime/jobs durable execution substrate",
    executableEntryPoint: "enqueueCanonicalRuntimeJob",
    responsibility: "Durable DB-backed job ownership, idempotency, dependencies, leases, heartbeats, checkpoints, retry, cancellation and recovery.",
    preservedSpecializedLayers: ["runtime/worker", "runtime/scheduler", "runtime/durable-workflows", "self-healing"],
    compatibilityLayers: ["OMEGA", "ADAPT operations", "business lifecycle", "NEXUS metered operations"],
    prohibitedDuplicateBehavior: "No subsystem may introduce an independent persistent execution queue or insert runtime jobs outside runtime/jobs.",
    validationEvidence: ["artifacts/api-server/src/__tests__/ascension-final-phaseb-architectural-consolidation.test.ts", "artifacts/api-server/src/__tests__/ascension-phase16-durable-execution.test.ts"],
  },
  {
    id: "computer-browser-device-environment",
    authoritativeService: "computer-browser-operation composition over server browser and device-control planes",
    executableEntryPoint: "executeCanonicalComputerBrowserTask",
    responsibility: "Persistent browser/device sessions with explicit execution-plane selection, checkpoints, intervention, audit events and security boundaries.",
    preservedSpecializedLayers: ["browser-intelligence", "browser/crawler", "device-control", "device-lifecycle"],
    compatibilityLayers: ["computer-browser-brain", "ADAPT governed browser fallback"],
    prohibitedDuplicateBehavior: "Device execution must not bypass permission manifests, pairing, approval, audit or public-navigation/server-browser boundaries.",
    validationEvidence: ["artifacts/api-server/src/__tests__/ascension-final-phaseb-architectural-consolidation.test.ts", "artifacts/api-server/src/__tests__/ascension-phase14-computer-browser.test.ts"],
  },
];

// Planning facade: planning-engine is the executable authority. Strategic,
// operational, executive and unified-orchestration layers remain advisors.
export async function runCanonicalExecutablePlanning(params: Parameters<typeof runPlanningEngine>[0]): ReturnType<typeof runPlanningEngine> {
  return runPlanningEngine(params);
}

export const canonicalMilestonePlanner = MilestonePlanner;
export const canonicalDependencyManager = DependencyManager;
export const completeCanonicalPlanningTask = handleTaskCompletion;
export const failCanonicalPlanningTask = handleTaskFailure;

// Memory facade: memory-engine is the memory access authority. Learning and
// knowledge systems are provenance/write/processing layers, not parallel readers.
export async function retrieveCanonicalMemory(params: Parameters<typeof retrieveRelevantMemory>[0]): ReturnType<typeof retrieveRelevantMemory> {
  return retrieveRelevantMemory(params);
}

export async function retrieveCanonicalGovernedMemory(params: Parameters<typeof retrieveGovernedMemory>[0]): ReturnType<typeof retrieveGovernedMemory> {
  return retrieveGovernedMemory(params);
}

export async function captureCanonicalAutoMemory(params: Parameters<typeof captureAutoMemory>[0]): ReturnType<typeof captureAutoMemory> {
  return captureAutoMemory(params);
}

export async function recordCanonicalProjectCompletionLessons(params: Parameters<typeof recordProjectCompletionLessons>[0]): ReturnType<typeof recordProjectCompletionLessons> {
  return recordProjectCompletionLessons(params);
}

// Focused memory compatibility aliases keep assistant/runtime consumers on the
// memory-engine pathway instead of direct low-level memory module imports.
export const retrieveCanonicalLongTermMemory = getRelevantLongTermMemory;
export const canonicalLongTermMemoryKey = longTermMemoryKey;
export const upsertCanonicalLongTermMemory = upsertLongTermMemory;
export const withCanonicalLongTermMemoryWriteLock = withLongTermMemoryWriteLock;
export const retrieveCanonicalKnowledgeMemory = getRelevantKnowledge;
export const addCanonicalKnowledgeEntry = addKnowledgeEntry;
export const getOrCreateCanonicalBusinessMemory = getOrCreateBusinessMemory;
export const mergeCanonicalBusinessMemory = mergeBusinessMemory;

// Factory facade: software-factory is the executable generated-source build and
// deployment substrate. Builder/APEX/business lifecycle compose through it.
export { FACTORY_PRODUCT_TYPES };
export type { FactoryProductType };

export async function createCanonicalFactoryBuild(input: Parameters<typeof createFactoryBuild>[0]): ReturnType<typeof createFactoryBuild> {
  return createFactoryBuild(input);
}

export async function executeCanonicalFactoryBuild(userId: number, buildId: number): ReturnType<typeof runFactoryBuild> {
  return runFactoryBuild(userId, buildId);
}

export async function deployCanonicalFactoryBuild(userId: number, buildId: number, adapter: Parameters<typeof deployFactoryBuild>[2]): ReturnType<typeof deployFactoryBuild> {
  return deployFactoryBuild(userId, buildId, adapter);
}

export async function rollbackCanonicalFactoryDeployment(userId: number, deploymentId: number, toVersion: string): ReturnType<typeof rollbackFactoryDeployment> {
  return rollbackFactoryDeployment(userId, deploymentId, toVersion);
}

export async function stopCanonicalFactoryDeployment(userId: number, deploymentId: number): ReturnType<typeof stopFactoryDeployment> {
  return stopFactoryDeployment(userId, deploymentId);
}

export async function createCanonicalFactoryRevision(input: Parameters<typeof createFactoryRevision>[0]): ReturnType<typeof createFactoryRevision> {
  return createFactoryRevision(input);
}

export async function getCanonicalFactoryBuildDetail(userId: number, buildId: number): ReturnType<typeof getFactoryBuildDetail> {
  return getFactoryBuildDetail(userId, buildId);
}

export async function listCanonicalFactoryBuilds(userId: number, options: Parameters<typeof listFactoryBuilds>[1]): ReturnType<typeof listFactoryBuilds> {
  return listFactoryBuilds(userId, options);
}

export async function performCanonicalFactoryMaintenance(userId: number, buildId: number, action: Parameters<typeof performFactoryMaintenance>[2]): ReturnType<typeof performFactoryMaintenance> {
  return performFactoryMaintenance(userId, buildId, action);
}

// Runtime facade: all durable background execution enters through runtime/jobs.
export async function enqueueCanonicalRuntimeJob(jobType: JobType, payload: JobPayload, opts: EnqueueJobOptions = {}): Promise<string> {
  return enqueue(jobType, payload, opts);
}

// Environment facade: computer-browser-operation owns composition of server
// browser and device-control execution while preserving their security boundaries.
export async function createCanonicalComputerBrowserSession(userId: number, input: Parameters<typeof createComputerBrowserSession>[1]): ReturnType<typeof createComputerBrowserSession> {
  return createComputerBrowserSession(userId, input);
}

export async function executeCanonicalComputerBrowserTask(userId: number, sessionId: string, input: Parameters<typeof executeComputerBrowserTask>[2]): ReturnType<typeof executeComputerBrowserTask> {
  return executeComputerBrowserTask(userId, sessionId, input);
}

export async function getCanonicalComputerBrowserSessionState(userId: number, sessionId: string): ReturnType<typeof getComputerBrowserSessionState> {
  return getComputerBrowserSessionState(userId, sessionId);
}

export async function routeCanonicalDeviceExecution(userId: number, input: Parameters<typeof routeDeviceExecution>[1]): ReturnType<typeof routeDeviceExecution> {
  return routeDeviceExecution(userId, input);
}

export const CANONICAL_INTEGRATION_LIFECYCLE_STATES = ["discovered", "researched", "authorized", "connected", "tested", "registered", "active", "degraded", "repairing", "revoked"] as const;
export const CANONICAL_INTEGRATION_HEALTH_STATES = ["unknown", "healthy", "warning", "degraded", "offline"] as const;

const sensitiveKeyPattern = /(?:^|[_\-.])(secret|password|token|api[_\-.]?key|authorization|private[_\-.]?key|client[_\-.]?secret|credential[_\-.]?value)(?:$|[_\-.])/i;

function containsSensitiveKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsSensitiveKey);
  if (!value || typeof value !== "object") return false;
  return Object.entries(value as Record<string, unknown>).some(([key, entry]) => sensitiveKeyPattern.test(key) || containsSensitiveKey(entry));
}

/** Cross-plane integration execution envelope. Connector, ADAPT, custom-adapter
 * and MCP implementations retain their specialized transports, but govern the
 * same identity, authorization, lifecycle, credential-reference, capability,
 * health, execution and sanitized-event fields. */
export const canonicalIntegrationExecutionContractSchema = z.object({
  contractVersion: z.literal(ARCHITECTURAL_CONSOLIDATION_CONTRACT_VERSION),
  integrationPlane: z.enum(["known_connector", "unfamiliar_platform", "generated_custom_adapter", "governed_mcp", "composition"]),
  providerId: z.string().trim().min(1).max(240),
  connectionId: z.string().trim().max(240).nullable(),
  operationId: z.string().trim().min(1).max(240),
  capabilityId: z.string().trim().max(500).nullable(),
  ownerUserId: z.number().int().positive(),
  businessId: z.number().int().positive().nullable(),
  lifecycleState: z.enum(CANONICAL_INTEGRATION_LIFECYCLE_STATES),
  healthState: z.enum(CANONICAL_INTEGRATION_HEALTH_STATES),
  credentialReference: z.object({
    credentialId: z.string().trim().max(240).nullable(),
    fingerprintSha256: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    secretMaterialPresent: z.literal(false),
  }).strict(),
  permissionScope: z.array(z.string().trim().min(1).max(240)).max(100),
  execution: z.object({
    executionId: z.string().trim().min(1).max(240),
    idempotencyKey: z.string().trim().min(4).max(240),
    status: z.enum(["succeeded", "failed", "blocked", "cancelled", "uncertain"]),
    startedAt: z.string().datetime(),
    completedAt: z.string().datetime().nullable(),
    costReservationId: z.string().trim().max(240).nullable(),
  }).strict(),
  evidence: z.object({
    summary: z.string().max(2000),
    events: z.array(z.object({
      eventType: z.string().max(120),
      severity: z.enum(["info", "warning", "critical"]),
      summary: z.string().max(1000),
    }).catchall(z.unknown())).max(100),
    providerResponseSecretFree: z.literal(true),
  }).catchall(z.unknown()),
}).strict().superRefine((value, ctx) => {
  if (containsSensitiveKey(value.evidence)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "integration evidence must not contain credential-shaped keys" });
});

export type CanonicalIntegrationExecutionContract = z.infer<typeof canonicalIntegrationExecutionContractSchema>;

export function validateCanonicalIntegrationExecutionContract(input: unknown): CanonicalIntegrationExecutionContract {
  return canonicalIntegrationExecutionContractSchema.parse(input);
}

export type CanonicalIntegrationResponsibility = {
  plane: "known_connector" | "unfamiliar_platform" | "generated_custom_adapter" | "governed_mcp" | "composition";
  authoritativeOwner: string;
  sharedContracts: string[];
};

export function canonicalIntegrationResponsibility(kind: CanonicalIntegrationResponsibility["plane"]): CanonicalIntegrationResponsibility {
  const sharedContracts = ["ownership scope", "credential reference", "permission boundary", "lifecycle state", "health/status", "structured execution result", "sanitized audit/event evidence"];
  switch (kind) {
    case "known_connector":
      return { plane: kind, authoritativeOwner: "connectors + provider-gateway", sharedContracts };
    case "unfamiliar_platform":
      return { plane: kind, authoritativeOwner: "ADAPT + universal-connections", sharedContracts };
    case "generated_custom_adapter":
      return { plane: kind, authoritativeOwner: "custom-integrations governed by universal-connections", sharedContracts };
    case "governed_mcp":
      return { plane: kind, authoritativeOwner: "mcp pinned/quarantined execution", sharedContracts };
    default:
      return { plane: "composition", authoritativeOwner: "universal-connections", sharedContracts };
  }
}

function readRepoFile(repoRoot: string, repoPath: string): string {
  return fs.readFileSync(path.join(repoRoot, repoPath), "utf8");
}

function hasImport(source: string, modulePath: string): boolean {
  return source.includes(`from "${modulePath}"`) || source.includes(`from '${modulePath}'`);
}

export function verifyArchitecturalConsolidation(repoRoot: string): { passed: boolean; failures: string[]; planes: CanonicalArchitecturePlane[] } {
  const failures: string[] = [];
  const requireCondition = (condition: boolean, message: string) => { if (!condition) failures.push(message); };
  const sourceOf = (repoPath: string) => {
    try {
      return readRepoFile(repoRoot, repoPath);
    } catch {
      failures.push(`missing implementation source ${repoPath}`);
      return "";
    }
  };

  const canonicalBrains = sourceOf("artifacts/api-server/src/lib/cognitive-foundation/canonical-brain-implementations.ts");
  requireCondition(hasImport(canonicalBrains, "../architectural-consolidation"), "cognitive canonical brains do not use the architectural consolidation facade");
  requireCondition(!hasImport(canonicalBrains, "../planning-engine"), "cognitive canonical brains still import planning-engine directly");
  requireCondition(!hasImport(canonicalBrains, "../memory-engine"), "cognitive canonical brains still import memory-engine directly");

  const helix = sourceOf("artifacts/api-server/src/lib/cognitive-foundation/helix-orchestrator.ts");
  requireCondition(hasImport(helix, "../architectural-consolidation"), "HELIX does not use canonical memory facade");
  requireCondition(!hasImport(helix, "../memory-engine"), "HELIX still imports memory-engine directly");

  for (const repoPath of [
    "artifacts/api-server/src/lib/business-lifecycle/index.ts",
    "artifacts/api-server/src/lib/builder-backend/index.ts",
    "artifacts/api-server/src/lib/apex/index.ts",
    "artifacts/api-server/src/lib/adapt/execution.ts",
    "artifacts/api-server/src/lib/ash-agent/lifecycle-tools.ts",
    "artifacts/api-server/src/lib/nexus/business-capabilities.ts",
  ]) {
    const source = sourceOf(repoPath);
    requireCondition(hasImport(source, "../architectural-consolidation"), `${repoPath} does not use canonical factory facade`);
    requireCondition(!hasImport(source, "../software-factory"), `${repoPath} still imports software-factory directly`);
  }

  const engineeringBrains = sourceOf("artifacts/api-server/src/lib/cognitive-foundation/engineering-brain-implementations.ts");
  requireCondition(hasImport(engineeringBrains, "../architectural-consolidation"), "engineering brains do not use canonical environment/runtime facade");
  requireCondition(!hasImport(engineeringBrains, "../computer-browser-operation"), "engineering brains still import computer-browser-operation directly");
  requireCondition(!hasImport(engineeringBrains, "../device-control"), "engineering brains still import device-control directly");

  const universalConnections = sourceOf("artifacts/api-server/src/lib/universal-connections/index.ts");
  requireCondition(universalConnections.includes("../provider-gateway/directory"), "universal-connections does not compose provider-gateway directory");
  requireCondition(universalConnections.includes("../custom-integrations"), "universal-connections does not compose custom integrations");
  requireCondition(universalConnections.includes("../connectors/registry"), "universal-connections does not compose connector registry");

  const computerBrowser = sourceOf("artifacts/api-server/src/lib/computer-browser-operation/index.ts");
  requireCondition(computerBrowser.includes("../device-control"), "computer-browser-operation does not compose device-control");
  requireCondition(computerBrowser.includes("../browser-intelligence"), "computer-browser-operation does not compose browser-intelligence");

  const runtimeJobs = sourceOf("artifacts/api-server/src/lib/runtime/jobs.ts");
  requireCondition(runtimeJobs.includes("tx.insert(runtimeJobsTable)"), "runtime/jobs is missing canonical durable job insertion");
  const libRoot = path.join(repoRoot, "artifacts/api-server/src/lib");
  const queueInsertions: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".ts")) {
        const rel = path.relative(repoRoot, full).replace(/\\/g, "/");
        if (rel === "artifacts/api-server/src/lib/runtime/jobs.ts" || rel === "artifacts/api-server/src/lib/architectural-consolidation/index.ts") continue;
        const source = fs.readFileSync(full, "utf8");
        if (source.includes("insert(runtimeJobsTable)")) queueInsertions.push(rel);
      }
    }
  };
  walk(libRoot);
  requireCondition(queueInsertions.length === 0, `independent runtime job insertion paths detected: ${queueInsertions.join(", ")}`);

  const directEnqueueCallers: string[] = [];
  const scanDirectEnqueue = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) scanDirectEnqueue(full);
      else if (entry.isFile() && entry.name.endsWith(".ts")) {
        const rel = path.relative(repoRoot, full).replace(/\\/g, "/");
        if (rel === "artifacts/api-server/src/lib/architectural-consolidation/index.ts" || rel.includes("/lib/runtime/")) continue;
        const source = fs.readFileSync(full, "utf8");
        if (/\benqueue\s*\(/.test(source)) directEnqueueCallers.push(rel);
      }
    }
  };
  scanDirectEnqueue(libRoot);
  scanDirectEnqueue(path.join(repoRoot, "artifacts/api-server/src/routes"));
  requireCondition(directEnqueueCallers.length === 0, `durable enqueue callers bypassing canonical facade detected: ${directEnqueueCallers.join(", ")}`);

  for (const repoPath of [
    "artifacts/api-server/src/lib/executive-brain/planning-integration.ts",
    "artifacts/api-server/src/lib/executive-brain/operational-integration.ts",
    "artifacts/api-server/src/lib/executive-brain/unified-orchestration-integration.ts",
  ]) {
    const source = sourceOf(repoPath);
    requireCondition(source.includes("Advisory"), `${repoPath} does not preserve an advisory integration contract`);
  }

  return { passed: failures.length === 0, failures, planes: CANONICAL_ARCHITECTURE_PLANES };
}
