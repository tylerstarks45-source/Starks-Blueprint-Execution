/**
 * Phase 8 / COMMERCE: exact-cent purchase, access, subscription, inventory,
 * supplier, fulfillment, return, settlement and attribution lifecycle.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app";
import {
  db,
  usersTable,
  revenueStreams,
  commerceInventoryItems,
  commerceInventoryMovements,
  commerceLedgerEntries,
  commerceLifecycleEvents,
  commerceSettlements,
  commerceUsageEvents,
} from "@workspace/db";
import { and, eq, inArray, sql } from "drizzle-orm";

let ownerId: number;
let otherId: number;
const as = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!) }` });

beforeAll(async () => {
  const stamp = Date.now();
  const [owner, other] = await db.insert(usersTable).values([
    { email: `p8_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p8_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = owner!.id;
  otherId = other!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId]));
}, 120_000);

function at(minute: number, second = 0): string {
  return new Date(Date.UTC(2026, 0, 10, 12, minute, second)).toISOString();
}

async function createBusiness(name: string) {
  const response = await request(app).post("/api/empire/businesses").set(as(ownerId)).send({ name, typeKey: "agency" });
  expect(response.status).toBe(201);
  return response.body.business.id as number;
}

async function createCustomer(businessId: number, label: string) {
  const response = await request(app).post("/api/customers/profiles").set(as(ownerId)).send({
    businessId,
    entityType: "customer",
    firstName: label,
    lastName: "Buyer",
    email: `${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}@example.test`,
  });
  expect(response.status).toBe(201);
  return response.body.profile.customerId as string;
}

async function createProduct(businessId: number, input: {
  title: string;
  productType: string;
  basePrice: number;
  currency?: string;
  isDigital?: boolean;
  inventoryPolicy?: string;
  sku?: string;
}) {
  const response = await request(app).post("/api/commerce/products").set(as(ownerId)).send({
    businessId,
    title: input.title,
    productType: input.productType,
    basePrice: input.basePrice,
    currency: input.currency ?? "EUR",
    isDigital: input.isDigital ?? false,
    inventoryPolicy: input.inventoryPolicy ?? "unlimited",
    sku: input.sku,
    status: "active",
  });
  expect(response.status).toBe(200);
  expect(response.body.product.status).toBe("active");
  return response.body.product;
}

async function ledgerRows(businessId: number) {
  return db.select().from(commerceLedgerEntries).where(eq(commerceLedgerEntries.businessId, businessId));
}

async function inventoryFor(businessId: number, productId: string, variantId?: string) {
  const [row] = await db.select().from(commerceInventoryItems).where(and(
    eq(commerceInventoryItems.businessId, businessId),
    eq(commerceInventoryItems.productId, productId),
    eq(commerceInventoryItems.variantKey, variantId ?? ""),
  )).limit(1);
  return row;
}

describe("Phase 8 commerce lifecycle", () => {
  it("executes purchase-to-delivery, subscription, inventory, supplier, dispute, refund and settlement flows exactly once", async () => {
    const businessId = await createBusiness("Phase 8 commerce");
    const customerId = await createCustomer(businessId, "Primary");
    const streamId = `stream-p8-${Date.now()}`;
    await db.insert(revenueStreams).values({
      streamId,
      userId: ownerId,
      businessId,
      title: "Lifecycle attributed sales",
      streamType: "digital_products",
      status: "active",
      currency: "EUR",
    });

    const digitalProduct = await createProduct(businessId, { title: "Digital launch pack", productType: "digital", basePrice: 25, isDigital: true, sku: "DIGITAL-PACK" });
    const licenseProduct = await createProduct(businessId, { title: "Automation license", productType: "license", basePrice: 40, isDigital: true, sku: "LICENSE-1" });
    const subscriptionProduct = await createProduct(businessId, { title: "Growth subscription", productType: "software", basePrice: 10, isDigital: true, sku: "SUB-MONTHLY" });
    const physicalProduct = await createProduct(businessId, { title: "Fulfillment kit", productType: "physical", basePrice: 15, inventoryPolicy: "tracked", sku: "KIT-BASE" });
    const usdProduct = await createProduct(businessId, { title: "USD mismatch product", productType: "digital", basePrice: 3, currency: "USD", isDigital: true });
    const fractionalCentProduct = await createProduct(businessId, { title: "Fractional cent product", productType: "digital", basePrice: 1.005, currency: "EUR", isDigital: true });

    const draftProductResponse = await request(app).post("/api/commerce/products").set(as(ownerId)).send({
      businessId,
      title: "Activation path product",
      productType: "digital",
      basePrice: 7,
      currency: "EUR",
      isDigital: true,
    });
    expect(draftProductResponse.status).toBe(200);
    expect(draftProductResponse.body.product.status).toBe("draft");
    const draftProductId = draftProductResponse.body.product.productId as string;
    const draftCheckout = await request(app).post("/api/commerce/checkout-sessions").set(as(ownerId)).send({
      businessId,
      customerId,
      idempotencyKey: "draft-product-checkout",
      currency: "EUR",
      items: [{ productId: draftProductId, itemType: "digital", quantity: 1 }],
    });
    expect(draftCheckout.status).toBe(409);
    const activateProduct = await request(app).post(`/api/commerce/products/${draftProductId}/status`).set(as(ownerId)).send({ businessId, status: "active" });
    expect(activateProduct.status).toBe(200);
    expect(activateProduct.body.product.status).toBe("active");
    const activatedCheckout = await request(app).post("/api/commerce/checkout-sessions").set(as(ownerId)).send({
      businessId,
      customerId,
      idempotencyKey: "activated-product-checkout",
      currency: "EUR",
      items: [{ productId: draftProductId, itemType: "digital", quantity: 1 }],
    });
    expect(activatedCheckout.status).toBe(201);

    const variant = await request(app).post("/api/commerce/variants").set(as(ownerId)).send({
      businessId,
      productId: physicalProduct.productId,
      title: "Large kit",
      sku: "KIT-LARGE",
      price: 16.5,
      currency: "EUR",
      attributes: { size: "large" },
    });
    expect(variant.status).toBe(201);
    const variantId = variant.body.variant.variantId as string;

    const supplier = await request(app).post("/api/commerce/suppliers").set(as(ownerId)).send({
      businessId,
      name: "Typed sandbox supplier",
      stockItems: [
        { supplierSku: "SUP-KIT-LARGE", productId: physicalProduct.productId, variantId, quantity: 2, costCents: 700, currency: "EUR" },
        { supplierSku: "SUP-KIT-LARGE-ALIAS", productId: physicalProduct.productId, variantId, quantity: 0, costCents: 700, currency: "EUR" },
      ],
    });
    expect(supplier.status).toBe(201);
    expect(supplier.body.supplier.adapterType).toBe("typed_sandbox");
    expect((await inventoryFor(businessId, physicalProduct.productId, variantId))?.onHand).toBe(2);

    const physicalCheckout = await request(app).post("/api/commerce/checkout-sessions").set(as(ownerId)).send({
      businessId,
      customerId,
      idempotencyKey: "physical-checkout-a",
      currency: "EUR",
      items: [
        { productId: physicalProduct.productId, variantId, itemType: "physical", quantity: 1, lineId: "physical-line" },
        { productId: physicalProduct.productId, variantId, itemType: "physical", quantity: 1, lineId: "physical-line-split" },
      ],
      attribution: { streamId, channel: "storefront", campaign: "launch", source: "phase8-test" },
    });
    expect(physicalCheckout.status).toBe(201);
    expect(physicalCheckout.body.checkout.totalCents).toBe(3300);
    expect((await inventoryFor(businessId, physicalProduct.productId, variantId))?.reserved).toBe(2);

    const conflictingCheckout = await request(app).post("/api/commerce/checkout-sessions").set(as(ownerId)).send({
      businessId,
      customerId,
      idempotencyKey: "physical-checkout-conflict",
      currency: "EUR",
      items: [{ productId: physicalProduct.productId, variantId, itemType: "physical", quantity: 1 }],
    });
    expect(conflictingCheckout.status).toBe(409);
    expect(conflictingCheckout.body.error).toContain("Inventory conflict");

    const supplierSync = await request(app).post(`/api/commerce/suppliers/${supplier.body.supplier.supplierId}/sync`).set(as(ownerId)).send({
      operationKey: "supplier-sync-1",
      occurredAt: at(1),
      updates: [
        { supplierSku: "SUP-KIT-LARGE", delta: 2 },
        { supplierSku: "SUP-KIT-LARGE-ALIAS", delta: 1 },
      ],
    });
    expect(supplierSync.status).toBe(200);
    expect(supplierSync.body.response).toMatchObject({ genuineStockUpdates: true, adapter: "typed_sandbox" });
    expect(supplierSync.body.response.updates[0]).toMatchObject({ supplierQuantity: 4, inventoryOnHand: 4, inventoryReserved: 2 });
    expect(supplierSync.body.response.updates[1]).toMatchObject({ supplierQuantity: 1, inventoryOnHand: 5, inventoryReserved: 2 });

    const duplicateSync = await request(app).post(`/api/commerce/suppliers/${supplier.body.supplier.supplierId}/sync`).set(as(ownerId)).send({
      operationKey: "supplier-sync-1",
      occurredAt: at(1),
      updates: [
        { supplierSku: "SUP-KIT-LARGE", delta: 2 },
        { supplierSku: "SUP-KIT-LARGE-ALIAS", delta: 1 },
      ],
    });
    expect(duplicateSync.status).toBe(200);
    expect(duplicateSync.body.duplicate).toBe(true);
    const mismatchedSupplierSync = await request(app).post(`/api/commerce/suppliers/${supplier.body.supplier.supplierId}/sync`).set(as(ownerId)).send({
      operationKey: "supplier-sync-1",
      occurredAt: at(1),
      updates: [
        { supplierSku: "SUP-KIT-LARGE", delta: 3 },
        { supplierSku: "SUP-KIT-LARGE-ALIAS", delta: 1 },
      ],
    });
    expect(mismatchedSupplierSync.status).toBe(409);
    expect((await inventoryFor(businessId, physicalProduct.productId, variantId))?.onHand).toBe(5);

    const staleSync = await request(app).post(`/api/commerce/suppliers/${supplier.body.supplier.supplierId}/sync`).set(as(ownerId)).send({
      operationKey: "supplier-sync-stale",
      occurredAt: at(0),
      updates: [{ supplierSku: "SUP-KIT-LARGE", delta: 1 }],
    });
    expect(staleSync.status).toBe(200);
    expect(staleSync.body.ignored).toBe(true);
    expect((await inventoryFor(businessId, physicalProduct.productId, variantId))?.onHand).toBe(5);

    const duplicateSkuSync = await request(app).post(`/api/commerce/suppliers/${supplier.body.supplier.supplierId}/sync`).set(as(ownerId)).send({
      operationKey: "supplier-sync-duplicate-sku",
      occurredAt: at(2),
      updates: [
        { supplierSku: "SUP-KIT-LARGE", delta: 1 },
        { supplierSku: "SUP-KIT-LARGE", delta: 1 },
      ],
    });
    expect(duplicateSkuSync.status).toBe(400);

    const negativeSync = await request(app).post(`/api/commerce/suppliers/${supplier.body.supplier.supplierId}/sync`).set(as(ownerId)).send({
      operationKey: "supplier-sync-negative",
      occurredAt: at(2),
      updates: [{ supplierSku: "SUP-KIT-LARGE", delta: -6 }],
    });
    expect(negativeSync.status).toBe(409);

    const raceCheckoutInput = (key: string) => ({
      businessId,
      customerId,
      idempotencyKey: key,
      currency: "EUR",
      items: [{ productId: physicalProduct.productId, variantId, itemType: "physical", quantity: 2, lineId: `${key}-line` }],
    });
    const [raceOne, raceTwo] = await Promise.all([
      request(app).post("/api/commerce/checkout-sessions").set(as(ownerId)).send(raceCheckoutInput("inventory-race-one")),
      request(app).post("/api/commerce/checkout-sessions").set(as(ownerId)).send(raceCheckoutInput("inventory-race-two")),
    ]);
    expect([raceOne.status, raceTwo.status].sort()).toEqual([201, 409]);
    const winningRaceCheckout = raceOne.status === 201 ? raceOne.body.checkout.checkoutId : raceTwo.body.checkout.checkoutId;
    const cancelRaceWinner = await request(app).post(`/api/commerce/checkout-sessions/${winningRaceCheckout}/cancel`).set(as(ownerId));
    expect(cancelRaceWinner.status).toBe(200);
    expect((await inventoryFor(businessId, physicalProduct.productId, variantId))?.reserved).toBe(2);

    const completePhysical = await request(app).post(`/api/commerce/checkout-sessions/${physicalCheckout.body.checkout.checkoutId}/complete`).set(as(ownerId)).send({
      paymentKey: "physical-payment-1",
      feeCents: 75,
      occurredAt: at(3),
    });
    expect(completePhysical.status).toBe(201);
    const physicalOrderId = completePhysical.body.order.orderId as string;
    expect(completePhysical.body.order).toMatchObject({ totalCents: 3300, feeCents: 75, netCents: 3225, currency: "EUR", fulfillmentStatus: "pending" });
    expect(completePhysical.body.settlement).toMatchObject({ grossCents: 3300, feeCents: 75, netCents: 3225, currency: "EUR", status: "settled" });
    expect((await inventoryFor(businessId, physicalProduct.productId, variantId))).toMatchObject({ onHand: 3, reserved: 0 });

    const fulfillmentId = completePhysical.body.fulfillments[0].fulfillmentId as string;
    const uncertainFulfillment = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "fulfillment-uncertain-1",
      eventType: "fulfillment_update",
      fulfillmentId,
      fulfillmentStatus: "uncertain",
      reason: "supplier acknowledgement timed out",
      occurredAt: at(5),
    });
    expect(uncertainFulfillment.status).toBe(200);
    expect(uncertainFulfillment.body.fulfillmentStatus).toBe("uncertain");
    const duplicateFulfillmentEvent = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "fulfillment-uncertain-1",
      eventType: "fulfillment_update",
      fulfillmentId,
      fulfillmentStatus: "uncertain",
      reason: "supplier acknowledgement timed out",
      occurredAt: at(5),
    });
    expect(duplicateFulfillmentEvent.status).toBe(200);
    expect(duplicateFulfillmentEvent.body.duplicate).toBe(true);

    const staleDelivery = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "fulfillment-delivered-stale",
      eventType: "fulfillment_update",
      fulfillmentId,
      fulfillmentStatus: "delivered",
      occurredAt: at(4),
    });
    expect(staleDelivery.status).toBe(200);
    expect(staleDelivery.body.ignored).toBe(true);
    let physicalDetail = await request(app).get(`/api/commerce/orders/${physicalOrderId}`).set(as(ownerId));
    expect(physicalDetail.body.fulfillments.find((row: { fulfillmentId: string }) => row.fulfillmentId === fulfillmentId).status).toBe("uncertain");

    const delivered = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "fulfillment-delivered-1",
      eventType: "fulfillment_update",
      fulfillmentId,
      fulfillmentStatus: "delivered",
      trackingReference: "TRACK-1",
      occurredAt: at(6),
    });
    expect(delivered.status).toBe(200);
    physicalDetail = await request(app).get(`/api/commerce/orders/${physicalOrderId}`).set(as(ownerId));
    expect(physicalDetail.body.fulfillments.find((row: { fulfillmentId: string }) => row.fulfillmentId === fulfillmentId).status).toBe("delivered");
    expect(physicalDetail.body.order.status).toBe("paid");
    expect(physicalDetail.body.order.fulfillmentStatus).toBe("pending");
    const secondFulfillmentId = completePhysical.body.fulfillments[1].fulfillmentId as string;
    const secondDelivered = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "fulfillment-delivered-2",
      eventType: "fulfillment_update",
      fulfillmentId: secondFulfillmentId,
      fulfillmentStatus: "delivered",
      occurredAt: at(6, 30),
    });
    expect(secondDelivered.status).toBe(200);
    physicalDetail = await request(app).get(`/api/commerce/orders/${physicalOrderId}`).set(as(ownerId));
    expect(physicalDetail.body.order.fulfillmentStatus).toBe("fulfilled");

    const physicalReturn = await request(app).post("/api/commerce/returns").set(as(ownerId)).send({
      businessId,
      orderId: physicalOrderId,
      lineId: "physical-line",
      idempotencyKey: "physical-return-1",
      quantity: 1,
      amountCents: 1650,
      restock: true,
      occurredAt: at(7),
    });
    expect(physicalReturn.status).toBe(201);
    expect(physicalReturn.body.return.status).toBe("restocked");
    expect((await inventoryFor(businessId, physicalProduct.productId, variantId))?.onHand).toBe(4);
    const duplicateReturn = await request(app).post("/api/commerce/returns").set(as(ownerId)).send({
      businessId,
      orderId: physicalOrderId,
      lineId: "physical-line",
      idempotencyKey: "physical-return-1",
      quantity: 1,
      amountCents: 1650,
      restock: true,
      occurredAt: at(7),
    });
    expect(duplicateReturn.status).toBe(200);
    expect(duplicateReturn.body.duplicate).toBe(true);
    const mismatchedReturn = await request(app).post("/api/commerce/returns").set(as(ownerId)).send({
      businessId,
      orderId: physicalOrderId,
      lineId: "physical-line",
      idempotencyKey: "physical-return-1",
      quantity: 2,
      amountCents: 3300,
      restock: true,
      occurredAt: at(7),
    });
    expect(mismatchedReturn.status).toBe(409);
    const excessiveReturn = await request(app).post("/api/commerce/returns").set(as(ownerId)).send({
      businessId,
      orderId: physicalOrderId,
      lineId: "physical-line",
      idempotencyKey: "physical-return-excessive",
      quantity: 1,
      amountCents: 1650,
      restock: true,
      occurredAt: at(7, 30),
    });
    expect(excessiveReturn.status).toBe(409);
    expect((await inventoryFor(businessId, physicalProduct.productId, variantId))?.onHand).toBe(4);

    const cancellableCheckout = await request(app).post("/api/commerce/checkout-sessions").set(as(ownerId)).send({
      businessId,
      customerId,
      idempotencyKey: "physical-checkout-cancel",
      currency: "EUR",
      items: [{ productId: physicalProduct.productId, variantId, itemType: "physical", quantity: 1, lineId: "cancel-line" }],
    });
    expect(cancellableCheckout.status).toBe(201);
    expect((await inventoryFor(businessId, physicalProduct.productId, variantId))?.reserved).toBe(1);
    const cancelCheckout = await request(app).post(`/api/commerce/checkout-sessions/${cancellableCheckout.body.checkout.checkoutId}/cancel`).set(as(ownerId));
    expect(cancelCheckout.status).toBe(200);
    expect(cancelCheckout.body.checkout.status).toBe("cancelled");
    expect((await inventoryFor(businessId, physicalProduct.productId, variantId))?.reserved).toBe(0);
    const duplicateCancel = await request(app).post(`/api/commerce/checkout-sessions/${cancellableCheckout.body.checkout.checkoutId}/cancel`).set(as(ownerId));
    expect(duplicateCancel.status).toBe(200);
    expect(duplicateCancel.body.duplicate).toBe(true);

    const expiringCheckout = await request(app).post("/api/commerce/checkout-sessions").set(as(ownerId)).send({
      businessId,
      customerId,
      idempotencyKey: "physical-checkout-expiring",
      currency: "EUR",
      expiresAt: at(2),
      items: [{ productId: physicalProduct.productId, variantId, itemType: "physical", quantity: 1, lineId: "expiring-line" }],
    });
    expect(expiringCheckout.status).toBe(201);
    expect((await inventoryFor(businessId, physicalProduct.productId, variantId))?.reserved).toBe(1);
    const expiredCompletion = await request(app).post(`/api/commerce/checkout-sessions/${expiringCheckout.body.checkout.checkoutId}/complete`).set(as(ownerId)).send({
      paymentKey: "expired-payment-1",
      occurredAt: at(7, 45),
    });
    expect(expiredCompletion.status).toBe(409);
    expect((await inventoryFor(businessId, physicalProduct.productId, variantId))?.reserved).toBe(0);

    const physicalRefund = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "physical-refund-1",
      eventType: "refund_succeeded",
      orderId: physicalOrderId,
      amountCents: 1650,
      currency: "EUR",
      occurredAt: at(8),
    });
    expect(physicalRefund.status).toBe(200);
    expect(physicalRefund.body).toMatchObject({ fullRefund: false, amountCents: 1650 });
    const physicalLedgerAfterRefund = (await ledgerRows(businessId)).filter((row) => row.entryKey.startsWith("refund:physical-refund-1"));
    expect(physicalLedgerAfterRefund).toHaveLength(1);
    expect(physicalLedgerAfterRefund[0]).toMatchObject({ amountCents: -1650, currency: "EUR" });
    const duplicatePhysicalRefund = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "physical-refund-1",
      eventType: "refund_succeeded",
      orderId: physicalOrderId,
      amountCents: 1650,
      currency: "EUR",
      occurredAt: at(8),
    });
    expect(duplicatePhysicalRefund.status).toBe(200);
    expect(duplicatePhysicalRefund.body.duplicate).toBe(true);
    expect((await ledgerRows(businessId)).filter((row) => row.entryKey.startsWith("refund:physical-refund-1"))).toHaveLength(1);

    const currencyMismatch = await request(app).post("/api/commerce/checkout-sessions").set(as(ownerId)).send({
      businessId,
      customerId,
      idempotencyKey: "currency-mismatch",
      currency: "EUR",
      items: [{ productId: usdProduct.productId, itemType: "digital", quantity: 1 }],
    });
    expect(currencyMismatch.status).toBe(409);
    const fractionalCentCheckout = await request(app).post("/api/commerce/checkout-sessions").set(as(ownerId)).send({
      businessId,
      customerId,
      idempotencyKey: "fractional-cent-checkout",
      currency: "EUR",
      items: [{ productId: fractionalCentProduct.productId, itemType: "digital", quantity: 1 }],
    });
    expect(fractionalCentCheckout.status).toBe(409);

    const mixedCheckoutInput = {
      businessId,
      customerId,
      idempotencyKey: "mixed-checkout-1",
      currency: "EUR",
      items: [
        { productId: digitalProduct.productId, itemType: "digital", quantity: 1, lineId: "digital-line" },
        { productId: licenseProduct.productId, itemType: "license", quantity: 1, seats: 2, lineId: "license-line" },
        { productId: subscriptionProduct.productId, itemType: "subscription", quantity: 1, billingInterval: "monthly", lineId: "subscription-line" },
      ],
      attribution: { streamId, channel: "checkout", campaign: "phase8", source: "regression" },
    };
    const mixedCheckout = await request(app).post("/api/commerce/checkout-sessions").set(as(ownerId)).send(mixedCheckoutInput);
    expect(mixedCheckout.status).toBe(201);
    expect(mixedCheckout.body.checkout.totalCents).toBe(7500);
    const duplicateCheckout = await request(app).post("/api/commerce/checkout-sessions").set(as(ownerId)).send(mixedCheckoutInput);
    expect(duplicateCheckout.status).toBe(200);
    expect(duplicateCheckout.body.duplicate).toBe(true);
    const mismatchedCheckout = await request(app).post("/api/commerce/checkout-sessions").set(as(ownerId)).send({
      ...mixedCheckoutInput,
      items: mixedCheckoutInput.items.map((item) => item.lineId === "digital-line" ? { ...item, quantity: 2 } : item),
    });
    expect(mismatchedCheckout.status).toBe(409);
    const foreignCheckout = await request(app).post("/api/commerce/checkout-sessions").set(as(otherId)).send(mixedCheckoutInput);
    expect(foreignCheckout.status).toBe(404);

    const mixedComplete = await request(app).post(`/api/commerce/checkout-sessions/${mixedCheckout.body.checkout.checkoutId}/complete`).set(as(ownerId)).send({
      paymentKey: "mixed-payment-1",
      feeCents: 200,
      occurredAt: at(10),
    });
    expect(mixedComplete.status).toBe(201);
    const mixedOrderId = mixedComplete.body.order.orderId as string;
    expect(mixedComplete.body.order).toMatchObject({ totalCents: 7500, feeCents: 200, netCents: 7300, currency: "EUR", fulfillmentStatus: "pending" });
    expect(mixedComplete.body.settlement).toMatchObject({ grossCents: 7500, feeCents: 200, netCents: 7300, currency: "EUR" });
    expect(mixedComplete.body.subscriptions).toHaveLength(1);
    expect(mixedComplete.body.entitlements).toHaveLength(3);
    expect(mixedComplete.body.licenseKeys).toHaveLength(1);
    expect(mixedComplete.body.deliveryTokens).toHaveLength(1);
    const mixedSaleEntry = (await ledgerRows(businessId)).find((row) => row.entryKey === "sale:mixed-payment-1");
    expect(mixedSaleEntry).toMatchObject({ amountCents: 7500, currency: "EUR" });
    expect((mixedSaleEntry?.attribution as Record<string, unknown>).streamId).toBe(streamId);
    expect((mixedSaleEntry?.attribution as Record<string, unknown>).channel).toBe("checkout");

    const completionDuplicate = await request(app).post(`/api/commerce/checkout-sessions/${mixedCheckout.body.checkout.checkoutId}/complete`).set(as(ownerId)).send({
      paymentKey: "mixed-payment-1",
      feeCents: 200,
      occurredAt: at(10),
    });
    expect(completionDuplicate.status).toBe(200);
    expect(completionDuplicate.body.duplicate).toBe(true);
    const mismatchedCompletion = await request(app).post(`/api/commerce/checkout-sessions/${mixedCheckout.body.checkout.checkoutId}/complete`).set(as(ownerId)).send({
      paymentKey: "mixed-payment-1",
      feeCents: 201,
      occurredAt: at(10),
    });
    expect(mismatchedCompletion.status).toBe(409);
    expect((await ledgerRows(businessId)).filter((row) => row.entryKey === "sale:mixed-payment-1")).toHaveLength(1);
    const foreignOrder = await request(app).get(`/api/commerce/orders/${mixedOrderId}`).set(as(otherId));
    expect(foreignOrder.status).toBe(404);

    const deliveryToken = mixedComplete.body.deliveryTokens[0];
    const invalidDelivery = await request(app).post(`/api/commerce/digital-deliveries/${deliveryToken.deliveryId}/deliver`).set(as(ownerId)).send({ token: "wrong-token-value" });
    expect(invalidDelivery.status).toBe(403);
    const digitalDelivery = await request(app).post(`/api/commerce/digital-deliveries/${deliveryToken.deliveryId}/deliver`).set(as(ownerId)).send({ token: deliveryToken.token, deliveredAt: at(11) });
    expect(digitalDelivery.status).toBe(200);
    expect(digitalDelivery.body.duplicate).toBe(false);
    expect(digitalDelivery.body.delivery).toMatchObject({ status: "delivered", deliveryCount: 1 });
    const repeatedDigitalDelivery = await request(app).post(`/api/commerce/digital-deliveries/${deliveryToken.deliveryId}/deliver`).set(as(ownerId)).send({ token: deliveryToken.token, deliveredAt: at(12) });
    expect(repeatedDigitalDelivery.body.duplicate).toBe(true);
    expect(repeatedDigitalDelivery.body.delivery.deliveryCount).toBe(1);
    let mixedDetail = await request(app).get(`/api/commerce/orders/${mixedOrderId}`).set(as(ownerId));
    expect(mixedDetail.body.order.status).toBe("paid");
    expect(mixedDetail.body.order.fulfillmentStatus).toBe("fulfilled");
    expect(mixedDetail.body.items.find((item: { lineId: string }) => item.lineId === "digital-line").deliveryState).toBe("delivered");

    const licenseKey = mixedComplete.body.licenseKeys[0].licenseKey as string;
    const activationOne = await request(app).post("/api/commerce/licenses/activate").set(as(ownerId)).send({ licenseKey, activationKey: "license-activation-1", deviceFingerprint: "device-1" });
    expect(activationOne.status).toBe(201);
    const duplicateActivation = await request(app).post("/api/commerce/licenses/activate").set(as(ownerId)).send({ licenseKey, activationKey: "license-activation-1", deviceFingerprint: "device-1" });
    expect(duplicateActivation.status).toBe(200);
    expect(duplicateActivation.body.duplicate).toBe(true);
    const activationTwo = await request(app).post("/api/commerce/licenses/activate").set(as(ownerId)).send({ licenseKey, activationKey: "license-activation-2", deviceFingerprint: "device-2" });
    expect(activationTwo.status).toBe(201);
    const activationThree = await request(app).post("/api/commerce/licenses/activate").set(as(ownerId)).send({ licenseKey, activationKey: "license-activation-3", deviceFingerprint: "device-3" });
    expect(activationThree.status).toBe(409);
    const mismatchedActivationBinding = await request(app).post("/api/commerce/licenses/activate").set(as(ownerId)).send({ licenseKey, activationKey: "license-activation-1", deviceFingerprint: "other-device" });
    expect(mismatchedActivationBinding.status).toBe(409);

    const subscriptionCheckout = await request(app).post("/api/commerce/checkout-sessions").set(as(ownerId)).send({
      businessId,
      customerId,
      idempotencyKey: "subscription-lifecycle-checkout",
      currency: "EUR",
      items: [{ productId: subscriptionProduct.productId, itemType: "subscription", quantity: 1, billingInterval: "monthly", lineId: "subscription-only-line" }],
      attribution: { streamId },
    });
    expect(subscriptionCheckout.status).toBe(201);
    const subscriptionComplete = await request(app).post(`/api/commerce/checkout-sessions/${subscriptionCheckout.body.checkout.checkoutId}/complete`).set(as(ownerId)).send({
      paymentKey: "subscription-initial-payment",
      feeCents: 50,
      occurredAt: at(20),
    });
    expect(subscriptionComplete.status).toBe(201);
    const subscriptionOrderId = subscriptionComplete.body.order.orderId as string;
    const subscriptionContractId = subscriptionComplete.body.subscriptions[0].contractId as string;
    const subscriptionEntitlementId = subscriptionComplete.body.entitlements[0].entitlementId as string;
    expect(subscriptionComplete.body.order.fulfillmentStatus).toBe("fulfilled");
    expect(subscriptionComplete.body.subscriptions[0].status).toBe("active");
    expect(subscriptionComplete.body.entitlements[0].status).toBe("active");

    const usageLate = await request(app).post("/api/commerce/usage-events").set(as(ownerId)).send({
      businessId,
      customerId,
      subscriptionContractId,
      entitlementId: subscriptionEntitlementId,
      idempotencyKey: "usage-late",
      metric: "api_calls",
      quantity: 2,
      unitAmountCents: 25,
      currency: "EUR",
      occurredAt: at(22),
    });
    expect(usageLate.status).toBe(201);
    const usageEarlyOutOfOrder = await request(app).post("/api/commerce/usage-events").set(as(ownerId)).send({
      businessId,
      customerId,
      subscriptionContractId,
      entitlementId: subscriptionEntitlementId,
      idempotencyKey: "usage-early",
      metric: "api_calls",
      quantity: 1,
      unitAmountCents: 25,
      currency: "EUR",
      occurredAt: at(21),
    });
    expect(usageEarlyOutOfOrder.status).toBe(201);
    const duplicateUsage = await request(app).post("/api/commerce/usage-events").set(as(ownerId)).send({
      businessId,
      customerId,
      subscriptionContractId,
      entitlementId: subscriptionEntitlementId,
      idempotencyKey: "usage-late",
      metric: "api_calls",
      quantity: 2,
      unitAmountCents: 25,
      currency: "EUR",
      occurredAt: at(22),
    });
    expect(duplicateUsage.status).toBe(200);
    expect(duplicateUsage.body.duplicate).toBe(true);
    const mismatchedUsage = await request(app).post("/api/commerce/usage-events").set(as(ownerId)).send({
      businessId,
      customerId,
      subscriptionContractId,
      entitlementId: subscriptionEntitlementId,
      idempotencyKey: "usage-late",
      metric: "api_calls",
      quantity: 3,
      unitAmountCents: 25,
      currency: "EUR",
      occurredAt: at(22),
    });
    expect(mismatchedUsage.status).toBe(409);
    const usageRows = await db.select().from(commerceUsageEvents).where(eq(commerceUsageEvents.businessId, businessId));
    expect(usageRows.filter((row) => ["usage-late", "usage-early"].includes(row.idempotencyKey))).toHaveLength(2);
    const usageLedger = (await ledgerRows(businessId)).filter((row) => row.entryType === "usage_accrual" && ["usage:usage-late", "usage:usage-early"].includes(row.entryKey));
    expect(usageLedger).toHaveLength(2);
    expect(usageLedger.reduce((sum, row) => sum + row.amountCents, 0)).toBe(75);
    const usageCurrencyMismatch = await request(app).post("/api/commerce/usage-events").set(as(ownerId)).send({
      businessId,
      customerId,
      subscriptionContractId,
      entitlementId: subscriptionEntitlementId,
      idempotencyKey: "usage-currency-mismatch",
      metric: "api_calls",
      quantity: 1,
      unitAmountCents: 25,
      currency: "USD",
      occurredAt: at(23),
    });
    expect(usageCurrencyMismatch.status).toBe(409);
    const usageBeforeActivation = await request(app).post("/api/commerce/usage-events").set(as(ownerId)).send({
      businessId,
      customerId,
      subscriptionContractId,
      entitlementId: subscriptionEntitlementId,
      idempotencyKey: "usage-before-activation",
      metric: "api_calls",
      quantity: 1,
      unitAmountCents: 25,
      currency: "EUR",
      occurredAt: at(9),
    });
    expect(usageBeforeActivation.status).toBe(409);

    const failedRenewal = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "renewal-failed-1",
      eventType: "renewal_failed",
      subscriptionContractId,
      reason: "card declined",
      occurredAt: at(30),
    });
    expect(failedRenewal.status).toBe(200);
    expect(failedRenewal.body).toMatchObject({ subscriptionStatus: "past_due", access: "suspended" });
    let access = await request(app).get(`/api/commerce/customers/${customerId}/access?businessId=${businessId}`).set(as(ownerId));
    expect(access.body.subscriptions.find((row: { contractId: string }) => row.contractId === subscriptionContractId).status).toBe("past_due");
    expect(access.body.entitlements.find((row: { entitlementId: string }) => row.entitlementId === subscriptionEntitlementId).status).toBe("suspended");
    const duplicateFailedRenewal = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "renewal-failed-1",
      eventType: "renewal_failed",
      subscriptionContractId,
      reason: "card declined",
      occurredAt: at(30),
    });
    expect(duplicateFailedRenewal.body.duplicate).toBe(true);
    expect((await ledgerRows(businessId)).filter((row) => row.entryKey === "renewal_failed:renewal-failed-1")).toHaveLength(1);

    const overlappingDisputeOpen = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "dispute-overlap-open",
      eventType: "dispute_opened",
      orderId: subscriptionOrderId,
      amountCents: 1000,
      currency: "EUR",
      occurredAt: at(30, 30),
    });
    expect(overlappingDisputeOpen.status).toBe(200);
    expect(overlappingDisputeOpen.body).toMatchObject({ access: "suspended", amountCents: 1000 });

    const renewalSuccess = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "renewal-success-1",
      eventType: "renewal_succeeded",
      subscriptionContractId,
      amountCents: 1000,
      feeCents: 30,
      currency: "EUR",
      occurredAt: at(31),
    });
    expect(renewalSuccess.status).toBe(200);
    expect(renewalSuccess.body).toMatchObject({ subscriptionStatus: "active", access: "suspended", amountCents: 1000 });
    expect((await ledgerRows(businessId)).filter((row) => row.entryKey === "renewal_sale:renewal-success-1")).toHaveLength(1);
    expect((await ledgerRows(businessId)).filter((row) => row.entryKey === "renewal_fee:renewal-success-1")).toHaveLength(1);
    const renewalSettlement = await db.select().from(commerceSettlements).where(and(eq(commerceSettlements.businessId, businessId), eq(commerceSettlements.providerReference, "renewal-success-1")));
    expect(renewalSettlement[0]).toMatchObject({ grossCents: 1000, feeCents: 30, netCents: 970, currency: "EUR", status: "settled" });
    access = await request(app).get(`/api/commerce/customers/${customerId}/access?businessId=${businessId}`).set(as(ownerId));
    expect(access.body.entitlements.find((row: { entitlementId: string }) => row.entitlementId === subscriptionEntitlementId).status).toBe("suspended");
    const overlappingDisputeClose = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "dispute-overlap-close",
      eventType: "dispute_closed",
      orderId: subscriptionOrderId,
      outcome: "won",
      amountCents: 1000,
      currency: "EUR",
      occurredAt: at(31, 15),
    });
    expect(overlappingDisputeClose.status).toBe(200);
    access = await request(app).get(`/api/commerce/customers/${customerId}/access?businessId=${businessId}`).set(as(ownerId));
    expect(access.body.entitlements.find((row: { entitlementId: string }) => row.entitlementId === subscriptionEntitlementId).status).toBe("active");

    const staleCancellation = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "cancellation-stale",
      eventType: "cancellation",
      subscriptionContractId,
      occurredAt: at(30, 30),
    });
    expect(staleCancellation.status).toBe(200);
    expect(staleCancellation.body.ignored).toBe(true);
    access = await request(app).get(`/api/commerce/customers/${customerId}/access?businessId=${businessId}`).set(as(ownerId));
    expect(access.body.subscriptions.find((row: { contractId: string }) => row.contractId === subscriptionContractId).status).toBe("active");

    const cancellation = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "cancellation-1",
      eventType: "cancellation",
      subscriptionContractId,
      reason: "customer requested cancellation",
      occurredAt: at(32),
    });
    expect(cancellation.status).toBe(200);
    access = await request(app).get(`/api/commerce/customers/${customerId}/access?businessId=${businessId}`).set(as(ownerId));
    expect(access.body.subscriptions.find((row: { contractId: string }) => row.contractId === subscriptionContractId).status).toBe("cancelled");
    expect(access.body.entitlements.find((row: { entitlementId: string }) => row.entitlementId === subscriptionEntitlementId).status).toBe("cancelled");
    const usageAfterCancellation = await request(app).post("/api/commerce/usage-events").set(as(ownerId)).send({
      businessId,
      customerId,
      subscriptionContractId,
      entitlementId: subscriptionEntitlementId,
      idempotencyKey: "usage-after-cancellation",
      metric: "api_calls",
      quantity: 1,
      unitAmountCents: 25,
      currency: "EUR",
      occurredAt: at(33),
    });
    expect(usageAfterCancellation.status).toBe(409);
    const renewalAfterCancellation = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "renewal-after-cancellation",
      eventType: "renewal_succeeded",
      subscriptionContractId,
      amountCents: 1000,
      feeCents: 30,
      currency: "EUR",
      occurredAt: at(34),
    });
    expect(renewalAfterCancellation.status).toBe(409);
    const staleRenewalBeforeCancellation = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "renewal-before-cancellation-late-arrival",
      eventType: "renewal_succeeded",
      subscriptionContractId,
      amountCents: 1000,
      feeCents: 30,
      currency: "EUR",
      occurredAt: at(31, 30),
    });
    expect(staleRenewalBeforeCancellation.status).toBe(200);
    expect(staleRenewalBeforeCancellation.body.ignored).toBe(true);
    access = await request(app).get(`/api/commerce/customers/${customerId}/access?businessId=${businessId}`).set(as(ownerId));
    expect(access.body.subscriptions.find((row: { contractId: string }) => row.contractId === subscriptionContractId).status).toBe("cancelled");

    const postCancellationDisputeOpen = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "post-cancellation-dispute-open",
      eventType: "dispute_opened",
      orderId: subscriptionOrderId,
      amountCents: 1000,
      currency: "EUR",
      occurredAt: at(34, 30),
    });
    expect(postCancellationDisputeOpen.status).toBe(200);
    const postCancellationDisputeClose = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "post-cancellation-dispute-close",
      eventType: "dispute_closed",
      orderId: subscriptionOrderId,
      outcome: "won",
      amountCents: 1000,
      currency: "EUR",
      occurredAt: at(34, 45),
    });
    expect(postCancellationDisputeClose.status).toBe(200);
    access = await request(app).get(`/api/commerce/customers/${customerId}/access?businessId=${businessId}`).set(as(ownerId));
    expect(access.body.entitlements.find((row: { entitlementId: string }) => row.entitlementId === subscriptionEntitlementId).status).toBe("cancelled");

    const disputeLossComplete = await request(app).post(`/api/commerce/checkout-sessions/${activatedCheckout.body.checkout.checkoutId}/complete`).set(as(ownerId)).send({
      paymentKey: "dispute-loss-payment-1",
      feeCents: 0,
      occurredAt: at(35),
    });
    expect(disputeLossComplete.status).toBe(201);
    const disputeLossOrderId = disputeLossComplete.body.order.orderId as string;
    const disputeLossOpen = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "dispute-loss-open-1",
      eventType: "dispute_opened",
      orderId: disputeLossOrderId,
      amountCents: 700,
      currency: "EUR",
      occurredAt: at(36),
    });
    expect(disputeLossOpen.status).toBe(200);
    expect(disputeLossOpen.body.access).toBe("suspended");
    const disputeLossClose = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "dispute-loss-close-1",
      eventType: "dispute_closed",
      orderId: disputeLossOrderId,
      outcome: "lost",
      amountCents: 700,
      currency: "EUR",
      occurredAt: at(37),
    });
    expect(disputeLossClose.status).toBe(200);
    expect(disputeLossClose.body).toMatchObject({ outcome: "lost", access: "revoked" });
    const disputeLossDetail = await request(app).get(`/api/commerce/orders/${disputeLossOrderId}`).set(as(ownerId));
    expect(disputeLossDetail.body.order).toMatchObject({ status: "refunded", paymentStatus: "dispute_lost" });
    expect(disputeLossDetail.body.entitlements.every((row: { status: string }) => row.status === "revoked")).toBe(true);
    expect((await ledgerRows(businessId)).filter((row) => row.entryKey === "chargeback:dispute-loss-close-1")).toEqual([expect.objectContaining({ amountCents: -700 })]);

    const disputeOpen = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "dispute-open-1",
      eventType: "dispute_opened",
      orderId: mixedOrderId,
      amountCents: 7500,
      currency: "EUR",
      occurredAt: at(40),
    });
    expect(disputeOpen.status).toBe(200);
    expect(disputeOpen.body.access).toBe("suspended");
    mixedDetail = await request(app).get(`/api/commerce/orders/${mixedOrderId}`).set(as(ownerId));
    expect(mixedDetail.body.order.status).toBe("disputed");
    expect(mixedDetail.body.entitlements.every((row: { status: string }) => row.status === "suspended")).toBe(true);
    expect((await ledgerRows(businessId)).filter((row) => row.entryKey === "dispute_hold:dispute-open-1")).toEqual([expect.objectContaining({ amountCents: 0 })]);

    const disputeWon = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "dispute-close-won-1",
      eventType: "dispute_closed",
      orderId: mixedOrderId,
      outcome: "won",
      amountCents: 7500,
      currency: "EUR",
      occurredAt: at(41),
    });
    expect(disputeWon.status).toBe(200);
    expect(disputeWon.body.outcome).toBe("won");
    mixedDetail = await request(app).get(`/api/commerce/orders/${mixedOrderId}`).set(as(ownerId));
    expect(mixedDetail.body.entitlements.every((row: { status: string }) => row.status === "active")).toBe(true);
    expect((await ledgerRows(businessId)).filter((row) => row.entryKey === "dispute_release:dispute-close-won-1")).toEqual([expect.objectContaining({ amountCents: 0 })]);

    const refund = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "mixed-refund-1",
      eventType: "refund_succeeded",
      orderId: mixedOrderId,
      amountCents: 7500,
      currency: "EUR",
      occurredAt: at(42),
    });
    expect(refund.status).toBe(200);
    expect(refund.body).toMatchObject({ fullRefund: true, accessRevoked: true });
    mixedDetail = await request(app).get(`/api/commerce/orders/${mixedOrderId}`).set(as(ownerId));
    expect(mixedDetail.body.order).toMatchObject({ status: "refunded", paymentStatus: "refunded" });
    expect(mixedDetail.body.entitlements.every((row: { status: string }) => row.status === "revoked")).toBe(true);
    expect((await ledgerRows(businessId)).filter((row) => row.entryKey === "refund:mixed-refund-1")).toHaveLength(1);
    const duplicateMixedRefund = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "mixed-refund-1",
      eventType: "refund_succeeded",
      orderId: mixedOrderId,
      amountCents: 7500,
      currency: "EUR",
      occurredAt: at(42),
    });
    expect(duplicateMixedRefund.body.duplicate).toBe(true);
    const mismatchedRefundEvent = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "mixed-refund-1",
      eventType: "refund_succeeded",
      orderId: mixedOrderId,
      amountCents: 7400,
      currency: "EUR",
      occurredAt: at(42),
    });
    expect(mismatchedRefundEvent.status).toBe(409);
    expect((await ledgerRows(businessId)).filter((row) => row.entryKey === "refund:mixed-refund-1")).toHaveLength(1);
    const refundBeyondTotal = await request(app).post("/api/commerce/events").set(as(ownerId)).send({
      businessId,
      eventKey: "mixed-refund-beyond-total",
      eventType: "refund_succeeded",
      orderId: mixedOrderId,
      amountCents: 1,
      currency: "EUR",
      occurredAt: at(43),
    });
    expect(refundBeyondTotal.status).toBe(409);

    const movementTypes = new Set((await db.select().from(commerceInventoryMovements).where(eq(commerceInventoryMovements.businessId, businessId))).map((row) => row.movementType));
    expect(movementTypes).toEqual(new Set(["supplier_initial_stock", "reservation", "supplier_sync", "commit", "return_restock", "release"]));
    expect(movementTypes.has("supplier_initial_stock")).toBe(true);
    expect(movementTypes.has("reservation")).toBe(true);
    expect(movementTypes.has("supplier_sync")).toBe(true);
    expect(movementTypes.has("commit")).toBe(true);
    expect(movementTypes.has("return_restock")).toBe(true);
    expect(movementTypes.has("release")).toBe(true);

    const foreignAccess = await request(app).get(`/api/commerce/customers/${customerId}/access?businessId=${businessId}`).set(as(otherId));
    expect(foreignAccess.status).toBe(404);
    const foreignInventory = await request(app).get(`/api/commerce/inventory?businessId=${businessId}`).set(as(otherId));
    expect(foreignInventory.status).toBe(404);

    const events = await db.select().from(commerceLifecycleEvents).where(eq(commerceLifecycleEvents.businessId, businessId));
    expect(events.some((row) => row.status === "ignored_stale")).toBe(true);
    expect(events.filter((row) => row.eventKey === "renewal-failed-1")).toHaveLength(1);
    const ledgerKeys = (await ledgerRows(businessId)).map((row) => row.entryKey);
    expect(new Set(ledgerKeys).size).toBe(ledgerKeys.length);
    expect((await ledgerRows(businessId)).filter((row) => row.entryType === "settlement")).toHaveLength(0);
  }, 240_000);
});
