/** Phase 4 provider contracts: typed input/output validation, directory readiness, evidence,
 * rate-limit guardrails, retry policy and ambiguous write outcomes. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import request from "supertest";
import jwt from "jsonwebtoken";
import { and, desc, eq, inArray } from "drizzle-orm";
import app from "../app";
import { db, capabilityProviders, providerEvents, providerHealth, systemInstancesTable, userCredentialsTable, usersTable, businessesTable } from "@workspace/db";
import { listConnectors } from "../lib/connectors/registry";
import { TwitterConnector } from "../lib/connectors/twitter-connector";
import { ShopifyConnector } from "../lib/connectors/shopify-connector";
import {
  contractDirectory,
  getProviderOperationContract,
  listProviderOperationContracts,
  validateOperationInput,
  validateOperationOutput,
} from "../lib/provider-gateway/contracts";
import {
  executeConnectorContract,
  executeContractOperation,
  resetProviderGatewayRateLimits,
} from "../lib/provider-gateway/execution";
import { connectorScope, runConnectorAction } from "../lib/connector-actions";
import { resetProviderDirectorySyncForTests } from "../lib/provider-gateway/directory";
import { encrypt } from "../lib/crypto";

let userId: number;
let otherUserId: number;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const rows = await db.insert(usersTable).values([
    { email: `provider_gateway_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `provider_gateway_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  userId = rows[0]!.id;
  otherUserId = rows[1]!.id;
}, 120_000);

beforeEach(() => resetProviderGatewayRateLimits());

afterAll(async () => {
  await db.delete(providerEvents).where(inArray(providerEvents.userId, [userId, otherUserId]));
  await db.delete(providerHealth).where(inArray(providerHealth.userId, [userId, otherUserId]));
  await db.delete(usersTable).where(inArray(usersTable.id, [userId, otherUserId]));
});

describe("provider contract directory", () => {
  it("resolves every advertised connector action to a versioned typed contract", () => {
    const contracts = listProviderOperationContracts();
    const advertised = listConnectors().flatMap((connector) => connector.actions.map((action) => `${connector.id}:${action}`));
    expect(contracts).toHaveLength(advertised.length);
    for (const key of advertised) {
      const [connectorId, action] = key.split(":") as [string, string];
      expect(getProviderOperationContract(connectorId, action), key).toMatchObject({
        version: expect.stringMatching(/^\d{4}\.\d{2}\.\d{2}$/),
        authority: expect.stringMatching(/^(read|build|publish|email_customers|spend|delete|connect_service|legal|unsupported)$/),
        input: { additionalProperties: ["webhook", "zapier"].includes(connectorId) && action.toLowerCase().includes("trigger") },
        output: { requiresDataOnSuccess: true, secretsForbidden: true },
        rateLimit: { source: "platform_guardrail", retryWriteActions: false },
      });
    }
    expect(contractDirectory().operationCount).toBe(advertised.length);
    expect(getProviderOperationContract("twitter", "schedulePost")?.authority).toBe("publish");
    expect(getProviderOperationContract("shopify", "createProduct")?.authority).toBe("publish");
  });

  it("declares exactly the connector implementation input keys", () => {
    for (const connector of listConnectors()) {
      const file = path.resolve(__dirname, `../lib/connectors/${connector.id.replace(/_/g, "-")}-connector.ts`);
      const source = readFileSync(file, "utf8");
      const used = new Set([...source.matchAll(/params\["([^"]+)"\]/g)].map((match) => match[1]));
      for (const serverInjected of connector.id === "openrouter" ? ["userId", "systemInstanceId", "businessId"] : []) used.delete(serverInjected);
      const contractKeys = new Set((listProviderOperationContracts().find((operation) => operation.connectorId === connector.id)?.input.properties && Object.keys(listProviderOperationContracts().find((operation) => operation.connectorId === connector.id)!.input.properties)) ?? []);
      for (const payloadKey of ["webhook", "zapier"].includes(connector.id) ? ["payload"] : []) contractKeys.delete(payloadKey);
      expect([...used].filter((key) => !contractKeys.has(key)), `${connector.id} uses undeclared keys`).toEqual([]);
      expect([...contractKeys].filter((key) => !used.has(key)), `${connector.id} declares unused keys`).toEqual([]);
    }
  });

  it("accepts supported defaults, alternative field names, and full launch-sized content", () => {
    const openrouterContract = getProviderOperationContract("openrouter", "generateText")!;
    expect(validateOperationInput(openrouterContract, { messages: [{ role: "user", content: "hello" }] })).toMatchObject({ ok: true });
    expect(validateOperationInput(openrouterContract, { prompt: "hello", temperature: 0.7 })).toMatchObject({ ok: true });
    expect(validateOperationInput(openrouterContract, {}).ok).toBe(false);
    expect(validateOperationInput(openrouterContract, { messages: [] }).ok).toBe(false);
    expect(validateOperationInput(getProviderOperationContract("notion", "createPage")!, { databaseId: "db_1" })).toMatchObject({ ok: true });
    expect(validateOperationInput(getProviderOperationContract("linkedin", "createPost")!, { content: "launch update" })).toMatchObject({ ok: true });
    expect(validateOperationInput(getProviderOperationContract("google_sheets", "appendRow")!, { spreadsheetId: undefined, values: [["qualified lead"]] })).toMatchObject({ ok: true });
    expect(validateOperationOutput({ ok: true, data: { id: undefined, message: "created" } })).toMatchObject({ ok: true });
    expect(validateOperationInput(getProviderOperationContract("cloudflare", "deploySite")!, {})).toMatchObject({ ok: true });
    expect(validateOperationInput(getProviderOperationContract("wordpress", "createPage")!, { title: "Long page", content: "x".repeat(70_000) })).toMatchObject({ ok: true });
    expect(validateOperationInput(getProviderOperationContract("gmail", "sendEmail")!, { to: "customer@example.com", subject: "Hello" }).ok).toBe(false);
    expect(validateOperationInput(getProviderOperationContract("twitter", "postTweet")!, { text: "x".repeat(281) }).ok).toBe(false);
    expect(validateOperationInput(getProviderOperationContract("twitter", "schedulePost")!, { text: "launch" }).ok).toBe(false);
    expect(validateOperationInput(getProviderOperationContract("tiktok", "createPost")!, { mediaUrl: "https://cdn.example.com/video.mp4" })).toMatchObject({ ok: true });
    const webhookPayload = Object.fromEntries(Array.from({ length: 150 }, (_, index) => [`field${index}`, index]));
    expect(validateOperationInput(getProviderOperationContract("webhook", "trigger")!, webhookPayload)).toMatchObject({ ok: true });
    expect(validateOperationInput(getProviderOperationContract("shopify", "createProduct")!, { title: "Draft" })).toMatchObject({ ok: true });
    expect(validateOperationInput(getProviderOperationContract("shopify", "createProduct")!, { title: "Premature", status: "active" }).ok).toBe(false);
    expect(validateOperationInput(getProviderOperationContract("shopify", "createProduct")!, { title: "Priced", status: "active", price: 9.99 })).toMatchObject({ ok: true });
  });

  it("rejects zero-priced active Shopify products before a provider request", async () => {
    const connector = new ShopifyConnector({ SHOPIFY_SHOP_DOMAIN: "store.myshopify.com", SHOPIFY_ACCESS_TOKEN: "token" });
    await expect(connector.execute("createProduct", { title: "Premature product", status: "active" })).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("explicit positive price"),
    });
  });

  it("serves user-scoped readiness without using another tenant's health state", async () => {
    await db.insert(providerHealth).values({
      healthId: `foreign-health-${Date.now()}`,
      providerId: "connector:twitter",
      userId: otherUserId,
      healthStatus: "unavailable",
      authState: "revoked",
    });
    const legacyProviderId = `external-slug-${userId}`;
    await db.insert(capabilityProviders).values({ providerId: legacyProviderId, name: "Legacy Slack registration", slug: legacyProviderId });
    resetProviderDirectorySyncForTests();
    let response;
    try {
      response = await request(app).get("/api/capabilities/provider-directory").set(auth(userId));
    } finally {
      await db.delete(capabilityProviders).where(eq(capabilityProviders.providerId, legacyProviderId));
    }
    expect(response!.status).toBe(200);
    expect(response.body.operationCount).toBeGreaterThan(80);
    const twitter = response.body.providers.find((provider: { id: string }) => provider.id === "twitter");
    expect(twitter).toBeTruthy();
    const post = twitter.operations.find((operation: { action: string }) => operation.action === "postTweet");
    expect(post).toMatchObject({
      version: expect.any(String),
      costProfile: expect.objectContaining({ model: expect.any(String) }),
      rateLimit: expect.objectContaining({ source: "platform_guardrail" }),
      readiness: expect.objectContaining({ credentialState: "missing", healthState: "unknown", readiness: "connect" }),
    });
    const stripeCheckout = response.body.providers.find((provider: { id: string }) => provider.id === "stripe")
      .operations.find((operation: { action: string }) => operation.action === "createCheckout");
    expect(stripeCheckout.costProfile).toMatchObject({ model: "financial_transaction", amountKnownBeforeExecution: false });
  });
  it("does not queue connection tests for another tenant's system", async () => {
    const [foreignSystem] = await db.insert(systemInstancesTable).values({ userId: otherUserId, name: "Foreign connection test target" }).returning();
    const res = await request(app).post("/api/connectors/twitter/test").set(auth(userId)).send({ systemInstanceId: foreignSystem!.id, async: true });
    expect(res.status).toBe(404);
    expect(res.body.queued).toBeUndefined();
  });

  it("marks paused business operations as non-executable", async () => {
    await db.insert(userCredentialsTable).values({ userId, credentialKey: "SLACK_WEBHOOK_URL", encryptedValue: encrypt("https://hooks.slack.com/services/fixture"), status: "connected" });
    const [business] = await db.insert(businessesTable).values({ ownerId: userId, name: "Paused provider scope", businessType: "ecommerce", status: "paused" }).returning({ id: businessesTable.id });
    const res = await request(app).get("/api/capabilities/provider-directory").set(auth(userId)).query({ businessId: business!.id });
    expect(res.status).toBe(200);
    const readiness = res.body.providers.find((provider: { id: string }) => provider.id === "slack")
      .operations.find((operation: { action: string }) => operation.action === "postMessage").readiness;
    expect(readiness).toMatchObject({ credentialState: "configured", executable: false, readiness: "paused" });
    expect(res.body.scope).toMatchObject({ businessId: business!.id, businessActive: false });
  });

  it("records health only for authoritative saved connection tests", async () => {
    const [system] = await db.insert(systemInstancesTable).values({ userId, name: "Connection health fixture" }).returning();
    await db.insert(userCredentialsTable).values({
      userId,
      systemInstanceId: system!.id,
      credentialKey: "TWITTER_BEARER_TOKEN",
      encryptedValue: encrypt("saved-authoritative-token"),
      status: "connected",
    });
    const spy = vi.spyOn(TwitterConnector.prototype, "testConnection").mockImplementation(async function (this: TwitterConnector) {
      const creds = (this as unknown as { creds: Record<string, string> }).creds;
      return { ok: creds["TWITTER_BEARER_TOKEN"] === "saved-authoritative-token", latencyMs: 1, message: "fixture checked" };
    });
    try {
      const beforeRows = await db.select().from(providerHealth).where(eq(providerHealth.userId, userId));
      const adhoc = await request(app).post("/api/connectors/twitter/test").set(auth(userId)).send({ systemInstanceId: system!.id, credentials: { TWITTER_BEARER_TOKEN: "unsaved-candidate" } });
      expect(adhoc.status).toBe(200);
      expect(adhoc.body.ok).toBe(false);
      const afterAdhoc = await db.select().from(providerHealth).where(eq(providerHealth.userId, userId));
      expect(afterAdhoc.length).toBe(beforeRows.length);

      const saved = await request(app).post("/api/connectors/twitter/test").set(auth(userId)).send({ systemInstanceId: system!.id });
      expect(saved.status).toBe(200);
      expect(saved.body.ok).toBe(true);
      const afterSaved = await db.select().from(providerHealth).where(eq(providerHealth.userId, userId));
      expect(afterSaved.length).toBe(beforeRows.length + 1);
    } finally {
      spy.mockRestore();
    }
  });

  it("uses system-scoped credentials only when that scope is requested", async () => {
    const [system] = await db.insert(systemInstancesTable).values({ userId, name: "Provider directory scope fixture" }).returning();
    await db.insert(userCredentialsTable).values({
      userId,
      systemInstanceId: system!.id,
      credentialKey: "TWITTER_BEARER_TOKEN",
      encryptedValue: encrypt("scoped-token"),
      status: "connected",
    });

    const account = await request(app).get("/api/capabilities/provider-directory").set(auth(userId));
    const scoped = await request(app).get("/api/capabilities/provider-directory").set(auth(userId)).query({ systemInstanceId: system!.id });
    const foreign = await request(app).get("/api/capabilities/provider-directory").set(auth(otherUserId)).query({ systemInstanceId: system!.id });
    expect(account.status).toBe(200);
    expect(scoped.status).toBe(200);
    expect(foreign.status).toBe(404);
    const readinessFor = (body: any) => body.providers.find((provider: { id: string }) => provider.id === "twitter")
      .operations.find((operation: { action: string }) => operation.action === "postTweet").readiness;
    expect(readinessFor(account.body).credentialState).toBe("missing");
    expect(readinessFor(scoped.body)).toMatchObject({ credentialState: "configured" });
    expect(scoped.body.scope).toMatchObject({ systemInstanceId: system!.id });

    await db.insert(providerHealth).values({
      healthId: `other-system-health-${system!.id}`,
      providerId: "connector:twitter",
      userId,
      healthStatus: "unavailable",
      metadata: { scope: { businessId: null, systemInstanceId: system!.id + 10_000, workspaceId: null } },
    });
    const notAffected = await request(app).get("/api/capabilities/provider-directory").set(auth(userId)).query({ systemInstanceId: system!.id });
    expect(readinessFor(notAffected.body).healthState).toBe("unknown");
    await db.insert(providerHealth).values({
      healthId: `matching-system-health-${system!.id}`,
      providerId: "connector:twitter",
      userId,
      healthStatus: "unavailable",
      metadata: { scope: { businessId: null, systemInstanceId: system!.id, workspaceId: null } },
    });
    const affected = await request(app).get("/api/capabilities/provider-directory").set(auth(userId)).query({ systemInstanceId: system!.id });
    expect(readinessFor(affected.body)).toMatchObject({ healthState: "unavailable", readiness: "degraded" });

    await db.insert(userCredentialsTable).values({ userId, credentialKey: "TWITTER_BEARER_TOKEN", encryptedValue: encrypt("account-level-token"), status: "connected" });
    const accountWithSharedCredential = await request(app).get("/api/capabilities/provider-directory").set(auth(userId));
    expect(readinessFor(accountWithSharedCredential.body)).toMatchObject({ credentialState: "configured", healthState: "unknown" });
  });
});

describe("contract execution gateway", () => {
  it("rejects invalid typed input before credentials, approval or provider execution", async () => {
    const execute = vi.spyOn(TwitterConnector.prototype, "execute");
    const scope = (await connectorScope(userId, null))!;
    const result = await runConnectorAction(scope, "twitter", "postTweet", { text: 42, unexpected: true });
    expect(result).toMatchObject({ ok: false, contractViolation: true });
    expect(result.error).toContain("unexpected is not declared");
    expect(result.error).toContain("text must be a string");
    expect(execute).not.toHaveBeenCalled();
    execute.mockRestore();
  });

  it("retries transient read failures and validates the successful output", async () => {
    const contract = getProviderOperationContract("stripe", "listPayments")!;
    const scope = (await connectorScope(userId, null))!;
    const execute = vi.fn()
      .mockResolvedValueOnce({ ok: false, error: "request timeout" })
      .mockResolvedValueOnce({ ok: true, data: { count: 0, payments: [] } });
    const result = await executeContractOperation(scope, contract, execute, {});
    expect(result).toMatchObject({ ok: true, attempts: 2, contractVersion: contract.version });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("does not retry a write whose network failure leaves provider state ambiguous", async () => {
    const contract = getProviderOperationContract("twitter", "postTweet")!;
    const scope = (await connectorScope(userId, null))!;
    const execute = vi.fn().mockResolvedValue({ ok: false, error: "socket timeout after request" });
    const result = await executeContractOperation(scope, contract, execute, { text: "launch update" });
    expect(result).toMatchObject({ ok: false, attempts: 1, failureClass: "ambiguous", ambiguous: true });
    expect(result.error).toContain("could not confirm");
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("classifies revoked provider credentials without retrying and records auth health", async () => {
    const contract = getProviderOperationContract("stripe", "listPayments")!;
    const scope = (await connectorScope(userId, null))!;
    const execute = vi.fn().mockResolvedValue({ ok: false, error: "HTTP 401 unauthorized: API key revoked" });
    const result = await executeContractOperation(scope, contract, execute, {});
    expect(result).toMatchObject({ ok: false, attempts: 1, failureClass: "auth_invalid" });
    expect(execute).toHaveBeenCalledTimes(1);
    const [health] = await db.select().from(providerHealth)
      .where(and(eq(providerHealth.userId, userId), eq(providerHealth.providerId, "connector:stripe")))
      .orderBy(desc(providerHealth.checkedAt))
      .limit(1);
    expect(health).toMatchObject({ authState: "revoked", healthStatus: "unavailable" });
    expect(health?.metadata).toMatchObject({ operationId: contract.operationId, contractVersion: contract.version, scope: { businessId: null, systemInstanceId: null, workspaceId: null } });
  });

  it("fails unsupported advertised actions before provider execution", async () => {
    const scope = (await connectorScope(userId, null))!;
    const execute = vi.fn().mockResolvedValue({ ok: true, data: { message: "must not run" } });
    const result = await executeConnectorContract(scope, { id: "email", displayName: "Email (Resend)", execute }, "sendTemplate", { to: "owner@example.com" });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("cannot be executed automatically");
    expect(execute).not.toHaveBeenCalled();

    const beforeEvents = await db.select().from(providerEvents).where(eq(providerEvents.userId, userId));
    const governed = await runConnectorAction(scope, "email", "sendTemplate", { to: "owner@example.com" });
    expect(governed.ok).toBe(false);
    const afterEvents = await db.select().from(providerEvents).where(eq(providerEvents.userId, userId));
    expect(afterEvents.length).toBe(beforeEvents.length + 1);
    expect(afterEvents.some((event) => JSON.stringify(event.payload).includes("rejected_before_provider_call") && JSON.stringify(event.payload).includes("email.sendTemplate"))).toBe(true);
  });

  it("server-scopes OpenRouter credit ownership instead of trusting caller input", async () => {
    const scope = (await connectorScope(userId, null))!;
    const execute = vi.fn().mockResolvedValue({ ok: true, data: { content: "ok" } });
    const rejected = await executeConnectorContract(scope, { id: "openrouter", displayName: "OpenRouter", execute }, "generateText", { prompt: "hello", userId: otherUserId });
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toContain("userId is not declared");
    expect(execute).not.toHaveBeenCalled();

    const result = await executeConnectorContract(scope, { id: "openrouter", displayName: "OpenRouter", execute }, "generateText", { prompt: "hello" });
    expect(result.ok).toBe(true);
    expect(execute).toHaveBeenCalledWith("generateText", expect.objectContaining({ userId }));
  });

  it("treats successful output without data as ambiguous instead of evidence", async () => {
    const contract = getProviderOperationContract("twitter", "postTweet")!;
    const scope = (await connectorScope(userId, null))!;
    const execute = vi.fn().mockResolvedValue({ ok: true });
    const result = await executeContractOperation(scope, contract, execute, { text: "launch update" });
    expect(result).toMatchObject({ ok: false, attempts: 1, failureClass: "ambiguous", ambiguous: true });
    expect(result.error).toContain("returned no data");
  });

  it("classifies provider throttling and does not retry write actions", async () => {
    const contract = getProviderOperationContract("twitter", "postTweet")!;
    const scope = (await connectorScope(userId, null))!;
    const execute = vi.fn().mockResolvedValue({ ok: false, error: "HTTP 429 rate limit exceeded" });
    const result = await executeContractOperation(scope, contract, execute, { text: "launch update" });
    expect(result).toMatchObject({ ok: false, attempts: 1, failureClass: "rate_limited", retryAfterMs: 60_000 });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("enforces the platform fixed-window guardrail before provider calls", async () => {
    const contract = getProviderOperationContract("twitter", "postTweet")!;
    const scope = (await connectorScope(userId, null))!;
    const execute = vi.fn().mockResolvedValue({ ok: true, data: { message: "posted" } });
    for (let index = 0; index < contract.rateLimit.limit; index++) {
      const result = await executeContractOperation(scope, contract, execute, { text: `post ${index}` });
      expect(result.ok).toBe(true);
    }
    const limited = await executeContractOperation(scope, contract, execute, { text: "one too many" });
    expect(limited).toMatchObject({ ok: false, attempts: 0, failureClass: "rate_limited" });
    const differentBusinessScope = await executeContractOperation({ ...scope, businessId: 999, workspaceId: 999 }, contract, execute, { text: "scope bypass attempt" });
    expect(differentBusinessScope).toMatchObject({ ok: false, attempts: 0, failureClass: "rate_limited" });
    expect(execute).toHaveBeenCalledTimes(contract.rateLimit.limit);
  }, 20_000);

  it("redacts credential-shaped provider errors from health and event evidence", async () => {
    const contract = getProviderOperationContract("twitter", "postTweet")!;
    const scope = (await connectorScope(userId, null))!;
    const credentialLike = "Bearer abcdef123456789SECRET";
    await executeContractOperation(scope, contract, vi.fn().mockResolvedValue({ ok: false, error: `provider rejected ${credentialLike}` }), { text: "post" });
    const [event] = await db.select().from(providerEvents).where(eq(providerEvents.userId, userId)).orderBy(desc(providerEvents.createdAt)).limit(1);
    const [health] = await db.select().from(providerHealth).where(eq(providerHealth.userId, userId)).orderBy(desc(providerHealth.checkedAt)).limit(1);
    expect(JSON.stringify(event?.payload)).not.toContain("abcdef123456789SECRET");
    expect(JSON.stringify(event?.payload)).toContain("[redacted]");
    expect(JSON.stringify(health?.issues)).not.toContain("abcdef123456789SECRET");
  });

  it("records execution evidence without parameter or credential values", async () => {
    const contract = getProviderOperationContract("twitter", "postTweet")!;
    const scope = (await connectorScope(userId, null))!;
    const secretLikeMessage = "private-launch-copy-not-in-evidence";
    await executeContractOperation(scope, contract, vi.fn().mockResolvedValue({ ok: true, data: { message: "posted" } }), { text: secretLikeMessage });
    const [event] = await db.select().from(providerEvents)
      .where(and(eq(providerEvents.userId, userId), eq(providerEvents.eventType, "operation_execution")))
      .orderBy(desc(providerEvents.createdAt))
      .limit(1);
    expect(event).toBeTruthy();
    const payload = JSON.stringify(event!.payload);
    expect(payload).toContain(contract.operationId);
    expect(payload).toContain(contract.version);
    expect(payload).not.toContain(secretLikeMessage);
    expect(payload).not.toContain("apiKey");
  });
});
