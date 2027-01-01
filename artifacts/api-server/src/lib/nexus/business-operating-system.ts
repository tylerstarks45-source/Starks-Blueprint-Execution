// Project NEXUS business operating-system completion evidence.
// This module composes existing lifecycle, multi-business, OMEGA, ADAPT,
// mission, permission and SGG Exchange controls; it does not create a
// competing business engine or claim guaranteed autonomy/profitability.
import { and, desc, eq } from "drizzle-orm";
import {
  adaptOperations,
  ashMissionsTable,
  db,
  omegaPermissionRequests,
  omegaWorkforceTasks,
  runtimeJobsTable,
} from "@workspace/db";
import { BUSINESS_LIFECYCLE_STAGE_KEYS } from "../business-lifecycle";
import { sggExchangeMetadata } from "../sgg-exchange";
import { secureTransferMetadata } from "../secure-transfers";
import { NEXUS_ADVANCED_CAPABILITY_KEYS, NEXUS_CAPABILITY_CATALOG, nexusCapabilityExecutionIntegration } from "./business-capabilities";

export const NEXUS_BUSINESS_OPERATING_SYSTEM_VERSION = "nexus-business-operating-system/v1";

type Metadata = Record<string, unknown>;

export const DIRECTIVE_BUSINESS_LIFECYCLE_COVERAGE = [
  { requirement: "opportunity_discovery", lifecycleStages: ["discover"], systems: ["opportunity_discovery", "continuous_intelligence", "business_analysis"] },
  { requirement: "feasibility_assessment", lifecycleStages: ["evaluate", "research"], systems: ["business_analysis", "future_simulation", "financial_intelligence"] },
  { requirement: "business_planning", lifecycleStages: ["plan"], systems: ["business_planning", "planning_engine", "memory_engine"] },
  { requirement: "asset_construction", lifecycleStages: ["create", "build"], systems: ["unified_asset", "canonical_asset_manifest"] },
  { requirement: "website_and_software_development", lifecycleStages: ["build"], systems: ["builder", "software_factory", "sandbox_testing"] },
  { requirement: "integration_setup", lifecycleStages: ["connect"], systems: ["universal_connections", "custom_integrations", "governed_mcp"] },
  { requirement: "operational_testing", lifecycleStages: ["test"], systems: ["software_factory", "durable_runtime", "validation_engine"] },
  { requirement: "authorized_launch_preparation", lifecycleStages: ["authorize", "launch"], systems: ["approval_controls", "business_lifecycle"] },
  { requirement: "customer_acquisition", lifecycleStages: ["market", "generate_revenue"], systems: ["acquisition_lifecycle", "marketing_sales", "commerce"] },
  { requirement: "daily_operations", lifecycleStages: ["operate"], systems: ["operations_lifecycle", "omega_workforce", "ash_missions"] },
  { requirement: "financial_monitoring", lifecycleStages: ["monitor"], systems: ["financial_intelligence", "exact_integer_micro_accounting", "business_health"] },
  { requirement: "business_improvement", lifecycleStages: ["maintain", "repair", "learn", "optimize"], systems: ["operations_lifecycle", "self_improvement", "software_factory"] },
  { requirement: "scaling", lifecycleStages: ["scale", "expand", "reinvest", "repeat"], systems: ["empire_os", "venture_factory", "compute_optimization"] },
  { requirement: "exit_and_transfer_preparation", lifecycleStages: ["expand"], systems: ["sgg_exchange", "business_passport", "valuation", "due_diligence", "secure_transfer"] },
] as const;

export function businessOperatingSystemContract() {
  const missingStageKeys = DIRECTIVE_BUSINESS_LIFECYCLE_COVERAGE.flatMap((row) => row.lifecycleStages)
    .filter((stage) => !(BUSINESS_LIFECYCLE_STAGE_KEYS as readonly string[]).includes(stage));
  return {
    contractVersion: NEXUS_BUSINESS_OPERATING_SYSTEM_VERSION,
    nexusCapabilities: NEXUS_ADVANCED_CAPABILITY_KEYS.map((key) => ({
      key,
      label: NEXUS_CAPABILITY_CATALOG[key].label,
      existingSystemsReused: NEXUS_CAPABILITY_CATALOG[key].existingSystemsReused,
      externalRequirements: NEXUS_CAPABILITY_CATALOG[key].externalRequirements,
      executionIntegration: nexusCapabilityExecutionIntegration(key),
    })),
    lifecycleCoverage: DIRECTIVE_BUSINESS_LIFECYCLE_COVERAGE,
    lifecycleCoverageComplete: missingStageKeys.length === 0,
    missingLifecycleStageKeys: missingStageKeys,
    lifecycleStageCount: BUSINESS_LIFECYCLE_STAGE_KEYS.length,
    supportsNewlyCreatedBusinesses: true,
    supportsExistingConnectedBusinesses: true,
    multiBusinessOperations: {
      targetConcurrentBusinessesPerAuthorizedPortfolio: 20,
      measuredNotUnlimited: true,
      independentState: ["business identity", "files", "memory", "credentials", "finances", "integrations", "operational tasks", "resource usage", "approval state"],
      isolationVerificationRequiredBeforeHigherClaims: true,
    },
    sggExchange: {
      metadata: sggExchangeMetadata(),
      secureTransferMetadata: secureTransferMetadata(),
      controlledWorkflows: [
        "listings",
        "business passports",
        "valuation evidence",
        "due diligence",
        "buyer and seller authorization",
        "asset inventories",
        "transfer preparation",
        "ownership verification",
        "secure transfer state",
        "dispute and recovery handling",
      ],
      internalOwnershipRecordsAreNotExternalLegalOwnership: true,
      externalSettlementEscrowBindingAgreementsAndAccountOwnershipMutationRequireSeparateAuthorization: true,
    },
    humanInvolvementMeasurement: {
      categories: [
        "tasks completed autonomously",
        "tasks requiring approval",
        "tasks requiring external verification",
        "tasks requiring human expertise",
        "failed or blocked tasks",
        "time spent in human intervention",
      ],
      approximately90PercentAutonomyObjectiveEngineeringTargetNotGuarantee: true,
      humanVerificationAndAuthorizationNeverBypassedForMetrics: true,
      endpoint: "GET /api/adapt/autonomy-metrics",
      responseKey: "businessOperatingSystem",
    },
    frontendIntegration: {
      machineReadableEndpoint: "GET /api/compute/nexus/frontend-integration",
      recommendedPage: "business_operating_system",
      directProductionDeploymentEndpoint: false,
    },
  } satisfies Metadata;
}

function businessPredicates(table: { userId: any; businessId: any }, userId: number, businessId?: number | null) {
  const predicates = [eq(table.userId, userId)];
  if (businessId != null) predicates.push(eq(table.businessId, businessId));
  return and(...predicates);
}

function durationMs(start: Date | null | undefined, end: Date | null | undefined) {
  if (!start || !end) return 0;
  const value = end.getTime() - start.getTime();
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function countStatus(rows: Array<{ status: string | null }>, statuses: string[]) {
  return rows.filter((row) => row.status != null && statuses.includes(row.status)).length;
}

export async function businessOperatingSystemAutonomyMetrics(userId: number, input: { businessId?: number | null; limit?: number } = {}) {
  const businessId = input.businessId ?? null;
  const limit = Math.max(100, Math.min(2_000, input.limit ?? 1_000));
  const [adaptRows, omegaRows, permissionRows, missionRows, runtimeRows] = await Promise.all([
    db.select({
      id: adaptOperations.id,
      businessId: adaptOperations.businessId,
      status: adaptOperations.status,
      autonomyClass: adaptOperations.autonomyClass,
      humanInterventionRequired: adaptOperations.humanInterventionRequired,
      startedAt: adaptOperations.startedAt,
      completedAt: adaptOperations.completedAt,
    }).from(adaptOperations).where(businessPredicates(adaptOperations, userId, businessId)).orderBy(desc(adaptOperations.createdAt)).limit(limit),
    db.select({
      id: omegaWorkforceTasks.id,
      businessId: omegaWorkforceTasks.businessId,
      status: omegaWorkforceTasks.status,
      requiresReview: omegaWorkforceTasks.requiresReview,
      startedAt: omegaWorkforceTasks.startedAt,
      completedAt: omegaWorkforceTasks.completedAt,
    }).from(omegaWorkforceTasks).where(businessPredicates(omegaWorkforceTasks, userId, businessId)).orderBy(desc(omegaWorkforceTasks.createdAt)).limit(limit),
    db.select({
      id: omegaPermissionRequests.id,
      taskDbId: omegaPermissionRequests.taskDbId,
      status: omegaPermissionRequests.status,
      permissionScope: omegaPermissionRequests.permissionScope,
      createdAt: omegaPermissionRequests.createdAt,
      decidedAt: omegaPermissionRequests.decidedAt,
    }).from(omegaPermissionRequests).where(eq(omegaPermissionRequests.userId, userId)).orderBy(desc(omegaPermissionRequests.createdAt)).limit(limit),
    db.select({
      id: ashMissionsTable.id,
      businessId: ashMissionsTable.businessId,
      status: ashMissionsTable.status,
      waitingFor: ashMissionsTable.waitingFor,
      approvalId: ashMissionsTable.approvalId,
      completedAt: ashMissionsTable.completedAt,
    }).from(ashMissionsTable).where(businessPredicates(ashMissionsTable, userId, businessId)).orderBy(desc(ashMissionsTable.createdAt)).limit(limit),
    db.select({
      id: runtimeJobsTable.id,
      businessId: runtimeJobsTable.businessId,
      status: runtimeJobsTable.status,
      jobType: runtimeJobsTable.jobType,
      completedAt: runtimeJobsTable.completedAt,
    }).from(runtimeJobsTable).where(businessPredicates(runtimeJobsTable, userId, businessId)).orderBy(desc(runtimeJobsTable.queuedAt)).limit(limit),
  ]);

  const omegaRowIds = new Set(omegaRows.map((row) => row.id));
  const scopedPermissionRows = businessId == null
    ? permissionRows
    : permissionRows.filter((row) => row.taskDbId != null && omegaRowIds.has(row.taskDbId));
  const permissionTaskIds = new Set(scopedPermissionRows.map((row) => row.taskDbId).filter((value): value is number => value != null));
  const adaptAutonomousCompleted = adaptRows.filter((row) => row.status === "completed" && row.autonomyClass === "bounded_autonomous" && row.humanInterventionRequired !== true).length;
  const adaptApprovalRequired = adaptRows.filter((row) => row.autonomyClass === "human_authorized" || row.status === "waiting_authorization").length;
  const adaptExternalVerification = adaptRows.filter((row) => row.status === "waiting_external").length;
  const adaptHumanExpertise = adaptRows.filter((row) => row.autonomyClass === "human_required" || row.humanInterventionRequired === true).length;
  const adaptFailedBlocked = countStatus(adaptRows, ["failed", "blocked", "cancelled"]);
  const adaptTerminal = countStatus(adaptRows, ["completed", "failed", "blocked", "cancelled"]);

  const omegaAutonomousCompleted = omegaRows.filter((row) => row.status === "completed" && !permissionTaskIds.has(row.id)).length;
  const omegaApprovalRequired = omegaRows.filter((row) => permissionTaskIds.has(row.id)).length;
  const omegaFailedBlocked = countStatus(omegaRows, ["failed", "blocked", "cancelled"]);
  const omegaTerminal = countStatus(omegaRows, ["completed", "failed", "blocked", "cancelled"]);

  const missionApprovalRequired = missionRows.filter((row) => row.approvalId != null || String(row.waitingFor ?? "").toLowerCase().includes("approval")).length;
  const missionAutonomousCompleted = missionRows.filter((row) => row.status === "completed" && row.approvalId == null && !String(row.waitingFor ?? "").toLowerCase().includes("approval")).length;
  const missionFailedBlocked = countStatus(missionRows, ["failed", "blocked", "cancelled"]);
  const missionTerminal = countStatus(missionRows, ["completed", "failed", "blocked", "cancelled"]);

  const permissionDecisionTimeMs = scopedPermissionRows.reduce((sum, row) => sum + durationMs(row.createdAt, row.decidedAt), 0);
  const autonomousCompleted = adaptAutonomousCompleted + omegaAutonomousCompleted + missionAutonomousCompleted;
  const approvalRequired = adaptApprovalRequired + omegaApprovalRequired + missionApprovalRequired;
  const externalVerificationRequired = adaptExternalVerification;
  const humanExpertiseRequired = adaptHumanExpertise;
  const failedOrBlocked = adaptFailedBlocked + omegaFailedBlocked + missionFailedBlocked;
  const terminalMeasuredUnits = adaptTerminal + omegaTerminal + missionTerminal;
  const autonomousTerminalCompletionRateBasisPoints = terminalMeasuredUnits > 0
    ? Math.round((autonomousCompleted / terminalMeasuredUnits) * 10_000)
    : null;

  return {
    contractVersion: NEXUS_BUSINESS_OPERATING_SYSTEM_VERSION,
    userId,
    businessId,
    sample: {
      limit,
      adaptOperationCount: adaptRows.length,
      omegaTaskCount: omegaRows.length,
      permissionRequestCount: scopedPermissionRows.length,
      ashMissionCount: missionRows.length,
      runtimeJobCount: runtimeRows.length,
      recentWindowOnly: true,
    },
    totals: {
      tasksCompletedAutonomously: autonomousCompleted,
      tasksRequiringApproval: approvalRequired,
      tasksRequiringExternalVerification: externalVerificationRequired,
      tasksRequiringHumanExpertise: humanExpertiseRequired,
      failedOrBlockedTasks: failedOrBlocked,
      terminalMeasuredUnits,
      autonomousTerminalCompletionRateBasisPoints,
      timeSpentInHumanInterventionMsLowerBound: permissionDecisionTimeMs,
    },
    substrates: {
      adaptOperations: {
        tasksCompletedAutonomously: adaptAutonomousCompleted,
        tasksRequiringApproval: adaptApprovalRequired,
        tasksRequiringExternalVerification: adaptExternalVerification,
        tasksRequiringHumanExpertise: adaptHumanExpertise,
        failedOrBlockedTasks: adaptFailedBlocked,
        terminalMeasuredUnits: adaptTerminal,
      },
      omegaWorkforceTasks: {
        tasksCompletedAutonomously: omegaAutonomousCompleted,
        tasksRequiringApproval: omegaApprovalRequired,
        failedOrBlockedTasks: omegaFailedBlocked,
        terminalMeasuredUnits: omegaTerminal,
        permissionRequestCount: scopedPermissionRows.length,
      },
      ashMissions: {
        tasksCompletedAutonomously: missionAutonomousCompleted,
        tasksRequiringApproval: missionApprovalRequired,
        failedOrBlockedTasks: missionFailedBlocked,
        terminalMeasuredUnits: missionTerminal,
      },
      runtimeSubstrate: {
        completedJobs: countStatus(runtimeRows, ["completed"]),
        failedOrBlockedJobs: countStatus(runtimeRows, ["failed", "blocked", "cancelled", "dead_lettered"]),
        excludedFromBusinessAutonomyRateBecauseItIsInfrastructure: true,
      },
    },
    measurementBoundaries: {
      permissionDecisionLatencyIsExactLowerBound: true,
      humanInterventionOutsideRecordedPermissionDecisionsIsNotMeasuredUnlessCapturedByPlatformEvents: true,
      approvalAndHumanExpertiseCategoriesMayOverlap: true,
      autonomyRateUsesTerminalAdaptOmegaAndMissionRowsOnly: true,
      substrateRecordsAreNotDeduplicatedAcrossExecutionPlanes: true,
      businessScopedPermissionMeasurementIncludesOnlyPermissionsLinkedToRecentInScopeOmegaTasks: true,
      approximately90PercentAutonomyObjectiveEngineeringTargetNotGuarantee: true,
      humanVerificationAndAuthorizationNeverBypassedForMetrics: true,
    },
  };
}
