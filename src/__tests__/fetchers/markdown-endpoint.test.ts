import { describe, it, expect, vi, beforeEach } from "vitest";
import { markdownEndpointFetcher } from "../../fetchers/markdown-endpoint.js";

const MD = `# Guide\n\nThis is a real markdown document with several sentences of content. ${"More body text here. ".repeat(20)}\n\n- one\n- two\n`;

function mdResponse(body: string, contentType = "text/markdown") {
  return new Response(body, { status: 200, headers: { "content-type": contentType } });
}

describe("markdownEndpointFetcher", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("has the expected name and tier", () => {
    expect(markdownEndpointFetcher.name).toBe("markdown-endpoint");
    expect(markdownEndpointFetcher.tier).toBe(1);
  });

  it("requests the .md variant of the path", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const u = String(input);
      if (u.endsWith("/docs/guide.md")) return Promise.resolve(mdResponse(MD));
      return Promise.resolve(new Response("nope", { status: 404 }));
    });

    const result = await markdownEndpointFetcher.fetch("https://example.com/docs/guide");
    expect(result).not.toBeNull();
    expect(result!.source).toBe("markdown-endpoint");
    expect(result!.content).toContain("# Guide");
    expect(spy).toHaveBeenCalledWith("https://example.com/docs/guide.md", expect.anything());
  });

  it("accepts content-negotiated markdown on the original URL", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const u = String(input);
      if (u === "https://example.com/page") return Promise.resolve(mdResponse(MD));
      return Promise.resolve(new Response("nope", { status: 404 }));
    });

    const result = await markdownEndpointFetcher.fetch("https://example.com/page");
    expect(result).not.toBeNull();
    expect(result!.content).toContain("real markdown document");
  });

  it("rejects HTML served at the .md URL (soft 404)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<!DOCTYPE html><html><body>Not found</body></html>", { status: 200, headers: { "content-type": "text/html" } })
    );
    const result = await markdownEndpointFetcher.fetch("https://example.com/docs/guide");
    expect(result).toBeNull();
  });

  it("rejects text/plain that does not look like markdown", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      mdResponse("just a flat sentence of plain text with no markdown structure at all here okay", "text/plain")
    );
    const result = await markdownEndpointFetcher.fetch("https://example.com/page");
    expect(result).toBeNull();
  });

  it("accepts text/plain that does look like markdown", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(mdResponse(MD, "text/plain"));
    const result = await markdownEndpointFetcher.fetch("https://example.com/page");
    expect(result).not.toBeNull();
  });

  it("preserves exact whitespace in Markdown-like text/plain from the original URL", async () => {
    const content = "\n\n" + MD + "\n\n";
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => String(input).endsWith(".md")
      ? new Response("Not Found", { status: 404 })
      : mdResponse(content, "text/plain"));
    const result = await markdownEndpointFetcher.fetch("https://example.com/plain-source");
    expect(result).toMatchObject({ content, mediaType: "text/plain", completeness: "complete" });
  });

  it("does not append .md to URLs that already have an extension", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("x", { status: 404 }));
    await markdownEndpointFetcher.fetch("https://example.com/file.pdf");
    for (const call of spy.mock.calls) {
      expect(String(call[0])).not.toContain(".pdf.md");
    }
  });

  it("skips the .md variant when the URL has a query string", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("x", { status: 404 }));
    await markdownEndpointFetcher.fetch("https://example.com/search?q=test");
    expect(spy).toHaveBeenCalledTimes(1); // only the Accept-negotiated original
  });

  it("returns null when nothing yields markdown", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("Not Found", { status: 404 }));
    const result = await markdownEndpointFetcher.fetch("https://example.com/docs/guide");
    expect(result).toBeNull();
  });

  it("prefers a complete variant over an earlier HTTP 206 response", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => String(input).endsWith(".md")
      ? mdResponse(MD + "\nComplete appendix.")
      : new Response(MD, { status: 206, headers: { "content-type": "text/markdown" } }));
    expect(await markdownEndpointFetcher.fetch("https://example.com/guide")).toMatchObject({
      content: (MD + "\nComplete appendix.").trim(), completeness: "complete", canonicalUrl: "https://example.com/guide.md",
    });
  });

  it("keeps a partial-only Markdown response partial and below success quality", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(MD, {
      headers: { "content-type": "text/markdown", "content-range": "bytes 0-500/2000" },
    }));
    const result = await markdownEndpointFetcher.fetch("https://example.com/guide?view=source");
    expect(result?.completeness).toBe("partial");
    expect(result!.quality).toBeLessThan(0.3);
  });

  it("honors the declared Markdown charset", async () => {
    const content = "# Café\n\n" + "Public documentation with a readable body. ".repeat(8);
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(Uint8Array.from(Buffer.from(content, "latin1")), {
      headers: { "content-type": "text/markdown; charset=iso-8859-1" },
    }));
    expect((await markdownEndpointFetcher.fetch("https://example.com/guide?view=source"))?.content).toBe(content.trim());
  });

  it("rejects damaged UTF-8 Markdown instead of silently replacing bytes", async () => {
    const bytes = Uint8Array.from([...new TextEncoder().encode(MD), 0xc3]);
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(bytes, { headers: { "content-type": "text/markdown" } }));
    expect(await markdownEndpointFetcher.fetch("https://example.com/guide")).toBeNull();
  });
});

it('returns usable native Markdown without waiting for the optional variant and cancels its request', async () => {
  let variantCancelled = false;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (!String(input).endsWith('.md')) return mdResponse(MD);
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => { variantCancelled = true; reject(init.signal?.reason); }, { once: true });
    });
  });
  const result = await markdownEndpointFetcher.fetch('https://example.com/fast');
  expect(result?.content).toContain('# Guide');
  expect(variantCancelled).toBe(true);
}, 1000);

it('waits for readable Markdown when an earlier native response is a challenge', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
    mdResponse(String(input).endsWith('.md') ? MD : '# Just a moment\n\nEnable JavaScript and cookies to continue. ' + 'A challenge page. '.repeat(20)));
  const result = await markdownEndpointFetcher.fetch('https://example.com/challenged');
  expect(result?.content).toBe(MD.trim());
  expect(result?.quality).toBeGreaterThanOrEqual(0.3);
});
