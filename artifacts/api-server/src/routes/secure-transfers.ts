import { Router, type IRouter } from "express";
import { z } from "zod/v4";
import { isAdminRole, requireAuthActive } from "../lib/auth";
import { decide } from "../lib/ash-control/policy";
import { serialize } from "../lib/serialize";
import { omegaServiceError } from "../lib/omega-workforce";
import {
  acceptSecureTransfer,
  authorizeSecureTransfer,
  completeSecureTransfer,
  completeTransferDataRoom,
  confirmSecureTransferNegotiation,
  disputeSecureTransfer,
  executeSecureAssetTransfer,
  getSecureTransfer,
  grantTransferDataRoom,
  initiateSecureTransfer,
  prepareSecureTransfer,
  recordTransferAgreement,
  recordTransferRefund,
  recoverSecureTransfer,
  resolveSecureTransferDispute,
  rotateTransferAccess,
  secureTransferMetadata,
  verifySecureTransfer,
  verifyTransferPayment,
} from "../lib/secure-transfers";

const router: IRouter = Router();
const bodySchema = z.record(z.string(), z.unknown());

async function handle(req: any, res: any, fn: (userId: number) => Promise<unknown>, mutate = false, authenticatedUserId?: number): Promise<void> {
  const userId = authenticatedUserId ?? await requireAuthActive(req, res);
  if (userId === null) return;
  if (mutate) {
    const control = await decide({ userId, businessId: null, kind: "build", interactive: true, clientTool: true });
    if (control.decision !== "allow") {
      res.status(403).json({ error: "ASH Control does not allow this", reason: control.reason });
      return;
    }
  }
  try {
    const value = await fn(userId) as Record<string, unknown>;
    const statusCode = Number.isInteger(value?.statusCode) ? Number(value.statusCode) : 200;
    const body = { ...(value ?? {}) };
    delete body.statusCode;
    res.status(statusCode).json(serialize(body));
  } catch (error) {
    const service = omegaServiceError(error);
    if (service) res.status(service.status).json({ error: service.error });
    else {
      console.error("Secure transfer route error", error);
      res.status(500).json({ error: "Internal server error" });
    }
  }
}

async function mutation(req: any, res: any, fn: (userId: number, input: Record<string, unknown>) => Promise<unknown>): Promise<void> {
  const authUserId = await requireAuthActive(req, res);
  if (authUserId === null) return;
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") });
    return;
  }
  await handle(req, res, (userId) => fn(userId, parsed.data), true, authUserId);
}

function adminOnly(req: any, res: any): boolean {
  const caller = (req as any).activeAuthCaller as { role?: string } | undefined;
  if (!isAdminRole(caller?.role ?? "")) {
    res.status(403).json({ error: "Administrator access required" });
    return false;
  }
  return true;
}

router.get("/transfers/metadata", async (req, res): Promise<void> => {
  await handle(req, res, async () => secureTransferMetadata());
});

router.post("/transfers", async (req, res): Promise<void> => {
  await mutation(req, res, async (userId, input) => {
    const result = await initiateSecureTransfer(userId, input);
    return { ...result, statusCode: result.duplicate ? 200 : 201 };
  });
});

router.get("/transfers/:transferId", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getSecureTransfer(userId, req.params.transferId));
});

router.post("/transfers/:transferId/verify", async (req, res): Promise<void> => {
  await mutation(req, res, (userId) => verifySecureTransfer(userId, req.params.transferId));
});

router.post("/transfers/:transferId/confirm-negotiation", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => confirmSecureTransferNegotiation(userId, req.params.transferId, input));
});

router.post("/transfers/:transferId/data-room/grant", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => grantTransferDataRoom(userId, req.params.transferId, input));
});

router.post("/transfers/:transferId/data-room/complete", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => completeTransferDataRoom(userId, req.params.transferId, input));
});

router.post("/transfers/:transferId/authorize", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => authorizeSecureTransfer(userId, req.params.transferId, input));
});

router.post("/transfers/:transferId/agreement", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => recordTransferAgreement(userId, req.params.transferId, input));
});

router.post("/transfers/:transferId/verify-payment", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => verifyTransferPayment(userId, req.params.transferId, input));
});

router.post("/transfers/:transferId/refund", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => recordTransferRefund(userId, req.params.transferId, input));
});

router.post("/transfers/:transferId/prepare", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => prepareSecureTransfer(userId, req.params.transferId, input));
});

router.post("/transfers/:transferId/execute-asset-transfer", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => executeSecureAssetTransfer(userId, req.params.transferId, input));
});

router.post("/transfers/:transferId/rotate-access", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => rotateTransferAccess(userId, req.params.transferId, input));
});

router.post("/transfers/:transferId/accept", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => acceptSecureTransfer(userId, req.params.transferId, input));
});

router.post("/transfers/:transferId/complete", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => completeSecureTransfer(userId, req.params.transferId, input));
});

router.post("/transfers/:transferId/recover", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => recoverSecureTransfer(userId, req.params.transferId, input));
});

router.post("/transfers/:transferId/dispute", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => disputeSecureTransfer(userId, req.params.transferId, input));
});

router.post("/transfers/:transferId/resolve-dispute", async (req, res): Promise<void> => {
  const authUserId = await requireAuthActive(req, res);
  if (authUserId === null || !adminOnly(req, res)) return;
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid transfer dispute resolution input" });
    return;
  }
  await handle(req, res, (userId) => resolveSecureTransferDispute(userId, req.params.transferId, parsed.data, true), true, authUserId);
});

export default router;
