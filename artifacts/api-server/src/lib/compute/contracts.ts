// Project NEXUS Phase 2 architecture contracts.
//
// These types define the provider-independent computing boundary. They are not
// a live provider implementation and must not be used as evidence that cloud
// computers, streaming or paid compute execution are operational.

export const COMPUTE_ARCHITECTURE_VERSION = "nexus-compute-architecture/v1";
export const COMPUTE_CREDIT_MICROS_PER_DOLLAR = 1_000_000;
export const COMPUTE_CREDIT_MICROS_PER_CENT = 10_000;

export const COMPUTE_PROVIDER_OPERATIONS = [
  "computer_create",
  "computer_start",
  "computer_shutdown",
  "computer_terminate",
  "computer_suspend",
  "computer_resume",
  "computer_status",
  "resource_configure",
  "command_execute",
  "file_operate",
  "screenshot_capture",
  "mouse_control",
  "keyboard_control",
  "desktop_stream",
  "usage_retrieve",
  "session_recover",
  "state_preserve",
] as const;

export type ComputeProviderOperation = (typeof COMPUTE_PROVIDER_OPERATIONS)[number];

export const COMPUTE_RESPONSIBILITIES = [
  {
    id: "compute-orchestrator",
    module: "artifacts/api-server/src/lib/compute/orchestrator.ts",
    integration: "coordinates ASH missions, canonical business context and existing runtime jobs",
  },
  {
    id: "cloud-provider-gateway",
    module: "artifacts/api-server/src/lib/compute/providers/",
    integration: "compute-specific adapters using contract/evidence discipline without confusing business connectors",
  },
  {
    id: "virtual-computer-session-manager",
    module: "artifacts/api-server/src/lib/compute/sessions.ts",
    integration: "durable session state bound to runtime jobs, business context and provider identifiers",
  },
  {
    id: "computer-control-engine",
    module: "artifacts/api-server/src/lib/compute/control.ts",
    integration: "scoped validation patterns from device-control and bounded loops from browser automation",
  },
  {
    id: "business-workspace-integration",
    module: "artifacts/api-server/src/lib/compute/workspace.ts",
    integration: "canonical business context, business workspaces and unified workspace/project asset registry",
  },
  {
    id: "live-viewport-gateway",
    module: "artifacts/api-server/src/lib/compute/viewport.ts",
    integration: "existing auth plus realtime/control lessons from ASH Live and device-control sessions",
  },
  {
    id: "computing-credit-engine",
    module: "artifacts/api-server/src/lib/compute/credits.ts",
    integration: "existing financial/Stripe architecture with a separate fixed-precision compute ledger",
  },
  {
    id: "usage-metering-engine",
    module: "artifacts/api-server/src/lib/compute/metering.ts",
    integration: "usage-attribution precedent from OpenRouter, stored separately in compute usage records",
  },
  {
    id: "cost-reconciliation-engine",
    module: "artifacts/api-server/src/lib/compute/reconciliation.ts",
    integration: "compensating-entry and reconciliation patterns from payment/OMEGA accounting",
  },
  {
    id: "security-permissions-gateway",
    module: "artifacts/api-server/src/lib/compute/security.ts",
    integration: "existing auth, ASH Control, approvals, ownership predicates, SSRF/network policy and device permission concepts",
  },
  {
    id: "activity-intelligence",
    module: "artifacts/api-server/src/lib/compute/activity.ts",
    integration: "runtime job events, device-control audit and ASH mission journaling",
  },
  {
    id: "resource-scheduler",
    module: "artifacts/api-server/src/lib/compute/scheduler.ts",
    integration: "existing runtime scheduler/jobs for allocation and concurrency without a competing queue",
  },
  {
    id: "recovery-engine",
    module: "artifacts/api-server/src/lib/compute/recovery.ts",
    integration: "runtime leases, watchdog recovery, checkpointing and backup/restore discipline",
  },
  {
    id: "computing-optimization-engine",
    module: "artifacts/api-server/src/lib/compute/optimization.ts",
    integration: "cost-aware decisions informed by OpenRouter queueing/cost attribution and business telemetry",
  },
] as const;

export const COMPUTE_SECURITY_INVARIANTS = [
  "provider_credentials_server_side_only",
  "no_provider_keys_in_frontend_or_virtual_computer",
  "unsupported_capabilities_are_explicit",
  "no_fabricated_desktop_streaming",
  "untrusted_external_output_cannot_change_permissions_or_financial_controls",
  "financial_authorization_before_provider_provisioning",
  "owner_metadata_access_is_not_private_content_access",
  "viewport_close_does_not_terminate_background_task",
] as const;

export const COMPUTE_SESSION_STATES = [
  "intent_created",
  "authorization_pending",
  "authorized",
  "provisioning",
  "starting",
  "ready",
  "executing",
  "idle",
  "suspending",
  "suspended",
  "resuming",
  "shutting_down",
  "stopped",
  "terminating",
  "terminated",
  "recovery_required",
  "reconciling",
  "failed",
] as const;

export type ComputeSessionState = (typeof COMPUTE_SESSION_STATES)[number];

export const COMPUTE_TERMINAL_STATES = ["terminated", "failed"] as const;

export type ComputeProfileKey =
  | "lightweight_research"
  | "standard_business_operations"
  | "software_engineering"
  | "advanced_development"
  | "high_performance"
  | "enterprise";

export interface ComputeResourceSpec {
  cpuCount?: number;
  memoryMb?: number;
  storageMb?: number;
  gpu?: boolean;
  osFamily?: "linux" | "windows" | "unknown";
  architecture?: string;
  custom?: Record<string, string | number | boolean>;
}

export interface ComputeProfileDefinition {
  profileKey: ComputeProfileKey;
  displayName: string;
  supportedResources: ComputeResourceSpec;
  maxRuntimeSeconds: number;
  estimatedCostMicrosPerHour: string | null;
  eligibilityRequirements: string[];
  authorizationRequirements: string[];
  version: string;
  active: boolean;
}

export interface ComputeExecutionIntent {
  intentId: string;
  userId: number;
  businessId: number | null;
  workspaceId: number | null;
  missionId: string | null;
  runtimeJobId: string | null;
  profileKey: ComputeProfileKey;
  idempotencyKey: string;
  maximumAuthorizedCostMicros: string;
  shutdownAllowanceMicros: string;
  expiresAt: string;
}

export interface ComputeProviderReference {
  providerId: string;
  providerComputerId: string;
  providerState: string;
  createdAt?: string;
  metadata?: Record<string, unknown>;
}

export interface ComputeStatusReport {
  reference: ComputeProviderReference;
  state: ComputeSessionState | "provider_unknown";
  reachable: boolean;
  providerObservedAt: string;
  resourceSpec?: ComputeResourceSpec;
  metadata?: Record<string, unknown>;
}

export interface ComputeCommandRequest {
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs: number;
  captureOutput: boolean;
}

export interface ComputeCommandResult {
  exitCode: number | null;
  stdout?: string;
  stderr?: string;
  startedAt: string;
  completedAt: string;
  timedOut: boolean;
}

export type ComputeFileOperation =
  | { kind: "read"; path: string; maxBytes: number }
  | { kind: "write"; path: string; contentBase64: string; overwrite: boolean }
  | { kind: "append"; path: string; contentBase64: string }
  | { kind: "delete"; path: string }
  | { kind: "list"; path: string; recursive: boolean; maxEntries: number }
  | { kind: "mkdir"; path: string }
  | { kind: "move"; fromPath: string; toPath: string; overwrite: boolean };

export interface ComputeFileResult {
  entries?: Array<{ path: string; kind: "file" | "directory" | "other"; sizeBytes?: number }>;
  contentBase64?: string;
  bytesWritten?: number;
  existed?: boolean;
}

export interface ComputeScreenshot {
  imageBase64: string;
  mimeType: "image/png" | "image/jpeg";
  width: number;
  height: number;
  capturedAt: string;
}

export type ComputeMouseAction =
  | { kind: "move"; x: number; y: number }
  | { kind: "click"; x: number; y: number; button: "left" | "right" | "middle"; clickCount: 1 | 2 }
  | { kind: "drag"; fromX: number; fromY: number; toX: number; toY: number }
  | { kind: "scroll"; deltaX: number; deltaY: number };

export type ComputeKeyboardAction =
  | { kind: "type"; text: string }
  | { kind: "key"; key: string; modifiers?: Array<"ctrl" | "alt" | "shift" | "meta"> };

export interface ComputeDesktopStreamDescriptor {
  streamId: string;
  protocol: string;
  url: string;
  expiresAt: string;
  readOnly: boolean;
  controlArbitrationRequired: true;
}

export interface ComputeUsageReport {
  currency: "USD";
  amountMicros: string;
  startedAt: string;
  endedAt: string;
  usageSource: "provider_actual" | "provider_estimate" | "internal_estimate";
  providerEvidence?: Record<string, unknown>;
}

export interface ComputeStatePreservationResult {
  preservationId: string;
  providerState: string;
  artifactReferences: string[];
  createdAt: string;
}

export interface ComputeProviderCapabilityReport {
  providerId: string;
  operations: Record<ComputeProviderOperation, "supported" | "unsupported" | "requires_verification">;
  resourceProfiles: ComputeProfileKey[];
  desktopStreaming: "native" | "agent_required" | "unsupported" | "requires_verification";
  commercialActivationVerified: boolean;
  evidence: Record<string, unknown>;
}

export interface ComputeProviderGateway {
  readonly providerId: string;
  capabilities(): Promise<ComputeProviderCapabilityReport>;
  createComputer(intent: ComputeExecutionIntent, resources: ComputeResourceSpec): Promise<ComputeProviderReference>;
  startComputer(reference: ComputeProviderReference): Promise<ComputeStatusReport>;
  shutdownComputer(reference: ComputeProviderReference, timeoutMs: number): Promise<ComputeStatusReport>;
  terminateComputer(reference: ComputeProviderReference): Promise<ComputeStatusReport>;
  suspendComputer(reference: ComputeProviderReference): Promise<ComputeStatusReport>;
  resumeComputer(reference: ComputeProviderReference): Promise<ComputeStatusReport>;
  inspectComputer(reference: ComputeProviderReference): Promise<ComputeStatusReport>;
  configureResources(reference: ComputeProviderReference, resources: ComputeResourceSpec): Promise<ComputeStatusReport>;
  executeCommand(reference: ComputeProviderReference, request: ComputeCommandRequest): Promise<ComputeCommandResult>;
  performFileOperation(reference: ComputeProviderReference, operation: ComputeFileOperation): Promise<ComputeFileResult>;
  captureScreenshot(reference: ComputeProviderReference): Promise<ComputeScreenshot>;
  performMouseAction(reference: ComputeProviderReference, action: ComputeMouseAction): Promise<void>;
  performKeyboardAction(reference: ComputeProviderReference, action: ComputeKeyboardAction): Promise<void>;
  createDesktopStream(reference: ComputeProviderReference, options: { readOnly: boolean; expiresInSeconds: number }): Promise<ComputeDesktopStreamDescriptor>;
  retrieveUsage(reference: ComputeProviderReference, window: { startedAt: string; endedAt: string }): Promise<ComputeUsageReport>;
  recoverSession(intent: ComputeExecutionIntent, reference?: ComputeProviderReference): Promise<ComputeStatusReport>;
  preserveState(reference: ComputeProviderReference, policy: { approvedArtifactPaths: string[] }): Promise<ComputeStatePreservationResult>;
}

export function isTerminalComputeState(state: ComputeSessionState): boolean {
  return (COMPUTE_TERMINAL_STATES as readonly string[]).includes(state);
}

export function computeMicrosFromCents(cents: number): number {
  if (!Number.isInteger(cents) || cents < 0) throw new Error("cents must be a non-negative integer");
  return cents * COMPUTE_CREDIT_MICROS_PER_CENT;
}

export function assertComputeMicros(value: number, field = "micros"): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${field} must be a non-negative safe integer`);
}
