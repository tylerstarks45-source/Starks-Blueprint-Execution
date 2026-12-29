#!/usr/bin/env python3
"""Initialize and validate the secure PocketBase reference in a disposable runtime."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
POCKETBASE_ROOT = ROOT / "horizons-reference" / "apps" / "pocketbase"
SECURE_REF = POCKETBASE_ROOT / "secure-reference"

ADMIN_EMAIL = "owner@test.internal"
ADMIN_PASSWORD = secrets.token_urlsafe(24)
ENCRYPTION_KEY = secrets.token_hex(16)


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def sanitize(text: str) -> str:
    return text.replace(ADMIN_PASSWORD, "[redacted-reference-password]").replace(ENCRYPTION_KEY, "[redacted-reference-encryption-key]")


def request(base: str, method: str, path: str, body: dict | None = None, token: str | None = None) -> tuple[int, dict]:
    payload = None if body is None else json.dumps(body).encode()
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(base + path, data=payload, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=8) as response:
            raw = response.read().decode("utf-8", "replace")
            return response.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        try:
            data = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            data = {"raw": raw[:300]}
        return exc.code, data
    except urllib.error.URLError as exc:
        return 0, {"error": str(exc.reason)}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-json")
    parser.add_argument("--keep-tmp", action="store_true")
    args = parser.parse_args()

    schema_dir = SECURE_REF / "pb_schema_only"
    migration_dir = SECURE_REF / "pb_migrations"
    binary = Path(os.environ.get("POCKETBASE_BIN", POCKETBASE_ROOT / ("pocketbase.exe" if os.name == "nt" else "pocketbase")))
    if not binary.exists():
        print(f"secure-pocketbase-validation: binary missing: {binary}", file=sys.stderr)
        return 2

    results = []
    def check(name: str, ok: bool, detail: str = "") -> None:
        results.append({"name": name, "passed": bool(ok), "detail": detail})

    tmp = Path(tempfile.mkdtemp(prefix="sgg-pb-reference-validation-"))
    process = None
    try:
        staged = tmp / "migrations"
        data_dir = tmp / "data"
        hooks = tmp / "empty-hooks"
        for directory in (staged, data_dir, hooks):
            directory.mkdir(parents=True)
        for source in sorted(schema_dir.glob("*.js")) + sorted(migration_dir.glob("*.js")):
            shutil.copy2(source, staged / source.name)

        port = free_port()
        base = f"http://127.0.0.1:{port}"
        env = os.environ.copy()
        env.update({
            "PB_REFERENCE_ADMIN_EMAIL": ADMIN_EMAIL,
            "PB_REFERENCE_ADMIN_PASSWORD": ADMIN_PASSWORD,
            "PB_ENCRYPTION_KEY": ENCRYPTION_KEY,
            "PB_REFERENCE_SEED_SYNTHETIC": "true",
            "PB_REFERENCE_APP_URL": base,
            "PB_REFERENCE_APP_NAME": "SGG Secure Reference Validation",
        })
        migrate = subprocess.run(
            [str(binary), "migrate", "up", f"--dir={data_dir}", f"--migrationsDir={staged}", f"--hooksDir={hooks}", "--hooksWatch=false", "--encryptionEnv=PB_ENCRYPTION_KEY"],
            env=env,
            capture_output=True,
            text=True,
            timeout=90,
        )
        migration_output = sanitize((migrate.stdout or "") + (migrate.stderr or ""))
        check("schema and secure migrations apply", migrate.returncode == 0, migration_output[-1000:])
        if migrate.returncode != 0:
            raise RuntimeError("migration failed")

        db_path = data_dir / "data.db"
        con = sqlite3.connect(db_path)
        collections = {
            row[0]: {"type": row[1], "listRule": row[2], "viewRule": row[3], "createRule": row[4], "indexes": row[5]}
            for row in con.execute("select name,type,listRule,viewRule,createRule,indexes from _collections")
        }
        required = {"blueprints", "tools", "requests", "contact_submissions", "updates", "saved_systems", "ai_feed_posts", "integrations", "users", "credentials", "user_credits"}
        missing = sorted(required - set(collections))
        check("required collections exist", not missing, f"missing={missing}")
        check("contact submission rules are authenticated for reads", collections.get("contact_submissions", {}).get("listRule") == '@request.auth.id != ""' and collections.get("contact_submissions", {}).get("viewRule") == '@request.auth.id != ""')
        check("public tools create rule requires authentication", collections.get("tools", {}).get("createRule") == '@request.auth.id != ""')
        indexes = collections.get("user_credits", {}).get("indexes") or ""
        check("user_credits unique index present", "idx_user_credits_userId" in indexes, indexes[:300])
        admins = con.execute("select email,password,verified from _superusers").fetchall()
        check("secure synthetic admin initialized", len(admins) == 1 and admins[0][0] == ADMIN_EMAIL and bool(admins[0][2]))
        check("admin password stored only as hash", len(admins) == 1 and admins[0][1].startswith("$2") and ADMIN_PASSWORD not in admins[0][1])
        con.close()

        secure_text = "\n".join(path.read_text(encoding="utf-8", errors="replace") for path in sorted(migration_dir.glob("*.js")))
        shim = (ROOT / "artifacts" / "web" / "src" / "lib" / "pocketbaseClient.js").read_text(encoding="utf-8", errors="replace")
        check("secure migrations contain no owner-domain account names", "@starksglobalgroup.net" not in secure_text)
        check("secure migrations contain no hard-coded credential assignments", "setPassword(\"" not in secure_text and "PB_REFERENCE_ADMIN_PASSWORD=\"" not in secure_text)
        check("active frontend shim remains REST compatibility layer", "SBEP REST API" in shim and "data.db" not in shim and "pocketbase/pb_data" not in shim)

        process = subprocess.Popen(
            [str(binary), "serve", f"--http=127.0.0.1:{port}", f"--dir={data_dir}", f"--hooksDir={hooks}", "--hooksWatch=false", "--encryptionEnv=PB_ENCRYPTION_KEY"],
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        healthy = False
        for _ in range(80):
            if process.poll() is not None:
                break
            status, _ = request(base, "GET", "/api/health")
            if status == 200:
                healthy = True
                break
            time.sleep(0.15)
        check("disposable server starts", healthy)

        if healthy:
            status, tools = request(base, "GET", "/api/collections/tools/records?perPage=5")
            check("public browse tools workflow", status == 200 and any(item.get("name") == "SYNTHETIC Reference Tool" for item in tools.get("items", [])), f"status={status}")
            status, blueprints = request(base, "GET", "/api/collections/blueprints/records?perPage=5")
            check("public browse blueprints workflow", status == 200 and any(item.get("slug") == "synthetic-reference-blueprint" for item in blueprints.get("items", [])), f"status={status}")
            status, updates = request(base, "GET", "/api/collections/updates/records?perPage=5")
            check("public browse updates workflow", status == 200 and any(item.get("title") == "SYNTHETIC Reference Update" for item in updates.get("items", [])), f"status={status}")
            status, feed = request(base, "GET", "/api/collections/ai_feed_posts/records?perPage=5")
            check("published feed workflow", status == 200 and any(item.get("slug") == "synthetic-reference-feed-post" for item in feed.get("items", [])), f"status={status}")
            status, _ = request(base, "POST", "/api/collections/tools/records", {"name": "anonymous-should-fail", "description": "anonymous-should-fail", "category": "AI Software"})
            check("anonymous tool creation rejected", status in {400, 401, 403, 404}, f"status={status}")
            contact_body = {"fullName": "SYNTHETIC Contact Validator", "email": "reference-contact@test.internal", "subject": "Synthetic validation", "message": "Synthetic workflow validation only; no real person or customer."}
            status, contact = request(base, "POST", "/api/collections/contact_submissions/records", contact_body)
            check("public contact submission workflow", status == 200 and bool(contact.get("id")), f"status={status}")
            status, anonymous_contacts = request(base, "GET", "/api/collections/contact_submissions/records?perPage=5")
            anonymous_contact_items = anonymous_contacts.get("items", []) if isinstance(anonymous_contacts, dict) else []
            check("anonymous contact submission records not exposed", status in {400, 401, 403, 404} or (status == 200 and len(anonymous_contact_items) == 0), f"status={status},items={len(anonymous_contact_items)}")
            status, auth = request(base, "POST", "/api/collections/_superusers/auth-with-password", {"identity": ADMIN_EMAIL, "password": ADMIN_PASSWORD})
            token = auth.get("token", "")
            check("secure admin authentication workflow", status == 200 and bool(token), f"status={status}")
            status, contacts = request(base, "GET", "/api/collections/contact_submissions/records?perPage=5", token=token)
            check("authorized admin can review contact submissions", status == 200 and len(contacts.get("items", [])) >= 1, f"status={status}")
            status, created_tool = request(base, "POST", "/api/collections/tools/records", {"name": "SYNTHETIC Admin Created Tool", "description": "Synthetic authorized workflow validation.", "category": "AI Software"}, token=token)
            check("authorized admin create-tool workflow", status == 200 and bool(created_tool.get("id")), f"status={status}")
    except Exception as exc:
        check("validation completed without harness exception", False, str(exc))
    finally:
        if process and process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
        if args.keep_tmp:
            print(f"secure-pocketbase-validation: retained disposable runtime at {tmp}")
        else:
            shutil.rmtree(tmp, ignore_errors=True)

    passed = sum(1 for item in results if item["passed"])
    report = {
        "validation": "PASS" if passed == len(results) else "FAIL",
        "passed": passed,
        "failed": len(results) - passed,
        "rawCredentialValuesIncluded": False,
        "disposableRuntimeRetained": bool(args.keep_tmp),
        "checks": results,
    }
    rendered = json.dumps(report, indent=2)
    if args.output_json:
        Path(args.output_json).write_text(rendered + "\n", encoding="utf-8")
    print(rendered)
    return 0 if report["validation"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
