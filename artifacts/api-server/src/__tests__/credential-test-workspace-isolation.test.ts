/** Credential tests must assemble sibling OAuth credentials only from the tested credential's client workspace. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq } from "drizzle-orm";
import app from "../app";
import { db, usersTable, clientWorkspacesTable, userCredentialsTable } from "@workspace/db";
import { encrypt } from "../lib/crypto";
import { GmailConnector } from "../lib/connectors/gmail-connector";

let userId: number;
let workspaceAId: number;
let workspaceBId: number;
let targetCredentialId: number;
const auth = () => ({ Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const [user] = await db.insert(usersTable).values({ email: `cred_ws_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" }).returning({ id: usersTable.id });
  userId = user!.id;
  const workspaces = await db.insert(clientWorkspacesTable).values([
    { agencyUserId: userId, name: "Workspace A", portalToken: `cred-a-${stamp}` },
    { agencyUserId: userId, name: "Workspace B", portalToken: `cred-b-${stamp}` },
  ]).returning({ id: clientWorkspacesTable.id });
  workspaceAId = workspaces[0]!.id;
  workspaceBId = workspaces[1]!.id;

  const rows = [];
  for (const [workspaceId, suffix] of [[workspaceAId, "a"], [workspaceBId, "b"]] as const) {
    for (const [key, value] of [
      ["GMAIL_REFRESH_TOKEN", `refresh-${suffix}`],
      ["GMAIL_CLIENT_ID", `client-${suffix}`],
      ["GMAIL_CLIENT_SECRET", `secret-${suffix}`],
    ] as const) {
      const [cred] = await db.insert(userCredentialsTable).values({
        userId, credentialKey: key, encryptedValue: encrypt(value), status: "connected", clientWorkspaceId: workspaceId,
      }).returning({ id: userCredentialsTable.id });
      if (workspaceId === workspaceAId && key === "GMAIL_REFRESH_TOKEN") targetCredentialId = cred!.id;
      rows.push(cred!.id);
    }
  }
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(eq(usersTable.id, userId));
});

describe("credential test workspace isolation", () => {
  it("does not mix sibling OAuth credentials across client workspaces", async () => {
    let seen: Record<string, string> | null = null;
    const spy = vi.spyOn(GmailConnector.prototype, "testConnection").mockImplementation(async function (this: any) {
      seen = { ...this.creds };
      return { ok: true, latencyMs: 0, message: "mock connected" };
    });
    try {
      const res = await request(app).post(`/api/user-credentials/${targetCredentialId}/test`).set(auth());
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(seen).toMatchObject({
        GMAIL_REFRESH_TOKEN: "refresh-a",
        GMAIL_CLIENT_ID: "client-a",
        GMAIL_CLIENT_SECRET: "secret-a",
      });
    } finally {
      spy.mockRestore();
    }
  });
});
