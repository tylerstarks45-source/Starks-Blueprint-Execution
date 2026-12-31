// Phase 29 professional software engineering execution. Extends the existing
// Software Factory with governed workspaces, scoped file mutation, terminal-equivalent
// execution, Git evidence, preview/browser validation and revision synchronization.
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFile, lstat, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import net from "node:net";
import { and, desc, eq } from "drizzle-orm";
import {
  db,
  businessProjects,
  businessesTable,
  engineeringArtifacts,
  engineeringEvents,
  engineeringOperations,
  engineeringWorkspaces,
  factoryBuilds,
  factorySourceFiles,
} from "@workspace/db";
import { resolveBusinessContext } from "../business-context";
import { isBlockedUrl } from "../connectors/ssrf-guard";
import { existsSync } from "node:fs";
import { chromium } from "playwright";

export const ENGINEERING_LIFECYCLE_PHASES = [
  "understand", "inspect", "research", "plan", "authorize", "build", "test", "debug", "review", "validate", "preview", "approve", "deploy", "monitor", "maintain", "improve",
] as const;

export const ENGINEERING_OPERATION_TYPES = [
  "inspect_workspace",
  "analyze_dependencies",
  "plan_implementation",
  "apply_changes",
  "run_terminal",
  "install_dependencies",
  "run_tests",
  "run_typecheck",
  "run_build",
  "start_preview",
  "browser_test",
  "inspect_logs",
  "debug_failure",
  "review_code",
  "security_scan",
  "performance_review",
  "git_branch",
  "git_commit",
  "prepare_pull_request",
  "sync_factory_revision",
  "prepare_deployment",
  "produce_documentation",
  "stop_preview",
] as const;

export type EngineeringOperationType = (typeof ENGINEERING_OPERATION_TYPES)[number];
type WorkspaceRow = typeof engineeringWorkspaces.$inferSelect;
type OperationRow = typeof engineeringOperations.$inferSelect;

const MAX_SCAN_FILES = 2_000;
const MAX_SCAN_FILE_BYTES = 256 * 1024;
const MAX_CONTENT_SEARCH_BYTES = 2 * 1024 * 1024;
const MAX_SCAN_TOTAL_BYTES = 10 * 1024 * 1024;
const MAX_WRITE_FILES = 30;
const MAX_WRITE_BYTES = 512 * 1024;
const MAX_OUTPUT_CHARS = 20_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 45_000;
const MAX_COMMAND_TIMEOUT_MS = 120_000;
const MAX_ACTIVE_PREVIEWS_PER_WORKSPACE = 3;
const MAX_ACTIVE_PREVIEWS_GLOBAL = 25;
const TEXT_EXTENSIONS = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".json", ".html", ".css", ".md", ".txt", ".yml", ".yaml", ".xml", ".svg", ".sql", ".py", ".toml", ".ini", ".sh", ".bat", ".ps1", ".gitignore", ".env.example"]);
const SKIP_DIRS = new Set([".git", "node_modules", ".sgg-engineering", "dist", "build", ".next", "coverage", "__pycache__"]);
const COMMAND_ALLOWLIST = new Set(["node", "npm", "pnpm", "git"]);
const STATIC_SERVER_PATH = path.join(".sgg-engineering", "preview-server.mjs");

type CommandResult = { exitCode: number | null; stdout: string; stderr: string; durationMs: number; timedOut: boolean; cancelled?: boolean };
type WorkspaceFile = { path: string; size: number; sha256: string; content: string; extension: string };
type RunningProcess = { child: ChildProcess; logs: string[]; targetRef: string; startedAt: Date };

const runningPreviews = new Map<string, RunningProcess>();
const workspaceLocks = new Map<number, Promise<unknown>>();

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

function digestJson(value: unknown): string {
  return sha256(stableStringify(value));
}

function scrubbedEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    NODE_NO_WARNINGS: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.hooksPath",
    GIT_CONFIG_VALUE_0: path.join(os.tmpdir(), "sgg-empty-git-hooks"),
    CI: "1",
    ...overrides,
  };
  for (const key of ["PATH", "Path", "SYSTEMROOT", "SystemRoot", "WINDIR", "HOME", "USERPROFILE", "TEMP", "TMP", "COMSPEC"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function workspaceRootBase(): string {
  return process.env.SGG_ENGINEERING_WORKSPACE_ROOT || path.join(os.tmpdir(), "sgg-engineering-workspaces");
}

function networkGuardPath(workspaceKey: string): string {
  return path.join(workspaceRootBase(), ".control", `${workspaceKey}-network-guard.mjs`);
}

function hostsForNetworkPolicy(policy: string): string[] {
  const hosts = ["localhost", "127.0.0.1", "::1", "::ffff:127.0.0.1"];
  if (policy === "package-registry") hosts.push("registry.npmjs.org");
  if (policy === "public-git") hosts.push("github.com", "api.github.com", "codeload.github.com", "objects.githubusercontent.com", "registry.npmjs.org");
  return hosts;
}

function networkGuardSource(policy: string): string {
  return `import net from "node:net";
import tls from "node:tls";
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import dgram from "node:dgram";
const allowedHosts = new Set(${JSON.stringify(hostsForNetworkPolicy(policy))});
function cleanHost(host) { return String(host ?? "localhost").replace(/^\[|\]$/g, "").toLowerCase(); }
function enforceNetwork(host) { if (!allowedHosts.has(cleanHost(host))) throw new Error("SGG network policy blocked network access to " + cleanHost(host)); }
function hostFromConnectArgs(args) {
  const first = args[0];
  if (typeof first === "number") return typeof args[1] === "string" ? args[1] : "localhost";
  if (typeof first === "string" && /^\d+$/.test(first)) return typeof args[1] === "string" ? args[1] : "localhost";
  if (first && typeof first === "object") return first.host ?? first.hostname ?? "localhost";
  return "localhost";
}
function wrapConnect(target, key) {
  const original = target[key];
  target[key] = function(...args) { enforceNetwork(hostFromConnectArgs(args)); return original.apply(this, args); };
}
wrapConnect(net.Socket.prototype, "connect");
wrapConnect(net, "connect");
wrapConnect(net, "createConnection");
wrapConnect(tls, "connect");
function hostFromRequestArgs(args) {
  const first = args[0];
  if (typeof first === "string" || first instanceof URL) return new URL(String(first)).hostname;
  if (first && typeof first === "object") return first.hostname ?? first.host ?? "localhost";
  return "localhost";
}
for (const mod of [http, https]) {
  for (const key of ["request", "get"]) {
    const original = mod[key];
    mod[key] = function(...args) { enforceNetwork(hostFromRequestArgs(args)); return original.apply(this, args); };
  }
}
const serverListen = net.Server.prototype.listen;
net.Server.prototype.listen = function(...args) {
  const first = args[0];
  const host = first && typeof first === "object" && !Array.isArray(first) ? first.host : typeof args[1] === "string" ? args[1] : "0.0.0.0";
  enforceNetwork(host);
  return serverListen.apply(this, args);
};
if (typeof globalThis.fetch === "function") {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = function(input, init) {
    const url = typeof input === "string" || input instanceof URL ? String(input) : input?.url;
    if (url) enforceNetwork(new URL(String(url)).hostname);
    return originalFetch.apply(this, [input, init]);
  };
}
for (const target of [dns, dns.promises]) {
  if (!target) continue;
  for (const key of ["lookup", "lookupService", "resolve", "resolve4", "resolve6", "resolveAny", "resolveCname", "resolveMx", "resolveNs", "resolveTxt", "resolveSrv", "reverse"]) {
    if (typeof target[key] !== "function") continue;
    const original = target[key];
    target[key] = function(host, ...args) { enforceNetwork(host); return original.call(this, host, ...args); };
  }
}
if (typeof dns.setServers === "function") dns.setServers = function() { throw new Error("SGG network policy blocked DNS resolver mutation"); };
if (typeof dns.Resolver === "function") dns.Resolver = class { constructor() { throw new Error("SGG network policy blocked custom DNS resolvers"); } };
const createDgramSocket = dgram.createSocket;
dgram.createSocket = function(...args) {
  const socket = createDgramSocket.apply(this, args);
  const send = socket.send.bind(socket);
  socket.send = function(...sendArgs) {
    let host;
    for (let index = 0; index < sendArgs.length - 1; index += 1) {
      if (typeof sendArgs[index] === "number" && typeof sendArgs[index + 1] === "string") { host = sendArgs[index + 1]; break; }
    }
    enforceNetwork(host ?? "0.0.0.0");
    return send(...sendArgs);
  };
  return socket;
};
if (typeof globalThis.WebSocket === "function") {
  const OriginalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = function(url, protocols) {
    enforceNetwork(new URL(String(url)).hostname);
    return Reflect.construct(OriginalWebSocket, [url, protocols]);
  };
}
`;
}

function isSensitivePath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/").toLowerCase();
  const base = path.posix.basename(normalized);
  return normalized.includes("/.git/") || normalized.startsWith(".git/")
    || base === ".env" || base.endsWith(".env.local") || base.endsWith(".env.production")
    || /(?:^|[._-])(secret|secrets|credential|credentials|private-key|id_rsa|id_ed25519)(?:[._-]|$)/.test(base)
    || base.endsWith(".pem") || base.endsWith(".p12") || base.endsWith(".pfx");
}

function resolveWorkspaceFile(workspace: WorkspaceRow, relativePath: string, internal = false): string {
  if (!relativePath || relativePath.includes("\0") || path.isAbsolute(relativePath) || /^[a-zA-Z]:[\\/]/.test(relativePath)) throw new Error("Unsafe workspace path");
  const normalizedInput = relativePath.replace(/\\/g, "/");
  if (!internal && isSensitivePath(normalizedInput)) throw new Error("Sensitive credential files are isolated from engineering operations");
  if (!internal && (normalizedInput === ".sgg-engineering" || normalizedInput.startsWith(".sgg-engineering/"))) throw new Error("Internal engineering runtime files are reserved");
  const root = path.resolve(workspace.rootPath);
  const target = path.resolve(root, normalizedInput);
  if (target !== root && !target.startsWith(root + path.sep)) throw new Error("Workspace path escapes the scoped filesystem");
  return target;
}

async function ensureWithinRealRoot(workspace: WorkspaceRow, target: string): Promise<void> {
  const rootInput = path.resolve(workspace.rootPath);
  const inputRelative = path.relative(rootInput, target);
  if (inputRelative.startsWith("..") || path.isAbsolute(inputRelative)) throw new Error("Workspace path escapes the scoped filesystem");
  const rootReal = await realpath(workspace.rootPath).catch(() => rootInput);
  const targetReal = path.resolve(rootReal, inputRelative);
  const relative = path.relative(rootReal, targetReal);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Workspace path escapes the scoped filesystem");
  let current = rootReal;
  for (const segment of inputRelative.split(/[\\/]/).filter(Boolean)) {
    current = path.join(current, segment);
    const info = await lstat(current).catch(() => null);
    if (!info) break;
    if (info.isSymbolicLink()) throw new Error("Workspace symlinks are not allowed in scoped file operations");
  }
}

function spawnExecutable(command: string): string {
  if (process.platform === "win32" && ["npm", "pnpm", "pip", "pip3"].includes(command.toLowerCase()) && !/\.(?:cmd|exe|bat)$/i.test(command)) return `${command}.cmd`;
  return command;
}

function nodePackageManagerCli(packageManager: "npm" | "pnpm"): string | null {
  const nodeRoot = path.dirname(process.execPath);
  const candidates = packageManager === "npm"
    ? [path.join(nodeRoot, "node_modules", "npm", "bin", "npm-cli.js"), path.join(nodeRoot, "lib", "node_modules", "npm", "bin", "npm-cli.js")]
    : [path.join(nodeRoot, "node_modules", "corepack", "dist", "pnpm.js"), path.join(nodeRoot, "lib", "node_modules", "corepack", "dist", "pnpm.js")];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function normalizePackageManagerArgv(argv: string[]): string[] {
  const packageManager = executableName(argv[0] ?? "");
  if (packageManager !== "npm" && packageManager !== "pnpm") return argv;
  const cli = nodePackageManagerCli(packageManager);
  if (!cli) throw new Error(`Secured ${packageManager} execution is unavailable in this runtime`);
  return [process.execPath, cli, ...argv.slice(1)];
}

function withNodePermissions(workspace: WorkspaceRow, argv: string[]): string[] {
  if (executableName(argv[0] ?? "") !== "node") return argv;
  const root = path.resolve(workspace.rootPath);
  const guardPath = networkGuardPath(workspace.workspaceKey);
  const flags = ["--permission", `--allow-fs-read=${root}`, `--allow-fs-write=${root}`];
  const packageManagerScript = argv[1] ? path.resolve(argv[1]).replace(/\\/g, "/") : "";
  if (/node_modules\/npm\/bin\/npm-cli\.js$/i.test(packageManagerScript)) flags.push(`--allow-fs-read=${path.dirname(path.dirname(packageManagerScript))}`);
  if (/node_modules\/corepack\/dist\/(?:pnpm|pnpx)\.js$/i.test(packageManagerScript)) flags.push(`--allow-fs-read=${path.dirname(packageManagerScript)}`);
  if (existsSync(guardPath)) flags.push(`--allow-fs-read=${guardPath}`, "--import", pathToFileURL(guardPath).href);
  if (argv.includes("--test") || (/node_modules\/npm\/bin\/npm-cli\.js$/i.test(packageManagerScript) && (argv.includes("run") || argv.includes("test")))) flags.push("--allow-child-process");
  return [argv[0]!, ...flags, ...argv.slice(1)];
}

async function runCommand(command: string, args: string[], options: { cwd: string; timeoutMs?: number; env?: Record<string, string>; input?: string; signal?: AbortSignal }): Promise<CommandResult> {
  const requestedTimeoutMs = Number(options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(requestedTimeoutMs) ? Math.max(1_000, Math.min(MAX_COMMAND_TIMEOUT_MS, requestedTimeoutMs)) : DEFAULT_COMMAND_TIMEOUT_MS;
  const started = Date.now();
  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({ exitCode: null, stdout: "", stderr: "Command cancelled before start", durationMs: 0, timedOut: false, cancelled: true });
      return;
    }
    const child = spawn(spawnExecutable(command), args, { cwd: options.cwd, env: scrubbedEnv(options.env), shell: false, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    const onAbort = () => {
      cancelled = true;
      stderr += "\nCommand cancelled by session control";
      child.kill();
      setTimeout(() => finish(child.exitCode), 100).unref();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({ exitCode, stdout: stdout.slice(-MAX_OUTPUT_CHARS), stderr: stderr.slice(-MAX_OUTPUT_CHARS), durationMs: Date.now() - started, timedOut, cancelled });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      setTimeout(() => finish(child.exitCode), 250).unref();
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); if (stdout.length > MAX_OUTPUT_CHARS * 2) stdout = stdout.slice(-MAX_OUTPUT_CHARS); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); if (stderr.length > MAX_OUTPUT_CHARS * 2) stderr = stderr.slice(-MAX_OUTPUT_CHARS); });
    child.on("error", (error) => { stderr += `\n${error.message}`; finish(null); });
    child.on("close", (code) => finish(code));
    if (options.input) child.stdin?.write(options.input);
    child.stdin?.end();
  });
}

function splitCommand(commandLine: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: string | null = null;
  let escaping = false;
  for (const char of commandLine) {
    if (escaping) { current += char; escaping = false; continue; }
    if (char === "\\" && quote !== "'") { escaping = true; continue; }
    if ((char === "\"" || char === "'") && !quote) { quote = char; continue; }
    if (char === quote) { quote = null; continue; }
    if (/\s/.test(char) && !quote) {
      if (current) { out.push(current); current = ""; }
      continue;
    }
    current += char;
  }
  if (quote) throw new Error("Unclosed quote in terminal command");
  if (current) out.push(current);
  return out;
}

function executableName(argv0: string): string {
  return path.basename(argv0).replace(/\.(?:cmd|exe|bat)$/i, "").toLowerCase();
}

function validateTerminalCommand(workspace: WorkspaceRow, commandLine: string): string[] {
  if (!commandLine.trim() || commandLine.length > 2_000) throw new Error("Terminal command must be 1-2000 characters");
  if (/[|&;<>]/.test(commandLine)) throw new Error("Shell composition is not allowed; use one bounded command at a time");
  const argv = splitCommand(commandLine);
  if (!argv.length) throw new Error("Terminal command is empty");
  const exe = executableName(argv[0]!);
  if (!COMMAND_ALLOWLIST.has(exe)) throw new Error(`Command '${exe}' is not in the approved engineering terminal allowlist`);
  if (exe === "node" && argv.slice(1).some((arg) => ["-e", "--eval", "-c"].includes(arg))) throw new Error("Inline eval commands are not allowed; write a workspace file and execute it");
  if (exe === "node" && argv.slice(1).some((arg) => arg === "--permission" || arg.startsWith("--allow-fs-") || ["--allow-child-process", "--allow-worker", "--allow-addons"].includes(arg))) throw new Error("Node permission flags are controlled by the engineering sandbox");
  if (exe === "git" && !new Set(["status", "diff", "add", "commit", "branch", "rev-parse", "log", "show", "checkout", "switch", "restore", "ls-files"]).has(argv[1] ?? "")) throw new Error(`git ${argv[1]} is not in the approved local repository operation allowlist`);
  if (exe === "git" && argv.slice(1).some((arg) => ["-C", "--git-dir", "--work-tree"].includes(arg) || arg.startsWith("--git-dir=") || arg.startsWith("--work-tree="))) throw new Error("Git path redirection outside the workspace is not allowed");
  if ((exe === "npm" || exe === "pnpm") && ["install", "add", "exec", "dlx"].includes(argv[1] ?? "")) throw new Error("Dependency installation must use install_dependencies so package controls apply");
  if ((exe === "npm" || exe === "pnpm") && ["test", "run", "start"].includes(argv[1] ?? "")) throw new Error("Package scripts must run through the dedicated test or preview operations");
  if ((exe === "npm" || exe === "pnpm") && workspace.networkPolicy === "isolated") {
    const networkCommands = new Set(["publish", "login", "adduser", "exec", "dlx"]);
    if (networkCommands.has(argv[1] ?? "")) throw new Error("Workspace network policy does not allow package-registry access");
  }
  if (argv.length > 24) throw new Error("Engineering terminal commands are limited to 24 arguments");
  return normalizePackageManagerArgv(argv);
}

async function collectFiles(root: string): Promise<WorkspaceFile[]> {
  const files: WorkspaceFile[] = [];
  let totalBytes = 0;
  async function walk(dir: string, relBase: string): Promise<void> {
    if (files.length >= MAX_SCAN_FILES) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (files.length >= MAX_SCAN_FILES) break;
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(path.join(dir, entry.name), rel);
        continue;
      }
      if (!entry.isFile() || isSensitivePath(rel)) continue;
      const full = path.join(dir, entry.name);
      const info = await stat(full).catch(() => null);
      if (!info || info.size > MAX_SCAN_FILE_BYTES || totalBytes + info.size > MAX_SCAN_TOTAL_BYTES) continue;
      totalBytes += info.size;
      const ext = path.posix.extname(entry.name).toLowerCase() || (entry.name === ".gitignore" ? ".gitignore" : "");
      const buffer = await readFile(full).catch(() => null);
      if (!buffer || buffer.includes(0)) continue;
      if (ext && !TEXT_EXTENSIONS.has(ext) && !/^\./.test(entry.name)) continue;
      const content = buffer.toString("utf8");
      files.push({ path: rel.replace(/\\/g, "/"), size: info.size, sha256: sha256(buffer), content, extension: ext });
    }
  }
  await walk(root, "");
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

async function listWorkspacePaths(root: string): Promise<{ paths: string[]; truncated: boolean }> {
  const paths: string[] = [];
  let truncated = false;
  async function walk(dir: string, relBase: string): Promise<void> {
    if (paths.length >= MAX_SCAN_FILES) { truncated = true; return; }
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (paths.length >= MAX_SCAN_FILES) { truncated = true; break; }
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(path.join(dir, entry.name), rel);
      } else if (entry.isFile() && !isSensitivePath(rel)) {
        paths.push(rel.replace(/\\/g, "/"));
      }
    }
  }
  await walk(root, "");
  return { paths: paths.sort(), truncated };
}

function treeDigest(files: Array<Pick<WorkspaceFile, "path" | "sha256">>): string {
  return sha256(stableStringify(files.map((file) => ({ path: file.path, sha256: file.sha256 })).sort((a, b) => a.path.localeCompare(b.path))));
}

function languageSummary(files: WorkspaceFile[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const file of files) {
    const key = file.extension || "other";
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

function architectureSummary(files: WorkspaceFile[]): Record<string, unknown> {
  const topLevel: Record<string, number> = {};
  for (const file of files) {
    const part = file.path.includes("/") ? file.path.split("/")[0]! : "(root)";
    topLevel[part] = (topLevel[part] ?? 0) + 1;
  }
  const entrypoints = files.filter((file) => /^(?:src\/)?(?:index|main|server|app)\.(?:mjs|cjs|js|ts|tsx|jsx)$/.test(file.path)).map((file) => file.path);
  const tests = files.filter((file) => /(?:^|\/)(?:tests?|__tests__)\//.test(file.path) || /\.test\.(?:mjs|cjs|js|ts|tsx|jsx)$/.test(file.path)).map((file) => file.path);
  const docs = files.filter((file) => file.extension === ".md").map((file) => file.path);
  return { topLevel, entrypoints, tests, docs, fileCount: files.length, treeDigest: treeDigest(files) };
}

function defectScan(files: WorkspaceFile[]): Array<Record<string, unknown>> {
  const findings: Array<Record<string, unknown>> = [];
  for (const file of files) {
    if (isSensitivePath(file.path)) continue;
    const lines = file.content.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (/\b(?:TODO|FIXME|HACK)\b/.test(line)) findings.push({ severity: "info", kind: "todo", path: file.path, line: index + 1, excerpt: line.trim().slice(0, 180) });
      if (/\beval\s*\(/.test(line)) findings.push({ severity: "high", kind: "eval", path: file.path, line: index + 1, excerpt: line.trim().slice(0, 180) });
      if (/innerHTML\s*=/.test(line)) findings.push({ severity: "medium", kind: "unsafe_html", path: file.path, line: index + 1, excerpt: line.trim().slice(0, 180) });
      if (/sk-[A-Za-z0-9_-]{12,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(line)) findings.push({ severity: "critical", kind: "possible_secret", path: file.path, line: index + 1, excerpt: "possible embedded secret redacted" });
    });
  }
  return findings.slice(0, 300);
}

function parsePackageJson(files: WorkspaceFile[]): Record<string, unknown> | null {
  const row = files.find((file) => file.path === "package.json");
  if (!row) return null;
  try { return JSON.parse(row.content) as Record<string, unknown>; } catch { return null; }
}

function dependencyReport(files: WorkspaceFile[]): Record<string, unknown> {
  const pkg = parsePackageJson(files);
  const requirements = files.find((file) => file.path === "requirements.txt")?.content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) ?? [];
  const dependencies = {
    npmDependencies: Object.keys((pkg?.dependencies as Record<string, unknown> | undefined) ?? {}).sort(),
    npmDevDependencies: Object.keys((pkg?.devDependencies as Record<string, unknown> | undefined) ?? {}).sort(),
    pythonRequirements: requirements,
    packageManager: files.some((file) => file.path === "pnpm-lock.yaml") ? "pnpm" : files.some((file) => file.path === "package-lock.json") ? "npm" : pkg ? "npm" : null,
    scripts: Object.keys((pkg?.scripts as Record<string, unknown> | undefined) ?? {}).sort(),
  };
  return { ...dependencies, dependencyCount: dependencies.npmDependencies.length + dependencies.npmDevDependencies.length + requirements.length };
}

async function writeEngineeringArtifact(input: { workspaceId: number; operationId?: number | null; userId: number; artifactType: string; name: string; content: Record<string, unknown> }) {
  const digest = digestJson(input.content);
  const [artifact] = await db.insert(engineeringArtifacts).values({ ...input, digest }).returning();
  return artifact;
}

async function writeEngineeringEvent(input: { workspaceId: number; operationId?: number | null; userId: number; eventType: string; severity?: string; summary: string; details?: Record<string, unknown> }) {
  await db.insert(engineeringEvents).values({ ...input, severity: input.severity ?? "info", details: input.details ?? {} });
}

export async function recordEngineeringArtifact(input: { workspaceId: number; operationId?: number | null; userId: number; artifactType: string; name: string; content: Record<string, unknown> }) {
  return writeEngineeringArtifact(input);
}

async function git(workspace: WorkspaceRow, args: string[], timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS): Promise<CommandResult> {
  return runCommand("git", args, { cwd: workspace.rootPath, timeoutMs });
}

async function excludeInternalFiles(rootPath: string): Promise<void> {
  const infoDir = path.join(rootPath, ".git", "info");
  await mkdir(infoDir, { recursive: true });
  await appendFile(path.join(infoDir, "exclude"), "\n.sgg-engineering/\n", "utf8").catch(() => undefined);
}

async function configureAndBranch(workspace: WorkspaceRow): Promise<void> {
  await git(workspace, ["config", "user.name", "ASH Engineering"]);
  await git(workspace, ["config", "user.email", "ash-engineering@localhost"]);
  const branch = workspace.branchName || "ash/engineering";
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,120}$/.test(branch) || branch.includes("..") || branch.endsWith("/")) throw new Error("Invalid engineering branch name");
  const result = await git(workspace, ["checkout", "-B", branch]);
  if ((result.exitCode ?? 1) !== 0) throw new Error(`Unable to create engineering branch: ${result.stderr || result.stdout}`);
}

async function initialCommitIfNeeded(workspace: WorkspaceRow): Promise<void> {
  await git(workspace, ["add", "-A"]);
  const head = await git(workspace, ["rev-parse", "--verify", "HEAD"]);
  if ((head.exitCode ?? 1) !== 0) {
    const result = await git(workspace, ["commit", "--allow-empty", "-m", "Initial engineering workspace"]);
    if ((result.exitCode ?? 1) !== 0) throw new Error(`Unable to create initial Git commit: ${result.stderr || result.stdout}`);
  }
}

function validateRepositoryUrl(raw: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("Repository URL must be a valid HTTPS URL"); }
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Only credential-free HTTPS repository URLs are supported");
  if (isBlockedUrl(url.toString())) throw new Error("Repository URL must be public and may not target private network addresses");
  return url.toString();
}

async function materializeFactoryBuild(workspaceRoot: string, buildId: number, userId: number): Promise<number> {
  const [build] = await db.select().from(factoryBuilds).where(and(eq(factoryBuilds.id, buildId), eq(factoryBuilds.userId, userId))).limit(1);
  if (!build) throw new Error("Factory build not found");
  const rows = await db.select().from(factorySourceFiles).where(and(eq(factorySourceFiles.buildId, build.id), eq(factorySourceFiles.userId, userId), eq(factorySourceFiles.version, build.currentVersion)));
  for (const row of rows) {
    if (isSensitivePath(row.path)) continue;
    const target = path.resolve(workspaceRoot, row.path);
    if (!target.startsWith(path.resolve(workspaceRoot) + path.sep)) throw new Error("Factory source contains an unsafe path");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, row.content, "utf8");
  }
  return build.id;
}

export async function createEngineeringWorkspace(input: {
  userId: number;
  name: string;
  businessId?: number;
  projectId?: number;
  factoryBuildId?: number;
  repositoryUrl?: string;
  branchName?: string;
  networkPolicy?: "isolated" | "package-registry" | "public-git";
}) {
  if (input.businessId != null) {
    const context = await resolveBusinessContext({ userId: input.userId, businessId: input.businessId });
    if (!context) return { error: "Business not found", status: 404 } as const;
  }
  if (input.projectId != null) {
    const [project] = await db.select().from(businessProjects).where(and(eq(businessProjects.id, input.projectId), eq(businessProjects.userId, input.userId))).limit(1);
    if (!project) return { error: "Project not found", status: 404 } as const;
    if (input.businessId != null && project.businessId != null && project.businessId !== input.businessId) return { error: "Project does not belong to the verified business context", status: 409 } as const;
  }
  let build: typeof factoryBuilds.$inferSelect | null = null;
  if (input.factoryBuildId != null) {
    const [row] = await db.select().from(factoryBuilds).where(and(eq(factoryBuilds.id, input.factoryBuildId), eq(factoryBuilds.userId, input.userId))).limit(1);
    if (!row) return { error: "Factory build not found", status: 404 } as const;
    if (input.businessId != null && row.businessId != null && row.businessId !== input.businessId) return { error: "Factory build does not belong to the verified business context", status: 409 } as const;
    if (input.projectId != null && row.projectId !== input.projectId) return { error: "Factory build does not belong to the verified project context", status: 409 } as const;
    build = row;
  }
  let repositoryUrl: string | null = null;
  if (input.repositoryUrl) {
    try { repositoryUrl = validateRepositoryUrl(input.repositoryUrl); } catch (error) { return { error: error instanceof Error ? error.message : "Invalid repository URL", status: 400 } as const; }
    if ((input.networkPolicy ?? "isolated") !== "public-git") return { error: "Repository cloning requires the public-git network policy", status: 409 } as const;
  }
  const workspaceKey = `eng-${randomUUID()}`;
  const rootPath = path.join(workspaceRootBase(), workspaceKey);
  try {
    await mkdir(path.dirname(rootPath), { recursive: true });
    const networkPolicy = input.networkPolicy ?? (repositoryUrl ? "public-git" : "isolated");
    await mkdir(path.dirname(networkGuardPath(workspaceKey)), { recursive: true });
    await writeFile(networkGuardPath(workspaceKey), networkGuardSource(networkPolicy), "utf8");
    if (repositoryUrl) {
      const clone = await runCommand("git", ["clone", "--depth", "1", "--filter=blob:none", repositoryUrl, rootPath], { cwd: path.dirname(rootPath), timeoutMs: MAX_COMMAND_TIMEOUT_MS });
      if ((clone.exitCode ?? 1) !== 0) throw new Error(`Repository clone failed: ${(clone.stderr || clone.stdout).slice(-800)}`);
    } else {
      await mkdir(rootPath, { recursive: true });
      if (build) await materializeFactoryBuild(rootPath, build.id, input.userId);
      const init = await runCommand("git", ["init"], { cwd: rootPath });
      if ((init.exitCode ?? 1) !== 0) throw new Error(`Git initialization failed: ${init.stderr || init.stdout}`);
    }
    const provisional = { rootPath, branchName: input.branchName ?? "ash/engineering" } as WorkspaceRow;
    await excludeInternalFiles(rootPath);
    await configureAndBranch(provisional);
    await initialCommitIfNeeded(provisional);
    const [workspace] = await db.insert(engineeringWorkspaces).values({
      workspaceKey,
      userId: input.userId,
      businessId: input.businessId ?? build?.businessId ?? null,
      projectId: input.projectId ?? build?.projectId ?? null,
      factoryBuildId: build?.id ?? null,
      name: input.name,
      repositoryUrl,
      branchName: input.branchName ?? "ash/engineering",
      rootPath,
      networkPolicy,
      sandboxPolicy: { shell: "none", childEnv: "scrubbed", filesystem: "workspace-only-node-permission-scoped", terminal: "allowlisted-noninteractive-equivalent", network: "node-in-process-policy-guard", maxCommandTimeoutMs: MAX_COMMAND_TIMEOUT_MS },
      metadata: { lifecycle: ENGINEERING_LIFECYCLE_PHASES },
      lastActivityAt: new Date(),
    }).returning();
    await writeEngineeringEvent({ workspaceId: workspace.id, userId: input.userId, eventType: "workspace_created", summary: `Engineering workspace ${workspace.name} created`, details: { workspaceKey, repositoryUrl, factoryBuildId: build?.id ?? null } });
    return { workspace } as const;
  } catch (error) {
    await rm(rootPath, { recursive: true, force: true }).catch(() => null);
    await rm(networkGuardPath(workspaceKey), { force: true }).catch(() => null);
    return { error: error instanceof Error ? error.message : "Workspace creation failed", status: 400 } as const;
  }
}

export async function getEngineeringWorkspace(userId: number, workspaceId: number): Promise<WorkspaceRow | null> {
  const [workspace] = await db.select().from(engineeringWorkspaces).where(and(eq(engineeringWorkspaces.id, workspaceId), eq(engineeringWorkspaces.userId, userId))).limit(1);
  return workspace ?? null;
}

export async function listEngineeringWorkspaces(userId: number, businessId?: number) {
  const conditions = [eq(engineeringWorkspaces.userId, userId)];
  if (businessId != null) conditions.push(eq(engineeringWorkspaces.businessId, businessId));
  return db.select().from(engineeringWorkspaces).where(and(...conditions)).orderBy(desc(engineeringWorkspaces.updatedAt)).limit(100);
}

export async function getEngineeringWorkspaceDetail(userId: number, workspaceId: number) {
  const workspace = await getEngineeringWorkspace(userId, workspaceId);
  if (!workspace) return null;
  const [operations, artifacts, events] = await Promise.all([
    db.select().from(engineeringOperations).where(eq(engineeringOperations.workspaceId, workspace.id)).orderBy(desc(engineeringOperations.createdAt)).limit(50),
    db.select().from(engineeringArtifacts).where(eq(engineeringArtifacts.workspaceId, workspace.id)).orderBy(desc(engineeringArtifacts.createdAt)).limit(50),
    db.select().from(engineeringEvents).where(eq(engineeringEvents.workspaceId, workspace.id)).orderBy(desc(engineeringEvents.createdAt)).limit(80),
  ]);
  return { workspace, operations, artifacts, events };
}

export async function listEngineeringWorkspaceFiles(userId: number, workspaceId: number, query?: string) {
  const workspace = await getEngineeringWorkspace(userId, workspaceId);
  if (!workspace) return null;
  const needle = query?.trim().toLowerCase() ?? "";
  const listing = await listWorkspacePaths(workspace.rootPath);
  let truncated = listing.truncated;
  let contentSearchBytes = 0;
  const files = [];
  for (const rel of listing.paths) {
    const full = path.join(workspace.rootPath, rel);
    const info = await stat(full).catch(() => null);
    if (!info?.isFile()) continue;
    const extension = path.posix.extname(rel).toLowerCase();
    let match: "path" | "content" = "path";
    if (needle && !rel.toLowerCase().includes(needle)) {
      if (info.size > MAX_SCAN_FILE_BYTES) continue;
      if (contentSearchBytes + info.size > MAX_CONTENT_SEARCH_BYTES) {
        truncated = true;
        break;
      }
      contentSearchBytes += info.size;
      const buffer = await readFile(full).catch(() => null);
      if (!buffer || buffer.includes(0) || !buffer.toString("utf8").toLowerCase().includes(needle)) continue;
      match = "content";
    }
    files.push({ path: rel, size: info.size, extension, match });
  }
  return { files, truncated, fileCount: files.length };
}

export async function readEngineeringWorkspaceFile(userId: number, workspaceId: number, relativePath: string) {
  const workspace = await getEngineeringWorkspace(userId, workspaceId);
  if (!workspace) return null;
  const target = resolveWorkspaceFile(workspace, relativePath);
  await ensureWithinRealRoot(workspace, target);
  const info = await stat(target).catch(() => null);
  if (!info?.isFile() || info.size > MAX_SCAN_FILE_BYTES) return { error: "File not found or exceeds the engineering read limit", status: 404 } as const;
  const content = await readFile(target, "utf8");
  return { path: relativePath.replace(/\\/g, "/"), size: info.size, sha256: sha256(content), content } as const;
}

export async function getEngineeringGitSummary(userId: number, workspaceId: number) {
  const workspace = await getEngineeringWorkspace(userId, workspaceId);
  if (!workspace) return null;
  const [status, log, branch] = await Promise.all([
    git(workspace, ["status", "--short", "--branch"]),
    git(workspace, ["log", "--oneline", "--max-count", "20"]),
    git(workspace, ["branch", "--show-current"]),
  ]);
  const branches = await git(workspace, ["branch", "--list", "--format=%(refname:short)"]);
  return {
    branchName: branch.stdout.trim() || workspace.branchName,
    status: status.stdout.trim(),
    clean: !status.stdout.split(/\r?\n/).some((line) => line.trim() && !line.startsWith("##")),
    commits: log.stdout.trim().split(/\r?\n/).filter(Boolean),
    branches: branches.stdout.trim().split(/\r?\n/).filter(Boolean),
  } as const;
}

async function inspectWorkspace(workspace: WorkspaceRow): Promise<Record<string, unknown>> {
  const files = await collectFiles(workspace.rootPath);
  return {
    fileCount: files.length,
    languages: languageSummary(files),
    architecture: architectureSummary(files),
    defects: defectScan(files),
    dependencies: dependencyReport(files),
    inspectedAt: new Date().toISOString(),
  };
}

function implementationPlan(objective: string, inspection: Record<string, unknown>): Record<string, unknown> {
  const arch = (inspection.architecture ?? {}) as Record<string, unknown>;
  return {
    objective,
    lifecycle: ["understand", "inspect", "plan", "authorize", "build", "test", "debug", "review", "validate"],
    currentArchitecture: arch,
    steps: [
      { step: 1, action: "Confirm ownership, business context, network policy and acceptance criteria" },
      { step: 2, action: "Map affected files and dependencies before editing" },
      { step: 3, action: "Apply minimal multi-file changes inside the scoped workspace" },
      { step: 4, action: "Run unit/regression tests and inspect failures" },
      { step: 5, action: "Run browser validation through the loopback preview" },
      { step: 6, action: "Review security, performance and artifact digests" },
      { step: 7, action: "Commit the verified branch and prepare a pull-request evidence package" },
    ],
    generatedAt: new Date().toISOString(),
  };
}

async function applyChanges(workspace: WorkspaceRow, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const changes = Array.isArray(input.files) ? input.files as Array<Record<string, unknown>> : [];
  if (!changes.length || changes.length > MAX_WRITE_FILES) throw new Error("apply_changes requires 1-30 file changes");
  const totalBytes = changes.reduce((sum, change) => {
    const replacementBytes = Array.isArray(change.replacements) ? (change.replacements as Array<Record<string, unknown>>).reduce((inner, replacement) => inner + String(replacement.find ?? "").length + String(replacement.replace ?? "").length, 0) : 0;
    return sum + String(change.content ?? "").length + String(change.append ?? "").length + replacementBytes;
  }, 0);
  if (totalBytes > MAX_WRITE_BYTES) throw new Error("apply_changes exceeds the 512KB workspace write limit");
  const changed: Array<Record<string, unknown>> = [];
  for (const change of changes) {
    const rel = String(change.path ?? "");
    const target = resolveWorkspaceFile(workspace, rel);
    await ensureWithinRealRoot(workspace, target);
    let content = await readFile(target, "utf8").catch(() => "");
    const replacements = Array.isArray(change.replacements) ? change.replacements as Array<Record<string, unknown>> : [];
    for (const replacement of replacements) {
      const find = String(replacement.find ?? "");
      if (!find) throw new Error("Replacement find text may not be empty");
      if (!content.includes(find)) throw new Error(`Replacement target not found in ${rel}`);
      content = content.replace(find, String(replacement.replace ?? ""));
    }
    if (typeof change.content === "string") content = change.content;
    if (typeof change.append === "string") content += change.append;
    if (content.length > MAX_SCAN_FILE_BYTES) throw new Error(`${rel} exceeds the 256KB engineering file limit`);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
    changed.push({ path: rel.replace(/\\/g, "/"), bytes: Buffer.byteLength(content), sha256: sha256(content) });
  }
  const files = await collectFiles(workspace.rootPath);
  return { changedFiles: changed, fileCount: files.length, treeDigest: treeDigest(files), appliedAt: new Date().toISOString() };
}

function validatePackageName(value: string): void {
  if (!/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[a-z0-9][a-z0-9.+-]*)?$/i.test(value)) throw new Error(`Dependency '${value}' is not an approved registry package specifier`);
  if (value.includes("git") || value.includes("file:") || value.includes("http")) throw new Error("Only registry package dependencies are approved");
  if (!/@\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(value)) throw new Error("Dependencies must be pinned to an exact semver version");
}

async function chooseFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function ensureStaticPreviewServer(workspace: WorkspaceRow): Promise<void> {
  const target = resolveWorkspaceFile(workspace, STATIC_SERVER_PATH, true);
  await mkdir(path.dirname(target), { recursive: true });
  const source = `import http from 'node:http';\nimport { readFile } from 'node:fs/promises';\nimport path from 'node:path';\nconst root=process.cwd();\nconst types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml'};\nhttp.createServer(async (req,res)=>{try{let p=decodeURIComponent(new URL(req.url,'http://x').pathname);if(p==='/')p='/index.html';const target=path.resolve(root,p.slice(1));if(!target.startsWith(root+path.sep)&&target!==root)throw new Error('bad path');const body=await readFile(target);res.writeHead(200,{'content-type':types[path.extname(target)]||'application/octet-stream'});res.end(body)}catch(e){res.writeHead(404);res.end('not found')}}).listen(Number(process.env.PORT), '127.0.0.1',()=>console.log('ready'));\n`;
  await writeFile(target, source, "utf8");
}

async function waitForHttp(targetRef: string, timeoutMs = 8_000): Promise<{ ok: boolean; status?: number }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await fetch(targetRef, { signal: AbortSignal.timeout(1_000) }).catch(() => null);
    if (response) return { ok: response.status < 500, status: response.status };
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return { ok: false };
}

async function startPreview(workspace: WorkspaceRow, operationKey: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const port = await chooseFreePort();
  let argv: string[];
  if (typeof input.command === "string" && input.command.trim()) argv = validateTerminalCommand(workspace, input.command);
  else {
    await ensureStaticPreviewServer(workspace);
    argv = ["node", STATIC_SERVER_PATH];
  }
  const workspacePreviewCount = [...runningPreviews.keys()].filter((key) => key.startsWith(`${workspace.id}:`)).length;
  if (workspacePreviewCount >= MAX_ACTIVE_PREVIEWS_PER_WORKSPACE) throw new Error(`At most ${MAX_ACTIVE_PREVIEWS_PER_WORKSPACE} previews may be active for one engineering workspace`);
  if (runningPreviews.size >= MAX_ACTIVE_PREVIEWS_GLOBAL) throw new Error("The engineering preview process limit is currently reached");
  const sandboxedArgv = withNodePermissions(workspace, argv);
  const child = spawn(sandboxedArgv[0]!, sandboxedArgv.slice(1), { cwd: workspace.rootPath, env: scrubbedEnv({ PORT: String(port), HOST: "127.0.0.1" }), shell: false, stdio: ["ignore", "pipe", "pipe"] });
  const key = `${workspace.id}:${operationKey}`;
  const targetRef = `http://127.0.0.1:${port}`;
  const processRow: RunningProcess = { child, logs: [], targetRef, startedAt: new Date() };
  runningPreviews.set(key, processRow);
  const append = (chunk: unknown) => { processRow.logs.push(String(chunk).slice(-4_000)); if (processRow.logs.length > 40) processRow.logs.shift(); };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  child.once("close", (code) => { processRow.logs.push(`process exited with code ${code}`); });
  const ready = await waitForHttp(targetRef);
  if (!ready.ok) {
    child.kill();
    runningPreviews.delete(key);
    throw new Error(`Preview did not become ready on loopback: ${processRow.logs.join("\n").slice(-1_000)}`);
  }
  return { previewKey: key, targetRef, port, pid: child.pid ?? null, statusCode: ready.status, active: true, startedAt: processRow.startedAt.toISOString() };
}

function latestPreviewOperation(operations: OperationRow[]): OperationRow | null {
  return operations.find((operation) => operation.operationType === "start_preview" && operation.status === "succeeded" && (operation.output as Record<string, unknown>).active === true) ?? null;
}

async function recentOperations(workspace: WorkspaceRow): Promise<OperationRow[]> {
  return db.select().from(engineeringOperations).where(eq(engineeringOperations.workspaceId, workspace.id)).orderBy(desc(engineeringOperations.createdAt)).limit(30);
}

function browserExecutable(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  for (const candidate of [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

async function browserTest(workspace: WorkspaceRow, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  let url = typeof input.url === "string" ? input.url : null;
  if (!url) {
    const preview = latestPreviewOperation(await recentOperations(workspace));
    url = (preview?.output as Record<string, unknown> | undefined)?.targetRef as string | undefined ?? null;
  }
  if (!url) throw new Error("No active preview target; provide a loopback url or start a preview first");
  const parsed = new URL(url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) throw new Error("Engineering browser tests are limited to loopback preview targets");
  const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 10_000 });
    await page.waitForTimeout(500);
    const title = await page.title();
    const text = (await page.locator("body").innerText().catch(() => "")).slice(0, 8_000);
    const expectations = Array.isArray(input.expectText) ? input.expectText.map((row) => String(row).slice(0, 500)).filter(Boolean).slice(0, 10) : typeof input.expectText === "string" && input.expectText.trim() ? [input.expectText.trim().slice(0, 500)] : [];
    const missingExpectations = expectations.filter((expectation) => !text.includes(expectation));
    const screenshot = await page.screenshot({ fullPage: true });
    if (missingExpectations.length) {
      return { url, statusCode: response?.status() ?? null, title, textDigest: sha256(text), textPreview: text.slice(0, 1_000), expectations, missingExpectations, screenshotDigest: sha256(screenshot), screenshotBytes: screenshot.length, browserValidated: false, expectationMet: false, validatedAt: new Date().toISOString() };
    }
    return { url, statusCode: response?.status() ?? null, title, textDigest: sha256(text), textPreview: text.slice(0, 1_000), expectations, missingExpectations: [], expectationMet: expectations.length > 0, screenshotDigest: sha256(screenshot), screenshotBytes: screenshot.length, browserValidated: true, validatedAt: new Date().toISOString() };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

async function runTests(workspace: WorkspaceRow, control: { signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
  const files = await collectFiles(workspace.rootPath);
  const pkg = parsePackageJson(files);
  const scripts = (pkg?.scripts as Record<string, unknown> | undefined) ?? {};
  let argv: string[];
  if (typeof scripts.test === "string" && !/no test specified/.test(scripts.test)) argv = validateTerminalCommand(workspace, scripts.test);
  else {
    const tests = files.filter((file) => /(?:^|\/)tests?\/.*\.test\.mjs$/.test(file.path)).map((file) => file.path);
    if (!tests.length) throw new Error("No runnable test script or .test.mjs files were found");
    argv = ["node", "--test", ...tests];
  }
  argv = withNodePermissions(workspace, normalizePackageManagerArgv(argv));
  const result = await runCommand(argv[0]!, argv.slice(1), { cwd: workspace.rootPath, timeoutMs: MAX_COMMAND_TIMEOUT_MS, signal: control.signal });
  if (result.cancelled) throw new Error("Engineering operation cancelled by session control");
  return { command: argv.join(" "), ...result, passed: result.exitCode === 0 && !result.timedOut, treeDigest: treeDigest(files) };
}

async function runPackageScript(workspace: WorkspaceRow, scriptName: "typecheck" | "build", control: { signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
  const files = await collectFiles(workspace.rootPath);
  const pkg = parsePackageJson(files);
  const scripts = (pkg?.scripts as Record<string, unknown> | undefined) ?? {};
  if (typeof scripts[scriptName] !== "string" || !String(scripts[scriptName]).trim()) {
    throw new Error(`No ${scriptName} package script exists; autonomous verification cannot claim ${scriptName} success`);
  }
  const argv = withNodePermissions(workspace, normalizePackageManagerArgv(["npm", "run", scriptName]));
  const result = await runCommand(argv[0]!, argv.slice(1), { cwd: workspace.rootPath, timeoutMs: MAX_COMMAND_TIMEOUT_MS, signal: control.signal });
  if (result.cancelled) throw new Error("Engineering operation cancelled by session control");
  return { command: `npm run ${scriptName}`, scriptName, ...result, passed: result.exitCode === 0 && !result.timedOut, treeDigest: treeDigest(files) };
}

async function gitCommit(workspace: WorkspaceRow, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const message = String(input.message ?? "").trim();
  if (message.length < 3 || message.length > 240) throw new Error("Commit message must be 3-240 characters");
  await git(workspace, ["add", "-A"]);
  const diff = await git(workspace, ["diff", "--cached", "--stat"]);
  const commit = await git(workspace, ["commit", "-m", message]);
  if ((commit.exitCode ?? 1) !== 0) {
    if (/nothing to commit/.test(commit.stdout + commit.stderr)) return { committed: false, message: "No workspace changes to commit" };
    throw new Error(`Git commit failed: ${commit.stderr || commit.stdout}`);
  }
  const rev = await git(workspace, ["rev-parse", "HEAD"]);
  return { committed: true, commitSha: rev.stdout.trim(), message, diffStat: diff.stdout.trim(), committedAt: new Date().toISOString() };
}

async function preparePullRequest(workspace: WorkspaceRow, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const title = String(input.title ?? workspace.name).trim().slice(0, 180);
  const log = await git(workspace, ["log", "--oneline", "--max-count", "20"]);
  const diff = await git(workspace, ["diff", "HEAD~1..HEAD", "--stat"]);
  const status = await git(workspace, ["status", "--short"]);
  const inspection = await inspectWorkspace(workspace);
  return { title, branchName: workspace.branchName, repositoryUrl: workspace.repositoryUrl, commits: log.stdout.trim().split(/\r?\n/).filter(Boolean), diffStat: diff.stdout.trim(), workingTreeClean: !status.stdout.trim(), inspectionSummary: inspection, preparedAt: new Date().toISOString(), externalPullRequestCreated: false, note: "Prepared evidence only; provider-authenticated PR creation is intentionally not performed by the sandbox." };
}

async function syncFactoryRevision(workspace: WorkspaceRow): Promise<Record<string, unknown>> {
  if (!workspace.factoryBuildId) throw new Error("Workspace is not attached to a factory build");
  const [build] = await db.select().from(factoryBuilds).where(and(eq(factoryBuilds.id, workspace.factoryBuildId), eq(factoryBuilds.userId, workspace.userId))).limit(1);
  if (!build) throw new Error("Factory build not found");
  const files = await collectFiles(workspace.rootPath);
  if (!files.length) throw new Error("Workspace has no files to synchronize");
  const inventory = await listWorkspacePaths(workspace.rootPath);
  const collected = new Set(files.map((file) => file.path));
  if (inventory.truncated || inventory.paths.length !== files.length || inventory.paths.some((filePath) => !collected.has(filePath))) {
    throw new Error("Workspace contains files outside the safe text/source synchronization limits; remove them or archive artifacts before creating a factory revision");
  }
  const parts = build.currentVersion.split(".").map((part) => Number(part));
  const version = `${parts[0] || 1}.${parts[1] || 0}.${(parts[2] || 0) + 1}`;
  const digest = treeDigest(files);
  await db.transaction(async (tx) => {
    for (const file of files) {
      await tx.insert(factorySourceFiles).values({ buildId: build.id, userId: workspace.userId, version, path: file.path, content: file.content, sha256: file.sha256, fileRole: /\.test\.(?:mjs|cjs|js|ts)$/.test(file.path) ? "test" : file.extension === ".md" ? "docs" : "source" });
    }
    await tx.update(factoryBuilds).set({ currentVersion: version, sourceDigest: digest, status: "revised", testStatus: "not_run", updatedAt: new Date() }).where(eq(factoryBuilds.id, build.id));
  });
  return { buildId: build.id, version, sourceDigest: digest, synchronizedFiles: files.length, synchronizedAt: new Date().toISOString() };
}

async function produceDocumentation(workspace: WorkspaceRow, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const inspection = await inspectWorkspace(workspace);
  const rel = "docs/ENGINEERING.md";
  const target = resolveWorkspaceFile(workspace, rel);
  const text = `# Engineering Notes\n\nGenerated by ASH engineering workspace ${workspace.workspaceKey}.\n\n## Architecture\n\n\`\`\`json\n${JSON.stringify((inspection.architecture as Record<string, unknown>).topLevel ?? {}, null, 2)}\n\`\`\`\n\n## Validation lifecycle\n\nUNDERSTAND → INSPECT → PLAN → BUILD → TEST → REVIEW → PREVIEW → DEPLOY → MONITOR → MAINTAIN → IMPROVE.\n\nGenerated at ${new Date().toISOString()}.\n`;
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, text, "utf8");
  return { path: rel, sha256: sha256(text), bytes: Buffer.byteLength(text), inspection, generatedAt: new Date().toISOString() };
}

async function executeInner(workspace: WorkspaceRow, operationKey: string, type: EngineeringOperationType, input: Record<string, unknown>, control: { signal?: AbortSignal } = {}): Promise<{ output: Record<string, unknown>; artifactType?: string; artifactName?: string; phase?: string }> {
  switch (type) {
    case "inspect_workspace": return { output: await inspectWorkspace(workspace), artifactType: "inspection_report", artifactName: "Workspace inspection", phase: "inspect" };
    case "analyze_dependencies": {
      const files = await collectFiles(workspace.rootPath);
      return { output: { ...dependencyReport(files), analyzedAt: new Date().toISOString() }, artifactType: "dependency_report", artifactName: "Dependency analysis", phase: "inspect" };
    }
    case "plan_implementation": {
      const inspection = await inspectWorkspace(workspace);
      return { output: implementationPlan(String(input.objective ?? workspace.name), inspection), artifactType: "implementation_plan", artifactName: "Implementation plan", phase: "plan" };
    }
    case "apply_changes": return { output: await applyChanges(workspace, input), phase: "build" };
    case "run_terminal": {
      const argv = validateTerminalCommand(workspace, String(input.command ?? ""));
      const sandboxedArgv = withNodePermissions(workspace, argv);
      const result = await runCommand(sandboxedArgv[0]!, sandboxedArgv.slice(1), { cwd: workspace.rootPath, timeoutMs: Number(input.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS), signal: control.signal });
      if (result.cancelled) throw new Error("Engineering operation cancelled by session control");
      return { output: { command: argv.join(" "), ...result, succeeded: result.exitCode === 0 && !result.timedOut }, artifactType: "terminal_receipt", artifactName: "Terminal execution receipt", phase: "build" };
    }
    case "install_dependencies": {
      const dependencies = Array.isArray(input.dependencies) ? input.dependencies.map(String) : [];
      if (!dependencies.length || dependencies.length > 10) throw new Error("install_dependencies requires 1-10 package specifiers");
      dependencies.forEach(validatePackageName);
      if (workspace.networkPolicy !== "package-registry" && workspace.networkPolicy !== "public-git") throw new Error("Workspace network policy does not allow package-registry access");
      const npmArgv = withNodePermissions(workspace, normalizePackageManagerArgv(["npm", "install", "--ignore-scripts", ...(input.dev === true ? ["--save-dev"] : []), ...dependencies]));
      const cacheDir = path.join(workspace.rootPath, ".sgg-engineering", "npm-cache");
      await mkdir(cacheDir, { recursive: true });
      const result = await runCommand(npmArgv[0]!, npmArgv.slice(1), { cwd: workspace.rootPath, timeoutMs: MAX_COMMAND_TIMEOUT_MS, env: { npm_config_cache: cacheDir, npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false" }, signal: control.signal });
      if (result.cancelled) throw new Error("Engineering operation cancelled by session control");
      return { output: { dependencies, ...result, installed: result.exitCode === 0 && !result.timedOut }, artifactType: "dependency_install_receipt", artifactName: "Dependency installation receipt", phase: "build" };
    }
    case "run_tests": return { output: await runTests(workspace, control), artifactType: "test_report", artifactName: "Engineering regression tests", phase: "test" };
    case "run_typecheck": return { output: await runPackageScript(workspace, "typecheck", control), artifactType: "typecheck_report", artifactName: "Static type verification", phase: "validate" };
    case "run_build": return { output: await runPackageScript(workspace, "build", control), artifactType: "build_report", artifactName: "Application build verification", phase: "build" };
    case "start_preview": return { output: await startPreview(workspace, operationKey, input), artifactType: "preview_receipt", artifactName: "Preview startup receipt", phase: "preview" };
    case "browser_test": return { output: await browserTest(workspace, input), artifactType: "browser_test_report", artifactName: "Browser validation", phase: "validate" };
    case "inspect_logs": {
      const operations = await recentOperations(workspace);
      const rows = operations.slice(0, 10).map((operation) => ({ operationKey: operation.operationKey, type: operation.operationType, status: operation.status, error: operation.error, output: operation.output }));
      const preview = latestPreviewOperation(operations);
      const running = preview ? runningPreviews.get((preview.output as Record<string, unknown>).previewKey as string) : null;
      return { output: { operations: rows, previewLogs: running?.logs ?? [], inspectedAt: new Date().toISOString() }, artifactType: "log_report", artifactName: "Engineering logs", phase: "debug" };
    }
    case "debug_failure": {
      const failed = (await recentOperations(workspace)).find((operation) => operation.status === "failed" || (operation.output as Record<string, unknown>).passed === false || (operation.output as Record<string, unknown>).succeeded === false);
      if (!failed) throw new Error("No recent failed operation was found to debug");
      return { output: { failedOperation: failed, hypothesis: "Inspect the captured stderr/stdout and the last changed files; reproduce with the smallest terminal or test command before editing.", debuggedAt: new Date().toISOString() }, artifactType: "debug_report", artifactName: "Failure debug report", phase: "debug" };
    }
    case "review_code": {
      const inspection = await inspectWorkspace(workspace);
      return { output: { inspection, review: { defects: inspection.defects, recommendation: Array.isArray(inspection.defects) && inspection.defects.length ? "Resolve high-severity findings before deployment" : "No high-confidence defect patterns detected" }, reviewedAt: new Date().toISOString() }, artifactType: "code_review", artifactName: "Code review", phase: "review" };
    }
    case "security_scan": {
      const files = await collectFiles(workspace.rootPath);
      const findings = defectScan(files).filter((finding) => ["high", "critical", "medium"].includes(String(finding.severity)));
      return { output: { findings, secretIsolation: "child environments are scrubbed and credential-like paths are denied", networkPolicy: workspace.networkPolicy, scannedAt: new Date().toISOString(), passed: !findings.some((finding) => finding.severity === "critical" || finding.severity === "high") }, artifactType: "security_scan", artifactName: "Security scan", phase: "validate" };
    }
    case "performance_review": {
      const files = await collectFiles(workspace.rootPath);
      const largeFiles = files.filter((file) => file.size > 100_000).map((file) => ({ path: file.path, size: file.size }));
      return { output: { largeFiles, fileCount: files.length, totalBytes: files.reduce((sum, file) => sum + file.size, 0), recommendations: largeFiles.length ? ["Review oversized static/source assets before deployment"] : ["No obvious oversized source assets detected"], reviewedAt: new Date().toISOString() }, artifactType: "performance_review", artifactName: "Performance review", phase: "review" };
    }
    case "git_branch": {
      const branch = String(input.branchName ?? "").trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,120}$/.test(branch) || branch.includes("..") || branch.endsWith("/")) throw new Error("Invalid branch name");
      const result = await git(workspace, ["checkout", "-B", branch]);
      if ((result.exitCode ?? 1) !== 0) throw new Error(`Git branch failed: ${result.stderr || result.stdout}`);
      await db.update(engineeringWorkspaces).set({ branchName: branch, updatedAt: new Date() }).where(eq(engineeringWorkspaces.id, workspace.id));
      workspace.branchName = branch;
      return { output: { branchName: branch, created: true }, artifactType: "git_branch_receipt", artifactName: "Git branch", phase: "build" };
    }
    case "git_commit": return { output: await gitCommit(workspace, input), artifactType: "git_commit_receipt", artifactName: "Git commit", phase: "validate" };
    case "prepare_pull_request": return { output: await preparePullRequest(workspace, input), artifactType: "pull_request_package", artifactName: "Pull request preparation", phase: "validate" };
    case "sync_factory_revision": return { output: await syncFactoryRevision(workspace), artifactType: "factory_revision_receipt", artifactName: "Factory revision synchronization", phase: "build" };
    case "prepare_deployment": {
      const tests = await runTests(workspace, control).catch((error) => {
        if (error instanceof Error && error.message.includes("cancelled")) throw error;
        return { passed: false, error: error instanceof Error ? error.message : "tests failed" };
      });
      return { output: { deployable: Boolean((tests as Record<string, unknown>).passed), tests, sandboxAdapters: ["local_process", "sandbox_host"], preparedAt: new Date().toISOString() }, artifactType: "deployment_preparation", artifactName: "Deployment preparation", phase: "deploy" };
    }
    case "produce_documentation": return { output: await produceDocumentation(workspace, input), artifactType: "documentation", artifactName: "Engineering documentation", phase: "maintain" };
    case "stop_preview": {
      const operations = await recentOperations(workspace);
      const preview = latestPreviewOperation(operations);
      if (!preview) return { output: { stopped: false, message: "No active preview" }, phase: "monitor" };
      const output = preview.output as Record<string, unknown>;
      const key = String(output.previewKey ?? "");
      const running = runningPreviews.get(key);
      running?.child.kill();
      runningPreviews.delete(key);
      await db.update(engineeringOperations).set({ output: { ...output, active: false, stoppedAt: new Date().toISOString() } }).where(eq(engineeringOperations.id, preview.id));
      return { output: { stopped: true, previewKey: key, stoppedAt: new Date().toISOString() }, artifactType: "preview_stop_receipt", artifactName: "Preview stop", phase: "monitor" };
    }
    default: throw new Error(`Unsupported engineering operation ${type}`);
  }
}

async function withWorkspaceLock<T>(workspaceId: number, work: () => Promise<T>): Promise<T> {
  const previous = workspaceLocks.get(workspaceId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const chained = previous.then(() => current);
  workspaceLocks.set(workspaceId, chained);
  await previous.catch(() => undefined);
  try { return await work(); } finally {
    release();
    if (workspaceLocks.get(workspaceId) === chained) workspaceLocks.delete(workspaceId);
  }
}

export async function executeEngineeringOperation(userId: number, workspaceId: number, operationType: EngineeringOperationType, input: Record<string, unknown> = {}, idempotencyKey?: string, control: { signal?: AbortSignal } = {}) {
  return withWorkspaceLock(workspaceId, async () => {
    const workspace = await getEngineeringWorkspace(userId, workspaceId);
    if (!workspace) return { error: "Workspace not found", status: 404 } as const;
    if (workspace.status !== "active") return { error: "Workspace is not active", status: 409 } as const;
    if (!ENGINEERING_OPERATION_TYPES.includes(operationType)) return { error: "Unsupported engineering operation", status: 400 } as const;
    const inputDigest = digestJson({ operationType, input });
    if (idempotencyKey) {
      const [existing] = await db.select().from(engineeringOperations).where(and(eq(engineeringOperations.workspaceId, workspace.id), eq(engineeringOperations.idempotencyKey, idempotencyKey))).limit(1);
      if (existing) {
        if (existing.inputDigest !== inputDigest) return { error: "Idempotency key was already used with different engineering input", status: 409 } as const;
        return { operation: existing, duplicate: true } as const;
      }
    }
    const operationKey = `engop-${randomUUID()}`;
    const [created] = await db.insert(engineeringOperations).values({ operationKey, workspaceId: workspace.id, userId, operationType, input, inputDigest, idempotencyKey: idempotencyKey ?? null, timeoutMs: Number(input.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS) }).returning();
    const started = Date.now();
    try {
      if (control.signal?.aborted) throw new Error("Engineering operation cancelled by session control");
      const result = await executeInner(workspace, operationKey, operationType, input, control);
      const outputDigest = digestJson(result.output);
      const [operation] = await db.update(engineeringOperations).set({ status: "succeeded", output: result.output, outputDigest, durationMs: Date.now() - started, completedAt: new Date() }).where(eq(engineeringOperations.id, created.id)).returning();
      if (result.artifactType) await writeEngineeringArtifact({ workspaceId: workspace.id, operationId: created.id, userId, artifactType: result.artifactType, name: result.artifactName ?? result.artifactType, content: result.output });
      if (result.phase) await db.update(engineeringWorkspaces).set({ lifecyclePhase: result.phase, lastActivityAt: new Date(), updatedAt: new Date() }).where(eq(engineeringWorkspaces.id, workspace.id));
      await writeEngineeringEvent({ workspaceId: workspace.id, operationId: created.id, userId, eventType: `${operationType}_completed`, summary: `${operationType} completed`, details: { outputDigest, durationMs: Date.now() - started } });
      return { operation } as const;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Engineering operation failed";
      const output = { error: message };
      const [operation] = await db.update(engineeringOperations).set({ status: "failed", output, error: message.slice(0, 2000), outputDigest: digestJson(output), durationMs: Date.now() - started, completedAt: new Date() }).where(eq(engineeringOperations.id, created.id)).returning();
      await writeEngineeringEvent({ workspaceId: workspace.id, operationId: created.id, userId, eventType: `${operationType}_failed`, severity: "error", summary: `${operationType} failed`, details: { error: message.slice(0, 1000) } });
      return { operation } as const;
    }
  });
}

export async function archiveEngineeringWorkspace(userId: number, workspaceId: number) {
  const workspace = await getEngineeringWorkspace(userId, workspaceId);
  if (!workspace) return null;
  for (const [key, processRow] of [...runningPreviews.entries()]) {
    if (key.startsWith(`${workspace.id}:`)) {
      processRow.child.kill();
      runningPreviews.delete(key);
    }
  }
  const [updated] = await db.update(engineeringWorkspaces).set({ status: "archived", updatedAt: new Date() }).where(eq(engineeringWorkspaces.id, workspace.id)).returning();
  await writeEngineeringEvent({ workspaceId: workspace.id, userId, eventType: "workspace_archived", summary: `Engineering workspace ${workspace.name} archived` });
  return { workspace: updated };
}
