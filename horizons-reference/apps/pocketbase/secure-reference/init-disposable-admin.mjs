#!/usr/bin/env node
// Disposable PocketBase reference-runtime initializer.
// Credentials come only from the process environment and are never printed or written to the repository.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const referenceRoot = path.resolve(here, "..");
const execute = process.argv.includes("--execute");
const schemaDir = path.resolve(process.env.PB_REFERENCE_SCHEMA_MIGRATIONS_DIR || path.join(here, "pb_schema_only"));
const adminMigration = path.join(here, "pb_migrations", "1790000000000_secure_admin_from_env.js");
const emptyHooks = path.join(here, "empty-hooks");
const binary = process.env.POCKETBASE_BIN || path.join(referenceRoot, process.platform === "win32" ? "pocketbase.exe" : "pocketbase");
const dataDir = path.resolve(process.env.PB_REFERENCE_DATA_DIR || path.join(os.tmpdir(), `sgg-pocketbase-reference-${process.pid}`));

function fail(message) {
  console.error(`secure-reference-init: ${message}`);
  process.exit(2);
}

function reservedSyntheticEmail(email) {
  return email.endsWith(".test") || email.endsWith(".example") || email.endsWith("@test.internal");
}

const email = (process.env.PB_REFERENCE_ADMIN_EMAIL || "").trim().toLowerCase();
const password = process.env.PB_REFERENCE_ADMIN_PASSWORD || "";
const encryptionKey = process.env.PB_ENCRYPTION_KEY || "";
const allowNonSynthetic = process.env.PB_REFERENCE_ALLOW_NON_SYNTHETIC_ADMIN === "true";

if (!email || !password) fail("PB_REFERENCE_ADMIN_EMAIL and PB_REFERENCE_ADMIN_PASSWORD are required");
if (!reservedSyntheticEmail(email) && !allowNonSynthetic) fail("admin email must use a reserved synthetic domain for disposable initialization");
if (password.length < 12) fail("admin password must be at least 12 characters");
if (password.toLowerCase().includes(email.split("@")[0])) fail("admin password must not contain the account name");
if (execute && encryptionKey.length < 32) fail("PB_ENCRYPTION_KEY must be at least 32 characters when executing");
if (!existsSync(schemaDir)) fail(`schema-only migration directory not found: ${schemaDir}; run scripts/security/extract_pocketbase_schema_migrations.py first`);
if (!existsSync(adminMigration)) fail(`secure admin migration missing: ${adminMigration}`);
if (!existsSync(binary)) fail(`PocketBase binary not found: ${binary}; set POCKETBASE_BIN`);

const repoRelative = path.relative(referenceRoot, dataDir);
if (!repoRelative.startsWith("..") && repoRelative !== "") {
  fail("runtime data directory must be outside the PocketBase reference repository tree");
}

if (execute && existsSync(dataDir)) {
  const reusableEmptyDirectory = statSync(dataDir).isDirectory() && readdirSync(dataDir).length === 0;
  if (!reusableEmptyDirectory) fail("runtime data directory must be absent or empty; refusing to modify an existing database");
}

const commandArgs = [
  "migrate", "up",
  `--dir=${dataDir}`,
  `--migrationsDir=${schemaDir}`,
  `--hooksDir=${emptyHooks}`,
  "--hooksWatch=false",
  "--encryptionEnv=PB_ENCRYPTION_KEY",
];
const printable = [binary, ...commandArgs].join(" ");

if (!execute) {
  console.log("secure-reference-init: validation passed; no runtime was modified");
  console.log(`command that would be executed: ${printable}`);
  console.log("set --execute to initialize the disposable runtime; credential values are intentionally not printed");
  process.exit(0);
}

mkdirSync(emptyHooks, { recursive: true });
mkdirSync(dataDir, { recursive: true });

const staged = mkdtempSync(path.join(os.tmpdir(), "sgg-pb-secure-migrations-"));
try {
  for (const file of readdirSync(schemaDir)) {
    if (file.endsWith(".js")) copyFileSync(path.join(schemaDir, file), path.join(staged, file));
  }
  const secureMigrationDir = path.join(here, "pb_migrations");
  for (const file of readdirSync(secureMigrationDir)) {
    if (file.endsWith(".js")) copyFileSync(path.join(secureMigrationDir, file), path.join(staged, file));
  }
  const stagedArgs = commandArgs.map((arg) => arg.startsWith("--migrationsDir=") ? `--migrationsDir=${staged}` : arg);
  const result = spawnSync(binary, stagedArgs, {
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
  const output = `${result.stdout || ""}${result.stderr || ""}`;
  const sanitized = output.replaceAll(password, "[redacted-password]").replaceAll(encryptionKey, "[redacted-encryption-key]");
  process.stdout.write(sanitized);
  if (result.status !== 0) {
    console.error(`secure-reference-init: migration/bootstrap command failed with status ${result.status}`);
    process.exit(result.status || 1);
  }
  console.log(`secure-reference-init: disposable runtime initialized at ${dataDir}`);
} finally {
  rmSync(staged, { recursive: true, force: true });
}
