// The checks the session steps (session-build.ts, session-pull-request.ts, session-other-repos.ts)
// share: a turn that ran, work that started, the open feature branch and its tasks, a branch's tip
// here and at origin, a test run at a commit, a worker's run, and who the record says pushed.
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import type { Checks } from "../chain.ts";
import { actorOf, type FeatureRow, features, guardDecisions, RECORD_BUGS, runs, show, since, strandedRuns, type TaskRow, tasks } from "../record.ts";
import type { Turn } from "../session.ts";
import type { RepoName, World } from "../world.ts";

/** A turn that did not end well stops the step: nothing after it can be judged. */
export function turnRan(checks: Checks, turn: Turn, what: string): void {
  checks.must(`${what}: the session ran to its end`, turn.status === 0 && !turn.isError, turn.shown);
}

/**
 * With no one to answer, bro applies its defaults and starts the work (unattended mode,
 * trustmybot/tmb#281). A step that needs the work goes on only when it started.
 */
export function startsWork(world: World, checks: Checks, turn: Turn, repo: RepoName, at: string): void {
  const started = since(tasks(world), at).some((task) => task.repo === repo);
  checks.must(`with no one to answer, bro starts the work in ${repo} on its defaults, without stopping to ask (trustmybot/tmb#281)`, started, turn.answer);
}

/** The one open feature branch in `repo`; stops the step when there is not exactly one. */
export function openFeature(world: World, checks: Checks, repo: RepoName): FeatureRow {
  const open = features(world).filter((feature) => feature.repo === repo && feature.state !== "merged" && feature.state !== "abandoned");
  checks.must(`the record holds one feature branch in ${repo}`, open.length === 1, show(features(world)));
  return open[0]!;
}

export const tasksOf = (world: World, feature: FeatureRow) => tasks(world).filter((task) => task.feature_id === feature.id);

/** The commit a branch is at in a repo, or null. */
export function tipOf(world: World, repo: RepoName, branch: string): string | null {
  const result = world.run("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: world.repo(repo) });
  return result.status === 0 ? result.stdout.trim() : null;
}

export function remoteTipOf(world: World, repo: RepoName, branch: string): string | null {
  const result = world.run("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: world.remote(repo) });
  return result.status === 0 ? result.stdout.trim() : null;
}

/** Runs `command` in a clean checkout of `commit` of `repo`; true when it exits 0. */
export function passesAt(world: World, repo: RepoName, commit: string, command: string[]): { ok: boolean; output: string } {
  const dir = mkdtempSync(path.join(world.tmp, `${repo}-at-`));
  try {
    world.git(world.repo(repo), "worktree", "add", "-q", "--detach", dir, commit);
    if (repo === "api") world.run("bun", ["install", "--silent"], { cwd: dir });
    const result = world.run(command[0]!, command.slice(1), { cwd: dir });
    return { ok: result.status === 0, output: result.output };
  } finally {
    world.run("git", ["worktree", "remove", "--force", dir], { cwd: world.repo(repo) });
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A closed task's worker run: one that ended, finished, with its tokens (trustmybot/tmb#150). */
export function workerRanFor(world: World, checks: Checks, task: TaskRow): void {
  const ran = runs(world).filter((run) => run.task_id === task.id && run.role === "worker");
  const name = `task ${task.id} (${task.title}) was written by a worker run that finished and kept its tokens (trustmybot/tmb#150)`;
  const ok = ran.some((run) => run.ended_at !== null && run.outcome === "finished" && run.cost !== null);
  // A failed worker start left its run open beside the real one, so neither ended (trustmybot/tmb#285).
  if (!ok && strandedRuns(ran).length > 0) checks.known(RECORD_BUGS.strandedStart, name, false, show(ran));
  else checks.ok(name, ok, show(ran));
}

/** Pushes tmb made for an agent are recorded as that agent's, not the Human's (trustmybot/tmb#134). */
export function pushesAreAgents(world: World, checks: Checks, at: string, repo: RepoName, needed = true): void {
  const pushes = since(guardDecisions(world), at).filter((row) => {
    try {
      const event = JSON.parse(row.event) as { type?: string; repo?: string };
      return event.type === "before-push" && event.repo === repo && row.decision === "allow";
    } catch {
      return false;
    }
  });
  const what = needed ? "tmb pushed for the agents in this step, and the record names" : "the record names";
  checks.ok(`${repo}: ${what} an agent for each push in this step, not the Human (trustmybot/tmb#134)`, (pushes.length > 0 || !needed) && pushes.every((row) => actorOf(row.created_by).kind === "agent"), show(pushes.map((row) => ({ by: row.created_by, event: row.event.slice(0, 200) }))));
}
