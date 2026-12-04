import { afterEach, describe, expect, it, vi } from "vitest";
import { sharedCacheRead } from "../shared-cache.js";

const LONG_MARKDOWN = `# Cached Page\n\n${"direct content ".repeat(60)}`;

function mockCacheResponse(body: unknown): void {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })
  ));
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("sharedCacheRead", () => {

  it("returns direct shared-cache content", async () => {
    mockCacheResponse({
      url: "https://example.com",
      markdown: LONG_MARKDOWN,
      trust_level: 1,
      source: "raw",
      age_seconds: 10,
      verified_at: null,
    });

    const result = await sharedCacheRead("https://example.com");

    expect(result).toMatchObject({
      content: LONG_MARKDOWN,
      source: "agentsweb (trust:1, via:raw)",
      completeness: "complete",
      sourceKind: "live",
    });
    expect(result?.verifiedAt).toBeUndefined();
  });

  it("rejects indirect shared-cache sources that can describe a page instead of fetching it", async () => {
    mockCacheResponse({
      url: "https://example.com",
      markdown: `# HackerNews Discussions\n\n${"discussion link ".repeat(60)}`,
      trust_level: 5,
      source: "hackernews",
      age_seconds: 10,
    });

    await expect(sharedCacheRead("https://example.com")).resolves.toBeNull();
  });
});

it('rejects malformed or future cache verification timestamps', async () => {
  for(const timestamp of ['invalid-date','2099-01-01T00:00:00Z']) {
    mockCacheResponse({url:'https://example.com',markdown:LONG_MARKDOWN,trust_level:2,source:'origin',age_seconds:0,checked_at:timestamp});
    expect(await sharedCacheRead('https://example.com')).toBeNull();
    mockCacheResponse({url:'https://example.com',markdown:LONG_MARKDOWN,trust_level:2,source:'origin',age_seconds:0,verified_at:timestamp});
    expect(await sharedCacheRead('https://example.com')).toBeNull();
  }
});
