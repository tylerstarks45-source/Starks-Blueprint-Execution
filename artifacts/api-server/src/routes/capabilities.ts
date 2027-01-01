import { Router, type IRouter } from "express";
import { z } from "zod";
import { getActiveCallerPayload, requireAdmin } from "../lib/auth";
import { serialize } from "../lib/serialize";
import { discoverCapabilities, listCapabilityRequests, requestMissingCapabilities, dismissCapabilityRequest } from "../lib/capabilities";
import { slugifyKey } from "../lib/empire/business-types";
import { ALL_TOOL_DEFS } from "../lib/ash-agent/tools";
import {
  canonicalCapabilityRegistryMetadata,
  listCapabilityReuseDecisions,
  recordCapabilityReuseDecision,
  resolveCanonicalCapability,
  searchCanonicalCapabilities,
  validateCanonicalCapabilityRegistry,
} from "../lib/canonical-capabilities";

const router: IRouter = Router();

function publicCanonicalCapability(row: Record<string, unknown>) {
  return {
    canonicalId: row.canonicalId,
    recordType: row.recordType,
    name: row.name,
    description: row.description,
    originalProgram: row.originalProgram,
    authoritativeOwner: row.authoritativeOwner,
    responsibleBrainOrSystem: row.responsibleBrainOrSystem,
    requiredPermissions: row.requiredPermissions,
    operationalMaturity: row.operationalMaturity,
    knownLimitations: row.knownLimitations,
    frontendIntegrationRequirements: row.frontendIntegrationRequirements,
    version: row.version,
    aliases: row.aliases,
    searchScoreBasisPoints: row.searchScoreBasisPoints,
    matchedAlias: row.matchedAlias,
  };
}


router.get("/capabilities", async (req, res): Promise<void> => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;
  const query = z.object({ businessId: z.coerce.number().int().positive().max(2147483647).optional(), q: z.string().max(160).optional() }).safeParse(req.query);
  if (!query.success) { res.status(400).json({ error: "Invalid capability search." }); return; }
  const result = await discoverCapabilities(caller.id, query.data.businessId ?? null, query.data.q);
  if ("error" in result) { res.status(404).json({ error: result.error }); return; }
  const reuseDecisions = await listCapabilityReuseDecisions(caller.id, 10);
  res.json({ capabilities: result.capabilities, canonicalCapabilities: result.canonicalCapabilities, reuseDecisions: serialize(reuseDecisions.map((row) => ({ id: row.id, proposedCapabilityName: row.proposedCapabilityName, canonicalId: row.canonicalId, outcome: row.outcome, rationale: row.rationale, createdAt: row.createdAt }))), requests: serialize(await listCapabilityRequests(caller.id)) });
});

router.post("/capability-requests", async (req, res): Promise<void> => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;
  const body = z.object({ capability: z.string().min(2).max(60), reason: z.string().max(500).optional() }).safeParse(req.body);
  const key = body.success ? slugifyKey(body.data.capability) : "";
  if (!body.success || !key) { res.status(400).json({ error: "Name the capability (2 to 60 characters)" }); return; }
  const created = await requestMissingCapabilities(caller.id, [key], { reason: body.data.reason });
  res.status(created.length ? 201 : 200).json({ created: serialize(created) });
});

router.post("/capability-requests/:id/dismiss", async (req, res): Promise<void> => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;
  const id = Number(req.params["id"]);
  const r = Number.isInteger(id) && id > 0 ? await dismissCapabilityRequest(caller.id, id) : null;
  if (!r) { res.status(404).json({ error: "Not found" }); return; }
  res.json(serialize(r));
});

router.get("/canonical-capabilities", async (req, res): Promise<void> => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;
  const query = z.object({
    q: z.string().max(240).optional(),
    recordType: z.string().max(80).optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
  }).safeParse(req.query);
  if (!query.success) { res.status(400).json({ error: "Invalid canonical capability query." }); return; }
  const rows = await searchCanonicalCapabilities({
    query: query.data.q,
    recordTypes: query.data.recordType ? [query.data.recordType] : undefined,
    includeInternal: false,
    limit: query.data.limit ?? 20,
  });
  res.json({ capabilities: serialize(rows.map((row) => publicCanonicalCapability(row as unknown as Record<string, unknown>))), metadata: canonicalCapabilityRegistryMetadata() });
});

router.get("/canonical-capabilities/:id", async (req, res): Promise<void> => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;
  const id = String(req.params["id"] ?? "");
  if (!id || id.length > 500) { res.status(400).json({ error: "Invalid canonical capability id." }); return; }
  const resolution = await resolveCanonicalCapability(id);
  if (resolution.status === "ambiguous") { res.status(409).json({ error: "Canonical capability alias is ambiguous.", canonicalIds: resolution.canonicalIds }); return; }
  const row = "capability" in resolution ? resolution.capability : null;
  if (!row) { res.status(404).json({ error: "Canonical capability not found." }); return; }
  if (["internal_subsystem", "shared_infrastructure"].includes(row.recordType)) {
    res.status(404).json({ error: "Canonical capability not found." });
    return;
  }
  res.json({ capability: serialize(publicCanonicalCapability(row as unknown as Record<string, unknown>)) });
});

router.post("/canonical-capability-reuse-decisions", async (req, res): Promise<void> => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;
  const body = z.object({
    objective: z.string().min(1).max(4000),
    proposedCapabilityName: z.string().min(2).max(500),
    newImplementationReason: z.string().max(2000).optional(),
    businessId: z.number().int().positive().optional(),
    idempotencyKey: z.string().min(4).max(160).optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: "Invalid reuse decision request." }); return; }
  try {
    const result = await recordCapabilityReuseDecision({
      userId: caller.id,
      businessId: body.data.businessId ?? null,
      requester: "owner",
      objective: body.data.objective,
      proposedCapabilityName: body.data.proposedCapabilityName,
      newImplementationReason: body.data.newImplementationReason,
      idempotencyKey: body.data.idempotencyKey,
    });
    res.status(result.idempotentReplay ? 200 : 201).json(serialize(result));
  } catch (error) {
    if ((error as Error).message === "business_not_found_or_not_owned") {
      res.status(403).json({ error: "Business not found or not owned by the authenticated account." });
      return;
    }
    throw error;
  }
});

router.get("/canonical-capability-registry/validation", async (req, res): Promise<void> => {
  const caller = await requireAdmin(req, res);
  if (!caller) return;
  res.json({ validation: await validateCanonicalCapabilityRegistry({ knownOperationalToolNames: ALL_TOOL_DEFS.map((tool) => tool.function.name) }), metadata: canonicalCapabilityRegistryMetadata() });
});

export default router;
