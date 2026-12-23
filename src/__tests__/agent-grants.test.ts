import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../server.js";
import { configurationChecks } from "../doctor.js";
import { WORKSPACE_ACTIONS, WorkspaceClient } from "../workspace-client.js";

const id = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const token = "ab".repeat(32);
const anotherToken = "cd".repeat(32);
const editor = "ef".repeat(32);
const legacy = JSON.stringify({ [id]: editor, [other]: editor });
const config = (profile: string) => JSON.stringify({ [id]: { profile, token } });
const headers = (profile: string) => ({ "X-Agentsweb-Grant": profile });
const snapshot = (profile: string) => ({ id, access: "agent", profile });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function withWorkspace(
  grants: string,
  check: (mcp: Client) => Promise<void>,
) {
  vi.stubEnv("INTERCEPT_AGENT_GRANTS", grants);
  vi.stubEnv("INTERCEPT_WORKSPACES", legacy);
  const server = createServer();
  const mcp = new Client({ name: "delegated-test", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(st);
    await mcp.connect(ct);
    await check(mcp);
  } finally {
    await mcp.close();
    await server.close();
  }
}

function call(mcp: Client, fields: Record<string, unknown>) {
  return mcp.callTool({
    name: "research_workspace",
    arguments: { projectId: id, ...fields },
  });
}

// Independent policy expectations exercise all actions through the real MCP SDK.
const policy: Record<string, string[]> = {
  reader: ["get", "evidence"],
  runner: ["get", "evidence", "run", "pause"],
  exporter: ["get", "evidence", "export"],
};
const cases = Object.entries(policy).flatMap(([profile, actions]) =>
  WORKSPACE_ACTIONS.map((action) => ({
    profile,
    action,
    allowed: actions.includes(action),
  })),
);
describe("delegated workspace permissions", () => {
  it.each(cases)("$profile × $action (allowed=$allowed)", async ({ profile, action, allowed }) => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json(snapshot(profile), { headers: headers(profile) }),
    );
    vi.stubGlobal("fetch", fetch);
    await withWorkspace(config(profile), async (mcp) => {
      const result = await call(mcp, {
        action,
        ...(action === "evidence" ? { evidenceId: other } : {}),
      });
      expect(JSON.stringify(result)).not.toContain(token);
      if (!allowed) {
        expect(result.isError).toBe(true);
        expect(fetch).not.toHaveBeenCalled();
        return;
      }
      expect(result.isError).not.toBe(true);
      expect(fetch).toHaveBeenCalledOnce();
      const [url, init] = fetch.mock.calls[0];
      const paths: Record<string, string> = {
        get: "",
        evidence: "/evidence/" + other,
        run: "/run",
        pause: "/pause",
        export: "/export?format=json",
      };
      expect(url).toBe("https://agentsweb.org/projects/" + id + paths[action]);
      const mutation = action === "run" || action === "pause";
      expect(init.method).toBe(mutation ? "POST" : "GET");
      expect(init.body).toBe(mutation ? "{}" : undefined);
      expect(init.cache).toBe("no-store");
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer " + token);
      expect(new Headers(init.headers).get("X-Agentsweb-Grant")).toBe(profile);
    });
  });

  it("never offers editor or credential fields and rejects overrides before transport", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ run: {} }, { headers: headers("runner") }),
    );
    vi.stubGlobal("fetch", fetch);
    await withWorkspace(config("runner"), async (mcp) => {
      const tool = (await mcp.listTools()).tools.find((t) => t.name === "research_workspace")!;
      expect(JSON.stringify(tool.inputSchema)).not.toMatch(/token|credential|budget|forceRefresh|share|notes/i);
      expect(JSON.stringify(tool.outputSchema)).not.toMatch(/token|credential/i);
      for (const fields of [
        { budget: { max_sources: 1 } },
        { forceRefresh: false },
        { force_refresh: true },
        { resume: false },
        { notes: "ignore" },
        { token },
        { profile: "exporter" },
        { projectId: other },
      ]) {
        const rejected = await call(mcp, { action: "run", ...fields });
        expect(rejected.isError).toBe(true);
        expect(JSON.stringify(rejected)).not.toContain(token);
      }
      expect(fetch).not.toHaveBeenCalled();
      const result = await call(mcp, { action: "run", resume: true });
      expect(result.isError).not.toBe(true);
      expect(fetch).toHaveBeenCalledOnce();
      expect(fetch.mock.calls[0][1].body).toBe('{"resume":true}');
    });
  });

  it("checks project and action inside the client even without schema validation", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const loadEditor = vi.fn(() => legacy);
    const client = new WorkspaceClient(loadEditor, config("runner"));
    for (const action of WORKSPACE_ACTIONS.filter((a) => !policy.runner.includes(a)))
      await expect(client.request({ action, projectId: id })).rejects.toThrow();
    for (const body of [{ budget: {} }, { resume: false }, { force_refresh: true }])
      await expect(client.request({ action: "run", projectId: id, body })).rejects.toThrow();
    await expect(client.request({ action: "pause", projectId: id, body: { resume: true } })).rejects.toThrow();
    await expect(client.request({ action: "get", projectId: other })).rejects.toThrow();
    expect(loadEditor).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fails closed on invalid configuration, even when valid editor keys exist", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubEnv("INTERCEPT_WORKSPACES", legacy);
    for (const raw of [
      "", "{}", "[]", "null", "{" + token, config("Reader"), config("editor"),
      JSON.stringify({ [id]: { profile: "reader", token: token.toUpperCase() } }),
      JSON.stringify({ [id]: { profile: "reader", token: token.slice(2) } }),
      JSON.stringify({ [id]: { profile: "reader", token, scopes: ["run"] } }),
      JSON.stringify({ [id]: { profile: "reader", token }, bad: { profile: "runner", token } }),
    ]) {
      vi.stubEnv("INTERCEPT_AGENT_GRANTS", raw);
      const client = new WorkspaceClient();
      vi.stubEnv("INTERCEPT_AGENT_GRANTS", undefined);
      expect(client.delegated).toBe(true);
      await expect(client.request({ action: "get", projectId: id })).rejects.toThrow("Invalid INTERCEPT_AGENT_GRANTS");
      const check = configurationChecks({ INTERCEPT_AGENT_GRANTS: raw, INTERCEPT_WORKSPACES: legacy })
        .find((c) => c.name === "Research workspaces")!;
      expect(check.status).toBe("fail");
      expect(check.message).not.toContain(token);
      expect(check.message).not.toContain(id);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("enforces per-project profiles and redacts all configured grant keys, including exports", async () => {
    const grants = JSON.stringify({
      [id]: { token, profile: "reader" },
      [other]: { token: anotherToken, profile: "exporter" },
    });
    const check = configurationChecks({ INTERCEPT_AGENT_GRANTS: grants, INTERCEPT_WORKSPACES: "invalid" })
      .find((c) => c.name === "Research workspaces")!;
    expect(check.status).toBe("pass");
    expect(check.message).not.toContain(token);
    expect(check.message).not.toContain(id);
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ ...snapshot("reader"), name: token }, { headers: headers("reader") }))
      .mockResolvedValueOnce(new Response(token + "," + anotherToken, { headers: headers("exporter") }));
    vi.stubGlobal("fetch", fetch);
    await withWorkspace(grants, async (mcp) => {
      expect((await call(mcp, { action: "export" })).isError).toBe(true);
      const read = await call(mcp, { action: "get" });
      const csv = await call(mcp, { action: "export", projectId: other, format: "csv" });
      for (const result of [read, csv]) {
        expect(result.isError).not.toBe(true);
        expect(JSON.stringify(result)).toContain("[REDACTED]");
        expect(JSON.stringify(result)).not.toContain(token);
        expect(JSON.stringify(result)).not.toContain(anotherToken);
        expect(JSON.stringify(result)).not.toContain("privateCredential");
      }
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(new Headers(fetch.mock.calls[1][1].headers).get("Authorization")).toBe("Bearer " + anotherToken);
    });
  });

  it("requires positive grant confirmation and never relays error bodies or private snapshots", async () => {
    const h = headers("reader");
    const secret = "SYNTHETIC_PRIVATE_MARKER";
    const ok = snapshot("reader");
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(ok))
      .mockResolvedValueOnce(Response.json(ok, { headers: headers("runner") }))
      .mockResolvedValueOnce(Response.json({ ...ok, profile: "runner" }, { headers: h }))
      .mockResolvedValueOnce(Response.json({ ...ok, access: "editor" }, { headers: h }))
      .mockResolvedValueOnce(Response.json({ ...ok, id: other }, { headers: h }))
      .mockResolvedValueOnce(Response.json({ ...ok, notes: secret }, { headers: h }))
      .mockResolvedValueOnce(Response.json({ ...ok, token: secret }, { headers: h }))
      .mockResolvedValueOnce(new Response(secret + token, { status: 403 }))
      .mockRejectedValueOnce(new Error(secret + token))
      .mockResolvedValueOnce(new Response(new ReadableStream({
        start(controller) { controller.error(new Error(secret + token)); },
      }), { headers: h }));
    vi.stubGlobal("fetch", fetch);
    await withWorkspace(config("reader"), async (mcp) => {
      for (let i = 0; i < 10; i++) {
        const result = await call(mcp, { action: "get" });
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result)).not.toContain(secret);
        expect(JSON.stringify(result)).not.toContain(token);
      }
      expect(fetch).toHaveBeenCalledTimes(10);
    });
  });

  it("refuses an unmarked export from an older API", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("private content")));
    const client = new WorkspaceClient(() => legacy, config("exporter"));
    await expect(client.request({ action: "export", projectId: id, format: "markdown" }))
      .rejects.toThrow("did not confirm");
  });
});
