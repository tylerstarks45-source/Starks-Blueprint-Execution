import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserContext, Page } from "playwright";
import { and, eq } from "drizzle-orm";
import { db, userCredentialsTable } from "@workspace/db";
import { decrypt } from "../crypto";
import { fillSecretValueInCurrentPage, secretHostAllowed, secretSite } from "../browser/agent";
import { assertPublicNavigation, createBrowserContext, getPageData } from "../browser/crawler";

export const BROWSER_INTELLIGENCE_CONTRACT_VERSION = "browser-intelligence/v1";
export const BROWSER_WORKFLOW_ACTIONS = [
  "open_website",
  "open_search_engine",
  "create_tab",
  "switch_tab",
  "navigate_page",
  "read_page",
  "inspect_page_structure",
  "capture_screenshot",
  "identify_elements",
  "scroll",
  "click",
  "type_text",
  "select_option",
  "complete_form",
  "sign_in_with_saved_credentials",
  "upload_file",
  "download_file",
  "test_website",
  "review_errors",
  "wait",
] as const;

export type BrowserWorkflowActionType = (typeof BROWSER_WORKFLOW_ACTIONS)[number];

interface WorkflowStep {
  type: BrowserWorkflowActionType;
  [key: string]: unknown;
}

interface StepEvidence {
  stepIndex: number;
  type: string;
  loop: {
    observe: unknown;
    understand: unknown;
    plan: unknown;
    authorize: unknown;
    act: unknown;
    verify: unknown;
    continue: unknown;
  };
  recoveredFromInterfaceChange?: boolean;
  durationMs: number;
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asString(value: unknown, name: string, max = 1000, required = false): string | undefined {
  if (value === undefined || value === null || value === "") {
    if (required) throw new Error(`${name} is required`);
    return undefined;
  }
  if (typeof value !== "string") throw new Error(`${name} must be a string`);
  const normalized = value.trim();
  if (!normalized || normalized.length > max) throw new Error(`${name} must be between 1 and ${max} characters`);
  return normalized;
}

function sensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (["credentialreference", "secretreference", "credentialid", "secretid"].includes(normalized)) return false;
  return ["password", "secret", "token", "apikey", "privatekey", "credential", "sessioncookie", "bearertoken"].includes(normalized);
}

function sensitiveTarget(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return ["password", "secret", "token", "apikey", "privatekey", "credential", "sessioncookie", "bearertoken"].some((term) => normalized.includes(term));
}

function rejectCredentialMaterial(value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach(rejectCredentialMaterial);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (sensitiveKey(key)) throw new Error("Browser workflows must not carry raw credentials; use the authorized account/session flow instead");
    rejectCredentialMaterial(item);
  }
}

function normalizeSteps(value: unknown): WorkflowStep[] {
  if (!Array.isArray(value) || !value.length || value.length > 20) throw new Error("steps must contain 1-20 entries");
  return value.map((raw, index) => {
    const step = objectValue(raw);
    const type = asString(step.type, `steps[${index}].type`, 100, true) as BrowserWorkflowActionType;
    if (!(BROWSER_WORKFLOW_ACTIONS as readonly string[]).includes(type)) throw new Error(`Unsupported browser workflow action ${type}`);
    rejectCredentialMaterial(step);
    return { ...step, type };
  });
}

function uploadRoot(): string {
  const root = process.env.ASH_BROWSER_FILE_ROOT || path.join(os.tmpdir(), "ash-browser-intelligence-files");
  mkdirSync(root, { recursive: true });
  return path.resolve(root);
}

function safeWorkflowFile(raw: unknown, field = "path"): string {
  const file = asString(raw, field, 1024, true)!;
  const root = uploadRoot();
  const resolved = path.resolve(file);
  if (!resolved.startsWith(root + path.sep) && resolved !== root) throw new Error(`${field} must be inside the authorized browser workflow file root`);
  return resolved;
}

async function activePage(context: BrowserContext, page: Page): Promise<Page> {
  try {
    page.url();
    return page;
  } catch {
    const pages = context.pages();
    if (!pages.length) throw new Error("No browser tab remains open");
    return pages[pages.length - 1]!;
  }
}

async function pageSummary(page: Page): Promise<Record<string, unknown>> {
  const bodyHtml = await page.locator("body").evaluate(new Function("element", "return element.innerHTML") as (element: unknown) => string).catch(() => "");
  return {
    url: page.url(),
    title: await page.title().catch(() => ""),
    domSha256: createHash("sha256").update(String(bodyHtml)).digest("hex"),
  };
}

async function expectVerification(page: Page, step: WorkflowStep): Promise<unknown> {
  const expectText = asString(step.expectText, "expectText", 1000);
  const expectUrl = asString(step.expectUrl, "expectUrl", 2048);
  if (expectText) {
    const body = await page.locator("body").innerText({ timeout: 3000 }).catch(() => "");
    if (!body.includes(expectText)) throw new Error(`Verification failed: expected page text ${JSON.stringify(expectText)}`);
  }
  if (expectUrl) {
    if (!page.url().startsWith(expectUrl)) throw new Error(`Verification failed: expected URL prefix ${expectUrl}`);
  }
  return { expectText: expectText ?? null, expectUrl: expectUrl ?? null, final: await pageSummary(page), verified: true };
}

async function verifyClickResult(before: Record<string, unknown>, page: Page, targetDescription: string, step: WorkflowStep): Promise<unknown> {
  await page.waitForLoadState("domcontentloaded", { timeout: 3000 }).catch(() => undefined);
  await page.waitForTimeout(250);
  const explicit = await expectVerification(page, step).catch((error) => ({ explicitFailure: error instanceof Error ? error.message : String(error) }));
  if (!("explicitFailure" in objectValue(explicit))) return { method: "explicit_expectation", ...objectValue(explicit) };
  if (asString(step.expectText, "expectText") || asString(step.expectUrl, "expectUrl")) throw new Error(String(objectValue(explicit).explicitFailure));
  const after = await pageSummary(page);
  if (after.url !== before.url || after.title !== before.title) return { method: "navigation_or_title_change", before, after, verified: true };
  if (after.domSha256 !== before.domSha256) return { method: "dom_mutation", before, after, verified: true };
  const active = await page.evaluate(new Function(`
    const el = document.activeElement;
    return el ? { tag: el.tagName.toLowerCase(), text: (el.innerText || el.getAttribute("aria-label") || "").slice(0, 200) } : null;
  `) as () => { tag: string; text: string } | null).catch(() => null);
  throw new Error(`Click verification failed for ${targetDescription}: no navigation, DOM mutation or explicit expectation was observed${active ? `; focused element ${active.tag} was not sufficient verification` : ""}`);
}

function hostAllowed(host: string, allowedHost: string): boolean {
  const normalizedHost = host.toLowerCase().replace(/\.$/, "");
  const normalizedAllowed = allowedHost.toLowerCase().replace(/\.$/, "");
  return normalizedHost === normalizedAllowed || normalizedHost.endsWith(`.${normalizedAllowed}`);
}

async function protectedCredentialValue(userId: number, credentialKey: string, host: string, businessId?: number): Promise<string> {
  const [row] = await db.select({ encryptedValue: userCredentialsTable.encryptedValue, status: userCredentialsTable.status, metadata: userCredentialsTable.metadata }).from(userCredentialsTable).where(and(eq(userCredentialsTable.userId, userId), eq(userCredentialsTable.credentialKey, credentialKey))).limit(1);
  if (!row) throw new Error("Saved credential reference was not found for this user");
  if (["invalid", "expired", "needs_reconnect"].includes(row.status)) throw new Error(`Saved credential reference is ${row.status}; user reauthentication is required`);
  let metadata: Record<string, unknown> = {};
  try { metadata = row.metadata ? JSON.parse(row.metadata) as Record<string, unknown> : {}; } catch { metadata = {}; }
  if (metadata.ashBrowserAuthorized !== true) throw new Error("Saved credential reference is not explicitly authorized for ASH browser account operation");
  const browserHosts = Array.isArray(metadata.browserHosts) ? metadata.browserHosts.map((row) => String(row)).filter(Boolean) : [];
  if (browserHosts.length && !browserHosts.some((allowed) => hostAllowed(host, allowed))) throw new Error("Saved credential reference is not authorized for this account host");
  const businessIds = Array.isArray(metadata.businessIds) ? metadata.businessIds.map((row) => Number(row)).filter((row) => Number.isInteger(row) && row > 0) : [];
  if (businessIds.length && (!businessId || !businessIds.includes(businessId))) throw new Error("Saved credential reference is not authorized for this business scope");
  try {
    const value = decrypt(row.encryptedValue);
    if (!value || value.length > 2000) throw new Error("invalid length");
    return value;
  } catch {
    throw new Error("Saved credential reference could not be decrypted");
  }
}

function searchUrl(engine: string, query: string, baseUrl?: string): string {
  const encoded = encodeURIComponent(query);
  if (engine === "custom") {
    if (!baseUrl) throw new Error("custom search engine requires baseUrl");
    const url = new URL(baseUrl);
    url.searchParams.set("q", query);
    return url.toString();
  }
  if (engine === "google") return `https://www.google.com/search?q=${encoded}`;
  if (engine === "bing") return `https://www.bing.com/search?q=${encoded}`;
  if (engine === "brave") return `https://search.brave.com/search?q=${encoded}`;
  return `https://duckduckgo.com/?q=${encoded}`;
}

async function performStep(context: BrowserContext, initialPage: Page, step: WorkflowStep, errors: string[], userId: number, credentialSite: string, businessId?: number): Promise<{ page: Page; act: unknown; verify: unknown; recovered: boolean }> {
  let page = await activePage(context, initialPage);
  let recovered = false;
  const act: Record<string, unknown> = {};
  switch (step.type) {
    case "open_website":
    case "navigate_page": {
      const url = asString(step.url, "url", 2048, true)!;
      assertPublicNavigation(url);
      const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
      act.url = url;
      act.statusCode = response?.status() ?? 0;
      break;
    }
    case "open_search_engine": {
      const engine = asString(step.engine, "engine", 40) ?? "duckduckgo";
      if (!["duckduckgo", "google", "bing", "brave", "custom"].includes(engine)) throw new Error("Unsupported search engine");
      const query = asString(step.query, "query", 500, true)!;
      const url = searchUrl(engine, query, asString(step.baseUrl, "baseUrl", 2048));
      assertPublicNavigation(url);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
      act.engine = engine;
      act.query = query;
      act.url = url;
      break;
    }
    case "create_tab": {
      page = await context.newPage();
      const url = asString(step.url, "url", 2048);
      if (url) {
        assertPublicNavigation(url);
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
      }
      act.tabIndex = context.pages().indexOf(page);
      break;
    }
    case "switch_tab": {
      const index = Number(step.index);
      if (!Number.isInteger(index) || index < 0 || index >= context.pages().length) throw new Error("switch_tab index does not reference an open tab");
      page = context.pages()[index]!;
      await page.bringToFront();
      act.tabIndex = index;
      break;
    }
    case "read_page":
    case "inspect_page_structure": {
      const data = await getPageData(page, page.url());
      act.page = { finalUrl: data.finalUrl, title: data.title, textLength: data.text.length, links: data.links.length, forms: data.forms.length, inputs: data.inputs.length };
      if (step.type === "inspect_page_structure") act.structure = { links: data.links.slice(0, 10), forms: data.forms.slice(0, 5), inputs: data.inputs.slice(0, 20) };
      break;
    }
    case "capture_screenshot": {
      const shot = await page.screenshot({ type: "jpeg", quality: 55 });
      act.screenshotSha256 = createHash("sha256").update(shot).digest("hex");
      act.bytes = shot.length;
      act.note = "Screenshot bytes are hashed in workflow evidence rather than exposed in API results";
      break;
    }
    case "identify_elements": {
      const selector = asString(step.selector, "selector", 500) ?? "a,button,input,select,textarea";
      const elements = await page.locator(selector).evaluateAll(new Function("rows", `
        return rows.slice(0, 50).map(function(row, index) {
          return { index: index, tag: row.tagName.toLowerCase(), text: (row.innerText || row.getAttribute("aria-label") || "").slice(0, 200), id: row.id || null, name: row.getAttribute("name") };
        });
      `) as (rows: unknown[]) => Array<Record<string, unknown>>);
      act.selector = selector;
      act.count = elements.length;
      act.elements = elements.slice(0, 10);
      break;
    }
    case "scroll": {
      const before = await page.evaluate(new Function("return {x: window.scrollX, y: window.scrollY}") as () => { x: number; y: number });
      const direction = asString(step.direction, "direction", 10) ?? "down";
      if (!["up", "down", "left", "right"].includes(direction)) throw new Error("direction must be up, down, left or right");
      const pixels = Number(step.pixels ?? 500);
      if (!Number.isFinite(pixels) || pixels < 1 || pixels > 10000) throw new Error("pixels must be between 1 and 10000");
      const dx = direction === "left" ? -pixels : direction === "right" ? pixels : 0;
      const dy = direction === "up" ? -pixels : direction === "down" ? pixels : 0;
      await page.evaluate(new Function("coords", "window.scrollBy(coords.dx, coords.dy)") as (coords: { dx: number; dy: number }) => void, { dx, dy });
      await page.waitForTimeout(200);
      const after = await page.evaluate(new Function("return {x: window.scrollX, y: window.scrollY}") as () => { x: number; y: number });
      act.before = before;
      act.after = after;
      if (before.x === after.x && before.y === after.y) {
        const extent = await page.evaluate(new Function("return {x: document.documentElement.scrollWidth - window.innerWidth, y: document.documentElement.scrollHeight - window.innerHeight}") as () => { x: number; y: number });
        const relevantExtent = direction === "left" || direction === "right" ? extent.x : extent.y;
        if (relevantExtent > 0) throw new Error("Scroll verification failed: scroll position did not change");
        act.verificationNote = "Page is not large enough to scroll in the requested direction";
      }
      break;
    }
    case "click": {
      const fallbackSelectors = Array.isArray(step.fallbackSelectors) ? step.fallbackSelectors.slice(0, 10).map((row, index) => asString(row, `fallbackSelectors[${index}]`, 500, true)!) : [];
      const candidates = [asString(step.selector, "selector", 500), ...fallbackSelectors].filter((row): row is string => Boolean(row));
      const text = asString(step.text, "text", 500);
      if (!candidates.length && !text) throw new Error("click requires selector, fallbackSelectors or text");
      const before = await pageSummary(page);
      let clicked = false;
      let lastError: unknown = null;
      if (text) {
        try {
          await page.getByText(text, { exact: false }).first().click({ timeout: 5000 });
          clicked = true;
          act.target = { text };
        } catch (error) { lastError = error; }
      }
      for (const selector of candidates) {
        if (clicked) break;
        try {
          await page.locator(selector).first().click({ timeout: 5000 });
          clicked = true;
          act.target = { selector };
        } catch (error) { lastError = error; }
      }
      if (!clicked) throw new Error(`click target was not actionable: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
      recovered = candidates.length > 1 && objectValue(act.target).selector !== candidates[0];
      page = await activePage(context, page);
      const verify = await verifyClickResult(before, page, JSON.stringify(act.target), step);
      return { page, act, verify, recovered };
    }
    case "type_text": {
      const selector = asString(step.selector, "selector", 500, true)!;
      if (sensitiveTarget(selector)) throw new Error("Sensitive credential fields are not accepted in deterministic browser workflows; use the authorized account/session flow");
      const value = asString(step.value, "value", 2000, true)!;
      await page.locator(selector).first().fill(value, { timeout: 5000 });
      const actual = await page.locator(selector).first().inputValue();
      if (actual !== value) throw new Error("Typing verification failed: input value does not match");
      act.selector = selector;
      act.characters = value.length;
      return { page, act, verify: { inputValueMatched: true, characters: value.length }, recovered };
    }
    case "select_option": {
      const selector = asString(step.selector, "selector", 500, true)!;
      const option = asString(step.option, "option", 500) ?? asString(step.value, "value", 500, true)!;
      await page.locator(selector).first().selectOption({ label: option }).catch(async () => page.locator(selector).first().selectOption({ value: option }));
      const selected = await page.locator(selector).first().evaluate(new Function("el", "const option = el.selectedOptions && el.selectedOptions[0]; return { value: el.value, label: option ? option.label : '', text: option ? option.text : '' }") as (el: unknown) => { value: string; label: string; text: string });
      if (![selected.value, selected.label, selected.text].includes(option)) throw new Error(`Select verification failed: selected value ${selected.value} does not match ${option}`);
      act.selector = selector;
      act.option = option;
      return { page, act, verify: { selectedValue: selected.value, selectedLabel: selected.label, verified: true }, recovered };
    }
    case "complete_form": {
      const fields = objectValue(step.fields);
      const entries = Object.entries(fields);
      if (!entries.length || entries.length > 40) throw new Error("complete_form fields must contain 1-40 entries");
      for (const [selector, raw] of entries) {
        if (sensitiveTarget(selector)) throw new Error("complete_form field names must not contain credentials");
        if (typeof raw !== "string" || raw.length > 2000) throw new Error("complete_form field values must be strings up to 2000 characters");
        const value = raw;
        await page.locator(selector).first().fill(value, { timeout: 5000 });
        const actual = await page.locator(selector).first().inputValue().catch(() => value);
        if (actual !== value) throw new Error(`Form verification failed for ${selector}`);
      }
      const submitSelector = asString(step.submitSelector, "submitSelector", 500);
      if (submitSelector) {
        const beforeSubmit = await pageSummary(page);
        await page.locator(submitSelector).first().click({ timeout: 5000 });
        const verify = await verifyClickResult(beforeSubmit, page, submitSelector, step);
        act.fields = entries.map(([selector]) => selector);
        act.submitted = true;
        return { page, act, verify, recovered };
      }
      act.fields = entries.map(([selector]) => selector);
      act.submitted = false;
      break;
    }
    case "sign_in_with_saved_credentials": {
      const usernameCredentialKey = asString(step.usernameCredentialKey, "usernameCredentialKey", 200, true)!;
      const passwordCredentialKey = asString(step.passwordCredentialKey, "passwordCredentialKey", 200, true)!;
      const usernameSelector = asString(step.usernameSelector, "usernameSelector", 500, true)!;
      const passwordSelector = asString(step.passwordSelector, "passwordSelector", 500, true)!;
      const submitSelector = asString(step.submitSelector, "submitSelector", 500);
      const currentUrl = new URL(page.url());
      const host = currentUrl.hostname;
      const isolatedTestHost = host.endsWith(".test") || host === "localhost" || host === "127.0.0.1";
      if (currentUrl.protocol !== "https:" && !isolatedTestHost) throw new Error("Protected account sign-in requires HTTPS outside isolated test environments");
      if (!secretHostAllowed(host, credentialSite)) throw new Error(`Refused to use saved login details outside the authorized account domain ${credentialSite}`);
      const username = await protectedCredentialValue(userId, usernameCredentialKey, host, businessId);
      const password = await protectedCredentialValue(userId, passwordCredentialKey, host, businessId);
      const usernameFill = await fillSecretValueInCurrentPage(page.locator(usernameSelector).first(), username, credentialSite);
      if (!usernameFill.ok) throw new Error("Protected username entry was refused because the active host changed or was unsupported");
      const passwordFill = await fillSecretValueInCurrentPage(page.locator(passwordSelector).first(), password, credentialSite);
      if (!passwordFill.ok) throw new Error("Protected password entry was refused because the active host changed or was unsupported");
      const beforeSubmit = await pageSummary(page);
      if (submitSelector) await page.locator(submitSelector).first().click({ timeout: 5000 });
      else await page.locator(passwordSelector).first().press("Enter", { timeout: 5000 });
      page = await activePage(context, page);
      const verify = await verifyClickResult(beforeSubmit, page, "protected account sign-in", step);
      act.usernameSelector = usernameSelector;
      act.passwordSelector = passwordSelector;
      act.submitSelector = submitSelector ?? "Enter";
      act.protectedCredentialReference = true;
      act.credentialMaterialExposed = false;
      return { page, act, verify, recovered };
    }
    case "upload_file": {
      const selector = asString(step.selector, "selector", 500, true)!;
      const file = safeWorkflowFile(step.path);
      await page.locator(selector).first().setInputFiles(file, { timeout: 5000 });
      const count = await page.locator(selector).first().evaluate(new Function("el", "return el.files ? el.files.length : 0") as (el: unknown) => number);
      if (count < 1) throw new Error("Upload verification failed: file input has no file");
      act.selector = selector;
      act.fileRootScoped = true;
      return { page, act, verify: { fileAttached: true }, recovered };
    }
    case "download_file": {
      const selector = asString(step.selector, "selector", 500, true)!;
      const destination = safeWorkflowFile(step.destinationPath ?? path.join(uploadRoot(), `download-${randomUUID()}`), "destinationPath");
      const downloadPromise = page.waitForEvent("download", { timeout: 8000 });
      await page.locator(selector).first().click({ timeout: 5000 });
      const download = await downloadPromise;
      await download.saveAs(destination);
      act.selector = selector;
      act.destinationPath = destination;
      act.fileRootScoped = true;
      return { page, act, verify: { downloadSaved: true, suggestedFilename: download.suggestedFilename() }, recovered };
    }
    case "test_website": {
      const titleContains = asString(step.titleContains, "titleContains", 500);
      const title = await page.title();
      if (titleContains && !title.includes(titleContains)) throw new Error(`Website test failed: title ${JSON.stringify(title)} does not contain ${JSON.stringify(titleContains)}`);
      act.title = title;
      act.consoleOrPageErrors = errors.length;
      break;
    }
    case "review_errors": {
      act.errors = errors.slice(-20);
      return { page, act, verify: { errorsReviewed: true, count: errors.length }, recovered };
    }
    case "wait": {
      const rawMs = Number(step.ms ?? 1000);
      if (!Number.isFinite(rawMs)) throw new Error("wait ms must be a finite number");
      const ms = Math.min(Math.max(rawMs, 1), 10000);
      await page.waitForTimeout(ms);
      act.ms = ms;
      break;
    }
    default:
      throw new Error(`Unsupported browser workflow action ${step.type}`);
  }
  page = await activePage(context, page);
  return { page, act, verify: await expectVerification(page, step), recovered };
}

export function normalizeBrowserWorkflowSteps(value: unknown): WorkflowStep[] {
  return normalizeSteps(value);
}

export async function browserInterfaceSummary(page: Page): Promise<Record<string, unknown>> {
  return pageSummary(page);
}

export async function executeBrowserWorkflowStep(input: {
  context: BrowserContext;
  page: Page;
  step: WorkflowStep;
  errors: string[];
  userId: number;
  credentialSite: string;
  businessId?: number;
}): Promise<{ page: Page; act: unknown; verify: unknown; recovered: boolean }> {
  return performStep(input.context, input.page, input.step, input.errors, input.userId, input.credentialSite, input.businessId);
}

export async function runBrowserIntelligenceWorkflow(input: {
  userId: number;
  startUrl: string;
  businessId?: number;
  steps: unknown;
  maxDurationMs?: number;
}): Promise<Record<string, unknown>> {
  const startUrl = asString(input.startUrl, "startUrl", 2048, true)!;
  assertPublicNavigation(startUrl);
  const steps = normalizeSteps(input.steps);
  const workflowId = `biw-${randomUUID()}`;
  const started = Date.now();
  const maxDurationMs = Math.min(Math.max(input.maxDurationMs ?? 45_000, 1000), 60_000);
  const context = await createBrowserContext();
  const errors: string[] = [];
  const evidence: StepEvidence[] = [];
  let page: Page | null = null;
  try {
    page = await context.newPage();
    page.on("console", (message) => { if (["error", "warning"].includes(message.type())) errors.push(`${message.type()}: ${message.text()}`.slice(0, 500)); });
    page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`.slice(0, 500)));
    page.on("requestfailed", (request) => errors.push(`requestfailed: ${request.url()}`.slice(0, 500)));
    const initialResponse = await page.goto(startUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
    evidence.push({
      stepIndex: -1,
      type: "open_browser",
      durationMs: Date.now() - started,
      loop: {
        observe: { startUrl },
        understand: { browser: "controlled_chromium_compatible_browser", structuredDomFirst: true },
        plan: { steps: steps.length },
        authorize: { publicNavigationOnly: true, credentialBypass: false, captchaBypass: false },
        act: { opened: true, statusCode: initialResponse?.status() ?? 0 },
        verify: { initialPage: await pageSummary(page), statusCode: initialResponse?.status() ?? 0 },
        continue: { stepsRemaining: steps.length },
      },
    });
    for (const [index, step] of steps.entries()) {
      if (Date.now() - started > maxDurationMs) throw new Error("Browser workflow exceeded its maximum duration");
      const stepStarted = Date.now();
      const observe = { ...(await pageSummary(page)), stepIndex: index };
      const result = await performStep(context, page, step, errors, input.userId, secretSite(startUrl), input.businessId);
      page = result.page;
      evidence.push({
        stepIndex: index,
        type: step.type,
        recoveredFromInterfaceChange: result.recovered || undefined,
        durationMs: Date.now() - stepStarted,
        loop: {
          observe,
          understand: { structuredDomFirst: true, visualFallbackPermittedWhenAuthorized: true },
          plan: { action: step.type },
          authorize: { authorizedTestWorkflow: true, noProviderBypass: true, credentialsInWorkflow: false },
          act: result.act,
          verify: result.verify,
          continue: { completedStep: true, nextStep: index + 1 < steps.length ? steps[index + 1]!.type : null },
        },
      });
    }
    const finalPage = await pageSummary(page);
    return {
      workflowId,
      status: "completed",
      contractVersion: BROWSER_INTELLIGENCE_CONTRACT_VERSION,
      observationLoop: ["observe", "understand", "plan", "authorize", "act", "verify", "continue"],
      finalPage,
      evidence,
      errors: errors.slice(-30),
      durationMs: Date.now() - started,
      boundaries: { publicNavigationOnly: true, noCaptchaBypass: true, noMfaBypass: true, noProviderRestrictionBypass: true, credentialsNotAccepted: true },
    };
  } catch (error) {
    return {
      workflowId,
      status: "failed",
      contractVersion: BROWSER_INTELLIGENCE_CONTRACT_VERSION,
      error: error instanceof Error ? error.message : String(error),
      evidence,
      errors: errors.slice(-30),
      durationMs: Date.now() - started,
      boundaries: { publicNavigationOnly: true, noCaptchaBypass: true, noMfaBypass: true, noProviderRestrictionBypass: true, credentialsNotAccepted: true },
    };
  } finally {
    await context.close().catch(() => undefined);
  }
}

export function browserIntelligenceMetadata() {
  return {
    contractVersion: BROWSER_INTELLIGENCE_CONTRACT_VERSION,
    workflowActions: BROWSER_WORKFLOW_ACTIONS,
    observationLoop: ["observe", "understand", "plan", "authorize", "act", "verify", "continue"],
    structuredInteractionPreferred: true,
    visualInteractionFallback: "Screenshots and mouse/keyboard device jobs may be used when structured interfaces are unavailable and the user has authorized that device control level",
    accountOperationBoundary: "OAuth or official APIs are preferred; authorized browser sessions and vault-referenced protected sign-in may be used, but passwords, MFA, CAPTCHA, paywalls, provider restrictions and access controls are never bypassed",
    fileBoundary: "Browser upload/download workflows are confined to ASH_BROWSER_FILE_ROOT or an isolated temporary root",
    vaultAuthorizationContract: "Saved credentials require metadata.ashBrowserAuthorized=true and may be scoped with browserHosts and businessIds",
  };
}
