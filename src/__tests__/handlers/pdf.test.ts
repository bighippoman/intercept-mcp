import { describe, it, expect, vi, beforeEach } from "vitest";
import { pdfHandler, isPdfUrl } from "../../handlers/pdf.js";
import { textPdf } from "../fixtures/pdf.js";

describe("isPdfUrl", () => {
  it("matches .pdf URLs", () => {
    expect(isPdfUrl("https://example.com/paper.pdf")).toBe(true);
    expect(isPdfUrl("https://example.com/paper.PDF")).toBe(true);
    expect(isPdfUrl("https://example.com/paper.pdf?dl=1")).toBe(true);
  });

  it("does not match non-pdf URLs", () => {
    expect(isPdfUrl("https://example.com/article")).toBe(false);
    expect(isPdfUrl("https://example.com/pdf-viewer")).toBe(false);
    expect(isPdfUrl("https://example.com/view?file=report.pdf")).toBe(false);
  });
});

describe("pdfHandler", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("has correct name and patterns", () => {
    expect(pdfHandler.name).toBe("pdf");
    expect(pdfHandler.patterns.some(p => p.test("https://example.com/doc.pdf"))).toBe(true);
    expect(pdfHandler.patterns.some(p => p.test("https://example.com/doc.pdf#page=1"))).toBe(true);
    expect(pdfHandler.patterns.some(p => p.test("https://example.com/view?file=report.pdf"))).toBe(false);
  });

  it("returns null on HTTP error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("Not Found", { status: 404 })
    );
    const result = await pdfHandler.handle("https://example.com/missing.pdf");
    expect(result).toBeNull();
  });

  it("returns null on network error", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("Network error"));
    const result = await pdfHandler.handle("https://example.com/error.pdf");
    expect(result).toBeNull();
  });

  it("reports corrupt PDF bytes as unavailable", async () => {
    const mockBuffer = new ArrayBuffer(10);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(mockBuffer, {
        status: 200,
        headers: { "Content-Type": "application/pdf" },
      })
    );

    const result = await pdfHandler.handle("https://example.com/scanned.pdf");
    expect(result).not.toBeNull();
    expect(result!.source).toBe("pdf");
    expect(result!.content).toContain("example.com/scanned.pdf");
    expect(result!.completeness).toBe("unavailable");
  });

  it("accepts a real short text-layer PDF", async () => {
    const content = "Public notice: office closes at noon on Friday.";
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(textPdf([content]), { headers: { "content-type": "application/pdf" } }));
    expect(await pdfHandler.handle("https://example.com/notice.pdf")).toMatchObject({ content, completeness: "complete", mediaType: "application/pdf" });
  });

  it.each(["", "1", "Page 1 of 1"])("does not treat blank text or page furniture %j as a readable PDF", async content => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(textPdf([content]), { headers: { "content-type": "application/pdf" } }));
    const result = await pdfHandler.handle("https://example.com/scan.pdf");
    expect(result?.completeness).toBe("unavailable");
    expect(result?.content).toContain("OCR was not performed");
  });

  it("marks a PDF with a text page and a blank or scanned page partial", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(textPdf(["A readable public notice.", ""]), { headers: { "content-type": "application/pdf" } }));
    expect(await pdfHandler.handle("https://example.com/mixed.pdf")).toMatchObject({ content: "A readable public notice.", completeness: "partial" });
  });

  it("does not call a HTTP 206 PDF complete even when its fragment parses", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(textPdf(["A readable public notice."]), { status: 206, headers: { "content-type": "application/pdf" } }));
    expect((await pdfHandler.handle("https://example.com/partial.pdf"))?.completeness).toBe("partial");
  });

  it("rejects an incomplete PDF even if the parser could recover its text", async () => {
    const bytes = textPdf(["A readable public notice."]);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(bytes.subarray(0, bytes.length - 5), { headers: { "content-type": "application/pdf" } }));
    expect((await pdfHandler.handle("https://example.com/truncated.pdf"))?.completeness).toBe("unavailable");
  });

  it("defers a PDF-named HTML response to normal page extraction", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("<html><body>Download help</body></html>", { headers: { "content-type": "text/html" } }));
    expect(await pdfHandler.handle("https://example.com/help.pdf")).toBeNull();
  });
});
