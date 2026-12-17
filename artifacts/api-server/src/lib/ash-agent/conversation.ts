// Server-owned continuity for ASH conversations. Existing clients may keep
// sending explicit history; when they provide a chat session id, this becomes
// the canonical cross-page history so navigation does not restart the turn.
import { and, eq } from "drizzle-orm";
import { db, chatSessionsTable, type ChatSession } from "@workspace/db";
import { storedBusinessId, type FrozenBusinessContext } from "../business-context";

export interface AshConversationMessage {
  role: "user" | "assistant";
  content: string;
}

const HISTORY_LIMIT = 40;

function parseState(stateJson: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(stateJson || "{}");
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function normalizeMessages(value: unknown): AshConversationMessage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const row = item as { role?: unknown; content?: unknown };
    if ((row.role !== "user" && row.role !== "assistant") || typeof row.content !== "string" || !row.content.trim()) return [];
    const role: "user" | "assistant" = row.role;
    return [{ role, content: row.content.slice(0, 8000) }];
  }).slice(-HISTORY_LIMIT);
}

function messagesFromState(state: Record<string, unknown>): AshConversationMessage[] {
  const ashMessages = normalizeMessages(state["ashMessages"]);
  if (ashMessages.length) return ashMessages;
  // Builder sessions already store rich message objects in `messages`. Read
  // their role/content for continuity but never rewrite that legacy array.
  return normalizeMessages(state["messages"]);
}

export async function loadAshConversation(userId: number, sessionId: number):
  Promise<{ session: ChatSession; messages: AshConversationMessage[] } | null> {
  const [session] = await db.select().from(chatSessionsTable)
    .where(and(eq(chatSessionsTable.id, sessionId), eq(chatSessionsTable.userId, userId)))
    .limit(1);
  if (!session) return null;
  return { session, messages: messagesFromState(parseState(session.stateJson)) };
}


export function ashConversationBusinessId(session: ChatSession): number | null {
  return storedBusinessId(parseState(session.stateJson)["businessContext"]);
}


export class AshConversationBusinessConflictError extends Error {
  constructor() {
    super("Conversation business context changed while the turn was running");
    this.name = "AshConversationBusinessConflictError";
  }
}

/** Atomically binds an unbound server-owned conversation, serializing concurrent first turns. */
export async function bindAshConversationBusiness(
  userId: number,
  sessionId: number,
  businessContext: FrozenBusinessContext,
): Promise<"bound" | "same" | "conflict" | "missing"> {
  return db.transaction(async (tx) => {
    const [session] = await tx.select().from(chatSessionsTable)
      .where(and(eq(chatSessionsTable.id, sessionId), eq(chatSessionsTable.userId, userId)))
      .for("update")
      .limit(1);
    if (!session) return "missing";
    const state = parseState(session.stateJson);
    const existing = storedBusinessId(state["businessContext"]);
    if (existing != null) return existing === businessContext.businessId ? "same" : "conflict";
    await tx.update(chatSessionsTable)
      .set({ stateJson: JSON.stringify({ ...state, businessContext }) })
      .where(eq(chatSessionsTable.id, session.id));
    return "bound";
  });
}

export async function setAshConversationPhase(userId: number, sessionId: number, phase: "active" | "idle" | "error"): Promise<void> {
  await db.update(chatSessionsTable)
    .set({ phase })
    .where(and(eq(chatSessionsTable.id, sessionId), eq(chatSessionsTable.userId, userId)));
}

export async function appendAshConversation(opts: {
  userId: number;
  sessionId: number;
  userMessage: string;
  assistantReply: string;
  businessContext?: FrozenBusinessContext | null;
  expectedBusinessId?: number | null;
}): Promise<{ sessionId: number; messageCount: number; phase: string } | null> {
  return db.transaction(async (tx) => {
    const [session] = await tx.select().from(chatSessionsTable)
      .where(and(eq(chatSessionsTable.id, opts.sessionId), eq(chatSessionsTable.userId, opts.userId)))
      .for("update")
      .limit(1);
    if (!session) return null;
    const state = parseState(session.stateJson);
    const existingBusinessId = storedBusinessId(state["businessContext"]);
    if (existingBusinessId !== (opts.expectedBusinessId ?? null)) throw new AshConversationBusinessConflictError();
    const messages = [
      ...messagesFromState(state),
      { role: "user" as const, content: opts.userMessage.slice(0, 8000) },
      ...(opts.assistantReply.trim() ? [{ role: "assistant" as const, content: opts.assistantReply.slice(0, 8000) }] : []),
    ].slice(-HISTORY_LIMIT);
    const title = session.title === "New Session" || !session.title.trim()
      ? opts.userMessage.replace(/\s+/g, " ").trim().slice(0, 80) || session.title
      : session.title;
    const [updated] = await tx.update(chatSessionsTable)
      .set({
        title,
        stateJson: JSON.stringify({
          ...state,
          ashMessages: messages,
          ...(state["businessContext"] == null && opts.businessContext ? { businessContext: opts.businessContext } : {}),
        }),
        messageCount: messages.length,
        phase: "idle",
      })
      .where(eq(chatSessionsTable.id, session.id))
      .returning({ id: chatSessionsTable.id, messageCount: chatSessionsTable.messageCount, phase: chatSessionsTable.phase });
    return updated ? { sessionId: updated.id, messageCount: updated.messageCount, phase: updated.phase } : null;
  });
}
