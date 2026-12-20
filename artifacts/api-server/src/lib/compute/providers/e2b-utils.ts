import { randomUUID } from "crypto";
import type { ComputeExecutionIntent, ComputeProviderReference, ComputeResourceSpec } from "../contracts";
import { ComputeProviderUnsupportedError, ComputeProviderValidationError } from "../errors";
import { E2B_PROVIDER_ID } from "./e2b-capabilities";

export function nowIso(): string {
  return new Date().toISOString();
}

export function shellQuote(value: string): string {
  if (!value) return "''";
  if (!/[^\w@%+=:,./-]/.test(value)) return value;
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

export function providerIdempotencyKey(intent: ComputeExecutionIntent): string {
  const source = intent.idempotencyKey || intent.intentId;
  const normalized = source.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return `nexus-${normalized || randomUUID()}`.slice(0, 255);
}

export function sandboxMetadata(intent: ComputeExecutionIntent): Record<string, string> {
  const values: Record<string, string> = {
    nexus: "true",
    intent_id: intent.intentId,
    user_id: String(intent.userId),
    profile_key: intent.profileKey,
  };
  if (intent.businessId != null) values.business_id = String(intent.businessId);
  if (intent.workspaceId != null) values.workspace_id = String(intent.workspaceId);
  if (intent.missionId) values.mission_id = intent.missionId;
  if (intent.runtimeJobId) values.runtime_job_id = intent.runtimeJobId;
  return values;
}

export function assertPositiveInteger(value: number, field: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new ComputeProviderValidationError(E2B_PROVIDER_ID, `${field} must be a positive integer`);
  }
}

export function assertAllowedEnv(env: Record<string, string>): void {
  for (const key of Object.keys(env)) {
    if (/^e2b/i.test(key) || (/provider/i.test(key) && /key|token|secret/i.test(key))) {
      throw new ComputeProviderValidationError(E2B_PROVIDER_ID, `environment variable ${key} is reserved for provider credentials`);
    }
  }
}

export function isCommandExitError(error: unknown): error is { exitCode: number; stdout?: string; stderr?: string } {
  return typeof (error as { exitCode?: unknown })?.exitCode === "number";
}

export function isTimeoutError(error: unknown): boolean {
  const name = (error as { name?: unknown })?.name;
  return name === "TimeoutError" || /timed?\s*out/i.test(error instanceof Error ? error.message : String(error));
}

export function makeReference(providerComputerId: string, providerState: string, metadataValue?: Record<string, unknown>): ComputeProviderReference {
  return {
    providerId: E2B_PROVIDER_ID,
    providerComputerId,
    providerState,
    createdAt: nowIso(),
    metadata: metadataValue,
  };
}

export function validateResourceSpec(resources: ComputeResourceSpec, operation: string): void {
  if ((resources.osFamily ?? "linux") !== "linux") {
    throw new ComputeProviderUnsupportedError(E2B_PROVIDER_ID, operation, `OS family ${resources.osFamily} is not verified for E2B desktop`);
  }
  if ((resources.architecture ?? "x86_64") !== "x86_64") {
    throw new ComputeProviderUnsupportedError(E2B_PROVIDER_ID, operation, `architecture ${resources.architecture} is not verified for E2B desktop`);
  }
  if (resources.gpu) {
    throw new ComputeProviderUnsupportedError(E2B_PROVIDER_ID, operation, "GPU resources are not verified for E2B desktop");
  }
  if (resources.cpuCount != null) assertPositiveInteger(resources.cpuCount, "cpuCount");
  if (resources.memoryMb != null) assertPositiveInteger(resources.memoryMb, "memoryMb");
  if (operation === "computer_create" && resources.storageMb != null) {
    throw new ComputeProviderUnsupportedError(
      E2B_PROVIDER_ID,
      operation,
      "per-sandbox arbitrary disk sizing is not exposed by the verified SDK path; custom template disk sizing requires separate provider verification",
    );
  }
}
