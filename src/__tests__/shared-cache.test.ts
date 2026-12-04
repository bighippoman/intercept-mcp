import { afterEach, describe, expect, it, vi } from "vitest";
import { sharedCacheRead } from "../shared-cache.js";
import { createHash } from "node:crypto";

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

  it.each([
    ["application/json; charset=utf-8", '{"label":"<b>literal</b>"}'],
    ["text/csv", "name,value\nshort_notice,5\n"],
    ["text/plain", "A short public notice.\n"],
  ])("preserves verified short native %s with its final URL", async (contentType, content) => {
    mockCacheResponse({ url: "https://example.com", markdown: content, trust_level: 100,
      source: "origin", source_kind: "live", completeness: "complete", age_seconds: 0,
      verified_at: new Date().toISOString(), content_hash: createHash("sha256").update(content).digest("hex"),
      content_type: contentType, final_url: "https://example.com/records/current",
    });
    expect(await sharedCacheRead("https://example.com")).toMatchObject({ content,
      mediaType: contentType.split(";")[0], canonicalUrl: "https://example.com/records/current", completeness: "complete" });
  });

  it("does not let an unverified MIME hint promote short, malformed, stale or partial data", async () => {
    const content = '{"count":2}';
    const valid = { url: "https://example.com", markdown: content, trust_level: 100, source: "origin", source_kind: "live",
      completeness: "complete", age_seconds: 0, verified_at: new Date().toISOString(), content_type: "application/json",
      content_hash: createHash("sha256").update(content).digest("hex") };
    for (const change of [
      { source: "raw" }, { source_kind: "metadata" }, { verified_at: null }, { content_hash: undefined },
      { completeness: "partial" }, { truncated: true }, { age_seconds: 4000 }, { content_hash: "wrong" },
      { markdown: '{"broken":', content_hash: createHash("sha256").update('{"broken":').digest("hex") },
      { final_url: "http://127.0.0.1/private" }, { final_url: "https://user:secret@example.com/" },
    ]) {
      mockCacheResponse({ ...valid, ...change });
      expect(await sharedCacheRead("https://example.com")).toBeNull();
    }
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
