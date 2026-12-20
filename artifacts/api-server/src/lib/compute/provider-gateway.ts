import type { ComputeProviderGateway, ComputeProviderOperation } from "./contracts";
import { ComputeProviderActivationError, ComputeProviderUnsupportedError } from "./errors";
import { E2BComputeProvider, E2B_PROVIDER_ID, type E2BActivationMode } from "./providers/e2b";

export const COMPUTE_PROVIDER_GATEWAY_VERSION = "nexus-provider-gateway/v1";

export interface ComputeProviderEnvironment {
  NEXUS_E2B_API_KEY?: string;
  NEXUS_E2B_ACTIVATION_MODE?: string;
  NEXUS_E2B_TEMPLATE?: string;
}

function activationMode(value: string | undefined): E2BActivationMode {
  if (value === "provider_contract_test") return "provider_contract_test";
  if (value === "production") return "production";
  return "disabled";
}

export function createComputeProvider(providerId = E2B_PROVIDER_ID, env: ComputeProviderEnvironment = process.env): ComputeProviderGateway {
  if (providerId !== E2B_PROVIDER_ID) {
    throw new ComputeProviderUnsupportedError("compute-provider-gateway", "provider_lookup", `unknown compute provider ${providerId}`);
  }
  const mode = activationMode(env.NEXUS_E2B_ACTIVATION_MODE);
  if (mode === "production") {
    throw new ComputeProviderActivationError(
      providerId,
      "production compute activation is unavailable until owner approval, commercial authorization, verified live pricing/metering and production credential validation are completed",
    );
  }
  return new E2BComputeProvider({
    apiKey: env.NEXUS_E2B_API_KEY,
    activationMode: mode,
    template: env.NEXUS_E2B_TEMPLATE,
  });
}

export function assertComputeProviderOperation(provider: ComputeProviderGateway, operation: ComputeProviderOperation, reportOperations: Record<ComputeProviderOperation, "supported" | "unsupported" | "requires_verification">): void {
  const support = reportOperations[operation];
  if (support !== "supported") {
    throw new ComputeProviderUnsupportedError(provider.providerId, operation, `operation is ${support.replace(/_/g, " ")}`);
  }
}

export function computeProviderActivationBlockers(): string[] {
  return [
    "owner-controlled E2B account credentials are not configured",
    "commercial embedded/customer-facing use authorization is unverified",
    "exact provider rate-card/versioned pricing review is incomplete",
    "fixed-precision compute credits and deterministic spending limits exist offline but remain commercially inactive pending legal, accounting, payment-provider and owner review",
    "live provider pricing, metering and reconciliation have not been verified against an owner-authorized provider account",
    "production activation mode is deliberately rejected by the centralized gateway",
  ];
}
