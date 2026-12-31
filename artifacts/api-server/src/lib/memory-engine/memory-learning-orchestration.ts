import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  learningEvaluations,
  learningPackageVersions,
  learningPackages,
} from "@workspace/db";
import {
  activateLearningPackageVersion,
  compileLearningPackage,
  evaluateLearningPackageVersion,
} from "../learning-lifecycle";
import { retrieveGovernedMemory, type GovernedMemoryRetrievalResult } from "./advanced-memory";
import { syncMemoryKnowledgeGraph, type MemoryGraphSyncResult } from "./memory-knowledge-graph";

// ASCENSION Phase 09 integration surface: governed retrieval + provenance-backed
// graph synchronization + existing measured learning lifecycle. The learning
// lifecycle functions are reused rather than duplicated.

export interface LearningGovernanceSnapshot {
  packageCount: number;
  versionCount: number;
  rawObservations: number;
  candidateLessons: number;
  verifiedLessons: number;
  approvedOperationalImprovements: number;
  rejectedImprovements: number;
  deprecatedVersions: number;
  baselineEvaluationDatasets: string[];
  versionedBehavioralChanges: boolean;
  regressionComparisonRequired: true;
}

export interface MemoryKnowledgeLearningRunResult {
  retrieval: GovernedMemoryRetrievalResult;
  graph: MemoryGraphSyncResult;
  learning: {
    compiled: boolean;
    duplicateCompile: boolean;
    packageId: string | null;
    versionId: string | null;
    version: number | null;
    evaluationId: string | null;
    evaluationVerdict: string | null;
    missingStepReductionPercent: number | null;
    failedStepReductionPercent: number | null;
    activated: boolean;
    activeVersion: number | null;
    snapshot: LearningGovernanceSnapshot;
  };
  lifecycleSeparationVerified: boolean;
  outcomeBasedImprovementVerified: boolean;
}

export async function getLearningGovernanceSnapshot(userId: number, businessId: number): Promise<LearningGovernanceSnapshot> {
  const packages = await db.select().from(learningPackages).where(and(
    eq(learningPackages.userId, userId),
    eq(learningPackages.businessId, businessId),
  ));
  const packageDbIds = packages.map((pkg) => pkg.id);
  const versions = packageDbIds.length === 0 ? [] : await db.select().from(learningPackageVersions)
    .where(inArray(learningPackageVersions.packageDbId, packageDbIds));
  const versionDbIds = versions.map((version) => version.id);
  const evaluations = versionDbIds.length === 0 ? [] : await db.select().from(learningEvaluations)
    .where(inArray(learningEvaluations.versionDbId, versionDbIds));

  const rawObservations = versions.reduce((count, version) => {
    const refs = Array.isArray(version.evidenceRefs) ? version.evidenceRefs : [];
    return count + refs.length;
  }, 0);
  const scenarioKeys = [...new Set(evaluations.map((evaluation) => evaluation.scenarioKey))].sort();
  return {
    packageCount: packages.length,
    versionCount: versions.length,
    rawObservations,
    candidateLessons: versions.filter((version) => version.status === "draft").length,
    verifiedLessons: versions.filter((version) => ["evaluated", "active", "deprecated"].includes(version.status)).length,
    approvedOperationalImprovements: versions.filter((version) => version.status === "active").length,
    rejectedImprovements: versions.filter((version) => version.status === "failed").length,
    deprecatedVersions: versions.filter((version) => version.status === "deprecated").length,
    baselineEvaluationDatasets: scenarioKeys,
    versionedBehavioralChanges: versions.every((version) => typeof version.version === "number" && version.version > 0 && typeof version.compileHash === "string"),
    regressionComparisonRequired: true,
  };
}

function ensureServiceSuccess<T>(result: T | { error: string; status: number }, label: string): asserts result is T {
  if (result && typeof result === "object" && "error" in result) {
    throw new Error(`${label} failed: ${String((result as { error: unknown }).error)}`);
  }
}

export async function runGovernedMemoryKnowledgeLearning(params: {
  userId: number;
  businessId: number;
  projectId?: number | null;
  query: string;
  workflowId?: string;
  packageName?: string;
  compileIdempotencyKey?: string;
  evaluationIdempotencyKey?: string;
  scenarioKey?: string;
  requiredStepKeys?: string[];
  contradictions?: Array<{ leftSourceReference: string; rightSourceReference: string; reason: string; confidence?: number }>;
  maxResults?: number;
  contextBudgetChars?: number;
}): Promise<MemoryKnowledgeLearningRunResult> {
  let compileResult: Awaited<ReturnType<typeof compileLearningPackage>> | null = null;
  let evaluationResult: Awaited<ReturnType<typeof evaluateLearningPackageVersion>> | null = null;
  let activationResult: Awaited<ReturnType<typeof activateLearningPackageVersion>> | null = null;

  if (params.workflowId) {
    if (!params.packageName || !params.compileIdempotencyKey || !params.evaluationIdempotencyKey) {
      throw new Error("Learning compilation requires packageName, compileIdempotencyKey and evaluationIdempotencyKey");
    }
    compileResult = await compileLearningPackage(params.userId, {
      businessId: params.businessId,
      workflowId: params.workflowId,
      name: params.packageName,
      idempotencyKey: params.compileIdempotencyKey,
    });
    ensureServiceSuccess(compileResult, "Learning package compilation");
    const versionId = compileResult.version?.versionId;
    if (!versionId) throw new Error("Learning compilation did not produce a package version");
    evaluationResult = await evaluateLearningPackageVersion(params.userId, versionId, {
      scenarioKey: params.scenarioKey ?? "phase09_baseline",
      requiredStepKeys: params.requiredStepKeys,
      idempotencyKey: params.evaluationIdempotencyKey,
    });
    ensureServiceSuccess(evaluationResult, "Learning package evaluation");
    if (evaluationResult.evaluation.verdict === "pass") {
      activationResult = await activateLearningPackageVersion(params.userId, versionId);
      ensureServiceSuccess(activationResult, "Learning package activation");
    }
  }

  const retrieval = await retrieveGovernedMemory({
    userId: params.userId,
    businessId: params.businessId,
    projectId: params.projectId ?? null,
    query: params.query,
    maxResults: params.maxResults,
    contextBudgetChars: params.contextBudgetChars,
  });
  const graph = await syncMemoryKnowledgeGraph({
    userId: params.userId,
    businessId: params.businessId,
    projectId: params.projectId ?? null,
    contradictions: params.contradictions,
  });
  const snapshot = await getLearningGovernanceSnapshot(params.userId, params.businessId);
  const evaluationVerdict = evaluationResult?.evaluation.verdict ?? null;

  return {
    retrieval,
    graph,
    learning: {
      compiled: compileResult != null,
      duplicateCompile: compileResult != null && "duplicate" in compileResult && compileResult.duplicate === true,
      packageId: compileResult?.package.packageId ?? null,
      versionId: compileResult?.version?.versionId ?? null,
      version: compileResult?.version?.version ?? null,
      evaluationId: evaluationResult?.evaluation.evaluationId ?? null,
      evaluationVerdict,
      missingStepReductionPercent: evaluationResult?.evaluation.missingStepReductionPercent ?? null,
      failedStepReductionPercent: evaluationResult?.evaluation.failedStepReductionPercent ?? null,
      activated: activationResult != null && !("duplicate" in activationResult && activationResult.duplicate === true),
      activeVersion: activationResult?.package.activeVersion ?? null,
      snapshot,
    },
    lifecycleSeparationVerified: snapshot.versionedBehavioralChanges && snapshot.regressionComparisonRequired,
    outcomeBasedImprovementVerified: evaluationVerdict == null ? snapshot.approvedOperationalImprovements === 0 : evaluationVerdict === "pass" && activationResult != null,
  };
}
