import { expect, it, vi } from "vitest";

const list = vi.hoisted(() => vi.fn());
vi.mock("stripe", () => ({
  default: class {
    balanceTransactions = { list };
  },
}));

import { StripeRevenueProvider } from "../lib/revenue/stripe-provider";

it("imports signed receipt, reversal and fee amounts while excluding balance movements", async () => {
  const tx = (type: string, category: string, amount: number, fee = 0, source?: string) => ({
    id: category, type, reporting_category: category, amount, fee, source,
    currency: "usd", status: "available", created: 1_700_000_000, description: null,
  });
  list.mockReset().mockResolvedValue({
    has_more: false,
    data: [
      tx("charge", "charge", 5000, 175),
      tx("refund", "refund", -2000, 0, "re_in_window"),
      tx("payment_failure_refund", "charge_failure", -3000),
      tx("adjustment", "refund_failure", 2000, 0, "re_in_window"),
      tx("adjustment", "dispute_reversal", 5000, -1500, "dp_in_window"),
      tx("adjustment", "dispute", -5000, 1500, "dp_in_window"),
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
    ["stripe_dispute", -5000, 1500],
    ["stripe_partial_capture_reversal", -1000, 0],
    ["stripe_refund_failure", 2000, 0],
    ["stripe_dispute_reversal", 5000, -1500],
  ]);
  expect(list).toHaveBeenCalledExactlyOnceWith({ limit: 100, created: { gte: 1_700_000_000 - 86_400 } });
});

it("imports older dispute debits before reversal credits and holds unmatched credits", async () => {
  const adjustment = (id: string, source: string, category: string, created: number, amount: number) => ({
    id, source, type: "adjustment", reporting_category: category, amount, fee: 0,
    currency: "usd", status: "available", created,
  });
  list.mockReset().mockImplementation(async ({ source }) => ({
    has_more: false,
    data: source === "dp_old"
      ? [adjustment("txn_old_debit", source, "dispute", 1_600_000_000, -5000)]
      : source ? [] : [
        adjustment("txn_credit", "dp_old", "dispute_reversal", 1_700_000_000, 5000),
        adjustment("txn_unmatched", "dp_unmatched", "dispute_reversal", 1_700_000_000, 2000),
      ],
  }));

  const result = await new StripeRevenueProvider().fetchTransactions(
    { stripe_secret_key: "sk_live_fixture" }, new Date(1_700_000_000_000),
  );
  expect(result.ok).toBe(true);
  expect(list.mock.calls.map(([params]) => params.source)).toEqual([undefined, "dp_old", "dp_unmatched"]);
  expect(result.transactions.map(tx => [tx.externalId, tx.amountCents, tx.disposition])).toEqual([
    ["stripe_txn_old_debit", -5000, undefined],
    ["stripe_txn_credit", 5000, undefined],
    ["stripe_txn_unmatched", 2000, "unreconciled"],
  ]);
  expect(result.transactions[1]?.requiredDebitExternalIds).toEqual(["stripe_txn_old_debit"]);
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
