import { Router, type IRouter } from "express";
import { serialize } from "../lib/serialize";
import { eq, and, desc, sql } from "drizzle-orm";
import { db, notificationsTable } from "@workspace/db";
import { requireAuthActive, requireAdmin } from "../lib/auth";
import { resolveBusinessContext } from "../lib/business-context";
import {
  ListNotificationsResponse,
  MarkNotificationReadResponse,
  CreateNotificationBody,
  MarkNotificationReadParams,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/notifications", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const conditions = [eq(notificationsTable.userId, userId)];
  if (req.query.unreadOnly === "true") conditions.push(eq(notificationsTable.read, false));
  const rawBusinessId = req.query["businessId"];
  if (rawBusinessId != null) {
    const businessId = Number(rawBusinessId);
    if (!Number.isInteger(businessId) || businessId <= 0) {
      res.status(400).json({ error: "businessId must be a positive integer" });
      return;
    }
    if (!(await resolveBusinessContext({ userId, businessId }))) {
      res.status(404).json({ error: "Business not found" });
      return;
    }
    conditions.push(sql`${notificationsTable.metadata}->>'businessId' = ${String(businessId)}`);
  }

  const rows = await db
    .select()
    .from(notificationsTable)
    .where(and(...conditions))
    .orderBy(desc(notificationsTable.createdAt));
  res.json(ListNotificationsResponse.parse(serialize(rows)));
});

router.post("/notifications", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (admin === null) return;

  const parsed = CreateNotificationBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [row] = await db.insert(notificationsTable).values(parsed.data).returning();
  res.status(201).json(ListNotificationsResponse.element.parse(serialize(row)));
});

router.patch("/notifications/:id/read", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const params = MarkNotificationReadParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const [existing] = await db
    .select()
    .from(notificationsTable)
    .where(eq(notificationsTable.id, params.data.id));
  if (!existing) {
    res.status(404).json({ error: "Notification not found" });
    return;
  }
  if (existing.userId !== userId) {
    res.status(403).json({ error: "Access denied" });
    return;
  }
  const [row] = await db
    .update(notificationsTable)
    .set({ read: true })
    .where(eq(notificationsTable.id, params.data.id))
    .returning();
  res.json(MarkNotificationReadResponse.parse(serialize(row)));
});

export default router;
