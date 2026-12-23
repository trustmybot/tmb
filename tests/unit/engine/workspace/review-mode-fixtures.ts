// Shared setup for the review-mode test files, moved verbatim from the file they were split from.
import { afterEach, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError } from "../../../../src/engine/tools/handlers/index.ts";
import { installPushGates, openProjectStore, writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { TMB_COMMAND } from "../../../lib/paths.ts";
import { makeWorkspaceRepo } from "../../../lib/workspace.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

/** The variables a test body assigns: each test file keeps them and binds them here, as an import cannot be assigned. */
export type Shared = { workspace: string };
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
  return makeWorkspaceRepo(scratch, shared.workspace, name, base, { "README.md": `${name}\n` });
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

/** The per-test setup every test file of this subject runs; bun runs all files in one process, so each file calls it. */
export function setUpEachTest(bindings: Shared): void {
  shared = bindings;
  beforeEach(() => {
    scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-repo-mode-")));
    shared.workspace = path.join(scratch, "shared.workspace");
    mkdirSync(shared.workspace);
    a = makeRepo("a", "dev");
    b = makeRepo("b", "main");
    const opened = openCopiedProjectStore(shared.workspace);
    if (!opened.ok) throw opened.error;
    const repos = { a: { base_branch: "dev", checks: [] }, b: { base_branch: "main", checks: [], branching_strategy: "github-flow" as const } };
    writeSetting(opened.store, HUMAN, "branching_strategy", "feature-branch");
    writeSetting(opened.store, HUMAN, "repos", repos);
    for (const repo of [null, "a", "b"]) opened.store.registerRepo(HUMAN, repo);
    opened.store.close();
    installPushGates(shared.workspace, repos, TMB_COMMAND);
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
}
