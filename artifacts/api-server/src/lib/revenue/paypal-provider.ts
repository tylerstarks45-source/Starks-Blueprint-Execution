import { RevenueProvider, FetchResult, RevenueTransaction } from "./types";

interface PayPalTransaction {
  transaction_info: {
    transaction_id: string;
    transaction_event_code?: string;
    transaction_amount?: { value: string; currency_code: string };
    transaction_initiation_date?: string;
    transaction_subject?: string;
    transaction_note?: string;
    transaction_status?: string;
  };
}

async function getPayPalAccessToken(clientId: string, secret: string): Promise<string> {
  const credentials = Buffer.from(`${clientId}:${secret}`).toString("base64");
  const res = await fetch("https://api-m.paypal.com/v1/oauth2/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${credentials}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    signal: AbortSignal.timeout(30_000),
    body: "grant_type=client_credentials",
  });
  if (!res.ok) throw new Error(`PayPal auth failed: HTTP ${res.status}`);
  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

export class PayPalProvider implements RevenueProvider {
  readonly id = "paypal" as const;
  readonly displayName = "PayPal";
  readonly credentialKeys = ["paypal_client_id", "paypal_client_secret"];

  async testCredentials(creds: Record<string, string>): Promise<{ ok: boolean; message: string }> {
    const clientId = creds["paypal_client_id"];
    const secret = creds["paypal_client_secret"];
    if (!clientId || !secret) {
      return { ok: false, message: "Missing paypal_client_id or paypal_client_secret" };
    }
    try {
      const token = await getPayPalAccessToken(clientId, secret);
      if (!token) return { ok: false, message: "PayPal returned no access token" };
      return { ok: true, message: "PayPal connected successfully" };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async fetchTransactions(creds: Record<string, string>, since?: Date): Promise<FetchResult> {
    const clientId = creds["paypal_client_id"];
    const secret = creds["paypal_client_secret"];
    if (!clientId || !secret) {
      return { ok: false, transactions: [], error: "Missing paypal_client_id or paypal_client_secret" };
    }

    const transactions: RevenueTransaction[] = [];

    try {
      const accessToken = await getPayPalAccessToken(clientId, secret);

      const endDate = new Date();
      // Reporting can lag execution by three hours. Replay a day and deduplicate by provider id.
      let startDate = new Date((since?.getTime() ?? endDate.getTime() - 30 * 86_400_000) - 86_400_000);
      const saleCodes = new Set(["T0002", "T0003", "T0004", "T0005", "T0006", "T0007", "T0010", "T0011", "T0012", "T0013"]);
      const debitCodes = new Set(["T1106", "T1107", "T1201"]);
      const creditCodes = new Set(["T1202", "T1205"]);
      while (startDate < endDate) {
        const windowEnd = new Date(Math.min(startDate.getTime() + 30 * 86_400_000, endDate.getTime()));
        let totalPages = 1;
        for (let page = 1; page <= totalPages; page++) {
          const url = new URL("https://api-m.paypal.com/v1/reporting/transactions");
          url.searchParams.set("start_date", startDate.toISOString());
          url.searchParams.set("end_date", windowEnd.toISOString());
          url.searchParams.set("fields", "transaction_info");
          url.searchParams.set("balance_affecting_records_only", "Y");
          url.searchParams.set("page_size", "500");
          url.searchParams.set("page", String(page));
          const res = await fetch(url.toString(), { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(30_000) });
          if (!res.ok) return { ok: false, transactions, error: `PayPal API error: HTTP ${res.status}` };
          const data = (await res.json()) as { transaction_details?: PayPalTransaction[]; total_pages?: number };
          totalPages = data.total_pages ?? 1;
          if (!Number.isInteger(totalPages) || totalPages < 0 || totalPages > 1000) throw new Error("PayPal pagination exceeds the import limit.");
          for (const tx of data.transaction_details ?? []) {
            const info = tx.transaction_info;
            if (info.transaction_status !== "S") continue;
            const code = info.transaction_event_code ?? "";
            const amountCents = Math.round(Number(info.transaction_amount?.value) * 100);
            const incoming = (saleCodes.has(code) || creditCodes.has(code)) && amountCents > 0;
            const reversal = debitCodes.has(code) && amountCents < 0;
            if (!incoming && !reversal) continue;
            const occurredAt = new Date(info.transaction_initiation_date ?? "");
            if (!info.transaction_id || !Number.isSafeInteger(amountCents) || !Number.isFinite(occurredAt.getTime())) throw new Error("PayPal returned invalid transaction data.");
            transactions.push({
              externalId: `paypal_${info.transaction_id}`, amountCents,
              currency: info.transaction_amount?.currency_code?.toLowerCase() ?? "unknown",
              description: info.transaction_subject ?? info.transaction_note ?? `PayPal ${code} ${info.transaction_id}`,
              occurredAt,
            });
          }
        }
        startDate = windowEnd;
      }

      return { ok: true, transactions };
    } catch (err) {
      return { ok: false, transactions, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
