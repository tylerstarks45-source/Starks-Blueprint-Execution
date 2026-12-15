#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";

const VERSION = "0.3.0";
const DEFAULT_STORE = path.join(os.homedir(), ".starks-control-agent.json");
const KEYCHAIN_SERVICE = "starks-control-agent";
const POLL_MS = 3000;

function usage() {
  console.log(`Starks scoped desktop control agent ${VERSION}

Pair once:
  node agent.mjs pair --api-base https://your-app.example --device-id dev-... --code dcp_... --name "My desktop" [--store path]

Run:
  node agent.mjs run [--store path] [--api-base https://your-app.example]

Options:
  --once       Run one heartbeat/poll cycle and exit (useful for smoke tests)
  --poll-ms N  Poll interval in milliseconds (default 3000)

Diagnostic:
  node agent.mjs secure-storage-self-test

Security boundary: this reference agent executes only system_info, open_url,
and show_notification. open_url accepts https URLs and loopback http only.
It does not implement shell commands, file access, credential access, screen
capture, mouse control, or keyboard control.
`);
}

function args() {
  const out = { _: [] };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (!item.startsWith("--")) out._.push(item);
    else {
      const key = item.slice(2);
      if (argv[i + 1] && !argv[i + 1].startsWith("--")) out[key] = argv[++i];
      else out[key] = true;
    }
  }
  return out;
}

function required(value, name) {
  if (!value || typeof value !== "string") throw new Error(`Missing required ${name}`);
  return value;
}

function normalizeApiBase(value) {
  const url = new URL(required(value, "--api-base"));
  if (!["https:", "http:"].includes(url.protocol)) throw new Error("api base must be http or https");
  const hostname = url.hostname.toLowerCase();
  const localHost = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname);
  if (url.protocol === "http:" && !localHost) throw new Error("remote api base must use https; plaintext http is allowed only for localhost development");
  return url.origin;
}

function loopbackHostname(hostname) {
  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(String(hostname).toLowerCase());
}

function normalizeOpenUrl(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) throw new Error("open_url requires a URL up to 2048 characters");
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("open_url requires a valid URL");
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("open_url permits only credential-free http/https URLs");
  }
  if (url.protocol === "http:" && !loopbackHostname(url.hostname)) {
    throw new Error("open_url permits plaintext http only for loopback URLs; use https for remote URLs");
  }
  const normalized = url.toString();
  if (normalized.length > 2048) throw new Error("open_url requires a URL up to 2048 characters after normalization");
  return normalized;
}

function normalizeSystemInfoSections(value) {
  const sections = Array.isArray(value) ? value.map((row) => String(row)) : ["os", "runtime", "agent"];
  const invalid = sections.filter((section) => !["os", "runtime", "agent"].includes(section));
  if (invalid.length) throw new Error(`Unsupported system_info section: ${invalid[0]}`);
  return sections.length ? [...new Set(sections)] : ["os", "runtime", "agent"];
}

function normalizeNotificationPayload(payload) {
  const title = typeof payload.title === "string" ? payload.title.trim() : "";
  const body = typeof payload.body === "string" ? payload.body.trim() : "";
  if (!title || title.length > 120) throw new Error("show_notification requires a title between 1 and 120 characters");
  if (!body || body.length > 500) throw new Error("show_notification requires a body between 1 and 500 characters");
  return { title, body };
}

function storePath(cli) {
  const configured = path.resolve(String(cli.store || DEFAULT_STORE));
  try {
    return fs.realpathSync(configured);
  } catch {
    return configured;
  }
}

function readStore(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeStore(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const directory = path.dirname(file);
  const temporary = path.join(directory, `.${path.basename(file)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    try { fs.chmodSync(temporary, 0o600); } catch { /* best effort on non-POSIX filesystems */ }
    fs.renameSync(temporary, file);
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }); } catch { /* best effort cleanup */ }
    throw error;
  }
}

async function api(apiBase, pathName, { token, body } = {}) {
  const response = await fetch(`${apiBase}/api${pathName}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text.slice(0, 300) }; }
  if (!response.ok) {
    const error = new Error(data.error || `HTTP ${response.status}`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function spawnChecked(command, argv, timeoutMs = 10000, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { stdio: ["ignore", "pipe", "pipe"], shell: false, env: { ...process.env, ...extraEnv } });
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${command} timed out`));
    }, timeoutMs);
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `${command} exited with ${code}`));
    });
  });
}

function spawnCapture(command, argv, { timeoutMs = 10000, extraEnv = {}, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { stdio: ["pipe", "pipe", "pipe"], shell: false, env: { ...process.env, ...extraEnv } });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${command} timed out`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout = `${stdout}${chunk}`.slice(-16000); });
    child.stderr.on("data", (chunk) => { stderr = `${stderr}${chunk}`.slice(-8000); });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trimEnd());
      else reject(new Error(stderr.trim() || `${command} exited with ${code}`));
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

function spawnLaunchAccepted(command, argv, startupMs = 1500) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { stdio: ["ignore", "ignore", "pipe"], shell: false, detached: true });
    let stderr = "";
    let settled = false;
    const detach = () => {
      if (typeof child.stderr.unref === "function") child.stderr.unref();
      child.unref();
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      detach();
      resolve();
    }, startupMs);
    const succeed = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      detach();
      resolve();
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };
    child.stderr.on("data", (chunk) => {
      if (!settled) stderr = `${stderr}${chunk}`.slice(-4000);
    });
    child.once("error", fail);
    child.once("exit", (code) => {
      if (code === 0) succeed();
      else fail(new Error(stderr.trim() || `${command} exited with ${code}`));
    });
  });
}

function windowsProtectScript() {
  return [
    "try { Add-Type -AssemblyName System.Security | Out-Null } catch {}",
    "$plain=[Console]::In.ReadToEnd()",
    "if ([string]::IsNullOrEmpty($plain)) { exit 2 }",
    "$bytes=[System.Text.Encoding]::UTF8.GetBytes($plain)",
    "$protectedBytes=[System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[Console]::Out.Write([Convert]::ToBase64String($protectedBytes))",
  ].join("; ");
}

function windowsRevealScript() {
  return [
    "try { Add-Type -AssemblyName System.Security | Out-Null } catch {}",
    "$protectedBytes=[Convert]::FromBase64String($env:STARKS_CONTROL_PROTECTED)",
    "$bytes=[System.Security.Cryptography.ProtectedData]::Unprotect($protectedBytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($bytes))",
  ].join("; ");
}

function securityQuote(value) {
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

async function verifyProtectedToken(record, secret) {
  try {
    const recovered = await revealToken(record);
    if (recovered !== secret) throw new Error("protected credential round-trip verification failed");
  } catch (error) {
    await deleteProtectedToken(record).catch(() => "");
    throw error;
  }
}

async function protectToken(secret, account) {
  if (process.platform === "win32") {
    try {
      const tokenProtected = await spawnCapture("powershell", ["-NoProfile", "-NonInteractive", "-Command", windowsProtectScript()], {
        input: secret,
      });
      if (tokenProtected) {
        const record = { tokenStorage: "windows-dpapi", tokenProtected };
        await verifyProtectedToken(record, secret);
        return record;
      }
    } catch { /* fall through to explicit file-permission fallback */ }
  } else if (process.platform === "darwin") {
    try {
      if (/[\r\n\0]/.test(secret)) throw new Error("macOS Keychain batch storage does not support newline or NUL secrets");
      const keychainAccount = account;
      const command = `add-generic-password -U -s ${securityQuote(KEYCHAIN_SERVICE)} -a ${securityQuote(keychainAccount)} -w ${securityQuote(secret)}\n`;
      await spawnCapture("security", ["-q", "-i"], { input: command });
      const record = { tokenStorage: "macos-keychain", keychainAccount };
      await verifyProtectedToken(record, secret);
      return record;
    } catch { /* fall through to explicit file-permission fallback */ }
  } else if (process.platform === "linux") {
    try {
      const keychainAccount = account;
      await spawnCapture("secret-tool", ["store", "--label", "Starks Control Agent", "service", KEYCHAIN_SERVICE, "account", keychainAccount], { input: secret });
      const record = { tokenStorage: "linux-secret-service", keychainAccount };
      await verifyProtectedToken(record, secret);
      return record;
    } catch { /* fall through to explicit file-permission fallback */ }
  }
  return { tokenStorage: "file-permissions-fallback", token: secret };
}

async function revealToken(config) {
  if (config.token) return String(config.token);
  if (config.tokenStorage === "windows-dpapi" && config.tokenProtected) {
    return spawnCapture("powershell", ["-NoProfile", "-NonInteractive", "-Command", windowsRevealScript()], {
      extraEnv: { STARKS_CONTROL_PROTECTED: String(config.tokenProtected) },
    });
  }
  if (config.tokenStorage === "macos-keychain" && config.keychainAccount) {
    return spawnCapture("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", String(config.keychainAccount), "-w"]);
  }
  if (config.tokenStorage === "linux-secret-service" && config.keychainAccount) {
    return spawnCapture("secret-tool", ["lookup", "service", KEYCHAIN_SERVICE, "account", String(config.keychainAccount)]);
  }
  throw new Error("No usable control-agent credential is stored");
}

async function deleteProtectedToken(config) {
  if (config.tokenStorage === "macos-keychain" && config.keychainAccount) {
    await spawnCapture("security", ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", String(config.keychainAccount)]).catch(() => "");
  } else if (config.tokenStorage === "linux-secret-service" && config.keychainAccount) {
    await spawnCapture("secret-tool", ["clear", "service", KEYCHAIN_SERVICE, "account", String(config.keychainAccount)]).catch(() => "");
  }
}

async function migrateLegacyToken(file, config) {
  if (!config.token || config.tokenStorage) return config;
  const account = String(config.agentId || config.deviceId || "legacy-agent");
  const protectedRecord = await protectToken(String(config.token), account);
  if (protectedRecord.tokenStorage === "file-permissions-fallback") return { ...config, tokenStorage: "file-permissions-fallback" };
  const next = { ...config, ...protectedRecord };
  delete next.token;
  try {
    writeStore(file, next);
  } catch (error) {
    await deleteProtectedToken(protectedRecord);
    throw error;
  }
  console.log(`Control-agent credential migrated to ${protectedRecord.tokenStorage}`);
  return next;
}

async function secureStorageSelfTest() {
  const account = `self-test-${process.pid}-${Date.now()}`;
  const canary = randomBytes(24).toString("hex");
  const protectedRecord = await protectToken(canary, account);
  try {
    const recovered = await revealToken({ ...protectedRecord, agentId: account });
    if (recovered !== canary) throw new Error("secure-storage self-test recovered a different value");
    console.log(JSON.stringify({ status: "passed", tokenStorage: protectedRecord.tokenStorage }));
  } finally {
    await deleteProtectedToken(protectedRecord);
  }
}

async function openUrl(url) {
  if (process.platform === "win32") {
    await spawnChecked("rundll32", ["url.dll,FileProtocolHandler", url]);
  } else if (process.platform === "darwin") {
    await spawnChecked("open", [url]);
  } else {
    await spawnLaunchAccepted("xdg-open", [url]);
    return { opened: true, verification: "xdg-open accepted the URL launch; browser visibility is not independently verified" };
  }
  return { opened: true };
}

async function showNotification(payload) {
  const title = String(payload.title || "Starks");
  const body = String(payload.body || "");
  if (process.platform === "linux") {
    await spawnChecked("notify-send", [title, body]);
  } else if (process.platform === "darwin") {
    const script = `display notification ${JSON.stringify(body)} with title ${JSON.stringify(title)}`;
    await spawnChecked("osascript", ["-e", script]);
  } else if (process.platform === "win32") {
    const script = [
      "Add-Type -AssemblyName System.Windows.Forms",
      "Add-Type -AssemblyName System.Drawing",
      "$n = New-Object System.Windows.Forms.NotifyIcon",
      "$n.Icon = [System.Drawing.SystemIcons]::Information",
      "$n.Visible = $true",
      "$n.ShowBalloonTip(3000, $env:STARKS_NOTIFY_TITLE, $env:STARKS_NOTIFY_BODY, [System.Windows.Forms.ToolTipIcon]::Info)",
      "Start-Sleep -Seconds 2",
      "$n.Dispose()",
    ].join("; ");
    await spawnChecked("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], 12000, {
      STARKS_NOTIFY_TITLE: title,
      STARKS_NOTIFY_BODY: body,
    });
  } else {
    throw new Error(`notifications are unsupported on ${process.platform}`);
  }
  return { notified: true };
}

async function executeJob(job) {
  const payload = job.payload || {};
  if (job.actionType === "system_info") {
    const sections = normalizeSystemInfoSections(payload.sections);
    const result = {};
    if (sections.includes("os")) {
      result.os = {
        platform: process.platform,
        type: os.type(),
        release: os.release(),
        arch: os.arch(),
        hostname: os.hostname(),
        uptimeSeconds: Math.floor(os.uptime()),
      };
    }
    if (sections.includes("runtime")) {
      result.runtime = { node: process.version, pid: process.pid, execPath: process.execPath };
    }
    if (sections.includes("agent")) {
      result.agent = { name: "starks-control-agent", version: VERSION, boundary: "system_info/open_url/show_notification only" };
    }
    return result;
  }
  if (job.actionType === "open_url") return openUrl(normalizeOpenUrl(payload.url));
  if (job.actionType === "show_notification") return showNotification(normalizeNotificationPayload(payload));
  throw new Error(`Unsupported action ${job.actionType}`);
}

async function pair(cli) {
  const apiBase = normalizeApiBase(cli["api-base"] || process.env.STARKS_CONTROL_API_BASE);
  const pairingCode = cli.code || process.env.STARKS_CONTROL_PAIRING_CODE;
  const deviceId = cli["device-id"] || process.env.STARKS_CONTROL_DEVICE_ID;
  const response = await api(apiBase, "/devices/control/agent/pair", {
    body: {
      code: required(pairingCode, "--code or STARKS_CONTROL_PAIRING_CODE"),
      deviceId: required(deviceId, "--device-id or STARKS_CONTROL_DEVICE_ID"),
      name: String(cli.name || os.hostname() || "Desktop"),
      metadata: {
        agentVersion: VERSION,
        platform: process.platform,
        arch: os.arch(),
        node: process.version,
      },
    },
  });
  const agent = response.agent;
  if (!agent?.token) throw new Error("Pairing response did not include an agent token");
  const file = storePath(cli);
  const protectedRecord = await protectToken(String(agent.token), String(agent.agentId));
  try {
    writeStore(file, {
      apiBase,
      deviceId: agent.deviceId || deviceId,
      agentId: agent.agentId,
      ...protectedRecord,
      pairedAt: new Date().toISOString(),
    });
  } catch (error) {
    await deleteProtectedToken(protectedRecord);
    throw error;
  }
  const storageNote = protectedRecord.tokenStorage === "file-permissions-fallback"
    ? "using user-only file permissions because no OS credential store was available"
    : `using ${protectedRecord.tokenStorage}`;
  console.log(`Paired control agent ${agent.agentId}. Credentials stored in ${file} ${storageNote}`);
}

async function complete(apiBase, token, job, status, result, error) {
  await api(apiBase, `/devices/control/agent/jobs/${encodeURIComponent(job.jobId)}/result`, {
    token,
    body: { status, ...(result ? { result } : {}), ...(error ? { error: String(error).slice(0, 900) } : {}) },
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function reportCompletion(config, job, status, result, error) {
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await complete(config.apiBase, config.token, job, status, result, error);
      return { ok: true };
    } catch (completionError) {
      lastError = completionError;
      const httpStatus = Number(completionError?.status || 0);
      if (httpStatus >= 400 && httpStatus < 500 && ![408, 429].includes(httpStatus)) break;
      if (attempt === 0) await sleep(500);
    }
  }
  return { ok: false, error: lastError };
}

async function cancellationState(config) {
  return api(config.apiBase, "/devices/control/agent/heartbeat", { token: config.token, body: {} });
}

function isJobCancellationRequested(state, jobId) {
  return Boolean(state?.halted) || (Array.isArray(state?.cancellations) && state.cancellations.includes(jobId));
}

async function reportCancelled(config, job, reason) {
  const report = await reportCompletion(config, job, "cancelled", null, reason);
  if (!report.ok) {
    console.error(`Cancellation report for job ${job.jobId} was uncertain: ${report.error?.message || report.error}`);
    return { job: job.jobId, status: "report_uncertain" };
  }
  console.log(`Cancelled ${job.actionType} job ${job.jobId}: ${reason}`);
  return { job: job.jobId, status: "cancelled" };
}

async function cycle(config, once = false) {
  const response = await api(config.apiBase, "/devices/control/agent/poll", { token: config.token });
  if (response.halted) {
    if (!once) console.log("Desktop control is emergency-stopped; polling continues without executing jobs");
    return { halted: true };
  }
  const job = response.job;
  if (!job) return { job: null };
  if (isJobCancellationRequested(response, job.jobId)) {
    return reportCancelled(config, job, "Cancellation was already requested before execution");
  }
  let beforeExecution;
  try {
    beforeExecution = await cancellationState(config);
  } catch (controlError) {
    const status = Number(controlError?.status || 0);
    const outcome = [401, 403].includes(status) ? "authorization_revoked" : "control_state_unknown";
    console.error(`Skipping ${job.actionType} job ${job.jobId}: control state could not be confirmed before execution (${controlError?.message || controlError})`);
    return { job: job.jobId, status: outcome };
  }
  if (isJobCancellationRequested(beforeExecution, job.jobId)) {
    return reportCancelled(config, job, beforeExecution?.halted ? "Emergency stop before execution" : "Cancellation requested before execution");
  }

  let result;
  try {
    result = await executeJob(job);
  } catch (executionError) {
    const report = await reportCompletion(config, job, "failed", null, executionError?.message || executionError);
    if (!report.ok) {
      console.error(`Failed ${job.actionType} job ${job.jobId}, and the failure report was uncertain: ${report.error?.message || report.error}`);
      return { job: job.jobId, status: "report_uncertain" };
    }
    console.error(`Failed ${job.actionType} job ${job.jobId}: ${executionError?.message || executionError}`);
    return { job: job.jobId, status: "failed" };
  }

  const afterExecution = await cancellationState(config).catch(() => null);
  if (isJobCancellationRequested(afterExecution, job.jobId)) {
    return reportCancelled(config, job, afterExecution?.halted
      ? "Emergency stop arrived while the action was being attempted; the local side effect may already have occurred"
      : "Cancellation arrived while the action was being attempted; the local side effect may already have occurred");
  }

  const report = await reportCompletion(config, job, "succeeded", result);
  if (!report.ok) {
    console.error(`Executed ${job.actionType} job ${job.jobId}, but the success report was uncertain: ${report.error?.message || report.error}`);
    return { job: job.jobId, status: "report_uncertain" };
  }
  console.log(`Completed ${job.actionType} job ${job.jobId}`);
  return { job: job.jobId, status: "succeeded" };
}

async function run(cli) {
  const file = storePath(cli);
  const stored = readStore(file);
  const migrated = await migrateLegacyToken(file, stored);
  const token = await revealToken(migrated);
  const config = {
    ...migrated,
    token,
    apiBase: normalizeApiBase(cli["api-base"] || migrated.apiBase),
  };
  if (migrated.tokenStorage === "file-permissions-fallback") {
    console.error("Warning: no OS credential store was available; the agent token is protected only by user-only file permissions");
  }
  const pollMs = Math.max(1000, Number(cli["poll-ms"] || POLL_MS));
  if (cli.once) {
    const result = await cycle(config, true);
    console.log(JSON.stringify(result));
    return;
  }
  console.log(`Starks scoped desktop control agent ${VERSION} running for ${config.agentId}`);
  console.log("Allowed actions only: system_info, open_url, show_notification. Ctrl+C stops the agent.");
  let stopped = false;
  process.on("SIGINT", () => { stopped = true; });
  process.on("SIGTERM", () => { stopped = true; });
  while (!stopped) {
    try {
      await cycle(config);
    } catch (error) {
      console.error(`Control agent cycle failed: ${error?.message || error}`);
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

const cli = args();
try {
  const command = cli._[0];
  if (!command || cli.help) usage();
  else if (command === "pair") await pair(cli);
  else if (command === "run") await run(cli);
  else if (command === "secure-storage-self-test") await secureStorageSelfTest();
  else {
    usage();
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error?.message || error);
  process.exitCode = 1;
}
