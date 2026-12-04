import { describe, it, expect, vi, beforeEach } from "vitest";
import { rawFetcher } from "../../fetchers/raw.js";

describe("rawFetcher", () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it("has correct name and tier", () => {
    expect(rawFetcher.name).toBe("raw");
    expect(rawFetcher.tier).toBe(1);
  });

  it("fetches with browser-like headers", async () => {
    const html = "<html><body><p>" + "Real article content. ".repeat(20) + "</p></body></html>";
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(html, { status: 200, headers: { "content-type": "text/html" } }));
    const result = await rawFetcher.fetch("https://example.com/article");
    const callArgs = vi.mocked(globalThis.fetch).mock.calls[0];
    const headers = new Headers(callArgs[1]?.headers);
    expect(headers.get("User-Agent")).toBeDefined();
    expect(headers.get("Accept-Language")).toBeDefined();
    expect(headers.get("Sec-Fetch-Dest")).toBe("document");
    expect(result).not.toBeNull();
    expect(result!.source).toBe("raw");
  });

  it("extracts text from HTML response", async () => {
    const html = "<html><body><p>" + "This is article text. ".repeat(20) + "</p></body></html>";
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(html, { status: 200, headers: { "content-type": "text/html" } }));
    const result = await rawFetcher.fetch("https://example.com/article");
    expect(result).not.toBeNull();
    expect(result!.content).toContain("This is article text.");
    expect(result!.content).not.toContain("<p>");
  });

  it("returns null on HTTP error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));
    expect(await rawFetcher.fetch("https://example.com/blocked")).toBeNull();
  });
});
