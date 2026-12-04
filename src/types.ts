export interface FetchResult {
  content: string;
  source: string;
  quality: number;
  timing: number;
  /** Age of the content when served from a cache, in seconds. */
  ageSeconds?: number;
  completeness?: "complete" | "partial" | "unavailable";
  sourceKind?: "live" | "archive" | "metadata" | "image";
  retrievedAt?: string;
  verifiedAt?: string;
  /** Last successful origin retrieval or conditional not-modified check. */
  checkedAt?: string;
  validation?: "retrieved" | "not_modified";
  canonicalUrl?: string;
  contentHash?: string;
  archivedAt?: string;
  title?: string;
  /** Actual response media type, without charset parameters. */
  mediaType?: string;
}

export interface Fetcher {
  name: string;
  tier: number;
  fetch: (url: string) => Promise<FetchResult | null>;
}

export interface PipelineResult {
  result: FetchResult;
  attempts: AttemptRecord[];
  /** Actionable explanation when the page was blocked (challenge, paywall, etc.). */
  diagnosis?: string;
}

export interface AttemptRecord {
  name: string;
  status: "success" | "failed" | "skipped";
  quality?: number;
  timing?: number;
  reason?: string;
}

export interface PipelineOptions {
  expectedText?: string;
  health?: import("./provider-health.js").ProviderHealth;
  maxTier?: number;
  qualityThreshold?: number;
  allowArchive?: boolean;
  /** Fallback strategy invocations, not individual HTTP requests. */
  maxProviderAttempts?: number;
  providerBudget?: ProviderBudget;
}

/** A mutable allowance shared by every URL in one tool call. */
export interface ProviderBudget { remaining: number; limit: number; }

export interface HandlerResult {
  content: string;
  source: string;
  timing: number;
  completeness?: "complete" | "partial" | "unavailable";
  sourceKind?: "live" | "archive" | "metadata" | "image";
  mediaType?: string;
  canonicalUrl?: string;
}

export interface Handler {
  name: string;
  patterns: RegExp[];
  handle: (url: string) => Promise<HandlerResult | null>;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchResponse {
  results: SearchResult[];
  source: string;
  timing: number;
  status?: "ok" | "no_results";
  attempts?: Array<{ source: string; status: "success" | "empty" | "unavailable" }>;
}

export interface SearchOptions {
  /** Restrict freshness of results. Supported by Brave and SearXNG; ignored by DuckDuckGo. */
  freshness?: "day" | "week" | "month" | "year";
  /** 1-based results page. Supported by Brave and SearXNG; ignored by DuckDuckGo. */
  page?: number;
}
