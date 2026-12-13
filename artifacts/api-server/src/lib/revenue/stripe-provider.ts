import Stripe from "stripe";
import { RevenueProvider, FetchResult, RevenueTransaction } from "./types";

const REVENUE_CATEGORIES = new Set([
  "charge", "refund", "partial_capture_reversal", "charge_failure", "refund_failure",
  "dispute", "dispute_reversal",
]);
// Stripe documents these balance transaction types ahead of the SDK's union.
const NON_REVENUE_TYPES = new Set(["validation", "adjusted_for_overdraft_transaction"]);
const DEBIT_CATEGORIES_BY_REVERSAL = new Map([
  ["dispute_reversal", "dispute"],
  ["refund_failure", "refund"],
]);
const STRIPE_SYNC_OVERLAP_SECONDS = 24 * 60 * 60;

type BalanceTransaction = Stripe.BalanceTransaction;

async function* listBalanceTransactions(stripe: Stripe, params: Stripe.BalanceTransactionListParams) {
  let startingAfter: string | undefined;
  while (true) {
    const page = await stripe.balanceTransactions.list({
      ...params, limit: 100, ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    yield* page.data;
    if (!page.has_more) return;
    const next = page.data.at(-1)?.id;
    if (!next || next === startingAfter) throw new Error("Stripe balance transaction pagination did not advance");
    startingAfter = next;
  }
}

function isRevenueTransaction(tx: BalanceTransaction): boolean {
  return (tx.status === "available" || tx.status === "pending")
    && REVENUE_CATEGORIES.has(tx.reporting_category)
    && !NON_REVENUE_TYPES.has(tx.type)
    && (tx.amount !== 0 || tx.fee !== 0);
}

function balanceSource(tx: BalanceTransaction): string | undefined {
  return typeof tx.source === "string" ? tx.source : tx.source?.id;
}

function balanceSourceKey(tx: BalanceTransaction, category: string): string | undefined {
  const source = balanceSource(tx);
  return source ? `${source}:${tx.currency}:${category}` : undefined;
}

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
      const reversals: BalanceTransaction[] = [];
      const debitsBySource = new Map<string, string[]>();
      const lookups = new Set<string>();
      const append = (tx: BalanceTransaction, requiredDebitExternalIds?: string[]) => {
        const category = tx.reporting_category;
        const externalId = `stripe_${tx.id}`;
        const held = DEBIT_CATEGORIES_BY_REVERSAL.has(category) && !requiredDebitExternalIds?.length;
        transactions.push({
          externalId,
          amountCents: tx.amount,
          providerFeeCents: tx.fee,
          reportingCategory: category,
          requiredDebitExternalIds,
          currency: tx.currency,
          disposition: testMode ? "test" : held ? "unreconciled" : undefined,
          description: tx.description ?? `Stripe ${category.replaceAll("_", " ")} ${tx.id}`,
          occurredAt: new Date(tx.created * 1000),
        });
        if (tx.amount < 0 && (category === "dispute" || category === "refund")) {
          const key = balanceSourceKey(tx, category);
          if (key) {
            const debits = debitsBySource.get(key) ?? [];
            debits.push(externalId);
            debitsBySource.set(key, debits);
          }
        }
      };
      for await (const tx of listBalanceTransactions(stripe, sinceTs === undefined ? {} : { created: { gte: sinceTs } })) {
        if (!isRevenueTransaction(tx)) continue;
        if (DEBIT_CATEGORIES_BY_REVERSAL.has(tx.reporting_category)) {
          reversals.push(tx);
          continue;
        }
        append(tx);
      }
      for (const tx of reversals) {
        const source = balanceSource(tx);
        const debitCategory = DEBIT_CATEGORIES_BY_REVERSAL.get(tx.reporting_category);
        const key = debitCategory ? balanceSourceKey(tx, debitCategory) : undefined;
        if (source && key && !debitsBySource.has(key) && !lookups.has(key)) {
          lookups.add(key);
          // A reversal can be recent even when its original debit predates the sync window.
          for await (const debit of listBalanceTransactions(stripe, { source })) {
            if (!isRevenueTransaction(debit) || debit.amount >= 0 || balanceSourceKey(debit, debit.reporting_category) !== key) continue;
            append(debit);
          }
        }
        append(tx, key ? debitsBySource.get(key) : undefined);
      }

      return { ok: true, transactions };
    } catch (err) {
      return { ok: false, transactions, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
