/** Digital operating sessions/channels are tenant-scoped and input-validated. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { inArray } from "drizzle-orm";
import app from "../app";
import { db, usersTable, digitalWorkspaces } from "@workspace/db";

let victimId: number;
let attackerId: number;
let victimWorkspaceId: number;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `dol_victim_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `dol_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  victimId = users[0]!.id;
  attackerId = users[1]!.id;
  const [workspace] = await db.insert(digitalWorkspaces).values({ userId: victimId, workspaceName: "Victim operating workspace", domain: "browser" }).returning({ id: digitalWorkspaces.id });
  victimWorkspaceId = workspace!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [victimId, attackerId]));
});

describe("digital operating layer tenant isolation", () => {
  it("rejects cross-tenant workspaces/sessions and invalid channel types", async () => {
    const stolenWorkspace = await request(app).post("/api/operating/session").set(auth(attackerId)).send({
      sessionType: "browser", authorityRef: "test", workspaceId: victimWorkspaceId,
    });
    expect(stolenWorkspace.status).toBe(404);

    const invalidType = await request(app).post("/api/operating/session").set(auth(attackerId)).send({
      sessionType: "browser'; DROP TABLE operating_registry; --", authorityRef: "test",
    });
    expect(invalidType.status).toBe(400);

    const victimSession = await request(app).post("/api/operating/session").set(auth(victimId)).send({
      sessionType: "browser", authorityRef: "test", workspaceId: victimWorkspaceId,
    });
    expect(victimSession.status).toBe(200);
    const sessionId = victimSession.body.session.id as number;

    const stolenChannel = await request(app).post("/api/operating/channel").set(auth(attackerId)).send({
      channelType: "browser", domain: "browser", sessionId,
    });
    expect(stolenChannel.status).toBe(404);

    const ownerChannel = await request(app).post("/api/operating/channel").set(auth(victimId)).send({
      channelType: "browser", domain: "browser", sessionId,
    });
    expect(ownerChannel.status).toBe(200);
  });
});
