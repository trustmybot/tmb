setDefaultTimeout(30_000);
// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).

// issue_create in a workspace of several repos (trustmybot/tmb#742): repo names the repo whose
// issue form fills the body and whose row the issue keeps, resolved as issue_form_list resolves it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError, issueCreate, issueList, issueUpdate } from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";

const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };
const HUMAN: Actor = { kind: "human" };

const formOf = (repo: string) => `name: ${repo} form\ntype: Task\nbody:\n  - type: input\n    id: goal\n    attributes:\n      label: Goal in ${repo}\n`;

let workspace: string;
let store: Store;

/** A repo in the workspace on `base`, with its own issue form. */
function makeRepo(name: string, base: string): void {
  const dir = path.join(workspace, name);
  mkdirSync(path.join(dir, ".github", "ISSUE_TEMPLATE"), { recursive: true });
  git(dir, "init", "-q", "-b", base);
  writeFileSync(path.join(dir, ".github", "ISSUE_TEMPLATE", "task.yml"), formOf(name));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "form");
}

beforeEach(() => {
  workspace = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-issue-create-workspace-")));
  makeRepo("web", "main");
  makeRepo("api", "dev");
  mkdirSync(path.join(workspace, "notes"));
  makeRepo("old", "main");
  const opened = openProjectStore(workspace, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "repos", { web: { base_branch: "main" }, api: { base_branch: "dev" }, notes: { git: false }, old: { base_branch: "main", exempt: true } });
});

afterEach(() => {
  store.close();
  rmSync(workspace, { recursive: true, force: true });
});

const create = (input: Record<string, unknown>) => issueCreate(store, PLANNER, input, { projectDir: workspace });

function refusal(input: Record<string, unknown>): HandlerError {
  try {
    create(input);
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but issue_create succeeded");
}

const issueCount = () => issueList(store, HUMAN, { state: "all" }).total;

describe("issue_create in a workspace of several repos", () => {
  test("with form and repo, files the issue from that repo's form, with its type and its repo row", () => {
    const issue = create({ title: "In api", form: "task.yml", fields: { goal: "Faster" }, repo: "api" });
    expect(issue.body).toBe("### Goal in api\n\nFaster");
    expect(issue.type).toBe("Task");
    expect(issue.repoId).toBe(store.registerRepo(HUMAN, "api"));
    const other = create({ title: "In web", form: "task.yml", fields: { goal: "x" }, repo: "web/" });
    expect(other.body).toContain("### Goal in web");
    expect(other.repoId).toBe(store.registerRepo(HUMAN, "web"));
  });

  test("with form and no repo, is refused naming the repos and the repo input", () => {
    const error = refusal({ title: "x", form: "task.yml", fields: {} });
    expect(error.code).toBe("refused");
    expect(error.message).toContain("this workspace has 2 repos (api, web); name the one this works in with repo");
    expect(issueCount()).toBe(0);
  });

  test("with no form and no repo in a record of no repo yet, files the issue in the project folder's row, made for it", () => {
    const issue = create({ title: "Plain", body: "Free-form." });
    expect(issue.body).toBe("Free-form.");
    expect(store.findRepo(null)).not.toBeNull();
    expect(issue.repoId).toBe(store.findRepo(null)!);
  });

  test("with no repo in a record of one repo, files the issue in that repo", () => {
    const web = create({ title: "In web", repo: "web" }).repoId;
    expect(store.repoCount()).toBe(1);
    expect(create({ title: "Plain" }).repoId).toBe(web);
    expect(store.repoCount()).toBe(1);
  });

  test("with no repo in a record of several repos, is refused naming the workspace's repos, and files nothing", () => {
    create({ title: "In web", repo: "web" });
    create({ title: "In api", repo: "api" });
    const error = refusal({ title: "Plain" });
    expect(error.code).toBe("refused");
    expect(error.message).toContain("this workspace has 2 repos (api, web); name the one this works in with repo");
    expect(issueCount()).toBe(2);
    expect(store.repoCount()).toBe(2);
  });

  test("with repo and no form, the issue keeps that repo's row", () => {
    expect(create({ title: "Plain", repo: "web" }).repoId).toBe(store.registerRepo(HUMAN, "web"));
  });

  const refused: [string, string, HandlerError["code"], string][] = [
    ["an unknown repo", "zz", "not_found", 'no repo "zz" in this workspace; its repos are'],
    ["a folder that is no repo", "notes", "refused", "the folder notes is not a repo"],
    ["an exempt repo", "old", "refused", "the repo old is exempt"],
  ];
  for (const [name, repo, code, words] of refused) {
    test(`refuses ${name} as issue_form_list does, and files nothing`, () => {
      const error = refusal({ title: "x", form: "task.yml", repo });
      expect(error.code).toBe(code);
      expect(error.message).toContain(words);
      expect(refusal({ title: "x", repo }).message).toContain(words);
      expect(issueCount()).toBe(0);
    });
  }
});

describe("an issue's labels are checked against the list of its own repo", () => {
  const listOf = (label: string) => ({ groups: { [label.split("/")[0]!]: { labels: { [label]: "A label." } } } });

  beforeEach(() => {
    writeSetting(store, HUMAN, "labels", listOf("theme/shared"));
    writeSetting(store, HUMAN, "repos", { web: { base_branch: "main", labels: listOf("kind/page") }, api: { base_branch: "dev" } });
  });

  test("on issue_create, a repo's own list replaces the default whole", () => {
    expect(create({ title: "x", repo: "web", labels: ["kind/page"] }).labels).toContain("kind/page");
    expect(refusal({ title: "x", repo: "web", labels: ["theme/shared"] }).message).toContain("theme/shared");
    expect(create({ title: "x", repo: "api", labels: ["theme/shared"] }).labels).toContain("theme/shared");
    expect(refusal({ title: "x", repo: "api", labels: ["kind/page"] }).message).toContain("kind/page");
  });

  test("on issue_create with no repo, the list is that of the record's only repo, which takes the issue", () => {
    store.registerRepo(HUMAN, "web");
    const issue = create({ title: "x", labels: ["kind/page"] });
    expect(issue.repoId).toBe(store.findRepo("web")!);
  });

  test("on issue_update, the list is that of the issue's repo", async () => {
    const issue = create({ title: "x", repo: "web" });
    await issueUpdate(store, PLANNER, { id: issue.id, labels: ["kind/page"] }, { projectDir: workspace });
    await expect(issueUpdate(store, PLANNER, { id: issue.id, labels: ["theme/shared"] }, { projectDir: workspace })).rejects.toThrow("theme/shared");
  });
});
