/** The unified knowledge graph contains cross-tenant business intelligence and is admin-only. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq, inArray } from "drizzle-orm";
import app from "../app";
import { db, usersTable, knowledgeGraphNodes } from "@workspace/db";

let attackerId: number;
let nodeId: number;
const secretLabel = `victim-private-business-${Date.now()}`;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const [user] = await db.insert(usersTable).values({ email: `kg_user_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" }).returning({ id: usersTable.id });
  attackerId = user!.id;
  const [node] = await db.insert(knowledgeGraphNodes).values({
    nodeType: "entity_node", domain: "business", externalRefType: "business", externalRefId: "999999",
    identityHash: `hash-${stamp}`, label: secretLabel, description: "private tenant business intelligence",
  }).returning({ id: knowledgeGraphNodes.id });
  nodeId = node!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(knowledgeGraphNodes).where(eq(knowledgeGraphNodes.id, nodeId));
  await db.delete(usersTable).where(inArray(usersTable.id, [attackerId]));
});

describe("knowledge graph authorization", () => {
  it("does not let a normal tenant query cross-tenant graph nodes", async () => {
    const res = await request(app).post("/api/graph/query").set(auth(attackerId)).send({ label: "victim-private-business" });
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).not.toContain(secretLabel);
  });
});
