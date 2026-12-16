import path from "node:path";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db, pool } from "@workspace/db";

// Applies versioned migrations from lib/db/drizzle. Refuses to run against a
// database that was provisioned with `drizzle-kit push` and never baselined,
// since the baseline migration would try to re-create every existing table.
const checkoutMigrationsFolder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../lib/db/drizzle");
const migrationsFolder = process.env["MIGRATIONS_FOLDER"]
  ? path.resolve(process.env["MIGRATIONS_FOLDER"])
  : checkoutMigrationsFolder;

async function checkMigrations(hasJournal: boolean) {
  if (!hasJournal) throw new Error("No migration journal. Apply db:migrate before deploying.");
  const expected = readMigrationFiles({ migrationsFolder: checkoutMigrationsFolder });
  const { rows } = await pool.query<{ hash: string; created_at: string | null }>(
    "SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at, id",
  );
  if (!expected.length || rows.length !== expected.length || expected.some((migration, index) =>
    migration.hash !== rows[index]?.hash || String(migration.folderMillis) !== rows[index]?.created_at
  )) {
    throw new Error(`Database migration journal differs from this checkout (${rows.length} recorded, ${expected.length} expected).`);
  }
  console.log(`Verified ${expected.length} migration records for this checkout.`);
}

async function main() {
  // The API scheduler creates scheduler_state on boot (CREATE TABLE IF NOT EXISTS), and
  // the baseline creates it the same way, so that table alone does not count as an
  // existing schema.
  const { rows } = await pool.query<{ app_tables: number; has_journal: boolean }>(`
    SELECT (SELECT count(*)::int FROM pg_tables
             WHERE schemaname = 'public' AND tablename <> 'scheduler_state') AS app_tables,
           to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS has_journal
  `);
  const { app_tables, has_journal } = rows[0];
  if (process.argv.includes("--check")) {
    await checkMigrations(has_journal);
    await pool.end();
    return;
  }
  let applied = 0;
  if (has_journal) {
    const res = await pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM drizzle.__drizzle_migrations`);
    applied = Number(res.rows[0].n);
  }
  if (app_tables > 0 && applied === 0) {
    console.error(
      `This database already has ${app_tables} application tables but no migration history (it was created with drizzle-kit push).\n` +
        "Run `pnpm --filter @workspace/scripts run db:baseline` once to mark the baseline as applied, then re-run migrate.",
    );
    process.exit(1);
  }
  await migrate(db, { migrationsFolder });
  console.log("Migrations applied.");
  await pool.end();
}

main().catch(async (err) => {
  console.error("Migration failed:", err);
  await pool.end().catch(() => {});
  process.exit(1);
});
