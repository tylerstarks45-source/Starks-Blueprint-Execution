import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MCP_PROTOCOL_VERSION } from "./security";

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
};

export interface McpInitializeInfo {
  protocolVersion: string | null;
  serverName: string | null;
  serverVersion: string | null;
  instructions: string | null;
  capabilities: Record<string, unknown>;
  raw: Record<string, unknown>;
}

export interface McpProcessLaunch {
  cwd: string;
  envPolicy: "scrubbed_allowlist_plus_declared_credential_bindings";
  shell: false;
  timeoutMs: number;
  nodePermissionModel: boolean;
}

function objectOf(value: unknown): Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}


function hardenDirectNodeEntrypoint(command: string, args: string[], cwd: string): { args: string[]; nodePermissionModel: boolean } {
  const base = command.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
  if (!["node", "node.exe"].includes(base)) return { args, nodePermissionModel: false };
  const scriptIndex = args.findIndex((value) => !value.startsWith("-"));
  const script = scriptIndex >= 0 ? args[scriptIndex] : null;
  if (script == null || !path.isAbsolute(script) || !/\.(?:cjs|mjs|js)$/i.test(script)) return { args, nodePermissionModel: false };
  const scriptDirectory = path.dirname(script);
  return {
    args: [
      ...args.slice(0, scriptIndex),
      "--permission",
      `--allow-fs-read=${scriptDirectory}`,
      `--allow-fs-write=${cwd}`,
      ...args.slice(scriptIndex),
    ],
    nodePermissionModel: true,
  };
}

/** Minimal governed MCP stdio client for newline-delimited JSON-RPC messages.
 * Each operation launches a fresh constrained process, performs explicit initialize,
 * never uses a shell, never inherits provider secrets and is closed without retry. */
export class McpStdioClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private stderr = "";
  private stdoutBytes = 0;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private closed = false;

  private constructor(
    private readonly command: string,
    private readonly args: string[],
    private readonly env: NodeJS.ProcessEnv,
    private readonly cwd: string,
    private readonly timeoutMs: number,
  ) {}

  static sandboxEnv(credentialEnv: Record<string, string> = {}): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env["PATH"] ?? "",
      NODE_ENV: "production",
      MCP_CLIENT: "sgg-ash-governed",
    };
    if (process.platform === "win32") {
      for (const key of ["SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP"]) {
        if (process.env[key]) env[key] = process.env[key];
      }
    } else {
      env["HOME"] = process.env["HOME"] ?? "/tmp";
    }
    for (const [key, value] of Object.entries(credentialEnv)) env[key] = value;
    return env;
  }

  static async launch(input: {
    command: string;
    args: string[];
    credentialEnv?: Record<string, string>;
    timeoutMs: number;
  }): Promise<{ client: McpStdioClient; initialize: McpInitializeInfo; launch: McpProcessLaunch }> {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "sgg-mcp-"));
    const hardened = hardenDirectNodeEntrypoint(input.command, input.args, cwd);
    const client = new McpStdioClient(
      input.command,
      hardened.args,
      McpStdioClient.sandboxEnv(input.credentialEnv ?? {}),
      cwd,
      input.timeoutMs,
    );
    try {
      client.start();
      const initialize = await client.initialize();
      return {
        client,
        initialize,
        launch: {
          cwd,
          envPolicy: "scrubbed_allowlist_plus_declared_credential_bindings",
          shell: false,
          timeoutMs: input.timeoutMs,
          nodePermissionModel: hardened.nodePermissionModel,
        },
      };
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  private start(): void {
    this.child = spawn(this.command, this.args, {
      cwd: this.cwd,
      env: this.env,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    this.child.stderr.on("data", (chunk: string) => {
      this.stderr = `${this.stderr}${chunk}`.slice(-4_000);
    });
    const failAll = (reason: string) => {
      for (const [id, pending] of this.pending) {
        clearTimeout(pending.timer);
        this.pending.delete(id);
        pending.reject(new Error(reason));
      }
    };
    this.child.on("error", (error) => failAll(`MCP server process failed to start: ${error.message}`));
    this.child.on("exit", (code, signal) => {
      if (!this.closed) failAll(`MCP server process exited before the controlled operation completed (code ${code ?? "null"}, signal ${signal ?? "null"})`);
    });
  }

  private onStdout(chunk: string): void {
    this.stdoutBytes += Buffer.byteLength(chunk, "utf8");
    if (this.stdoutBytes > 1_000_000) {
      void this.close();
      return;
    }
    this.buffer += chunk;
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) return;
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        this.stderr = `${this.stderr}\nNon-JSON MCP stdout frame ignored`.slice(-4_000);
        continue;
      }
      this.onMessage(message);
    }
  }

  private onMessage(message: unknown): void {
    const row = objectOf(message);
    const id = typeof row["id"] === "number" ? row["id"] : null;
    if (id == null) return;
    const pending = this.pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    if (row["error"] != null) {
      const error = objectOf(row["error"]);
      pending.reject(new Error(String(error["message"] ?? `MCP ${pending.method} failed`).slice(0, 1000)));
      return;
    }
    pending.resolve(row["result"]);
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs = this.timeoutMs): Promise<unknown> {
    if (!this.child || this.closed) return Promise.reject(new Error("MCP client is closed"));
    const id = this.nextId++;
    const payload = `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        void this.close();
        reject(new Error(`MCP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.child!.stdin.write(payload, (error) => {
        if (!error) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  private notify(method: string, params: Record<string, unknown> = {}): void {
    if (!this.child || this.closed) return;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  async initialize(): Promise<McpInitializeInfo> {
    const result = objectOf(await this.request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "SGG ASH Governed MCP Client", version: "ascension.mcp.v1" },
    }));
    this.notify("notifications/initialized");
    const serverInfo = objectOf(result["serverInfo"]);
    return {
      protocolVersion: typeof result["protocolVersion"] === "string" ? result["protocolVersion"] : null,
      serverName: typeof serverInfo["name"] === "string" ? serverInfo["name"] : null,
      serverVersion: typeof serverInfo["version"] === "string" ? serverInfo["version"] : null,
      instructions: typeof result["instructions"] === "string" ? result["instructions"].slice(0, 2000) : null,
      capabilities: objectOf(result["capabilities"]),
      raw: result,
    };
  }

  async listTools(): Promise<Array<Record<string, unknown>>> {
    const tools: Array<Record<string, unknown>> = [];
    let cursor: string | null = null;
    for (let page = 0; page < 20 && tools.length < 100; page += 1) {
      const result = objectOf(await this.request("tools/list", cursor ? { cursor } : {}));
      if (Array.isArray(result["tools"])) {
        tools.push(...result["tools"].filter((row): row is Record<string, unknown> => row != null && typeof row === "object" && !Array.isArray(row)));
      }
      cursor = typeof result["nextCursor"] === "string" && result["nextCursor"] ? result["nextCursor"] : null;
      if (!cursor) break;
    }
    return tools.slice(0, 100);
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    return objectOf(await this.request("tools/call", { name, arguments: args }));
  }

  stderrTail(): string {
    return this.stderr.slice(-1000);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const child = this.child;
    this.child = null;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(new Error("MCP client closed before response"));
    }
    if (child && !child.killed) child.kill();
    await rm(this.cwd, { recursive: true, force: true }).catch(() => undefined);
  }
}
