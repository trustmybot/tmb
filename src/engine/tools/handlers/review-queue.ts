// The review queue (trustmybot/tmb#442): truest tasks in review grouped by the files their commits
// changed. task_list shows the groups, and hosts can use them to assign reviewer runs.
import { type Git, SYSTEM_GIT } from "../../platform/index.ts";
import { repoOfRow } from "../../workspace/index.ts";
import type { Store, Task } from "../../record/index.ts";
import { IN_REVIEW, TRUEST } from "./common.ts";

/** A task as the grouping sees it: its repo and the files its commit changed. */
export type ChangedTask = { id: string; repo: string | null; changedFiles: readonly string[] };

/** The truest tasks in review, oldest first. */
export function reviewQueueTasks(store: Store): Task[] {
  return store
    .listTasks(IN_REVIEW)
    .filter((task) => task.reviewMode === TRUEST)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * The files a task's commit changed since its base commit, sorted; empty when it has no commit or
 * git fails. A rename lists both its old and its new path, so it joins a task that edits the old one.
 */
export function changedFilesOf(store: Store, git: Git, projectDir: string, task: Task): string[] {
  if (task.baseCommit === null || task.commitSha === null) return [];
  const dir = repoOfRow(store, projectDir, task).dir;
  // git's output comes back trimmed, which would cut a leading space off the first path; a "/",
  // which no path in a diff starts with, before each path keeps every path exact.
  const diff = git.run(dir, ["diff", "--name-only", "--no-renames", "-z", "--line-prefix=/", `${task.baseCommit}..${task.commitSha}`]);
  if (!diff.ok) return [];
  return diff.stdout
    .split("\0")
    .filter((entry) => entry.startsWith("/"))
    .map((entry) => entry.slice(1))
    .sort();
}

/**
 * Each task's review group: tasks in one repo that share a changed file, directly or through
 * another task, are one group (connected components). Groups are numbered from 1 in the order of
 * each group's first task in `tasks`, which the caller gives oldest first.
 */
export function reviewGroupsOf(tasks: readonly ChangedTask[]): Map<string, number> {
  const parent = new Map(tasks.map((task) => [task.id, task.id]));
  const root = (id: string): string => {
    let at = id;
    while (parent.get(at) !== at) at = parent.get(at)!;
    parent.set(id, at);
    return at;
  };
  // A path names a file only within its repo, so the repo is part of the key.
  const holder = new Map<string, string>();
  for (const task of tasks) {
    for (const file of task.changedFiles) {
      const key = `${task.repo ?? ""}\0${file}`;
      const other = holder.get(key);
      if (other === undefined) holder.set(key, task.id);
      else parent.set(root(task.id), root(other));
    }
  }
  const numbers = new Map<string, number>();
  const groups = new Map<string, number>();
  for (const task of tasks) {
    const at = root(task.id);
    if (!numbers.has(at)) numbers.set(at, numbers.size + 1);
    groups.set(task.id, numbers.get(at)!);
  }
  return groups;
}

export function reviewGroupTaskIds(store: Store, projectDir: string, taskId: string): string[] {
  const tasks = reviewQueueTasks(store);
  if (!tasks.some((task) => task.id === taskId)) return [];
  const groups = reviewGroupsOf(tasks.map((task) => ({
    id: task.id,
    repo: task.repo,
    changedFiles: changedFilesOf(store, SYSTEM_GIT, projectDir, task),
  })));
  return tasks.filter((task) => groups.get(task.id) === groups.get(taskId)).map((task) => task.id);
}
