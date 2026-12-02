import { BaseConnector, TestResult, ExecResult } from "./base";
import { publicFetch } from "./public-https";
import { validateExternalUrl } from "./ssrf-guard";

export class WebhookConnector extends BaseConnector {
  readonly id = "webhook";
  readonly displayName = "Custom Webhook";
  readonly category = "automation";
  readonly authType = "webhook" as const;
  readonly requiredCredentials = ["WEBHOOK_URL"];
  readonly actions = ["trigger", "triggerWithPayload", "triggerGet"];

  private validateUrl(url: string | undefined): string | null {
    return validateExternalUrl(url, "WEBHOOK_URL");
  }

  async testConnection(): Promise<TestResult> {
    const url = this.creds["WEBHOOK_URL"];
    const err = this.validateUrl(url);
    if (err) return { ok: false, latencyMs: 0, message: err };

    const start = Date.now();
    try {
      const res = await publicFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-SBEP-Source": "sbep-connector-test" },
        body: JSON.stringify({
          source: "SBEP",
          type: "connection_test",
          timestamp: new Date().toISOString(),
        }),
      }, { allowHttp: true });
      const latencyMs = Date.now() - start;
      if (res.ok || res.status === 201 || res.status === 204) {
        return { ok: true, latencyMs, message: `Webhook connected — endpoint responded with ${res.status}` };
      }
      return { ok: false, latencyMs, message: `Webhook endpoint returned ${res.status}` };
    } catch (err: unknown) {
      return { ok: false, latencyMs: Date.now() - start, message: String(err) };
    }
  }

  async execute(action: string, params: Record<string, unknown>): Promise<ExecResult> {
    const url = this.creds["WEBHOOK_URL"];
    const urlErr = this.validateUrl(url);
    if (urlErr) return { ok: false, error: urlErr };

    if (action === "trigger" || action === "triggerWithPayload") {
      const method = (params["method"] as string | undefined)?.toUpperCase() ?? "POST";
      if (!["POST", "PUT", "PATCH"].includes(method)) {
        return { ok: false, error: "Webhook method must be POST, PUT or PATCH" };
      }
      const customHeaders = (params["headers"] as Record<string, string> | undefined) ?? {};
      const secretKey = this.creds["WEBHOOK_SECRET"] ?? "";

      const payload: Record<string, unknown> = {
        source: "SBEP",
        timestamp: new Date().toISOString(),
        ...params,
      };
      delete payload["method"];
      delete payload["headers"];

      const requestHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        "X-SBEP-Source": "sbep-connector",
        "X-SBEP-Timestamp": new Date().toISOString(),
        ...customHeaders,
      };
      if (secretKey) requestHeaders["X-Webhook-Secret"] = secretKey;

      try {
        const fetchOptions: { method: string; headers: Record<string, string>; body?: string } = {
          method,
          headers: requestHeaders,
        };
        if (method !== "GET" && method !== "HEAD") {
          fetchOptions.body = JSON.stringify(payload);
        }

        const res = await publicFetch(url, fetchOptions, { allowHttp: true });
        const responseText = await res.text();
        let responseBody: unknown;
        try { responseBody = JSON.parse(responseText); } catch { responseBody = responseText || null; }

        const ok = res.ok || res.status === 201 || res.status === 204;
        if (ok) {
          return {
            ok: true,
            data: {
              status: res.status,
              url: url.slice(0, 60) + (url.length > 60 ? "…" : ""),
              method,
              payloadKeys: Object.keys(payload),
              response: responseBody,
              message: `Webhook triggered successfully — HTTP ${res.status}`,
            },
          };
        }
        return { ok: false, error: `Webhook returned ${res.status}: ${JSON.stringify(responseBody).slice(0, 200)}` };
      } catch (err: unknown) {
        return { ok: false, error: String(err) };
      }
    }

    if (action === "triggerGet") {
      try {
        const queryParams = params["queryParams"] as Record<string, string> | undefined;
        const targetUrl = new URL(url);
        if (queryParams) {
          for (const [key, value] of Object.entries(queryParams)) {
            targetUrl.searchParams.set(key, value);
          }
        }
        const getErr = this.validateUrl(targetUrl.href);
        if (getErr) return { ok: false, error: getErr };
        const res = await publicFetch(targetUrl, {
          method: "GET",
          headers: { "X-SBEP-Source": "sbep-connector" },
        }, { allowHttp: true });
        const responseText = await res.text();
        let responseBody: unknown;
        try { responseBody = JSON.parse(responseText); } catch { responseBody = responseText || null; }
        if (res.ok) {
          return { ok: true, data: { status: res.status, response: responseBody, message: `GET request to webhook succeeded` } };
        }
        return { ok: false, error: `Webhook GET returned ${res.status}: ${JSON.stringify(responseBody).slice(0, 200)}` };
      } catch (err: unknown) {
        return { ok: false, error: String(err) };
      }
    }

    return { ok: false, error: `Unknown action: ${action}. Available: trigger, triggerWithPayload, triggerGet` };
  }
}
