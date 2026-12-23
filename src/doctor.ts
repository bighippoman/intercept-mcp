import { createRequire } from "node:module";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { fetchWithTimeout } from "./fetch-with-timeout.js";
import { withRequestDeadline } from "./request-context.js";
import { workspaceCredentials, workspaceGrants } from "./workspace-client.js";

const require = createRequire(import.meta.url);
const { version } = require("../package.json") as { version: string };
export interface DoctorCheck {
  name: string;
  status: "pass" | "warn" | "fail" | "skip";
  message: string;
  durationMs?: number;
}
export interface DoctorOptions {
  offline?: boolean;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

/** Never include configuration values, response bodies or exception text in diagnostics. */
export function configurationChecks(env: NodeJS.ProcessEnv): DoctorCheck[] {
  const checks: DoctorCheck[] = [];
  const [major, minor] = process.versions.node.split(".").map(Number);
  checks.push({ name: "Node.js", status: major > 22 || (major === 22 && minor >= 18) ? "pass" : "fail", message: `Node ${process.versions.node}; requires 22.18 or newer.` });
  if (env.INTERCEPT_AUTH) {
    try {
      const value: unknown = JSON.parse(env.INTERCEPT_AUTH);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
      const entries = Object.entries(value);
      if (entries.some(([domain, headers]) => !domain.trim() || !headers || typeof headers !== "object" || Array.isArray(headers) || Object.values(headers).some(v => typeof v !== "string"))) throw new Error();
      checks.push({ name: "Private authentication", status: "pass", message: `${entries.length} domain configuration(s) found. Credentials are not displayed or tested against private pages.` });
    } catch {
      checks.push({ name: "Private authentication", status: "fail", message: "INTERCEPT_AUTH must be a JSON object mapping domains to string header values. Correct it before starting Intercept." });
    }
  } else checks.push({ name: "Private authentication", status: "pass", message: "No per-domain credentials configured. Public retrieval is available." });
  if (env.INTERCEPT_AGENT_GRANTS !== undefined) {
    try {
      const grants = workspaceGrants(env.INTERCEPT_AGENT_GRANTS);
      checks.push({ name: "Research workspaces", status: "pass", message: `Delegated mode with ${grants.size} project grant(s). Editor access is disabled. No IDs or keys are displayed. Expiry and revocation are checked by the API.` });
    } catch {
      checks.push({ name: "Research workspaces", status: "fail", message: "Invalid INTERCEPT_AGENT_GRANTS. Configure 1–100 project UUIDs, each with a lowercase 64-character hex token and a reader, runner or exporter profile. Editor access remains disabled." });
    }
  } else {
    try {
      const configured = workspaceCredentials(env.INTERCEPT_WORKSPACES);
      checks.push({ name: "Research workspaces", status: "pass", message: configured.size ? `${configured.size} project key(s) configured. IDs and keys are hidden; private projects are not contacted by doctor.` : "No project keys configured. New projects can be created; configure keys locally to reopen existing projects." });
    } catch {
      checks.push({ name: "Research workspaces", status: "fail", message: "INTERCEPT_WORKSPACES must be a JSON object mapping project UUIDs to 64-character hexadecimal access keys. No values are displayed." });
    }
  }
  for (const name of ["SEARXNG_URL", "FLARESOLVERR_URL", "WEB_UNLOCKER_URL"]) {
    if (!env[name]) continue;
    try {
      const url = new URL(env[name]!);
      if (!["http:", "https:"].includes(url.protocol)) throw new Error();
      checks.push({ name, status: "pass", message: "Endpoint URL has a valid HTTP(S) format. Its value is hidden." });
    } catch { checks.push({ name, status: "fail", message: `${name} must be a valid HTTP(S) URL.` }); }
  }
  const rendererConfigured = !!env.CF_API_TOKEN && !!env.CF_ACCOUNT_ID;
  checks.push({ name: "Browser rendering configuration", status: (!!env.CF_API_TOKEN !== !!env.CF_ACCOUNT_ID) ? "warn" : "pass", message: rendererConfigured ? "Cloudflare credentials are configured. No billable renderer request was made." : (env.CF_API_TOKEN || env.CF_ACCOUNT_ID) ? "Set both CF_API_TOKEN and CF_ACCOUNT_ID to enable browser rendering." : "Optional browser rendering is not configured; direct and hosted retrieval remain available." });
  checks.push({ name: "Shared public cache", status: "pass", message: env.INTERCEPT_SHARED_CACHE === "false" ? "Disabled by configuration." : env.INTERCEPT_CACHE_READ_ONLY === "true" ? "Enabled in read-only mode." : "Enabled. Public retrievals may submit refresh hints; authenticated content stays private." });
  return checks;
}

async function mcpCheck(): Promise<DoctorCheck> {
  const { createServer } = await import("./server.js");
  const server = createServer();
  const client = new Client({ name: "intercept-doctor", version });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const listed = await client.listTools();
    const names = new Set(listed.tools.map(t => t.name));
    const expected = ["fetch", "fetch_batch", "research", "search", "extract", "research_workspace"];
    if (expected.some(name => !names.has(name))) throw new Error();
    return { name: "Local MCP connection", status: "pass", message: "Protocol handshake succeeded and all six tools are available. This checks the package; use your MCP client's tool list to confirm that client's configuration." };
  } catch {
    return { name: "Local MCP connection", status: "fail", message: "The local MCP handshake failed. Reinstall the package and check the Node.js version." };
  } finally { await client.close().catch(() => {}); await server.close().catch(() => {}); }
}

async function probe(name: string, run: () => Promise<DoctorCheck>, timeoutMs: number): Promise<DoctorCheck> {
  const started = Date.now();
  try { return { ...await withRequestDeadline(timeoutMs, undefined, run), durationMs: Date.now() - started }; }
  catch { return { name, status: "warn", message: "The service could not be reached within the diagnostic deadline. Check connectivity or provider configuration.", durationMs: Date.now() - started }; }
}

export async function runDoctor(options: DoctorOptions = {}) {
  const env = options.env ?? process.env;
  const timeout = Math.min(15_000, Math.max(500, options.timeoutMs ?? 5_000));
  const checks = configurationChecks(env);
  checks.push(await mcpCheck());
  if (options.offline) {
    checks.push({ name: "Network probes", status: "skip", message: "Offline mode: no web or provider requests were made." });
  } else {
    const inspect = (name: string, run: () => Promise<DoctorCheck>) => probe(name, run, timeout);
    const network = [inspect("Direct public retrieval", async () => {
      const response = await fetchWithTimeout("https://example.com/", { headers: { Accept: "text/html" } }, timeout);
      const text = await response.text();
      return { name: "Direct public retrieval", status: response.ok && text.includes("Example Domain") ? "pass" : "warn", message: response.ok && text.includes("Example Domain") ? "Retrieved the expected public example page." : `The example page did not return the expected content (HTTP ${response.status}).` };
    }), inspect("Hosted retrieval", async () => {
      const response = await fetchWithTimeout("https://r.jina.ai/https://example.com/", { headers: { Accept: "text/markdown" } }, timeout);
      const text = await response.text();
      return { name: "Hosted retrieval", status: response.ok && /Example Domain/i.test(text) ? "pass" : "warn", message: response.ok && /Example Domain/i.test(text) ? "Hosted extraction returned the expected public example content." : `Hosted extraction is unavailable or returned unexpected content (HTTP ${response.status}); direct retrieval remains available.` };
    })];
    if (env.INTERCEPT_SHARED_CACHE !== "false") network.push(inspect("agentsweb service", async () => {
      const response = await fetchWithTimeout("https://agentsweb.org/health", {}, timeout);
      const body = await response.json() as { status?: string };
      return { name: "agentsweb service", status: response.ok && body.status === "ok" ? "pass" : "warn", message: response.ok && body.status === "ok" ? "agentsweb reports healthy dependencies." : "agentsweb reports degraded service. Direct Intercept retrieval remains available." };
    }));
    network.push(inspect("Web search", async () => {
      let results = 0;
      let provider = "";
      if (env.BRAVE_API_KEY) {
        const { braveSearch } = await import("./search/brave.js");
        const found = await braveSearch("Example Domain", env.BRAVE_API_KEY, 1);
        results = found?.results.length ?? 0; provider = "configured Brave";
      } else if (env.SEARXNG_URL && !checks.some(c => c.name === "SEARXNG_URL" && c.status === "fail")) {
        const { searxngSearch } = await import("./search/searxng.js");
        const found = await searxngSearch("Example Domain", env.SEARXNG_URL, 1);
        results = found?.results.length ?? 0; provider = "configured SearXNG";
      } else {
        const { duckduckgoSearch } = await import("./search/duckduckgo.js");
        const found = await duckduckgoSearch("Example Domain", 1);
        results = found?.results.length ?? 0; provider = "DuckDuckGo fallback";
      }
      return { name: "Web search", status: results > 0 ? "pass" : "warn", message: results > 0 ? `${provider} returned a result for the public diagnostic query.` : `${provider} returned no usable results. Configure a reliable BRAVE_API_KEY or SEARXNG_URL if search stays unavailable.` };
    }));
    // Context deadline also reaches search helpers, including their downloads.
    checks.push(...await Promise.all(network));
  }
  return { version, checkedAt: new Date().toISOString(), status: checks.some(c => c.status === "fail") ? "error" : checks.some(c => c.status === "warn") ? "warning" : "ok", checks };
}

export async function doctorMain(args: string[]): Promise<number> {
  if (args.some(arg => !["--json", "--offline"].includes(arg))) {
    console.error("Usage: intercept-mcp doctor [--json] [--offline]"); return 2;
  }
  const report = await runDoctor({ offline: args.includes("--offline") });
  if (args.includes("--json")) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`Intercept ${report.version} · ${report.status}\n`);
    for (const check of report.checks) console.log(`${check.status.toUpperCase().padEnd(4)} ${check.name}: ${check.message}${check.durationMs === undefined ? "" : ` (${check.durationMs} ms)`}`);
    console.log("\nDiagnostic output contains no credential values. Network warnings describe this check, not a permanent outage.");
  }
  return report.status === "error" ? 1 : 0;
}
