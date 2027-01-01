/**
 * ASH native tool calling: server tools run scoped to the caller and feed back
 * to the model; workspace tools come back as SBEP_DATA tool_calls.
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import http from "node:http";
import jwt from "jsonwebtoken";
import { db, usersTable, businessesTable, openrouterUsageTable, creditTransactionsTable, userMemoryTable, businessTeamTable, ashProjectsTable, ashGoalsTable, ashTasksTable, chatSessionsTable, ashKnowledgeEntriesTable } from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import app from "../app";
import { runAshTurn, runAshAgent, requestNeedsExecutiveBrain } from "../lib/ash-agent";
import { resolveActiveProject } from "../lib/executive-brain/project-manager";
import { SPECIALIST_MAX_CONSULTATIONS } from "../lib/ash-agent/specialists";
import { getTool } from "../lib/ash-agent/tools";

const fetchSpy = vi.spyOn(globalThis, "fetch");
let userId: number;
let otherId: number;
let ownBiz: number;
let otherBiz: number;
let token: string;

const reply = (message: Record<string, unknown>) =>
  new Response(JSON.stringify({ model: "test/model", choices: [{ message }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.000001 } }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
const call = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const sentBody = (i: number) => JSON.parse(String(fetchSpy.mock.calls[i]![1]!.body));

beforeAll(async () => {
  process.env["OPENROUTER_API_KEY"] = "test-key";
  const stamp = Date.now();
  const [u, o] = await db
    .insert(usersTable)
    .values([
      { email: `agent_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter", creditsBalance: 100 },
      { email: `agent_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    ])
    .returning({ id: usersTable.id });
  userId = u.id;
  otherId = o.id;
  const [b1, b2] = await db
    .insert(businessesTable)
    .values([
      { ownerId: userId, name: "Own Shop", businessType: "ecommerce" },
      { ownerId: otherId, name: "Someone Else Co", businessType: "agency" },
    ])
    .returning({ id: businessesTable.id });
  ownBiz = b1.id;
  otherBiz = b2.id;
  token = jwt.sign({ sub: userId, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!);
});
afterEach(() => fetchSpy.mockReset());
afterAll(async () => {
  await db.delete(businessesTable).where(inArray(businessesTable.id, [ownBiz, otherBiz]));
  for (const id of [userId, otherId]) {
    await db.delete(creditTransactionsTable).where(eq(creditTransactionsTable.userId, id));
    await db.delete(openrouterUsageTable).where(eq(openrouterUsageTable.userId, id));
    await db.delete(usersTable).where(eq(usersTable.id, id));
  }
});

const ask = (message: string) => request(app).post("/api/ash/agent").set("Authorization", `Bearer ${token}`).send({ message });

it("does not persist a tool call returned after the user interrupts a turn", async () => {
  const controller = new AbortController();
  fetchSpy.mockImplementationOnce(async () => {
    controller.abort();
    return reply({ content: null, tool_calls: [call("c1", "remember", { topic: "cancelled turn", fact: "Do not save this" })] });
  });
  await expect(runAshTurn({ userId, message: "Remember this", history: [], signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  expect(await db.select().from(userMemoryTable).where(eq(userMemoryTable.userId, userId))).toEqual([]);
});

it("does not write executive brain plans for an action turn aborted before execution", async () => {
  const before = await db.select().from(ashProjectsTable).where(eq(ashProjectsTable.userId, userId));
  const controller = new AbortController();
  controller.abort();
  await expect(runAshTurn({ userId, message: "build a website for my business", history: [], signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  const after = await db.select().from(ashProjectsTable).where(eq(ashProjectsTable.userId, userId));
  expect(after).toHaveLength(before.length);
  expect(fetchSpy).not.toHaveBeenCalled();
});


describe("unified executive brain composition", () => {
  it("keeps casual turns conversational without creating project scaffolding", async () => {
    expect(requestNeedsExecutiveBrain("hey, how are you?", [])).toBe(false);
    fetchSpy.mockResolvedValueOnce(reply({ content: "Doing well." }));
    const res = await ask("hey, how are you?");
    expect(res.status).toBe(200);
    expect(res.body.brain).toBeUndefined();
    expect(await db.select().from(ashProjectsTable).where(eq(ashProjectsTable.userId, userId))).toEqual([]);
    expect(String(sentBody(0).messages[0].content ?? sentBody(0).system ?? "")).not.toContain("EXECUTIVE BRAIN PLAN");
  });

  it("resolves a complex informal request into durable project, goal and task context", async () => {
    fetchSpy.mockResolvedValueOnce(reply({ content: "I can build that out." }));
    const message = "yo can you build me a small online store and start figuring out how to get customers?";
    const res = await ask(message);
    expect(res.status).toBe(200);
    expect(res.body.brain.projectId).toBeGreaterThan(0);
    expect(res.body.brain.goalId).toBeGreaterThan(0);
    expect(res.body.brain.taskIds.length).toBeGreaterThan(0);

    const [project] = await db.select().from(ashProjectsTable).where(eq(ashProjectsTable.id, res.body.brain.projectId));
    expect(project.userId).toBe(userId);
    expect(project.objective).toBe(message);
    const goals = await db.select().from(ashGoalsTable).where(eq(ashGoalsTable.projectId, project.id));
    const tasks = await db.select().from(ashTasksTable).where(eq(ashTasksTable.projectId, project.id));
    expect(goals).toHaveLength(1);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.assignedEngine).toBe("build_engine");

    const system = String(sentBody(0).messages.find((m: { role: string }) => m.role === "system")?.content ?? "");
    expect(system).toContain("EXECUTIVE BRAIN PLAN");
    expect(system).toContain("Current goal:");
  });

  it("treats a short confirmation as a follow-up to the active complex request", async () => {
    const history = [
      { role: "user" as const, content: "build me a website for my business" },
      { role: "assistant" as const, content: "I can do that." },
    ];
    expect(requestNeedsExecutiveBrain("yes", history)).toBe(true);
    fetchSpy.mockResolvedValueOnce(reply({ content: "Continuing." }));
    const res = await request(app).post("/api/ash/agent").set("Authorization", `Bearer ${token}`).send({ message: "yes", history });
    expect(res.status).toBe(200);
    expect(res.body.brain.projectId).toBeGreaterThan(0);
    const projects = await db.select().from(ashProjectsTable).where(eq(ashProjectsTable.userId, userId));
    expect(projects.length).toBe(1);
    expect(res.body.brain.projectId).toBe(projects[0]!.id);
  });

  it("does not duplicate pending tasks when the same request is repeated", async () => {
    fetchSpy.mockImplementation(async () => reply({ content: "Still working through it." }));
    const message = "build a website for my business";
    const first = await ask(message);
    const second = await ask(message);
    expect(first.body.brain.projectId).toBe(second.body.brain.projectId);
    expect(first.body.brain.taskIds).toEqual(second.body.brain.taskIds);
    const tasksAfterFirst = await db.select().from(ashTasksTable).where(eq(ashTasksTable.projectId, first.body.brain.projectId));
    const secondAgain = await ask(message);
    const tasksAfterSecond = await db.select().from(ashTasksTable).where(eq(ashTasksTable.projectId, first.body.brain.projectId));
    expect(secondAgain.body.brain.taskIds).toEqual(first.body.brain.taskIds);
    expect(tasksAfterSecond).toHaveLength(tasksAfterFirst.length);
  });

  it("starts a new project when the user explicitly changes topics", async () => {
    fetchSpy.mockImplementation(async () => reply({ content: "Understood." }));
    const first = await ask("build a website for my business");
    const second = await ask("actually, build a different business instead");
    expect(second.body.brain.projectId).toBeGreaterThan(0);
    expect(second.body.brain.projectId).not.toBe(first.body.brain.projectId);
    expect(second.body.brain.isNewProject).toBe(true);

    const inProjectChange = await ask("switch to a different payment provider and set up checkout");
    expect(inProjectChange.body.brain.projectId).toBe(second.body.brain.projectId);

    const projectsBeforeConfirmation = await db.select().from(ashProjectsTable).where(eq(ashProjectsTable.userId, userId));
    const confirmation = await request(app).post("/api/ash/agent").set("Authorization", `Bearer ${token}`).send({
      message: "yes",
      history: [
        { role: "user", content: "actually, build a different business instead" },
        { role: "assistant", content: "Understood." },
      ],
    });
    expect(confirmation.body.brain.projectId).toBe(second.body.brain.projectId);
    const projectsAfterConfirmation = await db.select().from(ashProjectsTable).where(eq(ashProjectsTable.userId, userId));
    expect(projectsAfterConfirmation).toHaveLength(projectsBeforeConfirmation.length);

    const businessSwitch = await ask("switch to a bakery and build its ordering site");
    expect(businessSwitch.body.brain.projectId).toBeGreaterThan(0);
    expect(businessSwitch.body.brain.projectId).not.toBe(second.body.brain.projectId);
    expect(businessSwitch.body.brain.isNewProject).toBe(true);
  });



  it("provides the caller's exact business roster for correct business resolution", async () => {
    const [secondBusiness] = await db.insert(businessesTable).values({ ownerId: userId, name: "Second Bakery", businessType: "ecommerce" }).returning({ id: businessesTable.id });
    fetchSpy.mockResolvedValueOnce(reply({ content: "Hello." }));
    const res = await ask("hello");
    expect(res.status).toBe(200);
    const system = String(sentBody(0).messages.find((m: { role: string }) => m.role === "system")?.content ?? "");
    expect(system).toContain(`#${ownBiz} Own Shop`);
    expect(system).toContain(`#${secondBusiness.id} Second Bakery`);
    expect(system).toContain("use the exact id");
    expect(system).not.toContain("Someone Else Co");
  });


  it("injects retained knowledge with confidence and source provenance into the system context", async () => {
    await db.insert(ashKnowledgeEntriesTable).values([
      {
        userId,
        ownerUserId: userId,
        category: "business_research",
        title: "Digital planner market research",
        content: "Digital planners sell best when bundled with a narrow productivity use case.",
        tags: ["digital planner", "market"],
        keyFindings: ["Bundles convert better"],
        sources: [{ label: "Planner market survey", urls: ["https://example.com/planner-market"], reliability: 82, reasoning: "direct market evidence" }],
        confidenceScore: 86,
      },
      {
        userId: otherId,
        ownerUserId: otherId,
        category: "business_research",
        title: "Digital planner market research",
        content: "OTHER TENANT SECRET",
        tags: ["digital planner", "market"],
        confidenceScore: 99,
      },
    ]);
    fetchSpy.mockResolvedValueOnce(reply({ content: "Use the evidence." }));
    const res = await ask("how should I sell digital planners?");
    expect(res.status).toBe(200);
    const system = String(sentBody(0).messages.find((m: { role: string }) => m.role === "system")?.content ?? "");
    expect(system).toContain("Retained research and learned knowledge");
    expect(system).toContain("confidence 86/100");
    expect(system).toContain("https://example.com/planner-market");
    expect(system).not.toContain("OTHER TENANT SECRET");
    expect(system).toContain("Retained economic memory");
    expect(system).toContain("projection, never verified outcome");
  });

  it("research tool reuses retained evidence and returns source provenance", async () => {
    await db.insert(ashKnowledgeEntriesTable).values({
      userId,
      ownerUserId: userId,
      category: "business_research",
      title: "Research this business idea: digital planner store",
      content: "A digital planner store can start with one niche bundle and expand through customer feedback.",
      tags: ["digital planner", "business idea"],
      keyFindings: ["Start narrow"],
      sources: [{ label: "Planner niche evidence", urls: ["https://example.com/planner-evidence"], reliability: 88, reasoning: "direct niche evidence" }],
      confidenceScore: 91,
    });
    const tool = getTool("research");
    expect(tool?.run).toBeDefined();
    expect(await tool!.run!(userId, { query: "Research this business idea: digital planner store", businessId: otherBiz })).toMatchObject({ error: "Business not found" });
    const result = await tool!.run!(userId, { query: "Research this business idea: digital planner store" }) as {
      knowledgeAction?: string;
      reusedExistingKnowledge?: boolean;
      confidenceScore?: number;
      sources?: Array<{ label?: string; urls?: string[]; reliability?: number }>;
    };
    expect(result.knowledgeAction).toBe("reused");
    expect(result.reusedExistingKnowledge).toBe(true);
    expect(result.confidenceScore).toBe(91);
    expect(result.sources?.[0]).toMatchObject({ label: "Planner niche evidence", urls: ["https://example.com/planner-evidence"], reliability: 88 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("continues a server-owned conversation across turns without client history", async () => {
    const [session] = await db.insert(chatSessionsTable).values({ userId, title: "New Session" }).returning({ id: chatSessionsTable.id });
    fetchSpy.mockImplementationOnce(async () => reply({ content: "First answer." }))
      .mockImplementationOnce(async () => reply({ content: "Second answer." }));
    const first = await request(app).post("/api/ash/agent").set("Authorization", `Bearer ${token}`).send({ message: "hello ash", sessionId: session.id });
    expect(first.status).toBe(200);
    expect(first.body.conversation).toMatchObject({ sessionId: session.id, messageCount: 2, phase: "idle" });

    const second = await request(app).post("/api/ash/agent").set("Authorization", `Bearer ${token}`).send({ message: "what did we discuss?", sessionId: session.id });
    expect(second.status).toBe(200);
    expect(second.body.conversation.messageCount).toBe(4);
    const serialized = JSON.stringify(sentBody(1).messages);
    expect(serialized).toContain("hello ash");
    expect(serialized).toContain("First answer.");

    const [stored] = await db.select().from(chatSessionsTable).where(eq(chatSessionsTable.id, session.id));
    const state = JSON.parse(stored.stateJson) as { ashMessages?: Array<{ role: string; content: string }> };
    expect(state.ashMessages?.map((message) => [message.role, message.content])).toEqual([
      ["user", "hello ash"],
      ["assistant", "First answer."],
      ["user", "what did we discuss?"],
      ["assistant", "Second answer."],
    ]);
  });

  it("does not expose another user's conversation session", async () => {
    const [foreign] = await db.insert(chatSessionsTable).values({ userId: otherId, title: "Private" }).returning({ id: chatSessionsTable.id });
    fetchSpy.mockResolvedValueOnce(reply({ content: "Should not run." }));
    const res = await request(app).post("/api/ash/agent").set("Authorization", `Bearer ${token}`).send({ message: "continue", sessionId: foreign.id });
    expect(res.status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
  });


  it("does not merge distinct long briefs that share a 500 character prefix", async () => {
    const prefix = `new business ${"shared brief context ".repeat(32)}`;
    const firstMessage = `${prefix} alpha outfitters`;
    const secondMessage = `${prefix} beta bakery`;
    expect(firstMessage.length).toBeGreaterThan(500);
    expect(secondMessage.length).toBeGreaterThan(500);
    expect(firstMessage.slice(0, 500)).toBe(secondMessage.slice(0, 500));

    const first = await resolveActiveProject({ userId, message: firstMessage, deterministic: true });
    const second = await resolveActiveProject({ userId, message: secondMessage, deterministic: true });
    expect(first.isNew).toBe(true);
    expect(second.isNew).toBe(true);
    expect(second.project.id).not.toBe(first.project.id);

    const repeatedFirst = await resolveActiveProject({ userId, message: firstMessage, deterministic: true });
    expect(repeatedFirst.isNew).toBe(false);
    expect(repeatedFirst.project.id).toBe(first.project.id);
  });

  it("streams SSE status, answer chunks, and a compatible done payload", async () => {
    fetchSpy.mockResolvedValueOnce(reply({ content: "A concise streamed answer." }));
    const res = await request(app).post("/api/ash/agent/stream").set("Authorization", `Bearer ${token}`).send({ message: "hey there" });
    expect(res.status).toBe(200);
    expect(res.text).toContain('"type":"status"');
    expect(res.text).toContain('"type":"delta"');
    expect(res.text).toContain('"type":"done"');
    expect(res.text).toContain('A concise streamed answer.');
  });

  it("aborts an in-flight model call when the streaming client disconnects", async () => {
    let markStarted: (value: boolean) => void = () => undefined;
    let markAborted: (value: boolean) => void = () => undefined;
    const providerStarted = new Promise<boolean>((resolve) => { markStarted = resolve; });
    const providerAborted = new Promise<boolean>((resolve) => { markAborted = resolve; });
    fetchSpy.mockImplementationOnce(async (_url, init) => await new Promise<Response>((_resolve, reject) => {
      markStarted(true);
      const signal = (init as RequestInit).signal;
      const abort = () => {
        markAborted(true);
        reject(new DOMException("The operation was aborted", "AbortError"));
      };
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort);
    }));

    const server = app.listen(0);
    try {
      await new Promise<void>((resolve) => server.once("listening", () => resolve()));
      const port = (server.address() as { port: number }).port;
      const client = http.request({
        hostname: "127.0.0.1", port, path: "/api/ash/agent/stream", method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      }, (res) => res.resume());
      client.end(JSON.stringify({ message: "hey there" }));
      expect(await Promise.race([
        providerStarted,
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500)),
      ])).toBe(true);
      client.destroy();
      const aborted = await Promise.race([
        providerAborted,
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500)),
      ]);
      expect(aborted).toBe(true);
    } finally {
      server.close();
    }
  });


});

describe("POST /api/ash/agent", () => {
  it("runs server tools for the caller only and returns workspace tools as tool_calls", async () => {
    fetchSpy
      .mockResolvedValueOnce(reply({ content: null, tool_calls: [call("c1", "list_businesses", {}), call("c2", "image", { prompt: "logo" })] }))
      .mockResolvedValueOnce(reply({ content: "You have one business, Own Shop." }));

    const res = await ask("What businesses do I have? Also make a logo.");
    expect(res.status).toBe(200);
    expect(res.body.content).toBe("You have one business, Own Shop.");
    expect(res.body.structuredData).toEqual({ action: "tool_calls", calls: [{ type: "image", prompt: "logo" }] });
    expect(res.body.steps).toEqual([{ tool: "list_businesses", ok: true }, { tool: "image", ok: true }]);

    const first = sentBody(0);
    expect(first.tools.map((t: { function: { name: string } }) => t.function.name)).toContain("get_business_context");
    expect(first.tool_choice).toBe("auto");
    const toolMsgs = sentBody(1).messages.filter((m: { role: string }) => m.role === "tool");
    expect(toolMsgs[0].tool_call_id).toBe("c1");
    expect(toolMsgs[0].content).toContain("Own Shop");
    expect(toolMsgs[0].content).not.toContain("Someone Else Co");
  });

  it("does not expose another user's business through get_business_context", async () => {
    fetchSpy
      .mockResolvedValueOnce(reply({ content: null, tool_calls: [call("c1", "get_business_context", { businessId: otherBiz })] }))
      .mockResolvedValueOnce(reply({ content: "Not found." }));
    const res = await ask(`Tell me about business ${otherBiz}`);
    expect(res.status).toBe(200);
    const toolMsg = sentBody(1).messages.find((m: { role: string }) => m.role === "tool");
    expect(toolMsg.content).toContain("Business not found");
    expect(toolMsg.content).not.toContain("Someone Else Co");
  });

  it("reports bad arguments and unknown tools back to the model instead of failing", async () => {
    fetchSpy
      .mockResolvedValueOnce(reply({ content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "research", arguments: "{oops" } }, call("c2", "drop_tables", {})] }))
      .mockResolvedValueOnce(reply({ content: "ok" }));
    const res = await ask("hi");
    expect(res.body.steps).toEqual([{ tool: "research", ok: false }, { tool: "drop_tables", ok: false }]);
  });

  it("stops offering tools after maxSteps so the loop always ends", async () => {
    for (let i = 0; i < 6; i++) fetchSpy.mockResolvedValueOnce(reply({ content: null, tool_calls: [call(`c${i}`, "list_businesses", {})] }));
    fetchSpy.mockResolvedValueOnce(reply({ content: "done" }));
    const res = await ask("loop");
    expect(res.body.content).toBe("done");
    expect(fetchSpy).toHaveBeenCalledTimes(7);
    expect(sentBody(6).tools).toBeUndefined();
  });

  it("sends schedule_post as the platform_action the workspace runs", async () => {
    fetchSpy
      .mockResolvedValueOnce(reply({ content: null, tool_calls: [call("c1", "schedule_post", { platform: "twitter", content: "hi", scheduledAt: "2030-01-01T00:00:00Z" })] }))
      .mockResolvedValueOnce(reply({ content: "Scheduled." }));
    const res = await ask("post hi tomorrow");
    expect(res.body.structuredData.calls).toEqual([
      { type: "platform_action", tool: "schedule_social_post", params: { platform: "twitter", content: "hi", scheduledAt: "2030-01-01T00:00:00Z" } },
    ]);
  });

  it("rejects invalid workspace tool arguments and drops undeclared fields", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        reply({
          content: null,
          tool_calls: [
            call("c1", "generate_video", { prompt: "ad", aspectRatio: "4:3" }),
            call("c2", "image", { prompt: "logo", userId: 999, url: "http://evil" }),
            call("c3", "schedule_post", { platform: "twitter", content: "hi" }),
          ],
        }),
      )
      .mockResolvedValueOnce(reply({ content: "Done." }));
    const res = await ask("make stuff");
    expect(res.body.structuredData.calls).toEqual([{ type: "image", prompt: "logo" }]);
    expect(res.body.steps).toEqual([
      { tool: "generate_video", ok: false },
      { tool: "image", ok: true },
      { tool: "schedule_post", ok: false },
    ]);
    const toolMsgs = sentBody(1).messages.filter((m: { role: string }) => m.role === "tool");
    expect(toolMsgs[0].content).toContain("aspectRatio must be one of");
    expect(toolMsgs[2].content).toContain("Missing scheduledAt");
  });

  it("reports null or non-object arguments back to the model", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        reply({ content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "image", arguments: "null" } }, { id: "c2", type: "function", function: { name: "list_businesses", arguments: "[1]" } }] }),
      )
      .mockResolvedValueOnce(reply({ content: "Sorry." }));
    const res = await ask("logo");
    expect(res.status).toBe(200);
    expect(res.body.steps).toEqual([{ tool: "image", ok: false }, { tool: "list_businesses", ok: false }]);
    expect(sentBody(1).messages.filter((m: { role: string }) => m.role === "tool")[0].content).toContain("must be a JSON object");
  });

  it("requires login", async () => {
    const res = await request(app).post("/api/ash/agent").send({ message: "hi" });
    expect(res.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("delegates to a specialist with its own prompt and read-only tools, and feeds the report back", async () => {
    fetchSpy
      .mockResolvedValueOnce(reply({ content: null, tool_calls: [call("d1", "consult_specialist", { specialist: "marketing", task: "Grow sales", businessId: ownBiz })] }))
      .mockResolvedValueOnce(reply({ content: null, tool_calls: [call("s1", "image", { prompt: "ad" }), call("s2", "list_businesses", {})] }))
      .mockResolvedValueOnce(reply({ content: "Marketing report: focus on SEO." }))
      .mockResolvedValueOnce(reply({ content: "Plan: focus on SEO first." }));

    const res = await ask("Build me a growth plan");
    expect(res.status).toBe(200);
    expect(res.body.content).toBe("Plan: focus on SEO first.");
    expect(res.body.structuredData).toBeNull();
    // The specialist's own calls are reported too, tagged with the specialist.
    expect(res.body.steps.map((s: { tool: string; specialist?: string }) => [s.tool, s.specialist]))
      .toEqual([["image", "marketing"], ["list_businesses", "marketing"], ["consult_specialist", "marketing"]]);
    expect(res.body.steps.at(-1)).toEqual({ tool: "consult_specialist", ok: true, specialist: "marketing" });

    const nested = sentBody(1);
    expect(JSON.stringify(nested.messages)).toContain("marketing specialist");
    expect(JSON.stringify(nested.messages)).toContain(`Business id: ${ownBiz}`);
    const names = nested.tools.map((t: { function: { name: string } }) => t.function.name);
    expect([...names].sort()).toEqual(["get_business_context", "get_learned_patterns", "list_businesses", "research"]);
    expect(names).not.toContain("image");
    expect(names).not.toContain("consult_specialist");

    const nestedTools = sentBody(2).messages.filter((m: { role: string }) => m.role === "tool");
    expect(nestedTools[0].content).toContain("Unknown tool image");
    expect(nestedTools[1].content).toContain("Own Shop");
    expect(nestedTools[1].content).not.toContain("Someone Else Co");

    const back = sentBody(3).messages.filter((m: { role: string }) => m.role === "tool");
    expect(back[0].tool_call_id).toBe("d1");
    expect(back[0].content).toContain("Marketing report: focus on SEO.");
  });

  it("rejects an unknown specialist without running a nested agent", async () => {
    fetchSpy
      .mockResolvedValueOnce(reply({ content: null, tool_calls: [call("d1", "consult_specialist", { specialist: "legal", task: "x" })] }))
      .mockResolvedValueOnce(reply({ content: "ok" }));
    const res = await ask("help");
    expect(res.status).toBe(200);
    expect(res.body.steps).toEqual([{ tool: "consult_specialist", ok: false }]);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(sentBody(1).messages.find((m: { role: string }) => m.role === "tool").content).toContain("specialist must be one of");
  });

  it("consults an unfamiliar discipline with bounded read-only tools and reuses identical reports", async () => {
    const consultation = { specialist: "custom", expertise: "Museum membership engineering", task: "Research a membership API", businessId: ownBiz };
    fetchSpy
      .mockResolvedValueOnce(reply({ content: null, tool_calls: [call("d1", "consult_specialist", consultation), call("d2", "consult_specialist", consultation)] }))
      .mockResolvedValueOnce(reply({ content: null, tool_calls: [call("s1", "create_business", { name: "Unauthorized" }), call("s2", "consult_specialist", { specialist: "strategy", task: "Recurse" })] }))
      .mockResolvedValueOnce(reply({ content: "Read the official documentation, then sandbox-test membership provisioning." }))
      .mockResolvedValueOnce(reply({ content: "A membership implementation requires a sandbox test." }));
    const res = await ask("Plan an unfamiliar membership business");
    expect(res.status).toBe(200);
    expect(res.body.structuredData).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(sentBody(1).messages)).toContain("Museum membership engineering");
    expect(sentBody(1).tools.map((tool: { function: { name: string } }) => tool.function.name).sort()).toEqual(["get_business_context", "get_learned_patterns", "list_businesses", "research"]);
    expect(res.body.steps.at(-1)).toMatchObject({ tool: "consult_specialist", specialist: "custom", replayed: true });
    const reports = sentBody(3).messages.filter((m: { role: string }) => m.role === "tool");
    expect(reports[0].content).toBe(reports[1].content);
  });

  it("rejects missing expertise and foreign businesses before delegation", async () => {
    fetchSpy
      .mockResolvedValueOnce(reply({ content: null, tool_calls: [call("d1", "consult_specialist", { specialist: "custom", task: "Research" }), call("d2", "consult_specialist", { specialist: "custom", expertise: "Architecture", task: "Research", businessId: otherBiz })] }))
      .mockResolvedValueOnce(reply({ content: "Specify an authorized task." }));
    const res = await ask("Research the architecture");
    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(res.body.steps.every((step: { ok: boolean }) => !step.ok)).toBe(true);
  });

  it("honors the operations employee's pause for temporary custom consultations", async () => {
    const [member] = await db.insert(businessTeamTable).values({ userId, businessId: ownBiz, role: "operations", status: "paused" }).returning();
    try {
      fetchSpy
        .mockResolvedValueOnce(reply({ content: null, tool_calls: [call("d1", "consult_specialist", { specialist: "custom", expertise: "Software engineering", task: "Design a service", businessId: ownBiz })] }))
        .mockResolvedValueOnce(reply({ content: "The operations employee is paused." }));
      expect((await ask("Design a service")).status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(sentBody(1).messages.find((m: { role: string }) => m.role === "tool").content).toContain("paused");
    } finally { await db.delete(businessTeamTable).where(eq(businessTeamTable.id, member!.id)); }
  });

  it("caps distinct consultations and enforces the tool-round limit even if a model keeps calling tools", async () => {
    fetchSpy.mockResolvedValueOnce(reply({ content: null, tool_calls: Array.from({ length: SPECIALIST_MAX_CONSULTATIONS + 1 }, (_, i) => call(`d${i}`, "consult_specialist", { specialist: "custom", expertise: `Discipline ${i}`, task: "Research official documentation" })) }));
    for (let i = 0; i < SPECIALIST_MAX_CONSULTATIONS; i++) fetchSpy.mockResolvedValueOnce(reply({ content: "A bounded report." }));
    fetchSpy.mockResolvedValueOnce(reply({ content: "Use the available reports." }));
    const res = await ask("Study the unfamiliar requirements");
    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(SPECIALIST_MAX_CONSULTATIONS + 2);
    expect(res.body.steps.at(-1)).toMatchObject({ tool: "consult_specialist", ok: false });
    fetchSpy.mockReset();
    fetchSpy.mockImplementation(async () => reply({ content: "No authorized tool round remains.", tool_calls: [call("loop", "list_businesses", {})] }));
    const bounded = await runAshAgent({ userId, models: ["test/model"], systemPrompt: "Research", messages: [{ role: "user", content: "Research" }], maxSteps: 1 });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(bounded.steps).toHaveLength(1);
    expect(bounded.toolLimitReached).toBe(true);
  });
});
