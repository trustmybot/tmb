// A task with a worktree folder, for the adapters' tests of what a run in it records.
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Actor, Store } from "../../../src/engine/record/index.ts";

/** Adds a task in progress whose worktree is a folder under `project`; returns its id. */
export function appendOpenTask(store: Store, project: string, planner: Actor): string {
  const worktree = path.join(project, ".tmb", "worktrees", "a");
  mkdirSync(worktree, { recursive: true });
  return store.appendTask(planner, { issueId: store.createIssue(planner, { title: "goal" }), title: "task", spec: "{}", state: "in_progress", worktree });
}
