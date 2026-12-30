import { describe, expect, it } from "vitest";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";
import { invokeMemoryMaintenanceBrain } from "../lib/memory-engine/brain-implementation";

describe("ASCENSION memory-engine canonical invocation", () => {
  it("executes scheduled memory maintenance through the governed brain envelope", async () => {
    initializeCognitiveFoundation();
    const result = await invokeMemoryMaintenanceBrain(`test-memory-maintenance-${Date.now()}`);
    expect(["completed", "partial"]).toContain(result.status);
    expect(result.brainId).toBe("memory-engine");
    expect(result.validationResults[0]?.status).toBe("passed");
    expect(result.validationResults[0]?.summary).toContain("Memory maintenance");
  });
});
