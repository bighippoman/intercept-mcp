/** Per-server circuit breaker. A failed provider is retried after a short cooldown. */
export class ProviderHealth {
  private entries = new Map<string, { failures: number; retryAt: number; successes: number; attempts: number; latencyMs: number }>();
  available(name: string): boolean {
    return (this.entries.get(name)?.retryAt ?? 0) <= Date.now();
  }
  record(name: string, success: boolean, latencyMs = 1000): void {
    const previous = this.entries.get(name) ?? { failures: 0, retryAt: 0, successes: 0, attempts: 0, latencyMs };
    const failures = success ? 0 : previous.failures + 1;
    if (this.entries.size >= 1000 && !this.entries.has(name)) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(name, { failures, retryAt: failures >= 3 ? Date.now() + 30_000 : 0, successes: previous.successes + Number(success), attempts: previous.attempts + 1,
      latencyMs: previous.attempts ? previous.latencyMs * 0.7 + Math.max(1, latencyMs) * 0.3 : Math.max(1, latencyMs) });
  }
  /** Conservative expected latency per success; cold providers retain caller order. */
  expectedCost(name: string): number {
    const entry = this.entries.get(name);
    if (!entry) return 1500;
    if (!this.available(name)) return Infinity;
    return entry.latencyMs / ((entry.successes + 2) / (entry.attempts + 3));
  }
  snapshot() {
    return [...this.entries].map(([provider, value]) => ({ provider, ...value }));
  }
}

export function providerHealthKey(name: string, url: string): string {
  return /^(raw|markdown-endpoint|stealth)$/.test(name) ? `${name}:${new URL(url).host}` : name;
}
