// Secure disposable-reference application settings.
// No environment-specific production URL, account, token, or reusable credential is hard-coded here.
migrate((app) => {
  const settings = app.settings();
  const appUrl = ($os.getenv("PB_REFERENCE_APP_URL") || "http://127.0.0.1:8090").trim();
  const appName = ($os.getenv("PB_REFERENCE_APP_NAME") || "SGG Secure Reference Disposable Runtime").trim();

  if (!appUrl.startsWith("http://127.0.0.1") && !appUrl.startsWith("http://localhost") && !appUrl.startsWith("https://")) {
    throw new Error("PB_REFERENCE_APP_URL must be localhost or HTTPS");
  }

  settings.meta.appName = appName;
  settings.meta.appURL = appUrl;
  settings.meta.hideControls = true;
  settings.logs.maxDays = 7;
  settings.logs.minLevel = 8;
  settings.logs.logIP = true;
  settings.trustedProxy.headers = ["X-Real-IP", "X-Forwarded-For", "CF-Connecting-IP"];
  settings.rateLimits = {
    enabled: true,
    rules: [
      { label: "/api", audience: "", duration: 5 * 60, maxRequests: 200 },
      { label: "*:auth", audience: "@guest", duration: 5 * 60, maxRequests: 20 },
      { label: "POST /api/collections/users/request-password-reset", audience: "", duration: 60 * 60, maxRequests: 5 },
      { label: "POST /api/collections/users/request-verification", audience: "", duration: 60 * 60, maxRequests: 5 },
      { label: "POST /api/collections/users/request-email-change", audience: "@auth", duration: 60 * 60, maxRequests: 3 },
      { label: "POST /api/collections/users/request-otp", audience: "", duration: 60 * 60, maxRequests: 10 },
    ],
  };
  app.save(settings);

  const authAlertsEnabled = $os.getenv("PB_REFERENCE_ENABLE_AUTH_ALERTS") === "true";
  try {
    const superusers = app.findCollectionByNameOrId("_superusers");
    superusers.authAlert = { enabled: authAlertsEnabled };
    app.save(superusers);
  } catch (e) {
    if (!String(e).includes("no rows in result set")) throw e;
  }
  try {
    const users = app.findCollectionByNameOrId("users");
    users.authAlert = { enabled: authAlertsEnabled };
    app.save(users);
  } catch (e) {
    if (!String(e).includes("no rows in result set")) throw e;
  }
}, (app) => {
  const settings = app.settings();
  settings.meta.appName = "PocketBase";
  settings.meta.appURL = "http://127.0.0.1:8090";
  settings.meta.hideControls = false;
  settings.rateLimits = { enabled: false, rules: [] };
  app.save(settings);
});
