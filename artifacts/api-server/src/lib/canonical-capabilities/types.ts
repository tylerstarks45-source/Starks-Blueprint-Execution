export type CanonicalCapabilityRecordType =
  | "cognitive_capability"
  | "backend_feature_capability"
  | "internal_subsystem"
  | "shared_infrastructure"
  | "nexus_business_capability";

export type CanonicalApiOperation = string | {
  endpointId?: string;
  operationId?: string;
  source?: unknown;
  [key: string]: unknown;
};

export interface CanonicalCapabilitySeed {
  canonicalId: string;
  recordType: CanonicalCapabilityRecordType | string;
  name: string;
  description: string;
  aliases: string[];
  originalProgram: string;
  authoritativeOwner: string;
  responsibleBrainOrSystem: string;
  implementationEntryPoints: string[];
  consumingBrains: string[];
  ashTools: string[];
  apiOperations: CanonicalApiOperation[];
  requiredPermissions: string[];
  modelRequirements: Record<string, unknown>;
  databaseDependencies: string[];
  workerDependencies: string[];
  resourceAccountingRequirements: Record<string, unknown>;
  operationalMaturity: string;
  controlledEvidence: string[];
  liveEvidence: string[];
  knownLimitations: string[];
  frontendIntegrationRequirements: string[];
  sourceIdentity: Record<string, unknown>;
  version: string;
  sourceHash: string;
}

export type CapabilityReuseOutcome = "reuse" | "extend" | "new_implementation" | "review_required";

export interface CanonicalCapabilitySearchOptions {
  query?: string;
  recordTypes?: string[];
  includeInternal?: boolean;
  limit?: number;
}

export interface CapabilityReuseAssessment {
  outcome: CapabilityReuseOutcome;
  canonicalId: string | null;
  canonicalCapabilityDbId: number | null;
  similarityScoreBasisPoints: number;
  rationale: string;
  candidates: Array<{
    canonicalId: string;
    name: string;
    recordType: string;
    scoreBasisPoints: number;
    matchedAlias: string | null;
  }>;
}
