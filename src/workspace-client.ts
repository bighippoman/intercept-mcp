import { z } from "zod";
import { requestSignal } from "./request-context.js";

const ORIGIN = "https://agentsweb.org";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const TOKEN = /^[a-f0-9]{64}$/i;
const MAX_RESPONSE_BYTES = 2_000_000;
const MAX_KNOWN_SECRETS = 1_000;
export const WORKSPACE_ACTIONS = [
  "create",
  "get",
  "update",
  "plan",
  "set_plan",
  "run",
  "pause",
  "cancel",
  "evidence",
  "review",
  "share",
  "revoke_share",
  "export",
] as const;
export type WorkspaceAction = (typeof WORKSPACE_ACTIONS)[number];

export const AGENT_ACTIONS = ["get", "evidence", "run", "pause", "export"] as const;
const grantSchema = z.strictObject({
  token: z.string().regex(/^[a-f0-9]{64}$/),
  profile: z.enum(["reader", "runner", "exporter"]),
});
type Grant = z.infer<typeof grantSchema>;
const permitted: Record<Grant["profile"], ReadonlySet<WorkspaceAction>> = {
  reader: new Set(["get", "evidence"]),
  runner: new Set(["get", "evidence", "run", "pause"]),
  exporter: new Set(["get", "evidence", "export"]),
};

export function workspaceGrants(raw: string): Map<string, Grant> {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error();
    const entries = Object.entries(value);
    if (!entries.length || entries.length > 100) throw new Error();
    const grants = new Map<string, Grant>();
    for (const [id, grant] of entries) {
      if (!UUID.test(id)) throw new Error();
      grants.set(id, grantSchema.parse(grant));
    }
    return grants;
  } catch {
    // JSON and schema errors may contain configuration fragments.
    throw new Error(
      "Invalid INTERCEPT_AGENT_GRANTS. Check the local project grants and restart. Editor access is disabled.",
    );
  }
}

export function workspaceCredentials(raw?: string): Map<string, string> {
  if (!raw) return new Map();
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error();
    const entries = Object.entries(value);
    if (
      entries.length > 100 ||
      entries.some(
        ([id, token]) =>
          !UUID.test(id) || typeof token !== "string" || !TOKEN.test(token),
      )
    )
      throw new Error();
    return new Map(entries as [string, string][]);
  } catch {
    throw new Error(
      "INTERCEPT_WORKSPACES must map project UUIDs to 64-character hexadecimal access keys. Credential values are not displayed.",
    );
  }
}

export interface WorkspaceRequest {
  action: WorkspaceAction;
  projectId?: string;
  body?: Record<string, unknown>;
  evidenceId?: string;
  shareId?: string;
  format?: "json" | "markdown" | "csv";
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface WorkspaceResponse {
  data: unknown;
  projectId?: string;
  privateCredential?: {
    token: string;
    kind: "editor" | "viewer";
    warning: string;
  };
}

function identifier(value: string | undefined, label: string): string {
  if (!value || !UUID.test(value))
    throw new Error(`${label} must be a project UUID.`);
  return value;
}

function delegatedRequest(
  input: WorkspaceRequest,
  grant: Grant,
): WorkspaceRequest {
  if (!permitted[grant.profile].has(input.action))
    throw new Error("The project grant does not allow this workspace action.");
  const { action, body } = input;
  if (
    (input.evidenceId !== undefined && action !== "evidence") ||
    (input.format !== undefined && action !== "export") ||
    input.shareId !== undefined
  )
    throw new Error("Unexpected fields for the delegated workspace action.");
  const resume = action === "run" && body?.resume === true;
  if (
    body !== undefined &&
    (!body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).some((key) => key !== "resume" || !resume))
  )
    throw new Error(
      "A delegated run accepts only an optional resume flag set to true.",
    );
  // Reconstruct the body so only approved fields ever reach the API.
  return {
    ...input,
    body: action === "run" || action === "pause"
      ? (resume ? { resume: true } : {})
      : undefined,
  };
}

/** This client never enters the public retrieval, auth-header, cache or fallback pipeline. */
export class WorkspaceClient {
  private created = new Map<string, string>();
  private grants?: ReadonlyMap<string, Grant>;
  private knownSecrets = new Set<string>();
  private pendingCredentials = 0;
  constructor(
    private readonly config: () => string | undefined = () =>
      process.env.INTERCEPT_WORKSPACES,
    // Capture the mode at startup. Even an empty or malformed value disables
    // legacy access for this entire session, including projects created locally.
    private readonly grantConfig = process.env.INTERCEPT_AGENT_GRANTS,
  ) {}

  get delegated(): boolean {
    return this.grantConfig !== undefined;
  }

  async request(input: WorkspaceRequest): Promise<WorkspaceResponse> {
    if (this.grantConfig !== undefined) {
      if (!this.grants) {
        this.grants = workspaceGrants(this.grantConfig);
        for (const entry of this.grants.values()) this.knownSecrets.add(entry.token);
      }
      const grant = this.grants.get(identifier(input.projectId, "projectId"));
      if (!grant) throw new Error("No agent grant configured for this project.");
      return this.performRequest(
        delegatedRequest(input, grant),
        grant.token,
        grant.profile,
      );
    }
    const configured = workspaceCredentials(this.config());
    const newSecrets = new Set(
      [...configured.values()].filter(
        (secret) => !this.knownSecrets.has(secret),
      ),
    );
    const issuesCredential =
      input.action === "create" || input.action === "share";
    // Never evict a known key and later expose it in ordinary output. Reserve room
    // before mutations, including concurrent ones, so a returned key cannot be lost.
    if (
      this.knownSecrets.size +
        newSecrets.size +
        this.pendingCredentials +
        Number(issuesCredential) >
      MAX_KNOWN_SECRETS
    )
      throw new Error(
        "Workspace session credential limit reached. Save private recovery keys and restart the server before continuing.",
      );
    for (const secret of newSecrets) this.knownSecrets.add(secret);
    if (issuesCredential) this.pendingCredentials++;
    try {
      const id = input.action === "create" ? undefined : input.projectId;
      const token = id ? this.created.get(id) ?? configured.get(id) : undefined;
      return await this.performRequest(input, token);
    } finally {
      if (issuesCredential) this.pendingCredentials--;
    }
  }

  private async performRequest(
    input: WorkspaceRequest,
    token?: string,
    profile?: Grant["profile"],
  ): Promise<WorkspaceResponse> {
    const action = input.action;
    const id =
      action === "create"
        ? undefined
        : identifier(input.projectId, "projectId");
    if (id && !token)
      throw new Error(
        "No access key is configured for this project. Set INTERCEPT_WORKSPACES locally, or create a project in this server session. Never put a key in tool arguments or URLs.",
      );
    let method = "GET",
      path = id ? `/projects/${id}` : "/projects";
    if (action === "create") method = "POST";
    else if (action === "update") method = "PATCH";
    else if (action === "set_plan") {
      method = "PUT";
      path += "/plan";
    } else if (
      ["plan", "run", "pause", "cancel", "review", "share"].includes(action)
    ) {
      method = "POST";
      path += `/${action}`;
    } else if (action === "evidence")
      path += `/evidence/${identifier(input.evidenceId, "evidenceId")}`;
    else if (action === "revoke_share") {
      method = "DELETE";
      path += `/share/${identifier(input.shareId, "shareId")}`;
    } else if (action === "export")
      path += `/export?format=${input.format ?? "json"}`;
    const signal = AbortSignal.any([
      AbortSignal.timeout(input.timeoutMs ?? 25_000),
      ...[input.signal, requestSignal()].filter((s): s is AbortSignal => !!s),
    ]);
    let response: Response;
    try {
      // Redirects are refused even within agentsweb: a bearer key authorizes only this API path.
      response = await fetch(ORIGIN + path, {
        method,
        signal,
        redirect: "error",
        cache: "no-store",
        headers: {
          Accept:
            action === "export"
              ? "application/json, text/markdown, text/csv"
              : "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(profile ? { "X-Agentsweb-Grant": profile } : {}),
          ...(input.body ? { "Content-Type": "application/json" } : {}),
        },
        ...(input.body && !["GET", "DELETE"].includes(method)
          ? { body: JSON.stringify(input.body) }
          : {}),
      });
    } catch {
      throw new Error(
        signal.aborted
          ? "Workspace request cancelled or timed out. A submitted mutation may already have completed; inspect the project before retrying."
          : "Workspace request failed. No alternate host or retrieval provider was contacted; inspect the project before retrying a mutation.",
      );
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const reason =
        response.status === 401 || response.status === 403
          ? profile
            ? "Access denied. Check the project grant, permissions and expiry."
            : "Access denied; check the configured key and its editor/viewer role."
          : response.status === 409
            ? "Revision or run conflict; read the current project before retrying."
            : response.status === 429
              ? "Workspace rate or resource budget limit reached; retry later."
              : `Workspace API returned HTTP ${response.status}.`;
      throw new Error(reason);
    }
    if (profile && response.headers.get("X-Agentsweb-Grant") !== profile) {
      await response.body?.cancel().catch(() => {});
      throw new Error("The workspace API did not confirm the delegated profile.");
    }
    let text = "";
    const reader = response.body?.getReader();
    if (reader) {
      const decoder = new TextDecoder();
      let bytes = 0;
      try {
        while (true) {
          if (signal.aborted)
            throw new Error("Workspace response timed out or was cancelled.");
          const read = reader.read();
          const { done, value } = await new Promise<
            ReadableStreamReadResult<Uint8Array>
          >((resolve, reject) => {
            const abort = () => {
              void reader.cancel().catch(() => {});
              reject(
                new Error("Workspace response timed out or was cancelled."),
              );
            };
            signal.addEventListener("abort", abort, { once: true });
            read
              .then(resolve, () => reject(new Error("Workspace response interrupted.")))
              .finally(() => signal.removeEventListener("abort", abort));
            if (signal.aborted) abort();
          });
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_RESPONSE_BYTES)
            throw new Error(
              "Workspace response exceeds the 2 MB limit; request a smaller export or individual evidence record.",
            );
          text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
      } finally {
        await reader.cancel().catch(() => {});
      }
    }
    let data: any;
    try {
      data =
        action === "export" && input.format && input.format !== "json"
          ? { format: input.format, content: text }
          : text
            ? JSON.parse(text)
            : {};
    } catch {
      throw new Error("Workspace API returned an invalid JSON response.");
    }
    if (profile) {
      if (
        !data ||
        typeof data !== "object" ||
        ["token", "privateCredential", "notes", "shares", "grants"].some(
          (field) => Object.hasOwn(data, field),
        ) ||
        (action === "get" &&
          (data.access !== "agent" || data.profile !== profile || data.id !== id))
      )
        throw new Error("Unexpected delegated workspace response.");
    }
    let privateCredential:
      { token: string; kind: "editor" | "viewer"; warning: string } | undefined;
    let projectId = id;
    if (action === "create" || action === "share") {
      if (typeof data?.token !== "string" || !TOKEN.test(data.token))
        throw new Error(
          "Workspace API did not return a valid private recovery key.",
        );
      this.knownSecrets.add(data.token);
      if (action === "create") {
        projectId = identifier(data.project?.id, "Returned project ID");
        this.created.set(projectId, data.token);
      }
      privateCredential = {
        token: data.token,
        kind: action === "create" ? "editor" : "viewer",
        warning:
          "PRIVATE RECOVERY KEY: anyone holding this key can access this project. Store it securely in local INTERCEPT_WORKSPACES configuration. Do not publish it or place it in prompts, URLs, source content or shared exports.",
      };
      // A share URL contains a capability fragment. Return the key only in the explicit private field.
      data = { ...data };
      delete data.token;
      delete data.url;
    }
    let serialized = JSON.stringify(data);
    for (const secret of this.knownSecrets)
      serialized = serialized.split(secret).join("[REDACTED]");
    return {
      data: JSON.parse(serialized),
      projectId,
      ...(privateCredential ? { privateCredential } : {}),
    };
  }
}
