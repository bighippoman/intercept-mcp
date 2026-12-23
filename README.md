# intercept-mcp

Give your AI the ability to read the web. One command, no API keys required.

Intercept turns public web pages into clean Markdown and reports where the content came from, when it was retrieved, and whether it is complete. Multiple retrieval paths help with blocked or JavaScript-heavy pages; unavailable content is reported as a failure.

Handles tweets, YouTube videos (with transcripts when available), arXiv papers, PDFs, Wikipedia articles, and GitHub repos. If the first strategy fails, it tries up to 14 more before giving up.

Works with any MCP client: Claude Code, Claude Desktop, Codex, Cursor, Windsurf, Cline, and more.

<a href="https://glama.ai/mcp/servers/@bighippoman/intercept-mcp">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/@bighippoman/intercept-mcp/badge" alt="intercept-mcp MCP server" />
</a>

## Install

### Claude Code

```bash
claude mcp add intercept -s user -- npx -y intercept-mcp
```

### Codex

```bash
codex mcp add intercept -- npx -y intercept-mcp
```

### Cursor

Settings → MCP → Add Server:

```json
{
  "mcpServers": {
    "intercept": {
      "command": "npx",
      "args": ["-y", "intercept-mcp"]
    }
  }
}
```

### Windsurf

Settings → MCP → Add Server → same JSON config as above.

### Claude Desktop

Add to your `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "intercept": {
      "command": "npx",
      "args": ["-y", "intercept-mcp"]
    }
  }
}
```

### Other MCP clients

Any client that supports stdio MCP servers can run `npx -y intercept-mcp`.

No API keys needed for the `fetch` tool.

### Check the installation

```bash
npx -y intercept-mcp doctor
npx -y intercept-mcp doctor --offline --json
```

The doctor checks Node.js, configuration, an actual local MCP handshake and the six tool registrations. Online mode also probes public direct retrieval, hosted extraction, agentsweb dependency health and your configured search provider (or the DuckDuckGo fallback). It never prints credential values, submits private pages, or calls paid browser rendering. Network warnings describe the current sample; they do not mean every retrieval path is unavailable. Offline mode makes no network requests. Configuration or local MCP errors exit with code 1; provider warnings exit with code 0.

Use [guided setup](https://agentsweb.org/integrations) for client-specific instructions. The website's connection check verifies the public API; `doctor` verifies the local package. Confirm the registered tools inside your MCP client to check its own configuration.

### New in 6.4

[Delegated access](#delegated-access) lets an editor limit a research agent to one project. Use a reader, runner or exporter key from Agentsweb 2.4.0 or later. Verify the installed version and run `intercept-mcp doctor --offline` before connecting a delegated client. Older releases ignore the grant setting.

### New in 6.3

- Direct retrieval preserves native JSON, CSV and plain text. The first text block of a native `fetch` response contains the data. Pagination notes and diagnostics are returned separately.
- PDFs are identified by their response type or signature, including extensionless URLs. Short text-layer documents can be read. Blank, corrupt or image-only PDFs report unavailable. Mixed text/scanned documents are marked partial. PDF extraction uses existing text layers, without OCR.
- `fetch` accepts `expectedText` when an agent needs to confirm a rendered record is present. The check runs on the full document before pagination. An unfulfilled check returns an error and leaves previously cached content available.
- `research` returns completed sources and their evidence when its overall time budget expires. Inspect overall and per-source status to decide which sources to retry.

### Research workspaces in 6.2

- A persistent [research workspace](https://agentsweb.org/workspace) connects questions, editable plans, comparison matrices, exact evidence and reviewed updates across the browser and MCP.
- `research_workspace` retrieves saved project requirements, private notes and source preferences. Research runs have source, time and model-token caps, and can pause or resume.
- Immutable evidence preserves the exact quote, source offsets, hash and retrieval time. Model conclusions are labeled inference; later source changes propose updates for explicit acceptance or dismissal.
- Query passages preserve heading paths, fenced code and Markdown tables when they fit the requested budget, and identify clipped structures.
- Optional provider-attempt caps bound fallback work. Session observations adapt ordering within live tiers while preserving authentication and archive boundaries.
- A reproducible, explicitly synthetic evidence evaluation complements deterministic tests and the public live benchmark.

## How it works

URLs are processed in four stages:

### 1. Site-specific handlers

Known URL patterns are routed to dedicated handlers before the fallback pipeline:

| Pattern | Handler | What you get |
|---------|---------|-------------|
| `twitter.com/*/status/*`, `x.com/*/status/*` | Twitter/X | Tweet text, author, media, engagement stats (via third-party APIs) |
| `youtube.com/watch?v=*`, `youtu.be/*` | YouTube | Title, channel, duration, views, description, transcript (when captions available) |
| `arxiv.org/abs/*`, `arxiv.org/pdf/*` | arXiv | Paper metadata, authors, abstract, categories |
| `*.pdf` | PDF | Extracted text (text-layer PDFs only) |
| `*.wikipedia.org/wiki/*` | Wikipedia | Clean article content via Wikimedia REST API |
| `github.com/{owner}/{repo}` | GitHub | Raw README.md content |
| `github.com/{o}/{r}/blob/{ref}/{path}` | GitHub | Raw file content, code-fenced by language |
| `github.com/{o}/{r}/issues/{n}`, `/pull/{n}` | GitHub | Issue/PR title, state, body, diff stats, comments (via GitHub API) |
| `github.com/{o}/{r}/releases/tag/{t}`, `/releases/latest` | GitHub | Release notes (via GitHub API) |

The GitHub API endpoints work unauthenticated (60 requests/hour). Set `GITHUB_TOKEN` to raise the limit.

### 2. Shared cache (agentsweb.org)

After specialized handlers, public requests check [agentsweb.org](https://agentsweb.org) for a complete result within the requested freshness window. Partial, stale, mismatched, and blocked responses are rejected. Cache latency depends on the network and storage location.

Complete public live retrievals can contribute refresh hints. agentsweb verifies a page through its own retrieval pipeline before publishing it. Confirmations do not reset retrieval time. An origin HTTP 304 updates `checkedAt` with `validation: "not_modified"` while preserving `retrievedAt` and `verifiedAt`; that successful check counts toward cache freshness. Authenticated, signed, and GitHub-token requests never use the public cache.

Opt out entirely with `INTERCEPT_SHARED_CACHE=false`, or use read-only mode (consume but never contribute) with `INTERCEPT_CACHE_READ_ONLY=true`.

#### agentsweb.org API

agentsweb.org also exposes standalone endpoints for direct use:

- **`/web?q=`** — search the web
- **`/research?q=`** — search + fetch + cache in one call
- **`/fetch?url=`** — fetch on demand, auto-cached
- **`/ask?q=`** — search the existing public cache with natural questions and compact, diverse passages
- **`/projects`** — private research plans, runs, evidence, reviewed changes and revocable viewer shares
- **`/collections`** — create and manage authenticated watched-source collections
- **`/health`**, **`/status-data`** — actual dependency checks and recorded operational metrics

See [agentsweb.org/docs](https://agentsweb.org/docs) for full API documentation.

### 3. Fallback pipeline

If no handler matches (or the handler returns nothing), the URL enters the multi-tier pipeline:

| Tier | Fetchers | Behavior |
|------|----------|----------|
| 0 | agentsweb | Fresh, complete shared content |
| 1 | Native Markdown, direct HTML | Contact the origin first |
| 2 | Cloudflare Browser Run, Jina | Hosted extraction; parallel with a short quality comparison window |
| 3 | Stealth, Codetabs, FlareSolverr, configured unlocker | Additional live retrieval paths |
| 4 | Wayback, Arquivo, Common Crawl, archive.ph; RSS and scholarly/discussion sources | Labeled historical or partial fallbacks |
| 5 | Open Graph metadata | Metadata only; insufficient stubs are failures |

Within live tiers 1–3, successful provider timings can influence ordering in the current session. Direct-origin observations are scoped to the host; hosted-provider observations are shared across that session. Cold-start ordering and tier boundaries stay intact. These observations are not persisted or shared. A successful hosted result stops a slower provider after a 200 ms comparison window. Repeated provider failures trigger a short cooldown. Direct-host health is tracked per host. Historical snapshots never outrun live sources; `noCache` disables archives unless `allowArchive` is explicitly true.

### 4. Caching

Results are cached in-memory with TTL (60 min for successes, 5 min for failures). Max 250 entries with LRU eviction. Failures are cached by retrieval policy, so a shallow failed attempt does not prevent a later broader retry. Duplicate in-flight requests share work while retaining independent cancellation. All three knobs are configurable via `INTERCEPT_CACHE_TTL_MS`, `INTERCEPT_CACHE_FAILURE_TTL_MS`, and `INTERCEPT_CACHE_SIZE`.

## Tools

### `fetch`

Fetch a URL and return readable Markdown or literal native data.

- `url` (string, required) — URL to fetch
- `expectedText` (optional, 1–256 characters) — Require this phrase in the full retrieved body before pagination. Matching ignores case and whitespace differences. New fallback retrieval uses direct or hosted live sources through tier 2. A phrase match establishes the presence of text. Inspect timestamps and use `noCache` or `maxAgeSeconds` when recency matters.
- `maxTier` (number, optional, 1-5) — Stop at this tier for speed-sensitive cases
- `maxLength` (number, optional, default 50000) — Maximum characters to return
- `startIndex` (number, optional, default 0) — Character offset for paginating long content
- `noCache` (boolean, optional) — Skip session and shared caches and fetch live
- `timeoutMs` — Overall deadline, including downloads (default 25000; research 35000)
- `maxAgeSeconds` — Maximum cache age (default 3600; 0 forces retrieval)
- `allowArchive` — Permit labeled historical fallbacks (disabled by `noCache` unless explicitly enabled)
- `maxProviderAttempts` (integer, optional, 1–100) — Maximum fallback strategy invocations, shared across every URL in this tool call. Handlers and cache reads are separate; one strategy may make several HTTP requests. Omit for the full fallback chain.

Long pages are truncated at `maxLength` with a notice telling the agent which `startIndex` continues the content. Structured output reports `source`, `quality`, `contentLength`, `truncated`, `nextStartIndex`, and `cacheAgeSeconds` so agents can branch on them programmatically. It also reports `completeness`, `sourceKind`, `retrievedAt`, `verifiedAt`, `checkedAt`, `validation` when available, `canonicalUrl`, `contentHash`, and `title`. Batch and research use the same evidence fields. Historical sources also expose `archivedAt` when known. Research includes verbatim relevant passages with offsets and citation URLs; set `passagesOnly` to return those excerpts instead of full documents.

Native responses report `mediaType`. JSON can be parsed directly from the first text block when the full document fits the response budget. Collect and join the indicated character windows before parsing a paginated JSON document. Batch and research wrap source content with labels and citations.

Direct image URLs (`.png`, `.jpg`, `.gif`, `.webp`, up to 5 MB) are returned as an MCP **image block** instead of text, so the agent's own vision model can read charts, diagrams, screenshots, and scanned documents. The structured output reports `source: "image"`, `mimeType`, and `bytes`.

### `fetch_batch`

Fetch up to 10 URLs in parallel, each through the same handler/fallback chain.

- `urls` (string[], required, 1-10) — URLs to fetch
- `maxTier`, `noCache`, `maxProviderAttempts` — as in `fetch`; the provider budget is shared across the batch
- `maxLength` (number, optional, default 20000) — Per-URL character budget

### `research`

Search the web and fetch the top results in one call — replaces a search followed by several fetches.

- `query` (string, required) — Search query
- `count` (number, optional, 1-5, default 3) — Results to fetch
- `maxLength` (number, optional, default 20000) — Per-result character budget
- `site` (string, optional) — Restrict to a domain
- `freshness` (string, optional) — `day`, `week`, `month`, or `year`
- `passagesOnly` (boolean, optional) — Return query-relevant excerpts instead of full documents; `maxLength` caps source-text characters per result, excluding labels and citation links
- `timeoutMs` (number, optional) — Overall search and retrieval deadline, default 35000
- `maxProviderAttempts` — Shared fallback strategy budget across the fetched results

Passages include `headingPath`, `kind` (`paragraph`, `code`, `table`, or `list`) and `truncated` structure metadata. Code and tables are preserved as units when they fit; clipped content is explicitly labeled. Passage offsets refer to the full retrieved Markdown, not the formatted tool response. Selected passages are nonsequential, so passage-only results do not provide a `nextStartIndex`.

Overall `status` is `ok` when every selected source was retrieved, `partial` when some succeeded, `failed` when none succeeded or source discovery failed, `no_results` when responding search providers found no results, or `cancelled` for caller cancellation. Each source has `status: "ok" | "failed" | "timed_out" | "cancelled"`. Inspect its separate `completeness` field for extraction limits. `stopReason` is `deadline` or `cancelled` when applicable. A deadline preserves completed sources in their original order. Retry unfinished URLs individually with `fetch`. Total failure and cancellation set `isError: true`. MCP clients may reject a cancelled request instead of delivering its final payload. Cancellation stops unfinished work while allowing another active caller to finish a shared source request.

### `search`

Search the web and return results.

- `query` (string, required) — Search query
- `count` (number, optional, 1-20, default 5) — Number of results
- `site` (string, optional) — Restrict results to a domain
- `freshness` (string, optional) — `day`, `week`, `month`, or `year`
- `page` (number, optional, 1-10) — Results page for pagination

Uses Brave Search API if `BRAVE_API_KEY` is set, then SearXNG (`SEARXNG_URL`, or a public default instance), then DuckDuckGo as an unreliable last resort. Public search services can rate-limit or reject requests; configure your own SearXNG instance or Brave key for dependable operation. `freshness` and `page` are ignored by the DuckDuckGo fallback.

An empty response tries the next provider. Structured output records `status` (`ok` or `no_results`) and `attempts` with `success`, `empty`, or `unavailable` for each attempted provider. A provider outage is not silently presented as a successful search with no matches. Research exposes the corresponding `searchStatus` and `searchAttempts`.

### `research_workspace`

For an autonomous agent, start with [delegated access](#delegated-access) and give it a grant for the specific project. The editor workflow below can create projects and issue private credentials.

Use the same private project in [agentsweb](https://agentsweb.org/workspace) and your MCP client. A typical sequence is `create` → `plan` → inspect/edit the proposed plan → `set_plan` → `run` → `get` → `evidence`. Planning does not start retrieval. `get` returns saved requirements, notes, preferences, the matrix, progress and pending proposals.

Actions: `create`, `get`, `update`, `plan`, `set_plan`, `run`, `pause`, `cancel`, `evidence`, `review`, `share`, `revoke_share`, and `export`. Except `create`, supply `projectId`. A plan contains up to six `entities` (`name`, optional public `url`) and six `criteria` (`name`, optional `description`). The service applies its own validation and resource caps.

```json
{
  "action": "create",
  "question": "Compare Cloudflare Workers and Vercel for a small public app",
  "requirements": "Keep deployment simple; flag uncertain limits",
  "budget": { "max_sources": 8, "max_seconds": 180, "max_ai_tokens": 16000 }
}
```

Creation returns a one-time `privateCredential` and remembers that editor key for the current server session. To reopen a browser-created project or survive a restart, securely set `INTERCEPT_WORKSPACES` in your MCP server configuration as a JSON map of project UUIDs to their access keys:

```json
{
  "env": {
    "INTERCEPT_WORKSPACES": "{\"11111111-1111-4111-8111-111111111111\":\"REPLACE_WITH_YOUR_PRIVATE_64_HEX_ACCESS_KEY\"}"
  }
}
```

This is a credential configuration example, not a tool argument. Never commit the key or put it in a prompt, public URL or ordinary export. The browser's private recovery download contains project credentials. Anyone with an editor key can change the project; a viewer key only reads it. The server stores key hashes and has no account-based recovery. Project requests go directly to the fixed agentsweb origin, refuse redirects, and never enter the public retrieval pipeline.

`pause` preserves progress; `run` with `resume: true` continues the same run and remaining budget. `cancel` ends that run. `review` requires `proposalId` and `reviewAction: "accept" | "dismiss"`; inspect the proposal and pass `expectedRevision` when available. Source updates never silently replace an existing cell. Use `evidenceId` for frozen quotes, and `format: "json" | "markdown" | "csv"` for exports. Viewer shares omit private notes and can be revoked using `shareId`.

Public source content may enter the shared cache. Model-generated interpretations are labeled inference even when their quotes match; exact citation validation is not factual verification. Missing evidence remains a gap. Source, model and scheduling availability can limit a run. See the [workspace API contract](https://github.com/bighippoman/agentsweb/blob/main/docs/research-workspace.md).

#### Delegated access

Use a dedicated MCP process with `INTERCEPT_AGENT_GRANTS` when the agent should have limited rights to existing projects. Choose the smallest profile that covers the task.

| Profile | Allowed workspace actions | What the agent can do |
| --- | --- | --- |
| `reader` | `get`, `evidence` | Inspect the project and its evidence. |
| `runner` | `get`, `evidence`, `run`, `pause` | Start one run of an accepted plan at the approved project revision. Pause that run or resume it with `"resume": true`. |
| `exporter` | `get`, `evidence`, `export` | Export JSON, Markdown or CSV. |

1. From a trusted editor client outside MCP, send `POST /projects/:id/grants` with editor bearer authorization and a JSON body such as `{"profile":"reader","ttl_seconds":3600}`. The lifetime can be 60 to 86,400 seconds. Keep the returned `grant_id` for revocation. Supply the one-time `token` only through the MCP process's private environment.
2. Set `INTERCEPT_AGENT_GRANTS` to a JSON map of 1–100 project UUIDs, each with a matching profile and a 64-character lowercase hexadecimal token. The following example uses a placeholder. Keep editor keys out of this process.

```json
{
  "env": {
    "INTERCEPT_AGENT_GRANTS": "{\"11111111-1111-4111-8111-111111111111\":{\"profile\":\"reader\",\"token\":\"REPLACE_WITH_PRIVATE_GRANT_TOKEN\"}}"
  }
}
```

3. Restart Intercept when changing grants. Run `intercept-mcp doctor --offline` in the same environment to validate the configuration. Only the API can confirm expiry, revocation and run ownership.
4. Call `research_workspace` with `{"action":"get","projectId":"11111111-1111-4111-8111-111111111111"}`. For a runner, use `run` without budget or refresh overrides. The editor can list grants with `GET /projects/:id/grants` and revoke one with `DELETE /projects/:id/grants/:grant_id`.

Setting the variable at startup disables editor and viewer key lookup for the session. Empty or invalid configuration blocks all workspace calls. Agents cannot create or edit projects, read private notes, administer shares or issue grants. Project details and evidence are still visible to readers, so consider their contents before granting access. These restrictions apply to `research_workspace` only.

Intercept sends the grant in the bearer header and the requested profile in `X-Agentsweb-Grant` to the fixed Agentsweb API. Use a Worker that supports delegated access. The client rejects successful responses without a matching profile header and checks the project ID, access type and profile on `get`. It never retries with editor credentials.

Run `npm test -- src/__tests__/agent-grants.test.ts` to exercise all 39 profile and action combinations through an in-memory MCP connection with synthetic credentials and mocked HTTP.

## Verification and live benchmarks

```bash
npm ci
npm run check
npm run benchmark
npm run evaluate
```

Deterministic tests and the offline retrieval evaluation run on pull requests. The evaluation uses 26 hand-authored questions across eight synthetic topics, with development and held-out topic groups, equal 900-character budgets and an independent fixed-window lexical baseline. It checks evidence recall, exact offsets, output limits, code/table preservation and bounded routing. The generated report records its dataset hash and limitations. It does not measure global search, model answer accuracy or general live-web success.

The separate [daily public benchmark](https://github.com/bighippoman/intercept-mcp/actions/workflows/benchmark.yml) exercises six public fixtures covering HTML, metadata, parseable repository JSON and a short PDF through the real stdio MCP server, checking expected content, evidence, output bounds and elapsed time. Missing results fail the sample rather than silently passing. Each run retains a JSON report for 30 days. This small sample measures those URLs at that time; it is not a universal retrieval success rate. `npm run test:live` retains the broader provider-specific exploratory suite.

### `extract`

Extract specific values from a page as JSON instead of markdown prose — for when you need particular data, not the whole page. Honors per-domain auth and proxies.

- `url` (string, required) — The URL to extract from
- `selectors` (object, optional) — Map of field name → CSS selector. Each value is either a selector string (returns the first match's text) or `{ selector, attr?, all? }` — `attr` extracts an attribute (e.g. `href`), `all: true` returns every match as an array.
- `tables` (boolean, optional) — Convert every HTML table to an array of row objects (defaults to true when no `selectors` are given).

```json
{
  "url": "https://shop.example.com/item",
  "selectors": {
    "title": "h1",
    "price": ".price",
    "images": { "selector": "img.gallery", "attr": "src", "all": true }
  }
}
```

Returns the extracted `fields` and/or `tables` as structured output.

## Resources

### `intercept://session/recent`

Markdown list of URLs fetched and cached in this session, most recent first. Re-fetching any of them is instant.

## Prompts

### `research-topic`

Search for a topic and fetch the top results for a multi-source summary.

- `topic` (string) — The topic to research
- `depth` (string, default "3") — Number of top results to fetch

### `extract-article`

Fetch a URL and extract the key points from the content.

- `url` (string) — The URL to fetch and summarize

## Environment variables

| Variable | Required | Description |
|----------|----------|-------------|
| `BRAVE_API_KEY` | No | [Brave Search API](https://brave.com/search/api/) key for search |
| `SEARXNG_URL` | No | Self-hosted SearXNG instance URL (recommended) |
| `GITHUB_TOKEN` | No | GitHub token raising API rate limits for the issue/PR/release handler |
| `INTERCEPT_WORKSPACES` | No | Private JSON map of project UUID → editor or viewer access key for `research_workspace`; never include keys in tool arguments |
| `INTERCEPT_AGENT_GRANTS` | No | [Delegated access](#delegated-access) for `research_workspace`. Maps each project UUID to a profile and a private grant token. Takes precedence over `INTERCEPT_WORKSPACES`. |
| `INTERCEPT_AUTH` | No | JSON map of domain → headers/cookies, to fetch content you're logged in to (see [Per-domain authentication](#per-domain-authentication-intercept_auth)) |
| `CF_API_TOKEN` | No | Cloudflare API token with "Browser Rendering - Edit" permission |
| `CF_ACCOUNT_ID` | No | Cloudflare account ID (required if `CF_API_TOKEN` is set) |
| `USE_STEALTH_FETCH` | No | Set to `true` to enable stealth fetcher (see warning below) |
| `FLARESOLVERR_URL` | No | URL of a [FlareSolverr](https://github.com/FlareSolverr/FlareSolverr) instance (e.g. `http://localhost:8191`) to solve Cloudflare/DDoS-Guard challenges |
| `WEB_UNLOCKER_URL` | No | GET template (with a `{url}` placeholder and your API key) for a commercial web-unlocker like ScrapingBee/ScraperAPI/ZenRows — the paid last resort for the hardest sites |
| `INTERCEPT_SHARED_CACHE` | No | Set to `false` to disable the agentsweb.org shared cache |
| `INTERCEPT_CACHE_READ_ONLY` | No | Set to `true` to consume but never contribute to the shared cache |
| `INTERCEPT_CACHE_TTL_MS` | No | In-memory cache TTL for successful fetches in ms (default `3600000` = 60 min) |
| `INTERCEPT_CACHE_FAILURE_TTL_MS` | No | In-memory cache TTL for failed fetches in ms (default `300000` = 5 min) |
| `INTERCEPT_CACHE_SIZE` | No | Max in-memory cache entries (default `250`) |
| `HTTPS_PROXY` / `HTTP_PROXY` | No | Standard proxy passthrough — routes all outbound fetches (including stealth) through the proxy. Honors `NO_PROXY`. |
| `INTERCEPT_PROXIES` | No | Comma/space-separated list of HTTP(S) proxies to rotate across, with automatic retry through the next proxy on a blocked response. Takes precedence over `HTTPS_PROXY`. |

**Search:** Has a DuckDuckGo fallback but it's rate-limited and unreliable. For production use, self-host [SearXNG](https://docs.searxng.org/) and set `SEARXNG_URL` (see below), or get a [Brave Search API key](https://brave.com/search/api/).

**Fetch:** Works without any keys. Set `CF_API_TOKEN` + `CF_ACCOUNT_ID` to enable Cloudflare Browser Run (formerly Browser Rendering) for JavaScript-heavy pages (SPAs, React sites).

### Stealth fetch (USE_STEALTH_FETCH)

**Use at your own risk.** When enabled, this adds a fetcher that impersonates real browser TLS fingerprints (Chrome/Firefox cipher suites, HTTP/2 settings, header ordering) using [got-scraping](https://github.com/apify/got-scraping). This can bypass bot detection and CAPTCHA triggers on sites that would otherwise block automated requests.

This fetcher runs at tier 3 after the regular raw fetch. If the raw fetch gets blocked (CAPTCHA, Cloudflare challenge, 403), the stealth fetcher retries with browser impersonation.

**This may violate the terms of service of some websites.** The authors of intercept-mcp take no responsibility for how this feature is used. It is disabled by default and must be explicitly opted into.

### Challenge solving (FLARESOLVERR_URL)

The stealth fetcher impersonates a browser's TLS fingerprint, but it can't *execute* a JavaScript challenge — so sites protected by a Cloudflare "Checking your browser" / DDoS-Guard interstitial still block it. [FlareSolverr](https://github.com/FlareSolverr/FlareSolverr) runs a real headless browser that solves the challenge and returns the page HTML.

Run it (Docker):

```bash
docker run -d -p 8191:8191 ghcr.io/flaresolverr/flaresolverr:latest
```

Then set `FLARESOLVERR_URL=http://localhost:8191`. It runs at tier 3 as a last resort after the raw and stealth fetchers, and only when this variable is set. Solving a challenge can take 30–60s, so it's the slowest fetcher — but it recovers pages nothing else can.

### Commercial web unlocker (WEB_UNLOCKER_URL)

For the hardest targets — sites that need residential IP rotation *and* real-browser rendering *and* CAPTCHA handling together — a commercial unlocker is the pragmatic answer. intercept-mcp supports any unlocker that exposes a "GET this URL, return the HTML" endpoint, via a template with a `{url}` placeholder that holds your API key:

```bash
# ScrapingBee
WEB_UNLOCKER_URL='https://app.scrapingbee.com/api/v1/?api_key=KEY&render_js=true&url={url}'
# ScraperAPI
WEB_UNLOCKER_URL='https://api.scraperapi.com/?api_key=KEY&render=true&url={url}'
# ZenRows
WEB_UNLOCKER_URL='https://api.zenrows.com/v1/?apikey=KEY&js_render=true&url={url}'
```

intercept substitutes the (URL-encoded) target for `{url}` and converts the returned HTML (or JSON wrapping it) to markdown. It runs at tier 3 as a paid last resort after the free fetchers, only when this variable is set — and your credentials in the template are only ever sent to the unlocker, never to the target. Bright Data's proxy-based Web Unlocker is just an authenticated proxy, so use `HTTPS_PROXY` / `INTERCEPT_PROXIES` for that instead. **This bills per request.**

### Bring-your-own proxy (HTTPS_PROXY)

If raw fetches start getting flagged, the most effective fix is usually a clean outbound IP — not a fancier fingerprint. intercept-mcp honors the standard `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` env vars, so you can route all outbound traffic through whatever proxy you already have:

```bash
HTTPS_PROXY=http://user:pass@proxy.example.com:8080 npx intercept-mcp
```

This works with any HTTP(S) proxy — a self-hosted Squid, a Tailscale exit node, a $5 VPS running [3proxy](https://github.com/3proxy/3proxy), or commercial residential proxies (Bright Data, Oxylabs, etc.). The stealth fetcher and `got-scraping` calls also pick this up automatically.

### Proxy rotation (INTERCEPT_PROXIES)

A single proxy still presents a single IP, which can itself get flagged under load. Set `INTERCEPT_PROXIES` to a comma- or space-separated list and intercept-mcp round-robins across them, automatically retrying through the next proxy when a request comes back blocked (HTTP 403, 429, 451, 503) or errors:

```bash
INTERCEPT_PROXIES="http://user:pass@p1.example.com:8080,http://user:pass@p2.example.com:8080,http://p3.example.com:8080" npx intercept-mcp
```

Requests spread across the list, and a blocked response is retried through a different egress (up to 3 attempts) before giving up — so a handful of cheap proxies, or a rotating residential endpoint listed multiple times, behave like a pool. `INTERCEPT_PROXIES` takes precedence over `HTTPS_PROXY`, applies per request (so the stealth and archive.ph `got-scraping` calls rotate too), and accepts HTTP(S) proxies. Invalid entries are ignored.

## Per-domain authentication (INTERCEPT_AUTH)

Most of the web is behind a login. `INTERCEPT_AUTH` lets you attach your own headers or cookies to requests for a specific origin, so the fetch tools can read content you're legitimately signed in to — a paid subscription, a private dashboard, an intranet, an authenticated API.

It's a JSON object mapping a domain to a header map. A domain also matches its subdomains:

```bash
INTERCEPT_AUTH='{
  "nytimes.com": { "Cookie": "nyt-s=...; nyt-a=..." },
  "api.acme.com": { "Authorization": "Bearer eyJ..." }
}' npx intercept-mcp
```

To get a cookie: open the site logged-in, open DevTools → Network, copy the `Cookie` request header from any request to that domain.

### Security model — read this before using it

- **Credentials only ever go to the configured origin.** Headers are keyed on the *actual host being contacted*. Requests matching per-domain authentication use direct origin retrieval only. Redirects are revalidated and custom credentials are stripped across origins.
- **Authenticated responses never touch the shared cache.** When a request matches an `INTERCEPT_AUTH` entry, intercept does not read from or write to the public [agentsweb.org](https://agentsweb.org) cache for that URL — so your private/paid content is never published, and you always get *your* authenticated view rather than a stranger's anonymous copy. (The in-process session cache still applies.)
- **Treat the value as a secret.** It contains live session tokens. Environment variables are visible to the process and its children and may be captured in shell history or process listings — prefer a secrets manager or a non-committed env file, and never commit it. Cookies expire, so you'll periodically need to refresh them.
- **You are responsible for authorized use.** Only supply credentials for accounts you own or are permitted to use, and respect each site's terms of service. intercept simply forwards the headers you provide.

## Self-hosting SearXNG

For reliable search, self-host SearXNG with Docker. A config is included in the [repo](https://github.com/bighippoman/intercept-mcp/tree/main/searxng):

```bash
git clone https://github.com/bighippoman/intercept-mcp.git
cd intercept-mcp/searxng && docker compose up -d
```

Then set `SEARXNG_URL=http://localhost:8888`. No rate limits, no CAPTCHAs, aggregates Google + Bing + DuckDuckGo + Wikipedia + Brave.

Or use any existing SearXNG instance — just set `SEARXNG_URL` to its URL.

## URL normalization

Incoming URLs are automatically cleaned:

- Strips 60+ tracking params (UTM, click IDs, analytics, A/B testing, etc.)
- Removes hash fragments
- Upgrades to HTTPS
- Cleans AMP artifacts
- Preserves functional params (`ref`, `format`, `page`, `offset`, `limit`)

## SSRF protection

Agents pass URLs taken from untrusted web content, so the fetch tools refuse anything pointing at local or internal infrastructure: loopback and private IPv4/IPv6 ranges, link-local addresses (including the `169.254.169.254` cloud metadata endpoint), CGNAT, multicast/reserved ranges, and local hostnames (`localhost`, `*.local`, `*.internal`, `*.home.arpa`). Literal IPs are checked, including alternate notations (decimal, hex) normalized by the URL parser; DNS is not resolved, so public hostnames pointing at private IPs are not caught.

## Content quality detection

Each fetcher result is scored for quality. Automatic fail on:

- CAPTCHA / Cloudflare challenges
- Login walls
- HTTP error pages in body
- Content under 200 characters

## Requirements

- Node.js >= 22.18.0
- No API keys required for basic use

## Validate and release

`npm run check` runs deterministic regression tests, builds the package and runs the offline evidence evaluation. `npm run test:live` is the optional network smoke suite; provider availability can vary. `npm pack` produces a reviewable release tarball. `npm publish` runs the deterministic checks again. CI tests Node.js 22 and 24.

Version 6 preserves functional URL variants and changes fallback ordering to live-first. Consumers should use completeness and sourceKind, rather than assuming every successful result is a complete live document. Source content is untrusted data; extraction quality is not an instruction-safety guarantee.
