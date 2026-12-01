import { Router, type IRouter } from "express";
import { z } from "zod";
import { getActiveCallerPayload } from "../lib/auth";
import { serialize } from "../lib/serialize";
import { discoverCapabilities, listCapabilityRequests, requestMissingCapabilities, dismissCapabilityRequest } from "../lib/capabilities";
import { slugifyKey } from "../lib/empire/business-types";

const router: IRouter = Router();

router.get("/capabilities", async (req, res): Promise<void> => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;
  const query = z.object({ businessId: z.coerce.number().int().positive().max(2147483647).optional(), q: z.string().max(160).optional() }).safeParse(req.query);
  if (!query.success) { res.status(400).json({ error: "Invalid capability search." }); return; }
  const result = await discoverCapabilities(caller.id, query.data.businessId ?? null, query.data.q);
  if ("error" in result) { res.status(404).json({ error: result.error }); return; }
  res.json({ capabilities: result.capabilities, requests: serialize(await listCapabilityRequests(caller.id)) });
});

router.post("/capability-requests", async (req, res): Promise<void> => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;
  const body = z.object({ capability: z.string().min(2).max(60), reason: z.string().max(500).optional() }).safeParse(req.body);
  const key = body.success ? slugifyKey(body.data.capability) : "";
  if (!body.success || !key) { res.status(400).json({ error: "Name the capability (2 to 60 characters)" }); return; }
  const created = await requestMissingCapabilities(caller.id, [key], { reason: body.data.reason });
  res.status(created.length ? 201 : 200).json({ created: serialize(created) });
});

router.post("/capability-requests/:id/dismiss", async (req, res): Promise<void> => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;
  const id = Number(req.params["id"]);
  const r = Number.isInteger(id) && id > 0 ? await dismissCapabilityRequest(caller.id, id) : null;
  if (!r) { res.status(404).json({ error: "Not found" }); return; }
  res.json(serialize(r));
});

export default router;
