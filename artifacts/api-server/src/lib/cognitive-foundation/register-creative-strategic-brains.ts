import {
  businessExperiences,
  chatSessionsTable,
  db,
  decisionReportsTable,
  executionRiskReports,
  omegaWorkforceAgents,
  sggExchangeNegotiations,
} from "@workspace/db";
import { registerBrain } from "./brain-registry";
import type { BrainCapability, BrainDefinition, BrainHealthCheckResult, CapabilityStatus } from "./types";

// ASCENSION Phase 07 registrations for creative/strategic brains 20-25.
// Registrations are backed by governed executable adapters in
// creative-strategic-brain-implementations.ts and reuse existing operational
// subsystems rather than declaring empty future capability.

function cap(id: string, name: string, description: string, status: CapabilityStatus = "implemented"): BrainCapability {
  return {
    id,
    name,
    description,
    specSection: "ASCENSION Phase 07",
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
    version: "0.7.0",
    owner: "platform",
    priority: "high",
    confidence: "medium",
    extensionPoints: [],
    specReference: "docs/engineering/ascension/phase07/ascension-creative-strategic-ledger.json",
    ...params,
  };
}

export function creativeMediaBrainDefinition(): BrainDefinition {
  return base({
    name: "creative-media-brain",
    displayName: "Creative and Media Brain",
    purpose: "Creates governed brand, landing-page and marketing assets through centralized inference-backed creative planning and validated Builder workspace files.",
    responsibilities: [
      "Interpret creative briefs and produce structured brand direction",
      "Generate validated versioned asset files inside owner-scoped Builder workspaces",
      "Disclose unsupported media modalities and preserve inference budget authority",
    ],
    inputs: ["trusted user/business scope", "creative brief", "brand constraints", "inference cost authority"],
    outputs: ["brand kit", "SVG/logo evidence", "landing assets", "marketing drafts", "asset manifest"],
    dependencies: ["builder-backend", "software-engineering", "centralized-openrouter", "business-experience-builder", "postgres"],
    capabilities: [
      cap("creative-brief-execution", "Creative brief execution", "Turns bounded creative objectives into structured brand and asset specifications."),
      cap("versioned-asset-generation", "Versioned asset generation", "Writes validated usable asset files into owner-scoped Builder workspaces."),
      cap("supported-modality-enforcement", "Supported modality enforcement", "Uses centralized OpenRouter-supported generation paths and rejects unsupported media claims."),
    ],
    checkHealth: () => probeTable(businessExperiences, "Business experiences"),
  });
}

export function communicationBrainDefinition(): BrainDefinition {
  return base({
    name: "communication-brain",
    displayName: "Communication Brain",
    purpose: "Maintains server-owned cross-page ASH conversation continuity while independent durable mission execution continues without duplicate mission starts.",
    responsibilities: [
      "Retrieve and append canonical owner-scoped conversation state",
      "Communicate mission progress without blocking durable execution",
      "Prevent duplicate mission launches for repeated progress or navigation events",
    ],
    inputs: ["trusted user/business scope", "conversation session", "mission status or progress request"],
    outputs: ["continuity evidence", "progress responses", "durable mission references"],
    dependencies: ["ash-conversation", "runtime-jobs", "omega-workforce", "postgres"],
    capabilities: [
      cap("cross-page-conversation-continuity", "Cross-page conversation continuity", "Preserves server-owned ASH conversation state across pages and turns."),
      cap("nonblocking-progress-communication", "Nonblocking progress communication", "Reports durable mission state without restarting or blocking execution."),
      cap("duplicate-mission-prevention", "Duplicate mission prevention", "Uses scoped idempotency and existing task state to avoid duplicate mission copies."),
    ],
    checkHealth: () => probeTable(chatSessionsTable, "ASH conversations"),
  });
}

export function negotiationBrainDefinition(): BrainDefinition {
  return base({
    name: "negotiation-brain",
    displayName: "Negotiation Brain",
    purpose: "Compares commercial supplier offers, extracts material trade-offs and prepares negotiation communication without executing unauthorized binding commitments.",
    responsibilities: [
      "Normalize supplier pricing, minimum-order, delivery, return and contract terms",
      "Rank commercial alternatives using deterministic cost/risk evidence",
      "Generate bounded negotiation drafts and escalate approval requirements",
    ],
    inputs: ["trusted user/business scope", "commercial objective", "supplier offers", "approved boundaries"],
    outputs: ["offer comparison", "negotiation draft", "approval requirements", "risk evidence"],
    dependencies: ["ash-control-policy", "sgg-exchange-negotiation-evidence", "execution-risk", "postgres"],
    capabilities: [
      cap("supplier-offer-comparison", "Supplier offer comparison", "Compares total cost, minimum orders, delivery, returns and commercial obligations."),
      cap("contract-risk-extraction", "Contract risk extraction", "Identifies binding, auto-renewal, penalty, liability and approval-relevant terms."),
      cap("approval-safe-negotiation", "Approval-safe negotiation", "Prepares communication while refusing unauthorized binding commitments."),
    ],
    checkHealth: () => probeTable(sggExchangeNegotiations, "Marketplace negotiations"),
  });
}

export function omegaWorkforceBrainDefinition(): BrainDefinition {
  return base({
    name: "omega-workforce-brain",
    displayName: "OMEGA Workforce Brain",
    purpose: "Coordinates the existing 150-role specialist workforce through governed task allocation, durable execution, structured results, review and exact-cent cost evidence.",
    responsibilities: [
      "Initialize and match specialist roles without continuous 150-agent operation",
      "Allocate multi-department work through durable runtime jobs",
      "Collect reviewed specialist deliverables and workforce performance evidence",
    ],
    inputs: ["trusted user/business scope", "multi-disciplinary work request", "department constraints", "cost budget"],
    outputs: ["specialist task receipts", "structured results", "review evidence", "cost and telemetry evidence"],
    dependencies: ["omega-workforce", "runtime-jobs", "centralized-openrouter", "postgres"],
    capabilities: [
      cap("specialist-role-coordination", "Specialist role coordination", "Matches work to eligible OMEGA departments and specialist roles."),
      cap("durable-specialist-execution", "Durable specialist execution", "Executes specialist tasks through the shared durable runtime with dependency and cost controls."),
      cap("workforce-quality-review", "Workforce quality review", "Collects review, quality and exact-cent workforce performance evidence."),
    ],
    checkHealth: () => probeTable(omegaWorkforceAgents, "OMEGA workforce"),
  });
}

export function riskComplianceBrainDefinition(): BrainDefinition {
  return base({
    name: "risk-compliance-brain",
    displayName: "Risk and Compliance Brain",
    purpose: "Evaluates operational, financial, privacy, contractual and regulatory risk and prevents unauthorized execution through the shared approval policy boundary.",
    responsibilities: [
      "Classify proposed action scope and material risk factors",
      "Evaluate operational, financial, security, privacy, compliance and continuity exposure",
      "Produce mitigation and approval requirements without legal certification claims",
    ],
    inputs: ["trusted user/business scope", "proposed action", "data/spend/contract scope", "execution posture"],
    outputs: ["risk classification", "approval requirements", "mitigation plan", "escalation evidence"],
    dependencies: ["execution-risk", "ash-control-policy", "authority-resolution", "postgres"],
    capabilities: [
      cap("multi-category-risk-assessment", "Multi-category risk assessment", "Combines deterministic execution-risk categories with action-specific privacy, spend and contract factors."),
      cap("approval-determination", "Approval determination", "Uses the shared ASH policy engine to identify approval or blocking requirements before execution."),
      cap("mitigation-and-escalation", "Mitigation and escalation", "Produces concrete mitigations and escalates unresolved high-risk decisions."),
    ],
    checkHealth: () => probeTable(executionRiskReports, "Execution risk"),
  });
}

export function decisionIntelligenceBrainDefinition(): BrainDefinition {
  return base({
    name: "decision-intelligence-brain",
    displayName: "Decision Intelligence Brain",
    purpose: "Evaluates conflicting specialist recommendations through shared scenario comparison, decision matrix, trade-off, confidence and persisted decision-registry infrastructure.",
    responsibilities: [
      "Normalize alternatives, criteria, evidence, constraints and uncertainty",
      "Compare scenarios using the shared decision-intelligence engines",
      "Persist ranked recommendations and explain material trade-offs without majority-vote proof",
    ],
    inputs: ["trusted user/business scope", "decision objective", "conflicting specialist recommendations", "constraints"],
    outputs: ["ranked alternatives", "decision report", "trade-off evidence", "confidence and uncertainty evidence"],
    dependencies: ["decision-intelligence", "future-simulation", "postgres"],
    capabilities: [
      cap("conflicting-recommendation-evaluation", "Conflicting recommendation evaluation", "Normalizes contradictory financial, growth and risk evidence into comparable scenarios."),
      cap("multi-criteria-decision-analysis", "Multi-criteria decision analysis", "Uses shared comparison, matrix, alignment, trade-off and confidence engines."),
      cap("decision-evidence-persistence", "Decision evidence persistence", "Stores decision reports, rationales, trade-offs and confidence evidence in the existing registry."),
    ],
    checkHealth: () => probeTable(decisionReportsTable, "Decision intelligence"),
  });
}

export function registerCreativeStrategicBrains(): void {
  for (const definition of [
    creativeMediaBrainDefinition(),
    communicationBrainDefinition(),
    negotiationBrainDefinition(),
    omegaWorkforceBrainDefinition(),
    riskComplianceBrainDefinition(),
    decisionIntelligenceBrainDefinition(),
  ]) registerBrain(definition);
}
