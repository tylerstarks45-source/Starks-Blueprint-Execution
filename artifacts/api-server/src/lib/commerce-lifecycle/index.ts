import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  businessesTable,
  commerceCheckoutSessions,
  commerceDigitalDeliveries,
  commerceEntitlements,
  commerceFulfillments,
  commerceInventoryItems,
  commerceInventoryMovements,
  commerceLedgerEntries,
  commerceLicenseActivations,
  commerceLicenses,
  commerceLifecycleEvents,
  commerceOffers,
  commerceOrderItems,
  commerceOrders,
  commerceProducts,
  commerceReturns,
  commerceSettlements,
  commerceSupplierOperations,
  commerceSupplierStockItems,
  commerceSuppliers,
  commerceUsageEvents,
  commerceVariants,
  customerProfiles,
  revenueStreams,
  subscriptionContracts,
} from "@workspace/db";
import { userOwnsBusiness } from "../tenant-access";

export const COMMERCE_ITEM_TYPES = ["digital", "physical", "subscription", "license"] as const;
export const COMMERCE_EVENT_TYPES = [
  "renewal_succeeded",
  "renewal_failed",
  "cancellation",
  "dispute_opened",
  "dispute_closed",
  "refund_succeeded",
  "fulfillment_update",
] as const;
export const COMMERCE_FULFILLMENT_STATUSES = ["processing", "shipped", "in_transit", "delivered", "failed", "uncertain", "cancelled"] as const;
const MAX_LEDGER_CENTS = 1_000_000_000;

export type CommerceItemType = (typeof COMMERCE_ITEM_TYPES)[number];
export type CommerceEventType = (typeof COMMERCE_EVENT_TYPES)[number];
export type CommerceFulfillmentStatus = (typeof COMMERCE_FULFILLMENT_STATUSES)[number];

export interface CheckoutLineInput {
  lineId?: string;
  productId: string;
  variantId?: string | null;
  itemType: CommerceItemType;
  quantity: number;
  billingInterval?: string;
  seats?: number;
}

export interface CommerceAttribution {
  streamId?: string;
  channel?: string;
  campaign?: string;
  source?: string;
  simulationOnly?: boolean;
  notRealMoney?: boolean;
  businessLifecycleId?: string;
}

interface ServiceError {
  error: string;
  status: number;
}

type ServiceResult<T> = T | ServiceError;

class ServiceException extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function fail(status: number, message: string): never {
  throw new ServiceException(status, message);
}

function serviceError(error: unknown): ServiceError | null {
  if (error instanceof ServiceException) return { error: error.message, status: error.status };
  return null;
}

function publicId(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

function secret(prefix: string): string {
  return `${prefix}_${randomBytes(24).toString("hex")}`;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableNormalized(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => stableNormalized(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stableNormalized(item)]));
  }
  return value;
}

function stableJson(value: unknown): string {
  return JSON.stringify(stableNormalized(value));
}

function requestFingerprint(value: unknown): string {
  return sha256(stableJson(value));
}

function objectValue(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // Ignore malformed legacy metadata and treat it as empty.
    }
  }
  return {};
}

function centsFromMajorUnits(value: unknown): number | null {
  if (value == null) return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return null;
  const scaled = amount * 100;
  const rounded = Math.round(scaled);
  if (Math.abs(scaled - rounded) > 0.000001) return null;
  return rounded;
}

function normalizeCurrency(currency: string): string {
  return currency.trim().toUpperCase();
}

function addBillingInterval(start: Date, interval: string): Date {
  const end = new Date(start.getTime());
  if (interval === "annually" || interval === "yearly") end.setUTCFullYear(end.getUTCFullYear() + 1);
  else if (interval === "quarterly") end.setUTCMonth(end.getUTCMonth() + 3);
  else end.setUTCMonth(end.getUTCMonth() + 1);
  return end;
}

function occurredDate(value: Date | string | undefined): Date {
  if (!value) return new Date();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) fail(400, "occurredAt must be a valid date");
  return date;
}

function metadataDate(metadata: Record<string, unknown>, key: string): Date | null {
  const value = metadata[key];
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isStale(occurredAt: Date, lastEventAt: Date | null | undefined): boolean {
  return !!lastEventAt && occurredAt.getTime() < lastEventAt.getTime();
}

async function requireOwnedBusiness(userId: number, businessId: number) {
  if (!(await userOwnsBusiness(userId, businessId))) fail(404, "Business not found");
}

async function lockBusiness(tx: any, userId: number, businessId: number): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`commerce:${userId}:${businessId}`}))`);
}

async function lockCheckout(tx: any, checkoutDbId: number): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${checkoutDbId})`);
}

async function insertLedgerEntry(tx: any, row: typeof commerceLedgerEntries.$inferInsert) {
  const inserted = await tx.insert(commerceLedgerEntries).values(row).onConflictDoNothing().returning();
  return { duplicate: inserted.length === 0, entry: inserted[0] ?? null };
}

async function insertInventoryMovement(tx: any, row: typeof commerceInventoryMovements.$inferInsert) {
  const inserted = await tx.insert(commerceInventoryMovements).values(row).onConflictDoNothing().returning();
  return { duplicate: inserted.length === 0, movement: inserted[0] ?? null };
}

async function validateCustomer(userId: number, businessId: number, customerId: string) {
  const [customer] = await db.select().from(customerProfiles).where(and(
    eq(customerProfiles.userId, userId),
    eq(customerProfiles.businessId, businessId),
    eq(customerProfiles.customerId, customerId),
    eq(customerProfiles.isActive, true),
  )).limit(1);
  if (!customer) fail(404, "Customer not found");
  return customer;
}

async function validateAttribution(userId: number, businessId: number, attribution: CommerceAttribution) {
  if (!attribution.streamId) return;
  const [stream] = await db.select({ streamId: revenueStreams.streamId }).from(revenueStreams).where(and(
    eq(revenueStreams.userId, userId),
    eq(revenueStreams.businessId, businessId),
    eq(revenueStreams.streamId, attribution.streamId),
  )).limit(1);
  if (!stream) fail(404, "Attributed revenue stream not found");
}

async function validateOffer(userId: number, businessId: number, offerId: string | undefined) {
  if (!offerId) return null;
  const [offer] = await db.select().from(commerceOffers).where(and(
    eq(commerceOffers.userId, userId),
    eq(commerceOffers.businessId, businessId),
    eq(commerceOffers.offerId, offerId),
  )).limit(1);
  if (!offer) fail(404, "Offer not found");
  return offer;
}

async function loadProductAndVariant(tx: any, userId: number, businessId: number, line: CheckoutLineInput) {
  const [product] = await tx.select().from(commerceProducts).where(and(
    eq(commerceProducts.userId, userId),
    eq(commerceProducts.businessId, businessId),
    eq(commerceProducts.productId, line.productId),
  )).limit(1);
  if (!product) fail(404, `Product not found: ${line.productId}`);
  if (product.status !== "active") fail(409, `Product is not active: ${line.productId}`);
  let variant = null as typeof commerceVariants.$inferSelect | null;
  if (line.variantId) {
    const [row] = await tx.select().from(commerceVariants).where(and(
      eq(commerceVariants.userId, userId),
      eq(commerceVariants.businessId, businessId),
      eq(commerceVariants.variantId, line.variantId),
      eq(commerceVariants.parentId, line.productId),
      eq(commerceVariants.parentType, "product"),
      eq(commerceVariants.isAvailable, true),
    )).limit(1);
    if (!row) fail(404, `Variant not found: ${line.variantId}`);
    variant = row;
  }
  return { product, variant };
}

function lineAmounts(product: typeof commerceProducts.$inferSelect, variant: typeof commerceVariants.$inferSelect | null, quantity: number) {
  const unitAmountCents = centsFromMajorUnits(variant?.price ?? product.basePrice);
  if (unitAmountCents == null || unitAmountCents <= 0) fail(409, `Product ${product.productId} does not have an exact positive price`);
  const totalAmountCents = unitAmountCents * quantity;
  if (!Number.isSafeInteger(totalAmountCents) || totalAmountCents > MAX_LEDGER_CENTS) fail(400, "Order line amount exceeds the supported exact-cent ledger limit");
  return { unitAmountCents, totalAmountCents };
}

async function loadInventoryForUpdate(tx: any, businessId: number, productId: string, variantId: string | null | undefined) {
  const variantKey = variantId ?? "";
  const [inventory] = await tx.select().from(commerceInventoryItems).where(and(
    eq(commerceInventoryItems.businessId, businessId),
    eq(commerceInventoryItems.productId, productId),
    eq(commerceInventoryItems.variantKey, variantKey),
  )).limit(1).for("update");
  return inventory ?? null;
}

async function releaseCheckoutReservations(tx: any, userId: number, checkout: typeof commerceCheckoutSessions.$inferSelect, releaseKey: string) {
  const lines = (checkout.items as Array<Record<string, unknown>>).map((line) => line as Record<string, unknown> & CheckoutLineInput);
  const movements = [];
  for (const line of lines) {
    if (line.itemType !== "physical") continue;
    const quantity = Number(line.quantity);
    const inventory = await loadInventoryForUpdate(tx, checkout.businessId, String(line.productId), line.variantId ? String(line.variantId) : null);
    if (!inventory) fail(409, `Inventory reservation is missing for ${String(line.productId)}`);
    const releasedQuantity = Math.min(quantity, inventory.reserved);
    if (releasedQuantity <= 0) continue;
    const nextReserved = inventory.reserved - releasedQuantity;
    await tx.update(commerceInventoryItems).set({ reserved: nextReserved, version: inventory.version + 1, updatedAt: new Date() })
      .where(eq(commerceInventoryItems.id, inventory.id));
    const movement = await insertInventoryMovement(tx, {
      userId,
      businessId: checkout.businessId,
      inventoryDbId: inventory.id,
      movementKey: `release:${releaseKey}:${String(line.lineId)}`,
      movementType: "release",
      quantity: releasedQuantity,
      onHandBefore: inventory.onHand,
      onHandAfter: inventory.onHand,
      reservedBefore: inventory.reserved,
      reservedAfter: nextReserved,
      metadata: { checkoutId: checkout.checkoutId, lineId: line.lineId, reason: releaseKey },
    });
    movements.push(movement.movement);
  }
  return movements.filter(Boolean);
}

export async function updateCommerceProductStatus(userId: number, productId: string, input: {
  businessId: number;
  status: "draft" | "active" | "paused" | "archived" | "out_of_stock";
}) {
  if (!(await userOwnsBusiness(userId, input.businessId))) return { error: "Business not found", status: 404 };
  const [product] = await db.update(commerceProducts).set({ status: input.status, updatedAt: new Date() }).where(and(
    eq(commerceProducts.userId, userId),
    eq(commerceProducts.businessId, input.businessId),
    eq(commerceProducts.productId, productId),
  )).returning();
  if (!product) return { error: "Product not found", status: 404 };
  return { product };
}

export async function createCommerceVariant(userId: number, input: {
  businessId: number;
  productId: string;
  title: string;
  sku?: string;
  price: number;
  currency?: string;
  attributes?: Record<string, unknown>;
  inventoryQty?: number;
}) {
  if (!(await userOwnsBusiness(userId, input.businessId))) return { error: "Business not found", status: 404 };
  const [product] = await db.select().from(commerceProducts).where(and(
    eq(commerceProducts.userId, userId),
    eq(commerceProducts.businessId, input.businessId),
    eq(commerceProducts.productId, input.productId),
  )).limit(1);
  if (!product) return { error: "Product not found", status: 404 };
  if (centsFromMajorUnits(input.price) == null) return { error: "Variant price must be exact to whole cents", status: 400 };
  const [variant] = await db.insert(commerceVariants).values({
    variantId: publicId("var"),
    parentId: input.productId,
    parentType: "product",
    userId,
    businessId: input.businessId,
    title: input.title,
    sku: input.sku,
    price: input.price,
    currency: normalizeCurrency(input.currency ?? product.currency ?? "USD"),
    attributes: input.attributes ?? {},
    inventoryQty: input.inventoryQty,
  }).returning();
  await db.update(commerceProducts).set({ hasVariants: true, variantCount: sql`${commerceProducts.variantCount} + 1`, updatedAt: new Date() })
    .where(eq(commerceProducts.id, product.id));
  return { variant };
}

export async function createCommerceSupplier(userId: number, input: {
  businessId: number;
  name: string;
  stockItems: Array<{
    supplierSku: string;
    productId: string;
    variantId?: string | null;
    quantity: number;
    costCents?: number;
    currency?: string;
  }>;
}) {
  try {
    await requireOwnedBusiness(userId, input.businessId);
    return await db.transaction(async (tx) => {
      await lockBusiness(tx, userId, input.businessId);
      const [supplier] = await tx.insert(commerceSuppliers).values({
        supplierId: publicId("supplier"),
        userId,
        businessId: input.businessId,
        name: input.name,
        adapterType: "typed_sandbox",
        config: { contract: "stock-sync/v1", sandbox: true },
      }).returning();
      const inventoryRows = [];
      const stockRows = [];
      const seenSupplierSkus = new Set<string>();
      for (const item of input.stockItems) {
        if (seenSupplierSkus.has(item.supplierSku)) fail(400, `Duplicate supplier SKU: ${item.supplierSku}`);
        seenSupplierSkus.add(item.supplierSku);
        const { product, variant } = await loadProductAndVariant(tx, userId, input.businessId, {
          productId: item.productId,
          variantId: item.variantId,
          itemType: "physical",
          quantity: 1,
        });
        const variantKey = item.variantId ?? "";
        const currency = normalizeCurrency(item.currency ?? variant?.currency ?? product.currency ?? "USD");
        const [stock] = await tx.insert(commerceSupplierStockItems).values({
          supplierDbId: supplier.id,
          userId,
          businessId: input.businessId,
          supplierSku: item.supplierSku,
          productId: item.productId,
          variantKey,
          quantity: item.quantity,
          costCents: item.costCents,
          currency,
        }).returning();
        stockRows.push(stock);
        const existingInventory = await loadInventoryForUpdate(tx, input.businessId, item.productId, item.variantId);
        if (existingInventory) {
          const nextOnHand = existingInventory.onHand + item.quantity;
          const [updated] = await tx.update(commerceInventoryItems).set({
            supplierDbId: supplier.id,
            supplierSku: item.supplierSku,
            onHand: nextOnHand,
            costCents: item.costCents,
            currency,
            version: existingInventory.version + 1,
            updatedAt: new Date(),
          }).where(eq(commerceInventoryItems.id, existingInventory.id)).returning();
          inventoryRows.push(updated);
          await insertInventoryMovement(tx, {
            userId,
            businessId: input.businessId,
            inventoryDbId: existingInventory.id,
            movementKey: `supplier_initial:${supplier.supplierId}:${item.supplierSku}`,
            movementType: "supplier_initial_stock",
            quantity: item.quantity,
            onHandBefore: existingInventory.onHand,
            onHandAfter: nextOnHand,
            reservedBefore: existingInventory.reserved,
            reservedAfter: existingInventory.reserved,
            metadata: { supplierSku: item.supplierSku, genuineStockUpdate: true },
          });
        } else {
          const [inventory] = await tx.insert(commerceInventoryItems).values({
            userId,
            businessId: input.businessId,
            productId: item.productId,
            variantId: item.variantId ?? null,
            variantKey,
            sku: item.supplierSku,
            supplierDbId: supplier.id,
            supplierSku: item.supplierSku,
            onHand: item.quantity,
            costCents: item.costCents,
            currency,
          }).returning();
          inventoryRows.push(inventory);
          await insertInventoryMovement(tx, {
            userId,
            businessId: input.businessId,
            inventoryDbId: inventory.id,
            movementKey: `supplier_initial:${supplier.supplierId}:${item.supplierSku}`,
            movementType: "supplier_initial_stock",
            quantity: item.quantity,
            onHandBefore: 0,
            onHandAfter: item.quantity,
            reservedBefore: 0,
            reservedAfter: 0,
            metadata: { supplierSku: item.supplierSku, genuineStockUpdate: true },
          });
        }
      }
      return { supplier, stockItems: stockRows, inventoryItems: inventoryRows };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function syncCommerceSupplier(userId: number, supplierId: string, input: {
  operationKey: string;
  occurredAt?: Date;
  updates: Array<{ supplierSku: string; delta: number }>;
}) {
  try {
    const occurredAt = occurredDate(input.occurredAt);
    return await db.transaction(async (tx) => {
      const [supplier] = await tx.select().from(commerceSuppliers).where(and(
        eq(commerceSuppliers.userId, userId),
        eq(commerceSuppliers.supplierId, supplierId),
      )).limit(1).for("update");
      if (!supplier) fail(404, "Supplier not found");
      await lockBusiness(tx, userId, supplier.businessId);
      const [existingOperation] = await tx.select().from(commerceSupplierOperations).where(and(
        eq(commerceSupplierOperations.supplierDbId, supplier.id),
        eq(commerceSupplierOperations.operationKey, input.operationKey),
      )).limit(1);
      if (existingOperation) {
        const operationRequest = { updates: input.updates, occurredAt: input.occurredAt ?? null };
        if (stableJson(existingOperation.request) !== stableJson(operationRequest)) fail(409, "Supplier operation key is already used with different input");
        return { duplicate: true, operation: existingOperation, response: objectValue(existingOperation.response) };
      }
      const supplierMetadata = objectValue(supplier.metadata);
      const lastSyncAt = metadataDate(supplierMetadata, "lastSyncAt");
      if (isStale(occurredAt, lastSyncAt)) {
        const response = { ignored: true, reason: "stale_supplier_sync", updates: [] as unknown[] };
        const [operation] = await tx.insert(commerceSupplierOperations).values({
          supplierDbId: supplier.id,
          userId,
          businessId: supplier.businessId,
          operationKey: input.operationKey,
          operationType: "sync_stock",
          status: "ignored_stale",
          request: { updates: input.updates, occurredAt: input.occurredAt ?? null },
          response,
          occurredAt,
        }).returning();
        return { duplicate: false, ignored: true, operation, response };
      }

      const seenSupplierSkus = new Set<string>();
      for (const update of input.updates) {
        if (seenSupplierSkus.has(update.supplierSku)) fail(400, `Duplicate supplier SKU in sync operation: ${update.supplierSku}`);
        seenSupplierSkus.add(update.supplierSku);
      }
      const prepared = [];
      const pendingInventoryDeltas = new Map<number, number>();
      for (const update of input.updates) {
        const [stock] = await tx.select().from(commerceSupplierStockItems).where(and(
          eq(commerceSupplierStockItems.supplierDbId, supplier.id),
          eq(commerceSupplierStockItems.supplierSku, update.supplierSku),
        )).limit(1).for("update");
        if (!stock) fail(404, `Supplier stock item not found: ${update.supplierSku}`);
        const inventory = await loadInventoryForUpdate(tx, supplier.businessId, stock.productId, stock.variantKey || null);
        if (!inventory) fail(409, `Inventory item is not linked for supplier SKU ${update.supplierSku}`);
        const nextSupplierQuantity = stock.quantity + update.delta;
        const pendingInventoryDelta = pendingInventoryDeltas.get(inventory.id) ?? 0;
        const nextOnHand = inventory.onHand + pendingInventoryDelta + update.delta;
        if (nextSupplierQuantity < 0) fail(409, `Supplier stock conflict for ${update.supplierSku}`);
        if (nextOnHand < 0 || nextOnHand < inventory.reserved) fail(409, `Inventory conflict for ${update.supplierSku}`);
        pendingInventoryDeltas.set(inventory.id, pendingInventoryDelta + update.delta);
        prepared.push({ update, stock, inventory, nextSupplierQuantity });
      }

      const updates = [];
      const inventoryCursors = new Map<number, { inventory: (typeof prepared)[number]["inventory"]; onHand: number }>();
      for (const row of prepared) {
        const [updatedStock] = await tx.update(commerceSupplierStockItems).set({
          quantity: row.nextSupplierQuantity,
          version: row.stock.version + 1,
          metadata: { ...objectValue(row.stock.metadata), lastSyncAt: occurredAt.toISOString() },
          updatedAt: new Date(),
        }).where(eq(commerceSupplierStockItems.id, row.stock.id)).returning();
        const cursor = inventoryCursors.get(row.inventory.id) ?? { inventory: row.inventory, onHand: row.inventory.onHand };
        const onHandBefore = cursor.onHand;
        const onHandAfter = onHandBefore + row.update.delta;
        cursor.onHand = onHandAfter;
        inventoryCursors.set(row.inventory.id, cursor);
        await insertInventoryMovement(tx, {
          userId,
          businessId: supplier.businessId,
          inventoryDbId: row.inventory.id,
          movementKey: `supplier_sync:${input.operationKey}:${row.update.supplierSku}`,
          movementType: "supplier_sync",
          quantity: row.update.delta,
          onHandBefore,
          onHandAfter,
          reservedBefore: row.inventory.reserved,
          reservedAfter: row.inventory.reserved,
          supplierOperationKey: input.operationKey,
          metadata: { supplierSku: row.update.supplierSku, supplierQuantity: row.nextSupplierQuantity, genuineStockUpdate: true },
        });
        updates.push({
          supplierSku: row.update.supplierSku,
          delta: row.update.delta,
          supplierQuantity: updatedStock.quantity,
          supplierVersion: updatedStock.version,
          inventoryOnHand: onHandAfter,
          inventoryReserved: row.inventory.reserved,
        });
      }
      for (const cursor of inventoryCursors.values()) {
        await tx.update(commerceInventoryItems).set({
          onHand: cursor.onHand,
          version: cursor.inventory.version + 1,
          updatedAt: new Date(),
        }).where(eq(commerceInventoryItems.id, cursor.inventory.id));
      }
      const response = { updates, genuineStockUpdates: true, adapter: "typed_sandbox", contract: "stock-sync/v1" };
      const [operation] = await tx.insert(commerceSupplierOperations).values({
        supplierDbId: supplier.id,
        userId,
        businessId: supplier.businessId,
        operationKey: input.operationKey,
        operationType: "sync_stock",
        status: "applied",
        request: { updates: input.updates, occurredAt: input.occurredAt ?? null },
        response,
        occurredAt,
      }).returning();
      await tx.update(commerceSuppliers).set({
        metadata: { ...supplierMetadata, lastSyncAt: occurredAt.toISOString() },
        updatedAt: new Date(),
      }).where(eq(commerceSuppliers.id, supplier.id));
      return { duplicate: false, operation, response };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function createCheckoutSession(userId: number, input: {
  businessId: number;
  customerId: string;
  offerId?: string;
  idempotencyKey: string;
  currency: string;
  items: CheckoutLineInput[];
  attribution?: CommerceAttribution;
  expiresAt?: Date;
}) {
  try {
    await requireOwnedBusiness(userId, input.businessId);
    const attribution = input.attribution ?? {};
    const checkoutFingerprint = requestFingerprint({
      customerId: input.customerId,
      offerId: input.offerId ?? null,
      currency: normalizeCurrency(input.currency),
      items: input.items,
      attribution,
      expiresAt: input.expiresAt ?? null,
    });
    const [preexisting] = await db.select().from(commerceCheckoutSessions).where(and(
      eq(commerceCheckoutSessions.businessId, input.businessId),
      eq(commerceCheckoutSessions.idempotencyKey, input.idempotencyKey),
    )).limit(1);
    if (preexisting) {
      if (objectValue(preexisting.metadata).requestFingerprint !== checkoutFingerprint) return { error: "Checkout idempotency key is already used with different input", status: 409 };
      return { duplicate: true, checkout: preexisting };
    }
    await validateCustomer(userId, input.businessId, input.customerId);
    await validateOffer(userId, input.businessId, input.offerId);
    await validateAttribution(userId, input.businessId, attribution);
    return await db.transaction(async (tx) => {
      await lockBusiness(tx, userId, input.businessId);
      const [existing] = await tx.select().from(commerceCheckoutSessions).where(and(
        eq(commerceCheckoutSessions.businessId, input.businessId),
        eq(commerceCheckoutSessions.idempotencyKey, input.idempotencyKey),
      )).limit(1);
      if (existing) {
        if (objectValue(existing.metadata).requestFingerprint !== checkoutFingerprint) fail(409, "Checkout idempotency key is already used with different input");
        return { duplicate: true, checkout: existing };
      }

      const currency = normalizeCurrency(input.currency);
      const lines = [];
      const reservations = [];
      const pendingReservations = new Map<string, number>();
      const seenLineIds = new Set<string>();
      let totalCents = 0;
      for (const [index, rawLine] of input.items.entries()) {
        const line = { ...rawLine, lineId: rawLine.lineId ?? `line-${index + 1}` };
        if (seenLineIds.has(line.lineId)) fail(400, `Duplicate checkout lineId: ${line.lineId}`);
        seenLineIds.add(line.lineId);
        if (line.itemType === "subscription" && line.quantity !== 1) fail(400, "Subscription lines must have quantity 1");
        if (line.itemType === "license" && line.quantity !== 1) fail(400, "License lines must have quantity 1");
        const { product, variant } = await loadProductAndVariant(tx, userId, input.businessId, line);
        const itemCurrency = normalizeCurrency(variant?.currency ?? product.currency ?? currency);
        if (itemCurrency !== currency) fail(409, `Currency mismatch for product ${line.productId}`);
        const amounts = lineAmounts(product, variant, line.quantity);
        totalCents += amounts.totalAmountCents;
        if (totalCents > MAX_LEDGER_CENTS) fail(400, "Checkout total exceeds the supported exact-cent ledger limit");
        lines.push({
          ...line,
          title: variant ? `${product.title} — ${variant.title}` : product.title,
          unitAmountCents: amounts.unitAmountCents,
          totalAmountCents: amounts.totalAmountCents,
          supplierSku: variant?.sku ?? product.sku ?? null,
        });
        if (line.itemType === "physical") {
          const inventory = await loadInventoryForUpdate(tx, input.businessId, line.productId, line.variantId);
          if (!inventory) fail(409, `Inventory is not tracked for product ${line.productId}`);
          const inventoryKey = `${line.productId}\0${line.variantId ?? ""}`;
          const pendingQuantity = pendingReservations.get(inventoryKey) ?? 0;
          const available = inventory.onHand - inventory.reserved - pendingQuantity;
          if (available < line.quantity) {
            fail(409, `Inventory conflict for product ${line.productId}: requested ${line.quantity}, available ${Math.max(available, 0)}`);
          }
          pendingReservations.set(inventoryKey, pendingQuantity + line.quantity);
          reservations.push({ line, inventory, inventoryKey });
        }
      }
      if (!lines.length) fail(400, "At least one checkout item is required");

      const appliedReservations = new Map<string, number>();
      const finalReservations = new Map<string, { inventory: (typeof reservations)[number]["inventory"]; nextReserved: number }>();
      for (const reservation of reservations) {
        const alreadyApplied = appliedReservations.get(reservation.inventoryKey) ?? 0;
        const reservedBefore = reservation.inventory.reserved + alreadyApplied;
        const nextReserved = reservedBefore + reservation.line.quantity;
        appliedReservations.set(reservation.inventoryKey, alreadyApplied + reservation.line.quantity);
        finalReservations.set(reservation.inventoryKey, { inventory: reservation.inventory, nextReserved });
        await insertInventoryMovement(tx, {
          userId,
          businessId: input.businessId,
          inventoryDbId: reservation.inventory.id,
          movementKey: `reserve:${input.idempotencyKey}:${reservation.line.lineId}`,
          movementType: "reservation",
          quantity: reservation.line.quantity,
          onHandBefore: reservation.inventory.onHand,
          onHandAfter: reservation.inventory.onHand,
          reservedBefore,
          reservedAfter: nextReserved,
          metadata: { checkoutIdempotencyKey: input.idempotencyKey, lineId: reservation.line.lineId },
        });
      }
      for (const reservation of finalReservations.values()) {
        await tx.update(commerceInventoryItems).set({
          reserved: reservation.nextReserved,
          version: reservation.inventory.version + 1,
          updatedAt: new Date(),
        }).where(eq(commerceInventoryItems.id, reservation.inventory.id));
      }

      const [checkout] = await tx.insert(commerceCheckoutSessions).values({
        checkoutId: publicId("checkout"),
        userId,
        businessId: input.businessId,
        customerId: input.customerId,
        offerId: input.offerId ?? null,
        idempotencyKey: input.idempotencyKey,
        currency,
        items: lines,
        subtotalCents: totalCents,
        totalCents,
        attribution,
        expiresAt: input.expiresAt,
        metadata: { requestFingerprint: checkoutFingerprint },
      }).returning();
      return { duplicate: false, checkout };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

async function insertEventRow(tx: any, input: {
  userId: number;
  businessId: number;
  eventKey: string;
  eventType: string;
  status: string;
  orderDbId?: number | null;
  subscriptionContractId?: string | null;
  customerId?: string | null;
  payload: unknown;
  occurredAt: Date;
  error?: string;
}) {
  const [event] = await tx.insert(commerceLifecycleEvents).values({
    userId: input.userId,
    businessId: input.businessId,
    eventKey: input.eventKey,
    eventType: input.eventType,
    status: input.status,
    orderDbId: input.orderDbId ?? null,
    subscriptionContractId: input.subscriptionContractId ?? null,
    customerId: input.customerId ?? null,
    payload: input.payload ?? {},
    error: input.error,
    occurredAt: input.occurredAt,
  }).returning();
  return event;
}

async function findEvent(tx: any, businessId: number, eventKey: string) {
  const [event] = await tx.select().from(commerceLifecycleEvents).where(and(
    eq(commerceLifecycleEvents.businessId, businessId),
    eq(commerceLifecycleEvents.eventKey, eventKey),
  )).limit(1);
  return event ?? null;
}

async function updateEntitlementSideEffects(tx: any, changedIds: number[], status: "active" | "suspended" | "cancelled" | "revoked") {
  if (!changedIds.length) return;
  const licenseStatus = status === "active" ? "active" : status === "suspended" ? "suspended" : "revoked";
  await tx.update(commerceLicenses).set({ status: licenseStatus, updatedAt: new Date() }).where(inArray(commerceLicenses.entitlementDbId, changedIds));
  if (status === "active") {
    const deliveries = await tx.select().from(commerceDigitalDeliveries).where(inArray(commerceDigitalDeliveries.entitlementDbId, changedIds));
    for (const delivery of deliveries) {
      await tx.update(commerceDigitalDeliveries).set({ status: delivery.deliveryCount > 0 ? "delivered" : "available", updatedAt: new Date() })
        .where(eq(commerceDigitalDeliveries.id, delivery.id));
    }
  } else {
    const deliveryStatus = status === "suspended" ? "suspended" : "revoked";
    await tx.update(commerceDigitalDeliveries).set({ status: deliveryStatus, updatedAt: new Date() }).where(inArray(commerceDigitalDeliveries.entitlementDbId, changedIds));
  }
}

async function updateEntitlementRows(tx: any, entitlements: Array<typeof commerceEntitlements.$inferSelect>, status: "active" | "suspended" | "cancelled" | "revoked", at: Date) {
  const changedIds: number[] = [];
  for (const entitlement of entitlements) {
    // Suspension is reversible; cancellation/refund revocation is terminal and
    // must not be overwritten or reopened by later dispute or renewal events.
    if (["cancelled", "revoked"].includes(entitlement.status)) continue;
    const patch: Record<string, unknown> = { status, updatedAt: new Date() };
    if (status === "active") patch.activatedAt = at;
    if (status === "suspended") patch.suspendedAt = at;
    if (status === "cancelled") patch.cancelledAt = at;
    if (status === "revoked") patch.revokedAt = at;
    await tx.update(commerceEntitlements).set(patch).where(eq(commerceEntitlements.id, entitlement.id));
    changedIds.push(entitlement.id);
  }
  await updateEntitlementSideEffects(tx, changedIds, status);
}

async function setEntitlementHold(tx: any, entitlements: Array<typeof commerceEntitlements.$inferSelect>, holdKey: "dispute" | "subscription", held: boolean, at: Date) {
  const changedActiveIds: number[] = [];
  const changedSuspendedIds: number[] = [];
  for (const entitlement of entitlements) {
    if (["cancelled", "revoked"].includes(entitlement.status)) continue;
    const metadata = { ...objectValue(entitlement.metadata) };
    const holds = { ...objectValue(metadata.accessHolds) };
    if (held) holds[holdKey] = true;
    else delete holds[holdKey];
    for (const [key, value] of Object.entries(holds)) if (value !== true) delete holds[key];
    const nextStatus = Object.keys(holds).length ? "suspended" : "active";
    metadata.accessHolds = holds;
    const patch: Record<string, unknown> = { status: nextStatus, metadata, updatedAt: new Date() };
    if (nextStatus === "active") patch.activatedAt = at;
    else patch.suspendedAt = at;
    await tx.update(commerceEntitlements).set(patch).where(eq(commerceEntitlements.id, entitlement.id));
    if (entitlement.status !== nextStatus) {
      if (nextStatus === "active") changedActiveIds.push(entitlement.id);
      else changedSuspendedIds.push(entitlement.id);
    }
  }
  await updateEntitlementSideEffects(tx, changedActiveIds, "active");
  await updateEntitlementSideEffects(tx, changedSuspendedIds, "suspended");
}

async function updateOrderAccess(tx: any, orderDbId: number, status: "active" | "suspended" | "cancelled" | "revoked", at: Date) {
  const entitlements = await tx.select().from(commerceEntitlements).where(eq(commerceEntitlements.orderDbId, orderDbId));
  await updateEntitlementRows(tx, entitlements, status, at);
}

async function setOrderAccessHold(tx: any, orderDbId: number, holdKey: "dispute", held: boolean, at: Date) {
  const entitlements = await tx.select().from(commerceEntitlements).where(eq(commerceEntitlements.orderDbId, orderDbId));
  await setEntitlementHold(tx, entitlements, holdKey, held, at);
}

async function orderAccessSummary(tx: any, orderDbId: number) {
  const rows = await tx.select({ status: commerceEntitlements.status }).from(commerceEntitlements).where(eq(commerceEntitlements.orderDbId, orderDbId));
  if (rows.some((row: { status: string }) => row.status === "suspended")) return "suspended";
  if (rows.length > 0 && rows.every((row: { status: string }) => row.status === "active")) return "active";
  if (rows.length > 0 && rows.every((row: { status: string }) => ["cancelled", "revoked"].includes(row.status))) return "revoked";
  return "inactive";
}

async function updateOrderItemAccess(tx: any, orderItemDbId: number, status: "active" | "suspended" | "cancelled" | "revoked", at: Date) {
  const entitlements = await tx.select().from(commerceEntitlements).where(eq(commerceEntitlements.orderItemDbId, orderItemDbId));
  await updateEntitlementRows(tx, entitlements, status, at);
}

async function updateSubscriptionAccess(tx: any, subscriptionContractId: string, status: "active" | "suspended" | "cancelled" | "revoked", at: Date) {
  const entitlements = await tx.select().from(commerceEntitlements).where(eq(commerceEntitlements.subscriptionContractId, subscriptionContractId));
  await updateEntitlementRows(tx, entitlements, status, at);
}

async function setSubscriptionAccessHold(tx: any, subscriptionContractId: string, holdKey: "subscription", held: boolean, at: Date) {
  const entitlements = await tx.select().from(commerceEntitlements).where(eq(commerceEntitlements.subscriptionContractId, subscriptionContractId));
  await setEntitlementHold(tx, entitlements, holdKey, held, at);
}

async function refreshOrderDeliveryStatus(tx: any, orderDbId: number) {
  const [order] = await tx.select().from(commerceOrders).where(eq(commerceOrders.id, orderDbId)).limit(1).for("update");
  if (!order) return;
  const items = await tx.select().from(commerceOrderItems).where(eq(commerceOrderItems.orderDbId, orderDbId));
  const fulfilled = items.length > 0 && items.every((item: typeof commerceOrderItems.$inferSelect) => ["delivered", "not_required"].includes(item.deliveryState));
  const fulfillmentStatus = fulfilled ? "fulfilled" : "pending";
  if (order.fulfillmentStatus !== fulfillmentStatus) {
    await tx.update(commerceOrders).set({ fulfillmentStatus, updatedAt: new Date() }).where(eq(commerceOrders.id, orderDbId));
  }
}

export async function completeCheckoutSession(userId: number, checkoutId: string, input: {
  paymentKey: string;
  feeCents?: number;
  occurredAt?: Date;
}) {
  try {
    const occurredAt = occurredDate(input.occurredAt);
    const completionFingerprint = requestFingerprint({ paymentKey: input.paymentKey, feeCents: input.feeCents ?? 0, occurredAt: input.occurredAt ?? null });
    return await db.transaction(async (tx) => {
      const [checkout] = await tx.select().from(commerceCheckoutSessions).where(and(
        eq(commerceCheckoutSessions.userId, userId),
        eq(commerceCheckoutSessions.checkoutId, checkoutId),
      )).limit(1).for("update");
      if (!checkout) fail(404, "Checkout not found");
      await lockCheckout(tx, checkout.id);
      const [existingOrder] = await tx.select().from(commerceOrders).where(eq(commerceOrders.checkoutDbId, checkout.id)).limit(1);
      const existingMetadata = objectValue(checkout.metadata);
      if (existingOrder) {
        if (existingMetadata.paymentKey !== input.paymentKey) fail(409, "Checkout is already completed with a different payment event");
        if (existingMetadata.completionFingerprint !== completionFingerprint) fail(409, "Checkout completion idempotency key is already used with different input");
        return { duplicate: true, order: existingOrder, checkout };
      }
      if (checkout.status !== "open") fail(409, `Checkout is ${checkout.status}`);
      if (checkout.expiresAt && checkout.expiresAt.getTime() <= occurredAt.getTime()) {
        const releasedMovements = await releaseCheckoutReservations(tx, userId, checkout, `expired:${checkout.checkoutId}`);
        await tx.update(commerceCheckoutSessions).set({ status: "expired", updatedAt: new Date() }).where(eq(commerceCheckoutSessions.id, checkout.id));
        return { error: "Checkout has expired", status: 409, releasedMovements };
      }

      const feeCents = input.feeCents ?? 0;
      if (feeCents < 0 || feeCents > checkout.totalCents) fail(400, "feeCents must be between zero and the checkout total");
      const paymentEventKey = `payment:${input.paymentKey}`;
      const existingPaymentEvent = await findEvent(tx, checkout.businessId, paymentEventKey);
      if (existingPaymentEvent && objectValue(existingPaymentEvent.payload).checkoutId !== checkout.checkoutId) {
        fail(409, "Payment event is already used by a different checkout");
      }
      const lines = (checkout.items as Array<Record<string, unknown>>).map((line) => line as Record<string, unknown> & CheckoutLineInput);
      const [order] = await tx.insert(commerceOrders).values({
        orderId: publicId("order"),
        checkoutDbId: checkout.id,
        userId,
        businessId: checkout.businessId,
        customerId: checkout.customerId,
        status: "paid",
        paymentStatus: "paid",
        currency: checkout.currency,
        subtotalCents: checkout.subtotalCents,
        feeCents,
        totalCents: checkout.totalCents,
        netCents: checkout.totalCents - feeCents,
        attribution: checkout.attribution,
        lastLifecycleEventAt: occurredAt,
      }).returning();

      const insertedItems = [];
      const entitlements = [];
      const licenses = [];
      const deliveries = [];
      const fulfillments = [];
      const plaintextLicenses: Array<{ lineId: string; licenseId: string; licenseKey: string }> = [];
      const plaintextDeliveryTokens: Array<{ lineId: string; deliveryId: string; token: string }> = [];
      const subscriptionRows = [];

      for (const line of lines) {
        const quantity = Number(line.quantity);
        const [item] = await tx.insert(commerceOrderItems).values({
          orderDbId: order.id,
          userId,
          businessId: checkout.businessId,
          lineId: String(line.lineId),
          productId: String(line.productId),
          variantId: line.variantId ? String(line.variantId) : null,
          itemType: String(line.itemType),
          title: String(line.title),
          quantity,
          unitAmountCents: Number(line.unitAmountCents),
          totalAmountCents: Number(line.totalAmountCents),
          deliveryState: ["digital", "physical"].includes(String(line.itemType)) ? "pending" : "not_required",
          supplierSku: line.supplierSku ? String(line.supplierSku) : null,
          billingInterval: line.billingInterval ? String(line.billingInterval) : null,
          metadata: { seats: line.seats ?? quantity },
        }).returning();
        insertedItems.push(item);

        if (line.itemType === "physical") {
          const inventory = await loadInventoryForUpdate(tx, checkout.businessId, String(line.productId), line.variantId ? String(line.variantId) : null);
          if (!inventory || inventory.reserved < quantity || inventory.onHand < quantity) fail(409, `Inventory reservation is no longer valid for ${String(line.productId)}`);
          const nextReserved = inventory.reserved - quantity;
          const nextOnHand = inventory.onHand - quantity;
          await tx.update(commerceInventoryItems).set({ reserved: nextReserved, onHand: nextOnHand, version: inventory.version + 1, updatedAt: new Date() })
            .where(eq(commerceInventoryItems.id, inventory.id));
          await insertInventoryMovement(tx, {
            userId,
            businessId: checkout.businessId,
            inventoryDbId: inventory.id,
            movementKey: `commit:${input.paymentKey}:${String(line.lineId)}`,
            movementType: "commit",
            quantity,
            onHandBefore: inventory.onHand,
            onHandAfter: nextOnHand,
            reservedBefore: inventory.reserved,
            reservedAfter: nextReserved,
            orderDbId: order.id,
            metadata: { paymentKey: input.paymentKey, lineId: line.lineId },
          });
          const [fulfillment] = await tx.insert(commerceFulfillments).values({
            fulfillmentId: publicId("fulfillment"),
            userId,
            businessId: checkout.businessId,
            orderDbId: order.id,
            orderItemDbId: item.id,
            status: "pending",
            quantity,
            metadata: { supplierSku: line.supplierSku ?? null },
          }).returning();
          fulfillments.push(fulfillment);
        }

        let subscriptionContractId: string | null = null;
        if (line.itemType === "subscription") {
          const interval = String(line.billingInterval ?? "monthly");
          const [subscription] = await tx.insert(subscriptionContracts).values({
            contractId: publicId("sub"),
            userId,
            businessId: checkout.businessId,
            customerId: checkout.customerId,
            offerId: checkout.offerId,
            status: "active",
            planTitle: String(line.title),
            amount: Number(line.totalAmountCents) / 100,
            currency: checkout.currency,
            billingInterval: interval,
            currentPeriodStart: occurredAt,
            currentPeriodEnd: addBillingInterval(occurredAt, interval),
            renewalMetadata: {
              commerceLifecycle: true,
              amountCents: Number(line.totalAmountCents),
              lastLifecycleEventAt: occurredAt.toISOString(),
            },
            metadata: { commerceLifecycle: true, orderId: order.orderId, lineId: line.lineId },
          }).returning();
          subscriptionRows.push(subscription);
          subscriptionContractId = subscription.contractId;
        }

        if (line.itemType !== "physical") {
          const [entitlement] = await tx.insert(commerceEntitlements).values({
            entitlementId: publicId("ent"),
            userId,
            businessId: checkout.businessId,
            customerId: checkout.customerId,
            orderDbId: order.id,
            orderItemDbId: item.id,
            subscriptionContractId,
            scopeType: String(line.itemType),
            scopeId: subscriptionContractId ?? String(line.productId),
            status: "active",
            activatedAt: occurredAt,
          }).returning();
          entitlements.push(entitlement);

          if (line.itemType === "license") {
            const licenseKey = secret("lic");
            const [license] = await tx.insert(commerceLicenses).values({
              licenseId: publicId("license"),
              keyHash: sha256(licenseKey),
              userId,
              businessId: checkout.businessId,
              customerId: checkout.customerId,
              orderItemDbId: item.id,
              entitlementDbId: entitlement.id,
              productId: String(line.productId),
              seats: Number(line.seats ?? 1),
              status: "active",
            }).returning();
            licenses.push(license);
            plaintextLicenses.push({ lineId: String(line.lineId), licenseId: license.licenseId, licenseKey });
          }

          if (line.itemType === "digital") {
            const token = secret("delivery");
            const [delivery] = await tx.insert(commerceDigitalDeliveries).values({
              deliveryId: publicId("delivery"),
              tokenHash: sha256(token),
              userId,
              businessId: checkout.businessId,
              customerId: checkout.customerId,
              orderDbId: order.id,
              orderItemDbId: item.id,
              entitlementDbId: entitlement.id,
              artifactLabel: String(line.title),
              contentDigest: sha256(`${order.orderId}:${String(line.lineId)}:${String(line.productId)}`),
              status: "available",
            }).returning();
            deliveries.push(delivery);
            plaintextDeliveryTokens.push({ lineId: String(line.lineId), deliveryId: delivery.deliveryId, token });
          }
        }
      }

      await refreshOrderDeliveryStatus(tx, order.id);
      const [currentOrder] = await tx.select().from(commerceOrders).where(eq(commerceOrders.id, order.id)).limit(1);
      if (currentOrder) Object.assign(order, currentOrder);
      const attribution = objectValue(order.attribution);
      await insertLedgerEntry(tx, {
        userId,
        businessId: checkout.businessId,
        entryKey: `sale:${input.paymentKey}`,
        entryType: "sale",
        amountCents: checkout.totalCents,
        currency: checkout.currency,
        orderDbId: order.id,
        customerId: checkout.customerId,
        attribution,
        occurredAt,
        metadata: { paymentKey: input.paymentKey },
      });
      if (feeCents > 0) await insertLedgerEntry(tx, {
        userId,
        businessId: checkout.businessId,
        entryKey: `processor_fee:${input.paymentKey}`,
        entryType: "processor_fee",
        amountCents: -feeCents,
        currency: checkout.currency,
        orderDbId: order.id,
        customerId: checkout.customerId,
        attribution,
        occurredAt,
        metadata: { paymentKey: input.paymentKey },
      });
      // Settlement rows record payment-provider settlement separately; ledger
      // entries remain the additive economic effects (gross sale less fees).
      const [settlement] = await tx.insert(commerceSettlements).values({
        settlementId: publicId("settlement"),
        userId,
        businessId: checkout.businessId,
        orderDbId: order.id,
        grossCents: checkout.totalCents,
        feeCents,
        netCents: checkout.totalCents - feeCents,
        currency: checkout.currency,
        providerReference: input.paymentKey,
        attribution,
        status: "settled",
        settledAt: occurredAt,
      }).returning();
      await insertEventRow(tx, {
        userId,
        businessId: checkout.businessId,
        eventKey: paymentEventKey,
        eventType: "payment_succeeded",
        status: "processed",
        orderDbId: order.id,
        customerId: checkout.customerId,
        payload: { paymentKey: input.paymentKey, checkoutId: checkout.checkoutId },
        occurredAt,
      });
      const [updatedCheckout] = await tx.update(commerceCheckoutSessions).set({
        status: "completed",
        feeCents,
        completedAt: occurredAt,
        metadata: { ...existingMetadata, paymentKey: input.paymentKey, completionFingerprint },
        updatedAt: new Date(),
      }).where(eq(commerceCheckoutSessions.id, checkout.id)).returning();

      return {
        duplicate: false,
        checkout: updatedCheckout,
        order,
        items: insertedItems,
        entitlements,
        licenses: licenses.map(({ keyHash: _keyHash, ...license }) => license),
        deliveries: deliveries.map(({ tokenHash: _tokenHash, ...delivery }) => delivery),
        fulfillments,
        subscriptions: subscriptionRows,
        settlement,
        licenseKeys: plaintextLicenses,
        deliveryTokens: plaintextDeliveryTokens,
      };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function cancelCommerceCheckout(userId: number, checkoutId: string) {
  try {
    return await db.transaction(async (tx) => {
      const [checkout] = await tx.select().from(commerceCheckoutSessions).where(and(
        eq(commerceCheckoutSessions.userId, userId),
        eq(commerceCheckoutSessions.checkoutId, checkoutId),
      )).limit(1).for("update");
      if (!checkout) fail(404, "Checkout not found");
      await lockCheckout(tx, checkout.id);
      const [existingOrder] = await tx.select().from(commerceOrders).where(eq(commerceOrders.checkoutDbId, checkout.id)).limit(1);
      if (existingOrder) fail(409, "Checkout is already completed");
      if (checkout.status === "cancelled") return { duplicate: true, checkout };
      if (checkout.status !== "open" && checkout.status !== "expired") fail(409, `Checkout is ${checkout.status}`);
      const releasedMovements = checkout.status === "open"
        ? await releaseCheckoutReservations(tx, userId, checkout, `cancelled:${checkout.checkoutId}`)
        : [];
      const [updatedCheckout] = await tx.update(commerceCheckoutSessions).set({ status: "cancelled", updatedAt: new Date() })
        .where(eq(commerceCheckoutSessions.id, checkout.id)).returning();
      return { duplicate: false, checkout: updatedCheckout, releasedMovements };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

async function loadOrderForUpdate(tx: any, userId: number, orderId: string): Promise<typeof commerceOrders.$inferSelect> {
  const [order] = await tx.select().from(commerceOrders).where(and(
    eq(commerceOrders.userId, userId),
    eq(commerceOrders.orderId, orderId),
  )).limit(1).for("update");
  if (!order) fail(404, "Order not found");
  return order;
}

async function loadSubscriptionForUpdate(tx: any, userId: number, contractId: string): Promise<typeof subscriptionContracts.$inferSelect> {
  const [subscription] = await tx.select().from(subscriptionContracts).where(and(
    eq(subscriptionContracts.userId, userId),
    eq(subscriptionContracts.contractId, contractId),
  )).limit(1).for("update");
  if (!subscription) fail(404, "Subscription not found");
  return subscription;
}

export async function ingestCommerceEvent(userId: number, input: {
  businessId: number;
  eventKey: string;
  eventType: CommerceEventType;
  occurredAt?: Date;
  orderId?: string;
  subscriptionContractId?: string;
  amountCents?: number;
  feeCents?: number;
  currency?: string;
  outcome?: "won" | "lost";
  fulfillmentId?: string;
  fulfillmentStatus?: CommerceFulfillmentStatus;
  trackingReference?: string;
  returnId?: string;
  reason?: string;
  revokeAccess?: boolean;
}) {
  try {
    await requireOwnedBusiness(userId, input.businessId);
    const occurredAt = occurredDate(input.occurredAt);
    if (input.returnId && input.eventType !== "refund_succeeded") fail(400, "returnId is only valid for refund events");
    return await db.transaction(async (tx) => {
      await lockBusiness(tx, userId, input.businessId);
      const payload = { ...input };
      const existing = await findEvent(tx, input.businessId, input.eventKey);
      if (existing) {
        if (stableJson(existing.payload) !== stableJson(payload)) fail(409, "Commerce event key is already used with different input");
        return { duplicate: true, event: existing, ignored: existing.status === "ignored_stale" };
      }

      let order: typeof commerceOrders.$inferSelect | null = null;
      let subscription: typeof subscriptionContracts.$inferSelect | null = null;
      let ignored = false;
      let resultDetails: Record<string, unknown> = {};

      if (input.eventType === "fulfillment_update") {
        if (!input.fulfillmentStatus) fail(400, "fulfillmentStatus is required");
        let fulfillment = null as typeof commerceFulfillments.$inferSelect | null;
        if (input.fulfillmentId) {
          const [row] = await tx.select().from(commerceFulfillments).where(and(
            eq(commerceFulfillments.userId, userId),
            eq(commerceFulfillments.businessId, input.businessId),
            eq(commerceFulfillments.fulfillmentId, input.fulfillmentId),
          )).limit(1).for("update");
          fulfillment = row ?? null;
        } else if (input.orderId) {
          order = await loadOrderForUpdate(tx, userId, input.orderId);
          if (order.businessId !== input.businessId) fail(404, "Order not found");
          const [row] = await tx.select().from(commerceFulfillments).where(and(
            eq(commerceFulfillments.orderDbId, order.id),
            eq(commerceFulfillments.userId, userId),
          )).limit(1).for("update");
          fulfillment = row ?? null;
        }
        if (!fulfillment) fail(404, "Fulfillment not found");
        order ??= (await tx.select().from(commerceOrders).where(eq(commerceOrders.id, fulfillment.orderDbId)).limit(1))[0] ?? null;
        ignored = isStale(occurredAt, fulfillment.lastEventAt);
        if (!ignored) {
          await tx.update(commerceFulfillments).set({
            status: input.fulfillmentStatus,
            trackingReference: input.trackingReference ?? fulfillment.trackingReference,
            lastEventKey: input.eventKey,
            lastEventAt: occurredAt,
            uncertaintyReason: input.fulfillmentStatus === "uncertain" ? input.reason ?? "supplier outcome uncertain" : null,
            updatedAt: new Date(),
          }).where(eq(commerceFulfillments.id, fulfillment.id));
          if (input.fulfillmentStatus === "delivered" && fulfillment.orderItemDbId) {
            await tx.update(commerceOrderItems).set({ deliveryState: "delivered" }).where(eq(commerceOrderItems.id, fulfillment.orderItemDbId));
            await refreshOrderDeliveryStatus(tx, fulfillment.orderDbId);
          }
          resultDetails = { fulfillmentId: fulfillment.fulfillmentId, fulfillmentStatus: input.fulfillmentStatus };
        } else {
          resultDetails = { fulfillmentId: fulfillment.fulfillmentId, ignoredReason: "stale_fulfillment_event" };
        }
      } else if (["dispute_opened", "dispute_closed", "refund_succeeded"].includes(input.eventType)) {
        if (!input.orderId) fail(400, "orderId is required");
        order = await loadOrderForUpdate(tx, userId, input.orderId);
        if (order.businessId !== input.businessId) fail(404, "Order not found");
        ignored = isStale(occurredAt, order.lastLifecycleEventAt);
        if (!ignored) {
          if (order.status === "refunded") fail(409, "Order is already refunded");
          if (input.currency && normalizeCurrency(input.currency) !== order.currency) fail(409, "Event currency does not match the order currency");
          const amountCents = input.amountCents ?? order.totalCents;
          if (amountCents < 0 || amountCents > order.totalCents) fail(400, "amountCents must be between zero and the order total");
          if (input.eventType === "dispute_opened") {
            await tx.update(commerceOrders).set({ status: "disputed", paymentStatus: "disputed", lastLifecycleEventAt: occurredAt, updatedAt: new Date() }).where(eq(commerceOrders.id, order.id));
            await setOrderAccessHold(tx, order.id, "dispute", true, occurredAt);
            await insertLedgerEntry(tx, {
              userId,
              businessId: input.businessId,
              entryKey: `dispute_hold:${input.eventKey}`,
              entryType: "dispute_hold",
              amountCents: 0,
              currency: order.currency,
              orderDbId: order.id,
              customerId: order.customerId,
              attribution: objectValue(order.attribution),
              occurredAt,
            });
            resultDetails = { access: "suspended", amountCents };
          } else if (input.eventType === "dispute_closed") {
            const outcome = input.outcome ?? "lost";
            const reversalRows = await tx.select({ amountCents: commerceLedgerEntries.amountCents }).from(commerceLedgerEntries)
              .where(and(eq(commerceLedgerEntries.orderDbId, order.id), inArray(commerceLedgerEntries.entryType, ["refund", "chargeback"])));
            const alreadyReversedCents = reversalRows.reduce((sum: number, row: { amountCents: number }) => sum + Math.max(0, -row.amountCents), 0);
            if (outcome === "won") {
              const postDisputeStatus = alreadyReversedCents > 0 ? "partially_refunded" : "paid";
              await tx.update(commerceOrders).set({ status: postDisputeStatus, paymentStatus: postDisputeStatus, lastLifecycleEventAt: occurredAt, updatedAt: new Date() }).where(eq(commerceOrders.id, order.id));
              await setOrderAccessHold(tx, order.id, "dispute", false, occurredAt);
              await insertLedgerEntry(tx, {
                userId,
                businessId: input.businessId,
                entryKey: `dispute_release:${input.eventKey}`,
                entryType: "dispute_release",
                amountCents: 0,
                currency: order.currency,
                orderDbId: order.id,
                customerId: order.customerId,
                attribution: objectValue(order.attribution),
                occurredAt,
              });
            } else {
              if (alreadyReversedCents + amountCents > order.totalCents) fail(409, "Dispute loss would exceed the remaining order total");
              const totalReversedCents = alreadyReversedCents + amountCents;
              const fullLoss = totalReversedCents >= order.totalCents;
              await tx.update(commerceOrders).set({ status: fullLoss ? "refunded" : "partially_refunded", paymentStatus: "dispute_lost", lastLifecycleEventAt: occurredAt, updatedAt: new Date() }).where(eq(commerceOrders.id, order.id));
              if (fullLoss || input.revokeAccess) await updateOrderAccess(tx, order.id, "revoked", occurredAt);
              await insertLedgerEntry(tx, {
                userId,
                businessId: input.businessId,
                entryKey: `chargeback:${input.eventKey}`,
                entryType: "chargeback",
                amountCents: -amountCents,
                currency: order.currency,
                orderDbId: order.id,
                customerId: order.customerId,
                attribution: objectValue(order.attribution),
                occurredAt,
              });
            }
            resultDetails = { outcome, amountCents, access: await orderAccessSummary(tx, order.id) };
          } else {
            const refundRows = await tx.select({ amountCents: commerceLedgerEntries.amountCents }).from(commerceLedgerEntries)
              .where(and(eq(commerceLedgerEntries.orderDbId, order.id), inArray(commerceLedgerEntries.entryType, ["refund", "chargeback"])));
            const alreadyReturnedCents = refundRows.reduce((sum: number, row: { amountCents: number }) => sum + Math.max(0, -row.amountCents), 0);
            if (alreadyReturnedCents + amountCents > order.totalCents) fail(409, "Refund events would exceed the order total");
            const fullRefund = alreadyReturnedCents + amountCents >= order.totalCents;
            await tx.update(commerceOrders).set({
              status: fullRefund ? "refunded" : "partially_refunded",
              paymentStatus: fullRefund ? "refunded" : "partially_refunded",
              lastLifecycleEventAt: occurredAt,
              updatedAt: new Date(),
            }).where(eq(commerceOrders.id, order.id));
            if (fullRefund || input.revokeAccess) await updateOrderAccess(tx, order.id, "revoked", occurredAt);
            if (input.returnId) {
              const [targetReturn] = await tx.select().from(commerceReturns).where(and(
                eq(commerceReturns.orderDbId, order.id),
                eq(commerceReturns.businessId, input.businessId),
                eq(commerceReturns.returnId, input.returnId),
              )).limit(1);
              if (!targetReturn) fail(404, "Return not found");
              await tx.update(commerceReturns).set({ refundedAt: occurredAt, status: "refunded", updatedAt: new Date() })
                .where(eq(commerceReturns.id, targetReturn.id));
            } else if (fullRefund) {
              await tx.update(commerceReturns).set({ refundedAt: occurredAt, status: "refunded", updatedAt: new Date() })
                .where(and(eq(commerceReturns.orderDbId, order.id), eq(commerceReturns.businessId, input.businessId)));
            }
            await insertLedgerEntry(tx, {
              userId,
              businessId: input.businessId,
              entryKey: `refund:${input.eventKey}`,
              entryType: "refund",
              amountCents: -amountCents,
              currency: order.currency,
              orderDbId: order.id,
              customerId: order.customerId,
              attribution: objectValue(order.attribution),
              occurredAt,
            });
            resultDetails = { fullRefund, amountCents, accessRevoked: fullRefund || !!input.revokeAccess };
          }
          if (!input.eventType.startsWith("fulfillment")) {
            await tx.update(commerceOrders).set({ lastLifecycleEventAt: occurredAt }).where(eq(commerceOrders.id, order.id));
          }
        } else {
          resultDetails = { ignoredReason: "stale_order_event" };
        }
      } else {
        if (!input.subscriptionContractId) fail(400, "subscriptionContractId is required");
        subscription = await loadSubscriptionForUpdate(tx, userId, input.subscriptionContractId);
        if (subscription.businessId !== input.businessId) fail(404, "Subscription not found");
        const renewalMetadata = objectValue(subscription.renewalMetadata);
        const lastEventAt = metadataDate(renewalMetadata, "lastLifecycleEventAt");
        ignored = isStale(occurredAt, lastEventAt);
        if (!ignored && ["cancelled", "expired"].includes(subscription.status) && ["renewal_succeeded", "renewal_failed"].includes(input.eventType)) {
          fail(409, `Subscription is ${subscription.status}`);
        }
        if (!ignored) {
          const amountCents = input.amountCents ?? Number(renewalMetadata.amountCents ?? Math.round(Number(subscription.amount ?? 0) * 100));
          const feeCents = input.feeCents ?? 0;
          if (input.currency && normalizeCurrency(input.currency) !== subscription.currency) fail(409, "Event currency does not match the subscription currency");
          const nextMetadata = { ...renewalMetadata, lastLifecycleEventAt: occurredAt.toISOString() };
          if (input.eventType === "renewal_succeeded") {
            if (amountCents <= 0 || feeCents < 0 || feeCents > amountCents) fail(400, "Renewal amount/fee is invalid");
            await tx.update(subscriptionContracts).set({
              status: "active",
              currentPeriodStart: occurredAt,
              currentPeriodEnd: addBillingInterval(occurredAt, subscription.billingInterval ?? "monthly"),
              renewalMetadata: { ...nextMetadata, amountCents },
              updatedAt: new Date(),
            }).where(eq(subscriptionContracts.id, subscription.id));
            await setSubscriptionAccessHold(tx, subscription.contractId, "subscription", false, occurredAt);
            await insertLedgerEntry(tx, {
              userId,
              businessId: input.businessId,
              entryKey: `renewal_sale:${input.eventKey}`,
              entryType: "renewal_sale",
              amountCents,
              currency: subscription.currency ?? "USD",
              subscriptionContractId: subscription.contractId,
              customerId: subscription.customerId,
              occurredAt,
              metadata: { renewal: true },
            });
            if (feeCents > 0) await insertLedgerEntry(tx, {
              userId,
              businessId: input.businessId,
              entryKey: `renewal_fee:${input.eventKey}`,
              entryType: "processor_fee",
              amountCents: -feeCents,
              currency: subscription.currency ?? "USD",
              subscriptionContractId: subscription.contractId,
              customerId: subscription.customerId,
              occurredAt,
              metadata: { renewal: true },
            });
            // Settlement rows record provider settlement separately; renewal
            // sale and fee ledger entries are the additive economic effects.
            await tx.insert(commerceSettlements).values({
              settlementId: publicId("settlement"),
              userId,
              businessId: input.businessId,
              subscriptionContractId: subscription.contractId,
              grossCents: amountCents,
              feeCents,
              netCents: amountCents - feeCents,
              currency: subscription.currency ?? "USD",
              providerReference: input.eventKey,
              status: "settled",
              settledAt: occurredAt,
              metadata: { renewal: true },
            }).onConflictDoNothing();
            const accessRows = await tx.select({ status: commerceEntitlements.status }).from(commerceEntitlements)
              .where(eq(commerceEntitlements.subscriptionContractId, subscription.contractId));
            const access = accessRows.some((row: { status: string }) => row.status === "suspended") ? "suspended" : accessRows.length > 0 && accessRows.every((row: { status: string }) => row.status === "active") ? "active" : "inactive";
            resultDetails = { subscriptionStatus: "active", amountCents, access };
          } else if (input.eventType === "renewal_failed") {
            await tx.update(subscriptionContracts).set({ status: "past_due", renewalMetadata: nextMetadata, updatedAt: new Date() }).where(eq(subscriptionContracts.id, subscription.id));
            await setSubscriptionAccessHold(tx, subscription.contractId, "subscription", true, occurredAt);
            await insertLedgerEntry(tx, {
              userId,
              businessId: input.businessId,
              entryKey: `renewal_failed:${input.eventKey}`,
              entryType: "renewal_failure",
              amountCents: 0,
              currency: subscription.currency ?? "USD",
              subscriptionContractId: subscription.contractId,
              customerId: subscription.customerId,
              occurredAt,
              metadata: { reason: input.reason ?? null },
            });
            resultDetails = { subscriptionStatus: "past_due", access: "suspended" };
          } else if (input.eventType === "cancellation") {
            await tx.update(subscriptionContracts).set({
              status: "cancelled",
              cancelledAt: occurredAt,
              cancellationReason: input.reason ?? null,
              renewalMetadata: nextMetadata,
              updatedAt: new Date(),
            }).where(eq(subscriptionContracts.id, subscription.id));
            await updateSubscriptionAccess(tx, subscription.contractId, "cancelled", occurredAt);
            await insertLedgerEntry(tx, {
              userId,
              businessId: input.businessId,
              entryKey: `cancellation:${input.eventKey}`,
              entryType: "cancellation",
              amountCents: 0,
              currency: subscription.currency ?? "USD",
              subscriptionContractId: subscription.contractId,
              customerId: subscription.customerId,
              occurredAt,
              metadata: { reason: input.reason ?? null },
            });
            resultDetails = { subscriptionStatus: "cancelled", access: "cancelled" };
          }
        } else {
          resultDetails = { ignoredReason: "stale_subscription_event" };
        }
      }

      const event = await insertEventRow(tx, {
        userId,
        businessId: input.businessId,
        eventKey: input.eventKey,
        eventType: input.eventType,
        status: ignored ? "ignored_stale" : "processed",
        orderDbId: order?.id ?? null,
        subscriptionContractId: input.subscriptionContractId ?? subscription?.contractId ?? null,
        customerId: order?.customerId ?? subscription?.customerId ?? null,
        payload,
        occurredAt,
      });
      return { duplicate: false, ignored, event, ...resultDetails };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function recordCommerceUsage(userId: number, input: {
  businessId: number;
  customerId: string;
  subscriptionContractId?: string;
  entitlementId?: string;
  idempotencyKey: string;
  metric: string;
  quantity: number;
  unitAmountCents: number;
  currency: string;
  occurredAt?: Date;
}) {
  try {
    await requireOwnedBusiness(userId, input.businessId);
    const occurredAt = occurredDate(input.occurredAt);
    const usageFingerprint = requestFingerprint({
      customerId: input.customerId,
      subscriptionContractId: input.subscriptionContractId ?? null,
      entitlementId: input.entitlementId ?? null,
      metric: input.metric,
      quantity: input.quantity,
      unitAmountCents: input.unitAmountCents,
      currency: normalizeCurrency(input.currency),
      occurredAt: input.occurredAt ?? null,
    });
    return await db.transaction(async (tx) => {
      await lockBusiness(tx, userId, input.businessId);
      const [existing] = await tx.select().from(commerceUsageEvents).where(and(
        eq(commerceUsageEvents.businessId, input.businessId),
        eq(commerceUsageEvents.idempotencyKey, input.idempotencyKey),
      )).limit(1);
      if (existing) {
        if (objectValue(existing.metadata).requestFingerprint !== usageFingerprint) fail(409, "Usage idempotency key is already used with different input");
        return { duplicate: true, usageEvent: existing };
      }
      let entitlement = null as typeof commerceEntitlements.$inferSelect | null;
      let subscription = null as typeof subscriptionContracts.$inferSelect | null;
      const currency = normalizeCurrency(input.currency);
      if (input.entitlementId) {
        const [row] = await tx.select().from(commerceEntitlements).where(and(
          eq(commerceEntitlements.userId, userId),
          eq(commerceEntitlements.businessId, input.businessId),
          eq(commerceEntitlements.entitlementId, input.entitlementId),
        )).limit(1);
        if (!row) fail(404, "Entitlement not found");
        entitlement = row;
      }
      if (input.subscriptionContractId) {
        const [subscriptionRow] = await tx.select().from(subscriptionContracts).where(and(
          eq(subscriptionContracts.userId, userId),
          eq(subscriptionContracts.businessId, input.businessId),
          eq(subscriptionContracts.contractId, input.subscriptionContractId),
        )).limit(1);
        if (!subscriptionRow) fail(404, "Subscription not found");
        subscription = subscriptionRow;
      }
      if (!entitlement && !subscription) fail(400, "subscriptionContractId or entitlementId is required");
      if (entitlement && entitlement.customerId !== input.customerId) fail(409, "Usage customer does not match the entitlement");
      if (entitlement && subscription && entitlement.subscriptionContractId && entitlement.subscriptionContractId !== subscription.contractId) {
        fail(409, "Usage subscription does not match the entitlement");
      }
      if (subscription?.currency && normalizeCurrency(subscription.currency) !== currency) fail(409, "Usage currency does not match the subscription currency");
      if (entitlement) {
        if (entitlement.activatedAt && occurredAt.getTime() < entitlement.activatedAt.getTime()) fail(409, "Usage occurred before access activation");
        const endedAt = entitlement.revokedAt ?? entitlement.cancelledAt;
        if (endedAt && occurredAt.getTime() >= endedAt.getTime()) fail(409, "Usage occurred after access ended");
        if (entitlement.status === "suspended" && entitlement.suspendedAt && occurredAt.getTime() >= entitlement.suspendedAt.getTime()) {
          fail(409, "Usage occurred while access was suspended");
        }
      }
      const amountCents = input.quantity * input.unitAmountCents;
      if (!Number.isSafeInteger(amountCents) || amountCents > MAX_LEDGER_CENTS) fail(400, "Usage amount exceeds the supported exact-cent ledger limit");
      const [usageEvent] = await tx.insert(commerceUsageEvents).values({
        userId,
        businessId: input.businessId,
        customerId: input.customerId,
        subscriptionContractId: input.subscriptionContractId ?? entitlement?.subscriptionContractId ?? null,
        entitlementDbId: entitlement?.id ?? null,
        idempotencyKey: input.idempotencyKey,
        metric: input.metric,
        quantity: input.quantity,
        unitAmountCents: input.unitAmountCents,
        amountCents,
        currency,
        occurredAt,
        metadata: { requestFingerprint: usageFingerprint },
      }).returning();
      await insertLedgerEntry(tx, {
        userId,
        businessId: input.businessId,
        entryKey: `usage:${input.idempotencyKey}`,
        entryType: "usage_accrual",
        amountCents,
        currency,
        subscriptionContractId: usageEvent.subscriptionContractId,
        customerId: input.customerId,
        occurredAt,
        metadata: { metric: input.metric, quantity: input.quantity },
      });
      return { duplicate: false, usageEvent, amountCents };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function activateCommerceLicense(userId: number, input: {
  licenseKey: string;
  activationKey: string;
  deviceFingerprint: string;
}) {
  try {
    return await db.transaction(async (tx) => {
      const keyHash = sha256(input.licenseKey);
      const [license] = await tx.select().from(commerceLicenses).where(and(
        eq(commerceLicenses.userId, userId),
        eq(commerceLicenses.keyHash, keyHash),
      )).limit(1).for("update");
      if (!license) fail(404, "License not found");
      if (license.status !== "active") fail(409, `License is ${license.status}`);
      const [existing] = await tx.select().from(commerceLicenseActivations).where(and(
        eq(commerceLicenseActivations.licenseDbId, license.id),
        eq(commerceLicenseActivations.activationKey, input.activationKey),
      )).limit(1);
      if (existing) {
        if (existing.deviceFingerprint !== input.deviceFingerprint) fail(409, "Activation key is already bound to a different device");
        return { duplicate: true, activation: existing, license };
      }
      const [deviceActivation] = await tx.select().from(commerceLicenseActivations).where(and(
        eq(commerceLicenseActivations.licenseDbId, license.id),
        eq(commerceLicenseActivations.deviceFingerprint, input.deviceFingerprint),
      )).limit(1);
      if (deviceActivation) fail(409, "Device is already activated with a different activation key");
      const activeActivations = await tx.select({ count: sql<number>`count(*)` }).from(commerceLicenseActivations).where(and(
        eq(commerceLicenseActivations.licenseDbId, license.id),
        eq(commerceLicenseActivations.status, "active"),
      ));
      if (Number(activeActivations[0]?.count ?? 0) >= license.seats) fail(409, "License seat limit reached");
      const [activation] = await tx.insert(commerceLicenseActivations).values({
        licenseDbId: license.id,
        userId,
        businessId: license.businessId,
        customerId: license.customerId,
        activationKey: input.activationKey,
        deviceFingerprint: input.deviceFingerprint,
      }).returning();
      return { duplicate: false, activation, license };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function deliverCommerceDigital(userId: number, deliveryId: string, input: { token: string; deliveredAt?: Date }) {
  try {
    const deliveredAt = occurredDate(input.deliveredAt);
    return await db.transaction(async (tx) => {
      const [delivery] = await tx.select().from(commerceDigitalDeliveries).where(and(
        eq(commerceDigitalDeliveries.userId, userId),
        eq(commerceDigitalDeliveries.deliveryId, deliveryId),
      )).limit(1).for("update");
      if (!delivery) fail(404, "Digital delivery not found");
      if (delivery.tokenHash !== sha256(input.token)) fail(403, "Invalid delivery token");
      if (!["available", "delivered"].includes(delivery.status)) fail(409, `Digital delivery is ${delivery.status}`);
      const duplicate = delivery.deliveryCount > 0;
      if (duplicate) return { duplicate: true, delivery };
      const [updated] = await tx.update(commerceDigitalDeliveries).set({
        status: "delivered",
        deliveryCount: 1,
        firstDeliveredAt: deliveredAt,
        updatedAt: new Date(),
      }).where(eq(commerceDigitalDeliveries.id, delivery.id)).returning();
      if (delivery.orderItemDbId) {
        await tx.update(commerceOrderItems).set({ deliveryState: "delivered" }).where(eq(commerceOrderItems.id, delivery.orderItemDbId));
      }
      if (delivery.orderDbId) await refreshOrderDeliveryStatus(tx, delivery.orderDbId);
      return { duplicate, delivery: updated };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function createCommerceReturn(userId: number, input: {
  businessId: number;
  orderId: string;
  lineId: string;
  idempotencyKey: string;
  quantity: number;
  amountCents?: number;
  restock?: boolean;
  revokeAccess?: boolean;
  occurredAt?: Date;
}) {
  try {
    await requireOwnedBusiness(userId, input.businessId);
    const occurredAt = occurredDate(input.occurredAt);
    const returnFingerprint = requestFingerprint({
      orderId: input.orderId,
      lineId: input.lineId,
      quantity: input.quantity,
      amountCents: input.amountCents ?? null,
      restock: input.restock ?? false,
      revokeAccess: input.revokeAccess ?? (input.restock ? true : false),
      occurredAt: input.occurredAt ?? null,
    });
    return await db.transaction(async (tx) => {
      await lockBusiness(tx, userId, input.businessId);
      const [existing] = await tx.select().from(commerceReturns).where(and(
        eq(commerceReturns.businessId, input.businessId),
        eq(commerceReturns.idempotencyKey, input.idempotencyKey),
      )).limit(1);
      if (existing) {
        if (objectValue(existing.metadata).requestFingerprint !== returnFingerprint) fail(409, "Return idempotency key is already used with different input");
        return { duplicate: true, return: existing };
      }
      const order = await loadOrderForUpdate(tx, userId, input.orderId);
      if (order.businessId !== input.businessId) fail(404, "Order not found");
      const [item] = await tx.select().from(commerceOrderItems).where(and(
        eq(commerceOrderItems.orderDbId, order.id),
        eq(commerceOrderItems.lineId, input.lineId),
      )).limit(1).for("update");
      if (!item) fail(404, "Order item not found");
      if (input.quantity <= 0 || input.quantity > item.quantity) fail(400, "Return quantity exceeds the purchased quantity");
      const priorReturns = await tx.select({ quantity: commerceReturns.quantity, amountCents: commerceReturns.amountCents }).from(commerceReturns)
        .where(eq(commerceReturns.orderItemDbId, item.id));
      const alreadyReturnedQuantity = priorReturns.reduce((sum: number, row: { quantity: number }) => sum + row.quantity, 0);
      const alreadyReturnedAmountCents = priorReturns.reduce((sum: number, row: { amountCents: number }) => sum + row.amountCents, 0);
      if (alreadyReturnedQuantity + input.quantity > item.quantity) fail(409, "Return quantity would exceed the purchased quantity");
      const amountCents = input.amountCents ?? item.unitAmountCents * input.quantity;
      if (amountCents < 0 || amountCents > item.totalAmountCents) fail(400, "Return amount exceeds the order item total");
      if (alreadyReturnedAmountCents + amountCents > item.totalAmountCents) fail(409, "Return amounts would exceed the order item total");
      let status = "approved";
      let restockedAt: Date | null = null;
      if (input.restock) {
        if (item.itemType !== "physical") fail(409, "Only physical items can be restocked");
        const inventory = await loadInventoryForUpdate(tx, input.businessId, item.productId, item.variantId);
        if (!inventory) fail(409, "Inventory item not found for restock");
        const nextOnHand = inventory.onHand + input.quantity;
        await tx.update(commerceInventoryItems).set({ onHand: nextOnHand, version: inventory.version + 1, updatedAt: new Date() })
          .where(eq(commerceInventoryItems.id, inventory.id));
        const [returnRowForKey] = await tx.insert(commerceReturns).values({
          returnId: publicId("return"),
          userId,
          businessId: input.businessId,
          customerId: order.customerId,
          orderDbId: order.id,
          orderItemDbId: item.id,
          idempotencyKey: input.idempotencyKey,
          quantity: input.quantity,
          amountCents,
          currency: order.currency,
          status: "restocked",
          restock: true,
          restockedAt: occurredAt,
          metadata: { requestFingerprint: returnFingerprint },
        }).returning();
        await insertInventoryMovement(tx, {
          userId,
          businessId: input.businessId,
          inventoryDbId: inventory.id,
          movementKey: `return_restock:${input.idempotencyKey}`,
          movementType: "return_restock",
          quantity: input.quantity,
          onHandBefore: inventory.onHand,
          onHandAfter: nextOnHand,
          reservedBefore: inventory.reserved,
          reservedAfter: inventory.reserved,
          orderDbId: order.id,
          returnDbId: returnRowForKey.id,
          metadata: { lineId: input.lineId },
        });
        status = "restocked";
        restockedAt = occurredAt;
        if (input.revokeAccess !== false) await updateOrderItemAccess(tx, item.id, "revoked", occurredAt);
        return { duplicate: false, return: returnRowForKey, restocked: true };
      }
      const [returnRow] = await tx.insert(commerceReturns).values({
        returnId: publicId("return"),
        userId,
        businessId: input.businessId,
        customerId: order.customerId,
        orderDbId: order.id,
        orderItemDbId: item.id,
        idempotencyKey: input.idempotencyKey,
        quantity: input.quantity,
        amountCents,
        currency: order.currency,
        status,
        restock: false,
        restockedAt,
        metadata: { requestFingerprint: returnFingerprint },
      }).returning();
      if (input.revokeAccess) await updateOrderItemAccess(tx, item.id, "revoked", occurredAt);
      return { duplicate: false, return: returnRow, restocked: false };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function getCommerceOrderDetail(userId: number, orderId: string) {
  const [order] = await db.select().from(commerceOrders).where(and(
    eq(commerceOrders.userId, userId),
    eq(commerceOrders.orderId, orderId),
  )).limit(1);
  if (!order) return null;
  const [items, entitlements, licenses, deliveries, fulfillments, returns, ledgerEntries, settlements, events] = await Promise.all([
    db.select().from(commerceOrderItems).where(eq(commerceOrderItems.orderDbId, order.id)),
    db.select().from(commerceEntitlements).where(eq(commerceEntitlements.orderDbId, order.id)),
    db.select().from(commerceLicenses).where(eq(commerceLicenses.businessId, order.businessId)),
    db.select().from(commerceDigitalDeliveries).where(eq(commerceDigitalDeliveries.orderDbId, order.id)),
    db.select().from(commerceFulfillments).where(eq(commerceFulfillments.orderDbId, order.id)),
    db.select().from(commerceReturns).where(eq(commerceReturns.orderDbId, order.id)),
    db.select().from(commerceLedgerEntries).where(eq(commerceLedgerEntries.orderDbId, order.id)).orderBy(desc(commerceLedgerEntries.postedAt)),
    db.select().from(commerceSettlements).where(eq(commerceSettlements.orderDbId, order.id)),
    db.select().from(commerceLifecycleEvents).where(eq(commerceLifecycleEvents.orderDbId, order.id)).orderBy(desc(commerceLifecycleEvents.processedAt)),
  ]);
  return {
    order,
    items,
    entitlements,
    licenses: licenses.filter((license) => items.some((item) => item.id === license.orderItemDbId)).map(({ keyHash: _keyHash, ...license }) => license),
    deliveries: deliveries.map(({ tokenHash: _tokenHash, ...delivery }) => delivery),
    fulfillments,
    returns,
    ledgerEntries,
    settlements,
    events,
  };
}

export async function getCommerceCustomerAccess(userId: number, businessId: number, customerId: string) {
  if (!(await userOwnsBusiness(userId, businessId))) return { error: "Business not found", status: 404 };
  const [entitlements, licenses, deliveries, subscriptions] = await Promise.all([
    db.select().from(commerceEntitlements).where(and(
      eq(commerceEntitlements.userId, userId),
      eq(commerceEntitlements.businessId, businessId),
      eq(commerceEntitlements.customerId, customerId),
    )),
    db.select().from(commerceLicenses).where(and(
      eq(commerceLicenses.userId, userId),
      eq(commerceLicenses.businessId, businessId),
      eq(commerceLicenses.customerId, customerId),
    )),
    db.select().from(commerceDigitalDeliveries).where(and(
      eq(commerceDigitalDeliveries.userId, userId),
      eq(commerceDigitalDeliveries.businessId, businessId),
      eq(commerceDigitalDeliveries.customerId, customerId),
    )),
    db.select().from(subscriptionContracts).where(and(
      eq(subscriptionContracts.userId, userId),
      eq(subscriptionContracts.businessId, businessId),
      eq(subscriptionContracts.customerId, customerId),
    )),
  ]);
  return {
    entitlements,
    licenses: licenses.map(({ keyHash: _keyHash, ...license }) => license),
    deliveries: deliveries.map(({ tokenHash: _tokenHash, ...delivery }) => delivery),
    subscriptions,
  };
}

export async function getCommerceInventory(userId: number, businessId: number) {
  if (!(await userOwnsBusiness(userId, businessId))) return { error: "Business not found", status: 404 };
  const [items, movements] = await Promise.all([
    db.select().from(commerceInventoryItems).where(and(eq(commerceInventoryItems.userId, userId), eq(commerceInventoryItems.businessId, businessId))),
    db.select().from(commerceInventoryMovements).where(and(eq(commerceInventoryMovements.userId, userId), eq(commerceInventoryMovements.businessId, businessId))).orderBy(desc(commerceInventoryMovements.createdAt)).limit(100),
  ]);
  return { items, movements };
}
