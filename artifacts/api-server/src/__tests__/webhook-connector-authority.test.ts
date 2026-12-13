/** Inbound webhooks that trigger connector actions must use centralized credential scoping and ASH Control approval. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq } from "drizzle-orm";
import app from "../app";
import {
  db, usersTable, systemInstancesTable, webhookEndpointsTable, userCredentialsTable,
  ashControlSettingsTable, pendingApprovalsTable,
} from "@workspace/db";
import { encrypt } from "../lib/crypto";
import { SlackConnector } from "../lib/connectors/slack-connector";

let userId: number;
let systemId: number;
let endpointId: number;
const token = `wh_test_${Date.now()}`;

beforeAll(async () => {
  const stamp = Date.now();
  const [user] = await db.insert(usersTable).values({ email: `webhook_conn_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" }).returning({ id: usersTable.id });
  userId = user!.id;
  await db.insert(ashControlSettingsTable).values({ userId, level: "advisor" });
  const [system] = await db.insert(systemInstancesTable).values({ userId, name: "Webhook connector fixture" }).returning({ id: systemInstancesTable.id });
  systemId = system!.id;
  await db.insert(userCredentialsTable).values({
    userId,
    credentialKey: "SLACK_WEBHOOK_URL",
    encryptedValue: encrypt("https://hooks.slack.com/services/test/test/test"),
    status: "connected",
  });
  const [endpoint] = await db.insert(webhookEndpointsTable).values({
    systemInstanceId: systemId,
    token,
    name: "connector authority fixture",
    actionType: "connector_action",
    actionConfig: { connectorId: "slack", action: "postMessage", params: { text: "webhook test" } },
  }).returning({ id: webhookEndpointsTable.id });
  endpointId = endpoint!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(eq(usersTable.id, userId));
});

describe("webhook connector authority", () => {
  it("queues approval instead of bypassing ASH Control with the user's connector credential", async () => {
    const execute = vi.spyOn(SlackConnector.prototype, "execute").mockResolvedValue({ ok: true, data: { message: "fixture completed" } });
    try {
      const res = await request(app).post(`/api/webhooks/${token}`).send({ fixture: true });
      expect(res.status).toBe(202);

      let approvalCount = 0;
      for (let i = 0; i < 20 && approvalCount === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const approvals = await db.select().from(pendingApprovalsTable).where(eq(pendingApprovalsTable.userId, userId));
        approvalCount = approvals.filter((approval) => (approval.payload as Record<string, unknown>)["action"] === "run_connector_action").length;
      }
      expect(approvalCount).toBe(1);
      expect(execute).not.toHaveBeenCalled();
    } finally {
      execute.mockRestore();
    }
  });

  it("applies the live background approval policy to webhook tests by default", async () => {
    const stamp = Date.now();
    const [copilot] = await db.insert(usersTable).values({ email: `webhook_copilot_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" }).returning({ id: usersTable.id });
    const [system] = await db.insert(systemInstancesTable).values({ userId: copilot!.id, name: "Copilot webhook fixture" }).returning({ id: systemInstancesTable.id });
    await db.insert(userCredentialsTable).values({
      userId: copilot!.id,
      credentialKey: "SLACK_WEBHOOK_URL",
      encryptedValue: encrypt("https://hooks.slack.com/services/test/test/copilot"),
      status: "connected",
    });
    const [endpoint] = await db.insert(webhookEndpointsTable).values({
      systemInstanceId: system!.id,
      token: `wh_copilot_${stamp}`,
      name: "copilot connector fixture",
      actionType: "connector_action",
      actionConfig: { connectorId: "slack", action: "postMessage", params: { text: "copilot webhook test" } },
    }).returning({ id: webhookEndpointsTable.id });

    const execute = vi.spyOn(SlackConnector.prototype, "execute").mockResolvedValue({ ok: true, data: { message: "fixture completed" } });
    try {
      const auth = { Authorization: `Bearer ${jwt.sign({ sub: copilot!.id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` };
      const res = await request(app).post(`/api/system-instances/${system!.id}/webhooks/${endpoint!.id}/test`).set(auth).send({});
      expect(res.status).toBe(200);
      expect(res.body.message).toContain("approval");
      expect(execute).not.toHaveBeenCalled();
      const approvals = await db.select().from(pendingApprovalsTable).where(eq(pendingApprovalsTable.userId, copilot!.id));
      expect(approvals.filter((approval) => (approval.payload as Record<string, unknown>)["action"] === "run_connector_action")).toHaveLength(1);
    } finally {
      execute.mockRestore();
      await db.delete(usersTable).where(eq(usersTable.id, copilot!.id));
    }
  });
});
