import { htmlToMarkdown } from "./html.js";
import { scoreContent } from "./quality.js";
import { detectBlock } from "./classify.js";
import type { FetchResult } from "./types.js";

type DirectContent = Omit<FetchResult, "timing">;

function incompleteResponse(response: Response, byteLength: number): boolean {
  if (response.status === 206 || response.headers.has("content-range")) return true;
  // fetch decompresses encoded bodies, while Content-Length describes the wire
  // representation. Comparing those sizes would mislabel normal compressed pages.
  const encoding = response.headers.get("content-encoding");
  const length = response.headers.get("content-length");
  return (!encoding || encoding.toLowerCase() === "identity") &&
    length !== null && /^\d+$/.test(length) && Number(length) !== byteLength;
}

function decodeText(bytes: Uint8Array, contentType: string, html: boolean): string | null {
  const declared = contentType.match(/\bcharset\s*=\s*["']?([^\s;"']+)/i)?.[1];
  const bom = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" :
    bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" :
    bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? "utf-8" : undefined;
  const meta = html ? new TextDecoder("latin1").decode(bytes.subarray(0, 1024))
    .match(/<meta\b[^>]*\bcharset\s*=\s*["']?([^\s;"'/>]+)/i)?.[1] : undefined;
  try {
    const text = new TextDecoder(bom ?? declared ?? meta ?? "utf-8", { fatal: true }).decode(bytes);
    // A valid decoder alone is not enough: many binary formats contain ASCII.
    return /[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text) ? null : text;
  } catch {
    return null;
  }
}

function csvIsClosed(text: string): boolean {
  let quoted = false;
  let fieldStart = true;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') i++;
        else quoted = false;
      }
    } else if (char === '"' && fieldStart) {
      quoted = true;
      fieldStart = false;
    } else if (char === "," || char === "\t" || char === "\n" || char === "\r") {
      fieldStart = true;
    } else if (!/\s/.test(char)) {
      fieldStart = false;
    }
  }
  return !quoted;
}

function meaningfulPdfText(text: string): boolean {
  // The parser's synthetic page separators are disabled below. Also avoid
  // treating a scanned document's printed page numbers as its readable body.
  const body = text.replace(/^\s*(?:[-–—]+\s*)?(?:page\s*)?\d+(?:\s*(?:of|\/)\s*\d+)?\s*[-–—]*\s*$/gim, "").trim();
  return /[\p{L}\p{N}]{2}/u.test(body);
}

/** Validate a decoded native representation, including confirmed cache bodies. */
export function nativeTextQuality(text: string, contentType: string): number | null {
  const mediaType = contentType.split(";", 1)[0].trim().toLowerCase();
  if (!text.trim() || /[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text)) return null;
  if (/^(?:application|text)\/(?:[\w.+-]+\+)?json$/.test(mediaType)) {
    try { JSON.parse(text); return 0.9; } catch { return null; }
  }
  if (/^(?:application|text)\/(?:x-)?(?:ndjson|jsonlines)$/.test(mediaType)) {
    try { for (const line of text.split(/\r?\n/).filter(line => line.trim())) JSON.parse(line); return 0.9; }
    catch { return null; }
  }
  if (!mediaType.startsWith("text/") && !/^application\/(?:[\w.+-]+\+xml|xml|(?:x-)?(?:yaml|toml)|javascript)$/.test(mediaType)) return null;
  if (/^(?:text\/html|application\/xhtml\+xml)$/.test(mediaType) || !/[\p{L}\p{N}]/u.test(text)) return null;
  if (/^text\/(?:csv|tab-separated-values)$/.test(mediaType) && !csvIsClosed(text)) return null;
  if (/^text\/(?:plain|(?:x-)?markdown)$/.test(mediaType) && detectBlock(text.trim())) return 0;
  return 0.9;
}

async function readPdf(bytes: Uint8Array, url: string, partial: boolean): Promise<DirectContent> {
  const unavailable = (reason: string): DirectContent => ({
    content: `# PDF: ${url}\n\n${reason}`,
    source: "pdf", quality: 0, completeness: "unavailable", mediaType: "application/pdf", canonicalUrl: url,
  });
  if (!/%%EOF\s*$/.test(new TextDecoder("latin1").decode(bytes.subarray(Math.max(0, bytes.length - 2048))))) {
    return unavailable("The PDF is incomplete or invalid; its closing marker is missing. No complete document text was returned.");
  }
  try {
    const { PDFParse } = await import("pdf-parse");
    const parser = new PDFParse({ data: bytes, stopAtErrors: true, isEvalSupported: false });
    try {
      const result = await parser.getText({ pageJoiner: "" });
      const content = result.pages.map(page => page.text.trim()).join("\n\n").trim();
      if (!meaningfulPdfText(content)) {
        return unavailable("No readable document text was found. The PDF may be blank or image-based; OCR was not performed.");
      }
      // A mixed text/scanned document cannot be described as fully extracted.
      partial ||= result.pages.length !== result.total || result.pages.some(page => !meaningfulPdfText(page.text));
      return { content, source: "pdf", quality: partial ? 0.2 : 0.9,
        completeness: partial ? "partial" : "complete", mediaType: "application/pdf", canonicalUrl: url };
    } finally {
      await parser.destroy();
    }
  } catch {
    return unavailable("The PDF could not be parsed. It may be corrupt, encrypted, or unsupported; no complete document text was returned.");
  }
}

/** Parse an origin response without sending literal data through HTML cleanup. */
export async function readDirectResponse(response: Response, requestedUrl: string, pdfOnly = false): Promise<DirectContent | null> {
  if (!response.ok) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  const contentType = response.headers.get("content-type") ?? "";
  let mediaType = contentType.split(";", 1)[0].trim().toLowerCase();
  const prefix = Buffer.from(bytes.subarray(0, 1024)).toString("latin1");
  const canonicalUrl = response.url || requestedUrl;
  const partial = incompleteResponse(response, bytes.byteLength);
  if (mediaType === "application/pdf" || /^\s*%PDF-\d\.\d/.test(prefix)) {
    return readPdf(bytes, canonicalUrl, partial);
  }
  if (pdfOnly) return null;
  // Content-Type mistakes must not expose a binary file as successful text.
  if (/^(?:PK\x03\x04|\x89PNG|GIF8[79]a|\xff\xd8\xff|\x1f\x8b|RIFF|%!PS|\x7fELF)/.test(prefix)) return null;
  const htmlSignature = /^\s*(?:<!--[^]*?-->\s*)*(?:<!doctype\s+html\b|<(?:html|head|body)\b)/i.test(prefix);
  // An explicit text/plain document can itself be an HTML source example.
  // Only sniff HTML when the server supplied no representation type at all.
  const isHtml = /^(?:text\/html|application\/xhtml\+xml)$/.test(mediaType) || (!mediaType && htmlSignature);
  const isJson = /^(?:application|text)\/(?:[\w.+-]+\+)?json$/.test(mediaType);
  const isText = !mediaType || mediaType.startsWith("text/") || isJson ||
    /^application\/(?:[\w.+-]+\+xml|xml|(?:x-)?(?:yaml|toml|ndjson|jsonlines)|javascript)$/.test(mediaType);
  if (!isHtml && !isText) return null;
  const text = decodeText(bytes, contentType, isHtml);
  if (text === null || !text.trim()) return null;
  if (isHtml) {
    mediaType = "text/html";
    const content = htmlToMarkdown(text);
    return { content, source: "raw", quality: partial ? Math.min(0.2, scoreContent(content)) : scoreContent(content),
      completeness: partial ? "partial" : "complete", mediaType, canonicalUrl };
  }
  const quality = nativeTextQuality(text, mediaType || "text/plain");
  if (quality === null) return null;
  return { content: text, source: "raw", quality: partial ? Math.min(0.2, quality) : quality,
    completeness: partial ? "partial" : "complete", mediaType: mediaType || "text/plain", canonicalUrl };
}
