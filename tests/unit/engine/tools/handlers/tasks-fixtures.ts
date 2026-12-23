// The setup the tasks-*.test.ts files share: a real git repository with a project record, a feature branch
// and an issue, and the helpers that read what a start or close left.
import { afterEach, beforeEach, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { featureStart, issueCreate, OPERATIONS, taskList, toolCatalog } from "../../../../../src/engine/tools/handlers/index.ts";
import type { FeatureBrief } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";
import { gitRepo, OWN_IDENTITY } from "../../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

export { refusal, asyncRefusal } from "../../../../lib/refusal.ts";

export const HUMAN: Actor = { kind: "human" };
export const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
export const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
export const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "host-a" };

export let project: string;
export let store: Store;
export let issueId: string;

/** Gives each test of the calling file a fresh project; bun runs every file in one process, so each file calls this once. */
export function useTaskProject(): void {
  beforeEach(() => {
    project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-tasks-")));
    gitRepo(project, { ".gitignore": ".tmb/\n", "README.md": "hello\n" }, "main", OWN_IDENTITY);
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    store = opened.store;
    writeSetting(store, HUMAN, "base_branch", "main");
    writeSetting(store, HUMAN, "checks", ["echo project check"]);
    issueId = issueCreate(store, HUMAN, { title: "The goal" }).id;
    featureStart(store, HUMAN, { name: FEATURE }, context());
  });

  afterEach(() => {
    store.close();
    rmSync(project, { recursive: true, force: true });
  });
}

export const FEATURE = "feat/goal";
/** The context the operation table gives a handler: the project, with tmb's tool catalog for the close's doc review. */
export const context = () => ({ projectDir: project, toolCatalog: toolCatalog() });

export function spec(fields: Record<string, unknown> = {}) {
  return { issue_id: issueId, kind: "code", intent: "Add the feature\n\nIn detail.", files: ["src/a"], criteria: ["SC1: it works"], ...fields };
}

export function branches(): string[] {
  return git(project, "branch", "--format=%(refname:short)").split("\n").sort();
}

export function worktreeFolders(): string[] {
  const dir = path.join(project, ".tmb", "worktrees");
  return existsSync(dir) ? readdirSync(dir) : [];
}

/** Nothing of a refused start is left: no task, no branch, no worktree. */
export function expectNothingWritten(): void {
  expect(taskList(store, HUMAN, {})).toEqual([]);
  expect(store.listTasks("done")).toEqual([]);
  expect(branches()).toEqual([FEATURE, "main"]);
  expect(worktreeFolders()).toEqual([]);
  expect(git(project, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
}

/** Commits a file in the task's worktree, as a worker would. */
export function commitWork(worktree: string, file = "src/a/work.ts"): string {
  mkdirSync(path.dirname(path.join(worktree, file)), { recursive: true });
  writeFileSync(path.join(worktree, file), "export const work = 1;\n");
  git(worktree, "add", ".");
  git(worktree, "commit", "-q", "-m", "work");
  return git(worktree, "rev-parse", "HEAD");
}

/** The reviewer's brief of FEATURE, as the planner asks the operation table for it. */
export async function featureBriefNow(): Promise<FeatureBrief> {
  return (await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE }, context())) as FeatureBrief;
}

/** The spec of a one-file code task on `issue`, with `fields` over it. */
export function codeSpec(issue: string, fields: Record<string, unknown> = {}) {
  return { issue_id: issue, kind: "code", intent: "Add the feature", files: ["src/a"], criteria: ["SC1: it works"], ...fields };
}
