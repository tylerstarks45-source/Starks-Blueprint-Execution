import { randomUUID } from "node:crypto";
import { z } from "zod";
import { invokeBrain, type BrainImplementation, type BrainInvocationContext } from "./brain-invocation";
import { getBrain, listBrains, registerBrain } from "./brain-registry";
import { findCapabilities } from "./capability-registry";
import { COGNITIVE_CONTRACT_VERSION } from "./contracts";

const scopedId = z.union([z.string().min(1), z.number().int().positive()]);

export const specialistExpansionProposalSchema = z.object({
  proposedBrainId: z.string().regex(/^[a-z][a-z0-9-]{2,80}$/),
  capabilityGapVerified: z.literal(true),
  capabilityGapEvidence: z.array(z.string().min(8)).min(1).max(12),
  responsibilities: z.array(z.string().min(8)).min(1).max(12),
  modelProfiles: z.array(z.string().min(2)).min(1).max(8),
  toolRequirements: z.array(z.string().min(2)).max(20).default([]),
  memoryScope: z.object({
    readScopes: z.array(z.string().min(1)).max(12).default([]),
    writeScopes: z.array(z.string().min(1)).max(12).default([]),
    crossBusinessAccess: z.enum(["deny", "same-business", "approved-only"]).default("deny"),
  }).strict(),
  executionContracts: z.array(z.string().min(8)).min(1).max(12),
  evaluationDataset: z.array(z.object({
    scenarioKey: z.string().min(3),
    input: z.record(z.string(), z.unknown()),
    acceptanceCriteria: z.array(z.string().min(4)).min(1).max(8),
  }).strict()).min(2).max(20),
  securityEvaluation: z.object({
    reviewed: z.literal(true),
    promptInjectionConsidered: z.literal(true),
    crossTenantAccessDenied: z.literal(true),
    productionPrivilegesRequested: z.literal(false),
    selfReplicationRequested: z.literal(false),
  }).strict(),
  costEvaluation: z.object({
    reviewed: z.literal(true),
    maxCostMicros: z.number().int().nonnegative().max(10_000_000),
    maxInferenceRequests: z.number().int().positive().max(20),
  }).strict(),
  ownerApprovalReference: z.string().min(8).optional(),
}).strict();

export type SpecialistExpansionProposal = z.infer<typeof specialistExpansionProposalSchema>;

const approvedSpecialistImplementations = new Map<string, () => BrainImplementation>();

/** Process-local executable adapter registered only through the controlled
 * approval workflow. HELIX consults this as a fallback after the static
 * reviewed 25-brain implementation map. */
export function getApprovedSpecialistBrainFactory(name: string): (() => BrainImplementation) | undefined {
  return approvedSpecialistImplementations.get(name);
}


export interface SpecialistExpansionEvaluation {
  proposal: SpecialistExpansionProposal;
  existingBrainConflict: boolean;
  overlappingCapabilities: string[];
  responsibilitiesDistinct: boolean;
  evaluationDatasetPresent: boolean;
  securityReviewed: boolean;
  costReviewed: boolean;
  ownerApprovalPresent: boolean;
  registrationEligible: boolean;
  productionPrivilegesGranted: false;
  selfReplicationAllowed: false;
  rationale: string[];
}

function overlapScore(text: string, capabilityText: string): number {
  const terms = new Set(text.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []);
  if (terms.size === 0) return 0;
  const capabilityTerms = new Set(capabilityText.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []);
  const overlap = [...terms].filter((term) => capabilityTerms.has(term)).length;
  return overlap / terms.size;
}

export function evaluateSpecialistExpansion(rawProposal: unknown): SpecialistExpansionEvaluation {
  const proposal = specialistExpansionProposalSchema.parse(rawProposal);
  const existingBrainConflict = getBrain(proposal.proposedBrainId) != null;
  const responsibilityText = proposal.responsibilities.join(" ");
  const overlappingCapabilities = new Set<string>();
  for (const responsibility of proposal.responsibilities) {
    for (const capability of findCapabilities(responsibility).slice(0, 20)) {
      const capabilityText = `${capability.id} ${capability.name} ${capability.description}`;
      if (overlapScore(responsibility, capabilityText) >= 0.5) {
        overlappingCapabilities.add(`${capability.brainName}:${capability.id}`);
      }
    }
  }
  const existingResponsibilityOverlap = listBrains().some((brain) => overlapScore(responsibilityText, `${brain.purpose} ${brain.responsibilities.join(" ")}`) >= 0.7);
  const responsibilitiesDistinct = !existingBrainConflict && !existingResponsibilityOverlap && overlappingCapabilities.size === 0;
  const ownerApprovalPresent = typeof proposal.ownerApprovalReference === "string" && proposal.ownerApprovalReference.length >= 8;
  const rationale: string[] = [];
  if (existingBrainConflict) rationale.push("proposed brain identifier is already registered");
  if (existingResponsibilityOverlap) rationale.push("proposed responsibilities substantially overlap an existing brain mission");
  if (overlappingCapabilities.size > 0) rationale.push("proposed responsibilities overlap existing registered capabilities");
  if (!ownerApprovalPresent) rationale.push("owner approval reference is absent, so production registration is not eligible");
  if (responsibilitiesDistinct) rationale.push("capability gap is distinct from the existing 25-brain architecture");
  return {
    proposal,
    existingBrainConflict,
    overlappingCapabilities: [...overlappingCapabilities].sort(),
    responsibilitiesDistinct,
    evaluationDatasetPresent: proposal.evaluationDataset.length >= 2,
    securityReviewed: true,
    costReviewed: true,
    ownerApprovalPresent,
    registrationEligible: responsibilitiesDistinct && proposal.evaluationDataset.length >= 2,
    productionPrivilegesGranted: false,
    selfReplicationAllowed: false,
    rationale,
  };
}

export interface IsolatedExpansionScenarioResult {
  scenarioKey: string;
  invocationStatus: string;
  validationPassed: boolean;
  summary: string;
  inferenceRequests: number | null;
  costMicros: number | null;
}

export interface IsolatedExpansionRun {
  evaluation: SpecialistExpansionEvaluation;
  scenarios: IsolatedExpansionScenarioResult[];
  allScenariosPassed: boolean;
  isolatedPrototypeOnly: true;
  registeredInProductionRegistry: false;
  connectedToHelix: false;
  productionPrivilegesGranted: false;
  selfReplicationAllowed: false;
  approvalRequiredForRegistration: true;
}

/** Run the proposed implementation against its evaluation dataset without
 * registering it in the production brain registry or connecting it to HELIX.
 * The task authority is deliberately restrictive: no external, destructive,
 * financial or production side effects and no implicit permissions. */
export async function runIsolatedSpecialistExpansionScenario(input: {
  proposal: unknown;
  implementation: BrainImplementation;
  trustedUserId: z.infer<typeof scopedId>;
  trustedTenantId?: z.infer<typeof scopedId>;
  businessId?: z.infer<typeof scopedId>;
}): Promise<IsolatedExpansionRun> {
  const evaluation = evaluateSpecialistExpansion(input.proposal);
  if (!evaluation.registrationEligible) {
    throw new Error(`Specialist expansion is not eligible for isolated evaluation: ${evaluation.rationale.join("; ")}`);
  }
  if (input.implementation.definition.name !== evaluation.proposal.proposedBrainId) {
    throw new Error("Prototype implementation brain name must match the evaluated proposal");
  }
  const tenantId = input.trustedTenantId ?? input.trustedUserId;
  const scenarios: IsolatedExpansionScenarioResult[] = [];
  for (const scenario of evaluation.proposal.evaluationDataset) {
    const task: BrainInvocationContext["task"] = {
      contractVersion: COGNITIVE_CONTRACT_VERSION,
      taskId: `expansion-${scenario.scenarioKey}-${randomUUID()}`,
      tenantId,
      userId: input.trustedUserId,
      ...(input.businessId != null ? { businessId: input.businessId } : {}),
      assignedBrainId: evaluation.proposal.proposedBrainId,
      taskClassification: "controlled_specialist_expansion_evaluation",
      objective: `Evaluate isolated specialist scenario ${scenario.scenarioKey}: ${scenario.acceptanceCriteria.join("; ")}`,
      inputReferences: [],
      deliverables: ["isolated specialist evaluation result"],
      acceptanceCriteria: scenario.acceptanceCriteria,
      dependencies: [],
      authority: {
        permissions: [],
        approvalIds: evaluation.proposal.ownerApprovalReference ? [evaluation.proposal.ownerApprovalReference] : [],
        maxCostMicros: evaluation.proposal.costEvaluation.maxCostMicros,
        externalSideEffectsAllowed: false,
        destructiveActionsAllowed: false,
        financialActionsAllowed: false,
        productionActionsAllowed: false,
      },
      priority: "normal" as const,
      executionMode: "validation" as const,
    };
    const result = await invokeBrain(input.implementation, scenario.input, {
      task,
      trustedUserId: input.trustedUserId,
      trustedTenantId: tenantId,
    });
    scenarios.push({
      scenarioKey: scenario.scenarioKey,
      invocationStatus: result.status,
      validationPassed: result.validationResults.every((row) => row.status === "passed"),
      summary: result.validationResults[0]?.summary ?? "no validation result",
      inferenceRequests: null,
      costMicros: null,
    });
  }
  return {
    evaluation,
    scenarios,
    allScenariosPassed: scenarios.every((scenario) => scenario.invocationStatus === "completed" && scenario.validationPassed),
    isolatedPrototypeOnly: true,
    registeredInProductionRegistry: false,
    connectedToHelix: false,
    productionPrivilegesGranted: false,
    selfReplicationAllowed: false,
    approvalRequiredForRegistration: true,
  };
}

/** Registration is intentionally explicit and separate from isolated testing.
 * ASH cannot use this to grant itself production privileges: an owner approval
 * reference and a passing evaluation are required, and callers still choose the
 * implementation through reviewed source code. Registration is process-local
 * until a reviewed startup registration is added by platform engineering. */
export function registerApprovedSpecialistBrain(input: {
  evaluation: SpecialistExpansionEvaluation;
  implementation: BrainImplementation;
  isolatedRun: IsolatedExpansionRun;
}): { registered: true; processLocalOnly: true; persistentStartupRegistrationRequired: true; helixConnectionRequiredBeforeProductionUse: true } {
  if (!input.evaluation.ownerApprovalPresent) throw new Error("Owner approval reference is required before specialist brain registration");
  if (!input.evaluation.registrationEligible) throw new Error("Specialist expansion is not registration-eligible");
  if (!input.isolatedRun.allScenariosPassed) throw new Error("Specialist expansion cannot be registered before all isolated evaluation scenarios pass");
  if (input.implementation.definition.name !== input.evaluation.proposal.proposedBrainId) throw new Error("Implementation does not match the evaluated proposal");
  registerBrain(input.implementation.definition);
  approvedSpecialistImplementations.set(input.implementation.definition.name, () => input.implementation);
  return {
    registered: true,
    processLocalOnly: true,
    persistentStartupRegistrationRequired: true,
    helixConnectionRequiredBeforeProductionUse: true,
  };
}
