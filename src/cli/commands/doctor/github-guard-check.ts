// The rules only GitHub can enforce on a Feature branch repo's base: no merge by hand, pull
// requests only through tmb, no `--no-verify`, no direct push. Local is at least as strict as
// online, so this check only reports: GitHub refusing or unreachable is a note, a missing guard a
// warning, never a failure, and it never changes GitHub's settings. It reads both branch
// protection and the rulesets, since either can hold the guards. On a base with a merge queue it also
// says which required check never reports there (trustmybot/tmb#1241), and whether the repo's
// auto-merge setting keeps `gh pr merge` from queueing.
import { githubGuardsOf, type GithubGuards, type GithubRepo, githubRepoOf, MARK_CONTEXT, type MergeQueueGap, mergeQueueGapsOf, repoDirOf, type Settings, workingRepos } from "../../../engine/index.ts";
import { finding } from "./record-check.ts";
import type { DoctorEnv, Finding } from "./types.ts";

export const GITHUB_GUARD_CHECK = "github guards";

const SETTINGS_PAGE = (repo: GithubRepo, base: string) => `on GitHub, in ${repo.owner}/${repo.name}'s Settings > Branches (or Rules > Rulesets) for ${base}`;

/** One warning per guard the base lacks, each naming the setting to turn on; none when it has them all. */
function guardFindings(label: string, repo: GithubRepo, base: string, guards: GithubGuards): Finding[] {
  const where = SETTINGS_PAGE(repo, base);
  const never = "tmb never changes this setting";
  const missing: Finding[] = [];
  if (!guards.approvedPullRequest && !guards.statusCheck) {
    missing.push(
      finding(GITHUB_GUARD_CHECK, {
        status: "warn",
        summary: `${label}: ${base} can be merged by hand: GitHub requires neither a pull request with an approval nor ${MARK_CONTEXT}, so a merge need not go through tmb`,
        fix: { say: `${where}, turn on 'Require a pull request before merging' with at least 1 approval, or 'Require status checks to pass' with ${MARK_CONTEXT}; ${never}` },
      }),
    );
  }
  if (!guards.statusCheck) {
    missing.push(
      finding(GITHUB_GUARD_CHECK, {
        status: "warn",
        summary: `${label}: ${base} does not require ${MARK_CONTEXT}, so a push that skipped the pre-push hook with --no-verify can still merge without tmb's pass`,
        fix: { say: `${where}, turn on 'Require status checks to pass' and add ${MARK_CONTEXT}; ${never}` },
      }),
    );
  }
  if (!guards.directPushBlocked) {
    missing.push(
      finding(GITHUB_GUARD_CHECK, {
        status: "warn",
        summary: `${label}: ${base} takes direct pushes: GitHub restricts no push to it`,
        fix: { say: `${where}, turn on 'Require a pull request before merging', or 'Restrict who can push to matching branches'; ${never}` },
      }),
    );
  }
  if (missing.length > 0) return missing;
  return [finding(GITHUB_GUARD_CHECK, { status: "ok", summary: `${label}: ${base} on ${repo.owner}/${repo.name} requires a pull request and ${MARK_CONTEXT}, and takes no direct push` })];
}

/** The workflow that reports tmb's mark on the queue's own commit; docs/flows/3_GIT.md holds the same one and why it is safe. */
const MARK_WORKFLOW = `name: ${MARK_CONTEXT} in the merge queue
on: merge_group
jobs:
  tmb-review:
    name: ${MARK_CONTEXT}
    runs-on: ubuntu-latest
    steps:
      - run: echo "The pull request had its ${MARK_CONTEXT} before it entered the queue"`;

/** One warning per thing that would stop a pull request in the base's merge queue, or let an unreviewed one through it. */
function queueFinding(label: string, repo: GithubRepo, base: string, gap: MergeQueueGap): Finding {
  const warn = (summary: string, say: string) => finding(GITHUB_GUARD_CHECK, { status: "warn", summary: `${label}: ${summary}`, fix: { say } });
  switch (gap.kind) {
    case "check_not_run":
      return warn(
        `${base} has a merge queue and requires ${gap.check}, but no workflow runs that job on merge_group, so it never reports in the queue and no queued pull request merges`,
        `in ${gap.files.join(" or ")}, add merge_group to the events under on:`,
      );
    case "mark_not_run":
      return warn(
        `${base} has a merge queue and requires ${MARK_CONTEXT}, which tmb sets on the pull request's commit and not on the queue's own, so no queued pull request merges`,
        `add this workflow to ${base}, as .github/workflows/tmb-review.yml, with merge_group as its only event; tmb never adds it:\n${MARK_WORKFLOW.replace(/^/gm, "        ")}`,
      );
    case "mark_runs_elsewhere":
      return warn(
        `the job ${MARK_CONTEXT} in ${gap.file} also runs on ${gap.events.join(", ")}, where it can pass a pull request nobody reviewed`,
        `keep that job in a workflow whose only event is merge_group, and take it out of ${gap.file} or its other events off`,
      );
    case "mark_pinned":
      return warn(
        `${base} has a merge queue and takes ${MARK_CONTEXT} from one app only, but tmb sets it on the pull request and GitHub Actions in the queue`,
        `${SETTINGS_PAGE(repo, base)}, set the source of ${MARK_CONTEXT} to any source; tmb never changes this setting`,
      );
    case "auto_merge_off":
      return warn(
        `${base} has a merge queue, but ${repo.owner}/${repo.name} does not allow auto-merge, so \`gh pr merge\` cannot queue a pull request there`,
        `on GitHub, in ${repo.owner}/${repo.name}'s Settings > General > Pull Requests, turn on 'Allow auto-merge'; tmb never changes this setting`,
      );
  }
}

const couldNot = (label: string, why: string) => finding(GITHUB_GUARD_CHECK, { status: "ok", summary: `${label}: could not check GitHub's guards: ${why}; the check only reports and blocks nothing` });

/** The GitHub guards of each working repo's base; only reads GitHub. */
export function githubGuardCheck(env: DoctorEnv, projectDir: string, settings: Settings): Finding[] {
  const repos = settings.repos === null ? [{ name: null, label: "the project", dir: projectDir, base: settings.base_branch }] : workingRepos(settings.repos).map((name) => ({ name, label: name, dir: repoDirOf(projectDir, name), base: settings.repos![name]!.base_branch ?? null }));
  if (repos.length === 0) return [finding(GITHUB_GUARD_CHECK, { status: "ok", summary: "tmb works in no repo: there are no GitHub guards to check" })];
  return repos.flatMap(({ label, dir, base }) => {
    const repo = githubRepoOf(dir);
    if (repo === null) return [finding(GITHUB_GUARD_CHECK, { status: "ok", summary: `${label}: origin names no GitHub repository, so there are no GitHub guards to check` })];
    if (base === null) return [couldNot(label, "no base branch is set")];
    if (env.githubApi === undefined) return [couldNot(label, "this doctor has no GitHub client")];
    const gh = env.gh();
    if (!gh.installed) return [couldNot(label, "GitHub's CLI, gh, is not installed")];
    if (repo.host === "github.com" && !gh.signedIn) return [couldNot(label, "gh is not signed in to github.com (`gh auth login`)")];
    const read = githubGuardsOf(env.githubApi, dir, repo, base, MARK_CONTEXT);
    if ("unknown" in read) return [couldNot(label, read.unknown)];
    const queue = mergeQueueGapsOf(env.githubApi, dir, repo, base, MARK_CONTEXT);
    return [...guardFindings(label, repo, base, read.guards), ...queue.gaps.map((gap) => queueFinding(label, repo, base, gap)), ...queue.unknown.map((why) => couldNot(label, why))];
  });
}
