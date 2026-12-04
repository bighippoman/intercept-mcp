import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdir, writeFile, appendFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(process.argv[2] || 'benchmark-results.json');
// A small reproducible public sample, not a universal success-rate claim.
const fixtures = [
  { name: 'React state reference', url: 'https://react.dev/reference/react/useState', terms: ['useState', 'state'], min: 1000 },
  { name: 'Python control flow', url: 'https://docs.python.org/3/tutorial/controlflow.html', terms: ['for', 'range'], min: 1000 },
  { name: 'MDN Array.map', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map', terms: ['map', 'array'], min: 1000 },
  { name: 'Public repository JSON', url: 'https://api.github.com/repos/bighippoman/intercept-mcp', terms: ['intercept-mcp'], min: 100, jsonRepo: 'bighippoman/intercept-mcp' },
  { name: 'Short text-layer PDF', url: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf', terms: ['Dummy PDF file'], min: 10 },
  { name: 'arXiv paper metadata', url: 'https://arxiv.org/abs/1706.03762', terms: ['Attention', 'Transformer'], min: 250, partial: true },
];
// Standard proxy variables can contain credentials and route requests through paid services.
// The benchmark intentionally uses the same unauthenticated direct paths on every machine.
const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => typeof value === 'string' && !/^(INTERCEPT_AUTH|GITHUB_TOKEN|GH_TOKEN|BRAVE_API_KEY|SEARXNG_URL|CF_API_TOKEN|CF_ACCOUNT_ID|FLARESOLVERR_URL|WEB_UNLOCKER_URL|INTERCEPT_PROXIES|HTTPS_PROXY|HTTP_PROXY|ALL_PROXY|NO_PROXY|USE_STEALTH_FETCH)$/i.test(key)));
const transport = new StdioClientTransport({ command: process.execPath, args: [resolve(root, 'build/index.js')], env: { ...env, INTERCEPT_SHARED_CACHE: 'false', INTERCEPT_CACHE_READ_ONLY: 'true' }, stderr: 'ignore' });
const client = new Client({ name: 'intercept-public-benchmark', version: '1.0.0' });
const checks = [];
try {
  await client.connect(transport);
  for (const fixture of fixtures) {
    const start = Date.now();
    try {
      const result = await client.callTool({ name: 'fetch', arguments: { url: fixture.url, noCache: true, allowArchive: false, maxTier: 2, timeoutMs: 25000, maxLength: 30000 } }, undefined, { timeout: 30000 });
      const data = result.structuredContent || {};
      const text = (result.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
      const assertions = {
        readable: !result.isError && data.returnedLength >= fixture.min,
        expectedContent: fixture.terms.every(t => text.toLowerCase().includes(t.toLowerCase())),
        provenance: !!data.source && !!data.retrievedAt && !!data.contentHash && ['live', 'metadata'].includes(data.sourceKind),
        honestCompleteness: fixture.partial ? data.completeness === 'partial' : ['complete', 'partial'].includes(data.completeness),
        bounded: data.returnedLength <= 30000 && (data.contentLength <= data.returnedLength || data.truncated === true),
      };
      if (fixture.jsonRepo) {
        try { assertions.parseableDocument = JSON.parse(result.content[0].text).full_name === fixture.jsonRepo; }
        catch { assertions.parseableDocument = false; }
      }
      checks.push({ name: fixture.name, url: fixture.url, status: Object.values(assertions).every(Boolean) ? 'pass' : 'fail', latency_ms: Date.now() - start, source: data.source, source_kind: data.sourceKind, completeness: data.completeness, returned_characters: data.returnedLength, assertions });
    } catch {
      checks.push({ name: fixture.name, url: fixture.url, status: 'unavailable', latency_ms: Date.now() - start, reason: 'MCP retrieval failed or exceeded its deadline' });
    }
  }
} catch {
  checks.push({ name: 'MCP connection', status: 'fail', reason: 'Could not initialize the installed server' });
} finally { await client.close().catch(() => {}); await transport.close().catch(() => {}); }
const passed = checks.filter(c => c.status === 'pass').length;
const report = { checked_at: new Date().toISOString(), sample: 'Public documentation, metadata, JSON and short PDF fixtures; no paid providers or credentials', passed, total: checks.length, checks };
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
const summary = `## Public retrieval benchmark\n\n${passed}/${checks.length} checks passed. This is a dated sample, not an uptime or universal coverage claim.\n\n| Fixture | Result | Latency |\n|---|---|---|\n${checks.map(c => `| ${c.name} | ${c.status} | ${c.latency_ms ?? 0} ms |`).join('\n')}\n`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
process.exitCode = passed === fixtures.length && checks.length === fixtures.length ? 0 : 1;
