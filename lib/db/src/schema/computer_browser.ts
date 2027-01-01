import { pgTable, serial, integer, text, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";
import { deviceControlSessions } from "./device_control";

/** ASCENSION Phase 14 orchestration state. This is a thin coordination layer:
 * device-agent authority remains in device control, browser action execution remains
 * in browser intelligence, and remote viewport streaming remains in NEXUS compute. */
const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const computerBrowserSessions = pgTable("computer_browser_sessions", {
  id: serial("id").primaryKey(),
  sessionId: text("session_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  executionPlane: text("execution_plane").notNull(),
  deviceControlSessionDbId: integer("device_control_session_db_id").references(() => deviceControlSessions.id, { onDelete: "set null" }),
  status: text("status").notNull().default("active"),
  startUrl: text("start_url"),
  currentUrl: text("current_url"),
  currentTitle: text("current_title"),
  currentDomSha256: text("current_dom_sha256"),
  viewportVisibility: jsonb("viewport_visibility").notNull().default({}),
  intervention: jsonb("intervention").notNull().default({}),
  recoveryCount: integer("recovery_count").notNull().default(0),
  lastCheckpoint: jsonb("last_checkpoint").notNull().default({}),
  outcome: jsonb("outcome").notNull().default({}),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  lastActivityAt: timestamp("last_activity_at", { withTimezone: true }),
  terminatedAt: timestamp("terminated_at", { withTimezone: true }),
  terminationReason: text("termination_reason"),
  idempotencyKey: text("idempotency_key").notNull(),
  ...timestamps,
}, (t) => [
  index("computer_browser_sessions_user_idx").on(t.userId, t.status),
  index("computer_browser_sessions_business_idx").on(t.userId, t.businessId),
  index("computer_browser_sessions_device_control_idx").on(t.deviceControlSessionDbId),
  uniqueIndex("computer_browser_sessions_id_uidx").on(t.sessionId),
  uniqueIndex("computer_browser_sessions_idem_uidx").on(t.userId, t.idempotencyKey),
]);

export const computerBrowserEvents = pgTable("computer_browser_events", {
  id: serial("id").primaryKey(),
  sessionDbId: integer("session_db_id").notNull().references(() => computerBrowserSessions.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(),
  actor: text("actor").notNull().default("system"),
  summary: text("summary").notNull(),
  details: jsonb("details").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("computer_browser_events_session_idx").on(t.sessionDbId, t.createdAt),
  index("computer_browser_events_user_idx").on(t.userId, t.createdAt),
]);

export type ComputerBrowserSession = typeof computerBrowserSessions.$inferSelect;
export type ComputerBrowserEvent = typeof computerBrowserEvents.$inferSelect;
