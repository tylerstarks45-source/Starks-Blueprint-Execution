import { Router } from "express";
import { requireAuthActive, requireAdmin } from "../lib/auth.js";
import { createCustomerProfile, listCustomerProfiles, searchCustomers } from "../lib/unified-customer-intelligence/identity-engine.js";
import { createOrganizationProfile, listOrganizations, createRelationship, listRelationships, buildRelationshipGraph } from "../lib/unified-customer-intelligence/relationship-engine.js";
import { initLifecycle, advanceLifecycle, getLifecycle, getLifecycleSummary } from "../lib/unified-customer-intelligence/lifecycle-engine.js";
import { createSegment, listSegments } from "../lib/unified-customer-intelligence/segmentation-engine.js";
import { createInteraction, listInteractions, computeEngagementScore, getEngagement } from "../lib/unified-customer-intelligence/engagement-engine.js";
import { analyzeDataQuality, listDuplicateFlags } from "../lib/unified-customer-intelligence/data-quality-engine.js";
import { buildUCIESummary, captureUCIESnapshot } from "../lib/unified-customer-intelligence/ucie-orchestrator.js";
import { userOwnsBusiness } from "../lib/tenant-access.js";
import { db } from "@workspace/db";
import { customerRegistry, customerSnapshots } from "@workspace/db/schema";
import { and, eq, sql } from "drizzle-orm";

const router = Router();

async function validOwnedBusinessId(userId: number, value: unknown): Promise<number | undefined | null> {
  if (value == null) return undefined;
  const businessId = Number(value);
  if (!Number.isInteger(businessId) || businessId <= 0) return null;
  return (await userOwnsBusiness(userId, businessId)) ? businessId : null;
}

async function ownsCustomer(userId: number, customerId: string): Promise<boolean> {
  const [row] = await db.select({ customerId: customerRegistry.customerId }).from(customerRegistry)
    .where(and(eq(customerRegistry.customerId, customerId), eq(customerRegistry.userId, userId))).limit(1);
  return !!row;
}


// ─── POST /customers/profiles ────────────────────────────────────────────────
router.post("/profiles", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const ownedBusinessId = await validOwnedBusinessId(Number(userId), req.body.businessId);
    if (ownedBusinessId === null) return res.status(404).json({ error: "Business not found" });
    const profile = await createCustomerProfile({ ...req.body, userId: Number(userId), businessId: ownedBusinessId });
    // Initialize lifecycle
    await initLifecycle(profile.customerId, Number(userId), ownedBusinessId);
    return res.status(201).json({ success: true, profile });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// ─── POST /customers/organizations ──────────────────────────────────────────
router.post("/organizations", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const ownedBusinessId = await validOwnedBusinessId(Number(userId), req.body.businessId);
    if (ownedBusinessId === null) return res.status(404).json({ error: "Business not found" });
    const org = await createOrganizationProfile({ ...req.body, userId: Number(userId), businessId: ownedBusinessId });
    return res.status(201).json({ success: true, org });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// ─── POST /customers/segments ────────────────────────────────────────────────
router.post("/segments", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const ownedBusinessId = await validOwnedBusinessId(Number(userId), req.body.businessId);
    if (ownedBusinessId === null) return res.status(404).json({ error: "Business not found" });
    const segment = await createSegment({ ...req.body, userId: Number(userId), businessId: ownedBusinessId });
    return res.status(201).json({ success: true, segment });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// ─── POST /customers/interactions ────────────────────────────────────────────
router.post("/interactions", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const ownedBusinessId = await validOwnedBusinessId(Number(userId), req.body.businessId);
    if (ownedBusinessId === null) return res.status(404).json({ error: "Business not found" });
    if (!req.body.customerId || !(await ownsCustomer(Number(userId), String(req.body.customerId)))) return res.status(404).json({ error: "Customer not found" });
    const interaction = await createInteraction({ ...req.body, userId: Number(userId), businessId: ownedBusinessId });
    // Recompute engagement after each interaction
    await computeEngagementScore(req.body.customerId, Number(userId), ownedBusinessId).catch(() => null);
    return res.status(201).json({ success: true, interaction });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// ─── GET /customers ──────────────────────────────────────────────────────────
router.get("/", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const limit  = Number(req.query.limit ?? 50);
    const offset = Number(req.query.offset ?? 0);
    const customers = await listCustomerProfiles(Number(userId), req.query.businessId ? Number(req.query.businessId) : undefined, limit, offset);
    return res.json({ success: true, customers, count: customers.length });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /customers/relationships ────────────────────────────────────────────
router.get("/relationships", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const customerId = String(req.query.customerId ?? "");
  if (!customerId) return res.status(400).json({ error: "customerId required" });
  try {
    if (!(await ownsCustomer(Number(userId), customerId))) return res.status(404).json({ error: "Customer not found" });
    const graph = await buildRelationshipGraph(customerId, Number(userId));
    return res.json({ success: true, ...graph });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /customers/lifecycle ────────────────────────────────────────────────
router.get("/lifecycle", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    if (req.query.customerId) {
      const customerId = String(req.query.customerId);
      if (!(await ownsCustomer(Number(userId), customerId))) return res.status(404).json({ error: "Customer not found" });
      const records = await getLifecycle(customerId);
      return res.json({ success: true, lifecycle: records[0] ?? null });
    }
    const summary = await getLifecycleSummary(Number(userId), req.query.businessId ? Number(req.query.businessId) : undefined);
    return res.json({ success: true, stageBreakdown: summary });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /customers/engagement ───────────────────────────────────────────────
router.get("/engagement", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const customerId = String(req.query.customerId ?? "");
  if (!customerId) return res.status(400).json({ error: "customerId required" });
  try {
    if (!(await ownsCustomer(Number(userId), customerId))) return res.status(404).json({ error: "Customer not found" });
    const records = await getEngagement(customerId);
    return res.json({ success: true, engagement: records[0] ?? null });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /customers/registry ─────────────────────────────────────────────────
router.get("/registry", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const summary = await buildUCIESummary(Number(userId));
    const recent  = await db.select().from(customerRegistry)
      .where(eq(customerRegistry.userId, Number(userId)))
      .orderBy(sql`created_at DESC`).limit(10);
    return res.json({ success: true, summary, recentCustomers: recent });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /customers/quality ──────────────────────────────────────────────────
router.get("/quality", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    if (req.query.customerId) {
      const customerId = String(req.query.customerId);
      if (!(await ownsCustomer(Number(userId), customerId))) return res.status(404).json({ error: "Customer not found" });
      const ownedBusinessId = await validOwnedBusinessId(Number(userId), req.query.businessId);
      if (ownedBusinessId === null) return res.status(404).json({ error: "Business not found" });
      const result = await analyzeDataQuality(
        customerId,
        Number(userId),
        ownedBusinessId,
      );
      return res.json({ success: true, quality: result });
    }
    const duplicates = await listDuplicateFlags(Number(userId));
    return res.json({ success: true, duplicates, count: duplicates.length });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /customers/search ───────────────────────────────────────────────────
router.get("/search", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const q = String(req.query.q ?? "");
  if (!q) return res.status(400).json({ error: "q required" });
  try {
    const results = await searchCustomers(Number(userId), q);
    return res.json({ success: true, results });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /customers/snapshots ────────────────────────────────────────────────
router.get("/snapshots", async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const snapshots = await db.select().from(customerSnapshots)
      .orderBy(sql`created_at DESC`).limit(20);
    return res.json({ success: true, snapshots });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /customers/organizations ────────────────────────────────────────────
router.get("/organizations", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const orgs = await listOrganizations(Number(userId), req.query.businessId ? Number(req.query.businessId) : undefined);
    return res.json({ success: true, orgs, count: orgs.length });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

export default router;
