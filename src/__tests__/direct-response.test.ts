import { afterEach, describe, expect, it, vi } from "vitest";
import { rawFetcher } from "../fetchers/raw.js";
import { readDirectResponse } from "../direct-response.js";
import { textPdf } from "./fixtures/pdf.js";

const url = "https://public.example.org/download";
afterEach(() => vi.restoreAllMocks());

describe("direct response representations", () => {
  it.each([
    ["application/json", '{\n  "name": "<b>literal</b>", "example": "<script>alert(1)</script>"\n}\n'],
    ["application/problem+json", '{"status":404,"title":"No records"}'],
    ["text/csv", 'name,example\r\n"sample_one","<PORT>\nnew line"\r\n'],
    ["text/plain", "Public notice: office closes at noon.\nUse <PORT>.\n"],
    ["text/plain", '<!DOCTYPE html>\n<html><body><b>A literal HTML example.</b></body></html>\n'],
    ["application/xml", '<record name="literal"><value>42</value></record>'],
    ["application/json", "[]"],
    ["application/json", "0"],
  ])("preserves short %s data exactly", async (mediaType, content) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(content, { headers: { "content-type": mediaType } }));
    const result = await rawFetcher.fetch(url);
    expect(result).toMatchObject({ content, mediaType, completeness: "complete", canonicalUrl: url });
    expect(result!.quality).toBeGreaterThanOrEqual(0.3);
  });

  it("decodes a declared legacy charset without replacement characters", async () => {
    const result = await readDirectResponse(new Response(Uint8Array.from([67,97,102,233,32,163,53]), {
      headers: { "content-type": 'text/plain; charset="iso-8859-1"' },
    }), url);
    expect(result?.content).toBe("Café £5");
  });

  it("decodes BOM-marked UTF-16 data", async () => {
    const result = await readDirectResponse(new Response(Uint8Array.from([255,254,65,0,10,0,66,0]), {
      headers: { "content-type": "text/plain" },
    }), url);
    expect(result?.content).toBe("A\nB");
  });

  it.each([
    ["application/json", '{"unfinished":'],
    ["text/csv", 'name,value\n"unfinished,5'],
    ["application/x-ndjson", '{"a":1}\n{"unfinished":'],
    ["text/plain", "   \n"],
    ["text/plain; charset=not-an-encoding", "text"],
  ])("rejects blank, malformed or undecodable %s", async (mediaType, content) => {
    expect(await readDirectResponse(new Response(content, { headers: { "content-type": mediaType } }), url)).toBeNull();
  });

  it("rejects invalid UTF-8 instead of returning a damaged complete body", async () => {
    expect(await readDirectResponse(new Response(Uint8Array.from([67,97,102,195]), { headers: { "content-type": "text/plain" } }), url)).toBeNull();
  });

  it.each(["application/octet-stream", "image/png", "text/plain"])("rejects binary bytes even under %s", async mediaType => {
    const bytes = Uint8Array.from([137,80,78,71,13,10,26,10,0,1,2]);
    expect(await readDirectResponse(new Response(bytes, { headers: { "content-type": mediaType } }), url)).toBeNull();
  });

  it.each<ResponseInit>([
    { status: 206 },
    { headers: { "content-range": "bytes 0-11/100" } },
    { headers: { "content-length": "100" } },
  ])("never labels an incomplete text download complete (%j)", async init => {
    const headers = new Headers(init.headers);
    headers.set("content-type", "text/plain");
    const result = await readDirectResponse(new Response("hello world\n", { ...init, headers }), url);
    expect(result).toMatchObject({ content: "hello world\n", completeness: "partial" });
    expect(result!.quality).toBeLessThan(0.3);
  });

  it("does not compare decoded sizes to compressed Content-Length", async () => {
    const result = await readDirectResponse(new Response("A complete decompressed response", {
      headers: { "content-type": "text/plain", "content-encoding": "gzip", "content-length": "19" },
    }), url);
    expect(result?.completeness).toBe("complete");
  });

  it("sniffs HTML when no Content-Type was supplied", async () => {
    const result = await readDirectResponse(new Response(new TextEncoder().encode("<html><body><p>Just a moment. Checking your browser.</p></body></html>")), url);
    expect(result).toMatchObject({ mediaType: "text/html", quality: 0 });
  });

  it("does not promote a plain-text challenge into a successful data response", async () => {
    const result = await readDirectResponse(new Response("Just a moment. Checking your browser."), url);
    expect(result?.quality).toBe(0);
  });

  it.each(["application/pdf", "application/octet-stream"])("reads extensionless PDFs identified by %s or signature", async mediaType => {
    const content = "Public notice: office closes at noon on Friday.";
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(textPdf([content]), { headers: { "content-type": mediaType } }));
    const result = await rawFetcher.fetch(url);
    expect(result).toMatchObject({ content, source: "pdf", mediaType: "application/pdf", completeness: "complete" });
    expect(result!.quality).toBeGreaterThanOrEqual(0.3);
    expect(result!.content).not.toContain("%PDF");
  });

  it("records the final validated URL after a redirect", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://public.example.org/files/final.txt" } }))
      .mockResolvedValueOnce(new Response("A short final public notice."));
    expect((await rawFetcher.fetch(url))?.canonicalUrl).toBe("https://public.example.org/files/final.txt");
  });
});
