// The MCP annotations tools/list sends, and which tools a role may never call. Each hint was
// checked against the tool's handler: the reason a tool may reach the remote is named beside it.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { listTools } from "../../../../src/engine/tools/server.ts";
import { CODE_GRAPH_TITLES, isOperationName, OPERATIONS, possiblePermissionsOf, servedCodeGraphToolNames, toolsOutOfReach, WRITING_CODE_GRAPH_TOOLS } from "../../../../src/engine/tools/handlers/index.ts";
import { type Permission, defaultPermissions } from "../../../../src/engine/gates/index.ts";

setDefaultTimeout(30_000);

/** tmb's own tools that only read; every code-graph tool tmb serves only reads too. */
const READ_ONLY = [
  "issue_list",
  "issue_get",
  "issue_search",
  "issue_history",
  "issue_form_list",
  "task_list",
  "task_history",
  "change_trace",
  "run_list",
  "failed_check_list",
  "failed_review_list",
  "settings_get",
  "command_plan",
  "team_role_list",
  "code_search",
  "code_graph_concept_list",
  "code_graph_area_list",
  "code_graph_database_list",
  "code_graph_database_diagram",
  "skill_search",
  "skill_eval_report",
];

/** The tools whose call may reach GitHub or another remote, and how. */
const OPEN_WORLD: Record<string, string> = {
  issue_list: "the server waits for a poll of the remote's issues first",
  issue_get: "the server waits for a poll of the remote's issues first",
  issue_search: "the server waits for a poll of the remote's issues first",
  issue_update: "looks up an owner/repo#N the record lacks on its remote",
  issue_note: "looks up an owner/repo#N the record lacks on its remote",
  decision_link: "looks up an owner/repo#N the record lacks on its remote",
  issue_confirm_ticks: "closes a mirrored issue that only the confirmed ticks held open",
  issue_answer_edits: "closes a mirrored issue whose last outcome the text it takes settles",
  issue_history: "looks up an owner/repo#N the record lacks on its remote",
  feature_start: "fetches the base branch from origin",
  feature_abandon: "reads the pull request's state with gh",
  feature_list: "fetches the base branch from origin, and sends a waiting review mark",
  feature_review: "sets the review mark on GitHub",
  feature_waive: "sets the review mark on GitHub",
  task_start: "moves a mirrored issue's status on its remote",
  task_close: "pushes the feature branch",
  skill_eval: "runs the host's evaluation, which calls its model",
  command_apply: "a fix may download the code-graph command",
  feedback_draft: "reads tmb's bug form from GitHub",
  feedback_send: "opens an issue on tmb's repo through gh",
  settings_questions: "reads the repos' labels, issue types and fields from their remotes",
};

describe("tools/list annotations", () => {
  const tools = listTools();

  test("every tool states both hints, since a client takes a missing openWorldHint as true", () => {
    for (const tool of tools) {
      expect(typeof tool.annotations?.readOnlyHint).toBe("boolean");
      expect(typeof tool.annotations?.openWorldHint).toBe("boolean");
    }
  });

  test("every tool, tmb's own and code-graph's, has a title and annotations", () => {
    const lacking = tools.filter((tool) => typeof tool.title !== "string" || tool.title.trim() === "" || tool.annotations === undefined).map((tool) => tool.name);
    expect(lacking).toEqual([]);
    expect(tools.some((tool) => !isOperationName(tool.name))).toBe(true);
  });

  test("every code-graph tool tmb may serve has a title, even one a graph lists only later", () => {
    for (const name of servedCodeGraphToolNames()) expect(Object.hasOwn(CODE_GRAPH_TITLES, name)).toBe(true);
  });

  test("no two tools share a title", () => {
    const titles = tools.map((tool) => tool.title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  test("readOnlyHint is true on exactly the tools that only read", () => {
    const own = tools.filter((tool) => isOperationName(tool.name));
    expect(own.filter((tool) => tool.annotations?.readOnlyHint === true).map((tool) => tool.name).sort()).toEqual([...READ_ONLY].sort());
    const served = tools.filter((tool) => !isOperationName(tool.name));
    expect(served.map((tool) => tool.name)).toContain("code_graph_symbol");
    // code-graph's tools that write only its graph database are served by name, each with why (code-graph-passthrough.ts).
    expect(served.filter((tool) => tool.annotations?.readOnlyHint !== true).map((tool) => tool.name).sort()).toEqual(Object.keys(WRITING_CODE_GRAPH_TOOLS).sort());
  });

  test("openWorldHint is true on exactly the tools that may reach the remote", () => {
    expect(tools.filter((tool) => tool.annotations?.openWorldHint === true).map((tool) => tool.name).sort()).toEqual(Object.keys(OPEN_WORLD).sort());
  });

  test("task_brief can write a local spawn alias", () => {
    expect(tools.find((tool) => tool.name === "task_brief")?.annotations).toEqual({ readOnlyHint: false, openWorldHint: false });
  });

  test("creating an issue stays in the record, so it is not open-world", () => {
    expect(tools.find((tool) => tool.name === "issue_create")?.annotations).toEqual({ readOnlyHint: false, openWorldHint: false });
  });
});

describe("tools out of a role's reach", () => {
  test("the worker keeps task_brief, task_close and the code graph lookups, and loses task_start and feature_review", () => {
    const denied: string[] = toolsOutOfReach(defaultPermissions("worker"));
    for (const kept of ["task_brief", "task_close", "code_graph_map", "code_graph_find", "code_graph_symbol", "code_graph_scope", "code_graph_concept_list", "code_graph_area_list", "issue_get"]) {
      expect(denied).not.toContain(kept);
    }
    for (const lost of ["feature_review", "task_start", "issue_create", "settings_set", "settings_answer"]) {
      expect(denied).toContain(lost);
    }
  });

  test("a role is denied exactly the tools none of whose actions it holds", () => {
    for (const role of ["worker", "reviewer", "planner", "made-up"]) {
      const actions = defaultPermissions(role);
      const denied = new Set<string>(toolsOutOfReach(actions));
      for (const [name, operation] of Object.entries(OPERATIONS)) {
        expect(denied.has(name)).toBe(!possiblePermissionsOf(operation).some((action) => actions.has(action)));
      }
    }
    expect(toolsOutOfReach(defaultPermissions("reviewer"))).not.toContain("feature_review");
    // Only the Human waives, so the planner does not hold the waiver; the tool stays for the command line.
    // Nor does it ask itself: the roles it starts ask it.
    expect(toolsOutOfReach(defaultPermissions("planner"))).toEqual(["feature_waive", "question_ask"]);
    for (const role of ["worker", "reviewer", "made-up"]) expect(toolsOutOfReach(defaultPermissions(role))).toContain("question_answer");
  });

  test("a role without code_graph.read is denied every code-graph tool tmb serves; one with it keeps them", () => {
    const served = listTools().filter((tool) => !isOperationName(tool.name)).map((tool) => tool.name);
    const without = toolsOutOfReach(new Set<Permission>(["record.read"]));
    for (const name of served) expect(without).toContain(name);
    const withRead = toolsOutOfReach(new Set<Permission>(["record.read", "code_graph.read"]));
    for (const name of served) expect(withRead).not.toContain(name);
  });

  test("a tool whose action depends on its input stays for a role holding any action it can need", () => {
    const base = [...defaultPermissions("worker")];
    const withSet = new Set<Permission>([...base, "settings.set"]);
    expect(toolsOutOfReach(withSet)).not.toContain("settings_set");
    expect(toolsOutOfReach(withSet)).not.toContain("settings_answer");
    expect(toolsOutOfReach(new Set<Permission>(base))).toContain("settings_set");
  });

  test("the actions read from a tool's input are always among its possible actions", () => {
    for (const action of OPERATIONS.settings_answer.permission()) expect(possiblePermissionsOf(OPERATIONS.settings_answer)).toContain(action);
  });
});
