import { afterEach, describe, expect, it, vi } from "vitest";
import { configurationChecks, runDoctor } from "../doctor.js";

afterEach(() => vi.restoreAllMocks());
describe("configuration diagnostics", () => {
  it("reports malformed private configuration without revealing its contents", () => {
    const secret = "private-session-secret-123";
    const checks = configurationChecks({ INTERCEPT_AUTH: '{"Cookie":"' + secret });
    expect(checks.find(c => c.name === "Private authentication")?.status).toBe("fail");
    expect(JSON.stringify(checks)).not.toContain(secret);
  });
  it("does not print valid credentials or private endpoint values", () => {
    const checks = configurationChecks({ INTERCEPT_AUTH: JSON.stringify({ "private.example": { Authorization: "Bearer secret-token" } }), SEARXNG_URL: "https://user:secret@search.example/private", CF_API_TOKEN: "secret-token" });
    expect(checks.find(c => c.name === "Private authentication")?.status).toBe("pass");
    expect(checks.find(c => c.name === "Browser rendering configuration")?.status).toBe("warn");
    expect(JSON.stringify(checks)).not.toMatch(/secret-token|private\.example|search\.example/);
  });
  it("rejects invalid endpoint schemes", () => {
    expect(configurationChecks({ SEARXNG_URL: "file:///private" }).find(c => c.name === "SEARXNG_URL")?.status).toBe("fail");
  });
  it("verifies the MCP handshake offline without contacting a network service", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected network"));
    const report = await runDoctor({ offline: true, env: {} });
    expect(report.status).toBe("ok");
    expect(report.checks.find(c => c.name === "Local MCP connection")?.status).toBe("pass");
    expect(fetch).not.toHaveBeenCalled();
  });
});
