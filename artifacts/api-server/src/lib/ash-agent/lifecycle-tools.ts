// Governed ASH capability groups for account-wide execution. These are bounded
// domain operation groups, not a generic privileged API proxy.
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, businessProjects, businessesTable, businessConnectionsTable, canonicalAssets, commerceProducts, commerceServices, pendingApprovalsTable, revenueStreams, usersTable } from "@workspace/db";
import { resolveBusinessContext } from "../business-context";
import { userOwnsBusiness } from "../tenant-access";
import {
  FACTORY_PRODUCT_TYPES,
  createCanonicalFactoryBuild,
  createCanonicalFactoryRevision,
  deployCanonicalFactoryBuild,
  executeCanonicalFactoryBuild,
  getCanonicalFactoryBuildDetail,
  listCanonicalFactoryBuilds,
  performCanonicalFactoryMaintenance,
  rollbackCanonicalFactoryDeployment,
  stopCanonicalFactoryDeployment,
} from "../architectural-consolidation";
import { advanceProjectPhase, archiveProject, createProject, listProjects } from "../unified-workspace/project-lifecycle-engine";
import {
  createEngineeringWorkspace,
  executeEngineeringOperation,
  getEngineeringWorkspaceDetail,
  listEngineeringWorkspaces,
  type EngineeringOperationType,
} from "../software-engineering";
import { publishBusinessEvent } from "../business-intelligence";
import { getMission, ownerMissionAction } from "../ash-missions";
import {
  COMMERCE_EVENT_TYPES,
  COMMERCE_FULFILLMENT_STATUSES,
  COMMERCE_ITEM_TYPES,
  cancelCommerceCheckout,
  completeCheckoutSession,
  createCommerceVariant,
  createCheckoutSession,
  createCommerceReturn,
  createCommerceSupplier,
  syncCommerceSupplier,
  recordCommerceUsage,
  activateCommerceLicense,
  deliverCommerceDigital,
  ingestCommerceEvent,
  getCommerceCustomerAccess,
  getCommerceInventory,
  getCommerceOrderDetail,
  updateCommerceProductStatus,
} from "../commerce-lifecycle";
import {
  authorizeAcquisitionBudget,
  completeAcquisitionMediaJob,
  createAcquisitionMediaJob,
  publishAcquisitionPost,
  reconcileAcquisitionAction,
  revokeAcquisitionBudgetAuthorization,
  createAcquisitionCampaign,
  createAcquisitionCreative,
  evaluateAcquisitionCampaign,
  executeAcquisitionTest,
  getAcquisitionCampaignDetail,
  importAcquisitionResults,
  pauseAcquisitionCampaign,
  prepareAcquisitionCampaign,
  scheduleAcquisitionPost,
} from "../acquisition-lifecycle";
import {
  advanceOperationsDeal,
  updateOperationsConsent,
  createOperationsServicePlan,
  transitionOperationsSupportTicket,
  transitionOperationsTask,
  createOperationsContract,
  createOperationsCustomer,
  createOperationsDeal,
  createOperationsInvoice,
  createOperationsSupportTicket,
  createOperationsTask,
  createOperationsWorkflow,
  getOperationsWorkflowDetail,
  transitionOperationsContract,
  transitionOperationsInvoice,
} from "../operations-lifecycle";
import {
  activateLearningPackageVersion,
  compileLearningPackage,
  createLearningDecision,
  rollbackLearningPackage,
  createLearningPackageVersion,
  evaluateLearningPackageVersion,
  executeLearningPackage,
  getLearningPackageDetail,
  createLearningResearchCycle,
  listLearningResearchCycles,
  runDueLearningResearchCycles,
} from "../learning-lifecycle";
import {
  createEconomyWallet,
  createEconomyReservation,
  createGrowthExperiment,
  evaluateGrowthExperiment,
  allocateGrowthExperiment,
  settleEconomyReservation,
  releaseEconomyReservation,
  reverseEconomyReservation,
  reconcileEconomy,
  recordEconomyLedgerEntry,
  recordEconomyMeasureEvent,
  getEconomyOverview,
  getEconomyProfitability,
  getCostSustainability,
  getEconomyPortfolio,
} from "../economy-lifecycle";
import {
  DEVICE_CONTROL_ACTIONS,
  cancelDeviceControlJob,
  createDeviceControlJob,
  emergencyStopDeviceControl,
  getDeviceControlCapabilities,
  getDeviceControlJob,
  getDeviceControlMetadata,
  getDeviceControlPermissions,
  getDeviceControlStatus,
  listDeviceControlApprovals,
  listDeviceControlJobs,
  listDeviceControlSessions,
  resumeDeviceControl,
  revokeDeviceControlAgent,
  routeDeviceExecution,
} from "../device-control";
import { runBrowserAgent } from "../browser/agent";
import { browserIntelligenceMetadata, runBrowserIntelligenceWorkflow } from "../browser-intelligence";
import { logEvent } from "../log-event";
import type { ToolActionKind } from "../ash-control/policy";

export type LifecycleToolSpec = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  kind: "server";
  actionKind?: (args: Record<string, unknown>) => ToolActionKind;
  run: (userId: number, args: Record<string, unknown>) => Promise<unknown>;
};

const obj = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({ type: "object", properties, required, additionalProperties: false });
const str = (description: string): Record<string, unknown> => ({ type: "string", description });
const int = (description: string): Record<string, unknown> => ({ type: "integer", description });
const json = z.record(z.string(), z.unknown());
const currency = z.string().trim().regex(/^[A-Za-z]{3}$/);
const id = z.string().trim().min(1).max(240);
const key = z.string().trim().min(4).max(200);
const biz = z.number().int().positive();
const cents = z.number().int().positive().max(1_000_000_000);
const date = z.coerce.date();

function zerror(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ");
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
function fingerprint(value: unknown): string {
  return createHash("sha256").update(stable(value)).digest("hex");
}

type OperationDef = { schema: z.ZodTypeAny; run: (userId: number, input: any) => Promise<unknown>; keyFields?: string[]; randomKeyFields?: string[]; timeoutMs?: number };

async function withTimeout<T>(work: Promise<T>, timeoutMs: number, operation: string): Promise<T | { error: string; status: string }> {
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<{ error: string; status: string }>((resolve) => {
    timer = setTimeout(() => resolve({ status: "timeout_uncertain", error: `${operation} did not finish within ${Math.round(timeoutMs / 1000)} seconds; inspect the domain record before retrying; supply an explicit idempotency key for retriable operations.` }), timeoutMs);
  });
  const result = await Promise.race([work, timeout]);
  if (timer) clearTimeout(timer);
  return result;
}

async function executeOperation(userId: number, args: Record<string, unknown>, defs: Record<string, OperationDef>): Promise<unknown> {
  const operation = String(args.operation ?? "");
  const input = args.input && typeof args.input === "object" && !Array.isArray(args.input) ? { ...(args.input as Record<string, unknown>) } : {};
  const contextBusinessId = Number.isInteger(args.businessId) ? Number(args.businessId) : null;
  const reject = async (message: string): Promise<{ error: string; actionAttempted: false }> => {
    await logEvent({ userId, businessId: contextBusinessId, category: "automation", severity: "warning", component: "ash-capability", action: operation || "missing_operation", message, metadata: { status: "rejected", keyFingerprint: fingerprint({ userId, operation, input }).slice(0, 12) } });
    return { error: message, actionAttempted: false };
  };
  const def = defs[operation];
  if (!def) return reject(`Unsupported operation ${operation || "(missing)"}`);
  const operationShape = (def.schema as unknown as { shape?: Record<string, unknown> }).shape;
  if (contextBusinessId != null && operationShape && "businessId" in operationShape) {
    if (input.businessId != null && Number(input.businessId) !== contextBusinessId) return reject("input.businessId conflicts with the verified business context");
    if (input.businessId == null) input.businessId = contextBusinessId;
  }
  const seed = fingerprint({ userId, operation, input }).slice(0, 12);
  for (const field of def.keyFields ?? []) if (!input[field]) input[field] = `ash-${operation}-${seed}`.slice(0, 200);
  for (const field of def.randomKeyFields ?? []) if (!input[field]) input[field] = `ash-${operation}-${randomUUID()}`;
  const shape = operationShape;
  if (shape) {
    const unknownKeys = Object.keys(input).filter((field) => !(field in shape));
    if (unknownKeys.length) return reject(`Invalid ${operation} input: unknown field${unknownKeys.length === 1 ? "" : "s"} ${unknownKeys.join(", ")}`);
  }
  const parsed = def.schema.safeParse(input);
  if (!parsed.success) return reject(`Invalid ${operation} input: ${zerror(parsed.error)}`);
  try {
    const result = await withTimeout(Promise.resolve().then(() => def.run(userId, parsed.data)), def.timeoutMs ?? 45_000, operation);
    await logEvent({
      userId,
      businessId: typeof parsed.data === "object" && parsed.data && Number.isInteger((parsed.data as Record<string, unknown>).businessId) ? Number((parsed.data as Record<string, unknown>).businessId) : contextBusinessId,
      category: "automation",
      severity: result && typeof result === "object" && "error" in result ? "warning" : "info",
      component: "ash-capability",
      action: operation,
      message: `ASH capability ${operation} ${result && typeof result === "object" && "error" in result ? "returned an error" : "completed"}`,
      metadata: { status: result && typeof result === "object" && "status" in result ? (result as Record<string, unknown>).status : "completed", keyFingerprint: seed },
    });
    return result;
  } catch (error) {
    await logEvent({ userId, businessId: contextBusinessId, category: "automation", severity: "error", component: "ash-capability", action: operation, message: `ASH capability ${operation} threw an exception`, metadata: { keyFingerprint: seed } });
    return { error: `${operation} failed` };
  }
}

async function owned(userId: number, businessId: number): Promise<boolean> {
  return (await resolveBusinessContext({ userId, businessId })) != null;
}

async function createProjectForAsh(userId: number, input: { businessId: number; projectName: string; projectType: "website" | "crm" | "automation" | "dashboard" | "saas" | "custom"; description?: string; idempotencyKey: string }) {
  if (!(await owned(userId, input.businessId))) return { error: "Business not found" };
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"ash-project"}), hashtext(${`${userId}:${input.businessId}:${input.idempotencyKey}`}))`);
    const existing = await tx.select().from(businessProjects).where(and(eq(businessProjects.userId, userId), eq(businessProjects.businessId, input.businessId), eq(businessProjects.projectName, input.projectName))).limit(1);
    const duplicate = existing.find((row) => row.status !== "archived" && (row.metadata as Record<string, unknown> | null)?.ashIdempotencyKey === input.idempotencyKey);
    if (duplicate) return { duplicate: true, project: duplicate };
    // createProject owns its internal writes; the advisory lock above serializes
    // identical ASH requests so retries cannot create duplicate projects.
    const project = await createProject({ userId, businessId: input.businessId, projectName: input.projectName, projectType: input.projectType, description: input.description, metadata: { ashIdempotencyKey: input.idempotencyKey, createdBy: "ash" } });
    return { project };
  });
}

async function createProductForAsh(userId: number, input: { businessId: number; title: string; productType: string; basePrice?: number; currency: string; description?: string; sku?: string; isDigital: boolean; inventoryPolicy: "unlimited" | "tracked" | "deny_on_out"; inventoryQty?: number; status: "draft" | "active"; idempotencyKey: string }) {
  if (!(await userOwnsBusiness(userId, input.businessId))) return { error: "Business not found" };
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"ash-commerce-product"}), hashtext(${`${userId}:${input.businessId}:${input.idempotencyKey}`}))`);
    const rows = await tx.select().from(commerceProducts).where(and(eq(commerceProducts.userId, userId), eq(commerceProducts.businessId, input.businessId), eq(commerceProducts.title, input.title))).limit(5);
    const duplicate = rows.find((row) => (row.metadata as Record<string, unknown> | null)?.ashIdempotencyKey === input.idempotencyKey);
    if (duplicate) return { duplicate: true, product: duplicate };
    const [product] = await tx.insert(commerceProducts).values({
      productId: `prod-${randomUUID()}`, userId, businessId: input.businessId, title: input.title, description: input.description,
      productType: input.productType, sku: input.sku, basePrice: input.basePrice, currency: input.currency, isDigital: input.isDigital,
      inventoryPolicy: input.inventoryPolicy, inventoryQty: input.inventoryQty, status: input.status,
      metadata: { ashIdempotencyKey: input.idempotencyKey, createdBy: "ash" },
    }).returning();
    return { product };
  });
}

async function createServiceForAsh(userId: number, input: { businessId: number; title: string; serviceType: string; deliveryMode: "remote" | "onsite" | "hybrid" | "async"; basePrice?: number; pricingModel: string; currency: string; description?: string; idempotencyKey: string }) {
  if (!(await userOwnsBusiness(userId, input.businessId))) return { error: "Business not found" };
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"ash-commerce-service"}), hashtext(${`${userId}:${input.businessId}:${input.idempotencyKey}`}))`);
    const rows = await tx.select().from(commerceServices).where(and(eq(commerceServices.userId, userId), eq(commerceServices.businessId, input.businessId), eq(commerceServices.title, input.title))).limit(5);
    const duplicate = rows.find((row) => (row.metadata as Record<string, unknown> | null)?.ashIdempotencyKey === input.idempotencyKey);
    if (duplicate) return { duplicate: true, service: duplicate };
    const [service] = await tx.insert(commerceServices).values({
      serviceId: `svc-${randomUUID()}`, userId, businessId: input.businessId, title: input.title, description: input.description,
      serviceType: input.serviceType, deliveryMode: input.deliveryMode, basePrice: input.basePrice, pricingModel: input.pricingModel,
      currency: input.currency, metadata: { ashIdempotencyKey: input.idempotencyKey, createdBy: "ash" },
    }).returning();
    return { service };
  });
}

const softwareFactoryOperations: Record<string, OperationDef> = {
  create_project: {
    schema: z.object({ businessId: biz, projectName: z.string().trim().min(2).max(160), projectType: z.enum(["website", "crm", "automation", "dashboard", "saas", "custom"]).default("custom"), description: z.string().trim().max(2000).optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"],
    run: createProjectForAsh,
  },
  list_projects: { schema: z.object({ businessId: biz.optional() }), run: (userId, input) => listProjects(userId, input.businessId) },
  advance_project_phase: {
    schema: z.object({ projectId: z.number().int().positive(), phase: z.enum(["planning", "building", "testing", "launched"]) }),
    run: async (userId, input) => (await advanceProjectPhase(input.projectId, userId, input.phase)) ? { updated: true, projectId: input.projectId, phase: input.phase } : { error: "Project not found" },
  },
  archive_project: {
    schema: z.object({ projectId: z.number().int().positive() }),
    run: async (userId, input) => (await archiveProject(input.projectId, userId)) ? { archived: true, projectId: input.projectId } : { error: "Project not found" },
  },
  list_builds: { schema: z.object({ projectId: z.number().int().positive().optional(), businessId: biz.optional() }), run: (userId, input) => listCanonicalFactoryBuilds(userId, input) },
  get_build: { schema: z.object({ buildId: z.number().int().positive() }), run: async (userId, input) => (await getCanonicalFactoryBuildDetail(userId, input.buildId)) ?? { error: "Build not found" } },
  create_build: {
    schema: z.object({ projectId: z.number().int().positive(), productType: z.enum(FACTORY_PRODUCT_TYPES), name: z.string().trim().min(2).max(120), objective: z.string().trim().min(10).max(4000), requirements: json.default({}) }),
    run: (userId, input) => createCanonicalFactoryBuild({ userId, ...input }),
  },
  run_build: { schema: z.object({ buildId: z.number().int().positive() }), timeoutMs: 50_000, run: async (userId, input) => (await executeCanonicalFactoryBuild(userId, input.buildId)) ?? { error: "Build not found" } },
  create_revision: {
    schema: z.object({ buildId: z.number().int().positive(), businessId: biz.optional(), objective: z.string().trim().min(10).max(4000).optional(), requirements: json.optional(), changeSummary: z.string().trim().max(500).optional() }),
    run: async (userId, input) => {
      const detail = await getCanonicalFactoryBuildDetail(userId, input.buildId);
      if (!detail) return { error: "Build not found" };
      if (input.businessId != null && detail.build.businessId !== input.businessId) return { error: "Build does not belong to the verified business context" };
      const { buildId, businessId: _businessId, ...rest } = input;
      return (await createCanonicalFactoryRevision({ userId, buildId, ...rest })) ?? { error: "Build not found" };
    },
  },
  deploy_build: { schema: z.object({ buildId: z.number().int().positive(), adapter: z.enum(["local_process", "sandbox_host"]) }), timeoutMs: 50_000, run: async (userId, input) => (await deployCanonicalFactoryBuild(userId, input.buildId, input.adapter)) ?? { error: "Build not found" } },
  maintain_build: { schema: z.object({ buildId: z.number().int().positive(), action: z.enum(["health_check", "restart"]) }), run: async (userId, input) => (await performCanonicalFactoryMaintenance(userId, input.buildId, input.action)) ?? { error: "Build not found" } },
  rollback_deployment: { schema: z.object({ deploymentId: z.number().int().positive(), toVersion: z.string().trim().regex(/^\d+\.\d+\.\d+$/) }), timeoutMs: 50_000, run: async (userId, input) => (await rollbackCanonicalFactoryDeployment(userId, input.deploymentId, input.toVersion)) ?? { error: "Deployment not found" } },
  stop_deployment: { schema: z.object({ deploymentId: z.number().int().positive() }), run: async (userId, input) => (await stopCanonicalFactoryDeployment(userId, input.deploymentId)) ?? { error: "Deployment not found" } },
};

const commerceOperations: Record<string, OperationDef> = {
  create_product: {
    schema: z.object({ businessId: biz, title: z.string().trim().min(2).max(240), productType: z.string().trim().min(2).max(80), basePrice: z.number().positive().max(100000000).optional(), currency: currency.default("USD"), description: z.string().trim().max(4000).optional(), sku: z.string().trim().max(160).optional(), isDigital: z.boolean().default(false), inventoryPolicy: z.enum(["unlimited", "tracked", "deny_on_out"]).default("unlimited"), inventoryQty: z.number().int().min(0).optional(), status: z.enum(["draft", "active"]).default("draft"), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: createProductForAsh,
  },
  create_service: {
    schema: z.object({ businessId: biz, title: z.string().trim().min(2).max(240), serviceType: z.string().trim().min(2).max(80), deliveryMode: z.enum(["remote", "onsite", "hybrid", "async"]).default("remote"), basePrice: z.number().positive().max(100000000).optional(), pricingModel: z.string().trim().min(2).max(80).default("fixed"), currency: currency.default("USD"), description: z.string().trim().max(4000).optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: createServiceForAsh,
  },
  list_products: {
    schema: z.object({ businessId: biz }),
    run: async (userId, input) => {
      if (!(await userOwnsBusiness(userId, input.businessId))) return { error: "Business not found" };
      return db.select().from(commerceProducts).where(and(eq(commerceProducts.userId, userId), eq(commerceProducts.businessId, input.businessId))).orderBy(desc(commerceProducts.createdAt)).limit(100);
    },
  },
  list_services: {
    schema: z.object({ businessId: biz }),
    run: async (userId, input) => {
      if (!(await userOwnsBusiness(userId, input.businessId))) return { error: "Business not found" };
      return db.select().from(commerceServices).where(and(eq(commerceServices.userId, userId), eq(commerceServices.businessId, input.businessId))).orderBy(desc(commerceServices.createdAt)).limit(100);
    },
  },
  update_product_status: {
    schema: z.object({ productId: id, businessId: biz, status: z.enum(["draft", "active", "paused", "archived", "out_of_stock"]) }),
    run: (userId, input) => updateCommerceProductStatus(userId, input.productId, { businessId: input.businessId, status: input.status }),
  },
  create_variant: {
    schema: z.object({ businessId: biz, productId: id, title: z.string().trim().min(1).max(240), sku: z.string().trim().max(160).optional(), price: z.number().positive().max(100000000), currency: currency.optional(), attributes: json.default({}), inventoryQty: z.number().int().min(0).optional() }),
    run: (userId, input) => createCommerceVariant(userId, input),
  },
  create_checkout: {
    schema: z.object({ businessId: biz, customerId: id, offerId: id.optional(), idempotencyKey: key, currency, items: z.array(z.object({ lineId: z.string().trim().max(80).optional(), productId: id, variantId: id.nullish(), itemType: z.enum(COMMERCE_ITEM_TYPES), quantity: z.number().int().positive().max(10000), billingInterval: z.enum(["monthly", "quarterly", "annually"]).optional(), seats: z.number().int().positive().max(1000).optional() })).min(1).max(50), attribution: json.default({}), expiresAt: date.optional() }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createCheckoutSession(userId, input),
  },
  complete_checkout: {
    schema: z.object({ checkoutId: id, paymentKey: key, feeCents: z.number().int().min(0).max(1000000000).optional(), occurredAt: date.optional() }),
    keyFields: ["paymentKey"], run: (userId, input) => completeCheckoutSession(userId, input.checkoutId, { paymentKey: input.paymentKey, feeCents: input.feeCents, occurredAt: input.occurredAt }),
  },
  cancel_checkout: { schema: z.object({ checkoutId: id }), run: (userId, input) => cancelCommerceCheckout(userId, input.checkoutId) },
  record_usage: {
    schema: z.object({ businessId: biz, customerId: id, subscriptionContractId: id.optional(), entitlementId: id.optional(), idempotencyKey: key, metric: z.string().trim().min(1).max(120), quantity: z.number().int().positive().max(1000000000), unitAmountCents: z.number().int().min(0).max(1000000000), currency, occurredAt: date.optional() }),
    randomKeyFields: ["idempotencyKey"], run: (userId, input) => recordCommerceUsage(userId, input),
  },
  create_return: {
    schema: z.object({ businessId: biz, orderId: id, lineId: z.string().trim().min(1).max(80), idempotencyKey: key, quantity: z.number().int().positive().max(10000), amountCents: z.number().int().min(0).max(1000000000).optional(), restock: z.boolean().optional(), revokeAccess: z.boolean().optional(), occurredAt: date.optional() }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createCommerceReturn(userId, input),
  },
  create_supplier: {
    schema: z.object({ businessId: biz, name: z.string().trim().min(2).max(200), stockItems: z.array(z.object({ supplierSku: z.string().trim().min(1).max(160), productId: id, variantId: id.nullish(), quantity: z.number().int().min(0), costCents: z.number().int().min(0).optional(), currency: currency.optional() })).min(1).max(100) }),
    run: (userId, input) => createCommerceSupplier(userId, input),
  },
  sync_supplier: {
    schema: z.object({ supplierId: id, operationKey: key, occurredAt: date.optional(), updates: z.array(z.object({ supplierSku: z.string().trim().min(1).max(160), delta: z.number().int() })).min(1).max(200) }),
    keyFields: ["operationKey"], run: (userId, input) => syncCommerceSupplier(userId, input.supplierId, input),
  },
  ingest_event: {
    schema: z.object({ businessId: biz, eventKey: key, eventType: z.enum(COMMERCE_EVENT_TYPES), occurredAt: date.optional(), orderId: id.optional(), subscriptionContractId: id.optional(), amountCents: z.number().int().min(0).max(1000000000).optional(), feeCents: z.number().int().min(0).max(1000000000).optional(), currency: currency.optional(), outcome: z.enum(["won", "lost"]).optional(), fulfillmentId: id.optional(), fulfillmentStatus: z.enum(COMMERCE_FULFILLMENT_STATUSES).optional(), trackingReference: z.string().trim().max(240).optional(), returnId: id.optional(), reason: z.string().trim().max(500).optional(), revokeAccess: z.boolean().optional() }),
    randomKeyFields: ["eventKey"], run: (userId, input) => ingestCommerceEvent(userId, input),
  },
  activate_license: {
    schema: z.object({ licenseKey: z.string().trim().min(4).max(240), activationKey: key, deviceFingerprint: z.string().trim().min(2).max(500) }),
    keyFields: ["activationKey"], run: (userId, input) => activateCommerceLicense(userId, input),
  },
  deliver_digital: {
    schema: z.object({ deliveryId: id, token: z.string().trim().min(8).max(500), deliveredAt: date.optional() }),
    run: (userId, input) => deliverCommerceDigital(userId, input.deliveryId, input),
  },
  get_order: { schema: z.object({ orderId: id }), run: (userId, input) => getCommerceOrderDetail(userId, input.orderId) },
  get_inventory: { schema: z.object({ businessId: biz }), run: (userId, input) => getCommerceInventory(userId, input.businessId) },
  get_customer_access: { schema: z.object({ businessId: biz, customerId: id }), run: (userId, input) => getCommerceCustomerAccess(userId, input.businessId, input.customerId) },
};

const acquisitionOperations: Record<string, OperationDef> = {
  create_campaign: {
    schema: z.object({ businessId: biz, name: z.string().trim().min(2).max(200), channelType: z.enum(["paid", "organic"]), objective: z.string().trim().min(2).max(500), idempotencyKey: key, currency: currency.optional(), budgetCapCents: cents.optional(), testBudgetCents: cents.optional(), abTestId: z.number().int().positive().optional(), attribution: json.default({}), metadata: json.default({}) }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createAcquisitionCampaign(userId, input),
  },
  create_creative: {
    schema: z.object({ businessId: biz, campaignId: id, mediaJobId: id.optional(), variantKey: z.string().trim().min(1).max(80), name: z.string().trim().min(1).max(200), content: z.string().trim().min(1).max(20000), assetUrl: z.string().trim().max(2000).optional(), metadata: json.default({}) }),
    run: (userId, input) => createAcquisitionCreative(userId, input),
  },
  prepare_campaign: { schema: z.object({ campaignId: id }), run: (userId, input) => prepareAcquisitionCampaign(userId, input.campaignId) },
  authorize_budget: {
    schema: z.object({ campaignId: id, idempotencyKey: key, maxAmountCents: cents, scope: z.enum(["test", "campaign"]).optional(), ownerNote: z.string().trim().max(500).optional() }),
    keyFields: ["idempotencyKey"], run: (userId, input) => authorizeAcquisitionBudget(userId, input.campaignId, { idempotencyKey: input.idempotencyKey, maxAmountCents: input.maxAmountCents, scope: input.scope, ownerNote: input.ownerNote }),
  },
  execute_test: {
    schema: z.object({ campaignId: id, executionKey: key, plannedSpendCents: cents }),
    keyFields: ["executionKey"], run: (userId, input) => executeAcquisitionTest(userId, input.campaignId, { executionKey: input.executionKey, plannedSpendCents: input.plannedSpendCents }),
  },
  pause_campaign: { schema: z.object({ campaignId: id }), run: (userId, input) => pauseAcquisitionCampaign(userId, input.campaignId) },
  import_results: {
    schema: z.object({ businessId: biz, campaignId: id, importKey: key, creativeId: id.optional(), postId: id.optional(), occurredAt: date.optional(), impressions: z.number().int().min(0).max(1000000000).optional(), clicks: z.number().int().min(0).max(1000000000).optional(), conversions: z.number().int().min(0).max(1000000000).optional(), revenueCents: z.number().int().min(0).max(1000000000).optional(), spendCents: z.number().int().min(0).max(1000000000).optional(), currency: currency.optional(), attribution: json.default({}) }),
    keyFields: ["importKey"], run: (userId, input) => importAcquisitionResults(userId, input),
  },
  schedule_post: {
    schema: z.object({ businessId: biz, campaignId: id, creativeId: id.optional(), idempotencyKey: key, platform: z.enum(["twitter", "linkedin", "instagram", "tiktok", "facebook"]), content: z.string().trim().min(1).max(10000).optional(), scheduledAt: date, linkUrl: z.string().url().max(2000).nullable().optional() }),
    keyFields: ["idempotencyKey"], run: (userId, input) => scheduleAcquisitionPost(userId, input),
  },
  create_media_job: {
    schema: z.object({ businessId: biz, campaignId: id.optional(), idempotencyKey: key, mediaType: z.enum(["image", "video", "copy"]), prompt: z.string().trim().min(2).max(8000) }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createAcquisitionMediaJob(userId, input),
  },
  complete_media_job: { schema: z.object({ mediaJobId: id }), timeoutMs: 60_000, run: (userId, input) => completeAcquisitionMediaJob(userId, input.mediaJobId) },
  revoke_budget: { schema: z.object({ authorizationId: id }), run: (userId, input) => revokeAcquisitionBudgetAuthorization(userId, input.authorizationId) },
  publish_post: {
    schema: z.object({ postId: id, platformPostId: z.string().trim().min(1).max(240), publishedUrl: z.string().url().max(2000).optional(), occurredAt: date.optional() }),
    run: (userId, input) => publishAcquisitionPost(userId, input.postId, input),
  },
  reconcile_action: { schema: z.object({ actionId: id }), run: (userId, input) => reconcileAcquisitionAction(userId, input.actionId) },
  get_campaign: { schema: z.object({ campaignId: id }), run: (userId, input) => getAcquisitionCampaignDetail(userId, input.campaignId) },
  evaluate_campaign: { schema: z.object({ campaignId: id, minVisits: z.number().int().min(1).max(1000000).optional() }), run: (userId, input) => evaluateAcquisitionCampaign(userId, input.campaignId, { minVisits: input.minVisits }) },
};

const operationsOperations: Record<string, OperationDef> = {
  create_workflow: {
    schema: z.object({ businessId: biz, objective: z.string().trim().min(8).max(2000), idempotencyKey: key, missionId: z.number().int().positive().optional(), incomePlanId: z.number().int().positive().optional(), metadata: json.default({}) }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createOperationsWorkflow(userId, input),
  },
  get_workflow: { schema: z.object({ workflowId: id }), run: (userId, input) => getOperationsWorkflowDetail(userId, input.workflowId) },
  create_customer: {
    schema: z.object({ businessId: biz, workflowId: id.optional(), email: z.string().trim().email().max(320), name: z.string().trim().min(1).max(240), metadata: json.default({}) }),
    run: (userId, input) => createOperationsCustomer(userId, input),
  },
  update_consent: {
    schema: z.object({ customerId: id, action: z.enum(["grant", "withdraw"]), permissions: z.array(z.enum(["service_delivery", "contracts", "invoices", "support", "operations_updates"])).max(10).optional(), note: z.string().trim().max(1000).optional() }),
    run: (userId, input) => updateOperationsConsent(userId, input.customerId, input),
  },
  create_deal: {
    schema: z.object({ businessId: biz, customerId: id, workflowId: id.optional(), idempotencyKey: key, title: z.string().trim().min(2).max(240), valueCents: cents, currency: currency.optional(), metadata: json.default({}) }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createOperationsDeal(userId, input),
  },
  advance_deal: {
    schema: z.object({ dealId: id, targetStage: z.enum(["lead", "qualified", "proposal", "negotiation", "won", "lost"]) }),
    run: (userId, input) => advanceOperationsDeal(userId, input.dealId, { targetStage: input.targetStage }),
  },
  create_contract: {
    schema: z.object({ businessId: biz, customerId: id, dealId: id.optional(), workflowId: id.optional(), idempotencyKey: key, title: z.string().trim().min(2).max(240), totalCents: cents, currency: currency.optional(), terms: json.default({}) }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createOperationsContract(userId, input),
  },
  transition_contract: {
    schema: z.object({ contractId: id, action: z.enum(["send", "accept", "cancel"]) }),
    run: (userId, input) => transitionOperationsContract(userId, input.contractId, input.action),
  },
  create_invoice: {
    schema: z.object({ businessId: biz, contractId: id, invoiceNumber: z.string().trim().min(1).max(120), amountCents: cents, currency: currency.optional(), dueAt: date, metadata: json.default({}) }),
    run: (userId, input) => createOperationsInvoice(userId, input),
  },
  transition_invoice: {
    schema: z.object({ invoiceId: id, action: z.enum(["send", "void", "record-payment"]), amountCents: cents.optional(), currency: currency.optional(), paymentReference: z.string().trim().min(2).max(240).optional(), occurredAt: date.optional() }),
    run: (userId, input) => transitionOperationsInvoice(userId, input.invoiceId, input.action, input),
  },
  create_task: {
    schema: z.object({ businessId: biz, workflowId: id.optional(), role: z.string().trim().min(1).max(80), title: z.string().trim().min(2).max(240), instructions: z.string().trim().min(2).max(4000), idempotencyKey: key, ownerApprovalRequired: z.boolean().optional(), payload: json.default({}) }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createOperationsTask(userId, input),
  },
  create_service_plan: {
    schema: z.object({ businessId: biz, contractId: id, idempotencyKey: key, deliverable: z.string().trim().min(2).max(1000), cadence: z.enum(["one_time", "weekly", "monthly"]), employeeRole: z.string().trim().min(1).max(80).optional(), startAt: date, metadata: json.default({}) }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createOperationsServicePlan(userId, input),
  },
  transition_task: {
    schema: z.object({ taskId: id, action: z.enum(["pause", "resume"]) }),
    run: (userId, input) => transitionOperationsTask(userId, input.taskId, input.action),
  },
  create_support_ticket: {
    schema: z.object({ businessId: biz, customerId: id, workflowId: id.optional(), idempotencyKey: key, subject: z.string().trim().min(2).max(240), description: z.string().trim().min(2).max(4000), priority: z.enum(["low", "normal", "high", "urgent"]).optional() }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createOperationsSupportTicket(userId, input),
  },
  transition_support_ticket: {
    schema: z.object({ ticketId: id, status: z.enum(["in_progress", "waiting_customer", "resolved", "closed"]), resolution: z.string().trim().max(2000).optional() }),
    run: (userId, input) => transitionOperationsSupportTicket(userId, input.ticketId, input),
  },
};

const stepSchema = z.object({ key: z.string().trim().regex(/^[a-z][a-z0-9_]{1,80}$/), title: z.string().trim().min(2).max(240).optional(), required: z.boolean().optional(), capability: z.string().trim().min(2).max(160).optional(), evidenceRefs: z.array(z.string().trim().min(2).max(240)).max(30).optional(), verificationStatus: z.enum(["verified", "unverified"]).optional() });
const learningOperations: Record<string, OperationDef> = {
  compile_package: {
    schema: z.object({ businessId: biz, workflowId: id, name: z.string().trim().min(2).max(240), packageType: z.enum(["procedural", "capability"]).optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: (userId, input) => compileLearningPackage(userId, input),
  },
  get_package: { schema: z.object({ packageId: id }), run: (userId, input) => getLearningPackageDetail(userId, input.packageId) },
  create_version: {
    schema: z.object({ packageId: id, idempotencyKey: key, changeSummary: z.string().trim().max(1000).optional(), addSteps: z.array(stepSchema).max(30).optional(), removeStepKeys: z.array(z.string()).max(30).optional(), breakStepKeys: z.array(z.string()).max(30).optional() }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createLearningPackageVersion(userId, input.packageId, input),
  },
  evaluate_version: {
    schema: z.object({ versionId: id, scenarioKey: z.string().trim().min(2).max(160), requiredStepKeys: z.array(z.string()).min(1).max(40).optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: (userId, input) => evaluateLearningPackageVersion(userId, input.versionId, input),
  },
  activate_version: { schema: z.object({ versionId: id }), run: (userId, input) => activateLearningPackageVersion(userId, input.versionId) },
  execute_package: {
    schema: z.object({ packageId: id, workflowId: id.optional(), role: z.string().trim().min(1).max(80).optional(), title: z.string().trim().min(2).max(240), instructions: z.string().trim().min(2).max(4000), context: json.default({}), ownerApprovalRequired: z.boolean().optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: (userId, input) => executeLearningPackage(userId, input.packageId, input),
  },
  rollback_package: {
    schema: z.object({ packageId: id, reason: z.string().trim().min(2).max(1000), targetVersion: z.number().int().positive().optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: (userId, input) => rollbackLearningPackage(userId, input.packageId, input),
  },
  create_decision: {
    schema: z.object({ packageId: id, decisionType: z.string().trim().min(2).max(120), subject: z.string().trim().min(2).max(500), context: json.default({}), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createLearningDecision(userId, input.packageId, input),
  },
  create_research_cycle: {
    schema: z.object({ businessId: biz, topic: z.string().trim().min(2).max(500), cadence: z.enum(["daily", "weekly", "monthly"]), idempotencyKey: key, startAt: date.optional() }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createLearningResearchCycle(userId, input),
  },
  list_research_cycles: { schema: z.object({ businessId: biz }), run: (userId, input) => listLearningResearchCycles(userId, input.businessId) },
  run_due_research_cycles: { schema: z.object({ businessId: biz }), timeoutMs: 60_000, run: (userId, input) => runDueLearningResearchCycles(userId, input) },
};

const economyOperations: Record<string, OperationDef> = {
  create_wallet: {
    schema: z.object({ businessId: biz, name: z.string().trim().min(2).max(200), currency, metadata: json.optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createEconomyWallet(userId, input),
  },
  record_ledger_entry: {
    schema: z.object({ businessId: biz, walletId: id.optional(), category: z.string().trim().min(2).max(80), amountCents: cents, cashImpactCents: z.number().int(), liabilityImpactCents: z.number().int().optional(), currency, attribution: json.optional(), occurredAt: date.optional(), metadata: json.optional(), idempotencyKey: key }),
    randomKeyFields: ["idempotencyKey"], run: (userId, input) => recordEconomyLedgerEntry(userId, input),
  },
  record_measure_event: {
    schema: z.object({ businessId: biz, eventType: z.enum(["click", "conversion", "customer_acquired", "customer_retained"]), quantity: z.number().int().positive(), currency, attribution: json.optional(), occurredAt: date.optional(), metadata: json.optional(), idempotencyKey: key }),
    randomKeyFields: ["idempotencyKey"], run: (userId, input) => recordEconomyMeasureEvent(userId, input),
  },
  create_reservation: {
    schema: z.object({ walletId: id, amountCents: cents, purpose: z.string().trim().min(2).max(240), metadata: json.optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createEconomyReservation(userId, input),
  },
  settle_reservation: {
    schema: z.object({ reservationId: id, note: z.string().trim().max(1000).optional(), category: z.string().trim().min(2).max(80).optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: (userId, input) => settleEconomyReservation(userId, input.reservationId, input),
  },
  release_reservation: {
    schema: z.object({ reservationId: id, note: z.string().trim().max(1000).optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: (userId, input) => releaseEconomyReservation(userId, input.reservationId, input),
  },
  reverse_reservation: {
    schema: z.object({ reservationId: id, note: z.string().trim().max(1000).optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: (userId, input) => reverseEconomyReservation(userId, input.reservationId, input),
  },
  reconcile: {
    schema: z.object({ businessId: biz, currency: currency.optional(), idempotencyKey: key }),
    randomKeyFields: ["idempotencyKey"], run: (userId, input) => reconcileEconomy(userId, input),
  },
  get_overview: { schema: z.object({ businessId: biz, currency: currency.optional() }), run: (userId, input) => getEconomyOverview(userId, input.businessId, input.currency) },
  get_profitability: { schema: z.object({ businessId: biz, currency: currency.optional() }), run: (userId, input) => getEconomyProfitability(userId, input.businessId, input.currency) },
  get_cost_sustainability: { schema: z.object({ businessId: biz, currency: currency.optional() }), run: (userId, input) => getCostSustainability(userId, input.businessId, input.currency) },
  get_portfolio: { schema: z.object({ currency: currency.optional() }), run: (userId, input) => getEconomyPortfolio(userId, input.currency) },
  create_growth_experiment: {
    schema: z.object({ businessId: biz, name: z.string().trim().min(2).max(240), hypothesis: z.string().trim().min(2).max(2000), currency, riskMaxCents: cents, reinvestmentPercent: z.number().int().positive().max(100).optional(), evidence: json.optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createGrowthExperiment(userId, input),
  },
  evaluate_growth_experiment: {
    schema: z.object({ experimentId: id, evidence: json.optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: (userId, input) => evaluateGrowthExperiment(userId, input.experimentId, input),
  },
  allocate_growth_experiment: {
    schema: z.object({ experimentId: id, walletId: id, dispatchLive: z.boolean().optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: (userId, input) => allocateGrowthExperiment(userId, input.experimentId, input),
  },
};

const browserIntelligenceOperations: Record<string, OperationDef> = {
  get_browser_metadata: { schema: z.object({}), run: async () => browserIntelligenceMetadata() },
  run_browser_workflow: {
    timeoutMs: 75_000,
    schema: z.object({
      startUrl: z.string().url().max(2048),
      businessId: biz.optional(),
      steps: z.array(z.record(z.string(), z.unknown())).min(1).max(20),
      maxDurationMs: z.number().int().min(1000).max(60000).optional(),
    }),
    run: async (userId, input) => {
      if (input.businessId != null && !(await owned(userId, input.businessId))) return { error: "Business not found", actionAttempted: false };
      try {
        return await runBrowserIntelligenceWorkflow({ ...input, userId });
      } catch (error) {
        return { status: "failed", error: error instanceof Error ? error.message.slice(0, 500) : "Browser workflow failed" };
      }
    },
  },
};

const deviceControlOperations: Record<string, OperationDef> = {
  create_job: {
    schema: z.object({ deviceId: id, actionType: z.enum(DEVICE_CONTROL_ACTIONS), payload: json.optional(), businessId: biz.optional(), projectId: z.union([z.string().trim().min(1).max(200), z.number().int().positive()]).optional(), sessionId: id.optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: (userId, input) => createDeviceControlJob(userId, input),
  },
  list_jobs: { schema: z.object({ deviceId: id.optional(), status: z.string().trim().max(80).optional(), businessId: biz.optional(), limit: z.number().int().positive().max(100).optional() }), run: (userId, input) => listDeviceControlJobs(userId, input) },
  get_job: { schema: z.object({ jobId: id }), run: (userId, input) => getDeviceControlJob(userId, input.jobId) },
  cancel_job: {
    schema: z.object({ jobId: id, reason: z.string().trim().max(500).optional(), idempotencyKey: key }),
    keyFields: ["idempotencyKey"], run: (userId, input) => cancelDeviceControlJob(userId, input.jobId, input),
  },
  emergency_stop: { schema: z.object({ reason: z.string().trim().max(500).optional() }), run: (userId, input) => emergencyStopDeviceControl(userId, input) },
  resume: { schema: z.object({}), run: (userId) => resumeDeviceControl(userId) },
  get_status: { schema: z.object({}), run: (userId) => getDeviceControlStatus(userId) },
  revoke_agent: { schema: z.object({ agentId: id, reason: z.string().trim().max(500).optional() }), run: (userId, input) => revokeDeviceControlAgent(userId, input.agentId, input) },
  get_metadata: { schema: z.object({}), run: () => getDeviceControlMetadata() },
  get_capabilities: { schema: z.object({ deviceId: id }), run: (userId, input) => getDeviceControlCapabilities(userId, input.deviceId) },
  get_permissions: { schema: z.object({ deviceId: id }), run: (userId, input) => getDeviceControlPermissions(userId, input.deviceId) },
  list_sessions: { schema: z.object({ deviceId: id.optional(), status: z.string().trim().max(80).optional(), businessId: biz.optional(), limit: z.number().int().positive().max(100).optional() }), run: (userId, input) => listDeviceControlSessions(userId, input) },
  list_approvals: { schema: z.object({ deviceId: id.optional(), status: z.string().trim().max(80).optional(), limit: z.number().int().positive().max(100).optional() }), run: (userId, input) => listDeviceControlApprovals(userId, input) },
  route_execution: {
    schema: z.object({ task: z.string().trim().min(1).max(1000), businessId: biz.optional(), nativeServiceAvailable: z.boolean().optional(), existingApiIntegrationAvailable: z.boolean().optional(), authorizedIntegrationAvailable: z.boolean().optional(), browserAuthorized: z.boolean().optional(), desktopAuthorized: z.boolean().optional(), specializedAgentAvailable: z.boolean().optional(), userActionRequired: z.boolean().optional() }),
    run: (userId, input) => routeDeviceExecution(userId, input),
  },
};


const businessMaintenanceOperations: Record<string, OperationDef> = {
  get_business: {
    schema: z.object({ businessId: biz }),
    run: async (userId, input) => {
      const [business] = await db.select().from(businessesTable).where(and(eq(businessesTable.id, input.businessId), eq(businessesTable.ownerId, userId)));
      if (!business) return { error: "Business not found" };
      const connections = await db.select().from(businessConnectionsTable).where(eq(businessConnectionsTable.businessId, input.businessId)).orderBy(desc(businessConnectionsTable.createdAt));
      return { business: { ...business, connections } };
    },
  },
  update_business: {
    schema: z.object({ businessId: biz, name: z.string().trim().min(1).max(240).optional(), businessType: z.enum(["shopify", "wordpress", "youtube", "affiliate", "saas", "leadgen", "newsletter", "ecommerce", "blog", "membership", "agency", "custom"]).optional(), revenueModel: z.string().trim().max(240).optional(), websiteUrl: z.string().trim().max(2000).optional(), status: z.string().trim().max(80).optional(), notes: z.string().max(4000).optional() }),
    run: async (userId, input) => {
      const { businessId, ...patch } = input;
      const safePatch = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
      if (!Object.keys(safePatch).length) return { error: "No business updates supplied" };
      const [existing] = await db.select().from(businessesTable).where(and(eq(businessesTable.id, businessId), eq(businessesTable.ownerId, userId)));
      if (!existing) return { error: "Business not found" };
      const [business] = await db.update(businessesTable).set({ ...safePatch, ...(safePatch.businessType && safePatch.businessType !== existing.businessType ? { typeKey: null } : {}), updatedAt: new Date() }).where(eq(businessesTable.id, businessId)).returning();
      await publishBusinessEvent({ businessId, eventType: "business.updated", source: "ash_capability", payload: { description: `ASH updated business "${business.name}".`, relatedObjects: { businessId } }, dedupeKey: `business.updated:ash:${businessId}:${business.updatedAt.getTime()}` }).catch(() => undefined);
      return { business };
    },
  },
  delete_business: {
    schema: z.object({ businessId: biz, confirmName: z.string().trim().min(1).max(240) }),
    run: async (userId, input) => {
      const [existing] = await db.select().from(businessesTable).where(and(eq(businessesTable.id, input.businessId), eq(businessesTable.ownerId, userId)));
      if (!existing) return { error: "Business not found" };
      if (existing.name !== input.confirmName) return { error: "confirmName must exactly match the business name" };
      await db.transaction(async (tx) => {
        await tx.update(pendingApprovalsTable).set({ businessId: null, updatedAt: new Date() }).where(and(eq(pendingApprovalsTable.businessId, input.businessId), eq(pendingApprovalsTable.userId, userId)));
        await tx.delete(revenueStreams).where(and(eq(revenueStreams.businessId, input.businessId), eq(revenueStreams.userId, userId)));
        await tx.update(canonicalAssets).set({ businessId: null, updatedAt: new Date() }).where(and(eq(canonicalAssets.businessId, input.businessId), eq(canonicalAssets.userId, userId)));
        await tx.delete(businessesTable).where(eq(businessesTable.id, input.businessId));
      });
      return { deleted: true, businessId: input.businessId };
    },
  },
};

const accountSettingsOperations: Record<string, OperationDef> = {
  get_profile: {
    schema: z.object({}),
    run: async (userId) => {
      const [profile] = await db.select({ id: usersTable.id, email: usersTable.email, name: usersTable.name, onboardingCompleted: usersTable.onboardingCompleted, membershipTier: usersTable.membershipTier, membershipStatus: usersTable.membershipStatus }).from(usersTable).where(eq(usersTable.id, userId));
      return profile ?? { error: "User not found" };
    },
  },
  update_profile: {
    schema: z.object({ name: z.string().trim().min(1).max(240).optional(), onboardingCompleted: z.boolean().optional() }),
    run: async (userId, input) => {
      const patch = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
      if (!Object.keys(patch).length) return { error: "No profile updates supplied" };
      const [profile] = await db.update(usersTable).set(patch).where(eq(usersTable.id, userId)).returning({ id: usersTable.id, email: usersTable.email, name: usersTable.name, onboardingCompleted: usersTable.onboardingCompleted });
      return { profile };
    },
  },
};

const engineeringWorkspaceId = { workspaceId: z.number().int().positive(), businessId: biz.optional() };

function engineeringExecute(type: EngineeringOperationType, schema: z.ZodTypeAny): OperationDef {
  return {
    schema,
    run: async (userId, input) => {
      const detail = await getEngineeringWorkspaceDetail(userId, input.workspaceId);
      if (!detail) return { error: "Workspace not found" };
      if (input.businessId != null && detail.workspace.businessId !== input.businessId) return { error: "Workspace does not belong to the verified business context" };
      const result = await executeEngineeringOperation(userId, input.workspaceId, type, input, input.idempotencyKey);
      if (result && typeof result === "object" && "error" in result) return result;
      return result;
    },
  };
}

const softwareEngineeringOperations: Record<string, OperationDef> = {
  create_workspace: {
    schema: z.object({ name: z.string().trim().min(2).max(160), businessId: biz.optional(), projectId: z.number().int().positive().optional(), factoryBuildId: z.number().int().positive().optional(), repositoryUrl: z.string().trim().url().max(1000).optional(), branchName: z.string().trim().max(140).optional(), networkPolicy: z.enum(["isolated", "package-registry", "public-git"]).default("isolated") }),
    run: (userId, input) => createEngineeringWorkspace({ userId, ...input }),
  },
  list_workspaces: { schema: z.object({ businessId: biz.optional() }), run: (userId, input) => listEngineeringWorkspaces(userId, input.businessId) },
  get_workspace: {
    schema: z.object({ workspaceId: z.number().int().positive() }),
    run: async (userId, input) => (await getEngineeringWorkspaceDetail(userId, input.workspaceId)) ?? { error: "Workspace not found" },
  },
  inspect_workspace: engineeringExecute("inspect_workspace", z.object({ ...engineeringWorkspaceId, idempotencyKey: key.optional() })),
  analyze_dependencies: engineeringExecute("analyze_dependencies", z.object({ ...engineeringWorkspaceId, idempotencyKey: key.optional() })),
  plan_implementation: engineeringExecute("plan_implementation", z.object({ ...engineeringWorkspaceId, objective: z.string().trim().min(3).max(4000).optional(), idempotencyKey: key.optional() })),
  apply_changes: engineeringExecute("apply_changes", z.object({ ...engineeringWorkspaceId, files: z.array(json).min(1).max(30), idempotencyKey: key.optional() })),
  run_terminal: engineeringExecute("run_terminal", z.object({ ...engineeringWorkspaceId, command: z.string().trim().min(1).max(2000), timeoutMs: z.number().int().positive().max(120000).optional(), idempotencyKey: key.optional() })),
  install_dependencies: engineeringExecute("install_dependencies", z.object({ ...engineeringWorkspaceId, dependencies: z.array(z.string().trim().min(1).max(240)).min(1).max(10), dev: z.boolean().optional(), idempotencyKey: key.optional() })),
  run_tests: engineeringExecute("run_tests", z.object({ ...engineeringWorkspaceId, idempotencyKey: key.optional() })),
  start_preview: engineeringExecute("start_preview", z.object({ ...engineeringWorkspaceId, command: z.string().trim().min(1).max(2000).optional(), idempotencyKey: key.optional() })),
  browser_test: engineeringExecute("browser_test", z.object({ ...engineeringWorkspaceId, url: z.string().trim().url().optional(), idempotencyKey: key.optional() })),
  inspect_logs: engineeringExecute("inspect_logs", z.object({ ...engineeringWorkspaceId, idempotencyKey: key.optional() })),
  debug_failure: engineeringExecute("debug_failure", z.object({ ...engineeringWorkspaceId, idempotencyKey: key.optional() })),
  review_code: engineeringExecute("review_code", z.object({ ...engineeringWorkspaceId, idempotencyKey: key.optional() })),
  security_scan: engineeringExecute("security_scan", z.object({ ...engineeringWorkspaceId, idempotencyKey: key.optional() })),
  performance_review: engineeringExecute("performance_review", z.object({ ...engineeringWorkspaceId, idempotencyKey: key.optional() })),
  git_branch: engineeringExecute("git_branch", z.object({ ...engineeringWorkspaceId, branchName: z.string().trim().min(1).max(140), idempotencyKey: key.optional() })),
  git_commit: engineeringExecute("git_commit", z.object({ ...engineeringWorkspaceId, message: z.string().trim().min(3).max(240), idempotencyKey: key.optional() })),
  prepare_pull_request: engineeringExecute("prepare_pull_request", z.object({ ...engineeringWorkspaceId, title: z.string().trim().max(180).optional(), idempotencyKey: key.optional() })),
  sync_factory_revision: engineeringExecute("sync_factory_revision", z.object({ ...engineeringWorkspaceId, idempotencyKey: key.optional() })),
  prepare_deployment: engineeringExecute("prepare_deployment", z.object({ ...engineeringWorkspaceId, idempotencyKey: key.optional() })),
  produce_documentation: engineeringExecute("produce_documentation", z.object({ ...engineeringWorkspaceId, idempotencyKey: key.optional() })),
  stop_preview: engineeringExecute("stop_preview", z.object({ ...engineeringWorkspaceId, idempotencyKey: key.optional() })),
};

const missionControlOperations: Record<string, OperationDef> = {
  get_mission: { schema: z.object({ missionId: z.number().int().positive() }), run: async (userId, input) => (await getMission(userId, input.missionId)) ?? { error: "Mission not found" } },
  pause_mission: { schema: z.object({ missionId: z.number().int().positive(), note: z.string().trim().max(1000).optional() }), run: (userId, input) => ownerMissionAction(userId, input.missionId, "pause", input.note) },
  resume_mission: { schema: z.object({ missionId: z.number().int().positive(), note: z.string().trim().max(1000).optional() }), run: (userId, input) => ownerMissionAction(userId, input.missionId, "resume", input.note) },
  cancel_mission: { schema: z.object({ missionId: z.number().int().positive(), note: z.string().trim().max(1000).optional() }), run: (userId, input) => ownerMissionAction(userId, input.missionId, "cancel", input.note) },
};

const readOps = new Set(["list_builds", "get_build", "list_products", "list_services", "get_order", "get_inventory", "get_customer_access", "get_campaign", "get_workflow", "get_package", "list_research_cycles", "get_overview", "get_profitability", "get_cost_sustainability", "get_portfolio", "list_jobs", "get_job", "get_status", "get_metadata", "get_capabilities", "get_permissions", "list_sessions", "list_approvals", "route_execution", "get_browser_metadata", "list_projects", "get_business", "get_profile", "get_mission", "list_workspaces", "get_workspace", "inspect_workspace", "analyze_dependencies", "inspect_logs", "review_code", "security_scan", "performance_review"]);
const spendOps = new Set(["complete_checkout", "record_usage", "create_return", "ingest_event", "complete_media_job", "authorize_budget", "execute_test", "record_ledger_entry", "create_reservation", "settle_reservation", "allocate_growth_experiment"]);
const publishOps = new Set(["schedule_post", "publish_post", "deploy_build", "run_browser_workflow"]);
const deleteOps = new Set(["stop_deployment", "archive_project", "rollback_deployment", "cancel_checkout", "pause_campaign", "revoke_budget", "release_reservation", "reverse_reservation", "rollback_package", "cancel_job", "revoke_agent", "delete_business", "cancel_mission"]);
const legalOps = new Set(["create_contract", "transition_contract", "update_consent"]);
function classify(args: Record<string, unknown>): ToolActionKind {
  const operation = String(args.operation ?? "");
  if (operation === "transition_invoice") {
    const input = args.input && typeof args.input === "object" && !Array.isArray(args.input) ? args.input as Record<string, unknown> : {};
    if (input.action === "void") return "delete";
    if (input.action === "record-payment") return "spend";
    return "email_customers";
  }
  if (readOps.has(operation)) return "read";
  if (spendOps.has(operation)) return "spend";
  if (publishOps.has(operation)) return "publish";
  if (deleteOps.has(operation)) return "delete";
  if (legalOps.has(operation)) return "legal";
  return "build";
}

function groupSpec(name: string, description: string, operations: Record<string, OperationDef>): LifecycleToolSpec {
  return {
    name,
    description: `${description} Operations: ${Object.keys(operations).join(", ")}. Mutating operations use derived idempotency keys when omitted: stable keys for singleton mutations and unique keys for independent accumulative financial/event records; caller-supplied keys still dedupe true retries. Results are real domain results or explicit errors, never assumed success.`,
    parameters: obj({
      operation: { type: "string", enum: Object.keys(operations), description: "Named operation to execute" },
      input: { type: "object", additionalProperties: true, description: "Operation-specific input fields" },
      businessId: int("Verified business context; injected into input.businessId when applicable"),
    }, ["operation", "input"]),
    kind: "server",
    actionKind: classify,
    run: (userId, args) => executeOperation(userId, args, operations),
  };
}

async function runBrowserTask(userId: number, args: Record<string, unknown>): Promise<unknown> {
  const parsed = z.object({ task: z.string().trim().min(1).max(500), startUrl: z.string().url(), businessId: biz.optional() }).safeParse(args);
  if (!parsed.success) {
    await logEvent({ userId, category: "browser", severity: "warning", component: "ash-capability", action: "browser_task", message: `Browser task rejected: ${zerror(parsed.error)}`, metadata: { status: "rejected" } });
    return { error: zerror(parsed.error), actionAttempted: false };
  }
  if (parsed.data.businessId != null && !(await owned(userId, parsed.data.businessId))) {
    await logEvent({ userId, businessId: parsed.data.businessId, category: "browser", severity: "warning", component: "ash-capability", action: "browser_task", message: "Browser task rejected for an unauthorized business", metadata: { status: "rejected" } });
    return { error: "Business not found", actionAttempted: false };
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120_000);
  const events: Array<Record<string, unknown>> = [];
  let terminal: Record<string, unknown> | null = null;
  try {
    for await (const event of runBrowserAgent(parsed.data.task, parsed.data.startUrl, userId, controller.signal)) {
      const safe: Record<string, unknown> = { ...event };
      delete safe.html; delete safe.screenshot;
      events.push(safe);
      if (event.type === "done" || event.type === "error") { terminal = safe; break; }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : "Browser task failed";
    await logEvent({ userId, businessId: parsed.data.businessId ?? null, category: "browser", severity: "error", component: "ash-capability", action: "browser_task", message: "Browser task threw an exception", metadata: { status: "failed" } });
    return { status: "failed", error: message, events: events.slice(-30) };
  } finally { clearTimeout(timeout); }
  if (controller.signal.aborted && !terminal) {
    await logEvent({ userId, businessId: parsed.data.businessId ?? null, category: "browser", severity: "warning", component: "ash-capability", action: "browser_task", message: "Browser task exceeded 120 seconds", metadata: { status: "timeout_uncertain" } });
    return { status: "timeout_uncertain", error: "Browser task exceeded 120 seconds", events: events.slice(-30) };
  }
  const status = terminal?.type === "done" ? "completed" : "failed";
  await logEvent({ userId, businessId: parsed.data.businessId ?? null, category: "browser", severity: status === "completed" ? "info" : "warning", component: "ash-capability", action: "browser_task", message: `Browser task ${status}`, metadata: { status } });
  return { status, result: terminal?.result ?? terminal?.message ?? null, events: events.slice(-30) };
}

export const LIFECYCLE_TOOL_SPECS: LifecycleToolSpec[] = [
  groupSpec("account_settings", "Read and update safe owner profile settings; privileged membership, role, credit and account-active fields are never ASH-writable.", accountSettingsOperations),
  groupSpec("business_maintenance", "Review, update or deliberately delete an owned business with exact-name confirmation.", businessMaintenanceOperations),
  groupSpec("mission_control", "Inspect, pause, resume or cancel owner-scoped ASH missions.", missionControlOperations),
  groupSpec("software_factory", "Create projects and build, revise, deploy, maintain, roll back or stop owner-scoped software products.", softwareFactoryOperations),
  groupSpec("software_engineering", "Inspect authorized repositories, plan and apply multi-file changes, execute bounded terminal commands, test, preview, browser-validate, review, scan, document and prepare Git/factory revisions.", softwareEngineeringOperations),
  groupSpec("commerce_operations", "Create and operate products, services, variants, checkout sessions, access, inventory and orders.", commerceOperations),
  groupSpec("customer_acquisition", "Create, prepare, budget, test, measure, pause and reconcile customer-acquisition campaigns.", acquisitionOperations),
  groupSpec("business_operations", "Operate workflows, customers, deals, contracts, invoices, tasks and support tickets.", operationsOperations),
  groupSpec("learning_operations", "Compile, evaluate, activate, execute and continuously improve learned operating packages and research cycles.", learningOperations),
  groupSpec("business_economy", "Measure revenue, costs, wallets, ledger entries, reservations, reconciliation, profitability and sustainability.", economyOperations),
  groupSpec("device_control", "Inspect, route, schedule, cancel, stop, resume and revoke constrained desktop-control operations within owner-configured device permissions. Device pairing, permission changes and approval decisions remain owner-only credential/control flows outside model inference.", deviceControlOperations),
  groupSpec("browser_intelligence", "Run deterministic observe-understand-plan-authorize-act-verify-continue browser workflows with structured evidence, explicit outcome verification, file-root confinement and no credential/CAPTCHA/MFA/provider-restriction bypass.", browserIntelligenceOperations),
  {
    name: "browser_task",
    description: "Run one bounded browser task starting at a public URL and return the actual terminal result with recent evidence events. Do not use it to bypass logins, CAPTCHAs, paywalls or site terms.",
    parameters: obj({ task: str("Bounded browser task, max 500 chars"), startUrl: str("Public starting URL"), businessId: int("Optional verified business context") }, ["task", "startUrl"]),
    kind: "server", actionKind: () => "publish", run: runBrowserTask,
  },
];

export const LIFECYCLE_OPERATION_COUNTS = Object.fromEntries([
  ["account_settings", Object.keys(accountSettingsOperations).length],
  ["business_maintenance", Object.keys(businessMaintenanceOperations).length],
  ["mission_control", Object.keys(missionControlOperations).length],
  ["software_factory", Object.keys(softwareFactoryOperations).length],
  ["software_engineering", Object.keys(softwareEngineeringOperations).length],
  ["commerce_operations", Object.keys(commerceOperations).length],
  ["customer_acquisition", Object.keys(acquisitionOperations).length],
  ["business_operations", Object.keys(operationsOperations).length],
  ["learning_operations", Object.keys(learningOperations).length],
  ["business_economy", Object.keys(economyOperations).length],
  ["device_control", Object.keys(deviceControlOperations).length],
  ["browser_intelligence", Object.keys(browserIntelligenceOperations).length],
  ["browser_task", 1],
]);
