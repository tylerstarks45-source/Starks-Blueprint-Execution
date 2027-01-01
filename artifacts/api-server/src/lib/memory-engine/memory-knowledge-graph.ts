import { and, eq, ne, or } from "drizzle-orm";
import {
  ashKnowledgeEntriesTable,
  ashProjectMemoryTable,
  ashProjectsTable,
  businessesTable,
  db,
  graphEvidence,
  graphTemporalHistory,
  knowledgeGraphEdges,
  knowledgeGraphNodes,
  userMemoryTable,
} from "@workspace/db";
import { resolveNodeIdentity } from "../knowledge-graph/kg-identity-engine";
import { linkEvidence } from "../knowledge-graph/kg-evidence-engine";
import { recordNodeCreated } from "../knowledge-graph/kg-temporal-engine";
import { MemoryScopeError } from "./advanced-memory";

// ASCENSION Phase 09 memory/knowledge graph integration. Nodes are canonical
// references to authoritative memory rows; evidence rows provide provenance.
// No graph fact is created solely from model output.

export interface MemoryGraphSyncInput {
  userId: number;
  businessId?: number | null;
  projectId?: number | null;
  limitPerTable?: number;
  contradictions?: Array<{
    leftSourceReference: string;
    rightSourceReference: string;
    reason: string;
    confidence?: number;
  }>;
}

export interface MemoryGraphSyncResult {
  businessNodeId: number | null;
  memoryNodesCreated: number;
  knowledgeNodesCreated: number;
  projectMemoryNodesCreated: number;
  totalMemoryKnowledgeNodes: number;
  relationshipsCreated: number;
  contradictionEdgesCreated: number;
  evidenceRecordsCreated: number;
  temporalHistoryRecords: number;
  provenanceAttached: boolean;
  modelAssertionOnlyFactsCreated: false;
}

async function requireOwnedBusiness(userId: number, businessId: number | null | undefined): Promise<number | null> {
  if (businessId == null) return null;
  const [row] = await db.select({ id: businessesTable.id, name: businessesTable.name }).from(businessesTable)
    .where(and(eq(businessesTable.id, businessId), eq(businessesTable.ownerId, userId))).limit(1);
  if (!row) throw new MemoryScopeError("Knowledge-graph business scope is not owned by the trusted user context");
  return row.id;
}

async function requireOwnedProject(userId: number, projectId: number | null | undefined): Promise<{ id: number; businessId: number | null } | null> {
  if (projectId == null) return null;
  const [row] = await db.select({ id: ashProjectsTable.id, businessId: ashProjectsTable.businessId }).from(ashProjectsTable)
    .where(and(eq(ashProjectsTable.id, projectId), eq(ashProjectsTable.userId, userId))).limit(1);
  if (!row) throw new MemoryScopeError("Knowledge-graph project scope is not owned by the trusted user context");
  return { id: row.id, businessId: row.businessId ?? null };
}

async function ensureEdge(params: {
  fromNodeId: number;
  toNodeId: number;
  relationshipType: "depends_on" | "produces" | "consumes" | "influences" | "validates" | "contradicts" | "supports" | "extends" | "contains" | "references" | "derived_from" | "leads_to";
  semanticLabel: string;
  sourceEngine: string;
  metadata?: Record<string, unknown>;
}): Promise<{ edgeId: number; created: boolean }> {
  const [existing] = await db.select({ id: knowledgeGraphEdges.id }).from(knowledgeGraphEdges).where(and(
    eq(knowledgeGraphEdges.fromNodeId, params.fromNodeId),
    eq(knowledgeGraphEdges.toNodeId, params.toNodeId),
    eq(knowledgeGraphEdges.relationshipType, params.relationshipType),
    eq(knowledgeGraphEdges.semanticLabel, params.semanticLabel),
  )).limit(1);
  if (existing) return { edgeId: existing.id, created: false };
  const [inserted] = await db.insert(knowledgeGraphEdges).values({
    fromNodeId: params.fromNodeId,
    toNodeId: params.toNodeId,
    relationshipType: params.relationshipType,
    semanticLabel: params.semanticLabel,
    weight: 1,
    metadata: params.metadata ?? {},
    sourceEngine: params.sourceEngine,
  }).returning({ id: knowledgeGraphEdges.id });
  return { edgeId: inserted!.id, created: true };
}

async function ensureNode(params: {
  domain: "memory" | "knowledge" | "business";
  nodeType: "entity_node" | "knowledge_node" | "evidence_node";
  externalRefType: string;
  externalRefId: string;
  label: string;
  description: string | null;
  metadata: Record<string, unknown>;
}): Promise<{ nodeId: number; isNew: boolean }> {
  return resolveNodeIdentity({
    domain: params.domain,
    nodeType: params.nodeType,
    externalRefType: params.externalRefType,
    externalRefId: params.externalRefId,
    label: params.label,
    description: params.description,
    sourceEngine: "ascension-phase09-memory-knowledge-graph",
    metadata: params.metadata,
  });
}

export async function syncMemoryKnowledgeGraph(input: MemoryGraphSyncInput): Promise<MemoryGraphSyncResult> {
  const verifiedBusinessId = await requireOwnedBusiness(input.userId, input.businessId);
  const projectScope = await requireOwnedProject(input.userId, input.projectId);
  const projectId = projectScope?.id ?? null;
  let businessId = verifiedBusinessId;
  if (projectScope?.businessId != null) {
    if (verifiedBusinessId != null && projectScope.businessId !== verifiedBusinessId) {
      throw new MemoryScopeError("Knowledge-graph business scope does not match the trusted project business scope");
    }
    businessId = projectScope.businessId;
  }
  const limit = Math.max(1, Math.min(200, input.limitPerTable ?? 100));
  const [businessRow] = businessId == null ? [null] : await db.select().from(businessesTable).where(eq(businessesTable.id, businessId)).limit(1);
  const [memoryRows, knowledgeRows, projectRows] = await Promise.all([
    db.select().from(userMemoryTable).where(and(
      eq(userMemoryTable.userId, input.userId),
      businessId == null ? ne(userMemoryTable.scope, "business") : or(ne(userMemoryTable.scope, "business"), eq(userMemoryTable.businessId, businessId)),
    )).limit(limit),
    db.select().from(ashKnowledgeEntriesTable).where(and(
      eq(ashKnowledgeEntriesTable.userId, input.userId),
      businessId == null ? ne(ashKnowledgeEntriesTable.scope, "business") : or(ne(ashKnowledgeEntriesTable.scope, "business"), eq(ashKnowledgeEntriesTable.businessId, businessId)),
    )).limit(limit),
    projectId == null ? Promise.resolve([]) : db.select().from(ashProjectMemoryTable).where(eq(ashProjectMemoryTable.projectId, projectId)).limit(limit),
  ]);

  let businessNodeId: number | null = null;
  let memoryNodesCreated = 0;
  let knowledgeNodesCreated = 0;
  let projectMemoryNodesCreated = 0;
  let relationshipsCreated = 0;
  let evidenceRecordsCreated = 0;
  let temporalHistoryRecords = 0;
  const nodesByReference = new Map<string, number>();

  if (businessRow) {
    const businessNode = await ensureNode({
      domain: "business",
      nodeType: "entity_node",
      externalRefType: "business",
      externalRefId: String(businessRow.id),
      label: businessRow.name,
      description: businessRow.businessType ?? null,
      metadata: { ownerUserId: input.userId, businessId: businessRow.id },
    });
    businessNodeId = businessNode.nodeId;
    nodesByReference.set(`business:${businessRow.id}`, businessNode.nodeId);
    if (businessNode.isNew) {
      await recordNodeCreated(businessNode.nodeId, businessRow.name, "business");
      temporalHistoryRecords += 1;
    }
  }

  async function addNode(params: {
    domain: "memory" | "knowledge";
    nodeType: "entity_node" | "knowledge_node";
    table: string;
    id: number;
    label: string;
    description: string;
    metadata: Record<string, unknown>;
    confidence: number;
    evidenceType: string;
    businessId: number | null;
  }): Promise<number> {
    const reference = `${params.table}:${params.id}`;
    const node = await ensureNode({
      domain: params.domain,
      nodeType: params.nodeType,
      externalRefType: params.table,
      externalRefId: String(params.id),
      label: params.label.slice(0, 180),
      description: params.description.slice(0, 500),
      metadata: {
        ...params.metadata,
        authoritativeSourceReference: reference,
        temporalValidity: {
          createdAt: params.metadata.createdAt ?? null,
          updatedAt: params.metadata.updatedAt ?? null,
        },
      },
    });
    nodesByReference.set(reference, node.nodeId);
    if (node.isNew) {
      if (params.domain === "memory") memoryNodesCreated += 1;
      else knowledgeNodesCreated += 1;
      await recordNodeCreated(node.nodeId, params.label, params.domain);
      temporalHistoryRecords += 1;
    }
    await linkEvidence({
      nodeId: node.nodeId,
      sourceEngine: "ascension-phase09-memory-knowledge-graph",
      evidenceType: params.evidenceType,
      confidenceValue: params.confidence,
      data: { authoritativeSourceReference: reference, userId: input.userId, businessId: params.businessId },
    });
    evidenceRecordsCreated += 1;
    if (businessNodeId != null && params.businessId === businessId) {
      const edge = await ensureEdge({
        fromNodeId: node.nodeId,
        toNodeId: businessNodeId,
        relationshipType: params.domain === "knowledge" ? "supports" : "references",
        semanticLabel: params.domain === "knowledge" ? "knowledge supports business" : "memory references business",
        sourceEngine: "ascension-phase09-memory-knowledge-graph",
        metadata: { authoritativeSourceReference: reference, provenanceRequired: true },
      });
      if (edge.created) {
        relationshipsCreated += 1;
        await linkEvidence({
          edgeId: edge.edgeId,
          sourceEngine: "ascension-phase09-memory-knowledge-graph",
          evidenceType: "authoritative_scope_relationship",
          confidenceValue: params.confidence,
          data: { authoritativeSourceReference: reference, businessId },
        });
        evidenceRecordsCreated += 1;
      }
    }
    return node.nodeId;
  }

  for (const row of memoryRows) {
    await addNode({
      domain: "memory",
      nodeType: "entity_node",
      table: "user_memory",
      id: row.id,
      label: row.memoryKey,
      description: `${row.scope ?? "global_user"} memory reference${row.category ? ` (${row.category})` : ""}`,
      metadata: {
        scope: row.scope,
        category: row.category,
        confidenceScore: row.confidenceScore,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      },
      confidence: Math.max(0.1, Math.min(1, (row.confidenceScore ?? 50) / 100)),
      evidenceType: "authoritative_memory_row",
      businessId: row.businessId ?? null,
    });
  }

  for (const row of knowledgeRows) {
    await addNode({
      domain: "knowledge",
      nodeType: "knowledge_node",
      table: "ash_knowledge_entries",
      id: row.id,
      label: row.title,
      description: `${row.scope ?? "global"} knowledge reference (${row.category})`,
      metadata: {
        scope: row.scope,
        category: row.category,
        sourceCount: Array.isArray(row.sources) ? row.sources.length : 0,
        keyFindingCount: Array.isArray(row.keyFindings) ? row.keyFindings.length : 0,
        confidenceScore: row.confidenceScore,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      },
      confidence: Math.max(0.1, Math.min(1, (row.confidenceScore ?? 50) / 100)),
      evidenceType: "authoritative_knowledge_row",
      businessId: row.businessId ?? null,
    });
  }

  for (const row of projectRows) {
    const beforeMemoryCreated = memoryNodesCreated;
    await addNode({
      domain: "memory",
      nodeType: "entity_node",
      table: "ash_project_memory",
      id: row.id,
      label: row.title ?? row.type,
      description: `project memory reference (${row.type})`,
      metadata: {
        projectId,
        type: row.type,
        confidenceScore: row.confidenceScore,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      },
      confidence: Math.max(0.1, Math.min(1, (row.confidenceScore ?? 50) / 100)),
      evidenceType: "authoritative_project_memory_row",
      businessId,
    });
    if (memoryNodesCreated !== beforeMemoryCreated) projectMemoryNodesCreated += 1;
  }

  let contradictionEdgesCreated = 0;
  for (const contradiction of input.contradictions ?? []) {
    const left = nodesByReference.get(contradiction.leftSourceReference);
    const right = nodesByReference.get(contradiction.rightSourceReference);
    if (!left || !right || left === right) continue;
    const edge = await ensureEdge({
      fromNodeId: left,
      toNodeId: right,
      relationshipType: "contradicts",
      semanticLabel: contradiction.reason.slice(0, 240),
      sourceEngine: "ascension-phase09-memory-knowledge-graph",
      metadata: {
        leftSourceReference: contradiction.leftSourceReference,
        rightSourceReference: contradiction.rightSourceReference,
        reviewRequired: true,
      },
    });
    if (edge.created) {
      contradictionEdgesCreated += 1;
      relationshipsCreated += 1;
      await linkEvidence({
        edgeId: edge.edgeId,
        sourceEngine: "ascension-phase09-memory-knowledge-graph",
        evidenceType: "explicit_contradiction_review",
        confidenceValue: contradiction.confidence ?? 0.8,
        data: {
          leftSourceReference: contradiction.leftSourceReference,
          rightSourceReference: contradiction.rightSourceReference,
          reason: contradiction.reason,
        },
      });
      evidenceRecordsCreated += 1;
    }
  }

  return {
    businessNodeId,
    memoryNodesCreated,
    knowledgeNodesCreated,
    projectMemoryNodesCreated,
    totalMemoryKnowledgeNodes: nodesByReference.size,
    relationshipsCreated,
    contradictionEdgesCreated,
    evidenceRecordsCreated,
    temporalHistoryRecords,
    provenanceAttached: evidenceRecordsCreated > 0,
    modelAssertionOnlyFactsCreated: false,
  };
}

export async function countMemoryGraphEvidenceForNode(nodeId: number): Promise<number> {
  const rows = await db.select({ id: graphEvidence.id }).from(graphEvidence).where(eq(graphEvidence.nodeId, nodeId));
  return rows.length;
}

export async function getMemoryGraphTemporalHistoryCount(nodeId: number): Promise<number> {
  const rows = await db.select({ id: graphTemporalHistory.id }).from(graphTemporalHistory).where(eq(graphTemporalHistory.nodeId, nodeId));
  return rows.length;
}

export async function countKnowledgeGraphRows(): Promise<{ nodes: number; edges: number }> {
  const [nodes, edges] = await Promise.all([
    db.select({ id: knowledgeGraphNodes.id }).from(knowledgeGraphNodes),
    db.select({ id: knowledgeGraphEdges.id }).from(knowledgeGraphEdges),
  ]);
  return { nodes: nodes.length, edges: edges.length };
}
