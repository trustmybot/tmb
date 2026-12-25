// Pre-flight check of a local model server before a host starts, and pair comparison with `server`.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { checkLocalModel, LOCAL_ROLE_TOOLS, LOCAL_SESSION_VARIABLES, localRoleInstruction, LOCAL_SERVER_TIMEOUT_MS, type LocalServerFetch, localSessionEnvironment, localSessionOf, OPERATIONS, registerHostModels, sameRoleModel, servedCodeGraphToolNames, subagentRolesOf, withoutLocalSessionVariables, withRoleModels } from "../../../../src/engine/index.ts";
import { openRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const SERVER = "http://127.0.0.1:11434";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("checkLocalModel", () => {
  test("exports a short positive timeout constant", () => {
    expect(LOCAL_SERVER_TIMEOUT_MS).toBeGreaterThan(0);
    expect(LOCAL_SERVER_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });

  test("refuses when the server does not answer, naming the address and saying to start it", async () => {
    const failing: LocalServerFetch = async () => {
      throw new Error("ECONNREFUSED");
    };
    const refusal = await checkLocalModel(SERVER, "qwen3:8b", { fetch: failing });
    expect(refusal).toContain(SERVER);
    expect(refusal).toMatch(/start the server/i);
  });

  test("refuses when /v1/models does not return a model list", async () => {
    const badStatus: LocalServerFetch = async () => new Response("nope", { status: 503 });
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: badStatus })).toContain(SERVER);

    const badJson: LocalServerFetch = async () => new Response("<html>hi</html>", { status: 200 });
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: badJson })).toMatch(/start the server/i);

    const badShape: LocalServerFetch = async () => jsonResponse({ models: ["qwen3:8b"] });
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: badShape })).toMatch(/start the server/i);
  });

  test("refuses a model not in the server's list, naming the listed models", async () => {
    const fetcher: LocalServerFetch = async (url) => {
      expect(url).toBe(`${SERVER}/v1/models`);
      return jsonResponse({ data: [{ id: "llama3:8b" }, { id: "mistral:latest" }] });
    };
    const refusal = await checkLocalModel(SERVER, "qwen3:8b", { fetch: fetcher });
    expect(refusal).toContain("qwen3:8b");
    expect(refusal).toContain("llama3:8b, mistral:latest");

    const empty: LocalServerFetch = async () => jsonResponse({ data: [] });
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: empty })).toContain("lists no models");
  });

  test("matches a model with no :tag against <name>:latest, and requires exact tag when given", async () => {
    const fetcher: LocalServerFetch = async (url) => {
      if (url.endsWith("/v1/models")) return jsonResponse({ data: [{ id: "qwen3:latest" }] });
      return new Response(null, { status: 404 });
    };
    expect(await checkLocalModel(SERVER, "qwen3", { fetch: fetcher })).toBeNull();
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: fetcher })).toContain("qwen3:latest");
  });

  test("refuses when /api/show returns 200 with capabilities lacking tools, and passes otherwise", async () => {
    const seenBodies: unknown[] = [];
    const withShow = (showResponse: () => Promise<Response>): LocalServerFetch => async (url, init) => {
      if (url.endsWith("/v1/models")) return jsonResponse({ data: [{ id: "qwen3:8b" }] });
      expect(url).toBe(`${SERVER}/api/show`);
      expect(init?.method).toBe("POST");
      seenBodies.push(JSON.parse(String(init?.body)));
      return showResponse();
    };

    const noTools = await checkLocalModel(SERVER, "qwen3:8b", { fetch: withShow(async () => jsonResponse({ capabilities: ["completion", "thinking"] })) });
    expect(noTools).toMatch(/cannot call tools/i);
    expect(seenBodies).toEqual([{ model: "qwen3:8b" }]);

    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: withShow(async () => jsonResponse({ capabilities: ["completion", "tools"] })) })).toBeNull();
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: withShow(async () => new Response(null, { status: 404 })) })).toBeNull();
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: withShow(async () => jsonResponse({ details: {} })) })).toBeNull();
    expect(
      await checkLocalModel(SERVER, "qwen3:8b", {
        fetch: withShow(async () => {
          throw new Error("connection reset");
        }),
      }),
    ).toBeNull();
  });
});

describe("sameRoleModel and withRoleModels with server", () => {
  test("sameRoleModel distinguishes pairs by server", () => {
    expect(sameRoleModel({ model: "qwen3:8b", server: SERVER }, { model: "qwen3:8b", server: SERVER })).toBe(true);
    expect(sameRoleModel({ model: "qwen3:8b", server: SERVER }, { model: "qwen3:8b" })).toBe(false);
    expect(sameRoleModel({ model: "qwen3:8b", server: SERVER }, { model: "qwen3:8b", server: "http://127.0.0.1:8080" })).toBe(false);
  });

  test("withRoleModels and subagentRolesOf leave a pair with a server out, matching no pair set", () => {
    registerHostModels("host-local-files", { takesServer: true });
    const unsetRecord = openRecord({ host_roles: { "host-local-files": "planner" } });
    const localRecord = openRecord({
      host_roles: { "host-local-files": "planner" },
      role_models: { "host-local-files": { worker: { model: "qwen3:8b", effort: "low", server: SERVER } } },
    });
    try {
      const fromUnset = subagentRolesOf(unsetRecord.store, "host-local-files");
      const fromLocal = subagentRolesOf(localRecord.store, "host-local-files");
      expect(fromLocal).toEqual(fromUnset);
      expect(withRoleModels(fromUnset, { "host-local-files": { worker: { model: "qwen3:8b", server: SERVER } } }, "host-local-files")).toEqual(fromUnset);
    } finally {
      unsetRecord.close();
      localRecord.close();
      registerHostModels("host-local-files", {});
    }
  });
});

describe("LOCAL_ROLE_TOOLS", () => {
  test("names the short tool lists for the planner, the worker and the reviewer, each a served tmb tool, and leaves created roles out", () => {
    expect(LOCAL_ROLE_TOOLS).toEqual({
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
    });
    const allTools = new Set([...Object.keys(OPERATIONS), ...servedCodeGraphToolNames()]);
    for (const tools of Object.values(LOCAL_ROLE_TOOLS)) {
      for (const tool of tools) expect(allTools.has(tool)).toBe(true);
    }
  });
});

describe("localRoleInstruction", () => {
  const hostTool = (tool: string) => `mcp__tmb__${tool}`;

  test("builds the planner instruction with its tools, role, host-neutral default or adapter-supplied startOn sentence, optional-input rule, and no unattended wording", () => {
    const planner = localRoleInstruction("planner", hostTool);
    expect(planner).not.toMatch(/without asking/i);
    expect(planner).not.toContain("Bash");
    expect(planner).toContain(`tmb's tools are named ${LOCAL_ROLE_TOOLS.planner!.map(hostTool).join(", ")}.`);
    expect(planner).toContain('On each call to a tool of tmb\'s, pass role "planner".');
    expect(planner).toContain("Start a worker or a reviewer only by running the startOn command of its brief, then read task_brief or feature_brief when it ends.");
    expect(planner).toContain("Leave out each optional input of a tool that you do not need.");

    const hostSentence = "Start a worker or a reviewer with escalated permissions, then read its brief.";
    const withHost = localRoleInstruction("planner", hostTool, hostSentence);
    expect(withHost).toContain(hostSentence);
    expect(withHost).not.toContain("running the startOn command of its brief,");
  });

  test("builds the worker instruction with host-named tools, role, task_close end and optional-input rule", () => {
    expect(localRoleInstruction("worker", hostTool)).toBe(
      `Do the whole task now, without asking anything. tmb's tools are named mcp__tmb__task_brief, mcp__tmb__task_close, mcp__tmb__code_graph_find, mcp__tmb__code_graph_symbol. On each call to a tool of tmb's, pass role "worker". You are done only when task_close says the task is closed. Leave out each optional input of a tool that you do not need.`,
    );
  });

  test("builds the reviewer instruction with host-named tools, role, feature_review end and optional-input rule", () => {
    expect(localRoleInstruction("reviewer", hostTool)).toBe(
      `Do the whole review now, without asking anything. tmb's tools are named mcp__tmb__feature_brief, mcp__tmb__feature_review, mcp__tmb__issue_get, mcp__tmb__code_graph_find, mcp__tmb__code_graph_symbol, mcp__tmb__code_graph_impact. On each call to a tool of tmb's, pass role "reviewer". You are done only when feature_review has recorded your verdict. Leave out each optional input of a tool that you do not need.`,
    );
  });

  test("builds a created role's instruction with its role and no tool list or shipped-role end", () => {
    const designer = localRoleInstruction("designer", hostTool);
    expect(designer).toBe(
      `Do the whole work now, without asking anything. On each call to a tool of tmb's, pass role "designer". Leave out each optional input of a tool that you do not need.`,
    );
    expect(designer).not.toContain("call to one");
    expect(localRoleInstruction("toString", hostTool)).toBe(
      `Do the whole work now, without asking anything. On each call to a tool of tmb's, pass role "toString". Leave out each optional input of a tool that you do not need.`,
    );
  });

  test("uses the caller's tool-naming function for every tool in LOCAL_ROLE_TOOLS", () => {
    expect(localRoleInstruction("worker", (tool) => `host:${tool}`)).toContain(
      "tmb's tools are named host:task_brief, host:task_close, host:code_graph_find, host:code_graph_symbol.",
    );
  });
});

describe("localSessionEnvironment, localSessionOf and withoutLocalSessionVariables", () => {
  test("round-trips server, model and optional effort and strips them cleanly", () => {
    expect(LOCAL_SESSION_VARIABLES).toEqual(["TMB_LOCAL_SERVER", "TMB_LOCAL_MODEL", "TMB_LOCAL_EFFORT"]);
    const withEffort = localSessionEnvironment({ server: SERVER, model: "gpt-oss:20b", effort: "medium" });
    expect(localSessionOf(withEffort)).toEqual({ server: SERVER, model: "gpt-oss:20b", effort: "medium" });

    const withoutEffort = localSessionEnvironment({ server: SERVER, model: "gpt-oss:20b" });
    expect(localSessionOf(withoutEffort)).toEqual({ server: SERVER, model: "gpt-oss:20b" });

    expect(localSessionOf({})).toBeUndefined();
    expect(localSessionOf({ TMB_LOCAL_SERVER: SERVER })).toBeUndefined();
    expect(localSessionOf({ TMB_LOCAL_MODEL: "gpt-oss:20b" })).toBeUndefined();

    const stripped = withoutLocalSessionVariables({ ...withEffort, KEEP: "yes" });
    expect(stripped).toEqual({ KEEP: "yes" });
    expect(localSessionOf(stripped)).toBeUndefined();
  });
});
