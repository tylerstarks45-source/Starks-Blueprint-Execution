import { complete } from "../../../openrouter";
import { logger } from "../../../logger";
import type { ValidationContext, ValidationIssue, ValidationRule } from "../types";

// AI-assisted ambiguous requirement resolution. The deterministic gate runs
// first so ordinary concrete tasks never pay inference cost; only vague task
// text is escalated to the centralized OpenRouter pathway for a bounded
// clarification assessment. AI failure falls back to the deterministic result
// rather than blocking execution with a validation-engine outage.
const VAGUE_PATTERNS = [
  /^\s*(do|handle|fix|build|make|improve|optimize)\s+(it|this|that|something|stuff|things)\s*[.!?]?\s*$/i,
  /\b(something|stuff|whatever|somehow|that thing|the thing)\b/i,
  /^\s*(do|handle|fix|build|make|improve|optimize)\s*[.!?]?\s*$/i,
];

function looksAmbiguous(description: string): boolean {
  const normalized = description.trim();
  return VAGUE_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function deterministicAmbiguityAssessment(description: string): { ambiguous: boolean; reason: string } {
  const normalized = description.trim();
  if (!looksAmbiguous(normalized)) return { ambiguous: false, reason: "Task text is concrete enough for deterministic validation." };
  return {
    ambiguous: true,
    reason: "The task does not identify a concrete deliverable, target asset, or completion boundary.",
  };
}

export const ambiguityResolutionRule: ValidationRule = {
  id: "ambiguous_requirement_resolution",
  description: "Uses bounded centralized inference to determine whether a vague task requires clarification before execution.",
  async evaluate(ctx: ValidationContext): Promise<ValidationIssue[]> {
    const deterministic = deterministicAmbiguityAssessment(ctx.task.description);
    if (!deterministic.ambiguous) return [];

    try {
      if (!process.env.OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY is not configured");
      const result = await complete({
        userId: ctx.userId,
        routingProfile: "structured_data_extraction",
        systemPrompt:
          "You validate whether one task description is executable without clarification. " +
          "Return only compact JSON: {\"requiresClarification\":boolean,\"clarifyingQuestion\":string,\"concreteDeliverable\":boolean,\"reason\":string}. " +
          "Do not invent missing business facts. Ask clarification only when a concrete deliverable, target, or completion boundary cannot be inferred.",
        prompt: `Task: ${ctx.task.description}`,
      });
      const match = result.content.match(/\{[\s\S]*\}/);
      if (!match) throw new Error("ambiguity assessment did not return JSON");
      const parsed = JSON.parse(match[0]) as { requiresClarification?: unknown; clarifyingQuestion?: unknown; concreteDeliverable?: unknown; reason?: unknown };
      if (parsed.requiresClarification === false && parsed.concreteDeliverable === true) return [];
      if (parsed.requiresClarification !== true) throw new Error("ambiguity assessment returned an invalid decision shape");
      const question = typeof parsed.clarifyingQuestion === "string" && parsed.clarifyingQuestion.trim()
        ? parsed.clarifyingQuestion.trim().slice(0, 240)
        : "What concrete deliverable should ASH produce, and what boundary defines completion?";
      return [{
        kind: "unknown",
        ruleId: "ambiguous_requirement_resolution",
        reason: `Clarification required before execution: ${question}`,
      }];
    } catch (err) {
      logger.warn({ err, taskId: ctx.task.id }, "Validation Engine: AI ambiguity assessment failed, using deterministic clarification requirement");
      return [{
        kind: "unknown",
        ruleId: "ambiguous_requirement_resolution",
        reason: `Clarification required before execution: ${deterministic.reason}`,
      }];
    }
  },
}
