import { expect, it, vi } from "vitest";

const list = vi.hoisted(() => vi.fn());
vi.mock("stripe", () => ({
  default: class {
    balanceTransactions = { list };
  },
}));

import { StripeRevenueProvider } from "../lib/revenue/stripe-provider";

it("imports signed receipt, reversal and fee amounts while excluding balance movements", async () => {
  const tx = (type: string, category: string, amount: number, fee = 0) => ({
    id: category, type, reporting_category: category, amount, fee,
    currency: "usd", status: "available", created: 1_700_000_000, description: null,
  });
  list.mockReset().mockResolvedValue({
    has_more: false,
    data: [
      tx("charge", "charge", 5000, 175),
      tx("refund", "refund", -2000),
      tx("payment_failure_refund", "charge_failure", -3000),
      tx("adjustment", "refund_failure", 2000),
      tx("adjustment", "dispute", -5000, 1500),
      tx("adjustment", "dispute_reversal", 5000, -1500),
      tx("refund", "partial_capture_reversal", -1000),
      tx("validation", "charge", 100),
      tx("payout", "payout", -8000),
      tx("stripe_fee", "fee", -450),
      tx("adjusted_for_overdraft_transaction", "dispute", 100),
    ],
  });

  const result = await new StripeRevenueProvider().fetchTransactions(
    { stripe_secret_key: "rk_test_x" }, new Date(1_700_000_000_500),
  );

  expect(result.ok).toBe(true);
  expect(result.transactions.every(transaction => transaction.disposition === "test")).toBe(true);
  expect(result.transactions.map(t => [t.externalId, t.amountCents, t.providerFeeCents])).toEqual([
    ["stripe_charge", 5000, 175],
    ["stripe_refund", -2000, 0],
    ["stripe_charge_failure", -3000, 0],
    ["stripe_refund_failure", 2000, 0],
    ["stripe_dispute", -5000, 1500],
    ["stripe_dispute_reversal", 5000, -1500],
    ["stripe_partial_capture_reversal", -1000, 0],
  ]);
  expect(list).toHaveBeenCalledExactlyOnceWith({ limit: 100, created: { gte: 1_700_000_000 - 86_400 } });
});

it("follows Stripe cursors beyond 20 pages", async () => {
  list.mockReset().mockImplementation(async ({ starting_after }) => {
    const page = starting_after ? Number(starting_after) + 1 : 1;
    return {
      has_more: page < 21,
      data: [{ id: String(page), type: "payment", reporting_category: "charge", amount: 100, fee: 3, currency: "usd", status: "available", created: 1_700_000_000 }],
    };
  });
  const result = await new StripeRevenueProvider().fetchTransactions({ stripe_secret_key: "sk_test_x" });
  expect(result.ok).toBe(true);
  expect(result.transactions).toHaveLength(21);
});
