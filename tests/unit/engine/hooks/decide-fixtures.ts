// The setup the decide*.test.ts files share: a fresh project folder per test, a gate event in it, and the calls
// the gate answered.
import { expectRequestsAsCostAt } from "../../../lib/model-requests.ts";
import { afterEach, beforeEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TmbEvent } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { openCopiedProjectStore, usingStore } from "../../../lib/record.ts";
import { type GateCall, useGateCalls } from "../../../lib/gate-calls.ts";

export let project: string;
let readGateCalls: () => GateCall[];

/** Gives each test of the calling file a fresh project folder; bun runs every file in one process, so each file calls this once. */
export function useDecideProject(): void {
  readGateCalls = useGateCalls();
  beforeEach(() => {
    project = mkdtempSync(path.join(tmpdir(), "tmb-decide-"));
  });

  afterEach(() => {
    expectRequestsAsCostAt(project);
    rmSync(project, { recursive: true, force: true });
  });
}

export function event(fields: Partial<TmbEvent> = {}): TmbEvent {
  return { type: "worker-in-folder", projectDir: project, host: "host-a", role: "planner", action: "src/a.ts", ...fields };
}

export function createRecord(): void {
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  opened.store.close();
}

/** The calls the gate answered in the test, oldest first. */
export const gateCalls = (): GateCall[] => readGateCalls();

/** Runs `use` on the project's record, made when it has none, and closes it. */
export function withStore<T>(use: (store: Store) => T): T {
  return usingStore(openCopiedProjectStore(project), use);
}

/** A task in progress in a new folder of the project, added by `planner`. */
export function openTaskInFolder(planner: Actor): string {
  const worktree = mkdtempSync(path.join(project, "wt-"));
  return withStore((store) => {
    const issueId = store.createIssue(planner, { title: "goal" });
    return store.appendTask(planner, { issueId, title: "task", spec: "{}", state: "in_progress", worktree });
  });
}
