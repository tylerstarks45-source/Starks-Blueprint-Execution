import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import {
  COGNITIVE_TELEMETRY_EVENT_TYPES,
  initializeCognitiveFoundation,
  helixBrainImplementations,
  listBrains,
  listExtensionPoints,
} from "../cognitive-foundation";
import { ALL_TOOL_DEFS, MISSION_TOOL_NAMES, getTool } from "../ash-agent/tools";
import { JOB_STATUSES, JOB_TYPES, RUNTIME_JOB_EVENT_TYPES } from "../runtime/jobs";
import { ASH_LIVE_SERVER_EVENT_TYPES, REALTIME_EVENT_CONTRACTS } from "../realtime-events";
import { certificationFrameworkMetadata } from "../certification-framework";
import { NEXUS_ADVANCED_CAPABILITY_KEYS } from "../nexus/business-capabilities";

export const ASCENSION_BACKEND_CERTIFICATION_VERSION = "ascension.backend-certification.v1";

interface BrainCertificationRequirement {
  brainId: string;
  acceptanceEvidence: string[];
}

const test = (name: string) => `artifacts/api-server/src/__tests__/${name}`;

const BRAIN_FRONTEND_PLACEMENTS: Record<string, string[]> = {
  "executive-brain": ["ASH Intelligence"],
  "planning-engine": ["ASH Intelligence"],
  "validation-engine": ["ASH Intelligence"],
  "research-knowledge-engine": ["ASH Intelligence"],
  "memory-engine": ["ASH Intelligence"],
  "self-improving-brain": ["ASH Intelligence"],
  "business-operations-brain": ["Business Operations", "Individual Business Workspace"],
  "financial-intelligence-brain": ["Financial Missions"],
  "ecommerce-brain": ["Business Operations"],
  "marketing-sales-brain": ["Business Operations"],
  "market-opportunity-brain": ["Empire", "Main Dashboard"],
  "growth-strategy-brain": ["Empire"],
  "software-engineering-brain": ["Builder"],
  "computer-browser-brain": ["ASH Device Control Center", "ASH Browser Intelligence"],
  "universal-integration-brain": ["Universal Connections Hub"],
  "automation-execution-brain": ["Business Operations", "Main Dashboard"],
  "technology-evolution-brain": ["ASH Intelligence"],
  "cybersecurity-brain": ["Owner Administration"],
  "infrastructure-compute-brain": ["Main Dashboard", "ASH Device Control Center", "Financial Missions"],
  "creative-media-brain": ["Builder", "Business Operations"],
  "communication-brain": ["ASH Intelligence"],
  "negotiation-brain": ["SGG Exchange"],
  "omega-workforce-brain": ["ASH Intelligence"],
  "risk-compliance-brain": ["Owner Administration"],
  "decision-intelligence-brain": ["ASH Intelligence"],
};

function frontendPlacementForBrain(brainId: string): string[] {
  return BRAIN_FRONTEND_PLACEMENTS[brainId] ?? ["ASH Intelligence"];
}

export const ASCENSION_REQUIRED_BRAINS: BrainCertificationRequirement[] = [
  { brainId: "executive-brain", acceptanceEvidence: [test("ascension-phase04-core-brains.test.ts"), test("ascension-final-phasef-brain-completion.test.ts")] },
  { brainId: "planning-engine", acceptanceEvidence: [test("ascension-phase04-core-brains.test.ts"), test("ascension-final-phasef-brain-completion.test.ts")] },
  { brainId: "validation-engine", acceptanceEvidence: [test("ascension-phase04-core-brains.test.ts"), test("ascension-final-phasef-brain-completion.test.ts")] },
  { brainId: "research-knowledge-engine", acceptanceEvidence: [test("ascension-phase04-core-brains.test.ts"), test("ascension-final-phasef-brain-completion.test.ts")] },
  { brainId: "memory-engine", acceptanceEvidence: [test("ascension-phase04-core-brains.test.ts"), test("ascension-phase09-memory-learning.test.ts"), test("ascension-final-phasef-brain-completion.test.ts")] },
  { brainId: "self-improving-brain", acceptanceEvidence: [test("ascension-phase04-core-brains.test.ts"), test("ascension-phase09-memory-learning.test.ts"), test("ascension-final-phasef-brain-completion.test.ts")] },
  { brainId: "business-operations-brain", acceptanceEvidence: [test("ascension-phase05-business-brains.test.ts"), test("ascension-phase18-business-lifecycle.test.ts"), test("ascension-phase19-multi-business.test.ts")] },
  { brainId: "financial-intelligence-brain", acceptanceEvidence: [test("ascension-phase05-business-brains.test.ts"), test("ascension-phase21-financial-intelligence.test.ts")] },
  { brainId: "ecommerce-brain", acceptanceEvidence: [test("ascension-phase05-business-brains.test.ts"), test("phase8-commerce.test.ts")] },
  { brainId: "marketing-sales-brain", acceptanceEvidence: [test("ascension-phase05-business-brains.test.ts"), test("ascension-phase23-creative-marketing.test.ts")] },
  { brainId: "market-opportunity-brain", acceptanceEvidence: [test("ascension-phase05-business-brains.test.ts")] },
  { brainId: "growth-strategy-brain", acceptanceEvidence: [test("ascension-phase05-business-brains.test.ts")] },
  { brainId: "software-engineering-brain", acceptanceEvidence: [test("ascension-phase06-engineering-brains.test.ts"), test("ascension-phase15-apex-autonomous-software.test.ts")] },
  { brainId: "computer-browser-brain", acceptanceEvidence: [test("ascension-phase06-engineering-brains.test.ts"), test("ascension-phase14-computer-browser.test.ts")] },
  { brainId: "universal-integration-brain", acceptanceEvidence: [test("ascension-phase06-engineering-brains.test.ts"), test("project-adapt-unfamiliar-platform-e2e.test.ts"), test("ascension-phase13-mcp.test.ts")] },
  { brainId: "automation-execution-brain", acceptanceEvidence: [test("ascension-phase06-engineering-brains.test.ts"), test("ascension-phase16-durable-execution.test.ts")] },
  { brainId: "technology-evolution-brain", acceptanceEvidence: [test("ascension-phase06-engineering-brains.test.ts"), test("ascension-phase11-evolution-technology.test.ts")] },
  { brainId: "cybersecurity-brain", acceptanceEvidence: [test("ascension-phase06-engineering-brains.test.ts")] },
  { brainId: "infrastructure-compute-brain", acceptanceEvidence: [test("ascension-phase06-engineering-brains.test.ts"), test("ascension-phase20-nexus.test.ts")] },
  { brainId: "creative-media-brain", acceptanceEvidence: [test("ascension-phase07-creative-strategic-brains.test.ts"), test("ascension-phase23-creative-marketing.test.ts")] },
  { brainId: "communication-brain", acceptanceEvidence: [test("ascension-phase07-creative-strategic-brains.test.ts")] },
  { brainId: "negotiation-brain", acceptanceEvidence: [test("ascension-phase07-creative-strategic-brains.test.ts"), test("ascension-phase22-sgg-exchange.test.ts")] },
  { brainId: "omega-workforce-brain", acceptanceEvidence: [test("ascension-phase07-creative-strategic-brains.test.ts"), test("ascension-phase17-omega-workforce.test.ts")] },
  { brainId: "risk-compliance-brain", acceptanceEvidence: [test("ascension-phase07-creative-strategic-brains.test.ts")] },
  { brainId: "decision-intelligence-brain", acceptanceEvidence: [test("ascension-phase07-creative-strategic-brains.test.ts")] },
];

interface OperationalSubsystemRequirement {
  id: string;
  layer: string;
  purpose: string;
  implementationPaths: string[];
  acceptanceEvidence: string[];
}

export const ASCENSION_OPERATIONAL_SUBSYSTEMS: OperationalSubsystemRequirement[] = [
  {
    id: "canonical-architectural-consolidation",
    layer: "C/E/G/H — canonical architecture composition and execution authority",
    purpose: "Canonical executable planning, memory access, integration responsibility, factory production, durable execution and computer/browser/device plane consolidation with compatibility facades and duplicate-path validation.",
    implementationPaths: ["artifacts/api-server/src/lib/architectural-consolidation/index.ts"],
    acceptanceEvidence: [test("ascension-final-phaseb-architectural-consolidation.test.ts")],
  },
  {
    id: "canonical-capability-governance",
    layer: "E — shared intelligence infrastructure",
    purpose: "Authoritative typed capability inventory, alias-safe discovery, reuse-before-build decisions, registration, validation and duplicate-prevention governance.",
    implementationPaths: ["artifacts/api-server/src/lib/canonical-capabilities/index.ts", "artifacts/api-server/src/routes/capabilities.ts", "lib/db/src/schema/canonical_capabilities.ts"],
    acceptanceEvidence: [test("ascension-final-phasea-canonical-capabilities.test.ts")],
  },
  {
    id: "centralized-openrouter-gateway",
    layer: "E — shared intelligence infrastructure",
    purpose: "Centralized governed inference, media modality enforcement, cost accounting and provider-boundary enforcement.",
    implementationPaths: ["artifacts/api-server/src/lib/openrouter.ts", "artifacts/api-server/src/lib/openrouter-media.ts"],
    acceptanceEvidence: [test("ascension-phase03-gateway.test.ts"), test("openrouter-infrastructure.test.ts"), test("openrouter-media.test.ts")],
  },
  {
    id: "helix-cognitive-orchestration",
    layer: "C — HELIX cognitive orchestration",
    purpose: "Brain discovery, multi-specialist task execution, dependency waves, conflict evidence and learning feedback.",
    implementationPaths: ["artifacts/api-server/src/lib/cognitive-foundation/helix-orchestrator.ts"],
    acceptanceEvidence: [test("ascension-phase08-helix-extensions.test.ts")],
  },
  {
    id: "shared-memory-learning",
    layer: "E — shared intelligence infrastructure",
    purpose: "Governed memory retrieval, write scopes, learning evidence and measured-improvement loops.",
    implementationPaths: ["artifacts/api-server/src/lib/memory-engine/index.ts", "artifacts/api-server/src/lib/learning-lifecycle/index.ts", "artifacts/api-server/src/lib/cognitive-foundation/cognitive-memory.ts"],
    acceptanceEvidence: [test("ascension-phase09-memory-learning.test.ts")],
  },
  {
    id: "unified-tool-and-brain-execution",
    layer: "D/F — specialized brains and operational authority",
    purpose: "Schema-validated governed brain invocation, authority enforcement, specialist expansion and standardized envelopes.",
    implementationPaths: ["artifacts/api-server/src/lib/cognitive-foundation/brain-invocation.ts", "artifacts/api-server/src/lib/cognitive-foundation/specialist-expansion.ts"],
    acceptanceEvidence: [test("ascension-phase10-unified-tools.test.ts")],
  },
  {
    id: "apex-autonomous-software",
    layer: "H — operational systems",
    purpose: "Controlled autonomous software engineering with actual file, command, test and browser verification boundaries.",
    implementationPaths: ["artifacts/api-server/src/lib/apex/index.ts", "artifacts/api-server/src/lib/apex/software-engineering-autonomy.ts"],
    acceptanceEvidence: [test("ascension-phase15-apex-autonomous-software.test.ts")],
  },
  {
    id: "adapt-governed-integrations",
    layer: "H — operational systems",
    purpose: "Unfamiliar-platform discovery, governed connector preparation, execution and learning.",
    implementationPaths: ["artifacts/api-server/src/lib/adapt/index.ts"],
    acceptanceEvidence: [test("project-adapt-unfamiliar-platform-e2e.test.ts"), test("project-adapt-execution.test.ts")],
  },
  {
    id: "governed-mcp-execution",
    layer: "H/I — operational systems and external environment",
    purpose: "Pinned MCP server/tool execution with credential fingerprint binding, quarantine and audit evidence.",
    implementationPaths: ["artifacts/api-server/src/lib/mcp/index.ts"],
    acceptanceEvidence: [test("ascension-phase13-mcp.test.ts")],
  },
  {
    id: "computer-browser-operation",
    layer: "H/I — operational systems and external environment",
    purpose: "Persistent controlled browser/device execution, checkpoints, recovery and intervention boundaries.",
    implementationPaths: ["artifacts/api-server/src/lib/computer-browser-operation/index.ts"],
    acceptanceEvidence: [test("ascension-phase14-computer-browser.test.ts")],
  },
  {
    id: "durable-runtime-execution",
    layer: "G — durable execution",
    purpose: "Mission/job queues, leases, dependency completion, checkpoints, retries, cancellation and recovery.",
    implementationPaths: ["artifacts/api-server/src/lib/runtime/jobs.ts", "artifacts/api-server/src/lib/runtime/worker.ts", "artifacts/api-server/src/lib/runtime/scheduler.ts", "artifacts/api-server/src/lib/runtime/durable-workflows.ts"],
    acceptanceEvidence: [test("ascension-phase16-durable-execution.test.ts"), test("runtime-durable-execution.test.ts"), test("runtime-job-retry.test.ts")],
  },
  {
    id: "omega-workforce",
    layer: "H — operational systems",
    purpose: "Governed specialist workforce coordination, execution, review and cost accounting.",
    implementationPaths: ["artifacts/api-server/src/lib/omega-workforce/index.ts", "artifacts/api-server/src/lib/omega-workforce/project-execution.ts"],
    acceptanceEvidence: [test("ascension-phase17-omega-workforce.test.ts"), test("phase38-omega-workforce.test.ts")],
  },
  {
    id: "business-lifecycle",
    layer: "H — operational systems",
    purpose: "Controlled business creation and lifecycle execution from research through generated operational assets.",
    implementationPaths: ["artifacts/api-server/src/lib/business-lifecycle/index.ts", "artifacts/api-server/src/lib/business-lifecycle/controlled-end-to-end.ts"],
    acceptanceEvidence: [test("ascension-phase18-business-lifecycle.test.ts")],
  },
  {
    id: "multi-business-isolation",
    layer: "F/H — operational authority and systems",
    purpose: "Concurrent controlled business workload execution with ownership, credential, financial and resource isolation.",
    implementationPaths: ["artifacts/api-server/src/lib/business-lifecycle/multi-business-operations.ts"],
    acceptanceEvidence: [test("ascension-phase19-multi-business.test.ts")],
  },
  {
    id: "nexus-compute-accounting",
    layer: "H/F — operational systems and authority",
    purpose: "Exact compute-credit accounting, bounded reservations, strict customer inference/media authorization, platform-funded inference budgets, reconciliation and unauthorized-spend rejection.",
    implementationPaths: ["artifacts/api-server/src/lib/compute/index.ts", "artifacts/api-server/src/lib/compute/nexus-metered-operation.ts", "artifacts/api-server/src/lib/compute/credits.ts", "artifacts/api-server/src/lib/compute/platform-funding.ts", "artifacts/api-server/src/lib/openrouter.ts", "artifacts/api-server/src/lib/openrouter-media.ts"],
    acceptanceEvidence: [test("ascension-phase20-nexus.test.ts"), test("ascension-final-phasec-strict-accounting.test.ts"), test("openrouter-media.test.ts")],
  },
  {
    id: "financial-economic-intelligence",
    layer: "H — operational systems",
    purpose: "Deterministic financial ledger analysis, exact-cent projections, approvals and non-guaranteed recommendations.",
    implementationPaths: ["artifacts/api-server/src/lib/financial-growth/index.ts"],
    acceptanceEvidence: [test("ascension-phase21-financial-intelligence.test.ts"), test("phase35-financial-growth.test.ts")],
  },
  {
    id: "commerce-and-business-operations",
    layer: "H — operational systems",
    purpose: "Sandbox commerce, customer operations, business workflows and recurring operating procedures.",
    implementationPaths: ["artifacts/api-server/src/lib/commerce-lifecycle/index.ts", "artifacts/api-server/src/lib/operations-lifecycle/index.ts"],
    acceptanceEvidence: [test("phase8-commerce.test.ts"), test("phase10-operations.test.ts"), test("commerce-isolation.test.ts")],
  },
  {
    id: "studio-media-and-creative-assets",
    layer: "A/H — user interaction and operational systems",
    purpose: "Studio generated-file surfaces, centralized media modality boundaries and verified creative assets.",
    implementationPaths: ["artifacts/api-server/src/routes/media-gen.ts", "artifacts/api-server/src/lib/creative-marketing/integration.ts"],
    acceptanceEvidence: [test("openrouter-media.test.ts"), test("media-store.test.ts"), test("ascension-phase23-creative-marketing.test.ts")],
  },
  {
    id: "marketing-acquisition",
    layer: "H — operational systems",
    purpose: "Controlled draft-only marketing preparation, audience configuration, internal measurement and immutable acquisition events.",
    implementationPaths: ["artifacts/api-server/src/lib/acquisition-lifecycle/index.ts", "artifacts/api-server/src/lib/creative-marketing/workflow.ts"],
    acceptanceEvidence: [test("ascension-phase23-creative-marketing.test.ts"), test("phase9-acquisition.test.ts")],
  },
  {
    id: "sgg-exchange-and-secure-transfers",
    layer: "H — operational systems",
    purpose: "Controlled marketplace transaction preparation and governed ownership-transfer lifecycle evidence.",
    implementationPaths: ["artifacts/api-server/src/lib/sgg-exchange/index.ts", "artifacts/api-server/src/lib/secure-transfers/index.ts"],
    acceptanceEvidence: [test("ascension-phase22-sgg-exchange.test.ts"), test("phase40-sgg-exchange.test.ts"), test("phase41-secure-transfers.test.ts")],
  },
  {
    id: "device-operations",
    layer: "H/I — operational systems and external environment",
    purpose: "Permissioned device-control delegation, compute sessions and explicit intervention boundaries.",
    implementationPaths: ["artifacts/api-server/src/lib/device-control/index.ts", "artifacts/api-server/src/lib/computer-browser-operation/index.ts"],
    acceptanceEvidence: [test("ascension-phase14-computer-browser.test.ts"), test("phase21-device-control.test.ts")],
  },
  {
    id: "builder-backend",
    layer: "A/H — user interaction and operational systems",
    purpose: "Real Builder projects, files, execution evidence, validation, review and ASH interaction surfaces.",
    implementationPaths: ["artifacts/api-server/src/lib/builder-backend/index.ts"],
    acceptanceEvidence: [test("phase30-builder-backend.test.ts"), test("builder-runtime-isolation.test.ts")],
  },
  {
    id: "authentication-authorization-security",
    layer: "F — operational authority",
    purpose: "Authenticated user scope, active membership enforcement, security middleware and route authorization controls.",
    implementationPaths: ["artifacts/api-server/src/lib/auth.ts", "artifacts/api-server/src/middlewares/security.ts"],
    acceptanceEvidence: [test("route-auth-sweep.test.ts"), test("security-hardening.test.ts")],
  },
  {
    id: "frontend-contract-integration",
    layer: "A — user interaction",
    purpose: "Complete backend-to-frontend operation placement, loading/error/empty states, approvals, execution status and generated clients.",
    implementationPaths: ["docs/engineering/titan/phase43-capability-map.json", "docs/engineering/titan/phase43-frontend-contracts.md", "lib/api-spec/openapi.yaml"],
    acceptanceEvidence: [test("phase43-contract-mapping.test.ts")],
  },
  {
    id: "universal-intelligence",
    layer: "E/H — distributed capability acquisition and application intelligence",
    purpose: "Mission-level knowledge reuse, acquisition planning, controlled execution, validation and measured learning across unfamiliar capability domains.",
    implementationPaths: ["artifacts/api-server/src/lib/universal-intelligence/index.ts", "artifacts/api-server/src/lib/universal-intelligence/contract.ts"],
    acceptanceEvidence: [test("ascension-final-phasee-universal-intelligence.test.ts")],
  },
  {
    id: "autonomous-capability-creation",
    layer: "E/H — governed capability expansion",
    purpose: "Reuse-before-build governance plus controlled new capability generation, validation and registration without uncontrolled duplication.",
    implementationPaths: ["artifacts/api-server/src/lib/universal-intelligence/index.ts", "artifacts/api-server/src/lib/canonical-capabilities/index.ts", "artifacts/api-server/src/lib/software-factory/index.ts"],
    acceptanceEvidence: [test("ascension-final-phasee-universal-intelligence.test.ts"), test("ascension-final-phasea-canonical-capabilities.test.ts")],
  },
  {
    id: "cross-mission-learning",
    layer: "E — governed memory and measured improvement",
    purpose: "Measured mission outcomes, reusable evidence, controlled knowledge persistence and subsequent mission improvement without fabricated outcomes.",
    implementationPaths: ["artifacts/api-server/src/lib/learning-lifecycle/index.ts", "artifacts/api-server/src/lib/memory-engine/index.ts", "artifacts/api-server/src/lib/universal-intelligence/index.ts"],
    acceptanceEvidence: [test("ascension-phase09-memory-learning.test.ts"), test("ascension-final-phasee-universal-intelligence.test.ts")],
  },
  {
    id: "nexus-business-operating-system",
    layer: "H — business operating system",
    purpose: "Ten NEXUS business capabilities, lifecycle coverage, multi-business operating controls, autonomy measurement and SGG Exchange composition.",
    implementationPaths: ["artifacts/api-server/src/lib/nexus/business-capabilities.ts", "artifacts/api-server/src/lib/nexus/business-operating-system.ts"],
    acceptanceEvidence: [test("ascension-final-phaseh-business-operating-system.test.ts")],
  },
  {
    id: "builder-landing-page-publication",
    layer: "A/H — Builder publication contract",
    purpose: "Owned governed landing-page publication-state transitions with audit evidence, validation, zero-compute accounting truth and no external deployment claim.",
    implementationPaths: ["artifacts/api-server/src/lib/landing-page-publishing/index.ts", "artifacts/api-server/src/routes/landing-pages.ts"],
    acceptanceEvidence: [test("ascension-final-phasei-backend-contracts.test.ts")],
  },
  {
    id: "unified-certification-profiles",
    layer: "F — certification governance",
    purpose: "Versioned shared certification framework preserving TITAN legacy, ASCENSION 25-brain and launch-hardening compatibility while unifying genuinely duplicated scoring primitives.",
    implementationPaths: ["artifacts/api-server/src/lib/certification-framework/index.ts", "artifacts/api-server/src/lib/certification", "artifacts/api-server/src/lib/ascension-certification", "artifacts/api-server/src/lib/launch-hardening"],
    acceptanceEvidence: [test("ascension-final-phasei-backend-contracts.test.ts")],
  },
  {
    id: "realtime-event-contracts",
    layer: "A/I — realtime user and device interaction contracts",
    purpose: "Separate declared ASH Live JSON event and compute viewport binary RFB contracts whose emitted event types are validated against implementation evidence.",
    implementationPaths: ["artifacts/api-server/src/lib/realtime-events.ts", "artifacts/api-server/src/lib/ash-live/protocol.ts", "artifacts/api-server/src/lib/ash-live/server.ts", "artifacts/api-server/src/lib/compute/viewport-proxy-contract.ts"],
    acceptanceEvidence: [test("ascension-final-phasei-backend-contracts.test.ts"), test("ash-live.test.ts")],
  },
];

function normalizeRepoPath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

function findRepoRoot(): string {
  const starts = [process.cwd(), path.dirname(fileURLToPath(import.meta.url))];
  for (const start of starts) {
    let current = path.resolve(start);
    for (let depth = 0; depth < 10; depth += 1) {
      if (fs.existsSync(path.join(current, "lib/api-spec/openapi.yaml")) && fs.existsSync(path.join(current, "lib/db/drizzle/meta/_journal.json"))) {
        return current;
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return path.resolve(process.cwd(), "..", "..");
}

function fileExists(repoRoot: string, repoPath: string): boolean {
  return fs.existsSync(path.join(repoRoot, repoPath));
}

function sha256File(repoRoot: string, repoPath: string): string | null {
  const absolute = path.join(repoRoot, repoPath);
  if (!fs.existsSync(absolute)) return null;
  // Certification artifacts are compared exactly across Windows development
  // checkouts and Linux CI checkouts. Hash canonical LF text so checkout-time
  // CRLF conversion does not make otherwise identical source files differ.
  const canonicalText = fs.readFileSync(absolute, "utf8").replace(/\r\n/g, "\n");
  return crypto.createHash("sha256").update(canonicalText, "utf8").digest("hex");
}

function readJsonFile(repoRoot: string, repoPath: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, repoPath), "utf8"));
}

function openApiStats(repoRoot: string): { operationCount: number; uniquePathCount: number; parsed: boolean } {
  try {
    const document = parseYaml(fs.readFileSync(path.join(repoRoot, "lib/api-spec/openapi.yaml"), "utf8")) as { paths?: Record<string, Record<string, unknown>> };
    const paths = document.paths ?? {};
    let operationCount = 0;
    for (const pathRow of Object.values(paths)) {
      for (const method of Object.keys(pathRow ?? {})) {
        if (["get", "post", "put", "patch", "delete"].includes(method)) operationCount += 1;
      }
    }
    return { operationCount, uniquePathCount: Object.keys(paths).length, parsed: true };
  } catch {
    return { operationCount: 0, uniquePathCount: 0, parsed: false };
  }
}

function migrationStats(repoRoot: string): { fileCount: number; journalEntryCount: number; synchronized: boolean } {
  const migrationDir = path.join(repoRoot, "lib/db/drizzle");
  const fileCount = fs.existsSync(migrationDir)
    ? fs.readdirSync(migrationDir).filter((name) => /^\d{4}_.*\.sql$/.test(name)).length
    : 0;
  let journalEntryCount = 0;
  try {
    const journal = readJsonFile(repoRoot, "lib/db/drizzle/meta/_journal.json") as { entries?: unknown[] };
    journalEntryCount = Array.isArray(journal.entries) ? journal.entries.length : 0;
  } catch {
    journalEntryCount = 0;
  }
  return { fileCount, journalEntryCount, synchronized: fileCount > 0 && fileCount === journalEntryCount };
}

export function buildAscensionBackendCertification(): Record<string, unknown> {
  const repoRoot = findRepoRoot();
  const foundation = initializeCognitiveFoundation({ warmHealth: false });
  const registered = new Map(listBrains().map((brain) => [brain.name, brain]));
  const implementations = helixBrainImplementations();
  const failures: string[] = [];

  const brainRows = ASCENSION_REQUIRED_BRAINS.map((requirement) => {
    const registration = registered.get(requirement.brainId);
    const implementationFactory = implementations[requirement.brainId];
    const implementation = implementationFactory?.();
    const missingEvidence = requirement.acceptanceEvidence.filter((repoPath) => !fileExists(repoRoot, repoPath));
    const capabilities = registration?.capabilities ?? [];
    const implementedCapabilities = capabilities.filter((capability) => capability.status === "implemented").length;
    const rowFailures: string[] = [];
    if (!registration) rowFailures.push("not registered");
    if (registration && registration.status !== "active") rowFailures.push(`status is ${registration.status}`);
    if (!implementation) rowFailures.push("no governed executable adapter");
    if (!implementation?.inputSchema) rowFailures.push("input schema missing");
    if (!implementation?.outputSchema) rowFailures.push("output schema missing");
    if (!implementation?.memoryPolicy) rowFailures.push("memory policy missing");
    if (!implementation?.authorizedToolReferences?.length) rowFailures.push("authorized tool references missing");
    if (!implementation?.supportedTaskClassifications?.length) rowFailures.push("task classification missing");
    if (!implementation?.evaluationSuiteReference) rowFailures.push("evaluation suite reference missing");
    if (!registration?.checkHealth) rowFailures.push("health probe missing");
    if (implementedCapabilities === 0) rowFailures.push("no implemented capabilities");
    if (missingEvidence.length > 0) rowFailures.push(`missing acceptance evidence: ${missingEvidence.join(", ")}`);
    for (const failure of rowFailures) failures.push(`${requirement.brainId}: ${failure}`);
    return {
      brainId: requirement.brainId,
      registered: registration != null,
      active: registration?.status === "active",
      executableAdapter: implementation != null,
      inputSchemaPresent: implementation?.inputSchema != null,
      outputSchemaPresent: implementation?.outputSchema != null,
      memoryPolicy: implementation?.memoryPolicy ?? null,
      authorizedToolReferences: implementation?.authorizedToolReferences ?? [],
      supportedTaskClassifications: implementation?.supportedTaskClassifications ?? [],
      evaluationSuiteReference: implementation?.evaluationSuiteReference ?? null,
      acceptanceEvidence: requirement.acceptanceEvidence,
      acceptanceEvidencePresent: missingEvidence.length === 0,
      healthProbeRegistered: registration?.checkHealth != null,
      intendedFrontendPlacement: frontendPlacementForBrain(requirement.brainId),
      capabilityCount: capabilities.length,
      implementedCapabilities,
      partialCapabilities: capabilities.filter((capability) => capability.status === "partial").length,
      targetCapabilities: capabilities.filter((capability) => capability.status === "target").length,
      deferredCapabilities: capabilities.filter((capability) => capability.status === "deferred").length,
      status: rowFailures.length === 0 ? "verified" : "failed",
      failures: rowFailures,
    };
  });

  const registeredExtraBrains = [...registered.keys()].filter((name) => !ASCENSION_REQUIRED_BRAINS.some((row) => row.brainId === name)).sort();
  if (brainRows.some((row) => row.status !== "verified")) failures.push("one or more required brains failed certification");
  if (registered.size !== ASCENSION_REQUIRED_BRAINS.length) failures.push(`registered brain count expected ${ASCENSION_REQUIRED_BRAINS.length}, got ${registered.size}`);
  if (Object.keys(implementations).length !== ASCENSION_REQUIRED_BRAINS.length) failures.push(`executable brain adapter count expected ${ASCENSION_REQUIRED_BRAINS.length}, got ${Object.keys(implementations).length}`);

  const subsystemRows = ASCENSION_OPERATIONAL_SUBSYSTEMS.map((subsystem) => {
    const missingImplementation = subsystem.implementationPaths.filter((repoPath) => !fileExists(repoRoot, repoPath));
    const missingEvidence = subsystem.acceptanceEvidence.filter((repoPath) => !fileExists(repoRoot, repoPath));
    const rowFailures = [
      ...missingImplementation.map((repoPath) => `missing implementation path ${repoPath}`),
      ...missingEvidence.map((repoPath) => `missing acceptance evidence ${repoPath}`),
    ];
    for (const failure of rowFailures) failures.push(`${subsystem.id}: ${failure}`);
    return {
      ...subsystem,
      implementationPresent: missingImplementation.length === 0,
      acceptanceEvidencePresent: missingEvidence.length === 0,
      status: rowFailures.length === 0 ? "verified" : "failed",
      failures: rowFailures,
    };
  });

  const apiStats = openApiStats(repoRoot);
  const phase43 = readJsonFile(repoRoot, "docs/engineering/titan/phase43-capability-map.json") as {
    capabilities?: Array<{ apiEndpoints?: Array<{ method?: string; path?: string; permissions?: { authenticated?: boolean; activeAccountRequired?: boolean; adminRequired?: boolean; public?: boolean } }> }>;
    statistics?: { operations?: number; uniquePaths?: number; capabilities?: number };
    openApi?: { coverage?: { after?: { missingScannedOperations?: number; operations?: number } } };
    futurePageArchitecture?: Record<string, unknown>;
  };
  const openApiOperationsRecorded = phase43.openApi?.coverage?.after?.operations ?? 0;
  if (!apiStats.parsed) failures.push("OpenAPI artifact could not be parsed");
  if ((phase43.openApi?.coverage?.after?.missingScannedOperations ?? 1) !== 0) failures.push("Phase 43 OpenAPI coverage does not record zero missing scanned operations");
  if (apiStats.operationCount !== openApiOperationsRecorded) failures.push(`OpenAPI operation count ${apiStats.operationCount} does not match recorded ${openApiOperationsRecorded}`);
  if ((phase43.statistics?.operations ?? 0) !== apiStats.operationCount) failures.push("frontend capability-map operation count does not match OpenAPI");
  const certificationEndpointContract = (phase43.capabilities ?? [])
    .flatMap((capability) => capability.apiEndpoints ?? [])
    .find((endpoint) => endpoint.method === "GET" && endpoint.path === "/certification/ascension-backend");
  if (!certificationEndpointContract) failures.push("frontend capability map is missing the ASCENSION backend certification endpoint");
  if (certificationEndpointContract?.permissions?.authenticated !== true || certificationEndpointContract.permissions.activeAccountRequired !== true || certificationEndpointContract.permissions.adminRequired !== true || certificationEndpointContract.permissions.public !== false) {
    failures.push("ASCENSION backend certification endpoint authorization metadata is incorrect");
  }
  const endpointContracts = (phase43.capabilities ?? []).flatMap((capability) => capability.apiEndpoints ?? []);
  const canonicalValidationContract = endpointContracts.find((endpoint) => endpoint.method === "GET" && endpoint.path === "/canonical-capability-registry/validation");
  if (!canonicalValidationContract) failures.push("frontend capability map is missing canonical capability registry validation");
  if (canonicalValidationContract?.permissions?.authenticated !== true || canonicalValidationContract.permissions.adminRequired !== true || canonicalValidationContract.permissions.public !== false) {
    failures.push("canonical capability registry validation endpoint authorization metadata is incorrect");
  }
  for (const required of [
    { method: "GET", path: "/canonical-capabilities" },
    { method: "GET", path: "/canonical-capabilities/{id}" },
    { method: "POST", path: "/canonical-capability-reuse-decisions" },
  ]) {
    const contract = endpointContracts.find((endpoint) => endpoint.method === required.method && endpoint.path === required.path);
    if (!contract) failures.push(`frontend capability map is missing ${required.method} ${required.path}`);
    if (contract && (contract.permissions?.authenticated !== true || contract.permissions.public !== false)) failures.push(`${required.method} ${required.path} authorization metadata is incorrect`);
  }
  const landingPagePublishContract = endpointContracts.find((endpoint) => endpoint.method === "POST" && endpoint.path === "/landing-pages/{id}/publish");
  if (!landingPagePublishContract) failures.push("frontend capability map is missing POST /landing-pages/{id}/publish");
  if (landingPagePublishContract && (landingPagePublishContract.permissions?.authenticated !== true || landingPagePublishContract.permissions.activeAccountRequired !== true || landingPagePublishContract.permissions.public !== false)) {
    failures.push("landing-page publication endpoint authorization metadata is incorrect");
  }

  const migrations = migrationStats(repoRoot);
  if (!migrations.synchronized) failures.push(`migration journal/file mismatch: files=${migrations.fileCount} journal=${migrations.journalEntryCount}`);

  const runtimeJobsSourcePath = "artifacts/api-server/src/lib/runtime/jobs.ts";
  const runtimeJobsSource = fs.readFileSync(path.join(repoRoot, runtimeJobsSourcePath), "utf8");
  const emittedRuntimeEventTypes = [...new Set([...runtimeJobsSource.matchAll(/eventType:\s*"([^"]+)"/g)].map((match) => match[1]))].sort();
  const undeclaredRuntimeEventTypes = emittedRuntimeEventTypes.filter((eventType) => !(RUNTIME_JOB_EVENT_TYPES as readonly string[]).includes(eventType));
  if (undeclaredRuntimeEventTypes.length > 0) failures.push(`runtime job event types emitted but not declared: ${undeclaredRuntimeEventTypes.join(", ")}`);

  const ashLiveServerSourcePath = "artifacts/api-server/src/lib/ash-live/server.ts";
  const ashLiveServerSource = fs.readFileSync(path.join(repoRoot, ashLiveServerSourcePath), "utf8");
  const emittedAshLiveEventTypes = [...new Set([...ashLiveServerSource.matchAll(/\.send\("([^"]+)"/g)].map((match) => match[1]))].sort();
  const undeclaredAshLiveEventTypes = emittedAshLiveEventTypes.filter((eventType) => !(ASH_LIVE_SERVER_EVENT_TYPES as readonly string[]).includes(eventType));
  const declaredButNotEmittedAshLiveEventTypes = ASH_LIVE_SERVER_EVENT_TYPES.filter((eventType) => !emittedAshLiveEventTypes.includes(eventType));
  if (undeclaredAshLiveEventTypes.length > 0) failures.push(`ASH Live event types emitted but not declared: ${undeclaredAshLiveEventTypes.join(", ")}`);
  if (declaredButNotEmittedAshLiveEventTypes.length > 0) failures.push(`ASH Live event types declared but not emitted: ${declaredButNotEmittedAshLiveEventTypes.join(", ")}`);

  const runtimeConfigFiles = [".replit", "replit.nix", "package.json", "artifacts/api-server/package.json", "artifacts/web/package.json", "scripts/package.json"]
    .map((repoPath) => ({ path: repoPath, present: fileExists(repoRoot, repoPath), sha256: sha256File(repoRoot, repoPath) }));
  for (const row of runtimeConfigFiles) {
    if (!row.present) failures.push(`runtime configuration file missing: ${row.path}`);
  }
  const replitRuntimeSource = fileExists(repoRoot, ".replit") ? fs.readFileSync(path.join(repoRoot, ".replit"), "utf8") : "";
  const requiredRuntimeMarkers = [
    { id: "nodejs-24-module", marker: '"nodejs-24"' },
    { id: "postgresql-16-module", marker: '"postgresql-16"' },
    { id: "web-module", marker: '"web"' },
    { id: "api-port-8080", marker: "localPort = 8080" },
    { id: "web-port-22333", marker: "localPort = 22333" },
  ].map((row) => ({ ...row, present: replitRuntimeSource.includes(row.marker) }));
  const missingRuntimeMarkers = requiredRuntimeMarkers.filter((row) => !row.present);
  for (const row of missingRuntimeMarkers) failures.push(`runtime configuration marker missing: ${row.id}`);

  const registeredBrainRows = [...registered.values()].sort((a, b) => a.name.localeCompare(b.name));
  const capabilityRows = registeredBrainRows.flatMap((brain) => brain.capabilities.map((capability) => ({
    brainId: brain.name,
    capabilityId: capability.id,
    name: capability.name,
    description: capability.description,
    specSection: capability.specSection,
    currentMaturity: capability.currentMaturity,
    targetMaturity: capability.targetMaturity,
    status: capability.status,
    intendedFrontendPlacement: frontendPlacementForBrain(brain.name),
  })));
  if (capabilityRows.length !== foundation.capabilities) failures.push(`capability inventory count ${capabilityRows.length} does not match foundation count ${foundation.capabilities}`);

  const extensionRows = listExtensionPoints().map((point) => ({
    extensionPointId: point.id,
    description: point.description,
    declaredBy: point.declaredBy,
    registeredProviderCount: point.extensions.length,
    providerBrains: point.extensions.map((extension) => extension.providerBrain).sort(),
    executableHandlers: point.extensions.length > 0 && point.extensions.every((extension) => extension.hasHandler),
  }));
  if (extensionRows.length !== foundation.extensionPoints) failures.push(`extension inventory count ${extensionRows.length} does not match foundation count ${foundation.extensionPoints}`);

  const missionToolNames = new Set(MISSION_TOOL_NAMES);
  const toolRows = ALL_TOOL_DEFS.map((definition) => {
    const name = definition.function.name;
    const spec = getTool(name);
    if (!spec) failures.push(`tool definition missing executable spec: ${name}`);
    return {
      toolName: name,
      description: definition.function.description,
      parameters: definition.function.parameters,
      requiredParameterFields: Array.isArray(definition.function.parameters?.required) ? definition.function.parameters.required : [],
      kind: spec?.kind ?? null,
      missionOnly: spec?.missionOnly === true,
      availableInMission: missionToolNames.has(name),
      implementationState: spec?.kind === "client"
        ? "client_workspace_delegated"
        : spec?.kind === "delegate"
          ? "delegate_agent_executable"
          : spec?.run
            ? "server_executable"
            : "missing_server_executor",
      intendedFrontendPlacement: spec?.kind === "client"
        ? ["user workspace/device/browser client surface"]
        : ["ASH Intelligence backend-governed conversational or mission surface"],
    };
  });
  if (toolRows.some((row) => row.implementationState === "missing_server_executor")) failures.push("one or more server/delegate tools lack executable implementations");
  if (toolRows.length === 0) failures.push("ASH tool inventory is empty");

  const subsystemVerified = (id: string) => subsystemRows.some((row) => row.id === id && row.status === "verified");
  const subsystemCoverage = (id: string, requirement: string) => ({ requirement, verifiedBy: id, satisfied: subsystemVerified(id) });
  const requiredCoverage = [
    { requirement: "all-25-brains", verifiedBy: "brains.rows", satisfied: ASCENSION_REQUIRED_BRAINS.length === 25 && brainRows.length === 25 && brainRows.every((row) => row.status === "verified") },
    { requirement: "required-cognitive-capabilities", verifiedBy: "inventories.capabilities", satisfied: foundation.capabilities > 0 && brainRows.every((row) => row.capabilityCount > 0 && row.status === "verified") },
    subsystemCoverage("universal-intelligence", "universal-intelligence"),
    subsystemCoverage("autonomous-capability-creation", "autonomous-capability-creation"),
    subsystemCoverage("cross-mission-learning", "cross-mission-learning"),
    subsystemCoverage("helix-cognitive-orchestration", "helix-coordination"),
    subsystemCoverage("centralized-openrouter-gateway", "openrouter-exclusivity"),
    subsystemCoverage("nexus-compute-accounting", "strict-nexus-accounting"),
    subsystemCoverage("omega-workforce", "omega-execution-and-recovery"),
    subsystemCoverage("durable-runtime-execution", "durable-runtime"),
    subsystemCoverage("adapt-governed-integrations", "adapt"),
    subsystemCoverage("governed-mcp-execution", "mcp"),
    subsystemCoverage("computer-browser-operation", "computer-browser-operations"),
    subsystemCoverage("business-lifecycle", "business-lifecycle"),
    subsystemCoverage("multi-business-isolation", "multi-business-isolation"),
    { requirement: "all-ten-nexus-business-capabilities", verifiedBy: "nexus-business-operating-system", satisfied: subsystemVerified("nexus-business-operating-system") && NEXUS_ADVANCED_CAPABILITY_KEYS.length === 10 },
    subsystemCoverage("financial-economic-intelligence", "financial-intelligence"),
    subsystemCoverage("commerce-and-business-operations", "commerce"),
    subsystemCoverage("studio-media-and-creative-assets", "creative-workflows"),
    subsystemCoverage("marketing-acquisition", "marketing-workflows"),
    subsystemCoverage("sgg-exchange-and-secure-transfers", "sgg-exchange"),
    subsystemCoverage("device-operations", "device-contracts"),
    subsystemCoverage("builder-backend", "builder-contracts"),
    subsystemCoverage("builder-landing-page-publication", "builder-publication-contract"),
    subsystemCoverage("authentication-authorization-security", "authentication-and-security"),
    subsystemCoverage("canonical-capability-governance", "canonical-capability-ownership"),
    subsystemCoverage("canonical-capability-governance", "duplicate-prevention-controls"),
    subsystemCoverage("frontend-contract-integration", "frontend-integration-contracts"),
    subsystemCoverage("realtime-event-contracts", "realtime-event-contracts"),
    subsystemCoverage("unified-certification-profiles", "unified-certification-profiles"),
  ];
  for (const row of requiredCoverage) {
    if (!row.satisfied) failures.push(`required certification coverage unsatisfied: ${row.requirement}`);
  }

  const output = {
    contractVersion: ASCENSION_BACKEND_CERTIFICATION_VERSION,
    status: failures.length === 0 ? "certified_controlled_backend_scope" : "failed",
    certificationMeaning: "Executable in-process certification of brain registration, adapter contracts, subsystem/evidence-path consistency, API/event contracts, frontend placement, runtime configuration and migration completeness for the authorized controlled scope. Acceptance-test execution evidence is separately recorded in the Phase 24 report; external live dependencies remain separately classified and no production/commercial activation is claimed.",
    sourceRoot: normalizeRepoPath(path.relative(repoRoot, repoRoot) || "."),
    cognitiveFoundation: {
      registeredBrains: foundation.brains,
      registeredCapabilities: foundation.capabilities,
      declaredExtensionPoints: foundation.extensionPoints,
      extraRegisteredBrains: registeredExtraBrains,
    },
    brains: {
      requiredCount: ASCENSION_REQUIRED_BRAINS.length,
      verifiedCount: brainRows.filter((row) => row.status === "verified").length,
      executableAdapterCount: Object.keys(implementations).length,
      rows: brainRows,
    },
    operationalSubsystems: {
      requiredCount: ASCENSION_OPERATIONAL_SUBSYSTEMS.length,
      verifiedCount: subsystemRows.filter((row) => row.status === "verified").length,
      rows: subsystemRows,
    },
    requiredCoverage: {
      requiredCount: requiredCoverage.length,
      satisfiedCount: requiredCoverage.filter((row) => row.satisfied).length,
      rows: requiredCoverage,
    },
    inventories: {
      capabilities: {
        count: capabilityRows.length,
        rows: capabilityRows,
      },
      extensionPoints: {
        count: extensionRows.length,
        rows: extensionRows,
      },
      tools: {
        count: toolRows.length,
        chatToolCount: toolRows.filter((row) => !row.missionOnly).length,
        missionToolCount: toolRows.filter((row) => row.availableInMission).length,
        rows: toolRows,
      },
    },
    apiContracts: {
      openApiPath: "lib/api-spec/openapi.yaml",
      openApiSha256: sha256File(repoRoot, "lib/api-spec/openapi.yaml"),
      operationCount: apiStats.operationCount,
      uniquePathCount: apiStats.uniquePathCount,
      generatedReactClientPath: "lib/api-client-react/src/generated/api.ts",
      generatedReactClientSha256: sha256File(repoRoot, "lib/api-client-react/src/generated/api.ts"),
      generatedZodClientPath: "lib/api-zod/src/generated/api.ts",
      generatedZodClientSha256: sha256File(repoRoot, "lib/api-zod/src/generated/api.ts"),
      phase43CapabilityMapPath: "docs/engineering/titan/phase43-capability-map.json",
      phase43CapabilityMapSha256: sha256File(repoRoot, "docs/engineering/titan/phase43-capability-map.json"),
      missingScannedOperations: phase43.openApi?.coverage?.after?.missingScannedOperations ?? null,
    },
    eventContracts: [
      {
        contractId: "cognitive.telemetry.v1",
        schemaExport: "cognitiveTelemetryEventSchema",
        transport: "in-process governed brain invocation telemetry callback",
        eventTypes: COGNITIVE_TELEMETRY_EVENT_TYPES,
        requiredFields: ["contractVersion", "eventId", "eventType", "context", "severity", "summary", "evidenceReferences", "metrics", "occurredAt"],
        sensitivePayloadsProhibited: true,
      },
      {
        contractId: "runtime.job-events.v1",
        schemaExport: "JOB_TYPES, JOB_STATUSES and RUNTIME_JOB_EVENT_TYPES",
        transport: "PostgreSQL runtime_job_events plus owner-scoped runtime job status polling",
        jobTypes: JOB_TYPES,
        jobStatuses: JOB_STATUSES,
        eventTypes: RUNTIME_JOB_EVENT_TYPES,
        emittedEventTypesInImplementation: emittedRuntimeEventTypes,
        undeclaredEmittedEventTypes: undeclaredRuntimeEventTypes,
        requiredFields: ["jobDbId", "eventType", "message", "payload", "createdAt"],
        sensitivePayloadsProhibited: true,
      },
      ...REALTIME_EVENT_CONTRACTS.map((contract) => contract.contractId === "ash-live.websocket.v1"
        ? {
            ...contract,
            emittedEventTypesInImplementation: emittedAshLiveEventTypes,
            undeclaredEmittedEventTypes: undeclaredAshLiveEventTypes,
            declaredButNotEmittedEventTypes: declaredButNotEmittedAshLiveEventTypes,
          }
        : contract),
    ],
    certificationFramework: certificationFrameworkMetadata(),
    frontendIntegrationMatrix: {
      capabilityMapPath: "docs/engineering/titan/phase43-capability-map.json",
      markdownPath: "docs/engineering/titan/phase43-frontend-contracts.md",
      markdownSha256: sha256File(repoRoot, "docs/engineering/titan/phase43-frontend-contracts.md"),
      pageCount: Object.keys(phase43.futurePageArchitecture ?? {}).length,
      pages: Object.keys(phase43.futurePageArchitecture ?? {}).sort(),
      capabilityCount: phase43.statistics?.capabilities ?? 0,
      operationCount: phase43.statistics?.operations ?? 0,
      generatedClientsRequired: true,
      serverStateAuthoritative: true,
      fabricatedProgressProhibited: true,
    },
    runtimeConfiguration: {
      runtimeFiles: runtimeConfigFiles,
      validatedRuntimeMarkers: requiredRuntimeMarkers.map(({ marker: _marker, ...row }) => row),
      missingRuntimeMarkerIds: missingRuntimeMarkers.map((row) => row.id),
      requiredControlledRuntimeServices: ["postgresql-16", "nodejs-24", "api-server", "durable-worker", "web-frontend"],
      coreEnvironmentClassifications: [
        { name: "DATABASE_URL", classification: "required controlled runtime secret; never committed or logged" },
        { name: "SESSION_SECRET", classification: "required authentication secret; test fixtures use disposable values" },
        { name: "CREDENTIAL_ENCRYPTION_KEY", classification: "required credential-at-rest protection secret; test fixtures use disposable values" },
        { name: "OPENROUTER_API_KEY", classification: "owner-authorized live inference secret; absent or fixture-valued in controlled validation" },
        { name: "PORT", classification: "runtime listener configuration" },
        { name: "NODE_ENV", classification: "runtime mode configuration" },
      ],
      externalLiveDependencyClassification: [
        { dependency: "live OpenRouter inference/media", status: "separately owner-authorized; controlled tests use fixtures or mocks" },
        { dependency: "paid advertising/social publishing", status: "not activated" },
        { dependency: "payment settlement/provider billing", status: "not activated" },
        { dependency: "external account/platform ownership mutation", status: "not activated" },
        { dependency: "production deployment/public registration", status: "separate owner authorization required" },
      ],
    },
    migrationRequirements: {
      migrationDirectory: "lib/db/drizzle",
      migrationFileCount: migrations.fileCount,
      journalEntryCount: migrations.journalEntryCount,
      journalSynchronized: migrations.synchronized,
      applyCommand: "node scripts/pnpm-shim.cjs --filter @workspace/scripts run db:migrate",
      verifyCommand: "node scripts/pnpm-shim.cjs --filter @workspace/scripts run db:migrate:check",
      reviewedMigrationsOnly: true,
      disposableDatabaseValidationRequired: true,
    },
    boundaries: {
      backendAuthorizedScopeOnly: true,
      productionDeployment: false,
      publicRegistration: false,
      paidAdvertising: false,
      externalPublishing: false,
      realFinancialTransactions: false,
      externalOwnershipMutation: false,
      liveProviderInferenceClaimed: false,
      financialOutcomesGuaranteed: false,
      unsupportedMediaModalitiesClaimed: false,
      replitSynchronized: false,
    },
    failures,
  };

  return output;
}
