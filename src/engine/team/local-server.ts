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
  planner: [
    "issue_create",
    "issue_get",
    "issue_list",
    "issue_search",
    "issue_note",
    "issue_update",
    "feature_start",
    "feature_list",
    "feature_brief",
    "task_start",
    "task_brief",
    "task_close",
    "task_abandon",
    "check_dry_run",
    "run_list",
    "settings_get",
    "code_graph_scope",
    "code_graph_find",
  ],
  worker: ["task_brief", "task_close", "code_graph_find", "code_graph_symbol"],
  reviewer: ["feature_brief", "feature_review", "issue_get", "code_graph_find", "code_graph_symbol", "code_graph_impact"],
};

/**
 * Instruction given when a role runs on a local model (trustmybot/tmb#1089, trustmybot/tmb#1117):
 * without it, small local models stop early, guess wrong MCP tool names, pass a wrong `role` such as
 * `"assistant"` to tmb's tools, or try to start subagents directly instead of running `startOn`.
 */
export function localRoleInstruction(roleName: string, toolName: (tool: string) => string, plannerStartSentence?: string): string {
  const tools = Object.hasOwn(LOCAL_ROLE_TOOLS, roleName) ? LOCAL_ROLE_TOOLS[roleName] : undefined;
  const sentences: string[] = [];
  if (roleName !== "planner") {
    const work = roleName === "worker" ? "task" : roleName === "reviewer" ? "review" : "work";
    sentences.push(`Do the whole ${work} now, without asking anything.`);
  }
  if (tools !== undefined) {
    sentences.push(`tmb's tools are named ${tools.map(toolName).join(", ")}.`);
  }
  sentences.push(`On each call to a tool of tmb's, pass role "${roleName}".`);
  if (roleName === "planner") {
    sentences.push(
      plannerStartSentence ??
        "Start a worker or a reviewer only by running the startOn command of its brief, then read task_brief or feature_brief when it ends.",
    );
  } else if (roleName === "worker") {
    sentences.push("You are done only when task_close says the task is closed.");
  } else if (roleName === "reviewer") {
    sentences.push("You are done only when feature_review has recorded your verdict.");
  }
  sentences.push("Leave out each optional input of a tool that you do not need.");
  return sentences.join(" ");
}

/** The local server, model and optional effort a planner session runs on (trustmybot/tmb#1117). */
export type LocalSession = { readonly server: string; readonly model: string; readonly effort?: string };

const LOCAL_SERVER_VARIABLE = "TMB_LOCAL_SERVER";
const LOCAL_MODEL_VARIABLE = "TMB_LOCAL_MODEL";
const LOCAL_EFFORT_VARIABLE = "TMB_LOCAL_EFFORT";

/** The environment variable names a local planner session carries to its tool server, hooks and shell. */
export const LOCAL_SESSION_VARIABLES: readonly string[] = [LOCAL_SERVER_VARIABLE, LOCAL_MODEL_VARIABLE, LOCAL_EFFORT_VARIABLE];

/** The environment variables a local planner session carries to its tool server, hooks and shell. */
export function localSessionEnvironment({ server, model, effort }: LocalSession): Record<string, string> {
  return {
    [LOCAL_SERVER_VARIABLE]: server,
    [LOCAL_MODEL_VARIABLE]: model,
    ...(effort === undefined ? {} : { [LOCAL_EFFORT_VARIABLE]: effort }),
  };
}

/** The local server, model and optional effort a process's environment names for a local planner session; undefined when absent or incomplete. */
export function localSessionOf(env: NodeJS.ProcessEnv): LocalSession | undefined {
  const server = env[LOCAL_SERVER_VARIABLE]?.trim();
  const model = env[LOCAL_MODEL_VARIABLE]?.trim();
  const effort = env[LOCAL_EFFORT_VARIABLE]?.trim();
  if (!server || !model) return undefined;
  return { server, model, ...(effort ? { effort } : {}) };
}

/** `env` without the local planner session's variables, so a role started from it does not inherit them. */
export function withoutLocalSessionVariables(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { [LOCAL_SERVER_VARIABLE]: _server, [LOCAL_MODEL_VARIABLE]: _model, [LOCAL_EFFORT_VARIABLE]: _effort, ...rest } = env;
  return rest;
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
