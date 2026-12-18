import { pgTable, serial, integer, text, timestamp, jsonb, boolean, index, uniqueIndex } from "drizzle-orm/pg-core";
import { businessesTable } from "./businesses";
import { usersTable } from "./users";
import { sggExchangeListings, sggExchangeTransactions } from "./sgg_exchange";
import { businessConnectionsTable } from "./business_connections";

export const SECURE_TRANSFER_SCOPES = ["business", "business_portfolio", "entire_empire"] as const;
export type SecureTransferScope = (typeof SECURE_TRANSFER_SCOPES)[number];

export const SECURE_TRANSFER_STAGES = [
  "listed",
  "verified",
  "negotiated",
  "due_diligence",
  "authorized",
  "agreement",
  "payment_verification",
  "transfer_preparation",
  "asset_transfer",
  "access_rotation",
  "buyer_acceptance",
  "completed",
] as const;
export type SecureTransferStage = (typeof SECURE_TRANSFER_STAGES)[number];

export const secureTransfers = pgTable("secure_transfers", {
  id: serial("id").primaryKey(),
  transferId: text("transfer_id").notNull(),
  transactionDbId: integer("transaction_db_id").references(() => sggExchangeTransactions.id, { onDelete: "set null" }),
  listingDbId: integer("listing_db_id").references(() => sggExchangeListings.id, { onDelete: "set null" }),
  sellerUserId: integer("seller_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  buyerUserId: integer("buyer_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  scope: text("scope").notNull().default("business"),
  primaryBusinessId: integer("primary_business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  businessIds: jsonb("business_ids").notNull().default([]),
  state: text("state").notNull().default("listed"),
  disputeStatus: text("dispute_status"),
  disputeReason: text("dispute_reason"),
  amountCents: integer("amount_cents"),
  currency: text("currency").notNull().default("USD"),
  authorization: jsonb("authorization").notNull().default({}),
  agreement: jsonb("agreement").notNull().default({}),
  paymentVerification: jsonb("payment_verification").notNull().default({}),
  escrowContract: jsonb("escrow_contract").notNull().default({}),
  financialControls: jsonb("financial_controls").notNull().default({}),
  transferPlan: jsonb("transfer_plan").notNull().default({}),
  backupSummary: jsonb("backup_summary").notNull().default({}),
  integrity: jsonb("integrity").notNull().default({}),
  recovery: jsonb("recovery").notNull().default({}),
  completionEvidence: jsonb("completion_evidence").notNull().default({}),
  metadata: jsonb("metadata").notNull().default({}),
  idempotencyKey: text("idempotency_key").notNull(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
  uniqueIndex("secure_transfers_id_uidx").on(t.transferId),
  uniqueIndex("secure_transfers_transaction_uidx").on(t.transactionDbId),
  uniqueIndex("secure_transfers_idem_uidx").on(t.sellerUserId, t.idempotencyKey),
  index("secure_transfers_seller_idx").on(t.sellerUserId, t.state),
  index("secure_transfers_buyer_idx").on(t.buyerUserId, t.state),
]);

export const secureTransferItems = pgTable("secure_transfer_items", {
  id: serial("id").primaryKey(),
  itemId: text("item_id").notNull(),
  transferDbId: integer("transfer_db_id").notNull().references(() => secureTransfers.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  assetDbId: integer("asset_db_id"),
  itemType: text("item_type").notNull(),
  itemKey: text("item_key").notNull(),
  name: text("name").notNull(),
  included: boolean("included").notNull().default(true),
  transferStatus: text("transfer_status").notNull().default("pending"),
  dependencyMap: jsonb("dependency_map").notNull().default({}),
  providerRestriction: jsonb("provider_restriction").notNull().default({}),
  externalReference: text("external_reference"),
  integrityChecksum: text("integrity_checksum"),
  metadata: jsonb("metadata").notNull().default({}),
  transferredAt: timestamp("transferred_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
  uniqueIndex("secure_transfer_items_id_uidx").on(t.itemId),
  uniqueIndex("secure_transfer_items_key_uidx").on(t.transferDbId, t.itemKey),
  index("secure_transfer_items_transfer_idx").on(t.transferDbId, t.included),
  index("secure_transfer_items_business_idx").on(t.businessId),
]);

export const secureTransferDataRooms = pgTable("secure_transfer_data_rooms", {
  id: serial("id").primaryKey(),
  roomId: text("room_id").notNull(),
  transferDbId: integer("transfer_db_id").notNull().references(() => secureTransfers.id, { onDelete: "cascade" }),
  sellerUserId: integer("seller_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  buyerUserId: integer("buyer_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("sealed"),
  accessScope: jsonb("access_scope").notNull().default({}),
  confidentialPackage: jsonb("confidential_package").notNull().default({}),
  findings: jsonb("findings").notNull().default([]),
  riskRegister: jsonb("risk_register").notNull().default([]),
  grantedAt: timestamp("granted_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  accessRevokedAt: timestamp("access_revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
  uniqueIndex("secure_transfer_data_rooms_id_uidx").on(t.roomId),
  uniqueIndex("secure_transfer_data_rooms_transfer_uidx").on(t.transferDbId),
  index("secure_transfer_data_rooms_buyer_idx").on(t.buyerUserId, t.status),
]);

export const secureTransferCredentialRotations = pgTable("secure_transfer_credential_rotations", {
  id: serial("id").primaryKey(),
  rotationId: text("rotation_id").notNull(),
  transferDbId: integer("transfer_db_id").notNull().references(() => secureTransfers.id, { onDelete: "cascade" }),
  businessConnectionDbId: integer("business_connection_db_id").references(() => businessConnectionsTable.id, { onDelete: "set null" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  platformName: text("platform_name").notNull(),
  sellerCredentialRefId: integer("seller_credential_ref_id"),
  rotationStatus: text("rotation_status").notNull().default("pending"),
  providerTransferStatus: text("provider_transfer_status").notNull().default("coordination_recorded"),
  sellerAccessRevoked: boolean("seller_access_revoked").notNull().default(false),
  buyerReconnectionStatus: text("buyer_reconnection_status").notNull().default("pending"),
  rotationEvidence: jsonb("rotation_evidence").notNull().default({}),
  rotatedAt: timestamp("rotated_at", { withTimezone: true }),
  reconnectedAt: timestamp("reconnected_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
  uniqueIndex("secure_transfer_credential_rotations_id_uidx").on(t.rotationId),
  uniqueIndex("secure_transfer_credential_rotations_connection_uidx").on(t.transferDbId, t.businessConnectionDbId),
  index("secure_transfer_credential_rotations_transfer_idx").on(t.transferDbId),
]);

export const secureTransferKnowledgeHandoffs = pgTable("secure_transfer_knowledge_handoffs", {
  id: serial("id").primaryKey(),
  handoffId: text("handoff_id").notNull(),
  transferDbId: integer("transfer_db_id").notNull().references(() => secureTransfers.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  payloadHash: text("payload_hash").notNull(),
  includedCategories: jsonb("included_categories").notNull().default([]),
  excludedCategories: jsonb("excluded_categories").notNull().default([]),
  buyerKnowledgeEntryId: integer("buyer_knowledge_entry_id"),
  preservationEvidence: jsonb("preservation_evidence").notNull().default({}),
  status: text("status").notNull().default("pending"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("secure_transfer_knowledge_handoffs_id_uidx").on(t.handoffId),
  uniqueIndex("secure_transfer_knowledge_handoffs_business_uidx").on(t.transferDbId, t.businessId),
  index("secure_transfer_knowledge_handoffs_transfer_idx").on(t.transferDbId),
]);

export const secureTransferRecoveryPoints = pgTable("secure_transfer_recovery_points", {
  id: serial("id").primaryKey(),
  recoveryPointId: text("recovery_point_id").notNull(),
  transferDbId: integer("transfer_db_id").notNull().references(() => secureTransfers.id, { onDelete: "cascade" }),
  checkpointStage: text("checkpoint_stage").notNull(),
  ownershipSnapshot: jsonb("ownership_snapshot").notNull().default({}),
  connectionSnapshot: jsonb("connection_snapshot").notNull().default({}),
  assetSnapshot: jsonb("asset_snapshot").notNull().default({}),
  integrityChecksum: text("integrity_checksum").notNull(),
  status: text("status").notNull().default("available"),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("secure_transfer_recovery_points_id_uidx").on(t.recoveryPointId),
  uniqueIndex("secure_transfer_recovery_points_stage_uidx").on(t.transferDbId, t.checkpointStage),
  index("secure_transfer_recovery_points_transfer_idx").on(t.transferDbId),
]);

export const secureTransferEvents = pgTable("secure_transfer_events", {
  id: serial("id").primaryKey(),
  transferDbId: integer("transfer_db_id").notNull().references(() => secureTransfers.id, { onDelete: "cascade" }),
  actorUserId: integer("actor_user_id").references(() => usersTable.id, { onDelete: "set null" }),
  eventType: text("event_type").notNull(),
  stage: text("stage"),
  payload: jsonb("payload").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("secure_transfer_events_transfer_idx").on(t.transferDbId, t.createdAt),
  index("secure_transfer_events_actor_idx").on(t.actorUserId),
]);

export type SecureTransfer = typeof secureTransfers.$inferSelect;
export type SecureTransferItem = typeof secureTransferItems.$inferSelect;
export type SecureTransferDataRoom = typeof secureTransferDataRooms.$inferSelect;
export type SecureTransferCredentialRotation = typeof secureTransferCredentialRotations.$inferSelect;
export type SecureTransferKnowledgeHandoff = typeof secureTransferKnowledgeHandoffs.$inferSelect;
export type SecureTransferRecoveryPoint = typeof secureTransferRecoveryPoints.$inferSelect;
export type SecureTransferEvent = typeof secureTransferEvents.$inferSelect;
