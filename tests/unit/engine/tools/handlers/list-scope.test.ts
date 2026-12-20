setDefaultTimeout(30_000);
// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).

// A planner that works on some repos of a workspace narrows issue_list, task_list and feature_list
// to them with repo, and issue_list by milestone; issue_update's repo takes only the issue's own repo.
// With none of these passed, each answers as before.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError, issueList, issueUpdate, OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { FeatureCommand } from "../../../../../src/cli/commands/feature.ts";
import { IssueCommand } from "../../../../../src/cli/commands/issue.ts";
import { TaskCommand } from "../../../../../src/cli/commands/task.ts";

const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };
const HUMAN: Actor = { kind: "human" };
const ZERO = "0".repeat(40);

let workspace: string;
let store: Store;
let web: string;
let api: string;

beforeEach(() => {
  workspace = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-list-scope-")));
  for (const name of ["web", "api"]) mkdirSync(path.join(workspace, name));
  const opened = openProjectStore(workspace, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "repos", { web: { base_branch: "main" }, api: { base_branch: "dev" } });
  web = store.registerRepo(HUMAN, "web");
  api = store.registerRepo(HUMAN, "api");
});

afterEach(() => {
  store.close();
  rmSync(workspace, { recursive: true, force: true });
});

const context = () => ({ projectDir: workspace });
const list = (input: Record<string, unknown>) => issueList(store, PLANNER, input, context());
const update = (input: Record<string, unknown>) => issueUpdate(store, PLANNER, input, context());
const taskList = (input: Record<string, unknown>) => OPERATIONS.task_list.run(store, PLANNER, input, context()) as { id: string; repo: string | null }[];
const featureList = (input: Record<string, unknown>) => OPERATIONS.feature_list.run(store, PLANNER, input, context()) as { name: string; repo: string | null }[];
const issue = (title: string, repoId?: string, milestone?: string) =>
  store.createIssue(PLANNER, { title, ...(repoId === undefined ? {} : { repoId }), ...(milestone === undefined ? {} : { milestone }) });

async function refusal(call: () => unknown): Promise<HandlerError> {
  try {
    await call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but the call succeeded");
}

/** Issues of web and api, a task cut in each repo and a feature branch in each. */
function seed(): { webIssues: [string, string, string]; apiIssue: string; tasks: { web: string; api: string } } {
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

describe("with no new parameter, each answers as before", () => {
  test("issue_list lists every repo's issues", () => {
    const { webIssues, apiIssue } = seed();
    const answer = list({});
    expect(answer).toEqual(issueList(store, PLANNER, {}));
    expect(answer.total).toBe(4);
    expect(answer.issues.map((listed) => listed.id).sort()).toEqual([...webIssues, apiIssue].sort());
    expect(Object.keys(answer).sort()).toEqual(["issues", "total"]);
  });

  test("task_list and feature_list list every repo's", () => {
    const { tasks } = seed();
    expect(taskList({}).map((task) => task.id).sort()).toEqual([tasks.web, tasks.api].sort());
    expect(featureList({}).map((feature) => feature.name).sort()).toEqual(["feat/api", "feat/web"]);
  });

  test("issue_update without repo leaves the issue's repo as it is", async () => {
    const { apiIssue } = seed();
    const result = await update({ id: apiIssue, title: "renamed" });
    expect(result.changed).toEqual(["title"]);
    expect(result.issue.repoId).toBe(api);
  });
});

describe("issue_list with repo or milestone", () => {
  test("repo lists only that repo's issues, and the answer holds no other key", () => {
    const { webIssues } = seed();
    const answer = list({ repo: "web" });
    expect(answer.issues.map((listed) => listed.id)).toEqual([...webIssues].reverse());
    expect(answer.total).toBe(3);
    expect(Object.keys(answer).sort()).toEqual(["issues", "total"]);
  });

  test("total and paging work on the narrowed list", () => {
    const { webIssues } = seed();
    const first = list({ repo: "web", limit: 2 });
    expect(first.total).toBe(3);
    expect(first.issues.map((listed) => listed.id)).toEqual([webIssues[2], webIssues[1]]);
    expect(first.nextOffset).toBe(2);
    expect(first.more).toBe("1 more open issues are not shown; list again with offset 2 for the next ones.");
    const second = list({ repo: "web", limit: 2, offset: 2 });
    expect(second.issues.map((listed) => listed.id)).toEqual([webIssues[0]]);
    expect(second.more).toBeUndefined();
  });

  test("milestone narrows by title alone and within the repo with repo", () => {
    const { webIssues, apiIssue } = seed();
    expect(list({ milestone: "M1" }).issues.map((listed) => listed.id).sort()).toEqual([webIssues[0], webIssues[2], apiIssue].sort());
    const scoped = list({ repo: "api", milestone: "M1" });
    expect(scoped.issues.map((listed) => listed.id)).toEqual([apiIssue]);
    expect(scoped.total).toBe(1);
  });

  test("a milestone title no milestone has gives an empty list", () => {
    seed();
    expect(list({ milestone: "Nope" })).toEqual({ issues: [], total: 0 });
  });
});

describe("task_list and feature_list with repo", () => {
  test("task_list lists only the tasks cut in that repo, with state", () => {
    const { tasks } = seed();
    expect(taskList({ repo: "api" }).map((task) => task.id)).toEqual([tasks.api]);
    expect(taskList({ repo: "web", state: "all" }).map((task) => task.id)).toEqual([tasks.web]);
    expect(taskList({ repo: "web", state: "done" })).toEqual([]);
  });

  test("feature_list lists only the branches cut in that repo", () => {
    seed();
    expect(featureList({ repo: "web" }).map((feature) => feature.name)).toEqual(["feat/web"]);
  });
});

describe("a repo the workspace does not hold", () => {
  const NAMED = 'no repo "mobile" in this workspace; its repos are';
  test("is refused by issue_list, task_list, feature_list and issue_update, naming the repos", async () => {
    const { apiIssue } = seed();
    const calls: (() => unknown)[] = [
      () => list({ repo: "mobile" }),
      () => taskList({ repo: "mobile" }),
      () => featureList({ repo: "mobile" }),
      () => update({ id: apiIssue, repo: "mobile" }),
    ];
    for (const call of calls) {
      const error = await refusal(call);
      expect(error.code).toBe("not_found");
      expect(error.message).toContain(NAMED);
      expect(error.message).toContain("api");
      expect(error.message).toContain("web");
    }
    expect(store.getIssue(apiIssue)!.repoId).toBe(api);
  });
});

describe("issue_update with repo", () => {
  test("is a no-op for the repo the issue names", async () => {
    const named = issue("named", web);
    const before = store.history(named).length;
    const result = await update({ id: named, repo: "web" });
    expect(result.changed).toEqual([]);
    expect(store.history(named).length).toBe(before);
  });

  test("is refused for another repo, and the issue keeps its own", async () => {
    const named = issue("named", web);
    const error = await refusal(() => update({ id: named, repo: "api", title: "new" }));
    expect(error.code).toBe("refused");
    expect(error.message).toContain(`issue ${named} names another repo and keeps it`);
    expect(store.getIssue(named)).toMatchObject({ repoId: web, title: "named" });
  });

  test("a refused repo the record holds no row for writes no repos row (review finding on the issue)", async () => {
    writeSetting(store, HUMAN, "repos", { web: { base_branch: "main" }, api: { base_branch: "dev" }, mobile: { base_branch: "main" } });
    mkdirSync(path.join(workspace, "mobile"));
    const named = issue("named", web);
    const repoRows = () => store.history(named).length + JSON.stringify(store.findRepo("mobile"));
    const before = repoRows();
    const error = await refusal(() => update({ id: named, repo: "mobile" }));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("Nothing was written.");
    expect(store.findRepo("mobile")).toBeNull();
    expect(repoRows()).toBe(before);
  });
});

describe("the commands pass the filters through", () => {
  async function run(command: { run(args: readonly string[]): Promise<number> }, args: string[], out: string[]): Promise<number> {
    return command.run(args);
  }
  const output = (out: string[]) => ({ output: { out: (text: string) => out.push(text), err: (text: string) => out.push(text) }, cwd: () => workspace });

  test("tmb issue list --repo --milestone, tmb task list --repo, tmb feature list --repo", async () => {
    const { webIssues, apiIssue, tasks } = seed();
    store.close();
    try {
      const issues: string[] = [];
      expect(await run(new IssueCommand(output(issues)), ["list", "--repo", "web", "--milestone", "M1", "--json"], issues)).toBe(0);
      const listed = JSON.parse(issues.join("\n")) as { issues: { id: string }[] };
      expect(listed.issues.map((item) => item.id)).toEqual([webIssues[2], webIssues[0]]);
      const plain: string[] = [];
      expect(await run(new IssueCommand(output(plain)), ["list", "--repo", "api"], plain)).toBe(0);
      expect(plain.join("\n")).toContain(apiIssue);
      expect(plain.join("\n")).not.toContain("name no repo");
      const taskOut: string[] = [];
      expect(await run(new TaskCommand(output(taskOut)), ["list", "--repo", "api", "--json"], taskOut)).toBe(0);
      expect((JSON.parse(taskOut.join("\n")) as { id: string }[]).map((task) => task.id)).toEqual([tasks.api]);
      const featureOut: string[] = [];
      expect(await run(new FeatureCommand(output(featureOut)), ["list", "--repo", "web", "--json"], featureOut)).toBe(0);
      expect((JSON.parse(featureOut.join("\n")) as { name: string }[]).map((feature) => feature.name)).toEqual(["feat/web"]);
    } finally {
      const opened = openProjectStore(workspace, { create: false });
      if (!opened.ok) throw opened.error;
      store = opened.store;
    }
  });
});
