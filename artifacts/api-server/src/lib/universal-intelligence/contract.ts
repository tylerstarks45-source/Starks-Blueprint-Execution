import { z } from "zod";
import type { UniversalMissionInput } from "./index";
import { helixMissionInputSchema } from "../cognitive-foundation/helix-orchestrator";

export const UNIVERSAL_CAPABILITY_CONVERSATION_PREFIX = "/ash universal-capability-mission ";

const metadataSchema = z.record(z.string(), z.unknown());
const positiveId = z.number().int().positive();
const controlledSourceSchema = z.object({
  label: z.string().trim().min(1).max(160),
  url: z.string().url().max(1000).optional(),
  content: z.string().trim().min(1).max(10_000),
  findings: z.array(z.string().trim().min(1).max(1000)).max(10).optional(),
  official: z.boolean().optional(),
}).strict();
const experimentSchema = z.object({
  key: z.string().trim().min(1).max(100),
  objective: z.string().trim().min(1).max(500),
  operation: z.enum(["controlled_fixture_comparison", "json_stable_normalize", "numeric_sum", "permission_boundary"]).optional(),
  input: z.unknown().optional(),
  expected: z.unknown(),
  actual: z.unknown(),
}).strict();
const integrationSchema = z.object({
  key: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(160),
  mechanism: z.enum(["rest", "openapi", "graphql", "webhook", "oauth", "mcp", "sdk", "browser_automation", "computer_operation", "file", "database", "generated_adapter"]),
  authorized: z.boolean(),
  directApiAvailable: z.boolean().optional(),
  browserAlternativePermitted: z.boolean().optional(),
  requiredPermissions: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
}).strict();
const missingToolSchema = z.object({
  capabilityKey: z.string().trim().min(2).max(120),
  name: z.string().trim().min(1).max(160),
  purpose: z.string().trim().min(10).max(2000),
  aliases: z.array(z.string().trim().min(1).max(160)).max(20).optional(),
  departmentKey: z.string().trim().min(1).max(100).optional(),
  roleKey: z.string().trim().min(1).max(140).optional(),
  interfaceRequirements: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
  securityRequirements: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
  sampleInput: metadataSchema.optional(),
  expectedResult: metadataSchema.optional(),
  ownerApproved: z.boolean().optional(),
}).strict();
const failureSchema = z.object({
  capabilityKey: z.string().trim().min(1).max(120),
  failureSignature: z.string().trim().min(1).max(1000),
  evidence: metadataSchema,
  understood: z.boolean().optional(),
  explanations: z.array(z.string().trim().min(1).max(500)).max(8).optional(),
  diagnosticExperiments: z.array(experimentSchema).max(3).optional(),
  proposedCorrection: z.string().trim().min(1).max(1000).optional(),
  correctionOperation: z.enum(["controlled_fixture_comparison", "json_stable_normalize", "numeric_sum", "permission_boundary"]).optional(),
  correctionInput: z.unknown().optional(),
  correctionExpected: z.unknown().optional(),
  correctionActual: z.unknown().optional(),
  safeToRetry: z.boolean().optional(),
  retryAuthorized: z.boolean().optional(),
}).strict();

export const createUniversalMissionSchema = z.object({
  objective: z.string().trim().min(10).max(2000),
  missionType: z.enum(["unfamiliar_business", "external_platform", "missing_tool", "failure_recovery", "reuse", "alias", "multi_industry", "collaboration", "blocked", "builder_execution", "general"]).optional(),
  businessId: positiveId.optional(),
  projectId: positiveId.optional(),
  idempotencyKey: z.string().trim().min(8).max(180),
  objectiveOrigin: z.enum(["ash_conversation", "builder_execution", "api"]).optional(),
  researchType: z.enum(["business", "competitor", "market", "seo", "product", "technology", "ai_tool", "trend"]).optional(),
  requiredCapabilities: z.array(z.string().trim().min(1).max(160)).max(20).optional(),
  historicalAliases: z.array(z.string().trim().min(1).max(160)).max(20).optional(),
  requiredKnowledgeTopics: z.array(z.string().trim().min(1).max(240)).max(20).optional(),
  requiredIntegrations: z.array(integrationSchema).max(10).optional(),
  requiredPermissions: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  operationalDependencies: z.array(z.string().trim().min(1).max(160)).max(20).optional(),
  resourceLimits: z.object({
    maxCostMicros: z.number().int().positive().max(20_000_000).optional(),
    maxExperiments: z.number().int().min(1).max(5).optional(),
    maxRuntimeMs: z.number().int().positive().max(300_000).optional(),
  }).strict().optional(),
  controlledSources: z.array(controlledSourceSchema).max(10).optional(),
  controlledExperiments: z.array(experimentSchema).max(5).optional(),
  missingTool: missingToolSchema.optional(),
  failure: failureSchema.optional(),
  operationalSystem: z.object({
    requested: z.boolean().optional(),
    productType: z.enum(["website", "authenticated_database_app", "paid_api", "native_app", "browser_extension"]).optional(),
    name: z.string().trim().min(1).max(160).optional(),
    requirements: metadataSchema.optional(),
  }).strict().optional(),
  authorizedWorkflows: z.array(z.object({
    key: z.string().trim().min(1).max(100),
    type: z.string().trim().min(1).max(100),
    authorized: z.boolean(),
    outcome: z.unknown().optional(),
  }).strict()).max(10).optional(),
  helixMission: helixMissionInputSchema.omit({ userId: true, businessId: true }).extend({ businessId: positiveId.optional() }).optional(),
  blocker: z.object({ kind: z.enum(["permission", "resource", "spending_limit"]), detail: z.string().trim().min(1).max(500) }).strict().optional(),
  ownerApprovedCapabilityRegistration: z.boolean().optional(),
  metadata: metadataSchema.optional(),
}).strict();

export function zodErrorMessage(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ").slice(0, 600);
}

export type UniversalConversationCommand =
  | { kind: "none" }
  | { kind: "invalid"; error: string }
  | { kind: "mission"; input: UniversalMissionInput };

export function parseUniversalCapabilityConversationCommand(message: string): UniversalConversationCommand {
  if (!message.startsWith(UNIVERSAL_CAPABILITY_CONVERSATION_PREFIX)) return { kind: "none" };
  const raw = message.slice(UNIVERSAL_CAPABILITY_CONVERSATION_PREFIX.length).trim();
  if (!raw) return { kind: "invalid", error: "Universal capability mission JSON payload is required" };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { kind: "invalid", error: "Universal capability mission payload must be valid JSON" };
  }
  const parsed = createUniversalMissionSchema.safeParse(value);
  if (!parsed.success) return { kind: "invalid", error: zodErrorMessage(parsed.error) };
  return { kind: "mission", input: { ...parsed.data, objectiveOrigin: "ash_conversation" } as UniversalMissionInput };
}
