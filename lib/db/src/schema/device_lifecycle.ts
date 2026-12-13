import { pgTable, serial, integer, text, timestamp, jsonb, boolean, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

// Phase 13 device lifecycle: shared server-owned conversations, device-bound
// permission scopes, reconnectable sessions, ordered ASH Live protocol events,
// and mobile/desktop/Unreal surface metadata. Native signed releases and real
// Unreal assets are external artifacts; this schema records protocol state only.

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const deviceIdentities = pgTable("device_identities", {
  id: serial("id").primaryKey(),
  deviceId: text("device_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  surface: text("surface").notNull(),
  status: text("status").notNull().default("active"),
  scopes: jsonb("scopes").notNull().default([]),
  metadata: jsonb("metadata").notNull().default({}),
  idempotencyKey: text("idempotency_key").notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("device_identities_user_idx").on(t.userId),
  index("device_identities_surface_idx").on(t.userId, t.surface),
  uniqueIndex("device_identities_id_uidx").on(t.deviceId),
  uniqueIndex("device_identities_idem_uidx").on(t.userId, t.idempotencyKey),
]);

export const deviceConversations = pgTable("device_conversations", {
  id: serial("id").primaryKey(),
  conversationId: text("conversation_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  status: text("status").notNull().default("active"),
  stateJson: jsonb("state_json").notNull().default({}),
  latestSequence: integer("latest_sequence").notNull().default(0),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("device_conversations_user_idx").on(t.userId),
  uniqueIndex("device_conversations_id_uidx").on(t.conversationId),
  uniqueIndex("device_conversations_idem_uidx").on(t.userId, t.idempotencyKey),
]);

export const deviceSessions = pgTable("device_sessions", {
  id: serial("id").primaryKey(),
  sessionId: text("session_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  deviceDbId: integer("device_db_id").notNull().references(() => deviceIdentities.id, { onDelete: "cascade" }),
  conversationDbId: integer("conversation_db_id").notNull().references(() => deviceConversations.id, { onDelete: "cascade" }),
  surface: text("surface").notNull(),
  page: text("page"),
  speak: boolean("speak").notNull().default(false),
  voice: text("voice").notNull().default("nova"),
  status: text("status").notNull().default("active"),
  lastEventSeq: integer("last_event_seq").notNull().default(0),
  reconnectCount: integer("reconnect_count").notNull().default(0),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
  disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("device_sessions_user_idx").on(t.userId),
  index("device_sessions_device_idx").on(t.deviceDbId),
  index("device_sessions_conversation_idx").on(t.conversationDbId),
  index("device_sessions_status_idx").on(t.status),
  uniqueIndex("device_sessions_id_uidx").on(t.sessionId),
  uniqueIndex("device_sessions_idem_uidx").on(t.userId, t.idempotencyKey),
]);

export const deviceEvents = pgTable("device_events", {
  id: serial("id").primaryKey(),
  eventId: text("event_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  conversationDbId: integer("conversation_db_id").notNull().references(() => deviceConversations.id, { onDelete: "cascade" }),
  sessionDbId: integer("session_db_id").references(() => deviceSessions.id, { onDelete: "set null" }),
  deviceDbId: integer("device_db_id").references(() => deviceIdentities.id, { onDelete: "set null" }),
  sequence: integer("sequence").notNull(),
  eventType: text("event_type").notNull(),
  actorRole: text("actor_role").notNull(),
  payload: jsonb("payload").notNull().default({}),
  turnId: text("turn_id"),
  idempotencyKey: text("idempotency_key").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("device_events_conversation_seq_idx").on(t.conversationDbId, t.sequence),
  index("device_events_session_idx").on(t.sessionDbId),
  index("device_events_type_idx").on(t.eventType),
  uniqueIndex("device_events_id_uidx").on(t.eventId),
  uniqueIndex("device_events_sequence_uidx").on(t.conversationDbId, t.sequence),
  uniqueIndex("device_events_idem_uidx").on(t.conversationDbId, t.idempotencyKey),
]);
