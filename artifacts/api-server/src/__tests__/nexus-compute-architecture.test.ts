import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  COMPUTE_ARCHITECTURE_VERSION,
  COMPUTE_CREDIT_MICROS_PER_CENT,
  COMPUTE_CREDIT_MICROS_PER_DOLLAR,
  COMPUTE_PROVIDER_OPERATIONS,
  COMPUTE_RESPONSIBILITIES,
  COMPUTE_SECURITY_INVARIANTS,
  COMPUTE_SESSION_STATES,
  COMPUTE_TERMINAL_STATES,
  assertComputeMicros,
  computeMicrosFromCents,
  isTerminalComputeState,
} from "../lib/compute/contracts";

const architectureJson = JSON.parse(readFileSync(new URL("../../../../docs/engineering/nexus/phase2-architecture-contract.json", import.meta.url), "utf8")) as {
  architectureVersion: string;
  providerIndependentOperations: string[];
  logicalResponsibilities: string[];
  securityInvariants: string[];
  states: string[];
  financialRules: { floatingPointAuthoritative: boolean; zeroMarkupRequired: boolean };
  nonOperationalClaims: string[];
};

describe("NEXUS Phase 2 computing architecture contract", () => {
  it("defines every provider-independent operation required by the directive exactly once", () => {
    expect(COMPUTE_PROVIDER_OPERATIONS).toEqual([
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
    ]);
    expect(new Set(COMPUTE_PROVIDER_OPERATIONS).size).toBe(COMPUTE_PROVIDER_OPERATIONS.length);
    expect(architectureJson.providerIndependentOperations).toEqual([...COMPUTE_PROVIDER_OPERATIONS]);
  });

  it("covers all fourteen logical responsibilities without duplicating existing platform systems", () => {
    expect(COMPUTE_RESPONSIBILITIES.map((row) => row.id)).toEqual([
      "compute-orchestrator",
      "cloud-provider-gateway",
      "virtual-computer-session-manager",
      "computer-control-engine",
      "business-workspace-integration",
      "live-viewport-gateway",
      "computing-credit-engine",
      "usage-metering-engine",
      "cost-reconciliation-engine",
      "security-permissions-gateway",
      "activity-intelligence",
      "resource-scheduler",
      "recovery-engine",
      "computing-optimization-engine",
    ]);
    for (const responsibility of COMPUTE_RESPONSIBILITIES) {
      expect(responsibility.module).toMatch(/^artifacts\/api-server\/src\/lib\/compute\//);
      expect(responsibility.integration.length).toBeGreaterThan(20);
    }
    expect(architectureJson.logicalResponsibilities).toEqual(COMPUTE_RESPONSIBILITIES.map((row) => row.id));
  });

  it("records security invariants that prevent fabricated operation and financial bypass", () => {
    for (const invariant of [
      "provider_credentials_server_side_only",
      "no_provider_keys_in_frontend_or_virtual_computer",
      "unsupported_capabilities_are_explicit",
      "no_fabricated_desktop_streaming",
      "untrusted_external_output_cannot_change_permissions_or_financial_controls",
      "financial_authorization_before_provider_provisioning",
      "owner_metadata_access_is_not_private_content_access",
      "viewport_close_does_not_terminate_background_task",
    ]) {
      expect(COMPUTE_SECURITY_INVARIANTS).toContain(invariant);
      expect(architectureJson.securityInvariants).toContain(invariant);
    }
    expect(architectureJson.nonOperationalClaims.join(" ")).toContain("does not provision computers");
    expect(architectureJson.nonOperationalClaims.join(" ")).toContain("does not stream desktops");
  });

  it("defines lifecycle states and terminal-state behavior needed for recovery design", () => {
    for (const state of ["authorized", "provisioning", "ready", "executing", "suspended", "terminated", "recovery_required", "reconciling", "failed"]) {
      expect(COMPUTE_SESSION_STATES).toContain(state);
    }
    expect(isTerminalComputeState("terminated")).toBe(true);
    expect(isTerminalComputeState("failed")).toBe(true);
    expect(isTerminalComputeState("ready")).toBe(false);
    expect(COMPUTE_TERMINAL_STATES).not.toContain("recovery_required");
    expect(architectureJson.states).toEqual([...COMPUTE_SESSION_STATES]);
  });

  it("uses exact integer micro-dollar accounting boundaries", () => {
    expect(COMPUTE_ARCHITECTURE_VERSION).toBe("nexus-compute-architecture/v1");
    expect(COMPUTE_CREDIT_MICROS_PER_DOLLAR).toBe(1_000_000);
    expect(COMPUTE_CREDIT_MICROS_PER_CENT).toBe(10_000);
    expect(computeMicrosFromCents(0)).toBe(0);
    expect(computeMicrosFromCents(1)).toBe(10_000);
    expect(computeMicrosFromCents(2500)).toBe(25_000_000);
    expect(() => computeMicrosFromCents(1.5)).toThrow("integer");
    expect(() => computeMicrosFromCents(-1)).toThrow("non-negative");
    expect(() => assertComputeMicros(Number.MAX_SAFE_INTEGER + 1)).toThrow("safe integer");
    expect(architectureJson.financialRules.floatingPointAuthoritative).toBe(false);
    expect(architectureJson.financialRules.zeroMarkupRequired).toBe(true);
  });
});
