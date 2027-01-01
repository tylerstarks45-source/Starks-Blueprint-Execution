// Capability registry: what ASH can do right now for this owner, built from her own tools and the
// connectors the owner has connected. Plans are checked against it; whatever isn't ready becomes a
// capability request (connect a service, an owner-only step, or something the platform lacks).
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, capabilityRequestsTable, type CapabilityRequest } from "@workspace/db";
import { CATALOG_CONNECTOR_MAP } from "../connectors/catalog-map";
import { getConnector } from "../connectors/registry";
import { slugifyKey } from "../empire/business-types";
import { approvedCapabilityProviders } from "../custom-integrations";
import { SERVICE_READ_ACTIONS, businessConnectorScope, connectorScope, loadConnectorCredentials, type ConnectorScope } from "../connector-actions";
import { LAUNCH_ACTIONS, launchConnectorCredentials } from "../launch";
import { toolActionKind } from "../ash-control/policy";
import { getProviderOperationContract } from "../provider-gateway/contracts";
import { recordCapabilityReuseDecision, searchCanonicalCapabilities } from "../canonical-capabilities";

export type CapabilityStatus = "ready" | "connect" | "manual" | "missing";

interface CapabilityDef {
  key: string;
  name: string;
  /** ASH tools that provide it with no connection. */
  tools?: string[];
  /** "connectorId:action" pairs that provide it once the owner connects one; the action must be automated. */
  providers?: string[];
  /** Only the owner can do it (legal, identity, money movement); ASH prepares the work. */
  ownerOnly?: boolean;
}

export const CAPABILITIES: readonly CapabilityDef[] = [
  { key: "research", name: "Market and competitor research", tools: ["research"] },
  { key: "business_workspace", name: "Business workspace, income streams and asset vault", tools: ["create_business", "add_income_stream", "register_asset"] },
  { key: "content_writing", name: "Copy, documents and content", tools: ["file", "consult_specialist"] },
  { key: "images", name: "Image generation", tools: ["image"] },
  { key: "video", name: "Video generation" },
  { key: "audio", name: "Voice-overs", tools: ["text_to_speech"] },
  { key: "payments", name: "Take payments", providers: ["stripe:createCheckout"] },
  { key: "revenue_tracking", name: "Verified revenue tracking", providers: ["stripe:listPayments"] },
  { key: "email_marketing", name: "Email lists and campaigns", providers: ["mailchimp:sendCampaign", "beehiiv:sendPost", "sendgrid:sendEmail", "convertkit:addSubscriber"] },
  { key: "social_posting", name: "Social media posting", providers: ["twitter:postTweet", "meta:publishPost", "linkedin:createPost", "tiktok:createPost", "youtube:uploadVideo"] },
  { key: "website", name: "Website or blog publishing", providers: ["wordpress:createPage", "wordpress:createPost"] },
  { key: "hosting", name: "Website deployment and hosting", providers: ["cloudflare:deploySite"] },
  { key: "online_store", name: "Online store and products", providers: ["shopify:createProduct"] },
  { key: "store_reports", name: "Shopify recent orders and product sample", providers: ["shopify:getOrders", "shopify:getProducts"] },
  { key: "youtube_channel", name: "YouTube channel details", providers: ["youtube:getChannelInfo"] },
  { key: "domain_dns", name: "Domain and DNS lookup", providers: ["cloudflare:getDNS"] },
  { key: "courses", name: "Online courses", providers: ["teachable:createCourse"] },
  { key: "funnels", name: "Sales funnels", providers: ["clickfunnels:createPage"] },
  { key: "crm_data", name: "CRM and data sheets", providers: ["airtable:createRecord", "notion:createPage", "google_sheets:appendRow", "gohighlevel:createContact"] },
  { key: "automation", name: "Workflow automation and notifications", providers: ["zapier:triggerWebhook", "webhook:trigger", "slack:postMessage"] },
  { key: "advertising", name: "Paid advertising", ownerOnly: true },
  { key: "legal_banking", name: "Business entity, bank and tax setup", ownerOnly: true },
  { key: "outreach", name: "Direct outreach to prospects", providers: ["gmail:sendEmail"] },
];
const BY_KEY = new Map(CAPABILITIES.map((c) => [c.key, c]));
const EXAMPLES: Record<string, { prompt: string; detail?: string }> = {
  research: { prompt: "Research demand for a budgeting template and show me the sources.", detail: "Requires a configured search provider. Use the returned links to check claims." },
  business_workspace: { prompt: "Create a business workspace for my template shop and add a digital product income stream." },
  content_writing: { prompt: "Draft the sales copy for my template and save it as a document.", detail: "File export runs in the Builder." },
  payments: { prompt: "Help me set up a Stripe checkout for my template.", detail: "A Stripe connection and the applicable approval are required. Payment receipts are tracked separately." },
  revenue_tracking: { prompt: "Show verified USD receipts and the revenue source for my business.", detail: "Connect and sync a payment provider on the system before treating revenue as measured." },
  website: { prompt: "Draft a WordPress landing page for my template shop for review." },
  online_store: { prompt: "Create a draft Shopify product for my template using the approved price." },
  email_marketing: { prompt: "Draft a newsletter announcing my new template for review.", detail: "Available actions differ by provider. Sending follows ASH Control and your provider's permissions." },
  social_posting: { prompt: "Draft a LinkedIn announcement for my template launch." },
  domain_dns: { prompt: "Check the DNS records for my site.", detail: "This skill covers lookup. Domain purchase and DNS changes have separate requirements." },
  video: { prompt: "Create a short demo video for my offer in the Builder.", detail: "Video generation is unavailable until an owner-approved OpenRouter video modality route exists; direct HeyGen/Runway inference is not supported." },
  audio: { prompt: "Turn my product demo script into a voice-over.", detail: "Speech uses the centralized OpenRouter gateway. Music generation is unavailable until an approved OpenRouter route exists." },
};
const BUILDER_TOOLS = new Set(["file", "image", "generate_video", "generate_music", "text_to_speech"]);

// Words in a plan that imply a capability, for plans whose model reply didn't list capabilities.
const HINTS: [RegExp, string][] = [
  [/stripe|payment|checkout|subscription|billing/i, "payments"],
  [/e-?mail|newsletter|mailchimp|convertkit|beehiiv/i, "email_marketing"],
  [/social|instagram|tiktok|youtube|twitter|facebook|linkedin post/i, "social_posting"],
  [/shopify|store|e-?commerce|print[- ]on[- ]demand|dropship/i, "online_store"],
  [/domain|dns/i, "domain_dns"],
  [/website|blog|wordpress|landing page/i, "website"],
  [/course|teachable/i, "courses"],
  [/funnel/i, "funnels"],
  [/\bads?\b|advertis|ad budget|ppc/i, "advertising"],
  [/outreach|cold e-?mail|prospect/i, "outreach"],
  [/llc|entity|bank account|tax|legal/i, "legal_banking"],
];

/** The capabilities a plan needs: what the model listed plus what its permissions and milestones imply. */
export function capabilitiesForPlan(plan: { capabilities?: string[]; permissions?: string[]; milestones?: string[]; strategy?: string }): string[] {
  const text = [...(plan.permissions ?? []), ...(plan.milestones ?? []), plan.strategy ?? ""].join("\n");
  const keys = new Set<string>(["research", "business_workspace"]);
  for (const k of plan.capabilities ?? []) { const s = slugifyKey(k); if (s) keys.add(s); }
  for (const [re, k] of HINTS) if (re.test(text)) keys.add(k);
  return [...keys].slice(0, 16);
}

const connectorKeys = (connectorId: string) =>
  Object.entries(CATALOG_CONNECTOR_MAP).filter(([, m]) => m.connectorId === connectorId).map(([k]) => k);

const automated = (provider: string) => {
  const [connectorId, action] = provider.split(":") as [string, string];
  const meta = getConnector(connectorId, {})?.describe();
  return !!meta && meta.available && meta.actions.includes(action) && meta.actionMeta[action] === "automated";
};

/** Credentials visible in the same scope the provider action uses. */
type Connections = { connectors: Set<string>; credentials: Set<string> };

async function connectedConnectors(scope: ConnectorScope): Promise<Connections> {
  const credentials = await loadConnectorCredentials(scope);
  const candidates = new Set(Object.values(CATALOG_CONNECTOR_MAP).map(m => m.connectorId));
  return {
    connectors: new Set([...candidates].filter(id => {
      const creds = launchConnectorCredentials(credentials, id);
      // The catalog lists appendRow, which requires a write-capable service account.
      if (id === "google_sheets") return !!creds["GOOGLE_SHEETS_SERVICE_ACCOUNT"]?.trim();
      return getConnector(id, creds)?.validateCredentials();
    })),
    credentials: new Set(Object.keys(credentials)),
  };
}

export interface CapabilityView {
  key: string;
  name: string;
  status: CapabilityStatus;
  tools: string[];
  providers: { id: string; name: string; connected: boolean; credentialKeys: string[] }[];
  note: string;
  example?: string;
  detail?: string;
  execution: "background" | "builder" | "connector" | "owner" | "unavailable";
  approvalMayApply: boolean;
  actions: { id: string; label: string; connection: "configured" | "required"; execution: "launch" | "read" | "connector"; contractVersion?: string; authority?: string; costProfile?: unknown; rateLimit?: unknown }[];
}

type Custom = Map<string, { id: string; name: string }[]>;

function readiness(def: CapabilityDef | undefined, key: string, connected: Connections, custom: Custom): Omit<CapabilityView, "execution" | "approvalMayApply" | "actions"> {
  const own = (custom.get(key) ?? []).map((c) => ({ ...c, connected: true, credentialKeys: [] as string[] }));
  const viaCustom = `Through your approved integration ${own.map((c) => c.name).join(", ")}.`;
  if (!def && own.length) return { key, name: key.replace(/_/g, " "), status: "ready", tools: [], providers: own, note: viaCustom };
  if (!def) return { key, name: key.replace(/_/g, " "), status: "missing", tools: [], providers: [], note: "ASH has no tool or connector for this yet." };
  const providers = [...new Set((def.providers ?? []).filter(automated).map((p) => p.split(":")[0]!))].map((id) => ({
    id, name: getConnector(id, {})!.displayName, connected: connected.connectors.has(id), credentialKeys: connectorKeys(id),
  })).concat(def.ownerOnly ? [] : own);
  if (def.tools?.length) return { key, name: def.name, status: "ready", tools: def.tools, providers, note: "ASH can do this now." };
  if (def.ownerOnly) return { key, name: def.name, status: "manual", tools: [], providers, note: "Only you can do this. ASH prepares the work and asks you." };
  if (own.length) return { key, name: def.name, status: "ready", tools: [], providers, note: viaCustom };
  if (providers.some((p) => p.connected)) return { key, name: def.name, status: "ready", tools: [], providers, note: `Connected through ${providers.filter((p) => p.connected).map((p) => p.name).join(", ")}.` };
  if (providers.length) return { key, name: def.name, status: "connect", tools: [], providers, note: `Connect ${providers.map((p) => p.name).join(" or ")} in Connections.` };
  return { key, name: def.name, status: "missing", tools: [], providers: [], note: "ASH has no tool or connector for this yet." };
}

function view(def: CapabilityDef | undefined, key: string, connected: Connections, custom: Custom): CapabilityView {
  const status = readiness(def, key, connected, custom);
  const launch = (def?.providers ?? []).some(action => action in LAUNCH_ACTIONS && automated(action)
    && (status.status === "connect" || connected.connectors.has(action.split(":")[0]!)));
  const serviceRead = Object.keys(SERVICE_READ_ACTIONS).some(id => def?.providers?.includes(id) && automated(id));
  const customAction = status.providers.some(provider => provider.id.startsWith("custom:"));
  const execution = status.status === "manual" ? "owner" : status.status === "missing" ? "unavailable"
    : status.tools.some(tool => BUILDER_TOOLS.has(tool)) ? "builder"
      : status.tools.length || launch || customAction || serviceRead ? "background" : "connector";
  return {
    ...status, execution, example: EXAMPLES[key]?.prompt, detail: EXAMPLES[key]?.detail,
    actions: (def?.providers ?? []).filter(automated).map(id => {
      const [connectorId, action] = id.split(":") as [string, string];
      const contract = getProviderOperationContract(connectorId, action);
      return {
        id, label: LAUNCH_ACTIONS[id]?.label ?? SERVICE_READ_ACTIONS[id as keyof typeof SERVICE_READ_ACTIONS] ?? id,
        connection: connected.connectors.has(connectorId) ? "configured" : "required",
        execution: Object.hasOwn(LAUNCH_ACTIONS, id) ? "launch" : Object.hasOwn(SERVICE_READ_ACTIONS, id) ? "read" : "connector",
        ...(contract ? {
          contractVersion: contract.version,
          authority: contract.authority,
          costProfile: contract.costProfile,
          rateLimit: contract.rateLimit,
        } : {}),
      };
    }),
    approvalMayApply: execution !== "owner" && execution !== "unavailable"
      && (status.providers.length > 0 && !serviceRead || status.tools.some(tool => toolActionKind(tool) !== "read")),
  };
}
async function capabilitiesInScope(scope: ConnectorScope): Promise<CapabilityView[]> {
  const [connected, custom] = await Promise.all([
    connectedConnectors(scope),
    approvedCapabilityProviders(scope.userId, scope.businessId),
  ]);
  const extra = [...custom.keys()].filter((k) => !BY_KEY.has(k));
  return [...CAPABILITIES.map((c) => view(c, c.key, connected, custom)), ...extra.map((k) => view(undefined, k, connected, custom))];
}

export async function getCapabilityMap(userId: number): Promise<CapabilityView[]> {
  return capabilitiesInScope((await connectorScope(userId, null))!);
}

export async function discoverCapabilities(userId: number, businessId: number | null, query = "") {
  const scope = await businessConnectorScope(userId, businessId);
  if (!scope) return { error: "Business not found or its system connection is unavailable." } as const;
  if (!scope.businessActive) return { error: "The business is paused or archived." } as const;
  const capabilities = await capabilitiesInScope(scope);
  const canonicalMatches = query.trim()
    ? await searchCanonicalCapabilities({ query, includeInternal: false, limit: 8 })
    : [];
  const canonical = canonicalMatches.map((row) => ({
    canonicalId: row.canonicalId,
    name: row.name,
    recordType: row.recordType,
    authoritativeOwner: row.authoritativeOwner,
    operationalMaturity: row.operationalMaturity,
    scoreBasisPoints: Math.min(row.searchScoreBasisPoints, 10_000),
  }));
  const terms = query.toLowerCase().match(/[a-z0-9]{2,}/g)?.slice(0, 12) ?? [];
  if (!terms.length) return { capabilities, canonicalCapabilities: canonical };
  const ranked = capabilities.map(c => {
    const names = [c.name, c.key, ...c.actions.flatMap(a => [a.id, a.label]), ...c.providers.map(p => p.name)].join(" ").toLowerCase();
    const detail = [c.example, c.detail, ...c.tools].join(" ").toLowerCase();
    return { c, score: terms.reduce((score, term) => score + (names.includes(term) ? 3 : detail.includes(term) ? 1 : 0), 0) };
  });
  return { capabilities: ranked.filter(r => r.score > 0).sort((a, b) => b.score - a.score).map(r => r.c), canonicalCapabilities: canonical };
}

export async function checkCapabilities(userId: number, keys: string[]): Promise<CapabilityView[]> {
  const [connected, custom] = await Promise.all([
    connectorScope(userId, null).then(scope => connectedConnectors(scope!)),
    approvedCapabilityProviders(userId),
  ]);
  return keys.map((k) => view(BY_KEY.get(k), k, connected, custom));
}

/** Opens a request for each capability that isn't ready, skipping ones already open. */
export async function requestMissingCapabilities(userId: number, keys: string[], ctx: { planId?: number | null; missionId?: number | null; reason?: string }) {
  // Permanent reuse-before-build policy: every missing-capability request leaves
  // an auditable canonical-registry decision before the platform considers new work.
  for (const key of keys.slice(0, 16)) {
    await recordCapabilityReuseDecision({
      userId,
      requester: "ash",
      objective: ctx.reason ?? `Capability required: ${key}`,
      proposedCapabilityName: key,
    });
  }
  const notReady = (await checkCapabilities(userId, keys)).filter((c) => c.status !== "ready");
  if (!notReady.length) return [];
  const open = await db.select({ capability: capabilityRequestsTable.capability }).from(capabilityRequestsTable)
    .where(and(eq(capabilityRequestsTable.userId, userId), eq(capabilityRequestsTable.status, "open"), inArray(capabilityRequestsTable.capability, notReady.map((c) => c.key))));
  const have = new Set(open.map((o) => o.capability));
  const fresh = notReady.filter((c) => !have.has(c.key));
  if (!fresh.length) return [];
  return db.insert(capabilityRequestsTable).values(fresh.map((c) => ({
    userId, capability: c.key, name: c.name, kind: c.status, reason: (ctx.reason ?? c.note).slice(0, 500),
    planId: ctx.planId ?? null, missionId: ctx.missionId ?? null,
  }))).returning();
}

/** Open requests, after resolving any whose capability has since become ready. */
export async function listCapabilityRequests(userId: number): Promise<CapabilityRequest[]> {
  const open = await db.select().from(capabilityRequestsTable)
    .where(and(eq(capabilityRequestsTable.userId, userId), eq(capabilityRequestsTable.status, "open"))).orderBy(desc(capabilityRequestsTable.createdAt));
  if (!open.length) return [];
  const status = new Map((await checkCapabilities(userId, [...new Set(open.map((r) => r.capability))])).map((c) => [c.key, c.status]));
  const done = open.filter((r) => status.get(r.capability) === "ready").map((r) => r.id);
  if (done.length) {
    await db.update(capabilityRequestsTable).set({ status: "resolved", resolvedAt: new Date() })
      .where(and(eq(capabilityRequestsTable.userId, userId), inArray(capabilityRequestsTable.id, done)));
  }
  return open.filter((r) => !done.includes(r.id));
}

export async function dismissCapabilityRequest(userId: number, id: number) {
  const [r] = await db.update(capabilityRequestsTable).set({ status: "dismissed", resolvedAt: new Date() })
    .where(and(eq(capabilityRequestsTable.id, id), eq(capabilityRequestsTable.userId, userId), eq(capabilityRequestsTable.status, "open"))).returning();
  return r ?? null;
}
