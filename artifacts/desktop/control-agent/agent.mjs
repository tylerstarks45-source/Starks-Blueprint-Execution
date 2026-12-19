#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";

const VERSION = "0.3.1";
const DEFAULT_STORE = path.join(os.homedir(), ".starks-control-agent.json");
const KEYCHAIN_SERVICE = "starks-control-agent";
const POLL_MS = 3000;
const BASE_SUPPORTED_ACTIONS = ["system_info", "open_url", "show_notification"];
const FILE_SUPPORTED_ACTIONS = ["browse_files", "read_file", "create_file", "edit_file", "move_file", "file_download"];
const SCREEN_SUPPORTED_ACTIONS = ["observe_screen", "capture_screenshot"];
const URL_SUPPORTED_ACTIONS = ["open_browser", "open_website", "open_search_engine", "create_browser_tab"];
const SEARCH_ENGINE_URLS = {
  duckduckgo: "https://duckduckgo.com/?q=",
  google: "https://www.google.com/search?q=",
  bing: "https://www.bing.com/search?q=",
  brave: "https://search.brave.com/search?q=",
};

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

Security boundary: this reference agent reports exactly the actions it supports.
It implements system_info, URL opening, notifications, scoped file operations,
and best-effort screen capture where the OS provides it. URL actions accept
https URLs and loopback http only. It does not implement shell commands,
credential access, browser DOM control, mouse control, keyboard control, or
persistence as an operating-system service.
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
  const valid = ["os", "runtime", "agent", "capabilities", "permissions"];
  const invalid = sections.filter((section) => !valid.includes(section));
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

function normalizeFsPath(value, field = "path") {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw || raw.length > 1024 || raw.includes("\0")) throw new Error(`${field} must be an absolute path up to 1024 characters`);
  if (!path.isAbsolute(raw)) throw new Error(`${field} must be an absolute path`);
  return path.resolve(raw);
}

function textValue(value, field, max, required = false) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) {
    if (required) throw new Error(`${field} is required`);
    return undefined;
  }
  if (raw.length > max) throw new Error(`${field} must be at most ${max} characters`);
  return raw;
}

function boundedInteger(value, field, min, max, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new Error(`${field} must be an integer between ${min} and ${max}`);
  return number;
}

function supportedFileActions() {
  return [...FILE_SUPPORTED_ACTIONS];
}

function executableExists(command) {
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const directory of String(process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = path.join(directory, `${command}${extension}`);
      try {
        fs.accessSync(candidate, process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
        return true;
      } catch { /* try the next PATH entry */ }
    }
  }
  return false;
}

function supportedScreenActions() {
  if (process.platform === "win32") return executableExists("powershell") ? [...SCREEN_SUPPORTED_ACTIONS] : [];
  if (process.platform === "darwin") return executableExists("screencapture") ? [...SCREEN_SUPPORTED_ACTIONS] : [];
  if (process.platform === "linux") {
    return ["import", "gnome-screenshot", "scrot"].some(executableExists) ? [...SCREEN_SUPPORTED_ACTIONS] : [];
  }
  return [];
}

function supportedActions() {
  return [...new Set([...BASE_SUPPORTED_ACTIONS, ...URL_SUPPORTED_ACTIONS, ...supportedFileActions(), ...supportedScreenActions()])];
}

function unsupportedActions() {
  const all = [
    "system_info", "open_url", "show_notification",
    "observe_screen", "capture_screenshot", "interpret_screen", "start_screen_recording", "stop_screen_recording",
    "open_browser", "open_website", "open_search_engine", "create_browser_tab", "switch_browser_tab", "navigate_page",
    "read_page", "inspect_page_structure", "identify_interface_elements", "scroll_page", "click_element", "type_text",
    "complete_form", "select_option", "upload_file_browser", "download_file_browser", "operate_external_account",
    "test_website", "review_errors", "browser_workflow",
    "mouse_move", "mouse_click", "mouse_double_click", "mouse_drag", "mouse_scroll", "keyboard_type", "keyboard_shortcut",
    "launch_application", "switch_application", "manage_window", "browse_files", "read_file", "create_file", "edit_file",
    "move_file", "organize_files", "transfer_file", "file_download", "file_upload", "execute_terminal", "install_software",
    "test_application", "debug_software", "run_background_task", "schedule_task", "desktop_workflow", "protected_credential_entry",
  ];
  const supported = new Set(supportedActions());
  return all.filter((action) => !supported.has(action));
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

async function browseFiles(payload) {
  const target = normalizeFsPath(payload.path);
  const rows = fs.readdirSync(target, { withFileTypes: true });
  const entries = rows.slice(0, 200).map((entry) => ({
    name: entry.name,
    type: entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other",
  }));
  return { path: target, entries, totalEntries: rows.length, truncated: rows.length > entries.length };
}

async function readFile(payload) {
  const target = normalizeFsPath(payload.path);
  const maxBytes = boundedInteger(payload.maxBytes, "maxBytes", 1, 1000000, 64000);
  const stat = fs.statSync(target);
  if (!stat.isFile()) throw new Error("read_file target must be a file");
  const handle = fs.openSync(target, "r");
  try {
    const buffer = Buffer.alloc(Math.min(maxBytes, stat.size));
    const bytesRead = fs.readSync(handle, buffer, 0, buffer.length, 0);
    const slice = buffer.subarray(0, bytesRead);
    const binary = slice.includes(0);
    return {
      path: target,
      sizeBytes: stat.size,
      bytesRead,
      truncated: stat.size > bytesRead,
      encoding: binary ? "base64" : "utf8",
      content: binary ? slice.toString("base64") : slice.toString("utf8"),
    };
  } finally {
    fs.closeSync(handle);
  }
}

async function createFile(payload) {
  const target = normalizeFsPath(payload.path);
  const content = typeof payload.content === "string" ? payload.content : "";
  if (content.length > 100000) throw new Error("create_file content must be at most 100000 characters");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, { encoding: "utf8", flag: payload.overwrite === true ? "w" : "wx" });
  return { path: target, bytes: Buffer.byteLength(content), overwritten: payload.overwrite === true };
}

async function editFile(payload) {
  const target = normalizeFsPath(payload.path);
  if (!fs.existsSync(target)) throw new Error("edit_file target does not exist");
  if (typeof payload.content === "string") {
    if (payload.content.length > 100000) throw new Error("edit_file content must be at most 100000 characters");
    fs.writeFileSync(target, payload.content, { encoding: "utf8" });
    return { path: target, bytes: Buffer.byteLength(payload.content), edited: true, mode: "replace_content" };
  }
  if (typeof payload.patch !== "string") throw new Error("edit_file requires content or replacement patch text");
  if (payload.patch.length > 100000) throw new Error("edit_file patch must be at most 100000 characters");
  let patch;
  try { patch = JSON.parse(payload.patch); } catch { throw new Error("edit_file patch must be JSON with find, replacement, and optional replaceAll"); }
  const find = typeof patch?.find === "string" ? patch.find : "";
  const replacement = typeof patch?.replacement === "string" ? patch.replacement : undefined;
  if (!find || replacement === undefined) throw new Error("edit_file patch requires non-empty find and replacement strings");
  const stat = fs.statSync(target);
  if (stat.size > 200000) throw new Error("edit_file supports files up to 200000 bytes in the reference agent");
  const current = fs.readFileSync(target, "utf8");
  if (!current.includes(find)) throw new Error("edit_file patch find text was not present");
  const next = patch.replaceAll === true ? current.split(find).join(replacement) : current.replace(find, replacement);
  if (next.length > 100000) throw new Error("edit_file result must be at most 100000 characters");
  fs.writeFileSync(target, next, { encoding: "utf8" });
  return { path: target, bytes: Buffer.byteLength(next), edited: true, mode: patch.replaceAll === true ? "replace_all" : "replace_first" };
}

async function moveFile(payload) {
  const source = normalizeFsPath(payload.sourcePath, "sourcePath");
  const destination = normalizeFsPath(payload.destinationPath, "destinationPath");
  if (fs.existsSync(destination)) throw new Error("move_file destination already exists");
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.renameSync(source, destination);
  return { sourcePath: source, destinationPath: destination, moved: true };
}

async function downloadFile(payload) {
  const url = normalizeOpenUrl(payload.url);
  if (!payload.destinationPath) throw new Error("file_download requires destinationPath so the backend can enforce folder scope");
  const destination = normalizeFsPath(payload.destinationPath, "destinationPath");
  if (fs.existsSync(destination)) throw new Error("file_download destination already exists");
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30000) });
  if (response.status >= 300 && response.status < 400) {
    throw new Error("file_download does not follow redirects; provide the final authorized HTTPS URL");
  }
  if (!response.ok) throw new Error(`download failed with HTTP ${response.status}`);
  const chunks = [];
  let totalBytes = 0;
  const reader = response.body?.getReader();
  if (!reader) throw new Error("download response did not include a readable body");
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > 25_000_000) {
      await reader.cancel().catch(() => undefined);
      throw new Error("download exceeds the 25 MB reference-agent limit");
    }
    chunks.push(Buffer.from(value));
  }
  const buffer = Buffer.concat(chunks);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, buffer, { flag: "wx" });
    fs.renameSync(temporary, destination);
  } finally {
    try { fs.rmSync(temporary, { force: true }); } catch { /* best effort cleanup */ }
  }
  return { url, destinationPath: destination, bytes: buffer.length, downloaded: true };
}

function windowsScreenshotScript() {
  return [
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -AssemblyName System.Drawing",
    "$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen",
    "$bitmap = New-Object System.Drawing.Bitmap -ArgumentList $bounds.Width,$bounds.Height",
    "$graphics = [System.Drawing.Graphics]::FromImage($bitmap)",
    "try { $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bitmap.Size); $bitmap.Save($env:STARKS_SCREENSHOT_PATH, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $graphics.Dispose(); $bitmap.Dispose() }",
    "[Console]::Out.Write(\"$($bounds.Width)x$($bounds.Height)\")",
  ].join("; ");
}

async function captureScreenshot() {
  const file = path.join(os.tmpdir(), `starks-screenshot-${process.pid}-${Date.now()}-${randomBytes(8).toString("hex")}.png`);
  let geometry = null;
  try {
    if (process.platform === "win32") {
      geometry = await spawnCapture("powershell", ["-NoProfile", "-NonInteractive", "-Command", windowsScreenshotScript()], {
        timeoutMs: 15000,
        extraEnv: { STARKS_SCREENSHOT_PATH: file },
      });
    } else if (process.platform === "darwin") {
      await spawnChecked("screencapture", ["-x", file], 15000);
    } else if (process.platform === "linux") {
      try {
        await spawnChecked("import", ["-window", "root", file], 15000);
      } catch (firstError) {
        try {
          await spawnChecked("gnome-screenshot", ["-f", file], 15000);
        } catch {
          try {
            await spawnChecked("scrot", [file], 15000);
          } catch {
            throw firstError;
          }
        }
      }
    } else {
      throw new Error(`screen capture is unsupported on ${process.platform}`);
    }
    const buffer = fs.readFileSync(file);
    if (!buffer.length) throw new Error("screen capture produced an empty image");
    if (buffer.length > 750000) throw new Error("screen capture exceeds the 750 KB reference-agent evidence limit");
    return {
      captured: true,
      platform: process.platform,
      mimeType: "image/png",
      bytes: buffer.length,
      ...(geometry && /^\d+x\d+$/.test(geometry) ? { geometry } : {}),
      screenshotBase64: buffer.toString("base64"),
    };
  } finally {
    try { fs.rmSync(file, { force: true }); } catch { /* best effort cleanup */ }
  }
}

function searchUrl(payload) {
  const engine = textValue(payload.engine, "engine", 40) || "duckduckgo";
  const base = SEARCH_ENGINE_URLS[engine];
  if (!base) throw new Error(`Unsupported search engine ${engine}`);
  const query = typeof payload.query === "string" ? payload.query : "";
  return normalizeOpenUrl(`${base}${encodeURIComponent(query)}`);
}

function browserActionUrl(actionType, payload) {
  if (actionType === "open_url" || actionType === "open_website") return normalizeOpenUrl(payload.url);
  if (actionType === "create_browser_tab") return payload.url ? normalizeOpenUrl(payload.url) : "https://duckduckgo.com/";
  if (actionType === "open_browser") return "https://duckduckgo.com/";
  if (actionType === "open_search_engine") return searchUrl(payload);
  throw new Error(`Unsupported browser action ${actionType}`);
}

function capabilitySnapshot() {
  const actions = supportedActions();
  return {
    supportedActions: actions,
    unsupportedActions: unsupportedActions(),
    fileOperations: true,
    screenCapture: actions.includes("capture_screenshot"),
    urlOpening: true,
    browserDomControl: false,
    mouseControl: false,
    keyboardControl: false,
    terminalCommands: false,
    credentialAccess: false,
    hiddenPersistence: false,
    userVisibleConsentRequired: true,
  };
}

async function reportCapabilities(config) {
  const capabilities = capabilitySnapshot();
  await api(config.apiBase, "/devices/control/agent/capabilities", {
    token: config.token,
    body: {
      osType: process.platform,
      osVersion: os.release(),
      deviceType: "desktop",
      agentVersion: VERSION,
      capabilities,
      supportedActions: capabilities.supportedActions,
      unsupportedActions: capabilities.unsupportedActions,
      health: { status: "ok", referenceAgent: true },
    },
  });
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
      result.agent = {
        name: "starks-control-agent",
        version: VERSION,
        boundary: "visible consent-based reference agent with scoped file, URL, notification, and best-effort screenshot actions",
      };
    }
    if (sections.includes("capabilities")) {
      result.capabilities = capabilitySnapshot();
    }
    if (sections.includes("permissions")) {
      result.permissions = {
        screen: supportedActions().includes("capture_screenshot") ? "implemented_os_best_effort" : "not_implemented",
        mouse: "not_implemented",
        keyboard: "not_implemented",
        files: "implemented_scoped_by_backend_policy",
        terminal: "not_implemented",
        browserDomControl: "not_implemented",
        credentialAccess: "never_implemented_in_reference_agent",
      };
    }
    return result;
  }
  if (URL_SUPPORTED_ACTIONS.concat("open_url").includes(job.actionType)) {
    return openUrl(browserActionUrl(job.actionType, payload));
  }
  if (job.actionType === "show_notification") return showNotification(normalizeNotificationPayload(payload));
  if (job.actionType === "browse_files") return browseFiles(payload);
  if (job.actionType === "read_file") return readFile(payload);
  if (job.actionType === "create_file") return createFile(payload);
  if (job.actionType === "edit_file") return editFile(payload);
  if (job.actionType === "move_file") return moveFile(payload);
  if (job.actionType === "file_download") return downloadFile(payload);
  if (job.actionType === "capture_screenshot") return captureScreenshot();
  if (job.actionType === "observe_screen") return { ...(await captureScreenshot()), observed: true };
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
  await reportCapabilities(config);
  const pollMs = Math.max(1000, Number(cli["poll-ms"] || POLL_MS));
  if (cli.once) {
    const result = await cycle(config, true);
    console.log(JSON.stringify(result));
    return;
  }
  console.log(`Starks scoped desktop control agent ${VERSION} running for ${config.agentId}`);
  console.log(`Allowed actions only: ${supportedActions().join(", ")}. Ctrl+C stops the agent.`);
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
