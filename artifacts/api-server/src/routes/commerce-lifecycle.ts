import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import {
  COMMERCE_EVENT_TYPES,
  COMMERCE_FULFILLMENT_STATUSES,
  COMMERCE_ITEM_TYPES,
  activateCommerceLicense,
  cancelCommerceCheckout,
  completeCheckoutSession,
  createCommerceReturn,
  createCommerceSupplier,
  createCommerceVariant,
  createCheckoutSession,
  deliverCommerceDigital,
  getCommerceCustomerAccess,
  getCommerceInventory,
  getCommerceOrderDetail,
  ingestCommerceEvent,
  recordCommerceUsage,
  syncCommerceSupplier,
  updateCommerceProductStatus,
} from "../lib/commerce-lifecycle";

const router: IRouter = Router();

const currencySchema = z.string().trim().regex(/^[A-Za-z]{3}$/, "currency must be a three-letter ISO code");
const dateSchema = z.coerce.date();
const attributionSchema = z.object({
  streamId: z.string().trim().min(1).max(120).optional(),
  channel: z.string().trim().min(1).max(120).optional(),
  campaign: z.string().trim().min(1).max(160).optional(),
  source: z.string().trim().min(1).max(160).optional(),
}).strict();

const variantSchema = z.object({
  businessId: z.number().int().positive(),
  productId: z.string().trim().min(1).max(160),
  title: z.string().trim().min(1).max(240),
  sku: z.string().trim().min(1).max(160).optional(),
  price: z.number().positive().max(100_000_000),
  currency: currencySchema.optional(),
  attributes: z.record(z.string(), z.unknown()).default({}),
  inventoryQty: z.number().int().min(0).optional(),
});

const productStatusSchema = z.object({
  businessId: z.number().int().positive(),
  status: z.enum(["draft", "active", "paused", "archived", "out_of_stock"]),
});

const supplierSchema = z.object({
  businessId: z.number().int().positive(),
  name: z.string().trim().min(2).max(160),
  stockItems: z.array(z.object({
    supplierSku: z.string().trim().min(1).max(160),
    productId: z.string().trim().min(1).max(160),
    variantId: z.string().trim().min(1).max(160).nullish(),
    quantity: z.number().int().min(0).max(1_000_000),
    costCents: z.number().int().min(0).optional(),
    currency: currencySchema.optional(),
  })).min(1).max(100),
});

const supplierSyncSchema = z.object({
  operationKey: z.string().trim().min(4).max(200),
  occurredAt: dateSchema.optional(),
  updates: z.array(z.object({
    supplierSku: z.string().trim().min(1).max(160),
    delta: z.number().int().min(-1_000_000).max(1_000_000).refine((value) => value !== 0, "delta must not be zero"),
  })).min(1).max(100),
});

const checkoutItemSchema = z.object({
  lineId: z.string().trim().min(1).max(80).optional(),
  productId: z.string().trim().min(1).max(160),
  variantId: z.string().trim().min(1).max(160).nullish(),
  itemType: z.enum(COMMERCE_ITEM_TYPES),
  quantity: z.number().int().positive().max(10_000),
  billingInterval: z.enum(["monthly", "quarterly", "annually"]).optional(),
  seats: z.number().int().positive().max(1000).optional(),
});

const checkoutSchema = z.object({
  businessId: z.number().int().positive(),
  customerId: z.string().trim().min(1).max(160),
  offerId: z.string().trim().min(1).max(160).optional(),
  idempotencyKey: z.string().trim().min(4).max(200),
  currency: currencySchema,
  items: z.array(checkoutItemSchema).min(1).max(50),
  attribution: attributionSchema.default({}),
  expiresAt: dateSchema.optional(),
});

const completeCheckoutSchema = z.object({
  paymentKey: z.string().trim().min(4).max(200),
  feeCents: z.number().int().min(0).max(1_000_000_000).optional(),
  occurredAt: dateSchema.optional(),
});

const eventSchema = z.object({
  businessId: z.number().int().positive(),
  eventKey: z.string().trim().min(4).max(200),
  eventType: z.enum(COMMERCE_EVENT_TYPES),
  occurredAt: dateSchema.optional(),
  orderId: z.string().trim().min(1).max(200).optional(),
  subscriptionContractId: z.string().trim().min(1).max(200).optional(),
  amountCents: z.number().int().min(0).max(1_000_000_000).optional(),
  feeCents: z.number().int().min(0).max(1_000_000_000).optional(),
  currency: currencySchema.optional(),
  outcome: z.enum(["won", "lost"]).optional(),
  fulfillmentId: z.string().trim().min(1).max(200).optional(),
  fulfillmentStatus: z.enum(COMMERCE_FULFILLMENT_STATUSES).optional(),
  trackingReference: z.string().trim().max(240).optional(),
  returnId: z.string().trim().min(1).max(200).optional(),
  reason: z.string().trim().max(500).optional(),
  revokeAccess: z.boolean().optional(),
});

const usageSchema = z.object({
  businessId: z.number().int().positive(),
  customerId: z.string().trim().min(1).max(160),
  subscriptionContractId: z.string().trim().min(1).max(200).optional(),
  entitlementId: z.string().trim().min(1).max(200).optional(),
  idempotencyKey: z.string().trim().min(4).max(200),
  metric: z.string().trim().min(1).max(120),
  quantity: z.number().int().positive().max(1_000_000_000),
  unitAmountCents: z.number().int().min(0).max(1_000_000_000),
  currency: currencySchema,
  occurredAt: dateSchema.optional(),
});

const licenseActivationSchema = z.object({
  licenseKey: z.string().trim().min(10).max(240),
  activationKey: z.string().trim().min(4).max(200),
  deviceFingerprint: z.string().trim().min(4).max(240),
});

const digitalDeliverySchema = z.object({
  token: z.string().trim().min(10).max(240),
  deliveredAt: dateSchema.optional(),
});

const returnSchema = z.object({
  businessId: z.number().int().positive(),
  orderId: z.string().trim().min(1).max(200),
  lineId: z.string().trim().min(1).max(80),
  idempotencyKey: z.string().trim().min(4).max(200),
  quantity: z.number().int().positive().max(10_000),
  amountCents: z.number().int().min(0).max(1_000_000_000).optional(),
  restock: z.boolean().optional(),
  revokeAccess: z.boolean().optional(),
  occurredAt: dateSchema.optional(),
});

function zerr(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown, res: import("express").Response): T | null {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return null;
  }
  return parsed.data;
}

function sendServiceError(res: import("express").Response, result: unknown): boolean {
  if (result && typeof result === "object" && "error" in result) {
    const row = result as { error: string; status?: number };
    res.status(row.status ?? 400).json({ error: row.error });
    return true;
  }
  return false;
}

function businessQuery(value: unknown): number | null {
  const businessId = Number(value);
  return Number.isInteger(businessId) && businessId > 0 ? businessId : null;
}

router.post("/commerce/products/:productId/status", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(productStatusSchema, req.body, res);
  if (!input) return;
  const result = await updateCommerceProductStatus(userId, req.params.productId, input);
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

router.post("/commerce/variants", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(variantSchema, req.body, res);
  if (!input) return;
  const result = await createCommerceVariant(userId, input);
  if (sendServiceError(res, result)) return;
  res.status(201).json(serialize(result));
});

router.post("/commerce/suppliers", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(supplierSchema, req.body, res);
  if (!input) return;
  const result = await createCommerceSupplier(userId, input);
  if (sendServiceError(res, result)) return;
  res.status(201).json(serialize(result));
});

router.post("/commerce/suppliers/:supplierId/sync", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(supplierSyncSchema, req.body, res);
  if (!input) return;
  const result = await syncCommerceSupplier(userId, req.params.supplierId, input);
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

router.post("/commerce/checkout-sessions", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(checkoutSchema, req.body, res);
  if (!input) return;
  const result = await createCheckoutSession(userId, input);
  if (sendServiceError(res, result)) return;
  res.status(result && typeof result === "object" && "duplicate" in result && result.duplicate ? 200 : 201).json(serialize(result));
});

router.post("/commerce/checkout-sessions/:checkoutId/complete", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(completeCheckoutSchema, req.body, res);
  if (!input) return;
  const result = await completeCheckoutSession(userId, req.params.checkoutId, input);
  if (sendServiceError(res, result)) return;
  res.status(result && typeof result === "object" && "duplicate" in result && result.duplicate ? 200 : 201).json(serialize(result));
});

router.post("/commerce/checkout-sessions/:checkoutId/cancel", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const result = await cancelCommerceCheckout(userId, req.params.checkoutId);
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

router.post("/commerce/events", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(eventSchema, req.body, res);
  if (!input) return;
  const result = await ingestCommerceEvent(userId, input);
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

router.post("/commerce/usage-events", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(usageSchema, req.body, res);
  if (!input) return;
  const result = await recordCommerceUsage(userId, input);
  if (sendServiceError(res, result)) return;
  res.status(result && typeof result === "object" && "duplicate" in result && result.duplicate ? 200 : 201).json(serialize(result));
});

router.post("/commerce/licenses/activate", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(licenseActivationSchema, req.body, res);
  if (!input) return;
  const result = await activateCommerceLicense(userId, input);
  if (sendServiceError(res, result)) return;
  res.status(result && typeof result === "object" && "duplicate" in result && result.duplicate ? 200 : 201).json(serialize(result));
});

router.post("/commerce/digital-deliveries/:deliveryId/deliver", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(digitalDeliverySchema, req.body, res);
  if (!input) return;
  const result = await deliverCommerceDigital(userId, req.params.deliveryId, input);
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

router.post("/commerce/returns", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(returnSchema, req.body, res);
  if (!input) return;
  const result = await createCommerceReturn(userId, input);
  if (sendServiceError(res, result)) return;
  res.status(result && typeof result === "object" && "duplicate" in result && result.duplicate ? 200 : 201).json(serialize(result));
});

router.get("/commerce/orders/:orderId", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const detail = await getCommerceOrderDetail(userId, req.params.orderId);
  if (!detail) { res.status(404).json({ error: "Order not found" }); return; }
  res.json(serialize(detail));
});

router.get("/commerce/customers/:customerId/access", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const businessId = businessQuery(req.query.businessId);
  if (!businessId) { res.status(400).json({ error: "businessId query parameter must be a positive integer" }); return; }
  const access = await getCommerceCustomerAccess(userId, businessId, req.params.customerId);
  if (sendServiceError(res, access)) return;
  res.json(serialize(access));
});

router.get("/commerce/inventory", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const businessId = businessQuery(req.query.businessId);
  if (!businessId) { res.status(400).json({ error: "businessId query parameter must be a positive integer" }); return; }
  const inventory = await getCommerceInventory(userId, businessId);
  if (sendServiceError(res, inventory)) return;
  res.json(serialize(inventory));
});

export default router;
