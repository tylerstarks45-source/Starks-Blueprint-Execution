import { afterEach, describe, expect, it, vi } from "vitest";
import { OutOfCreditsError } from "../lib/credits";
import { searchWeb } from "../lib/search-providers";
import { tavilySearchProvider } from "../lib/search-providers/providers/tavily-provider";
import { serperSearchProvider } from "../lib/search-providers/providers/serper-provider";
import { perplexitySearchProvider } from "../lib/search-providers/providers/perplexity-provider";

vi.mock("../lib/credits", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/credits")>(),
  assertCanSpendAi: vi.fn().mockResolvedValue(undefined),
}));

afterEach(() => vi.restoreAllMocks());

describe("shared research fallback", () => {
  it("falls back on empty or unavailable evidence and keeps provider source links", async () => {
    vi.spyOn(tavilySearchProvider, "isAvailable").mockReturnValue(true);
    vi.spyOn(serperSearchProvider, "isAvailable").mockReturnValue(true);
    vi.spyOn(perplexitySearchProvider, "isAvailable").mockReturnValue(true);
    vi.spyOn(tavilySearchProvider, "search").mockResolvedValue({ content: " ", provider: "tavily" });
    vi.spyOn(serperSearchProvider, "search").mockRejectedValue(new Error("temporary outage"));
    vi.spyOn(perplexitySearchProvider, "search").mockResolvedValue({
      content: "Supported finding", provider: "perplexity", results: [{ url: "https://example.com/evidence" }],
    });
    const result = await searchWeb("market research");
    expect(result.provider).toBe("perplexity");
    expect(result.results?.[0]?.url).toBe("https://example.com/evidence");
  });

  it("stops on credit exhaustion without trying a different provider", async () => {
    vi.spyOn(tavilySearchProvider, "isAvailable").mockReturnValue(true);
    vi.spyOn(tavilySearchProvider, "search").mockRejectedValue(new OutOfCreditsError());
    const fallback = vi.spyOn(serperSearchProvider, "search");
    await expect(searchWeb("market research")).rejects.toBeInstanceOf(OutOfCreditsError);
    expect(fallback).not.toHaveBeenCalled();
  });
});
