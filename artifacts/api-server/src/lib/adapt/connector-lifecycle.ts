import { and, eq } from "drizzle-orm";
import {
  adaptCapabilities,
  customIntegrationsTable,
  db,
  type AdaptIntegrationRun,
  type CustomIntegration,
  type CustomIntegrationAction,
} from "@workspace/db";
import { businessConnectorScope, loadConnectorCredentials } from "../connector-actions";
import {
  actionKind as integrationActionKind,
  integrationDefinitionSnapshot,
  integrationExecutionFingerprint,
  integrationPackageDigest,
} from "../custom-integrations";
import { objectOf, type Metadata } from "./shared";
import { requireAdaptIntegrationRun } from "./integrations";

export const ADAPT_CONNECTOR_LIFECYCLE_CONTRACT_VERSION = "ascension.adapt-connector-lifecycle.v1";

type LifecycleState = "complete" | "pending" | "blocked" | "supported" | "not_applicable";

function lifecycleStep(key: string, state: LifecycleState, evidence: Metadata) {
  return { key, state, evidence };
}

function digestValid(integration: CustomIntegration): boolean {
  try {
    return !integration.packageDigest || integrationPackageDigest(integrationDefinitionSnapshot(integration)) === integration.packageDigest;
  } catch {
    return false;
  }
}

function pathParameters(path: string): string[] {
  return [...path.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1]!).slice(0, 20);
}

function sideEffectClass(action: CustomIntegrationAction): string {
  const kind = integrationActionKind(action);
  if (kind === "delete") return "destructive";
  if (kind === "spend") return "financial";
  if (kind === "email_customers") return "external_communication";
  if (action.method === "GET" || kind === "connect_service") return "read";
  return "write";
}

function normalizedInputSchema(action: CustomIntegrationAction): Metadata {
  const requiredPathParameters = pathParameters(action.path);
  const properties: Record<string, unknown> = {};
  for (const parameter of requiredPathParameters) properties[parameter] = { type: ["string", "number", "boolean"], description: "Required scalar path parameter" };
  for (const parameter of action.query ?? []) properties[parameter] = { type: ["string", "number", "boolean"], description: "Optional scalar query parameter" };
  if (action.method !== "GET") properties["body"] = { type: "object", description: "Optional JSON request body" };
  return {
    type: "object",
    properties,
    required: requiredPathParameters,
    additionalProperties: false,
  };
}

/** Normalized, non-secret tool definition for one declarative integration action.
 * This is a validated execution contract; it does not itself register or expose
 * the action to ASH. */
export function normalizedAdaptIntegrationTool(integration: CustomIntegration, action: CustomIntegrationAction): Metadata {
  const kind = integrationActionKind(action);
  const sideEffect = sideEffectClass(action);
  return {
    toolName: `adapt_${integration.key}_${action.name}`.replace(/[^A-Za-z0-9_]+/g, "_").slice(0, 96),
    sourceIntegrationKey: integration.key,
    sourceIntegrationVersion: integration.version,
    packageDigest: integration.packageDigest ?? null,
    actionName: action.name,
    description: action.description || `${action.method} ${action.path}`,
    inputSchema: normalizedInputSchema(action),
    externalDestination: {
      baseUrl: action.baseUrl ?? integration.baseUrl,
      method: action.method,
      pathTemplate: action.path,
      declaredHostOnly: true,
      redirectsFollowed: false,
    },
    authenticationScope: {
      type: integration.auth.type,
      credentialReferenceKeyPresent: Boolean(integration.auth.credentialKey),
      rawCredentialValuesIncluded: false,
      credentialSharingOutsideDeclaredHostAllowed: false,
    },
    permissionMapping: {
      ashControlKind: kind,
      sideEffectClassification: sideEffect,
      ownerApprovalRequiredBeforeExecution: true,
      readOnlyConnectionTestRequiredBeforeApproval: true,
      additionalHumanAuthorizationRequired: ["spend", "delete"].includes(kind),
      financialAction: kind === "spend",
      destructiveAction: kind === "delete",
    },
    exposure: {
      discoveredOperationRegisteredInDraftPackage: true,
      automaticallyExposedUponDiscovery: false,
      currentlyExposedToAsh: false,
      executableNow: false,
      controlledExecutionOnly: true,
    },
    verification: {
      declarativeSchemaValidatedBeforeRegistration: true,
      packageDigestPinned: Boolean(integration.packageDigest),
      credentialRevisionBoundToApproval: true,
    },
  };
}

export function normalizedAdaptIntegrationTools(integration: CustomIntegration): Metadata[] {
  return integration.actions.map((action) => normalizedAdaptIntegrationTool(integration, action));
}

/** Assesses whether the integration's saved-credential reference is configured
 * for the owning account/business scope. Secret values are loaded only to test
 * presence/effective scope and are never returned or persisted by this contract. */
export async function assessAdaptIntegrationAuthentication(userId: number, integration: CustomIntegration, businessId: number | null = integration.businessId): Promise<Metadata> {
  const base = {
    type: integration.auth.type,
    credentialReferenceKey: integration.auth.credentialKey ?? null,
    credentialReferenceOnly: true,
    rawCredentialValuesIncluded: false,
    credentialValuesPersistedByLifecycleAssessment: false,
    configuredCredentialTestedAgainstProvider: false,
    rotationOrRevisionChangeInvalidatesApprovalFingerprint: true,
  };
  if (integration.auth.type === "none") {
    return {
      ...base,
      authenticationReady: true,
      credentialConfigured: true,
      missingRequirements: [],
      coordinationState: "not_required",
    };
  }
  if (!integration.auth.credentialKey) {
    return {
      ...base,
      authenticationReady: false,
      credentialConfigured: false,
      missingRequirements: ["The integration auth scheme does not declare a saved credential reference key"],
      coordinationState: "invalid_auth_contract",
    };
  }
  const scope = await businessConnectorScope(userId, businessId);
  if (!scope?.businessActive) {
    return {
      ...base,
      authenticationReady: false,
      credentialConfigured: false,
      missingRequirements: ["The owning account/business credential scope is unavailable or inactive"],
      coordinationState: "scope_unavailable",
    };
  }
  const loaded = await loadConnectorCredentials(scope, [integration.auth.credentialKey]);
  const configured = Boolean(loaded[integration.auth.credentialKey]);
  return {
    ...base,
    authenticationReady: configured,
    credentialConfigured: configured,
    missingRequirements: configured ? [] : [`Save the ${integration.auth.credentialKey} credential reference in Connections before sandbox testing or execution`],
    coordinationState: configured ? "configured" : "missing_saved_credential",
  };
}

function integrationSummary(integration: CustomIntegration | null): Metadata | null {
  if (!integration) return null;
  return {
    id: integration.id,
    key: integration.key,
    name: integration.name,
    status: integration.status,
    version: integration.version,
    packageDigest: integration.packageDigest ?? null,
    baseUrl: integration.baseUrl,
    actionCount: integration.actions.length,
  };
}

/** Builds the twelve-step connector lifecycle contract required for dynamic
 * integration operation. The report is derived from live rows at request time;
 * it does not mutate state or expose secret material. */
export async function getAdaptConnectorLifecycle(userId: number, runRef: string | number): Promise<Metadata> {
  const run = await requireAdaptIntegrationRun(userId, runRef);
  const integration = run.customIntegrationDbId == null
    ? null
    : (await db.select().from(customIntegrationsTable).where(and(eq(customIntegrationsTable.id, run.customIntegrationDbId), eq(customIntegrationsTable.userId, userId))).limit(1))[0] ?? null;
  const capability = run.capabilityDbId == null
    ? null
    : (await db.select().from(adaptCapabilities).where(and(eq(adaptCapabilities.id, run.capabilityDbId), eq(adaptCapabilities.userId, userId))).limit(1))[0] ?? null;

  const browserOnly = run.integrationType === "browser" && !integration;
  const packageValid = integration ? digestValid(integration) : browserOnly;
  const authentication = integration
    ? await assessAdaptIntegrationAuthentication(userId, integration, run.businessId ?? integration.businessId)
    : {
      type: "interactive_browser_or_per_execution_credentials",
      authenticationReady: false,
      credentialConfigured: false,
      credentialReferenceOnly: true,
      rawCredentialValuesIncluded: false,
      missingRequirements: ["Browser capabilities coordinate credentials per explicitly authorized browser execution request"],
      coordinationState: "not_applicable_to_declarative_integration",
      rotationOrRevisionChangeInvalidatesApprovalFingerprint: true,
    };

  const validationResults = objectOf(run.validationResults);
  const lastTest = objectOf(validationResults["lastTest"]);
  const integrationLastTest = objectOf(integration?.lastTest);
  const connectionVerified = lastTest["ok"] === true || integrationLastTest["ok"] === true;
  const securityReview = objectOf(run.securityReview);
  const permissionEvaluated = typeof securityReview["passed"] === "boolean" || typeof securityReview["quarantineRequired"] === "boolean";
  const revoked = run.status === "revoked" || integration?.status === "revoked";
  const quarantined = run.status === "quarantined";
  const approved = run.status === "approved" && (!integration || integration.status === "approved");
  const storedFingerprint = typeof validationResults["executionFingerprint"] === "string" ? validationResults["executionFingerprint"] as string : null;
  const currentFingerprint = integration && packageValid && authentication["authenticationReady"] === true
    ? await integrationExecutionFingerprint(userId, integration.key, run.businessId ?? integration.businessId)
    : null;
  const approvalFingerprintBound = approved && storedFingerprint != null && currentFingerprint != null && storedFingerprint === currentFingerprint;
  const blockers: string[] = [];
  if (browserOnly) blockers.push("Browser capabilities require a separate explicitly authorized browser execution request");
  if (!integration && !browserOnly) blockers.push("No generated declarative integration is linked");
  if (integration && !packageValid) blockers.push("Installed integration package digest does not match its immutable definition");
  if (revoked) blockers.push("Integration package is revoked");
  if (quarantined) blockers.push("Integration revision is quarantined by security review");
  if (!connectionVerified && !browserOnly) blockers.push("Read-only connection verification has not passed");
  if (!approved) blockers.push("Explicit owner approval is missing");
  if (authentication["authenticationReady"] !== true && !browserOnly) blockers.push(...(authentication["missingRequirements"] as string[] ?? []));
  if (approved && storedFingerprint && currentFingerprint && storedFingerprint !== currentFingerprint) blockers.push("Integration revision or credential state changed after approval");
  if (approved && !approvalFingerprintBound && !browserOnly) blockers.push("Approval is not bound to the current integration revision and credential state");

  const executionReady = !browserOnly && Boolean(integration) && packageValid && !revoked && !quarantined && connectionVerified && approved && authentication["authenticationReady"] === true && approvalFingerprintBound;
  const exposedToAsh = approved && Boolean(integration) && packageValid && !revoked && !quarantined;
  const normalizedTools = integration
    ? normalizedAdaptIntegrationTools(integration).map((tool) => ({
      ...tool,
      exposure: {
        ...objectOf(tool["exposure"]),
        currentlyExposedToAsh: exposedToAsh,
        executableNow: executionReady,
      },
    }))
    : [];

  const steps = [
    lifecycleStep("discovery", run.docsUrl || run.platformProfileDbId ? "complete" : "pending", {
      docsUrlPresent: Boolean(run.docsUrl),
      platformProfileLinked: run.platformProfileDbId != null,
      officialDocumentationGrounded: Boolean(run.docsUrl),
    }),
    lifecycleStep("technical_evaluation", integration || browserOnly ? "complete" : "pending", {
      declarativePackageLinked: Boolean(integration),
      browserCapabilityOnly: browserOnly,
      generationEvidencePresent: Object.keys(objectOf(run.generationEvidence)).length > 0,
    }),
    lifecycleStep("permission_evaluation", permissionEvaluated ? quarantined ? "blocked" : "complete" : "pending", {
      securityReviewPresent: permissionEvaluated,
      quarantined,
      noArbitraryCodeExecution: securityReview["noArbitraryCodeExecution"] === true,
    }),
    lifecycleStep("configuration", packageValid ? "complete" : "blocked", {
      packageDigestValid: packageValid,
      immutableVersion: integration?.version ?? null,
      declaredHostPinned: Boolean(integration),
    }),
    lifecycleStep("authentication", browserOnly ? "not_applicable" : authentication["authenticationReady"] === true ? "complete" : "blocked", {
      coordinationState: authentication["coordinationState"],
      rawCredentialValuesIncluded: false,
    }),
    lifecycleStep("capability_registration", capability ? "complete" : "pending", {
      capabilityId: capability?.capabilityId ?? null,
      verificationStatus: capability?.verificationStatus ?? null,
      active: capability?.active ?? false,
    }),
    lifecycleStep("connection_verification", browserOnly ? "not_applicable" : connectionVerified ? "complete" : "pending", {
      readOnlyGetOnly: lastTest["readOnlyGetOnly"] !== false,
      lastTestOk: connectionVerified,
    }),
    lifecycleStep("controlled_execution", executionReady ? "complete" : blockers.some((item) => /revoked|quarantined|changed after approval|digest/i.test(item)) ? "blocked" : "pending", {
      ready: executionReady,
      noAutomaticExecution: true,
      approvalFingerprintBound,
    }),
    lifecycleStep("operational_monitoring", capability ? "complete" : "pending", {
      capabilityOutcomeRecordingEnabled: Boolean(capability),
      immutableLearningEventsEnabled: true,
    }),
    lifecycleStep("credential_renewal", browserOnly || integration?.auth.type === "none" ? "not_applicable" : "supported", {
      replacementUsesSavedCredentialReference: true,
      priorApprovalFingerprintInvalidatedOnChange: true,
      renewalPerformedByThisAssessment: false,
    }),
    lifecycleStep("revocation", "supported", {
      ownerInitiatedRevocationSupported: true,
      destructiveHistoryDeletionNotPerformed: true,
      currentlyRevoked: revoked,
    }),
    lifecycleStep("recovery", "supported", {
      quarantineRepairRollbackSupported: true,
      immutablePackageVersionsRetained: true,
    }),
  ];
  const lifecycleComplete = steps.every((row) => ["complete", "supported", "not_applicable"].includes(row.state));

  return {
    contractVersion: ADAPT_CONNECTOR_LIFECYCLE_CONTRACT_VERSION,
    run: {
      integrationRunId: run.integrationRunId,
      serviceName: run.serviceName,
      integrationType: run.integrationType,
      status: run.status,
      version: run.version,
      packageDigest: run.packageDigest || null,
    },
    integration: integrationSummary(integration),
    authentication,
    capabilityMapping: {
      capabilityId: capability?.capabilityId ?? null,
      capabilityVerificationStatus: capability?.verificationStatus ?? null,
      normalizedToolDefinitionCount: normalizedTools.length,
      normalizedTools,
      discoveredOperationCount: integration?.actions.length ?? 0,
      exposedOperationNames: exposedToAsh && integration ? integration.actions.map((action) => action.name) : [],
      noAutomaticExposureUponDiscovery: true,
      schemasAndPermissionsValidatedBeforeRegistration: true,
      notEveryDiscoveredOperationIsAutomaticallyExecutable: true,
    },
    controlledExecution: {
      ready: executionReady,
      blockers,
      approvalFingerprintBound,
      storedApprovalFingerprintPresent: storedFingerprint != null,
      currentFingerprintMatchesApproval: storedFingerprint != null && currentFingerprint === storedFingerprint,
      explicitOwnerApprovalRequired: true,
      spendAndDeleteRequireAdditionalHumanAuthorization: true,
      uncertainExternalEffectsNotRepeatedAutomatically: true,
    },
    lifecycle: steps,
    lifecycleComplete,
    rawCredentialValuesIncluded: false,
    liveExternalAccountChangesPerformedByAssessment: false,
  };
}
