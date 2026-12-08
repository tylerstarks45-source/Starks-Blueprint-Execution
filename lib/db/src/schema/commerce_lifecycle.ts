import { pgTable, serial, integer, text, timestamp, jsonb, index, uniqueIndex, boolean } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";

// Phase 8 commerce lifecycle: exact-cent checkout, order, access, inventory,
// supplier, fulfillment, return, settlement and attribution state. Existing
// catalog/product/variant/customer/subscription tables remain canonical; these
// tables add the transactional lifecycle those catalog tables do not model.

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const commerceCheckoutSessions = pgTable("commerce_checkout_sessions", {
  id: serial("id").primaryKey(),
  checkoutId: text("checkout_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  customerId: text("customer_id").notNull(),
  offerId: text("offer_id"),
  status: text("status").notNull().default("open"),
  idempotencyKey: text("idempotency_key").notNull(),
  currency: text("currency").notNull(),
  items: jsonb("items").notNull().default([]),
  subtotalCents: integer("subtotal_cents").notNull(),
  feeCents: integer("fee_cents"),
  totalCents: integer("total_cents").notNull(),
  attribution: jsonb("attribution").notNull().default({}),
  metadata: jsonb("metadata").notNull().default({}),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("commerce_checkout_user_idx").on(t.userId),
  index("commerce_checkout_business_idx").on(t.businessId),
  index("commerce_checkout_customer_idx").on(t.customerId),
  uniqueIndex("commerce_checkout_id_uidx").on(t.checkoutId),
  uniqueIndex("commerce_checkout_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const commerceOrders = pgTable("commerce_orders", {
  id: serial("id").primaryKey(),
  orderId: text("order_id").notNull(),
  checkoutDbId: integer("checkout_db_id").references(() => commerceCheckoutSessions.id, { onDelete: "set null" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  customerId: text("customer_id").notNull(),
  status: text("status").notNull().default("paid"),
  paymentStatus: text("payment_status").notNull().default("paid"),
  currency: text("currency").notNull(),
  subtotalCents: integer("subtotal_cents").notNull(),
  feeCents: integer("fee_cents").notNull().default(0),
  totalCents: integer("total_cents").notNull(),
  netCents: integer("net_cents").notNull(),
  attribution: jsonb("attribution").notNull().default({}),
  lastLifecycleEventAt: timestamp("last_lifecycle_event_at", { withTimezone: true }),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("commerce_orders_user_idx").on(t.userId),
  index("commerce_orders_business_idx").on(t.businessId),
  index("commerce_orders_customer_idx").on(t.customerId),
  index("commerce_orders_status_idx").on(t.status),
  uniqueIndex("commerce_orders_id_uidx").on(t.orderId),
  uniqueIndex("commerce_orders_checkout_uidx").on(t.checkoutDbId),
]);

export const commerceOrderItems = pgTable("commerce_order_items", {
  id: serial("id").primaryKey(),
  orderDbId: integer("order_db_id").notNull().references(() => commerceOrders.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  lineId: text("line_id").notNull(),
  productId: text("product_id").notNull(),
  variantId: text("variant_id"),
  itemType: text("item_type").notNull(),
  title: text("title").notNull(),
  quantity: integer("quantity").notNull(),
  unitAmountCents: integer("unit_amount_cents").notNull(),
  totalAmountCents: integer("total_amount_cents").notNull(),
  deliveryState: text("delivery_state").notNull().default("pending"),
  supplierSku: text("supplier_sku"),
  billingInterval: text("billing_interval"),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("commerce_order_items_order_idx").on(t.orderDbId),
  index("commerce_order_items_product_idx").on(t.productId),
  uniqueIndex("commerce_order_items_line_uidx").on(t.orderDbId, t.lineId),
]);

export const commerceEntitlements = pgTable("commerce_entitlements", {
  id: serial("id").primaryKey(),
  entitlementId: text("entitlement_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  customerId: text("customer_id").notNull(),
  orderDbId: integer("order_db_id").references(() => commerceOrders.id, { onDelete: "set null" }),
  orderItemDbId: integer("order_item_db_id").references(() => commerceOrderItems.id, { onDelete: "set null" }),
  subscriptionContractId: text("subscription_contract_id"),
  scopeType: text("scope_type").notNull(),
  scopeId: text("scope_id").notNull(),
  status: text("status").notNull().default("active"),
  activatedAt: timestamp("activated_at", { withTimezone: true }),
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("commerce_entitlements_customer_idx").on(t.customerId),
  index("commerce_entitlements_order_idx").on(t.orderDbId),
  index("commerce_entitlements_subscription_idx").on(t.subscriptionContractId),
  uniqueIndex("commerce_entitlements_id_uidx").on(t.entitlementId),
  uniqueIndex("commerce_entitlements_item_uidx").on(t.orderItemDbId),
]);

export const commerceLicenses = pgTable("commerce_licenses", {
  id: serial("id").primaryKey(),
  licenseId: text("license_id").notNull(),
  keyHash: text("key_hash").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  customerId: text("customer_id").notNull(),
  orderItemDbId: integer("order_item_db_id").references(() => commerceOrderItems.id, { onDelete: "set null" }),
  entitlementDbId: integer("entitlement_db_id").references(() => commerceEntitlements.id, { onDelete: "set null" }),
  productId: text("product_id").notNull(),
  seats: integer("seats").notNull().default(1),
  status: text("status").notNull().default("active"),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("commerce_licenses_customer_idx").on(t.customerId),
  index("commerce_licenses_entitlement_idx").on(t.entitlementDbId),
  uniqueIndex("commerce_licenses_id_uidx").on(t.licenseId),
  uniqueIndex("commerce_licenses_key_hash_uidx").on(t.keyHash),
]);

export const commerceLicenseActivations = pgTable("commerce_license_activations", {
  id: serial("id").primaryKey(),
  licenseDbId: integer("license_db_id").notNull().references(() => commerceLicenses.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  customerId: text("customer_id").notNull(),
  activationKey: text("activation_key").notNull(),
  deviceFingerprint: text("device_fingerprint").notNull(),
  status: text("status").notNull().default("active"),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("commerce_license_activations_license_idx").on(t.licenseDbId),
  uniqueIndex("commerce_license_activation_key_uidx").on(t.licenseDbId, t.activationKey),
  uniqueIndex("commerce_license_activation_device_uidx").on(t.licenseDbId, t.deviceFingerprint),
]);

export const commerceDigitalDeliveries = pgTable("commerce_digital_deliveries", {
  id: serial("id").primaryKey(),
  deliveryId: text("delivery_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  customerId: text("customer_id").notNull(),
  orderDbId: integer("order_db_id").references(() => commerceOrders.id, { onDelete: "set null" }),
  orderItemDbId: integer("order_item_db_id").references(() => commerceOrderItems.id, { onDelete: "set null" }),
  entitlementDbId: integer("entitlement_db_id").references(() => commerceEntitlements.id, { onDelete: "set null" }),
  artifactLabel: text("artifact_label").notNull(),
  contentDigest: text("content_digest").notNull(),
  status: text("status").notNull().default("available"),
  deliveryCount: integer("delivery_count").notNull().default(0),
  firstDeliveredAt: timestamp("first_delivered_at", { withTimezone: true }),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("commerce_digital_deliveries_customer_idx").on(t.customerId),
  index("commerce_digital_deliveries_order_idx").on(t.orderDbId),
  uniqueIndex("commerce_digital_deliveries_id_uidx").on(t.deliveryId),
  uniqueIndex("commerce_digital_deliveries_token_uidx").on(t.tokenHash),
]);

export const commerceUsageEvents = pgTable("commerce_usage_events", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  customerId: text("customer_id").notNull(),
  subscriptionContractId: text("subscription_contract_id"),
  entitlementDbId: integer("entitlement_db_id").references(() => commerceEntitlements.id, { onDelete: "set null" }),
  idempotencyKey: text("idempotency_key").notNull(),
  metric: text("metric").notNull(),
  quantity: integer("quantity").notNull(),
  unitAmountCents: integer("unit_amount_cents").notNull().default(0),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("commerce_usage_subscription_idx").on(t.subscriptionContractId),
  index("commerce_usage_occurred_idx").on(t.occurredAt),
  uniqueIndex("commerce_usage_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const commerceSuppliers = pgTable("commerce_suppliers", {
  id: serial("id").primaryKey(),
  supplierId: text("supplier_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  adapterType: text("adapter_type").notNull().default("typed_sandbox"),
  status: text("status").notNull().default("active"),
  config: jsonb("config").notNull().default({}),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("commerce_suppliers_business_idx").on(t.businessId),
  uniqueIndex("commerce_suppliers_id_uidx").on(t.supplierId),
]);

export const commerceSupplierStockItems = pgTable("commerce_supplier_stock_items", {
  id: serial("id").primaryKey(),
  supplierDbId: integer("supplier_db_id").notNull().references(() => commerceSuppliers.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  supplierSku: text("supplier_sku").notNull(),
  productId: text("product_id").notNull(),
  variantKey: text("variant_key").notNull().default(""),
  quantity: integer("quantity").notNull().default(0),
  version: integer("version").notNull().default(1),
  costCents: integer("cost_cents"),
  currency: text("currency").notNull().default("USD"),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("commerce_supplier_stock_product_idx").on(t.productId),
  uniqueIndex("commerce_supplier_stock_uidx").on(t.supplierDbId, t.supplierSku),
]);

export const commerceInventoryItems = pgTable("commerce_inventory_items", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  productId: text("product_id").notNull(),
  variantId: text("variant_id"),
  variantKey: text("variant_key").notNull().default(""),
  sku: text("sku").notNull(),
  supplierDbId: integer("supplier_db_id").references(() => commerceSuppliers.id, { onDelete: "set null" }),
  supplierSku: text("supplier_sku"),
  onHand: integer("on_hand").notNull().default(0),
  reserved: integer("reserved").notNull().default(0),
  version: integer("version").notNull().default(1),
  costCents: integer("cost_cents"),
  currency: text("currency").notNull().default("USD"),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("commerce_inventory_product_idx").on(t.productId),
  index("commerce_inventory_business_idx").on(t.businessId),
  uniqueIndex("commerce_inventory_product_variant_uidx").on(t.businessId, t.productId, t.variantKey),
]);

export const commerceInventoryMovements = pgTable("commerce_inventory_movements", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  inventoryDbId: integer("inventory_db_id").notNull().references(() => commerceInventoryItems.id, { onDelete: "cascade" }),
  movementKey: text("movement_key").notNull(),
  movementType: text("movement_type").notNull(),
  quantity: integer("quantity").notNull(),
  onHandBefore: integer("on_hand_before").notNull(),
  onHandAfter: integer("on_hand_after").notNull(),
  reservedBefore: integer("reserved_before").notNull(),
  reservedAfter: integer("reserved_after").notNull(),
  orderDbId: integer("order_db_id").references(() => commerceOrders.id, { onDelete: "set null" }),
  returnDbId: integer("return_db_id"),
  supplierOperationKey: text("supplier_operation_key"),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("commerce_inventory_movements_item_idx").on(t.inventoryDbId),
  uniqueIndex("commerce_inventory_movements_key_uidx").on(t.businessId, t.movementKey),
]);

export const commerceSupplierOperations = pgTable("commerce_supplier_operations", {
  id: serial("id").primaryKey(),
  supplierDbId: integer("supplier_db_id").notNull().references(() => commerceSuppliers.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  operationKey: text("operation_key").notNull(),
  operationType: text("operation_type").notNull(),
  status: text("status").notNull(),
  request: jsonb("request").notNull().default({}),
  response: jsonb("response").notNull().default({}),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("commerce_supplier_operations_supplier_idx").on(t.supplierDbId),
  uniqueIndex("commerce_supplier_operations_key_uidx").on(t.supplierDbId, t.operationKey),
]);

export const commerceFulfillments = pgTable("commerce_fulfillments", {
  id: serial("id").primaryKey(),
  fulfillmentId: text("fulfillment_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  orderDbId: integer("order_db_id").notNull().references(() => commerceOrders.id, { onDelete: "cascade" }),
  orderItemDbId: integer("order_item_db_id").references(() => commerceOrderItems.id, { onDelete: "set null" }),
  status: text("status").notNull().default("pending"),
  quantity: integer("quantity").notNull().default(1),
  trackingReference: text("tracking_reference"),
  supplierOperationKey: text("supplier_operation_key"),
  lastEventKey: text("last_event_key"),
  lastEventAt: timestamp("last_event_at", { withTimezone: true }),
  uncertaintyReason: text("uncertainty_reason"),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("commerce_fulfillments_order_idx").on(t.orderDbId),
  index("commerce_fulfillments_status_idx").on(t.status),
  uniqueIndex("commerce_fulfillments_id_uidx").on(t.fulfillmentId),
  uniqueIndex("commerce_fulfillments_item_uidx").on(t.orderItemDbId),
]);

export const commerceReturns = pgTable("commerce_returns", {
  id: serial("id").primaryKey(),
  returnId: text("return_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  customerId: text("customer_id").notNull(),
  orderDbId: integer("order_db_id").notNull().references(() => commerceOrders.id, { onDelete: "cascade" }),
  orderItemDbId: integer("order_item_db_id").references(() => commerceOrderItems.id, { onDelete: "set null" }),
  idempotencyKey: text("idempotency_key").notNull(),
  quantity: integer("quantity").notNull(),
  amountCents: integer("amount_cents").notNull().default(0),
  currency: text("currency").notNull(),
  status: text("status").notNull().default("requested"),
  restock: boolean("restock").notNull().default(false),
  restockedAt: timestamp("restocked_at", { withTimezone: true }),
  refundedAt: timestamp("refunded_at", { withTimezone: true }),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("commerce_returns_order_idx").on(t.orderDbId),
  uniqueIndex("commerce_returns_id_uidx").on(t.returnId),
  uniqueIndex("commerce_returns_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const commerceLifecycleEvents = pgTable("commerce_lifecycle_events", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  eventKey: text("event_key").notNull(),
  eventType: text("event_type").notNull(),
  status: text("status").notNull(),
  orderDbId: integer("order_db_id").references(() => commerceOrders.id, { onDelete: "set null" }),
  subscriptionContractId: text("subscription_contract_id"),
  customerId: text("customer_id"),
  payload: jsonb("payload").notNull().default({}),
  error: text("error"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("commerce_lifecycle_events_order_idx").on(t.orderDbId),
  index("commerce_lifecycle_events_type_idx").on(t.eventType),
  uniqueIndex("commerce_lifecycle_events_key_uidx").on(t.businessId, t.eventKey),
]);

export const commerceLedgerEntries = pgTable("commerce_ledger_entries", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  entryKey: text("entry_key").notNull(),
  entryType: text("entry_type").notNull(),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull(),
  orderDbId: integer("order_db_id").references(() => commerceOrders.id, { onDelete: "set null" }),
  orderItemDbId: integer("order_item_db_id").references(() => commerceOrderItems.id, { onDelete: "set null" }),
  subscriptionContractId: text("subscription_contract_id"),
  customerId: text("customer_id"),
  attribution: jsonb("attribution").notNull().default({}),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  postedAt: timestamp("posted_at", { withTimezone: true }).notNull().defaultNow(),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("commerce_ledger_order_idx").on(t.orderDbId),
  index("commerce_ledger_customer_idx").on(t.customerId),
  index("commerce_ledger_type_idx").on(t.entryType),
  uniqueIndex("commerce_ledger_key_uidx").on(t.businessId, t.entryKey),
]);

export const commerceSettlements = pgTable("commerce_settlements", {
  id: serial("id").primaryKey(),
  settlementId: text("settlement_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  orderDbId: integer("order_db_id").references(() => commerceOrders.id, { onDelete: "set null" }),
  subscriptionContractId: text("subscription_contract_id"),
  status: text("status").notNull().default("settled"),
  grossCents: integer("gross_cents").notNull(),
  feeCents: integer("fee_cents").notNull().default(0),
  netCents: integer("net_cents").notNull(),
  currency: text("currency").notNull(),
  providerReference: text("provider_reference").notNull(),
  attribution: jsonb("attribution").notNull().default({}),
  settledAt: timestamp("settled_at", { withTimezone: true }).notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("commerce_settlements_order_idx").on(t.orderDbId),
  index("commerce_settlements_subscription_idx").on(t.subscriptionContractId),
  uniqueIndex("commerce_settlements_id_uidx").on(t.settlementId),
  uniqueIndex("commerce_settlements_provider_uidx").on(t.businessId, t.providerReference),
]);
