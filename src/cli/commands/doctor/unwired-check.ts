// Worktrees a session can work in with none of tmb's wiring (trustmybot/tmb#257). It reads only
// and is a warning at most.
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { repoDirOf, reviewWorktreePath, runGit, type Settings, type Store } from "../../../engine/index.ts";
import type { DoctorEnv, Finding } from "./types.ts";
import { finding, plural, reposOf } from "./use.ts";

/** A folder's path with every link in it followed, so two spellings of one folder compare equal. */
function realPath(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

/** The worktrees git lists for a repo, the repo's own folder left out. */
function worktreesOf(repoDir: string): string[] {
  const listed = runGit(repoDir, ["worktree", "list", "--porcelain"]);
  if (!listed.ok) return [];
  const paths = listed.stdout
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
  return paths.slice(1);
}

/** The command that removes the worktree `dir` of the repo at `repoDir`. */
function removeCommand(repoDir: string, dir: string): string {
  return `git -C ${repoDir} worktree remove ${dir}`;
}

/** How many unwired worktrees doctor lists by path; the rest are counted. */
const LISTED_WORKTREES = 5;

/**
 * Worktrees of the project's repos, wherever they sit, that the host's files do not wire: a session
 * started in one works with none of tmb's hooks or tool server. A repo's main folder, the record's
 * tasks' worktrees and its feature branches' review worktrees are left out.
 */
export function unwiredWorktreesCheck(env: DoctorEnv, projectDir: string, store: Store, settings: Settings, command: readonly string[]): Finding {
  const ids = [...new Set([...Object.keys(settings.host_roles ?? {}), ...(settings.host === null ? [] : [settings.host])])];
  const adapters = env.adapters.filter((adapter) => ids.includes(adapter.id) && adapter.wiringGaps !== undefined);
  if (adapters.length === 0) return finding("unwired sessions", { status: "ok", summary: "no host here whose files this tmb can check" });
  // A task's worktree and a feature branch's review worktree are tmb's own: tmb made them for its agents.
  const tasks = new Set([
    ...store.listTasks().flatMap((task) => (task.worktree === null ? [] : [realPath(task.worktree)])),
    ...store.listFeatures().map((feature) => realPath(reviewWorktreePath(projectDir, feature))),
  ]);
  const unwired: string[] = [];
  for (const repo of reposOf(projectDir, settings)) {
    const repoDir = repoDirOf(projectDir, repo);
    for (const dir of worktreesOf(repoDir)) {
      if (!existsSync(dir) || tasks.has(realPath(dir))) continue;
      const missing = adapters.filter((adapter) => adapter.wiringGaps!(dir, command).length > 0).map((adapter) => adapter.name);
      // Each line names the command that clears it; git refuses it while the worktree holds changes, so nothing uncommitted is lost (trustmybot/tmb#575).
      if (missing.length > 0) unwired.push(`${dir}: ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not wired there; once nobody works in it, remove it with \`${removeCommand(repoDir, dir)}\``);
    }
  }
  if (unwired.length === 0) return finding("unwired sessions", { status: "ok", summary: "every worktree of the project's repos is wired, or is a task's or a review's own" });
  const more = unwired.length - LISTED_WORKTREES;
  return finding("unwired sessions", {
    status: "warn",
    summary: `${plural(unwired.length, "worktree")} of the project's repos ${unwired.length === 1 ? "has" : "have"} none of tmb's wiring: a session started there works without tmb's hooks or tool server`,
    details: [...unwired.slice(0, LISTED_WORKTREES), ...(more > 0 ? [`and ${more} more`] : [])],
    fix: { say: "shown only: start sessions in the project folder, or let the planner start tasks, whose worktrees tmb makes; remove a worktree nobody works in with `git -C <repo> worktree remove <worktree>`, as each line names it" },
  });
}
