// Shared setup for the workspace test files, moved verbatim from the file they were split from.
import { afterEach, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HostAdapter } from "../../../../src/adapters/index.ts";
import { HandlerError } from "../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, TMB_EVENT_TYPES, writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { runInit, type SetupFlags } from "../../../../src/cli/commands/setup.ts";
import { TMB_COMMAND } from "../../../lib/paths.ts";
import { git } from "../../../lib/git.ts";

/** The variables a test body assigns: each test file keeps them and binds them here, as an import cannot be assigned. */
export type Shared = { output: string[] };
let shared: Shared;

export const HUMAN: Actor = { kind: "human" };
export const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
export const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
export const ZERO = "0".repeat(40);

export let scratch: string;
export let workspace: string;

/** A repo in the workspace on `base`, with a bare origin that holds it and names it as its default. */
export function makeRepo(name: string, base: string): string {
  const dir = path.join(workspace, name);
  const origin = path.join(scratch, `${name.replace(/\//g, "-")}-origin.git`);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", base);
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.com");
  writeFileSync(path.join(dir, "README.md"), `${name}\n`);
  writeFileSync(path.join(dir, "main.ts"), `export function hello${name.replace(/\W/g, "")}() {}\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", `first in ${name}`);
  git(scratch, "init", "-q", "--bare", "-b", base, origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "push", "-q", "origin", base);
  git(dir, "remote", "set-head", "origin", base);
  return dir;
}

/** A host adapter whose setup only creates the record, as every real one does first. */
export const HOST: HostAdapter = {
  id: "a",
  name: "Host A",
  command: "host-a",
  reconnectToolServer: "restart Host A",
  limits: { canDenyToolCall: true, modelPerRole: true, namesAgentOnToolCall: true, events: TMB_EVENT_TYPES },
  detect: () => ({ installed: true }),
  setup(projectDir) {
    const opened = openProjectStore(projectDir, { create: true });
    if (!opened.ok) throw opened.error;
    opened.store.close();
    return ["wired a"];
  },
  remove: () => [],
  answerHook: () => "",
};

/** The hooks init writes run this checkout's tmb, so a push in a test goes through the real gate. */
export function setupOptions(flags: SetupFlags = {}) {
  return { projectDir: workspace, tmbCommand: TMB_COMMAND, adapters: [HOST], supportedHostIds: ["a"], flags, ask: null, out: (line: string) => shared.output.push(line) };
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

/** The per-test setup every test file of this subject runs; bun runs all files in one process, so each file calls it. */
export function setUpEachTest(bindings: Shared = { output: [] }): void {
  shared = bindings;
  beforeEach(async () => {
    scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-workspace-")));
    workspace = path.join(scratch, "workspace");
    mkdirSync(workspace);
    shared.output = [];
    a = makeRepo("a", "dev");
    b = makeRepo("b", "main");
    // A linked worktree in the workspace has a .git file, never a repo of its own.
    git(a, "worktree", "add", "-q", "-b", "side", path.join(workspace, "a-side"));
    // A folder that is no repo, such as test material, is recorded and left alone.
    mkdirSync(path.join(workspace, "notes", "deep"), { recursive: true });
    writeFileSync(path.join(workspace, "notes", "deep", "data.txt"), "data\n");
    await runInit(setupOptions());
    withStore((store) => {
      // Each repo's own checks: a's leaves a mark in its worktree, b's fails, so a mixed-up close shows.
      writeSetting(store, HUMAN, "repos", {
        a: { base_branch: "dev", checks: ["touch checked-in-a"] },
        b: { base_branch: "main", checks: ["false"] },
        notes: { git: false },
      });
    });
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
}
