import Stripe from "stripe";
import { RevenueProvider, FetchResult, RevenueTransaction } from "./types";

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
      const sinceTs = since ? Math.floor(since.getTime() / 1000) : undefined;

      // Payments add revenue; refunds arrive as negative balance transactions and subtract it.
      for (const type of ["charge", "payment", "refund", "payment_refund"]) {
        let hasMore = true;
        let startingAfter: string | undefined;
        while (hasMore) {
          const params: Stripe.BalanceTransactionListParams = {
            limit: 100,
            type,
            ...(sinceTs ? { created: { gte: sinceTs } } : {}),
            ...(startingAfter ? { starting_after: startingAfter } : {}),
          };

          const list = await stripe.balanceTransactions.list(params);

          for (const tx of list.data) {
            if (tx.status !== "available" && tx.status !== "pending") continue;
            if (tx.amount === 0) continue;
            transactions.push({
              externalId: `stripe_${tx.id}`,
              amountCents: tx.amount,
              currency: tx.currency,
              ...(testMode ? { disposition: "test" as const } : {}),
              description: tx.description ?? `Stripe ${tx.amount < 0 ? "refund" : "payment"} ${tx.id}`,
              occurredAt: new Date(tx.created * 1000),
            });
          }

          hasMore = list.has_more;
          if (hasMore) {
            const next = list.data.at(-1)?.id;
            if (!next || next === startingAfter) throw new Error(`Stripe ${type} pagination did not advance`);
            startingAfter = next;
          }
        }
      }

      return { ok: true, transactions };
    } catch (err) {
      return { ok: false, transactions, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
