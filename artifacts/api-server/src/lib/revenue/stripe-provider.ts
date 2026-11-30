import Stripe from "stripe";
import { RevenueProvider, FetchResult, RevenueTransaction } from "./types";

const REVENUE_CATEGORIES = new Set([
  "charge", "refund", "partial_capture_reversal", "charge_failure", "refund_failure",
  "dispute", "dispute_reversal",
]);
// Stripe documents these balance transaction types ahead of the SDK's union.
const NON_REVENUE_TYPES = new Set(["validation", "adjusted_for_overdraft_transaction"]);
const STRIPE_SYNC_OVERLAP_SECONDS = 24 * 60 * 60;

export class StripeRevenueProvider implements RevenueProvider {
  readonly id = "stripe" as const;
  readonly displayName = "Stripe";
  readonly credentialKeys = ["stripe_secret_key"];

  private getClient(creds: Record<string, string>): Stripe | null {
    const key = creds["stripe_secret_key"];
    if (!key) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return new (Stripe as any)(key, { apiVersion: "2023-10-16" }) as Stripe;
  }

  async testCredentials(creds: Record<string, string>): Promise<{ ok: boolean; message: string }> {
    const stripe = this.getClient(creds);
    if (!stripe) return { ok: false, message: "Missing stripe_secret_key credential" };
    try {
      await stripe.balance.retrieve();
      return { ok: true, message: "Stripe connected" };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async fetchTransactions(creds: Record<string, string>, since?: Date): Promise<FetchResult> {
    const stripe = this.getClient(creds);
    if (!stripe) return { ok: false, transactions: [], error: "Missing stripe_secret_key credential" };

    const transactions: RevenueTransaction[] = [];
    const testMode = /^(?:sk|rk)_test_/.test(creds["stripe_secret_key"] ?? "");
    try {
      const sinceTs = since ? Math.max(0, Math.floor(since.getTime() / 1000) - STRIPE_SYNC_OVERLAP_SECONDS) : undefined;
      let startingAfter: string | undefined;
      while (true) {
        const list = await stripe.balanceTransactions.list({
          limit: 100,
          ...(sinceTs !== undefined ? { created: { gte: sinceTs } } : {}),
          ...(startingAfter ? { starting_after: startingAfter } : {}),
        });

        for (const tx of list.data) {
          if (tx.status !== "available" && tx.status !== "pending") continue;
          const category = tx.reporting_category;
          if (!REVENUE_CATEGORIES.has(category) || NON_REVENUE_TYPES.has(tx.type)) continue;
          if (tx.amount === 0 && tx.fee === 0) continue;
          transactions.push({
            externalId: `stripe_${tx.id}`,
            amountCents: tx.amount,
            providerFeeCents: tx.fee,
            reportingCategory: category,
            currency: tx.currency,
            ...(testMode ? { disposition: "test" as const } : {}),
            description: tx.description ?? `Stripe ${category.replaceAll("_", " ")} ${tx.id}`,
            occurredAt: new Date(tx.created * 1000),
          });
        }

        if (!list.has_more) break;
        const next = list.data.at(-1)?.id;
        if (!next || next === startingAfter) throw new Error("Stripe balance transaction pagination did not advance");
        startingAfter = next;
      }

      return { ok: true, transactions };
    } catch (err) {
      return { ok: false, transactions, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
