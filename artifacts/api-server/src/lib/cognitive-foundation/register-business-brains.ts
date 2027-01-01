import {
  acquisitionCampaigns,
  businessLifecycleRuns,
  commerceProducts,
  db,
  financialGrowthMissions,
  opportunityReportsTable,
  planningReports,
} from "@workspace/db";
import { registerBrain } from "./brain-registry";
import type { BrainCapability, BrainDefinition, BrainHealthCheckResult, CapabilityStatus } from "./types";

// ASCENSION Phase 05 registrations for business-intelligence brains 07-12.
// These are not empty declarations: each brain has a governed executable
// adapter in business-brain-implementations.ts binding existing operational
// subsystems into the shared invocation contract.

function cap(id: string, name: string, description: string, status: CapabilityStatus = "implemented"): BrainCapability {
  return {
    id,
    name,
    description,
    specSection: "ASCENSION Phase 05",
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
    version: "0.5.0",
    owner: "platform",
    priority: "high",
    confidence: "medium",
    extensionPoints: [],
    specReference: "docs/engineering/ascension/phase05/ascension-engineering-ledger.json",
    ...params,
  };
}

export function businessOperationsBrainDefinition(): BrainDefinition {
  return base({
    name: "business-operations-brain",
    displayName: "Business Operations Brain",
    purpose: "Coordinates controlled sandbox business lifecycle creation and operations workflow instantiation without replacing the underlying lifecycle or operations systems.",
    responsibilities: [
      "Create idempotent sandbox business lifecycles for owned businesses",
      "Create governed operations workflows and mission-scaffold state",
      "Preserve sandbox, approval and ownership boundaries",
    ],
    inputs: ["trusted user/business scope", "business objective", "business model", "idempotency keys"],
    outputs: ["business lifecycle records", "operations workflow records", "stage/step execution scaffolds"],
    dependencies: ["business-lifecycle", "operations-lifecycle", "postgres"],
    capabilities: [
      cap("business-lifecycle-creation", "Business lifecycle creation", "Creates controlled sandbox lifecycle runs with stage scaffolds."),
      cap("operations-workflow-creation", "Operations workflow creation", "Creates governed operations workflows and durable step scaffolds."),
      cap("operations-isolation", "Operations isolation", "Rejects cross-business or cross-user execution scope."),
    ],
    checkHealth: () => probeTable(businessLifecycleRuns, "Business lifecycle"),
  });
}

export function financialIntelligenceBrainDefinition(): BrainDefinition {
  return base({
    name: "financial-intelligence-brain",
    displayName: "Financial Intelligence Brain",
    purpose: "Provides deterministic financial analysis, exact unit economics, scenario modeling and controlled financial-growth mission provisioning without authorizing live money movement.",
    responsibilities: [
      "Analyze measured business profitability and cost sustainability",
      "Normalize controlled financial transactions into the authoritative economy ledger",
      "Calculate exact unit economics, cash flow, refund impact and break-even evidence",
      "Produce deterministic scenario analysis and evidence-based recommendations",
      "Create sandbox financial growth missions with exact-cent budget constraints",
      "Preserve approval and real-money activation boundaries",
    ],
    inputs: ["trusted user/business scope", "exact-cent financial records", "exact-cent budget constraints", "financial objectives"],
    outputs: ["profitability metrics", "deterministic financial analysis", "scenario projections", "governed recommendations", "financial growth missions", "simulated wallets/reservations"],
    dependencies: ["economy-lifecycle", "financial-growth", "deterministic-financial-analysis", "postgres"],
    capabilities: [
      cap("profitability-analysis", "Profitability analysis", "Computes measured revenue, cost and margin intelligence from existing economy records."),
      cap("financial-transaction-normalization", "Financial transaction normalization", "Validates currencies and transaction identifiers, rejects duplicates and records controlled financial transactions in the authoritative economy ledger."),
      cap("deterministic-unit-economics", "Deterministic unit economics", "Calculates exact gross/net revenue, gross profit, contribution margin, CAC, break-even volume, ROAS, refund impact, fees and cash runway without model arithmetic."),
      cap("financial-scenario-modeling", "Financial scenario modeling", "Produces conservative, base and optimistic deterministic projections with explicit assumptions and no income guarantee."),
      cap("financial-approval-governance", "Financial approval governance", "Routes external financial action proposals through approval records and never executes them in the controlled analysis path."),
      cap("financial-mission-provisioning", "Financial mission provisioning", "Creates exact-cent sandbox growth missions and reserve structures."),
      cap("financial-boundary-enforcement", "Financial boundary enforcement", "Keeps live money activation disabled and exact constraints explicit."),
    ],
    checkHealth: () => probeTable(financialGrowthMissions, "Financial growth"),
  });
}

export function ecommerceBrainDefinition(): BrainDefinition {
  return base({
    name: "ecommerce-brain",
    displayName: "E-commerce Brain",
    purpose: "Executes controlled sandbox digital commerce workflows through the existing commerce lifecycle while clearly marking non-real-money evidence.",
    responsibilities: [
      "Prepare owned digital products and customer profiles",
      "Create exact-cent checkout sessions",
      "Execute explicitly sandbox-labeled digital sale completion",
    ],
    inputs: ["trusted user/business scope", "product terms", "customer identity", "exact-cent price", "sandbox payment key"],
    outputs: ["products", "customers", "checkout sessions", "sandbox orders and entitlements"],
    dependencies: ["commerce-lifecycle", "unified-customer-intelligence", "postgres"],
    capabilities: [
      cap("digital-product-preparation", "Digital product preparation", "Creates or validates owned active digital products for controlled commerce."),
      cap("checkout-execution", "Checkout execution", "Creates exact-cent checkouts and completes only explicitly sandbox-labeled payment evidence."),
      cap("commerce-isolation", "Commerce isolation", "Rejects products, customers or businesses outside trusted ownership scope."),
    ],
    checkHealth: () => probeTable(commerceProducts, "Commerce"),
  });
}

export function marketingSalesBrainDefinition(): BrainDefinition {
  return base({
    name: "marketing-sales-brain",
    displayName: "Marketing and Sales Brain",
    purpose: "Prepares controlled organic marketing campaigns, sandbox creative assets and ready-state campaign workflows without external publishing or paid-media execution.",
    responsibilities: [
      "Create owned organic acquisition campaigns",
      "Generate sandbox media/copy job evidence",
      "Attach creatives and prepare campaigns for controlled execution review",
    ],
    inputs: ["trusted user/business scope", "campaign objective", "creative copy", "idempotency keys"],
    outputs: ["acquisition campaigns", "sandbox media jobs", "creative variants", "ready workflow state"],
    dependencies: ["acquisition-lifecycle", "postgres"],
    capabilities: [
      cap("campaign-creation", "Campaign creation", "Creates controlled organic campaign records with exact ownership scope."),
      cap("creative-preparation", "Creative preparation", "Uses typed sandbox media evidence to prepare attachable creative assets."),
      cap("marketing-boundary-enforcement", "Marketing boundary enforcement", "Does not publish externally or execute paid advertising in this phase."),
    ],
    checkHealth: () => probeTable(acquisitionCampaigns, "Acquisition"),
  });
}

export function marketOpportunityBrainDefinition(): BrainDefinition {
  return base({
    name: "market-opportunity-brain",
    displayName: "Market and Opportunity Brain",
    purpose: "Runs deterministic business analysis and opportunity discovery over owned business graph state.",
    responsibilities: [
      "Execute business analysis reports",
      "Detect, score and rank opportunities from measured business state",
      "Persist opportunity evidence for downstream strategy",
    ],
    inputs: ["trusted user/business scope", "business graph state"],
    outputs: ["business analysis reports", "opportunity reports", "ranked opportunity evidence"],
    dependencies: ["business-analysis", "opportunity-discovery", "business-graph", "postgres"],
    capabilities: [
      cap("business-analysis", "Business analysis", "Executes the existing multi-engine analysis orchestrator."),
      cap("opportunity-discovery", "Opportunity discovery", "Executes detection, scoring, ranking and evidence persistence."),
      cap("opportunity-isolation", "Opportunity isolation", "Restricts analysis and discovery to owned business scope."),
    ],
    checkHealth: () => probeTable(opportunityReportsTable, "Opportunity discovery"),
  });
}

export function growthStrategyBrainDefinition(): BrainDefinition {
  return base({
    name: "growth-strategy-brain",
    displayName: "Growth and Strategy Brain",
    purpose: "Builds controlled growth strategy by chaining analysis, opportunities, simulation, decision, strategy and strategic planning evidence for one owned business.",
    responsibilities: [
      "Coordinate deterministic strategic intelligence chain",
      "Persist simulation, decision, strategy and planning evidence",
      "Report incomplete prerequisite chains truthfully",
    ],
    inputs: ["trusted user/business scope", "business analysis/opportunity state"],
    outputs: ["simulation reports", "decision reports", "executive strategies", "strategic plans"],
    dependencies: ["business-analysis", "opportunity-discovery", "future-simulation", "decision-intelligence", "executive-strategy", "strategic-planning", "postgres"],
    capabilities: [
      cap("growth-scenario-chain", "Growth scenario chain", "Runs the existing analysis-to-planning deterministic intelligence chain."),
      cap("strategy-formulation", "Strategy formulation", "Produces persisted executive strategy and strategic planning evidence."),
      cap("growth-isolation", "Growth isolation", "Restricts strategic execution to owned business scope."),
    ],
    checkHealth: () => probeTable(planningReports, "Strategic planning"),
  });
}

export function registerBusinessBrains(): void {
  registerBrain(businessOperationsBrainDefinition());
  registerBrain(financialIntelligenceBrainDefinition());
  registerBrain(ecommerceBrainDefinition());
  registerBrain(marketingSalesBrainDefinition());
  registerBrain(marketOpportunityBrainDefinition());
  registerBrain(growthStrategyBrainDefinition());
}
