/** Component usage registry updates must not interpolate attacker-controlled keys. */
import { afterAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, componentRegistry } from "@workspace/db";
import { recordUsage } from "../lib/unified-visual-component-framework/diagnostics-engine";

const suffix = Date.now();
const keys = [`sqlsafe-a-${suffix}`, `sqlsafe-b-${suffix}`];

afterAll(async () => {
  await db.delete(componentRegistry).where(inArray(componentRegistry.componentKey, keys));
});

describe("component usage SQL safety", () => {
  it("does not let a component key alter unrelated registry rows", async () => {
    await db.insert(componentRegistry).values(keys.map((componentKey) => ({ componentKey, title: componentKey })));
    const maliciousKey = `missing-${suffix}' OR '1'='1`;

    await recordUsage(maliciousKey, "security-test", "injection regression");

    const rows = await db.select().from(componentRegistry).where(inArray(componentRegistry.componentKey, keys));
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.usageCount)).toEqual([0, 0]);
  });
});
