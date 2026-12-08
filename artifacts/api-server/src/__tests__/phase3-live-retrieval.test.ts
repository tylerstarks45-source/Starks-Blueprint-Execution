/**
 * Optional live-provider retrieval evaluation for Phase 3. It is skipped in
 * deterministic CI/local runs. Run explicitly with configured provider access:
 * RUN_LIVE_RESEARCH_EVAL=1 OPENROUTER_API_KEY=... vitest run src/__tests__/phase3-live-retrieval.test.ts
 * Passing proves configured retrieval returns evidence and provenance; it is
 * still reported separately from deterministic fixture coverage.
 */
import { it, expect, afterAll } from "vitest";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { runResearchEngine } from "../lib/research-engine";
import { runAshTurn } from "../lib/ash-agent";

const RUN_LIVE = process.env["RUN_LIVE_RESEARCH_EVAL"] === "1";
let userId: number | null = null;

afterAll(async () => {
  if (userId) await db.delete(usersTable).where(eq(usersTable.id, userId));
});

it.runIf(RUN_LIVE)("evaluates real configured retrieval and preserves cited provenance", async () => {
  const [user] = await db.insert(usersTable).values({
    email: `live_research_${Date.now()}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 100,
  }).returning({ id: usersTable.id });
  userId = user.id;
  const result = await runResearchEngine({
    userId,
    projectId: null,
    researchType: "market",
    objective: "Market research for selling niche digital planners to first-time online sellers",
  });
  expect(result.knowledgeAction).not.toBe("failed");
  expect(result.summary.length).toBeGreaterThan(80);
  expect(result.sources.length).toBeGreaterThan(0);
  expect(result.contextNote).toContain("Sources:");

  const turn = await runAshTurn({
    userId,
    message: "Create a concise launch plan for selling niche digital planners to first-time online sellers. Use your retained evidence and cite its source labels or URLs.",
    history: [],
  });
  const citationCandidates = result.sources.flatMap((source) => {
    const url = source.urls?.[0] ?? "";
    let host = "";
    try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { host = url; }
    return [source.label, host].filter((value) => value.length > 5);
  });
  expect(citationCandidates.length).toBeGreaterThan(0);
  expect(citationCandidates.some((candidate) => turn.content.toLowerCase().includes(candidate.toLowerCase()))).toBe(true);
}, 180_000);
