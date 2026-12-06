import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";

const runState = vi.hoisted(() => ({ calls: [] as unknown[][] }));
const logEventMock = vi.hoisted(() => vi.fn(async () => null));
const openRouterMocks = vi.hoisted(() => ({ complete: vi.fn(), streamCompletion: vi.fn() }));

vi.mock("../lib/browser/agent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/browser/agent")>();
  return {
    ...actual,
    runBrowserAgent: (...args: unknown[]) => {
      runState.calls.push(args);
      return (async function* () {
        yield { type: "done", result: "CREDENTIAL_FOUND: sk-test" };
      })();
    },
  };
});

vi.mock("../lib/log-event", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/log-event")>();
  return { ...actual, logEvent: logEventMock };
});

vi.mock("../lib/openrouter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/openrouter")>();
  return { ...actual, ...openRouterMocks };
});

import app from "../app";
import * as logEventModule from "../lib/log-event";
import { extractJsonObject, fillSecretPlaceholders, redactSecrets, secretHostAllowed, secretSite } from "../lib/browser/agent";
import { db, usersTable, businessesTable, ashControlSettingsTable } from "@workspace/db";
import { eq, inArray } from "drizzle-orm";

const logSpy = vi.spyOn(logEventModule, "logEvent");
let userId: number;
let otherUserId: number;
let otherBusinessId: number;
const auth = (id = userId) => ({
  Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}`,
});
const runBody = (businessId?: number) => ({
  task: "Review the page",
  startUrl: "https://app.example.com/dashboard",
  ...(businessId === undefined ? {} : { businessId }),
});
const credentialBody = () => ({
  toolName: "Example",
  credentialLabel: "API key",
  platformUrl: "https://app.example.com/settings",
  loginEmail: "owner@example.test",
  loginPassword: "saved-login-secret",
});

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `browser_agent_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `browser_agent_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  userId = users[0]!.id;
  otherUserId = users[1]!.id;
  const [business] = await db.insert(businessesTable).values({
    ownerId: otherUserId,
    name: "Another owner's business",
    businessType: "custom",
  }).returning({ id: businessesTable.id });
  otherBusinessId = business!.id;
}, 120_000);

beforeEach(async () => {
  runState.calls.length = 0;
  logSpy.mockClear();
  openRouterMocks.complete.mockReset();
  await db.delete(ashControlSettingsTable).where(eq(ashControlSettingsTable.userId, userId));
});

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [userId, otherUserId]));
});

describe("browser agent authority", () => {
  it("blocks both routes in advisor mode before starting the browser", async () => {
    await db.insert(ashControlSettingsTable).values({ userId, level: "advisor", approvalRequired: [] });

    const run = await request(app).post("/api/browser-agent/run").set(auth()).send(runBody());
    const credentialFetch = await request(app).post("/api/browser-agent/credential-fetch").set(auth()).send(credentialBody());

    for (const response of [run, credentialFetch]) {
      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({ error: "ASH Control does not allow this" });
      expect(response.headers["content-type"]).not.toContain("text/event-stream");
    }
    expect(runState.calls).toHaveLength(0);
  });

  it("blocks browser runs when publish requires approval", async () => {
    await db.insert(ashControlSettingsTable).values({ userId, level: "operator", approvalRequired: ["publish"] });

    const response = await request(app).post("/api/browser-agent/run").set(auth()).send(runBody());

    expect(response.status).toBe(403);
    expect(response.body.reason).toContain("approval");
    expect(runState.calls).toHaveLength(0);
  });

  it("blocks credential fetch when publish requires approval even though connection is interactive", async () => {
    await db.insert(ashControlSettingsTable).values({ userId, level: "operator", approvalRequired: ["publish"] });

    const response = await request(app).post("/api/browser-agent/credential-fetch").set(auth()).send(credentialBody());

    expect(response.status).toBe(403);
    expect(response.body.reason).toContain("approval");
    expect(runState.calls).toHaveLength(0);
  });

  it("hides another user's business before starting the browser", async () => {
    const response = await request(app).post("/api/browser-agent/run").set(auth()).send(runBody(otherBusinessId));

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "Business not found" });
    expect(runState.calls).toHaveLength(0);
  });

  it("allows default control settings and keeps durable run logs compact", async () => {
    const response = await request(app).post("/api/browser-agent/run").set(auth()).send(runBody());

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("text/event-stream");
    expect(response.text).toContain("CREDENTIAL_FOUND: sk-test");
    expect(runState.calls).toHaveLength(1);
    const [task, startUrl, calledUserId] = runState.calls[0]!;
    expect(task).toBe(runBody().task);
    expect(startUrl).toBe(runBody().startUrl);
    expect(calledUserId).toBe(userId);
    const logs = logSpy.mock.calls.map(([input]) => input);
    expect(logs[0]).toMatchObject({
      message: "Browser agent started at app.example.com",
      metadata: { startHost: "app.example.com", taskLength: runBody().task.length },
    });
    expect(logs.at(-1)).toMatchObject({ message: "Browser agent finished", metadata: { startHost: "app.example.com" } });
    expect(JSON.stringify(logs)).not.toContain(runBody().task);
    expect(JSON.stringify(logs)).not.toContain(runBody().startUrl);
    expect(JSON.stringify(logs)).not.toContain("sk-test");
  });

  it("passes only credential placeholders to the agent and does not log credentials or extracted values", async () => {
    const body = credentialBody();
    const response = await request(app).post("/api/browser-agent/credential-fetch").set(auth()).send(body);

    expect(response.status).toBe(200);
    expect(response.text).toContain("credential_extracted");
    expect(response.text).toContain("sk-test");
    expect(runState.calls).toHaveLength(1);
    const [task, platformUrl, calledUserId, signal, options] = runState.calls[0]!;
    expect(task).toContain("{{LOGIN_EMAIL}}");
    expect(task).toContain("{{LOGIN_PASSWORD}}");
    expect(task).not.toContain(body.loginEmail);
    expect(task).not.toContain(body.loginPassword);
    expect(platformUrl).toBe(body.platformUrl);
    expect(calledUserId).toBe(userId);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(options).toEqual({
      secrets: {
        "{{LOGIN_EMAIL}}": body.loginEmail,
        "{{LOGIN_PASSWORD}}": body.loginPassword,
      },
    });
    const logs = logSpy.mock.calls.map(([input]) => input);
    expect(logs.every((log) => log.metadata?.platformHost === "app.example.com")).toBe(true);
    expect(logs.every((log) => Object.keys(log.metadata ?? {}).sort().join(",") === "platformHost,toolName")).toBe(true);
    expect(JSON.stringify(logs)).not.toContain(body.platformUrl);
    expect(JSON.stringify(logs)).not.toContain(body.loginEmail);
    expect(JSON.stringify(logs)).not.toContain(body.loginPassword);
    expect(JSON.stringify(logs)).not.toContain("sk-test");
  });
});

describe("browser agent saved-login helpers", () => {
  it("derives the registrable site for common and country-code domains", () => {
    expect(secretSite("https://app.example.com/login")).toBe("example.com");
    expect(secretSite("https://login.example.co.uk/login")).toBe("example.co.uk");
  });

  it("keeps shared-hosting tenants isolated using private public suffixes", () => {
    expect(secretSite("https://user-one.github.io/login")).toBe("user-one.github.io");
    expect(secretHostAllowed("user-two.github.io", "user-one.github.io")).toBe(false);
    expect(secretSite("https://shop-one.myshopify.com/admin")).toBe("shop-one.myshopify.com");
    expect(secretHostAllowed("shop-two.myshopify.com", "shop-one.myshopify.com")).toBe(false);
  });

  it("allows only the site and its subdomains", () => {
    expect(secretHostAllowed("accounts.example.com", "example.com")).toBe(true);
    expect(secretHostAllowed("evil-example.com", "example.com")).toBe(false);
    expect(secretHostAllowed("example.com.evil.test", "example.com")).toBe(false);
  });

  it("redacts every occurrence of saved values of at least three characters", () => {
    expect(redactSecrets(
      "owner@example.test then owner@example.test and saved-login-secret",
      { "{{LOGIN_EMAIL}}": "owner@example.test", "{{LOGIN_PASSWORD}}": "saved-login-secret", "{{SHORT}}": "ab" },
    )).toBe("{{LOGIN_EMAIL}} then {{LOGIN_EMAIL}} and {{LOGIN_PASSWORD}}");
  });

  it("fills placeholders only on the allowed site", () => {
    const secrets = { "{{LOGIN_EMAIL}}": "owner@example.test" };
    expect(fillSecretPlaceholders("Login {{LOGIN_EMAIL}}", secrets, "evil-example.com", "example.com"))
      .toEqual({ ok: false });
    expect(fillSecretPlaceholders("Login {{LOGIN_EMAIL}}", secrets, "accounts.example.com", "example.com"))
      .toEqual({ ok: true, value: "Login owner@example.test" });
    expect(fillSecretPlaceholders("literal text", secrets, "evil-example.com", "example.com"))
      .toEqual({ ok: true, value: "literal text" });
  });

  it("parses a balanced decision object when placeholders contain braces", () => {
    expect(extractJsonObject(
      'prose {"action":"type","selector":"#password","value":"{{LOGIN_PASSWORD}}","reason":"use saved login"} trailing',
    )).toEqual({
      action: "type",
      selector: "#password",
      value: "{{LOGIN_PASSWORD}}",
      reason: "use saved login",
    });
    expect(extractJsonObject('{"action":"type","value":"nested \\"{not json}\\" text"}')).toEqual({
      action: "type",
      value: 'nested "{not json}" text',
    });
  });
});
