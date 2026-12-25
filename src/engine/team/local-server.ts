// Checks a local model server before a host process starts: that the server answers with a model
// list holding the requested model, and (when the server reports capabilities, as Ollama does) that
// the model can call tools (trustmybot/tmb#1089).

/** How long each request to the local server waits before timing out. */
export const LOCAL_SERVER_TIMEOUT_MS = 3_000;

/**
 * The tmb tools each shipped role needs when running on a local model: a long tool list slows
 * down and confuses a small model (trustmybot/tmb#1089). A created role is not listed here and
 * keeps every tool its permissions allow.
 */
export const LOCAL_ROLE_TOOLS: Readonly<Record<string, readonly string[]>> = {
  worker: ["task_brief", "task_close", "code_graph_find", "code_graph_symbol"],
  reviewer: ["feature_brief", "feature_review", "issue_get", "code_graph_find", "code_graph_symbol", "code_graph_impact"],
};

/**
 * Instruction appended after the start line and a blank line when a role runs on a local model
 * (trustmybot/tmb#1089): without it, small local models stop early, guess wrong MCP tool names,
 * or pass a wrong `role` such as `"assistant"` to tmb's tools.
 */
export function localRoleInstruction(roleName: string, toolName: (tool: string) => string): string {
  const work = roleName === "worker" ? "task" : roleName === "reviewer" ? "review" : "work";
  const sentences = [`Do the whole ${work} now, without asking anything.`];
  const tools = Object.hasOwn(LOCAL_ROLE_TOOLS, roleName) ? LOCAL_ROLE_TOOLS[roleName] : undefined;
  if (tools !== undefined) {
    sentences.push(`tmb's tools are named ${tools.map(toolName).join(", ")}.`);
  }
  sentences.push(`On each call to a tool of tmb's, pass role "${roleName}".`);
  if (roleName === "worker") {
    sentences.push("You are done only when task_close says the task is closed.");
  } else if (roleName === "reviewer") {
    sentences.push("You are done only when feature_review has recorded your verdict.");
  }
  sentences.push("Leave out each optional input of a tool that you do not need.");
  return sentences.join(" ");
}

/** The fetch function used to reach a local server; injected in tests. */
export type LocalServerFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Whether a parsed JSON body is an OpenAI-style model list (`{ data: [{ id: string }, ...] }`). */
function modelIdsOf(body: unknown): string[] | null {
  if (typeof body !== "object" || body === null || !Array.isArray((body as { data?: unknown }).data)) return null;
  const ids: string[] = [];
  for (const entry of (body as { data: unknown[] }).data) {
    if (typeof entry !== "object" || entry === null || typeof (entry as { id?: unknown }).id !== "string") return null;
    ids.push((entry as { id: string }).id);
  }
  return ids;
}

/** Whether `model` matches an id in `listed`; a name with no `:tag` also matches `<name>:latest`. */
function matchesListedModel(listed: readonly string[], model: string): boolean {
  if (listed.includes(model)) return true;
  return !model.includes(":") && listed.includes(`${model}:latest`);
}

/**
 * Checks that `server` answers `GET /v1/models` with a list holding `model`, and that
 * `POST /api/show` does not report `capabilities` without `tools`.
 * Returns a one-line refusal reason, or null when the start may proceed.
 */
export async function checkLocalModel(
  server: string,
  model: string,
  options: { fetch?: LocalServerFetch; timeoutMs?: number } = {},
): Promise<string | null> {
  const fetcher = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? LOCAL_SERVER_TIMEOUT_MS;
  const base = server.replace(/\/+$/, "");

  let listed: string[];
  try {
    const response = await fetcher(`${base}/v1/models`, { method: "GET", signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return `local server ${base} did not answer with a model list (HTTP ${response.status}); start the server and try again`;
    const ids = modelIdsOf(await response.json());
    if (ids === null) return `local server ${base} did not answer with a model list; start the server and try again`;
    listed = ids;
  } catch {
    return `local server ${base} did not answer; start the server and try again`;
  }

  if (!matchesListedModel(listed, model)) {
    const available = listed.length === 0 ? "it lists no models" : `it lists ${listed.join(", ")}`;
    return `local server ${base} does not list the model ${JSON.stringify(model)}; ${available}`;
  }

  try {
    const show = await fetcher(`${base}/api/show`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (show.status === 200) {
      const body = (await show.json()) as { capabilities?: unknown } | null;
      if (typeof body === "object" && body !== null && Array.isArray(body.capabilities) && !body.capabilities.includes("tools")) {
        return `the model ${JSON.stringify(model)} on ${base} cannot call tools`;
      }
    }
  } catch {
    // Servers other than Ollama do not serve /api/show; any other answer passes.
  }
  return null;
}
