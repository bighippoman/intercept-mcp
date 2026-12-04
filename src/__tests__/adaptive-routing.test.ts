import { describe, expect, it } from "vitest";
import { runPipeline } from "../pipeline.js";
import { ProviderHealth } from "../provider-health.js";
import { withRequestDeadline, requestSignal } from "../request-context.js";
import type { Fetcher } from "../types.js";

const good = {
  content: "A complete readable page",
  source: "raw",
  quality: 0.8,
  timing: 1,
};
describe("bounded session adaptation", () => {
  it("learns a failed native probe and uses the successful origin first on a warm host", async () => {
    const health = new ProviderHealth(),
      called: string[] = [];
    const fetchers: Fetcher[] = [
      {
        name: "markdown-endpoint",
        tier: 1,
        fetch: async () => {
          called.push("markdown");
          await new Promise((r) => setTimeout(r, 25));
          return null;
        },
      },
      {
        name: "raw",
        tier: 1,
        fetch: async () => {
          called.push("raw");
          return good;
        },
      },
    ];
    await runPipeline("https://learn.example.org/a", fetchers, { health });
    expect(called).toEqual(["markdown", "raw"]);
    called.length = 0;
    await runPipeline("https://learn.example.org/b", fetchers, { health });
    expect(called).toEqual(["raw"]);
    called.length = 0;
    await runPipeline("https://new.example.org/a", fetchers, { health });
    expect(called).toEqual(["markdown", "raw"]);
  });
  it("limits actual strategy invocations including a parallel tier and shared URLs", async () => {
    let calls = 0;
    const providerBudget = { limit: 2, remaining: 2 };
    const fetchers = [1, 2, 3].map((n) => ({
      name: `provider${n}`,
      tier: 2,
      fetch: async () => {
        calls++;
        return null;
      },
    }));
    await Promise.all(
      ["a", "b"].map((path) =>
        runPipeline(`https://example.org/${path}`, fetchers, {
          providerBudget,
        }),
      ),
    );
    expect(calls).toBe(2);
    expect(providerBudget.remaining).toBe(0);
  });
  it("never moves an archive ahead of live tiers or enables forbidden archives", async () => {
    const health = new ProviderHealth();
    health.record("wayback", true, 1);
    const called: string[] = [];
    const fetchers = [
      {
        name: "wayback",
        tier: 4,
        fetch: async () => {
          called.push("archive");
          return good;
        },
      },
      {
        name: "raw",
        tier: 1,
        fetch: async () => {
          called.push("raw");
          return good;
        },
      },
    ];
    await runPipeline("https://example.org/", fetchers, {
      health,
      allowArchive: false,
    });
    expect(called).toEqual(["raw"]);
  });
  it("honors the overall deadline without treating cancellation as provider failure", async () => {
    const health = new ProviderHealth();
    const stalled: Fetcher = {
      name: "raw",
      tier: 1,
      fetch: () =>
        new Promise((_, reject) =>
          requestSignal()!.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true },
          ),
        ),
    };
    await expect(
      withRequestDeadline(20, undefined, () =>
        runPipeline("https://example.org/", [stalled], {
          health,
          maxProviderAttempts: 1,
        }),
      ),
    ).rejects.toThrow();
    expect(health.snapshot()).toEqual([]);
  });
});

// These exercise the server boundary as well as the routing function: a budget
// miss must not poison the normal negative cache or reorder private retrieval.
import { afterEach, vi } from "vitest";
import { performFetch } from "../server.js";
import { LRUCache } from "../cache.js";
import { markdownEndpointFetcher } from "../fetchers/markdown-endpoint.js";
import { rawFetcher } from "../fetchers/raw.js";
import { cloudflareFetcher } from "../fetchers/cloudflare.js";
import { __resetAuthForTests } from "../auth.js";
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  __resetAuthForTests();
});

it("does not save a budget-limited failure as an unrestricted session failure", async () => {
  vi.stubEnv("INTERCEPT_SHARED_CACHE", "false");
  vi.stubEnv("INTERCEPT_AUTH", "");
  __resetAuthForTests();
  const native = vi
    .spyOn(markdownEndpointFetcher, "fetch")
    .mockResolvedValue(null);
  const raw = vi.spyOn(rawFetcher, "fetch").mockResolvedValue(good);
  const cache = new LRUCache(10);
  const limited = await performFetch(
    cache,
    "https://budget.example.org/article",
    { maxTier: 1, providerBudget: { limit: 1, remaining: 1 } },
  );
  expect(limited.ok).toBe(false);
  expect(native).toHaveBeenCalledOnce();
  expect(raw).not.toHaveBeenCalled();
  const full = await performFetch(cache, "https://budget.example.org/article", {
    maxTier: 1,
  });
  expect(full.ok).toBe(true);
  expect(raw).toHaveBeenCalledOnce();
});

it("never applies learned public routing or hosted fallbacks to authenticated requests", async () => {
  vi.stubEnv(
    "INTERCEPT_AUTH",
    JSON.stringify({
      "private.example.org": { Authorization: "Bearer private" },
    }),
  );
  __resetAuthForTests();
  const called: string[] = [];
  vi.spyOn(markdownEndpointFetcher, "fetch").mockImplementation(async () => {
    called.push("native");
    return null;
  });
  vi.spyOn(rawFetcher, "fetch").mockImplementation(async () => {
    called.push("raw");
    return good;
  });
  const hosted = vi.spyOn(cloudflareFetcher, "fetch");
  const health = new ProviderHealth();
  health.record("raw:private.example.org", true, 1);
  health.record("markdown-endpoint:private.example.org", false, 10_000);
  const result = await performFetch(
    new LRUCache(10),
    "https://private.example.org/article",
    { noCache: true, health, providerBudget: { limit: 2, remaining: 2 } },
  );
  expect(result.ok).toBe(true);
  expect(called).toEqual(["native", "raw"]);
  expect(hosted).not.toHaveBeenCalled();
});
