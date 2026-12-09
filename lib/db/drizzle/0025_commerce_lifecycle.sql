CREATE TABLE "commerce_checkout_sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"checkout_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"customer_id" text NOT NULL,
	"offer_id" text,
	"status" text DEFAULT 'open' NOT NULL,
	"idempotency_key" text NOT NULL,
	"currency" text NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"subtotal_cents" integer NOT NULL,
	"fee_cents" integer,
	"total_cents" integer NOT NULL,
	"attribution" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"completed_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_digital_deliveries" (
	"id" serial PRIMARY KEY NOT NULL,
	"delivery_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"customer_id" text NOT NULL,
	"order_db_id" integer,
	"order_item_db_id" integer,
	"entitlement_db_id" integer,
	"artifact_label" text NOT NULL,
	"content_digest" text NOT NULL,
	"status" text DEFAULT 'available' NOT NULL,
	"delivery_count" integer DEFAULT 0 NOT NULL,
	"first_delivered_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_entitlements" (
	"id" serial PRIMARY KEY NOT NULL,
	"entitlement_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"customer_id" text NOT NULL,
	"order_db_id" integer,
	"order_item_db_id" integer,
	"subscription_contract_id" text,
	"scope_type" text NOT NULL,
	"scope_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"activated_at" timestamp with time zone,
	"suspended_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_fulfillments" (
	"id" serial PRIMARY KEY NOT NULL,
	"fulfillment_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"order_db_id" integer NOT NULL,
	"order_item_db_id" integer,
	"status" text DEFAULT 'pending' NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"tracking_reference" text,
	"supplier_operation_key" text,
	"last_event_key" text,
	"last_event_at" timestamp with time zone,
	"uncertainty_reason" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_inventory_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"product_id" text NOT NULL,
	"variant_id" text,
	"variant_key" text DEFAULT '' NOT NULL,
	"sku" text NOT NULL,
	"supplier_db_id" integer,
	"supplier_sku" text,
	"on_hand" integer DEFAULT 0 NOT NULL,
	"reserved" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"cost_cents" integer,
	"currency" text DEFAULT 'USD' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_inventory_movements" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"inventory_db_id" integer NOT NULL,
	"movement_key" text NOT NULL,
	"movement_type" text NOT NULL,
	"quantity" integer NOT NULL,
	"on_hand_before" integer NOT NULL,
	"on_hand_after" integer NOT NULL,
	"reserved_before" integer NOT NULL,
	"reserved_after" integer NOT NULL,
	"order_db_id" integer,
	"return_db_id" integer,
	"supplier_operation_key" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_ledger_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"entry_key" text NOT NULL,
	"entry_type" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"order_db_id" integer,
	"order_item_db_id" integer,
	"subscription_contract_id" text,
	"customer_id" text,
	"attribution" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"posted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_license_activations" (
	"id" serial PRIMARY KEY NOT NULL,
	"license_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"customer_id" text NOT NULL,
	"activation_key" text NOT NULL,
	"device_fingerprint" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_licenses" (
	"id" serial PRIMARY KEY NOT NULL,
	"license_id" text NOT NULL,
	"key_hash" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"customer_id" text NOT NULL,
	"order_item_db_id" integer,
	"entitlement_db_id" integer,
	"product_id" text NOT NULL,
	"seats" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_lifecycle_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"event_key" text NOT NULL,
	"event_type" text NOT NULL,
	"status" text NOT NULL,
	"order_db_id" integer,
	"subscription_contract_id" text,
	"customer_id" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_order_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"order_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"line_id" text NOT NULL,
	"product_id" text NOT NULL,
	"variant_id" text,
	"item_type" text NOT NULL,
	"title" text NOT NULL,
	"quantity" integer NOT NULL,
	"unit_amount_cents" integer NOT NULL,
	"total_amount_cents" integer NOT NULL,
	"delivery_state" text DEFAULT 'pending' NOT NULL,
	"supplier_sku" text,
	"billing_interval" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_orders" (
	"id" serial PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"checkout_db_id" integer,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"customer_id" text NOT NULL,
	"status" text DEFAULT 'paid' NOT NULL,
	"payment_status" text DEFAULT 'paid' NOT NULL,
	"currency" text NOT NULL,
	"subtotal_cents" integer NOT NULL,
	"fee_cents" integer DEFAULT 0 NOT NULL,
	"total_cents" integer NOT NULL,
	"net_cents" integer NOT NULL,
	"attribution" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_lifecycle_event_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_returns" (
	"id" serial PRIMARY KEY NOT NULL,
	"return_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"customer_id" text NOT NULL,
	"order_db_id" integer NOT NULL,
	"order_item_db_id" integer,
	"idempotency_key" text NOT NULL,
	"quantity" integer NOT NULL,
	"amount_cents" integer DEFAULT 0 NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"restock" boolean DEFAULT false NOT NULL,
	"restocked_at" timestamp with time zone,
	"refunded_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_settlements" (
	"id" serial PRIMARY KEY NOT NULL,
	"settlement_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"order_db_id" integer,
	"subscription_contract_id" text,
	"status" text DEFAULT 'settled' NOT NULL,
	"gross_cents" integer NOT NULL,
	"fee_cents" integer DEFAULT 0 NOT NULL,
	"net_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"provider_reference" text NOT NULL,
	"attribution" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"settled_at" timestamp with time zone NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_supplier_operations" (
	"id" serial PRIMARY KEY NOT NULL,
	"supplier_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"operation_key" text NOT NULL,
	"operation_type" text NOT NULL,
	"status" text NOT NULL,
	"request" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"response" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_supplier_stock_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"supplier_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"supplier_sku" text NOT NULL,
	"product_id" text NOT NULL,
	"variant_key" text DEFAULT '' NOT NULL,
	"quantity" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"cost_cents" integer,
	"currency" text DEFAULT 'USD' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_suppliers" (
	"id" serial PRIMARY KEY NOT NULL,
	"supplier_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"name" text NOT NULL,
	"adapter_type" text DEFAULT 'typed_sandbox' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_usage_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"customer_id" text NOT NULL,
	"subscription_contract_id" text,
	"entitlement_db_id" integer,
	"idempotency_key" text NOT NULL,
	"metric" text NOT NULL,
	"quantity" integer NOT NULL,
	"unit_amount_cents" integer DEFAULT 0 NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "commerce_checkout_sessions" ADD CONSTRAINT "commerce_checkout_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_checkout_sessions" ADD CONSTRAINT "commerce_checkout_sessions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_digital_deliveries" ADD CONSTRAINT "commerce_digital_deliveries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_digital_deliveries" ADD CONSTRAINT "commerce_digital_deliveries_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_digital_deliveries" ADD CONSTRAINT "commerce_digital_deliveries_order_db_id_commerce_orders_id_fk" FOREIGN KEY ("order_db_id") REFERENCES "public"."commerce_orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_digital_deliveries" ADD CONSTRAINT "commerce_digital_deliveries_order_item_db_id_commerce_order_items_id_fk" FOREIGN KEY ("order_item_db_id") REFERENCES "public"."commerce_order_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_digital_deliveries" ADD CONSTRAINT "commerce_digital_deliveries_entitlement_db_id_commerce_entitlements_id_fk" FOREIGN KEY ("entitlement_db_id") REFERENCES "public"."commerce_entitlements"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_entitlements" ADD CONSTRAINT "commerce_entitlements_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_entitlements" ADD CONSTRAINT "commerce_entitlements_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_entitlements" ADD CONSTRAINT "commerce_entitlements_order_db_id_commerce_orders_id_fk" FOREIGN KEY ("order_db_id") REFERENCES "public"."commerce_orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_entitlements" ADD CONSTRAINT "commerce_entitlements_order_item_db_id_commerce_order_items_id_fk" FOREIGN KEY ("order_item_db_id") REFERENCES "public"."commerce_order_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_fulfillments" ADD CONSTRAINT "commerce_fulfillments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_fulfillments" ADD CONSTRAINT "commerce_fulfillments_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_fulfillments" ADD CONSTRAINT "commerce_fulfillments_order_db_id_commerce_orders_id_fk" FOREIGN KEY ("order_db_id") REFERENCES "public"."commerce_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_fulfillments" ADD CONSTRAINT "commerce_fulfillments_order_item_db_id_commerce_order_items_id_fk" FOREIGN KEY ("order_item_db_id") REFERENCES "public"."commerce_order_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_inventory_items" ADD CONSTRAINT "commerce_inventory_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_inventory_items" ADD CONSTRAINT "commerce_inventory_items_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_inventory_items" ADD CONSTRAINT "commerce_inventory_items_supplier_db_id_commerce_suppliers_id_fk" FOREIGN KEY ("supplier_db_id") REFERENCES "public"."commerce_suppliers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_inventory_movements" ADD CONSTRAINT "commerce_inventory_movements_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_inventory_movements" ADD CONSTRAINT "commerce_inventory_movements_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_inventory_movements" ADD CONSTRAINT "commerce_inventory_movements_inventory_db_id_commerce_inventory_items_id_fk" FOREIGN KEY ("inventory_db_id") REFERENCES "public"."commerce_inventory_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_inventory_movements" ADD CONSTRAINT "commerce_inventory_movements_order_db_id_commerce_orders_id_fk" FOREIGN KEY ("order_db_id") REFERENCES "public"."commerce_orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_ledger_entries" ADD CONSTRAINT "commerce_ledger_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_ledger_entries" ADD CONSTRAINT "commerce_ledger_entries_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_ledger_entries" ADD CONSTRAINT "commerce_ledger_entries_order_db_id_commerce_orders_id_fk" FOREIGN KEY ("order_db_id") REFERENCES "public"."commerce_orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_ledger_entries" ADD CONSTRAINT "commerce_ledger_entries_order_item_db_id_commerce_order_items_id_fk" FOREIGN KEY ("order_item_db_id") REFERENCES "public"."commerce_order_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_license_activations" ADD CONSTRAINT "commerce_license_activations_license_db_id_commerce_licenses_id_fk" FOREIGN KEY ("license_db_id") REFERENCES "public"."commerce_licenses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_license_activations" ADD CONSTRAINT "commerce_license_activations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_license_activations" ADD CONSTRAINT "commerce_license_activations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_licenses" ADD CONSTRAINT "commerce_licenses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_licenses" ADD CONSTRAINT "commerce_licenses_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_licenses" ADD CONSTRAINT "commerce_licenses_order_item_db_id_commerce_order_items_id_fk" FOREIGN KEY ("order_item_db_id") REFERENCES "public"."commerce_order_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_licenses" ADD CONSTRAINT "commerce_licenses_entitlement_db_id_commerce_entitlements_id_fk" FOREIGN KEY ("entitlement_db_id") REFERENCES "public"."commerce_entitlements"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_lifecycle_events" ADD CONSTRAINT "commerce_lifecycle_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_lifecycle_events" ADD CONSTRAINT "commerce_lifecycle_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_lifecycle_events" ADD CONSTRAINT "commerce_lifecycle_events_order_db_id_commerce_orders_id_fk" FOREIGN KEY ("order_db_id") REFERENCES "public"."commerce_orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_order_items" ADD CONSTRAINT "commerce_order_items_order_db_id_commerce_orders_id_fk" FOREIGN KEY ("order_db_id") REFERENCES "public"."commerce_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_order_items" ADD CONSTRAINT "commerce_order_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_order_items" ADD CONSTRAINT "commerce_order_items_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_checkout_db_id_commerce_checkout_sessions_id_fk" FOREIGN KEY ("checkout_db_id") REFERENCES "public"."commerce_checkout_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_returns" ADD CONSTRAINT "commerce_returns_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_returns" ADD CONSTRAINT "commerce_returns_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_returns" ADD CONSTRAINT "commerce_returns_order_db_id_commerce_orders_id_fk" FOREIGN KEY ("order_db_id") REFERENCES "public"."commerce_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_returns" ADD CONSTRAINT "commerce_returns_order_item_db_id_commerce_order_items_id_fk" FOREIGN KEY ("order_item_db_id") REFERENCES "public"."commerce_order_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_settlements" ADD CONSTRAINT "commerce_settlements_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_settlements" ADD CONSTRAINT "commerce_settlements_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_settlements" ADD CONSTRAINT "commerce_settlements_order_db_id_commerce_orders_id_fk" FOREIGN KEY ("order_db_id") REFERENCES "public"."commerce_orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_supplier_operations" ADD CONSTRAINT "commerce_supplier_operations_supplier_db_id_commerce_suppliers_id_fk" FOREIGN KEY ("supplier_db_id") REFERENCES "public"."commerce_suppliers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_supplier_operations" ADD CONSTRAINT "commerce_supplier_operations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_supplier_operations" ADD CONSTRAINT "commerce_supplier_operations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_supplier_stock_items" ADD CONSTRAINT "commerce_supplier_stock_items_supplier_db_id_commerce_suppliers_id_fk" FOREIGN KEY ("supplier_db_id") REFERENCES "public"."commerce_suppliers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_supplier_stock_items" ADD CONSTRAINT "commerce_supplier_stock_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_supplier_stock_items" ADD CONSTRAINT "commerce_supplier_stock_items_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_suppliers" ADD CONSTRAINT "commerce_suppliers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_suppliers" ADD CONSTRAINT "commerce_suppliers_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_usage_events" ADD CONSTRAINT "commerce_usage_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_usage_events" ADD CONSTRAINT "commerce_usage_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_usage_events" ADD CONSTRAINT "commerce_usage_events_entitlement_db_id_commerce_entitlements_id_fk" FOREIGN KEY ("entitlement_db_id") REFERENCES "public"."commerce_entitlements"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commerce_checkout_user_idx" ON "commerce_checkout_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "commerce_checkout_business_idx" ON "commerce_checkout_sessions" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "commerce_checkout_customer_idx" ON "commerce_checkout_sessions" USING btree ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_checkout_id_uidx" ON "commerce_checkout_sessions" USING btree ("checkout_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_checkout_idem_uidx" ON "commerce_checkout_sessions" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "commerce_digital_deliveries_customer_idx" ON "commerce_digital_deliveries" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "commerce_digital_deliveries_order_idx" ON "commerce_digital_deliveries" USING btree ("order_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_digital_deliveries_id_uidx" ON "commerce_digital_deliveries" USING btree ("delivery_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_digital_deliveries_token_uidx" ON "commerce_digital_deliveries" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "commerce_entitlements_customer_idx" ON "commerce_entitlements" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "commerce_entitlements_order_idx" ON "commerce_entitlements" USING btree ("order_db_id");--> statement-breakpoint
CREATE INDEX "commerce_entitlements_subscription_idx" ON "commerce_entitlements" USING btree ("subscription_contract_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_entitlements_id_uidx" ON "commerce_entitlements" USING btree ("entitlement_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_entitlements_item_uidx" ON "commerce_entitlements" USING btree ("order_item_db_id");--> statement-breakpoint
CREATE INDEX "commerce_fulfillments_order_idx" ON "commerce_fulfillments" USING btree ("order_db_id");--> statement-breakpoint
CREATE INDEX "commerce_fulfillments_status_idx" ON "commerce_fulfillments" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_fulfillments_id_uidx" ON "commerce_fulfillments" USING btree ("fulfillment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_fulfillments_item_uidx" ON "commerce_fulfillments" USING btree ("order_item_db_id");--> statement-breakpoint
CREATE INDEX "commerce_inventory_product_idx" ON "commerce_inventory_items" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "commerce_inventory_business_idx" ON "commerce_inventory_items" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_inventory_product_variant_uidx" ON "commerce_inventory_items" USING btree ("business_id","product_id","variant_key");--> statement-breakpoint
CREATE INDEX "commerce_inventory_movements_item_idx" ON "commerce_inventory_movements" USING btree ("inventory_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_inventory_movements_key_uidx" ON "commerce_inventory_movements" USING btree ("business_id","movement_key");--> statement-breakpoint
CREATE INDEX "commerce_ledger_order_idx" ON "commerce_ledger_entries" USING btree ("order_db_id");--> statement-breakpoint
CREATE INDEX "commerce_ledger_customer_idx" ON "commerce_ledger_entries" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "commerce_ledger_type_idx" ON "commerce_ledger_entries" USING btree ("entry_type");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_ledger_key_uidx" ON "commerce_ledger_entries" USING btree ("business_id","entry_key");--> statement-breakpoint
CREATE INDEX "commerce_license_activations_license_idx" ON "commerce_license_activations" USING btree ("license_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_license_activation_key_uidx" ON "commerce_license_activations" USING btree ("license_db_id","activation_key");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_license_activation_device_uidx" ON "commerce_license_activations" USING btree ("license_db_id","device_fingerprint");--> statement-breakpoint
CREATE INDEX "commerce_licenses_customer_idx" ON "commerce_licenses" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "commerce_licenses_entitlement_idx" ON "commerce_licenses" USING btree ("entitlement_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_licenses_id_uidx" ON "commerce_licenses" USING btree ("license_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_licenses_key_hash_uidx" ON "commerce_licenses" USING btree ("key_hash");--> statement-breakpoint
CREATE INDEX "commerce_lifecycle_events_order_idx" ON "commerce_lifecycle_events" USING btree ("order_db_id");--> statement-breakpoint
CREATE INDEX "commerce_lifecycle_events_type_idx" ON "commerce_lifecycle_events" USING btree ("event_type");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_lifecycle_events_key_uidx" ON "commerce_lifecycle_events" USING btree ("business_id","event_key");--> statement-breakpoint
CREATE INDEX "commerce_order_items_order_idx" ON "commerce_order_items" USING btree ("order_db_id");--> statement-breakpoint
CREATE INDEX "commerce_order_items_product_idx" ON "commerce_order_items" USING btree ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_order_items_line_uidx" ON "commerce_order_items" USING btree ("order_db_id","line_id");--> statement-breakpoint
CREATE INDEX "commerce_orders_user_idx" ON "commerce_orders" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "commerce_orders_business_idx" ON "commerce_orders" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "commerce_orders_customer_idx" ON "commerce_orders" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "commerce_orders_status_idx" ON "commerce_orders" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_orders_id_uidx" ON "commerce_orders" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_orders_checkout_uidx" ON "commerce_orders" USING btree ("checkout_db_id");--> statement-breakpoint
CREATE INDEX "commerce_returns_order_idx" ON "commerce_returns" USING btree ("order_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_returns_id_uidx" ON "commerce_returns" USING btree ("return_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_returns_idem_uidx" ON "commerce_returns" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "commerce_settlements_order_idx" ON "commerce_settlements" USING btree ("order_db_id");--> statement-breakpoint
CREATE INDEX "commerce_settlements_subscription_idx" ON "commerce_settlements" USING btree ("subscription_contract_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_settlements_id_uidx" ON "commerce_settlements" USING btree ("settlement_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_settlements_provider_uidx" ON "commerce_settlements" USING btree ("business_id","provider_reference");--> statement-breakpoint
CREATE INDEX "commerce_supplier_operations_supplier_idx" ON "commerce_supplier_operations" USING btree ("supplier_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_supplier_operations_key_uidx" ON "commerce_supplier_operations" USING btree ("supplier_db_id","operation_key");--> statement-breakpoint
CREATE INDEX "commerce_supplier_stock_product_idx" ON "commerce_supplier_stock_items" USING btree ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_supplier_stock_uidx" ON "commerce_supplier_stock_items" USING btree ("supplier_db_id","supplier_sku");--> statement-breakpoint
CREATE INDEX "commerce_suppliers_business_idx" ON "commerce_suppliers" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_suppliers_id_uidx" ON "commerce_suppliers" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "commerce_usage_subscription_idx" ON "commerce_usage_events" USING btree ("subscription_contract_id");--> statement-breakpoint
CREATE INDEX "commerce_usage_occurred_idx" ON "commerce_usage_events" USING btree ("occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_usage_idem_uidx" ON "commerce_usage_events" USING btree ("business_id","idempotency_key");