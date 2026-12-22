import type { ComputeProviderCapabilityReport } from "../contracts";

export const E2B_PROVIDER_ID = "e2b";
export const E2B_ADAPTER_VERSION = "nexus-e2b-adapter/v1";
export const E2B_DESKTOP_SDK = {
  packageName: "@e2b/desktop",
  version: "2.5.1",
  license: "MIT",
  baseSdk: "e2b@2.68.0",
} as const;

export function e2bCapabilityReport(): ComputeProviderCapabilityReport {
  return {
    providerId: E2B_PROVIDER_ID,
    operations: {
      computer_create: "supported",
      computer_start: "supported",
      computer_shutdown: "unsupported",
      computer_terminate: "supported",
      computer_suspend: "supported",
      computer_resume: "supported",
      computer_status: "supported",
      resource_configure: "requires_verification",
      command_execute: "supported",
      file_operate: "supported",
      screenshot_capture: "supported",
      mouse_control: "supported",
      keyboard_control: "supported",
      desktop_stream: "supported",
      usage_retrieve: "requires_verification",
      session_recover: "supported",
      state_preserve: "requires_verification",
    },
    resourceProfiles: [],
    desktopStreaming: "native",
    commercialActivationVerified: false,
    evidence: {
      adapterVersion: E2B_ADAPTER_VERSION,
      sdk: E2B_DESKTOP_SDK,
      os: "Linux/Ubuntu desktop sandbox",
      researchCapturedAt: "2026-12-21",
      notes: [
        "CPU and memory can be requested on create/resume only within template and account limits; resizable templates are beta/account-gated",
        "E2B kill is termination; pause/connect are suspend/resume; no separate graceful OS shutdown primitive is verified",
        "noVNC streaming is real provider streaming and is started with password authentication; no frames are simulated",
        "sandbox metrics are utilization telemetry, not authoritative provider billing evidence",
        "commercial embedding/resale authorization and exact customer-facing cost rates are externally unverified",
      ],
    },
  };
}
