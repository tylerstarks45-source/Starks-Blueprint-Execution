import { and, eq, ne, or } from "drizzle-orm";
import {
  ashKnowledgeEntriesTable,
  ashProjectMemoryTable,
  ashProjectsTable,
  businessesTable,
  db,
  userMemoryTable,
} from "@workspace/db";
import { tokenize } from "./relevance";

// ASCENSION Phase 09 governed memory retrieval. This is an additive logical
// schema/pipeline over the existing PostgreSQL memory tables; it does not
// create a second memory store or claim pgvector/neural embeddings are active.

export const DETERMINISTIC_MEMORY_EMBEDDING_VERSION = "deterministic-token-hash-v1";

const SEMANTIC_DIMENSIONS = 64;
const DEFAULT_CONTEXT_BUDGET_CHARS = 4_000;

const SYNONYMS: Record<string, string[]> = {
  customer: ["client", "buyer", "account"],
  client: ["customer", "buyer", "account"],
  revenue: ["income", "sales", "profit", "monetization"],
  income: ["revenue", "profit", "monetization"],
  profit: ["revenue", "income", "margin"],
  grow: ["growth", "scale", "expansion"],
  growth: ["grow", "scale", "expansion"],
  marketing: ["advertising", "promotion", "acquisition"],
  advertising: ["marketing", "promotion", "acquisition"],
  software: ["application", "app", "platform"],
  application: ["software", "app", "platform"],
  supplier: ["vendor", "procurement"],
  vendor: ["supplier", "procurement"],
  contract: ["agreement", "terms"],
  agreement: ["contract", "terms"],
};

export interface GovernedMemoryQuery {
  userId: number;
  query: string;
  businessId?: number | null;
  projectId?: number | null;
  crossBusinessMode?: boolean;
  memoryTypes?: string[];
  categories?: string[];
  minConfidenceScore?: number;
  maxResults?: number;
  contextBudgetChars?: number;
}

export interface GovernedMemoryCandidate {
  memoryId: string;
  tenantId: number;
  userId: number;
  businessId: number | null;
  projectId: number | null;
  memoryType: string;
  scope: string;
  category: string | null;
  title: string;
  contentReference: string;
  sourceReference: string;
  createdAt: string;
  updatedAt: string;
  verificationStatus: "verified" | "unverified" | "low_confidence";
  verificationBasis: string;
  sensitivityClassification: "internal" | "confidential";
  retentionPolicy: string;
  embeddingModelVersion: string;
  relevanceMetadata: {
    keywordScore: number;
    semanticScore: number;
    freshnessScore: number;
    metadataScore: number;
    compositeScore: number;
    duplicateEliminated: boolean;
  };
  supersessionReference: string | null;
  evidenceReferences: string[];
  content: string;
  contextChars: number;
}

export interface GovernedMemoryRetrievalResult {
  query: string;
  normalizedQuery: string;
  expandedQueryTerms: string[];
  scope: {
    userId: number;
    tenantId: number;
    businessId: number | null;
    projectId: number | null;
    crossBusinessMode: boolean;
    businessScopeVerified: boolean;
    projectScopeVerified: boolean;
  };
  pipelineStages: string[];
  semanticRetrievalMode: "deterministic_hash_embedding";
  semanticIndexPersistent: false;
  optionalRerankingApplied: false;
  neuralEmbeddingUsed: false;
  openRouterInferenceUsed: false;
  pgvectorActive: false;
  candidatesConsidered: number;
  duplicatesRemoved: number;
  contextBudgetChars: number;
  contextCharsUsed: number;
  memories: GovernedMemoryCandidate[];
  evidenceAttached: boolean;
  isolationEnforced: boolean;
}

export class MemoryScopeError extends Error {
  readonly code = "memory_scope_denied";
  constructor(message: string) {
    super(message);
    this.name = "MemoryScopeError";
  }
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function normalizeQuery(query: string): string {
  return query.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

function expandTerms(normalizedQuery: string): string[] {
  const base = tokenize(normalizedQuery);
  const expanded = new Set(base);
  for (const token of base) {
    for (const synonym of SYNONYMS[token] ?? []) expanded.add(synonym);
  }
  return [...expanded].sort();
}

function hashToken(token: string): number {
  let hash = 5381;
  for (let index = 0; index < token.length; index++) {
    hash = ((hash << 5) + hash) ^ token.charCodeAt(index);
    hash >>>= 0;
  }
  return hash;
}

function deterministicEmbedding(text: string): number[] {
  const vector = new Array<number>(SEMANTIC_DIMENSIONS).fill(0);
  const tokens = tokenize(text);
  for (const token of tokens) {
    const hash = hashToken(token);
    vector[hash % SEMANTIC_DIMENSIONS] += 1;
    vector[(hash >>> 8) % SEMANTIC_DIMENSIONS] += 0.35;
    for (const synonym of SYNONYMS[token] ?? []) {
      vector[hashToken(synonym) % SEMANTIC_DIMENSIONS] += 0.65;
    }
  }
  for (let index = 0; index < tokens.length - 1; index++) {
    vector[hashToken(`${tokens[index]}_${tokens[index + 1]}`) % SEMANTIC_DIMENSIONS] += 0.5;
  }
  return vector;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let index = 0; index < a.length; index++) {
    dot += a[index] * b[index];
    aa += a[index] * a[index];
    bb += b[index] * b[index];
  }
  if (aa === 0 || bb === 0) return 0;
  return dot / (Math.sqrt(aa) * Math.sqrt(bb));
}

function keywordScore(queryTerms: string[], text: string, tags: unknown): number {
  const candidateTerms = new Set([
    ...tokenize(text),
    ...(Array.isArray(tags) ? tags.flatMap((tag) => tokenize(String(tag))) : []),
  ]);
  if (queryTerms.length === 0 || candidateTerms.size === 0) return 0;
  const hits = queryTerms.filter((term) => candidateTerms.has(term)).length;
  return hits / queryTerms.length;
}

function freshnessScore(updatedAt: Date | string): number {
  const ageDays = Math.max(0, Date.now() - new Date(updatedAt).getTime()) / 86_400_000;
  return Math.max(0, 1 - ageDays / 90);
}

function verificationEvidence(confidenceScore: number | null | undefined, metadata: unknown): { status: GovernedMemoryCandidate["verificationStatus"]; basis: string } {
  if ((confidenceScore ?? 0) < 50) return { status: "low_confidence", basis: "legacy confidence score below 50 without explicit verification metadata" };
  const record = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata as Record<string, unknown> : {};
  if (record.verified === true) return { status: "verified", basis: "authoritative metadata explicitly marks the memory verified" };
  if (typeof record.compileHash === "string" && record.compileHash.length >= 16) return { status: "verified", basis: "verified learning compile hash is present in authoritative metadata" };
  return { status: "unverified", basis: "legacy memory tables do not persist explicit verification status" };
}

function contextIso(value: Date | string): string {
  return new Date(value).toISOString();
}

async function requireOwnedBusiness(userId: number, businessId: number | null | undefined): Promise<number | null> {
  if (businessId == null) return null;
  const [business] = await db.select({ id: businessesTable.id }).from(businessesTable)
    .where(and(eq(businessesTable.id, businessId), eq(businessesTable.ownerId, userId))).limit(1);
  if (!business) throw new MemoryScopeError("Memory retrieval business scope is not owned by the trusted user context");
  return business.id;
}

async function requireOwnedProject(userId: number, projectId: number | null | undefined): Promise<{ id: number; businessId: number | null } | null> {
  if (projectId == null) return null;
  const [project] = await db.select({ id: ashProjectsTable.id, businessId: ashProjectsTable.businessId }).from(ashProjectsTable)
    .where(and(eq(ashProjectsTable.id, projectId), eq(ashProjectsTable.userId, userId))).limit(1);
  if (!project) throw new MemoryScopeError("Memory retrieval project scope is not owned by the trusted user context");
  return { id: project.id, businessId: project.businessId ?? null };
}

function memoryTypeAllowed(candidateType: string, category: string | null, query: GovernedMemoryQuery): boolean {
  if (query.memoryTypes?.length && !query.memoryTypes.includes(candidateType)) return false;
  if (query.categories?.length && (!category || !query.categories.includes(category))) return false;
  return true;
}

function candidateRecord(params: {
  id: number;
  table: "user_memory" | "ash_knowledge_entries" | "ash_project_memory";
  userId: number;
  businessId: number | null;
  projectId: number | null;
  memoryType: string;
  scope: string;
  category: string | null;
  title: string;
  content: string;
  tags: unknown;
  confidenceScore: number | null;
  importanceScore: number | null;
  metadata?: unknown;
  createdAt: Date | string;
  updatedAt: Date | string;
  queryTerms: string[];
  queryVector: number[];
}): GovernedMemoryCandidate {
  const combined = `${params.title} ${params.content}`;
  const kScore = keywordScore(params.queryTerms, combined, params.tags);
  const sScore = cosine(params.queryVector, deterministicEmbedding(combined));
  const fScore = freshnessScore(params.updatedAt);
  const metadataScore = ((params.importanceScore ?? 50) / 100) * 0.6 + ((params.confidenceScore ?? 100) / 100) * 0.4;
  const composite = kScore * 0.34 + sScore * 0.34 + fScore * 0.1 + metadataScore * 0.22;
  const verification = verificationEvidence(params.confidenceScore, params.metadata);
  return {
    memoryId: `${params.table}:${params.id}`,
    tenantId: params.userId,
    userId: params.userId,
    businessId: params.businessId,
    projectId: params.projectId,
    memoryType: params.memoryType,
    scope: params.scope,
    category: params.category,
    title: params.title,
    contentReference: `${params.table}.content:${params.id}`,
    sourceReference: `${params.table}:${params.id}`,
    createdAt: contextIso(params.createdAt),
    updatedAt: contextIso(params.updatedAt),
    verificationStatus: verification.status,
    verificationBasis: verification.basis,
    sensitivityClassification: params.businessId != null || params.projectId != null ? "confidential" : "internal",
    retentionPolicy: params.scope === "session" ? "session-scoped" : "standard-user-memory",
    embeddingModelVersion: DETERMINISTIC_MEMORY_EMBEDDING_VERSION,
    relevanceMetadata: {
      keywordScore: round(kScore),
      semanticScore: round(sScore),
      freshnessScore: round(fScore),
      metadataScore: round(metadataScore),
      compositeScore: round(composite),
      duplicateEliminated: false,
    },
    supersessionReference: null,
    evidenceReferences: [
      `${params.table}:${params.id}`,
      `scope:user:${params.userId}`,
      `updated:${contextIso(params.updatedAt)}`,
    ],
    content: params.content,
    contextChars: params.title.length + params.content.length + 24,
  };
}

export async function retrieveGovernedMemory(input: GovernedMemoryQuery): Promise<GovernedMemoryRetrievalResult> {
  if (!input.query.trim()) throw new MemoryScopeError("Memory retrieval query is required");
  const verifiedBusinessId = await requireOwnedBusiness(input.userId, input.businessId);
  const projectScope = await requireOwnedProject(input.userId, input.projectId);
  const projectId = projectScope?.id ?? null;
  let businessId = verifiedBusinessId;
  if (projectScope?.businessId != null) {
    if (verifiedBusinessId != null && verifiedBusinessId !== projectScope.businessId) {
      throw new MemoryScopeError("Memory retrieval business scope does not match the trusted project business scope");
    }
    businessId = projectScope.businessId;
  }
  const normalizedQuery = normalizeQuery(input.query);
  const expandedQueryTerms = expandTerms(normalizedQuery);
  const queryVector = deterministicEmbedding(expandedQueryTerms.join(" "));
  const maxResults = Math.max(1, Math.min(25, input.maxResults ?? 8));
  const contextBudgetChars = Math.max(200, Math.min(20_000, input.contextBudgetChars ?? DEFAULT_CONTEXT_BUDGET_CHARS));
  const minConfidence = input.minConfidenceScore ?? 0;

  const [memoryRows, knowledgeRows, projectRows] = await Promise.all([
    db.select().from(userMemoryTable).where(and(
      eq(userMemoryTable.userId, input.userId),
      input.crossBusinessMode ? undefined : businessId == null ? ne(userMemoryTable.scope, "business") : or(ne(userMemoryTable.scope, "business"), eq(userMemoryTable.businessId, businessId)),
    )).limit(500),
    db.select().from(ashKnowledgeEntriesTable).where(and(
      eq(ashKnowledgeEntriesTable.userId, input.userId),
      input.crossBusinessMode ? undefined : businessId == null ? ne(ashKnowledgeEntriesTable.scope, "business") : or(ne(ashKnowledgeEntriesTable.scope, "business"), eq(ashKnowledgeEntriesTable.businessId, businessId)),
    )).limit(500),
    projectId == null ? Promise.resolve([]) : db.select().from(ashProjectMemoryTable).where(eq(ashProjectMemoryTable.projectId, projectId)).limit(500),
  ]);

  const candidates: GovernedMemoryCandidate[] = [];
  for (const row of memoryRows) {
    if ((row.confidenceScore ?? 100) < minConfidence) continue;
    if (!memoryTypeAllowed("long_term", row.category ?? null, input)) continue;
    candidates.push(candidateRecord({
      id: row.id,
      table: "user_memory",
      userId: input.userId,
      businessId: row.businessId ?? null,
      projectId: null,
      memoryType: "long_term",
      scope: row.scope ?? "global_user",
      category: row.category ?? null,
      title: row.memoryKey,
      content: row.memoryValue,
      tags: row.tags,
      confidenceScore: row.confidenceScore,
      importanceScore: row.importanceScore,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      queryTerms: expandedQueryTerms,
      queryVector,
    }));
  }
  for (const row of knowledgeRows) {
    if ((row.confidenceScore ?? 100) < minConfidence) continue;
    if (!memoryTypeAllowed("knowledge", row.category, input)) continue;
    candidates.push(candidateRecord({
      id: row.id,
      table: "ash_knowledge_entries",
      userId: input.userId,
      businessId: row.businessId ?? null,
      projectId: row.sourceProjectId ?? null,
      memoryType: "knowledge",
      scope: row.scope ?? "global",
      category: row.category,
      title: row.title,
      content: row.content,
      tags: row.tags,
      confidenceScore: row.confidenceScore,
      importanceScore: row.importanceScore,
      metadata: row.metadata,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      queryTerms: expandedQueryTerms,
      queryVector,
    }));
  }
  for (const row of projectRows) {
    if ((row.confidenceScore ?? 100) < minConfidence) continue;
    if (!memoryTypeAllowed(row.type, row.type, input)) continue;
    candidates.push(candidateRecord({
      id: row.id,
      table: "ash_project_memory",
      userId: input.userId,
      businessId,
      projectId,
      memoryType: row.type,
      scope: "project",
      category: row.type,
      title: row.title ?? row.type,
      content: row.content,
      tags: row.tags,
      confidenceScore: row.confidenceScore,
      importanceScore: row.importanceScore,
      metadata: row.metadata,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      queryTerms: expandedQueryTerms,
      queryVector,
    }));
  }

  const sorted = candidates.sort((a, b) => b.relevanceMetadata.compositeScore - a.relevanceMetadata.compositeScore);
  const deduped: GovernedMemoryCandidate[] = [];
  const seen = new Map<string, GovernedMemoryCandidate>();
  let duplicatesRemoved = 0;
  for (const candidate of sorted) {
    const key = `${candidate.title.toLowerCase().replace(/\s+/g, " ").trim()}::${candidate.content.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 240)}`;
    const existing = seen.get(key);
    if (existing) {
      existing.relevanceMetadata.duplicateEliminated = true;
      duplicatesRemoved += 1;
      continue;
    }
    seen.set(key, candidate);
    deduped.push(candidate);
  }

  const selected: GovernedMemoryCandidate[] = [];
  let contextCharsUsed = 0;
  for (const candidate of deduped) {
    if (selected.length >= maxResults) break;
    if (contextCharsUsed + candidate.contextChars > contextBudgetChars) continue;
    selected.push(candidate);
    contextCharsUsed += candidate.contextChars;
  }

  return {
    query: input.query,
    normalizedQuery,
    expandedQueryTerms,
    scope: {
      userId: input.userId,
      tenantId: input.userId,
      businessId,
      projectId,
      crossBusinessMode: input.crossBusinessMode === true,
      businessScopeVerified: input.businessId == null || businessId != null,
      projectScopeVerified: input.projectId == null || projectId != null,
    },
    pipelineStages: [
      "query_normalization",
      "scope_enforcement",
      "keyword_retrieval",
      "semantic_retrieval",
      "metadata_filtering",
      "candidate_ranking",
      "optional_reranking",
      "duplicate_elimination",
      "freshness_assessment",
      "context_budget_enforcement",
      "evidence_attachment",
    ],
    semanticRetrievalMode: "deterministic_hash_embedding",
    semanticIndexPersistent: false,
    optionalRerankingApplied: false,
    neuralEmbeddingUsed: false,
    openRouterInferenceUsed: false,
    pgvectorActive: false,
    candidatesConsidered: candidates.length,
    duplicatesRemoved,
    contextBudgetChars,
    contextCharsUsed,
    memories: selected,
    evidenceAttached: selected.every((candidate) => candidate.evidenceReferences.length > 0),
    isolationEnforced: true,
  };
}
