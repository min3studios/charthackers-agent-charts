// Purpose: Let generic Feed and Tea tests read Bars through retained, unregistered Provider adapters.

/**
 * The retirement owner with the retained providers live again: only OpenChart
 * stays retired. Pair with `withRetainedProviders` in tests that read Bars
 * through those adapters. This module imports nothing: its `vi.mock` factory
 * runs while `retired.ts` is being resolved, so importing a Provider here
 * would wait on the mock itself.
 * @example vi.mock("@openchart/server/data/providers/retired", async () => (await import("@openchart/server/data/providers/retired.test-utils")).retainedRetirement());
 */
export function retainedRetirement() {
  return {
    isRetiredProvider: (provider: string) => provider === "openchart",
  };
}
