import { db, ashProjectsTable, type AshProject } from "@workspace/db";
import { eq, and, desc, isNull } from "drizzle-orm";
import { complete } from "../openrouter";
import { MODELS } from "../models";
import { logger } from "../logger";

// ─── Project Manager (Executive Brain) ─────────────────────────────────────
// Owns the `ash_projects` table: finding the right project for an incoming
// request (an existing one to continue, or a brand-new one), and keeping its
// rollup fields (phase, progress, tool stack) up to date. Does not talk to
// the AI Orchestrator or OpenRouter directly except for the tiny naming call
// below — all real execution stays in the existing pipeline.

const NEW_PROJECT_KEYWORDS = [
  "new business", "new project", "new system", "start over", "different business",
  "another business", "start a new", "build a new", "from scratch",
  "change topic", "different idea", "new idea", "switch business", "switch project",
];

// Provider/tool changes stay inside the active project. Treat an indefinite-
// article switch as a new entity only when the request also refers to it as its
// own project ("build its site") or explicitly uses business-like language.
const ENTITY_SWITCH = /\bswitch(?:ing)?\s+to\s+(?:a|an)\s+[a-z0-9][a-z0-9\s-]{1,60}?\s+(?:and|then|so)\s+(?:build|create|launch|start|set up)\b/i;
const ENTITY_OWNERSHIP = /\b(?:its|their|business|store|brand|company|venture)\b/i;

/**
 * Decides whether `message` should continue the caller's most recent active
 * project or spin up a new one, then returns that project (creating it if
 * needed). Cheap heuristics first; a lightweight AI call only names brand-new
 * projects (no AI call needed to continue an existing one).
 */
export async function resolveActiveProject(params: {
  userId: number;
  message: string;
  systemInstanceId?: number;
  businessId?: number | null;
  deterministic?: boolean;
}): Promise<{ project: AshProject; isNew: boolean }> {
  const { userId, message, systemInstanceId, businessId = null } = params;

  // 1. A systemInstanceId pins the request to whichever project already owns
  // that build, regardless of keywords — the user is clearly working inside it.
  if (systemInstanceId != null) {
    const [linked] = await db
      .select()
      .from(ashProjectsTable)
      .where(and(
        eq(ashProjectsTable.userId, userId),
        eq(ashProjectsTable.systemInstanceId, systemInstanceId),
        ...(businessId == null ? [] : [eq(ashProjectsTable.businessId, businessId)]),
      ));
    if (linked) return { project: linked, isNew: false };
  }

  const activeProjects = await db
    .select()
    .from(ashProjectsTable)
    .where(and(
      eq(ashProjectsTable.userId, userId),
      eq(ashProjectsTable.status, "active"),
      businessId == null ? isNull(ashProjectsTable.businessId) : eq(ashProjectsTable.businessId, businessId),
    ))
    .orderBy(desc(ashProjectsTable.updatedAt))
    .limit(10);
  const [mostRecentActive] = activeProjects;

  const lowerMessage = message.toLowerCase();
  const wantsNewProject = NEW_PROJECT_KEYWORDS.some((kw) => lowerMessage.includes(kw)) || (ENTITY_SWITCH.test(message) && ENTITY_OWNERSHIP.test(message));

  const exactActiveProject = activeProjects.find((project) => project.objective === message.slice(0, 4000));
  if (exactActiveProject) return { project: exactActiveProject, isNew: false };
  if (mostRecentActive && !wantsNewProject) {
    return { project: mostRecentActive, isNew: false };
  }

  const project = await createProject({ userId, message, systemInstanceId, businessId, deterministic: params.deterministic });
  return { project, isNew: true };
}

async function createProject(params: {
  userId: number;
  message: string;
  systemInstanceId?: number;
  businessId?: number | null;
  deterministic?: boolean;
}): Promise<AshProject> {
  const { userId, message, systemInstanceId, businessId = null } = params;
  const name = params.deterministic ? message.slice(0, 60) : await deriveProjectName(message, params.userId);

  const [project] = await db
    .insert(ashProjectsTable)
    .values({
      userId,
      systemInstanceId: systemInstanceId ?? null,
      businessId,
      name,
      status: "active",
      objective: message.slice(0, 4000),
      currentPhase: "planning",
      progress: 0,
    })
    .returning();

  return project;
}

// Short, best-effort naming call — falls back to a truncated slice of the
// message if the model call fails, so project creation never blocks on AI.
async function deriveProjectName(message: string, userId: number): Promise<string> {
  try {
    const result = await complete({
      userId,
      systemPrompt:
        "You name business/software projects. Reply with ONLY a short project name (2-6 words), no quotes, no punctuation at the end.",
      prompt: `Name a project for this request:\n\n${message.slice(0, 500)}`,
      model: MODELS.utility,
      ashSubsystem: "executive_brain",
      agentId: "project_manager",
      capability: "classification",
    });
    const name = result.content.trim().replace(/^["']|["']$/g, "").slice(0, 80);
    return name.length > 0 ? name : message.slice(0, 60);
  } catch (err) {
    logger.warn({ err }, "Executive Brain: project naming call failed, using fallback name");
    return message.slice(0, 60);
  }
}

export async function updateProjectRollup(params: {
  projectId: number;
  currentPhase?: string;
  currentTaskId?: number | null;
  progress?: number;
  connectedServices?: string[];
  aiToolStack?: string[];
}): Promise<void> {
  const { projectId, ...rest } = params;
  const patch: Record<string, unknown> = {};
  if (rest.currentPhase !== undefined) patch.currentPhase = rest.currentPhase;
  if (rest.currentTaskId !== undefined) patch.currentTaskId = rest.currentTaskId;
  if (rest.progress !== undefined) patch.progress = rest.progress;
  if (rest.connectedServices !== undefined) patch.connectedServices = rest.connectedServices;
  if (rest.aiToolStack !== undefined) patch.aiToolStack = rest.aiToolStack;
  if (Object.keys(patch).length === 0) return;

  await db.update(ashProjectsTable).set(patch).where(eq(ashProjectsTable.id, projectId));
}

export async function listProjects(userId: number): Promise<AshProject[]> {
  return db
    .select()
    .from(ashProjectsTable)
    .where(eq(ashProjectsTable.userId, userId))
    .orderBy(desc(ashProjectsTable.updatedAt));
}

export async function getProject(userId: number, projectId: number): Promise<AshProject | null> {
  const [project] = await db
    .select()
    .from(ashProjectsTable)
    .where(and(eq(ashProjectsTable.id, projectId), eq(ashProjectsTable.userId, userId)));
  return project ?? null;
}
