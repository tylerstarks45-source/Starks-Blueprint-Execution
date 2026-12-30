/**
 * Playwright browser agent — full Chromium, JS execution, screenshots.
 * Uses system Chromium via PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH env var.
 */
import { complete } from "../openrouter";
import { MODELS } from "../models";
import { getDomain } from "tldts";
import { assertPublicNavigation, createBrowserContext, getPageData, isPageClosedError } from "./crawler";
import type { BrowserContext, Locator, Page } from "playwright";

export type BrowserEventType =
  | "navigate"
  | "thinking"
  | "action"
  | "content"
  | "snapshot"
  | "done"
  | "error";

export interface BrowserEvent {
  type: BrowserEventType;
  url?: string;
  title?: string;
  description?: string;
  result?: string;
  message?: string;
  html?: string;
  screenshot?: string;
}

const MAX_STEPS = 20;

export interface BrowserAgentOptions {
  secrets?: Record<string, string>;
}

export function secretSite(platformUrl: string): string {
  const hostname = new URL(platformUrl).hostname.toLowerCase().replace(/\.$/, "");
  // Private/public-suffix rules keep separate shared-host tenants isolated:
  // user-one.github.io and user-two.github.io must not share saved logins.
  return getDomain(hostname, { allowPrivateDomains: true }) ?? hostname;
}

export function secretHostAllowed(host: string, site: string): boolean {
  const normalizedHost = host.toLowerCase().replace(/\.$/, "");
  const normalizedSite = site.toLowerCase().replace(/\.$/, "");
  if (!normalizedHost || !normalizedSite) return false;
  return normalizedHost === normalizedSite || normalizedHost.endsWith(`.${normalizedSite}`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function redactSecrets(text: string, secrets: Record<string, string>): string {
  const entries = Object.entries(secrets)
    .filter(([, secret]) => secret.length >= 3)
    .sort(([, a], [, b]) => b.length - a.length);
  if (!entries.length) return text;
  const placeholderBySecret = new Map<string, string>();
  for (const [placeholder, secret] of entries) {
    if (!placeholderBySecret.has(secret)) placeholderBySecret.set(secret, placeholder);
  }
  const pattern = new RegExp(entries.map(([, secret]) => escapeRegExp(secret)).join("|"), "g");
  return text.replace(pattern, (secret) => placeholderBySecret.get(secret) ?? secret);
}

export function fillSecretPlaceholders(
  value: string,
  secrets: Record<string, string>,
  host: string,
  site: string,
): { ok: true; value: string } | { ok: false } {
  const placeholders = Object.keys(secrets)
    .filter((placeholder) => placeholder.length > 0 && value.includes(placeholder))
    .sort((a, b) => b.length - a.length);
  if (!placeholders.length) return { ok: true, value };
  if (!secretHostAllowed(host, site)) return { ok: false };
  const secretsByPlaceholder = new Map(Object.entries(secrets));
  const pattern = new RegExp(placeholders.map(escapeRegExp).join("|"), "g");
  return {
    ok: true,
    value: value.replace(pattern, (placeholder) => secretsByPlaceholder.get(placeholder) ?? placeholder),
  };
}

function hasSecretPlaceholder(value: string, secrets: Record<string, string>): boolean {
  return Object.keys(secrets).some((placeholder) => placeholder.length > 0 && value.includes(placeholder));
}

type SecureFillResult =
  | { ok: true }
  | { ok: false; host?: string; reason?: string };

export async function fillSecretValueInCurrentPage(
  locator: Locator,
  value: string,
  site: string,
): Promise<SecureFillResult> {
  return locator.evaluate((element, args) => {
    const g = globalThis as unknown as {
      location?: { hostname?: string };
      Event?: new (type: string, init?: { bubbles?: boolean }) => unknown;
    };
    const normalize = (host: string) => host.toLowerCase().replace(/\.$/, "");
    const host = normalize(String(g.location?.hostname ?? ""));
    const expectedSite = normalize(args.site);
    const allowed = !!host && !!expectedSite && (host === expectedSite || host.endsWith(`.${expectedSite}`));
    if (!allowed) return { ok: false as const, host, reason: "host_changed" };

    const target = element as unknown as {
      value?: unknown;
      textContent?: unknown;
      isContentEditable?: boolean;
      focus?: () => void;
      dispatchEvent?: (event: unknown) => void;
    };
    const dispatch = (type: string) => {
      if (target.dispatchEvent && g.Event) target.dispatchEvent(new g.Event(type, { bubbles: true }));
    };

    if (typeof target.value === "string") {
      target.focus?.();
      const prototype = Object.getPrototypeOf(target) as object;
      const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
      if (descriptor?.set) descriptor.set.call(target, args.value);
      else target.value = args.value;
      dispatch("input");
      dispatch("change");
      return { ok: true as const };
    }
    if (target.isContentEditable) {
      target.focus?.();
      target.textContent = args.value;
      dispatch("input");
      return { ok: true as const };
    }
    return { ok: false as const, host, reason: "unsupported_element" };
  }, { value, site });
}

function extractBalancedJsonObjectAt(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaping = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index]!;
    if (inString) {
      if (escaping) escaping = false;
      else if (char === "\\") escaping = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
      if (depth < 0) return null;
    }
  }
  return null;
}

export function extractJsonObject(text: string): Record<string, unknown> | null {
  for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
    const candidate = extractBalancedJsonObjectAt(text, start);
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // Try the next opening brace; model output can contain prose or partial fragments.
    }
  }
  return null;
}

function redactEvent(event: BrowserEvent, secrets: Record<string, string>): BrowserEvent {
  const redacted = { ...event };
  for (const key of ["description", "result", "message", "title", "url", "html"] as const) {
    if (typeof redacted[key] === "string") redacted[key] = redactSecrets(redacted[key]!, secrets);
  }
  return redacted;
}

function sleep(ms: number) {
  return new Promise<void>(r => setTimeout(r, ms));
}

async function settleNavigation(context: BrowserContext, page: Page): Promise<Page> {
  try {
    await page.waitForLoadState("domcontentloaded", { timeout: 8000 });
  } catch { /* may have finished or page replaced */ }
  // Give JS-heavy SPAs (Gmail, Google, etc.) time to render their forms
  await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
  await sleep(2000);
  try {
    page.url();
    await page.title();
    return page;
  } catch {
    const pages = context.pages();
    if (pages.length === 0) return page;
    return pages[pages.length - 1];
  }
}

function formatPageForAI(page: {
  finalUrl: string;
  title: string;
  text: string;
  links: Array<{ text: string; url: string }>;
  forms: Array<{ action: string; method: string; fields: Array<{ name: string; type: string; placeholder?: string; value?: string; label?: string }> }>;
  inputs: Array<{ tag: string; type: string; name: string; id: string; placeholder: string; label: string; selector: string }>;
}): string {
  const linksText = page.links.slice(0, 20)
    .map((l, i) => `  ${i + 1}. "${l.text}" → ${l.url}`).join("\n");

  const formsText = page.forms
    .map((f, i) =>
      `  Form ${i}: action="${f.action}" method="${f.method}"\n` +
      f.fields.map(fld =>
        `    - name="${fld.name}" type="${fld.type}"` +
        (fld.label ? ` label="${fld.label}"` : "") +
        (fld.placeholder ? ` placeholder="${fld.placeholder}"` : "") +
        (fld.value ? ` current_value="${fld.value}"` : "")
      ).join("\n")
    ).join("\n");

  const inputsText = page.inputs.length > 0
    ? page.inputs.map(inp =>
        `  - selector="${inp.selector}" type="${inp.type}"` +
        (inp.label ? ` label="${inp.label}"` : "") +
        (inp.placeholder ? ` placeholder="${inp.placeholder}"` : "") +
        (inp.id ? ` id="${inp.id}"` : "") +
        (inp.name ? ` name="${inp.name}"` : "") +
        ((inp as typeof inp & { value?: string }).value ? ` CURRENT_VALUE="${(inp as typeof inp & { value?: string }).value}"` : "")
      ).join("\n")
    : "  (none detected — page may still be loading)";

  return `URL: ${page.finalUrl}
Title: ${page.title}

--- PAGE TEXT (first 5000 chars) ---
${page.text.slice(0, 5000)}

--- LINKS ON PAGE (top 20) ---
${linksText || "  (none found)"}

--- FORMS ON PAGE ---
${formsText || "  (none found)"}

--- ALL VISIBLE INPUTS (including outside <form> tags — values shown for revealed/text fields) ---
${inputsText}`;
}

function buildDecisionPrompt(pageInfo: string, task: string, steps: string[]): string {
  return `You are a web browsing AI agent with a REAL Chromium browser running. You can execute JavaScript, click any element, type text, scroll, and interact with any website including Gmail, Google, and other JS-heavy sites.

${pageInfo}

Previously completed steps:
${steps.length ? steps.map((s, i) => `  ${i + 1}. ${s}`).join("\n") : "  (none yet — just started)"}

USER TASK: ${task}

Decide the NEXT single action. Respond ONLY with valid JSON — no markdown, no explanation:

Navigate to URL:
{"action":"navigate","url":"<full URL>","reason":"<why>"}

Click element by CSS selector:
{"action":"click","selector":"<CSS selector>","reason":"<why>"}

Click by visible text:
{"action":"click_text","text":"<exact visible button/link text>","reason":"<why>"}

Type into a field (clears first) — use selector from "ALL VISIBLE INPUTS" above:
{"action":"type","selector":"<CSS selector or input name>","value":"<text>","reason":"<why>"}

Type into field by label text:
{"action":"type_label","label":"<label text>","value":"<text>","reason":"<why>"}

Press a keyboard key:
{"action":"key","key":"<Enter|Tab|Escape>","reason":"<why>"}

Wait for an element to appear (use when page is still loading):
{"action":"wait_for_selector","selector":"<CSS selector>","timeout":5000,"reason":"<why>"}

Scroll the page:
{"action":"scroll","direction":"down","pixels":500,"reason":"<why>"}

Wait for something to load:
{"action":"wait","ms":2000,"reason":"<why>"}

Read the current VALUE of an element (use for API key inputs that are already revealed/visible):
{"action":"get_value","selector":"<CSS selector>","reason":"<why>"}

Task is FULLY complete (only use when goal is 100% achieved — NOT just navigated):
{"action":"done","result":"<detailed summary of what was accomplished>"}

CRITICAL RULES:
- For API key / credential extraction: ALWAYS use get_value on any visible input/textarea that likely contains the key BEFORE calling "done". This reads the actual value. Include the value in your done result.
- If you see a "Copy", "Show key", "Reveal" button near a masked field, click it first, then use get_value.
- NEVER use "done" just because you navigated to a page — only use "done" when the FULL task goal is achieved (e.g., actually logged in, form submitted, data found)
- For Google/Gmail login: email field selector is input[type="email"] or #identifierId; after typing email press Enter or click "Next"; then password field is input[type="password"] or #password; press Enter or click "Sign in"
- If "ALL VISIBLE INPUTS" shows 0 inputs but the page title suggests a form exists, use wait_for_selector to wait for the input before typing
- After typing credentials, always press Enter or click the Next/Sign In button — do not stop at just entering the email
- Be specific with selectors — prefer id (#identifierId), name, or type attributes
- If an action fails, try an alternative selector or approach — do not give up`;
}

async function executeAction(
  context: BrowserContext,
  page: Page,
  decision: {
    action: string;
    url?: string;
    selector?: string;
    text?: string;
    label?: string;
    value?: string;
    key?: string;
    direction?: string;
    pixels?: number;
    ms?: number;
    timeout?: number;
    reason?: string;
    result?: string;
  },
  secrets?: Record<string, string>,
  site?: string,
): Promise<{ ok: boolean; description: string; error?: string; page: Page }> {
  try {
    switch (decision.action) {
      case "navigate": {
        assertPublicNavigation(decision.url ?? "");
        await page.goto(decision.url!, { waitUntil: "domcontentloaded", timeout: 25000 });
        const activePage = await settleNavigation(context, page);
        return { ok: true, description: `Navigated to ${decision.url}`, page: activePage };
      }

      case "click": {
        const sel = decision.selector!;
        try {
          await page.waitForSelector(sel, { timeout: 8000, state: "visible" });
        } catch (waitErr) {
          if (isPageClosedError(waitErr)) {
            const activePage = await settleNavigation(context, page);
            return { ok: true, description: `Page navigated while waiting for ${sel}`, page: activePage };
          }
        }
        try { await page.click(sel, { timeout: 5000 }); } catch { /* page may navigate */ }
        const activePage = await settleNavigation(context, page);
        return { ok: true, description: `Clicked: ${sel}`, page: activePage };
      }

      case "click_text": {
        const txt = decision.text!;
        const locator = page.getByText(txt, { exact: false }).first();
        try {
          await locator.waitFor({ timeout: 8000 });
          await locator.click({ timeout: 5000 });
        } catch (err) {
          if (!isPageClosedError(err)) {
            const activePage = await settleNavigation(context, page);
            return { ok: false, description: `Could not click "${txt}"`, error: err instanceof Error ? err.message : String(err), page: activePage };
          }
        }
        const activePage = await settleNavigation(context, page);
        return { ok: true, description: `Clicked text: "${txt}"`, page: activePage };
      }

      case "type": {
        const sel = decision.selector!;
        const modelValue = decision.value ?? "";
        const useSecrets = !!secrets && hasSecretPlaceholder(modelValue, secrets);
        let value = modelValue;
        if (secrets && useSecrets) {
          const host = new URL(page.url()).hostname;
          const filled = fillSecretPlaceholders(modelValue, secrets, host, site ?? "");
          if (!filled.ok) return { ok: false, description: `Refused to enter saved login details on ${host}`, page };
          value = filled.value;
        }
        try {
          await page.waitForSelector(sel, { timeout: 8000, state: "visible" });
          if (useSecrets && secrets) {
            const secure = await fillSecretValueInCurrentPage(page.locator(sel).first(), value, site ?? "");
            if (!secure.ok) {
              const host = secure.host ?? new URL(page.url()).hostname;
              return { ok: false, description: `Refused to enter saved login details on ${host}`, error: secure.reason, page };
            }
          } else {
            await page.fill(sel, value);
          }
        } catch (err) {
          if (isPageClosedError(err)) {
            const activePage = await settleNavigation(context, page);
            return { ok: false, description: `Page closed while typing into ${sel}`, page: activePage };
          }
          return { ok: false, description: `Could not type into ${sel}`, error: err instanceof Error ? err.message : String(err), page };
        }
        await sleep(400);
        return { ok: true, description: `Typed ${modelValue.length} characters into ${sel}`, page };
      }

      case "type_label": {
        const label = decision.label!;
        const modelValue = decision.value ?? "";
        const useSecrets = !!secrets && hasSecretPlaceholder(modelValue, secrets);
        let value = modelValue;
        if (secrets && useSecrets) {
          const host = new URL(page.url()).hostname;
          const filled = fillSecretPlaceholders(modelValue, secrets, host, site ?? "");
          if (!filled.ok) return { ok: false, description: `Refused to enter saved login details on ${host}`, page };
          value = filled.value;
        }
        const labelEl = page.getByLabel(label, { exact: false }).first();
        try {
          await labelEl.waitFor({ timeout: 8000 });
          if (useSecrets && secrets) {
            const secure = await fillSecretValueInCurrentPage(labelEl, value, site ?? "");
            if (!secure.ok) {
              const host = secure.host ?? new URL(page.url()).hostname;
              return { ok: false, description: `Refused to enter saved login details on ${host}`, error: secure.reason, page };
            }
          } else {
            await labelEl.fill(value);
          }
        } catch (err) {
          return { ok: false, description: `Could not type into label "${label}"`, error: err instanceof Error ? err.message : String(err), page };
        }
        await sleep(400);
        return { ok: true, description: `Typed ${modelValue.length} characters into field labeled "${label}"`, page };
      }

      case "key": {
        try { await page.keyboard.press(decision.key!); } catch { /* ignore */ }
        const activePage = await settleNavigation(context, page);
        return { ok: true, description: `Pressed key: ${decision.key}`, page: activePage };
      }

      case "wait_for_selector": {
        const sel = decision.selector!;
        const timeout = decision.timeout ?? 8000;
        try {
          await page.waitForSelector(sel, { timeout, state: "visible" });
          return { ok: true, description: `Element ready: ${sel}`, page };
        } catch (err) {
          return { ok: false, description: `Timed out waiting for ${sel}`, error: err instanceof Error ? err.message : String(err), page };
        }
      }

      case "scroll": {
        const px = decision.pixels ?? 500;
        const dir = decision.direction === "up" ? -px : px;
        try {
          await page.evaluate(new Function("dy", "window.scrollBy(0, dy)") as (dy: number) => void, dir);
        } catch { /* ignore */ }
        await sleep(400);
        return { ok: true, description: `Scrolled ${decision.direction ?? "down"} ${px}px`, page };
      }

      case "wait": {
        await sleep(decision.ms ?? 2000);
        return { ok: true, description: `Waited ${decision.ms ?? 2000}ms`, page };
      }

      case "get_value": {
        const sel = decision.selector!;
        try {
          await page.waitForSelector(sel, { timeout: 6000, state: "visible" });
          // Use inputValue() which is a Playwright method that doesn't require DOM types
          const value = await page.inputValue(sel).catch(() => null);
          return {
            ok: true,
            description: `Read value of ${sel}: "${value ?? "(empty)"}"`,
            error: (value !== null && value !== "") ? undefined : "Element found but value was empty",
            page,
          };
        } catch (err) {
          return { ok: false, description: `Could not read value of ${sel}`, error: err instanceof Error ? err.message : String(err), page };
        }
      }

      default:
        return { ok: false, description: `Unknown action: ${decision.action}`, error: "Unknown action", page };
    }
  } catch (err: unknown) {
    let activePage = page;
    if (isPageClosedError(err)) {
      try { activePage = await settleNavigation(context, page); } catch { /* best effort */ }
    }
    return {
      ok: false,
      description: `Action failed: ${decision.action}`,
      error: err instanceof Error ? err.message : String(err),
      page: activePage,
    };
  }
}

async function* runBrowserAgentInternal(
  task: string,
  startUrl: string,
  userId: number,
  signal?: AbortSignal,
  options?: BrowserAgentOptions,
): AsyncGenerator<BrowserEvent> {
  const steps: string[] = [];
  const secrets = options?.secrets;
  const hasSecrets = !!secrets && Object.keys(secrets).length > 0;
  const redactText = (text: string) => hasSecrets ? redactSecrets(text, secrets!) : text;
  const addStep = (step: string) => steps.push(redactText(step));
  let context: BrowserContext | null = null;
  let page: Page | null = null;
  let site = "";

  try {
    assertPublicNavigation(startUrl);
    site = secretSite(startUrl);
    yield { type: "thinking", description: "Starting Chromium browser…" };

    context = await createBrowserContext();
    page = await context.newPage();

    yield { type: "thinking", description: `Navigating to ${startUrl}…` };
    try {
      await page.goto(startUrl, { waitUntil: "domcontentloaded", timeout: 25000 });
    } catch (err) {
      if (!isPageClosedError(err)) {
        yield { type: "thinking", description: "Page slow to load, continuing…" };
      }
    }
    page = await settleNavigation(context, page);

    for (let step = 0; step < MAX_STEPS; step++) {
      if (signal?.aborted) return;
      const activePage: Page = context.pages().at(-1) ?? page!;
      page = activePage;

      if (!page) {
        yield { type: "error", message: "Browser session ended unexpectedly." };
        return;
      }

      let pageData;
      try {
        pageData = await getPageData(page, page.url());
      } catch (err) {
        if (isPageClosedError(err)) {
          const pages = context.pages();
          if (pages.length === 0) {
            yield { type: "error", message: "Browser session ended unexpectedly." };
            return;
          }
          page = pages[pages.length - 1];
          pageData = await getPageData(page, page.url());
        } else {
          throw err;
        }
      }

      // If the page looks sparse (SPA still rendering), wait and re-read once
      if (pageData.text.length < 400 && pageData.inputs.length === 0 && pageData.forms.length === 0) {
        yield { type: "thinking", description: "Page still loading — waiting for JS to render…" };
        await sleep(3000);
        try {
          await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
          pageData = await getPageData(page, page.url());
        } catch { /* best effort */ }
      }

      yield { type: "navigate", url: pageData.finalUrl, title: pageData.title, description: `Viewing: ${pageData.title}` };

      if (pageData.screenshot) {
        yield { type: "snapshot", url: pageData.finalUrl, title: pageData.title, screenshot: pageData.screenshot };
      }

      yield {
        type: "content",
        url: pageData.finalUrl,
        description: `Page loaded — ${pageData.text.length} chars, ${pageData.links.length} links, ${pageData.forms.length} forms, ${pageData.inputs.length} inputs`,
      };

      if (step === MAX_STEPS - 1) {
        yield { type: "done", result: `Reached maximum steps. Last page: "${pageData.title}" at ${pageData.finalUrl}.\n\n${pageData.text.slice(0, 800)}` };
        return;
      }

      yield { type: "thinking", description: "Deciding next action…" };

      const pageInfo = redactText(formatPageForAI(pageData));
      const decisionPrompt = buildDecisionPrompt(pageInfo, redactText(task), steps);

      // Try up to 3 times: first with vision (gpt-4o + screenshot), then fall
      // back to text-only if the vision call fails, then try once more text-only.
      let decisionText = "";
      let aiError: string | null = null;
      const attempts: Array<{ model: string; image?: string }> = hasSecrets
        ? [{ model: MODELS.swift }, { model: MODELS.utility }]
        : [
          { model: MODELS.swift, image: pageData.screenshot },
          { model: MODELS.swift, image: undefined },
          { model: MODELS.utility, image: undefined },
        ];
      for (const attempt of attempts) {
        try {
          const result = await complete({
            model: attempt.model,
            prompt: decisionPrompt,
            userId,
            imageBase64: attempt.image,
          });
          decisionText = result.content.trim();
          aiError = null;
          break;
        } catch (err) {
          aiError = err instanceof Error ? err.message : String(err);
          yield { type: "thinking", description: `AI attempt failed, retrying… (${aiError.slice(0, 80)})` };
          await sleep(1000);
        }
      }
      if (aiError) {
        // All attempts failed — log and skip this step rather than killing the session
        addStep(`  ⚠ AI unavailable: ${aiError.slice(0, 100)}`);
        yield { type: "thinking", description: "AI temporarily unavailable — waiting before next attempt…" };
        await sleep(3000);
        continue;
      }

      // Extract the first balanced parseable object. Braces can appear inside
      // string values such as {{LOGIN_EMAIL}}, so a non-greedy regex is unsafe.
      const extractedDecision = extractJsonObject(decisionText)
        ?? extractJsonObject(decisionText.replace(/```json\s*/gi, "").replace(/```\s*/g, "").trim());
      if (!extractedDecision) {
        // Can't parse at all — log and skip (don't kill the session)
        addStep(`  ⚠ Could not parse AI response: ${decisionText.slice(0, 120)}`);
        yield { type: "thinking", description: "Response wasn't valid JSON — retrying next step…" };
        await sleep(1500);
        continue;
      }
      const decision: Record<string, unknown> = extractedDecision;

      if (decision.action === "done") {
        yield { type: "done", result: String(decision.result ?? "Task completed.") };
        return;
      }

      if (signal?.aborted) return;
      const actionResult = await executeAction(
        context,
        page!,
        decision as Parameters<typeof executeAction>[2],
        hasSecrets ? secrets : undefined,
        site,
      );
      page = actionResult.page;

      yield {
        type: "action",
        description: `${actionResult.description}${decision.reason ? ` — ${decision.reason}` : ""}`,
      };
      addStep(actionResult.description);

      if (!actionResult.ok && actionResult.error) {
        addStep(`  ⚠ Error: ${actionResult.error}`);
        yield { type: "thinking", description: `Action had an issue — recovering and continuing…` };
      }
    }

    yield { type: "done", result: `Task reached maximum steps. Final page: ${page?.url() ?? "unknown"}` };
  } catch (err: unknown) {
    yield { type: "error", message: err instanceof Error ? err.message : "Browser agent failed" };
  } finally {
    await page?.close().catch(() => undefined);
    await context?.close().catch(() => undefined);
  }
}

export async function* runBrowserAgent(
  task: string,
  startUrl: string,
  userId: number,
  signal?: AbortSignal,
  options?: BrowserAgentOptions,
): AsyncGenerator<BrowserEvent> {
  const secrets = options?.secrets;
  for await (const event of runBrowserAgentInternal(task, startUrl, userId, signal, options)) {
    yield secrets && Object.keys(secrets).length > 0 ? redactEvent(event, secrets) : event;
  }
}
