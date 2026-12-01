import { z } from "zod";
import type { IncomeObjective } from "@workspace/db";

const cents = z.number().int().min(0).max(1e10);
export const PlanningPreferences = z.object({
  targetMetric: z.enum(["revenue", "net_profit"]).optional(),
  targetMonthlyCents: cents.positive().optional(),
  budgetCents: cents.optional(),
  reserveCents: cents.optional(),
  monthlyCostLimitCents: cents.optional(),
  riskTolerance: z.enum(["low", "moderate", "high"]).optional(),
  resources: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
}).strict();
export type PlanningPreferencesInput = z.infer<typeof PlanningPreferences>;

const money = (s: string) => {
  const m = s.replace(/,/g, "").match(/^\$?\s*(\d+(?:\.\d+)?)\s*(?:(k|thousand)\b)?$/i);
  if (!m) return null;
  const amount = Math.round(Number(m[1]) * (m[2] ? 1000 : 1) * 100);
  return amount <= 1e10 ? amount : null;
};
const MAGNITUDE = String.raw`(?:k|thousand)\b`;
const INLINE_SPACE = String.raw`[^\S\r\n]`;
const AMOUNT = String.raw`\$${INLINE_SPACE}?\d(?:[\d,]*\d)?(?:\.\d+)?(?:${INLINE_SPACE}?${MAGNITUDE})?`;
const MONTHLY = String.raw`(?:a|per|\/|each)\s*(?:month|mo)\b|monthly`;
const MONTHLY_COST_LABEL = String.raw`monthly\s+(?:(?:running|operating)\s+)?(?:costs?|spend(?:ing)?|budget)(?:\s+limit)?(?:\s+of|:)?`;
const MONTHLY_CADENCE = String.raw`\s*(?:usd\b\s*)?,?\s*(?!${MONTHLY_COST_LABEL}\s*\$)(?:${MONTHLY})\b`;
const SPEND_LIMIT = String.raw`(?:up\s+to|no\s+more\s+than|at\s+most)`;
const PAYDAY = String.raw`after[ \t]+(?:(?:my|the)[ \t]+)?(?:next[ \t]+)?(?:payday|paycheck)\b`;
const DEFERRED = String.raw`(?:later\b|next[ \t]+(?:week|month|quarter|year)\b|in[ \t]+(?:\d+[ \t]+)?(?:weeks?|months?|years?)\b|${PAYDAY})`;
const CALENDAR_MONTH = String.raw`(?:january|february|march|april|may|june|july|august|september|october|november|december)(?:[ \t]+\d{4})?`;
const IMMEDIATE = String.raw`(?:now|today|up\s*front|immediately)\b`;
const NOT_NOW = String.raw`not[ \t]+${IMMEDIATE}`;
const NOT_UNTIL = String.raw`not[ \t]+until\b`;
const DEFERRED_TIME = String.raw`${DEFERRED}(?:[ \t]+${PAYDAY})?`;
const IMMEDIATE_PREFIX = new RegExp(String.raw`^${IMMEDIATE}\s*`);
const DEFERRED_PREFIX = new RegExp(String.raw`^${DEFERRED}`);
const NEGATED_IMMEDIATE = new RegExp(String.raw`^(?:${NOT_NOW}|${NOT_UNTIL})`);
const DEFERRED_CONTINUATION = new RegExp(
  String.raw`^(?:${DEFERRED_TIME}|${NOT_NOW}(?:[ \t]+but[ \t]+${DEFERRED_TIME})?|${NOT_UNTIL}[ \t]+(?:${DEFERRED_TIME}|${CALENDAR_MONTH}))[.?!]?$`,
);
const INVESTMENT_TOTAL = new RegExp(
  String.raw`^(?:in\s+total\b|in\s+all(?=$|[.,;!?]|\s+(?:${IMMEDIATE}|${DEFERRED}|to\b|and\b|but\b|not\b)))\s*`,
);
const STARTUP_SCOPE = new RegExp(
  String.raw`^(?:(?:in|into|on|for)\s+(?:(?:this|the|my|our)\s+)?(?:business|startup|venture)|to\s+(?:get\s+started|start|launch)(?:\s+(?:this|the)\s+(?:business|startup|venture))?)(?=$|[.,;!?]|\s+(?:${DEFERRED}|${IMMEDIATE}|and\b|but\b|not\b))\s*`,
);
const CAPITAL_AMOUNT = `(${AMOUNT})(?!\\d|[,.]\\d|\\s?${MAGNITUDE}|${MONTHLY_CADENCE}|\\s*(?:in\\s+)?(?:net\\s+profit|profit|revenue|income)\\b)`;
const ESTIMATE = String.raw`(?:(?:about|around|up to)\s+)?`;
const overlaps = (candidate: RegExpMatchArray, match: RegExpMatchArray) =>
  candidate.index! < match.index! + match[0].length && match.index! < candidate.index! + candidate[0].length;

/** Conservative extraction. Explicit form values can correct these interpretations. */
export function parseIncomeGoal(text: string, reserveOverrideCents?: number): IncomeObjective {
  // Normalize pasted spaces without changing where clauses break across lines.
  const t = text.toLowerCase().replace(/[^\S\r\n\u2028\u2029]+/g, " ");
  const startingCapital = t.match(new RegExp(`\\b(?:start(?:ing)?\\s+with|(?:starting|startup|initial)\\s+(?:budget|capital|funding)(?:\\s+(?:of|is)|:)?)\\s*${ESTIMATE}${CAPITAL_AMOUNT}`, "i"));
  // Keep reserve labels within their line. Funds explicitly designated for startup
  // are available capital even when the owner says they are drawing from reserves.
  const space = INLINE_SPACE;
  const reserves = [
    ...t.matchAll(new RegExp(`\\breserves?\\b(?:${space}+of|:)?${space}*(${AMOUNT})`, "gi")),
    ...t.matchAll(new RegExp(`(${AMOUNT})${space}*(?:in${space}+|as${space}+(?:a${space}+)?)?(?:cash${space}+)?reserves?\\b`, "gi")),
  ].filter(match => startingCapital == null || !overlaps(match, startingCapital));
  const monthlyCosts = [
    ...t.matchAll(new RegExp(`\\b${MONTHLY_COST_LABEL}\\s*(${AMOUNT})`, "gi")),
    ...t.matchAll(new RegExp(`\\bspend(?:\\s+${SPEND_LIMIT})?\\s*(${AMOUNT})${MONTHLY_CADENCE}`, "gi")),
    // A standalone cost heading can introduce a monthly amount on the next line.
    ...t.matchAll(new RegExp(`^${space}*(?:(?:operating|running|business|advertising)${space}+)?(?:costs?|expenses?)${space}*:?${space}*\\r?\\n${space}*(${AMOUNT})${space}*(?:${MONTHLY})${space}*[.]?${space}*$`, "gim")),
  ];
  const commitments = [...reserves, ...monthlyCosts];
  const availableForGoal = (candidate: RegExpMatchArray) => !commitments.some(match => overlaps(candidate, match));
  const targets = [
    ...t.matchAll(new RegExp(`(${AMOUNT})\\s*(?:usd\\s*)?(?:(?:in\\s+)?(?:monthly\\s+)?(?:net\\s+profit|profit|revenue|income)\\s*)?(?:${MONTHLY})`, "gi")),
    ...t.matchAll(new RegExp(`(${AMOUNT})\\s*(?:in\\s+)?monthly\\s+(?:net\\s+profit|profit|revenue|income)`, "gi")),
  ];
  const target = targets.find(candidate => {
    const before = t.slice(0, candidate.index).split(/[\r\n]/).at(-1)!;
    const after = t.slice(candidate.index! + candidate[0].length).split(/[\r\n]/, 1)[0]!;
    return availableForGoal(candidate)
      && !/\b(?:costs?|expenses?|spend(?:ing)?|budget|limit|reserve)(?:\s+(?:of|is|up\s+to))?\s*$/.test(before)
      && !/^\s*(?:(?:in|for|on)\s+)?(?:(?:running|operating|business|advertising|ad)\s+)?(?:costs?|expenses?|spend(?:ing)?|budget|limit|reserve)\b/.test(after);
  });
  const net = target != null && (/\bprofit\b/.test(target[0])
    || /\b(?:net\s+)?profit(?:\s+(?:target|goal))?(?:\s+of)?\s*$/.test(t.slice(0, target.index))
    || /^\s*(?:in\s+)?(?:net\s+)?profit\b/.test(t.slice(target.index! + target[0].length)));
  // Avoid matching a prefix of an amount or treating a monthly target as startup capital.
  const availableCash = [...t.matchAll(new RegExp(`\\b(?:with|budget(?:\\s+(?:of|is)|:)?|spend(?:\\s+${SPEND_LIMIT})?|(?:only\\s+)?(?:i\\s+)?have)\\s*${ESTIMATE}${CAPITAL_AMOUNT}`, "gi"))].find(availableForGoal);
  const investment = [...t.matchAll(new RegExp(`\\binvest(?:ing)?(?:\\s+${SPEND_LIMIT})?\\s*${ESTIMATE}${CAPITAL_AMOUNT}`, "gi"))].find(candidate => {
    if (!availableForGoal(candidate)) return false;
    const [restOfLine = "", nextLine = ""] = t.slice(candidate.index! + candidate[0].length).split(/\r\n|[\r\n]/, 2);
    const suffix = restOfLine.trim()
      .replace(/^usd\b\s*/, "")
      .replace(INVESTMENT_TOTAL, "")
      .replace(STARTUP_SCOPE, "");
    if (DEFERRED_PREFIX.test(suffix)) return false;
    // After a separator, a standalone time still qualifies the investment.
    // A complete new clause can describe the goal instead.
    const continuation = suffix.replace(/^,?\s*(?:but\s+)?/, "");
    if (NEGATED_IMMEDIATE.test(continuation) || DEFERRED_CONTINUATION.test(continuation || nextLine.trim())) return false;
    // A line-item investment is not a total spending limit.
    return !/^(?:in|into|on|for|across|to|towards?)\b/.test(suffix.replace(IMMEDIATE_PREFIX, ""));
  });
  const cashMatch = startingCapital ?? availableCash;
  const cashCents = cashMatch ? money(cashMatch[1]!) : null;
  const investmentCents = investment ? money(investment[1]!) : null;
  const reserve = reserves[0];
  const reserveCents = reserveOverrideCents ?? (reserve ? money(reserve[1]!) : null);
  // When cash and a separate investment limit are both stated, preserve any
  // reserve in the effective total because feasibility subtracts it from cash.
  const budgetCents = cashCents == null ? investmentCents
    : investmentCents == null ? cashCents : Math.min(cashCents, investmentCents + (reserveCents ?? 0));
  const months = t.match(/(?:in|within)\s+(\d{1,2})\s+months?/) ?? t.match(/(\d{1,2})[-\s]months?\s+(?:timeline|timeframe)/);
  const years = t.match(/(?:in|within)\s+(\d)\s+years?/);
  const monthlyCost = monthlyCosts[0];
  const monthlyCostCents = monthlyCost ? money(monthlyCost[1]!.trim()) : null;
  const risk = t.match(/\b(low|moderate|high)[-\s]+risk\b/);
  const constraints = [
    /don'?t care what kind|any kind of business|any business/.test(t) ? "Any legitimate business model" : null,
    /no (?:inventory|physical)/.test(t) ? "No physical inventory" : null,
    /part[- ]time|few hours/.test(t) ? "Owner has limited time" : null,
  ].filter((x): x is string => !!x);
  const amount = target ? money(target[1]!.trim()) : null;
  return {
    targetMonthlyRevenueCents: net ? null : amount,
    ...(net ? { targetMetric: "net_profit" as const, targetMonthlyNetProfitCents: amount } : {}),
    budgetCents,
    ...(reserveCents != null ? { reserveCents } : {}),
    ...(monthlyCostCents != null ? { monthlyCostLimitCents: monthlyCostCents } : {}),
    ...(risk ? { riskTolerance: risk[1] as "low" | "moderate" | "high" } : {}),
    timelineMonths: months ? Number(months[1]) : years ? Number(years[1]) * 12 : null,
    constraints,
  };
}

export function objectiveTarget(objective: IncomeObjective) {
  const metric = objective.targetMetric ?? "revenue";
  const amountCents = metric === "net_profit"
    ? objective.targetMonthlyNetProfitCents ?? null
    : objective.targetMonthlyRevenueCents;
  return { metric, amountCents };
}

export function resolveObjective(goal: string, preferences: PlanningPreferencesInput = {}): IncomeObjective {
  const parsed = parseIncomeGoal(goal, preferences.reserveCents);
  const target = objectiveTarget(parsed);
  const metric = preferences.targetMetric ?? target.metric;
  const amount = preferences.targetMonthlyCents ?? target.amountCents;
  const { targetMetric: _metric, targetMonthlyCents: _amount, reserveCents: _reserve, ...resources } = preferences;
  return {
    ...parsed,
    ...resources,
    targetMetric: metric,
    targetMonthlyRevenueCents: metric === "revenue" ? amount : null,
    targetMonthlyNetProfitCents: metric === "net_profit" ? amount : null,
  };
}

/** A planning estimate, independent of the owner's dispatch-time spending authorization. */
export function assessIncomePlan(objective: IncomeObjective, costs: { startupCostCents: number; monthlyCostCents: number }) {
  const reserveCents = objective.reserveCents ?? 0;
  const firstMonthCostCents = costs.startupCostCents + costs.monthlyCostCents;
  const requiredCapitalCents = firstMonthCostCents + reserveCents;
  const issues: string[] = [];
  if (objective.budgetCents != null && requiredCapitalCents > objective.budgetCents) {
    issues.push("Estimated startup costs, first-month running costs and reserve exceed the starting budget. Research a lower-cost plan or revise the planning budget.");
  }
  if (objective.monthlyCostLimitCents != null && costs.monthlyCostCents > objective.monthlyCostLimitCents) {
    issues.push("Estimated monthly costs exceed the monthly planning limit. Research a lower-cost plan or revise the limit.");
  }
  return {
    firstMonthCostCents,
    reserveCents,
    requiredCapitalCents,
    remainingBudgetCents: objective.budgetCents == null ? null : objective.budgetCents - requiredCapitalCents,
    status: issues.length ? "over_budget" : objective.budgetCents == null ? "budget_unknown" : "within_budget",
    issues,
  };
}
