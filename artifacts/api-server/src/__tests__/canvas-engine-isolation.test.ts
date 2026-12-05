/** Universal Canvas Engine records are authenticated and tenant-scoped. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq, inArray } from "drizzle-orm";
import app from "../app";
import { db, usersTable, canvasRegistry, canvasLayers } from "@workspace/db";

let victimId: number;
let attackerId: number;
let canvasId: string;
let systemCanvasId: string;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  canvasId = `canvas-victim-${stamp}`;
  systemCanvasId = `canvas-system-${stamp}`;
  const users = await db.insert(usersTable).values([
    { email: `canvas_victim_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `canvas_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  victimId = users[0]!.id;
  attackerId = users[1]!.id;
  await db.insert(canvasRegistry).values([
    { canvasId, title: "Victim private canvas", ownerType: "user", ownerId: String(victimId), isPublic: false },
    { canvasId: systemCanvasId, title: "Platform system canvas", ownerType: "system", isPublic: false },
  ]);
  await db.insert(canvasLayers).values({ canvasId, layerKey: "secret-layer", title: "victim secret layer" });
}, 120_000);

afterAll(async () => {
  await db.delete(canvasLayers).where(eq(canvasLayers.canvasId, canvasId));
  await db.delete(canvasRegistry).where(inArray(canvasRegistry.canvasId, [canvasId, systemCanvasId]));
  await db.delete(usersTable).where(inArray(usersTable.id, [victimId, attackerId]));
});

describe("universal canvas tenant isolation", () => {
  it("requires auth for global data and hides private canvases from other tenants", async () => {
    expect((await request(app).get("/api/canvas/registry")).status).toBe(401);

    const attackerLayers = await request(app).get("/api/canvas/layers").query({ canvasId }).set(auth(attackerId));
    expect(attackerLayers.status).toBe(404);

    const attackerSession = await request(app).post("/api/canvas/session").set(auth(attackerId)).send({ canvasId });
    expect(attackerSession.status).toBe(404);

    const systemWrite = await request(app).post("/api/canvas/session").set(auth(attackerId)).send({ canvasId: systemCanvasId });
    expect(systemWrite.status).toBe(404);

    const victimLayers = await request(app).get("/api/canvas/layers").query({ canvasId }).set(auth(victimId));
    expect(victimLayers.status).toBe(200);
    expect(JSON.stringify(victimLayers.body)).toContain("victim secret layer");
  });
});
