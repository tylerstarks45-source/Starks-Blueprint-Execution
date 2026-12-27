import express, { type Express, type ErrorRequestHandler } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { GENERATED_PAGE_ENDPOINTS } from "./lib/generated-html";
import { apiKeyMiddleware } from "./middlewares/apiKey";
import { createAiRateLimiter, createGlobalRateLimiter, createPublicFormRateLimiter, redactServerErrors, securityHeaders } from "./middlewares/security";

const app: Express = express();

// Replit routes through a reverse proxy — trust the X-Forwarded-For header so
// rate limiters and IP-based logic see the real client IP instead of the proxy.
app.set("trust proxy", 1);
app.disable("x-powered-by");

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(securityHeaders);

// ── C-03 fix: CORS allowlist instead of permissive wildcard ────────────────
// Allow: all *.replit.dev / *.repl.co / *.replit.app preview + production
//        domains, explicitly listed ALLOWED_ORIGINS, localhost in dev.
// Non-browser clients (curl, server-to-server) have no Origin — allowed.
const _extraOrigins = (process.env["ALLOWED_ORIGINS"] ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const _explicitOrigins = new Set<string>(_extraOrigins);

for (const base of [process.env["APP_URL"], process.env["APP_BASE_URL"]]) {
  if (!base) continue;
  try { _explicitOrigins.add(new URL(base).origin); } catch { /* ignore malformed */ }
}
if (process.env["REPLIT_DEV_DOMAIN"]) {
  _explicitOrigins.add(`https://${process.env["REPLIT_DEV_DOMAIN"]}`);
}
if (process.env["NODE_ENV"] !== "production") {
  for (const lh of ["http://localhost:3000", "http://localhost:5173", "http://localhost:22333", "http://localhost:8080"]) {
    _explicitOrigins.add(lh);
  }
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const hostname = new URL(origin).hostname.toLowerCase();
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

/** Same browser-origin allowlist as CORS; used by the ASH Live WebSocket upgrade too. */
export function isAllowedOrigin(origin: string): boolean {
  if (process.env.NODE_ENV !== "production" && isLoopbackOrigin(origin)) return true;
  return origin.endsWith(".replit.dev") || origin.endsWith(".repl.co") || origin.endsWith(".replit.app") || _explicitOrigins.has(origin);
}

const appCors = cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true); // non-browser / server-to-server
    if (isAllowedOrigin(origin)) {
      return callback(null, true);
    }
    logger.warn({ origin }, "CORS: rejected unlisted origin");
    return callback(new Error("CORS: origin not in allowlist"), false);
  },
  credentials: true,
});
// Generated pages run sandboxed with an opaque origin; their anonymous form and
// beacon endpoints accept any origin and never share credentials.
const generatedPageCors = cors({ origin: "*" });
app.use((req, res, next) => (GENERATED_PAGE_ENDPOINTS.test(req.path) ? generatedPageCors : appCors)(req, res, next));

// Bound Stripe and SendGrid bodies before buffering and keep the signed bytes.
const RAW_BODY_PATHS = new Set(["/api/stripe/webhook", "/api/email/webhooks/sendgrid", "/api/webhooks/sendgrid"]);
const parseWebhook = express.json({
  limit: "1mb",
  inflate: false,
  type: () => true,
  verify(req, _res, body) {
    (req as typeof req & { rawBody: Buffer }).rawBody = body;
  },
});
app.use((req, res, next) => {
  // Match Express's case-insensitive routes and optional trailing slash.
  const path = req.path.toLowerCase().replace(/\/$/, "");
  if (req.method === "POST" && RAW_BODY_PATHS.has(path)) return parseWebhook(req, res, next);
  next();
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// /api/ash/* → /api/ai-orchestrator/* URL alias so external callers can use either path.
// Must run before the API key middleware and router so both paths are authenticated equally.
app.use((req, _res, next) => {
  if (req.url.startsWith("/api/ash/")) {
    req.url = req.url.replace("/api/ash/", "/api/ai-orchestrator/");
  }
  next();
});

// Validate X-API-Key before routing — injects req.apiKeyCaller, enforces
// rate limits, and writes usage events. Must run before the route handlers.
app.use("/api", apiKeyMiddleware);
app.use("/api", createGlobalRateLimiter());
app.use("/api", createPublicFormRateLimiter());
app.use("/api", createAiRateLimiter());
app.use("/api", redactServerErrors);

app.use("/api", router);

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// Last-resort error handler: always JSON, never a stack trace.
const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  const e = err as { status?: number; statusCode?: number; type?: string; message?: string };
  if (e?.message?.startsWith("CORS:")) {
    res.status(403).json({ error: "Origin not allowed" });
    return;
  }
  const status = e?.status ?? e?.statusCode;
  if (typeof status === "number" && status >= 400 && status < 500) {
    const message = e.type === "entity.parse.failed" ? "Malformed JSON body"
      : e.type === "entity.too.large" ? "Request body too large"
      : "Bad request";
    res.status(status).json({ error: message });
    return;
  }
  req.log?.error({ err }, "Unhandled request error");
  res.status(500).json({ error: "Internal server error" });
};
app.use(errorHandler);

export default app;
