import { AsyncLocalStorage } from "node:async_hooks";

// Process-local asynchronous accounting for logical inference executions. This
// is intentionally independent of provider billing: it enforces a brain's
// declared maximum number of gateway invocations even when a task fans out
// through nested async work.

interface InferenceBudgetState {
  limit?: number;
  count: number;
  costLimitMicros?: number;
  costMicros: number;
  parent?: InferenceBudgetState;
}

const storage = new AsyncLocalStorage<InferenceBudgetState>();

export class InferenceBudgetExceededError extends Error {
  readonly code = "inference_budget_exceeded";
  constructor(limit: number) {
    super(`Inference request budget exceeded: maximum ${limit} request(s)`);
    this.name = "InferenceBudgetExceededError";
  }
}

export class InferenceCostBudgetExceededError extends Error {
  readonly code = "inference_cost_budget_exceeded";
  constructor(limit: number) {
    super(`Inference cost budget exceeded: maximum ${limit} micros`);
    this.name = "InferenceCostBudgetExceededError";
  }
}

export class InferenceCostUnknownError extends Error {
  readonly code = "inference_cost_unknown";
  constructor() {
    super("Inference cost cannot be estimated, so a brain cost budget cannot be enforced");
    this.name = "InferenceCostUnknownError";
  }
}

export async function runWithInferenceBudget<T>(limit: number | undefined, costLimitMicros: number | undefined, execute: () => Promise<T>): Promise<T> {
  if (limit == null && costLimitMicros == null) return execute();
  return storage.run({ limit, count: 0, costLimitMicros, costMicros: 0, parent: storage.getStore() }, execute);
}

export function recordInferenceRequest(estimatedCostMicros?: number | null): void {
  const states: InferenceBudgetState[] = [];
  let state = storage.getStore();
  while (state) {
    states.push(state);
    state = state.parent;
  }
  if (states.length === 0) return;
  if (estimatedCostMicros == null && states.some((candidate) => candidate.costLimitMicros != null)) {
    throw new InferenceCostUnknownError();
  }
  const cost = estimatedCostMicros ?? 0;
  // Validate the complete nested budget chain before mutating any state. A
  // blocked invocation must not consume budget in a child scope while leaving
  // an ancestor unchanged, and non-billable rejected attempts must not become
  // a way to exhaust otherwise available budget.
  for (const candidate of states) {
    const nextCount = candidate.count + 1;
    const nextCost = candidate.costMicros + cost;
    if (candidate.limit != null && nextCount > candidate.limit) {
      throw new InferenceBudgetExceededError(candidate.limit);
    }
    if (candidate.costLimitMicros != null && nextCost > candidate.costLimitMicros) {
      throw new InferenceCostBudgetExceededError(candidate.costLimitMicros);
    }
  }
  for (const candidate of states) {
    candidate.count += 1;
    candidate.costMicros += cost;
  }
}

export function hasActiveInferenceCostBudget(): boolean {
  let state = storage.getStore();
  while (state) {
    if (state.costLimitMicros != null) return true;
    state = state.parent;
  }
  return false;
}

export function inferenceRequestCountForTests(): number | null {
  return storage.getStore()?.count ?? null;
}
