import { randomUUID } from "crypto";
import { E2B, type Sandbox } from "@e2b/desktop";
import type {
  ComputeCommandRequest,
  ComputeCommandResult,
  ComputeDesktopStreamDescriptor,
  ComputeExecutionIntent,
  ComputeFileOperation,
  ComputeFileResult,
  ComputeKeyboardAction,
  ComputeMouseAction,
  ComputeProviderCapabilityReport,
  ComputeProviderGateway,
  ComputeProviderReference,
  ComputeResourceSpec,
  ComputeScreenshot,
  ComputeStatePreservationResult,
  ComputeStatusReport,
  ComputeUsageReport,
} from "../contracts";
import {
  ComputeProviderActivationError,
  ComputeProviderError,
  ComputeProviderUnsupportedError,
  ComputeProviderValidationError,
  sanitizeComputeProviderError,
} from "../errors";
import { E2B_ADAPTER_VERSION, E2B_PROVIDER_ID, e2bCapabilityReport } from "./e2b-capabilities";
import {
  assertAllowedEnv,
  isCommandExitError,
  isTimeoutError,
  makeReference,
  nowIso,
  providerIdempotencyKey,
  sandboxMetadata,
  shellQuote,
  validateResourceSpec,
} from "./e2b-utils";

export { E2B_ADAPTER_VERSION, E2B_DESKTOP_SDK, E2B_PROVIDER_ID } from "./e2b-capabilities";

export type E2BActivationMode = "disabled" | "provider_contract_test" | "production";

export interface E2BComputeProviderConfig {
  apiKey?: string;
  activationMode?: E2BActivationMode;
  template?: string;
  resolution?: [number, number];
  dpi?: number;
  defaultTimeoutMs?: number;
  requestTimeoutMs?: number;
}

export class E2BComputeProvider implements ComputeProviderGateway {
  readonly providerId = E2B_PROVIDER_ID;
  readonly adapterVersion = E2B_ADAPTER_VERSION;
  private readonly client: E2B | null;
  private readonly activationMode: E2BActivationMode;
  private readonly template: string;
  private readonly resolution: [number, number];
  private readonly dpi: number;
  private readonly defaultTimeoutMs: number;
  private readonly sandboxes = new Map<string, Sandbox>();
  private readonly streamAuthKeys = new Map<string, { authKey: string; expiresAtMs: number }>();

  constructor(config: E2BComputeProviderConfig = {}) {
    this.activationMode = config.activationMode ?? "disabled";
    const apiKey = config.apiKey?.trim();
    this.template = config.template?.trim() || "desktop";
    this.resolution = config.resolution ?? [1024, 768];
    this.dpi = config.dpi ?? 96;
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? 15 * 60_000;
    this.client = apiKey && this.activationMode !== "disabled"
      ? new E2B({ apiKey, requestTimeoutMs: config.requestTimeoutMs })
      : null;
  }

  capabilities(): Promise<ComputeProviderCapabilityReport> {
    return Promise.resolve(e2bCapabilityReport());
  }

  async createComputer(intent: ComputeExecutionIntent, resources: ComputeResourceSpec): Promise<ComputeProviderReference> {
    const client = this.liveClient();
    validateResourceSpec(resources, "computer_create");
    const authorizationMs = Date.parse(intent.expiresAt) - Date.now();
    const timeoutMs = Math.max(1_000, Math.min(
      Number.isFinite(authorizationMs) && authorizationMs > 0 ? authorizationMs : this.defaultTimeoutMs,
      this.defaultTimeoutMs,
      24 * 60 * 60_000,
    ));
    const sandbox = await client.Sandbox.create({
      template: this.template,
      timeoutMs,
      cpuCount: resources.cpuCount,
      memoryMB: resources.memoryMb,
      metadata: sandboxMetadata(intent),
      idempotencyKey: providerIdempotencyKey(intent),
      resolution: this.resolution,
      dpi: this.dpi,
    });
    this.sandboxes.set(sandbox.sandboxId, sandbox);
    return makeReference(sandbox.sandboxId, "running", { template: this.template, adapterVersion: E2B_ADAPTER_VERSION });
  }

  async startComputer(input: ComputeProviderReference): Promise<ComputeStatusReport> {
    const sandbox = await this.connect(input);
    return this.statusFromInfo(input, await sandbox.getInfo());
  }

  async shutdownComputer(_reference: ComputeProviderReference, _timeoutMs: number): Promise<ComputeStatusReport> {
    throw new ComputeProviderUnsupportedError(E2B_PROVIDER_ID, "computer_shutdown", "no separate graceful guest shutdown operation is verified; use suspend or terminate through governed lifecycle policy");
  }

  async terminateComputer(input: ComputeProviderReference): Promise<ComputeStatusReport> {
    const sandbox = await this.connect(input);
    await sandbox.kill();
    this.sandboxes.delete(input.providerComputerId);
    return {
      reference: makeReference(input.providerComputerId, "killed", input.metadata),
      state: "terminated",
      reachable: false,
      providerObservedAt: nowIso(),
    };
  }

  async suspendComputer(input: ComputeProviderReference): Promise<ComputeStatusReport> {
    const sandbox = await this.connect(input);
    await sandbox.pause({ strict: true });
    return this.statusFromInfo(input, await sandbox.getInfo());
  }

  async resumeComputer(input: ComputeProviderReference): Promise<ComputeStatusReport> {
    const sandbox = await this.connect(input);
    return this.statusFromInfo(input, await sandbox.getInfo());
  }

  async inspectComputer(input: ComputeProviderReference): Promise<ComputeStatusReport> {
    this.assertLive();
    const cached = this.sandboxes.get(input.providerComputerId);
    if (cached) return this.statusFromInfo(input, await cached.getInfo());
    const info = await this.findInfo(input.providerComputerId);
    if (!info) {
      return {
        reference: makeReference(input.providerComputerId, "not_found", input.metadata),
        state: "terminated",
        reachable: false,
        providerObservedAt: nowIso(),
      };
    }
    return this.statusFromInfo(input, info);
  }

  async configureResources(_input: ComputeProviderReference, resources: ComputeResourceSpec): Promise<ComputeStatusReport> {
    validateResourceSpec(resources, "resource_configure");
    throw new ComputeProviderUnsupportedError(E2B_PROVIDER_ID, "resource_configure", "running-computer resize is not supported; start/resume resource selection requires verified resizable-template eligibility");
  }

  async executeCommand(input: ComputeProviderReference, request: ComputeCommandRequest): Promise<ComputeCommandResult> {
    const sandbox = await this.connect(input);
    const args = (request.args ?? []).map(shellQuote).join(" ");
    const command = args ? `${shellQuote(request.command)} ${args}` : request.command;
    assertAllowedEnv(request.env ?? {});
    const startedAt = nowIso();
    try {
      const result = await sandbox.commands.run(command, {
        cwd: request.cwd,
        envs: request.env,
        timeoutMs: request.timeoutMs,
        retainOutput: request.captureOutput,
      });
      return {
        exitCode: result.exitCode,
        stdout: typeof result.stdout === "string" ? result.stdout : undefined,
        stderr: typeof result.stderr === "string" ? result.stderr : undefined,
        startedAt,
        completedAt: nowIso(),
        timedOut: false,
      };
    } catch (error) {
      if (isCommandExitError(error)) {
        return {
          exitCode: error.exitCode,
          stdout: error.stdout,
          stderr: error.stderr,
          startedAt,
          completedAt: nowIso(),
          timedOut: false,
        };
      }
      if (isTimeoutError(error)) {
        return { exitCode: null, startedAt, completedAt: nowIso(), timedOut: true };
      }
      throw error;
    }
  }

  async performFileOperation(input: ComputeProviderReference, operation: ComputeFileOperation): Promise<ComputeFileResult> {
    const sandbox = await this.connect(input);
    const files = sandbox.files;
    switch (operation.kind) {
      case "read": {
        const bytes = await files.read(operation.path, { format: "bytes" });
        if (bytes.byteLength > operation.maxBytes) throw new ComputeProviderValidationError(E2B_PROVIDER_ID, `read exceeds maxBytes ${operation.maxBytes}`);
        return { contentBase64: Buffer.from(bytes).toString("base64") };
      }
      case "write": {
        const existed = await files.exists(operation.path);
        if (existed && !operation.overwrite) throw new ComputeProviderValidationError(E2B_PROVIDER_ID, "write target exists and overwrite is false");
        const content = Buffer.from(operation.contentBase64, "base64");
        await files.write(operation.path, content);
        return { bytesWritten: content.byteLength, existed };
      }
      case "append": {
        const existed = await files.exists(operation.path);
        const existing = existed ? Buffer.from(await files.read(operation.path, { format: "bytes" })) : Buffer.alloc(0);
        const appended = Buffer.from(operation.contentBase64, "base64");
        await files.write(operation.path, Buffer.concat([existing, appended]));
        return { bytesWritten: appended.byteLength, existed };
      }
      case "delete":
        await files.remove(operation.path);
        return {};
      case "list": {
        const entries = await files.list(operation.path, { depth: operation.recursive ? 10 : 1 });
        return {
          entries: entries.slice(0, operation.maxEntries).map((entry) => ({
            path: entry.path,
            kind: entry.type === "dir" ? "directory" : entry.type === "file" ? "file" : "other",
            sizeBytes: entry.size,
          })),
        };
      }
      case "mkdir": {
        const created = await files.makeDir(operation.path);
        return { existed: !created };
      }
      case "move": {
        const targetExists = await files.exists(operation.toPath);
        if (targetExists && !operation.overwrite) throw new ComputeProviderValidationError(E2B_PROVIDER_ID, "move target exists and overwrite is false");
        if (targetExists && operation.overwrite) await files.remove(operation.toPath);
        await files.rename(operation.fromPath, operation.toPath);
        return { existed: targetExists };
      }
    }
  }

  async captureScreenshot(input: ComputeProviderReference): Promise<ComputeScreenshot> {
    const sandbox = await this.connect(input);
    const bytes = await sandbox.screenshot();
    let dimensions = { width: this.resolution[0], height: this.resolution[1] };
    try {
      dimensions = await sandbox.getScreenSize();
    } catch {
      // Dimensions are observational metadata; screenshot bytes remain authoritative.
    }
    return {
      capturedAt: nowIso(),
      mimeType: "image/png",
      imageBase64: Buffer.from(bytes).toString("base64"),
      width: dimensions.width,
      height: dimensions.height,
    };
  }

  async performMouseAction(input: ComputeProviderReference, action: ComputeMouseAction): Promise<void> {
    const sandbox = await this.connect(input);
    switch (action.kind) {
      case "move":
        return sandbox.moveMouse(action.x, action.y);
      case "click": {
        await sandbox.moveMouse(action.x, action.y);
        if (action.clickCount === 2) return sandbox.doubleClick();
        if (action.button === "right") return sandbox.rightClick();
        if (action.button === "middle") return sandbox.middleClick();
        return sandbox.leftClick();
      }
      case "drag":
        return sandbox.drag([action.fromX, action.fromY], [action.toX, action.toY]);
      case "scroll": {
        if (action.deltaX !== 0) throw new ComputeProviderUnsupportedError(E2B_PROVIDER_ID, "mouse_control", "horizontal scroll is not verified in @e2b/desktop 2.5.1");
        return sandbox.scroll(action.deltaY >= 0 ? "down" : "up", Math.abs(action.deltaY));
      }
    }
  }

  async performKeyboardAction(input: ComputeProviderReference, action: ComputeKeyboardAction): Promise<void> {
    const sandbox = await this.connect(input);
    if (action.kind === "type") return sandbox.write(action.text, { chunkSize: 25, delayInMs: 25 });
    const keys = [...(action.modifiers ?? []), action.key];
    return sandbox.press(keys.length === 1 ? keys[0] : keys);
  }

  async createDesktopStream(input: ComputeProviderReference, options: { readOnly: boolean; expiresInSeconds: number }): Promise<ComputeDesktopStreamDescriptor> {
    const sandbox = await this.connect(input);
    try {
      await sandbox.stream.start({ requireAuth: true });
    } catch (error) {
      if (!/already running/i.test(error instanceof Error ? error.message : String(error))) throw error;
    }
    const streamId = `e2b-stream-${randomUUID()}`;
    const expiresAtMs = Date.now() + options.expiresInSeconds * 1000;
    this.streamAuthKeys.set(streamId, { authKey: sandbox.stream.getAuthKey(), expiresAtMs });
    return {
      streamId,
      url: sandbox.stream.getUrl({ autoConnect: false, viewOnly: options.readOnly, resize: "scale" }),
      protocol: "e2b-novnc-v1-password-required",
      readOnly: options.readOnly,
      expiresAt: new Date(expiresAtMs).toISOString(),
      controlArbitrationRequired: true,
    };
  }

  // Server-side only transitional credential access for the future viewport gateway.
  // Never expose this value through public API responses, logs, browser URLs or the virtual computer.
  getDesktopStreamAuthMaterial(streamId: string): string | null {
    const entry = this.streamAuthKeys.get(streamId);
    if (!entry) return null;
    if (entry.expiresAtMs <= Date.now()) {
      this.streamAuthKeys.delete(streamId);
      return null;
    }
    return entry.authKey;
  }

  async retrieveUsage(_input: ComputeProviderReference, _window: { startedAt: string; endedAt: string }): Promise<ComputeUsageReport> {
    throw new ComputeProviderUnsupportedError(E2B_PROVIDER_ID, "usage_retrieve", "authoritative programmatic provider billing/cost retrieval is not verified; sandbox utilization metrics are not financial evidence");
  }

  async recoverSession(intent: ComputeExecutionIntent, input?: ComputeProviderReference): Promise<ComputeStatusReport> {
    if (!input) {
      const found = await this.findByIntent(intent.intentId);
      if (!found) throw new ComputeProviderError(`no retained provider computer found for intent ${intent.intentId}`, "provider_session_not_found", E2B_PROVIDER_ID);
      input = makeReference(found.sandboxId, found.state, found.metadata as Record<string, unknown>);
    }
    return this.resumeComputer(input);
  }

  async preserveState(input: ComputeProviderReference, policy: { approvedArtifactPaths: string[] }): Promise<ComputeStatePreservationResult> {
    const sandbox = await this.connect(input);
    try {
      const snapshot = await sandbox.createSnapshot({ name: `nexus-${input.providerComputerId}-${Date.now()}` });
      return {
        preservationId: snapshot.snapshotId,
        providerState: "persistent_snapshot_created",
        artifactReferences: policy.approvedArtifactPaths,
        createdAt: nowIso(),
      };
    } catch (error) {
      throw new ComputeProviderError(
        `E2B persistent snapshot preservation is unavailable or unverified for this account/environment: ${sanitizeComputeProviderError(error)}`,
        "state_preservation_unverified",
        E2B_PROVIDER_ID,
      );
    }
  }

  private liveClient(): E2B {
    this.assertLive();
    if (!this.client) throw new ComputeProviderActivationError(E2B_PROVIDER_ID, "server-side E2B API key is not configured");
    return this.client;
  }

  private assertLive(): void {
    if (this.activationMode === "disabled") throw new ComputeProviderActivationError(E2B_PROVIDER_ID, "activation mode is disabled");
  }

  private async connect(input: ComputeProviderReference): Promise<Sandbox> {
    const client = this.liveClient();
    if (input.providerId !== E2B_PROVIDER_ID) throw new ComputeProviderValidationError(E2B_PROVIDER_ID, `provider reference belongs to ${input.providerId}`);
    const cached = this.sandboxes.get(input.providerComputerId);
    if (cached) return cached;
    const sandbox = await client.Sandbox.connect(input.providerComputerId);
    this.sandboxes.set(sandbox.sandboxId, sandbox);
    return sandbox;
  }

  private async findInfo(providerComputerId: string) {
    const client = this.liveClient();
    const paginator = client.Sandbox.list();
    while (paginator.hasNext) {
      const items = await paginator.nextItems();
      const found = items.find((item) => item.sandboxId === providerComputerId);
      if (found) return found;
    }
    return null;
  }

  private async findByIntent(intentId: string) {
    const client = this.liveClient();
    const paginator = client.Sandbox.list();
    while (paginator.hasNext) {
      const items = await paginator.nextItems();
      const found = items.find((item) => item.metadata?.intent_id === intentId);
      if (found) return found;
    }
    return null;
  }

  private statusFromInfo(input: ComputeProviderReference, info: { state: string; startedAt?: Date; cpuCount?: number; memoryMB?: number }): ComputeStatusReport {
    return {
      reference: makeReference(input.providerComputerId, info.state, input.metadata),
      state: info.state === "paused" ? "suspended" : "ready",
      reachable: info.state === "running",
      providerObservedAt: nowIso(),
      resourceSpec: {
        cpuCount: info.cpuCount,
        memoryMb: info.memoryMB,
        gpu: false,
        osFamily: "linux",
        architecture: "x86_64",
      },
      metadata: { startedAt: info.startedAt?.toISOString() },
    };
  }
}

export function createInactiveE2BProvider(): E2BComputeProvider {
  return new E2BComputeProvider({ activationMode: "disabled" });
}
