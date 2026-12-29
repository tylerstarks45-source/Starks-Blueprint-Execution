#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PG_BIN="$(dirname "$(command -v initdb)")"
PG_USER="$(id -un)"
if [[ -x /usr/bin/find ]]; then
  FIND_BIN=/usr/bin/find
else
  FIND_BIN=find
fi
CHROMIUM_BIN="$(command -v chromium || command -v chrome || true)"
if [[ -n "$CHROMIUM_BIN" ]] && command -v cygpath >/dev/null 2>&1; then
  CHROMIUM_BIN="$(cygpath -w "$CHROMIUM_BIN")"
fi
MAIN_DB_NAME="sgg_convergence_worker_main"
WORKER_DB_NAME="sgg_convergence_worker_test"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/sgg-convergence-backend.XXXXXX")"
PG_DATA="$TMP_DIR/data"
if command -v pnpm >/dev/null 2>&1; then
  PNPM=(pnpm)
else
  PNPM=(node "$ROOT/scripts/pnpm-shim.cjs")
fi
PORT="$(node -e 'const net=require("node:net");const server=net.createServer();server.listen(0,"127.0.0.1",()=>{console.log(server.address().port);server.close();});')"
TEST_POSTGRES_PASSWORD="$(node -e 'console.log(require("node:crypto").randomBytes(24).toString("base64url"))')"
MAIN_DATABASE_URL="postgresql://${PG_USER}:${TEST_POSTGRES_PASSWORD}@127.0.0.1:${PORT}/${MAIN_DB_NAME}"
WORKER_DATABASE_URL="postgresql://${PG_USER}:${TEST_POSTGRES_PASSWORD}@127.0.0.1:${PORT}/${WORKER_DB_NAME}"
export PGPASSWORD="$TEST_POSTGRES_PASSWORD"
TEST_SESSION_SECRET="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"
TEST_CREDENTIAL_ENCRYPTION_KEY="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"
OPENROUTER_TEST_FIXTURE="fixture-$(node -e 'console.log(require("node:crypto").randomBytes(16).toString("hex"))')-not-provider-access"
export PGOPTIONS="-c client_min_messages=warning"

cleanup() {
  if [[ -d "$PG_DATA" ]]; then
    "$PG_BIN/pg_ctl" -D "$PG_DATA" -m fast -w stop >/dev/null 2>&1 || true
  fi
  case "$TMP_DIR" in
    "${TMPDIR:-/tmp}"/sgg-convergence-backend.*) rm -rf -- "$TMP_DIR" ;;
    *) echo "Refusing to remove unexpected temporary path." >&2; return 1 ;;
  esac
}
trap cleanup EXIT

if [[ "$(id -u)" == "0" ]]; then
  echo "Run this isolated PostgreSQL harness as a non-root user." >&2
  exit 1
fi
for binary in initdb pg_ctl createdb psql; do
  if [[ ! -x "$PG_BIN/$binary" ]]; then
    echo "Required PostgreSQL binary is unavailable: $binary" >&2
    exit 1
  fi
done

mkdir -p "$TMP_DIR/socket"
PG_PASSWORD_FILE="$TMP_DIR/postgres-superuser-password"
printf '%s' "$TEST_POSTGRES_PASSWORD" > "$PG_PASSWORD_FILE"
chmod 600 "$PG_PASSWORD_FILE"
"$PG_BIN/initdb" -D "$PG_DATA" -U "$PG_USER" --auth-local=scram-sha-256 --auth-host=scram-sha-256 --pwfile="$PG_PASSWORD_FILE" --no-locale --encoding=UTF8 >/dev/null
rm -f "$PG_PASSWORD_FILE"
"$PG_BIN/pg_ctl" -D "$PG_DATA" -o "-h 127.0.0.1 -p $PORT" -l "$TMP_DIR/postgres.log" -w start >/dev/null
"$PG_BIN/createdb" -h 127.0.0.1 -p "$PORT" -U "$PG_USER" "$MAIN_DB_NAME"
"$PG_BIN/createdb" -h 127.0.0.1 -p "$PORT" -U "$PG_USER" "$WORKER_DB_NAME"

expected_migrations="$(node -e 'const j=require(process.argv[1]);console.log(j.entries.length)' "$ROOT/lib/db/drizzle/meta/_journal.json")"
actual_migrations="$("$FIND_BIN" "$ROOT/lib/db/drizzle" -maxdepth 1 -type f -name '[0-9][0-9][0-9][0-9]_*.sql' | wc -l | tr -d ' ')"
if [[ "$actual_migrations" != "$expected_migrations" ]]; then
  echo "Migration journal/file mismatch: journal=$expected_migrations files=$actual_migrations" >&2
  exit 1
fi

migrate_and_verify_database() {
  local database_name_expected="$1"
  local database_url="$2"
  (
    cd "$ROOT"
    DATABASE_URL="$database_url" "${PNPM[@]}" --filter @workspace/scripts run db:migrate
    DATABASE_URL="$database_url" "${PNPM[@]}" --filter @workspace/scripts run db:migrate:check
  )

  local migration_count
  migration_count="$("$PG_BIN/psql" -h 127.0.0.1 -p "$PORT" -U "$PG_USER" -d "$database_name_expected" -Atc 'select count(*) from drizzle.__drizzle_migrations')"
  if [[ "$migration_count" != "$expected_migrations" ]]; then
    echo "Disposable database migration journal mismatch for $database_name_expected: expected=$expected_migrations applied=$migration_count" >&2
    exit 1
  fi

  local database_name
  local database_host
  database_name="$("$PG_BIN/psql" -h 127.0.0.1 -p "$PORT" -U "$PG_USER" -d "$database_name_expected" -Atc 'select current_database()')"
  database_host="$("$PG_BIN/psql" -h 127.0.0.1 -p "$PORT" -U "$PG_USER" -d "$database_name_expected" -Atc 'select host(inet_server_addr())')"
  if [[ "$database_name" != "$database_name_expected" || "$database_host" != "127.0.0.1" ]]; then
    echo "The isolated database identity check failed for $database_name_expected." >&2
    exit 1
  fi

  echo "Disposable database $database_name_expected initialized through the standard migration runner: $migration_count migrations, journal verified."
}

migrate_and_verify_database "$MAIN_DB_NAME" "$MAIN_DATABASE_URL"
migrate_and_verify_database "$WORKER_DB_NAME" "$WORKER_DATABASE_URL"
(
  cd "$ROOT"
  PORT=8080 "${PNPM[@]}" --filter @workspace/api-server run build
)
# Synthetic account creation stays inside in-process test runners and disposable databases.
# Clear any inherited rollout override without changing the app's development or production configuration.
(
  cd "$ROOT/artifacts/api-server"
  DATABASE_URL="$MAIN_DATABASE_URL" \
  NODE_ENV=test \
  PUBLIC_ROLLOUT_OPEN= \
  PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="$CHROMIUM_BIN" \
  OPENROUTER_API_KEY="$OPENROUTER_TEST_FIXTURE" \
  CONVERGENCE_TEST_SESSION_SECRET="$TEST_SESSION_SECRET" \
  CONVERGENCE_TEST_CREDENTIAL_ENCRYPTION_KEY="$TEST_CREDENTIAL_ENCRYPTION_KEY" \
  CONVERGENCE_TEST_OPENROUTER_API_KEY="$OPENROUTER_TEST_FIXTURE" \
  STRIPE_SECRET_KEY= \
  STRIPE_WEBHOOK_SECRET= \
  RESEND_API_KEY= \
  "${PNPM[@]}" exec vitest run --config vitest.config.ts
)
(
  cd "$ROOT/artifacts/api-server"
  DATABASE_URL="$WORKER_DATABASE_URL" \
  NODE_ENV=test \
  PUBLIC_ROLLOUT_OPEN= \
  PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="$CHROMIUM_BIN" \
  OPENROUTER_API_KEY="$OPENROUTER_TEST_FIXTURE" \
  CONVERGENCE_TEST_SESSION_SECRET="$TEST_SESSION_SECRET" \
  CONVERGENCE_TEST_CREDENTIAL_ENCRYPTION_KEY="$TEST_CREDENTIAL_ENCRYPTION_KEY" \
  CONVERGENCE_TEST_OPENROUTER_API_KEY="$OPENROUTER_TEST_FIXTURE" \
  STRIPE_SECRET_KEY= \
  STRIPE_WEBHOOK_SECRET= \
  RESEND_API_KEY= \
  CONVERGENCE_WORKER_ISOLATED_TEST=true \
  "${PNPM[@]}" exec vitest run --config vitest.convergence.config.ts
)
