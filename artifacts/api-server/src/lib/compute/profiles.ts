import type { ComputeProfileDefinition, ComputeProfileKey, ComputeResourceSpec } from "./contracts";
import { assertComputeMicros } from "./contracts";
import { ComputeProviderActivationError } from "./errors";

export const COMPUTE_PROFILE_CONTRACT_VERSION = "nexus-compute-profiles/v1";

export interface ComputeProfileCatalogEntry extends ComputeProfileDefinition {
  activationStatus: "inactive_pending_provider_rate_verification" | "active";
  providerVerificationRequired: string[];
}

function profile(
  profileKey: ComputeProfileKey,
  displayName: string,
  supportedResources: ComputeResourceSpec,
  maxRuntimeSeconds: number,
  eligibilityRequirements: string[],
  authorizationRequirements: string[],
): ComputeProfileCatalogEntry {
  return {
    profileKey,
    displayName,
    supportedResources,
    maxRuntimeSeconds,
    estimatedCostMicrosPerHour: null,
    eligibilityRequirements,
    authorizationRequirements,
    version: COMPUTE_PROFILE_CONTRACT_VERSION,
    active: false,
    activationStatus: "inactive_pending_provider_rate_verification",
    providerVerificationRequired: [
      "current provider resource support",
      "current provider rate-card version",
      "commercial authorization",
      "provider-enforced network egress and data-exfiltration isolation evidence",
      "owner activation approval",
    ],
  };
}

// Desired catalog templates. They are inactive by default and are not a claim
// that E2B or any other provider currently supports every exact specification.
// Provider rate cards and owner activation decide whether a profile can be used.
export const DEFAULT_COMPUTE_PROFILES: readonly ComputeProfileCatalogEntry[] = [
  profile(
    "lightweight_research",
    "Lightweight research",
    { cpuCount: 1, memoryMb: 1024, storageMb: 2048, gpu: false, osFamily: "linux", architecture: "x86_64" },
    30 * 60,
    ["non_sensitive_research", "customer_compute_permission"],
    ["compute_credit_reservation", "business_or_general_workspace_context"],
  ),
  profile(
    "standard_business_operations",
    "Standard business operations",
    { cpuCount: 2, memoryMb: 2048, storageMb: 8192, gpu: false, osFamily: "linux", architecture: "x86_64" },
    2 * 60 * 60,
    ["business_operations_task", "customer_compute_permission"],
    ["compute_credit_reservation", "canonical_business_context"],
  ),
  profile(
    "software_engineering",
    "Software engineering",
    { cpuCount: 4, memoryMb: 8192, storageMb: 20480, gpu: false, osFamily: "linux", architecture: "x86_64" },
    4 * 60 * 60,
    ["software_engineering_task", "customer_compute_permission"],
    ["compute_credit_reservation", "workspace_artifact_delivery"],
  ),
  profile(
    "advanced_development",
    "Advanced development",
    { cpuCount: 8, memoryMb: 16384, storageMb: 40960, gpu: false, osFamily: "linux", architecture: "x86_64" },
    8 * 60 * 60,
    ["advanced_engineering_need", "customer_compute_permission"],
    ["compute_credit_reservation", "elevated_resource_approval"],
  ),
  profile(
    "high_performance",
    "High-performance workloads",
    { cpuCount: 16, memoryMb: 32768, storageMb: 81920, gpu: false, osFamily: "linux", architecture: "x86_64" },
    12 * 60 * 60,
    ["measured_performance_need", "customer_compute_permission"],
    ["compute_credit_reservation", "owner_or_customer_high_cost_approval"],
  ),
  profile(
    "enterprise",
    "Enterprise computing",
    { cpuCount: 32, memoryMb: 32768, storageMb: 102400, gpu: false, osFamily: "linux", architecture: "x86_64" },
    24 * 60 * 60,
    ["enterprise_entitlement", "documented_workload_requirement"],
    ["compute_credit_reservation", "owner_activation_approval", "provider_capacity_verification"],
  ),
] as const;

export function getComputeProfile(profileKey: ComputeProfileKey, entries: readonly ComputeProfileCatalogEntry[] = DEFAULT_COMPUTE_PROFILES): ComputeProfileCatalogEntry | null {
  return entries.find((entry) => entry.profileKey === profileKey) ?? null;
}

export function assertUsableComputeProfile(entry: ComputeProfileCatalogEntry): void {
  if (!entry.active || entry.activationStatus !== "active") {
    throw new ComputeProviderActivationError("compute-profile-catalog", `profile ${entry.profileKey} is inactive pending provider support, verified rates, commercial authorization, provider-enforced network isolation evidence and owner activation approval`);
  }
  if (entry.estimatedCostMicrosPerHour != null) {
    const micros = Number(entry.estimatedCostMicrosPerHour);
    assertComputeMicros(micros, "estimatedCostMicrosPerHour");
  }
}

export function validateComputeProfileCatalog(entries: readonly ComputeProfileCatalogEntry[]): string[] {
  const errors: string[] = [];
  const keys = new Set<string>();
  for (const entry of entries) {
    if (keys.has(entry.profileKey)) errors.push(`duplicate profile ${entry.profileKey}`);
    keys.add(entry.profileKey);
    if (!Number.isInteger(entry.maxRuntimeSeconds) || entry.maxRuntimeSeconds <= 0) errors.push(`${entry.profileKey} has invalid maxRuntimeSeconds`);
    if (entry.estimatedCostMicrosPerHour != null && !/^\d+$/.test(entry.estimatedCostMicrosPerHour)) errors.push(`${entry.profileKey} estimated cost is not integer micros`);
    if (entry.active && entry.activationStatus !== "active") errors.push(`${entry.profileKey} active flag conflicts with activation status`);
  }
  return errors;
}
