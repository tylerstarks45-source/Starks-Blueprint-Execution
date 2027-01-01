import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import {
  canonicalCapabilitiesTable,
  canonicalCapabilityAliasesTable,
  canonicalCapabilityRegistryEventsTable,
  capabilityReuseDecisionsTable,
  businessesTable,
  db,
  type CanonicalCapability,
} from "@workspace/db";
import { CANONICAL_CAPABILITY_SEED } from "./reconciliation-seed";
import type { CanonicalCapabilitySearchOptions, CanonicalCapabilitySeed, CapabilityReuseAssessment } from "./types";

export * from "./types";

export const CANONICAL_CAPABILITY_REGISTRY_VERSION = "canonical-capability-registry/v1";

function stableHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function canonicalSha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export function normalizeCapabilityAlias(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function tokens(value: string): string[] {
  return value.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [];
}

function uniq(values: unknown[]): string[] {
  return [...new Set(values.map((value) => String(value ?? "").trim()).filter(Boolean))];
}

function seedPayload(seed: (typeof CANONICAL_CAPABILITY_SEED)[number]) {
  return {
    canonicalId: seed.canonicalId,
    recordType: seed.recordType,
    name: seed.name,
    description: seed.description,
    originalProgram: seed.originalProgram,
    authoritativeOwner: seed.authoritativeOwner,
    responsibleBrainOrSystem: seed.responsibleBrainOrSystem,
    implementationEntryPoints: seed.implementationEntryPoints,
    consumingBrains: seed.consumingBrains,
    ashTools: seed.ashTools,
    apiOperations: seed.apiOperations,
    requiredPermissions: seed.requiredPermissions,
    modelRequirements: seed.modelRequirements,
    databaseDependencies: seed.databaseDependencies,
    workerDependencies: seed.workerDependencies,
    resourceAccountingRequirements: seed.resourceAccountingRequirements,
    operationalMaturity: seed.operationalMaturity,
    controlledEvidence: seed.controlledEvidence,
    liveEvidence: seed.liveEvidence,
    knownLimitations: seed.knownLimitations,
    frontendIntegrationRequirements: seed.frontendIntegrationRequirements,
    sourceIdentity: seed.sourceIdentity,
    version: seed.version,
    sourceHash: seed.sourceHash,
    updatedAt: new Date(),
  };
}


function expectedSeedAliasPairs(): Set<string> {
  const pairs = new Set<string>();
  for (const seed of CANONICAL_CAPABILITY_SEED) {
    for (const rawAlias of uniq([seed.canonicalId, seed.name, ...seed.aliases, normalizeCapabilityAlias(seed.name)])) {
      const alias = normalizeCapabilityAlias(rawAlias);
      if (alias) pairs.add(`${seed.canonicalId}\u0000${alias}`);
    }
  }
  return pairs;
}

async function seedRegistrySynchronized(): Promise<boolean> {
  const rows = await db.select({
    canonicalId: canonicalCapabilitiesTable.canonicalId,
    sourceHash: canonicalCapabilitiesTable.sourceHash,
    version: canonicalCapabilitiesTable.version,
    status: canonicalCapabilitiesTable.status,
  }).from(canonicalCapabilitiesTable);
  const byCanonicalId = new Map(rows.map((row) => [row.canonicalId, row]));
  const rowsSynced = CANONICAL_CAPABILITY_SEED.every((seed) => {
    const row = byCanonicalId.get(seed.canonicalId);
    return row?.sourceHash === seed.sourceHash && row.version === seed.version && row.status === "active";
  });
  if (!rowsSynced) return false;
  const aliasRows = await db.select({ canonicalId: canonicalCapabilityAliasesTable.canonicalId, alias: canonicalCapabilityAliasesTable.alias }).from(canonicalCapabilityAliasesTable);
  const actualPairs = new Set(aliasRows.map((row) => `${row.canonicalId}\u0000${row.alias}`));
  return [...expectedSeedAliasPairs()].every((pair) => actualPairs.has(pair));
}

export async function syncCanonicalCapabilityRegistry(actor = "system"): Promise<{ inserted: number; updated: number; aliasesInserted: number; seedCount: number; skipped: boolean }> {
  const seedHash = stableHash(CANONICAL_CAPABILITY_SEED.map((row) => [row.canonicalId, row.sourceHash]));
  if (await seedRegistrySynchronized()) {
    return { inserted: 0, updated: 0, aliasesInserted: 0, seedCount: CANONICAL_CAPABILITY_SEED.length, skipped: true };
  }

  const result = await db.transaction(async (tx) => {
    const existingRows = await tx.select().from(canonicalCapabilitiesTable);
    const existingById = new Map(existingRows.map((row) => [row.canonicalId, row]));
    let inserted = 0;
    let updated = 0;

    for (const seed of CANONICAL_CAPABILITY_SEED) {
      const payload = seedPayload(seed);
      const existing = existingById.get(seed.canonicalId);
      if (!existing) {
        const insertedRows = await tx.insert(canonicalCapabilitiesTable).values(payload).onConflictDoNothing({ target: canonicalCapabilitiesTable.canonicalId }).returning({ id: canonicalCapabilitiesTable.id });
        inserted += insertedRows.length;
      } else if (existing.sourceHash !== seed.sourceHash || existing.version !== seed.version || existing.status !== "active") {
        await tx.update(canonicalCapabilitiesTable).set(payload).where(eq(canonicalCapabilitiesTable.id, existing.id));
        updated += 1;
      }
    }

    const syncedRows = await tx.select({ id: canonicalCapabilitiesTable.id, canonicalId: canonicalCapabilitiesTable.canonicalId }).from(canonicalCapabilitiesTable);
    const dbIdByCanonical = new Map(syncedRows.map((row) => [row.canonicalId, row.id]));
    const existingAliases = await tx.select({
      canonicalId: canonicalCapabilityAliasesTable.canonicalId,
      alias: canonicalCapabilityAliasesTable.alias,
    }).from(canonicalCapabilityAliasesTable);
    const aliasPairs = new Set(existingAliases.map((row) => `${row.canonicalId}\u0000${row.alias}`));
    const aliasValues: Array<typeof canonicalCapabilityAliasesTable.$inferInsert> = [];
    for (const seed of CANONICAL_CAPABILITY_SEED) {
      const canonicalDbId = dbIdByCanonical.get(seed.canonicalId);
      if (!canonicalDbId) continue;
      for (const rawAlias of uniq([seed.canonicalId, seed.name, ...seed.aliases, normalizeCapabilityAlias(seed.name)])) {
        const alias = normalizeCapabilityAlias(rawAlias);
        if (!alias || aliasPairs.has(`${seed.canonicalId}\u0000${alias}`)) continue;
        aliasPairs.add(`${seed.canonicalId}\u0000${alias}`);
        aliasValues.push({ canonicalCapabilityDbId: canonicalDbId, canonicalId: seed.canonicalId, alias, sourceProgram: seed.originalProgram });
      }
    }
    for (let i = 0; i < aliasValues.length; i += 250) {
      await tx.insert(canonicalCapabilityAliasesTable).values(aliasValues.slice(i, i + 250)).onConflictDoNothing({ target: [canonicalCapabilityAliasesTable.canonicalId, canonicalCapabilityAliasesTable.alias] });
    }

    await tx.insert(canonicalCapabilityRegistryEventsTable).values({
      eventType: "registry_sync_completed",
      actor,
      payload: { registryVersion: CANONICAL_CAPABILITY_REGISTRY_VERSION, seedCount: CANONICAL_CAPABILITY_SEED.length, inserted, updated, aliasesInserted: aliasValues.length, seedHash },
    });
    return { inserted, updated, aliasesInserted: aliasValues.length };
  });

  return { ...result, seedCount: CANONICAL_CAPABILITY_SEED.length, skipped: false };
}

export async function ensureCanonicalCapabilityRegistry(): Promise<void> {
  await syncCanonicalCapabilityRegistry("runtime-discovery");
}


function apiOperationText(operation: unknown): string {
  if (typeof operation === "string") return operation;
  if (operation && typeof operation === "object") {
    const row = operation as Record<string, unknown>;
    return [row.endpointId, row.operationId].map((value) => String(value ?? "")).filter(Boolean).join(" ");
  }
  return "";
}

function apiOperationContractCompatible(operation: unknown): boolean {
  const methodPath = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\//i;
  if (typeof operation === "string") return methodPath.test(operation);
  if (!operation || typeof operation !== "object") return false;
  const row = operation as Record<string, unknown>;
  return typeof row.endpointId === "string" && methodPath.test(row.endpointId) && typeof row.operationId === "string" && row.operationId.length > 0;
}

function searchableText(row: CanonicalCapability, aliases: string[]): string {
  return [
    row.canonicalId,
    row.name,
    row.description,
    row.originalProgram,
    row.responsibleBrainOrSystem,
    ...aliases,
    ...row.ashTools,
    ...row.apiOperations.map(apiOperationText),
  ].join(" ").toLowerCase();
}

function scoreRow(row: CanonicalCapability, aliases: string[], query: string): { score: number; matchedAlias: string | null } {
  const normalizedQuery = normalizeCapabilityAlias(query);
  const lowered = query.toLowerCase().trim();
  const exactAlias = aliases.find((alias) => normalizeCapabilityAlias(alias) === normalizedQuery);
  if (exactAlias && normalizedQuery) return { score: 10_000, matchedAlias: exactAlias };
  if (normalizeCapabilityAlias(row.name) === normalizedQuery && normalizedQuery) return { score: 9_500, matchedAlias: row.name };
  if (row.canonicalId.toLowerCase() === lowered) return { score: 10_000, matchedAlias: row.canonicalId };
  const text = searchableText(row, aliases);
  const queryTokens = tokens(query);
  if (!queryTokens.length) return { score: 0, matchedAlias: null };
  let score = 0;
  for (const token of queryTokens) {
    if (row.name.toLowerCase().includes(token)) score += 500;
    else if (aliases.some((alias) => alias.toLowerCase().includes(token))) score += 350;
    else if (row.canonicalId.toLowerCase().includes(token)) score += 300;
    else if (text.includes(token)) score += 100;
  }
  return { score, matchedAlias: null };
}

async function aliasesByCanonicalId(canonicalIds: string[]): Promise<Map<string, string[]>> {
  if (!canonicalIds.length) return new Map();
  const rows = await db.select().from(canonicalCapabilityAliasesTable).where(inArray(canonicalCapabilityAliasesTable.canonicalId, canonicalIds));
  const map = new Map<string, string[]>();
  for (const row of rows) {
    const list = map.get(row.canonicalId) ?? [];
    list.push(row.alias);
    map.set(row.canonicalId, list);
  }
  return map;
}

export async function searchCanonicalCapabilities(options: CanonicalCapabilitySearchOptions = {}): Promise<Array<CanonicalCapability & { searchScoreBasisPoints: number; matchedAlias: string | null }>> {
  await ensureCanonicalCapabilityRegistry();
  const includeInternal = options.includeInternal ?? false;
  const rows = await db.select().from(canonicalCapabilitiesTable).orderBy(desc(canonicalCapabilitiesTable.updatedAt));
  const aliasMap = await aliasesByCanonicalId(rows.map((row) => row.canonicalId));
  const query = options.query?.trim() ?? "";
  const recordTypes = options.recordTypes?.length ? new Set(options.recordTypes) : null;
  return rows
    .filter((row) => row.status === "active")
    .filter((row) => includeInternal || !["internal_subsystem", "shared_infrastructure"].includes(row.recordType))
    .filter((row) => !recordTypes || recordTypes.has(row.recordType))
    .map((row) => {
      const aliases = aliasMap.get(row.canonicalId) ?? [];
      const scored = query ? scoreRow(row, aliases, query) : { score: 1, matchedAlias: null };
      return { ...row, searchScoreBasisPoints: scored.score, matchedAlias: scored.matchedAlias };
    })
    .filter((row) => row.searchScoreBasisPoints > 0)
    .sort((a, b) => b.searchScoreBasisPoints - a.searchScoreBasisPoints || a.canonicalId.localeCompare(b.canonicalId))
    .slice(0, Math.min(Math.max(options.limit ?? 20, 1), 100));
}

export type CanonicalCapabilityResolution =
  | { status: "exact" | "unique_alias"; capability: CanonicalCapability & { aliases: string[] } }
  | { status: "ambiguous"; canonicalIds: string[] }
  | { status: "missing" };

export async function resolveCanonicalCapability(canonicalIdOrAlias: string): Promise<CanonicalCapabilityResolution> {
  await ensureCanonicalCapabilityRegistry();
  const [exact] = await db.select().from(canonicalCapabilitiesTable).where(eq(canonicalCapabilitiesTable.canonicalId, canonicalIdOrAlias)).limit(1);
  if (exact) {
    const aliases = (await aliasesByCanonicalId([exact.canonicalId])).get(exact.canonicalId) ?? [];
    return { status: "exact", capability: { ...exact, aliases } };
  }
  const normalized = normalizeCapabilityAlias(canonicalIdOrAlias);
  const aliasRows = await db.select().from(canonicalCapabilityAliasesTable).where(eq(canonicalCapabilityAliasesTable.alias, normalized));
  if (!aliasRows.length) return { status: "missing" };
  const canonicalIds = [...new Set(aliasRows.map((row) => row.canonicalId))];
  if (canonicalIds.length !== 1) return { status: "ambiguous", canonicalIds };
  const rows = await db.select().from(canonicalCapabilitiesTable).where(eq(canonicalCapabilitiesTable.canonicalId, canonicalIds[0]!)).limit(1);
  if (!rows[0]) return { status: "missing" };
  const aliases = (await aliasesByCanonicalId([rows[0].canonicalId])).get(rows[0].canonicalId) ?? [];
  return { status: "unique_alias", capability: { ...rows[0], aliases } };
}

export async function getCanonicalCapability(canonicalIdOrAlias: string): Promise<(CanonicalCapability & { aliases: string[] }) | null> {
  const resolution = await resolveCanonicalCapability(canonicalIdOrAlias);
  return "capability" in resolution ? resolution.capability : null;
}

function reuseOutcomeFor(row: { operationalMaturity: string; recordType: string }, ambiguous: boolean, score: number): CapabilityReuseAssessment["outcome"] {
  if (ambiguous) return "review_required";
  if (score < 3_000) return "new_implementation";
  const maturity = row.operationalMaturity.toLowerCase();
  if (maturity.includes("partial") || maturity.includes("target") || maturity.includes("proposed") || maturity.includes("reserved") || maturity.includes("external activation")) return "extend";
  return "reuse";
}

export async function assessCapabilityReuse(input: { objective: string; proposedCapabilityName: string; newImplementationReason?: string; includeInternal?: boolean }): Promise<CapabilityReuseAssessment> {
  const query = `${input.proposedCapabilityName}\n${input.objective}`.trim();
  const matches = await searchCanonicalCapabilities({ query: input.proposedCapabilityName || query, includeInternal: input.includeInternal ?? true, limit: 8 });
  const top = matches[0];
  if (!top) {
    return {
      outcome: input.newImplementationReason?.trim() ? "new_implementation" : "review_required",
      canonicalId: null,
      canonicalCapabilityDbId: null,
      similarityScoreBasisPoints: 0,
      rationale: input.newImplementationReason?.trim()
        ? "No canonical capability candidate matched; new implementation is justified by the documented reason."
        : "No canonical capability candidate matched, but no new-implementation reason was documented.",
      candidates: [],
    };
  }
  const close = matches.filter((row) => row.searchScoreBasisPoints >= Math.max(3_000, Math.floor(top.searchScoreBasisPoints * 0.75)));
  const distinctOwners = new Set(close.map((row) => row.authoritativeOwner));
  const ambiguous = close.length > 1 && distinctOwners.size > 1;
  let outcome = reuseOutcomeFor(top, ambiguous, top.searchScoreBasisPoints);
  if (outcome === "new_implementation" && !input.newImplementationReason?.trim()) outcome = "review_required";
  const weakMatch = top.searchScoreBasisPoints < 3_000;
  const rationale = ambiguous
    ? "Multiple plausible canonical capabilities match; human or owner review is required before building a duplicate."
    : outcome === "reuse"
      ? `Reuse canonical capability ${top.canonicalId}; no new implementation is justified.`
      : outcome === "extend"
        ? `Extend canonical capability ${top.canonicalId}; it exists but is partial, reserved, proposed or externally gated.`
        : input.newImplementationReason?.trim()
          ? "No sufficiently close canonical capability matched; documented reason supports a genuinely new implementation."
          : "No sufficiently close canonical capability matched, but a new implementation requires a documented reason.";
  return {
    outcome,
    canonicalId: outcome === "new_implementation" || weakMatch || ambiguous ? null : top.canonicalId,
    canonicalCapabilityDbId: outcome === "new_implementation" || weakMatch || ambiguous ? null : top.id,
    similarityScoreBasisPoints: Math.min(top.searchScoreBasisPoints, 10_000),
    rationale,
    candidates: matches.map((row) => ({
      canonicalId: row.canonicalId,
      name: row.name,
      recordType: row.recordType,
      scoreBasisPoints: Math.min(row.searchScoreBasisPoints, 10_000),
      matchedAlias: row.matchedAlias,
    })),
  };
}

export async function recordCapabilityReuseDecision(input: {
  userId?: number | null;
  businessId?: number | null;
  requester?: "ash" | "omega" | "devin" | "replit" | "owner" | "system";
  objective: string;
  proposedCapabilityName: string;
  newImplementationReason?: string;
  idempotencyKey?: string;
}): Promise<{ decision: unknown; assessment: CapabilityReuseAssessment; idempotentReplay: boolean }> {
  if (input.userId != null && input.businessId != null) {
    const [ownedBusiness] = await db.select({ id: businessesTable.id }).from(businessesTable)
      .where(and(eq(businessesTable.id, input.businessId), eq(businessesTable.ownerId, input.userId)))
      .limit(1);
    if (!ownedBusiness) throw new Error("business_not_found_or_not_owned");
  }
  const assessment = await assessCapabilityReuse(input);
  const requester = input.requester ?? "ash";
  const idempotencyKey = input.idempotencyKey ?? stableHash([requester, input.userId ?? null, input.businessId ?? null, input.objective, input.proposedCapabilityName, input.newImplementationReason ?? ""]).slice(0, 48);
  const existing = input.userId != null
    ? await db.select().from(capabilityReuseDecisionsTable).where(and(eq(capabilityReuseDecisionsTable.userId, input.userId), eq(capabilityReuseDecisionsTable.idempotencyKey, idempotencyKey))).limit(1)
    : await db.select().from(capabilityReuseDecisionsTable).where(and(isNull(capabilityReuseDecisionsTable.userId), eq(capabilityReuseDecisionsTable.idempotencyKey, idempotencyKey))).limit(1);
  if (existing[0]) return { decision: existing[0], assessment, idempotentReplay: true };
  const decisionId = `reuse-${randomUUID()}`;
  const values = {
    decisionId,
    userId: input.userId ?? null,
    businessId: input.businessId ?? null,
    requester,
    objective: input.objective.slice(0, 4_000),
    proposedCapabilityName: input.proposedCapabilityName.slice(0, 500),
    canonicalCapabilityDbId: assessment.canonicalCapabilityDbId,
    canonicalId: assessment.canonicalId,
    outcome: assessment.outcome,
    rationale: assessment.rationale,
    similarityScoreBasisPoints: assessment.similarityScoreBasisPoints,
    searchEvidence: { candidates: assessment.candidates, registryVersion: CANONICAL_CAPABILITY_REGISTRY_VERSION },
    newImplementationReason: input.newImplementationReason ?? "",
    idempotencyKey,
  };
  let decision;
  try {
    [decision] = await db.insert(capabilityReuseDecisionsTable).values(values).returning();
  } catch (error) {
    const pgCode = (error as { code?: string; cause?: { code?: string } }).code ?? (error as { cause?: { code?: string } }).cause?.code;
    if (pgCode !== "23505") throw error;
    const conflict = input.userId != null
      ? await db.select().from(capabilityReuseDecisionsTable).where(and(eq(capabilityReuseDecisionsTable.userId, input.userId), eq(capabilityReuseDecisionsTable.idempotencyKey, idempotencyKey))).limit(1)
      : await db.select().from(capabilityReuseDecisionsTable).where(and(isNull(capabilityReuseDecisionsTable.userId), eq(capabilityReuseDecisionsTable.idempotencyKey, idempotencyKey))).limit(1);
    if (conflict[0]) return { decision: conflict[0], assessment, idempotentReplay: true };
    throw error;
  }
  await db.insert(canonicalCapabilityRegistryEventsTable).values({
    eventType: "reuse_decision_recorded",
    actor: requester,
    canonicalCapabilityDbId: assessment.canonicalCapabilityDbId,
    canonicalId: assessment.canonicalId,
    payload: { decisionId, outcome: assessment.outcome, proposedCapabilityName: input.proposedCapabilityName },
  });
  return { decision, assessment, idempotentReplay: false };
}

export async function registerCanonicalCapability(input: Omit<CanonicalCapabilitySeed, "sourceHash"> & { sourceHash?: string }, actor = "system"): Promise<{ capability: CanonicalCapability; created: boolean }> {
  if (!/^[a-z0-9][a-z0-9:_-]{2,500}$/.test(input.canonicalId)) throw new Error("Canonical capability identifiers must use stable lowercase alphanumeric, colon, underscore or hyphen characters.");
  if (!input.authoritativeOwner.trim() || input.authoritativeOwner === "unassigned") throw new Error("Canonical capability registration requires an authoritative owner.");
  if (!input.responsibleBrainOrSystem.trim()) throw new Error("Canonical capability registration requires a responsible brain or system.");
  if (!input.implementationEntryPoints.length) throw new Error("Canonical capability registration requires at least one implementation entry point.");
  const base: Record<string, unknown> = { ...input };
  delete base.sourceHash;
  const seed: CanonicalCapabilitySeed = { ...input, sourceHash: input.sourceHash ?? canonicalSha256(base) };
  const gateway = String((seed.modelRequirements as Record<string, unknown>).inferenceGateway ?? "").toLowerCase();
  if (gateway && !gateway.includes("openrouter")) throw new Error("Canonical capability registration cannot declare a non-OpenRouter inference gateway.");

  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(canonicalCapabilitiesTable).where(eq(canonicalCapabilitiesTable.canonicalId, seed.canonicalId)).limit(1);
    if (existing) {
      if (existing.sourceHash !== seed.sourceHash) throw new Error(`Canonical capability identifier conflict: ${seed.canonicalId}`);
      return { capability: existing, created: false };
    }
    const [insertedCapability] = await tx.insert(canonicalCapabilitiesTable).values(seedPayload(seed)).onConflictDoNothing({ target: canonicalCapabilitiesTable.canonicalId }).returning();
    const capability = insertedCapability ?? (await tx.select().from(canonicalCapabilitiesTable).where(eq(canonicalCapabilitiesTable.canonicalId, seed.canonicalId)).limit(1))[0];
    if (!capability) throw new Error(`Canonical capability registration did not produce a readable row: ${seed.canonicalId}`);
    if (!insertedCapability) {
      if (capability.sourceHash !== seed.sourceHash) throw new Error(`Canonical capability identifier conflict: ${seed.canonicalId}`);
      return { capability, created: false };
    }
    const aliasValues = uniq([seed.canonicalId, seed.name, ...seed.aliases, normalizeCapabilityAlias(seed.name)])
      .map((rawAlias) => normalizeCapabilityAlias(rawAlias))
      .filter(Boolean)
      .map((alias) => ({ canonicalCapabilityDbId: capability.id, canonicalId: seed.canonicalId, alias, sourceProgram: seed.originalProgram }));
    if (aliasValues.length) {
      await tx.insert(canonicalCapabilityAliasesTable).values(aliasValues).onConflictDoNothing({ target: [canonicalCapabilityAliasesTable.canonicalId, canonicalCapabilityAliasesTable.alias] });
    }
    await tx.insert(canonicalCapabilityRegistryEventsTable).values({
      eventType: "capability_registered",
      actor,
      canonicalCapabilityDbId: capability.id,
      canonicalId: seed.canonicalId,
      payload: { canonicalId: seed.canonicalId, recordType: seed.recordType, authoritativeOwner: seed.authoritativeOwner, sourceHash: seed.sourceHash },
    });
    return { capability, created: true };
  });
}

export async function validateCanonicalCapabilityRegistry(options: { knownOperationalToolNames?: string[] } = {}): Promise<{ passed: boolean; violations: string[]; warnings: string[]; checkedSeedCount: number }> {
  const violations: string[] = [];
  const warnings: string[] = [];
  const ids = new Set<string>();
  const aliasOwners = new Map<string, Set<string>>();
  for (const row of CANONICAL_CAPABILITY_SEED) {
    if (ids.has(row.canonicalId)) violations.push(`duplicate canonical identifier in seed: ${row.canonicalId}`);
    ids.add(row.canonicalId);
    if (!row.authoritativeOwner || row.authoritativeOwner === "unassigned") violations.push(`missing authoritative owner: ${row.canonicalId}`);
    const gateway = String((row.modelRequirements as Record<string, unknown>).inferenceGateway ?? "").toLowerCase();
    if (gateway && !gateway.includes("openrouter")) violations.push(`unauthorized inference gateway declared by ${row.canonicalId}: ${gateway}`);
    const modelText = JSON.stringify(row.modelRequirements ?? {}).toLowerCase();
    if (/(direct_provider|direct provider|provider_api_key|provider api key)/.test(modelText)) violations.push(`direct-provider inference declaration in ${row.canonicalId}`);
    const accountingText = JSON.stringify(row.resourceAccountingRequirements ?? {}).toLowerCase();
    if ((row.resourceAccountingRequirements as Record<string, unknown>).customerAttributable === "yes" && gateway && (row.resourceAccountingRequirements as Record<string, unknown>).strictNexusRequired !== true) {
      violations.push(`customer-attributable inference lacks strict NEXUS accounting declaration: ${row.canonicalId}`);
    }
    if (/(financial|billing|ledger|payment)[_-](authority|ownership)|(authority|ownership)[_-](financial|billing|ledger|payment)/.test(accountingText) && !row.canonicalId.includes("nexus")) {
      violations.push(`competing financial authority declared outside NEXUS governance: ${row.canonicalId}`);
    }
    for (const operation of row.apiOperations) {
      if (!apiOperationContractCompatible(operation)) violations.push(`incompatible API operation contract in ${row.canonicalId}: ${apiOperationText(operation).slice(0, 160)}`);
    }
    if (!row.implementationEntryPoints.length && !["proposed", "reserved"].some((status) => row.operationalMaturity.includes(status))) {
      warnings.push(`operational row has no implementation entry point recorded: ${row.canonicalId}`);
    }
    for (const alias of uniq([row.canonicalId, row.name, ...row.aliases, normalizeCapabilityAlias(row.name)])) {
      const normalized = normalizeCapabilityAlias(alias);
      if (!normalized) continue;
      const owners = aliasOwners.get(normalized) ?? new Set<string>();
      owners.add(row.canonicalId);
      aliasOwners.set(normalized, owners);
    }
  }
  const ambiguousAliases = [...aliasOwners.entries()].filter(([, owners]) => owners.size > 1);
  if (ambiguousAliases.length) warnings.push(`${ambiguousAliases.length} normalized aliases are ambiguous and require multi-candidate resolution`);
  const knownTools = options.knownOperationalToolNames ? new Set(options.knownOperationalToolNames) : null;
  if (knownTools) {
    for (const row of CANONICAL_CAPABILITY_SEED) {
      for (const tool of row.ashTools) if (!knownTools.has(tool)) violations.push(`unregistered operational tool referenced by ${row.canonicalId}: ${tool}`);
    }
  }
  return { passed: violations.length === 0, violations, warnings, checkedSeedCount: CANONICAL_CAPABILITY_SEED.length };
}

export async function listCapabilityReuseDecisions(userId: number, limit = 50) {
  return db.select().from(capabilityReuseDecisionsTable)
    .where(eq(capabilityReuseDecisionsTable.userId, userId))
    .orderBy(desc(capabilityReuseDecisionsTable.createdAt))
    .limit(Math.min(Math.max(limit, 1), 200));
}

export function canonicalCapabilityRegistryMetadata() {
  return {
    version: CANONICAL_CAPABILITY_REGISTRY_VERSION,
    seedCount: CANONICAL_CAPABILITY_SEED.length,
    recordTypes: CANONICAL_CAPABILITY_SEED.reduce<Record<string, number>>((acc, row) => {
      acc[row.recordType] = (acc[row.recordType] ?? 0) + 1;
      return acc;
    }, {}),
    reuseBeforeBuildRequired: true,
    automaticDeletionBySimilarity: false,
  };
}
