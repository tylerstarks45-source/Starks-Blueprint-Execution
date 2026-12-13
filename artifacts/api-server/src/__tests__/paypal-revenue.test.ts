import { afterEach, expect, it, vi } from "vitest";
import { PayPalProvider } from "../lib/revenue/paypal-provider";

afterEach(() => vi.unstubAllGlobals());
const creds = { paypal_client_id: "sandbox", paypal_client_secret: "sandbox" };
const transaction = (id: string, code: string, amount: string) => ({
  transaction_info: { transaction_id: id, transaction_event_code: code, transaction_status: "S",
    transaction_amount: { value: amount, currency_code: "USD" }, transaction_initiation_date: "2026-01-01T00:00:00Z" },
});

it("paginates, keeps supported reversals and omits transfers and outgoing purchases", async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ access_token: "sandbox" }))
    .mockResolvedValueOnce(Response.json({ total_pages: 2, transaction_details: [
      transaction("receipt", "T0006", "10.00"), transaction("transfer", "T0400", "900.00"),
      transaction("outgoing", "T0007", "-5.00"), transaction("general", "T0000", "100.00"),
    ] }))
    .mockResolvedValueOnce(Response.json({ total_pages: 2, transaction_details: [
      transaction("refund", "T1107", "-2.00"), transaction("won", "T1202", "1.00"),
    ] }));
  vi.stubGlobal("fetch", fetcher);
  const since = new Date(Date.now() - 3600_000);
  const result = await new PayPalProvider().fetchTransactions(creds, since);
  expect(result).toMatchObject({ ok: true, transactions: [
    { externalId: "paypal_receipt", amountCents: 1000 }, { externalId: "paypal_refund", amountCents: -200 },
    { externalId: "paypal_won", amountCents: 100 },
  ] });
  expect(new URL(fetcher.mock.calls[2]![0]).searchParams.get("page")).toBe("2");
  expect(new Date(new URL(fetcher.mock.calls[1]![0]).searchParams.get("start_date")!).getTime()).toBe(since.getTime() - 86_400_000);
});

it("splits a long recovery window into provider-supported ranges", async () => {
  const fetcher = vi.fn().mockImplementation(async (url: string) =>
    Response.json(url.includes("/token") ? { access_token: "sandbox" } : { total_pages: 1, transaction_details: [] }));
  vi.stubGlobal("fetch", fetcher);
  expect((await new PayPalProvider().fetchTransactions(creds, new Date(Date.now() - 65 * 86_400_000))).ok).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(4);
  for (const [value] of fetcher.mock.calls.slice(1)) {
    const url = new URL(value);
    expect(new Date(url.searchParams.get("end_date")!).getTime() - new Date(url.searchParams.get("start_date")!).getTime()).toBeLessThanOrEqual(30 * 86_400_000);
  }
});
