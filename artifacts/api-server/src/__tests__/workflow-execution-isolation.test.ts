/** Workflow execution records are reachable at the intended API path and tenant-scoped. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq, inArray } from "drizzle-orm";
import app from "../app";
import { db, usersTable, businessesTable, executionWorkflows, workflowNodes, workflowRegistry } from "@workspace/db";

let victimId: number;
let attackerId: number;
let businessId: number;
const stamp = Date.now();
const workflowId = `wf-test-${stamp}`;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const users = await db.insert(usersTable).values([
    { email: `wf_victim_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `wf_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  victimId = users[0]!.id;
  attackerId = users[1]!.id;
  const [business] = await db.insert(businessesTable).values({ ownerId: victimId, name: "Workflow Victim Co", businessType: "saas" }).returning({ id: businessesTable.id });
  businessId = business!.id;
  await db.insert(executionWorkflows).values({ id: workflowId, businessId, userId: victimId, nodeCount: 1 });
  await db.insert(workflowNodes).values({ id: `wfn-test-${stamp}`, workflowId, businessId, nodeTitle: "secret node" });
  await db.insert(workflowRegistry).values({ id: `wfr-test-${stamp}`, businessId, latestWorkflowId: workflowId });
}, 120_000);

afterAll(async () => {
  await db.delete(workflowRegistry).where(eq(workflowRegistry.businessId, businessId));
  await db.delete(workflowNodes).where(eq(workflowNodes.workflowId, workflowId));
  await db.delete(executionWorkflows).where(eq(executionWorkflows.id, workflowId));
  await db.delete(businessesTable).where(eq(businessesTable.id, businessId));
  await db.delete(usersTable).where(inArray(usersTable.id, [victimId, attackerId]));
});

describe("workflow execution isolation", () => {
  it("rejects cross-tenant access and preserves owner access", async () => {
    for (const path of [
      `/api/workflow-execution/workflows/${workflowId}`,
      `/api/workflow-execution/workflows/${workflowId}/nodes`,
      `/api/workflow-execution/businesses/${businessId}/workflows`,
      `/api/workflow-execution/businesses/${businessId}/registry`,
    ]) {
      expect((await request(app).get(path).set(auth(attackerId))).status, path).toBe(404);
    }
    expect((await request(app).post(`/api/workflow-execution/build-workflow/${businessId}`).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).get(`/api/workflow-execution/workflows/${workflowId}`).set(auth(victimId))).status).toBe(200);
    expect((await request(app).get(`/api/workflow-execution/workflows/${workflowId}/nodes`).set(auth(victimId))).body.nodes).toHaveLength(1);
  });
});
