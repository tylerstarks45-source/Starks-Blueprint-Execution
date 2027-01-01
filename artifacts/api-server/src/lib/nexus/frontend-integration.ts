// NEXUS Phase 17 frontend integration preparation. This is a machine-readable
// backend contract specification consumed by the implemented compute frontend;
// it distinguishes the implemented server-controlled proxy from externally gated live provider activation.
import { businessOperatingSystemContract } from "./business-operating-system";

export const NEXUS_FRONTEND_INTEGRATION_VERSION = "nexus-frontend-integration/v1";

const pollingEvents = {
  transport: "authenticated_polling_contract_only",
  websocketOperational: false,
  truthfulBoundary: "the server-controlled viewport media proxy is implemented, but general event push streaming is not implemented; live provider end-to-end activation remains externally gated",
} as const;

const visualizationStates = [
  "listening",
  "thinking",
  "researching",
  "planning",
  "building",
  "operating_a_computer",
  "testing_software",
  "resolving_an_error",
  "waiting_for_authorization",
  "waiting_for_credits",
  "completing_work",
  "monitoring_businesses",
] as const;

export type NexusFrontendPageKey =
  | "ash_computer_center"
  | "next_generation_builder"
  | "business_operating_system"
  | "business_workspaces"
  | "credits_billing_center"
  | "connection_hub"
  | "permissions_center"
  | "owner_command_center"
  | "unreal_ash_visualization";

export function nexusFrontendIntegrationSpec(): Record<string, unknown> {
  return {
    contractVersion: NEXUS_FRONTEND_INTEGRATION_VERSION,
    purpose: "backend API, event, permission, response-schema and behavior contract consumed by the compute frontend surfaces",
    frontendModificationPerformed: true,
    comprehensiveCapabilityInventory: {
      source: "docs/engineering/titan/phase43-capability-map.json",
      openapiSource: "lib/api-spec/openapi.yaml",
      generatedClientSource: "lib/api-client-react/src/generated and lib/api-zod/src/generated",
      note: "Phase 43 supplies the complete backend operation inventory; the React /compute and /owner/compute surfaces consume the NEXUS compute/owner additions without exposing private screens, files or credentials.",
    },
    eventContracts: {
      computeSessionChanged: { sourceTable: "compute_session_events", pollingEndpoint: "GET /api/compute/sessions/:sessionId/viewport-state", ...pollingEvents, payloadSchema: { sessionId: "string", state: "ComputeSessionState", eventType: "string", metadata: "object" } },
      computeViewportChanged: { sourceTable: "compute_viewport_events", pollingEndpoint: "GET /api/compute/sessions/:sessionId/viewport-state", ...pollingEvents, payloadSchema: { grantId: "string", sessionId: "string", controlOwner: "string", viewportState: "string" } },
      computeCreditLedgerChanged: { sourceTable: "compute_credit_ledger_entries", pollingEndpoint: "GET /api/compute/credits/ledger", ...pollingEvents, payloadSchema: { entryId: "string", entryType: "string", availableDeltaMicros: "integer", reservedDeltaMicros: "integer", consumedDeltaMicros: "integer", availableAfterMicros: "integer", reservedAfterMicros: "integer", consumedAfterMicros: "integer" } },
      recoveryCheckpointChanged: { sourceTable: "compute_session_artifacts", pollingEndpoint: "GET /api/compute/nexus/recovery/sessions/:sessionId/checkpoints", ...pollingEvents, payloadSchema: { artifactId: "string", artifactType: "recovery_checkpoint", sha256: "64 lowercase hex characters" } },
      ownerComputeAbnormalityDetected: { sourceTables: ["runtime_jobs", "compute_sessions", "compute_credit_reservations"], pollingEndpoint: "GET /api/compute/nexus/owner/overview", ...pollingEvents, payloadSchema: { category: "string", severity: "string", count: "integer" }, implementationStatus: "derived backend monitoring contract; no push transport" },
    },
    visualization: {
      states: visualizationStates,
      existingGenuineSources: [
        "/api/visualization/contract",
        "/api/visualization/sessions/:sessionId/state",
        "/api/visualization/sessions/:sessionId/sync",
      ],
      fallbackRequirement: "if Unreal/ASH visualization is unavailable, the underlying ASH/SGG functionality must remain fully operable through ordinary backend APIs",
      fabricatedProgressForbidden: true,
    },
    pages: {
      ash_computer_center: {
        purpose: "customer computer/session visibility and authorized control without public streams",
        requiredEndpoints: [
          "POST /api/compute/sessions",
          "GET /api/compute/sessions",
          "POST /api/compute/sessions/:sessionId/lifecycle",
          "POST /api/compute/sessions/:sessionId/viewport-grants",
          "POST /api/compute/viewport-grants/:grantId/connect",
          "POST /api/compute/viewport-grants/:grantId/disconnect",
          "POST /api/compute/viewport-grants/:grantId/revoke",
          "GET /api/compute/sessions/:sessionId/viewport-state",
          "POST /api/compute/sessions/:sessionId/viewport-control",
          "POST /api/compute/viewport-grants/:grantId/input",
          "POST /api/compute/sessions/:sessionId/sensitive-auth-protection",
          "POST /api/compute/sessions/:sessionId/viewport-recordings",
          "POST /api/compute/sessions/:sessionId/credential-grants",
          "GET /api/compute/sessions/:sessionId/credential-grants",
          "POST /api/compute/credential-grants/:grantId/revoke",
          "POST /api/compute/credential-grants/:grantId/execute-command",
          "GET /api/compute/nexus/security/posture",
          "PUT /api/compute/nexus/security/retention-policy",
          "POST /api/compute/nexus/security/retention-sweep",
          "POST /api/compute/nexus/optimization/workloads",
          "POST /api/compute/nexus/optimization/batches/:batchId/schedule",
          "GET /api/compute/nexus/optimization/analytics",
          "POST /api/compute/nexus/optimization/cache",
          "GET /api/compute/nexus/recovery/metadata",
          "POST /api/compute/nexus/security/network-target-check",
          "POST /api/compute/nexus/recovery/checkpoints",
          "GET /api/compute/nexus/recovery/sessions/:sessionId/checkpoints",
          "GET /api/compute/nexus/recovery/checkpoints/:artifactId/verify",
          "POST /api/compute/nexus/recovery/checkpoints/:artifactId/restore",
        ],
        permissions: ["authenticated_customer_owner_of_session", "viewport_grant_connect_token", "interactive_control_only_after_explicit_grant", "compute.credentials.use_with_exact_session_business_workspace_bound_grant"],
        responseSchemas: {
          session: "ComputeSession without provider credentials or private workspace content",
          viewportGrant: "redacted grant; connectionTicket, expiry and server-controlled proxy path/protocol are returned only by the connect endpoint and never expose raw provider stream credentials",
          recoveryCheckpoint: "artifact metadata plus sha256 integrity result; no file contents",
          credentialGrant: "grant id, credential key, exact session/business/workspace binding, expiry, use count and status only; encrypted and plaintext credential values are never returned",
        },
        operationalBehavior: [
          "creation remains subject to exact prepaid authorization, provider maintenance and account restrictions",
          "emergency stop is immediate intent but provider termination outcome is truthful/unverified if provider access fails",
          "sensitive authentication interaction requires protected mode",
          "live video is rendered only through the server-controlled RFB proxy after provider activation; no simulated frames are shown",
          "raw stream keyboard, pointer and clipboard input is dropped unless the customer exclusively holds control and the input-specific compute permission remains enabled",
          "credential-brokered commands use only the fixed SGG_COMPUTE_CREDENTIAL_SECRET environment variable, re-check compute.credentials.use at execution time, expire within one hour and redact exact leaked credential output",
        ],
      },
      next_generation_builder: {
        purpose: "existing Builder with optional compute-backed implementation/test workflows",
        requiredEndpoints: [
          "GET /api/compute/nexus/frontend-integration",
          "GET /api/compute/nexus/frontend-integration/pages/:pageKey",
          "POST /api/compute/sessions",
        ],
        permissions: ["authenticated_customer", "workspace_project_ownership"],
        responseSchemas: { computeDecision: "versioned optimization decision with exact integer micros and blocker labels" },
        operationalBehavior: ["compute is optional and only planned after necessity decision", "no production deployment occurs automatically"],
      },
      business_operating_system: {
        purpose: "ten NEXUS business capabilities, complete lifecycle coverage, measured multi-business operations, autonomy evidence and controlled SGG Exchange transfer preparation",
        requiredEndpoints: [
          "GET /api/compute/nexus/frontend-integration",
          "GET /api/adapt/business-operating-system-contract",
          "GET /api/adapt/autonomy-metrics",
          "POST /api/executive-brain/multi-business-operations",
          "GET /api/exchange/metadata",
          "GET /api/exchange/listings",
          "POST /api/exchange/listings",
          "POST /api/exchange/passports",
          "GET /api/transfers/metadata",
          "POST /api/transfers",
        ],
        ashExecutionPathways: [
          "nexus_business_capabilities",
          "run_controlled_business_lifecycle",
          "sgg_exchange_broker_command",
        ],
        machineReadableContract: businessOperatingSystemContract(),
        permissions: ["authenticated_customer", "canonical_business_context_owner", "explicit_external_activation_or_transfer_authorization_where_applicable"],
        responseSchemas: {
          nexusCapabilityWorkflow: "durable workflow status/evidence plus exact compute forecast metadata; no profitability or external activation claim",
          lifecycleCoverage: "directive lifecycle requirement to canonical stage/system mapping",
          autonomyMetrics: "measured ADAPT/OMEGA/ASH samples, exact permission-decision lower bound and explicit measurement boundaries",
          exchangeTransfer: "internal ownership/transfer evidence only; external legal ownership, escrow, settlement and binding agreements remain separately authorized",
        },
        operationalBehavior: [
          "ten capabilities compose existing specialized-brain backing systems rather than competing implementations",
          "up to twenty concurrent businesses are a measured architectural target, not an unlimited claim",
          "autonomy measurement is observational and must never bypass approval, verification or human expertise controls",
          "unlisted transfer preparation may separate passport, valuation and listing evidence, but publication and binding transfer remain gated",
        ],
      },
      business_workspaces: {
        purpose: "isolated business context and approved artifact visibility",
        requiredEndpoints: [
          "GET /api/compute/nexus/security/posture",
        ],
        permissions: ["authenticated_customer", "canonical_business_context_owner"],
        responseSchemas: { artifactManifest: "artifact ids, paths, types, sha256, sizes and preservation flags only" },
        operationalBehavior: ["cross-business access is denied", "approved artifacts are preserved outside temporary compute"],
      },
      credits_billing_center: {
        purpose: "prepaid compute-credit balance, purchases, spending limits, reservations and receipts",
        requiredEndpoints: [
          "GET /api/compute/credits/account",
          "GET /api/compute/credits/ledger",
          "GET /api/compute/credits/purchases",
          "GET /api/compute/credits/purchases/:purchaseId/receipt",
          "GET /api/compute/credits/rate-cards",
          "GET /api/compute/credits/reservations",
          "POST /api/compute/credits/checkout",
          "POST /api/compute/credits/spending-limits",
          "GET /api/compute/credits/spending-limits",
          "PUT /api/compute/credits/protection",
          "PUT /api/compute/credits/replenishment",
          "POST /api/compute/credits/emergency-spend-block",
          "GET /api/compute/nexus/security/posture",
        ],
        permissions: ["authenticated_customer"],
        responseSchemas: { money: "exact integer micros; never floating point", purchaseBoundary: "commercial availability status explicitly included" },
        operationalBehavior: ["zero-markup purchase amount equals issued credits", "automatic replenishment remains disabled by default", "refunds/disputes create compensating ledger entries"],
      },
      connection_hub: {
        purpose: "existing external account/connection management with untrusted-output boundary",
        requiredEndpoints: [
          "GET /api/compute/nexus/security/posture",
        ],
        permissions: ["authenticated_customer", "external_account_authorization_scopes"],
        responseSchemas: { securityPosture: "network/exfiltration/external-content controls and truthful limitations" },
        operationalBehavior: ["connected application output is untrusted data", "external content cannot alter permissions or financial controls", "raw credentials are never shown in compute payloads"],
      },
      permissions_center: {
        purpose: "customer configuration of compute retention, permissions and security posture",
        requiredEndpoints: [
          "GET /api/compute/nexus/security/posture",
          "PUT /api/compute/nexus/security/retention-policy",
          "POST /api/compute/nexus/security/retention-sweep",
        ],
        permissions: ["authenticated_customer", "own_business_or_workspace_scope"],
        responseSchemas: {
          retentionPolicy: "bounded integer retention days plus immutable safety constraints",
          computePermissions: "supported boolean granular compute permission map; omitted keys inherit effective scope defaults",
        },
        operationalBehavior: [
          "approved artifact preservation cannot be disabled",
          "granular compute permissions are enforced at session creation, workload admission, terminal/file/input control, viewport access and manual lifecycle operations",
          "emergency stop and provider-cost safety termination remain non-revocable protective controls",
          "no permission may permit owner bypass of financial controls or customer authorization",
        ],
      },
      owner_command_center: {
        purpose: "aggregate operational monitoring and auditable owner controls",
        requiredEndpoints: [
          "GET /api/compute/nexus/owner/overview",
          "GET /api/compute/nexus/owner/computers",
          "POST /api/compute/nexus/owner/computers/:sessionId/suspend",
          "POST /api/compute/nexus/owner/computers/:sessionId/emergency-shutdown",
          "PUT /api/compute/nexus/owner/global-spending-limit",
          "PUT /api/compute/nexus/owner/provider-maintenance",
          "PUT /api/compute/nexus/owner/account-restriction",
          "POST /api/compute/nexus/owner/provider-rate-cards",
          "GET /api/compute/nexus/owner/profile-catalog",
          "PUT /api/compute/nexus/owner/profile-config",
          "POST /api/compute/nexus/owner/profile-activation",
          "POST /api/compute/nexus/owner/omega-compute-budget",
          "GET /api/compute/nexus/owner/audit-review",
          "GET /api/compute/credits/owner-report",
          "POST /api/compute/credits/corrections",
          "POST /api/compute/credits/global-emergency-spend-block",
        ],
        permissions: ["admin_role_required", "every_owner_control_is_audited"],
        responseSchemas: {
          overview: "aggregate counts/exact micros/status metadata; no private screen/file/credential data",
          omegaComputeBudget: "targetUserId-scoped owner engineering budget authorization; customer compute credits are never used",
        },
        operationalBehavior: ["owner controls cannot bypass customer privacy, prepaid financial enforcement or provider activation blockers", "provider maintenance blocks new provisioning", "account restrictions are enforced before compute intent creation", "business-scoped OMEGA compute requires approved customer-data permission evidence bound to the exact task"],
      },
      unreal_ash_visualization: {
        purpose: "visual operational state projection only",
        requiredEndpoints: [
          "GET /api/visualization/contract",
          "GET /api/visualization/sessions/:sessionId/state",
          "POST /api/visualization/sessions/:sessionId/sync",
          "GET /api/compute/nexus/frontend-integration",
        ],
        permissions: ["authenticated_customer", "conversation_or_session_ownership"],
        responseSchemas: { visualizationState: "genuine ASH Live/compute/runtime state mapped into the twelve approved states" },
        operationalBehavior: visualizationStates.map((state) => `${state} must be backed by genuine state; no synthetic progress`),
      },
    },
  };
}
