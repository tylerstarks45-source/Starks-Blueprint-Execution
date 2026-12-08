/** Phase 4 provider contracts: typed input/output validation, directory readiness, evidence,
 * rate-limit guardrails, retry policy and ambiguous write outcomes. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { and, desc, eq, inArray } from "drizzle-orm";
import app from "../app";
import { db, providerEvents, providerHealth, usersTable } from "@workspace/db";
import { listConnectors } from "../lib/connectors/registry";
import { TwitterConnector } from "../lib/connectors/twitter-connector";
import {
  contractDirectory,
  getProviderOperationContract,
  listProviderOperationContracts,
} from "../lib/provider-gateway/contracts";
import {
  executeContractOperation,
  resetProviderGatewayRateLimits,
} from "../lib/provider-gateway/execution";
import { connectorScope, runConnectorAction } from "../lib/connector-actions";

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
        authority: expect.stringMatching(/^(read|connector_action|unsupported)$/),
        input: { additionalProperties: ["webhook", "zapier"].includes(connectorId) && action.toLowerCase().includes("trigger") },
        output: { requiresDataOnSuccess: true, secretsForbidden: true },
        rateLimit: { source: "platform_guardrail", retryWriteActions: false },
      });
    }
    expect(contractDirectory().operationCount).toBe(advertised.length);
  });

  it("serves user-scoped readiness without using another tenant's health state", async () => {
    await db.insert(providerHealth).values({
      healthId: `foreign-health-${Date.now()}`,
      providerId: "connector:twitter",
      userId: otherUserId,
      healthStatus: "unavailable",
      authState: "revoked",
    });
    const response = await request(app).get("/api/capabilities/provider-directory").set(auth(userId));
    expect(response.status).toBe(200);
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
    expect(execute).toHaveBeenCalledTimes(contract.rateLimit.limit);
  }, 20_000);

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
