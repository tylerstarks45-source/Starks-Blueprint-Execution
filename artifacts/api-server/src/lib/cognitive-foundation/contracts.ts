import { z } from "zod";

// ─── ASCENSION shared cognitive contracts ────────────────────────────────────
// Additive transport/control contracts used to align the existing cognitive
// foundation, OpenRouter gateway, HELIX orchestration and future brain
// implementations. These contracts are deliberately serializable: runtime-only
// handles such as AbortSignal are passed separately and never cross process,
// worker, audit or frontend boundaries.

export const COGNITIVE_CONTRACT_VERSION = "ascension.cognitive.v1";

export const scopedIdSchema = z.union([z.string().min(1), z.number().int().positive()]);
export type ScopedId = z.infer<typeof scopedIdSchema>;

export const dataSensitivitySchema = z.enum(["public", "internal", "confidential", "restricted"]);
export type DataSensitivity = z.infer<typeof dataSensitivitySchema>;

export const modalitySchema = z.enum(["text", "image", "audio", "video", "embedding", "structured", "tool"]);
export type CognitiveModality = z.infer<typeof modalitySchema>;

export const executionModeSchema = z.enum(["conversation", "assisted", "autonomous", "validation", "simulation"]);
export type CognitiveExecutionMode = z.infer<typeof executionModeSchema>;

export const retryPolicySchema = z.object({
  maxAttempts: z.number().int().min(1).max(5).default(3),
  backoffMs: z.number().int().min(0).max(60_000).default(250),
  retryableFailureClasses: z.array(z.string().min(1)).default([]),
}).strict();
export type CognitiveRetryPolicy = z.infer<typeof retryPolicySchema>;

export const trustedExecutionContextSchema = z.object({
  contractVersion: z.literal(COGNITIVE_CONTRACT_VERSION).default(COGNITIVE_CONTRACT_VERSION),
  traceId: z.string().min(8),
  requestId: z.string().min(8),
  tenantId: scopedIdSchema.optional(),
  userId: scopedIdSchema.optional(),
  businessId: scopedIdSchema.optional(),
  projectId: scopedIdSchema.optional(),
  missionId: scopedIdSchema.optional(),
  parentTaskId: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  actorType: z.enum(["user", "ash", "worker", "system", "test"]).default("system"),
}).strict();
export type TrustedExecutionContext = z.infer<typeof trustedExecutionContextSchema>;

const safeNonNegativeMicrosSchema = z.number().int().nonnegative().refine((value) => Number.isSafeInteger(value), "micros must be a safe integer");

export const executionAuthoritySchema = z.object({
  permissions: z.array(z.string().min(1)).default([]),
  approvalIds: z.array(z.string().min(1)).default([]),
  approvedByUserId: scopedIdSchema.optional(),
  budgetReference: z.string().min(1).optional(),
  maxCostMicros: safeNonNegativeMicrosSchema.optional(),
  nexusBillingMode: z.enum(["legacy_ai_credits", "strict_nexus_compute"]).optional(),
  nexusOperationKey: z.string().trim().min(3).max(120).optional(),
  nexusTaskKey: z.string().trim().min(3).max(160).optional(),
  externalSideEffectsAllowed: z.boolean().default(false),
  destructiveActionsAllowed: z.boolean().default(false),
  financialActionsAllowed: z.boolean().default(false),
  productionActionsAllowed: z.boolean().default(false),
}).strict();
export type CognitiveExecutionAuthority = z.infer<typeof executionAuthoritySchema>;

export const unifiedInferenceRequestSchema = z.object({
  contractVersion: z.literal(COGNITIVE_CONTRACT_VERSION).default(COGNITIVE_CONTRACT_VERSION),
  context: trustedExecutionContextSchema,
  brainId: z.string().min(1).optional(),
  specialistRoleId: z.string().min(1).optional(),
  taskClassification: z.string().min(1),
  requiredModelCapabilities: z.array(z.string().min(1)).default([]),
  modelSelectionMode: z.enum(["automatic", "manual", "manual_chain", "profile"]).default("automatic"),
  routingProfile: z.string().min(1).optional(),
  requestedModel: z.string().min(1).optional(),
  requestedModelChain: z.array(z.string().min(1)).optional(),
  reasoningPreference: z.record(z.string(), z.unknown()).optional(),
  inputModalities: z.array(modalitySchema).default(["text"]),
  outputModalities: z.array(modalitySchema).default(["text"]),
  maxInputChars: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  maxCostMicros: safeNonNegativeMicrosSchema.optional(),
  deadlineAt: z.string().datetime().optional(),
  dataSensitivity: dataSensitivitySchema.default("internal"),
  authorizedToolReferences: z.array(z.string().min(1)).default([]),
  inputText: z.string().min(1).optional(),
  inputMessages: z.array(z.object({
    role: z.enum(["system", "user", "assistant"]),
    content: z.string().min(1),
  }).strict()).optional(),
  systemPrompt: z.string().min(1).optional(),
  outputSchemaReference: z.enum(["ascension.brain_result.v1"]).optional(),
  streaming: z.boolean().default(false),
  retryPolicy: retryPolicySchema.optional(),
  cancellationReference: z.string().min(1).optional(),
  authority: executionAuthoritySchema,
}).strict().refine((value) => value.inputText != null || (value.inputMessages?.length ?? 0) > 0, {
  message: "Unified inference requires inputText or at least one inputMessage",
  path: ["inputText"],
});
export type UnifiedInferenceRequest = z.infer<typeof unifiedInferenceRequestSchema>;

export const brainTaskEnvelopeSchema = z.object({
  contractVersion: z.literal(COGNITIVE_CONTRACT_VERSION).default(COGNITIVE_CONTRACT_VERSION),
  taskId: z.string().min(8),
  parentTaskId: z.string().min(1).optional(),
  missionId: scopedIdSchema.optional(),
  tenantId: scopedIdSchema.optional(),
  userId: scopedIdSchema.optional(),
  businessId: scopedIdSchema.optional(),
  projectId: scopedIdSchema.optional(),
  assignedBrainId: z.string().min(1),
  taskClassification: z.string().min(1).optional(),
  objective: z.string().min(1),
  inputReferences: z.array(z.object({
    referenceType: z.enum(["artifact", "memory", "database", "file", "api", "conversation", "event", "external"]),
    referenceId: z.string().min(1),
    sensitivity: dataSensitivitySchema.default("internal"),
  }).strict()).default([]),
  deliverables: z.array(z.string().min(1)).default([]),
  acceptanceCriteria: z.array(z.string().min(1)).default([]),
  dependencies: z.array(z.string().min(1)).default([]),
  authority: executionAuthoritySchema,
  deadlineAt: z.string().datetime().optional(),
  priority: z.enum(["critical", "high", "normal", "low"]).default("normal"),
  executionMode: executionModeSchema.default("assisted"),
  cancellationReference: z.string().min(1).optional(),
}).strict();
export type BrainTaskEnvelope = z.infer<typeof brainTaskEnvelopeSchema>;

export const learningCandidateSchema = z.object({
  candidateType: z.enum(["lesson", "evaluation", "memory", "routing_feedback", "tool_improvement", "brain_proposal"]),
  summary: z.string().min(1),
  evidenceReferences: z.array(z.string().min(1)).default([]),
  confidence: z.enum(["high", "medium", "low", "unknown"]).default("unknown"),
  requiresHumanReview: z.boolean().default(true),
}).strict();
export type LearningCandidate = z.infer<typeof learningCandidateSchema>;

export const brainResultEnvelopeSchema = z.object({
  contractVersion: z.literal(COGNITIVE_CONTRACT_VERSION).default(COGNITIVE_CONTRACT_VERSION),
  taskId: z.string().min(8),
  brainId: z.string().min(1),
  status: z.enum(["completed", "partial", "blocked", "failed", "cancelled", "requires_approval"]),
  // Brain-specific structured output. Implementations validate this with
  // their own outputSchema before the envelope is produced; the shared
  // contract intentionally stays generic across heterogeneous brains.
  output: z.unknown().optional(),
  findings: z.array(z.string().min(1)).default([]),
  recommendations: z.array(z.string().min(1)).default([]),
  decisionSummary: z.string().min(1).optional(),
  evidenceReferences: z.array(z.string().min(1)).default([]),
  toolReferences: z.array(z.string().min(1)).default([]),
  artifactReferences: z.array(z.string().min(1)).default([]),
  confidence: z.enum(["high", "medium", "low", "unknown"]).default("unknown"),
  uncertainties: z.array(z.string().min(1)).default([]),
  validationResults: z.array(z.object({
    validator: z.string().min(1),
    status: z.enum(["passed", "failed", "skipped", "warning"]),
    summary: z.string().min(1),
    evidenceReference: z.string().min(1).optional(),
  }).strict()).default([]),
  approvalReferences: z.array(z.string().min(1)).default([]),
  followUps: z.array(z.string().min(1)).default([]),
  resourceUsage: z.object({
    inferenceRequestIds: z.array(z.string().min(1)).default([]),
    totalTokens: z.number().int().nonnegative().optional(),
    actualCostMicros: safeNonNegativeMicrosSchema.optional(),
    latencyMs: z.number().int().nonnegative().optional(),
  }).strict().default({ inferenceRequestIds: [] }),
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    retryable: z.boolean().default(false),
  }).strict().optional(),
  learningCandidates: z.array(learningCandidateSchema).default([]),
}).strict();
export type BrainResultEnvelope = z.infer<typeof brainResultEnvelopeSchema>;

export const COGNITIVE_TELEMETRY_EVENT_TYPES = [
  "brain_registered",
  "brain_task_received",
  "brain_task_completed",
  "brain_task_failed",
  "inference_routed",
  "inference_completed",
  "inference_failed",
  "authority_denied",
  "approval_required",
  "tool_execution_requested",
  "tool_execution_completed",
  "learning_candidate_submitted",
] as const;
export type CognitiveTelemetryEventType = (typeof COGNITIVE_TELEMETRY_EVENT_TYPES)[number];

export const cognitiveTelemetryEventSchema = z.object({
  contractVersion: z.literal(COGNITIVE_CONTRACT_VERSION).default(COGNITIVE_CONTRACT_VERSION),
  eventId: z.string().min(8),
  eventType: z.enum(COGNITIVE_TELEMETRY_EVENT_TYPES),
  context: trustedExecutionContextSchema,
  brainId: z.string().min(1).optional(),
  capability: z.string().min(1).optional(),
  severity: z.enum(["debug", "info", "warning", "error"]).default("info"),
  summary: z.string().min(1),
  evidenceReferences: z.array(z.string().min(1)).default([]),
  metrics: z.record(z.string(), z.number()).default({}),
  occurredAt: z.string().datetime(),
}).strict();
export type CognitiveTelemetryEvent = z.infer<typeof cognitiveTelemetryEventSchema>;

export function parseBrainTaskEnvelope(input: unknown): BrainTaskEnvelope {
  return brainTaskEnvelopeSchema.parse(input);
}

export function parseBrainResultEnvelope(input: unknown): BrainResultEnvelope {
  return brainResultEnvelopeSchema.parse(input);
}

export function parseUnifiedInferenceRequest(input: unknown): UnifiedInferenceRequest {
  return unifiedInferenceRequestSchema.parse(input);
}
