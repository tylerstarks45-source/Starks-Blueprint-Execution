// Optional disposable-local administrator bootstrap migration.
// This file intentionally contains no account name, password, token, or reusable credential.
// It is not part of the schema-only extraction output; use it only for disposable runtimes.
migrate((app) => {
  const email = $os.getenv("PB_REFERENCE_ADMIN_EMAIL");
  const password = $os.getenv("PB_REFERENCE_ADMIN_PASSWORD");
  const allowNonSynthetic = $os.getenv("PB_REFERENCE_ALLOW_NON_SYNTHETIC_ADMIN") === "true";

  if (!email || !password) {
    throw new Error("PB_REFERENCE_ADMIN_EMAIL and PB_REFERENCE_ADMIN_PASSWORD are required");
  }
  const normalizedEmail = String(email).trim().toLowerCase();
  const syntheticDomain = normalizedEmail.endsWith(".test") || normalizedEmail.endsWith(".example") || normalizedEmail.endsWith("@test.internal");
  if (!syntheticDomain && !allowNonSynthetic) {
    throw new Error("disposable reference admin email must use a reserved synthetic domain");
  }
  if (String(password).length < 12) {
    throw new Error("disposable reference admin password must be at least 12 characters");
  }
  if (String(password).toLowerCase().includes(normalizedEmail.split("@")[0])) {
    throw new Error("disposable reference admin password must not contain the account name");
  }

  const superusers = app.findCollectionByNameOrId("_superusers");
  const record = new Record(superusers);
  record.set("email", normalizedEmail);
  record.set("password", String(password));
  record.set("verified", true);
  app.save(record);
}, (app) => {
  const email = $os.getenv("PB_REFERENCE_ADMIN_EMAIL");
  if (!email) return;
  try {
    const record = app.findFirstRecordByData("_superusers", "email", String(email).trim().toLowerCase());
    app.delete(record);
  } catch (e) {
    if (!String(e).includes("no rows in result set")) throw e;
  }
});
