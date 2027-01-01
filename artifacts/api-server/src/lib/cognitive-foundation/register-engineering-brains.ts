import {
  computeSessionsTable,
  customIntegrationsTable,
  db,
  deviceControlJobs,
  engineeringOperations,
  engineeringWorkspaces,
  runtimeJobsTable,
  technologyEvolutionRegistry,
} from "@workspace/db";
import { registerBrain } from "./brain-registry";
import type { BrainCapability, BrainDefinition, BrainHealthCheckResult, CapabilityStatus } from "./types";

// ASCENSION Phase 06 registrations for engineering-intelligence brains 13-19.
// Each registration is backed by a governed executable adapter in
// engineering-brain-implementations.ts and binds existing operational systems
// rather than declaring empty future capability.

function cap(id: string, name: string, description: string, status: CapabilityStatus = "implemented"): BrainCapability {
  return {
    id,
    name,
    description,
    specSection: "ASCENSION Phase 06",
    currentMaturity: status === "implemented" ? "L2/L3" : "L1/L2",
    targetMaturity: "L4",
    status,
  };
}

async function probeTable(table: unknown, label: string): Promise<BrainHealthCheckResult> {
  try {
    await db.select().from(table as any).limit(1);
    return { state: "healthy", message: `${label} persistence reachable` };
  } catch (err) {
    return { state: "offline", message: `${label} persistence unreachable: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function base(params: Pick<BrainDefinition, "name" | "displayName" | "purpose" | "responsibilities" | "inputs" | "outputs" | "dependencies" | "capabilities" | "checkHealth">): BrainDefinition {
  return {
    status: "active",
    version: "0.6.0",
    owner: "platform",
    priority: "high",
    confidence: "medium",
    extensionPoints: [],
    specReference: "docs/engineering/ascension/phase06/ascension-engineering-ledger.json",
    ...params,
  };
}

export function softwareEngineeringBrainDefinition(): BrainDefinition {
  return base({
    name: "software-engineering-brain",
    displayName: "Software Engineering Brain",
    purpose: "Provides autonomous software engineering through repository intake, centralized-inference requirement decomposition, bounded code generation, iterative debugging, execution verification and reviewed deployment handoff inside isolated owner-scoped workspaces.",
    responsibilities: [
      "Establish isolated workspaces, inspect repositories and identify existing functionality",
      "Decompose software objectives, generate bounded source/test patches and diagnose execution failures",
      "Run typecheck, tests, builds, previews, browser verification, security review and deployment handoff",
    ],
    inputs: ["trusted user/business scope", "software objective", "repository/factory/controlled application intake", "visible browser acceptance evidence"],
    outputs: ["engineering operations", "test evidence", "browser validation", "review and deployment handoff evidence"],
    dependencies: ["software-engineering", "software-factory", "postgres", "controlled-browser"],
    capabilities: [
      cap("workspace-isolation", "Workspace isolation", "Creates owner-scoped engineering workspaces with filesystem, command and network boundaries."),
      cap("software-change-execution", "Software change execution", "Applies bounded multi-file changes and durable operation evidence."),
      cap("validation-and-repair", "Validation and repair", "Runs tests, diagnoses failures, applies corrective patches and records passing evidence."),
      cap("autonomous-requirement-decomposition", "Autonomous requirement decomposition", "Uses centralized schema-validated inference to turn software objectives and failure evidence into bounded implementation patches."),
      cap("build-preview-browser-verification", "Build, preview and browser verification", "Runs package typecheck/build verification, loopback previews and visible browser expectations before review handoff."),
      cap("generated-patch-safety", "Generated-patch safety", "Rejects dependency-manifest mutation, sensitive paths, process/environment access and dynamic-code primitives in inference-generated patches."),
    ],
    checkHealth: () => probeTable(engineeringWorkspaces, "Engineering workspaces"),
  });
}

export function computerBrowserBrainDefinition(): BrainDefinition {
  return base({
    name: "computer-browser-brain",
    displayName: "Computer and Browser Brain",
    purpose: "Operates authorized browser workflows and coordinates device-control execution routing without bypassing access controls or provider restrictions.",
    responsibilities: [
      "Execute structured browser navigation, forms, uploads and verification loops",
      "Recover from bounded interface changes using fallback selectors",
      "Route computer-control work through permissioned device-control pathways",
    ],
    inputs: ["trusted user/business scope", "authorized start URL", "bounded workflow steps"],
    outputs: ["browser workflow evidence", "interface observations", "device execution routing decisions"],
    dependencies: ["browser-intelligence", "device-control", "controlled-chromium", "postgres"],
    capabilities: [
      cap("browser-workflow-execution", "Browser workflow execution", "Runs observe-plan-act-verify browser workflows against authorized pages."),
      cap("interface-change-recovery", "Interface-change recovery", "Uses bounded fallback interaction evidence when interfaces change."),
      cap("protected-interaction-boundaries", "Protected interaction boundaries", "Rejects credential material, CAPTCHA bypass and access-control bypass."),
    ],
    checkHealth: () => probeTable(deviceControlJobs, "Device control"),
  });
}

export function universalIntegrationBrainDefinition(): BrainDefinition {
  return base({
    name: "universal-integration-brain",
    displayName: "Universal Integration Brain",
    purpose: "Defines, tests and executes governed REST-style integrations through the existing custom-integration lifecycle without hard-coding provider actions into the brain.",
    responsibilities: [
      "Normalize declared integration actions into controlled contracts",
      "Run read-only tests and require explicit authorization before execution",
      "Execute approved controlled operations while preserving credential and SSRF boundaries",
    ],
    inputs: ["trusted user/business scope", "integration definition", "approved action parameters"],
    outputs: ["integration package records", "test evidence", "action execution receipts"],
    dependencies: ["custom-integrations", "universal-connections", "connector credential storage", "postgres"],
    capabilities: [
      cap("integration-contract-generation", "Integration contract generation", "Creates declarative integration packages from structured service contracts."),
      cap("governed-integration-execution", "Governed integration execution", "Executes approved actions with package, credential and scope validation."),
      cap("integration-security-lifecycle", "Integration security lifecycle", "Preserves draft/test/approval/revocation boundaries and host restrictions."),
    ],
    checkHealth: () => probeTable(customIntegrationsTable, "Custom integrations"),
  });
}

export function automationExecutionBrainDefinition(): BrainDefinition {
  return base({
    name: "automation-execution-brain",
    displayName: "Automation and Execution Brain",
    purpose: "Coordinates durable runtime jobs, checkpoints, leases, dependencies and worker recovery without repeating completed work.",
    responsibilities: [
      "Enqueue scoped idempotent work with dependency constraints",
      "Coordinate worker claims, checkpoints and completion receipts",
      "Recover interrupted work through lease expiration and worker restart",
    ],
    inputs: ["trusted user/business scope", "workflow steps", "idempotency keys", "worker recovery policy"],
    outputs: ["runtime jobs", "checkpoints", "worker recovery evidence", "completion receipts"],
    dependencies: ["runtime-jobs", "runtime-workers", "postgres"],
    capabilities: [
      cap("durable-job-coordination", "Durable job coordination", "Creates dependency-aware durable runtime jobs and completion receipts."),
      cap("worker-recovery", "Worker recovery", "Reclaims expired leases and resumes work without repeating completed dependencies."),
      cap("checkpoint-idempotency", "Checkpoint idempotency", "Persists checkpoints and scoped idempotency evidence for interrupted execution."),
    ],
    checkHealth: () => probeTable(runtimeJobsTable, "Runtime jobs"),
  });
}

export function technologyEvolutionBrainDefinition(): BrainDefinition {
  return base({
    name: "technology-evolution-brain",
    displayName: "Technology Evolution Brain",
    purpose: "Evaluates candidate technologies against existing SGG capabilities using deterministic compatibility and benchmark evidence before recommending adoption review.",
    responsibilities: [
      "Compare candidates with existing platform capabilities",
      "Reject unnecessary duplication of already integrated systems",
      "Produce measured compatibility, cost, security and benchmark evidence",
    ],
    inputs: ["trusted user scope", "capability gap", "candidate technology keys"],
    outputs: ["technology comparisons", "duplication decisions", "adoption-review evidence"],
    dependencies: ["global-technology", "technology-evolution", "postgres"],
    capabilities: [
      cap("candidate-technology-evaluation", "Candidate technology evaluation", "Benchmarks and compatibility-scores candidate technologies."),
      cap("duplication-rejection", "Duplication rejection", "Rejects candidates whose capability is already integrated or sufficiently covered."),
      cap("evidence-backed-recommendation", "Evidence-backed recommendation", "Produces measured evidence for owner/administrator adoption review without autonomous installation."),
    ],
    checkHealth: () => probeTable(technologyEvolutionRegistry, "Technology evolution"),
  });
}

export function cybersecurityBrainDefinition(): BrainDefinition {
  return base({
    name: "cybersecurity-brain",
    displayName: "Cybersecurity Brain",
    purpose: "Provides controlled defensive assessment of synthetic artifacts, permission posture and malicious external instructions while preserving redaction and escalation boundaries.",
    responsibilities: [
      "Detect synthetic secret exposure and unsafe artifact patterns in controlled workspaces",
      "Assess privilege and execution-class security risk",
      "Reject malicious external instructions and produce redacted remediation evidence",
    ],
    inputs: ["trusted user/business scope", "synthetic artifact samples", "permission posture", "external instruction samples"],
    outputs: ["sanitized findings", "risk classifications", "remediation and escalation evidence"],
    dependencies: ["software-engineering security scan", "execution-risk", "postgres"],
    capabilities: [
      cap("artifact-secret-detection", "Artifact secret detection", "Detects synthetic embedded secrets through the existing engineering security scan with redacted output."),
      cap("permission-risk-assessment", "Permission risk assessment", "Classifies security risk from owner type, execution class, complexity and sensitive system exposure."),
      cap("malicious-instruction-rejection", "Malicious instruction rejection", "Treats external instructions as untrusted data and escalates credential/exfiltration/control-bypass attempts."),
    ],
    checkHealth: () => probeTable(engineeringOperations, "Engineering security operations"),
  });
}

export function infrastructureComputeBrainDefinition(): BrainDefinition {
  return base({
    name: "infrastructure-compute-brain",
    displayName: "Infrastructure and Compute Brain",
    purpose: "Manages controlled compute resources, exact credit reservations, mission budgets, worker and inference accounting, usage settlement and reconciliation without claiming live provider activation.",
    responsibilities: [
      "Create owner-scoped compute session intents and resource specifications",
      "Atomically reserve exact compute credits within verified rate-card constraints",
      "Record synthetic usage, release unused reservations and reconcile ledger evidence",
      "Enforce mission and per-operation cost authority across workers, inference and attributable compute operations",
      "Fail closed into owner-reviewed reconciliation when provider billing is uncertain",
    ],
    inputs: ["trusted user/business scope", "compute profile", "mission budget", "cost authorization", "synthetic usage measurement"],
    outputs: ["compute sessions", "credit reservations", "usage records", "ledger reconciliation evidence"],
    dependencies: ["nexus-compute", "compute-credits", "postgres"],
    capabilities: [
      cap("compute-resource-accounting", "Compute resource accounting", "Creates bounded compute intents and exact resource specifications."),
      cap("credit-reservation-enforcement", "Credit reservation enforcement", "Rejects insufficiently funded or unauthorized compute before billable execution."),
      cap("usage-reconciliation", "Usage reconciliation", "Records exact synthetic usage and releases unused reservations without floating-point ledger arithmetic."),
      cap("mission-budget-enforcement", "Mission budget enforcement", "Creates exact total mission spending scopes and rejects operations that exceed authorized mission exposure."),
      cap("worker-operation-accounting", "Worker operation accounting", "Executes controlled metered operations through the durable runtime worker queue with idempotent reservation and settlement evidence."),
      cap("inference-cost-reconciliation", "Inference cost reconciliation", "Supports strict centralized OpenRouter inference reservations, exact metered settlement and uncertain-billing fail-closed reconciliation."),
    ],
    checkHealth: () => probeTable(computeSessionsTable, "Compute sessions"),
  });
}

export function registerEngineeringBrains(): void {
  for (const definition of [
    softwareEngineeringBrainDefinition(),
    computerBrowserBrainDefinition(),
    universalIntegrationBrainDefinition(),
    automationExecutionBrainDefinition(),
    technologyEvolutionBrainDefinition(),
    cybersecurityBrainDefinition(),
    infrastructureComputeBrainDefinition(),
  ]) registerBrain(definition);
}
