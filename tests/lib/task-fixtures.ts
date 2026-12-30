// A task with a worktree folder, for the adapters' tests of what a run in it records.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnNameOf } from "../../src/adapters/codex/host.ts";
import { nameSpawn } from "../../src/engine/index.ts";
import type { Actor, Store } from "../../src/engine/record/index.ts";

/** Adds a task in progress whose worktree is a folder under `project`; returns its id. */
export function appendOpenTask(store: Store, project: string, planner: Actor): string {
  const worktree = path.join(project, ".tmb", "worktrees", "a");
  mkdirSync(worktree, { recursive: true });
  return store.appendTask(planner, { issueId: store.createIssue(planner, { title: "goal" }), title: "task", spec: "{}", state: "in_progress", worktree });
}

export function codexWorkerName(store: Store, taskId: string): string {
  return nameSpawn(store, spawnNameOf, { kind: "task", id: taskId, title: store.getTask(taskId)!.title })!;
}

export function codexWorkerRollout(project: string, taskName: string, agentId: string, parent: string): string {
  const file = path.join(project, "worker-start.jsonl");
  writeFileSync(file, JSON.stringify({
    type: "session_meta",
    payload: { id: agentId, source: { subagent: { thread_spawn: { agent_path: `/root/${taskName}`, parent_thread_id: parent } } } },
  }));
  return file;
}
