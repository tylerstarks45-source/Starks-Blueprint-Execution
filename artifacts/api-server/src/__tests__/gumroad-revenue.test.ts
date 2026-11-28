import { afterEach, expect, it, vi } from "vitest";
import { GumroadProvider } from "../lib/revenue/gumroad-provider";

afterEach(() => vi.unstubAllGlobals());
const sale = { id: "first", price: 1000, currency: "usd", created_at: "2026-01-01T00:00:00Z" };

it("retains provider cents and currency, follows cursors and revisits old sales", async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ success: true, sales: [sale], next_page_url: "/v2/sales?page_key=second" }))
    .mockResolvedValueOnce(Response.json({ success: true, sales: [{ ...sale, id: "second", currency: "eur", refunded: true }] }));
  vi.stubGlobal("fetch", fetcher);
  const result = await new GumroadProvider().fetchTransactions({ gumroad_access_token: "sandbox" }, new Date("2026-11-01"));
  expect(result.ok).toBe(true);
  expect(result.transactions).toMatchObject([{ amountCents: 1000, currency: "usd" }, { amountCents: 0, currency: "eur" }]);
  expect(new URL(fetcher.mock.calls[1]![0]).searchParams.get("page_key")).toBe("second");
});

it("holds partial refunds and unknown currencies out of verified USD revenue, and identifies test sales", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ success: true, sales: [
    { ...sale, partially_refunded: true }, { ...sale, id: "test", test: true }, { ...sale, id: "foreign", currency: undefined },
  ] })));
  const result = await new GumroadProvider().fetchTransactions({ gumroad_access_token: "sandbox" });
  expect(result.transactions).toMatchObject([{ disposition: "unreconciled" }, { disposition: "test" }, { currency: "unknown" }]);
});

it("restores sale revenue when Gumroad reports a won dispute, unless it was refunded", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ success: true, sales: [
    { ...sale, id: "open", chargedback: true, disputed: true },
    { ...sale, id: "won", chargedback: true, disputed: true, dispute_won: true },
    { ...sale, id: "refunded", chargedback: true, dispute_won: true, refunded: true },
  ] })));
  const result = await new GumroadProvider().fetchTransactions({ gumroad_access_token: "sandbox" });
  expect(result.ok).toBe(true);
  expect(result.transactions.map(tx => tx.amountCents)).toEqual([0, 1000, 0]);
});

it("fails a repeated pagination cursor without declaring a complete import", async () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ success: true, sales: [sale], next_page_key: "same" })));
  expect(await new GumroadProvider().fetchTransactions({ gumroad_access_token: "sandbox" })).toMatchObject({ ok: false, error: expect.stringContaining("repeated") });
});
