import { z } from "zod";
import { getBrain } from "../cognitive-foundation/brain-registry";
import { registerCoreBrains } from "../cognitive-foundation/register-core-brains";
import { invokeBrain, type BrainImplementation } from "../cognitive-foundation/brain-invocation";
import type { BrainResultEnvelope } from "../cognitive-foundation/contracts";
import { runMemoryMaintenance } from "./maintenance";

const maintenanceOutputSchema = z.object({
  cleaned: z.number().int().nonnegative(),
  deduped: z.number().int().nonnegative(),
  compressed: z.number().int().nonnegative(),
  decayed: z.number().int().nonnegative(),
});

type MaintenanceOutput = z.infer<typeof maintenanceOutputSchema>;

export async function invokeMemoryMaintenanceBrain(taskId = `memory-maintenance-${Date.now()}`): Promise<BrainResultEnvelope> {
  if (!getBrain("memory-engine")) registerCoreBrains();
  const definition = getBrain("memory-engine");
  if (!definition) throw new Error("memory-engine is not registered in the cognitive foundation");

  const implementation: BrainImplementation<Record<string, never>, MaintenanceOutput> = {
    definition,
    inputSchema: z.object({}).strict(),
    outputSchema: maintenanceOutputSchema,
    memoryPolicy: {
      readScopes: ["memory"],
      writeScopes: ["memory"],
      crossBusinessAccess: "deny",
    },
    authorityRequirements: { permission: "brain:memory-engine", destructive: true },
    supportedTaskClassifications: ["memory-maintenance"],
    modelProfiles: [],
    authorizedToolReferences: ["memory-engine/maintenance", "memory-engine/lifecycle-decay"],
    resourceLimits: { maxExecutionMs: 60_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "src/__tests__/ascension-memory-brain.test.ts",
    execute: async () => runMemoryMaintenance(),
    validateOutcome: async (output) => ({
      passed: output.cleaned >= 0 && output.deduped >= 0 && output.compressed >= 0 && output.decayed >= 0,
      summary: `Memory maintenance cleaned ${output.cleaned}, deduplicated ${output.deduped}, compressed ${output.compressed}, decayed ${output.decayed}`,
    }),
    captureLearning: async (output) => output.cleaned + output.deduped + output.compressed + output.decayed > 0
      ? [{ candidateType: "memory", summary: "Memory maintenance mutated memory storage; inspect counts before using as a learning signal.", confidence: "low", requiresHumanReview: true, evidenceReferences: [taskId] }]
      : [],
  };

  return invokeBrain(implementation, {}, {
    systemScope: true,
    task: {
      taskId,
      assignedBrainId: "memory-engine",
      taskClassification: "memory-maintenance",
      objective: "Run scheduled memory cleanup, deduplication and compression maintenance",
      inputReferences: [],
      dependencies: [],
      priority: "normal",
      deliverables: ["memory-maintenance-counts"],
      acceptanceCriteria: ["maintenance counts are nonnegative integers"],
      authority: {
        permissions: ["brain:memory-engine"],
        approvalIds: [],
        externalSideEffectsAllowed: false,
        destructiveActionsAllowed: true, // Explicitly authorizes existing bounded memory-retention deletion; no other destructive authority is granted.
        financialActionsAllowed: false,
        productionActionsAllowed: false,
      },
      executionMode: "autonomous",
    },
  });
}
