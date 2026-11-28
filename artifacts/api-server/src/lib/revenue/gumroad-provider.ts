import { RevenueProvider, FetchResult, RevenueTransaction } from "./types";

interface GumroadSale {
  id: string;
  price: number;
  currency?: string;
  refunded?: boolean;
  partially_refunded?: boolean;
  chargedback?: boolean;
  disputed?: boolean;
  dispute_won?: boolean;
  test?: boolean;
  created_at: string;
  product_name?: string;
  full_name?: string;
  email?: string;
}

export class GumroadProvider implements RevenueProvider {
  readonly id = "gumroad" as const;
  readonly displayName = "Gumroad";
  readonly credentialKeys = ["gumroad_access_token"];

  async testCredentials(creds: Record<string, string>): Promise<{ ok: boolean; message: string }> {
    const token = creds["gumroad_access_token"];
    if (!token) return { ok: false, message: "Missing gumroad_access_token credential" };
    try {
      const res = await fetch("https://api.gumroad.com/v2/user", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return { ok: false, message: `Gumroad API error: HTTP ${res.status}` };
      const data = (await res.json()) as { success: boolean; user?: { name: string } };
      if (!data.success) return { ok: false, message: "Gumroad authentication failed" };
      return { ok: true, message: `Connected as ${data.user?.name ?? "unknown"}` };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async fetchTransactions(creds: Record<string, string>, _since?: Date): Promise<FetchResult> {
    const token = creds["gumroad_access_token"];
    if (!token) return { ok: false, transactions: [], error: "Missing gumroad_access_token" };

    const transactions: RevenueTransaction[] = [];
    let pageKey: string | undefined;
    const seen = new Set<string>();

    try {
      // Sales can be refunded long after their creation date. Reconcile the full sale snapshot.
      for (let page = 0; page < 1000; page++) {
        const url = new URL("https://api.gumroad.com/v2/sales");
        if (pageKey) url.searchParams.set("page_key", pageKey);

        const res = await fetch(url.toString(), {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) return { ok: false, transactions, error: `Gumroad API error: HTTP ${res.status}` };

        const data = (await res.json()) as { success: boolean; sales?: GumroadSale[]; next_page_key?: string; next_page_url?: string };
        if (!data.success) return { ok: false, transactions, error: "Gumroad API returned success=false" };

        const sales = data.sales ?? [];
        for (const sale of sales) {
          const occurredAt = new Date(sale.created_at);
          if (!sale.id || !Number.isSafeInteger(sale.price) || sale.price < 0 || !Number.isFinite(occurredAt.getTime())) {
            return { ok: false, transactions, error: "Gumroad returned an invalid sale. Import was held for reconciliation." };
          }
          const reversed = sale.refunded || ((sale.chargedback || sale.disputed) && !sale.dispute_won);
          transactions.push({
            externalId: `gumroad_${sale.id}`,
            amountCents: reversed ? 0 : sale.price,
            currency: sale.currency?.toLowerCase() ?? "unknown",
            disposition: sale.test ? "test" : !reversed && sale.partially_refunded ? "unreconciled" : undefined,
            description: sale.product_name
              ? `Gumroad sale: ${sale.product_name}`
              : `Gumroad sale from ${sale.full_name ?? sale.email ?? "customer"}`,
            occurredAt,
          });
        }

        pageKey = data.next_page_key;
        if (!pageKey && data.next_page_url) {
          const next = new URL(data.next_page_url, "https://api.gumroad.com");
          pageKey = next.searchParams.get("page_key") ?? undefined;
          if (!pageKey) return { ok: false, transactions, error: "Gumroad returned an unsupported pagination cursor." };
        }
        if (!pageKey) return { ok: true, transactions };
        if (seen.has(pageKey)) return { ok: false, transactions, error: "Gumroad repeated a pagination cursor." };
        seen.add(pageKey);
      }
      return { ok: false, transactions, error: "Gumroad history exceeds the import limit. Reconcile the remaining history with the provider." };
    } catch (err) {
      return { ok: false, transactions, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
