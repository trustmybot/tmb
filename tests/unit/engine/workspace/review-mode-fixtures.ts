// Shared setup for the review-mode test files, moved verbatim from the file they were split from.
import { afterEach, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HostAdapter } from "../../../../src/adapters/index.ts";
import { HandlerError } from "../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, TMB_EVENT_TYPES, writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { type Ask, runInit, type SetupFlags } from "../../../../src/cli/commands/setup.ts";
import { TMB_COMMAND } from "../../../lib/paths.ts";
import { git } from "../../../lib/git.ts";

/** The variables a test body assigns: each test file keeps them and binds them here, as an import cannot be assigned. */
export type Shared = { workspace: string; output: string[] };
let shared: Shared;

export const HUMAN: Actor = { kind: "human" };
export const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
export const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
export const ZERO = "0".repeat(40);

export let scratch: string;
export let a: string;
export let b: string;

/** A repo in the workspace on `base`, with a bare origin that holds it and names it as its default. */
export function makeRepo(name: string, base: string): string {
  const dir = path.join(shared.workspace, name);
  const origin = path.join(scratch, `${name}-origin.git`);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", base);
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.com");
  writeFileSync(path.join(dir, "README.md"), `${name}\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", `first in ${name}`);
  git(scratch, "init", "-q", "--bare", "-b", base, origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "push", "-q", "origin", base);
  git(dir, "remote", "set-head", "origin", base);
  return dir;
}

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

export function setupOptions(flags: SetupFlags = {}, ask: Ask | null = null) {
  return { projectDir: shared.workspace, tmbCommand: TMB_COMMAND, adapters: [HOST], supportedHostIds: ["a"], flags, ask, out: (line: string) => shared.output.push(line) };
}

export function withStore<T>(use: (store: Store) => T): T {
  const opened = openProjectStore(shared.workspace, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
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

/** Answers each question in turn, and records the prompts. */
export function scripted(answers: string[], prompts: string[]): Ask {
  return async (prompt) => {
    prompts.push(prompt);
    return answers.shift() ?? null;
  };
}

/** The per-test setup every test file of this subject runs; bun runs all files in one process, so each file calls it. */
export function setUpEachTest(bindings: Shared): void {
  shared = bindings;
  beforeEach(async () => {
    scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-repo-mode-")));
    shared.workspace = path.join(scratch, "shared.workspace");
    mkdirSync(shared.workspace);
    shared.output = [];
    a = makeRepo("a", "dev");
    b = makeRepo("b", "main");
    await runInit(setupOptions());
    withStore((store) => {
      writeSetting(store, HUMAN, "review_mode", "agile");
      writeSetting(store, HUMAN, "repos", { a: { base_branch: "dev", checks: [] }, b: { base_branch: "main", checks: [], review_mode: "truest" } });
    });
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
}
