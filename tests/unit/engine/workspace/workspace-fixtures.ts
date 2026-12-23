// Shared setup for the workspace test files, moved verbatim from the file they were split from.
import { afterEach, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError } from "../../../../src/engine/tools/handlers/index.ts";
import { installPushGates, openProjectStore, writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { git } from "../../../lib/git.ts";
import { makeWorkspaceRepo } from "../../../lib/workspace.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

export const HUMAN: Actor = { kind: "human" };
export const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
export const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
export const ZERO = "0".repeat(40);

export let scratch: string;
export let workspace: string;

/** A repo in the workspace on `base`, with a bare origin that holds it and names it as its default. */
export function makeRepo(name: string, base: string): string {
  return makeWorkspaceRepo(scratch, workspace, name, base);
}

export function withStore<T>(use: (store: Store) => T): T {
  const opened = openProjectStore(workspace, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

export function hookOf(repo: string): string {
  return path.join(workspace, repo, ".git", "hooks", "pre-push");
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

export let a: string;
export let b: string;

/** In place of tmb in a unit test's push hook, as tmb's gate is the command line's: it lets every push through. */
const HOOK_STAND_IN: readonly string[] = ["true"];

/** The per-test setup every test file of this subject runs; bun runs all files in one process, so each file calls it. */
export function setUpEachTest(tmbCommand: readonly string[] = HOOK_STAND_IN): void {
  beforeEach(() => {
    scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-workspace-")));
    workspace = path.join(scratch, "workspace");
    mkdirSync(workspace);
    a = makeRepo("a", "dev");
    b = makeRepo("b", "main");
    // A linked worktree in the workspace has a .git file, never a repo of its own.
    git(a, "worktree", "add", "-q", "-b", "side", path.join(workspace, "a-side"));
    // A folder that is no repo, such as test material, is recorded and left alone.
    mkdirSync(path.join(workspace, "notes", "deep"), { recursive: true });
    writeFileSync(path.join(workspace, "notes", "deep", "data.txt"), "data\n");
    // The record with each repo's settings, and git's push hook in each repo, which runs `tmbCommand`.
    const opened = openCopiedProjectStore(workspace);
    if (!opened.ok) throw opened.error;
    // Each repo's own checks: a's leaves a mark in its worktree, b's fails, so a mixed-up close shows.
    const repos = {
      a: { base_branch: "dev", checks: ["touch checked-in-a"] },
      b: { base_branch: "main", checks: ["false"] },
      notes: { git: false as const },
    };
    writeSetting(opened.store, HUMAN, "repos", repos);
    for (const repo of [null, "a", "b"]) opened.store.registerRepo(HUMAN, repo);
    opened.store.close();
    installPushGates(workspace, repos, tmbCommand);
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
}
