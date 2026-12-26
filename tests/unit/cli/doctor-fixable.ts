// What a test of doctor's plan leaves for doctor to fix, one helper a kind of fix, in the healthy project of doctor-fixtures.ts.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { git } from "../../lib/git.ts";
import { PLANNER, project, root, stateDir, withStore } from "./doctor-fixtures.ts";

export const buildDir = (version: string) => path.join(stateDir, "builds", version);
export const sessionFile = () => path.join(stateDir, "sessions", "999999.json");
export const config = () => path.join(project, ".tmb", "config.toml");

export function oldBuild(version = "1.1.0"): void {
  mkdirSync(buildDir(version), { recursive: true });
  writeFileSync(path.join(buildDir(version), "tmb"), "x".repeat(1024));
}

export function endedSession(): void {
  mkdirSync(path.join(stateDir, "sessions"), { recursive: true });
  writeFileSync(sessionFile(), JSON.stringify({ pid: 999999, project, startedAt: "2026-11-19T09:00:00Z" }));
}

/** A done task's worktree, in the folder `at` below the test's own. */
export function doneWorktree(at: string): string {
  const worktree = path.join(root, at);
  const branch = `task/${at.replaceAll("/", "-")}`;
  mkdirSync(path.dirname(worktree), { recursive: true });
  git(project, "worktree", "add", "-q", "-b", branch, worktree);
  withStore(project, (store) => {
    store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: at }), title: at, state: "done", branch, worktree, commitSha: git(worktree, "rev-parse", "HEAD") });
  });
  return worktree;
}

export function retiredKey(): string {
  const before = readFileSync(config(), "utf8");
  writeFileSync(config(), `host = "claude-code"\n${before}`);
  return before;
}
