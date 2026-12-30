// `tmb issue list`, `tmb task list` and `tmb feature list` pass --repo and --milestone through, so
// each lists only that part of a workspace's record.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { FeatureCommand } from "../../../src/cli/commands/feature.ts";
import { HistoryCommand } from "../../../src/cli/commands/history.ts";
import { IssueCommand } from "../../../src/cli/commands/issue.ts";
import { TaskCommand } from "../../../src/cli/commands/task.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
const HUMAN = { kind: "human" } as const;
const ZERO = "0".repeat(40);

let record: TestRecord;

beforeEach(() => {
  record = openRecord();
  for (const name of ["web", "api"]) mkdirSync(path.join(record.dir, name));
  record.set("repos", { web: { base_branch: "main" }, api: { base_branch: "dev" } });
});

afterEach(() => {
  record.close();
});

/** Issues of web and api, a task cut in each repo and a feature branch in each. */
function seed(): { webIssues: [string, string, string]; apiIssue: string; tasks: { web: string; api: string } } {
  const { store } = record;
  const web = store.registerRepo(HUMAN, "web");
  const api = store.registerRepo(HUMAN, "api");
  const issue = (title: string, repoId: string, milestone?: string) => store.createIssue(PLANNER, { title, repoId, ...(milestone === undefined ? {} : { milestone }) });
  const webIssues: [string, string, string] = [issue("web 1", web, "M1"), issue("web 2", web), issue("web 3", web, "M1")];
  const apiIssue = issue("api 1", api, "M1");
  const webFeature = store.createFeature(HUMAN, { name: "feat/web", baseBranch: "main", baseCommit: ZERO, repo: "web" });
  store.createFeature(HUMAN, { name: "feat/api", baseBranch: "dev", baseCommit: ZERO, repo: "api" });
  const tasks = {
    web: store.appendTask(PLANNER, { issueId: webIssues[0], title: "web task", state: "in_progress", repo: "web", featureId: webFeature }),
    api: store.appendTask(PLANNER, { issueId: apiIssue, title: "api task", state: "in_progress", repo: "api" }),
  };
  return { webIssues, apiIssue, tasks };
}

/** Runs one command in the workspace; returns its exit code and what it printed. */
async function run<C extends { run(args: readonly string[]): Promise<number> }>(Command: new (context: { output: { out(text: string): void; err(text: string): void }; cwd(): string }) => C, args: string[]): Promise<{ code: number; text: string }> {
  const out: string[] = [];
  const command = new Command({ output: { out: (text) => out.push(text), err: (text) => out.push(text) }, cwd: () => record.dir });
  const code = await command.run(args);
  return { code, text: out.join("\n") };
}

describe("the commands pass the filters through", () => {
  test("tmb issue list --repo --milestone, tmb task list --repo, tmb feature list --repo", async () => {
    const { webIssues, apiIssue, tasks } = seed();
    const issues = await run(IssueCommand, ["list", "--repo", "web", "--milestone", "M1", "--json"]);
    expect(issues.code).toBe(0);
    expect((JSON.parse(issues.text) as { issues: { id: string }[] }).issues.map((item) => item.id)).toEqual([webIssues[2], webIssues[0]]);
    const plain = await run(IssueCommand, ["list", "--repo", "api"]);
    expect(plain.code).toBe(0);
    expect(plain.text).toContain("api 1");
    expect(plain.text).not.toContain(apiIssue);
    expect(plain.text).not.toContain("name no repo");
    const taskRun = await run(TaskCommand, ["list", "--repo", "api", "--json"]);
    expect(taskRun.code).toBe(0);
    expect((JSON.parse(taskRun.text) as { id: string }[]).map((task) => task.id)).toEqual([tasks.api]);
    const featureRun = await run(FeatureCommand, ["list", "--repo", "web", "--json"]);
    expect(featureRun.code).toBe(0);
    expect((JSON.parse(featureRun.text) as { name: string }[]).map((feature) => feature.name)).toEqual(["feat/web"]);
  });

  test("human task rows show repeated titles, and JSON IDs route to the correct briefs", async () => {
    const { apiIssue, tasks } = seed();
    const title = "api task";
    const repeated = record.store.appendTask(PLANNER, { issueId: apiIssue, title, state: "in_progress", repo: "api", spec: "The repeated task" });
    const plain = await run(TaskCommand, ["list", "--repo", "api"]);
    expect(plain.code).toBe(0);
    expect(plain.text.match(/api task/g)).toHaveLength(2);
    expect(plain.text).not.toContain(tasks.api);
    expect(plain.text).not.toContain(repeated);

    const json = await run(TaskCommand, ["list", "--repo", "api", "--json"]);
    expect((JSON.parse(json.text) as { id: string; title: string }[]).map(({ id, title }) => ({ id, title }))).toEqual([
      { id: tasks.api, title }, { id: repeated, title },
    ]);
    const brief = await run(TaskCommand, ["brief", repeated]);
    expect(brief.code).toBe(0);
    expect(brief.text).toContain(title);
    expect(brief.text).toContain("The repeated task");
    expect(brief.text).not.toContain(tasks.api);
    expect(brief.text).not.toContain(repeated);
    expect(brief.text).not.toContain(apiIssue);
    const firstBrief = await run(TaskCommand, ["brief", tasks.api]);
    expect(firstBrief.code).toBe(0);
    expect(firstBrief.text).toContain(title);
    expect(firstBrief.text).not.toContain("The repeated task");

    const history = await run(HistoryCommand, [repeated]);
    expect(history.code).toBe(0);
    expect(history.text).toContain("issue: api 1");
    expect(history.text).not.toContain(apiIssue);
    const jsonHistory = await run(HistoryCommand, [repeated, "--json"]);
    expect(JSON.parse(jsonHistory.text)).toMatchObject([{ recordId: repeated, data: { issue_id: apiIssue } }]);
  });

  test("titles stay on one terminal line and a missing task points to the list with IDs", async () => {
    const title = "First\u001b[31m\nSecond\u202e";
    const issue = record.store.createIssue(HUMAN, { title });
    const plain = await run(IssueCommand, ["show", issue]);
    expect(plain.code).toBe(0);
    expect(plain.text.split("\n")[0]).toContain("First [31m Second");
    expect(plain.text).not.toContain("\u001b");
    expect(plain.text).not.toContain("\u202e");

    const json = await run(IssueCommand, ["show", issue, "--json"]);
    expect(JSON.parse(json.text)).toMatchObject({ issue: { id: issue, title } });
    const missing = await run(TaskCommand, ["brief", issue]);
    expect(missing).toEqual({ code: 1, text: "tmb task: No task matches that ID. Run tmb task list --state all --json to see task IDs." });

    const missingJson = await run(TaskCommand, ["brief", issue, "--json"]);
    expect(missingJson).toEqual({ code: 1, text: `tmb task: no task ${issue} in the record` });
  });
});
