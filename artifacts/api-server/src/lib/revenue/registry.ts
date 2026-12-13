import { RevenueProvider } from "./types";
import { StripeRevenueProvider } from "./stripe-provider";
import { GumroadProvider } from "./gumroad-provider";
import { PayPalProvider } from "./paypal-provider";
import { ClickBankProvider } from "./clickbank-provider";

const PROVIDERS: Record<string, RevenueProvider> = {
  stripe: new StripeRevenueProvider(),
  gumroad: new GumroadProvider(),
  paypal: new PayPalProvider(),
  clickbank: new ClickBankProvider(),
};

export const REVENUE_IMPORT_NOTES: Record<string, string> = {
  stripe: "USD charges, refunds, disputes, failed payments and reversals are imported with their transaction fees. Account-level fees and payouts require separate reconciliation.",
  gumroad: "Sales are reconciled from full history. Full refunds and chargebacks offset the sale. Partial refunds are held for reconciliation. Provider fees and payouts require separate reconciliation.",
  paypal: "Supported merchant payment codes, refunds and chargeback reversals are imported with a one-day reporting overlap. General payments, transfers, provider fees and payouts require separate reconciliation.",
  clickbank: "Sales are imported. Refunds, chargebacks, commissions and payouts require separate reconciliation with ClickBank.",
};

export function getRevenueProvider(id: string): RevenueProvider | null {
  return PROVIDERS[id] ?? null;
}

export function listRevenueProviders(): { id: string; displayName: string; credentialKeys: string[]; importNotes: string }[] {
  return Object.values(PROVIDERS).map((p) => ({
    id: p.id,
    displayName: p.displayName,
    credentialKeys: p.credentialKeys,
    importNotes: REVENUE_IMPORT_NOTES[p.id]!,
  }));
}
