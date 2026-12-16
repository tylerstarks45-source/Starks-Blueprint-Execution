import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool } from "@workspace/db";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const migrationsFolder = path.join(repoRoot, "lib/db/drizzle");
const sensitiveTablePattern = /(credential|secret|token|session|auth|password|payment|stripe|user|customer|subscriber|email|invoice|payout|financial|transaction)/i;

type Row = Record<string, unknown>;

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Row).sort().map((key) => `${JSON.stringify(key)}:${stableStringify((value as Row)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function fingerprintRows(rows: Row[]): string {
  return sha256(rows.map((row) => stableStringify(row)).sort().join("\n"));
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function readCanonicalMigrations() {
  const journalPath = path.join(migrationsFolder, "meta", "_journal.json");
  const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as { entries: Array<{ idx: number; tag: string; when: number }> };
  return journal.entries.map((entry) => {
    const sql = fs.readFileSync(path.join(migrationsFolder, `${entry.tag}.sql`), "utf8");
    const normalizedSql = sql.replace(/\r\n/g, "\n");
    return {
      idx: entry.idx,
      tag: entry.tag,
      folderMillis: entry.when,
      sha256: sha256(normalizedSql),
      checkoutCrlfLines: (sql.match(/\r\n/g) ?? []).length,
    };
  });
}

async function optionalQuery<T extends Row>(sql: string): Promise<T[]> {
  try {
    const result = await pool.query<T>(sql);
    return result.rows;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "42P01" || code === "3F000") return [];
    throw error;
  }
}

async function tableDataStats(tableName: string) {
  const quoted = quoteIdentifier(tableName);
  if (sensitiveTablePattern.test(tableName)) {
    const result = await pool.query<{ row_count: string }>(`SELECT count(*)::text AS row_count FROM ${quoted}`);
    return {
      tableName,
      rowCount: Number(result.rows[0]?.row_count ?? 0),
      classification: "count-only-sensitive-name",
      aggregateHash: null,
      rowHashCounts: null,
    };
  }
  const result = await pool.query<{ row_count: string; aggregate_hash: string | null; row_hash_counts: Record<string, number> | null }>(`
    WITH rows AS (
      SELECT md5(row_to_json(t)::jsonb::text) AS row_hash FROM ${quoted} AS t
    ), counts AS (
      SELECT row_hash, count(*)::int AS row_count FROM rows GROUP BY row_hash
    )
    SELECT
      (SELECT count(*)::text FROM rows) AS row_count,
      md5(coalesce((SELECT string_agg(row_hash, '' ORDER BY row_hash) FROM counts), '')) AS aggregate_hash,
      CASE WHEN (SELECT count(*) FROM rows) <= 1000
        THEN (SELECT jsonb_object_agg(row_hash, row_count) FROM counts)
        ELSE NULL
      END AS row_hash_counts
  `);
  const row = result.rows[0];
  return {
    tableName,
    rowCount: Number(row?.row_count ?? 0),
    classification: "non-sensitive-name-row-hashes",
    aggregateHash: row?.aggregate_hash ?? null,
    rowHashCounts: row?.row_hash_counts ?? null,
  };
}

async function collectAudit() {
  const label = process.argv.find((arg) => arg.startsWith("--label="))?.slice("--label=".length) ?? "unlabeled";
  const includeData = process.argv.includes("--data");
  const canonicalMigrations = readCanonicalMigrations();
  const migrationRows = await optionalQuery<{ id: number; hash: string; created_at: string }>(
    "SELECT id, hash, created_at::text FROM drizzle.__drizzle_migrations ORDER BY created_at, id",
  );
  const migrationKeys = new Set(migrationRows.map((row) => `${row.hash}:${row.created_at}`));
  const canonicalCounts = new Map<string, number>();
  for (const row of canonicalMigrations) {
    const key = `${row.sha256}:${row.folderMillis}`;
    canonicalCounts.set(key, (canonicalCounts.get(key) ?? 0) + 1);
  }
  const missingCanonical = canonicalMigrations.filter((row) => !migrationKeys.has(`${row.sha256}:${row.folderMillis}`));
  const seenMigrationCounts = new Map<string, number>();
  const unexpectedRows: typeof migrationRows = [];
  const duplicateRows: typeof migrationRows = [];
  for (const row of migrationRows) {
    const key = `${row.hash}:${row.created_at}`;
    const occurrence = seenMigrationCounts.get(key) ?? 0;
    seenMigrationCounts.set(key, occurrence + 1);
    if (occurrence >= (canonicalCounts.get(key) ?? 0)) unexpectedRows.push(row);
    if (occurrence > 0) duplicateRows.push(row);
  }

  const tables = await pool.query<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name",
  );
  const columns = await pool.query<Row>(`
    SELECT table_name, column_name, ordinal_position, column_default, is_nullable, data_type, udt_name,
      character_maximum_length, numeric_precision, numeric_scale, datetime_precision,
      is_identity, identity_generation, is_generated, generation_expression
    FROM information_schema.columns
    WHERE table_schema = 'public'
    ORDER BY table_name, ordinal_position
  `);
  const constraints = await pool.query<Row>(`
    SELECT conrelid::regclass::text AS table_name, conname AS constraint_name, contype AS constraint_type,
      pg_get_constraintdef(oid, true) AS definition, condeferrable, condeferred
    FROM pg_constraint
    WHERE connamespace = 'public'::regnamespace
    ORDER BY conrelid::regclass::text, conname
  `);
  const indexes = await pool.query<Row>(`
    SELECT tablename AS table_name, indexname AS index_name, indexdef AS definition
    FROM pg_indexes
    WHERE schemaname = 'public'
    ORDER BY tablename, indexname
  `);
  const rlsTables = await pool.query<Row>(`
    SELECT c.relname AS table_name, c.relrowsecurity AS row_security, c.relforcerowsecurity AS force_row_security
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
    ORDER BY c.relname
  `);
  const policies = await pool.query<Row>(`
    SELECT tablename AS table_name, policyname AS policy_name, permissive, roles, cmd, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
    ORDER BY tablename, policyname
  `);
  const sequences = await pool.query<Row>(`
    SELECT sequencename AS sequence_name, data_type::text, start_value, min_value, max_value, increment_by, cycle, cache_size
    FROM pg_sequences
    WHERE schemaname = 'public'
    ORDER BY sequencename
  `);
  const triggers = await pool.query<Row>(`
    SELECT event_object_table AS table_name, trigger_name, event_manipulation, action_timing, action_statement
    FROM information_schema.triggers
    WHERE trigger_schema = 'public'
    ORDER BY event_object_table, trigger_name, event_manipulation
  `);
  const views = await pool.query<Row>(`
    SELECT table_name AS view_name, view_definition
    FROM information_schema.views
    WHERE table_schema = 'public'
    ORDER BY table_name
  `);
  const extensions = await pool.query<Row>("SELECT extname AS extension_name, extversion AS version FROM pg_extension ORDER BY extname");
  const database = await pool.query<Row>("SELECT current_database() AS database_name, current_user AS database_user, version() AS server_version");

  const schemaRows = {
    tables: tables.rows,
    columns: columns.rows,
    constraints: constraints.rows,
    indexes: indexes.rows,
    rlsTables: rlsTables.rows,
    policies: policies.rows,
    sequences: sequences.rows,
    triggers: triggers.rows,
    views: views.rows,
    extensions: extensions.rows,
  };
  const fingerprints = Object.fromEntries(Object.entries(schemaRows).map(([key, rows]) => [key, fingerprintRows(rows as Row[])]));

  const dataStats = includeData ? [] as Awaited<ReturnType<typeof tableDataStats>>[] : null;
  if (dataStats) {
    for (let index = 0; index < tables.rows.length; index += 4) {
      dataStats.push(...await Promise.all(tables.rows.slice(index, index + 4).map((row) => tableDataStats(row.table_name))));
    }
  }

  return {
    auditVersion: 1,
    generatedAt: new Date().toISOString(),
    label,
    database: database.rows[0],
    migrations: {
      comparisonHashAlgorithm: "sha256-of-canonical-sql-normalized-to-lf",
      canonicalCount: canonicalMigrations.length,
      journalCount: migrationRows.length,
      latestCanonicalTag: canonicalMigrations.at(-1)?.tag ?? null,
      latestJournalCreatedAt: migrationRows.at(-1)?.created_at ?? null,
      canonicalMigrations,
      journalRows: migrationRows,
      missingCanonical,
      unexpectedRows,
      duplicateRows,
      checkoutHasCrlfMigrations: canonicalMigrations.some((row) => row.checkoutCrlfLines > 0),
    },
    schema: {
      tableCount: tables.rows.length,
      columnCount: columns.rows.length,
      constraintCount: constraints.rows.length,
      indexCount: indexes.rows.length,
      fingerprints,
      ...schemaRows,
    },
    data: dataStats ? {
      method: "per-table row counts; non-sensitive-name tables use normalized row-hash histograms for rows and aggregate comparison; sensitive-name tables are count-only",
      rowHashAlgorithm: "md5-jsonb-text-v1",
      tables: dataStats,
    } : null,
  };
}

async function main() {
  const outArg = process.argv.find((arg) => arg.startsWith("--out="));
  const audit = await collectAudit();
  const output = `${JSON.stringify(audit, null, 2)}\n`;
  if (outArg) {
    const outPath = path.resolve(outArg.slice("--out=".length));
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, output);
    console.log(`Wrote ${outPath}`);
  } else {
    process.stdout.write(output);
  }
  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end().catch(() => {});
  process.exit(1);
});
