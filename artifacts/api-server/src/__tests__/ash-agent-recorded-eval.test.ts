/**
 * Recorded model evaluations for Phase 2. These replay externally stored
 * OpenRouter-shaped transcripts separately from the inline deterministic
 * fixtures in ash-agent.test.ts. They do not represent live-provider acceptance.
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { readFileSync } from "node:fs";
import { eq, inArray } from "drizzle-orm";
import app from "../app";
import { db, usersTable, businessesTable, openrouterUsageTable, creditTransactionsTable, ashProjectsTable } from "@workspace/db";

const fetchSpy = vi.spyOn(globalThis, "fetch");
let userId: number;
let businessId: number;
let token: string;

const evaluation = JSON.parse(readFileSync(new URL("./recordings/ash-agent-phase2.eval.json", import.meta.url), "utf8")) as {
  scenarios: Array<{
    id: string;
    message: string;
    recordedResponses: Array<{ content: string | null; tool_calls: unknown[] }>;
    expect: { brain: boolean; delegatesTo: string; finalContains: string };
  }>;
};

const reply = (message: Record<string, unknown>) =>
  new Response(JSON.stringify({ model: "test/recorded-eval", choices: [{ message }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.000001 } }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
const sentBody = (i: number) => JSON.parse(String(fetchSpy.mock.calls[i]![1]!.body));

beforeAll(async () => {
  process.env["OPENROUTER_API_KEY"] = "test-key";
  const stamp = Date.now();
  const [user] = await db.insert(usersTable).values({
    email: `recorded_eval_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter", creditsBalance: 100,
  }).returning({ id: usersTable.id });
  userId = user.id;
  const [business] = await db.insert(businessesTable).values({ ownerId: userId, name: "Recorded Eval Shop", businessType: "ecommerce" }).returning({ id: businessesTable.id });
  businessId = business.id;
  token = jwt.sign({ sub: userId, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!);
});
afterEach(() => fetchSpy.mockReset());
afterAll(async () => {
  await db.delete(businessesTable).where(eq(businessesTable.id, businessId));
  await db.delete(creditTransactionsTable).where(eq(creditTransactionsTable.userId, userId));
  await db.delete(openrouterUsageTable).where(eq(openrouterUsageTable.userId, userId));
  await db.delete(usersTable).where(eq(usersTable.id, userId));
});

describe("recorded Phase 2 model evaluations", () => {
  for (const scenario of evaluation.scenarios) {
    it(scenario.id, async () => {
      for (const recorded of scenario.recordedResponses) {
        const toolCalls = recorded.tool_calls.map((call) => {
          const typed = call as { function: { name: string; arguments: string } };
          return { ...typed, function: { ...typed.function, arguments: typed.function.arguments.replace('"businessId":0', `"businessId":${businessId}`) } };
        });
        fetchSpy.mockResolvedValueOnce(reply({ content: recorded.content, tool_calls: toolCalls.length ? toolCalls : undefined }));
      }

      const res = await request(app).post("/api/ash/agent").set("Authorization", `Bearer ${token}`).send({ message: scenario.message });
      expect(res.status).toBe(200);
      expect(res.body.content).toContain(scenario.expect.finalContains);
      expect(res.body.brain?.projectId).toBeGreaterThan(0);
      expect(res.body.steps.some((step: { tool: string; specialist?: string; ok: boolean }) => step.tool === "consult_specialist" && step.specialist === scenario.expect.delegatesTo && step.ok)).toBe(true);

      const nestedTools = sentBody(1).tools.map((tool: { function: { name: string } }) => tool.function.name);
      expect(nestedTools).not.toContain("consult_specialist");
      expect(nestedTools).not.toContain("create_business");
      const finalToolMessage = sentBody(2).messages.find((message: { role: string }) => message.role === "tool");
      expect(finalToolMessage.content).toContain("Marketing specialist report");
      const [project] = await db.select().from(ashProjectsTable).where(eq(ashProjectsTable.id, res.body.brain.projectId));
      expect(project.userId).toBe(userId);
    });
  }
});
