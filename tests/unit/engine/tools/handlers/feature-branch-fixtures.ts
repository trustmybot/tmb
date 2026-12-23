// The setup the feature-branch-*.test.ts files share: a real git repository in a scratch folder, with a project
// record and an issue, and the helpers that start, commit and read tasks on it.
import { afterEach, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError, issueCreate, taskStart, toolCatalog } from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";

export const HUMAN: Actor = { kind: "human" };
export const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
export const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
export const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "host-a" };
export const FEATURE = "feat/goal";

export let scratch: string;
export let project: string;
export let store: Store;
export let issueId: string;

/** Gives each test of the calling file a fresh project; bun runs every file in one process, so each file calls this once. */
export function useFeatureProject(): void {
  beforeEach(() => {
    scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-feature-")));
    project = path.join(scratch, "project");
    mkdirSync(project);
    git(project, "init", "-q", "-b", "main");
    // The engine's rebase makes commits, so the repository needs an identity of its own.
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
    writeSetting(store, HUMAN, "checks", ["true"]);
    issueId = issueCreate(store, HUMAN, { title: "The goal" }).id;
  });

  afterEach(() => {
    store.close();
    rmSync(scratch, { recursive: true, force: true });
  });
}

/** The context the operation table gives a handler: the project, with tmb's tool catalog for the close's doc review. */
export const context = () => ({ projectDir: project, toolCatalog: toolCatalog() });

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

export function startTask(files: string[], fields: Record<string, unknown> = {}) {
  return taskStart(store, PLANNER, { issue_id: issueId, kind: "code", intent: `Change ${files.join(", ")}`, files, criteria: ["SC1"], ...fields }, context());
}

/** Writes `text` to `file` in the worktree and commits it, as a worker would; returns the commit. */
export function commitFile(worktree: string, file: string, text = `${file}\n`): string {
  mkdirSync(path.dirname(path.join(worktree, file)), { recursive: true });
  writeFileSync(path.join(worktree, file), text);
  git(worktree, "add", ".");
  git(worktree, "commit", "-q", "-m", `write ${file}`);
  return git(worktree, "rev-parse", "HEAD");
}

export function tip(): string {
  return git(project, "rev-parse", FEATURE);
}

/** Merges `base` into `branch` with plain git, through a checkout of its own, as any agent would; returns the new tip. */
export function mergeInto(dir: string, holder: string, branch: string, base = "main"): string {
  git(dir, "worktree", "add", "-q", holder, branch);
  git(holder, "merge", "-q", "--no-edit", base);
  const tipNow = git(holder, "rev-parse", "HEAD");
  git(dir, "worktree", "remove", "--force", holder);
  return tipNow;
}
