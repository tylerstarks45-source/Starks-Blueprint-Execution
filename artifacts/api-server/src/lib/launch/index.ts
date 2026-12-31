// Launch tools: the fixed set of connector actions ASH may run server-side (also inside background
// missions) to put things live on outside sites with the owner's own connected accounts. Each action
// carries its ASH Control kind, so publishing and customer emails follow the owner's approval rules.
import { and, eq } from "drizzle-orm";
import { db, canonicalAssets } from "@workspace/db";
import { createHash, createHmac } from "node:crypto";
import { businessConnectorScope, loadConnectorCredentials, type ConnectorScope } from "../connector-actions";
import { getConnector } from "../connectors/registry";
import { WordPressConnector } from "../connectors/wordpress-connector";
import { CATALOG_CONNECTOR_MAP } from "../connectors/catalog-map";
import { registerAsset } from "../empire/assets";
import type { ToolActionKind } from "../ash-control/policy";
import { getProviderOperationContract, validateOperationInput } from "../provider-gateway/contracts";
import { executeContractOperation } from "../provider-gateway/execution";

interface LaunchDef { kind: ToolActionKind; asset: string; label: string; params: string }
export const LAUNCH_ACTIONS: Record<string, LaunchDef> = {
  "wordpress:createPage": { kind: "publish", asset: "page", label: "Website page (WordPress)", params: "title, content (HTML), status: draft|publish" },
  "wordpress:createPost": { kind: "publish", asset: "page", label: "Blog post (WordPress)", params: "title, content (HTML), excerpt, status: draft|publish" },
  "shopify:createProduct": { kind: "publish", asset: "product", label: "Store product (Shopify)", params: "title, description, price, sku, vendor, type, status: draft|active" },
  "shopify:createCollection": { kind: "publish", asset: "product", label: "Store collection (Shopify)", params: "title, description, published" },
  "stripe:createCheckout": { kind: "publish", asset: "product", label: "One-time checkout session (Stripe)", params: "productName, amountCents (USD, at least 50), currency: usd" },
  "beehiiv:createPost": { kind: "publish", asset: "campaign", label: "Newsletter post (Beehiiv)", params: "title, subtitle, contentJson" },
  "beehiiv:sendPost": { kind: "email_customers", asset: "campaign", label: "Send newsletter (Beehiiv)", params: "postId" },
  "mailchimp:sendCampaign": { kind: "email_customers", asset: "campaign", label: "Email campaign (Mailchimp)", params: "listId, subject, fromName, replyTo, html, sendNow" },
  "twitter:postTweet": { kind: "publish", asset: "campaign", label: "Post on X / Twitter", params: "text" },
  "linkedin:createPost": { kind: "publish", asset: "campaign", label: "Post on LinkedIn", params: "text" },
  "cloudflare:deploySite": { kind: "publish", asset: "website", label: "Deploy a site (Cloudflare Workers)", params: "name, script" },
};
export const LAUNCH_CONNECTORS = [...new Set(Object.keys(LAUNCH_ACTIONS).map((k) => k.split(":")[0]!))];
const MAX_PARAMS_CHARS = 100_000;

export function launchActionKind(args: Record<string, unknown>): ToolActionKind {
  return LAUNCH_ACTIONS[`${String(args["connectorId"])}:${String(args["action"])}`]?.kind ?? "publish";
}

/** Scope credentials to the destination business workspace, then map connector aliases. */
export function launchConnectorCredentials(rows: Record<string, string>, connectorId: string): Record<string, string> {
  const prefix = `${connectorId.toUpperCase()}_`;
  const creds: Record<string, string> = {};
  for (const [key, value] of Object.entries(rows)) {
    const m = CATALOG_CONNECTOR_MAP[key];
    if (!(m?.connectorId === connectorId || key.startsWith(prefix))) continue;
    creds[m?.keyMap?.[key] ?? key] = value;
  }
  return creds;
}

/** Each launch action and whether the owner has connected what it needs. */
export async function launchOptions(userId: number, businessId: number | null = null) {
  const scope = await businessConnectorScope(userId, businessId);
  const rows = scope?.businessActive ? await loadConnectorCredentials(scope) : {};
  const ready = new Map(LAUNCH_CONNECTORS.map(id => [id, getConnector(id, launchConnectorCredentials(rows, id))?.validateCredentials() ?? false]));
  return Object.entries(LAUNCH_ACTIONS).map(([key, d]) => {
    const [connectorId, action] = key.split(":") as [string, string];
    const c = getConnector(connectorId, {});
    return { connectorId, action, label: d.label, kind: d.kind, params: d.params, connector: c?.displayName ?? connectorId,
      ready: (ready.get(connectorId) ?? false) && c?.describe().actionMeta[action] === "automated" };
  });
}

const urlIn = (data: unknown): string | null => {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const u = [d["url"], d["link"], d["permalink"], d["web_url"], d["checkoutUrl"]].find((x) => typeof x === "string" && /^https:\/\//.test(x));
  return (u as string | undefined)?.slice(0, 1000) ?? null;
};

// Whether the launched item is live: connectors report draft-like states, else fall back to the
// action's default (WordPress and Shopify create drafts unless asked otherwise).
function launchedStatus(key: string, params: Record<string, unknown>, data: unknown): "active" | "draft" {
  const reported = data && typeof data === "object" ? (data as Record<string, unknown>)["status"] : undefined;
  let s = typeof reported === "string" ? reported : typeof params["status"] === "string" ? (params["status"] as string) : undefined;
  if (key === "shopify:createCollection") s = params["published"] === true ? "active" : "draft";
  if (s == null && (key.startsWith("wordpress:") || key.startsWith("shopify:"))) s = "draft";
  return ["draft", "pending", "private"].includes(String(s).toLowerCase()) ? "draft" : "active";
}

// Short stable id of the connected account (site, store, publication), so object ids from
// different sites never share a vault entry. Falls back to all credentials when none name the account.
function accountScope(creds: Record<string, string>): string {
  const keys = Object.keys(creds).sort();
  const named = keys.filter((k) => /SITE|URL|DOMAIN|STORE|SHOP|PUBLICATION|ACCOUNT|SERVER|ZONE/.test(k));
  return createHash("sha256").update((named.length ? named : keys).map((k) => `${k}=${creds[k]}`).join("\n")).digest("hex").slice(0, 10);
}

type LaunchInput = { connectorId: string; action: string; params?: Record<string, unknown>; businessId?: number | null; assetName?: string | null };
export const canResumeLaunch = (a: LaunchInput) =>
  ["wordpress:createPage", "wordpress:createPost", "stripe:createCheckout"].includes(`${a.connectorId}:${a.action}`);

export function launchInput(args: Record<string, unknown>): LaunchInput {
  return {
    connectorId: String(args.connectorId), action: String(args.action),
    params: args.params as Record<string, unknown> | undefined,
    businessId: typeof args.businessId === "number" ? args.businessId : null,
    assetName: typeof args.assetName === "string" ? args.assetName : null,
  };
}

function credentialFingerprint(scope: ConnectorScope, creds: Record<string, string>): string {
  return createHmac("sha256", process.env["SESSION_SECRET"]!)
    .update(JSON.stringify([scope.userId, scope.businessId, scope.systemInstanceId, scope.workspaceId,
      Object.entries(creds).sort(([a], [b]) => a.localeCompare(b))])).digest("hex");
}

async function prepareLaunch(userId: number, a: LaunchInput, fingerprint?: string) {
  const key = `${a.connectorId}:${a.action}`;
  const def = LAUNCH_ACTIONS[key];
  if (!Object.hasOwn(LAUNCH_ACTIONS, key) || !def) return { actionAttempted: false, error: `Not a launch action. Use one of: ${Object.keys(LAUNCH_ACTIONS).join(", ")}` };
  const businessId = a.businessId ?? null;
  const params = a.params ?? {};
  if (JSON.stringify(params).length > MAX_PARAMS_CHARS) return { actionAttempted: false, error: "The content is too large to send in one action." };
  const scope = await businessConnectorScope(userId, businessId);
  if (!scope) return { actionAttempted: false, error: "Business not found" };
  if (!scope.businessActive) return { actionAttempted: false, error: "The business is paused or archived." };
  if (key === "stripe:createCheckout" && (
    typeof params["productName"] !== "string" || !params["productName"].trim()
    || typeof params["amountCents"] !== "number" || !Number.isInteger(params["amountCents"])
    || params["amountCents"] < 50 || params["amountCents"] > 99_999_999
    || (params["currency"] ?? "usd") !== "usd"
  )) return { actionAttempted: false, error: "Provide a product name and an explicit USD price between 50 and 99,999,999 cents." };
  const creds = launchConnectorCredentials(await loadConnectorCredentials(scope), a.connectorId);
  const connector = fingerprint && a.connectorId === "wordpress" ? new WordPressConnector(creds, true) : getConnector(a.connectorId, creds);
  const meta = connector?.describe();
  if (!connector || !meta?.available || meta.actionMeta[a.action] !== "automated") return { actionAttempted: false, error: `${def.label} isn't available to run automatically.` };
  if (!connector.validateCredentials()) {
    return { actionAttempted: false, error: `Connect ${connector.displayName} in Connections first (needs ${connector.requiredCredentials.join(", ")}).`, needsConnection: a.connectorId };
  }
  if (fingerprint && fingerprint !== credentialFingerprint(scope, creds)) {
    return { actionAttempted: false, error: "The connection changed. Verify the current account before continuing.", needsConnection: a.connectorId };
  }
  return { key, def, params, creds, connector, scope };
}

export async function checkLaunchConnection(userId: number, a: LaunchInput, fingerprint?: string) {
  const prepared = await prepareLaunch(userId, a, fingerprint);
  return "error" in prepared ? prepared : null;
}

export async function verifyLaunchConnection(userId: number, a: LaunchInput) {
  if (!canResumeLaunch(a)) return { error: "Connection verification is unavailable for this action." };
  const prepared = await prepareLaunch(userId, a);
  if ("error" in prepared) return { error: prepared.error };
  const { creds, scope, connector } = prepared;
  const checked = a.connectorId === "wordpress" ? new WordPressConnector(creds, true) : connector;
  if (!(await checked.testConnection()).ok) return { error: `${checked.displayName} could not verify this connection. Check its credentials and try again.` };
  return { fingerprint: credentialFingerprint(scope, creds) };
}

/** Local credential-state fingerprint for approval binding. Unlike
 * verifyLaunchConnection this performs no external connection test; it only
 * resolves the owner's currently configured credential references. */
export async function launchCredentialFingerprint(userId: number, a: LaunchInput): Promise<string | null> {
  const prepared = await prepareLaunch(userId, a);
  if ("error" in prepared) return null;
  return credentialFingerprint(prepared.scope, prepared.creds);
}

export async function runLaunchAction(userId: number, a: LaunchInput, fingerprint?: string) {
  const prepared = await prepareLaunch(userId, a, fingerprint);
  if ("error" in prepared) return prepared;
  const { key, def, params, creds, connector, scope } = prepared;
  const businessId = scope.businessId;
  const contract = getProviderOperationContract(a.connectorId, a.action);
  if (!contract) return { actionAttempted: false, error: `${def.label} has no versioned provider contract.` };
  const executionParams = key === "stripe:createCheckout"
    ? { productName: params["productName"], amountCents: params["amountCents"], currency: "usd" }
    : params;
  const validation = validateOperationInput(contract, executionParams);
  if (!validation.ok) return { actionAttempted: false, error: validation.error };
  const r = await executeContractOperation(scope, contract, (validatedParams) => connector.execute(a.action, validatedParams), validation.params);
  if (!r.ok) return { error: `${connector.displayName}: ${r.error ?? "the action failed"}`.slice(0, 500) };
  const url = urlIn(r.data);
  const title = [params["title"], params["subject"], params["productName"]].find((value): value is string => typeof value === "string");
  const status = launchedStatus(key, params, r.data);
  // One vault entry per outside object, so sending a newsletter updates the draft it was created as.
  const d = (r.data && typeof r.data === "object" ? r.data : {}) as Record<string, unknown>;
  const objId = [d["id"], d["campaignId"], d["sessionId"], params["postId"]].find((x) => typeof x === "string" || typeof x === "number");
  const builderObjectId = objId != null ? `${a.connectorId}:${accountScope(creds)}:${def.asset}:${String(objId)}` : `${key}:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const [prev] = objId != null ? await db.select({ name: canonicalAssets.canonicalName }).from(canonicalAssets)
    .where(and(eq(canonicalAssets.userId, userId), eq(canonicalAssets.builderSource, "ash_launch"), eq(canonicalAssets.builderObjectId, builderObjectId))).limit(1) : [];
  const assetId = await registerAsset({
    userId, businessId, classKey: def.asset, name: (a.assetName || title || prev?.name || def.label).slice(0, 200),
    description: `${def.label} launched by ASH`, externalUrl: url, builderSource: "ash_launch", status, builderObjectId,
  });
  return { launched: true, status, what: def.label, url, assetId,
    ...(objId != null ? { providerReceipt: { provider: a.connectorId, id: String(objId) } } : {}),
    ...(key === "stripe:createCheckout" ? { note: "This checkout is a single-use session with an expiry. Revenue is recorded after a completed payment syncs." } : {}),
    result: JSON.stringify(r.data ?? null).slice(0, 1500) };
}
