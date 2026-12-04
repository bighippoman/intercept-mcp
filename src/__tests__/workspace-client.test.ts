import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../server.js";
import { WorkspaceClient, workspaceCredentials } from "../workspace-client.js";
import { configurationChecks } from "../doctor.js";

const id = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const token = "ab".repeat(32),
  viewer = "cd".repeat(32);
const config = () => JSON.stringify({ [id]: token });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("private workspace API client", () => {
  it("contacts only the fixed API with header authentication and refuses redirects", async () => {
    const fetch = vi.fn(async () => Response.json({ id, access: "editor" }));
    vi.stubGlobal("fetch", fetch);
    const result = await new WorkspaceClient(config).request({
      action: "get",
      projectId: id,
    });
    expect(result.data).toEqual({ id, access: "editor" });
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://agentsweb.org/projects/${id}`);
    expect(url).not.toContain(token);
    expect(init.redirect).toBe("error");
    expect(new Headers(init.headers).get("authorization")).toBe(
      `Bearer ${token}`,
    );
  });
  it("requires the exact project key and never sends unrelated credentials", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      new WorkspaceClient(config).request({ action: "get", projectId: other }),
    ).rejects.toThrow("No access key");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("returns creation credentials only in the explicit private field and remembers them for this session", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ project: { id, name: "Compare sources" }, token }),
      )
      .mockResolvedValueOnce(Response.json({ id, reflected: token }));
    vi.stubGlobal("fetch", fetch);
    const client = new WorkspaceClient(() => undefined);
    const created = await client.request({
      action: "create",
      body: { question: "Compare sources" },
    });
    expect(created.privateCredential?.token).toBe(token);
    expect(created.privateCredential?.warning).toContain("PRIVATE");
    expect(JSON.stringify(created.data)).not.toContain(token);
    const reread = await client.request({ action: "get", projectId: id });
    expect(reread.privateCredential).toBeUndefined();
    expect(JSON.stringify(reread)).not.toContain(token);
    expect(
      new Headers(fetch.mock.calls[1][1].headers).get("authorization"),
    ).toBe(`Bearer ${token}`);
  });
  it("redacts share links while keeping a separately labeled viewer recovery key", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          share_id: other,
          token: viewer,
          url: `https://agentsweb.org/workspace?project=${id}#share=${viewer}`,
        }),
      ),
    );
    const result = await new WorkspaceClient(config).request({
      action: "share",
      projectId: id,
      body: {},
    });
    expect(result.privateCredential).toMatchObject({
      token: viewer,
      kind: "viewer",
    });
    expect(result.data).toEqual({ share_id: other });
  });
  it("keeps generated viewer keys private in later reads and exports", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ share_id: other, token: viewer }))
      .mockResolvedValueOnce(
        Response.json({ notes: `Reflected viewer key: ${viewer}` }),
      )
      .mockResolvedValueOnce(new Response(`# Sources\n${viewer}`));
    vi.stubGlobal("fetch", fetch);
    const client = new WorkspaceClient(config);
    await client.request({ action: "share", projectId: id });
    const reread = await client.request({ action: "get", projectId: id });
    const exported = await client.request({
      action: "export",
      projectId: id,
      format: "markdown",
    });
    expect(reread.data).toEqual({ notes: "Reflected viewer key: [REDACTED]" });
    expect(exported.data).toEqual({
      format: "markdown",
      content: "# Sources\n[REDACTED]",
    });
    expect(reread.privateCredential).toBeUndefined();
    expect(exported.privateCredential).toBeUndefined();
  });
  it("bounds secret retention without evicting old keys or issuing an unretainable concurrent key", async () => {
    let current = "",
      activeId = "",
      firstSecret = "";
    let resolveShare!: (response: Response) => void;
    const fetch = vi.fn(async (_url: string, init: RequestInit) =>
      init.method === "POST"
        ? new Promise<Response>((resolve) => {
            resolveShare = resolve;
          })
        : Response.json({ old: firstSecret, viewer }),
    );
    vi.stubGlobal("fetch", fetch);
    const client = new WorkspaceClient(() => current);
    for (let group = 0; group < 10; group++) {
      const entries = Array.from(
        { length: group === 9 ? 99 : 100 },
        (_, index) => {
          const number = group * 100 + index + 1;
          return [
            `10000000-0000-4000-8000-${number.toString(16).padStart(12, "0")}`,
            number.toString(16).padStart(64, "0"),
          ];
        },
      );
      firstSecret ||= entries[0][1];
      activeId = entries[0][0];
      current = JSON.stringify(Object.fromEntries(entries));
      await client.request({ action: "get", projectId: activeId });
    }
    const pending = client.request({ action: "share", projectId: activeId });
    await expect(
      client.request({ action: "share", projectId: activeId }),
    ).rejects.toThrow("session credential limit");
    expect(fetch).toHaveBeenCalledTimes(11);
    resolveShare(Response.json({ share_id: other, token: viewer }));
    expect((await pending).privateCredential?.token).toBe(viewer);
    expect(
      (await client.request({ action: "get", projectId: activeId })).data,
    ).toEqual({ old: "[REDACTED]", viewer: "[REDACTED]" });
  });
  it("never exposes server error bodies or credentials and does not retry mutations", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(`Authorization: Bearer ${token}`, { status: 409 }),
    );
    vi.stubGlobal("fetch", fetch);
    await expect(
      new WorkspaceClient(config).request({
        action: "review",
        projectId: id,
        body: {},
      }),
    ).rejects.toThrow("Revision or run conflict");
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("cancels a stalled response body under the request deadline", async () => {
    let cancelled = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            new ReadableStream({
              cancel() {
                cancelled = true;
              },
            }),
          ),
      ),
    );
    await expect(
      new WorkspaceClient(config).request({
        action: "get",
        projectId: id,
        timeoutMs: 20,
      }),
    ).rejects.toThrow(/timed out|cancelled/);
    expect(cancelled).toBe(true);
  });
  it("rejects oversized responses and keeps export credentials out of plain text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("x".repeat(2_000_001))),
    );
    await expect(
      new WorkspaceClient(config).request({
        action: "export",
        projectId: id,
        format: "markdown",
      }),
    ).rejects.toThrow("2 MB");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(`# Export\n${token}`)),
    );
    const result = await new WorkspaceClient(config).request({
      action: "export",
      projectId: id,
      format: "markdown",
    });
    expect(JSON.stringify(result)).not.toContain(token);
  });
  it("validates workspace configuration without printing keys or project IDs", () => {
    expect(workspaceCredentials(config()).get(id)).toBe(token);
    const checks = configurationChecks({ INTERCEPT_WORKSPACES: config() });
    expect(checks.find((c) => c.name === "Research workspaces")?.status).toBe(
      "pass",
    );
    expect(JSON.stringify(checks)).not.toContain(token);
    expect(JSON.stringify(checks)).not.toContain(id);
    expect(
      configurationChecks({
        INTERCEPT_WORKSPACES: JSON.stringify({ [id]: "secret" }),
      }).find((c) => c.name === "Research workspaces")?.status,
    ).toBe("fail");
  });
});

it("registers the workspace tool without a credential argument and maps review over MCP", async () => {
  vi.stubEnv("INTERCEPT_WORKSPACES", config());
  const fetch = vi.fn(async () =>
    Response.json({
      cell: { id: other, revision: 2 },
      proposal: { status: "accepted" },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const server = createServer(),
    client = new Client({ name: "workspace-test", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(st);
    await client.connect(ct);
    const tool = (await client.listTools()).tools.find(
      (t) => t.name === "research_workspace",
    )!;
    expect(tool).toBeDefined();
    expect(JSON.stringify(tool.inputSchema)).not.toMatch(
      /"token"|"authorization"|"endpoint"/i,
    );
    expect(tool.annotations?.readOnlyHint).toBe(false);
    const result = await client.callTool({
      name: "research_workspace",
      arguments: {
        action: "review",
        projectId: id,
        proposalId: other,
        reviewAction: "accept",
        expectedRevision: 1,
      },
    });
    expect(result.isError).not.toBe(true);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://agentsweb.org/projects/${id}/review`);
    expect(JSON.parse(init.body as string)).toEqual({
      proposal_id: other,
      action: "accept",
      expected_revision: 1,
    });
  } finally {
    await client.close();
    await server.close();
  }
});

it("enforces the backend workspace bounds before making requests and accepts boundary values", async () => {
  vi.stubEnv("INTERCEPT_WORKSPACES", config());
  const fetch = vi.fn(async () => Response.json({ id }));
  vi.stubGlobal("fetch", fetch);
  const server = createServer(),
    client = new Client({ name: "workspace-bounds-test", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const entities = Array.from({ length: 6 }, (_, index) => ({
    name: `${index}`.padEnd(100, "x"),
  }));
  const criteria = Array.from({ length: 6 }, (_, index) => ({
    name: `${index}`.padEnd(100, "x"),
    description: "x".repeat(400),
  }));
  try {
    await server.connect(st);
    await client.connect(ct);
    const invalid = [
      { question: "x".repeat(2001) },
      { name: "x".repeat(101) },
      { requirements: "x".repeat(8001) },
      { notes: "x".repeat(8001) },
      {
        preferredSources: Array.from(
          { length: 25 },
          (_, i) => `https://example.com/${i}`,
        ),
      },
      { budget: { max_sources: 25 } },
      { budget: { max_seconds: 29 } },
      { budget: { max_seconds: 301 } },
      { budget: { max_ai_tokens: 32001 } },
      { plan: { entities: [...entities, { name: "Seventh" }], criteria } },
      { plan: { entities, criteria: [...criteria, { name: "Seventh" }] } },
      { plan: { entities: [{ name: "x".repeat(101) }], criteria } },
      { plan: { entities, criteria: [{ name: "x".repeat(101) }] } },
      {
        plan: {
          entities,
          criteria: [{ name: "Valid", description: "x".repeat(401) }],
        },
      },
    ];
    for (const fields of invalid) {
      const result = await client.callTool({
        name: "research_workspace",
        arguments: { action: "update", projectId: id, ...fields },
      });
      expect(result.isError).toBe(true);
    }
    expect(fetch).not.toHaveBeenCalled();
    const boundary = await client.callTool({
      name: "research_workspace",
      arguments: {
        action: "update",
        projectId: id,
        question: "x".repeat(2000),
        name: "x".repeat(100),
        requirements: "x".repeat(8000),
        notes: "x".repeat(8000),
        preferredSources: Array.from(
          { length: 24 },
          (_, i) => `https://example.com/${i}`,
        ),
        budget: { max_sources: 24, max_seconds: 300, max_ai_tokens: 32000 },
      },
    });
    expect(boundary.isError).not.toBe(true);
    const savedPlan = await client.callTool({
      name: "research_workspace",
      arguments: {
        action: "set_plan",
        projectId: id,
        plan: { entities, criteria },
      },
    });
    expect(savedPlan.isError).not.toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    await client.close();
    await server.close();
  }
});
