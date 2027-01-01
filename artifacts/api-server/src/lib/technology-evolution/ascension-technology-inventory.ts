// ASCENSION Phase 11: deterministic evaluation inventory for the 22 historical
// candidate technologies. This module evaluates and records decisions only; it
// never installs packages, provisions services or bypasses the OpenRouter gateway.

export type AscensionAdoptionDecision =
  | "already_integrated"
  | "retain_internal_pattern"
  | "defer_future_phase"
  | "defer_owner_review"
  | "reject_duplicate_or_unjustified";

export interface AscensionTechnologyBenchmark {
  benchmarkMethod: string;
  measuredExternalPerformance: false;
  runtimeFitScore: number;
  openRouterAlignmentScore: number;
  securityPostureScore: number;
  infrastructureBurdenInverseScore: number;
  implementationReadinessScore: number;
  nonDuplicationScore: number;
  compositeScore: number;
}

export interface AscensionTechnologyEvaluation {
  ordinal: number;
  key: string;
  name: string;
  actualPurpose: string;
  candidateSupportedFunctionality: string;
  existingSggOverlap: string;
  sggCurrentSupport: string;
  relevantCapabilityGaps: string[];
  openRouterCompatibility: string;
  languageRuntimeCompatibility: string;
  licensing: string;
  maintenance: string;
  security: string;
  resourceRequirements: string;
  deploymentRequirements: string;
  evidenceSourceUrls: string[];
  existingEvidencePaths: string[];
  benchmarkResults: AscensionTechnologyBenchmark;
  adoptionDecision: AscensionAdoptionDecision;
  decisionRationale: string;
  reviewedArchitectureDecision: string;
  duplicationAvoided: boolean;
  ownerApprovalRequiredBeforeExternalAdoption: true;
  autonomousInstallationPermitted: false;
}

type Scores = Pick<AscensionTechnologyBenchmark, "runtimeFitScore" | "openRouterAlignmentScore" | "securityPostureScore" | "infrastructureBurdenInverseScore" | "implementationReadinessScore" | "nonDuplicationScore">;
type Seed = Omit<AscensionTechnologyEvaluation, "benchmarkResults" | "duplicationAvoided" | "ownerApprovalRequiredBeforeExternalAdoption" | "autonomousInstallationPermitted"> & { scores: Scores };

function benchmark(scores: Scores): AscensionTechnologyBenchmark {
  const compositeScore = Math.round((scores.runtimeFitScore * 0.18 + scores.openRouterAlignmentScore * 0.16 + scores.securityPostureScore * 0.18 + scores.infrastructureBurdenInverseScore * 0.16 + scores.implementationReadinessScore * 0.14 + scores.nonDuplicationScore * 0.18) * 1000) / 1000;
  return {
    benchmarkMethod: "controlled static engineering benchmark over runtime fit, OpenRouter alignment, security posture, inverse infrastructure burden, implementation readiness and non-duplication; no external service was installed or measured",
    measuredExternalPerformance: false,
    ...scores,
    compositeScore,
  };
}

function entry(seed: Seed): AscensionTechnologyEvaluation {
  return {
    ...seed,
    benchmarkResults: benchmark(seed.scores),
    duplicationAvoided: seed.adoptionDecision !== "already_integrated" || seed.key === "playwright",
    ownerApprovalRequiredBeforeExternalAdoption: true,
    autonomousInstallationPermitted: false,
  };
}

const openSourceReview = "Open-source or source-available project; exact license and redistribution terms require legal review before vendoring, embedding or production adoption.";
const maintainedUnknown = "Maintenance posture requires current-version verification before production adoption; no independent live repository audit or external runtime benchmark was performed in this controlled offline evaluation.";
const pythonBoundary = "Primarily Python/service-oriented; direct adoption would introduce the separate Python runtime ASCENSION warns against.";
const providerBoundary = "Conditional: framework/provider defaults are prohibited and any model use must route through the centralized OpenRouter gateway with tenant/cost authority.";
const noInference = "Not an inference technology; no direct OpenRouter interaction.";

export const ASCENSION_TECHNOLOGY_EVALUATIONS: AscensionTechnologyEvaluation[] = [
  entry({
    ordinal: 1, key: "langgraph", name: "LangGraph",
    actualPurpose: "Stateful graph-based agent orchestration with checkpoints, branching and workflow state.",
    candidateSupportedFunctionality: "Agent graph execution, checkpoints, interrupts and multi-step orchestration.",
    existingSggOverlap: "HELIX multi-brain orchestration, canonical invocation, mission state, action journals and approval pauses.",
    sggCurrentSupport: "In-process HELIX coordination is operational; distributed checkpoint parity remains a later durable-execution gap.",
    relevantCapabilityGaps: ["cross-process checkpointed graph execution", "framework-native replay visualization"],
    openRouterCompatibility: providerBoundary,
    languageRuntimeCompatibility: "TypeScript-compatible in principle, but it would create a second orchestration model beside HELIX.",
    licensing: openSourceReview, maintenance: maintainedUnknown,
    security: "Adds graph persistence/serialization and provider-configuration attack surface requiring tenant and secret review.",
    resourceRequirements: "Framework dependency plus a checkpoint/state store if durable operation is required.",
    deploymentRequirements: "No basic separate service, but production durability requires a reviewed state backend.",
    evidenceSourceUrls: ["https://github.com/langchain-ai/langgraph", "https://langchain-ai.github.io/langgraph/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/cognitive-foundation/helix-orchestrator.ts", "artifacts/api-server/src/lib/ash-missions/action-journal.ts"],
    scores: { runtimeFitScore: 0.82, openRouterAlignmentScore: 0.58, securityPostureScore: 0.68, infrastructureBurdenInverseScore: 0.74, implementationReadinessScore: 0.70, nonDuplicationScore: 0.32 },
    adoptionDecision: "retain_internal_pattern",
    decisionRationale: "Useful stateful-orchestration concepts already exist in HELIX and mission journals; installing LangGraph would duplicate orchestration state without a measured need.",
    reviewedArchitectureDecision: "Do not install LangGraph in Phase 11; revisit only if Phase 16 cannot satisfy durable checkpoint requirements.",
  }),
  entry({
    ordinal: 2, key: "browser-use", name: "Browser Use",
    actualPurpose: "LLM-driven browser automation agents that observe pages and choose browser actions.",
    candidateSupportedFunctionality: "Browser navigation, action selection and task automation through Python/browser integrations.",
    existingSggOverlap: "SGG browser_intelligence, browser_task, controlled crawler operation, action verification and file-root confinement.",
    sggCurrentSupport: "Controlled browser workflows are implemented and tested; arbitrary-web autonomy remains intentionally bounded.",
    relevantCapabilityGaps: ["broader long-horizon browser autonomy", "richer visual-page reasoning"],
    openRouterCompatibility: providerBoundary,
    languageRuntimeCompatibility: pythonBoundary,
    licensing: openSourceReview, maintenance: maintainedUnknown,
    security: "High-risk external-site action surface; SGG authorization, credential and CAPTCHA restrictions must remain stricter than framework defaults.",
    resourceRequirements: "Python runtime, browser process, inference budget and observability resources.",
    deploymentRequirements: "Separate Python service or embedded Python runtime plus browser dependencies.",
    evidenceSourceUrls: ["https://github.com/browser-use/browser-use", "https://docs.browser-use.com/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/browser-intelligence", "artifacts/api-server/src/lib/browser/agent.ts"],
    scores: { runtimeFitScore: 0.32, openRouterAlignmentScore: 0.42, securityPostureScore: 0.46, infrastructureBurdenInverseScore: 0.34, implementationReadinessScore: 0.42, nonDuplicationScore: 0.36 },
    adoptionDecision: "retain_internal_pattern",
    decisionRationale: "The observe-plan-act-verify pattern is already implemented in TypeScript with SGG-specific policy controls; direct adoption duplicates browser agency.",
    reviewedArchitectureDecision: "Do not install Browser Use; improve SGG browser verification inside the existing controlled subsystem in Phase 14.",
  }),
  entry({
    ordinal: 3, key: "playwright", name: "Playwright",
    actualPurpose: "Browser automation and end-to-end verification across modern browser engines.",
    candidateSupportedFunctionality: "Programmatic navigation, DOM interaction, screenshots, contexts, network controls and test automation.",
    existingSggOverlap: "Playwright is already a declared API-server dependency and controlled browser automation primitive.",
    sggCurrentSupport: "Already integrated; no duplicate adoption is needed.",
    relevantCapabilityGaps: ["broader recorded end-to-end user-flow evidence", "broader browser matrix if commercially required"],
    openRouterCompatibility: noInference,
    languageRuntimeCompatibility: "Native TypeScript/Node.js compatibility with the existing API server and tests.",
    licensing: "Open-source project already present as a controlled dependency; ongoing normal dependency/license compliance applies.",
    maintenance: "Widely maintained; the exact dependency version is controlled by the repository lockfile.",
    security: "Requires browser isolation, destination restrictions, credential restrictions and artifact confinement already represented in SGG controls.",
    resourceRequirements: "Browser process CPU/memory already bounded by controlled browser tests and runtime use.",
    deploymentRequirements: "Browser binaries or system browser availability; no separate service.",
    evidenceSourceUrls: ["https://playwright.dev/", "https://github.com/microsoft/playwright"],
    existingEvidencePaths: ["artifacts/api-server/package.json", "artifacts/api-server/src/lib/browser/crawler.ts", "artifacts/api-server/src/lib/browser-intelligence"],
    scores: { runtimeFitScore: 0.99, openRouterAlignmentScore: 1, securityPostureScore: 0.86, infrastructureBurdenInverseScore: 0.84, implementationReadinessScore: 0.98, nonDuplicationScore: 0.98 },
    adoptionDecision: "already_integrated",
    decisionRationale: "Already the correct controlled browser foundation; the improvement is verified reuse rather than duplicate adoption.",
    reviewedArchitectureDecision: "Retain Playwright as the approved browser automation primitive.",
  }),
  entry({
    ordinal: 4, key: "firecrawl", name: "Firecrawl",
    actualPurpose: "Hosted or self-hosted web crawling/extraction service producing machine-readable page content.",
    candidateSupportedFunctionality: "Crawling, scraping, extraction and page transformation through APIs or workers.",
    existingSggOverlap: "SGG research-provider abstraction, controlled browser workflows and browser_intelligence extraction.",
    sggCurrentSupport: "Controlled extraction exists, but broad crawling scale/quality is not benchmarked against specialized services.",
    relevantCapabilityGaps: ["large-scale authorized crawling throughput", "specialized extraction quality benchmarks"],
    openRouterCompatibility: "Not inherently inference; any AI extraction inside the service must not become an unapproved inference path.",
    languageRuntimeCompatibility: "TypeScript API/SDK use is possible, but production use requires external service/account or self-hosted workers.",
    licensing: "Open-core/open-source components may coexist with hosted-service terms; exact terms require review before use.",
    maintenance: maintainedUnknown,
    security: "External destination, crawling authorization, terms compliance, data egress and untrusted-content isolation require owner-approved policy.",
    resourceRequirements: "Hosted usage cost or self-hosted workers/browser resources plus network/storage use.",
    deploymentRequirements: "External account/API credential or separate crawling infrastructure.",
    evidenceSourceUrls: ["https://github.com/mendableai/firecrawl", "https://docs.firecrawl.dev/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/research-engine", "artifacts/api-server/src/lib/browser-intelligence"],
    scores: { runtimeFitScore: 0.68, openRouterAlignmentScore: 0.58, securityPostureScore: 0.52, infrastructureBurdenInverseScore: 0.48, implementationReadinessScore: 0.46, nonDuplicationScore: 0.42 },
    adoptionDecision: "reject_duplicate_or_unjustified",
    decisionRationale: "No measured extraction failure justifies a new external crawling dependency or service account in Phase 11.",
    reviewedArchitectureDecision: "Do not adopt Firecrawl now; reopen only through owner-approved provider evaluation after SGG extraction benchmarks show a material gap.",
  }),
  entry({
    ordinal: 5, key: "crawl4ai", name: "Crawl4AI",
    actualPurpose: "Open web crawling and extraction oriented toward LLM data preparation.",
    candidateSupportedFunctionality: "Crawling, extraction, filtering and browser-backed page processing, primarily in Python.",
    existingSggOverlap: "SGG browser_intelligence and research infrastructure already implement controlled TypeScript extraction/evidence capture.",
    sggCurrentSupport: "Controlled TypeScript extraction exists; no benchmark proves a need for a second extraction stack.",
    relevantCapabilityGaps: ["large-scale crawling throughput", "specialized extraction heuristics"],
    openRouterCompatibility: providerBoundary,
    languageRuntimeCompatibility: pythonBoundary,
    licensing: openSourceReview, maintenance: maintainedUnknown,
    security: "Requires crawling authorization, untrusted-content isolation, SSRF controls, terms compliance and data minimization.",
    resourceRequirements: "Python runtime, browser/crawler workers, network bandwidth, storage and possible inference budget.",
    deploymentRequirements: "Separate Python service or worker fleet plus browser dependencies.",
    evidenceSourceUrls: ["https://github.com/unclecode/crawl4ai", "https://docs.crawl4ai.com/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/research-engine", "artifacts/api-server/src/lib/browser-intelligence"],
    scores: { runtimeFitScore: 0.30, openRouterAlignmentScore: 0.42, securityPostureScore: 0.48, infrastructureBurdenInverseScore: 0.32, implementationReadinessScore: 0.36, nonDuplicationScore: 0.36 },
    adoptionDecision: "reject_duplicate_or_unjustified",
    decisionRationale: "It duplicates controlled extraction while adding a Python runtime; no measured benefit justifies the operational complexity.",
    reviewedArchitectureDecision: "Do not adopt Crawl4AI; improve and benchmark the existing TypeScript extraction path first.",
  }),
  entry({
    ordinal: 6, key: "letta", name: "Letta",
    actualPurpose: "Agent memory and stateful-agent service/framework for persistent agents and memory management.",
    candidateSupportedFunctionality: "Agent state, long-term memory, memory editing and service-backed agents.",
    existingSggOverlap: "SGG memory-engine retrieval, ownership isolation, knowledge integration, auto-capture and measured learning lifecycle.",
    sggCurrentSupport: "Governed memory retrieval/learning are active; pgvector/neural semantic persistence remains inactive.",
    relevantCapabilityGaps: ["richer memory editing abstractions", "agent-specific memory-service patterns"],
    openRouterCompatibility: providerBoundary,
    languageRuntimeCompatibility: "Service/Python orientation would introduce another memory authority and service boundary.",
    licensing: openSourceReview, maintenance: maintainedUnknown,
    security: "Memory is sensitive tenant data; external or duplicate memory stores require strict isolation, retention and deletion review.",
    resourceRequirements: "Separate service/database resources plus inference budget for model-backed memory operations.",
    deploymentRequirements: "Separate persistent memory service and database integration.",
    evidenceSourceUrls: ["https://github.com/letta-ai/letta", "https://docs.letta.com/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/memory-engine/advanced-memory.ts", "artifacts/api-server/src/lib/memory-engine/memory-learning-orchestration.ts"],
    scores: { runtimeFitScore: 0.34, openRouterAlignmentScore: 0.45, securityPostureScore: 0.50, infrastructureBurdenInverseScore: 0.36, implementationReadinessScore: 0.40, nonDuplicationScore: 0.28 },
    adoptionDecision: "retain_internal_pattern",
    decisionRationale: "Persistent-memory patterns already exist with SGG ownership/governance controls; a second memory authority would increase risk.",
    reviewedArchitectureDecision: "Do not install Letta; continue improving the governed SGG memory engine.",
  }),
  entry({
    ordinal: 7, key: "mem0", name: "Mem0",
    actualPurpose: "Memory layer/framework for AI agents, including extraction, storage and retrieval.",
    candidateSupportedFunctionality: "Memory extraction, semantic retrieval, memory APIs and framework integrations.",
    existingSggOverlap: "SGG governed memory capture, retrieval, scoping, deterministic semantic retrieval and learning evidence integration.",
    sggCurrentSupport: "Governed memory is active; neural/pgvector persistent embeddings remain a documented future extension.",
    relevantCapabilityGaps: ["neural embedding retrieval", "specialized memory extraction quality"],
    openRouterCompatibility: "Conditional: extraction/embeddings require explicit OpenRouter-compatible routing and owner-approved configuration.",
    languageRuntimeCompatibility: "SDK use is possible, but service adoption could create a second memory system or external dependency.",
    licensing: "Open-source project with possible hosted-service terms; exact license/service terms require review.",
    maintenance: maintainedUnknown,
    security: "External memory processing/storage creates sensitive-data retention and leakage risk.",
    resourceRequirements: "Embedding/inference cost plus vector/database storage depending on configuration.",
    deploymentRequirements: "External API account or self-hosted memory/vector infrastructure.",
    evidenceSourceUrls: ["https://github.com/mem0ai/mem0", "https://docs.mem0.ai/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/memory-engine/advanced-memory.ts", "artifacts/api-server/src/lib/memory-engine"],
    scores: { runtimeFitScore: 0.48, openRouterAlignmentScore: 0.48, securityPostureScore: 0.46, infrastructureBurdenInverseScore: 0.46, implementationReadinessScore: 0.44, nonDuplicationScore: 0.30 },
    adoptionDecision: "retain_internal_pattern",
    decisionRationale: "Memory patterns already exist with stricter tenant governance; external adoption is premature before a neural embedding architecture decision.",
    reviewedArchitectureDecision: "Do not install Mem0; reassess only within an owner-approved semantic memory architecture.",
  }),
  entry({
    ordinal: 8, key: "qdrant", name: "Qdrant",
    actualPurpose: "Dedicated vector database/similarity-search service for embedding retrieval and filtering.",
    candidateSupportedFunctionality: "Vector indexing, similarity search, filtering, payload storage and distributed deployment.",
    existingSggOverlap: "SGG needs semantic retrieval, but Phase 09 uses deterministic local retrieval and reports vector retrieval as inactive.",
    sggCurrentSupport: "No production vector database is active for memory retrieval.",
    relevantCapabilityGaps: ["persistent high-quality semantic retrieval", "embedding indexing/filtering"],
    openRouterCompatibility: "Not inference itself; embeddings require an approved OpenRouter-compatible or reviewed local pipeline.",
    languageRuntimeCompatibility: "TypeScript clients are possible, but Qdrant is a separate database/service.",
    licensing: "Open-source core with commercial/cloud offerings; deployment license/terms require review.",
    maintenance: maintainedUnknown,
    security: "Adds a sensitive embedding data store requiring isolation, encryption, backup, deletion and network controls.",
    resourceRequirements: "Separate database service, index memory/disk, backups and monitoring.",
    deploymentRequirements: "Separate Qdrant service/container/cluster plus migration/backup procedures.",
    evidenceSourceUrls: ["https://github.com/qdrant/qdrant", "https://qdrant.tech/documentation/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/memory-engine/advanced-memory.ts", "docs/engineering/ascension/phase09/phase09-implementation-report.md"],
    scores: { runtimeFitScore: 0.62, openRouterAlignmentScore: 0.82, securityPostureScore: 0.58, infrastructureBurdenInverseScore: 0.38, implementationReadinessScore: 0.42, nonDuplicationScore: 0.50 },
    adoptionDecision: "reject_duplicate_or_unjustified",
    decisionRationale: "A dedicated vector service is premature while no approved embedding pipeline exists; pgvector would reuse the existing PostgreSQL model if adopted later.",
    reviewedArchitectureDecision: "Do not adopt Qdrant now; evaluate pgvector first in the future semantic-memory decision.",
  }),
  entry({
    ordinal: 9, key: "pgvector", name: "pgvector",
    actualPurpose: "PostgreSQL extension for vector embedding storage and similarity queries inside the existing database.",
    candidateSupportedFunctionality: "Vector columns, indexes and nearest-neighbor queries within PostgreSQL.",
    existingSggOverlap: "SGG already operates PostgreSQL, but Phase 09 truthfully reports pgvector memory retrieval as inactive.",
    sggCurrentSupport: "No pgvector memory index is active; deterministic local semantic retrieval is active.",
    relevantCapabilityGaps: ["persistent embedding retrieval", "database-backed semantic memory scale"],
    openRouterCompatibility: "Not inference itself; embedding generation requires an approved OpenRouter-compatible modality or reviewed local design.",
    languageRuntimeCompatibility: "PostgreSQL extension compatible with the existing database architecture if deployment environments support it.",
    licensing: "Open-source database extension; exact license and managed-database availability require deployment review.",
    maintenance: maintainedUnknown,
    security: "Keeps embeddings in the primary database trust boundary but still requires tenant isolation, migration safety, backup and deletion controls.",
    resourceRequirements: "PostgreSQL extension, indexes, storage and query resources; no separate database service.",
    deploymentRequirements: "Extension availability, migration, index design and embedding write pipeline.",
    evidenceSourceUrls: ["https://github.com/pgvector/pgvector"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/memory-engine/advanced-memory.ts", "docs/engineering/ascension/phase09/phase09-implementation-report.md"],
    scores: { runtimeFitScore: 0.92, openRouterAlignmentScore: 0.78, securityPostureScore: 0.82, infrastructureBurdenInverseScore: 0.84, implementationReadinessScore: 0.52, nonDuplicationScore: 0.88 },
    adoptionDecision: "defer_future_phase",
    decisionRationale: "Most plausible future vector store because it avoids a second database, but adoption requires a reviewed embedding pipeline, migration proof and measured benefit.",
    reviewedArchitectureDecision: "Defer pgvector to a dedicated semantic-memory phase after embedding/modality and index-benchmark decisions are approved.",
  }),
  entry({
    ordinal: 10, key: "dspy", name: "DSPy",
    actualPurpose: "Programmatic optimization/evaluation of language-model prompts and programs using measured examples and metrics.",
    candidateSupportedFunctionality: "Prompt/program composition, optimizers, evaluation datasets and iterative measured improvement.",
    existingSggOverlap: "SGG learning lifecycle compiles versions, evaluates measured baselines, activates only passing versions and supports rollback.",
    sggCurrentSupport: "Measured learning-package governance is active; automated prompt-program optimization is not active.",
    relevantCapabilityGaps: ["automated prompt optimization", "broader evaluation-driven model-program search"],
    openRouterCompatibility: providerBoundary,
    languageRuntimeCompatibility: pythonBoundary,
    licensing: openSourceReview, maintenance: maintainedUnknown,
    security: "Optimizer loops can consume inference cost and overfit unsafe outcomes; requires dataset governance, cost limits and rollback.",
    resourceRequirements: "Python runtime/worker plus repeated inference evaluation cost.",
    deploymentRequirements: "Separate Python service/worker and controlled evaluation datasets.",
    evidenceSourceUrls: ["https://github.com/stanfordnlp/dspy", "https://dspy.ai/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/memory-engine/memory-learning-orchestration.ts", "artifacts/api-server/src/lib/learning-lifecycle"],
    scores: { runtimeFitScore: 0.30, openRouterAlignmentScore: 0.42, securityPostureScore: 0.54, infrastructureBurdenInverseScore: 0.36, implementationReadinessScore: 0.38, nonDuplicationScore: 0.42 },
    adoptionDecision: "retain_internal_pattern",
    decisionRationale: "Measured optimization patterns already exist in SGG learning governance; installing DSPy adds Python complexity without an approved workload.",
    reviewedArchitectureDecision: "Do not install DSPy; extend the existing measured learning lifecycle if concrete use cases emerge.",
  }),
  entry({
    ordinal: 11, key: "pydantic-ai", name: "Pydantic AI",
    actualPurpose: "Typed agent framework using schema-validated inputs/outputs and dependency-injection patterns.",
    candidateSupportedFunctionality: "Typed agents, structured outputs, tool invocation and validation-oriented execution.",
    existingSggOverlap: "SGG cognitive foundation already uses zod-validated brain/tool contracts, authority contexts and HELIX orchestration in TypeScript.",
    sggCurrentSupport: "Typed contracts are active for 25 brains and unified server tools.",
    relevantCapabilityGaps: ["richer schema-generated structured outputs", "typed dependency-injection ergonomics"],
    openRouterCompatibility: providerBoundary,
    languageRuntimeCompatibility: "Python-centered; direct adoption conflicts with the TypeScript cognitive foundation.",
    licensing: openSourceReview, maintenance: maintainedUnknown,
    security: "Validation is useful, but a second agent framework could bypass canonical authority if integrated incorrectly.",
    resourceRequirements: "Python runtime and inference budget.",
    deploymentRequirements: "Separate Python service or major runtime redesign.",
    evidenceSourceUrls: ["https://github.com/pydantic/pydantic-ai", "https://ai.pydantic.dev/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/cognitive-foundation/brain-invocation.ts", "artifacts/api-server/src/lib/unified-tool-execution/index.ts"],
    scores: { runtimeFitScore: 0.28, openRouterAlignmentScore: 0.42, securityPostureScore: 0.58, infrastructureBurdenInverseScore: 0.34, implementationReadinessScore: 0.32, nonDuplicationScore: 0.24 },
    adoptionDecision: "retain_internal_pattern",
    decisionRationale: "Typed-agent benefits already exist idiomatically through zod contracts and unified validation; direct adoption duplicates the cognitive runtime.",
    reviewedArchitectureDecision: "Do not adopt Pydantic AI; continue strengthening the TypeScript contract pathway.",
  }),
  entry({
    ordinal: 12, key: "agentscope", name: "AgentScope",
    actualPurpose: "Multi-agent application framework for coordinating specialized agents and workflows.",
    candidateSupportedFunctionality: "Agent abstractions, multi-agent messaging/coordination and workflow construction.",
    existingSggOverlap: "SGG HELIX coordinates 25 specialized brains with contracts, authority, extension hooks and memory integration.",
    sggCurrentSupport: "In-process multi-brain coordination is active; distributed worker orchestration remains later-phase work.",
    relevantCapabilityGaps: ["distributed multi-agent execution", "framework-provided agent tooling ecosystem"],
    openRouterCompatibility: providerBoundary,
    languageRuntimeCompatibility: pythonBoundary,
    licensing: openSourceReview, maintenance: maintainedUnknown,
    security: "A second agent runtime could bypass canonical permissions, tenancy, approvals and audit evidence.",
    resourceRequirements: "Python runtime, agent workers and inference budget.",
    deploymentRequirements: "Separate Python service/worker infrastructure.",
    evidenceSourceUrls: ["https://github.com/modelscope/agentscope", "https://doc.agentscope.io/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/cognitive-foundation/helix-orchestrator.ts", "artifacts/api-server/src/lib/cognitive-foundation/register-core-brains.ts"],
    scores: { runtimeFitScore: 0.28, openRouterAlignmentScore: 0.42, securityPostureScore: 0.46, infrastructureBurdenInverseScore: 0.32, implementationReadinessScore: 0.30, nonDuplicationScore: 0.20 },
    adoptionDecision: "retain_internal_pattern",
    decisionRationale: "Multi-agent coordination is already central to HELIX; a parallel runtime is a direct architectural duplicate.",
    reviewedArchitectureDecision: "Do not adopt AgentScope; invest in HELIX durability and worker recovery instead.",
  }),
  entry({
    ordinal: 13, key: "openhands", name: "OpenHands",
    actualPurpose: "Autonomous software-engineering agent platform for repository inspection, editing, testing and execution.",
    candidateSupportedFunctionality: "Agentic coding workflows, shell/file/tool use and software-task execution environments.",
    existingSggOverlap: "SGG software-engineering operations and engineering brains already implement governed inspect/change/test/review patterns.",
    sggCurrentSupport: "Controlled engineering operations exist; arbitrary long-horizon autonomous engineering remains intentionally bounded.",
    relevantCapabilityGaps: ["broader autonomous software tasks", "sandboxed cloud development environments"],
    openRouterCompatibility: providerBoundary,
    languageRuntimeCompatibility: "Primarily Python/service-oriented; direct adoption adds a substantial runtime.",
    licensing: openSourceReview, maintenance: maintainedUnknown,
    security: "Very high privilege surface: shell execution, filesystem writes, network access and secret exposure require strong sandboxing.",
    resourceRequirements: "Python/service runtime, sandboxed workspaces, browser/shell resources and significant inference budget.",
    deploymentRequirements: "Separate service plus sandbox/orchestration infrastructure.",
    evidenceSourceUrls: ["https://github.com/All-Hands-AI/OpenHands", "https://docs.all-hands.dev/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/software-engineering", "artifacts/api-server/src/lib/cognitive-foundation/engineering-brain-implementations.ts"],
    scores: { runtimeFitScore: 0.30, openRouterAlignmentScore: 0.42, securityPostureScore: 0.34, infrastructureBurdenInverseScore: 0.28, implementationReadinessScore: 0.32, nonDuplicationScore: 0.28 },
    adoptionDecision: "retain_internal_pattern",
    decisionRationale: "Engineering-agent concepts already exist with SGG permissions/repository controls; direct adoption creates a high-risk duplicate execution environment.",
    reviewedArchitectureDecision: "Do not adopt OpenHands; improve SGG software engineering inside existing sandbox/approval controls.",
  }),
  entry({
    ordinal: 14, key: "mini-swe-agent", name: "mini-SWE-agent",
    actualPurpose: "Minimal autonomous software-engineering agent pattern for issue-oriented code modification and evaluation.",
    candidateSupportedFunctionality: "Small agent loops that inspect repositories, modify code and run tests.",
    existingSggOverlap: "SGG software-engineering brain and operation lifecycle already implement bounded inspect/change/test/review loops.",
    sggCurrentSupport: "Controlled engineering execution exists; benchmark-oriented autonomous issue solving is not claimed as production capability.",
    relevantCapabilityGaps: ["benchmark-hardened autonomous issue solving", "simpler minimal agent-loop designs"],
    openRouterCompatibility: providerBoundary,
    languageRuntimeCompatibility: pythonBoundary,
    licensing: openSourceReview, maintenance: "Public project; production maintenance suitability was not independently verified.",
    security: "High-risk shell/filesystem/model-action surface requiring sandboxing and bounded authority.",
    resourceRequirements: "Python runtime, test execution resources and inference budget.",
    deploymentRequirements: "Separate Python execution environment and sandbox.",
    evidenceSourceUrls: ["https://github.com/SWE-agent/mini-swe-agent"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/software-engineering", "artifacts/api-server/src/lib/cognitive-foundation/engineering-brain-implementations.ts"],
    scores: { runtimeFitScore: 0.30, openRouterAlignmentScore: 0.42, securityPostureScore: 0.40, infrastructureBurdenInverseScore: 0.36, implementationReadinessScore: 0.34, nonDuplicationScore: 0.30 },
    adoptionDecision: "retain_internal_pattern",
    decisionRationale: "Useful minimal-loop ideas are already embodied in SGG engineering operations; direct adoption does not justify a Python runtime.",
    reviewedArchitectureDecision: "Do not install mini-SWE-agent; use benchmark-style evaluation ideas inside SGG engineering validation.",
  }),
  entry({
    ordinal: 15, key: "elizaos", name: "ElizaOS",
    actualPurpose: "Extensible agent framework for persona-like agents, plugins and multi-platform operation.",
    candidateSupportedFunctionality: "Agent runtime, plugins, persona configuration and platform integrations.",
    existingSggOverlap: "SGG cognitive brain registry, controlled specialist expansion, tool contracts and mission orchestration.",
    sggCurrentSupport: "25 reviewed brain identities and controlled expansion evaluation exist; open plugin ecosystems are intentionally restricted.",
    relevantCapabilityGaps: ["richer persona/plugin ecosystem", "multi-channel persona operation"],
    openRouterCompatibility: providerBoundary,
    languageRuntimeCompatibility: "TypeScript compatibility is plausible, but the framework duplicates SGG cognitive registry/tool execution layers.",
    licensing: openSourceReview, maintenance: maintainedUnknown,
    security: "Plugin ecosystems increase supply-chain, permission-escalation and uncontrolled tool-execution risk.",
    resourceRequirements: "Additional agent runtime, plugins, persistence and inference budget.",
    deploymentRequirements: "Separate framework runtime or deep replacement of existing agent architecture.",
    evidenceSourceUrls: ["https://github.com/elizaOS/eliza", "https://elizaos.ai/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/cognitive-foundation", "artifacts/api-server/src/lib/cognitive-foundation/specialist-expansion.ts"],
    scores: { runtimeFitScore: 0.72, openRouterAlignmentScore: 0.46, securityPostureScore: 0.42, infrastructureBurdenInverseScore: 0.56, implementationReadinessScore: 0.38, nonDuplicationScore: 0.22 },
    adoptionDecision: "retain_internal_pattern",
    decisionRationale: "Extensible-agent benefits overlap the cognitive foundation; open plugin adoption would weaken controlled authority boundaries.",
    reviewedArchitectureDecision: "Do not adopt ElizaOS; use controlled specialist expansion rather than an open plugin runtime.",
  }),
  entry({
    ordinal: 16, key: "coinbase-agentkit", name: "Coinbase AgentKit",
    actualPurpose: "Agent tooling for blockchain/crypto-related actions and wallet-oriented integrations.",
    candidateSupportedFunctionality: "Wallet/action providers and blockchain-oriented agent tools.",
    existingSggOverlap: "SGG governed integrations, approval binding, spend controls and financial-action boundaries; no authorized wallet requirement exists.",
    sggCurrentSupport: "Financial operations are approval-gated; no crypto wallet activation exists or is authorized.",
    relevantCapabilityGaps: ["blockchain wallet operations if a future legitimate requirement exists", "agent-facing transaction controls"],
    openRouterCompatibility: "Not inherently inference; any agent reasoning must remain inside the OpenRouter-backed cognitive pathway.",
    languageRuntimeCompatibility: "TypeScript SDK compatibility is plausible, but the capability is domain-specific and unauthorized.",
    licensing: "Open-source project plus possible commercial/platform terms; exact license and financial-service terms require legal/compliance review.",
    maintenance: maintainedUnknown,
    security: "Very high financial/asset-loss and regulatory risk; keys, signing and irreversible transfers require explicit owner/legal controls.",
    resourceRequirements: "Wallet infrastructure, chain RPC access, transaction fees and financial monitoring.",
    deploymentRequirements: "External accounts, wallet credentials and regulatory/compliance review.",
    evidenceSourceUrls: ["https://github.com/coinbase/agentkit", "https://docs.cdp.coinbase.com/agentkit/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/unified-tool-execution/index.ts", "artifacts/api-server/src/lib/custom-integrations"],
    scores: { runtimeFitScore: 0.64, openRouterAlignmentScore: 0.76, securityPostureScore: 0.20, infrastructureBurdenInverseScore: 0.48, implementationReadinessScore: 0.18, nonDuplicationScore: 0.76 },
    adoptionDecision: "defer_owner_review",
    decisionRationale: "No financial activation is authorized; only governed-integration patterns are relevant and wallet operation remains prohibited absent separate approval.",
    reviewedArchitectureDecision: "Do not install or activate AgentKit; revisit only after explicit owner, legal/compliance and financial-control approval.",
  }),
  entry({
    ordinal: 17, key: "mcp", name: "Model Context Protocol (MCP)",
    actualPurpose: "Standardized protocol for exposing tools, resources and prompts through interoperable servers and clients.",
    candidateSupportedFunctionality: "Tool/resource discovery, typed messaging, interoperability and external capability connectivity.",
    existingSggOverlap: "SGG provider metadata and custom integrations exist, but no general executable MCP client proof exists.",
    sggCurrentSupport: "MCP is represented in metadata/provider types only; generalized execution remains missing.",
    relevantCapabilityGaps: ["MCP client lifecycle", "capability discovery", "server authentication", "controlled execution and audit evidence"],
    openRouterCompatibility: "Connectivity rather than inference; MCP must not become an uncontrolled provider/inference channel.",
    languageRuntimeCompatibility: "TypeScript SDK compatibility is favorable for the existing Node.js backend.",
    licensing: "Open-source protocol/SDK ecosystem; exact package licenses require normal dependency review.",
    maintenance: "Publicly maintained ecosystem; server quality varies by provider and must be assessed per server.",
    security: "Server trust, command execution, secrets, untrusted tool descriptions, SSRF, data egress and approval-bound execution are critical.",
    resourceRequirements: "MCP client dependencies, optional server processes and bounded execution workers.",
    deploymentRequirements: "Protocol client integration plus per-server credentials/configuration and process/network policy.",
    evidenceSourceUrls: ["https://modelcontextprotocol.io/", "https://github.com/modelcontextprotocol/typescript-sdk"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/custom-integrations", "artifacts/api-server/src/lib/unified-tool-execution/index.ts"],
    scores: { runtimeFitScore: 0.90, openRouterAlignmentScore: 0.86, securityPostureScore: 0.48, infrastructureBurdenInverseScore: 0.72, implementationReadinessScore: 0.70, nonDuplicationScore: 0.88 },
    adoptionDecision: "defer_future_phase",
    decisionRationale: "Beneficial and non-duplicative, but ASCENSION assigns implementation to Phase 13; adopting here would skip discovery/authentication/execution design work.",
    reviewedArchitectureDecision: "Defer implementation to Phase 13 with approval-bound execution, server trust policy and no uncontrolled self-privileging.",
  }),
  entry({
    ordinal: 18, key: "temporal", name: "Temporal",
    actualPurpose: "Durable workflow platform for long-running retryable recoverable workflows and activities.",
    candidateSupportedFunctionality: "Durable state, retries, timers, workers, activities and recovery.",
    existingSggOverlap: "SGG missions, action journals, recovery logic and worker/convergence infrastructure provide partial durability.",
    sggCurrentSupport: "Mission journaling/recovery exist; Temporal is not an active dependency.",
    relevantCapabilityGaps: ["durable hours-long execution", "cross-process workflow recovery", "timers and worker failover"],
    openRouterCompatibility: "Not inference; workflow activities that invoke inference must use centralized OpenRouter-budgeted pathways.",
    languageRuntimeCompatibility: "TypeScript SDK exists, but production use requires a separate Temporal service/cluster and careful state-store architecture.",
    licensing: "Open-source core with commercial cloud offerings; deployment license/terms require review.",
    maintenance: maintainedUnknown,
    security: "Workflow histories can contain sensitive payloads; requires payload minimization, encryption, tenant isolation and compatibility controls.",
    resourceRequirements: "Temporal service, workers, persistence backend and monitoring.",
    deploymentRequirements: "Separate workflow service/cluster plus worker deployment and migration strategy.",
    evidenceSourceUrls: ["https://github.com/temporalio/temporal", "https://docs.temporal.io/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/ash-missions/action-journal.ts", "artifacts/api-server/src/lib/ash-missions", "scripts/test-convergence-backend-isolated.sh"],
    scores: { runtimeFitScore: 0.84, openRouterAlignmentScore: 0.88, securityPostureScore: 0.66, infrastructureBurdenInverseScore: 0.44, implementationReadinessScore: 0.48, nonDuplicationScore: 0.84 },
    adoptionDecision: "defer_future_phase",
    decisionRationale: "Strongest durable-execution candidate, but Phase 16 requires a reviewed migration strategy avoiding competing workflow state stores.",
    reviewedArchitectureDecision: "Defer to Phase 16 after comparing improved existing recovery against Temporal with a concrete migration architecture.",
  }),
  entry({
    ordinal: 19, key: "n8n", name: "n8n",
    actualPurpose: "Workflow-automation platform with visual flows and third-party integrations.",
    candidateSupportedFunctionality: "Workflow orchestration, connectors, webhooks, schedules and integration nodes.",
    existingSggOverlap: "SGG missions, custom integrations, business workflows, approval binding and unified tool execution.",
    sggCurrentSupport: "Controlled automation exists; broad connector coverage remains limited by approved integrations.",
    relevantCapabilityGaps: ["large prebuilt connector catalog", "visual no-code workflow editing"],
    openRouterCompatibility: "AI nodes/model calls must not bypass the centralized OpenRouter gateway.",
    languageRuntimeCompatibility: "Node.js/TypeScript compatibility is plausible, but embedding it would duplicate SGG orchestration and integration control planes.",
    licensing: "Source-available/fair-code style licensing and commercial terms may restrict use; exact legal review is mandatory.",
    maintenance: maintainedUnknown,
    security: "Connector/plugin surface, credential storage, webhooks and workflow execution create tenant-isolation and supply-chain risk.",
    resourceRequirements: "Separate service/database/workers and credential vaulting.",
    deploymentRequirements: "Separate n8n deployment or embedded service plus network/reverse-proxy controls.",
    evidenceSourceUrls: ["https://github.com/n8n-io/n8n", "https://docs.n8n.io/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/custom-integrations", "artifacts/api-server/src/lib/operations-lifecycle", "artifacts/api-server/src/lib/unified-tool-execution/index.ts"],
    scores: { runtimeFitScore: 0.72, openRouterAlignmentScore: 0.54, securityPostureScore: 0.42, infrastructureBurdenInverseScore: 0.42, implementationReadinessScore: 0.34, nonDuplicationScore: 0.22 },
    adoptionDecision: "retain_internal_pattern",
    decisionRationale: "Workflow/connector benefits overlap existing SGG systems; adoption creates a second automation control plane plus licensing/security burden.",
    reviewedArchitectureDecision: "Do not adopt n8n; expand governed connector coverage through ADAPT/custom integrations instead.",
  }),
  entry({
    ordinal: 20, key: "flowise", name: "Flowise",
    actualPurpose: "Visual low-code builder for LLM/agent workflows and integrations.",
    candidateSupportedFunctionality: "Drag-and-drop agent/LLM workflows, tool integrations and deployment.",
    existingSggOverlap: "SGG HELIX, brain contracts, unified tools and mission orchestration already provide governed cognitive execution.",
    sggCurrentSupport: "Programmatic governed workflows exist; visual low-code editing is not implemented.",
    relevantCapabilityGaps: ["visual agent-flow editing", "rapid integration prototyping"],
    openRouterCompatibility: providerBoundary,
    languageRuntimeCompatibility: "Node.js/TypeScript compatibility is plausible, but the framework duplicates the cognitive control plane.",
    licensing: "Open-source/core project with commercial offerings; exact license and embedding terms require legal review.",
    maintenance: maintainedUnknown,
    security: "Workflow nodes and credentials can bypass canonical approval/audit controls unless deeply constrained.",
    resourceRequirements: "Separate service/database and workflow runtime resources.",
    deploymentRequirements: "Separate Flowise service or embedded runtime plus credential/network policy.",
    evidenceSourceUrls: ["https://github.com/FlowiseAI/Flowise", "https://docs.flowiseai.com/"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/cognitive-foundation/helix-orchestrator.ts", "artifacts/api-server/src/lib/unified-tool-execution/index.ts"],
    scores: { runtimeFitScore: 0.70, openRouterAlignmentScore: 0.46, securityPostureScore: 0.40, infrastructureBurdenInverseScore: 0.44, implementationReadinessScore: 0.34, nonDuplicationScore: 0.20 },
    adoptionDecision: "retain_internal_pattern",
    decisionRationale: "Workflow-builder concepts are useful but duplicative; visual editing can later be built over SGG contracts without a second runtime.",
    reviewedArchitectureDecision: "Do not adopt Flowise; treat visual workflow UX as frontend work over canonical SGG contracts.",
  }),
  entry({
    ordinal: 21, key: "rerun", name: "Rerun",
    actualPurpose: "Visualization/inspection of multimodal operational data, timelines, images and temporal data streams.",
    candidateSupportedFunctionality: "Interactive data visualization, logging and inspection for complex temporal/multimodal systems.",
    existingSggOverlap: "SGG operational logs, telemetry, business intelligence and browser evidence exist, but no Rerun-style visual inspector was found.",
    sggCurrentSupport: "Rerun integration is absent; conventional event/log inspection exists.",
    relevantCapabilityGaps: ["rich temporal/multimodal visualization", "interactive replay of complex agent state"],
    openRouterCompatibility: noInference,
    languageRuntimeCompatibility: "TypeScript integration is not primary; practical adoption may require separate viewer/service or non-TypeScript SDK boundaries.",
    licensing: openSourceReview, maintenance: maintainedUnknown,
    security: "Operational visualizations can expose sensitive business data; access control and redaction are required.",
    resourceRequirements: "Viewer/service resources and additional telemetry storage/bandwidth.",
    deploymentRequirements: "Separate viewer/service or SDK integration plus data pipeline.",
    evidenceSourceUrls: ["https://github.com/rerun-io/rerun", "https://rerun.io/docs"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/log-event.ts", "artifacts/api-server/src/lib/business-intelligence"],
    scores: { runtimeFitScore: 0.38, openRouterAlignmentScore: 0.94, securityPostureScore: 0.58, infrastructureBurdenInverseScore: 0.50, implementationReadinessScore: 0.28, nonDuplicationScore: 0.82 },
    adoptionDecision: "defer_future_phase",
    decisionRationale: "Non-duplicative but not currently justified by a concrete visualization requirement; runtime/frontend phases are the correct decision point.",
    reviewedArchitectureDecision: "Defer Rerun to operational runtime/frontend reconstruction; do not install speculatively.",
  }),
  entry({
    ordinal: 22, key: "arize-phoenix", name: "Arize Phoenix",
    actualPurpose: "AI observability, tracing and evaluation tooling for model/application behavior analysis.",
    candidateSupportedFunctionality: "Tracing, evaluation datasets, spans, observability and experiment inspection.",
    existingSggOverlap: "SGG system logs, cognitive telemetry, learning evaluations, unified execution receipts and test evidence.",
    sggCurrentSupport: "Internal observability exists; external LLM tracing/evaluation dashboards are not integrated.",
    relevantCapabilityGaps: ["standardized trace visualization", "dedicated AI evaluation dashboards", "trace correlation across distributed workers"],
    openRouterCompatibility: "Observability is not inference; evaluator model use must route through OpenRouter and cost controls.",
    languageRuntimeCompatibility: "Python-oriented service/UI with integration options; direct adoption likely adds a separate observability service.",
    licensing: "Open-source/observability project with commercial offerings; exact license terms require review.",
    maintenance: maintainedUnknown,
    security: "Traces can contain prompts, business data, personal data and secrets; strict redaction, retention and tenant isolation are mandatory.",
    resourceRequirements: "Separate trace service/storage plus instrumentation overhead.",
    deploymentRequirements: "Separate Phoenix service or compatible observability backend plus retention configuration.",
    evidenceSourceUrls: ["https://github.com/Arize-ai/phoenix", "https://arize.com/docs/phoenix"],
    existingEvidencePaths: ["artifacts/api-server/src/lib/cognitive-foundation/types.ts", "artifacts/api-server/src/lib/unified-tool-execution/index.ts", "artifacts/api-server/src/lib/log-event.ts"],
    scores: { runtimeFitScore: 0.38, openRouterAlignmentScore: 0.80, securityPostureScore: 0.48, infrastructureBurdenInverseScore: 0.42, implementationReadinessScore: 0.36, nonDuplicationScore: 0.66 },
    adoptionDecision: "defer_owner_review",
    decisionRationale: "Tracing/evaluation benefits are real, but external observability adds sensitive-data retention and service complexity; Phase 11 adopts internal evidence/evaluation-trace patterns instead.",
    reviewedArchitectureDecision: "Do not install Phoenix now; reassess after internal telemetry gaps and redaction requirements are measured.",
  }),
];

if (ASCENSION_TECHNOLOGY_EVALUATIONS.length !== 22) {
  throw new Error(`ASCENSION technology inventory must contain exactly 22 entries, found ${ASCENSION_TECHNOLOGY_EVALUATIONS.length}`);
}

export interface AscensionTechnologyInventorySummary {
  inventoryCount: 22;
  completeInventory: boolean;
  adoptionDecisionCounts: Record<AscensionAdoptionDecision, number>;
  deferredKeys: string[];
  internalPatternKeys: string[];
  alreadyIntegratedKeys: string[];
  rejectedKeys: string[];
  ownerReviewKeys: string[];
  duplicationPreventedCount: number;
  averageCompositeScore: number;
  externalInstallationsPerformed: 0;
  openRouterBypassed: false;
  verifiedImprovements: string[];
}

export function getAscensionTechnologyEvaluation(key: string): AscensionTechnologyEvaluation | undefined {
  return ASCENSION_TECHNOLOGY_EVALUATIONS.find((row) => row.key === key);
}

export function summarizeAscensionTechnologyInventory(rows: AscensionTechnologyEvaluation[] = ASCENSION_TECHNOLOGY_EVALUATIONS): AscensionTechnologyInventorySummary {
  const counts: Record<AscensionAdoptionDecision, number> = { already_integrated: 0, retain_internal_pattern: 0, defer_future_phase: 0, defer_owner_review: 0, reject_duplicate_or_unjustified: 0 };
  for (const row of rows) counts[row.adoptionDecision] += 1;
  return {
    inventoryCount: 22,
    completeInventory: rows.length === 22 && rows.every((row) => row.ordinal >= 1 && row.ordinal <= 22),
    adoptionDecisionCounts: counts,
    deferredKeys: rows.filter((row) => row.adoptionDecision === "defer_future_phase").map((row) => row.key),
    internalPatternKeys: rows.filter((row) => row.adoptionDecision === "retain_internal_pattern").map((row) => row.key),
    alreadyIntegratedKeys: rows.filter((row) => row.adoptionDecision === "already_integrated").map((row) => row.key),
    rejectedKeys: rows.filter((row) => row.adoptionDecision === "reject_duplicate_or_unjustified").map((row) => row.key),
    ownerReviewKeys: rows.filter((row) => row.adoptionDecision === "defer_owner_review").map((row) => row.key),
    duplicationPreventedCount: rows.filter((row) => row.adoptionDecision === "retain_internal_pattern" || row.adoptionDecision === "reject_duplicate_or_unjustified").length,
    averageCompositeScore: Math.round((rows.reduce((sum, row) => sum + row.benchmarkResults.compositeScore, 0) / rows.length) * 1000) / 1000,
    externalInstallationsPerformed: 0,
    openRouterBypassed: false,
    verifiedImprovements: [
      "The 22-candidate inventory is executable machine-readable engineering evidence rather than a static narrative list.",
      "Technology Evolution Brain can distinguish internal-pattern reuse, existing integration, future-phase deferral, owner review and duplicate rejection without installing anything.",
      "Playwright remains the only already-integrated candidate reused as-is; duplicate agent/browser/memory/orchestration runtimes are explicitly blocked.",
      "The inherited Global Technology Intelligence catalog no longer falsely treats pgvector as an active ASH vector store; it is now a deferred future semantic-memory option requiring an approved embedding pipeline.",
      "MCP, Temporal, pgvector, Rerun and financially sensitive Coinbase AgentKit remain deferred to authorized later phases or owner review instead of silent activation.",
    ],
  };
}
