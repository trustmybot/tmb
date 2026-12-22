// The MCP annotations tools/list sends, and which tools a role may never call. Each hint was
// checked against the tool's handler: the reason a tool may reach the remote is named beside it.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { listTools } from "../../../../src/engine/tools/server.ts";
import { CODE_GRAPH_TITLES, isOperationName, OPERATIONS, possiblePermissionsOf, servedCodeGraphToolNames, settingsSetPermissions, toolsOutOfReach, WRITING_CODE_GRAPH_TOOLS } from "../../../../src/engine/tools/handlers/index.ts";
import { type Permission, defaultPermissions } from "../../../../src/engine/gates/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

/** tmb's own tools that only read; every code-graph tool tmb serves only reads too. */
const READ_ONLY = [
  "issue_list",
  "issue_get",
  "issue_search",
  "issue_history",
  "issue_form_list",
  "feature_list",
  "feature_brief",
  "task_brief",
  "task_list",
  "task_history",
  "run_list",
  "failed_check_list",
  "settings_get",
  "branching_strategy_scan",
  "team_role_list",
  "code_graph_concept_list",
  "code_graph_area_list",
  "code_graph_database_list",
  "code_graph_database_diagram",
  "skill_eval_report",
];

/** The tools whose call may reach GitHub or another remote, and how. */
const OPEN_WORLD: Record<string, string> = {
  issue_list: "the server waits for a poll of the remote's issues first",
  issue_get: "the server waits for a poll of the remote's issues first",
  issue_search: "the server waits for a poll of the remote's issues first",
  issue_update: "a mirrored issue is changed on its remote first",
  feature_start: "fetches the base branch from origin",
  feature_update: "fetches the base branch from origin and pushes the feature branch",
  feature_abandon: "reads the pull request's state with gh",
  feature_list: "reads pull request states with gh",
  feature_review: "sets the review mark on GitHub",
  feature_waive: "sets the review mark on GitHub",
  feature_pr: "pushes and opens the pull request with gh",
  feature_merge: "reads the pull request and squash-merges it with gh",
  task_start: "in truest mode, fetches the base branch from origin",
  task_close: "pushes the feature branch; in truest mode, fetches the base branch",
  task_review: "sets the review mark on GitHub",
  task_waive: "sets the review mark on GitHub",
  task_pr: "fetches, pushes and opens the pull request with gh",
  skill_eval: "runs the host's evaluation, which calls its model",
  feedback_draft: "reads tmb's bug form from GitHub",
  feedback_send: "opens an issue on tmb's repo through gh",
  branching_strategy_scan: "reads the merged pull requests and the fork flag with gh",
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

  test("recording an issue or a note stays in the record, so neither is open-world", () => {
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(byName.get("issue_create")?.annotations).toEqual({ readOnlyHint: false, openWorldHint: false });
    expect(byName.get("issue_note")?.annotations).toEqual({ readOnlyHint: false, openWorldHint: false });
  });
});

describe("tools out of a role's reach", () => {
  test("the worker keeps task_brief, task_close and the code graph lookups, and loses feature_pr and feature_review", () => {
    const denied: string[] = toolsOutOfReach(defaultPermissions("worker"));
    for (const kept of ["task_brief", "task_close", "code_graph_map", "code_graph_find", "code_graph_symbol", "code_graph_scope", "code_graph_concept_list", "code_graph_area_list", "issue_get"]) {
      expect(denied).not.toContain(kept);
    }
    for (const lost of ["feature_pr", "feature_review", "task_review", "task_start", "task_pr", "issue_create", "settings_set", "settings_answer"]) {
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
    // Only the Human waives, so the planner holds neither waiver; the tools stay for the command line.
    expect(toolsOutOfReach(defaultPermissions("planner"))).toEqual(["feature_review", "feature_waive", "task_review", "task_waive"]);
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
    const withMode = new Set<Permission>([...base, "settings.branching-strategy"]);
    expect(toolsOutOfReach(withMode)).not.toContain("settings_set");
    expect(toolsOutOfReach(new Set<Permission>(base))).toContain("settings_set");
  });

  test("the actions read from a tool's input are always among its possible actions", () => {
    const inputs: unknown[] = [null, {}, { base_branch: "main" }, { branching_strategy: "feature-branch" }, { repos: { a: { branching_strategy: "github-flow", checks: [] } } }, { repos: { a: 1 } }];
    for (const input of inputs) {
      for (const action of settingsSetPermissions(input)) expect(possiblePermissionsOf(OPERATIONS.settings_set)).toContain(action);
    }
    for (const action of OPERATIONS.settings_answer.permission()) expect(possiblePermissionsOf(OPERATIONS.settings_answer)).toContain(action);
  });
});
