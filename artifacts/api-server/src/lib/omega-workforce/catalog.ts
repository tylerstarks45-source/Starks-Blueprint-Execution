export const OMEGA_WORKFORCE_CONTRACT_VERSION = "omega-workforce/v1";

export type OmegaRoleDefinition = {
  roleKey: string;
  name: string;
  responsibility: string;
  capabilities: string[];
  toolPermissions: Record<string, unknown>;
  resourceLimits: Record<string, unknown>;
  repositoryPermissions: Record<string, unknown>;
};

export type OmegaDepartmentDefinition = {
  key: string;
  name: string;
  mission: string;
  domain: string;
  primaryCapability: string;
  toolClass: "engineering" | "research" | "business";
  roles: OmegaRoleDefinition[];
};

function tools(read: string[], write: string[] = [], approvalRequired: string[] = []): Record<string, unknown> {
  return { read, write, approvalRequired, unrestrictedApiProxy: false };
}

function repository(mode: "none" | "read" | "scoped_write"): Record<string, unknown> {
  return {
    mode,
    protectedMerge: false,
    productionDeploy: false,
    destructiveOperations: false,
    requiresOwnerAuthorization: mode !== "none",
    allowedWriteScopes: mode === "scoped_write" ? ["sandbox_artifacts", "proposal_patches"] : [],
    forbiddenScopes: ["protected_branches", "production_infrastructure", "secrets", "customer_data"],
  };
}

function limits(maxCostCents = 25): Record<string, unknown> {
  return { maxConcurrentTasks: 1, maxRuntimeMs: 120000, maxCostCents, maxTokens: 500, continuousModelSession: false };
}

const ENGINEERING_TOOLS = tools(["repo.read", "runtime.telemetry", "artifacts.read"], ["artifact.write"], ["repo.write", "deployment.execute"]);
const RESEARCH_TOOLS = tools(["knowledge.read", "research.read", "browser_intelligence.run"], ["research.write"], ["external_account.operation"]);
const BUSINESS_TOOLS = tools(["business.read", "economy.read", "operations.read"], ["analysis.write"], ["budget.authorize", "publish.execute"]);

function toolSet(kind: OmegaDepartmentDefinition["toolClass"]): Record<string, unknown> {
  return kind === "research" ? RESEARCH_TOOLS : kind === "business" ? BUSINESS_TOOLS : ENGINEERING_TOOLS;
}

const ARCHETYPES = [
  ["strategist", "Strategist", "plans dependency-aware work and bounded execution options", "strategy_planning"],
  ["analyst", "Analyst", "inspects authorized evidence and produces a deterministic analysis", "evidence_analysis"],
  ["implementation-specialist", "Implementation Specialist", "produces sandboxed implementation artifacts or implementation plans", "implementation_planning"],
  ["integration-specialist", "Integration Specialist", "evaluates API-first integration and orchestration seams", "integration_analysis"],
  ["security-risk-reviewer", "Security Risk Reviewer", "reviews least-privilege, privacy, credential and abuse-risk boundaries", "security_risk_review"],
  ["quality-evaluator", "Quality Evaluator", "checks evidence completeness and acceptance criteria coverage", "quality_evaluation"],
  ["telemetry-cost-analyst", "Telemetry Cost Analyst", "tracks observable execution, exact-cent cost attribution and resource usage", "telemetry_cost_analysis"],
  ["recovery-coordinator", "Recovery Coordinator", "classifies failures and coordinates retry, escalation and recovery evidence", "recovery_coordination"],
  ["research-evidence-specialist", "Research Evidence Specialist", "collects or evaluates authorized research evidence without fabrication", "research_evidence"],
  ["review-board", "Review Board", "reviews completed work for correctness, safety and boundary compliance", "quality_review"],
] as const;

const DEPARTMENTS = [
  ["executive-orchestration", "Executive Orchestration", "Decompose objectives, route work, resolve priorities and escalate decisions without replacing ASH or the Executive Brain", "executive orchestration", "workforce_orchestration", "business"],
  ["software-architecture", "Software Architecture", "Inspect authorized software architecture and propose bounded technical designs", "software architecture", "architecture_analysis", "engineering"],
  ["backend-engineering", "Backend Engineering", "Analyze and prototype bounded backend improvements without automatic protected merges or deployment", "backend engineering", "backend_engineering", "engineering"],
  ["frontend-engineering", "Frontend Engineering", "Analyze authorized frontend UX and implementation evidence while visual redesign remains controlled", "frontend engineering", "frontend_engineering", "engineering"],
  ["database-data-engineering", "Database and Data Engineering", "Analyze schema, migrations, data quality and exact evidence boundaries", "database and data engineering", "data_engineering", "engineering"],
  ["ai-agent-engineering", "AI and Agent Engineering", "Govern agent design, model policy and OpenRouter-only inference boundaries", "AI and agent engineering", "agent_engineering", "engineering"],
  ["integration-engineering", "Integration Engineering", "Analyze and coordinate authorized external integrations through official APIs first", "integration engineering", "integration_engineering", "engineering"],
  ["security-engineering", "Security Engineering", "Inspect authorized systems for least-privilege, secret-handling and abuse risks", "security engineering", "security_engineering", "engineering"],
  ["quality-assurance", "Quality Assurance", "Verify execution evidence, regression coverage, acceptance criteria and release safety", "quality assurance", "quality_assurance", "engineering"],
  ["infrastructure-devops", "Infrastructure and DevOps", "Analyze controlled runtime, deployment evidence, observability and recovery without production deployment", "infrastructure and DevOps", "infrastructure_devops", "engineering"],
  ["business-research", "Business Research", "Research authorized topics, markets and business models using governed evidence", "business research", "business_research", "research"],
  ["business-operations", "Business Operations", "Analyze operations, workflows, customer processes and authorized business execution", "business operations", "business_operations", "business"],
  ["financial-revenue-intelligence", "Financial and Revenue Intelligence", "Analyze exact-cent costs, budgets and measured revenue evidence without guaranteeing outcomes", "financial and revenue intelligence", "financial_revenue_intelligence", "business"],
  ["growth-marketing-intelligence", "Growth and Marketing Intelligence", "Analyze authorized growth, acquisition and marketing evidence without external publishing", "growth and marketing intelligence", "growth_marketing_intelligence", "business"],
  ["documentation-governance", "Documentation and Engineering Governance", "Maintain accurate evidence, documentation and engineering governance artifacts", "documentation and engineering governance", "documentation_governance", "engineering"],
] as const;

function makeRole(departmentKey: string, departmentName: string, domain: string, primaryCapability: string, toolClass: OmegaDepartmentDefinition["toolClass"], archetype: typeof ARCHETYPES[number]): OmegaRoleDefinition {
  const [suffix, label, action, archetypeCapability] = archetype;
  const sensitive = suffix === "security-risk-reviewer";
  const implementation = suffix === "implementation-specialist";
  return {
    roleKey: `omega-${departmentKey}-${suffix}`,
    name: `${departmentName} ${label}`,
    responsibility: `${label} for ${domain}: ${action} within owner-authorized scope, resource limits and audit requirements.`,
    capabilities: [primaryCapability, archetypeCapability, `${departmentKey.replace(/-/g, "_")}_operations`],
    toolPermissions: toolSet(toolClass),
    resourceLimits: limits(sensitive ? 30 : 25),
    repositoryPermissions: repository(implementation ? "scoped_write" : toolClass === "engineering" ? "read" : "none"),
  };
}

export const OMEGA_DEPARTMENTS: OmegaDepartmentDefinition[] = DEPARTMENTS.map(([key, name, mission, domain, primaryCapability, toolClass]) => ({
  key,
  name,
  mission,
  domain,
  primaryCapability,
  toolClass,
  roles: ARCHETYPES.map((archetype) => makeRole(key, name, domain, primaryCapability, toolClass, archetype)),
}));

export const OMEGA_DEPARTMENT_COUNT = OMEGA_DEPARTMENTS.length;
export const OMEGA_ROLE_COUNT = OMEGA_DEPARTMENTS.reduce((sum, dept) => sum + dept.roles.length, 0);
export const OMEGA_REVIEW_ROLE_KEY = "omega-quality-assurance-review-board";

if (OMEGA_DEPARTMENT_COUNT !== 15 || OMEGA_ROLE_COUNT !== 150) throw new Error(`OMEGA catalog must define 15 departments and 150 roles; got ${OMEGA_DEPARTMENT_COUNT}/${OMEGA_ROLE_COUNT}`);
if (OMEGA_DEPARTMENTS.some((dept) => dept.roles.length !== 10)) throw new Error("Every OMEGA department must define exactly 10 roles");
if (new Set(OMEGA_DEPARTMENTS.flatMap((dept) => dept.roles.map((item) => item.roleKey))).size !== OMEGA_ROLE_COUNT) throw new Error("OMEGA role keys must be unique");

export function omegaDepartment(key: string): OmegaDepartmentDefinition | undefined {
  return OMEGA_DEPARTMENTS.find((dept) => dept.key === key);
}

export function omegaRole(roleKey: string): (OmegaRoleDefinition & { departmentKey: string }) | undefined {
  for (const dept of OMEGA_DEPARTMENTS) {
    const found = dept.roles.find((item) => item.roleKey === roleKey);
    if (found) return { ...found, departmentKey: dept.key };
  }
  return undefined;
}

export function omegaCatalogMetadata() {
  return {
    contractVersion: OMEGA_WORKFORCE_CONTRACT_VERSION,
    departmentCount: OMEGA_DEPARTMENT_COUNT,
    roleCount: OMEGA_ROLE_COUNT,
    departments: OMEGA_DEPARTMENTS.map((dept) => ({
      key: dept.key,
      name: dept.name,
      mission: dept.mission,
      roleCount: dept.roles.length,
      roles: dept.roles.map((item) => ({ roleKey: item.roleKey, name: item.name, responsibilities: [item.responsibility], capabilities: item.capabilities })),
    })),
  };
}
