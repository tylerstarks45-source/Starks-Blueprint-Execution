import { AsyncLocalStorage } from "node:async_hooks";

// Process-local asynchronous accounting for logical inference executions. This
// is intentionally independent of provider billing: it enforces a brain's
// declared maximum number of gateway invocations even when a task fans out
// through nested async work.

interface InferenceBudgetState {
  limit?: number;
  count: number;
}

const storage = new AsyncLocalStorage<InferenceBudgetState>();

export class InferenceBudgetExceededError extends Error {
  readonly code = "inference_budget_exceeded";
  constructor(limit: number) {
    super(`Inference request budget exceeded: maximum ${limit} request(s)`);
    this.name = "InferenceBudgetExceededError";
  }
}

export async function runWithInferenceBudget<T>(limit: number | undefined, execute: () => Promise<T>): Promise<T> {
  if (limit == null) return execute();
  return storage.run({ limit, count: 0 }, execute);
}

export function recordInferenceRequest(): void {
  const state = storage.getStore();
  if (!state) return;
  state.count += 1;
  if (state.limit != null && state.count > state.limit) {
    throw new InferenceBudgetExceededError(state.limit);
  }
}

export function inferenceRequestCountForTests(): number | null {
  return storage.getStore()?.count ?? null;
}
