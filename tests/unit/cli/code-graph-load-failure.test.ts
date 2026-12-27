// When code-graph cannot load (its native addon is missing, or could not be unpacked), a command, the
// tool server and a hook each give one short message with the reason and the next step, not a stack
// trace, and a run from source brings none (a compiled one does: flow 1.2); `update`, `--version`, `--help`, `uninstall` and the removed `graph` and `index` still run. The failure is made with
// CODE_GRAPH_ADDON naming a file that is not there, as code-graph's own loader reports it.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmbProcesses } from "../../lib/tmb-processes.ts";

setDefaultTimeout(30_000);

const processes = tmbProcesses("tmb-code-graph-load-failure-");
const addon = path.join(processes.scratch, "no-such-addon.node");
processes.env.CODE_GRAPH_ADDON = addon;
processes.env.TMB_STATE_DIR = path.join(processes.scratch, "state");
afterAll(processes.cleanup);

/** The one message: the reason code-graph gave, then the next step; one line, no stack. */
function expectOneShortMessage(stderr: string): void {
  expect(stderr).toStartWith("tmb: code-graph did not load: ");
  expect(stderr).toContain(addon);
  expect(stderr).toContain("run `tmb update`");
  expect(stderr.trimEnd().split("\n")).toHaveLength(1);
  expect(stderr).not.toContain("    at ");
}

describe("tmb when code-graph does not load", () => {
  test("a command that reads the graph says why and what to do, and exits 1", () => {
    const project = processes.newProject();
    const result = processes.run(["tools"], project);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expectOneShortMessage(result.stderr);
  });

  test("the tool server says why and exits 1", () => {
    const result = processes.run(["mcp"], processes.newProject());
    expect(result.status).toBe(1);
    expectOneShortMessage(result.stderr);
  });

  test("a hook gives the same message and exits 0, so it never blocks its host", () => {
    const result = processes.run(["hook", "session-start"], processes.newProject());
    expect(result.status).toBe(0);
    expectOneShortMessage(result.stderr);
  });

  test("the removed graph still says its one line, and index, which reads the graph, gives the message", () => {
    const project = processes.newProject();
    const graph = processes.run(["graph", "find", "anything"], project);
    expect(graph.status).toBe(1);
    expect(graph.stderr).toStartWith("tmb graph is gone: ");
    expect(graph.stderr.trimEnd().split("\n")).toHaveLength(1);
    const index = processes.run(["index"], project);
    expect(index.status).toBe(1);
    expectOneShortMessage(index.stderr);
  });

  test("--version, --help and the help of update and uninstall still run", () => {
    const project = processes.newProject();
    expect(processes.run(["--version"], project)).toMatchObject({ status: 0, stdout: expect.stringContaining("tmb ") });
    expect(processes.run(["--help"], project)).toMatchObject({ status: 0, stdout: expect.stringContaining("Usage: tmb") });
    expect(processes.run(["update", "--help"], project)).toMatchObject({ status: 0, stdout: expect.stringContaining("tmb update") });
    expect(processes.run(["uninstall", "--help"], project)).toMatchObject({ status: 0, stdout: expect.stringContaining("tmb uninstall") });
  });

  // Reading the setting itself without code-graph: tests/unit/engine/workspace/settings.test.ts.
  test.each([
    ["at the top level", 'graph_resolution = "name-based"\n'],
    ["in [repo_defaults]", '[repo_defaults]\ngraph_resolution = "name-based"\n'],
    ["in a repo's table", '[repos.web]\nbase_branch = "main"\ngraph_resolution = "name-based"\n'],
  ])("a project with graph_resolution set %s gets the one message, and its config file stays as written", (_where, text) => {
    const project = processes.newProject();
    const file = path.join(project, ".tmb", "config.toml");
    mkdirSync(path.dirname(file));
    writeFileSync(file, text);
    const result = processes.run(["tools"], project);
    expect(result.status).toBe(1);
    expectOneShortMessage(result.stderr);
    expect(readFileSync(file, "utf8")).toBe(text);
  });
});
