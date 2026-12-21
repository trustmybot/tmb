// tmb's own work without code-graph: with TMB_CODE_GRAPH_DIR naming an empty folder, `tmb init`,
// feature_start, task_start and session start work, as they read git with tmb's own readers, not
// code-graph's; session start keeps the record's state and says why the graph part is missing, and
// doctor names the loader's reason and fix.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { tmbProcesses } from "../../../lib/tmb-processes.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const processes = tmbProcesses("tmb-no-graph-work-");
const emptyCopy = path.join(processes.scratch, "empty-code-graph");
mkdirSync(emptyCopy);
processes.env.TMB_CODE_GRAPH_DIR = emptyCopy;
afterAll(processes.cleanup);

const NOT_INSTALLED = "code-graph is not installed";

describe("tmb without code-graph", () => {
  test("tmb init sets the project up and ends without an error", () => {
    const project = processes.newProject();
    const result = processes.run(["init"], project);
    expect([result.status, result.stderr]).toEqual([0, expect.not.stringContaining(NOT_INSTALLED)]);
    expect(result.stdout).toContain(`The code graph is not built: ${NOT_INSTALLED}`);
    expect(processes.config(project)).toHaveProperty("host_roles");
  });

  test("tmb init in a repo with no commit yet names the first commit", () => {
    const project = path.join(processes.scratch, "no-commit");
    mkdirSync(project);
    processes.git(project, "init", "-q", "-b", "main");
    const result = processes.run(["init"], project);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("no commit yet");
    expect(result.stdout).toContain(`The code graph is not built: ${NOT_INSTALLED}`);
  });

  test("feature_start and task_start start the work", () => {
    const project = processes.setUpProject("true");
    const issue = processes.tool(project, "issue_create", { title: "Without the graph" });
    const feature = processes.tool(project, "feature_start", { name: "feat/no-graph" });
    expect(feature).toMatchObject({ name: "feat/no-graph", baseCommit: processes.git(project, "rev-parse", "main"), state: "open" });
    const task = processes.tool(project, "task_start", { issue_id: issue.id, kind: "code", intent: "Add a file", files: ["src"], criteria: ["SC1: the file exists"], checks: ["true"] });
    expect(task.branch).toMatch(/^tmb\/[0-9a-z]{8}$/);
    expect(processes.git(project, "rev-parse", task.branch)).toBe(feature.baseCommit);
  });

  test("session start keeps the record's state and says why the graph part is missing", () => {
    const project = processes.setUpProject("true");
    const issue = processes.tool(project, "issue_create", { title: "Kept without the graph" });
    processes.tool(project, "feature_start", { name: "feat/kept" });
    processes.tool(project, "task_start", { issue_id: issue.id, kind: "code", intent: "Keep the state", files: ["src"], criteria: ["SC1"], checks: ["true"] });
    const told = processes.sessionStart(project);
    expect(told).not.toContain("tmb could not read the record");
    expect(told).toContain("feat/kept");
    expect(told).toContain("Keep the state");
    expect(told).toContain("## The project, from the code graph");
    expect(told).toContain(NOT_INSTALLED);
  });

  test("tmb doctor names the loader's reason and its fix, not an index to run", () => {
    const project = processes.setUpProject("true");
    const result = processes.run(["doctor"], project);
    const output = `${result.stdout}${result.stderr}`;
    expect(output).toContain(`the code graph is unavailable: ${NOT_INSTALLED}`);
    expect(output).toContain("point TMB_CODE_GRAPH_DIR at a code-graph copy, or unset it and run `tmb update` to reinstall code-graph");
    expect(output).not.toContain("not indexed yet");
    expect(result.stderr).toBe("");
  });
});
