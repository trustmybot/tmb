// The setup the tasks-*.test.ts files share: a real git repository with a project record, a feature branch
// and an issue, and the helpers that read what a start or close left.
import { afterEach, beforeEach, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { featureStart, HandlerError, issueCreate, taskList, toolCatalog } from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";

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
    git(project, "init", "-q", "-b", "main");
    // The close's rebase commits through tmb's own git calls, which a CI runner gives no global identity.
    git(project, "config", "user.name", "t");
    git(project, "config", "user.email", "t@example.com");
    writeFileSync(path.join(project, ".gitignore"), ".tmb/\n");
    writeFileSync(path.join(project, "README.md"), "hello\n");
    git(project, "add", ".");
    git(project, "commit", "-q", "-m", "first");
    const opened = openProjectStore(project, { create: true });
    if (!opened.ok) throw opened.error;
    store = opened.store;
    writeSetting(store, HUMAN, "base_branch", "main");
    writeSetting(store, HUMAN, "branching_strategy", "feature-branch");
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

export function refusal(call: () => unknown): HandlerError {
  try {
    call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but the call succeeded");
}

export async function asyncRefusal(call: () => Promise<unknown>): Promise<HandlerError> {
  try {
    await call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but the call succeeded");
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
