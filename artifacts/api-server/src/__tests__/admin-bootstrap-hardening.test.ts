import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { eq } from "drizzle-orm";

vi.mock("../lib/openrouter", () => ({ complete: vi.fn(), streamCompletion: vi.fn() }));

const BOOTSTRAP_ENV_KEYS = [
  "ADMIN_BOOTSTRAP_TOKEN",
  "ADMIN_BOOTSTRAP_ENABLED",
  "ADMIN_BOOTSTRAP_ALLOW_PRODUCTION",
  "NODE_ENV",
] as const;

const strongToken = "test-only-bootstrap-token-32-chars-minimum";
const originalEnv = new Map<string, string | undefined>();

let app: typeof import("../app").default;
let userId: number;
let email: string;

function restoreBootstrapEnv() {
  for (const key of BOOTSTRAP_ENV_KEYS) {
    const value = originalEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function enableBootstrap() {
  process.env["ADMIN_BOOTSTRAP_TOKEN"] = strongToken;
  process.env["ADMIN_BOOTSTRAP_ENABLED"] = "true";
  process.env["ADMIN_BOOTSTRAP_ALLOW_PRODUCTION"] = "true";
  process.env["NODE_ENV"] = "test";
}

beforeAll(async () => {
  for (const key of BOOTSTRAP_ENV_KEYS) originalEnv.set(key, process.env[key]);
  app = (await import("../app")).default;
  const { db, usersTable } = await import("@workspace/db");
  email = `bootstrap_hardening_${Date.now()}@test.internal`;
  const passwordHash = await bcrypt.hash("Old-Test-Password-123", 4);
  const [user] = await db.insert(usersTable).values({
    email,
    passwordHash,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    tokenVersion: 1,
  }).returning({ id: usersTable.id });
  userId = user.id;
}, 120_000);

afterEach(() => {
  restoreBootstrapEnv();
});

afterAll(async () => {
  const { db, usersTable } = await import("@workspace/db");
  await db.delete(usersTable).where(eq(usersTable.id, userId));
  restoreBootstrapEnv();
});

describe("admin bootstrap hardening", () => {
  it("is hidden unless explicitly enabled with a strong token", async () => {
    delete process.env["ADMIN_BOOTSTRAP_TOKEN"];
    delete process.env["ADMIN_BOOTSTRAP_ENABLED"];
    let res = await request(app).post("/api/auth/admin-bootstrap").send({ email, newPassword: "x".repeat(12) });
    expect(res.status).toBe(404);

    process.env["ADMIN_BOOTSTRAP_TOKEN"] = strongToken;
    delete process.env["ADMIN_BOOTSTRAP_ENABLED"];
    res = await request(app).post("/api/auth/admin-bootstrap").send({ email, newPassword: "x".repeat(12) });
    expect(res.status).toBe(404);

    process.env["ADMIN_BOOTSTRAP_TOKEN"] = "weak";
    process.env["ADMIN_BOOTSTRAP_ENABLED"] = "true";
    res = await request(app).post("/api/auth/admin-bootstrap").send({ email, newPassword: "x".repeat(12) });
    expect(res.status).toBe(404);
  });

  it("does not spend shared login quota while disabled", async () => {
    delete process.env["ADMIN_BOOTSTRAP_TOKEN"];
    delete process.env["ADMIN_BOOTSTRAP_ENABLED"];
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const res = await request(app).post("/api/auth/admin-bootstrap").send({ email, newPassword: "x".repeat(12) });
      expect(res.status).toBe(404);
    }
  });

  it("fails closed in production without an explicit production override", async () => {
    process.env["ADMIN_BOOTSTRAP_TOKEN"] = strongToken;
    process.env["ADMIN_BOOTSTRAP_ENABLED"] = "true";
    process.env["NODE_ENV"] = "production";
    delete process.env["ADMIN_BOOTSTRAP_ALLOW_PRODUCTION"];

    const res = await request(app).post("/api/auth/admin-bootstrap").send({ email, newPassword: "x".repeat(12) });
    expect(res.status).toBe(404);
  });

  it("rejects wrong-length bearer tokens with 401 rather than a timing comparison error", async () => {
    enableBootstrap();
    const res = await request(app)
      .post("/api/auth/admin-bootstrap")
      .set("Authorization", "Bearer short")
      .send({ email, newPassword: "x".repeat(12) });
    expect(res.status).toBe(401);
  });

  it("resets a password, invalidates existing sessions, and does not echo the email", async () => {
    enableBootstrap();
    const oldToken = jwt.sign({ sub: userId, email, role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!);
    const replacement = "Replacement-Test-Password-123";
    const res = await request(app)
      .post("/api/auth/admin-bootstrap")
      .set("Authorization", `Bearer ${strongToken}`)
      .send({ email, newPassword: replacement });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, sessionsInvalidated: true, roleSet: "unchanged" });
    expect(res.body.email).toBeUndefined();

    const { db, usersTable } = await import("@workspace/db");
    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1);
    expect(user.tokenVersion).toBe(2);
    expect(await bcrypt.compare(replacement, user.passwordHash!)).toBe(true);

    const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${oldToken}`);
    expect(me.status).toBe(401);
  });

  it("requires explicit confirmation before assigning a privileged role", async () => {
    enableBootstrap();
    const denied = await request(app)
      .post("/api/auth/admin-bootstrap")
      .set("Authorization", `Bearer ${strongToken}`)
      .send({ email, newPassword: "Another-Test-Password-123", role: "ADMIN" });
    expect(denied.status).toBe(400);

    const confirmed = await request(app)
      .post("/api/auth/admin-bootstrap")
      .set("Authorization", `Bearer ${strongToken}`)
      .send({ email, newPassword: "Another-Test-Password-123", role: "ADMIN", confirmPrivilegedRoleAssignment: true });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.email).toBeUndefined();

    const { db, usersTable } = await import("@workspace/db");
    const [user] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
    expect(user.role).toBe("ADMIN");
  });
});
