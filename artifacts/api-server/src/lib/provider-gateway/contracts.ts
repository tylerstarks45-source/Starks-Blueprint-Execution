import { listConnectors } from "../connectors/registry";
import type { ActionSupport, ConnectorMeta } from "../connectors/base";

export const PROVIDER_CONTRACT_VERSION = "2026.12.08";

export type ContractFieldType = "string" | "number" | "integer" | "boolean" | "object" | "array" | "url" | "email" | "currency" | "json";
export type OperationKind = "read" | "write" | "execute";
export type CostModel = "none" | "provider_usage" | "financial_transaction" | "potential_owner_spend";

export interface ContractField {
  type: ContractFieldType;
  required?: boolean;
  maxLength?: number;
  itemType?: "string" | "number" | "boolean" | "object";
  description?: string;
}

export interface ProviderOperationContract {
  operationId: string;
  version: string;
  connectorId: string;
  providerName: string;
  category: string;
  action: string;
  support: ActionSupport;
  operationKind: OperationKind;
  authority: "read" | "build" | "publish" | "email_customers" | "spend" | "delete" | "connect_service" | "legal" | "unsupported";
  input: {
    additionalProperties: boolean;
    properties: Record<string, ContractField>;
    required: string[];
    requiredOneOf: string[][];
    conditionalRequirements: Array<{ when: Record<string, unknown>; required?: string[]; positive?: string[] }>;
  };
  output: {
    type: "execution_result";
    requiresDataOnSuccess: true;
    maxBytes: number;
    secretsForbidden: true;
  };
  costProfile: {
    model: CostModel;
    amountKnownBeforeExecution: boolean;
    note: string;
  };
  rateLimit: {
    source: "platform_guardrail";
    limit: number;
    windowMs: number;
    retryWriteActions: false;
  };
  evidence: {
    recordsScope: true;
    recordsContractVersion: true;
    storesParameterValues: false;
    storesCredentialValues: false;
  };
}

type inputMap = Record<string, ContractField>;

const str = (maxLength = 4000): ContractField => ({ type: "string", maxLength });
const num: ContractField = { type: "number" };
const int: ContractField = { type: "integer" };
const bool: ContractField = { type: "boolean" };
const obj: ContractField = { type: "object" };
const arr = (itemType: NonNullable<ContractField["itemType"]> = "string"): ContractField => ({ type: "array", itemType });
const url: ContractField = { type: "url", maxLength: 2000 };
const email: ContractField = { type: "email", maxLength: 320 };
const currency: ContractField = { type: "currency" };

function fieldForKey(key: string): ContractField {
  if (/^(email|to|from|replyTo|fromEmail)$/.test(key)) return email;
  if (/Url$/.test(key) || key === "link") return url;
  if (key === "currency") return currency;
  if (/^(published|sendNow|reactivate|purgeEverything|archived)$/.test(key)) return bool;
  if (/^(userId|systemInstanceId|businessId|maxTokens|maxContextMessages|maxContextChars)$/.test(key)) return int;
  if (key === "temperature") return num;
  if (/^(amount|amountCents|price|limit|count|maxResults|position)$/.test(key)) return key === "amount" || key === "price" ? num : int;
  if (key === "value" || key === "payload") return { type: "json" };
  if (/^(fields|contentJson|recurring|headers|queryParams|reasoning|responseFormat)$/.test(key)) return obj;
  if (/^(images|tags|categories|listIds|values|blocks|files|tools|messages)$/.test(key)) return arr(/^(values|blocks|tools|messages)$/.test(key) ? "object" : "string");
  if (/^(customFields)$/.test(key)) return obj;
  if (/^(content|body|html|script)$/.test(key)) return str(100_000);
  if (key === "text" || key === "message" || key === "description") return str(20_000);
  return str();
}

/** Keys accepted by each connector implementation. Unknown keys are rejected before provider calls. */
const CONNECTOR_INPUT_KEYS: Record<string, string[]> = {
  airtable: ["fields", "filterFormula", "recordId", "table"],
  beehiiv: ["contentJson", "customFields", "email", "firstName", "lastName", "limit", "postId", "reactivate", "sendWelcome", "subtitle", "title"],
  clickfunnels: ["contactId", "email", "firstName", "funnelId", "lastName", "name", "pageType", "position"],
  cloudflare: ["files", "name", "purgeEverything", "script", "zoneId"],
  convertkit: ["email", "firstName", "formId", "name", "sequenceId", "tagId"],
  email: ["body", "email", "from", "fromName", "html", "name", "subject", "text", "to"],
  gmail: ["body", "html", "maxResults", "query", "subject", "text", "to"],
  gohighlevel: ["contactId", "email", "firstName", "lastName", "locationId", "phone", "tags"],
  google_sheets: ["range", "spreadsheetId", "title", "value", "values"],
  linkedin: ["content", "organizationId", "text"],
  mailchimp: ["count", "email", "firstName", "fromEmail", "fromName", "html", "language", "lastName", "listId", "name", "replyTo", "sendNow", "subject", "text"],
  meta: ["caption", "igAccountId", "imageUrl", "link", "message", "metric", "period", "text"],
  notion: ["archived", "databaseId", "pageId", "parentId", "text", "title"],
  openrouter: ["model", "prompt", "messages", "systemPrompt", "tools", "projectId", "missionId", "ashSubsystem", "agentId", "omegaDepartment", "priority", "capability", "reasoning", "responseFormat", "maxTokens", "temperature", "maxContextMessages", "maxContextChars"],
  sendgrid: ["body", "email", "firstName", "from", "fromName", "html", "lastName", "listIds", "subject", "text", "to"],
  shopify: ["description", "price", "productId", "published", "sku", "status", "title", "type", "vendor"],
  slack: ["blocks", "channel", "iconEmoji", "text", "username"],
  stripe: ["amount", "amountCents", "cancelUrl", "currency", "description", "images", "limit", "name", "productId", "productName", "recurring", "successUrl"],
  teachable: ["courseId", "courseType", "description", "email", "heading", "imageUrl", "name", "price"],
  tiktok: ["caption", "content", "mediaUrl", "text", "videoUrl"],
  twitter: ["query", "scheduledFor", "text", "tweetId"],
  webhook: ["headers", "method", "payload", "queryParams"],
  wordpress: ["categories", "content", "excerpt", "postId", "status", "tags", "title"],
  youtube: ["description", "privacyStatus", "tags", "title", "videoId", "videoUrl"],
  zapier: ["payload"],
};

const CONDITIONAL_REQUIREMENTS: Record<string, Array<{ when: Record<string, unknown>; required?: string[]; positive?: string[] }>> = {
  "shopify:createProduct": [{ when: { status: "active" }, positive: ["price"] }],
};

const REQUIRED_ONE_OF: Record<string, string[][]> = {
  "email:sendEmail": [["body", "html", "text"]],
  "gmail:sendEmail": [["body", "html", "text"]],
  "gmail:createDraft": [["body", "html", "text"]],
  "gohighlevel:createContact": [["email", "phone"]],
  "linkedin:createPost": [["text", "content"]],
  "linkedin:shareContent": [["text", "content"]],
  "meta:publishPost": [["message", "text", "link"]],
  "notion:createPage": [["parentId", "databaseId"]],
  "openrouter:generateText": [["prompt", "messages"]],
  "sendgrid:sendEmail": [["body", "html", "text"]],
  "stripe:createPrice": [["productId", "productName"]],
  "tiktok:createPost": [["videoUrl", "mediaUrl"]],
};

const REQUIRED_INPUTS: Record<string, string[]> = {
  "airtable:createRecord": [],
  "airtable:updateRecord": ["recordId"],
  "airtable:deleteRecord": ["recordId"],
  "beehiiv:createSubscriber": ["email"],
  "beehiiv:createPost": [],
  "beehiiv:sendPost": ["postId"],
  "beehiiv:getPostStats": ["postId"],
  "clickfunnels:getFunnel": ["funnelId"],
  "clickfunnels:createContact": ["email"],
  "clickfunnels:createPage": ["funnelId"],
  "clickfunnels:getContactTags": ["contactId"],
  "cloudflare:getDNS": [],
  "cloudflare:purgeCache": [],
  "cloudflare:createWorker": [],
  "convertkit:addSubscriber": ["email"],
  "convertkit:tagSubscriber": ["email", "tagId"],
  "convertkit:addSubscriberToSequence": ["email"],
  "email:sendEmail": ["to", "subject"],
  "email:sendWelcome": ["email"],
  "email:sendTemplate": ["to", "name"],
  "gmail:sendEmail": ["to", "subject"],
  "gmail:searchEmails": ["query"],
  "gmail:createDraft": ["to", "subject"],
  "gohighlevel:createContact": [],
  "gohighlevel:updateContact": ["contactId"],
  "google_sheets:readSheet": [],
  "google_sheets:appendRow": ["values"],
  "google_sheets:updateCell": ["range", "value"],
  "google_sheets:createSheet": [],
  "google_sheets:getSheetInfo": [],
  "linkedin:createPost": [],
  "mailchimp:addSubscriber": ["email"],
  "mailchimp:createList": [],
  "mailchimp:sendCampaign": [],
  "meta:publishPost": [],
  "meta:publishInstagramPost": ["imageUrl"],
  "notion:createPage": [],
  "notion:appendBlock": ["pageId"],
  "notion:queryDatabase": ["databaseId"],
  "notion:createDatabase": ["parentId", "title"],
  "notion:updatePage": ["pageId"],
  "openrouter:generateText": [],
  "sendgrid:sendEmail": ["to", "subject"],
  "sendgrid:addContact": ["email"],
  "shopify:createProduct": [],
  "shopify:updateProduct": ["productId"],
  "shopify:syncInventory": ["productId"],
  "slack:postMessage": ["text"],
  "slack:postRichMessage": ["blocks"],
  "teachable:createCourse": [],
  "teachable:getCourse": ["courseId"],
  "teachable:listStudents": ["courseId"],
  "teachable:listCoupons": ["courseId"],
  "teachable:enrollStudent": ["courseId", "email"],
  "teachable:getCourseRevenue": ["courseId"],
  "tiktok:createPost": [],
  "twitter:postTweet": ["text"],
  "twitter:schedulePost": ["text", "scheduledFor"],
  "twitter:searchTweets": ["query"],
  "twitter:getMetrics": ["tweetId"],
  "wordpress:createPost": [],
  "wordpress:updatePost": ["postId"],
  "wordpress:createPage": [],
  "youtube:updateVideoMetadata": ["videoId"],
  "youtube:uploadVideo": ["videoUrl"],
};

const CONNECTOR_FIELD_OVERRIDES: Record<string, Record<string, ContractField>> = {
  beehiiv: { contentJson: str(100_000) },
  twitter: { text: str(280) },
  wordpress: { categories: arr("number"), tags: arr("number") },
};

function propertiesFor(connectorId: string): Record<string, ContractField> {
  const overrides = CONNECTOR_FIELD_OVERRIDES[connectorId] ?? {};
  return Object.fromEntries((CONNECTOR_INPUT_KEYS[connectorId] ?? []).map((key) => [key, overrides[key] ?? fieldForKey(key)]));
}

const PUBLISH_AUTHORITY_OPERATIONS = new Set([
  "beehiiv:createPost",
  "cloudflare:createWorker",
  "cloudflare:deploySite",
  "linkedin:createPost",
  "linkedin:shareContent",
  "shopify:createCollection",
  "shopify:createProduct",
  "shopify:updateProduct",
  "tiktok:createPost",
  "twitter:postTweet",
  "twitter:schedulePost",
  "wordpress:createPage",
  "wordpress:createPost",
  "wordpress:updatePage",
  "wordpress:updatePost",
  "youtube:updateVideoMetadata",
  "youtube:uploadVideo",
]);

function inferAuthority(connectorId: string, action: string, support: ActionSupport, kind: OperationKind): ProviderOperationContract["authority"] {
  if (support !== "automated") return "unsupported";
  if (kind === "read") return "read";
  if (PUBLISH_AUTHORITY_OPERATIONS.has(`${connectorId}:${action}`)) return "publish";
  const lower = action.toLowerCase();
  if (lower.includes("delete") || lower.includes("remove")) return "delete";
  if ((connectorId === "meta" && action === "createAd") || lower.includes("spend")) return "spend";
  if (["email", "sendgrid", "gmail"].includes(connectorId) || ["sendcampaign", "sendpost", "sendemail", "sendtemplate", "sendwelcome"].includes(lower)) return "email_customers";
  if (connectorId === "openrouter") return "build";
  if (/publish|tweet|share|upload|deploy|createpost|createpage/.test(lower)) return "publish";
  return "connect_service";
}

function inferOperationKind(action: string): OperationKind {
  if (/^(get|list|read|search)/i.test(action) || /analytics|insights|metrics|stats|balance|payments|subscriptions|profile|channelinfo/i.test(action)) return "read";
  if (/^(delete|purge|deploy|trigger|send|publish|upload|share)/i.test(action)) return "execute";
  return "write";
}

function inferCost(connectorId: string, action: string, kind: OperationKind): ProviderOperationContract["costProfile"] {
  if (kind === "read") return { model: "none", amountKnownBeforeExecution: true, note: "Read-only provider call; no platform-side unit cost is charged." };
  if (connectorId === "stripe" || /payment|checkout|price/i.test(action)) {
    return { model: "financial_transaction", amountKnownBeforeExecution: false, note: "Can affect payment flow or ledgered money movement; provider fees are established only by provider receipts." };
  }
  if (connectorId === "openrouter" || connectorId === "meta" || /ad|video|upload/i.test(action)) {
    return { model: "potential_owner_spend", amountKnownBeforeExecution: false, note: "Provider-metered usage or owner spend may result; exact cost requires provider billing evidence and applicable owner approval." };
  }
  return { model: "provider_usage", amountKnownBeforeExecution: false, note: "Uses a provider account or quota; no dollar amount is estimated without a provider receipt." };
}

function rateFor(kind: OperationKind, connectorId: string): ProviderOperationContract["rateLimit"] {
  const limit = kind === "read" ? 120 : connectorId === "openrouter" ? 20 : 30;
  return { source: "platform_guardrail", limit, windowMs: 60_000, retryWriteActions: false };
}

function contractFor(meta: ConnectorMeta, action: string): ProviderOperationContract {
  const operationKind = inferOperationKind(action);
  const support = meta.actionMeta[action] ?? "automated";
  const required = REQUIRED_INPUTS[`${meta.id}:${action}`] ?? [];
  const properties = propertiesFor(meta.id);
  return {
    operationId: `${meta.id}.${action}`,
    version: PROVIDER_CONTRACT_VERSION,
    connectorId: meta.id,
    providerName: meta.displayName,
    category: meta.category,
    action,
    support,
    operationKind,
    authority: inferAuthority(meta.id, action, support, operationKind),
    input: { additionalProperties: ["webhook", "zapier"].includes(meta.id) && action.toLowerCase().includes("trigger"), properties, required, requiredOneOf: REQUIRED_ONE_OF[`${meta.id}:${action}`] ?? [], conditionalRequirements: CONDITIONAL_REQUIREMENTS[`${meta.id}:${action}`] ?? [] },
    output: { type: "execution_result", requiresDataOnSuccess: true, maxBytes: 100_000, secretsForbidden: true },
    costProfile: inferCost(meta.id, action, operationKind),
    rateLimit: rateFor(operationKind, meta.id),
    evidence: { recordsScope: true, recordsContractVersion: true, storesParameterValues: false, storesCredentialValues: false },
  };
}

let cached: ProviderOperationContract[] | null = null;

export function listProviderOperationContracts(): ProviderOperationContract[] {
  if (!cached) {
    cached = listConnectors().flatMap((meta) => meta.actions.map((action) => contractFor(meta, action)));
  }
  return cached;
}

export function getProviderOperationContract(connectorId: string, action: string): ProviderOperationContract | null {
  return listProviderOperationContracts().find((contract) => contract.connectorId === connectorId && contract.action === action) ?? null;
}

function jsonSafe(value: unknown, depth = 0): boolean {
  if (value == null || ["string", "number", "boolean"].includes(typeof value)) return depth < 32 && (typeof value !== "number" || Number.isFinite(value));
  if (Array.isArray(value)) return depth < 32 && value.every((item) => jsonSafe(item, depth + 1));
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined);
    return depth < 32 && entries.every(([key, item]) => key.length <= 200 && jsonSafe(item, depth + 1));
  }
  return false;
}

function validateField(key: string, value: unknown, rule: ContractField): string | null {
  if (value == null) return `${key} is required`;
  switch (rule.type) {
    case "string":
      return typeof value === "string" && value.length <= (rule.maxLength ?? 4000) ? null : `${key} must be a string up to ${rule.maxLength ?? 4000} characters`;
    case "url":
      if (typeof value !== "string" || value.length > (rule.maxLength ?? 2000)) return `${key} must be a URL string`;
      try { const parsed = new URL(value); return ["http:", "https:"].includes(parsed.protocol) ? null : `${key} must be http or https`; } catch { return `${key} must be a valid URL`; }
    case "email":
      return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= (rule.maxLength ?? 320) ? null : `${key} must be a valid email address`;
    case "currency":
      return typeof value === "string" && /^[A-Za-z]{3}$/.test(value) ? null : `${key} must be a three-letter currency code`;
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? null : `${key} must be a finite number`;
    case "integer":
      return typeof value === "number" && Number.isInteger(value) ? null : `${key} must be an integer`;
    case "boolean":
      return typeof value === "boolean" ? null : `${key} must be a boolean`;
    case "array":
      if (!Array.isArray(value) || value.length > 200) return `${key} must be an array of at most 200 items`;
      if (!rule.itemType) return jsonSafe(value) ? null : `${key} must contain JSON-safe values`;
      return value.every((item) => rule.itemType === "object" ? jsonSafe(item) : typeof item === rule.itemType) ? null : `${key} has an item with the wrong type`;
    case "object":
      return typeof value === "object" && !Array.isArray(value) && jsonSafe(value) ? null : `${key} must be a JSON-safe object`;
    case "json":
      return jsonSafe(value) ? null : `${key} must be JSON-safe`;
  }
}

export function validateOperationInput(contract: ProviderOperationContract, params: Record<string, unknown>): { ok: true; params: Record<string, unknown> } | { ok: false; error: string } {
  if (typeof params !== "object" || params === null || Array.isArray(params) || !jsonSafe(params)) {
    return { ok: false, error: "Operation params must be a JSON-safe object" };
  }
  if (JSON.stringify(params).length > 100_000) {
    return { ok: false, error: "Operation params exceed the 100,000 character contract limit" };
  }
  const errors: string[] = [];
  const allowed = contract.input.properties;
  for (const key of Object.keys(params)) if (!contract.input.additionalProperties && !Object.hasOwn(allowed, key)) errors.push(`${key} is not declared by ${contract.operationId}`);
  for (const key of contract.input.required) {
    if (!Object.hasOwn(params, key) || params[key] == null || params[key] === "") errors.push(`${key} is required`);
  }
  for (const group of contract.input.requiredOneOf) {
    const present = (key: string) => {
      if (!Object.hasOwn(params, key) || params[key] == null || params[key] === "") return false;
      return !(Array.isArray(params[key]) && params[key].length === 0);
    };
    if (!group.some(present)) {
      errors.push(`one of ${group.join(" or ")} is required`);
    }
  }
  for (const rule of contract.input.conditionalRequirements) {
    if (!Object.entries(rule.when).every(([key, value]) => params[key] === value)) continue;
    for (const key of rule.required ?? []) {
      if (!Object.hasOwn(params, key) || params[key] == null || params[key] === "") errors.push(`${key} is required when ${JSON.stringify(rule.when)}`);
    }
    for (const key of rule.positive ?? []) {
      if (typeof params[key] !== "number" || !Number.isFinite(params[key]) || params[key] <= 0) errors.push(`${key} must be a positive number when ${JSON.stringify(rule.when)}`);
    }
  }
  for (const [key, value] of Object.entries(params).filter(([, value]) => value !== undefined)) {
    const rule = allowed[key];
    if (!rule || value == null) continue;
    const error = validateField(key, value, rule);
    if (error) errors.push(error);
  }
  if (errors.length) return { ok: false, error: `Invalid ${contract.operationId} input: ${errors.slice(0, 5).join("; ")}` };
  return { ok: true, params: Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined)) };
}

const SECRET_KEY = /secret|token|password|api[_-]?key|authorization|credential/i;

export function validateOperationOutput(result: unknown): { ok: true } | { ok: false; error: string } {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return { ok: false, error: "Provider returned a malformed result envelope" };
  const row = result as { ok?: unknown; data?: unknown; error?: unknown };
  if (typeof row.ok !== "boolean") return { ok: false, error: "Provider result is missing a boolean ok status" };
  if (row.error !== undefined && typeof row.error !== "string") return { ok: false, error: "Provider error must be a string" };
  if (row.ok && row.data == null) return { ok: false, error: "Successful provider result is ambiguous because it returned no data" };
  if (!jsonSafe(row.data)) return { ok: false, error: "Provider result data is not JSON-safe" };
  const serialized = JSON.stringify(row.data ?? null);
  if (serialized.length > 100_000) return { ok: false, error: "Provider result data exceeds the contract size limit" };
  const scan = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(scan);
    if (typeof value === "object" && value !== null) return Object.entries(value as Record<string, unknown>).some(([key, item]) => SECRET_KEY.test(key) || scan(item));
    return false;
  };
  if (scan(row.data)) return { ok: false, error: "Provider result appears to expose credential material" };
  return { ok: true };
}

export function contractDirectory() {
  const contracts = listProviderOperationContracts();
  const providers = listConnectors().map((meta) => ({
    id: meta.id,
    name: meta.displayName,
    category: meta.category,
    authType: meta.authType,
    available: meta.available,
    stubOnly: meta.stubOnly === true,
    requiredCredentials: meta.requiredCredentials,
    operations: contracts.filter((contract) => contract.connectorId === meta.id),
  }));
  return {
    version: PROVIDER_CONTRACT_VERSION,
    providerCount: providers.length,
    operationCount: contracts.length,
    providers,
  };
}
