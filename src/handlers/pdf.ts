import { fetchWithTimeout } from "../fetch-with-timeout.js";
import { readDirectResponse } from "../direct-response.js";
import type { Handler, HandlerResult } from "../types.js";

export function isPdfUrl(url: string): boolean {
  try {
    const pathname = new URL(url).pathname;
    return /\.pdf$/i.test(pathname);
  } catch {
    return false;
  }
}

export const pdfHandler: Handler = {
  name: "pdf",
  patterns: [/^[^?#]*\.pdf(?:[?#]|$)/i],
  async handle(url: string): Promise<HandlerResult | null> {
    const start = Date.now();

    try {
      const response = await fetchWithTimeout(url, {}, 30_000);
      const result = await readDirectResponse(response, url, true);
      return result ? { ...result, timing: Date.now() - start } : null;
    } catch {
      return null;
    }
  },
};
