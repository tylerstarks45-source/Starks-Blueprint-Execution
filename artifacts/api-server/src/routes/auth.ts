import { Router, type IRouter } from "express";
import rateLimit from "express-rate-limit";
import { db } from "@workspace/db";
import { usersTable, referralCodesTable, referralEventsTable, whiteLabelConfigsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import crypto from "crypto";
import { adjustCredits, SIGNUP_GRANT } from "../lib/credits";
import { rolloutAllowsEmail, testerNeedsVerification } from "../lib/rollout";
import { getActiveCallerPayload, verifyActiveToken } from "../lib/auth";
import {
  sendPasswordResetEmail,
  sendEmailVerification,
  sendWelcomeEmail,
} from "../lib/email";
import { notifyUser } from "../lib/notify";

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts. Please try again in 15 minutes." },
});

const resetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many password reset requests. Please try again later." },
});

const bootstrapLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many bootstrap attempts. Please try again in 15 minutes." },
});

const router: IRouter = Router();

if (!process.env["SESSION_SECRET"]) {
  throw new Error("SESSION_SECRET environment variable must be set — refusing to start without a signing key.");
}
const JWT_SECRET = process.env["SESSION_SECRET"];
const JWT_EXPIRY = "7d";

const LoginInput = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const RegisterInput = z.object({
  email: z.string().email(),
  password: z.string().min(8, "Password must be at least 8 characters"),
  name: z.string().optional(),
  referralCode: z.string().max(20).optional(),
});

const ResetRequestInput = z.object({
  email: z.string().email(),
});

// C-04 fix: tokenVersion is embedded in the JWT so the server can check it
// against the DB on each authenticated request. Incrementing token_version
// in the DB (e.g. on logout) invalidates all previously issued tokens for
// that user — even tokens that have not yet expired.
function signToken(userId: number, email: string, role: string, tokenVersion: number) {
  return jwt.sign({ sub: userId, email, role, tokenVersion }, JWT_SECRET, { expiresIn: JWT_EXPIRY });
}

function userResponse(user: typeof usersTable.$inferSelect) {
  return {
    id: String(user.id),
    email: user.email,
    name: user.name,
    role: user.role ?? "USER",
    membershipStatus: user.membershipStatus,
    membershipTier: user.membershipTier,
    creditsBalance: user.creditsBalance ?? 0,
    walletBalance: user.walletBalance ?? 0,
    onboardingCompleted: user.onboardingCompleted ?? false,
    createdAt: user.createdAt,
    notifyRevenue: user.notifyRevenue ?? true,
    notifyMilestone: user.notifyMilestone ?? true,
    notifyBuild: user.notifyBuild ?? true,
    notifyPlatform: user.notifyPlatform ?? true,
  };
}

// POST /api/auth/register
router.post("/auth/register", authLimiter, async (req, res) => {
  const parsed = RegisterInput.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid input", details: parsed.error.issues });
  }

  const { email: rawEmail, password, name, referralCode } = parsed.data;
  const email = rawEmail.toLowerCase().trim();
  if (!rolloutAllowsEmail(email)) {
    return res.status(403).json({ error: "Signup opens with the public launch.", code: "rollout_closed" });
  }

  const existing = await db.select().from(usersTable).where(eq(usersTable.email, email)).limit(1);
  if (existing.length > 0) {
    return res.status(409).json({ error: "An account with this email already exists." });
  }

  const passwordHash = await bcrypt.hash(password, 12);

  const [newUser] = await db.insert(usersTable).values({
    email,
    passwordHash,
    name: name || null,
    role: "USER",
    membershipTier: "free",
    membershipStatus: "active",
  }).returning();

  const balance = await adjustCredits(newUser.id, SIGNUP_GRANT, "signup_grant", {
    reason: "Welcome credits",
  });

  // Generate email verification token
  const verifyRaw = crypto.randomBytes(32).toString("hex");
  const verifyHash = crypto.createHash("sha256").update(verifyRaw).digest("hex");
  const verifyExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
  await db.update(usersTable)
    .set({ emailVerifyToken: verifyHash, emailVerifyExpiry: verifyExpiry })
    .where(eq(usersTable.id, newUser.id));

  // Process referral attribution — fire-and-forget, never block the response
  if (referralCode) {
    (async () => {
      try {
        const [refCodeRow] = await db
          .select()
          .from(referralCodesTable)
          .where(eq(referralCodesTable.code, referralCode.toUpperCase()));
        if (refCodeRow && refCodeRow.userId !== newUser.id) {
          await db.insert(referralEventsTable).values({
            referrerId: refCodeRow.userId,
            referredUserId: newUser.id,
            eventType: "signup",
            creditsAwarded: 0,
          });
        }
      } catch (err) {
        req.log.warn({ err, referralCode }, "Failed to record referral signup event");
      }
    })();
  }

  // Auto-generate a referral code for the new user (fire-and-forget)
  ;(async () => {
    try {
      const { getOrCreateReferralCode } = await import("./referrals");
      await getOrCreateReferralCode(newUser.id);
    } catch {}
  })();

  // Resolve agency white-label brand from Origin/Referer header (if registering via a custom domain)
  let wlBrandName: string | null = null;
  try {
    const origin = req.headers.origin ?? req.headers.referer ?? "";
    if (origin) {
      const hostname = origin.replace(/^https?:\/\//i, "").split("/")[0].split(":")[0].toLowerCase();
      const knownPlatformHosts = ["starksglobalgroup.net", "replit.app", "replit.dev", "localhost"];
      const isPlatformHost = knownPlatformHosts.some(h => hostname === h || hostname.endsWith(`.${h}`));
      if (!isPlatformHost && hostname) {
        const [wlRow] = await db
          .select({ brandName: whiteLabelConfigsTable.brandName })
          .from(whiteLabelConfigsTable)
          .where(eq(whiteLabelConfigsTable.customDomain, hostname))
          .limit(1);
        if (wlRow?.brandName) wlBrandName = wlRow.brandName;
      }
    }
  } catch {
    // Non-blocking — fall back to platform brand
  }

  // Send emails fire-and-forget (never block the response).
  // Note: sendEmailVerification / sendWelcomeEmail resolve `false` (not reject)
  // on send failure, so we check the boolean AND handle unexpected rejections.
  sendEmailVerification(newUser.email, verifyRaw, wlBrandName)
    .then((sent) => {
      if (!sent) {
        req.log.warn({ userId: newUser.id }, "Email verification send returned false — delivery likely failed");
      }
    })
    .catch((err: unknown) => {
      req.log.warn({ err, userId: newUser.id }, "Email verification send threw unexpectedly");
    });

  const notifyEmailFailed = (): void => {
    notifyUser({
      userId: newUser.id,
      notificationType: "warn",
      title: "Welcome email not delivered",
      message: "We couldn't send your welcome email. Your account is fully active — this is just a delivery notice.",
      linkUrl: "/dashboard",
      dedupeKey: `welcome_email_failed_${newUser.id}`,
    }).catch(() => {});
  };
  sendWelcomeEmail(newUser.email, name || "", wlBrandName)
    .then((sent) => {
      if (!sent) {
        req.log.warn({ userId: newUser.id }, "Welcome email send returned false — delivery likely failed");
        notifyEmailFailed();
      }
    })
    .catch((err: unknown) => {
      req.log.warn({ err, userId: newUser.id }, "Welcome email send threw unexpectedly");
      notifyEmailFailed();
    });

  if (testerNeedsVerification(newUser)) {
    return res.status(201).json({ verificationRequired: true, user: userResponse({ ...newUser, creditsBalance: balance }) });
  }

  const token = signToken(newUser.id, newUser.email, newUser.role ?? "USER", newUser.tokenVersion ?? 1);

  return res.status(201).json({ token, user: userResponse({ ...newUser, creditsBalance: balance }) });
});

// POST /api/auth/login
router.post("/auth/login", authLimiter, async (req, res) => {
  const parsed = LoginInput.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid credentials." });
  }

  const { email: rawEmail, password } = parsed.data;
  const email = rawEmail.toLowerCase().trim();

  const users = await db.select().from(usersTable).where(eq(usersTable.email, email)).limit(1);
  if (users.length === 0) {
    return res.status(401).json({ error: "Invalid email or password." });
  }

  const user = users[0];

  if (!user.passwordHash) {
    return res.status(401).json({ error: "Account not set up for password login." });
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    return res.status(401).json({ error: "Invalid email or password." });
  }

  if (!user.active) {
    return res.status(403).json({ error: "Account is deactivated." });
  }

  if (testerNeedsVerification(user)) {
    return res.status(403).json({ error: "Verify your email to sign in before the public launch.", code: "email_unverified" });
  }

  const token = signToken(user.id, user.email, user.role ?? "USER", user.tokenVersion ?? 1);

  return res.json({ token, user: userResponse(user) });
});

// GET /api/auth/me
router.get("/auth/me", async (req, res) => {
  const authHeader = req.headers["authorization"];
  if (!authHeader?.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Not authenticated." });
  }

  const token = authHeader.slice(7);
  const userId = await verifyActiveToken(token);
  if (userId === null) {
    return res.status(401).json({ error: "Invalid, expired, or revoked token." });
  }

  const users = await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1);

  if (users.length === 0) {
    return res.status(404).json({ error: "User not found." });
  }

  return res.json({ user: userResponse(users[0]) });
});

// POST /api/auth/logout — C-04 fix: increment token_version to revoke all
// existing tokens for this user. Future requests with the old token will fail
// the version check in getActiveCallerPayload, even before expiry.
router.post("/auth/logout", async (req, res) => {
  const authHeader = req.headers["authorization"];
  if (authHeader?.startsWith("Bearer ")) {
    try {
      const payload = jwt.verify(authHeader.slice(7), JWT_SECRET) as jwt.JwtPayload;
      const userId = Number(payload["sub"]);
      if (Number.isFinite(userId) && userId > 0) {
        await db
          .update(usersTable)
          .set({ tokenVersion: sql`token_version + 1` })
          .where(eq(usersTable.id, userId));
      }
    } catch {
      // Expired/invalid token on logout — still succeed; the token is already dead
    }
  }
  res.json({ success: true });
});

// POST /api/auth/request-reset
router.post("/auth/request-reset", resetLimiter, async (req, res) => {
  const parsed = ResetRequestInput.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid email." });
  }

  const GENERIC = { success: true, message: "If an account exists, a reset link will be sent." };

  const users = await db.select().from(usersTable).where(eq(usersTable.email, parsed.data.email)).limit(1);
  if (users.length === 0) {
    // Always return the same response to prevent account-existence enumeration.
    return res.json(GENERIC);
  }

  // Generate a random token; store only its SHA-256 hash in the DB so that
  // a database read alone cannot be used to reset any account.
  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  const expiry = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

  await db.update(usersTable)
    .set({ resetToken: tokenHash, resetTokenExpiry: expiry })
    .where(eq(usersTable.email, parsed.data.email));

  // Log only safe metadata — never log the raw token or the full reset URL.
  req.log.info({ emailFingerprint: emailFingerprint(parsed.data.email.toLowerCase().trim()), tokenExpiry: expiry.toISOString() }, "Password reset requested");

  // Send password reset email — fire-and-forget so response is always fast
  sendPasswordResetEmail(parsed.data.email, rawToken).catch(() => {});
  return res.json(GENERIC);
});

// POST /api/auth/reset-password
const ResetPasswordInput = z.object({
  token: z.string().min(1),
  password: z.string().min(8, "Password must be at least 8 characters"),
});

router.post("/auth/reset-password", async (req, res) => {
  const parsed = ResetPasswordInput.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid input." });
  }

  // Hash the incoming raw token and look up the stored hash — never compare plaintext tokens.
  const tokenHash = crypto.createHash("sha256").update(parsed.data.token).digest("hex");
  const users = await db.select().from(usersTable)
    .where(eq(usersTable.resetToken, tokenHash)).limit(1);

  if (users.length === 0) {
    return res.status(400).json({ error: "Invalid or expired reset link. Please request a new one." });
  }

  const user = users[0];
  if (!user.resetTokenExpiry || user.resetTokenExpiry < new Date()) {
    return res.status(400).json({ error: "This reset link has expired. Please request a new one." });
  }

  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  await db.update(usersTable)
    .set({ passwordHash, resetToken: null, resetTokenExpiry: null })
    .where(eq(usersTable.id, user.id));

  req.log.info({ userId: user.id }, "Password reset completed");
  return res.json({ success: true, message: "Password updated. You can now log in." });
});

// GET /api/auth/verify-email?token=X
router.get("/auth/verify-email", async (req, res) => {
  const token = req.query["token"] as string | undefined;
  if (!token) return res.status(400).json({ error: "Missing verification token." });

  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const users = await db.select().from(usersTable)
    .where(eq(usersTable.emailVerifyToken, tokenHash)).limit(1);

  if (users.length === 0) {
    return res.status(400).json({ error: "Invalid or already-used verification link." });
  }

  const user = users[0];
  if (!user.emailVerifyExpiry || user.emailVerifyExpiry < new Date()) {
    return res.status(400).json({ error: "Verification link has expired. Please sign up again or contact support." });
  }

  await db.update(usersTable)
    .set({ emailVerified: true, emailVerifyToken: null, emailVerifyExpiry: null })
    .where(eq(usersTable.id, user.id));

  req.log.info({ userId: user.id }, "Email verified");
  return res.json({ success: true, message: "Email verified successfully. You can now log in." });
});

// POST /api/auth/resend-verification
router.post("/auth/resend-verification", resetLimiter, async (req, res) => {
  const parsed = ResetRequestInput.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid email." });

  const GENERIC = { success: true, message: "If an unverified account exists, a new link will be sent." };

  const users = await db.select().from(usersTable)
    .where(eq(usersTable.email, parsed.data.email)).limit(1);
  if (users.length === 0 || users[0].emailVerified) return res.json(GENERIC);

  const verifyRaw = crypto.randomBytes(32).toString("hex");
  const verifyHash = crypto.createHash("sha256").update(verifyRaw).digest("hex");
  const verifyExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await db.update(usersTable)
    .set({ emailVerifyToken: verifyHash, emailVerifyExpiry: verifyExpiry })
    .where(eq(usersTable.id, users[0].id));

  sendEmailVerification(parsed.data.email, verifyRaw).catch(() => {});
  return res.json(GENERIC);
});

// POST /api/auth/admin-bootstrap
// One-time emergency endpoint to reset a user's password and/or role.
// Completely disabled unless explicitly enabled with strong environment configuration.
// Protected by the token — NEVER remove this check.
const BootstrapInput = z.object({
  email: z.string().email(),
  newPassword: z.string().min(8),
  role: z.enum(["USER", "ADMIN", "SUPER_ADMIN", "FOUNDER_ADMIN"]).optional(),
  confirmPrivilegedRoleAssignment: z.boolean().optional(),
});

function envEnabled(name: string) {
  return process.env[name]?.trim().toLowerCase() === "true";
}

function adminBootstrapEnabled() {
  const token = process.env["ADMIN_BOOTSTRAP_TOKEN"];
  if (!token || token.length < 32) return false;
  if (!envEnabled("ADMIN_BOOTSTRAP_ENABLED")) return false;
  if (process.env["NODE_ENV"] === "production" && !envEnabled("ADMIN_BOOTSTRAP_ALLOW_PRODUCTION")) return false;
  return true;
}

function safeTokenEqual(provided: string, expected: string) {
  const providedHash = crypto.createHash("sha256").update(provided).digest();
  const expectedHash = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(providedHash, expectedHash);
}

function emailFingerprint(email: string) {
  return crypto.createHash("sha256").update(email).digest("hex").slice(0, 16);
}

router.post("/auth/change-password", async (req, res) => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;

  const ChangePasswordInput = z.object({
    currentPassword: z.string().min(1, "Current password is required."),
    newPassword: z.string().min(8, "New password must be at least 8 characters."),
  });

  const parsed = ChangePasswordInput.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid input." });
  }

  const users = await db.select().from(usersTable).where(eq(usersTable.id, caller.id)).limit(1);
  if (users.length === 0) return res.status(404).json({ error: "User not found." });

  const user = users[0];
  if (!user.passwordHash) return res.status(400).json({ error: "Account uses external auth." });

  const valid = await bcrypt.compare(parsed.data.currentPassword, user.passwordHash);
  if (!valid) return res.status(400).json({ error: "Current password is incorrect." });

  const passwordHash = await bcrypt.hash(parsed.data.newPassword, 12);
  await db.update(usersTable).set({ passwordHash }).where(eq(usersTable.id, caller.id));

  req.log.info({ userId: caller.id }, "Password changed via settings");
  return res.json({ success: true, message: "Password updated successfully." });
});

// ── POST /api/auth/push-token — store Expo push token ─────────────────────────
router.post("/auth/push-token", async (req, res) => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;

  const parsed = z.object({ expoPushToken: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid push token." });

  const token = parsed.data.expoPushToken;
  if (!token.startsWith("ExponentPushToken[") && !token.startsWith("ExpoPushToken[")) {
    return res.status(400).json({ error: "Invalid Expo push token format." });
  }

  await db.update(usersTable).set({ expoPushToken: token }).where(eq(usersTable.id, caller.id));
  req.log.info({ userId: caller.id }, "Expo push token registered");
  return res.json({ success: true });
});

// ── PATCH /api/auth/notification-prefs ────────────────────────────────────────
router.patch("/auth/notification-prefs", async (req, res) => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;

  const parsed = z.object({
    notifyRevenue: z.boolean().optional(),
    notifyMilestone: z.boolean().optional(),
    notifyBuild: z.boolean().optional(),
    notifyPlatform: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input." });

  const updates: Partial<typeof usersTable.$inferInsert> = {};
  if (parsed.data.notifyRevenue !== undefined) updates.notifyRevenue = parsed.data.notifyRevenue;
  if (parsed.data.notifyMilestone !== undefined) updates.notifyMilestone = parsed.data.notifyMilestone;
  if (parsed.data.notifyBuild !== undefined) updates.notifyBuild = parsed.data.notifyBuild;
  if (parsed.data.notifyPlatform !== undefined) updates.notifyPlatform = parsed.data.notifyPlatform;

  if (Object.keys(updates).length === 0) return res.json({ success: true });

  await db.update(usersTable).set(updates).where(eq(usersTable.id, caller.id));
  return res.json({ success: true });
});

router.post("/auth/admin-bootstrap", (req, res, next) => {
  const bootstrapToken = process.env["ADMIN_BOOTSTRAP_TOKEN"];
  if (!bootstrapToken || !adminBootstrapEnabled()) return next();
  return bootstrapLimiter(req, res, next);
}, async (req, res) => {
  const bootstrapToken = process.env["ADMIN_BOOTSTRAP_TOKEN"];
  if (!bootstrapToken || !adminBootstrapEnabled()) {
    return res.status(404).json({ error: "Not found." });
  }

  const authHeader = req.headers["authorization"];
  const provided = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!provided || !safeTokenEqual(provided, bootstrapToken)) {
    req.log.warn({ event: "admin-bootstrap-unauthorized" }, "Admin bootstrap unauthorized attempt");
    return res.status(401).json({ error: "Unauthorized." });
  }

  const parsed = BootstrapInput.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid input." });
  }

  const { email, newPassword, role, confirmPrivilegedRoleAssignment } = parsed.data;
  if (role && role !== "USER" && confirmPrivilegedRoleAssignment !== true) {
    return res.status(400).json({ error: "Privileged role assignment requires confirmPrivilegedRoleAssignment=true." });
  }
  const normalizedEmail = email.toLowerCase().trim();

  const users = await db.select({ id: usersTable.id, email: usersTable.email })
    .from(usersTable).where(eq(usersTable.email, normalizedEmail)).limit(1);

  if (users.length === 0) {
    return res.status(404).json({ error: "User not found." });
  }

  const passwordHash = await bcrypt.hash(newPassword, 12);
  const updateData = {
    passwordHash,
    resetToken: null,
    resetTokenExpiry: null,
    tokenVersion: sql`token_version + 1`,
    ...(role ? { role } : {}),
  };

  await db.update(usersTable).set(updateData).where(eq(usersTable.id, users[0].id));

  req.log.info({ userId: users[0].id, emailFingerprint: emailFingerprint(normalizedEmail), roleSet: role ?? "unchanged", sessionsInvalidated: true }, "Admin bootstrap: user updated");
  return res.json({ success: true, roleSet: role ?? "unchanged", sessionsInvalidated: true });
});

export default router;
