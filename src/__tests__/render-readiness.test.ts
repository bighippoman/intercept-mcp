import { afterEach, expect, it, vi } from 'vitest';
import { contentReadinessProblem } from '../content-readiness.js';
import { LRUCache } from '../cache.js';
import { performFetch } from '../server.js';

const shell = '# Observations\n\n' + 'Select a station to see the recorded temperature, time of observation and quality checks. '.repeat(3) + '\n\nLoading public observations...';
const records = shell.replace('Loading public observations...', 'Station ALPHA reported 23.5 degrees Celsius.');
const url = 'https://measurements.example.org/public';
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it('retries a loading shell with the public renderer, and refuses a cached result missing the requested text', async () => {
  vi.stubEnv('INTERCEPT_SHARED_CACHE', 'false');
  vi.stubEnv('CF_ACCOUNT_ID', '');
  let observation = records;
  const calls: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const target = String(input); calls.push(target);
    if (target.startsWith('https://r.jina.ai/')) return new Response(observation);
    return new Response(shell, { headers: { 'Content-Type': 'text/markdown' } });
  });
  const cache = new LRUCache(8);
  const first = await performFetch(cache, url, {maxTier:2});
  expect(first.ok).toBe(true);
  expect(first.pipelineResult.result.content).toContain('Station ALPHA');
  observation = records.replace('ALPHA', 'BRAVO');
  const second = await performFetch(cache, url, {maxTier:2, expectedText:'station   bravo'});
  expect(second.pipelineResult.result.content).toContain('Station BRAVO');
  const missing = await performFetch(cache, url, {expectedText:'never present'});
  expect(missing.ok).toBe(false);
  expect(missing.pipelineResult.diagnosis).toMatch(/expected text/i);
  expect(calls.every(target => target.startsWith(url) || target.startsWith('https://r.jina.ai/'))).toBe(true);
  expect((await performFetch(cache, url, {maxTier:1})).pipelineResult.result.content).toContain('Station BRAVO');
});

it('checks visible body text and preserves literal data and documentation examples', () => {
  expect(contentReadinessProblem('Title: ALPHA\nURL Source: https://example.org/ALPHA\nMarkdown Content:\n[Guide](https://example.org/ALPHA)', 'alpha')).toBeTruthy();
  expect(contentReadinessProblem('Runtime example\n```\nLoading data...\n```')).toBeNull();
  expect(contentReadinessProblem('Loading data...', undefined, 'text/plain')).toBeNull();
  expect(contentReadinessProblem('Loading data...\n\nThe data has now loaded and the result is 27.')).toBeNull();
});

it('does not use a cached archive to verify a live record', async () => {
  vi.stubEnv('INTERCEPT_SHARED_CACHE', 'false');
  const cache = new LRUCache(8);
  cache.set(url, {
    result: { content: records, source: 'wayback', sourceKind: 'archive', quality: 1, timing: 0, retrievedAt: new Date().toISOString() },
    attempts: [],
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    new Response(shell, { headers: { 'Content-Type': 'text/markdown' } }));
  const result = await performFetch(cache, url, { expectedText: 'Station ALPHA', maxTier: 1, allowArchive: true });
  expect(result.ok).toBe(false);
});
