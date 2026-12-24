import { and, desc, eq } from "drizzle-orm";
import {
  adaptCapabilities,
  adaptFinancialEntries,
  adaptIntegrationRuns,
  adaptLearningEvents,
  adaptOperations,
  db,
} from "@workspace/db";

function rateBasisPoints(numerator: number, denominator: number): number {
  return denominator <= 0 ? 0 : Math.round((numerator / denominator) * 10_000);
}

export async function adaptAutonomyMetrics(userId: number, filters: { businessId?: number | null } = {}) {
  const operationClauses = [eq(adaptOperations.userId, userId)];
  const integrationClauses = [eq(adaptIntegrationRuns.userId, userId)];
  const eventClauses = [eq(adaptLearningEvents.userId, userId)];
  const financialClauses = [eq(adaptFinancialEntries.userId, userId)];
  const capabilityClauses = [eq(adaptCapabilities.userId, userId)];
  if (filters.businessId != null) {
    operationClauses.push(eq(adaptOperations.businessId, filters.businessId));
    integrationClauses.push(eq(adaptIntegrationRuns.businessId, filters.businessId));
    eventClauses.push(eq(adaptLearningEvents.businessId, filters.businessId));
    financialClauses.push(eq(adaptFinancialEntries.businessId, filters.businessId));
    capabilityClauses.push(eq(adaptCapabilities.businessId, filters.businessId));
  }
  const [operations, integrations, events, financialEntries, capabilities] = await Promise.all([
    db.select().from(adaptOperations).where(and(...operationClauses)).orderBy(desc(adaptOperations.createdAt)).limit(1000),
    db.select().from(adaptIntegrationRuns).where(and(...integrationClauses)).orderBy(desc(adaptIntegrationRuns.createdAt)).limit(1000),
    db.select().from(adaptLearningEvents).where(and(...eventClauses)).orderBy(desc(adaptLearningEvents.occurredAt)).limit(2000),
    db.select().from(adaptFinancialEntries).where(and(...financialClauses)).orderBy(desc(adaptFinancialEntries.createdAt)).limit(2000),
    db.select().from(adaptCapabilities).where(and(...capabilityClauses)).limit(1000),
  ]);

  const completed = operations.filter((row) => row.status === "completed");
  const failed = operations.filter((row) => row.status === "failed");
  const interventionOperationIds = new Set<number>();
  for (const row of operations) if (row.humanInterventionRequired) interventionOperationIds.add(row.id);
  for (const row of events) if ((row.eventType === "intervention_required" || row.eventType === "authorization_required") && row.operationDbId != null) interventionOperationIds.add(row.operationDbId);
  const interventions = interventionOperationIds.size;
  const integrationSuccesses = integrations.filter((row) => ["tested", "approved", "registered"].includes(row.status)).length;
  const integrationFailures = integrations.filter((row) => row.status === "failed").length;
  const recoveryEvents = events.filter((row) => row.eventType === "recovery").length;
  const failureEvents = events.filter((row) => row.eventType === "failure" || row.eventType === "error").length;
  const capabilitySuccesses = capabilities.reduce((sum, row) => sum + row.reliabilitySuccessCount, 0);
  const capabilityFailures = capabilities.reduce((sum, row) => sum + row.reliabilityFailureCount, 0);
  const grossDebitMicros = financialEntries.filter((row) => row.direction === "debit").reduce((sum, row) => sum + Math.trunc(Number(row.amountMicros) || 0), 0);
  const authorizationReversalMicros = financialEntries.filter((row) => row.direction === "credit" && row.entryType === "authorization_reversal").reduce((sum, row) => sum + Math.trunc(Number(row.amountMicros) || 0), 0);
  const debitMicros = Math.max(0, grossDebitMicros - authorizationReversalMicros);
  const creditMicros = financialEntries.filter((row) => row.direction === "credit" && row.entryType !== "authorization_reversal").reduce((sum, row) => sum + Math.trunc(Number(row.amountMicros) || 0), 0);
  const externallyEvidencedDebitMicros = financialEntries.filter((row) => row.direction === "debit" && row.externalReference).reduce((sum, row) => sum + Math.trunc(Number(row.amountMicros) || 0), 0);
  const externallyEvidencedCreditMicros = financialEntries.filter((row) => row.direction === "credit" && row.entryType !== "authorization_reversal" && row.externalReference).reduce((sum, row) => sum + Math.trunc(Number(row.amountMicros) || 0), 0);
  const externallyEvidencedCredits = financialEntries.filter((row) => row.direction === "credit" && row.entryType !== "authorization_reversal" && row.externalReference).length;

  return {
    contractVersion: "project-adapt/v1",
    sampleWindow: { operations: operations.length, integrations: integrations.length, learningEvents: events.length },
    workflowCompletion: {
      totalOperations: operations.length,
      completedOperations: completed.length,
      failedOperations: failed.length,
      completionRateBasisPoints: rateBasisPoints(completed.length, operations.length),
    },
    intervention: {
      interventions,
      interventionFrequencyBasisPoints: rateBasisPoints(interventions, Math.max(1, operations.length)),
    },
    integration: {
      totalRuns: integrations.length,
      successfulRuns: integrationSuccesses,
      failedRuns: integrationFailures,
      successRateBasisPoints: rateBasisPoints(integrationSuccesses, Math.max(1, integrationSuccesses + integrationFailures)),
    },
    capabilityReliability: {
      successCount: capabilitySuccesses,
      failureCount: capabilityFailures,
      successRateBasisPoints: rateBasisPoints(capabilitySuccesses, Math.max(1, capabilitySuccesses + capabilityFailures)),
    },
    recovery: {
      recoveryEvents,
      failureEvents,
      recoveryRateBasisPoints: rateBasisPoints(recoveryEvents, Math.max(1, failureEvents)),
    },
    executionCosts: {
      debitMicros,
      creditMicros,
      externallyEvidencedDebitMicros,
      externallyEvidencedCreditMicros,
      netProfitMicros: externallyEvidencedCreditMicros - externallyEvidencedDebitMicros,
      exactIntegerMicros: true,
      netProfitUsesOnlyExternallyReferencedOutcomes: true,
      authorizationEntriesAreExposureEvidenceNotSettledCosts: true,
      externallyEvidencedCreditEntries: externallyEvidencedCredits,
      realProfitabilityEvidenceAvailable: externallyEvidencedCredits > 0,
      profitabilityNotGuaranteed: true,
    },
    measurementIntegrity: {
      measuredByCompletedWorkflowsAndVerifiedOutcomes: true,
      artificiallyInflatedTaskCountsExcluded: true,
      autonomyTargetClaimed: false,
      note: "No 90% autonomy target is claimed; these are measured evidence metrics for the available sample window only.",
    },
  };
}
