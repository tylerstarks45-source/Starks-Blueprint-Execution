import { describe, expect, it, vi } from "vitest";
import { COMPUTE_PROVIDER_OPERATIONS, type ComputeExecutionIntent } from "../lib/compute/contracts";
import { ComputeProviderActivationError, ComputeProviderUnsupportedError, sanitizeComputeProviderError } from "../lib/compute/errors";
import { DEFAULT_COMPUTE_PROFILES, validateComputeProfileCatalog } from "../lib/compute/profiles";
import { computeProviderActivationBlockers, createComputeProvider } from "../lib/compute/provider-gateway";
import { E2BComputeProvider, E2B_DESKTOP_SDK, E2B_PROVIDER_ID } from "../lib/compute/providers/e2b";

function intent(): ComputeExecutionIntent {
  return {
    intentId: "11111111-1111-4111-8111-111111111111",
    userId: 7,
    businessId: 8,
    workspaceId: 9,
    missionId: "mission-1",
    runtimeJobId: "job-1",
    profileKey: "lightweight_research",
    idempotencyKey: "test-intent-1",
    maximumAuthorizedCostMicros: "1000000",
    shutdownAllowanceMicros: "100000",
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  };
}

function testProvider() {
  return new E2BComputeProvider({ apiKey: "contract-test-key", activationMode: "provider_contract_test" });
}

function installSandbox(provider: E2BComputeProvider, sandbox: Record<string, unknown>) {
  (provider as unknown as { connect: () => Promise<unknown> }).connect = async () => sandbox;
}

describe("NEXUS Phase 3 E2B provider boundary", () => {
  it("reports every provider-independent operation without claiming commercial activation", async () => {
    const report = await new E2BComputeProvider().capabilities();
    expect(Object.keys(report.operations).sort()).toEqual([...COMPUTE_PROVIDER_OPERATIONS].sort());
    expect(report.commercialActivationVerified).toBe(false);
    expect(report.desktopStreaming).toBe("native");
    expect(report.operations.desktop_stream).toBe("supported");
    expect(report.operations.usage_retrieve).toBe("requires_verification");
    expect(report.operations.computer_shutdown).toBe("unsupported");
    expect(E2B_DESKTOP_SDK).toEqual({ packageName: "@e2b/desktop", version: "2.5.1", license: "MIT", baseSdk: "e2b@2.68.0" });
  });

  it("is inactive by default and rejects production activation before owner commercial authorization", async () => {
    const inactive = createComputeProvider(E2B_PROVIDER_ID, {});
    await expect(inactive.createComputer(intent(), {})).rejects.toBeInstanceOf(ComputeProviderActivationError);
    expect(() => createComputeProvider(E2B_PROVIDER_ID, { NEXUS_E2B_ACTIVATION_MODE: "production", NEXUS_E2B_API_KEY: "x" })).toThrow(/owner approval, commercial authorization, verified live pricing\/metering/);
    expect(computeProviderActivationBlockers().join(" ")).toContain("commercial embedded/customer-facing use authorization");
    expect(computeProviderActivationBlockers().join(" ")).toContain("fixed-precision compute credits and deterministic spending limits exist offline");
  });

  it("keeps configurable computing profiles inactive until provider rates and capabilities are verified", () => {
    expect(DEFAULT_COMPUTE_PROFILES).toHaveLength(6);
    expect(validateComputeProfileCatalog(DEFAULT_COMPUTE_PROFILES)).toEqual([]);
    expect(DEFAULT_COMPUTE_PROFILES.every((profile) => !profile.active && profile.estimatedCostMicrosPerHour == null)).toBe(true);
  });

  it("executes commands through the SDK boundary with shell quoting and non-zero exit preservation", async () => {
    const provider = testProvider();
    const run = vi.fn().mockResolvedValue({ exitCode: 0, stdout: "ok", stderr: "" });
    installSandbox(provider, { commands: { run } });
    const ref = { providerId: E2B_PROVIDER_ID, providerComputerId: "sandbox-1", providerState: "running" };
    const result = await provider.executeCommand(ref, { command: "echo", args: ["hello world"], timeoutMs: 1000, captureOutput: true });
    expect(run).toHaveBeenCalledWith("echo 'hello world'", expect.objectContaining({ timeoutMs: 1000, retainOutput: true }));
    expect(result).toMatchObject({ exitCode: 0, stdout: "ok", timedOut: false });

    const failing = testProvider();
    installSandbox(failing, { commands: { run: vi.fn().mockRejectedValue({ exitCode: 17, stdout: "", stderr: "bad" }) } });
    await expect(failing.executeCommand(ref, { command: "false", timeoutMs: 1000, captureOutput: true })).resolves.toMatchObject({ exitCode: 17, stderr: "bad" });
  });

  it("rejects provider credential environment variables before command execution", async () => {
    const provider = testProvider();
    installSandbox(provider, { commands: { run: vi.fn() } });
    const ref = { providerId: E2B_PROVIDER_ID, providerComputerId: "sandbox-1", providerState: "running" };
    await expect(provider.executeCommand(ref, {
      command: "env",
      timeoutMs: 1000,
      captureOutput: true,
      env: { E2B_API_KEY: "must-not-enter-sandbox" },
    })).rejects.toThrow(/reserved for provider credentials/);
  });

  it("maps file operations truthfully including overwrite protection", async () => {
    const provider = testProvider();
    const state = new Map<string, Buffer>();
    const files = {
      exists: vi.fn(async (path: string) => state.has(path)),
      read: vi.fn(async (path: string) => state.get(path) ?? Buffer.alloc(0)),
      write: vi.fn(async (path: string, data: Buffer) => { state.set(path, data); return { path }; }),
      list: vi.fn(async () => [{ path: "/workspace/a.txt", type: "file", size: 3 }]),
      makeDir: vi.fn(async () => true),
      rename: vi.fn(async () => ({ path: "/workspace/b.txt", type: "file" })),
      remove: vi.fn(async (path: string) => { state.delete(path); }),
    };
    installSandbox(provider, { files });
    const ref = { providerId: E2B_PROVIDER_ID, providerComputerId: "sandbox-1", providerState: "running" };
    await provider.performFileOperation(ref, { kind: "write", path: "/workspace/a.txt", contentBase64: Buffer.from("abc").toString("base64"), overwrite: true });
    await expect(provider.performFileOperation(ref, { kind: "write", path: "/workspace/a.txt", contentBase64: "eA==", overwrite: false })).rejects.toThrow(/overwrite is false/);
    await provider.performFileOperation(ref, { kind: "append", path: "/workspace/a.txt", contentBase64: Buffer.from("d").toString("base64") });
    const read = await provider.performFileOperation(ref, { kind: "read", path: "/workspace/a.txt", maxBytes: 10 });
    expect(Buffer.from(read.contentBase64!, "base64").toString()).toBe("abcd");
  });

  it("captures real screenshot bytes and maps desktop input actions without fabricating unsupported scrolling", async () => {
    const provider = testProvider();
    const sandbox = {
      screenshot: vi.fn(async () => new Uint8Array([1, 2, 3])),
      getScreenSize: vi.fn(async () => ({ width: 1024, height: 768 })),
      moveMouse: vi.fn(async () => undefined),
      leftClick: vi.fn(async () => undefined),
      rightClick: vi.fn(async () => undefined),
      middleClick: vi.fn(async () => undefined),
      doubleClick: vi.fn(async () => undefined),
      drag: vi.fn(async () => undefined),
      scroll: vi.fn(async () => undefined),
      write: vi.fn(async () => undefined),
      press: vi.fn(async () => undefined),
    };
    installSandbox(provider, sandbox);
    const ref = { providerId: E2B_PROVIDER_ID, providerComputerId: "sandbox-1", providerState: "running" };
    const shot = await provider.captureScreenshot(ref);
    expect(shot.imageBase64).toBe(Buffer.from([1, 2, 3]).toString("base64"));
    expect(shot.mimeType).toBe("image/png");
    await provider.performMouseAction(ref, { kind: "click", x: 10, y: 20, button: "right", clickCount: 1 });
    expect(sandbox.rightClick).toHaveBeenCalled();
    await expect(provider.performMouseAction(ref, { kind: "scroll", deltaX: 2, deltaY: 0 })).rejects.toBeInstanceOf(ComputeProviderUnsupportedError);
    await provider.performKeyboardAction(ref, { kind: "key", key: "c", modifiers: ["ctrl"] });
    expect(sandbox.press).toHaveBeenCalledWith(["ctrl", "c"]);
  });

  it("requires authenticated real noVNC streaming and never embeds a stream password in the descriptor", async () => {
    const provider = testProvider();
    const start = vi.fn(async () => undefined);
    const getUrl = vi.fn(() => "https://sandbox.example/vnc.html?autoconnect=false");
    const getAuthKey = vi.fn(() => "server-only-stream-key");
    installSandbox(provider, { stream: { start, getUrl, getAuthKey } });
    const stream = await provider.createDesktopStream(
      { providerId: E2B_PROVIDER_ID, providerComputerId: "sandbox-1", providerState: "running" },
      { readOnly: true, expiresInSeconds: 60 },
    );
    expect(start).toHaveBeenCalledWith({ requireAuth: true });
    expect(stream.protocol).toContain("password-required");
    expect(stream.controlArbitrationRequired).toBe(true);
    expect(stream.url).not.toContain("password=");
    expect(provider.getDesktopStreamAuthMaterial(stream.streamId)).toBe("server-only-stream-key");
  });

  it("fails closed for graceful shutdown and billing retrieval instead of pretending support", async () => {
    const provider = testProvider();
    const ref = { providerId: E2B_PROVIDER_ID, providerComputerId: "sandbox-1", providerState: "running" };
    await expect(provider.shutdownComputer(ref, 1000)).rejects.toBeInstanceOf(ComputeProviderUnsupportedError);
    await expect(provider.retrieveUsage(ref, { startedAt: new Date().toISOString(), endedAt: new Date().toISOString() })).rejects.toBeInstanceOf(ComputeProviderUnsupportedError);
  });

  it("redacts provider keys and bearer tokens from provider error text", () => {
    const redacted = sanitizeComputeProviderError(new Error("failed bearer abcdefghijklmnop e2b_123456789abcdef api_key=supersecret"));
    expect(redacted).not.toContain("abcdefghijklmnop");
    expect(redacted).not.toContain("e2b_123456789abcdef");
    expect(redacted).not.toContain("supersecret");
    expect(redacted).toContain("[redacted]");
  });
});

const runLiveProviderContract = process.env.NEXUS_E2B_RUN_LIVE_CONTRACT === "true" && Boolean(process.env.NEXUS_E2B_API_KEY);

describe("E2B live provider contract (owner-authorized only)", () => {
  it.skipIf(!runLiveProviderContract)("creates, verifies and terminates a minimal real desktop sandbox", async () => {
    const provider = new E2BComputeProvider({ apiKey: process.env.NEXUS_E2B_API_KEY, activationMode: "provider_contract_test" });
    const created = await provider.createComputer(intent(), { cpuCount: 1, memoryMb: 1024, osFamily: "linux", architecture: "x86_64", gpu: false });
    try {
      const status = await provider.inspectComputer(created);
      expect(status.reachable).toBe(true);
      const shot = await provider.captureScreenshot(created);
      expect(shot.imageBase64.length).toBeGreaterThan(100);
    } finally {
      await provider.terminateComputer(created).catch(() => undefined);
    }
  }, 120_000);
});
