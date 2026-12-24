// The issues whose closed tasks changed a file, joined from the record and git when the symbol
// lookup answers (trustmybot/tmb#470). Nothing is stored in the graph: a task names its commit and
// its issue, and git names the files that commit changed.
import { SYSTEM_GIT, type Git } from "../../platform/index.ts";
import type { Store } from "../../record/index.ts";
import type { Repo } from "../../workspace/index.ts";
import { TextWithholder } from "./withhold.ts";

/** The issues an answer names for one file, newest first. */
export const FILE_ISSUES_MAX = 5;
/** How many of the repo's newest closed tasks the join reads; git is asked once for all their commits. */
export const FILE_ISSUES_TASKS_MAX = 200;

/** An issue by its id, title and state; one a stranger wrote gives its writer, role and link in place of its title. */
export type FileIssue = { id: string; title: string; state: string; textWithheld?: string };

// The names of the files FILE_ISSUES_TASKS_MAX commits changed can pass spawnSync's default of about
// 1 MB, and a call over its buffer fails with ENOBUFS and names no issue at all; 64 MB leaves room for
// commits that touched thousands of long paths each.
const CHANGED_FILES_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

// A commit as the record holds it; anything else, such as text git would read as an option, is skipped.
const COMMIT_SHA = /^[0-9a-f]{4,64}$/i;

/**
 * The issues whose closed tasks changed each of `paths`, at most FILE_ISSUES_MAX per path, newest
 * closed first, each issue once. A commit git does not have names no file, so its task adds nothing;
 * when git cannot answer at all, no path names an issue.
 */
export function issuesOfFiles(store: Store, repo: Repo, paths: readonly string[], git: Git = SYSTEM_GIT): Map<string, FileIssue[]> {
  const answer = new Map<string, FileIssue[]>(paths.map((path) => [path, []]));
  if (paths.length === 0) return answer;
  const tasks = store.listClosedTaskCommits(repo.name, FILE_ISSUES_TASKS_MAX).filter((task) => COMMIT_SHA.test(task.commitSha));
  if (tasks.length === 0) return answer;
  const changed = changedFiles(git, repo.dir, [...new Set(tasks.map((task) => task.commitSha.toLowerCase()))]);
  const withholder = new TextWithholder(store);
  for (const [path, issues] of answer) {
    const seen = new Set<string>();
    for (const task of tasks) {
      if (issues.length >= FILE_ISSUES_MAX) break;
      if (seen.has(task.issue.id) || !filesOf(changed, task.commitSha).has(path)) continue;
      seen.add(task.issue.id);
      issues.push(withholder.named(task.issue));
    }
  }
  return answer;
}

/**
 * The files each commit changed against its first parent, by its full sha, in one git call; missing
 * commits are left out. Paths are relative to `dir`, as the graph's are, so a project folder below its
 * repo's top still matches; files outside `dir` are not listed. `--end-of-options` and the closing `--`
 * keep every sha a revision, never an option or a path filter.
 */
function changedFiles(git: Git, dir: string, shas: string[]): Map<string, Set<string>> {
  const result = git.run(dir, ["-c", "core.quotePath=false", "log", "--no-walk=unsorted", "--ignore-missing", "--diff-merges=first-parent", "--name-only", "--relative", "--format=%x00%H", "--end-of-options", ...shas, "--"], undefined, { maxOutputBytes: CHANGED_FILES_MAX_OUTPUT_BYTES });
  const changed = new Map<string, Set<string>>();
  if (!result.ok) return changed;
  for (const entry of result.stdout.split("\0")) {
    const [sha, ...files] = entry.split("\n").map((line) => line.trim()).filter((line) => line !== "");
    if (sha !== undefined) changed.set(sha.toLowerCase(), new Set(files));
  }
  return changed;
}

const NO_FILES: ReadonlySet<string> = new Set();

function filesOf(changed: Map<string, Set<string>>, commitSha: string): ReadonlySet<string> {
  const sha = commitSha.toLowerCase();
  const exact = changed.get(sha);
  if (exact !== undefined) return exact;
  for (const [full, files] of changed) if (full.startsWith(sha)) return files;
  return NO_FILES;
}
